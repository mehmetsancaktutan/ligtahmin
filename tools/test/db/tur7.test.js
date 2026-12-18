// 6–7. tur veritabanı: admin_push_status (yalnız admin, adres dönmez), program işareti (tentatif → kesin, geçmiş hafta yok),
// goller (tablo + okuma kuralı, zaman çizelgesi işleme, arşiv tohumu), senkron sırası (sonuç > gol > diğer; tick başına tek istek).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP, SUPA, freshDb, setupUsers, createUser, asUser, asAnon, rejects, one, rows, tsdbRound } from "./helpers.js";

const apply = (db, r, payload) =>
  one(db, "select private.apply_round_json($1::smallint, $2::jsonb) j", [r, JSON.stringify(payload)]).then((x) => x.j);
const timeline = (db, eid, payload) =>
  one(db, "select private.apply_timeline_json($1, $2::jsonb) j", [eid, JSON.stringify(payload)]).then((x) => x.j);
const H = 3600e3;
const isoAt = (ms) => new Date(Date.now() + ms).toISOString().slice(0, 19);

test("admin_push_status: yalnız admin; oyuncu başına bağlı/abonelik/hatırlatma, adres ya da anahtar dönmez", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const sub = (uid, n) => asUser(db, uid, (tx) => tx.query(
    "insert into public.push_subscriptions (endpoint, p256dh, auth) values ($1, repeat('p', 87), repeat('a', 22))",
    [`https://fcm.googleapis.com/fcm/send/${n}`]));
  await sub(ids.Bora, 1);
  await sub(ids.Bora, 2);
  await sub(ids.admin, 3);
  await asUser(db, ids.Emre, (tx) => tx.query("insert into public.notification_prefs (reminders, results) values (false, true)"));
  await db.query("update public.players set user_id = null where name = 'Samet'");
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("select * from public.admin_push_status()")), /yalnız admin/);
  await rejects(asAnon(db, (tx) => tx.query("select * from public.admin_push_status()")), /permission denied/);
  const r = await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_push_status()"));
  assert.deepEqual(Object.keys(r[0]).sort(), ["linked", "name", "player_id", "push", "reminders"]);
  assert.deepEqual(r.map((x) => [x.name, x.linked, x.push, x.reminders]), [
    ["Batuhan", true, false, true], ["Bora", true, true, true], ["Furkan", true, false, true], ["Ahmet", true, false, true],
    ["Rıdvan", true, false, true], ["Emre", true, false, false], ["Samet", false, false, true], ["Admin", true, true, true],
  ]);
  assert.ok(!JSON.stringify(r).includes("googleapis"), "abonelik adresi sızmaz");
});

test("program işareti: tentatiften kesine dönen gelecek hafta bir kez işaretlenir; geri tentatife dönerse boşalır; geçmiş hafta işaretlenmez", { skip: SKIP }, async () => {
  const db = await freshDb();
  const prog = async (w) => (await one(db, "select program_at from public.weeks where week = $1", [w])).program_at;
  // geçmiş hafta (1. hafta, Ağustos): kesin saatler gelse de işaret yok (ilk kurulum)
  const j1 = await apply(db, 1, JSON.parse(tsdbRound(1)));
  assert.equal(j1.programs, 0);
  assert.equal(await prog(1), null);
  // 17. hafta: TheSportsDB yer tutucusu (hepsi aynı saat) → kesin değil, işaret yok
  const r17 = JSON.parse(tsdbRound(17));
  const shift = (ev, k) => ({ ...ev, strTimestamp: isoAt((3 * 24 + k) * H), dateEvent: null, strTime: null });
  const tentative = { events: r17.events.map((e) => shift(e, 0)) };
  await apply(db, 17, tentative);
  assert.equal((await one(db, "select bool_and(kickoff_tentative) t from public.fixtures where week = 17")).t, true);
  assert.equal(await prog(17), null);
  // gerçek saatler geldi (farklı saatler) → işaretlenir
  const firm = { events: r17.events.map((e, k) => shift(e, k)) };
  const j = await apply(db, 17, firm);
  assert.equal(j.programs, 1);
  const at = await prog(17);
  assert.ok(at instanceof Date && Math.abs(at.getTime() - Date.now()) < 60e3);
  // aynı yanıt yeniden: değişmez
  assert.equal((await apply(db, 17, firm)).programs, 0);
  assert.equal((await prog(17)).getTime(), at.getTime());
  // bir maç ertelendi: kesinlik bozulmaz (ertelenen sayılmaz)
  await apply(db, 17, { events: [{ ...firm.events[0], strStatus: "PST" }] });
  assert.equal((await prog(17)).getTime(), at.getTime());
  // yeniden yer tutucuya dönerse işaret kalkar
  await apply(db, 17, tentative);
  assert.equal(await prog(17), null);
});

test("goller: arşiv tohumu yüklü; üyeler okur, yabancı/anon okuyamaz, tarayıcı yazamaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const seed = readFileSync(join(SUPA, "85_goals_seed.sql"), "utf8");
  const expected = (seed.match(/^  \(/gm) || []).length;
  const n = (await one(db, "select count(*)::int n from public.goals")).n;
  assert.equal(n, expected);
  assert.ok(n > 50, `arşivden ${n} gol`);
  // Galatasaray–Çorum (1/0): Osimhen 53'
  const g = await one(db, "select minute, team_side, player, kind from public.goals where week = 1 and idx = 0 order by minute limit 1");
  assert.deepEqual(g, { minute: 53, team_side: "home", player: "Victor Osimhen", kind: "goal" });
  assert.equal((await asUser(db, ids.Bora, (tx) => rows(tx, "select id from public.goals"))).length, n);
  const stranger = await createUser(db, "yabanci@evil.test");
  assert.equal((await asUser(db, stranger, (tx) => rows(tx, "select id from public.goals"))).length, 0);
  await rejects(asAnon(db, (tx) => tx.query("select * from public.goals")), /permission denied/);
  await rejects(asUser(db, ids.admin, (tx) => tx.query(
    "insert into public.goals (week, idx, team_side, player, tsdb_id) values (1, 0, 'home', 'x', 'y')")), /permission denied/);
  // tohum yeniden çalıştırılabilir
  await db.exec(seed);
  assert.equal((await one(db, "select count(*)::int n from public.goals")).n, n);
});

test("apply_timeline_json: yalnız goller (penaltı, kendi kalesine; kaçan penaltı yok), taraf, asist, tekrar yazmaz, bozuk girdi", { skip: SKIP }, async () => {
  const db = await freshDb();
  await db.query("delete from public.goals");
  await db.query("update public.fixtures set tsdb_event_id = '900001' where week = 16 and idx = 0");
  const tl = { timeline: [
    { idTimeline: "1", strTimeline: "Goal", strTimelineDetail: "Normal Goal", strHome: "Yes", strPlayer: "Ali <b>", strAssist: "Veli", intTime: "12" },
    { idTimeline: "2", strTimeline: "Goal", strTimelineDetail: "Missed Penalty", strHome: "No", strPlayer: "Kaçıran", intTime: "20" },
    { idTimeline: "3", strTimeline: "Goal", strTimelineDetail: "Own Goal", strHome: "No", strPlayer: "Can", strAssist: "Biri", intTime: "33" },
    { idTimeline: "4", strTimeline: "Card", strTimelineDetail: "Yellow Card", strHome: "Yes", strPlayer: "Sarı", intTime: "40" },
    { idTimeline: "5", strTimeline: "Goal", strTimelineDetail: "Penalty", strHome: "Yes", strPlayer: "Penaltıcı", strAssist: "", intTime: "90" },
    { strTimeline: "Goal", strTimelineDetail: "Normal Goal", strHome: "No", strPlayer: "Kimliksiz", intTime: "x" },
    "bozuk",
  ] };
  const r = await timeline(db, "900001", tl);
  assert.deepEqual(r, { match: "16/0", goals: 4, inserted: 4, note: null });
  const g = await rows(db, "select minute, team_side, player, assist, kind, tsdb_id from public.goals order by tsdb_id");
  assert.deepEqual(g.map((x) => [x.minute, x.team_side, x.player, x.assist, x.kind]), [
    [12, "home", "Ali <b>", "Veli", "goal"], [33, "away", "Can", null, "own"], [90, "home", "Penaltıcı", null, "penalty"],
    [null, "away", "Kimliksiz", null, "goal"],
  ]);
  assert.equal(g[3].tsdb_id, "x900001:-:Kimliksiz");
  assert.equal((await timeline(db, "900001", tl)).inserted, 0, "aynı çizelge yeniden yazılmaz");
  assert.deepEqual(await timeline(db, "900001", { timeline: null }), { match: "16/0", goals: 0, inserted: 0, note: "zaman çizelgesi yok" });
  assert.equal((await one(db, "select count(*)::int n from public.goals")).n, 4, "kısa çizelge silmez");
  assert.equal((await timeline(db, "123", tl)).note, "maç bulunamadı");
  assert.equal((await timeline(db, "1; drop", tl)).note, "olay kimliği geçersiz");
});

test("pick_job: sonucu beklenen hafta > golleri eksik bitmiş maç (7 gün, 6 saatte bir) > diğer; process_fetch gol yanıtını işler", { skip: SKIP }, async () => {
  const db = await freshDb();
  await db.query("delete from public.goals");
  const T = "now()";
  const job = async () => (await rows(db, `select kind, round, event_id from private.pick_job(${T})`))[0] ?? null;
  // 16/0 dün bitti (sonuç var, olay kimliği var, golü yok) → gol isteği
  await db.query("update public.fixtures set kickoff = now() - interval '1 day', tsdb_event_id = '900002' where week = 16 and idx = 0");
  await db.query("insert into public.results (week, idx, home, away, source) values (16, 0, 2, 1, 'api')");
  assert.deepEqual(await job(), { kind: "timeline", round: 16, event_id: "900002" });
  // 0-0 maç gol istemez
  await db.query("update public.results set home = 0, away = 0 where week = 16 and idx = 0");
  assert.notEqual((await job())?.kind, "timeline");
  await db.query("update public.results set home = 2, away = 1 where week = 16 and idx = 0");
  // sonucu beklenen maç (16/1 başladı + 2 saat, sonuç yok) önce gelir
  await db.query("update public.fixtures set kickoff = now() - interval '2 hours' where week = 16 and idx = 1");
  assert.deepEqual(await job(), { kind: "round", round: 16, event_id: null });
  await db.query("insert into public.results (week, idx, home, away, source) values (16, 1, 1, 1, 'api')");
  // gol isteği atıldı: 6 saat yeniden istenmez; başarısızsa 10 dk sonra yeniden
  await db.query("insert into private.fetch_log (id, round, requested_at, kind, event_id) values (1, 16, now() - interval '1 minute', 'timeline', '900002')");
  assert.notEqual((await job())?.kind, "timeline");
  const p = await one(db, "select private.process_fetch(1, 200, $1) r", [JSON.stringify({ timeline: [
    { idTimeline: "77", strTimeline: "Goal", strTimelineDetail: "Normal Goal", strHome: "Yes", strPlayer: "Golcü", intTime: "9" }] })]);
  assert.equal(p.r.ok, true);
  assert.match(p.r.note, /^gol: 900002 maç 16\/0, 1 yeni/);
  assert.equal((await one(db, "select count(*)::int n from public.goals where week = 16 and idx = 0")).n, 1);
  // golü olan maç bir daha istenmez (fetch_log eskise de)
  await db.query("update private.fetch_log set requested_at = now() - interval '7 hours'");
  assert.notEqual((await job())?.kind, "timeline");
  // eski (7 günden önce) maç istenmez
  await db.query("delete from public.goals");
  await db.query("update public.fixtures set kickoff = now() - interval '8 days' where week = 16 and idx = 0");
  assert.notEqual((await job())?.kind, "timeline");
  // gol isteği başarısız (1015) → 10 dk sonra yeniden
  await db.query("update public.fixtures set kickoff = now() - interval '1 day' where week = 16 and idx = 0");
  await db.query("update private.fetch_log set requested_at = now() - interval '11 minutes', ok = false, processed_at = now()");
  assert.deepEqual(await job(), { kind: "timeline", round: 16, event_id: "900002" });
  // tarayıcı rolü bu fonksiyonlara erişemez
  const ids = await setupUsers(db);
  await rejects(asUser(db, ids.admin, (tx) => tx.query("select * from private.pick_job(now())")), /permission denied/);
});
