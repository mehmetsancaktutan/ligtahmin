// Kilit güvenlikleri: haftalık kilit (6. tur; week_close_at js/lock.js ile birebir), yapışkan kilit (erteleme / son saat /
// sonuç silme haftayı yeniden açmaz), saati belli olmayan ve kesin olmayan (yer tutucu) saatler, yabancı hesap, bildirim
// aboneliği sınırları, pick_round sırası.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, freshDb, setupUsers, createUser, asUser, rejects, one, rows, tsdbRound } from "./helpers.js";
import { emptyModel } from "../../../js/legacy.js";
import { baseFixtures } from "../../../js/store.js";
import { weekCloseAt } from "../../../js/lock.js";
import { seededRandom } from "../../../js/util.js";

const PID = { Batuhan: 1, Bora: 2 };
const apply = (db, r, payload) =>
  one(db, "select private.apply_round_json($1::smallint, $2::jsonb) j", [r, JSON.stringify(payload)]).then((x) => x.j);
const locked = (db, uid, w, i) =>
  asUser(db, uid, (tx) => one(tx, "select public.match_locked($1::smallint, $2::smallint) l", [w, i])).then((x) => x.l);
const insPred = (tx, pid, w, i, h, a) =>
  tx.query("insert into public.predictions (player_id, week, idx, home, away) values ($1,$2,$3,$4,$5)", [pid, w, i, h, a]);
const iso = (ms) => new Date(Date.now() + ms).toISOString().slice(0, 19);
const H = 3600e3;

test("ertelenen maç: hafta kapanınca kilitlenir; kapanmış hafta erteleme/saat değişikliğiyle yeniden açılmaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const base = JSON.parse(tsdbRound(16)).events[0];
  const fx = await one(db, `select f.week, f.idx from public.fixtures f join public.teams h on h.name = f.home
    join public.teams a on a.name = f.away where h.tsdb_id = $1 and a.tsdb_id = $2`, [base.idHomeTeam, base.idAwayTeam]);
  const other = (fx.idx + 1) % 9;
  await db.query("update public.fixtures set kickoff = now() + interval '3 days' where week = $1", [fx.week]);
  await apply(db, 16, { events: [{ ...base, strStatus: "NS", strTimestamp: iso(2 * H) }] });
  assert.equal(await locked(db, ids.Bora, fx.week, fx.idx), false, "ilk maça 2 saat: açık");
  await asUser(db, ids.Batuhan, (tx) => insPred(tx, PID.Batuhan, fx.week, fx.idx, 2, 1));
  assert.equal((await asUser(db, ids.Bora, (tx) => rows(tx, "select * from public.predictions where player_id = 1"))).length, 0);

  // ilk maça 30 dk kaldı → hafta kapandı, tahmin görünür
  await apply(db, 16, { events: [{ ...base, strStatus: "NS", strTimestamp: iso(0.5 * H) }] });
  assert.equal(await locked(db, ids.Bora, fx.week, other), true, "haftanın diğer maçı da");
  assert.equal((await asUser(db, ids.Bora, (tx) => rows(tx, "select * from public.predictions where player_id = 1"))).length, 1);

  // maç ertelendi, yeni tarih 3 gün sonra → kapanış hesabından çıkar ama hafta kilitli kalır (damga)
  const j = await apply(db, 16, { events: [{ ...base, strStatus: "PST", strTimestamp: iso(72 * H) }] });
  assert.equal(j.fixtures_updated, 1);
  const f = await one(db, "select kickoff, locked_at from public.fixtures where week = $1 and idx = $2", [fx.week, fx.idx]);
  assert.ok(f.kickoff.getTime() > Date.now() + 70 * H);
  assert.ok(f.locked_at instanceof Date);
  assert.equal((await one(db, "select count(*)::int n from public.fixtures where week = $1 and locked_at is not null", [fx.week])).n, 9,
    "kapanışta haftanın bütün maçları damgalandı");
  // bütün maçlar damgalı: kapanış en erken damga (ertelenen maç kesin saati ileri itse de hafta kapalı; js/lock.js ve
  // bildirim logic.ts aynı) → hatırlatma / "program belli" bildirimi kapanmış haftaya gitmez
  const close = (await one(db, "select public.week_close_at($1::smallint) c, public.week_closed($1::smallint) d", [fx.week]));
  assert.ok(close.c.getTime() <= Date.now(), "kapanış damgada kalır, ileri kaymaz");
  assert.equal(close.d, true);
  for (const i of [fx.idx, other]) assert.equal(await locked(db, ids.Bora, fx.week, i), true);
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, PID.Bora, fx.week, fx.idx, 2, 1)), /row-level security/);
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, PID.Bora, fx.week, other, 2, 1)), /row-level security/);
  const upd = await asUser(db, ids.Batuhan, (tx) => tx.query("update public.predictions set home = 5 where player_id = 1"));
  assert.equal(upd.affectedRows, 0);
});

test("week_close_at (SQL) js/lock.js weekCloseAt ile birebir: kesin, tentatif, ertelenen, saatsiz, son saat, kilit damgası (rastgele)", { skip: SKIP }, async () => {
  const db = await freshDb();
  const rng = seededRandom(60606);
  const model = emptyModel();
  model.fixtures = baseFixtures();
  const base = Date.parse("2027-01-10T00:00:00Z");
  const sets = [];
  for (let w = 1; w <= 34; w++) {
    const kind = w % 6;   // 0 saatsiz · 1 kesin · 2 tentatif · 3 karışık · 4 ertelenenli · 5 son saatli karışık
    for (let i = 0; i < 9; i++) {
      const f = model.fixtures[w][i];
      const t = base + Math.floor(rng() * 4 * 24 * 60) * 60000 + (rng() < 0.2 ? 21 * 3600e3 : 0);   // İstanbul gece yarısı da
      f.kickoff = kind === 0 || (kind === 3 && rng() < 0.2) ? null : new Date(t).toISOString();
      f.tentative = kind === 2 || ((kind === 3 || kind === 5) && rng() < 0.5);
      f.status = kind === 4 && rng() < 0.3 ? ["PST", "CANC", "Match Postponed", "Match Cancelled"][Math.floor(rng() * 4)] : (rng() < 0.1 ? "ABD" : null);
      sets.push(db.query("update public.fixtures set kickoff = $3, kickoff_tentative = $4, status = $5 where week = $1 and idx = $2",
        [w, i, f.kickoff, f.tentative, f.status]));
    }
    // kilit damgası: 7, 19 ve 31. haftalarda bütün maçlar (aday olur), 13. haftada 8/9 (aday değil)
    if (w % 12 === 7 || w === 13) {
      for (let i = 0; i < (w === 13 ? 8 : 9); i++) {
        model.fixtures[w][i].lockedAt = new Date(base - Math.floor(rng() * 3 * 24 * 60) * 60000).toISOString();
        sets.push(db.query("update public.fixtures set locked_at = $3 where week = $1 and idx = $2", [w, i, model.fixtures[w][i].lockedAt]));
      }
    }
    if (kind === 5 || (kind === 0 && w % 12 === 0)) {
      model.deadlines[w] = new Date(base + Math.floor(rng() * 3 * 24 * 60) * 60000).toISOString();
      sets.push(db.query("update public.weeks set deadline = $2 where week = $1", [w, model.deadlines[w]]));
    }
  }
  await Promise.all(sets);
  const got = await rows(db, "select week, public.week_close_at(week) c from public.weeks order by week");
  let tentative = 0;
  for (const { week, c } of got) {
    const js = weekCloseAt(model, week);
    assert.equal(c ? c.getTime() : null, js, `${week}. hafta`);
    if (week % 6 === 2) tentative++;
  }
  assert.ok(tentative >= 5 && got.filter((r) => r.c === null).length >= 3);
});

test("son saati uzatmak/silmek ve sonucu silmek kilidi açmaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() + interval '3 days' where week = 16");
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = now() - interval '1 minute' where week = 16"));
  assert.equal(await locked(db, ids.Bora, 16, 3), true);
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = null where week = 16"));
  assert.equal(await locked(db, ids.Bora, 16, 3), true);
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, PID.Bora, 16, 3, 1, 0)), /row-level security/);

  // ileri bir son saat (henüz gelmemiş) değiştirilince kilit oluşmaz
  await db.query("update public.fixtures set kickoff = now() + interval '3 days' where week = 17");
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = now() + interval '1 day' where week = 17"));
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = null where week = 17"));
  assert.equal(await locked(db, ids.Bora, 17, 0), false);

  // sonuç girilip silinince maç kilitli kalır
  await asUser(db, ids.admin, (tx) => tx.query("insert into public.results (week, idx, home, away) values (17, 1, 1, 1)"));
  await asUser(db, ids.admin, (tx) => tx.query("delete from public.results where week = 17 and idx = 1"));
  assert.equal(await locked(db, ids.Bora, 17, 1), true);
  assert.equal(await locked(db, ids.Bora, 17, 2), false);
});

test("tentatif hafta: ilk tentatif günün 2 gün öncesi 19:00 (İstanbul) ya da kesin kickoff − 1 saat; saatsiz maç haftayla kilitlenir; '00:00' o günün başı", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const close = async (w) => (await one(db, "select public.week_close_at($1::smallint) c", [w])).c?.toISOString() ?? null;
  // TheSportsDB yer tutucusu: hepsi Pazar 17 Ocak 12:00 UTC → Cuma 15 Ocak 19:00 İstanbul
  await db.query("update public.fixtures set kickoff = '2027-01-17T12:00:00Z', kickoff_tentative = true where week = 17");
  assert.equal(await close(17), "2027-01-15T16:00:00.000Z");
  await db.query("update public.fixtures set kickoff = '2027-01-15T15:30:00Z', kickoff_tentative = false where week = 17 and idx = 0");
  assert.equal(await close(17), "2027-01-15T14:30:00.000Z", "kesin maç daha erken");
  await db.query("update public.fixtures set kickoff = '2027-01-18T17:00:00Z' where week = 17 and idx = 0");
  assert.equal(await close(17), "2027-01-15T16:00:00.000Z", "kesin maç Pazartesi: tentatif tahmin geçerli");
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = '2027-01-16T10:00:00Z' where week = 17"));
  assert.equal(await close(17), "2027-01-16T10:00:00.000Z", "admin son saati tentatif tahminin yerine geçer");

  // şimdiye göre: tentatif maç yarın → tahmin 2 gün önce 19:00 geçti → hafta kilitli
  await db.query("update public.fixtures set kickoff = now() + interval '1 day', kickoff_tentative = true where week = 18");
  assert.equal(await locked(db, ids.Bora, 18, 4), true);
  // saati bilinmeyen maç: hafta kapanmadan açık, kapanınca kilitli
  await db.query("update public.fixtures set kickoff = now() + interval '1 day' where week = 15");
  await db.query("update public.fixtures set kickoff = null where week = 15 and idx = 8");
  assert.equal(await locked(db, ids.Bora, 15, 8), false);
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes' where week = 15 and idx = 0");
  assert.equal(await locked(db, ids.Bora, 15, 8), true, "hafta kapandı → saati bilinmeyen maç da kilitli");
  assert.equal(await locked(db, ids.Bora, 15, 1), true, "saati kesin ve gelecekte olan maç da");

  // TheSportsDB "00:00" (saat belli değil), maçın kesin saati yok → o günün başı (İstanbul), kesin değil
  const base = JSON.parse(tsdbRound(16)).events[0];
  const day = new Date(Date.now() + 5 * 24 * H).toISOString().slice(0, 10);
  await apply(db, 16, { events: [{ ...base, strTimestamp: `${day}T00:00:00`, dateEvent: day, strTime: "00:00:00" }] });
  const f = await one(db, "select kickoff, kickoff_tentative from public.fixtures where tsdb_event_id = $1", [base.idEvent]);
  assert.equal(f.kickoff.toISOString(), new Date(`${day}T00:00:00+03:00`).toISOString());
  assert.equal(f.kickoff_tentative, true);
  // kesin saat gelince işaret kalkar
  await apply(db, 16, { events: [{ ...base, strTimestamp: `${day}T17:00:00` }] });
  const g = await one(db, "select kickoff, kickoff_tentative from public.fixtures where tsdb_event_id = $1", [base.idEvent]);
  assert.equal(g.kickoff.toISOString(), `${day}T17:00:00.000Z`);
  assert.equal(g.kickoff_tentative, false);
});

test("yer tutucu saatler (turun bütün maçları aynı saatte) 'kesin değil' işaretlenir", { skip: SKIP }, async () => {
  const db = await freshDb();
  await apply(db, 17, JSON.parse(tsdbRound(17)));
  await apply(db, 16, JSON.parse(tsdbRound(16)));
  const t = await rows(db, "select week, bool_and(kickoff_tentative) a, bool_or(kickoff_tentative) o from public.fixtures where week in (16, 17) group by week order by week");
  assert.deepEqual(t, [{ week: 16, a: false, o: false }, { week: 17, a: true, o: true }]);
  // aynı yanıtı yeniden uygulamak satır değiştirmez
  assert.equal((await apply(db, 17, JSON.parse(tsdbRound(17)))).fixtures_updated, 0);
});

test("oyuncuya bağlı olmayan hesap hiçbir şey okuyamaz, bildirim aboneliği ekleyemez", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const stranger = await createUser(db, "yabanci@evil.test");
  await db.query("update public.fixtures set kickoff = now() - interval '1 day' where week = 1");
  await asUser(db, ids.admin, (tx) => tx.query("select public.import_legacy($1::jsonb, $2::jsonb)",
    [JSON.stringify([{ player: "Batuhan", week: 1, idx: 0, home: 1, away: 0 }]), JSON.stringify([{ week: 1, idx: 0, home: 1, away: 0 }])]));
  for (const t of ["players", "weeks", "fixtures", "results", "predictions", "week_points", "match_points", "resolved_weeks"]) {
    assert.equal((await asUser(db, stranger, (tx) => rows(tx, `select * from public.${t}`))).length, 0, t);
  }
  assert.ok((await asUser(db, ids.Bora, (tx) => rows(tx, "select * from public.predictions"))).length === 1, "oyuncu görür");
  await rejects(asUser(db, stranger, (tx) => tx.query(
    "insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/x', repeat('p', 87), repeat('a', 22))")),
  /row-level security/);
});

test("bildirim aboneliği: yalnız https, uzunluk sınırı; kullanıcı başına en yeni 5 abonelik tutulur", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const sub = (ep) => asUser(db, ids.Bora, (tx) => tx.query(
    "insert into public.push_subscriptions (endpoint, p256dh, auth) values ($1, repeat('p', 87), repeat('a', 22))", [ep]));
  await rejects(sub("http://169.254.169.254/latest"), /check constraint/);
  await rejects(sub("https://user@evil.test/x"), /check constraint/);
  await rejects(sub("https://fcm.googleapis.com/" + "x".repeat(1100)), /check constraint/);
  for (let i = 1; i <= 7; i++) await sub(`https://fcm.googleapis.com/fcm/send/${i}`);
  const left = await asUser(db, ids.Bora, (tx) => rows(tx, "select endpoint from public.push_subscriptions order by id"));
  assert.deepEqual(left.map((r) => r.endpoint.split("/").pop()), ["3", "4", "5", "6", "7"]);
});

test("pick_round ilk doldurmada güncel haftaya yakın haftayı önce çeker", { skip: SKIP }, async () => {
  const db = await freshDb();
  const T = "2026-12-12T12:00:00Z";
  const pick = async () => (await one(db, "select private.pick_round($1::timestamptz) r", [T])).r;
  const log = (round) => db.query("insert into private.fetch_log (id, round, requested_at, processed_at, ok) values ((select coalesce(max(id), 0) + 1 from private.fetch_log), $1, $2::timestamptz - interval '1 minute', now(), true)", [round, T]);
  assert.equal(await pick(), 1, "hiçbir saat bilinmiyor → 1. hafta");
  await apply(db, 1, JSON.parse(tsdbRound(1)));   // 14 Ağustos
  await log(1);
  const a = await pick();
  assert.ok(a >= 15, `1. haftadan tahmin: ${a}`);
  await apply(db, a, JSON.parse(tsdbRound(a)));
  await log(a);
  const b = await pick();
  await apply(db, b, JSON.parse(tsdbRound(b)));
  await log(b);
  const c = await pick();
  assert.ok([a, b, c].includes(15) || Math.abs(c - 15) <= 1, `sıra: ${a}, ${b}, ${c}`);
});
