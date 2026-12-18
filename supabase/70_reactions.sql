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
