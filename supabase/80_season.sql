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
