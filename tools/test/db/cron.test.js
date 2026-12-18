// 40_cron.sql: PGlite'ta pg_cron/pg_net yok; burada ikisinin küçük bir taklidiyle sync_tick ve call_bildirim
// mantığı denenir (gerçek ağ yok). Taklit yalnız bu testte: "create extension" satırları atlanır.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP, FIXTURE_DIR, freshDb, readPart, one, rows, tsdbRound } from "./helpers.js";

const NET_CRON_MOCK = `
create schema net;
create sequence net.req_seq;
create table net.requests (id bigint primary key, method text, url text, body jsonb, headers jsonb, timeout int);
create table net._http_response (id bigint primary key, status_code int, content text, error_msg text, timed_out boolean,
                                 created timestamptz not null default now());
create function net.http_get(url text, params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
returns bigint language sql as $$
  insert into net.requests (id, method, url, headers, timeout) values (nextval('net.req_seq'), 'GET', url, headers, timeout_milliseconds)
  returning id $$;
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
                              timeout_milliseconds int default 5000)
returns bigint language sql as $$
  insert into net.requests (id, method, url, body, headers, timeout) values (nextval('net.req_seq'), 'POST', url, body, headers, timeout_milliseconds)
  returning id $$;
create schema cron;
create table cron.job (jobid bigserial, jobname text unique, schedule text, command text);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (job_name, schedule, command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
  returning jobid $$;
`;

async function cronDb(url = "https://ornek.supabase.co") {
  const db = await freshDb();
  await db.exec(NET_CRON_MOCK);
  const cron = readPart("40_cron.sql")
    .replace(/^create extension .*$/gm, "")
    .split("{{PROJECT_URL}}").join(url);
  await db.exec(cron);
  await db.exec(cron); // yeniden çalıştırmak çift iş oluşturmaz
  return db;
}

const tick = (db) => db.query("select private.sync_tick()");
const lastReq = (db) => one(db, "select id, url from net.requests where method = 'GET' order by id desc limit 1");

test("40_cron: iki iş kurulur, bildirim çağrısı cron belirteciyle gider", { skip: SKIP }, async () => {
  const db = await cronDb("https://abcd.supabase.co");
  const jobs = await rows(db, "select jobname, schedule, command from cron.job order by jobname");
  assert.deepEqual(jobs.map((j) => [j.jobname, j.schedule]), [["akd-bildirim", "*/5 * * * *"], ["akd-sonuc", "*/5 * * * *"]],
    "6. tur: bildirim 5 dakikada bir (30 dakikalık son çağrı kaçmasın)");
  await db.query("select private.call_bildirim()");
  const post = await one(db, "select url, body, headers from net.requests where method = 'POST'");
  const token = (await one(db, "select value from public.app_secrets where name = 'cron_token'")).value;
  assert.equal(post.url, "https://abcd.supabase.co/functions/v1/bildirim");
  assert.deepEqual(post.body, { job: "cron" });
  assert.equal(post.headers["x-cron-token"], token);
});

test("sync_tick: tick başına tek istek; yanıtı sonraki tick işler; 1015 hatası not olur", { skip: SKIP }, async () => {
  const db = await cronDb();
  await tick(db);
  assert.equal((await one(db, "select count(*)::int n from net.requests")).n, 1);
  let req = await lastReq(db);
  assert.equal(req.url, "https://www.thesportsdb.com/api/v1/json/123/eventsround.php?id=4339&r=1&s=2026-2027");

  // yanıt gelmeden tick: istek işlenmez, yeni hafta istenir (yine tek istek)
  await tick(db);
  assert.equal((await one(db, "select count(*)::int n from net.requests")).n, 2);
  assert.match((await lastReq(db)).url, /&r=2&/);

  // 1. haftanın gerçek yanıtı, 2. haftanın 1015 hatası gelir
  await db.query("insert into net._http_response (id, status_code, content) values ($1, 200, $2)", [req.id, tsdbRound(1)]);
  const r2 = (await lastReq(db)).id;
  await db.query("insert into net._http_response (id, status_code, content) values ($1, 429, $2)",
    [r2, readFileSync(join(FIXTURE_DIR, "hata-1015.txt"), "utf8")]);
  await tick(db);
  const log = await rows(db, "select id, round, ok, note from private.fetch_log order by id");
  assert.deepEqual(log.slice(0, 2).map((l) => [l.round, l.ok]), [[1, true], [2, false]]);
  assert.equal(log[1].note, "HTTP 429: error code: 1015");
  assert.equal((await one(db, "select count(*)::int n from public.results where week = 1 and source = 'api'")).n, 9);
  assert.equal((await one(db, "select count(*)::int n from public.fixtures where week = 1 and kickoff is not null")).n, 9);
  assert.equal((await one(db, "select count(*)::int n from net.requests")).n, 3);
  // 2. hafta 10 dk sonra yeniden denenecek; 1. haftanın saati artık bilindiğinden sıradaki istek güncel haftaya yakın
  // (saati bilinmeyen) bir haftaya gider
  const next = Number(/&r=(\d+)&/.exec((await lastReq(db)).url)[1]);
  assert.ok(next !== 1 && next !== 2, `istenen hafta ${next}`);
  assert.equal((await one(db, "select count(*)::int n from public.fixtures where week = $1 and kickoff is null", [next])).n, 9);

  // yanıtı hiç gelmeyen istek 30 dk sonra kapanır
  await db.query("update private.fetch_log set requested_at = now() - interval '31 minutes' where processed_at is null");
  await tick(db);
  const stale = await one(db, "select ok, note from private.fetch_log where round = $1", [next]);
  assert.deepEqual(stale, { ok: false, note: "yanıt gelmedi" });
});

test("sync_tick (7. tur): golü eksik bitmiş maç için tek lookuptimeline isteği; yanıtı sonraki tick gollere yazar; kapanan hafta damgalanır", { skip: SKIP }, async () => {
  const db = await cronDb();
  await db.query("delete from public.goals");
  // bütün haftaların saati biliniyor ve yakın zamanda istenmiş (diğer öncelikler boş)
  await db.query("update public.fixtures set kickoff = now() + (week - 16) * interval '7 days' + idx * interval '1 hour'");
  await db.query("insert into private.fetch_log (id, round, requested_at, processed_at, ok) select 1000 + week, week, now(), now(), true from public.weeks");
  await db.query("update public.fixtures set kickoff = now() - interval '1 day', tsdb_event_id = '900003' where week = 16 and idx = 0");
  await db.query("insert into public.results (week, idx, home, away, source) values (16, 0, 1, 0, 'api')");
  await tick(db);
  const req = await lastReq(db);
  assert.equal(req.url, "https://www.thesportsdb.com/api/v1/json/123/lookuptimeline.php?id=900003");
  assert.deepEqual(await one(db, "select round, kind, event_id from private.fetch_log where id = $1", [req.id]),
    { round: 16, kind: "timeline", event_id: "900003" });
  assert.equal((await one(db, "select count(*)::int n from net.requests")).n, 1, "tick başına tek istek");
  // 16. hafta dün kapandı (16/0 başladı): bu tick bütün maçlarını damgaladı
  assert.equal((await one(db, "select count(*)::int n from public.fixtures where week = 16 and locked_at is not null")).n, 9);
  await db.query("insert into net._http_response (id, status_code, content) values ($1, 200, $2)", [req.id, JSON.stringify({ timeline: [
    { idTimeline: "88", strTimeline: "Goal", strTimelineDetail: "Penalty", strHome: "Yes", strPlayer: "Golcü", intTime: "61" }] })]);
  await tick(db);
  assert.deepEqual(await rows(db, "select week, idx, minute, team_side, player, kind from public.goals"),
    [{ week: 16, idx: 0, minute: 61, team_side: "home", player: "Golcü", kind: "penalty" }]);
  assert.equal((await one(db, "select ok from private.fetch_log where id = $1", [req.id])).ok, true);
  assert.equal((await one(db, "select count(*)::int n from net.requests where url like '%lookuptimeline%'")).n, 1, "golü gelen maç yeniden istenmez");
});
