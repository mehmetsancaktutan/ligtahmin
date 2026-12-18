// Eski veri aktarımı (import_legacy) ve puan görünümleri: week_points eski puanlamayla (js/scoring.js) aynı.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, freshDb, setupUsers, asUser, rejects, one, rows, TEST_RULES_FROM_WEEK } from "./helpers.js";
import { PLAYERS, WEEKS, MATCHES_PER_WEEK } from "../../../js/data.js";
import { fromLegacy } from "../../../js/legacy.js";
import { weekTable, resolvedWeeks, resolvedCount } from "../../../js/scoring.js";
import { seededRandom } from "../../../js/util.js";

/** model → import_legacy girdisi (ön yüzdeki "Eski veriyi aktar" ile aynı biçim). */
function toImport(model) {
  const preds = [];
  const res = [];
  for (const player of Object.keys(model.predictions)) {
    for (const w of Object.keys(model.predictions[player])) {
      for (const i of Object.keys(model.predictions[player][w])) {
        const e = model.predictions[player][w][i];
        preds.push({ player, week: Number(w), idx: Number(i), home: e.home, away: e.away });
      }
    }
  }
  for (const w of Object.keys(model.results)) {
    for (const i of Object.keys(model.results[w])) {
      const e = model.results[w][i];
      res.push({ week: Number(w), idx: Number(i), home: e.home, away: e.away });
    }
  }
  return { preds, res };
}

const callImport = (db, uid, preds, res) =>
  asUser(db, uid, (tx) => one(tx, "select public.import_legacy($1::jsonb, $2::jsonb) r",
    [JSON.stringify(preds), JSON.stringify(res)])).then((x) => x.r);

/** Eski sitenin yazabileceği biçimde rastgele kayıt (yarım tahminler, kısmi haftalar, eksik oyuncular). */
function randomLegacyRecord(rng, weekCount) {
  const score = () => Math.floor(rng() * rng() * 7);
  const entry = (pBoth) => {
    const r = rng();
    if (r < pBoth) return { home: score(), away: score() };
    if (r < pBoth + (1 - pBoth) / 3) return { home: score(), away: null };
    if (r < pBoth + 2 * (1 - pBoth) / 3) return { home: null, away: score() };
    return { home: null, away: null };
  };
  const record = { __RESULTS__: {}, __POINTS__: { Batuhan: { "1": 999 } } };
  for (let w = 1; w <= weekCount; w++) {
    if (rng() < 0.15) continue;
    const wk = {};
    for (let i = 0; i < MATCHES_PER_WEEK; i++) if (rng() < 0.85) wk[String(i)] = entry(0.93);
    record.__RESULTS__[String(w)] = wk;
  }
  for (const p of PLAYERS) {
    if (rng() < 0.08) continue;
    const weeks = {};
    for (let w = 1; w <= weekCount; w++) {
      if (rng() < 0.12) continue;
      const wk = {};
      for (let i = 0; i < MATCHES_PER_WEEK; i++) if (rng() < 0.9) wk[String(i)] = entry(0.92);
      weeks[String(w)] = wk;
    }
    record[p] = weeks;
  }
  return record;
}

const PID = Object.fromEntries(PLAYERS.map((p, i) => [p, i + 1]));

test("import_legacy yalnız admin; idempotent; kilidi atlar; sonuçlar 'legacy'", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  // 1. hafta kilitli olsun (kickoff geçmiş + son saat geçmiş): eski veri yine de girer
  await db.query("update public.fixtures set kickoff = now() - interval '90 days' where week = 1");
  await db.query("update public.weeks set deadline = now() - interval '90 days' where week = 1");
  const preds = [
    { player: "Batuhan", week: 1, idx: 0, home: 2, away: 1 },
    { player: "Furkan", week: 1, idx: 0, home: 1, away: null },  // yarım: korunur
    { player: "Rıdvan", week: 1, idx: 1, home: 0, away: 0 },
  ];
  const res = [{ week: 1, idx: 0, home: 2, away: 1 }, { week: 1, idx: 1, home: 3, away: null }];

  await rejects(callImport(db, ids.Furkan, preds, res), /yalnız admin/);
  assert.equal((await one(db, "select count(*)::int n from public.predictions")).n, 0);

  const r1 = await callImport(db, ids.admin, preds, res);
  assert.deepEqual(r1, { predictions_inserted: 3, predictions_existing: 0, results_inserted: 2, results_existing: 0, results_replaced_api: 0, skipped: [] });
  const r2 = await callImport(db, ids.admin, preds, res);
  assert.deepEqual(r2, { predictions_inserted: 0, predictions_existing: 3, results_inserted: 0, results_existing: 2, results_replaced_api: 0, skipped: [] });

  assert.deepEqual(await rows(db, "select source from public.results order by idx"), [{ source: "legacy" }, { source: "legacy" }]);
  assert.deepEqual(await one(db, "select home, away from public.predictions where player_id = $1", [PID.Furkan]), { home: 1, away: null });

  // var olanın üstüne yazmaz
  const r3 = await callImport(db, ids.admin, [{ player: "Batuhan", week: 1, idx: 0, home: 5, away: 5 }], []);
  assert.equal(r3.predictions_existing, 1);
  assert.deepEqual(await one(db, "select home, away from public.predictions where player_id = 1 and week = 1 and idx = 0"), { home: 2, away: 1 });
});

test("import_legacy düşmanca girdiyi atlar ve sebebini yazar, çökmez", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const preds = [
    { player: "Kimse", week: 1, idx: 0, home: 1, away: 1 },
    { player: "Bora", week: 99, idx: 0, home: 1, away: 1 },
    { player: "Bora", week: 1, idx: 9, home: 1, away: 1 },
    { player: "Bora", week: 1, idx: 0, home: "<img onerror=x>", away: 1 },
    { player: "Bora", week: 1, idx: 0, home: [1], away: 1 },
    { player: "Bora", week: 1, idx: 0, home: 1.5, away: 1 },
    { player: "Bora", week: 1, idx: 0, home: 100, away: 1 },
    { player: "Bora", week: 1, idx: 0, home: null, away: null },
    { player: "Bora", week: "1", idx: 0, home: 1, away: 1 },
    { player: ["Bora"], week: 1, idx: 0, home: 1, away: 1 },
    { player: "__proto__", week: 1, idx: 0, home: 1, away: 1 },
    "metin",
    null,
    { player: "Bora", week: 1, idx: 0, home: 2, away: 0 },          // geçerli
  ];
  const res = [{ week: 0, idx: 0, home: 1, away: 1 }, { week: 2, idx: 0, home: -1, away: 1 }, { week: 2, idx: 1 },
               { week: 2, idx: 2, home: 1, away: 0 }];
  const r = await callImport(db, ids.admin, preds, res);
  assert.equal(r.predictions_inserted, 1);
  assert.equal(r.results_inserted, 1);
  assert.equal(r.skipped.length, preds.length - 1 + res.length - 1);
  const reasons = r.skipped.map((s) => s.reason);
  for (const re of [/bilinmeyen oyuncu/, /hafta: aralık dışı/, /maç: aralık dışı/, /ev: sayı değil/, /ev: tam sayı değil/,
                    /boş tahmin/, /hafta: sayı değil/, /nesne değil/, /boş sonuç/, /ev: aralık dışı/]) {
    assert.ok(reasons.some((x) => re.test(x)), `${re} raporda yok: ${reasons.join(", ")}`);
  }
  assert.deepEqual(r.skipped[0].item, preds[0]);
  await rejects(asUser(db, ids.admin, (tx) => tx.query("select public.import_legacy('{}'::jsonb, '[]'::jsonb)")), /dizi olmalı/);
  // null girdiler boş dizi sayılır
  const empty = await asUser(db, ids.admin, (tx) => one(tx, "select public.import_legacy(null, null) r"));
  assert.equal(empty.r.predictions_inserted, 0);
});

test("week_points / resolved_weeks eski puanlamayla (scoring.js) birebir — rastgele eski kayıtlar, import_legacy üzerinden", { skip: SKIP }, async () => {
  const rng = seededRandom(20261212);
  let compared = 0;
  for (let n = 0; n < 6; n++) {
    const db = await freshDb();
    const ids = await setupUsers(db);
    const record = randomLegacyRecord(rng, n === 0 ? WEEKS : 3 + Math.floor(rng() * 20));
    const { model } = fromLegacy(record);
    // eski kayıtta kural yok (99) ama veritabanı KURULUM varsayılanıyla kurulu: derbiler o haftadan ×2
    model.settings.rulesFromWeek = TEST_RULES_FROM_WEEK;
    const { preds, res } = toImport(model);
    const r = await callImport(db, ids.admin, preds, res);
    // iki tarafı boş kayıtlar (varsa) DB'ye girmez; puanlamada zaten sayılmazlar
    for (const s of r.skipped) assert.match(s.reason, /boş (tahmin|sonuç)/);

    // her oyuncu kendi oturumuyla okur (RLS altında) — puan tablosu herkeste aynı olmalı
    for (const viewer of ["Emre", "admin"]) {
      const wp = await asUser(db, ids[viewer], (tx) => rows(tx, "select player_id, week, points, exact, outcome, wrong, played from public.week_points"));
      const rw = await asUser(db, ids[viewer], (tx) => rows(tx, "select week, resolved from public.resolved_weeks order by week"));
      assert.deepEqual(rw.map((x) => x.week), resolvedWeeks(model));
      for (const x of rw) assert.equal(x.resolved, resolvedCount(model, x.week));
      const byKey = new Map(wp.map((x) => [`${x.player_id}|${x.week}`, x]));
      for (const w of resolvedWeeks(model)) {
        for (const row of weekTable(model, w).rows) {
          const got = byKey.get(`${PID[row.player]}|${w}`) ?? { points: 0, exact: 0, outcome: 0, wrong: 0, played: 0 };
          assert.deepEqual(
            [got.points, got.exact, got.outcome, got.wrong, got.played],
            [row.points, row.exact, row.outcome, row.wrong, row.played], `${row.player} ${w}. hafta`);
          compared++;
        }
      }
      // kesinleşmemiş haftada puan satırı olmaz
      for (const x of wp) assert.ok(resolvedWeeks(model).includes(x.week));
    }
  }
  assert.ok(compared > 300, `karşılaştırılan ${compared}`);
});

test("geçmiş haftalar için 'hafta bitti' bildirimi önceden işaretlenir; kurulumdan sonra oynanan hafta geç girilse de işaretlenmez", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  // kurulum 7 gün önce yapılmış olsun
  await db.query("update public.app_secrets set value = (now() - interval '7 days')::text where name = 'kurulum_at'");
  const full = (w) => Array.from({ length: 9 }, (_, i) => ({ week: w, idx: i, home: 1, away: i % 3 }));
  // 1. hafta: başlama saatleri bilinmiyor (eski siteden aktarma) → işaretlenir
  await callImport(db, ids.admin, [], full(1));
  // 2. hafta: son maç kurulumdan önce (8 gün önce) → işaretlenir
  await db.query("update public.fixtures set kickoff = now() - interval '8 days' where week = 2");
  await asUser(db, ids.admin, (tx) => tx.query(
    "insert into public.results (week, idx, home, away) select 2, g, 1, 0 from generate_series(0, 8) g"));
  // 3. hafta: kurulumdan sonra oynandı (4 gün önce), admin sonucu bugün giriyor → işaretlenmez (fonksiyon bildirecek)
  await db.query("update public.fixtures set kickoff = now() - interval '4 days' where week = 3");
  await asUser(db, ids.admin, (tx) => tx.query(
    "insert into public.results (week, idx, home, away) select 3, g, 1, 0 from generate_series(0, 8) g"));
  // 5. hafta: dün bitti → işaretlenmez
  await db.query("update public.fixtures set kickoff = now() - interval '1 day' where week = 5");
  await asUser(db, ids.admin, (tx) => tx.query(
    "insert into public.results (week, idx, home, away) select 5, g, 1, 0 from generate_series(0, 8) g"));
  // 4. hafta: eksik (8/9) → işaretlenmez
  await callImport(db, ids.admin, [], full(4).slice(0, 8));
  const keys = (await rows(db, "select key from public.notifications_sent order by key")).map((r) => r.key);
  assert.deepEqual(keys, ["sonuc:1", "sonuc:2"]);
});

test("import_legacy: otomatik sonuç eski sitedekinden farklıysa eski değer yazılır ve çakışmada görünür; oynanmamış maçın sonucu atlanır", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() - interval '100 days', status = 'FT', api_home = 2, api_away = 2 where week = 1 and idx = 0");
  await db.query("insert into public.results (week, idx, home, away, source) values (1, 0, 2, 2, 'api'), (1, 1, 1, 0, 'api')");
  await db.query("update public.fixtures set kickoff = now() + interval '2 days' where week = 16");
  const r = await callImport(db, ids.admin, [{ player: "Batuhan", week: 1, idx: 0, home: 3, away: 2 }], [
    { week: 1, idx: 0, home: 3, away: 2 },   // API 2-2 → eski site 3-2 yazılır
    { week: 1, idx: 1, home: 1, away: 0 },   // aynı skor → dokunulmaz
    { week: 16, idx: 0, home: 1, away: 0 },  // maç henüz oynanmadı → atlanır
  ]);
  assert.equal(r.results_replaced_api, 1);
  assert.equal(r.results_existing, 1);
  assert.equal(r.results_inserted, 0);
  assert.deepEqual(r.skipped.map((x) => x.reason), ["maç henüz oynanmadı"]);
  assert.deepEqual(await rows(db, "select idx, home, away, source from public.results where week = 1 order by idx"),
    [{ idx: 0, home: 3, away: 2, source: "legacy" }, { idx: 1, home: 1, away: 0, source: "api" }]);
  const c = await asUser(db, ids.admin, (tx) => rows(tx, "select week, idx, res_home, res_away, api_home, api_away, source from public.admin_conflicts()"));
  assert.deepEqual(c, [{ week: 1, idx: 0, res_home: 3, res_away: 2, api_home: 2, api_away: 2, source: "legacy" }]);
  const wp = await asUser(db, ids.admin, (tx) => one(tx, "select points from public.week_points where player_id = 1 and week = 1"));
  assert.equal(wp.points, 3);
  // tekrar aktarmak bir şey değiştirmez
  const r2 = await callImport(db, ids.admin, [], [{ week: 1, idx: 0, home: 3, away: 2 }]);
  assert.deepEqual([r2.results_replaced_api, r2.results_existing], [0, 1]);
});
