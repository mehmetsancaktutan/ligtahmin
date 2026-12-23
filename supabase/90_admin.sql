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
