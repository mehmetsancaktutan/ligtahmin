// Ek istatistikler (4. tur, E): elle hesaplanmış küçük modeller + demo verisinde tutarlılık.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  monthlyMVP, jokerStats, derbyRecord, pairMatrix, robotBaseline, accuracyTrend, pointsDistribution, homeAwayBias,
  istanbulMonth, playedWeek,
} from "../../js/stats.js";
import { seasonTable, resolvedWeeks } from "../../js/scoring.js";
import { FIXTURES, PLAYERS } from "../../js/data.js";
import { dict } from "../../js/util.js";
import { mk, demoModel, demoWithRules } from "./stats-helpers.js";

const n9 = (list) => [...list, ...Array(9 - list.length).fill(null)];
const at = (i, e) => { const a = Array(9).fill(null); a[i] = e; return a; };

// stats-engine.test.js'teki "rekor" modeliyle aynı
const REC = {
  results: { 1: n9([[1, 0], [0, 2], [1, 1]]), 2: n9([[2, 1], [0, 0]]) },
  preds: {
    Batuhan: { 1: n9([[1, 0], [0, 2], [1, 1]]), 2: n9([[0, 1], [1, 1]]) },
    Bora: { 1: n9([[2, 0], [1, 0], [0, 0]]), 2: n9([[0, 0]]) },
    Furkan: { 1: n9([[1, 0], [2, 0], [2, 1]]), 2: n9([[1, 2]]) },
    Ahmet: { 1: n9([[3, 1], [1, 1], [2, 2]]), 2: n9([[0, 2]]) },
    "Rıdvan": { 1: n9([[1, 0], [0, 1], [0, 1]]), 2: n9([[1, 1]]) },
    Emre: { 2: n9([[0, 3], [0, 0]]) },
    Samet: { 1: n9([[2, 1], [1, 0], [3, 0]]) },
  },
};

test("istanbulMonth: ay sınırı İstanbul saatine göre", () => {
  assert.equal(istanbulMonth("2026-08-31T20:00:00Z"), "2026-08");   // 23:00 TSİ
  assert.equal(istanbulMonth("2026-08-31T22:30:00Z"), "2026-09");   // 01:30 TSİ
  assert.equal(istanbulMonth(null), null);
  assert.equal(istanbulMonth("dün"), null);
});

test("monthlyMVP: takvim ayına göre ayın oyuncusu ve ilk 3", () => {
  const m = mk({
    results: { 1: n9([[1, 0], [0, 2]]), 2: n9([[2, 1]]) },
    preds: {
      Batuhan: { 1: n9([[1, 0], [1, 0]]), 2: n9([[2, 1]]) },   // Eylül 3 · Ağustos 0 · Eylül 3
      Bora: { 1: n9([[0, 1], [0, 2]]), 2: n9([[1, 0]]) },      // Eylül 0 · Ağustos 3 · Eylül 1
      Furkan: { 1: n9([null, [1, 3]]) },                       // Ağustos 1
    },
    kickoffs: { "1:0": "2026-08-31T22:30:00Z", "1:1": "2026-08-31T20:00:00Z" },
  });
  m.deadlines[2] = "2026-09-20T16:00:00Z";   // 2/0'ın saati yok: haftanın son saati kullanılır
  const months = monthlyMVP(m);
  assert.deepEqual(months.map((x) => [x.month, x.matches]), [["2026-08", 1], ["2026-09", 2]]);
  const [aug, sep] = months;
  assert.equal(aug.table.length, 7);
  assert.deepEqual(aug.top.map((r) => [r.player, r.points, r.rank]), [["Bora", 3, 1], ["Furkan", 1, 2]]);
  assert.deepEqual(sep.top.map((r) => [r.player, r.points, r.rank]), [["Batuhan", 6, 1], ["Bora", 1, 2]]);
  // saati de son saati de olmayan maç sayılmaz
  delete m.deadlines[2];
  assert.deepEqual(monthlyMVP(m).map((x) => [x.month, x.matches]), [["2026-08", 1], ["2026-09", 1]]);
});

test("jokerStats: tutan joker, ek puan, kurallar öncesi joker etkisiz, sonuçsuz joker sayılmaz, grup sırası", () => {
  const m = mk({
    rules: 2,
    results: { 1: n9([[1, 0]]), 2: n9([[2, 1]]), 3: at(1, [0, 0]) },
    preds: {
      Batuhan: { 1: n9([[1, 0]]), 2: n9([[2, 1]]), 3: at(1, [1, 0]), 4: at(2, [1, 1]) },
      Bora: { 2: n9([[1, 0]]) },
    },
    jokers: { Batuhan: { 1: 0, 2: 0, 3: 1, 4: 2 }, Bora: { 2: 0, 3: 1 }, Emre: { x: 3, 5: "a", 6: 99 } },
  });
  const b = jokerStats(m, "Batuhan");
  assert.deepEqual({ used: b.used, hits: b.hits, hitPct: b.hitPct, extra: b.extraPoints, rank: b.rank },
    { used: 2, hits: 1, hitPct: 50, extra: 3, rank: 1 });
  assert.deepEqual(b.list, [
    { week: 2, idx: 0, points: 6, extra: 3, hit: true, predicted: true },
    { week: 3, idx: 1, points: 0, extra: 0, hit: false, predicted: true },
  ]);
  const bo = jokerStats(m, "Bora");
  assert.deepEqual({ used: bo.used, hits: bo.hits, extra: bo.extraPoints, rank: bo.rank }, { used: 2, hits: 1, extra: 1, rank: 2 });
  assert.equal(bo.list[1].predicted, false);   // tahminsiz joker: 0 puan, tutmadı
  const e = jokerStats(m, "Emre");
  assert.deepEqual({ used: e.used, hitPct: e.hitPct, extra: e.extraPoints, rank: e.rank }, { used: 0, hitPct: null, extra: 0, rank: 3 });
  assert.equal(b.table.length, 7);
  assert.ok(b.table.every((r) => !("list" in r)));
  // ek puan = puan tablosunun jokerPoints'i
  for (const row of seasonTable(m).rows) assert.equal(jokerStats(m, row.player).extraPoints, row.jokerPoints, row.player);
});

test("derbyRecord: derbilerde maç başı puan, tam skor, çarpanlı ve taban puan", () => {
  assert.deepEqual(FIXTURES[3][6], ["Fenerbahçe", "Beşiktaş"]);
  assert.deepEqual(FIXTURES[8][6], ["Galatasaray", "Fenerbahçe"]);
  const spec = {
    rules: 5,
    results: { 1: n9([[1, 0]]), 4: at(6, [2, 1]), 9: at(6, [2, 0]) },
    preds: { Emre: { 1: n9([[1, 0]]), 4: at(6, [2, 1]), 9: at(6, [1, 0]) } },
  };
  const d = derbyRecord(mk(spec), "Emre");
  // 4. hafta kurallardan önce: 3 · 9. hafta taraf ×2 = 2 · derbi olmayan 1. hafta maçı sayılmaz
  assert.deepEqual(d, { player: "Emre", derbies: 2, played: 2, points: 5, base: 4, exact: 1, outcome: 1, wrong: 0, avg: 2.5, baseAvg: 2 });
  const withJoker = derbyRecord(mk({ ...spec, jokers: { Emre: { 9: 6 } } }), "Emre");
  assert.equal(withJoker.points, 5);   // 3 + 1×2: derbideki (eski) joker çarpılmaz, ×4 yok
  assert.equal(withJoker.base, 4);
  assert.equal(jokerStats(mk({ ...spec, jokers: { Emre: { 9: 6 } } }), "Emre").used, 0, "derbideki joker joker karnesine girmez");
  const none = derbyRecord(mk(spec), "Bora");
  assert.deepEqual({ derbies: none.derbies, played: none.played, avg: none.avg }, { derbies: 2, played: 0, avg: null });
});

test("pairMatrix: satır oyuncusu sütun oyuncusunu kaç hafta geçti", () => {
  const { players, weeks, matrix, common } = pairMatrix(mk(REC));
  assert.deepEqual(players, PLAYERS);
  assert.equal(weeks, 2);
  const ix = (p) => PLAYERS.indexOf(p);
  // hafta puanları: 1) B9 Bo2 F3 A2 R4 E0 S1 · 2) B1 Bo0 F0 A0 R0 E3 S0
  // 15. tur: yalnız ikisinin de oynadığı haftalar. Emre 1., Samet 2. hafta oynamadı.
  assert.equal(matrix[ix("Batuhan")][ix("Emre")], 0);
  assert.equal(matrix[ix("Emre")][ix("Batuhan")], 1);
  assert.equal(matrix[ix("Batuhan")][ix("Bora")], 2);
  assert.equal(matrix[ix("Bora")][ix("Ahmet")], 0);
  assert.equal(matrix[ix("Ahmet")][ix("Bora")], 0);
  assert.equal(matrix[ix("Samet")][ix("Emre")], 0);
  assert.deepEqual([common[ix("Samet")][ix("Emre")], common[ix("Batuhan")][ix("Emre")], common[ix("Batuhan")][ix("Bora")]], [0, 1, 2]);
  for (let i = 0; i < 7; i++) assert.equal(matrix[i][i], null);
});

test("robotBaseline: ev sahibi 1-0 robotu, aynı kurallar, joker yok", () => {
  const r = robotBaseline(mk(REC));
  // 1-0: 1/0 tam 3 · 1/1 (0-2) 0 · 1/2 (1-1) 0 · 2/0 (2-1) taraf 1 · 2/1 (0-0) 0
  assert.deepEqual({ total: r.total, base: r.base, exact: r.exact, outcome: r.outcome, wrong: r.wrong, played: r.played },
    { total: 4, base: 4, exact: 1, outcome: 1, wrong: 3, played: 5 });
  assert.deepEqual({ ...r.weekly }, { 1: 3, 2: 1 });
  assert.deepEqual(r.beaten, ["Batuhan"]);            // Rıdvan 4: robota eşit, geçemedi
  assert.deepEqual(r.table[0], { player: "Batuhan", total: 10, diff: 6, beats: true });
  assert.equal(r.table.find((x) => x.player === "Rıdvan").beats, false);
  // derbi çarpanı robota da uygulanır; oyuncuların jokeri robota geçmez
  const d = robotBaseline(mk({ rules: 9, results: { 9: at(6, [1, 0]) }, jokers: { Batuhan: { 9: 6 } } }));
  assert.equal(d.total, 6);
  assert.equal(d.base, 3);
  assert.deepEqual(robotBaseline(mk()).played, 0);
});

test("accuracyTrend: son 5 haftanın kayan maç başı puanı", () => {
  const m = mk(REC);
  assert.deepEqual(accuracyTrend(m, "Batuhan"), [
    { week: 1, points: 9, base: 9, played: 3, avg: 3, baseAvg: 3 },
    { week: 2, points: 1, base: 1, played: 2, avg: 2, baseAvg: 2 },
  ]);
  assert.equal(accuracyTrend(m, "Batuhan", 1)[1].avg, 0.5);
  const e = accuracyTrend(m, "Emre");
  assert.equal(e[0].avg, null);   // 1. haftada tahmini yok
  assert.equal(e[1].avg, 1.5);
  // 6 hafta: 6. haftanın penceresi 2–6
  const res = {}, pr = {};
  for (let w = 1; w <= 6; w++) { res[w] = n9([[1, 0]]); pr[w] = n9([w === 1 ? [1, 0] : [0, 1]]); }
  const t = accuracyTrend(mk({ results: res, preds: { Bora: pr } }), "Bora");
  assert.equal(t[4].avg, 3 / 5);
  assert.equal(t[5].avg, 0);
});

test("pointsDistribution: 0/1/3 ve çarpanlı puan dağılımı", () => {
  const m = mk(REC);
  assert.deepEqual(pointsDistribution(m, "Batuhan"), {
    played: 5, missed: 0, byKind: { exact: 3, outcome: 1, wrong: 1 },
    byPoints: [{ points: 0, count: 1 }, { points: 1, count: 1 }, { points: 3, count: 3 }],
  });
  const e = pointsDistribution(m, "Emre");
  assert.deepEqual([e.played, e.missed, e.byKind.exact, e.byKind.wrong], [2, 3, 1, 1]);
  const j = mk({
    rules: 2, results: { 1: n9([[1, 0]]), 2: n9([[2, 1]]), 3: at(1, [0, 0]) },
    preds: { Batuhan: { 1: n9([[1, 0]]), 2: n9([[2, 1]]), 3: at(1, [1, 0]) } }, jokers: { Batuhan: { 2: 0 } },
  });
  assert.deepEqual(pointsDistribution(j, "Batuhan").byPoints, [{ points: 0, count: 1 }, { points: 3, count: 1 }, { points: 6, count: 1 }]);
});

test("homeAwayBias: tahmin 1/X/2 oranları (puanlanan maçlar)", () => {
  const h = homeAwayBias(mk(REC), "Bora");
  // Bora: 2-0 (1), 1-0 (1), 0-0 (X), 0-0 (X)
  assert.equal(h.matches, 4);
  assert.deepEqual(h.counts, { home: 2, draw: 2, away: 0 });
  assert.deepEqual(h.rates, { home: 0.5, draw: 0.5, away: 0 });
  assert.deepEqual(homeAwayBias(mk(), "Bora").rates, { home: null, draw: null, away: null });
});

// ---------- demo verisinde tutarlılık ----------
for (const [name, build] of [["demo", demoModel], ["demo + çarpanlar", demoWithRules]]) {
  test(`tutarlılık (${name}): ek istatistikler puan tablosuyla uyumlu`, async () => {
    const m = await build();
    const season = seasonTable(m);
    if (name !== "demo") {   // çarpanlı kopya gerçekten çarpan içersin (test boşa geçmesin)
      assert.ok(season.rows.some((r) => r.jokerPoints > 0) && season.rows.some((r) => r.derbyPoints > 0));
    }
    const months = monthlyMVP(m);
    assert.ok(months.length >= 4);
    for (const row of season.rows) {
      const p = row.player;
      // aylık puanların toplamı = sezon toplamı (demoda her maçın saati var)
      assert.equal(months.reduce((s, mo) => s + mo.table.find((r) => r.player === p).points, 0), row.total, p);
      const dist = pointsDistribution(m, p);
      assert.equal(dist.played, row.played);
      assert.equal(dist.byPoints.reduce((s, x) => s + x.points * x.count, 0), row.total);
      assert.deepEqual(dist.byKind, { exact: row.exact, outcome: row.outcome, wrong: row.wrong });
      const trend = accuracyTrend(m, p);
      assert.deepEqual(trend.map((x) => x.week), resolvedWeeks(m));
      for (const x of trend) assert.equal(x.points, row.weekly[x.week]);
      assert.equal(jokerStats(m, p).extraPoints, row.jokerPoints, p);
      const d = derbyRecord(m, p);
      assert.ok(d.derbies >= 4 && d.played <= d.derbies);
    }
    const { matrix, common } = pairMatrix(m);
    for (let a = 0; a < 7; a++) {
      for (let b = a + 1; b < 7; b++) {
        const ra = season.rows.find((r) => r.player === PLAYERS[a]).weekly, rb = season.rows.find((r) => r.player === PLAYERS[b]).weekly;
        const both = season.weeks.filter((w) => playedWeek(m, PLAYERS[a], w) && playedWeek(m, PLAYERS[b], w));
        assert.equal(common[a][b], both.length);
        assert.equal(matrix[a][b], both.filter((w) => ra[w] > rb[w]).length);
        assert.equal(matrix[b][a], both.filter((w) => rb[w] > ra[w]).length);
      }
    }
    const robot = robotBaseline(m);
    assert.ok(robot.played > 100);
    for (const r of robot.table) assert.equal(r.total, season.rows.find((x) => x.player === r.player).total);
    assert.deepEqual(robot.beaten.sort(), season.rows.filter((x) => x.total > robot.total).map((x) => x.player).sort());
  });
}

test("tutarlılık (demo + çarpanlar, jokersiz): derbi ek puanı = puan tablosunun derbyPoints'i", async () => {
  const m = await demoWithRules();
  m.jokers = dict();
  for (const row of seasonTable(m).rows) {
    const d = derbyRecord(m, row.player);
    assert.equal(d.points - d.base, row.derbyPoints, row.player);
  }
  const plain = await demoModel();
  if ((plain.settings?.rulesFromWeek ?? 99) >= 99) {
    for (const p of PLAYERS) { const d = derbyRecord(plain, p); assert.equal(d.points, d.base); }
  }
});
