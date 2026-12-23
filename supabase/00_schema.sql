-- 00_schema.sql — Süper Lig Tahmin, Supabase şeması (tablolar, kilit, erişim kuralları, puan görünümleri).
-- Sıra: 00_schema → 10_seed → 20_sync → 30_push → 40_cron → 50_admin → 60_invite → 70_game → 70_reactions → 80_season
--       → 85_goals → 85_goals_seed → 90_admin
-- (tools/build-setup.mjs hepsini KURULUM.sql'de birleştirir).
--
-- Kurallar:
--   * Herkes yalnız kendi tahminini yazar/değiştirir/siler.
--   * 6. tur — haftalık kilit (tek tanım: public.week_close_at + public.match_close_at + public.match_locked; ön yüzde js/lock.js, bildirimde
--     functions/bildirim/logic.ts aynı kuralı uygular): haftanın kapanış anı = ertelenmemiş/iptal olmamış maçlarının en erken
--     kesin kickoff'u − 1 saat; saati kesin olmayan maç varsa bununla (ilk tentatif maçın İstanbul günü − 2 gün, 19:00)
--     değerinin erkeni. Maç kilitli ⇔ hafta kapandı VEYA o maçın sonucu girildi VEYA daha önce kilitlenmişti (fixtures.locked_at:
--     kapanışta haftanın bütün maçlarına basılır; erteleme, son saatin uzatılması ya da sonucun silinmesi kilidi açmaz).
--   * 13. iş: admin kapanışı ayarlar (app_settings close_mode 'hafta'|'mac', close_before_min 0/15/30/60/120/180; KİLİT bölümü).
--     Varsayılan ('hafta', 60) yukarıdaki kuraldır; 'mac' kipinde her maç kendi saatine göre ayrı kapanır.
--   * 14. iş: admin'in koyduğu son saat (weeks.deadline) kapanışın KENDİSİDİR (kuraldan erken ya da geç; başlamış maç yine maç
--     saatinde kilitlenir). Admin kapanmış maçı yazmaya yeniden açabilir (fixtures.reopen_until, public.match_writable; RPC'ler
--     90_admin.sql): yalnız YAZMA açılır; match_locked, damga ve okuma kuralları değişmez.
--   * Başkalarının tahmini hafta kapanana kadar görünmez ('mac' kipinde o maç kilitlenene kadar; admin hepsini görür).
--   * Sonucu ve haftanın son saatini yalnız admin girer; otomatik sonuçlar (source='api') sunucuda yazılır.
--     Elle girilen sonuç (source='admin') otomatik sonuçla asla ezilmez.
--   * Puanlar saklanmaz; her sorguda tahmin + sonuçtan hesaplanır (3 tam skor, 1 doğru taraf, 0; rules_from_week'ten
--     itibaren derbi ×2, joker ×2 — 70_game.sql).
--   * Sır tabloları (app_secrets, notifications_sent) ve private şeması tarayıcıya kapalı.
--
-- Not: Supabase yeni public tablolarında anon/authenticated'a varsayılan olarak her yetkiyi verir; aşağıda
-- hepsi önce geri alınır, sonra yalnız gerekenler verilir. service_role (Edge Function) yetkisini korur.

-- ---------- TABLOLAR ----------

create table public.teams (
  name    text primary key,                     -- bizim ad (fikstürdeki)
  short   text not null,                        -- kısa kod (GS, FB, ...)
  tsdb_id text unique,                          -- TheSportsDB takım kimliği
  logo    text                                  -- depo kökündeki logo dosyası
);

create table public.players (
  id      smallint primary key,
  name    text not null unique,                 -- ekranda görünen ad (eski verideki anahtar)
  login   text not null unique                  -- giriş e-postasının baş kısmı: <login>@akd.example.com
          check (login ~ '^[a-z0-9]+$'),
  team    text not null default '',             -- rozet rengi: gs | bjk | fb | tr
  user_id uuid unique references auth.users(id) on delete set null
);

create table public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table public.weeks (
  week     smallint primary key check (week between 1 and 34),
  deadline timestamptz                           -- admin'in koyduğu kapanış; boşsa kapanış kuraldan (KİLİT bölümü)
);

create table public.fixtures (
  week          smallint not null references public.weeks(week),
  idx           smallint not null check (idx between 0 and 8),
  home          text not null references public.teams(name),
  away          text not null references public.teams(name),
  kickoff       timestamptz,                     -- TheSportsDB'den (UTC); bilinmiyorsa null
  status        text,                            -- TheSportsDB strStatus: NS, FT, PST, ...
  tsdb_event_id text unique,
  api_home      smallint check (api_home between 0 and 99),   -- TheSportsDB'nin son gördüğümüz skoru
  api_away      smallint check (api_away between 0 and 99),
  api_seen_at   timestamptz,                     -- bu skor ilk ne zaman görüldü
  kickoff_tentative boolean not null default false, -- saat kesin değil (TheSportsDB yer tutucusu ya da yalnız gün)
  locked_at     timestamptz,                     -- maç ilk kilitlendiğinde dolar, bir daha boşalmaz (yapışkan kilit)
  primary key (week, idx),
  unique (home, away)
);

create index fixtures_kickoff_idx on public.fixtures (kickoff);

-- Eski veride tek tarafı boş kayıtlar olabilir; aktarma onları da korur, puanlamada sayılmazlar.
create table public.results (
  week       smallint not null,
  idx        smallint not null,
  home       smallint check (home between 0 and 99),
  away       smallint check (away between 0 and 99),
  source     text not null default 'admin' check (source in ('admin', 'api', 'legacy')),
  updated_at timestamptz not null default now(),
  primary key (week, idx),
  foreign key (week, idx) references public.fixtures(week, idx),
  check (home is not null or away is not null)
);

create table public.predictions (
  player_id  smallint not null references public.players(id) on delete cascade,
  week       smallint not null,
  idx        smallint not null,
  home       smallint check (home between 0 and 99),
  away       smallint check (away between 0 and 99),
  updated_at timestamptz not null default now(),
  primary key (player_id, week, idx),
  foreign key (week, idx) references public.fixtures(week, idx),
  check (home is not null or away is not null)
);

create index predictions_week_idx on public.predictions (week, idx);

-- Web Push abonelikleri: kullanıcı yalnız kendi satırını ekler/görür/siler.
-- Adres yalnız https ve sınırlı uzunlukta (sunucu her bildirimde bu adrese istek atar).
create table public.push_subscriptions (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint   text not null unique check (endpoint ~ '^https://[^/?#@[:space:]]+/' and length(endpoint) <= 1024),
  p256dh     text not null check (length(p256dh) between 16 and 200),
  auth       text not null check (length(auth) between 8 and 100),
  user_agent text check (length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  last_ok_at timestamptz
);

create index push_subscriptions_user_idx on public.push_subscriptions (user_id);

create table public.notification_prefs (
  user_id   uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  reminders boolean not null default true,     -- maç öncesi "tahminsiz maç" hatırlatması
  results   boolean not null default true      -- hafta bitince sonuç bildirimi
);

-- Sunucunun kendi ürettiği sırlar (VAPID anahtarları, cron belirteci). Politika yok: yalnız service_role ve postgres.
create table public.app_secrets (
  name  text primary key,
  value text not null
);

-- Gönderilmiş bildirimlerin tekrar anahtarı (hatirlat:<user>:<hafta>:<24|2|son|acik:gün>, sonuc:<hafta>, program:<hafta>). Politika yok.
create table public.notifications_sent (
  key     text primary key,
  sent_at timestamptz not null default now()
);

-- API'ye açık olmayan şema (otomatik sonuç günlüğü vb.).
create schema if not exists private;
revoke all on schema private from public;

-- TheSportsDB istek günlüğü; id = pg_net istek kimliği.
create table private.fetch_log (
  id           bigint primary key,
  round        smallint not null check (round between 1 and 34),
  requested_at timestamptz not null default now(),
  processed_at timestamptz,
  ok           boolean,
  note         text
);

create index fetch_log_round_idx on private.fetch_log (round, requested_at desc);

-- ---------- TETİKLER ----------

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger predictions_touch before update on public.predictions
  for each row execute function public.touch_updated_at();
create trigger results_touch before update on public.results
  for each row execute function public.touch_updated_at();

-- Tarayıcıdan (authenticated) yazılan sonuç her zaman 'admin' kaynaklıdır. Sunucu fonksiyonları
-- (import_legacy, admin_accept_api, otomatik sonuç) tablo sahibi olarak çalıştığından kendi kaynaklarını yazar.
-- Bilerek security definer DEĞİL: current_user çağıranın rolüdür.
create or replace function public.results_force_source() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.source := 'admin';
  end if;
  return new;
end $$;

create trigger results_source before insert or update on public.results
  for each row execute function public.results_force_source();

-- ---------- YARDIMCI FONKSİYONLAR ----------
-- security definer: RLS kurallarının içinde başka tabloya bakarken döngüye girmemek için.

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid());
$$;

create or replace function public.my_player_id() returns smallint
language sql stable security definer set search_path = '' as $$
  select p.id from public.players p where p.user_id = auth.uid();
$$;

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

create or replace function private.results_keep_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- satır henüz silinmedi: maç kilitli sayılır, işaretlenir
  update public.fixtures f set locked_at = now()
   where f.week = old.week and f.idx = old.idx and f.locked_at is null;
  return old;
end $$;

create trigger weeks_keep_lock before update of deadline on public.weeks
  for each row execute function private.weeks_keep_lock();
create trigger results_keep_lock before delete on public.results
  for each row execute function private.results_keep_lock();

-- Üyelik: oyunculara bağlı hesap ya da admin. Okuma kurallarında savunma katmanı (kayıtlar açık unutulursa
-- yabancı bir hesap hiçbir şey göremez).
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.players p where p.user_id = auth.uid())
      or exists (select 1 from public.admins a where a.user_id = auth.uid());
$$;

revoke all on function public.touch_updated_at(), public.results_force_source() from public, anon, authenticated;
revoke all on function private.stamp_locks(smallint), private.weeks_keep_lock(), private.results_keep_lock()
  from public, anon, authenticated;
revoke all on function public.is_admin(), public.my_player_id(), public.match_locked(smallint, smallint), public.is_member()
  from public, anon, authenticated;
grant execute on function public.is_admin(), public.my_player_id(), public.match_locked(smallint, smallint), public.is_member()
  to authenticated;

-- ---------- ERİŞİM ----------

alter table public.teams              enable row level security;
alter table public.players            enable row level security;
alter table public.admins             enable row level security;
alter table public.weeks              enable row level security;
alter table public.fixtures           enable row level security;
alter table public.results            enable row level security;
alter table public.predictions        enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_prefs enable row level security;
alter table public.app_secrets        enable row level security;
alter table public.notifications_sent enable row level security;
alter table private.fetch_log         enable row level security;

revoke all on public.teams, public.players, public.admins, public.weeks, public.fixtures,
              public.results, public.predictions, public.push_subscriptions, public.notification_prefs,
              public.app_secrets, public.notifications_sent
  from anon, authenticated;
revoke all on private.fetch_log from public, anon, authenticated;

grant select on public.teams to anon, authenticated;
create policy teams_read on public.teams for select to anon, authenticated using (true);

-- Giriş ekranı isim listesini girişten önce okur; user_id gösterilmez (anon için sütun yetkisi).
grant select (id, name, login, team) on public.players to anon;
grant select on public.players to authenticated;
create policy players_read_anon on public.players for select to anon using (true);
create policy players_read on public.players for select to authenticated using (public.is_member());

grant select on public.admins to authenticated;
create policy admins_read_self on public.admins for select to authenticated
  using (user_id = auth.uid());

grant select on public.weeks to authenticated;
grant update (deadline) on public.weeks to authenticated;
create policy weeks_read on public.weeks for select to authenticated using (public.is_member());
create policy weeks_admin_update on public.weeks for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select on public.fixtures to authenticated;
create policy fixtures_read on public.fixtures for select to authenticated using (public.is_member());

-- Tablo düzeyinde yetki (PostgREST upsert'i bütün sütunları SET eder); asıl sınır politikalar ve kaynak tetiği.
grant select, insert, update, delete on public.results to authenticated;
create policy results_read on public.results for select to authenticated using (public.is_member());
create policy results_admin_insert on public.results for insert to authenticated
  with check (public.is_admin());
create policy results_admin_update on public.results for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy results_admin_delete on public.results for delete to authenticated
  using (public.is_admin());

grant select, insert, update, delete on public.predictions to authenticated;
create policy predictions_read on public.predictions for select to authenticated
  using (player_id = public.my_player_id()
         or public.is_admin()
         or (public.match_locked(week, idx) and public.is_member()));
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

grant select, insert, update, delete on public.push_subscriptions to authenticated;
create policy push_own_read on public.push_subscriptions for select to authenticated
  using (user_id = auth.uid());
create policy push_own_insert on public.push_subscriptions for insert to authenticated
  with check (user_id = auth.uid() and public.is_member());
create policy push_own_update on public.push_subscriptions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy push_own_delete on public.push_subscriptions for delete to authenticated
  using (user_id = auth.uid());

grant select, insert, update on public.notification_prefs to authenticated;
create policy prefs_own_read on public.notification_prefs for select to authenticated
  using (user_id = auth.uid());
create policy prefs_own_insert on public.notification_prefs for insert to authenticated
  with check (user_id = auth.uid());
create policy prefs_own_update on public.notification_prefs for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- app_secrets, notifications_sent, private.fetch_log: politika yok → anon/authenticated hiçbir satır göremez.

-- ---------- PUANLAR (her sorguda hesaplanır) ----------
-- match_points ve week_points görünümleri 70_game.sql'de (joker/derbi çarpanlarıyla; jokers ve app_settings tablolarına
-- dayanır). rules_from_week'ten önceki haftalarda puan eskisiyle birebir aynıdır (3 tam skor, 1 doğru taraf, 0).

-- Puan durumuna giren haftalar: en az bir maçının iki skoru da girilmiş olanlar (eski sitedeki "kesinleşen hafta").
create view public.resolved_weeks with (security_invoker = true) as
select week, count(*)::int as resolved
from public.results
where home is not null and away is not null
group by week;

revoke all on public.resolved_weeks from anon, authenticated;
grant select on public.resolved_weeks to authenticated;

-- Abonelik sınırı: kullanıcı başına en yeni 5 abonelik tutulur (eskiler silinir).
create or replace function private.push_keep_recent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.push_subscriptions s
   where s.user_id = new.user_id
     and s.id not in (select x.id from public.push_subscriptions x
                       where x.user_id = new.user_id order by x.created_at desc, x.id desc limit 5);
  return null;
end $$;
revoke all on function private.push_keep_recent() from public, anon, authenticated;
create trigger push_keep_recent after insert on public.push_subscriptions
  for each row execute function private.push_keep_recent();

-- ---------- ANINDA GÜNCELLEME (Realtime postgres_changes) ----------
-- Realtime INSERT/UPDATE olaylarını her abone için RLS ile süzer; DELETE olaylarını SÜZMEZ (birincil anahtar herkese
-- gider). Bu yüzden predictions yayında DEĞİL: silinen tahminin (oyuncu, hafta, maç) bilgisi sızmasın. Başkalarının
-- tahmini zaten yalnız kilitli maçta görünür ve orada (admin açmadıkça) değişmez; kendi tahmini kaydedince ön yüz yeniden yükler.
alter publication supabase_realtime add table public.results, public.fixtures, public.weeks;
