// İstatistik motoru (4. tur, A): elle hesaplanmış küçük modeller + demo verisinde tutarlılık.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  seasonRace, records, playerProfile, weekSummary, crowd, snapshotOf, sinceLastVisit, playerStats,
} from "../../js/stats.js";
import { seasonTable, weekTable, resolvedWeeks, pointsFor } from "../../js/scoring.js";
import { isLocked } from "../../js/lock.js";
import { FIXTURES, PLAYERS, MATCHES_PER_WEEK } from "../../js/data.js";
import { mk, demoModel, demoWithRules, NOW } from "./stats-helpers.js";

const n9 = (list) => [...list, ...Array(9 - list.length).fill(null)];
const pick = (race, p) => race.series.find((s) => s.player === p);

// ---------- elle hesaplanmış "rekor" modeli ----------
// 1. hafta sonuçları: 0) 1-0  1) 0-2  2) 1-1   · 2. hafta: 0) 2-1  1) 0-0   (hiçbiri derbi değil)
const REC = {
  results: { 1: n9([[1, 0], [0, 2], [1, 1]]), 2: n9([[2, 1], [0, 0]]) },
  preds: {
    Batuhan: { 1: n9([[1, 0], [0, 2], [1, 1]]), 2: n9([[0, 1], [1, 1]]) },   // 3+3+3=9 · 0+1=1
    Bora: { 1: n9([[2, 0], [1, 0], [0, 0]]), 2: n9([[0, 0]]) },              // 1+0+1=2 · 0
    Furkan: { 1: n9([[1, 0], [2, 0], [2, 1]]), 2: n9([[1, 2]]) },            // 3+0+0=3 · 0
    Ahmet: { 1: n9([[3, 1], [1, 1], [2, 2]]), 2: n9([[0, 2]]) },             // 1+0+1=2 · 0
    "Rıdvan": { 1: n9([[1, 0], [0, 1], [0, 1]]), 2: n9([[1, 1]]) },          // 3+1+0=4 · 0
    Emre: { 2: n9([[0, 3], [0, 0]]) },                                       // —     · 0+3=3
    Samet: { 1: n9([[2, 1], [1, 0], [3, 0]]) },                              // 1+0+0=1 · —
  },
};

test("seasonRace: haftalık, kümülatif ve sıra (eşitlikte aynı sıra; tiebreak puan, tam, taraf, isim)", () => {
  const m = mk({
    results: { 1: n9([[1, 0], [2, 2]]), 2: n9([[0, 1]]) },
    preds: {
      Batuhan: { 1: n9([[1, 0], [1, 1]]), 2: n9([[0, 1]]) },   // 3+1 · 3
      Bora: { 1: n9([[2, 0], [2, 2]]), 2: n9([[1, 1]]) },      // 1+3 · 0
      Furkan: { 1: n9([[1, 0], [0, 1]]), 2: n9([[0, 2]]) },    // 3+0 · 1
      Emre: { 3: n9([[1, 1]]) },                               // 3. hafta sonuçsuz: yarışta yok
    },
  });
  const race = seasonRace(m);
  assert.deepEqual(race.weeks, [1, 2]);
  assert.deepEqual(race.series.map((s) => s.player), PLAYERS);
  assert.deepEqual(race.series.map((s) => s.id), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(pick(race, "Batuhan").weekly, [4, 3]);
  assert.deepEqual(pick(race, "Batuhan").cumulative, [4, 7]);
  assert.deepEqual(pick(race, "Bora").cumulative, [4, 4]);
  assert.deepEqual(pick(race, "Furkan").cumulative, [3, 4]);
  assert.deepEqual(pick(race, "Batuhan").rank, [1, 1]);
  assert.deepEqual(pick(race, "Bora").rank, [1, 2]);     // 1. hafta Batuhan ile tam eşit
  assert.deepEqual(pick(race, "Furkan").rank, [3, 2]);   // 2. hafta Bora ile tam eşit (4 puan, 1 tam, 1 taraf)
  assert.deepEqual(pick(race, "Samet").rank, [4, 4]);
  assert.deepEqual(pick(race, "Batuhan").exact, [1, 1]);
  assert.deepEqual(pick(race, "Furkan").played, [2, 1]);

  // çarpanlar: kurallar 2. haftadan, Furkan'ın jokeri 2. hafta 0. maçta → 1×2 = 2 puan, Bora'yı geçer
  const j = mk({ ...{ results: { 1: n9([[1, 0], [2, 2]]), 2: n9([[0, 1]]) } }, preds: {
    Batuhan: { 1: n9([[1, 0], [1, 1]]), 2: n9([[0, 1]]) },
    Bora: { 1: n9([[2, 0], [2, 2]]), 2: n9([[1, 1]]) },
    Furkan: { 1: n9([[1, 0], [0, 1]]), 2: n9([[0, 2]]) },
  }, rules: 2, jokers: { Furkan: { 2: 0 } } });
  const r2 = seasonRace(j);
  assert.deepEqual(pick(r2, "Furkan").weekly, [3, 2]);
  assert.deepEqual(pick(r2, "Furkan").rank, [3, 2]);
  assert.deepEqual(pick(r2, "Bora").rank, [1, 3]);
});

test("records: elle hesaplanmış rekorlar", () => {
  const r = records(mk(REC));
  assert.deepEqual(r.highestWeek, { points: 9, entries: [{ player: "Batuhan", week: 1 }] });
  assert.deepEqual(r.mostExactWeek, { exact: 3, entries: [{ player: "Batuhan", week: 1 }] });
  assert.deepEqual(r.longestStreak, { length: 3, entries: [{ player: "Batuhan", from: { week: 1, idx: 0 }, to: { week: 1, idx: 2 } }] });
  assert.equal(r.worstWeek, null);   // kimse bir haftada 5 puanlanan tahmine ulaşmadı
  assert.deepEqual(r.everyoneKnew.map((x) => [x.week, x.idx, x.predictors, x.known, x.exact]), [[1, 0, 6, 6, 3]]);
  assert.deepEqual(r.nobodyKnew.map((x) => [x.week, x.idx, x.predictors, x.known]), [[2, 0, 6, 0]]);
  assert.equal(r.mostExactMatch.count, 3);
  assert.deepEqual(r.mostExactMatch.matches.map((x) => [x.week, x.idx, x.home, x.away]), [[1, 0, ...FIXTURES[0][0]]]);
  // sıra geçmişi: 1. hafta B1 R2 F3 Bo4 A4 S6 E7 · 2. hafta B1 R2 F3 E3 Bo5 A5 S7
  assert.deepEqual(r.longestLead, { weeks: 2, entries: [{ player: "Batuhan", fromWeek: 1, toWeek: 2 }] });
  assert.deepEqual(r.biggestClimb, { places: 4, entries: [{ player: "Emre", fromWeek: 1, toWeek: 2, fromRank: 7, toRank: 3 }] });
});

test("records: en kötü hafta yalnız o haftada ≥5 puanlanan tahmini olanlar arasında; eşitler birlikte", () => {
  const all = Array(9).fill([1, 0]);
  const m = mk({
    results: { 1: all },
    preds: {
      Batuhan: { 1: all },                                  // 27
      Bora: { 1: Array(9).fill([0, 1]) },                   // 0, 9 tahmin
      Ahmet: { 1: n9(Array(5).fill([0, 1])) },              // 0, 5 tahmin
      Furkan: { 1: n9(Array(4).fill([0, 1])) },             // 0 ama 4 tahmin: sayılmaz
      Emre: { 1: n9(Array(6).fill([2, 0])) },               // 6
    },
  });
  const r = records(m);
  assert.equal(r.worstWeek.points, 0);
  assert.deepEqual(r.worstWeek.entries.map((e) => e.player).sort(), ["Ahmet", "Bora"]);
  assert.deepEqual(r.highestWeek, { points: 27, entries: [{ player: "Batuhan", week: 1 }] });
  assert.equal(r.longestStreak.length, 9);
  assert.equal(r.longestLead.weeks, 1);
  assert.equal(r.biggestClimb, null);   // tek hafta: yükseliş yok
});

test("records: boş modelde çökmez, hepsi boş", () => {
  const r = records(mk());
  assert.equal(r.highestWeek, null);
  assert.equal(r.longestStreak, null);
  assert.equal(r.mostExactMatch, null);
  assert.equal(r.longestLead, null);
  assert.deepEqual(r.everyoneKnew, []);
  assert.deepEqual(seasonRace(mk()), { weeks: [], series: PLAYERS.map((p, k) => ({ player: p, id: k + 1, weekly: [], cumulative: [], rank: [], exact: [], played: [], joined: [] })) });
});

// ---------- oyuncu profili ----------
// Fenerbahçe maçları: 1/4 Gençlerbirliği–FB, 2/3 FB–Konyaspor, 3/6 Samsunspor–FB, 4/6 FB–Beşiktaş (derbi)
const at = (i, e) => { const a = Array(9).fill(null); a[i] = e; return a; };
const EMRE = {
  results: { 1: (() => { const a = at(4, [0, 2]); a[0] = [2, 0]; return a; })(), 2: at(3, [1, 1]), 3: at(6, [1, 0]) },
  preds: { Emre: { 1: (() => { const a = at(4, [0, 3]); a[0] = [2, 0]; return a; })(), 2: at(3, [2, 0]), 3: at(6, [1, 2]) } },
};

test("playerProfile: taraftar gözlüğü, iyimserlik, 1/X/2 eğilimi, takım haritası, en sık skorlar", () => {
  assert.deepEqual(FIXTURES[0][4], ["Gençlerbirliği", "Fenerbahçe"]);
  assert.deepEqual(FIXTURES[1][3], ["Fenerbahçe", "Konyaspor"]);
  assert.deepEqual(FIXTURES[2][6], ["Samsunspor", "Fenerbahçe"]);
  const p = playerProfile(mk(EMRE), "Emre", NOW);
  // özet playerStats ile aynı
  const st = playerStats(mk(EMRE), "Emre", NOW);
  assert.equal(p.total, st.total);
  assert.equal(p.total, 4);   // 3 (GS–Çorum tam) + 1 + 0 + 0
  assert.deepEqual(p.fanLens, {
    team: "Fenerbahçe", teamMatches: 3, teamAvg: 1 / 3, overallMatches: 4, overallAvg: 1,
    winPredRate: 1, winActualRate: 1 / 3,
  });
  assert.deepEqual(p.optimism, { matches: 4, predGoals: 2.5, actualGoals: 1.75 });
  assert.deepEqual(p.outcomeMix.pred.counts, { home: 2, draw: 0, away: 2 });
  assert.deepEqual(p.outcomeMix.actual.counts, { home: 2, draw: 1, away: 1 });
  assert.deepEqual(p.outcomeMix.actual.rates, { home: 0.5, draw: 0.25, away: 0.25 });
  assert.equal(p.teamGrid.length, 18);
  const fb = p.teamGrid.find((t) => t.team === "Fenerbahçe");
  assert.deepEqual({ m: fb.matches, p: fb.points, avg: fb.avg }, { m: 3, p: 1, avg: 1 / 3 });
  const gs = p.teamGrid.find((t) => t.team === "Galatasaray");
  assert.equal(gs.matches, 1);
  assert.equal(gs.avg, null);   // 2 maçtan az
  assert.equal(p.teamGrid.find((t) => t.team === "Trabzonspor").matches, 0);
  assert.deepEqual(p.favoriteScores, { total: 4, top: [{ score: "2-0", count: 2 }, { score: "0-3", count: 1 }, { score: "1-2", count: 1 }] });
  // Trabzonsporlu (tr) için taraftar gözlüğü yok
  assert.equal(playerProfile(mk(EMRE), "Rıdvan", NOW).fanLens, null);
});

test("playerProfile: derbi maçı çarpanla takım haritasına girer (kurallar 4. haftadan)", () => {
  assert.deepEqual(FIXTURES[3][6], ["Fenerbahçe", "Beşiktaş"]);
  const m = mk({
    results: { ...EMRE.results, 4: at(6, [2, 1]) },
    preds: { Emre: { ...EMRE.preds.Emre, 4: at(6, [2, 1]) } },
    rules: 4,
  });
  const p = playerProfile(m, "Emre", NOW);
  const fb = p.teamGrid.find((t) => t.team === "Fenerbahçe");
  assert.deepEqual({ m: fb.matches, p: fb.points, b: fb.base }, { m: 4, p: 7, b: 4 });   // 1+0+0+3×2
  assert.equal(p.fanLens.teamAvg, 7 / 4);
  assert.equal(p.total, 10);
});

// ---------- hafta özeti ----------
test("weekSummary: tablo, birinci, haftanın tahmini, sürpriz, herkes bildi", () => {
  const m = mk(REC);
  const s = weekSummary(m, 1);
  assert.equal(s.resolved, 3);
  assert.equal(s.total, 9);
  assert.equal(s.final, false);
  assert.deepEqual(s.winners, ["Batuhan"]);
  assert.deepEqual(s.table.map((r) => [r.player, r.points, r.rank]),
    weekTable(m, 1).rows.map((r) => [r.player, r.points, r.rank]));
  assert.ok(!("entered" in s.table[0]), "girilen tahmin sayısı özetle dışarı verilmez");
  // tam skorlu maçlar: 0 (3 kişi), 1 (1 kişi, 2 taraf), 2 (1 kişi, 3 taraf) → en değerli: 1
  assert.deepEqual([s.bestPick.idx, s.bestPick.exact, s.bestPick.players], [1, 1, ["Batuhan"]]);
  assert.deepEqual([s.surprise.idx, s.surprise.known, s.surprise.players], [1, 2, ["Batuhan", "Rıdvan"]]);
  assert.deepEqual(s.allKnew.map((x) => x.idx), [0]);
  const s2 = weekSummary(m, 2);
  assert.deepEqual(s2.winners, ["Emre"]);
  assert.equal(s2.bestPick.idx, 1);
  assert.equal(s2.surprise.idx, 0);   // 6 kişiden kimse bilemedi
  assert.equal(weekSummary(m, 3), null);
  // birincilikte eşitlik: ikisi de birinci; herkes 0 ise birinci yok
  const tie = mk({ results: { 1: n9([[1, 0]]) }, preds: { Bora: { 1: n9([[2, 0]]) }, Samet: { 1: n9([[3, 1]]) }, Emre: { 1: n9([[0, 0]]) } } });
  assert.deepEqual(weekSummary(tie, 1).winners, ["Bora", "Samet"]);
  // puan eşit, tam skor farklı: ikisi de birinci (seasonTable.weeksWon kuralı), sıra yine ayrı
  const tie2 = mk({ results: { 1: n9([[1, 0], [2, 1], [0, 0]]) }, preds: {
    Bora: { 1: n9([[1, 0], [0, 1], [1, 2]]) },     // 3 (tam)
    Samet: { 1: n9([[2, 0], [3, 1], [1, 1]]) },    // 1+1+1
  } });
  const s3 = weekSummary(tie2, 1);
  assert.deepEqual(s3.winners, ["Bora", "Samet"]);
  assert.deepEqual(s3.table.slice(0, 2).map((r) => [r.player, r.rank]), [["Bora", 1], ["Samet", 2]]);
  const zero = mk({ results: { 1: n9([[1, 0]]) }, preds: { Emre: { 1: n9([[0, 0]]) } } });
  assert.deepEqual(weekSummary(zero, 1).winners, []);
  assert.equal(weekSummary(zero, 1).bestPick, null);
});

// ---------- grup (crowd) ----------
test("crowd: tahmin dağılımı, en popüler skor, çoğunluk bildi mi", () => {
  const m = mk(REC);
  const c = crowd(m, 1, 0, true);
  assert.equal(c.predictors, 6);
  assert.deepEqual(c.counts, { home: 6, draw: 0, away: 0 });
  assert.deepEqual(c.pct, { home: 100, draw: 0, away: 0 });
  assert.deepEqual(c.topScore, { score: "1-0", count: 3, tied: false });
  assert.deepEqual(c.result, { actual: { home: 1, away: 0 }, correct: 6, exactCount: 3, majorityKnew: true });
  const c1 = crowd(m, 1, 1, true);
  // tahminler: 0-2, 1-0, 2-0, 1-1, 0-1, 1-0 → ev 3, beraberlik 1, deplasman 2 → %50 / %17 / %33
  assert.deepEqual(c1.counts, { home: 3, draw: 1, away: 2 });
  assert.deepEqual(c1.pct, { home: 50, draw: 17, away: 33 });
  assert.deepEqual(c1.topScore, { score: "1-0", count: 2, tied: false });
  assert.equal(c1.result.correct, 2);
  assert.equal(c1.result.majorityKnew, false);
  // eşit popüler skor
  const t = mk({ preds: { Bora: { 5: n9([[1, 0]]) }, Emre: { 5: n9([[2, 2]]) } } });
  const ct = crowd(t, 5, 0, true);
  assert.equal(ct.topScore.tied, true);
  assert.equal(ct.result, null);   // sonuç yok
  // tahmin yok
  const e = crowd(mk(), 5, 0, true);
  assert.equal(e.predictors, 0);
  assert.equal(e.pct, null);
  assert.equal(e.topScore, null);
});

test("crowd: kilitsiz maçta null — gizli tahmin sızmaz", () => {
  const m = mk(REC);
  for (const flag of [false, undefined, null, 1, "true", {}]) assert.equal(crowd(m, 1, 0, flag), null);
});

test("crowd: demo verisinde kilitsiz maçların hepsi null, kilitliler dolu", async () => {
  const m = await demoModel();
  let open = 0, locked = 0;
  for (const w of [15, 16]) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const lk = isLocked(m, w, i, NOW);
      const c = crowd(m, w, i, lk);
      if (lk) { locked++; assert.ok(c && c.week === w); } else { open++; assert.equal(c, null); }
    }
  }
  assert.ok(open > 0 && locked > 0, `açık ${open}, kilitli ${locked}`);
});

// ---------- son ziyaretten beri ----------
test("snapshotOf / sinceLastVisit: puan farkı, sıra farkı, yeni sonuçlar, yeni tam skorlar", () => {
  const before = mk({ ...REC, results: { 1: REC.results[1] } });
  const after = mk(REC);
  const snap = JSON.parse(JSON.stringify(snapshotOf(before, "Emre")));   // localStorage gidiş-dönüşü
  assert.ok(JSON.stringify(snap).length < 200);
  assert.deepEqual({ t: snap.t, r: snap.r }, { t: 0, r: 7 });
  const d = sinceLastVisit(after, "Emre", snap);
  assert.deepEqual(d, {
    pointsDiff: 3, rankDiff: 4, newResults: [{ week: 2, idx: 0 }, { week: 2, idx: 1 }],
    newExacts: [{ week: 2, idx: 1, points: 3 }], total: 3, rank: 3, meaningful: true,
  });
  const same = sinceLastVisit(after, "Emre", snapshotOf(after, "Emre"));
  assert.equal(same.meaningful, false);
  assert.deepEqual(same.newResults, []);
});

test("sinceLastVisit: bozuk/düşmanca özet null döner, çökmez", () => {
  const m = mk(REC);
  const good = snapshotOf(m, "Emre");
  const bad = [
    null, undefined, "x", 5, [], {}, { ...good, v: 2 }, { ...good, p: "Bora" }, { ...good, t: "3" },
    { ...good, m: good.m.slice(1) }, { ...good, m: good.m.map(() => -1) }, { ...good, m: good.m.map(() => 1024) },
    JSON.parse('{"__proto__": {"v": 1}}'), { ...good, m: good.m.map(() => "1") },
  ];
  for (const s of bad) assert.equal(sinceLastVisit(m, "Emre", s), null);
});

// ---------- demo verisinde tutarlılık ----------
for (const [name, build] of [["demo", demoModel], ["demo + çarpanlar", demoWithRules]]) {
  test(`tutarlılık (${name}): seasonRace son değerleri = seasonTable`, async () => {
    const m = await build();
    const race = seasonRace(m);
    const season = seasonTable(m);
    assert.deepEqual(race.weeks, season.weeks);
    assert.ok(race.weeks.length >= 14);
    for (const row of season.rows) {
      const s = pick(race, row.player);
      assert.equal(s.cumulative.at(-1), row.total, row.player);
      assert.equal(s.rank.at(-1), row.rank, row.player);
      assert.equal(s.exact.reduce((a, b) => a + b, 0), row.exact);
      assert.equal(s.played.reduce((a, b) => a + b, 0), row.played);
      race.weeks.forEach((w, k) => assert.equal(s.weekly[k], row.weekly[w]));
    }
    // her hafta sıralar 1..7 aralığında, en az bir 1. var
    race.weeks.forEach((_, k) => {
      const ranks = race.series.map((s) => s.rank[k]);
      assert.ok(ranks.includes(1) && ranks.every((r) => r >= 1 && r <= 7));
    });
  });

  test(`tutarlılık (${name}): rekorlar ve hafta özetleri puan tablosuyla uyumlu`, async () => {
    const m = await build();
    const season = seasonTable(m);
    const r = records(m);
    const maxWeek = Math.max(...season.rows.flatMap((x) => Object.values(x.weekly)));
    assert.equal(r.highestWeek.points, maxWeek);
    for (const e of r.highestWeek.entries) assert.equal(season.rows.find((x) => x.player === e.player).weekly[e.week], maxWeek);
    const streaks = PLAYERS.map((p) => playerStats(m, p, NOW).streak);
    assert.equal(r.longestStreak.length, Math.max(...streaks));
    for (const x of [...r.everyoneKnew, ...r.nobodyKnew]) assert.ok(x.predictors >= 3);   // 15. tur: eşik 5 → 3 (4 kişilik haftalarda kart donuyordu)
    // hafta birincilikleri: özetlerdeki birinciler = seasonTable.weeksWon
    const won = Object.fromEntries(PLAYERS.map((p) => [p, 0]));
    for (const w of resolvedWeeks(m)) {
      const s = weekSummary(m, w);
      for (const p of s.winners) won[p]++;
      assert.deepEqual(s.table.map((x) => x.points), weekTable(m, w).rows.map((x) => x.points));
      if (s.bestPick) for (const p of s.bestPick.players) assert.equal(pointsFor(m, p, w, s.bestPick.idx).kind, "exact");
    }
    for (const row of season.rows) assert.equal(won[row.player], row.weeksWon, row.player);
  });

  test(`tutarlılık (${name}): oyuncu profili`, async () => {
    const m = await build();
    for (const p of PLAYERS) {
      const pr = playerProfile(m, p, NOW);
      const row = seasonTable(m).rows.find((x) => x.player === p);
      assert.equal(pr.total, row.total);
      // her puanlanan maç iki takımın hücresine girer
      assert.equal(pr.teamGrid.reduce((s, t) => s + t.matches, 0), 2 * row.played);
      assert.equal(pr.teamGrid.reduce((s, t) => s + t.points, 0), 2 * row.total);
      assert.equal(pr.optimism.matches, row.played);
      const pm = pr.outcomeMix.pred.counts;
      assert.equal(pm.home + pm.draw + pm.away, row.played);
      assert.ok(pr.favoriteScores.top.length === 3);
      if (p === "Rıdvan") assert.equal(pr.fanLens, null);
      else assert.ok(pr.fanLens.teamMatches > 0 && pr.fanLens.overallMatches === row.played);
    }
  });
}

test("tutarlılık (demo): son ziyaretten beri — yeni sonuç girilince görünür", async () => {
  const m = await demoModel();
  const snap = snapshotOf(m, "Furkan");
  assert.equal(sinceLastVisit(m, "Furkan", snap).meaningful, false);
  // 15. haftada Furkan'ın tahmini olan, sonucu girilmemiş bir maça onun tahminiyle aynı sonuç
  const i = [...Array(9).keys()].find((k) => m.predictions.Furkan[15]?.[k] && !m.results[15]?.[k]);
  const pred = m.predictions.Furkan[15][i];
  m.results[15][i] = { home: pred.home, away: pred.away };
  const d = sinceLastVisit(m, "Furkan", snap);
  assert.deepEqual(d.newResults, [{ week: 15, idx: i }]);
  assert.deepEqual(d.newExacts.map((x) => [x.week, x.idx]), [[15, i]]);
  assert.ok(d.pointsDiff >= 3 && d.meaningful);
});
