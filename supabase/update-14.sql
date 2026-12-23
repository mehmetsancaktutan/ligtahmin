-- update-14.sql — 14. iş: admin'e geniş yetki (kilidi aç/kapat, başkasının tahmini/jokeri, maç saati, takım, hesap bağlantısı, işlem
-- kaydı) — tools/build-setup.mjs tur14 ile ÜRETİLDİ. Kurulu projede (KURULUM.sql + update-13.sql) SQL Editor'de çalıştırın: tek işlem,
-- yeniden çalıştırmak zararsız. Zamanlanmış işlere (40_cron) dokunmaz. private.freeze_half da güncel haline gelir (80_season).
-- Sonra Edge Function `bildirim`i (index.ts + logic.ts) ve siteyi yeniden yayınlayın.

begin;

-- Şu an kapalı maçlar yürürlükteki kuralla damgalanır (kural değişikliği geriye dönük kilit açmasın).
select private.stamp_locks();

-- ======== BAŞLA 00_schema.sql#KİLİT ========
-- ======== KİLİT (6. tur; yeniden çalıştırılabilir — tools/build-setup.mjs "tur7" ve "tur14" güncellemeleri bu bölümü alır) ========
-- 14. iş sütunları (var olan kurulumda da eklenir; yazma yalnız admin RPC'leri, 90_admin.sql):
--   reopen_until  admin'in yeniden açtığı maç bu ana kadar yazılabilir (null = açılmadı); kilit ve görünürlük değişmez
--   reopen_started  açılış başlamış maçları da kapsıyor ("Başlamış maçları da aç"); false iken maç başlayınca ya da sonucu
--                   gelince açılış kendiliğinden biter (saat sonradan değişse de: private.match_started o anki değere bakar)
--   manual        saat/durum elle girildi: otomatik senkron (20_sync.sql) ezmez, skoru almaya devam eder
--   auto_state    manual iken otomatiğin son saat/durumu {kickoff, tentative, status}; "otomatiğe dön" bunu geri yazar
alter table public.fixtures add column if not exists reopen_until timestamptz;
alter table public.fixtures add column if not exists reopen_started boolean not null default false;
alter table public.fixtures add column if not exists manual boolean not null default false;
alter table public.fixtures add column if not exists auto_state jsonb;

-- 13. iş — kapanış ayarı (app_settings; yazma yalnız admin_set_setting, 80_season.sql):
--   close_mode        'hafta' (varsayılan): haftanın bütün maçları birlikte kapanır (aşağıdaki 6. tur kuralı)
--                     'mac': her maç kendi saatine göre ayrı kapanır (private.match_close_mac)
--   close_before_min  0 | 15 | 30 | 60 (varsayılan) | 120 | 180: "kesin kickoff − 1 saat" adayının süresi. Tentatif kural ve
--                     admin son saati iki kipte de aynı (14. iş: son saat varsa bu iki ayarın yerine geçer). js/lock.js closeRule ve bildirim logic.ts closeRule ile aynı.
--   Ayar okuyucular plpgsql: app_settings 70_game.sql'de kurulur (gövde kurulumda değil çağrıda çözülür); ayar yoksa ya da
--   bozuksa varsayılan. Ayar değişikliği geriye dönük kilit açmaz (admin_set_setting önce private.stamp_locks çağırır).
create or replace function public.close_mode() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  m text;
begin
  select s.value #>> '{}' into m from public.app_settings s where s.key = 'close_mode';
  return case when m = 'mac' then 'mac' else 'hafta' end;
end $$;

create or replace function public.close_before() returns interval
language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb;
begin
  select s.value into v from public.app_settings s where s.key = 'close_before_min';
  -- sayı olarak karşılaştır: 30.0 / 3e1 de 30 (tablo kısıtı ve admin_set_setting jsonb eşitliğiyle kabul eder; JS/TS de 30 okur)
  if v is not null and jsonb_typeof(v) = 'number' and (v #>> '{}')::numeric in (0, 15, 30, 60, 120, 180) then
    return make_interval(mins => (v #>> '{}')::numeric::int);
  end if;
  return interval '60 minutes';
end $$;

-- "hafta" kipinde haftanın kapanış anı (js/lock.js weekCloseHafta ile aynı). null: ne kesin/tentatif kickoff ne son saat var.
--   kesin: ertelenmemiş (PST/CANC/Match Postponed/Match Cancelled değil) ve kesin saatli maçların en erken kickoff'u
--          − close_before (varsayılan 1 saat)
--   tentatif: kesin olmayan saatli maçların en erken kickoff'unun İstanbul günü − 2 gün, 19:00 İstanbul (yalnız son saat yoksa)
--   son saat: weeks.deadline — varsa kesin/tentatif adayın YERİNE geçer (14. iş; erken ya da geç)
--   damga: haftanın 9 maçının hepsi locked_at'liyse en erken damga (kapanmış hafta, ilk maç sonradan ertelense de kapalı kalır;
--          js/lock.js "stamp" adayı, bildirim logic.ts weekCloseMs ile aynı)
--   kapanış = least(son saat ya da least(kesin, tentatif), damga). İstanbul sabit UTC+3 (2016'dan beri).
create or replace function private.week_close_hafta(w smallint) returns timestamptz
language sql stable security definer set search_path = '' as $$
  with f as (
    select g.kickoff, g.kickoff_tentative as t
      from public.fixtures g
     where g.week = w and g.kickoff is not null
       and coalesce(g.status, '') not in ('PST', 'CANC', 'Match Postponed', 'Match Cancelled')
  ), d as (
    select wk.deadline from public.weeks wk where wk.week = w
  )
  select least(
    coalesce(
      (select d.deadline from d),
      least(
        (select min(f.kickoff) from f where not f.t) - public.close_before(),
        (select (((min(f.kickoff) at time zone 'UTC') + interval '3 hours')::date - 2)::timestamp
                + interval '16 hours'   -- 19:00 İstanbul = 16:00 UTC
           from f where f.t) at time zone 'UTC')),
    (select min(g.locked_at) from public.fixtures g where g.week = w having count(g.locked_at) >= 9));
$$;

-- "mac" kipinde maçın kapanış anı (js/lock.js matchClosesMac ile aynı):
--   kendi adayı: kesin kickoff − close_before · tentatifse o maçın İstanbul günü − 2 gün, 19:00
--   son saat varsa (14. iş): aday = son saat, ama kesin saatli maç en geç kendi kickoff'unda (başlamış maç açık kalmaz)
--   kendi saati olmayan maç (ertelenen/iptal ya da saatsiz): haftanın saatli maçlarının EN GEÇ adayı (haftayla birlikte)
--   kapanış = least(aday, o maçın locked_at'i)
create or replace function private.match_close_mac(w smallint, i smallint) returns timestamptz
language sql stable security definer set search_path = '' as $$
  with d as (
    select wk.deadline from public.weeks wk where wk.week = w
  ), o as (
    select g.idx, g.locked_at,
           g.kickoff is not null
             and coalesce(g.status, '') not in ('PST', 'CANC', 'Match Postponed', 'Match Cancelled') as timed,
           case when g.kickoff is null then null
                when (select d.deadline from d) is not null then case when not g.kickoff_tentative then g.kickoff end
                when not g.kickoff_tentative then g.kickoff - public.close_before()
                else ((((g.kickoff at time zone 'UTC') + interval '3 hours')::date - 2)::timestamp + interval '16 hours')
                       at time zone 'UTC'
           end as own
      from public.fixtures g
     where g.week = w
  )
  select least(
    case when (select o.timed from o where o.idx = i)
         then (select o.own from o where o.idx = i)
         when (select d.deadline from d) is null then (select max(o.own) from o where o.timed) end,
    (select d.deadline from d),
    (select o.locked_at from o where o.idx = i));
$$;

-- Maçın kapanış anı (ayara göre): "hafta" kipinde haftanın kapanışı, "mac" kipinde maçın kendi kapanışı.
-- 14. iş: son saat ilk maçtan sonraya konabildiği için "hafta" kipinde de kesin saatli maç en geç kendi kickoff'unda kilitlenir.
create or replace function public.match_close_at(w smallint, i smallint) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when public.close_mode() = 'mac' then private.match_close_mac(w, i)
              else least(private.week_close_hafta(w),
                         (select g.kickoff from public.fixtures g join public.weeks wk on wk.week = g.week
                           where g.week = w and g.idx = i and wk.deadline is not null and not g.kickoff_tentative
                             and coalesce(g.status, '') not in ('PST', 'CANC', 'Match Postponed', 'Match Cancelled'))) end;
$$;

-- Haftanın kapanış anı (js/lock.js weekCloseAt ile aynı): "hafta" kipinde yukarıdaki kural; "mac" kipinde maçların en erken
-- kapanışı (ilk kilit: program bildirimi ve devre dondurma buna bakar).
create or replace function public.week_close_at(w smallint) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when public.close_mode() = 'mac'
              then (select min(private.match_close_mac(w, g.idx)) from public.fixtures g where g.week = w)
              else private.week_close_hafta(w) end;
$$;

-- Kilit: maçın kapanışı geldi VEYA o maçın sonuç satırı var VEYA daha önce kilitlenmişti (locked_at).
create or replace function public.match_locked(w smallint, i smallint) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select f.locked_at is not null from public.fixtures f where f.week = w and f.idx = i), false)
      or coalesce(public.match_close_at(w, i) <= now(), false)
      or exists (select 1 from public.results r where r.week = w and r.idx = i);
$$;

-- Maç başladı mı: sonucu var ya da başlama saati geldi (ertelenen/iptal maçın eski saati sayılmaz). js/lock.js matchStarted.
create or replace function private.match_started(w smallint, i smallint) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.results r where r.week = w and r.idx = i)
      or exists (select 1 from public.fixtures f
                  where f.week = w and f.idx = i and f.kickoff <= now()
                    and coalesce(f.status, '') not in ('PST', 'CANC', 'Match Postponed', 'Match Cancelled'));
$$;

-- 14. iş — YAZMA açık mı: maç kilitli değil YA DA admin yeniden açtı (reopen_until gelmedi). Başlamış/sonuçlanmış maç yalnız
-- admin bunu bilerek açtıysa (reopen_started); yoksa açıkken başlayan ya da sonucu gelen maç o anda kapanır.
-- Tahmin ve joker yazma politikaları ile jokers_guard bunu kullanır; OKUMA hep match_locked'a bakar (herkes birbirinin
-- tahminini zaten gördü, yeniden açılınca gizlenmez). js/lock.js isWritable ile aynı.
create or replace function public.match_writable(w smallint, i smallint) returns boolean
language sql stable security definer set search_path = '' as $$
  select not public.match_locked(w, i)
      or coalesce((select f.reopen_until > now() and (f.reopen_started or not private.match_started(w, i))
                     from public.fixtures f where f.week = w and f.idx = i), false);
$$;

-- Hafta kapandı mı (herkesin tahmini görünür)? "mac" kipinde ve son saatli haftada (14. iş: maçlar ayrı ayrı
-- kilitlenebilir): bütün maçlar kilitli.
create or replace function public.week_closed(w smallint) returns boolean
language sql stable security definer set search_path = '' as $$
  select (public.close_mode() <> 'mac' and coalesce(private.week_close_hafta(w) <= now(), false))
      or ((public.close_mode() = 'mac' or exists (select 1 from public.weeks wk where wk.week = w and wk.deadline is not null))
          and coalesce((select bool_and(public.match_locked(w, g.idx)) from public.fixtures g where g.week = w), false));
$$;

-- Yapışkan kilit: şu an kilitli olup locked_at'i boş maçları işaretler (w null ise bütün haftalar). Kapanmış haftanın
-- BÜTÜN maçları işaretlenir ("mac" kipinde kilitlenen her maç ayrı). Kilidi açabilecek her değişiklikten ÖNCE çağrılır:
-- otomatik saat/sonuç (apply_round_json), son saatin değişmesi, sonucun silinmesi, kapanış ayarının değişmesi
-- (admin_set_setting); ayrıca her senkron turunda (sync_tick). Böylece başkalarının tahmini bir kez göründükten sonra
-- hafta (ya da maç) kendiliğinden yeniden tahmine açılmaz (admin açar: reopen_until; damga onu bozmaz).
create or replace function private.stamp_locks(w smallint default null) returns int
language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  update public.fixtures f set locked_at = now()
   where f.locked_at is null
     and (w is null or f.week = w)
     and public.match_locked(f.week, f.idx);
  get diagnostics n = row_count;
  return n;
end $$;

-- Son saat değişmeden önce: şu an kilitli maçlar (eski son saatle ya da kickoff'la) damgalanır.
create or replace function private.weeks_keep_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.deadline is distinct from old.deadline then
    perform private.stamp_locks(old.week);
  end if;
  return new;
end $$;

revoke all on function public.close_mode(), public.close_before(), private.week_close_hafta(smallint),
                       private.match_close_mac(smallint, smallint), public.match_close_at(smallint, smallint),
                       public.week_close_at(smallint), public.week_closed(smallint), public.match_locked(smallint, smallint),
                       public.match_writable(smallint, smallint), private.match_started(smallint, smallint),
                       private.stamp_locks(smallint), private.weeks_keep_lock()
  from public, anon, authenticated;
grant execute on function public.close_mode(), public.close_before(), public.match_close_at(smallint, smallint),
                          public.week_close_at(smallint), public.week_closed(smallint), public.match_locked(smallint, smallint),
                          public.match_writable(smallint, smallint)
  to authenticated;

-- 11. tur: sunucu saati (epoch milisaniye). Site, telefon saati yanlışsa kilit ve geri sayımı buna göre kaydırır
-- (js/store-supabase.js syncClock). Yalnız giriş yapmış hesap çağırır; veri okumaz.
create or replace function public.server_now() returns double precision
language sql volatile set search_path = '' as $$
  select extract(epoch from clock_timestamp()) * 1000;
$$;
revoke all on function public.server_now() from public, anon, authenticated;
grant execute on function public.server_now() to authenticated;
-- ======== KİLİT SONU ========
-- ======== BİTTİ 00_schema.sql#KİLİT ========

-- ======== BAŞLA 00_schema.sql#TAHMİN YAZMA ========
-- ======== TAHMİN YAZMA (yeniden çalıştırılabilir — tools/build-setup.mjs "tur14" güncellemesi bu bölümü alır) ========
drop policy if exists predictions_own_insert on public.predictions;
drop policy if exists predictions_own_update on public.predictions;
drop policy if exists predictions_own_delete on public.predictions;
create policy predictions_own_insert on public.predictions for insert to authenticated
  with check (player_id = public.my_player_id() and public.match_writable(week, idx));
create policy predictions_own_update on public.predictions for update to authenticated
  using      (player_id = public.my_player_id() and public.match_writable(week, idx))
  with check (player_id = public.my_player_id() and public.match_writable(week, idx));
create policy predictions_own_delete on public.predictions for delete to authenticated
  using (player_id = public.my_player_id() and public.match_writable(week, idx));
-- ======== TAHMİN YAZMA SONU ========
-- ======== BİTTİ 00_schema.sql#TAHMİN YAZMA ========

-- ======== BAŞLA 20_sync.sql ========
-- 20_sync.sql — Otomatik maç sonucu: TheSportsDB yanıtını işleyen saf SQL (ağsız; PGlite'ta test edilir).
-- Ağ kısmı (pg_net isteği + 5 dakikalık cron) 40_cron.sql'deki private.sync_tick() içindedir.
--
-- Akış: sync_tick → (önceki isteğin yanıtı) private.process_fetch → private.apply_round_json
--       sync_tick → private.pick_round(now()) → tek istek → private.fetch_log satırı.
-- TheSportsDB Cloudflare ile hızlı isteği engelliyor (hata 1015): tick başına en fazla 1 istek.
-- 7. tur: istek iki türlü (private.pick_job): "round" (eventsround: saat/sonuç) ve "timeline" (lookuptimeline: goller,
-- 85_goals.sql). Öncelik: sonucu beklenen maçın haftası > golleri eksik bitmiş maç > diğer hafta istekleri.
-- Haftanın saatleri kesinleşince weeks.program_at işaretlenir (bildirim: "program belli", functions/bildirim).
-- Bu dosya yeniden çalıştırılabilir (yalnız fonksiyonlar ve "if not exists" sütunlar).

-- 7. tur sütunları (var olan kurulumda da eklenir).
alter table public.weeks add column if not exists program_at timestamptz;   -- saatler kesinleşti (bildirim bir kez)
alter table private.fetch_log add column if not exists kind text not null default 'round';
alter table private.fetch_log add column if not exists event_id text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'fetch_log_kind_check') then
    alter table private.fetch_log add constraint fetch_log_kind_check
      check (kind in ('round', 'timeline') and (kind = 'round' or event_id ~ '^[0-9]{1,12}$'));
  end if;
end $$;

-- TheSportsDB skor alanı → 0..99 arası tam sayı, değilse null.
create or replace function private.tsdb_score(v text) returns smallint
language sql immutable set search_path = '' as $$
  select case when btrim(v) ~ '^[0-9]{1,2}$' then btrim(v)::smallint end;
$$;

-- Olayın başlama saati (UTC). strTimestamp UTC'dir ("2026-12-11T17:00:00" → ...Z); boşsa dateEvent + strTime.
-- Saat "00:00:00" ise TheSportsDB'de çoğunlukla "belli değil" demektir → null (var olan saat korunur).
create or replace function private.tsdb_kickoff(ev jsonb) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare
  ts text := nullif(btrim(coalesce(ev->>'strTimestamp', '')), '');
  d  text := nullif(btrim(coalesce(ev->>'dateEvent', '')), '');
  t  text := nullif(btrim(coalesce(ev->>'strTime', '')), '');
begin
  if ts is null and d is not null and t is not null then
    ts := d || 'T' || t;
  end if;
  if ts is null or ts ~ '[T ]00:00(:00)?([+-]00(:?00)?|Z)?$' then
    return null;
  end if;
  if ts !~ '(Z|[+-][0-9]{2}(:?[0-9]{2})?)$' then
    ts := ts || 'Z';
  end if;
  return ts::timestamptz;
exception when others then
  return null;
end $$;

-- Olayın günü (saat bilinmese de): dateEvent, yoksa strTimestamp'in tarih kısmı.
create or replace function private.tsdb_day(ev jsonb) returns date
language plpgsql stable set search_path = '' as $$
declare
  d text := btrim(coalesce(ev->>'dateEvent', ''));
begin
  if d !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    d := left(btrim(coalesce(ev->>'strTimestamp', '')), 10);
  end if;
  if d !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return null;
  end if;
  return d::date;
exception when others then
  return null;
end $$;

-- Haftanın programı kesin mi: ertelenmemiş bütün maçlarının kesin (tentatif olmayan) saati var. Kesinleşince (ilk kez ya da
-- tentatiften dönünce) ve hafta henüz kapanmamışsa weeks.program_at = şimdi; yeniden tentatife dönerse boşalır.
-- Geçmiş (kapanmış) haftalar işaretlenmez: ilk kurulumda eski haftalar için "program belli" bildirimi gitmez.
-- Dönüş: bu çağrıda işaretlendi mi.
create or replace function private.mark_program(w smallint) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  firm boolean;
  cur  timestamptz;
begin
  select bool_and(f.kickoff is not null and not f.kickoff_tentative) and bool_or(f.kickoff is not null)
    into firm
    from public.fixtures f
   where f.week = w and coalesce(f.status, '') not in ('PST', 'CANC', 'Match Postponed', 'Match Cancelled');
  select wk.program_at into cur from public.weeks wk where wk.week = w;
  if coalesce(firm, false) then
    if cur is null and coalesce(public.week_close_at(w) > now(), false) then
      update public.weeks wk set program_at = now() where wk.week = w;
      return true;
    end if;
  elsif cur is not null then
    update public.weeks wk set program_at = null where wk.week = w;
  end if;
  return false;
end $$;

-- TheSportsDB eventsround.php yanıtını uygular: {"events":[...]} ya da {"events":null}.
-- Takımlar teams.tsdb_id ile, maç fixtures (home, away) ile eşlenir (round farklıysa yine eşlenir, notta yazılır).
-- Günceller: kickoff, status, tsdb_event_id, api_home/api_away/api_seen_at (yalnız skorlar sayıysa).
-- strStatus ∈ {FT, AET, PEN} ve iki skor sayıysa sonuç yazılır (source='api'); admin/legacy sonuca DOKUNULMAZ
-- (fark varsa public.admin_conflicts() gösterir). Ertelenen (PST) maçta yalnız kickoff/status güncellenir.
-- Değişmeyen satıra yazılmaz (Realtime gürültüsü olmasın).
-- Kesin olmayan saat (kickoff_tentative):
--   * Turdaki bütün olaylar (en az 3) aynı tarih ve saatteyse bu TheSportsDB'nin yer tutucusudur (ör. 17–34. haftalar
--     hepsi Pazar 12:00 UTC): saat yazılır ama "kesin değil" işaretlenir.
--   * Saat "00:00" (belli değil) ve maçın kesin saati yoksa: o günün başı (İstanbul) yazılır, "kesin değil" işaretlenir.
--     Maç böylece en geç o gün başında kilitlenir. Kesin bir saat varsa korunur.
-- 14. iş: elle ayarlanan maçta (fixtures.manual) saat ve durum EZİLMEZ; otomatiğin değeri auto_state'e yazılır ("otomatiğe
-- dön" için). Skor (api_home/api_away) ve bitmiş maçın sonucu yine alınır.
-- Önce private.stamp_locks(): saat ileri alınsa (erteleme) bile bir kez kilitlenmiş maç yeniden açılmaz.
-- fixtures.auto_state biçimi (UTC, oturumun saat diliminden bağımsız).
create or replace function private.fixture_auto(ko timestamptz, tent boolean, st text) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('kickoff', to_char(ko at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'tentative', coalesce(tent, false), 'status', st);
$$;

create or replace function private.apply_round_json(r smallint, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  ev        jsonb;
  notes     jsonb := '[]'::jsonb;
  n_events  int := 0;
  n_matched int := 0;
  n_fix     int := 0;
  n_res     int := 0;
  n         int;
  h         text;
  a         text;
  fx        public.fixtures%rowtype;
  ko        timestamptz;
  st        text;
  eid       text;
  hs        smallint;
  aws       smallint;
  have      boolean;
  new_ko    timestamptz;
  new_st    text;
  new_eid   text;
  new_ah    smallint;
  new_aa    smallint;
  tent      boolean;
  new_tent  boolean;
  new_auto  jsonb;
  own_ko    timestamptz;   -- elle ayarlanan saat/durum (manual)
  own_tent  boolean;
  own_st    text;
  day       date;
  placeholder boolean;
  cur       public.results%rowtype;
  touched   smallint[] := '{}';
  n_prog    int := 0;
begin
  if payload is null or jsonb_typeof(payload) <> 'object' then
    return jsonb_build_object('round', r, 'events', 0, 'matched', 0, 'fixtures_updated', 0,
                              'results_written', 0, 'notes', jsonb_build_array('yanıt nesne değil'));
  end if;
  if jsonb_typeof(payload->'events') is distinct from 'array' then
    return jsonb_build_object('round', r, 'events', 0, 'matched', 0, 'fixtures_updated', 0,
                              'results_written', 0, 'notes', jsonb_build_array('olay yok'));
  end if;

  perform private.stamp_locks();

  select count(*) >= 3
         and count(distinct coalesce(nullif(btrim(coalesce(e->>'strTimestamp', '')), ''),
                                     coalesce(e->>'dateEvent', '') || 'T' || coalesce(e->>'strTime', ''))) = 1
    into placeholder
    from jsonb_array_elements(payload->'events') e
   where jsonb_typeof(e) = 'object';

  for ev in select e from jsonb_array_elements(payload->'events') e loop
    n_events := n_events + 1;
    if jsonb_typeof(ev) <> 'object' then
      notes := notes || to_jsonb('olay nesne değil'::text);
      continue;
    end if;

    select t.name into h from public.teams t where t.tsdb_id = ev->>'idHomeTeam';
    select t.name into a from public.teams t where t.tsdb_id = ev->>'idAwayTeam';
    if h is null or a is null then
      notes := notes || to_jsonb(format('bilinmeyen takım: %s (%s) - %s (%s)',
        coalesce(ev->>'strHomeTeam', '?'), coalesce(ev->>'idHomeTeam', '?'),
        coalesce(ev->>'strAwayTeam', '?'), coalesce(ev->>'idAwayTeam', '?')));
      continue;
    end if;

    select * into fx from public.fixtures f where f.home = h and f.away = a;
    if not found then
      notes := notes || to_jsonb(format('fikstürde yok: %s - %s', h, a));
      continue;
    end if;
    n_matched := n_matched + 1;
    if fx.manual then
      -- aşağıdaki hesap otomatiğin son bildiği değerler üzerinden yürür; elle girilenler sonda geri konur
      own_ko := fx.kickoff; own_tent := fx.kickoff_tentative; own_st := fx.status;
      fx.kickoff := (fx.auto_state->>'kickoff')::timestamptz;
      fx.kickoff_tentative := coalesce((fx.auto_state->>'tentative')::boolean, false);
      fx.status := fx.auto_state->>'status';
    end if;
    if not fx.week = any(touched) then
      touched := touched || fx.week;
    end if;
    if fx.week <> r then
      notes := notes || to_jsonb(format('%s - %s %s. haftada (istenen %s)', h, a, fx.week, r));
    end if;

    ko   := private.tsdb_kickoff(ev);
    tent := coalesce(placeholder, false);
    if ko is null then
      day := private.tsdb_day(ev);
      if day is not null and (fx.kickoff is null or fx.kickoff_tentative) then
        ko := (day::text || 'T00:00:00+03:00')::timestamptz;
        tent := true;
      end if;
    end if;
    st   := nullif(btrim(coalesce(ev->>'strStatus', '')), '');
    eid  := nullif(btrim(coalesce(ev->>'idEvent', '')), '');
    hs   := private.tsdb_score(ev->>'intHomeScore');
    aws  := private.tsdb_score(ev->>'intAwayScore');
    have := hs is not null and aws is not null;

    if eid is not null and exists (select 1 from public.fixtures f
                                   where f.tsdb_event_id = eid and (f.week, f.idx) <> (fx.week, fx.idx)) then
      notes := notes || to_jsonb(format('olay kimliği başka maçta: %s', eid));
      eid := null;
    end if;

    new_ko  := coalesce(ko, fx.kickoff);
    new_tent := case when ko is not null then tent else fx.kickoff_tentative end;
    new_st  := coalesce(st, fx.status);
    new_eid := coalesce(eid, fx.tsdb_event_id);
    new_ah  := case when have then hs else fx.api_home end;
    new_aa  := case when have then aws else fx.api_away end;
    new_auto := fx.auto_state;
    if fx.manual then
      new_auto := private.fixture_auto(new_ko, new_tent, new_st);
      new_ko := own_ko; new_tent := own_tent; new_st := own_st;
      fx.kickoff := own_ko; fx.kickoff_tentative := own_tent; fx.status := own_st;
    end if;

    if (new_ko, new_tent, new_st, new_eid, new_ah, new_aa, new_auto)
       is distinct from (fx.kickoff, fx.kickoff_tentative, fx.status, fx.tsdb_event_id, fx.api_home, fx.api_away, fx.auto_state) then
      update public.fixtures f
         set kickoff = new_ko, kickoff_tentative = new_tent, status = new_st, tsdb_event_id = new_eid, auto_state = new_auto,
             api_home = new_ah, api_away = new_aa,
             api_seen_at = case when (new_ah, new_aa) is distinct from (fx.api_home, fx.api_away)
                                then now() else f.api_seen_at end
       where f.week = fx.week and f.idx = fx.idx;
      n_fix := n_fix + 1;
    end if;

    if st in ('FT', 'AET', 'PEN') and have then
      select * into cur from public.results x where x.week = fx.week and x.idx = fx.idx;
      if not found then
        insert into public.results (week, idx, home, away, source)
        values (fx.week, fx.idx, hs, aws, 'api')
        on conflict (week, idx) do nothing;
        get diagnostics n = row_count;
        n_res := n_res + n;
      elsif cur.source = 'api' then
        if (cur.home, cur.away) is distinct from (hs, aws) then
          update public.results x set home = hs, away = aws
           where x.week = fx.week and x.idx = fx.idx and x.source = 'api';
          get diagnostics n = row_count;
          n_res := n_res + n;
        end if;
      elsif (cur.home, cur.away) is distinct from (hs, aws) then
        notes := notes || to_jsonb(format('çakışma %s - %s: elle %s-%s, API %s-%s',
          h, a, coalesce(cur.home::text, '?'), coalesce(cur.away::text, '?'), hs, aws));
      end if;
    end if;
  end loop;

  for i in 1 .. coalesce(array_length(touched, 1), 0) loop
    if private.mark_program(touched[i]) then
      n_prog := n_prog + 1;
    end if;
  end loop;

  return jsonb_build_object('round', r, 'events', n_events, 'matched', n_matched,
                            'fixtures_updated', n_fix, 'results_written', n_res, 'programs', n_prog, 'notes', notes);
end $$;

-- Haftanın sayılan son isteği: başarılı ya da bekleyen istekler; başarısız istek (ör. 1015) yalnız 10 dk sayılır
-- (hata sonrası 10 dk bekle, sonra yeniden dene).
create or replace function private.last_fetch_at(w smallint, t timestamptz) returns timestamptz
language sql stable set search_path = '' as $$
  select max(l.requested_at) from private.fetch_log l
   where l.round = w and l.kind = 'round' and l.requested_at <= t
     and (l.ok is distinct from false or l.requested_at > t - interval '10 minutes');
$$;

-- Bir sonraki çekilecek hafta (yoksa null). Saf: yalnız fixtures/results/private.fetch_log'a ve verilen saate bakar.
-- Öncelik:
--   (1) başlama + 105 dk geçmiş (en çok 3 gün önce), sonucu olmayan, ertelenmemiş maçı olan hafta; son istek ≥ 10 dk önce
--   (2) kickoff'u bilinmeyen maçı olan hafta (ilk doldurma); hiç istenmemiş ya da son istek ≥ 6 saat önce.
--       Sıra: tahmini güncel haftaya yakınlık (bilinen en yakın maçın haftası + geçen hafta sayısı); hiçbir saat
--       bilinmiyorsa 1. haftadan başlar. Böylece oynanmakta olan hafta ilk birkaç istekte gelir.
--   (3) önümüzdeki 10 gün içindeki maçların haftası; son istek ≥ 6 saat önce
--   (4) herhangi bir hafta; son istek ≥ 7 gün önce (en eski önce)
-- "Son istek" = private.last_fetch_at (başarısız istek yalnız 10 dk sayılır).
-- Öncelik (1) tek başına (pick_job sonuç isteğini gol isteğinden önce sorar).
create or replace function private.pick_round_urgent(now timestamptz) returns smallint
language sql stable set search_path = '' as $$
  select f.week
    from public.fixtures f
   where f.kickoff is not null
     and f.kickoff + interval '105 minutes' <= pick_round_urgent.now
     and f.kickoff > pick_round_urgent.now - interval '3 days'
     and coalesce(f.status, '') not in ('PST', 'CANC', 'ABD', 'Match Postponed', 'Match Cancelled')
     and not exists (select 1 from public.results x
                      where x.week = f.week and x.idx = f.idx and x.home is not null and x.away is not null)
     and coalesce(private.last_fetch_at(f.week, pick_round_urgent.now), '-infinity')
         <= pick_round_urgent.now - interval '10 minutes'
   order by f.kickoff, f.week
   limit 1;
$$;

create or replace function private.pick_round(now timestamptz) returns smallint
language plpgsql stable set search_path = '' as $$
declare
  t timestamptz := pick_round.now;
  w smallint;
  est int := 1;
begin
  -- (1)
  w := private.pick_round_urgent(t);
  if w is not null then return w; end if;

  -- (2)
  select greatest(1, least(34, k.week + round(extract(epoch from (t - k.kickoff)) / (7 * 86400))::int))
    into est
    from public.fixtures k
   where k.kickoff is not null
   order by abs(extract(epoch from (k.kickoff - t))), k.week
   limit 1;
  est := coalesce(est, 1);
  select f.week into w
    from public.fixtures f
   where f.kickoff is null
     and coalesce(private.last_fetch_at(f.week, t), '-infinity')
         <= t - interval '6 hours'
   order by abs(f.week - est), f.week
   limit 1;
  if w is not null then return w; end if;

  -- (3)
  select f.week into w
    from public.fixtures f
   where f.kickoff > t and f.kickoff <= t + interval '10 days'
     and coalesce(private.last_fetch_at(f.week, t), '-infinity')
         <= t - interval '6 hours'
   order by f.kickoff, f.week
   limit 1;
  if w is not null then return w; end if;

  -- (4)
  select wk.week into w
    from public.weeks wk
   where coalesce(private.last_fetch_at(wk.week, t), '-infinity') <= t - interval '7 days'
   order by private.last_fetch_at(wk.week, t) nulls first, wk.week
   limit 1;
  return w;
end $$;

-- Bu tick'in tek isteği: (kind, round, event_id) ya da satırsız. Sıra: (1) sonucu beklenen hafta (pick_round_urgent),
-- (2) golleri eksik bitmiş maç (private.pick_timeline, 85_goals.sql; yoksa atlanır), (3) pick_round'un geri kalanı.
create or replace function private.pick_job(now timestamptz)
returns table (kind text, round smallint, event_id text)
language plpgsql stable set search_path = '' as $$
declare
  t timestamptz := pick_job.now;
  w smallint;
  e record;
begin
  w := private.pick_round_urgent(t);
  if w is not null then
    return query select 'round'::text, w, null::text;
    return;
  end if;
  begin
    select x.week, x.event_id into e from private.pick_timeline(t) x limit 1;
    if e.event_id is not null then
      return query select 'timeline'::text, e.week, e.event_id;
      return;
    end if;
  exception when undefined_function or undefined_table then
    null;   -- 85_goals.sql uygulanmamış
  end;
  w := private.pick_round(t);
  if w is not null then
    return query select 'round'::text, w, null::text;
  end if;
end $$;

-- Bir fetch_log isteğinin yanıtını işler (sync_tick çağırır; testte doğrudan çağrılır).
-- status null → ağ hatası/zaman aşımı; 200 değilse ya da gövde JSON değilse (ör. "error code: 1015") ok=false.
create or replace function private.process_fetch(p_id bigint, p_status int, p_body text, p_error text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  rnd   smallint;
  knd   text;
  eid   text;
  js    jsonb;
  res   jsonb;
  v_ok   boolean := false;
  v_note text;
begin
  select l.round, l.kind, l.event_id into rnd, knd, eid from private.fetch_log l where l.id = p_id;
  if rnd is null then
    return null;
  end if;

  if p_status is null then
    v_note := left(coalesce(nullif(p_error, ''), 'yanıt yok'), 60);
  elsif p_status <> 200 then
    v_note := left(format('HTTP %s: %s', p_status, btrim(coalesce(p_body, ''), E' \t\r\n')), 60);
  else
    begin
      js := p_body::jsonb;
    exception when others then
      js := null;
    end;
    if js is null then
      v_note := left(btrim(coalesce(p_body, ''), E' \t\r\n'), 60);
    else
      begin
        if knd = 'timeline' then
          res := private.apply_timeline_json(eid, js);
          v_ok := true;
          v_note := left(format('gol: %s maç %s, %s yeni', eid, coalesce(res->>'match', '?'), coalesce(res->>'inserted', '0'))
                         || coalesce(' · ' || (res->>'note'), ''), 200);
        else
          res := private.apply_round_json(rnd, js);
          v_ok := true;
          v_note := format('%s olay, %s eşleşti, %s maç güncellendi, %s sonuç',
                         res->>'events', res->>'matched', res->>'fixtures_updated', res->>'results_written');
          if jsonb_array_length(res->'notes') > 0 then
            v_note := left(v_note || ' · ' || (select string_agg(x, ' · ') from jsonb_array_elements_text(res->'notes') x), 1000);
          end if;
        end if;
      exception when others then
        v_ok := false;
        v_note := left('işlenemedi: ' || sqlerrm, 200);
      end;
    end if;
  end if;

  update private.fetch_log l set processed_at = now(), ok = v_ok, note = v_note
   where l.id = p_id;
  return jsonb_build_object('round', rnd, 'ok', v_ok, 'note', v_note, 'result', res);
end $$;

revoke all on function private.tsdb_score(text), private.tsdb_kickoff(jsonb), private.tsdb_day(jsonb),
                       private.apply_round_json(smallint, jsonb), private.fixture_auto(timestamptz, boolean, text), private.pick_round(timestamptz),
                       private.pick_round_urgent(timestamptz), private.pick_job(timestamptz), private.mark_program(smallint),
                       private.last_fetch_at(smallint, timestamptz),
                       private.process_fetch(bigint, int, text, text)
  from public, anon, authenticated;
-- ======== BİTTİ 20_sync.sql ========

-- ======== BAŞLA 70_game.sql ========
-- 70_game.sql — JOKER ve DERBİ (4. tur) + çarpanlı puan görünümleri.
-- Sıra: 00_schema → 10_seed → 20_sync → 30_push → 40_cron → 50_admin → 60_invite → 70_game → 70_reactions.
-- Var olan bir projeye de uygulanabilir ve yeniden çalıştırılabilir (if not exists / drop if exists); 14. işten beri 00_schema
-- KİLİT bölümünü (public.match_writable) ister ve ardından 80_season uygulanır (admin_set_setting'in güncel hali orada).
-- 16 tools/build-setup.mjs tarafından doldurulur (varsayılan 16).
--
-- Kurallar (js/scoring.js ve supabase/functions/bildirim/logic.ts ile aynı):
--   * Kurallar başlangıç haftası: app_settings 'rules_from_week'. Çarpanlar YALNIZ week >= rules_from_week haftalarda.
--     Önceki haftalar eski siteyle birebir aynı puanlanır. Ayar yoksa 99 (kapalı).
--   * Derbi: iki takım da {Galatasaray, Fenerbahçe, Beşiktaş, Trabzonspor} içinde → ×2.
--   * Joker: oyuncu başına hafta başına en fazla 1 maç → ×2, yalnız derbi olmayan maça.
--   * 10. tur: derbiye joker konmaz (derbi zaten ×2). Yazma politikası ve tetik reddeder (public.joker_on_derby);
--     eski kayıtta derbide joker kalmışsa görünümler joker çarpanını uygulamaz. Çarpan en çok 2.
--   * puan = taban (3/1/0) × çarpan (derbi 2 · joker 2 · değilse 1).
--   * Joker kilidi: mevcut joker maçı kilitliyse o haftanın jokeri artık değişmez (taşınamaz, silinemez);
--     kilitli maça joker konamaz (admin yeniden açtıysa yazılır: public.match_writable, 14. iş). Başkasının jokeri, joker maçı kilitlenince görünür; admin hepsini görür.

-- ---------- AYARLAR ----------

create table if not exists public.app_settings (
  key        text primary key check (key ~ '^[a-z_]{1,40}$'),
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  constraint app_settings_rules_from_week
    check (key <> 'rules_from_week' or private.json_int_problem(value, 1, 99, false) is null)
);

alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
grant select on public.app_settings to authenticated;
drop policy if exists app_settings_read on public.app_settings;
create policy app_settings_read on public.app_settings for select to authenticated using (true);
-- yazma yalnız admin_set_setting RPC'siyle (politika yok)

insert into public.app_settings (key, value) values ('rules_from_week', '16'::jsonb)
  on conflict (key) do nothing;

-- Çarpanların başladığı hafta; ayar yoksa ya da bozuksa 99 (kapalı).
create or replace function public.rules_from_week() returns smallint
language sql stable security definer set search_path = '' as $$
  select coalesce((select (s.value #>> '{}')::smallint from public.app_settings s
                    where s.key = 'rules_from_week' and private.json_int_problem(s.value, 1, 99, false) is null),
                  99::smallint);
$$;

-- Derbi: iki takım da büyük dörtten.
create or replace function public.is_derby(home text, away text) returns boolean
language sql immutable set search_path = '' as $$
  select home is distinct from away
     and home in ('Galatasaray', 'Fenerbahçe', 'Beşiktaş', 'Trabzonspor')
     and away in ('Galatasaray', 'Fenerbahçe', 'Beşiktaş', 'Trabzonspor');
$$;

-- Ayar yazma (yalnız admin). Bilinen ayarlar: rules_from_week (1-99 tam sayı; 99 = kapalı).
-- 80_season.sql bu fonksiyonu yeni ayarlarla (season_lock_at, relegation_count) yeniden tanımlar.
create or replace function public.admin_set_setting(p_key text, p_value jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  if p_key = 'rules_from_week' then
    if private.json_int_problem(p_value, 1, 99, false) is not null then
      raise exception 'rules_from_week 1-99 arası tam sayı olmalı' using errcode = '22023';
    end if;
  else
    raise exception 'bilinmeyen ayar' using errcode = '22023';
  end if;
  insert into public.app_settings (key, value, updated_at) values (p_key, p_value, now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  return p_value;
end $$;

-- Bu maça joker konamaz mı (10. tur): kurallar o haftada geçerli ve maç derbi (public.is_derby + rules_from_week).
-- Kurallar öncesi haftaya joker zaten yazılamaz (politikada week >= rules_from_week).
create or replace function public.joker_on_derby(p_week smallint, p_idx smallint) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_week >= public.rules_from_week()
     and exists (select 1 from public.fixtures f
                  where f.week = p_week and f.idx = p_idx and public.is_derby(f.home, f.away));
$$;

revoke all on function public.rules_from_week(), public.is_derby(text, text), public.admin_set_setting(text, jsonb),
  public.joker_on_derby(smallint, smallint)
  from public, anon, authenticated;
grant execute on function public.rules_from_week(), public.is_derby(text, text), public.admin_set_setting(text, jsonb),
  public.joker_on_derby(smallint, smallint)
  to authenticated;

-- ---------- JOKER ----------

create table if not exists public.jokers (
  player_id  smallint not null references public.players(id) on delete cascade,
  week       smallint not null,
  idx        smallint not null,
  updated_at timestamptz not null default now(),
  primary key (player_id, week),                       -- haftada tek joker
  foreign key (week, idx) references public.fixtures(week, idx)
);

-- Savunma katmanı (RLS'ye ek): tarayıcıdan gelen değişiklikte eski satırın maçı kilitliyse joker değişmez;
-- oyuncu/hafta değiştirilemez (taşıma yalnız aynı hafta içinde, idx ile); derbiye joker konmaz (10. tur).
-- Sunucu fonksiyonları etkilenmez.
-- Bilerek security definer DEĞİL: current_user çağıranın rolüdür.
create or replace function public.jokers_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE' then
    if new.player_id <> old.player_id or new.week <> old.week then
      raise exception 'joker başka haftaya taşınamaz' using errcode = '42501';
    end if;
    if new.idx <> old.idx and not public.match_writable(old.week, old.idx) then
      raise exception 'joker maçı kilitli' using errcode = '42501';
    end if;
    new.updated_at := now();
  elsif tg_op = 'DELETE' then
    if not public.match_writable(old.week, old.idx) then
      raise exception 'joker maçı kilitli' using errcode = '42501';
    end if;
    return old;
  end if;
  if not public.match_writable(new.week, new.idx) then
    raise exception 'maç kilitli' using errcode = '42501';
  end if;
  if public.joker_on_derby(new.week, new.idx) then
    raise exception 'derbi zaten ×2, joker konmaz' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function public.jokers_guard() from public, anon, authenticated;
drop trigger if exists jokers_guard on public.jokers;
create trigger jokers_guard before insert or update or delete on public.jokers
  for each row execute function public.jokers_guard();

alter table public.jokers enable row level security;
revoke all on public.jokers from anon, authenticated;
grant select, insert, update, delete on public.jokers to authenticated;

drop policy if exists jokers_read on public.jokers;
drop policy if exists jokers_own_insert on public.jokers;
drop policy if exists jokers_own_update on public.jokers;
drop policy if exists jokers_own_delete on public.jokers;
create policy jokers_read on public.jokers for select to authenticated
  using (player_id = public.my_player_id()
         or public.is_admin()
         or (public.match_locked(week, idx) and public.is_member()));
create policy jokers_own_insert on public.jokers for insert to authenticated
  with check (player_id = public.my_player_id() and week >= public.rules_from_week()
              and public.match_writable(week, idx) and not public.joker_on_derby(week, idx));
-- using: eski satırın maçı yazılabilir (derbideki eski joker taşınabilir) · with check: yeni maç kilitsiz ve derbi değil
create policy jokers_own_update on public.jokers for update to authenticated
  using      (player_id = public.my_player_id() and public.match_writable(week, idx))
  with check (player_id = public.my_player_id() and week >= public.rules_from_week()
              and public.match_writable(week, idx) and not public.joker_on_derby(week, idx));
create policy jokers_own_delete on public.jokers for delete to authenticated
  using (player_id = public.my_player_id() and public.match_writable(week, idx));

-- jokers Realtime yayınında DEĞİL: DELETE olayları RLS'siz yayılır ((oyuncu, hafta) bilgisi kilitten önce sızmasın).

-- ---------- PUANLAR (her sorguda hesaplanır; 00_schema.sql'deki eski tanımların yerine) ----------
-- security_invoker: görünümler okuyanın yetkisiyle çalışır. Puanlanan tahminin sonucu girildiğinden maç kilitli;
-- joker bu maçtaysa joker satırı da herkese görünür, başka (kilitsiz) maçtaysa görünmez ama zaten bu maçı etkilemez.
-- Böylece puan tablosu herkeste aynı çıkar. Derbide joker çarpanı uygulanmaz (10. tur; çarpan en çok 2).

drop view if exists public.week_points;
drop view if exists public.match_points;

create view public.match_points with (security_invoker = true) as
select x.player_id, x.week, x.idx, x.kind,
       x.base                                                   as base_points,
       (x.dm * x.jm)::int                                       as mult,
       (x.base * x.dm * x.jm)::int                              as points,
       (x.dm = 2)                                               as derby,
       (x.jm = 2)                                               as joker,
       (x.base * (x.dm - 1))::int                               as derby_points,  -- derbi çarpanının eklediği
       (x.base * (x.jm - 1))::int                               as joker_points   -- jokerin eklediği (derbide 0)
from (
  select p.player_id, p.week, p.idx, k.kind,
         case k.kind when 'exact' then 3 when 'outcome' then 1 else 0 end as base,
         case when p.week >= s.rfw and public.is_derby(f.home, f.away) then 2 else 1 end as dm,
         case when p.week >= s.rfw and j.idx = p.idx and not public.is_derby(f.home, f.away) then 2 else 1 end as jm
  from public.predictions p
  join public.results r on r.week = p.week and r.idx = p.idx
  join public.fixtures f on f.week = p.week and f.idx = p.idx
  left join public.jokers j on j.player_id = p.player_id and j.week = p.week
  cross join (select public.rules_from_week() as rfw) s
  cross join lateral (
    select case when p.home = r.home and p.away = r.away then 'exact'
                when sign(p.home - p.away) = sign(r.home - r.away) then 'outcome'
                else 'wrong' end as kind
  ) k
  where p.home is not null and p.away is not null
    and r.home is not null and r.away is not null
) x;

create view public.week_points with (security_invoker = true) as
select player_id, week,
       sum(points)::int                              as points,        -- çarpanlı
       count(*) filter (where kind = 'exact')::int   as exact,
       count(*) filter (where kind = 'outcome')::int as outcome,
       count(*) filter (where kind = 'wrong')::int   as wrong,
       count(*)::int                                 as played,
       sum(base_points)::int                         as base_points,   -- çarpansız (eski site)
       sum(derby_points)::int                        as derby_points,
       sum(joker_points)::int                        as joker_points
from public.match_points
group by player_id, week;

revoke all on public.match_points, public.week_points from anon, authenticated;
grant select on public.match_points, public.week_points to authenticated;
-- ======== BİTTİ 70_game.sql ========

-- ======== BAŞLA 80_season.sql ========
-- 80_season.sql — 5. tur: sezon ayarları, sonuç kaydı ve uyarıları, sezon tahmini, devre dondurma.
-- Sıra: 00_schema → 10_seed → 20_sync → 30_push → 40_cron → 50_admin → 60_invite → 70_game → 70_reactions → 80_season.
-- Var olan bir projeye de tek başına uygulanabilir ve yeniden çalıştırılabilir (if not exists / or replace / drop if exists).
--
-- Kurallar (js/store.js, js/lock.js, js/stats-season.js ile aynı):
--   * Sezon: '2026-27' (public.current_season()). Yeni tabloların hepsinde season sütunu var; Mayıs'ta göç gerekmez.
--   * Ayarlar (app_settings, yazma yalnız admin_set_setting): season_lock_at (ISO zaman, varsayılan 2027-01-15 12:00 TSİ),
--     relegation_count (1-6, varsayılan 3), 13. iş: close_mode ("hafta" | "mac", varsayılan "hafta") ve close_before_min
--     (0/15/30/60/120/180, varsayılan 60) — tahmin kapanışı (00_schema.sql KİLİT bölümü). Kilit geçtikten sonra season_lock_at ileri alınamaz (tahminler bir kez
--     herkese açıldıysa yeniden yazılamaz; maç kilidindeki "yapışkan kilit" ile aynı düşünce).
--   * Sonuç kaydı (result_log): results'a her yazma (ekleme, değişiklik, silme) tetikleyiciyle kaydedilir: kim (auth.uid();
--     sunucu/cron için boş), kaynak, eski ve yeni skor, zaman. Tarayıcı tabloyu okuyamaz; admin_result_log() RPC'si.
--   * Sonuç uyarıları (admin_result_warnings): başlama + 105 dk + 6 saat geçmiş, sonucu olmayan maç ("gecikti");
--     başlama üstünden 3 gün geçmiş, sonucu yok: otomatik takip bitti, elle girilmeli ("takip_bitti").
--     Ertelenen/iptal maç uyarı vermez. Saati kesin olmayan maç "gecikti" vermez (yer tutucu saat), "takip_bitti" verir.
--   * Sezon tahmini (season_picks): şampiyon (1 takım), ilk 4 (4 takım, sıra önemsiz), düşenler (relegation_count takım).
--     Sahip yazar; season_lock_at'ten sonra yazılamaz; kilitten önce başkası (admin hariç) okuyamaz.
--     Nihai cevabı admin girer (season_answers). Puan (season_points görünümü): şampiyon 10, ilk 4'te bilinen her takım 3,
--     düşen bilinen her takım 3. ANA TOPLAMA EKLENMEZ (ayrı "Sezon Tahmini" yan yarışı).
--   * Devre dondurma (private.freeze_half): 18. haftanın ilk maçı kilitlenince (başladı, son saat ya da sonuç) bir kez
--     app_settings 'half_freeze' yazılır: 1-17. haftaların, dondurma anından ÖNCE başlamış maçlarıyla puanlar (oyuncular
--     ve Robot). Sonuçlar dondurma anındaki halleriyle sayılır (result_log'dan; cron geç çalışsa da arada gelen sonuç ya da
--     düzeltme girmez). Sonradan gelen sonuç (ertelenen maç, geç skor, düzeltme) devre şampiyonunu ve Kış Kupası kurasını
--     değiştirmez; ana tabloya işler. 40_cron.sql'deki sync_tick her 5 dakikada çağırır.
--     Yeniden dondurmak (yanlışlık): SQL Editor'de  delete from public.app_settings where key = 'half_freeze';

-- ---------- SEZON ----------

create or replace function public.current_season() returns text
language sql immutable set search_path = '' as $$
  select '2026-27'::text;
$$;

-- ---------- AYARLAR ----------

-- JSON değer zaman damgası dizgesi mi (saat dilimli ISO)? Uygunsa null, değilse sebep.
create or replace function private.json_ts_problem(v jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare
  t timestamptz;
begin
  if v is null or jsonb_typeof(v) <> 'string' then
    return 'dizge değil';
  end if;
  if (v #>> '{}') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
    return 'ISO zaman değil';
  end if;
  begin
    t := (v #>> '{}')::timestamptz;
  exception when others then
    return 'geçersiz zaman';
  end;
  if t < '2020-01-01'::timestamptz or t > '2100-01-01'::timestamptz then
    return 'aralık dışı';
  end if;
  return null;
end $$;

revoke all on function private.json_ts_problem(jsonb) from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'app_settings_season_lock_at') then
    alter table public.app_settings add constraint app_settings_season_lock_at
      check (key <> 'season_lock_at' or private.json_ts_problem(value) is null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'app_settings_relegation_count') then
    alter table public.app_settings add constraint app_settings_relegation_count
      check (key <> 'relegation_count' or private.json_int_problem(value, 1, 6, false) is null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'app_settings_half_freeze') then
    alter table public.app_settings add constraint app_settings_half_freeze
      check (key <> 'half_freeze' or jsonb_typeof(value) = 'object');
  end if;
  -- 13. iş: tahmin kapanışı (00_schema.sql KİLİT bölümü public.close_mode / public.close_before okur)
  if not exists (select 1 from pg_constraint where conname = 'app_settings_close_mode') then
    alter table public.app_settings add constraint app_settings_close_mode
      check (key <> 'close_mode' or value in ('"hafta"'::jsonb, '"mac"'::jsonb));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'app_settings_close_before_min') then
    alter table public.app_settings add constraint app_settings_close_before_min
      check (key <> 'close_before_min' or value in ('0'::jsonb, '15'::jsonb, '30'::jsonb, '60'::jsonb, '120'::jsonb, '180'::jsonb));
  end if;
  -- ayar değişince açık sitelere haber gitsin (Realtime; okuma politikası zaten herkese açık)
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'app_settings') then
    alter publication supabase_realtime add table public.app_settings;
  end if;
end $$;

-- Kurulum varsayılanları: kapanış bugünkü kural (haftanın ilk maçından 1 saat önce, hepsi birden).
insert into public.app_settings (key, value) values
  ('season_lock_at', '"2027-01-15T12:00:00+03:00"'::jsonb),
  ('relegation_count', '3'::jsonb),
  ('close_mode', '"hafta"'::jsonb),
  ('close_before_min', '60'::jsonb)
  on conflict (key) do nothing;

-- Sezon tahminlerinin kilitlendiği an; ayar yoksa ya da bozuksa varsayılan.
create or replace function public.season_lock_at() returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce((select (s.value #>> '{}')::timestamptz from public.app_settings s
                    where s.key = 'season_lock_at' and private.json_ts_problem(s.value) is null),
                  '2027-01-15T12:00:00+03:00'::timestamptz);
$$;

-- Düşen takım sayısı (1-6); ayar yoksa ya da bozuksa 3.
create or replace function public.relegation_count() returns smallint
language sql stable security definer set search_path = '' as $$
  select coalesce((select (s.value #>> '{}')::smallint from public.app_settings s
                    where s.key = 'relegation_count' and private.json_int_problem(s.value, 1, 6, false) is null),
                  3::smallint);
$$;

-- Ayar yazma (yalnız admin). 70_game.sql'deki tanımın yerine geçer (bütün bilinen ayarlar burada).
--   rules_from_week   1-99 tam sayı (99 = kapalı)
--   season_lock_at    saat dilimli ISO zaman dizgesi; kilit geçtiyse ileri alınamaz
--   relegation_count  1-6 tam sayı
--   close_mode        "hafta" | "mac" (13. iş)
--   close_before_min  0 | 15 | 30 | 60 | 120 | 180 (13. iş)
--   close_rule        {"close_mode": …, "close_before_min": …} (13. iş; ikisi ya da biri): iki ayarı TEK damgayla birlikte yazar
--                     (Admin > Tahmin kapanışı "Kaydet"; ara bir kuralla damga basılmasın). Kendisi saklanmaz.
-- Kapanış ayarı değişmeden ÖNCE o an kilitli bütün maçlar damgalanır (private.stamp_locks): değişiklik geriye dönük kilit
-- açmaz (başkalarının tahmini bir kez göründüyse o maç yeniden tahmine açılmaz).
-- half_freeze yalnız sunucu tarafından yazılır (private.freeze_half). Değişiklikler admin_log'a tetikle yazılır (90_admin.sql).
create or replace function public.admin_set_setting(p_key text, p_value jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  if p_key = 'rules_from_week' then
    if private.json_int_problem(p_value, 1, 99, false) is not null then
      raise exception 'rules_from_week 1-99 arası tam sayı olmalı' using errcode = '22023';
    end if;
  elsif p_key = 'season_lock_at' then
    if private.json_ts_problem(p_value) is not null then
      raise exception 'season_lock_at saat dilimli ISO zaman olmalı' using errcode = '22023';
    end if;
    if now() >= public.season_lock_at() and (p_value #>> '{}')::timestamptz > now() then
      raise exception 'sezon tahminleri kilitlendi; yeniden açılamaz' using errcode = '22023';
    end if;
  elsif p_key = 'relegation_count' then
    if private.json_int_problem(p_value, 1, 6, false) is not null then
      raise exception 'relegation_count 1-6 arası tam sayı olmalı' using errcode = '22023';
    end if;
  elsif p_key = 'close_mode' then
    if p_value is null or p_value not in ('"hafta"'::jsonb, '"mac"'::jsonb) then
      raise exception 'close_mode "hafta" ya da "mac" olmalı' using errcode = '22023';
    end if;
    perform private.stamp_locks();
  elsif p_key = 'close_before_min' then
    if p_value is null or p_value not in ('0'::jsonb, '15'::jsonb, '30'::jsonb, '60'::jsonb, '120'::jsonb, '180'::jsonb) then
      raise exception 'close_before_min 0, 15, 30, 60, 120 ya da 180 olmalı' using errcode = '22023';
    end if;
    perform private.stamp_locks();
  elsif p_key = 'close_rule' then
    if p_value is null or jsonb_typeof(p_value) <> 'object'
       or not (p_value ? 'close_mode' or p_value ? 'close_before_min')
       or exists (select 1 from jsonb_object_keys(p_value) k where k not in ('close_mode', 'close_before_min')) then
      raise exception 'close_rule {close_mode, close_before_min} nesnesi olmalı' using errcode = '22023';
    end if;
    if p_value ? 'close_mode' and p_value->'close_mode' not in ('"hafta"'::jsonb, '"mac"'::jsonb) then
      raise exception 'close_mode "hafta" ya da "mac" olmalı' using errcode = '22023';
    end if;
    if p_value ? 'close_before_min'
       and p_value->'close_before_min' not in ('0'::jsonb, '15'::jsonb, '30'::jsonb, '60'::jsonb, '120'::jsonb, '180'::jsonb) then
      raise exception 'close_before_min 0, 15, 30, 60, 120 ya da 180 olmalı' using errcode = '22023';
    end if;
    perform private.stamp_locks();
    insert into public.app_settings (key, value, updated_at)
      select k, p_value->k, now() from unnest(array['close_mode', 'close_before_min']) k where p_value ? k
      on conflict (key) do update set value = excluded.value, updated_at = now();
    return p_value;
  else
    raise exception 'bilinmeyen ayar' using errcode = '22023';
  end if;
  insert into public.app_settings (key, value, updated_at) values (p_key, p_value, now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  return p_value;
end $$;

revoke all on function public.current_season(), public.season_lock_at(), public.relegation_count(),
                       public.admin_set_setting(text, jsonb)
  from public, anon, authenticated;
grant execute on function public.current_season(), public.season_lock_at(), public.relegation_count(),
                          public.admin_set_setting(text, jsonb)
  to authenticated;

-- ---------- SONUÇ KAYDI ----------

create table if not exists public.result_log (
  id         bigint generated always as identity primary key,
  season     text not null default '2026-27',
  week       smallint not null,
  idx        smallint not null,
  op         text not null check (op in ('insert', 'update', 'delete')),
  old_home   smallint,
  old_away   smallint,
  new_home   smallint,
  new_away   smallint,
  old_source text,
  new_source text,
  actor      uuid,                                   -- auth.uid(); boş = sunucu (otomatik sonuç, eski veri aktarımı değil)
  at         timestamptz not null default now()
);

create index if not exists result_log_at_idx on public.result_log (at desc, id desc);

alter table public.result_log enable row level security;
revoke all on public.result_log from anon, authenticated;
-- politika yok: yalnız admin_result_log() ile okunur, yalnız tetikleyici yazar

-- results'a her yazma bir satır. Değişmeyen güncelleme (aynı skor ve kaynak) yazılmaz.
create or replace function private.log_result() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid;
begin
  begin
    uid := auth.uid();
  exception when others then
    uid := null;
  end;
  if tg_op = 'INSERT' then
    insert into public.result_log (week, idx, op, new_home, new_away, new_source, actor)
    values (new.week, new.idx, 'insert', new.home, new.away, new.source, uid);
  elsif tg_op = 'UPDATE' then
    if (old.home, old.away, old.source) is not distinct from (new.home, new.away, new.source) then
      return null;
    end if;
    insert into public.result_log (week, idx, op, old_home, old_away, old_source, new_home, new_away, new_source, actor)
    values (new.week, new.idx, 'update', old.home, old.away, old.source, new.home, new.away, new.source, uid);
  else
    insert into public.result_log (week, idx, op, old_home, old_away, old_source, actor)
    values (old.week, old.idx, 'delete', old.home, old.away, old.source, uid);
  end if;
  return null;
end $$;

revoke all on function private.log_result() from public, anon, authenticated;
drop trigger if exists results_log on public.results;
create trigger results_log after insert or update or delete on public.results
  for each row execute function private.log_result();

-- Admin: son sonuç kayıtları (en yeni önce). actor: oyuncu adı, 'Admin' ya da null (sunucu: otomatik sonuç).
create or replace function public.admin_result_log(p_limit int default 20)
returns table (id bigint, week smallint, idx smallint, home text, away text, op text,
               old_home smallint, old_away smallint, new_home smallint, new_away smallint,
               old_source text, new_source text, actor text, at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    select l.id, l.week, l.idx, f.home, f.away, l.op, l.old_home, l.old_away, l.new_home, l.new_away,
           l.old_source, l.new_source,
           case when l.actor is null then null
                else coalesce((select p.name from public.players p where p.user_id = l.actor),
                              case when exists (select 1 from public.admins a where a.user_id = l.actor) then 'Admin' end,
                              'Bilinmeyen') end,
           l.at
      from public.result_log l
      left join public.fixtures f on f.week = l.week and f.idx = l.idx
     order by l.at desc, l.id desc
     limit greatest(1, least(coalesce(p_limit, 20), 200));
end $$;

-- Admin: sonuç uyarıları (kickoff sırasıyla).
--   gecikti:     başlama + 105 dk + 6 saat geçti, sonuç yok (son 3 gün içinde; saat kesin)
--   takip_bitti: başlama üstünden 3 gün geçti, sonuç yok: otomatik takip bitti, elle gir
create or replace function public.admin_result_warnings()
returns table (week smallint, idx smallint, home text, away text, kickoff timestamptz, kind text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    select f.week, f.idx, f.home, f.away, f.kickoff,
           case when f.kickoff <= now() - interval '3 days' then 'takip_bitti' else 'gecikti' end
      from public.fixtures f
     where f.kickoff is not null
       and coalesce(f.status, '') not in ('PST', 'CANC', 'ABD', 'Match Postponed', 'Match Cancelled', 'Match Abandoned')
       and not exists (select 1 from public.results x
                        where x.week = f.week and x.idx = f.idx and x.home is not null and x.away is not null)
       and (f.kickoff <= now() - interval '3 days'
            or (not f.kickoff_tentative and f.kickoff + interval '105 minutes' + interval '6 hours' <= now()))
     order by f.kickoff, f.week, f.idx;
end $$;

revoke all on function public.admin_result_log(int), public.admin_result_warnings() from public, anon, authenticated;
grant execute on function public.admin_result_log(int), public.admin_result_warnings() to authenticated;

-- ---------- SEZON TAHMİNİ ----------

create table if not exists public.season_picks (
  season     text not null default '2026-27',
  player_id  smallint not null references public.players(id) on delete cascade,
  question   text not null check (question in ('champion', 'top4', 'relegated')),
  teams      text[] not null check (cardinality(teams) between 1 and 6),
  updated_at timestamptz not null default now(),
  primary key (season, player_id, question)
);

create table if not exists public.season_answers (
  season     text not null default '2026-27',
  question   text not null check (question in ('champion', 'top4', 'relegated')),
  teams      text[] not null check (cardinality(teams) between 1 and 6),
  updated_at timestamptz not null default now(),
  primary key (season, question)
);

-- Takım listesi doğrulaması (iki tablo): bilinen takımlar, tekrar yok, doğru sayı (şampiyon 1, ilk 4: 4,
-- düşenler: relegation_count). Sayı kuralı yalnız güncel sezonda (eski sezonun satırı kendi kuralıyla yazılmıştı).
create or replace function private.season_teams_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  need int;
begin
  if new.question is null or new.question not in ('champion', 'top4', 'relegated') then
    return new;   -- soru kontrolü tablonun check kısıtında
  end if;
  if exists (select 1 from unnest(new.teams) t where t is null or not exists (select 1 from public.teams x where x.name = t)) then
    raise exception 'bilinmeyen takım' using errcode = '22023';
  end if;
  if (select count(distinct t) from unnest(new.teams) t) <> cardinality(new.teams) then
    raise exception 'aynı takım iki kez' using errcode = '22023';
  end if;
  if new.season = public.current_season() then
    need := case new.question when 'champion' then 1 when 'top4' then 4 else public.relegation_count() end;
    if cardinality(new.teams) <> need then
      raise exception '% için % takım gerekli', new.question, need using errcode = '22023';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

revoke all on function private.season_teams_guard() from public, anon, authenticated;
drop trigger if exists season_picks_guard on public.season_picks;
create trigger season_picks_guard before insert or update on public.season_picks
  for each row execute function private.season_teams_guard();
drop trigger if exists season_answers_guard on public.season_answers;
create trigger season_answers_guard before insert or update on public.season_answers
  for each row execute function private.season_teams_guard();

alter table public.season_picks enable row level security;
alter table public.season_answers enable row level security;
revoke all on public.season_picks, public.season_answers from anon, authenticated;
grant select, insert, update, delete on public.season_picks, public.season_answers to authenticated;

drop policy if exists season_picks_read on public.season_picks;
drop policy if exists season_picks_own_insert on public.season_picks;
drop policy if exists season_picks_own_update on public.season_picks;
drop policy if exists season_picks_own_delete on public.season_picks;
-- okuma: kendi, admin, ya da kilit geçtiyse (ya da eski sezon) bütün üyeler
create policy season_picks_read on public.season_picks for select to authenticated
  using (player_id = public.my_player_id()
         or public.is_admin()
         or (public.is_member() and (season <> public.current_season() or now() >= public.season_lock_at())));
-- yazma: yalnız kendi, yalnız güncel sezon, yalnız kilitten önce
create policy season_picks_own_insert on public.season_picks for insert to authenticated
  with check (player_id = public.my_player_id() and season = public.current_season() and now() < public.season_lock_at());
create policy season_picks_own_update on public.season_picks for update to authenticated
  using      (player_id = public.my_player_id() and season = public.current_season() and now() < public.season_lock_at())
  with check (player_id = public.my_player_id() and season = public.current_season() and now() < public.season_lock_at());
create policy season_picks_own_delete on public.season_picks for delete to authenticated
  using (player_id = public.my_player_id() and season = public.current_season() and now() < public.season_lock_at());

drop policy if exists season_answers_read on public.season_answers;
drop policy if exists season_answers_admin_insert on public.season_answers;
drop policy if exists season_answers_admin_update on public.season_answers;
drop policy if exists season_answers_admin_delete on public.season_answers;
create policy season_answers_read on public.season_answers for select to authenticated using (public.is_member());
create policy season_answers_admin_insert on public.season_answers for insert to authenticated
  with check (public.is_admin());
create policy season_answers_admin_update on public.season_answers for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy season_answers_admin_delete on public.season_answers for delete to authenticated
  using (public.is_admin());

-- season_picks / season_answers Realtime yayınında DEĞİL (DELETE olayları RLS'siz yayılır; gerek de yok).

-- Puanlar (security_invoker: kilitten önce başkasının tahmini görünmez, puanı da görünmez). Yalnız cevabı girilmiş sorular.
drop view if exists public.season_points;
create view public.season_points with (security_invoker = true) as
select pk.season, pk.player_id,
       coalesce(sum(h.hits) filter (where pk.question = 'champion'), 0)::int  as champion_hits,
       coalesce(sum(h.hits) filter (where pk.question = 'top4'), 0)::int      as top4_hits,
       coalesce(sum(h.hits) filter (where pk.question = 'relegated'), 0)::int as relegated_hits,
       coalesce(sum(h.hits * case pk.question when 'champion' then 10 else 3 end), 0)::int as points
from public.season_picks pk
join public.season_answers a on a.season = pk.season and a.question = pk.question
cross join lateral (select count(*)::int as hits from unnest(pk.teams) t where t = any (a.teams)) h
group by pk.season, pk.player_id;

revoke all on public.season_points from anon, authenticated;
grant select on public.season_points to authenticated;

-- ---------- DEVRE DONDURMA ----------
-- 18. haftanın bir maçı kilitliyse ve henüz dondurulmadıysa: dondurma anı F = 18. haftanın kapanış anı (public.week_close_at,
-- geçmişteyse) ya da en erken locked_at (hangisi önceyse; hiçbiri yoksa şimdi). 1-17. haftalarda
-- başlama saati F'den önce (ya da bilinmeyen) ve sonucu girilmiş maçlar sayılır. Dönüş: yazılan anlık görüntü ya da null.
-- Görüntü: {"at": F, "made_at": şimdi, "players": {"<id>": {"points", "exact", "outcome"}}, "robot": {...}}
-- Robot: her maça ev sahibi 1-0, derbi çarpanı (rules_from_week'ten), joker yok (js/stats-extra.js robotBaseline ile aynı).
create or replace function private.freeze_half() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  f    timestamptz;
  rfw  smallint := public.rules_from_week();
  pl   jsonb;
  rb   jsonb;
  snap jsonb;
begin
  if exists (select 1 from public.app_settings s where s.key = 'half_freeze') then
    return null;
  end if;
  if not exists (select 1 from public.fixtures g where g.week = 18 and public.match_locked(g.week, g.idx)) then
    return null;
  end if;
  -- 6. tur: dondurma anı = 18. haftanın kapanışı (week_close_at; ilk maçtan 1 saat önce — 13. iş: ayara göre, "mac" kipinde
  -- ilk maçın kapanışı) ya da daha erken bir kilit damgası
  select least(
           (select c from (select public.week_close_at(18::smallint) c) x where x.c <= now()),
           (select min(g.locked_at) from public.fixtures g where g.week = 18))
    into f;
  f := coalesce(f, now());

  -- Sonuçlar dondurma anındaki halleriyle (cron geç çalışsa da F ile görüntü arasında gelen sonuç / düzeltme sayılmaz):
  -- bir maçın F'den sonraki İLK kaydı (result_log) o andaki değeri eski sütunlarında taşır; F'den sonra kaydı yoksa güncel değer.
  -- Puan match_points (70_game.sql) ile aynı kural (derbide joker çarpanı yok); Robot 1-0, derbi çarpanlı, jokersiz.
  with lg as (
    select distinct on (l.week, l.idx) l.week, l.idx, l.op, l.old_home, l.old_away
      from public.result_log l
     where l.week <= 17 and l.at >= f and l.new_source is distinct from 'legacy'   -- eski site aktarımı geç sonuç değil
     order by l.week, l.idx, l.at, l.id
  ), rf as (
    select x.week, x.idx, x.home, x.away
      from public.results x
     where x.week <= 17 and not exists (select 1 from lg where lg.week = x.week and lg.idx = x.idx)
    union all
    select lg.week, lg.idx, lg.old_home, lg.old_away from lg where lg.op <> 'insert'
  ), hr as (
    select rf.week, rf.idx, rf.home, rf.away,
           case when rf.week >= rfw and public.is_derby(fx.home, fx.away) then 2 else 1 end as dm
      from rf join public.fixtures fx on fx.week = rf.week and fx.idx = rf.idx
     where rf.home is not null and rf.away is not null and (fx.kickoff is null or fx.kickoff < f)
  ), m as (
    select p.player_id, k.kind,
           (case k.kind when 'exact' then 3 when 'outcome' then 1 else 0 end
            * r.dm * case when p.week >= rfw and j.idx = p.idx and r.dm = 1 then 2 else 1 end)::int as points
      from public.predictions p
      join hr r on r.week = p.week and r.idx = p.idx
      left join public.jokers j on j.player_id = p.player_id and j.week = p.week
      cross join lateral (
        select case when p.home = r.home and p.away = r.away then 'exact'
                    when sign(p.home - p.away) = sign(r.home - r.away) then 'outcome'
                    else 'wrong' end as kind
      ) k
     where p.home is not null and p.away is not null
  ), rob as (
    select case when x.home = 1 and x.away = 0 then 'exact'
                when x.home > x.away then 'outcome' else 'wrong' end as kind, x.dm
      from hr x
  )
  select (select jsonb_object_agg(p.id::text, jsonb_build_object(
            'points', coalesce((select sum(m.points) from m where m.player_id = p.id), 0)::int,
            'exact', (select count(*) from m where m.player_id = p.id and m.kind = 'exact')::int,
            'outcome', (select count(*) from m where m.player_id = p.id and m.kind = 'outcome')::int))
            from public.players p),
         (select jsonb_build_object(
            'points', coalesce(sum(case rob.kind when 'exact' then 3 when 'outcome' then 1 else 0 end * rob.dm), 0)::int,
            'exact', count(*) filter (where rob.kind = 'exact')::int,
            'outcome', count(*) filter (where rob.kind = 'outcome')::int)
            from rob)
    into pl, rb;

  snap := jsonb_build_object(
    'at', to_char(f at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'made_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'players', coalesce(pl, '{}'::jsonb),
    'robot', rb);
  insert into public.app_settings (key, value, updated_at) values ('half_freeze', snap, now())
    on conflict (key) do nothing;
  return snap;
end $$;

revoke all on function private.freeze_half() from public, anon, authenticated;
-- ======== BİTTİ 80_season.sql ========

-- ======== BAŞLA 90_admin.sql ========
-- 90_admin.sql — 14. iş: admin'e geniş yetki (kilidi aç/kapat, başkasının tahmini ve jokeri, maç saati, takım, hesap bağlantısı, kayıt).
-- En son uygulanır (00_schema KİLİT bölümü, 20_sync, 60_invite, 70_game, 80_season'a dayanır). Yeniden çalıştırılabilir.
--
-- Kurallar (js/lock.js, js/store.js applyAdmin* ile aynı):
--   * Hepsi yalnız admin (değilse 42501). Geçersiz girdi 22023.
--   * Yeniden açma yalnız YAZMAYI açar (fixtures.reopen_until → public.match_writable); kilit damgası ve görünürlük değişmez.
--     p_started = false iken başlamış/sonuçlanmış maç atlanır; açılan maç başlayınca ya da sonucu gelince kapanır (saat sonradan
--     değişse de; fixtures.reopen_started = false). p_started = true: hepsi süre dolana kadar açık kalır.
--   * Admin'in girdiği tahmin by_admin = true taşır (herkes görür); oyuncu kendisi değiştirince false olur (tetik).
--   * Elle ayarlanan maçta (fixtures.manual) otomatik senkron saat/durumu ezmez, skoru alır (20_sync.sql).
--   * Her işlem public.admin_log'a yazılır (eski → yeni). Son saat (weeks) ve ayarlar (app_settings) tetikle kaydedilir.
--     Sonuç değişiklikleri zaten result_log'da (80_season.sql).
--   * Oyuncunun ADI buradan değişmez: site ve eski veri oyuncuyu adıyla tanır (js/data.js PLAYERS).

-- ---------- KAYIT ----------

create table if not exists public.admin_log (
  id     bigint generated always as identity primary key,
  at     timestamptz not null default now(),
  actor  uuid,                                       -- auth.uid()
  action text not null check (action ~ '^[a-z_]{1,40}$'),
  detail jsonb not null default '{}'::jsonb
);

create index if not exists admin_log_at_idx on public.admin_log (at desc, id desc);

alter table public.admin_log enable row level security;
revoke all on public.admin_log from anon, authenticated;
grant select on public.admin_log to authenticated;
drop policy if exists admin_log_read on public.admin_log;
create policy admin_log_read on public.admin_log for select to authenticated using (public.is_admin());
-- yazma politikası yok: yalnız aşağıdaki fonksiyonlar yazar

create or replace function private.log_admin(p_action text, p_detail jsonb) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.admin_log (actor, action, detail) values (auth.uid(), p_action, coalesce(p_detail, '{}'::jsonb));
$$;

-- Son saat ve ayar değişikliği: tarayıcıdan (oturumlu) gelen her gerçek değişiklik kaydedilir; sunucu işleri (cron) değil.
create or replace function private.log_deadline() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and new.deadline is distinct from old.deadline then
    perform private.log_admin('deadline', jsonb_build_object('week', new.week, 'old', old.deadline, 'new', new.deadline));
  end if;
  return null;
end $$;

create or replace function private.log_setting() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  before jsonb := case when tg_op = 'UPDATE' then old.value end;
begin
  if auth.uid() is not null and new.key <> 'half_freeze' and new.value is distinct from before then
    perform private.log_admin('setting', jsonb_build_object('key', new.key, 'old', before, 'new', new.value));
  end if;
  return null;
end $$;

drop trigger if exists weeks_log_deadline on public.weeks;
create trigger weeks_log_deadline after update of deadline on public.weeks
  for each row execute function private.log_deadline();
drop trigger if exists app_settings_log on public.app_settings;
create trigger app_settings_log after insert or update on public.app_settings
  for each row execute function private.log_setting();

-- Admin: son işlemler (en yeni önce). actor: oyuncu adı, 'Admin' ya da null.
create or replace function public.admin_recent_log(p_limit int default 20)
returns table (id bigint, at timestamptz, actor text, action text, detail jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    select l.id, l.at,
           case when l.actor is null then null
                else coalesce((select p.name from public.players p where p.user_id = l.actor), 'Admin') end,
           l.action, l.detail
      from public.admin_log l
     order by l.at desc, l.id desc
     limit greatest(1, least(coalesce(p_limit, 20), 200));
end $$;

-- ---------- TAHMİNDE "ADMİN GİRDİ" İŞARETİ ----------

alter table public.predictions add column if not exists by_admin boolean not null default false;

-- Tarayıcıdan gelen her yazmada işaret kalkar (oyuncu kendisi girdi); alanı tarayıcı yazamaz.
-- Skor değişmeden yeniden yazılırsa işaret durur (şeffaflık işareti gerçek değişiklik olmadan silinemez).
-- Bilerek security definer DEĞİL: current_user çağıranın rolüdür (results_force_source ile aynı).
create or replace function public.predictions_by_admin() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.by_admin := tg_op = 'UPDATE' and old.by_admin and (new.home, new.away) is not distinct from (old.home, old.away);
  end if;
  return new;
end $$;

drop trigger if exists predictions_by_admin on public.predictions;
create trigger predictions_by_admin before insert or update on public.predictions
  for each row execute function public.predictions_by_admin();

-- ---------- A) KİLİDİ AÇ / KAPAT ----------

-- Haftanın (p_idx null) KAPALI maçlarını ya da tek maçı p_until'e kadar yeniden yazmaya açar (zaten açık maça dokunmaz). Dönüş: {"opened": n, "skipped_started": n}.
create or replace function public.admin_reopen(p_week smallint, p_idx smallint default null, p_until timestamptz default null,
                                               p_started boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  n_open int;
  n_skip int;
  prev   jsonb;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  if not exists (select 1 from public.fixtures f where f.week = p_week and (p_idx is null or f.idx = p_idx)) then
    raise exception 'maç yok' using errcode = '22023';
  end if;
  if p_until is null or p_until <= now() or p_until > now() + interval '14 days' then
    raise exception 'süre şimdi ile 14 gün arasında olmalı' using errcode = '22023';
  end if;

  select jsonb_object_agg(f.idx, f.reopen_until) filter (where f.reopen_until > now()),
         count(*) filter (where not coalesce(p_started, false) and private.match_started(f.week, f.idx))
    into prev, n_skip
    from public.fixtures f
   where f.week = p_week and (p_idx is null or f.idx = p_idx);

  update public.fixtures f
     set reopen_until = case
           when not coalesce(p_started, false) and f.kickoff is not null
                and coalesce(f.status, '') not in ('PST', 'CANC', 'Match Postponed', 'Match Cancelled')
             then least(p_until, f.kickoff)       -- başlayınca kapanır; saat sonradan değişirse match_writable bakar
           else p_until end,
         reopen_started = coalesce(p_started, false)
   where f.week = p_week and (p_idx is null or f.idx = p_idx)
     and public.match_locked(f.week, f.idx)     -- hâlâ açık maç kendi kuralında kalır
     and (coalesce(p_started, false) or not private.match_started(f.week, f.idx));
  get diagnostics n_open = row_count;

  if n_open > 0 then
    perform private.log_admin('reopen', jsonb_build_object('week', p_week, 'idx', p_idx, 'started', coalesce(p_started, false),
      'opened', n_open, 'skipped_started', n_skip, 'old', prev, 'new', p_until));
  end if;
  return jsonb_build_object('opened', n_open, 'skipped_started', n_skip);
end $$;

-- Haftayı ya da tek maçı HEMEN kapatır: yeniden açma biter, hiç kapanmamış maç da şimdi kilitlenir (damga; herkesin tahmini
-- görünür olur). Dönüş: {"closed": n} — yazmaya açıkken kapanan maç sayısı.
create or replace function public.admin_reclose(p_week smallint, p_idx smallint default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  n    int;
  prev jsonb;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  if not exists (select 1 from public.fixtures f where f.week = p_week and (p_idx is null or f.idx = p_idx)) then
    raise exception 'maç yok' using errcode = '22023';
  end if;
  select count(*) filter (where public.match_writable(f.week, f.idx)),
         jsonb_object_agg(f.idx, f.reopen_until) filter (where f.reopen_until > now())
    into n, prev
    from public.fixtures f
   where f.week = p_week and (p_idx is null or f.idx = p_idx);
  if n > 0 then
    update public.fixtures f
       set reopen_until = null, reopen_started = false, locked_at = coalesce(f.locked_at, now())
     where f.week = p_week and (p_idx is null or f.idx = p_idx);
    perform private.log_admin('reclose', jsonb_build_object('week', p_week, 'idx', p_idx, 'closed', n, 'old', prev));
  end if;
  return jsonb_build_object('closed', n);
end $$;

-- ---------- B) BAŞKASININ TAHMİNİ VE JOKERİ ----------

-- Oyuncunun tahminini yazar (kilitli/oynanmış maç dahil); ikisi null = siler. Dönüş: değişti mi.
create or replace function public.admin_set_prediction(p_player smallint, p_week smallint, p_idx smallint,
                                                       p_home smallint, p_away smallint) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  nm  text;
  cur public.predictions%rowtype;
  had boolean;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  select p.name into nm from public.players p where p.id = p_player;
  if nm is null then
    raise exception 'oyuncu yok' using errcode = '22023';
  end if;
  if not exists (select 1 from public.fixtures f where f.week = p_week and f.idx = p_idx) then
    raise exception 'maç yok' using errcode = '22023';
  end if;
  if (p_home is null) <> (p_away is null) then
    raise exception 'iki skor da girilmeli' using errcode = '22023';
  end if;
  if p_home not between 0 and 99 or p_away not between 0 and 99 then
    raise exception 'skor 0-99 olmalı' using errcode = '22023';
  end if;

  select * into cur from public.predictions x where x.player_id = p_player and x.week = p_week and x.idx = p_idx;
  had := found;
  if p_home is null then
    if not had then return false; end if;
    delete from public.predictions x where x.player_id = p_player and x.week = p_week and x.idx = p_idx;
  else
    if had and (cur.home, cur.away) is not distinct from (p_home, p_away) then return false; end if;
    insert into public.predictions (player_id, week, idx, home, away, by_admin)
    values (p_player, p_week, p_idx, p_home, p_away, true)
    on conflict (player_id, week, idx) do update set home = excluded.home, away = excluded.away, by_admin = true;
  end if;
  perform private.log_admin('prediction', jsonb_build_object('player', nm, 'week', p_week, 'idx', p_idx,
    'old', case when had then jsonb_build_object('home', cur.home, 'away', cur.away) end,
    'new', case when p_home is not null then jsonb_build_object('home', p_home, 'away', p_away) end));
  return true;
end $$;

-- Oyuncunun o haftaki jokerini koyar/taşır (kilitli maç dahil); p_idx null = kaldırır. Derbi yasağı ve kural haftası geçerli.
-- Dönüş: değişti mi.
create or replace function public.admin_set_joker(p_player smallint, p_week smallint, p_idx smallint) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  nm  text;
  cur smallint;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  select p.name into nm from public.players p where p.id = p_player;
  if nm is null then
    raise exception 'oyuncu yok' using errcode = '22023';
  end if;
  if not exists (select 1 from public.weeks w where w.week = p_week) then
    raise exception 'hafta yok' using errcode = '22023';
  end if;
  select j.idx into cur from public.jokers j where j.player_id = p_player and j.week = p_week;
  if cur is not distinct from p_idx then
    return false;
  end if;
  if p_idx is null then
    delete from public.jokers j where j.player_id = p_player and j.week = p_week;
  else
    if not exists (select 1 from public.fixtures f where f.week = p_week and f.idx = p_idx) then
      raise exception 'maç yok' using errcode = '22023';
    end if;
    if p_week < public.rules_from_week() then
      raise exception 'bu hafta joker yok' using errcode = '22023';
    end if;
    if public.joker_on_derby(p_week, p_idx) then
      raise exception 'derbi zaten ×2, joker konmaz' using errcode = '22023';
    end if;
    insert into public.jokers (player_id, week, idx) values (p_player, p_week, p_idx)
    on conflict (player_id, week) do update set idx = excluded.idx, updated_at = now();
  end if;
  perform private.log_admin('joker', jsonb_build_object('player', nm, 'week', p_week, 'old', cur, 'new', p_idx));
  return true;
end $$;

-- ---------- C) MAÇ SAATİ / ERTELEME ----------

-- Maçın saatini ve/ya durumunu elle ayarlar (null = olduğu gibi kalsın). p_status: 'NS' (oynanacak) | 'PST' (ertelendi) | 'CANC' (iptal).
-- Maç "elle" olur (manual): otomatik senkron saat/durumu ezmez. Kapanmış maçı yeniden AÇMAZ (önce damga; açmak için admin_reopen).
create or replace function public.admin_set_fixture(p_week smallint, p_idx smallint, p_kickoff timestamptz default null,
                                                    p_status text default null) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  fx public.fixtures%rowtype;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  if p_kickoff is null and p_status is null then
    raise exception 'saat ya da durum gerekli' using errcode = '22023';
  end if;
  if p_status is not null and p_status not in ('NS', 'PST', 'CANC') then
    raise exception 'durum NS, PST ya da CANC olmalı' using errcode = '22023';
  end if;
  if p_kickoff is not null and (p_kickoff < now() - interval '400 days' or p_kickoff > now() + interval '400 days') then
    raise exception 'saat aralık dışı' using errcode = '22023';
  end if;
  perform private.stamp_locks(p_week);
  select * into fx from public.fixtures f where f.week = p_week and f.idx = p_idx for update;
  if not found then
    raise exception 'maç yok' using errcode = '22023';
  end if;
  update public.fixtures f
     set kickoff = coalesce(p_kickoff, f.kickoff),
         kickoff_tentative = case when p_kickoff is not null then false else f.kickoff_tentative end,
         status = coalesce(p_status, f.status),
         manual = true,
         auto_state = case when f.manual then f.auto_state else private.fixture_auto(f.kickoff, f.kickoff_tentative, f.status) end
   where f.week = p_week and f.idx = p_idx;
  perform private.mark_program(p_week);
  perform private.log_admin('fixture', jsonb_build_object('week', p_week, 'idx', p_idx,
    'old', jsonb_build_object('kickoff', fx.kickoff, 'status', fx.status, 'manual', fx.manual),
    'new', jsonb_build_object('kickoff', coalesce(p_kickoff, fx.kickoff), 'status', coalesce(p_status, fx.status), 'manual', true)));
end $$;

-- "Otomatiğe dön": saat/durum otomatiğin son bildiği değere döner, senkron yeniden günceller. Elle değilse bir şey yapmaz.
create or replace function public.admin_auto_fixture(p_week smallint, p_idx smallint) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  fx  public.fixtures%rowtype;
  aft public.fixtures%rowtype;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  perform private.stamp_locks(p_week);
  select * into fx from public.fixtures f where f.week = p_week and f.idx = p_idx for update;
  if not found then
    raise exception 'maç yok' using errcode = '22023';
  end if;
  if not fx.manual then
    return;
  end if;
  update public.fixtures f
     set kickoff = (fx.auto_state->>'kickoff')::timestamptz,
         kickoff_tentative = coalesce((fx.auto_state->>'tentative')::boolean, false),
         status = fx.auto_state->>'status', manual = false, auto_state = null
   where f.week = p_week and f.idx = p_idx
  returning * into aft;
  perform private.mark_program(p_week);
  perform private.log_admin('fixture_auto', jsonb_build_object('week', p_week, 'idx', p_idx,
    'old', jsonb_build_object('kickoff', fx.kickoff, 'status', fx.status, 'manual', true),
    'new', jsonb_build_object('kickoff', aft.kickoff, 'status', aft.status, 'manual', false)));
end $$;

-- ---------- C) OYUNCU ----------

-- Oyuncunun takımı (forma rozeti): gs | fb | bjk | ts | tr.
create or replace function public.admin_set_team(p_player smallint, p_team text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  pl public.players%rowtype;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  if p_team is null or p_team not in ('gs', 'fb', 'bjk', 'ts', 'tr') then
    raise exception 'takım geçersiz' using errcode = '22023';
  end if;
  select * into pl from public.players p where p.id = p_player;
  if not found then
    raise exception 'oyuncu yok' using errcode = '22023';
  end if;
  if pl.team = p_team then
    return;
  end if;
  update public.players p set team = p_team where p.id = p_player;
  perform private.log_admin('team', jsonb_build_object('player', pl.name, 'old', pl.team, 'new', p_team));
end $$;

-- Hesap bağlantısını koparır ve yeni davet kodu döndürür (yalnız bu sefer görünür; kayda yazılmaz). Tahminler, jokerler,
-- puanlar durur. O hesabın bildirim abonelikleri ve açık oturumları silinir (admin hesabıysa oturumuna dokunulmaz).
create or replace function public.admin_unlink(p_player smallint) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  pl public.players%rowtype;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  select * into pl from public.players p where p.id = p_player for update;
  if not found then
    raise exception 'oyuncu yok' using errcode = '22023';
  end if;
  if pl.user_id is not null then
    update public.players p set user_id = null where p.id = p_player;
    if not exists (select 1 from public.admins a where a.user_id = pl.user_id) then
      delete from public.push_subscriptions s where s.user_id = pl.user_id;
      begin
        delete from auth.sessions s where s.user_id = pl.user_id;
      exception when undefined_table or insufficient_privilege then
        null;   -- oturum tablosu yok/kapalı: bağlantı zaten koptu, hesap hiçbir şey okuyamaz
      end;
    end if;
  end if;
  perform private.log_admin('unlink', jsonb_build_object('player', pl.name, 'old', pl.user_id is not null, 'new', false));
  return private.new_invite(p_player, false);
end $$;

-- ---------- GİRİŞ LİSTESİ ----------

-- Hesabı açılmış isim giriş ekranındaki listede görünmez. Giriş yapmamış ziyaretçi yalnız "sahipli mi"yi okur; user_id kapalı kalır.
-- Admin bağlantıyı koparınca (admin_unlink) isim listeye döner.
alter table public.players add column if not exists claimed boolean generated always as (user_id is not null) stored;
grant select (claimed) on public.players to anon;

-- ---------- YETKİ ----------

revoke all on function private.log_admin(text, jsonb), private.log_deadline(), private.log_setting(),
                       public.predictions_by_admin()
  from public, anon, authenticated;
revoke all on function public.admin_recent_log(int),
                       public.admin_reopen(smallint, smallint, timestamptz, boolean), public.admin_reclose(smallint, smallint),
                       public.admin_set_prediction(smallint, smallint, smallint, smallint, smallint),
                       public.admin_set_joker(smallint, smallint, smallint),
                       public.admin_set_fixture(smallint, smallint, timestamptz, text), public.admin_auto_fixture(smallint, smallint),
                       public.admin_set_team(smallint, text), public.admin_unlink(smallint)
  from public, anon, authenticated;
grant execute on function public.admin_recent_log(int),
                          public.admin_reopen(smallint, smallint, timestamptz, boolean), public.admin_reclose(smallint, smallint),
                          public.admin_set_prediction(smallint, smallint, smallint, smallint, smallint),
                          public.admin_set_joker(smallint, smallint, smallint),
                          public.admin_set_fixture(smallint, smallint, timestamptz, text), public.admin_auto_fixture(smallint, smallint),
                          public.admin_set_team(smallint, text), public.admin_unlink(smallint)
  to authenticated;
-- ======== BİTTİ 90_admin.sql ========

commit;
