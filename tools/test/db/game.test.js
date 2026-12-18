// 4. tur: app_settings (rules_from_week), jokers (gizlilik, kilit, tek joker), çarpanlı match_points/week_points
// (eski hafta eşitliği, scoring.js ile aynı), reactions (üyelik, kilit, kendi adına, kendine yok, tahminsiz hedefe yok).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SKIP, freshDb, setupUsers, createUser, asUser, asAnon, rejects, one, rows, readPart, TEST_RULES_FROM_WEEK,
} from "./helpers.js";
import { PLAYERS, WEEKS, MATCHES_PER_WEEK, FIXTURES } from "../../../js/data.js";
import { emptyModel } from "../../../js/legacy.js";
import { weekTable, resolvedWeeks } from "../../../js/scoring.js";
import { seededRandom, dict } from "../../../js/util.js";

const PID = Object.fromEntries(PLAYERS.map((p, i) => [p, i + 1]));
const insJ = (tx, pid, w, i) => tx.query("insert into public.jokers (player_id, week, idx) values ($1, $2, $3)", [pid, w, i]);
const upsJ = (tx, pid, w, i) => tx.query(
  "insert into public.jokers (player_id, week, idx) values ($1, $2, $3) on conflict (player_id, week) do update set idx = excluded.idx",
  [pid, w, i]);
const insP = (tx, pid, w, i, h, a) =>
  tx.query("insert into public.predictions (player_id, week, idx, home, away) values ($1,$2,$3,$4,$5)", [pid, w, i, h, a]);
const insR = (db, w, i, h, a) => db.query("insert into public.results (week, idx, home, away) values ($1,$2,$3,$4)", [w, i, h, a]);
const jokersSeen = (db, uid) => asUser(db, uid, (tx) => rows(tx, "select player_id, week, idx from public.jokers order by player_id, week"));
const future = (db, w) => db.query("update public.fixtures set kickoff = now() + interval '2 days' where week = $1", [w]);
const start = (db, w, i) => db.query("update public.fixtures set kickoff = now() - interval '1 minute' where week = $1 and idx = $2", [w, i]);

test("app_settings: kurulumdaki kural haftası; herkes (üye) okur, yazma yalnız admin_set_setting ile admin", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  assert.equal((await asUser(db, ids.Bora, (tx) => one(tx, "select public.rules_from_week() r"))).r, TEST_RULES_FROM_WEEK);
  // 80_season.sql'in ayarları (season_lock_at, relegation_count) ayrıca sınanır (season.test.js)
  const st = await asUser(db, ids.Bora, (tx) => rows(tx, "select key, value from public.app_settings where key = 'rules_from_week'"));
  assert.deepEqual(st, [{ key: "rules_from_week", value: TEST_RULES_FROM_WEEK }]);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("update public.app_settings set value = '1'")), /permission denied/);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("insert into public.app_settings values ('x', '1')")), /permission denied/);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("select public.admin_set_setting('rules_from_week', '3')")), /yalnız admin/);
  await rejects(asAnon(db, (tx) => tx.query("select * from public.app_settings")), /permission denied/);
  for (const bad of ["0", "100", "2.5", '"16"', "null", "[16]"]) {
    await rejects(asUser(db, ids.admin, (tx) => tx.query(`select public.admin_set_setting('rules_from_week', '${bad}')`)), /1-99/);
  }
  await rejects(asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('baska', '1')")), /bilinmeyen ayar/);
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('rules_from_week', '20')"));
  assert.equal((await asUser(db, ids.Bora, (tx) => one(tx, "select public.rules_from_week() r"))).r, 20);
  // satır yoksa kurallar kapalı (99)
  await db.query("delete from public.app_settings");
  assert.equal((await asUser(db, ids.Bora, (tx) => one(tx, "select public.rules_from_week() r"))).r, 99);
  // tablo düzeyinde de bozuk değer giremez
  await rejects(db.query("insert into public.app_settings values ('rules_from_week', '\"x\"')"), /app_settings_rules_from_week/);
});

test("jokers: başkasının jokeri hafta kapanınca görünür; kendi ve admin her zaman", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await future(db, 16);
  await asUser(db, ids.Batuhan, (tx) => insJ(tx, PID.Batuhan, 16, 3));
  await asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 16, 1));
  assert.deepEqual(await jokersSeen(db, ids.Bora), [{ player_id: 2, week: 16, idx: 1 }], "Batuhan'ınki gizli");
  assert.equal((await jokersSeen(db, ids.admin)).length, 2, "admin hepsini görür");
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes' where week = 16 and idx = 5");
  assert.deepEqual((await jokersSeen(db, ids.Bora)).map((r) => r.player_id), [1, 2], "hafta kapandı (16/5'ten 1 saat önce) → 16/3 jokeri de görünür");
  // yabancı hesap (oyuncu değil, admin değil) hiçbir şey görmez
  const stranger = await createUser(db, "yabanci@example.com");
  await start(db, 16, 1);
  assert.deepEqual(await jokersSeen(db, stranger), []);
  // anon hiç erişemez
  await rejects(asAnon(db, (tx) => tx.query("select * from public.jokers")), /permission denied/);
});

test("jokers: yalnız kendi; haftada tek; kilitli maça konmaz; kilitli joker taşınmaz/silinmez; kurallar öncesi yok", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await future(db, 16);
  await future(db, 15);
  await rejects(asUser(db, ids.Bora, (tx) => insJ(tx, PID.Batuhan, 16, 0)), /row-level security/);
  await rejects(asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 15, 0)), /row-level security/, "15 < kural haftası 16");
  await asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 16, 0));
  await rejects(asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 16, 4)), /duplicate key|jokers_pkey/, "haftada tek joker");
  await asUser(db, ids.Bora, (tx) => upsJ(tx, PID.Bora, 16, 4));   // taşı
  assert.equal((await one(db, "select idx from public.jokers where player_id = 2 and week = 16")).idx, 4);
  // başka haftaya taşıma yok (tetik)
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("update public.jokers set week = 17 where player_id = 2")), /başka haftaya/);
  // yeni maç kilitli (sonucu girildi) → taşınamaz
  await insR(db, 16, 7, 0, 0);
  await rejects(asUser(db, ids.Bora, (tx) => upsJ(tx, PID.Bora, 16, 7)), /kilitli|row-level security/);
  // mevcut joker maçı kilitlendi → değişmez, silinmez
  await insR(db, 16, 4, 1, 0);
  await rejects(asUser(db, ids.Bora, (tx) => upsJ(tx, PID.Bora, 16, 5)), /kilitli|row-level security/);
  const upd = await asUser(db, ids.Bora, (tx) => tx.query("update public.jokers set idx = 5 where player_id = 2 and week = 16"));
  assert.equal(upd.affectedRows, 0, "RLS: eski satırın maçı kilitli");
  const del = await asUser(db, ids.Bora, (tx) => tx.query("delete from public.jokers where player_id = 2"));
  assert.equal(del.affectedRows, 0);
  assert.equal((await one(db, "select idx from public.jokers where player_id = 2 and week = 16")).idx, 4);
  // açık hafta: silme serbest
  await asUser(db, ids.Batuhan, (tx) => insJ(tx, PID.Batuhan, 16, 2));
  assert.equal((await asUser(db, ids.Batuhan, (tx) => tx.query("delete from public.jokers where player_id = 1"))).affectedRows, 1);
  // hafta kapanınca (ilk maçtan 1 saat önce) kimse joker koyamaz, taşıyamaz, kaldıramaz
  await asUser(db, ids.Furkan, (tx) => insJ(tx, PID.Furkan, 16, 3));
  await db.query("update public.fixtures set kickoff = now() + interval '50 minutes' where week = 16 and idx = 0");
  await rejects(asUser(db, ids.Batuhan, (tx) => insJ(tx, PID.Batuhan, 16, 5)), /kilitli|row-level security/);
  await rejects(asUser(db, ids.Furkan, (tx) => upsJ(tx, PID.Furkan, 16, 5)), /kilitli|row-level security/);
  assert.equal((await asUser(db, ids.Furkan, (tx) => tx.query("delete from public.jokers where player_id = 3"))).affectedRows, 0);
  // admin oyuncu değil: joker koyamaz
  await rejects(asUser(db, ids.admin, (tx) => insJ(tx, PID.Bora, 17, 0)), /row-level security/);
  // sunucu (postgres) kilidi atlar (ör. bakım)
  await db.query("update public.jokers set idx = 6 where player_id = 2 and week = 16");
});

test("jokers (10. tur): derbiye joker yazılamaz (ekle, taşı, upsert); derbideki eski joker taşınır/silinir; kurallar öncesi derbi kuralı yok", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  // 23. hafta 0. maç GS–TS ve 21. hafta 6. maç BJK–FB derbi (kural haftası 16)
  assert.deepEqual(FIXTURES[22][0], ["Galatasaray", "Trabzonspor"]);
  assert.deepEqual(FIXTURES[20][6], ["Beşiktaş", "Fenerbahçe"]);
  await future(db, 23);
  await future(db, 21);
  const derbyQ = (w, i) => asUser(db, ids.Bora, (tx) => one(tx, `select public.joker_on_derby(${w}::smallint, ${i}::smallint) d`));
  assert.equal((await derbyQ(23, 0)).d, true);
  assert.equal((await derbyQ(23, 1)).d, false);
  assert.equal((await derbyQ(15, 6)).d, false, "15. hafta kurallar öncesi (FB–TS): çarpan yok, kural da yok");
  await rejects(asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 23, 0)), /row-level security|joker konmaz/, "derbiye joker eklenemez");
  await asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 23, 1));
  await rejects(asUser(db, ids.Bora, (tx) => upsJ(tx, PID.Bora, 23, 0)), /row-level security|joker konmaz/, "derbiye taşınamaz (upsert)");
  const upd = asUser(db, ids.Bora, (tx) => tx.query("update public.jokers set idx = 0 where player_id = 2 and week = 23"));
  await rejects(upd, /row-level security|joker konmaz/, "derbiye taşınamaz (update)");
  assert.equal((await one(db, "select idx from public.jokers where player_id = 2 and week = 23")).idx, 1);
  // tetik de reddeder (RLS'ye ek savunma): politika atlanmış gibi tetiği doğrudan sına
  await rejects(asUser(db, ids.Emre, (tx) => insJ(tx, PID.Emre, 21, 6)), /row-level security|joker konmaz/);
  // eski kayıt (sunucudan): derbideki joker oyuncu tarafından derbi olmayana taşınabilir ya da silinebilir
  await db.query("insert into public.jokers (player_id, week, idx) values (6, 23, 0), (7, 21, 6)");
  await asUser(db, ids.Emre, (tx) => upsJ(tx, PID.Emre, 23, 4));
  assert.equal((await one(db, "select idx from public.jokers where player_id = 6 and week = 23")).idx, 4);
  assert.equal((await asUser(db, ids.Samet, (tx) => tx.query("delete from public.jokers where player_id = 7 and week = 21"))).affectedRows, 1);
  // kurallar sonraki haftadan başlarsa 23. hafta derbi kuralı da yok (joker de yok: week >= rules_from_week)
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('rules_from_week', '30')"));
  assert.equal((await derbyQ(23, 0)).d, false);
});

test("jokers_guard (10. tur): politika dışında da derbiye joker yazan tarayıcı isteği tetikte reddedilir", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await future(db, 23);
  // politikayı kapatıp yalnız tetiği sına (authenticated rolüyle)
  await db.query("alter table public.jokers disable row level security");
  await rejects(asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 23, 0)), /derbi zaten ×2, joker konmaz/);
  await asUser(db, ids.Bora, (tx) => insJ(tx, PID.Bora, 23, 1));
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("update public.jokers set idx = 0 where player_id = 2 and week = 23")),
    /derbi zaten ×2, joker konmaz/);
  await db.query("alter table public.jokers enable row level security");
});

test("week_points çarpanlı: derbi ×2, joker ×2; derbide joker çarpılmaz (en çok ×2); base_points eski puan; kurallar öncesi eşit", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  // 15. hafta (kural öncesi) 6. maç FB–TS derbi; 23. hafta 0. maç GS–TS derbi
  assert.deepEqual(FIXTURES[22][0], ["Galatasaray", "Trabzonspor"]);
  await future(db, 23);
  await future(db, 15);
  for (const [name, pid] of [["Bora", 2], ["Emre", 6], ["Samet", 7]]) {
    await asUser(db, ids[name], (tx) => insP(tx, pid, 23, 0, 2, 1));
    await asUser(db, ids[name], (tx) => insP(tx, pid, 23, 1, 1, 0));
    await asUser(db, ids[name], (tx) => insP(tx, pid, 15, 6, 2, 1));
  }
  await rejects(asUser(db, ids.Bora, (tx) => insJ(tx, 2, 23, 0)), /row-level security|joker konmaz/, "derbiye joker konmaz");
  await db.query("insert into public.jokers (player_id, week, idx) values (2, 23, 0)");   // eski kayıt (sunucudan): derbide joker
  await asUser(db, ids.Emre, (tx) => insJ(tx, 6, 23, 1));    // joker, derbi değil
  await db.query("insert into public.jokers (player_id, week, idx) values (7, 15, 6)");  // kural öncesi (sunucudan): sayılmaz
  await insR(db, 23, 0, 2, 1);
  await insR(db, 23, 1, 3, 1);
  await insR(db, 15, 6, 2, 1);
  const wp = await asUser(db, ids.Furkan, (tx) => rows(tx,
    "select player_id, week, points, base_points, derby_points, joker_points, exact, outcome from public.week_points order by week, player_id"));
  assert.deepEqual(wp, [
    { player_id: 2, week: 15, points: 3, base_points: 3, derby_points: 0, joker_points: 0, exact: 1, outcome: 0 },
    { player_id: 6, week: 15, points: 3, base_points: 3, derby_points: 0, joker_points: 0, exact: 1, outcome: 0 },
    { player_id: 7, week: 15, points: 3, base_points: 3, derby_points: 0, joker_points: 0, exact: 1, outcome: 0 },
    { player_id: 2, week: 23, points: 7, base_points: 4, derby_points: 3, joker_points: 0, exact: 1, outcome: 1 },
    { player_id: 6, week: 23, points: 8, base_points: 4, derby_points: 3, joker_points: 1, exact: 1, outcome: 1 },
    { player_id: 7, week: 23, points: 7, base_points: 4, derby_points: 3, joker_points: 0, exact: 1, outcome: 1 },
  ]);
  const mp = await asUser(db, ids.Furkan, (tx) => one(tx,
    "select kind, base_points, mult, points, derby, joker from public.match_points where player_id = 2 and week = 23 and idx = 0"));
  assert.deepEqual(mp, { kind: "exact", base_points: 3, mult: 2, points: 6, derby: true, joker: false }, "derbideki joker çarpılmaz");
  const max = await asUser(db, ids.Furkan, (tx) => one(tx, "select max(mult) m from public.match_points"));
  assert.equal(max.m, 2, "×4 yok");
  // kurallar kapatılınca hepsi eski puana döner
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('rules_from_week', '99')"));
  const off = await asUser(db, ids.Furkan, (tx) => rows(tx, "select points, base_points from public.week_points"));
  for (const r of off) assert.equal(r.points, r.base_points);
});

/** Rastgele tahmin/sonuç/joker (geçmiş haftalar, kilit atlanır: sunucu olarak yazılır). */
function randomData(rng) {
  const model = emptyModel();
  model.settings.rulesFromWeek = TEST_RULES_FROM_WEEK;
  const s = () => Math.floor(rng() * rng() * 5);
  for (let w = 1; w <= WEEKS; w++) {
    if (rng() < 0.3) continue;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) if (rng() < 0.8) (model.results[w] ??= dict())[i] = { home: s(), away: s() };
    for (const p of PLAYERS) {
      for (let i = 0; i < MATCHES_PER_WEEK; i++) {
        if (rng() < 0.85) ((model.predictions[p] ??= dict())[w] ??= dict())[i] = rng() < 0.05 ? { home: s(), away: null } : { home: s(), away: s() };
      }
      if (rng() < 0.6) (model.jokers[p] ??= dict())[w] = Math.floor(rng() * MATCHES_PER_WEEK);
    }
  }
  return model;
}

test("week_points / match_points scoring.js ile birebir (rastgele veri, jokerler ve derbiler dahil; her izleyicide aynı)", { skip: SKIP }, async () => {
  const rng = seededRandom(70707);
  let compared = 0, multiplied = 0;
  for (let n = 0; n < 3; n++) {
    const db = await freshDb();
    const ids = await setupUsers(db);
    const model = randomData(rng);
    const vals = [];
    for (const p of PLAYERS) for (const w of Object.keys(model.predictions[p] || {})) for (const i of Object.keys(model.predictions[p][w])) {
      const e = model.predictions[p][w][i];
      vals.push(`(${PID[p]}, ${w}, ${i}, ${e.home ?? "null"}, ${e.away ?? "null"})`);
    }
    if (vals.length) await db.query(`insert into public.predictions (player_id, week, idx, home, away) values ${vals.join(",")}`);
    const res = [];
    for (const w of Object.keys(model.results)) for (const i of Object.keys(model.results[w])) res.push(`(${w}, ${i}, ${model.results[w][i].home}, ${model.results[w][i].away})`);
    if (res.length) await db.query(`insert into public.results (week, idx, home, away) values ${res.join(",")}`);
    const jk = [];
    for (const p of PLAYERS) for (const w of Object.keys(model.jokers[p] || {})) jk.push(`(${PID[p]}, ${w}, ${model.jokers[p][w]})`);
    if (jk.length) await db.query(`insert into public.jokers (player_id, week, idx) values ${jk.join(",")}`);

    for (const viewer of ["Rıdvan", "admin"]) {
      const wp = await asUser(db, ids[viewer], (tx) => rows(tx,
        "select player_id, week, points, base_points, derby_points, joker_points, exact, outcome, wrong, played from public.week_points"));
      const byKey = new Map(wp.map((x) => [`${x.player_id}|${x.week}`, x]));
      for (const w of resolvedWeeks(model)) {
        for (const row of weekTable(model, w).rows) {
          const z = { points: 0, base_points: 0, derby_points: 0, joker_points: 0, exact: 0, outcome: 0, wrong: 0, played: 0 };
          const got = byKey.get(`${PID[row.player]}|${w}`) ?? z;
          assert.deepEqual(
            [got.points, got.base_points, got.derby_points, got.joker_points, got.exact, got.outcome, got.wrong, got.played],
            [row.points, row.basePoints, row.derbyPoints, row.jokerPoints, row.exact, row.outcome, row.wrong, row.played],
            `${viewer}: ${row.player} ${w}. hafta`);
          if (w < TEST_RULES_FROM_WEEK) assert.equal(got.points, got.base_points, "kurallar öncesi eski puan");
          if (row.points !== row.basePoints) multiplied++;
          compared++;
        }
      }
    }
  }
  assert.ok(compared > 300, `karşılaştırılan ${compared}`);
  assert.ok(multiplied > 20, `çarpanlı satır ${multiplied}`);
});

test("reactions: üye okur (yalnız kilitli maç); kilitsiz maçta, başkası adına, kendine, tahminsiz hedefe tepki yok; değiştir/sil", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await future(db, 16);
  await asUser(db, ids.Furkan, (tx) => insP(tx, 3, 16, 0, 2, 1));
  await asUser(db, ids.Furkan, (tx) => insP(tx, 3, 16, 1, 0, 0));
  const react = (uid, reactor, target, w, i, e) => asUser(db, uid, (tx) =>
    tx.query("insert into public.reactions (reactor, target, week, idx, emoji) values ($1,$2,$3,$4,$5)", [reactor, target, w, i, e]));
  // kilitsiz maç: tepki yok (tahmin henüz gizli)
  await rejects(react(ids.Bora, 2, 3, 16, 0, "👏"), /row-level security/);
  assert.equal((await asUser(db, ids.Bora, (tx) => one(tx, "select public.has_prediction(3::smallint, 16::smallint, 0::smallint) h"))).h, false,
    "kilitsiz maçta tahmin var mı sorusu cevapsız");
  await start(db, 16, 0);
  await react(ids.Bora, 2, 3, 16, 0, "👏");
  await rejects(react(ids.Bora, 4, 3, 16, 0, "🔥"), /row-level security/, "başkası adına yok");
  await rejects(react(ids.Furkan, 3, 3, 16, 0, "🔥"), /row-level security|reactions_check/, "kendine yok");
  await rejects(react(ids.Furkan, 3, 1, 16, 0, "🔥"), /row-level security/, "Batuhan'ın tahmini yok");
  await rejects(react(ids.Ahmet, 4, 3, 16, 0, "💩"), /reactions_emoji_check|check constraint/);
  await rejects(react(ids.admin, 2, 3, 16, 0, "😂"), /row-level security/, "admin oyuncu değil");
  await rejects(react(ids.Bora, 2, 3, 16, 0, "😂"), /duplicate key|reactions_pkey/, "maç başına hedef başına tek tepki");
  // değiştir
  await asUser(db, ids.Bora, (tx) => tx.query("update public.reactions set emoji = '😂' where reactor = 2"));
  const upd = await asUser(db, ids.Ahmet, (tx) => tx.query("update public.reactions set emoji = '🤡' where reactor = 2"));
  assert.equal(upd.affectedRows, 0, "başkasının tepkisi değişmez");
  assert.deepEqual(await asUser(db, ids.Emre, (tx) => rows(tx, "select reactor, target, week, idx, emoji from public.reactions")),
    [{ reactor: 2, target: 3, week: 16, idx: 0, emoji: "😂" }], "üyeler okur");
  // yabancı hesap ve anon okuyamaz
  const stranger = await createUser(db, "yabanci@example.com");
  assert.deepEqual(await asUser(db, stranger, (tx) => rows(tx, "select * from public.reactions")), []);
  await rejects(asAnon(db, (tx) => tx.query("select * from public.reactions")), /permission denied/);
  // sil
  assert.equal((await asUser(db, ids.Ahmet, (tx) => tx.query("delete from public.reactions"))).affectedRows, 0);
  assert.equal((await asUser(db, ids.Bora, (tx) => tx.query("delete from public.reactions where reactor = 2"))).affectedRows, 1);
});

test("70_game / 70_reactions yeniden çalıştırılabilir; reactions yayında, jokers yayında değil; görünümler security_invoker", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await future(db, 16);
  await asUser(db, ids.Bora, (tx) => insJ(tx, 2, 16, 0));
  await db.exec(readPart("70_game.sql", 18));
  await db.exec(readPart("70_reactions.sql"));
  assert.equal((await one(db, "select count(*)::int n from public.jokers")).n, 1, "veri korunur");
  assert.equal((await asUser(db, ids.Bora, (tx) => one(tx, "select public.rules_from_week() r"))).r, TEST_RULES_FROM_WEEK,
    "var olan ayarın üstüne yazılmaz");
  const pub = (await rows(db, "select tablename from pg_publication_tables where pubname = 'supabase_realtime'")).map((r) => r.tablename);
  assert.ok(pub.includes("reactions"));
  assert.ok(!pub.includes("jokers"));
  const views = await rows(db, `select relname, reloptions from pg_class where relname in ('match_points','week_points')`);
  assert.equal(views.length, 2);
  for (const v of views) assert.ok(String(v.reloptions).includes("security_invoker=true"), v.relname);
  for (const t of ["jokers", "reactions", "app_settings"]) {
    assert.equal((await one(db, "select relrowsecurity r from pg_class where oid = $1::regclass", [`public.${t}`])).r, true, t);
  }
});
