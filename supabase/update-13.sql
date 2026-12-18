-- update-13.sql — 13. iş: admin'den tahmin kapanışı ayarı (close_mode, close_before_min) — tools/build-setup.mjs tur13 ile ÜRETİLDİ.
-- Kurulu projede SQL Editor'de bir kez çalıştırın (tek işlem; yeniden çalıştırmak zararsız). Varsayılan ayar bugünkü kural
-- (haftanın ilk maçından 1 saat önce hepsi birden): uygulanınca hiçbir kilit değişmez. Sonra Edge Function `bildirim`i
-- (index.ts + logic.ts) ve siteyi yeniden yayınlayın.

begin;

-- ======== BAŞLA 00_schema.sql#KİLİT ========
-- ======== KİLİT (6. tur; yeniden çalıştırılabilir — tools/build-setup.mjs "tur7" ve "tur13" güncellemeleri bu bölümü alır) ========
-- 13. iş — kapanış ayarı (app_settings; yazma yalnız admin_set_setting, 80_season.sql):
--   close_mode        'hafta' (varsayılan): haftanın bütün maçları birlikte kapanır (aşağıdaki 6. tur kuralı)
--                     'mac': her maç kendi saatine göre ayrı kapanır (private.match_close_mac)
--   close_before_min  0 | 15 | 30 | 60 (varsayılan) | 120 | 180: "kesin kickoff − 1 saat" adayının süresi. Tentatif kural ve
--                     admin son saati iki kipte de aynı. js/lock.js closeRule ve bildirim logic.ts closeRule ile aynı.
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
--   son saat: weeks.deadline
--   damga: haftanın 9 maçının hepsi locked_at'liyse en erken damga (kapanmış hafta, ilk maç sonradan ertelense de kapalı kalır;
--          js/lock.js "stamp" adayı, bildirim logic.ts weekCloseMs ile aynı)
--   kapanış = least(kesin, tentatif, son saat, damga). İstanbul sabit UTC+3 (2016'dan beri).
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
    (select min(f.kickoff) from f where not f.t) - public.close_before(),
    (select d.deadline from d),
    case when (select d.deadline from d) is null then
      (select (((min(f.kickoff) at time zone 'UTC') + interval '3 hours')::date - 2)::timestamp
              + interval '16 hours'   -- 19:00 İstanbul = 16:00 UTC
         from f where f.t) at time zone 'UTC'
    end,
    (select min(g.locked_at) from public.fixtures g where g.week = w having count(g.locked_at) >= 9));
$$;

-- "mac" kipinde maçın kapanış anı (js/lock.js matchClosesMac ile aynı):
--   kendi adayı: kesin kickoff − close_before · tentatifse (son saat yoksa) o maçın İstanbul günü − 2 gün, 19:00
--   kendi saati olmayan maç (ertelenen/iptal ya da saatsiz): haftanın saatli maçlarının EN GEÇ adayı (haftayla birlikte)
--   kapanış = least(aday, son saat, o maçın locked_at'i)
create or replace function private.match_close_mac(w smallint, i smallint) returns timestamptz
language sql stable security definer set search_path = '' as $$
  with d as (
    select wk.deadline from public.weeks wk where wk.week = w
  ), o as (
    select g.idx, g.locked_at,
           g.kickoff is not null
             and coalesce(g.status, '') not in ('PST', 'CANC', 'Match Postponed', 'Match Cancelled') as timed,
           case when g.kickoff is null then null
                when not g.kickoff_tentative then g.kickoff - public.close_before()
                when (select d.deadline from d) is null then
                  ((((g.kickoff at time zone 'UTC') + interval '3 hours')::date - 2)::timestamp + interval '16 hours')
                    at time zone 'UTC'
           end as own
      from public.fixtures g
     where g.week = w
  )
  select least(
    case when (select o.timed from o where o.idx = i)
         then (select o.own from o where o.idx = i)
         else (select max(o.own) from o where o.timed) end,
    (select d.deadline from d),
    (select o.locked_at from o where o.idx = i));
$$;

-- Maçın kapanış anı (ayara göre): "hafta" kipinde haftanın kapanışı, "mac" kipinde maçın kendi kapanışı.
create or replace function public.match_close_at(w smallint, i smallint) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when public.close_mode() = 'mac' then private.match_close_mac(w, i)
              else private.week_close_hafta(w) end;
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

-- Hafta kapandı mı (tahmin/joker yazma kapalı, herkesin tahmini görünür)? "mac" kipinde: bütün maçlar kilitli.
create or replace function public.week_closed(w smallint) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when public.close_mode() = 'mac'
              then coalesce((select bool_and(public.match_locked(w, g.idx)) from public.fixtures g where g.week = w), false)
              else coalesce(private.week_close_hafta(w) <= now(), false) end;
$$;

-- Yapışkan kilit: şu an kilitli olup locked_at'i boş maçları işaretler (w null ise bütün haftalar). Kapanmış haftanın
-- BÜTÜN maçları işaretlenir ("mac" kipinde kilitlenen her maç ayrı). Kilidi açabilecek her değişiklikten ÖNCE çağrılır:
-- otomatik saat/sonuç (apply_round_json), son saatin değişmesi, sonucun silinmesi, kapanış ayarının değişmesi
-- (admin_set_setting); ayrıca her senkron turunda (sync_tick). Böylece başkalarının tahmini bir kez göründükten sonra
-- hafta (ya da maç) yeniden tahmine açılmaz.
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
                       private.stamp_locks(smallint), private.weeks_keep_lock()
  from public, anon, authenticated;
grant execute on function public.close_mode(), public.close_before(), public.match_close_at(smallint, smallint),
                          public.week_close_at(smallint), public.week_closed(smallint), public.match_locked(smallint, smallint)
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

-- ======== BAŞLA 80_season.sql#AYARLAR ========
-- ======== AYARLAR (yeniden çalıştırılabilir — tools/build-setup.mjs "tur13" güncellemesi bu bölümü alır) ========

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
-- half_freeze yalnız sunucu tarafından yazılır (private.freeze_half).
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
-- ======== AYARLAR SONU ========
-- ======== BİTTİ 80_season.sql#AYARLAR ========

commit;
