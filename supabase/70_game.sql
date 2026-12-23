-- 70_game.sql — JOKER ve DERBİ (4. tur) + çarpanlı puan görünümleri.
-- Sıra: 00_schema → 10_seed → 20_sync → 30_push → 40_cron → 50_admin → 60_invite → 70_game → 70_reactions.
-- Var olan bir projeye de uygulanabilir ve yeniden çalıştırılabilir (if not exists / drop if exists); 14. işten beri 00_schema
-- KİLİT bölümünü (public.match_writable) ister ve ardından 80_season uygulanır (admin_set_setting'in güncel hali orada).
-- {{RULES_FROM_WEEK}} tools/build-setup.mjs tarafından doldurulur (varsayılan 16).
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

insert into public.app_settings (key, value) values ('rules_from_week', '{{RULES_FROM_WEEK}}'::jsonb)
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
