-- KURULUM.sql — Süper Lig Tahmin, Supabase kurulumu (tools/build-setup.mjs ile ÜRETİLDİ, elle değiştirme).
-- Proje adresi: https://pnupjyczsxwagipaecyf.supabase.co
-- Joker/derbi kurallarının başladığı hafta: 17
-- Boş projede SQL Editor'e yapıştırıp bir kez çalıştırın. Hata olursa hiçbir şey kalmaz (tek işlem).
-- Sonra SQL Editor'de ilk admin davet kodunu üretin:  select private.bootstrap_admin_invite();
-- Sitede "Davet kodum var" ile bu kodu ve kendi şifrenizi girin; oyuncuların kodlarını Admin > Oyuncular'dan üretin.

begin;

-- ======== BAŞLA 00_schema.sql ========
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
-- ======== BİTTİ 00_schema.sql ========

-- ======== BAŞLA 10_seed.sql ========
-- 10_seed.sql — tools/build-setup.mjs seed ile js/data.js'ten ÜRETİLDİ. Elle değiştirme.
-- Takımlar, oyuncular, 34 hafta ve 306 maç (eski sitenin FIXTURES_BY_WEEK listesi birebir).

insert into public.teams (name, short, tsdb_id, logo) values
  ('Galatasaray', 'GS', '133804', 'exgalatasaray.png'),
  ('Arca Çorum FK', 'ÇOR', '138951', 'corumfk.png'),
  ('Kasımpaşa', 'KAS', '133834', 'kasimpasa.png'),
  ('Trabzonspor', 'TS', '133796', 'ts.png'),
  ('Konyaspor', 'KON', '133835', 'konyaspor2.png'),
  ('Çaykur Rizespor', 'RİZ', '133885', 'rize.png'),
  ('Gençlerbirliği', 'GB', '133798', 'genclerbirligi.png'),
  ('Fenerbahçe', 'FB', '133807', 'fenerbahce.png'),
  ('Gaziantep FK', 'GFK', '138092', 'gaziantepfk.png'),
  ('Corendon Alanyaspor', 'ALN', '135676', 'alanyaspor1.png'),
  ('İstanbul Başakşehir', 'İBFK', '134589', 'istanbulbasaksehir.png'),
  ('Kocaelispor', 'KCE', '133870', 'kocaelispor11.png'),
  ('Amed Sportif Faaliyetler', 'AMED', '138959', 'tff02.png'),
  ('Erzurumspor FK', 'EZS', '134272', 'Erzurumsporfk.png'),
  ('Beşiktaş', 'BJK', '133794', 'exbesiktas51.png'),
  ('Eyüpspor', 'EYP', '138977', 'eyupspor.png'),
  ('Samsunspor', 'SAM', '133797', 'samsunspor.png'),
  ('Göztepe', 'GÖZ', '135891', 'goztepe1.png');

insert into public.players (id, name, login, team) values
  (1, 'Batuhan', 'batuhan', 'gs'),
  (2, 'Bora', 'bora', 'gs'),
  (3, 'Furkan', 'furkan', 'bjk'),
  (4, 'Ahmet', 'ahmet', 'bjk'),
  (5, 'Rıdvan', 'ridvan', 'tr'),
  (6, 'Emre', 'emre', 'fb'),
  (7, 'Samet', 'samet', 'bjk');

insert into public.weeks (week) select g from generate_series(1, 34) g;

insert into public.fixtures (week, idx, home, away) values
  (1, 0, 'Galatasaray', 'Arca Çorum FK'),
  (1, 1, 'Kasımpaşa', 'Trabzonspor'),
  (1, 2, 'Konyaspor', 'Çaykur Rizespor'),
  (1, 3, 'Gaziantep FK', 'Corendon Alanyaspor'),
  (1, 4, 'Gençlerbirliği', 'Fenerbahçe'),
  (1, 5, 'İstanbul Başakşehir', 'Kocaelispor'),
  (1, 6, 'Amed Sportif Faaliyetler', 'Erzurumspor FK'),
  (1, 7, 'Beşiktaş', 'Eyüpspor'),
  (1, 8, 'Samsunspor', 'Göztepe'),
  (2, 0, 'Erzurumspor FK', 'Galatasaray'),
  (2, 1, 'Çaykur Rizespor', 'Samsunspor'),
  (2, 2, 'Arca Çorum FK', 'Kasımpaşa'),
  (2, 3, 'Fenerbahçe', 'Konyaspor'),
  (2, 4, 'Trabzonspor', 'İstanbul Başakşehir'),
  (2, 5, 'Eyüpspor', 'Gaziantep FK'),
  (2, 6, 'Corendon Alanyaspor', 'Beşiktaş'),
  (2, 7, 'Göztepe', 'Gençlerbirliği'),
  (2, 8, 'Kocaelispor', 'Amed Sportif Faaliyetler'),
  (3, 0, 'Gençlerbirliği', 'Erzurumspor FK'),
  (3, 1, 'Konyaspor', 'Kocaelispor'),
  (3, 2, 'Gaziantep FK', 'Çaykur Rizespor'),
  (3, 3, 'Galatasaray', 'Göztepe'),
  (3, 4, 'Eyüpspor', 'Corendon Alanyaspor'),
  (3, 5, 'İstanbul Başakşehir', 'Kasımpaşa'),
  (3, 6, 'Samsunspor', 'Fenerbahçe'),
  (3, 7, 'Amed Sportif Faaliyetler', 'Trabzonspor'),
  (3, 8, 'Beşiktaş', 'Arca Çorum FK'),
  (4, 0, 'Trabzonspor', 'Gençlerbirliği'),
  (4, 1, 'Kasımpaşa', 'Amed Sportif Faaliyetler'),
  (4, 2, 'İstanbul Başakşehir', 'Galatasaray'),
  (4, 3, 'Çaykur Rizespor', 'Corendon Alanyaspor'),
  (4, 4, 'Göztepe', 'Gaziantep FK'),
  (4, 5, 'Arca Çorum FK', 'Eyüpspor'),
  (4, 6, 'Fenerbahçe', 'Beşiktaş'),
  (4, 7, 'Kocaelispor', 'Samsunspor'),
  (4, 8, 'Erzurumspor FK', 'Konyaspor'),
  (5, 0, 'Gaziantep FK', 'Fenerbahçe'),
  (5, 1, 'Eyüpspor', 'Çaykur Rizespor'),
  (5, 2, 'Corendon Alanyaspor', 'Göztepe'),
  (5, 3, 'Amed Sportif Faaliyetler', 'İstanbul Başakşehir'),
  (5, 4, 'Gençlerbirliği', 'Kasımpaşa'),
  (5, 5, 'Konyaspor', 'Trabzonspor'),
  (5, 6, 'Galatasaray', 'Kocaelispor'),
  (5, 7, 'Beşiktaş', 'Erzurumspor FK'),
  (5, 8, 'Samsunspor', 'Arca Çorum FK'),
  (6, 0, 'Trabzonspor', 'Galatasaray'),
  (6, 1, 'Kasımpaşa', 'Konyaspor'),
  (6, 2, 'İstanbul Başakşehir', 'Gençlerbirliği'),
  (6, 3, 'Amed Sportif Faaliyetler', 'Beşiktaş'),
  (6, 4, 'Göztepe', 'Çaykur Rizespor'),
  (6, 5, 'Arca Çorum FK', 'Corendon Alanyaspor'),
  (6, 6, 'Fenerbahçe', 'Eyüpspor'),
  (6, 7, 'Kocaelispor', 'Gaziantep FK'),
  (6, 8, 'Erzurumspor FK', 'Samsunspor'),
  (7, 0, 'Gaziantep FK', 'Arca Çorum FK'),
  (7, 1, 'Eyüpspor', 'Göztepe'),
  (7, 2, 'Corendon Alanyaspor', 'Erzurumspor FK'),
  (7, 3, 'Çaykur Rizespor', 'Fenerbahçe'),
  (7, 4, 'Gençlerbirliği', 'Amed Sportif Faaliyetler'),
  (7, 5, 'Konyaspor', 'İstanbul Başakşehir'),
  (7, 6, 'Galatasaray', 'Kasımpaşa'),
  (7, 7, 'Beşiktaş', 'Kocaelispor'),
  (7, 8, 'Samsunspor', 'Trabzonspor'),
  (8, 0, 'Trabzonspor', 'Beşiktaş'),
  (8, 1, 'Kasımpaşa', 'Samsunspor'),
  (8, 2, 'İstanbul Başakşehir', 'Gaziantep FK'),
  (8, 3, 'Amed Sportif Faaliyetler', 'Konyaspor'),
  (8, 4, 'Gençlerbirliği', 'Galatasaray'),
  (8, 5, 'Arca Çorum FK', 'Çaykur Rizespor'),
  (8, 6, 'Fenerbahçe', 'Corendon Alanyaspor'),
  (8, 7, 'Kocaelispor', 'Göztepe'),
  (8, 8, 'Erzurumspor FK', 'Eyüpspor'),
  (9, 0, 'Gaziantep FK', 'Erzurumspor FK'),
  (9, 1, 'Eyüpspor', 'Kasımpaşa'),
  (9, 2, 'Corendon Alanyaspor', 'Kocaelispor'),
  (9, 3, 'Çaykur Rizespor', 'Trabzonspor'),
  (9, 4, 'Göztepe', 'Arca Çorum FK'),
  (9, 5, 'Konyaspor', 'Gençlerbirliği'),
  (9, 6, 'Galatasaray', 'Fenerbahçe'),
  (9, 7, 'Beşiktaş', 'İstanbul Başakşehir'),
  (9, 8, 'Samsunspor', 'Amed Sportif Faaliyetler'),
  (10, 0, 'Trabzonspor', 'Gaziantep FK'),
  (10, 1, 'Kasımpaşa', 'Beşiktaş'),
  (10, 2, 'İstanbul Başakşehir', 'Samsunspor'),
  (10, 3, 'Amed Sportif Faaliyetler', 'Eyüpspor'),
  (10, 4, 'Gençlerbirliği', 'Corendon Alanyaspor'),
  (10, 5, 'Konyaspor', 'Galatasaray'),
  (10, 6, 'Fenerbahçe', 'Göztepe'),
  (10, 7, 'Kocaelispor', 'Çaykur Rizespor'),
  (10, 8, 'Erzurumspor FK', 'Arca Çorum FK'),
  (11, 0, 'Gaziantep FK', 'Kasımpaşa'),
  (11, 1, 'Eyüpspor', 'Kocaelispor'),
  (11, 2, 'Corendon Alanyaspor', 'Trabzonspor'),
  (11, 3, 'Çaykur Rizespor', 'Erzurumspor FK'),
  (11, 4, 'Göztepe', 'İstanbul Başakşehir'),
  (11, 5, 'Arca Çorum FK', 'Fenerbahçe'),
  (11, 6, 'Galatasaray', 'Amed Sportif Faaliyetler'),
  (11, 7, 'Beşiktaş', 'Gençlerbirliği'),
  (11, 8, 'Samsunspor', 'Konyaspor'),
  (12, 0, 'Trabzonspor', 'Eyüpspor'),
  (12, 1, 'Kasımpaşa', 'Corendon Alanyaspor'),
  (12, 2, 'İstanbul Başakşehir', 'Arca Çorum FK'),
  (12, 3, 'Amed Sportif Faaliyetler', 'Çaykur Rizespor'),
  (12, 4, 'Gençlerbirliği', 'Gaziantep FK'),
  (12, 5, 'Konyaspor', 'Beşiktaş'),
  (12, 6, 'Galatasaray', 'Samsunspor'),
  (12, 7, 'Kocaelispor', 'Fenerbahçe'),
  (12, 8, 'Erzurumspor FK', 'Göztepe'),
  (13, 0, 'Gaziantep FK', 'Amed Sportif Faaliyetler'),
  (13, 1, 'Eyüpspor', 'İstanbul Başakşehir'),
  (13, 2, 'Corendon Alanyaspor', 'Konyaspor'),
  (13, 3, 'Çaykur Rizespor', 'Kasımpaşa'),
  (13, 4, 'Göztepe', 'Trabzonspor'),
  (13, 5, 'Arca Çorum FK', 'Kocaelispor'),
  (13, 6, 'Fenerbahçe', 'Erzurumspor FK'),
  (13, 7, 'Beşiktaş', 'Galatasaray'),
  (13, 8, 'Samsunspor', 'Gençlerbirliği'),
  (14, 0, 'Trabzonspor', 'Arca Çorum FK'),
  (14, 1, 'Kasımpaşa', 'Göztepe'),
  (14, 2, 'İstanbul Başakşehir', 'Fenerbahçe'),
  (14, 3, 'Amed Sportif Faaliyetler', 'Corendon Alanyaspor'),
  (14, 4, 'Gençlerbirliği', 'Eyüpspor'),
  (14, 5, 'Konyaspor', 'Gaziantep FK'),
  (14, 6, 'Galatasaray', 'Çaykur Rizespor'),
  (14, 7, 'Beşiktaş', 'Samsunspor'),
  (14, 8, 'Erzurumspor FK', 'Kocaelispor'),
  (15, 0, 'Gaziantep FK', 'Beşiktaş'),
  (15, 1, 'Eyüpspor', 'Galatasaray'),
  (15, 2, 'Corendon Alanyaspor', 'Samsunspor'),
  (15, 3, 'Çaykur Rizespor', 'İstanbul Başakşehir'),
  (15, 4, 'Göztepe', 'Konyaspor'),
  (15, 5, 'Arca Çorum FK', 'Amed Sportif Faaliyetler'),
  (15, 6, 'Fenerbahçe', 'Trabzonspor'),
  (15, 7, 'Kocaelispor', 'Gençlerbirliği'),
  (15, 8, 'Erzurumspor FK', 'Kasımpaşa'),
  (16, 0, 'Trabzonspor', 'Kocaelispor'),
  (16, 1, 'Kasımpaşa', 'Fenerbahçe'),
  (16, 2, 'İstanbul Başakşehir', 'Erzurumspor FK'),
  (16, 3, 'Amed Sportif Faaliyetler', 'Göztepe'),
  (16, 4, 'Gençlerbirliği', 'Arca Çorum FK'),
  (16, 5, 'Konyaspor', 'Eyüpspor'),
  (16, 6, 'Galatasaray', 'Corendon Alanyaspor'),
  (16, 7, 'Beşiktaş', 'Çaykur Rizespor'),
  (16, 8, 'Samsunspor', 'Gaziantep FK'),
  (17, 0, 'Gaziantep FK', 'Galatasaray'),
  (17, 1, 'Eyüpspor', 'Samsunspor'),
  (17, 2, 'Corendon Alanyaspor', 'İstanbul Başakşehir'),
  (17, 3, 'Çaykur Rizespor', 'Gençlerbirliği'),
  (17, 4, 'Göztepe', 'Beşiktaş'),
  (17, 5, 'Arca Çorum FK', 'Konyaspor'),
  (17, 6, 'Fenerbahçe', 'Amed Sportif Faaliyetler'),
  (17, 7, 'Kocaelispor', 'Kasımpaşa'),
  (17, 8, 'Erzurumspor FK', 'Trabzonspor'),
  (18, 0, 'Corendon Alanyaspor', 'Gaziantep FK'),
  (18, 1, 'Trabzonspor', 'Kasımpaşa'),
  (18, 2, 'Kocaelispor', 'İstanbul Başakşehir'),
  (18, 3, 'Erzurumspor FK', 'Amed Sportif Faaliyetler'),
  (18, 4, 'Fenerbahçe', 'Gençlerbirliği'),
  (18, 5, 'Çaykur Rizespor', 'Konyaspor'),
  (18, 6, 'Arca Çorum FK', 'Galatasaray'),
  (18, 7, 'Eyüpspor', 'Beşiktaş'),
  (18, 8, 'Göztepe', 'Samsunspor'),
  (19, 0, 'İstanbul Başakşehir', 'Trabzonspor'),
  (19, 1, 'Gaziantep FK', 'Eyüpspor'),
  (19, 2, 'Beşiktaş', 'Corendon Alanyaspor'),
  (19, 3, 'Samsunspor', 'Çaykur Rizespor'),
  (19, 4, 'Gençlerbirliği', 'Göztepe'),
  (19, 5, 'Kasımpaşa', 'Arca Çorum FK'),
  (19, 6, 'Konyaspor', 'Fenerbahçe'),
  (19, 7, 'Amed Sportif Faaliyetler', 'Kocaelispor'),
  (19, 8, 'Galatasaray', 'Erzurumspor FK'),
  (20, 0, 'Çaykur Rizespor', 'Gaziantep FK'),
  (20, 1, 'Corendon Alanyaspor', 'Eyüpspor'),
  (20, 2, 'Kasımpaşa', 'İstanbul Başakşehir'),
  (20, 3, 'Trabzonspor', 'Amed Sportif Faaliyetler'),
  (20, 4, 'Erzurumspor FK', 'Gençlerbirliği'),
  (20, 5, 'Kocaelispor', 'Konyaspor'),
  (20, 6, 'Göztepe', 'Galatasaray'),
  (20, 7, 'Arca Çorum FK', 'Beşiktaş'),
  (20, 8, 'Fenerbahçe', 'Samsunspor'),
  (21, 0, 'Gençlerbirliği', 'Trabzonspor'),
  (21, 1, 'Amed Sportif Faaliyetler', 'Kasımpaşa'),
  (21, 2, 'Galatasaray', 'İstanbul Başakşehir'),
  (21, 3, 'Corendon Alanyaspor', 'Çaykur Rizespor'),
  (21, 4, 'Gaziantep FK', 'Göztepe'),
  (21, 5, 'Eyüpspor', 'Arca Çorum FK'),
  (21, 6, 'Beşiktaş', 'Fenerbahçe'),
  (21, 7, 'Samsunspor', 'Kocaelispor'),
  (21, 8, 'Konyaspor', 'Erzurumspor FK'),
  (22, 0, 'Fenerbahçe', 'Gaziantep FK'),
  (22, 1, 'Çaykur Rizespor', 'Eyüpspor'),
  (22, 2, 'Göztepe', 'Corendon Alanyaspor'),
  (22, 3, 'İstanbul Başakşehir', 'Amed Sportif Faaliyetler'),
  (22, 4, 'Kasımpaşa', 'Gençlerbirliği'),
  (22, 5, 'Trabzonspor', 'Konyaspor'),
  (22, 6, 'Kocaelispor', 'Galatasaray'),
  (22, 7, 'Erzurumspor FK', 'Beşiktaş'),
  (22, 8, 'Arca Çorum FK', 'Samsunspor'),
  (23, 0, 'Galatasaray', 'Trabzonspor'),
  (23, 1, 'Konyaspor', 'Kasımpaşa'),
  (23, 2, 'Gençlerbirliği', 'İstanbul Başakşehir'),
  (23, 3, 'Beşiktaş', 'Amed Sportif Faaliyetler'),
  (23, 4, 'Çaykur Rizespor', 'Göztepe'),
  (23, 5, 'Corendon Alanyaspor', 'Arca Çorum FK'),
  (23, 6, 'Eyüpspor', 'Fenerbahçe'),
  (23, 7, 'Gaziantep FK', 'Kocaelispor'),
  (23, 8, 'Samsunspor', 'Erzurumspor FK'),
  (24, 0, 'Arca Çorum FK', 'Gaziantep FK'),
  (24, 1, 'Göztepe', 'Eyüpspor'),
  (24, 2, 'Erzurumspor FK', 'Corendon Alanyaspor'),
  (24, 3, 'Fenerbahçe', 'Çaykur Rizespor'),
  (24, 4, 'Amed Sportif Faaliyetler', 'Gençlerbirliği'),
  (24, 5, 'İstanbul Başakşehir', 'Konyaspor'),
  (24, 6, 'Kasımpaşa', 'Galatasaray'),
  (24, 7, 'Kocaelispor', 'Beşiktaş'),
  (24, 8, 'Trabzonspor', 'Samsunspor'),
  (25, 0, 'Beşiktaş', 'Trabzonspor'),
  (25, 1, 'Samsunspor', 'Kasımpaşa'),
  (25, 2, 'Gaziantep FK', 'İstanbul Başakşehir'),
  (25, 3, 'Konyaspor', 'Amed Sportif Faaliyetler'),
  (25, 4, 'Galatasaray', 'Gençlerbirliği'),
  (25, 5, 'Çaykur Rizespor', 'Arca Çorum FK'),
  (25, 6, 'Corendon Alanyaspor', 'Fenerbahçe'),
  (25, 7, 'Göztepe', 'Kocaelispor'),
  (25, 8, 'Eyüpspor', 'Erzurumspor FK'),
  (26, 0, 'Erzurumspor FK', 'Gaziantep FK'),
  (26, 1, 'Kasımpaşa', 'Eyüpspor'),
  (26, 2, 'Kocaelispor', 'Corendon Alanyaspor'),
  (26, 3, 'Trabzonspor', 'Çaykur Rizespor'),
  (26, 4, 'Arca Çorum FK', 'Göztepe'),
  (26, 5, 'Gençlerbirliği', 'Konyaspor'),
  (26, 6, 'Fenerbahçe', 'Galatasaray'),
  (26, 7, 'İstanbul Başakşehir', 'Beşiktaş'),
  (26, 8, 'Amed Sportif Faaliyetler', 'Samsunspor'),
  (27, 0, 'Gaziantep FK', 'Trabzonspor'),
  (27, 1, 'Beşiktaş', 'Kasımpaşa'),
  (27, 2, 'Samsunspor', 'İstanbul Başakşehir'),
  (27, 3, 'Eyüpspor', 'Amed Sportif Faaliyetler'),
  (27, 4, 'Corendon Alanyaspor', 'Gençlerbirliği'),
  (27, 5, 'Galatasaray', 'Konyaspor'),
  (27, 6, 'Göztepe', 'Fenerbahçe'),
  (27, 7, 'Çaykur Rizespor', 'Kocaelispor'),
  (27, 8, 'Arca Çorum FK', 'Erzurumspor FK'),
  (28, 0, 'Kasımpaşa', 'Gaziantep FK'),
  (28, 1, 'Kocaelispor', 'Eyüpspor'),
  (28, 2, 'Trabzonspor', 'Corendon Alanyaspor'),
  (28, 3, 'Erzurumspor FK', 'Çaykur Rizespor'),
  (28, 4, 'İstanbul Başakşehir', 'Göztepe'),
  (28, 5, 'Fenerbahçe', 'Arca Çorum FK'),
  (28, 6, 'Amed Sportif Faaliyetler', 'Galatasaray'),
  (28, 7, 'Gençlerbirliği', 'Beşiktaş'),
  (28, 8, 'Konyaspor', 'Samsunspor'),
  (29, 0, 'Eyüpspor', 'Trabzonspor'),
  (29, 1, 'Corendon Alanyaspor', 'Kasımpaşa'),
  (29, 2, 'Arca Çorum FK', 'İstanbul Başakşehir'),
  (29, 3, 'Çaykur Rizespor', 'Amed Sportif Faaliyetler'),
  (29, 4, 'Gaziantep FK', 'Gençlerbirliği'),
  (29, 5, 'Beşiktaş', 'Konyaspor'),
  (29, 6, 'Samsunspor', 'Galatasaray'),
  (29, 7, 'Fenerbahçe', 'Kocaelispor'),
  (29, 8, 'Göztepe', 'Erzurumspor FK'),
  (30, 0, 'Amed Sportif Faaliyetler', 'Gaziantep FK'),
  (30, 1, 'İstanbul Başakşehir', 'Eyüpspor'),
  (30, 2, 'Konyaspor', 'Corendon Alanyaspor'),
  (30, 3, 'Kasımpaşa', 'Çaykur Rizespor'),
  (30, 4, 'Trabzonspor', 'Göztepe'),
  (30, 5, 'Kocaelispor', 'Arca Çorum FK'),
  (30, 6, 'Erzurumspor FK', 'Fenerbahçe'),
  (30, 7, 'Galatasaray', 'Beşiktaş'),
  (30, 8, 'Gençlerbirliği', 'Samsunspor'),
  (31, 0, 'Arca Çorum FK', 'Trabzonspor'),
  (31, 1, 'Göztepe', 'Kasımpaşa'),
  (31, 2, 'Fenerbahçe', 'İstanbul Başakşehir'),
  (31, 3, 'Corendon Alanyaspor', 'Amed Sportif Faaliyetler'),
  (31, 4, 'Eyüpspor', 'Gençlerbirliği'),
  (31, 5, 'Gaziantep FK', 'Konyaspor'),
  (31, 6, 'Çaykur Rizespor', 'Galatasaray'),
  (31, 7, 'Samsunspor', 'Beşiktaş'),
  (31, 8, 'Kocaelispor', 'Erzurumspor FK'),
  (32, 0, 'Beşiktaş', 'Gaziantep FK'),
  (32, 1, 'Galatasaray', 'Eyüpspor'),
  (32, 2, 'Samsunspor', 'Corendon Alanyaspor'),
  (32, 3, 'İstanbul Başakşehir', 'Çaykur Rizespor'),
  (32, 4, 'Konyaspor', 'Göztepe'),
  (32, 5, 'Amed Sportif Faaliyetler', 'Arca Çorum FK'),
  (32, 6, 'Trabzonspor', 'Fenerbahçe'),
  (32, 7, 'Gençlerbirliği', 'Kocaelispor'),
  (32, 8, 'Kasımpaşa', 'Erzurumspor FK'),
  (33, 0, 'Kocaelispor', 'Trabzonspor'),
  (33, 1, 'Fenerbahçe', 'Kasımpaşa'),
  (33, 2, 'Erzurumspor FK', 'İstanbul Başakşehir'),
  (33, 3, 'Göztepe', 'Amed Sportif Faaliyetler'),
  (33, 4, 'Arca Çorum FK', 'Gençlerbirliği'),
  (33, 5, 'Eyüpspor', 'Konyaspor'),
  (33, 6, 'Corendon Alanyaspor', 'Galatasaray'),
  (33, 7, 'Çaykur Rizespor', 'Beşiktaş'),
  (33, 8, 'Gaziantep FK', 'Samsunspor'),
  (34, 0, 'Galatasaray', 'Gaziantep FK'),
  (34, 1, 'Samsunspor', 'Eyüpspor'),
  (34, 2, 'İstanbul Başakşehir', 'Corendon Alanyaspor'),
  (34, 3, 'Gençlerbirliği', 'Çaykur Rizespor'),
  (34, 4, 'Beşiktaş', 'Göztepe'),
  (34, 5, 'Konyaspor', 'Arca Çorum FK'),
  (34, 6, 'Amed Sportif Faaliyetler', 'Fenerbahçe'),
  (34, 7, 'Kasımpaşa', 'Kocaelispor'),
  (34, 8, 'Trabzonspor', 'Erzurumspor FK');
-- ======== BİTTİ 10_seed.sql ========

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

-- ======== BAŞLA 30_push.sql ========
-- 30_push.sql — Bildirim (Web Push) için veritabanı tarafı.
-- Tablolar (push_subscriptions, notification_prefs, app_secrets, notifications_sent) 00_schema.sql'de.
-- Gönderimi Edge Function `bildirim` yapar (service_role ile); VAPID anahtarlarını ilk çalışmada kendisi üretip
-- app_secrets'a yazar. İnsan eli değmez, hiçbir sır repoda ya da tarayıcıda durmaz.
-- Yeniden çalıştırılabilir (6. tur güncellemesi bu dosyayı yeniden uygular).

-- Cron belirteci: 40_cron.sql bunu x-cron-token başlığında gönderir, fonksiyon app_secrets ile karşılaştırır.
-- (Supabase'te pgcrypto `extensions` şemasındadır.)
insert into public.app_secrets (name, value)
values ('cron_token', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (name) do nothing;

-- Tarayıcının pushManager.subscribe için kullandığı açık VAPID anahtarı (base64url). Henüz üretilmediyse null.
create or replace function public.vapid_public_key() returns text
language sql stable security definer set search_path = '' as $$
  select s.value from public.app_secrets s where s.name = 'vapid_public';
$$;

revoke all on function public.vapid_public_key() from public, anon, authenticated;
grant execute on function public.vapid_public_key() to authenticated;

-- Kurulum anı: bundan önce biten haftalar için bildirim gitmez (aşağıdaki tetik).
insert into public.app_secrets (name, value)
values ('kurulum_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
on conflict (name) do nothing;

-- Geçmiş haftalar için "hafta bitti" bildirimi GİTMESİN (seçilen yol, belgelendi):
-- Bir hafta tamamlandığında (9 maçın iki skoru da girili) haftanın son maçı KURULUMDAN ÖNCE oynanmışsa ya da
-- başlama saatleri bilinmiyorsa (eski siteden aktarma, ilk otomatik doldurma) `sonuc:<hafta>` anahtarı
-- notifications_sent'e önceden yazılır; fonksiyon bu anahtarı görünce bildirim göndermez.
-- Kurulumdan sonra oynanan hafta, sonucu ne kadar geç girilirse girilsin işaretlenmez; fonksiyon kendi şartıyla
-- ("haftanın en yeni sonucu son 48 saat içinde ve eski siteden değil") bildirir.
create or replace function private.mark_old_week_notified() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  w  smallint := new.week;
  at timestamptz;
begin
  begin
    at := (select s.value from public.app_secrets s where s.name = 'kurulum_at')::timestamptz;
  exception when others then
    at := null;
  end;
  if (select count(*) from public.results r
       where r.week = w and r.home is not null and r.away is not null) >= 9
     and coalesce((select max(f.kickoff) from public.fixtures f where f.week = w), '-infinity'::timestamptz)
         < coalesce(at, now())
  then
    insert into public.notifications_sent (key) values ('sonuc:' || w) on conflict (key) do nothing;
  end if;
  return null;
end $$;

revoke all on function private.mark_old_week_notified() from public, anon, authenticated;

drop trigger if exists results_mark_old_week on public.results;
create trigger results_mark_old_week after insert or update on public.results
  for each row execute function private.mark_old_week_notified();

-- 6. tur: Admin > Oyuncular'da bildirim durumu. Yalnız admin. Abonelik adresi/anahtarı DÖNMEZ, yalnız var/yok.
--   player_id null + name 'Admin': admin hesap(lar)ı.
--   push: hesabın en az bir aboneliği var · reminders: "hatırlatma" tercihi (satır yoksa açık) · linked: oyuncuya hesap bağlı
create or replace function public.admin_push_status()
returns table (player_id smallint, name text, linked boolean, push boolean, reminders boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    select p.id, p.name, p.user_id is not null,
           p.user_id is not null and exists (select 1 from public.push_subscriptions s where s.user_id = p.user_id),
           coalesce((select n.reminders from public.notification_prefs n where n.user_id = p.user_id), true)
      from public.players p
    union all
    select null::smallint, 'Admin'::text, true,
           exists (select 1 from public.push_subscriptions s join public.admins a on a.user_id = s.user_id),
           coalesce((select bool_or(n.reminders) from public.notification_prefs n join public.admins a on a.user_id = n.user_id), true)
     order by 1 nulls last;
end $$;

revoke all on function public.admin_push_status() from public, anon, authenticated;
grant execute on function public.admin_push_status() to authenticated;
-- ======== BİTTİ 30_push.sql ========

-- ======== BAŞLA 40_cron.sql ========
-- 40_cron.sql — Zamanlanmış işler (pg_cron + pg_net). Yalnız Supabase'te çalışır; testlerde (PGlite) atlanır.
-- https://pnupjyczsxwagipaecyf.supabase.co yer tutucusunu tools/build-setup.mjs proje adresiyle doldurur.
--
--   akd-sonuc    her 5 dakikada  private.sync_tick()     TheSportsDB'den maç saati/sonuç ya da gol (tick başına en çok 1 istek;
--                                                         sıra 20_sync.sql pick_job); kapanan haftaların kilit damgası;
--                                                         18. hafta kapanınca bir kez devre dondurma (80_season.sql)
--   akd-bildirim her 5 dakikada  private.call_bildirim() Edge Function `bildirim` {"job":"cron"} (6. tur: 30 dakikalık
--                                                         "son çağrı" kaçmasın; ayda ~8.6 bin çağrı, ücretsiz sınırın altında)

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- Önce önceki isteklerin yanıtlarını işler, sonra pick_round'un seçtiği hafta için TEK istek atar.
create or replace function private.sync_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare
  rec  record;
  resp record;
  job  record;
  url  text;
  req  bigint;
begin
  for rec in select l.id, l.requested_at from private.fetch_log l where l.processed_at is null order by l.id loop
    select h.status_code, h.content, h.error_msg, h.timed_out into resp
      from net._http_response h where h.id = rec.id;
    if found then
      perform private.process_fetch(rec.id, resp.status_code, resp.content,
                                    coalesce(resp.error_msg, case when resp.timed_out then 'zaman aşımı' end));
    elsif rec.requested_at < now() - interval '30 minutes' then
      update private.fetch_log l set processed_at = now(), ok = false, note = 'yanıt gelmedi' where l.id = rec.id;
    end if;
  end loop;

  delete from private.fetch_log l where l.requested_at < now() - interval '30 days';

  -- Kapanan haftaların bütün maçlarına kilit damgası (6. tur; sonradan saat değişse de hafta yeniden açılmaz).
  perform private.stamp_locks();

  -- Devre dondurma (80_season.sql; yoksa ya da hata verirse sonuç senkronu yine sürer).
  begin
    perform private.freeze_half();
  exception when others then
    raise warning 'freeze_half: %', sqlerrm;
  end;

  select * into job from private.pick_job(now()) limit 1;
  if job.kind is null then
    return;
  end if;
  if job.kind = 'timeline' then
    url := 'https://www.thesportsdb.com/api/v1/json/123/lookuptimeline.php?id=' || job.event_id;
  else
    url := 'https://www.thesportsdb.com/api/v1/json/123/eventsround.php?id=4339&r=' || job.round || '&s=2026-2027';
  end if;
  req := net.http_get(url := url, timeout_milliseconds := 10000);
  insert into private.fetch_log (id, round, requested_at, kind, event_id) values (req, job.round, now(), job.kind, job.event_id)
  on conflict (id) do update set round = excluded.round, requested_at = excluded.requested_at, kind = excluded.kind,
                                 event_id = excluded.event_id, processed_at = null, ok = null, note = null;
end $$;

-- Edge Function'ı cron belirteciyle çağırır (belirteç app_secrets'ta, 30_push.sql üretir).
create or replace function private.call_bildirim() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://pnupjyczsxwagipaecyf.supabase.co/functions/v1/bildirim',
    body := '{"job":"cron"}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-token', (select s.value from public.app_secrets s where s.name = 'cron_token')
    ),
    timeout_milliseconds := 15000
  );
$$;

revoke all on function private.sync_tick(), private.call_bildirim() from public, anon, authenticated;

-- Aynı adla yeniden çalıştırılırsa iş güncellenir (çift iş oluşmaz).
select cron.schedule('akd-sonuc', '*/5 * * * *', $cron$select private.sync_tick()$cron$);
select cron.schedule('akd-bildirim', '*/5 * * * *', $cron$select private.call_bildirim()$cron$);
-- ======== BİTTİ 40_cron.sql ========

-- ======== BAŞLA 50_admin.sql ========
-- 50_admin.sql — Admin RPC'leri ve kurulum yardımcısı.
-- Hepsi security definer + search_path = ''; içeride is_admin() kontrolü var (link_users yalnız postgres).

-- Yardımcı: JSON değer [lo, hi] aralığında tam sayı mı? Uygunsa null, değilse sebep döner.
-- nullable: JSON null / eksik alan kabul edilir.
create or replace function private.json_int_problem(v jsonb, lo int, hi int, nullable boolean) returns text
language plpgsql immutable set search_path = '' as $$
declare
  x numeric;
begin
  if v is null or jsonb_typeof(v) = 'null' then
    return case when nullable then null else 'eksik' end;
  end if;
  if jsonb_typeof(v) <> 'number' then
    return 'sayı değil';
  end if;
  x := (v #>> '{}')::numeric;
  if x <> trunc(x) then
    return 'tam sayı değil';
  end if;
  if x < lo or x > hi then
    return 'aralık dışı';
  end if;
  return null;
end $$;

revoke all on function private.json_int_problem(jsonb, int, int, boolean) from public, anon, authenticated;

-- Eski siteden (eski site yedek dosyası → fromLegacy) veri aktarır. Yalnız admin. Kilit kuralını ATLAR (eski veri).
--   preds: [{player:"Batuhan", week:1, idx:0, home:2|null, away:1|null}]
--   res:   [{week, idx, home, away}]
-- Var olanın üstüne yazmaz (on conflict do nothing) → aynı dosya iki kez aktarılırsa ikincisi hiçbir şey eklemez.
-- Tek istisna: otomatik (source='api') sonuç eski sitedekinden farklıysa eski değer yazılır (source='legacy');
-- API skoru fixtures.api_* içinde durduğundan fark admin_conflicts()'te görünür, admin "API'yi kabul et" diyebilir.
-- Başlama saati henüz gelmemiş maçın sonucu aktarılmaz (eski yedek değiştirilmiş olabilir).
-- Sonuçlar source='legacy'. Dönüş: {predictions_inserted, predictions_existing, results_inserted,
-- results_existing, results_replaced_api, skipped:[{item, reason}]}.
create or replace function public.import_legacy(preds jsonb, res jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  it      jsonb;
  pid     smallint;
  reason  text;
  n       int;
  p_ins   int := 0;
  p_ex    int := 0;
  r_ins   int := 0;
  r_ex    int := 0;
  r_rep   int := 0;
  rw      smallint;
  ri      smallint;
  cur     public.results%rowtype;
  skipped jsonb := '[]'::jsonb;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  if preds is not null and jsonb_typeof(preds) not in ('array', 'null') then
    raise exception 'preds dizi olmalı' using errcode = '22023';
  end if;
  if res is not null and jsonb_typeof(res) not in ('array', 'null') then
    raise exception 'res dizi olmalı' using errcode = '22023';
  end if;

  for it in select e from jsonb_array_elements(case when jsonb_typeof(preds) = 'array' then preds else '[]' end) e loop
    reason := null;
    pid := null;
    if jsonb_typeof(it) <> 'object' then
      reason := 'nesne değil';
    else
      if jsonb_typeof(it->'player') = 'string' then
        select p.id into pid from public.players p where p.name = it->>'player';
      end if;
      if pid is null then
        reason := 'bilinmeyen oyuncu';
      end if;
      reason := coalesce(reason,
        (select 'hafta: ' || private.json_int_problem(it->'week', 1, 34, false)),
        (select 'maç: '   || private.json_int_problem(it->'idx', 0, 8, false)),
        (select 'ev: '    || private.json_int_problem(it->'home', 0, 99, true)),
        (select 'dep: '   || private.json_int_problem(it->'away', 0, 99, true)));
      if reason is null and coalesce(jsonb_typeof(it->'home'), 'null') = 'null'
                        and coalesce(jsonb_typeof(it->'away'), 'null') = 'null' then
        reason := 'boş tahmin';
      end if;
    end if;
    if reason is not null then
      skipped := skipped || jsonb_build_array(jsonb_build_object('item', it, 'reason', reason));
      continue;
    end if;

    insert into public.predictions (player_id, week, idx, home, away)
    values (pid, (it->>'week')::numeric::smallint, (it->>'idx')::numeric::smallint,
            (it->>'home')::numeric::smallint, (it->>'away')::numeric::smallint)
    on conflict do nothing;
    get diagnostics n = row_count;
    if n > 0 then p_ins := p_ins + 1; else p_ex := p_ex + 1; end if;
  end loop;

  for it in select e from jsonb_array_elements(case when jsonb_typeof(res) = 'array' then res else '[]' end) e loop
    reason := null;
    if jsonb_typeof(it) <> 'object' then
      reason := 'nesne değil';
    else
      reason := coalesce(
        (select 'hafta: ' || private.json_int_problem(it->'week', 1, 34, false)),
        (select 'maç: '   || private.json_int_problem(it->'idx', 0, 8, false)),
        (select 'ev: '    || private.json_int_problem(it->'home', 0, 99, true)),
        (select 'dep: '   || private.json_int_problem(it->'away', 0, 99, true)));
      if reason is null and coalesce(jsonb_typeof(it->'home'), 'null') = 'null'
                        and coalesce(jsonb_typeof(it->'away'), 'null') = 'null' then
        reason := 'boş sonuç';
      end if;
      if reason is null and exists (select 1 from public.fixtures f
                                     where f.week = (it->>'week')::numeric::smallint
                                       and f.idx = (it->>'idx')::numeric::smallint
                                       and f.kickoff > now()) then
        reason := 'maç henüz oynanmadı';
      end if;
    end if;
    if reason is not null then
      skipped := skipped || jsonb_build_array(jsonb_build_object('item', it, 'reason', reason));
      continue;
    end if;

    rw := (it->>'week')::numeric::smallint;
    ri := (it->>'idx')::numeric::smallint;
    select * into cur from public.results x where x.week = rw and x.idx = ri;
    if not found then
      insert into public.results (week, idx, home, away, source)
      values (rw, ri, (it->>'home')::numeric::smallint, (it->>'away')::numeric::smallint, 'legacy')
      on conflict do nothing;
      get diagnostics n = row_count;
      if n > 0 then r_ins := r_ins + 1; else r_ex := r_ex + 1; end if;
    elsif cur.source = 'api'
          and (cur.home, cur.away) is distinct from ((it->>'home')::numeric::smallint, (it->>'away')::numeric::smallint) then
      update public.results x
         set home = (it->>'home')::numeric::smallint, away = (it->>'away')::numeric::smallint, source = 'legacy'
       where x.week = rw and x.idx = ri and x.source = 'api';
      r_rep := r_rep + 1;
    else
      r_ex := r_ex + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'predictions_inserted', p_ins, 'predictions_existing', p_ex,
    'results_inserted', r_ins, 'results_existing', r_ex,
    'results_replaced_api', r_rep,
    'skipped', skipped);
end $$;

-- Admin: maçın sonucunu TheSportsDB skoruyla (fixtures.api_home/api_away) değiştirir, source='api' olur.
create or replace function public.admin_accept_api(w smallint, i smallint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  fx public.fixtures%rowtype;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  select * into fx from public.fixtures f where f.week = w and f.idx = i;
  if not found then
    raise exception 'maç yok: %/%', w, i using errcode = '22023';
  end if;
  if fx.api_home is null or fx.api_away is null then
    raise exception 'bu maçın API skoru yok' using errcode = '22023';
  end if;
  insert into public.results (week, idx, home, away, source)
  values (w, i, fx.api_home, fx.api_away, 'api')
  on conflict (week, idx) do update set home = excluded.home, away = excluded.away, source = 'api';
end $$;

-- Admin: elle (admin) ya da eski siteden (legacy) girilmiş sonucu TheSportsDB'nin bitmiş maç skorundan farklı olanlar.
create or replace function public.admin_conflicts()
returns table (week smallint, idx smallint, home text, away text,
               res_home smallint, res_away smallint, api_home smallint, api_away smallint, source text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    select f.week, f.idx, f.home, f.away, r.home, r.away, f.api_home, f.api_away, r.source
      from public.fixtures f
      join public.results r on r.week = f.week and r.idx = f.idx
     where r.source in ('admin', 'legacy')
       and f.api_home is not null and f.api_away is not null
       and f.status in ('FT', 'AET', 'PEN')
       and (r.home is distinct from f.api_home or r.away is distinct from f.api_away)
     order by f.week, f.idx;
end $$;

-- Admin: otomatik sonuç durumu. Haftası çekilmiş ya da sonucu beklenen her hafta için bir satır; en son çekilen önce.
--   last_requested:  son istek zamanı
--   last_ok:         son BAŞARILI isteğin zamanı (hiç yoksa null)
--   last_note:       son işlenen istek başarısızsa hatası (ör. "HTTP 429: error code: 1015"), başarılıysa null
--   pending_results: başlama + 105 dk geçmiş, sonucu olmayan maç sayısı
create or replace function public.admin_sync_status()
returns table (round smallint, last_requested timestamptz, last_ok timestamptz, last_note text, pending_results int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    with pend as (
      select f.week, count(*)::int as n
        from public.fixtures f
       where f.kickoff is not null and f.kickoff + interval '105 minutes' <= now()
         and not exists (select 1 from public.results x
                          where x.week = f.week and x.idx = f.idx and x.home is not null and x.away is not null)
       group by f.week
    ), lastreq as (
      select l.round as wk, max(l.requested_at) as req_at,
             max(l.requested_at) filter (where l.ok) as ok_at
        from private.fetch_log l group by l.round
    ), lastdone as (
      select distinct on (l.round) l.round as wk, l.ok, l.note
        from private.fetch_log l
       where l.processed_at is not null
       order by l.round, l.requested_at desc
    )
    select wk.week, lr.req_at, lr.ok_at, case when ld.ok then null else ld.note end, coalesce(p.n, 0)
      from public.weeks wk
      left join lastreq lr on lr.wk = wk.week
      left join lastdone ld on ld.wk = wk.week
      left join pend p on p.week = wk.week
     where lr.req_at is not null or p.n is not null
     order by lr.req_at desc nulls last, wk.week;
end $$;

revoke all on function public.import_legacy(jsonb, jsonb), public.admin_accept_api(smallint, smallint),
                       public.admin_conflicts(), public.admin_sync_status()
  from public, anon, authenticated;
grant execute on function public.import_legacy(jsonb, jsonb), public.admin_accept_api(smallint, smallint),
                          public.admin_conflicts(), public.admin_sync_status()
  to authenticated;

-- Kurulum yardımcısı (yalnız postgres, SQL Editor'den elle): Authentication'da açılan hesapları oyunculara bağlar.
--   <login>@akd.example.com → players.user_id ; admin@akd.example.com → admins
-- Dönüş: {"linked":[...], "missing":[...], "admin": true|false}. Tekrar çalıştırmak güvenli.
create or replace function public.link_users() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  linked  jsonb;
  missing jsonb;
  adm     boolean;
begin
  update public.players p
     set user_id = u.id
    from auth.users u
   where lower(u.email) = p.login || '@akd.example.com'
     and p.user_id is distinct from u.id;

  select coalesce(jsonb_agg(p.name order by p.id) filter (where p.user_id is not null), '[]'::jsonb),
         coalesce(jsonb_agg(p.name order by p.id) filter (where p.user_id is null), '[]'::jsonb)
    into linked, missing
    from public.players p;

  insert into public.admins (user_id)
  select u.id from auth.users u where lower(u.email) = 'admin@akd.example.com'
  on conflict (user_id) do nothing;

  adm := exists (select 1 from public.admins a join auth.users u on u.id = a.user_id
                  where lower(u.email) = 'admin@akd.example.com');

  return jsonb_build_object('linked', linked, 'missing', missing, 'admin', adm);
end $$;

revoke all on function public.link_users() from public, anon, authenticated, service_role;
-- ======== BİTTİ 50_admin.sql ========

-- ======== BAŞLA 60_invite.sql ========
-- 60_invite.sql — Davet koduyla giriş.
-- Admin her oyuncu için tek kullanımlık, 7 gün geçerli bir kod üretir (AKD-XXXX-XXXX). Oyuncu kodu ve kendi seçtiği
-- şifreyi "davet" Edge Function'ına verir; fonksiyon hesabı açar (ya da var olan hesabın şifresini değiştirir) ve
-- oyuncuya bağlar. Kimse başkasının şifresini bilmez; şifre unutulursa admin yeni kod üretir.
--
--   * Kod düz metin SAKLANMAZ: invites.code_hash = encode(extensions.digest(upper(kod), 'sha256'), 'hex').
--   * Aynı hedefe yeni kod üretilince kullanılmamış eski kodlar silinir (geçersiz olur).
--   * Tek kullanım: invite_claim "update ... where used_at is null returning" ile; iki eşzamanlı istekten biri kazanır.
--   * Kaba kuvvet freni: aynı IP'den 10 dakikada 10 başarısız deneme → bekle (IP de özetlenerek saklanır). IP'den bağımsız
--     genel tavan: 10 dakikada toplam 100 başarısız deneme → herkes bekler (IP uydurmak freni atlatmaz). IP gelmezse
--     yalnız genel tavan uygulanır (boş IP'liler tek kovada birbirini kilitlemesin). Sayma ve yazma kilit altında.
--   * invites ve invite_attempts tarayıcıya kapalı (RLS açık, politika yok). invite_* fonksiyonları yalnız
--     service_role (Edge Function) çağırır; admin_* fonksiyonları içeride is_admin() denetler.
--
-- Kurulumda ilk admin kodu SQL Editor'den:  select private.bootstrap_admin_invite();

-- ---------- TABLOLAR ----------

create table public.invites (
  code_hash  text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  player_id  smallint references public.players(id) on delete cascade,   -- admin davetinde boş
  is_admin   boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at    timestamptz,
  check ((player_id is not null) <> is_admin)                            -- hedef ya oyuncu ya admin
);

create index invites_player_idx on public.invites (player_id);

-- Başarısız davet denemeleri (yalnız IP özeti ve zaman).
create table public.invite_attempts (
  id      bigint generated always as identity primary key,
  ip_hash text not null,
  at      timestamptz not null default now()
);

create index invite_attempts_ip_idx on public.invite_attempts (ip_hash, at desc);

alter table public.invites         enable row level security;
alter table public.invite_attempts enable row level security;
revoke all on public.invites, public.invite_attempts from public, anon, authenticated;

-- ---------- YARDIMCILAR (private) ----------

-- Okunur kod: AKD-XXXX-XXXX; karışan harfler yok (0/O, 1/I/L). 31 harfli alfabeden 8 karakter (~40 bit).
-- Bayt % 31 eğilimini önlemek için 248 ve üstü baytlar atılır.
create or replace function private.invite_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  b   bytea;
  v   int;
  i   int;
  out text := '';
begin
  while length(out) < 8 loop
    b := extensions.gen_random_bytes(16);
    for i in 0 .. length(b) - 1 loop
      v := get_byte(b, i);
      if v < 248 then
        out := out || substr(alphabet, v % 31 + 1, 1);
        exit when length(out) = 8;
      end if;
    end loop;
  end loop;
  return 'AKD-' || substr(out, 1, 4) || '-' || substr(out, 5, 4);
end $$;

create or replace function private.invite_hash(code text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(upper(code), 'sha256'), 'hex');
$$;

-- Hedefin kullanılmamış eski davetlerini siler, yenisini yazar, düz kodu döndürür (yalnız bu sefer görünür).
create or replace function private.new_invite(p_player smallint, p_admin boolean) returns text
language plpgsql volatile set search_path = '' as $$
declare
  c text;
begin
  if coalesce(p_admin, false) then
    if p_player is not null then
      raise exception 'admin daveti oyuncuya bağlanmaz' using errcode = '22023';
    end if;
  elsif p_player is null or not exists (select 1 from public.players p where p.id = p_player) then
    raise exception 'oyuncu yok' using errcode = '22023';
  end if;

  delete from public.invites i
   where i.used_at is null
     and (case when coalesce(p_admin, false) then i.is_admin else i.player_id = p_player end);

  loop
    c := private.invite_code();
    insert into public.invites (code_hash, player_id, is_admin, expires_at)
    values (private.invite_hash(c), case when coalesce(p_admin, false) then null else p_player end,
            coalesce(p_admin, false), now() + interval '7 days')
    on conflict (code_hash) do nothing;
    exit when found;
  end loop;
  return c;
end $$;

-- Kurulum yardımcısı (yalnız postgres, SQL Editor'den): ilk admin davet kodunu üretir. Admin şifresini unutursa da çalışır.
create or replace function private.bootstrap_admin_invite() returns text
language sql volatile set search_path = '' as $$
  select private.new_invite(null, true);
$$;

revoke all on function private.invite_code(), private.invite_hash(text), private.new_invite(smallint, boolean),
                       private.bootstrap_admin_invite()
  from public, anon, authenticated, service_role;

-- ---------- ADMIN ----------

-- Yeni davet kodu (yalnız admin). Oyuncu için: admin_create_invite(3); admin için: admin_create_invite(null, true).
create or replace function public.admin_create_invite(p_player smallint, p_admin boolean default false) returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return private.new_invite(p_player, coalesce(p_admin, false));
end $$;

-- Oyuncuların hesap ve davet durumu (yalnız admin). Son satır admin hesabı (player_id boş, name 'Admin').
--   linked:  hesap bağlı · pending: kullanılmamış ve süresi dolmamış davet var · expires_at: o davetin bitişi
create or replace function public.admin_invite_status()
returns table (player_id smallint, name text, linked boolean, pending boolean, expires_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    with open_inv as (
      select i.player_id as pid, i.is_admin as adm, max(i.expires_at) as exp
        from public.invites i
       where i.used_at is null and i.expires_at > now()
       group by i.player_id, i.is_admin
    )
    select s.pid, s.nm, s.lk, s.pd, s.ex
      from (
        select p.id as pid, p.name as nm, p.user_id is not null as lk, o.exp is not null as pd, o.exp as ex, 0 as ord
          from public.players p
          left join open_inv o on o.pid = p.id and not o.adm
        union all
        select null::smallint, 'Admin'::text, exists (select 1 from public.admins a), o.exp is not null, o.exp, 1
          from (select 1) one
          left join open_inv o on o.adm
      ) s
     order by s.ord, s.pid;
end $$;

revoke all on function public.admin_create_invite(smallint, boolean), public.admin_invite_status()
  from public, anon, authenticated;
grant execute on function public.admin_create_invite(smallint, boolean), public.admin_invite_status()
  to authenticated;

-- ---------- EDGE FUNCTION (yalnız service_role) ----------

-- Daveti kullanıldı işaretler (tek kullanım) ve hedefi döndürür. Kaba kuvvet frenini de burada uygular.
--   p_hash: kodun özeti (biçimi bozuk kodda null) · p_ip: istemci IP'si (yalnız özeti saklanır)
-- Dönüş: {"error":"rate"} | {"error":"invalid"} |
--        {"login": "furkan"|"admin", "user_id": uuid|null, "is_admin": bool, "player_id": n|null}
create or replace function public.invite_claim(p_hash text, p_ip text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  has_ip boolean := nullif(p_ip, '') is not null;
  iph text := encode(extensions.digest(coalesce(nullif(p_ip, ''), '?'), 'sha256'), 'hex');
  inv public.invites%rowtype;
  lg  text;
  uid uuid;
begin
  -- eşzamanlı istekler sırayla sayılıp yazılır: bir istek yığını sınırı aşamaz
  perform pg_advisory_xact_lock(hashtext('public.invite_claim'));
  if (select count(*) from public.invite_attempts a where a.at > now() - interval '10 minutes') >= 100
     or (has_ip and (select count(*) from public.invite_attempts a
                      where a.ip_hash = iph and a.at > now() - interval '10 minutes') >= 10) then
    return jsonb_build_object('error', 'rate');
  end if;

  update public.invites i set used_at = now()
   where i.code_hash = p_hash and i.used_at is null and i.expires_at > now()
  returning * into inv;

  if not found then
    delete from public.invite_attempts a where a.at < now() - interval '1 day';
    insert into public.invite_attempts (ip_hash) values (iph);
    return jsonb_build_object('error', 'invalid');
  end if;

  if inv.is_admin then
    lg := 'admin';
  else
    select p.login, p.user_id into lg, uid from public.players p where p.id = inv.player_id;
  end if;
  -- hesap elle açılmış ama bağlanmamışsa onu kullan (yeniden açmaya çalışma)
  uid := coalesce(uid, (select u.id from auth.users u where lower(u.email) = lg || '@akd.example.com' limit 1));

  return jsonb_build_object('login', lg, 'user_id', uid, 'is_admin', inv.is_admin, 'player_id', inv.player_id);
end $$;

-- Hesap açıldıktan / şifre değiştikten sonra: hesabı oyuncuya bağlar ya da admin yapar.
create or replace function public.invite_link(p_hash text, p_user uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  inv public.invites%rowtype;
begin
  select * into inv from public.invites i where i.code_hash = p_hash and i.used_at is not null;
  if not found or p_user is null then
    raise exception 'davet yok' using errcode = '22023';
  end if;
  if inv.is_admin then
    insert into public.admins (user_id) values (p_user) on conflict (user_id) do nothing;
  else
    update public.players p set user_id = p_user where p.id = inv.player_id and p.user_id is distinct from p_user;
  end if;
end $$;

-- Hesap işlemi başarısız olursa daveti geri açar (kod yeniden denenebilir). Admin bu arada aynı hedefe yeni kod
-- ürettiyse eski kod açılmaz (aynı kişi için iki geçerli kod olmasın).
create or replace function public.invite_release(p_hash text) returns void
language sql volatile security definer set search_path = '' as $$
  update public.invites i set used_at = null
   where i.code_hash = p_hash and i.used_at is not null
     and not exists (select 1 from public.invites j
                      where j.is_admin = i.is_admin and j.player_id is not distinct from i.player_id
                        and j.created_at > i.created_at);
$$;

revoke all on function public.invite_claim(text, text), public.invite_link(text, uuid), public.invite_release(text)
  from public, anon, authenticated;
grant execute on function public.invite_claim(text, text), public.invite_link(text, uuid), public.invite_release(text)
  to service_role;
-- ======== BİTTİ 60_invite.sql ========

-- ======== BAŞLA 70_game.sql ========
-- 70_game.sql — JOKER ve DERBİ (4. tur) + çarpanlı puan görünümleri.
-- Sıra: 00_schema → 10_seed → 20_sync → 30_push → 40_cron → 50_admin → 60_invite → 70_game → 70_reactions.
-- Var olan bir projeye de uygulanabilir ve yeniden çalıştırılabilir (if not exists / drop if exists); 14. işten beri 00_schema
-- KİLİT bölümünü (public.match_writable) ister ve ardından 80_season uygulanır (admin_set_setting'in güncel hali orada).
-- 17 tools/build-setup.mjs tarafından doldurulur (varsayılan 16).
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

insert into public.app_settings (key, value) values ('rules_from_week', '17'::jsonb)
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

-- ======== BAŞLA 70_reactions.sql ========
-- 70_reactions.sql — Tahminlere tepki (👏 😂 🔥 🤡 😱). 70_game.sql'den sonra.
-- Var olan bir projeye de tek başına uygulanabilir ve yeniden çalıştırılabilir.
--
-- Kurallar:
--   * Tepki yalnız kilitli maçta (başkasının tahmini o zaman görünür) ve tahmini olan hedefe verilir.
--   * Herkes yalnız kendi adına tepki verir/değiştirir/siler; kendine tepki yok. Maç başına hedef başına tek tepki.
--   * Okuma: üyeler (oyuncu ya da admin), yalnız kilitli maç. Tepkiler gizli değil: Realtime yayınında.

create table if not exists public.reactions (
  reactor    smallint not null references public.players(id) on delete cascade,
  target     smallint not null references public.players(id) on delete cascade,
  week       smallint not null,
  idx        smallint not null,
  emoji      text not null check (emoji in ('👏', '😂', '🔥', '🤡', '😱')),
  created_at timestamptz not null default now(),
  primary key (reactor, target, week, idx),
  foreign key (week, idx) references public.fixtures(week, idx),
  check (reactor <> target)
);

create index if not exists reactions_week_idx on public.reactions (week, idx);

-- Hedefin bu maça tahmini var mı? Yalnız kilitli maçta cevap verir (kilitsiz maçta kimin tahmin girdiği sızmasın).
create or replace function public.has_prediction(p smallint, w smallint, i smallint) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.match_locked(w, i)
     and exists (select 1 from public.predictions x where x.player_id = p and x.week = w and x.idx = i);
$$;

revoke all on function public.has_prediction(smallint, smallint, smallint) from public, anon, authenticated;
grant execute on function public.has_prediction(smallint, smallint, smallint) to authenticated;

alter table public.reactions enable row level security;
revoke all on public.reactions from anon, authenticated;
grant select, insert, update, delete on public.reactions to authenticated;

drop policy if exists reactions_read on public.reactions;
drop policy if exists reactions_own_insert on public.reactions;
drop policy if exists reactions_own_update on public.reactions;
drop policy if exists reactions_own_delete on public.reactions;
create policy reactions_read on public.reactions for select to authenticated
  using (public.is_member() and public.match_locked(week, idx));
create policy reactions_own_insert on public.reactions for insert to authenticated
  with check (reactor = public.my_player_id() and reactor <> target
              and public.match_locked(week, idx) and public.has_prediction(target, week, idx));
create policy reactions_own_update on public.reactions for update to authenticated
  using      (reactor = public.my_player_id() and public.match_locked(week, idx))
  with check (reactor = public.my_player_id() and reactor <> target
              and public.match_locked(week, idx) and public.has_prediction(target, week, idx));
create policy reactions_own_delete on public.reactions for delete to authenticated
  using (reactor = public.my_player_id() and public.match_locked(week, idx));

-- Realtime: tepkiler gizli değil (DELETE olayındaki birincil anahtar da sır değil).
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'reactions') then
    alter publication supabase_realtime add table public.reactions;
  end if;
end $$;
-- ======== BİTTİ 70_reactions.sql ========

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

-- ======== BAŞLA 85_goals.sql ========
-- 85_goals.sql — Goller (7. tur): tablo, okuma kuralı, TheSportsDB zaman çizelgesini işleyen saf SQL (ağsız; PGlite'ta test edilir).
-- 80_season.sql'den sonra. Var olan bir projeye de tek başına uygulanabilir ve yeniden çalıştırılabilir.
-- Ağ kısmı 40_cron.sql sync_tick içinde (tick başına yine TEK istek; sıra 20_sync.sql private.pick_job).
-- Bu sezonun geçmiş golleri arşivden 85_goals_seed.sql ile gelir (tools/build-goals-sql.mjs üretir).
--
-- Kurallar:
--   * Gol: strTimeline "Goal" ve ayrıntı Normal Goal / Penalty / Own Goal (Missed Penalty sayılmaz). team_side golün YAZILDIĞI
--     taraf (TheSportsDB strHome; kendi kalesine golde de yararlanan taraf). tsdb_id = idTimeline (yoksa olay+dakika+oyuncu).
--   * Ücretsiz katmanda zaman çizelgesi çoğu maçta kısa (ilk birkaç olay): gol listesi eksik olabilir; sayılar skoru aşmaz
--     ama tutmayabilir. Arayüz eksik listeyi "tam" diye sunmamalı (js/league.js matchGoals.complete).
--   * Oyuncu adları olduğu gibi saklanır (en çok 80 karakter); ekranda textContent ile gösterilir.
--   * Okuma: üyeler (oyuncu ya da admin). Yazma yalnız sunucu (security definer fonksiyonlar, seed). Gizli değil: Realtime yayınında.

create table if not exists public.goals (
  id        bigint generated always as identity primary key,
  week      smallint not null,
  idx       smallint not null,
  minute    smallint check (minute between 0 and 130),
  team_side text not null check (team_side in ('home', 'away')),
  player    text not null check (length(player) between 1 and 80),
  assist    text check (length(assist) between 1 and 80),
  kind      text not null default 'goal' check (kind in ('goal', 'penalty', 'own')),
  tsdb_id   text not null unique check (length(tsdb_id) between 1 and 160),
  season    text not null default '2026-27',
  created_at timestamptz not null default now(),
  foreign key (week, idx) references public.fixtures(week, idx)
);

create index if not exists goals_match_idx on public.goals (week, idx);

alter table public.goals enable row level security;
revoke all on public.goals from anon, authenticated;
grant select on public.goals to authenticated;
drop policy if exists goals_read on public.goals;
create policy goals_read on public.goals for select to authenticated using (public.is_member());

do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'goals') then
    alter publication supabase_realtime add table public.goals;
  end if;
end $$;

-- lookuptimeline.php yanıtını uygular: {"timeline":[...]} ya da {"timeline":null}. Maç fixtures.tsdb_event_id ile bulunur.
-- Var olan gol (tsdb_id) yeniden yazılmaz (değişmişse güncellenir). Kısa çizelge eskisini silmez.
-- Dönüş: {"match": "hafta/sıra" | null, "goals": çizelgedeki gol, "inserted": yeni/güncellenen, "note": ...}
create or replace function private.apply_timeline_json(p_event text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  fx     public.fixtures%rowtype;
  ev     jsonb;
  k      text;
  pl     text;
  ast    text;
  mn     smallint;
  sd     text;
  tid    text;
  n_all  int := 0;
  n_new  int := 0;
  n      int;
begin
  if p_event is null or p_event !~ '^[0-9]{1,12}$' then
    return jsonb_build_object('match', null, 'goals', 0, 'inserted', 0, 'note', 'olay kimliği geçersiz');
  end if;
  select * into fx from public.fixtures f where f.tsdb_event_id = p_event;
  if not found then
    return jsonb_build_object('match', null, 'goals', 0, 'inserted', 0, 'note', 'maç bulunamadı');
  end if;
  if payload is null or jsonb_typeof(payload) <> 'object' or jsonb_typeof(payload->'timeline') is distinct from 'array' then
    return jsonb_build_object('match', fx.week || '/' || fx.idx, 'goals', 0, 'inserted', 0, 'note', 'zaman çizelgesi yok');
  end if;

  for ev in select e from jsonb_array_elements(payload->'timeline') e loop
    continue when jsonb_typeof(ev) <> 'object' or btrim(coalesce(ev->>'strTimeline', '')) <> 'Goal';
    k := case btrim(coalesce(ev->>'strTimelineDetail', ''))
           when 'Normal Goal' then 'goal' when 'Penalty' then 'penalty' when 'Own Goal' then 'own' end;
    continue when k is null;
    pl := left(btrim(coalesce(ev->>'strPlayer', '')), 80);
    continue when pl = '';
    n_all := n_all + 1;
    mn := case when btrim(coalesce(ev->>'intTime', '')) ~ '^[0-9]{1,3}$' and btrim(ev->>'intTime')::int <= 130
               then btrim(ev->>'intTime')::smallint end;
    sd := case when btrim(coalesce(ev->>'strHome', '')) = 'Yes' then 'home' else 'away' end;
    ast := case when k = 'own' then null else nullif(left(btrim(coalesce(ev->>'strAssist', '')), 80), '') end;
    tid := btrim(coalesce(ev->>'idTimeline', ''));
    if tid !~ '^[0-9]{1,12}$' then
      tid := left('x' || p_event || ':' || coalesce(mn::text, '-') || ':' || pl, 160);
    end if;
    insert into public.goals as g (week, idx, minute, team_side, player, assist, kind, tsdb_id)
    values (fx.week, fx.idx, mn, sd, pl, ast, k, tid)
    on conflict (tsdb_id) do update
      set week = excluded.week, idx = excluded.idx, minute = excluded.minute, team_side = excluded.team_side,
          player = excluded.player, assist = excluded.assist, kind = excluded.kind
      where (g.week, g.idx, g.minute, g.team_side, g.player, g.assist, g.kind)
            is distinct from (excluded.week, excluded.idx, excluded.minute, excluded.team_side, excluded.player,
                              excluded.assist, excluded.kind);
    get diagnostics n = row_count;
    n_new := n_new + n;
  end loop;

  return jsonb_build_object('match', fx.week || '/' || fx.idx, 'goals', n_all, 'inserted', n_new,
                            'note', case when n_all = 0 then 'gol yok' end);
end $$;

-- Golleri istenecek sıradaki maç (yoksa satırsız): sonucu girilmiş (0-0 değil), başlama + 105 dk geçmiş ve en çok 7 gün önce,
-- TheSportsDB olay kimliği bilinen, hiç golü olmayan maç; aynı maç için son gol isteği ≥ 6 saat önce (başarısızsa ≥ 10 dk).
-- Sıra: en eski maç önce.
create or replace function private.pick_timeline(now timestamptz)
returns table (week smallint, idx smallint, event_id text)
language sql stable set search_path = '' as $$
  select f.week, f.idx, f.tsdb_event_id
    from public.fixtures f
    join public.results r on r.week = f.week and r.idx = f.idx
   where r.home is not null and r.away is not null and r.home + r.away > 0
     and f.tsdb_event_id ~ '^[0-9]{1,12}$'
     and f.kickoff is not null
     and f.kickoff + interval '105 minutes' <= pick_timeline.now
     and f.kickoff > pick_timeline.now - interval '7 days'
     and not exists (select 1 from public.goals g where g.week = f.week and g.idx = f.idx)
     and not exists (select 1 from private.fetch_log l
                      where l.kind = 'timeline' and l.event_id = f.tsdb_event_id and l.requested_at <= pick_timeline.now
                        and (l.requested_at > pick_timeline.now - interval '6 hours' and l.ok is distinct from false
                             or l.requested_at > pick_timeline.now - interval '10 minutes'))
   order by f.kickoff, f.week, f.idx
   limit 1;
$$;

revoke all on function private.apply_timeline_json(text, jsonb), private.pick_timeline(timestamptz)
  from public, anon, authenticated;
-- ======== BİTTİ 85_goals.sql ========

-- ======== BAŞLA 85_goals_seed.sql ========
-- 85_goals_seed.sql — tools/build-goals-sql.mjs ile TheSportsDB arşivinden ÜRETİLDİ. Elle değiştirme.
-- Bu sezonun geçmiş golleri: 158 gol, 88 maç (ücretsiz katmanda zaman çizelgesi kısmi olabilir).
-- 85_goals.sql'den sonra. Yeniden çalıştırmak zararsız (var olan gol atlanır).

insert into public.goals (week, idx, minute, team_side, player, assist, kind, tsdb_id) values
  (1, 0, 53, 'home', 'Victor Osimhen', 'Lucas Torreira', 'goal', '1849347'),
  (1, 0, 59, 'away', 'Alexandros Kyziridis', 'Fredy', 'goal', '1849349'),
  (1, 0, 61, 'away', 'Jesús Ramírez', null, 'goal', '1849350'),
  (1, 1, 43, 'away', 'Noah Saviolo', 'Metehan Mimaroglu', 'goal', '1850597'),
  (1, 1, 55, 'home', 'Adrian Benedyczak', null, 'penalty', '1850599'),
  (1, 3, 20, 'away', 'Ruan Pereira Duarte', null, 'goal', '1850621'),
  (1, 3, 61, 'home', 'Deian Sorescu', 'Juninho Bacuna', 'goal', '1850624'),
  (1, 4, 13, 'away', 'Talisca', 'Levent Mercan', 'goal', '1850608'),
  (1, 4, 37, 'home', 'Franco Tongya Heubang', 'Sékou Koïta', 'goal', '1850609'),
  (1, 4, 56, 'home', 'Oğulcan Ülgün', 'Abdurrahim Dursun', 'goal', '1850610'),
  (1, 6, 53, 'home', 'Diaa Sabi''a', 'Lumbardh Dellova', 'goal', '1853100'),
  (1, 6, 62, 'home', 'Diaa Sabi''a', 'Gift Orban', 'goal', '1853101'),
  (1, 7, 25, 'home', 'Václav Černý', 'Junior Ishola', 'goal', '1853112'),
  (2, 0, 12, 'away', 'Roland Sallai', null, 'goal', '1859817'),
  (2, 0, 20, 'away', 'Yunus Akgün', 'Victor Osimhen', 'goal', '1859818'),
  (2, 0, 45, 'away', 'Victor Osimhen', null, 'goal', '1859819'),
  (2, 0, 80, 'away', 'Victor Osimhen', null, 'goal', '1864529'),
  (2, 1, 34, 'away', 'Josafat Wooding Mendes', 'Saikuba Jarju', 'goal', '1860620'),
  (2, 1, 63, 'away', 'Fatih Kaya', 'Saikuba Jarju', 'goal', '1860621'),
  (2, 2, 6, 'away', 'Adrian Benedyczak', 'Cláudio Neto', 'goal', '1860453'),
  (2, 3, 7, 'home', 'Vedat Muriqi', null, 'goal', '1860614'),
  (2, 3, 10, 'away', 'Ebrima Colley', 'Yhoan Andzouana', 'goal', '1860615'),
  (2, 3, 20, 'home', 'Mason Greenwood', null, 'goal', '1860617'),
  (2, 3, 33, 'home', 'Marco Asensio', 'Mason Greenwood', 'goal', '1860618'),
  (2, 4, 8, 'home', 'Mohamed Salah', null, 'goal', '1862415'),
  (2, 4, 19, 'away', 'Eldor Shomurodov', null, 'penalty', '1862416'),
  (3, 4, 1, 'away', 'Arda Usluoğlu', null, 'goal', '1871772'),
  (3, 4, 39, 'home', 'Ahmed Abdullahi', 'Zak Jules', 'goal', '1871773'),
  (3, 6, 3, 'away', 'Vedat Muriqi', 'Oğuz Aydın', 'goal', '1871838'),
  (3, 6, 50, 'away', 'Oğuz Aydın', 'İrfan Can Kahveci', 'goal', '1871842'),
  (3, 7, 11, 'away', 'Mohamed Salah', 'Ernest Muçi', 'goal', '1873269'),
  (3, 8, 9, 'home', 'Václav Černý', 'Emmanuel Agbadou', 'goal', '1872975'),
  (3, 8, 43, 'home', 'Dušan Vlahović', null, 'penalty', '1872979'),
  (4, 2, 16, 'away', 'Victor Osimhen', 'Lucas Torreira', 'goal', '1876057'),
  (4, 4, 5, 'away', 'Halil Dervisoglu', null, 'goal', '1880524'),
  (4, 4, 10, 'away', 'Myenty Abena', 'Alexandru Maxim', 'goal', '1880525'),
  (4, 4, 34, 'away', 'Kacper Kozłowski', null, 'goal', '1880528'),
  (5, 3, 45, 'home', 'Emin Bayram', null, 'own', '1887842'),
  (5, 4, 23, 'home', 'Ousmane Diabate', 'Dimitrios Goutas', 'goal', '1887110'),
  (6, 0, 4, 'home', 'Mohamed Salah', 'Mustafa Eskihellaç', 'goal', '1899213'),
  (6, 0, 39, 'home', 'Noah Saviolo', 'Mohamed Salah', 'goal', '1899214'),
  (6, 0, 44, 'home', 'Mohamed Salah', 'Franculino', 'goal', '1899215'),
  (6, 2, 9, 'home', 'Andreas Skov Olsen', 'Ivan Brnić', 'goal', '1899196'),
  (6, 2, 33, 'home', 'Eldor Shomurodov', 'Ivan Brnić', 'goal', '1899200'),
  (6, 6, 4, 'home', 'Mason Greenwood', null, 'penalty', '1901265'),
  (6, 6, 7, 'home', 'Vedat Muriqi', 'Kerem Aktürkoğlu', 'goal', '1901266'),
  (6, 6, 21, 'home', 'Vedat Muriqi', null, 'goal', '1901267'),
  (6, 6, 38, 'home', 'Matteo Guendouzi', 'İrfan Can Kahveci', 'goal', '1901268'),
  (6, 6, 45, 'home', 'İrfan Can Kahveci', 'Mason Greenwood', 'goal', '1901269'),
  (6, 7, 56, 'home', 'Berkan Kutlu', 'Gonçalo Santos Sousa', 'goal', '1899184'),
  (6, 8, 45, 'home', 'Miguel Cardoso', null, 'goal', '1901286'),
  (7, 0, 37, 'away', 'Cengiz Ünder', 'Mohamed Diomande', 'goal', '1922056'),
  (7, 1, 11, 'away', 'Juan', null, 'penalty', '1924543'),
  (7, 3, 12, 'away', 'Marco Asensio', 'Kerem Aktürkoğlu', 'goal', '1918567'),
  (7, 4, 25, 'away', 'Diaa Sabi''a', null, 'penalty', '1918516'),
  (7, 6, 45, 'home', 'Abdülkerim Bardakcı', 'Aleksey Batrakov', 'goal', '1917122'),
  (7, 7, 18, 'home', 'Orkun Kökçü', 'Václav Černý', 'goal', '1922073'),
  (7, 7, 27, 'away', 'Show', null, 'goal', '1922074'),
  (7, 7, 31, 'home', 'Dušan Vlahović', null, 'penalty', '1922076'),
  (7, 8, 28, 'away', 'Ernest Muçi', 'Mustafa Eskihellaç', 'goal', '1918552'),
  (7, 8, 39, 'away', 'Chibuike Nwaiwu', null, 'goal', '1918553'),
  (7, 8, 40, 'away', 'Franculino', 'Mohamed Salah', 'goal', '1918554'),
  (8, 0, 21, 'home', 'Ozan Tufan', null, 'goal', '1938566'),
  (8, 1, 26, 'home', 'Cláudio Neto', 'Ali Yavuz Kol', 'goal', '1937059'),
  (8, 1, 31, 'home', 'Adem Arous', 'Adrian Benedyczak', 'goal', '1937060'),
  (8, 1, 45, 'away', 'Tanguy Coulibaly', null, 'goal', '1937061'),
  (8, 2, 9, 'home', 'Eldor Shomurodov', null, 'goal', '1937095'),
  (8, 5, 32, 'away', 'Qazim Laçi', null, 'goal', '1930361'),
  (8, 5, 38, 'home', 'Cengiz Ünder', null, 'goal', '1930362'),
  (8, 6, 40, 'home', 'Romelu Lukaku', 'Levent Mercan', 'goal', '1932875'),
  (8, 7, 24, 'away', 'Show', null, 'own', '1937078'),
  (8, 8, 19, 'home', 'Miguel Cardoso', 'Guram Giorbelidze', 'goal', '1932834'),
  (8, 8, 47, 'home', 'Eren Tozlu', 'Mustafa Yumlu', 'goal', '1932836'),
  (9, 0, 53, 'away', 'Miguel Cardoso', 'Eren Tozlu', 'goal', '1951698'),
  (9, 1, 37, 'away', 'Adrian Benedyczak', 'Haris Hajradinović', 'goal', '1951682'),
  (9, 2, 27, 'away', 'Berkan Kutlu', 'Rigoberto Vindel', 'goal', '1945737'),
  (9, 2, 42, 'away', 'Makana Baku', 'Florian Aye', 'goal', '1945738'),
  (9, 3, 12, 'home', 'Gennaro Borrelli', null, 'goal', '1960041'),
  (9, 3, 32, 'home', 'Gennaro Borrelli', 'Adedire Awokoya-Mebude', 'goal', '1960043'),
  (9, 4, 3, 'home', 'Alexis Antunes', null, 'goal', '1958498'),
  (9, 5, 43, 'home', 'Chidozie Awaziem', 'Deniz Turuc', 'goal', '1958484'),
  (9, 6, 29, 'home', 'Victor Osimhen', 'Barış Alper Yılmaz', 'goal', '1960065'),
  (9, 8, 21, 'home', 'Logi Tómasson', 'Tanguy Coulibaly', 'goal', '1951710'),
  (10, 0, 45, 'home', 'Stefan Savić', 'Ernest Muçi', 'goal', '1972855'),
  (10, 0, 61, 'home', 'Ernest Muçi', 'Noah Saviolo', 'goal', '1972859'),
  (10, 1, 28, 'away', 'Leandro Trossard', 'Rıdvan Yılmaz', 'goal', '1972868'),
  (10, 1, 47, 'away', 'Dušan Vlahović', 'Michael Amir Murillo', 'goal', '1972870'),
  (10, 1, 60, 'home', 'Cláudio Neto', 'Haris Hajradinović', 'goal', '1972871'),
  (10, 2, 10, 'home', 'Eldor Shomurodov', 'Ivan Brnić', 'goal', '1972837'),
  (10, 2, 22, 'away', 'Tanguy Coulibaly', 'Mohamed Bayo', 'goal', '1972839'),
  (10, 2, 25, 'home', 'Andreas Skov Olsen', 'Saba Kharebashvili', 'goal', '1972840'),
  (10, 3, 13, 'home', 'Ermal Krasniqi', 'Rayan Lutin', 'goal', '1972818'),
  (10, 3, 35, 'home', 'Gift Orban', 'Rayan Lutin', 'goal', '1972820'),
  (10, 3, 42, 'home', 'Samuel Ballet', 'Gift Orban', 'goal', '1972821'),
  (10, 4, 1, 'home', 'Oğulcan Ülgün', 'Franco Tongya Heubang', 'goal', '1974955'),
  (10, 5, 12, 'away', 'Victor Osimhen', 'Gabriel Sara', 'goal', '1963545'),
  (10, 5, 28, 'away', 'Yunus Akgün', 'Aleksey Batrakov', 'goal', '1963546'),
  (10, 6, 45, 'home', 'Matteo Guendouzi', 'Romelu Lukaku', 'goal', '1968785'),
  (10, 8, 20, 'away', 'Çağlar Söyüncü', 'Cengiz Ünder', 'goal', '1968748'),
  (11, 0, 3, 'away', 'Haris Hajradinović', 'Jesurun Rak-Sakyi', 'goal', '1980716'),
  (11, 0, 21, 'away', 'Adrian Benedyczak', null, 'penalty', '1980717'),
  (11, 1, 5, 'away', 'Dan Agyei', null, 'goal', '1984767'),
  (11, 1, 28, 'away', 'Berkan Kutlu', 'Rigoberto Vindel', 'goal', '1984770'),
  (11, 2, 17, 'away', 'Wagner Pina', 'Chibuike Nwaiwu', 'goal', '1990107'),
  (11, 2, 34, 'away', 'Mohamed Salah', 'Paul Onuachu', 'goal', '1990108'),
  (11, 3, 31, 'home', 'Ali Sowe', 'Ibrahim Olawoyin', 'goal', '1990076'),
  (11, 3, 37, 'away', 'Ibrahim Diabate', 'Gyrano Kerk', 'goal', '1990077'),
  (11, 4, 18, 'home', 'Juan', null, 'goal', '1984818'),
  (11, 4, 22, 'away', 'Davie Selke', 'Ivan Brnić', 'goal', '1984819'),
  (11, 5, 12, 'away', 'Mason Greenwood', 'Oğuz Aydın', 'goal', '1990092'),
  (11, 5, 21, 'away', 'İrfan Can Kahveci', 'Romelu Lukaku', 'goal', '1990093'),
  (11, 5, 56, 'away', 'İrfan Can Kahveci', 'Matteo Guendouzi', 'goal', '1990096'),
  (11, 6, 7, 'home', 'Rafael Leão', 'Lucas Torreira', 'goal', '1984798'),
  (11, 6, 45, 'home', 'Alban Lafont', null, 'own', '1984799'),
  (11, 7, 20, 'home', 'Dušan Vlahović', 'Leandro Trossard', 'goal', '1990120'),
  (11, 8, 39, 'home', 'Yirigue Sekongo', 'Tanguy Coulibaly', 'goal', '1984784'),
  (12, 0, 5, 'home', 'Ozan Tufan', 'Wagner Pina', 'goal', '2006482'),
  (12, 1, 29, 'home', 'Adrian Benedyczak', null, 'penalty', '2006462'),
  (12, 2, 29, 'away', 'Jesús Ramírez', 'Hrvoje Smolčić', 'goal', '2009279'),
  (12, 3, 19, 'away', 'Ali Sowe', null, 'goal', '2002876'),
  (12, 4, 9, 'home', 'Adama Malouda Traoré', 'Oğulcan Ülgün', 'goal', '2002846'),
  (12, 5, 10, 'away', 'Dušan Vlahović', null, 'goal', '2006443'),
  (12, 5, 34, 'away', 'Dušan Vlahović', 'Wilfred Ndidi', 'goal', '2006444'),
  (12, 5, 42, 'home', 'Jean-Luc Dompe', 'Deniz Turuc', 'goal', '2006445'),
  (12, 5, 63, 'home', 'Enis Destan', 'Deniz Turuc', 'goal', '2006447'),
  (12, 6, 4, 'home', 'Lucas Torreira', 'Wilfried Singo', 'goal', '2002860'),
  (12, 6, 53, 'home', 'Yunus Akgün', 'Gabriel Sara', 'goal', '2002863'),
  (12, 6, 57, 'away', 'Mohamed Bayo', 'Josafat Wooding Mendes', 'goal', '2002864'),
  (13, 0, 46, 'away', 'Gift Orban', 'Furkan Soyalp', 'goal', '2018126'),
  (13, 0, 50, 'away', 'Gift Orban', 'Diaa Sabi''a', 'goal', '2018128'),
  (13, 1, 16, 'away', 'Bertuğ Yıldırım', null, 'goal', '2023456'),
  (13, 1, 25, 'away', 'Andreas Skov Olsen', 'Saba Kharebashvili', 'goal', '2023457'),
  (13, 1, 32, 'away', 'Onur Bulut', 'Jakub Kałuziński', 'goal', '2023458'),
  (13, 1, 38, 'home', 'Yusuf Barası', 'David Costa', 'goal', '2023459'),
  (13, 2, 15, 'home', 'Ianis Hagi', null, 'goal', '2015501'),
  (13, 2, 23, 'away', 'Jackson Muleka', 'Jean-Luc Dompe', 'goal', '2015503'),
  (13, 3, 22, 'home', 'Qazim Laçi', null, 'goal', '2015521'),
  (13, 3, 32, 'away', 'Cláudio Neto', 'Haris Hajradinović', 'goal', '2015522'),
  (13, 3, 47, 'away', 'Elson Mendes Da Silva', null, 'goal', '2015525'),
  (13, 4, 47, 'away', 'Ernest Muçi', 'Mohamed Salah', 'goal', '2024958'),
  (13, 5, 16, 'away', 'Dan Agyei', null, 'penalty', '2023441'),
  (13, 6, 53, 'home', 'Oğuz Aydın', 'Mason Greenwood', 'goal', '2023476'),
  (13, 6, 57, 'home', 'Milan Škriniar', 'Mason Greenwood', 'goal', '2023477'),
  (13, 7, 17, 'away', 'Barış Alper Yılmaz', null, 'goal', '2024966'),
  (13, 7, 31, 'home', 'Dušan Vlahović', 'Orkun Kökçü', 'goal', '2024968'),
  (13, 8, 7, 'home', 'Mohamed Bayo', 'Afonso Sousa', 'goal', '2018106'),
  (13, 8, 26, 'home', 'Tanguy Coulibaly', 'Yirigue Sekongo', 'goal', '2018108'),
  (14, 0, 10, 'home', 'Mohamed Salah', 'Wagner Pina', 'goal', '2038522'),
  (14, 1, 55, 'home', 'Thiemoko Diarra', 'Cláudio Neto', 'goal', '2040084'),
  (14, 2, 30, 'home', 'Milan Škriniar', null, 'own', '2033521'),
  (14, 3, 1, 'away', 'Ianis Hagi', null, 'goal', '2033498'),
  (14, 5, 52, 'home', 'Jackson Muleka', 'Deniz Turuc', 'goal', '2033487'),
  (14, 6, 10, 'home', 'Barış Alper Yılmaz', 'Yunus Akgün', 'goal', '2028069'),
  (14, 6, 27, 'home', 'Barış Alper Yılmaz', null, 'penalty', '2028071'),
  (14, 7, 19, 'home', 'Dušan Vlahović', 'Leandro Trossard', 'goal', '2038485'),
  (14, 8, 53, 'away', 'Florian Aye', 'Berkan Kutlu', 'goal', '2038472'),
  (15, 5, 18, 'away', 'Çağlar Söyüncü', null, 'own', '2047895'),
  (15, 5, 39, 'away', 'Gift Orban', 'Yira Collins Sor', 'goal', '2047897')
on conflict (tsdb_id) do nothing;
-- ======== BİTTİ 85_goals_seed.sql ========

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
