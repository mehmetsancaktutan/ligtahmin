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
