-- 40_cron.sql — Zamanlanmış işler (pg_cron + pg_net). Yalnız Supabase'te çalışır; testlerde (PGlite) atlanır.
-- {{PROJECT_URL}} yer tutucusunu tools/build-setup.mjs proje adresiyle doldurur.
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
    url := '{{PROJECT_URL}}/functions/v1/bildirim',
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
