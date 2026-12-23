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
