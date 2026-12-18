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
