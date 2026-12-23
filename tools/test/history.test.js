// 9. tur motoru (SPEC9 B, C, D): hafta matrisi, sezon ısı tablosu, puan tablosu ek alanları, çok yönlü karşılaştırma.
// Gizlilik: kapanmamış hafta hiçbir yeni fonksiyondan dönmez (lock.js weekVisible).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../../js/stats.js";
import { seasonTable, seasonTableFor, weekTable, headToHead, pointsFor, resolvedWeeks, isComplete } from "../../js/scoring.js";
import { isWeekClosed } from "../../js/lock.js";
import { PLAYERS, MATCHES_PER_WEEK } from "../../js/data.js";
import { dict } from "../../js/util.js";
import { mk, demoModel, demoWithRules, NOW } from "./stats-helpers.js";

const at = (pairs) => { const a = Array(9).fill(null); for (const [i, e] of pairs) a[i] = e; return a; };

// 8. hafta (kurallar kapalı): 0 TS–BJK derbi. 9. hafta (kurallar açık): 6 GS–FB derbi. 10. hafta açık (kapanmadı).
// 10. tur: derbiye joker konmaz — Batuhan'ın jokeri 9. haftanın derbi olmayan 0. maçında (önceden 6 GS–FB'deydi, ×4).
// NOW = 2026-12-12 09:00Z; 1–7. haftaların saati/son saati yok → kapanmadı. Kapanmış: 8, 9.
function base() {
  return mk({
    rules: 9,
    kickoffs: { "8:0": "2026-11-01T17:00:00Z", "9:0": "2026-11-08T17:00:00Z", "10:0": "2026-12-20T17:00:00Z" },
    results: {
      8: at([[0, [1, 1]]]),
      9: at([[0, [1, 0]], [1, [2, 2]], [2, [0, 3]], [3, [3, 3]], [6, [2, 1]]]),
    },
    preds: {
      Batuhan: { 8: at([[0, [2, 0]]]), 9: at([[0, [1, 0]], [1, [1, 1]], [2, [1, 0]], [3, [1, 0]], [6, [2, 1]]]) },
      Bora: { 8: at([[0, [1, 1]]]), 9: at([[0, [2, 0]], [1, [2, 2]], [2, [0, 1]], [3, [0, 2]], [6, [1, 2]]]) },
      Furkan: { 9: at([[0, [0, 1]], [1, [0, 0]], [2, [1, 1]], [3, [2, 1]], [6, [0, 0]]]) },
    },
    jokers: { Batuhan: { 9: 0 }, Bora: { 9: 1 } },
  });
}

/** Kapanmamış 10. haftaya tahmin, joker ve (yapay) sonuç ekler: hiçbir yeni çıktı değişmemeli. */
function leakOpenWeek(m) {
  m.results[10] = dict();
  for (let i = 0; i < 9; i++) m.results[10][i] = { home: 1, away: 0 };
  for (const p of ["Batuhan", "Bora", "Ahmet"]) {
    (m.predictions[p] ??= dict())[10] = dict();
    for (let i = 0; i < 9; i++) m.predictions[p][10][i] = { home: 1, away: 0 };
    (m.jokers[p] ??= dict())[10] = 0;
  }
  return m;
}

test("closedWeeks / closedModel: yalnız kapanmış haftalar; kapanmamış haftanın tahmini, jokeri, sonucu kopyada yok", () => {
  const m = leakOpenWeek(base());
  assert.deepEqual(S.closedWeeks(m, NOW), [8, 9]);
  const vm = S.closedModel(m, NOW);
  assert.equal(vm.results[10], undefined);
  assert.equal(vm.predictions.Ahmet[10], undefined);
  assert.equal(vm.jokers.Bora[10], undefined);
  assert.deepEqual(vm.predictions.Batuhan[9][6], { home: 2, away: 1 });
  assert.ok(m.results[10], "asıl model değişmez");
});

test("weekMatrix: hücre (tahmin, şekil, puan, joker ×2), derbi satırı (×2, jokersiz), alt satır toplam/sıra, özet, hafta gezinmesi", () => {
  const m = base();
  const x = S.weekMatrix(m, 9, NOW);
  assert.equal(x.week, 9);
  assert.equal(x.resolved, 5);
  assert.equal(x.final, false);
  assert.deepEqual(x.players, [...PLAYERS]);
  assert.equal(x.rows.length, MATCHES_PER_WEEK);
  assert.deepEqual(x.nav, { prev: 8, next: null });

  const derby = x.rows[6];
  assert.equal(derby.label, "GS–FB");
  assert.equal(derby.derby, true);
  assert.equal(derby.derbyActive, true);
  assert.deepEqual(derby.actual, { home: 2, away: 1 });
  const bat = derby.cells[PLAYERS.indexOf("Batuhan")];
  assert.deepEqual(bat, { player: "Batuhan", pred: { home: 2, away: 1 }, text: "2-1", kind: "exact", mark: "★", points: 6, byAdmin: false, joker: false, mult: 2 });
  assert.deepEqual(x.rows[0].cells[PLAYERS.indexOf("Batuhan")],
    { player: "Batuhan", pred: { home: 1, away: 0 }, text: "1-0", kind: "exact", mark: "★", points: 6, byAdmin: false, joker: true, mult: 2 });
  assert.ok(x.rows.every((r) => r.cells.every((c) => c.mult <= 2)), "×4 yok");
  const ahmet = x.rows[0].cells[PLAYERS.indexOf("Ahmet")];
  assert.deepEqual(ahmet, { player: "Ahmet", pred: null, text: "—", kind: "none", mark: "—", points: 0, byAdmin: false, joker: false, mult: 1 });
  const bora1 = x.rows[1].cells[PLAYERS.indexOf("Bora")];
  assert.equal(bora1.mark, "★"); assert.equal(bora1.points, 6); assert.equal(bora1.joker, true); assert.equal(bora1.mult, 2);
  assert.equal(x.rows[2].cells[PLAYERS.indexOf("Bora")].mark, "✓");
  assert.equal(x.rows[2].cells[PLAYERS.indexOf("Batuhan")].mark, "✕");
  // sonuçsuz maç: şekil yok, puan null
  const open = x.rows[4].cells[0];
  assert.equal(open.kind, null); assert.equal(open.mark, ""); assert.equal(open.points, null);
  assert.deepEqual([x.rows[1].predictors, x.rows[1].known, x.rows[1].exact], [3, 3, 1]);

  const tot = Object.fromEntries(x.totals.map((r) => [r.player, r]));
  assert.deepEqual(x.totals.map((r) => r.player), [...PLAYERS]);
  assert.deepEqual([tot.Batuhan.points, tot.Batuhan.rank, tot.Batuhan.joker, tot.Batuhan.missed], [13, 1, 0, 0]);
  assert.deepEqual([tot.Bora.points, tot.Bora.rank, tot.Bora.joker], [8, 2, 1]);
  assert.deepEqual([tot.Furkan.points, tot.Furkan.rank], [1, 3]);
  assert.deepEqual([tot.Ahmet.points, tot.Ahmet.rank, tot.Ahmet.missed, tot.Ahmet.joker], [0, 4, 5, null]);
  // alt satır = weekTable (puan tek kaynaktan)
  for (const r of weekTable(m, 9).rows) assert.deepEqual([tot[r.player].points, tot[r.player].rank], [r.points, r.rank]);
  // hücre toplamı = alt satır
  PLAYERS.forEach((p, k) => assert.equal(x.rows.reduce((s, row) => s + (row.cells[k].points ?? 0), 0), tot[p].points));

  assert.deepEqual(x.summary.winners, ["Batuhan"]);
  assert.equal(x.summary.winnerPoints, 13);
  assert.deepEqual(x.summary.mostKnown, { idx: 1, label: x.rows[1].label, known: 3, exact: 1, predictors: 3 });
  assert.deepEqual(x.summary.nobodyKnew.map((r) => r.idx), [3]);

  // kurallar kapalı haftada derbi işaretli ama çarpan yok
  const w8 = S.weekMatrix(m, 8, NOW);
  assert.equal(w8.rows[0].derby, true);
  assert.equal(w8.rows[0].derbyActive, false);
  assert.equal(w8.rows[0].cells[PLAYERS.indexOf("Bora")].points, 3);
  assert.deepEqual(w8.nav, { prev: null, next: 9 });

  // savunma: eski kayıtta derbide kalan joker — hücre jokersiz ×2, alt satırda joker yok, puan weekTable ile aynı
  const old = base();
  old.jokers.Batuhan[9] = 6;
  const y = S.weekMatrix(old, 9, NOW);
  const k = PLAYERS.indexOf("Batuhan");
  assert.deepEqual([y.rows[6].cells[k].points, y.rows[6].cells[k].joker, y.rows[6].cells[k].mult], [6, false, 2]);
  assert.equal(y.rows[0].cells[k].joker, false);
  assert.deepEqual([y.totals[k].points, y.totals[k].joker], [10, null]);
  assert.equal(weekTable(old, 9).rows.find((r) => r.player === "Batuhan").points, 10);
});

test("weekMatrix / matchPicks gizlilik: kapanmamış ya da geçersiz hafta null; maç kartı çipinde izleyen önde", () => {
  const m = leakOpenWeek(base());
  assert.equal(isWeekClosed(m, 10, NOW), false);
  assert.equal(S.weekMatrix(m, 10, NOW), null);
  assert.equal(S.weekMatrix(m, 3, NOW), null, "saati olmayan hafta kapanmış sayılmaz");
  assert.equal(S.weekMatrix(m, 0, NOW), null);
  assert.equal(S.weekMatrix(m, 35, NOW), null);
  assert.equal(S.matchPicks(m, 10, 0, NOW, "Bora"), null);
  assert.equal(S.matchPicks(m, 9, 9, NOW, "Bora"), null);
  // kapanış anından bir an önce: null; kapanınca açılır
  const close = Date.parse("2026-11-08T16:00:00Z");
  assert.equal(S.weekMatrix(m, 9, close - 1), null);
  assert.ok(S.weekMatrix(m, 9, close));

  const chips = S.matchPicks(m, 9, 6, NOW, "Furkan");
  assert.deepEqual(chips.cells.map((c) => c.player), ["Furkan", ...PLAYERS.filter((p) => p !== "Furkan")]);
  assert.deepEqual(chips.actual, { home: 2, away: 1 });
  assert.deepEqual(chips.cells[1], S.weekMatrix(m, 9, NOW).rows[6].cells[0]);
  assert.deepEqual(S.matchPicks(m, 9, 6, NOW, "Admin").cells.map((c) => c.player), [...PLAYERS]);
});

test("seasonHeat: kapanmış ve sonuçlu haftalar, en yeni üstte; birinci, grup ortalaması, min/max; açık hafta sızmaz", () => {
  const m = base();
  const h = S.seasonHeat(m, NOW);
  assert.deepEqual(h.players, [...PLAYERS]);
  assert.deepEqual(h.weeks.map((w) => w.week), [9, 8]);
  const [w9, w8] = h.weeks;
  assert.deepEqual(w9.winners, ["Batuhan"]);
  assert.equal(w9.top, 13);
  assert.equal(w9.avg, 22 / 3, "15. tur: yalnız oynayan 3 kişi (önceden 7'ye bölünüyordu)");
  assert.deepEqual(w9.cells.filter((c) => c.joined).map((c) => c.player), ["Batuhan", "Bora", "Furkan"]);
  assert.equal(w9.cells[PLAYERS.indexOf("Batuhan")].winner, true);
  assert.equal(w9.cells[PLAYERS.indexOf("Bora")].winner, false);
  assert.deepEqual(w8.winners, ["Bora"]);
  assert.deepEqual([h.min, h.max], [0, 13]);
  assert.deepEqual(S.seasonHeat(leakOpenWeek(base()), NOW), h, "kapanmamış haftanın verisi hiçbir hücreyi değiştirmez");
  assert.deepEqual(S.seasonHeat(m, Date.parse("2026-10-01T00:00:00Z")), { players: [...PLAYERS], weeks: [], min: null, max: null });
});

test("seasonHeat / weekMatrix demo verisinde weekTable ile birebir (puan tek kaynaktan)", async () => {
  const m = await demoWithRules();
  const h = S.seasonHeat(m, NOW);
  const closed = resolvedWeeks(m).filter((w) => isWeekClosed(m, w, NOW));
  assert.deepEqual(h.weeks.map((w) => w.week), [...closed].reverse());
  for (const wk of h.weeks) {
    const t = weekTable(m, wk.week);
    for (const r of t.rows) assert.equal(wk.cells[PLAYERS.indexOf(r.player)].points, r.points);
    const x = S.weekMatrix(m, wk.week, NOW);
    for (const r of t.rows) {
      const k = PLAYERS.indexOf(r.player);
      assert.equal(x.totals[k].points, r.points);
      assert.equal(x.rows.reduce((s, row) => s + (row.cells[k].points ?? 0), 0), r.points);
    }
  }
  // demo 15. hafta erken bir anda kapanmamış: matris yok, ısı tablosunda yok
  const early = Date.parse("2026-12-01T00:00:00Z");
  const open = resolvedWeeks(m).find((w) => !isWeekClosed(m, w, early));
  if (open) {
    assert.equal(S.weekMatrix(m, open, early), null);
    assert.ok(!S.seasonHeat(m, early).weeks.some((w) => w.week === open));
  }
});

test("standingsView 9. tur alanları: move (geçen haftaya göre, aynı ölçüt), missed, avgWeek, jokerExtra", async () => {
  const m = await demoWithRules();
  const t = seasonTable(m);
  const v = S.standingsView(m, t, "puan");
  for (const r of v.rows) {
    const src = t.rows.find((x) => x.player === r.player);
    assert.equal(r.move, src.rankDelta, "puan ölçütünde move = seasonTable.rankDelta");
    assert.equal(r.missed, S.missedMatches(m, r.player).count);
    // ort/hafta yalnız bitmiş (her maç sonuçlu ya da PST/CANC) ve oynadığı haftalar; süren hafta girmez
    const done = t.weeks.filter((w) => [...Array(MATCHES_PER_WEEK).keys()]
      .every((i) => isComplete(m.results?.[w]?.[i]) || ["PST", "CANC"].includes(m.fixtures?.[w]?.[i]?.status)))
      .filter((w) => S.playedWeek(m, r.player, w));
    assert.equal(r.avgWeek, done.length ? done.reduce((n, w) => n + (src.weekly[w] ?? 0), 0) / done.length : null);
    assert.equal(r.jokerExtra, S.jokerStats(m, r.player).extraPoints);
  }
  // başka ölçütte move: aynı ölçütle bir önceki haftaya kadarki sıra
  const prev = S.standingsView(m, seasonTableFor(m, t.weeks.slice(0, -1)), "tam");
  for (const r of S.standingsView(m, t, "tam").rows) assert.equal(r.move, prev.rows.find((x) => x.player === r.player).rank - r.rank);

  // 2. Yarı biçimli tablo (jokerPoints yok): joker katkısı ve kaçırılan maç yalnız tablonun haftalarından
  const half = S.secondHalfTable(m, 12);
  const hv = S.standingsView(m, half, "puan");
  for (const r of hv.rows) {
    const joker = half.weeks.reduce((s, w) => s + weekTable(m, w).rows.find((x) => x.player === r.player).jokerPoints, 0);
    assert.equal(r.jokerExtra, joker);
    const miss = S.missedMatches(m, r.player).weeks;
    assert.equal(r.missed, half.weeks.reduce((s, w) => s + (miss[w] || 0), 0));
  }
});

test("standingsView move: elle kurulmuş iki hafta; ilk hafta herkes 0", () => {
  const m = mk({
    results: { 1: at([[0, [1, 0]]]), 2: at([[0, [2, 0]], [1, [0, 0]]]) },
    preds: {
      Batuhan: { 1: at([[0, [1, 0]]]), 2: at([[0, [0, 1]]]) },     // 3, 0  → 1. sonra 3 puanla 2.
      Bora: { 1: at([[0, [2, 0]]]), 2: at([[0, [2, 0]], [1, [0, 0]]]) },  // 1, 6 → 2. sonra 7 puanla 1.
    },
  });
  const t = seasonTable(m);
  const v = S.standingsView(m, t, "puan");
  const row = (p) => v.rows.find((r) => r.player === p);
  assert.deepEqual([row("Bora").rank, row("Bora").move], [1, 1]);
  assert.deepEqual([row("Batuhan").rank, row("Batuhan").move], [2, -1]);
  assert.equal(row("Bora").avgWeek, null, "iki hafta da sürüyor (1/9, 2/9 maç): ort/hafta yok");
  assert.equal(row("Samet").missed, 3);
  const one = S.standingsView(m, seasonTableFor(m, [1]), "puan");
  assert.ok(one.rows.every((r) => r.move === 0));
});

test("standingsDetail: en iyi / en kötü takım (maç başı puan, en az 3 maç) bağımsız hesapla aynı", async () => {
  const m = await demoWithRules();
  const t = seasonTable(m);
  for (const row of t.rows) {
    const d = S.standingsDetail(m, row);
    const acc = new Map();
    for (const x of S.chronoMatches(m)) {
      const r = pointsFor(m, row.player, x.week, x.idx);
      if (!r) continue;
      for (const team of [x.home, x.away]) {
        const a = acc.get(team) || { n: 0, p: 0 };
        a.n++; a.p += r.points; acc.set(team, a);
      }
    }
    const eligible = [...acc.entries()].filter(([, a]) => a.n >= 3).map(([team, a]) => ({ team, avg: a.p / a.n }));
    if (!eligible.length) { assert.equal(d.bestTeam, null); continue; }
    const hi = Math.max(...eligible.map((e) => e.avg)), lo = Math.min(...eligible.map((e) => e.avg));
    assert.equal(d.bestTeam.avg, hi);
    assert.ok(d.bestTeam.matches >= 3);
    assert.equal(typeof d.bestTeam.code, "string");
    if (hi !== lo) assert.equal(d.worstTeam.avg, lo);
    assert.equal(d.exactPct, row.played ? Math.round((row.exact / row.played) * 100) : null);
  }
});

test("compareDetail: elle hesaplanmış karne, düello, kümülatif fark, aynı maça bakış, ayrışan maçlar, tarz", () => {
  const m = base();
  const c = S.compareDetail(m, "Batuhan", "Bora", NOW);
  assert.deepEqual(c.weeks, [8, 9]);
  const card = Object.fromEntries(c.card.map((r) => [r.key, r]));
  assert.deepEqual(c.card.map((r) => r.key),
    ["points", "exact", "sidePct", "missed", "avgWeek", "bestWeek", "streak", "weeksWon", "joker", "derby", "optimism", "bias"]);
  assert.deepEqual([card.points.a, card.points.b, card.points.better], [13, 11, "a"]);
  assert.deepEqual([card.exact.a, card.exact.b, card.exact.better], [{ count: 2, pct: 33 }, { count: 2, pct: 33 }, null]);
  assert.deepEqual([card.sidePct.a, card.sidePct.b, card.sidePct.better], [50, 67, "b"]);
  assert.deepEqual([card.missed.a, card.missed.b, card.missed.better], [0, 0, null]);
  assert.deepEqual([card.avgWeek.a, card.avgWeek.b, card.avgWeek.better], [null, null, null], "8. ve 9. hafta bitmedi");
  assert.deepEqual([card.bestWeek.a, card.bestWeek.b], [{ week: 9, points: 13 }, { week: 9, points: 8 }]);
  assert.deepEqual([card.streak.a, card.streak.b, card.streak.better], [2, 4, "b"]);
  assert.deepEqual([card.weeksWon.a, card.weeksWon.b, card.weeksWon.better], [1, 1, null]);
  assert.deepEqual([card.joker.a, card.joker.b, card.joker.better], [{ used: 1, hits: 1, extra: 3 }, { used: 1, hits: 1, extra: 3 }, null]);
  assert.deepEqual([card.derby.a.points, card.derby.b.points, card.derby.better], [6, 3, "a"]);
  assert.deepEqual([card.optimism.a.predGoals, card.optimism.a.actualGoals, card.optimism.b.predGoals], [10 / 6, 19 / 6, 14 / 6]);
  assert.equal(card.optimism.better, "b", "gerçeğe yakın olan");
  assert.equal(card.bias.better, null);
  assert.deepEqual(card.bias.a.counts, { home: 5, draw: 1, away: 0 });
  assert.deepEqual(card.bias.b.counts, { home: 1, draw: 2, away: 3 });
  assert.ok(c.card.every((r) => typeof r.label === "string" && r.label.length > 0));

  assert.deepEqual([c.duel.won, c.duel.drawn, c.duel.lost], [1, 0, 1]);
  assert.deepEqual(c.duel.weeks, [{ week: 8, a: 0, b: 3, diff: -3 }, { week: 9, a: 13, b: 8, diff: 5 }]);
  assert.equal(c.duel.maxAbs, 5);
  assert.deepEqual(c.gap.series, [{ week: 8, diff: -3, lead: "b" }, { week: 9, diff: 2, lead: "a" }]);
  assert.deepEqual([c.gap.min, c.gap.max], [-3, 2]);
  assert.deepEqual(c.gap.spans, [{ lead: "b", from: 8, to: 8 }, { lead: "a", from: 9, to: 9 }]);

  assert.equal(c.same.common, 6);
  assert.deepEqual(c.same.sameScore, { count: 0, pct: 0 });
  assert.deepEqual(c.same.sameSide, { count: 2, pct: 33 });
  assert.equal(c.same.bothExact, 0);
  assert.equal(c.same.divergedCount, 2);
  assert.deepEqual(c.same.diverged.map((d) => [d.week, d.idx, d.winner]), [[9, 6, "a"], [8, 0, "b"]]);
  const d0 = c.same.diverged[0];
  assert.deepEqual([d0.label, d0.actual, d0.a.text, d0.a.points, d0.b.text, d0.b.kind, d0.derby], ["GS–FB", { home: 2, away: 1 }, "2-1", 6, "1-2", "wrong", true]);
  assert.deepEqual(c.teams, [], "ortak 3 maçı olan takım yok");

  assert.deepEqual(c.style.a.top, [{ score: "1-0", count: 3 }, { score: "1-1", count: 1 }, { score: "2-0", count: 1 }]);
  assert.equal(c.style.a.total, 6);
  assert.equal(c.style.a.avgGoals, 10 / 6);
  assert.equal(c.style.b.avgGoals, 14 / 6);

  // simetri: a ↔ b
  const r = S.compareDetail(m, "Bora", "Batuhan", NOW);
  assert.deepEqual([r.duel.won, r.duel.lost], [1, 1]);
  assert.deepEqual(r.gap.series.map((x) => x.diff), [3, -2]);
  assert.deepEqual(r.same.diverged.map((d) => d.winner), ["b", "a"]);
});

test("compareDetail gizlilik ve geçersiz girdi: kapanmamış haftanın verisi hiçbir alanı değiştirmez", () => {
  const before = S.compareDetail(base(), "Batuhan", "Bora", NOW);
  assert.deepEqual(S.compareDetail(leakOpenWeek(base()), "Batuhan", "Bora", NOW), before);
  assert.equal(S.compareDetail(base(), "Batuhan", "Batuhan", NOW), null);
  assert.equal(S.compareDetail(base(), "Batuhan", "Admin", NOW), null);
  const none = S.compareDetail(base(), "Batuhan", "Bora", Date.parse("2026-10-01T00:00:00Z"));
  assert.deepEqual(none.weeks, []);
  assert.equal(none.same.common, 0);
  assert.equal(none.same.sameScore.pct, null);
  assert.deepEqual(none.gap.series, []);
  assert.deepEqual(none.style.a.top, []);
});

test("compareDetail demo verisinde tutarlı: toplam = seasonTable, düello = ortak haftalar, kümülatif son = toplam farkı, takımlar ≤ 3", async () => {
  const m = await demoWithRules();
  const t = seasonTable(m);
  assert.ok(t.weeks.every((w) => isWeekClosed(m, w, NOW)), "demo: bütün puanlı haftalar kapanmış");
  for (let i = 0; i < PLAYERS.length; i++) {
    for (let j = 0; j < PLAYERS.length; j++) {
      if (i === j) continue;
      const a = PLAYERS[i], b = PLAYERS[j];
      const c = S.compareDetail(m, a, b, NOW);
      const pts = c.card.find((r) => r.key === "points");
      assert.equal(pts.a, t.rows.find((r) => r.player === a).total);
      assert.equal(pts.b, t.rows.find((r) => r.player === b).total);
      const h = headToHead(m, a, b);
      const both = h.weeks.filter((x) => S.playedWeek(m, a, x.week) && S.playedWeek(m, b, x.week));
      assert.deepEqual([c.duel.won, c.duel.drawn, c.duel.lost],
        [both.filter((x) => x.a > x.b).length, both.filter((x) => x.a === x.b).length, both.filter((x) => x.a < x.b).length]);
      assert.equal(c.duel.common, both.length);
      assert.equal(c.gap.series.at(-1).diff, h.totalA - h.totalB);
      assert.ok(c.same.sameScore.count <= c.same.sameSide.count && c.same.sameSide.count <= c.same.common);
      assert.ok(c.same.diverged.length <= 5 && c.same.diverged.length <= c.same.divergedCount);
      for (const d of c.same.diverged) {
        const kinds = [d.a.kind, d.b.kind].sort();
        assert.deepEqual(kinds, ["exact", "wrong"]);
      }
      assert.ok(c.teams.length <= 3);
      for (const tm of c.teams) {
        assert.ok(tm.matches >= 3 && tm.diff !== 0);
        assert.equal(tm.leader, tm.diff > 0 ? "a" : "b");
      }
      assert.ok(c.teams.every((tm, k) => k === 0 || Math.abs(c.teams[k - 1].diff) >= Math.abs(tm.diff)));
      assert.ok(c.style.a.top.length <= 3);
    }
  }
});

test("yeniden kullanım: favoriteScores ve homeAwayBias stats.js'ten aynı imzayla", async () => {
  const m = await demoModel();
  const f = S.favoriteScores(m, "Bora", NOW);
  assert.ok(f.total > 0 && f.top.length <= 3);
  const b = S.homeAwayBias(m, "Bora");
  assert.equal(b.counts.home + b.counts.draw + b.counts.away, b.matches);
});

test("ort/hafta yalnız bitmiş haftalar: süren hafta ortalamayı düşürmez; ertelenen maç haftayı açık tutmaz (standingsView, standingsDetail, compareDetail, seasonHeat)", () => {
  const full = (h, a) => at([...Array(MATCHES_PER_WEEK).keys()].map((i) => [i, [h, a]]));
  const m = mk({
    kickoffs: { "1:0": "2026-08-10T17:00:00Z", "2:0": "2026-08-17T17:00:00Z", "3:0": "2026-08-24T17:00:00Z" },
    results: { 1: full(1, 0), 2: at([[0, [1, 0]]]), 3: at([...Array(8).keys()].map((i) => [i, [1, 0]])) },
    preds: { Batuhan: { 1: full(1, 0), 2: at([[0, [1, 0]]]), 3: full(1, 0) }, Bora: { 1: full(2, 0) } },
  });
  m.fixtures[3][8] = { ...(m.fixtures[3][8] || {}), status: "PST" };
  assert.deepEqual([1, 2, 3].map((w) => S.weekDone(m, w)), [true, false, true]);
  const t = seasonTable(m);
  const v = S.standingsView(m, t, "puan");
  const bat = v.rows.find((r) => r.player === "Batuhan");
  assert.equal(bat.avgWeek, (27 + 24) / 2, "2. hafta (1/9) girmez; 3. haftada ertelenen maç sayılmaz");
  assert.equal(v.rows.find((r) => r.player === "Bora").avgWeek, 9, "15. tur: yalnız oynadığı 1. hafta");
  assert.equal(S.standingsDetail(m, t.rows.find((r) => r.player === "Batuhan")).avg, bat.avgWeek);
  const c = S.compareDetail(m, "Batuhan", "Bora", NOW);
  assert.deepEqual([c.card.find((r) => r.key === "avgWeek").a, c.card.find((r) => r.key === "avgWeek").b], [bat.avgWeek, 9]);
  const heat = S.seasonHeat(m, NOW);
  assert.deepEqual(heat.weeks.map((w) => [w.week, w.final]), [[3, true], [2, false], [1, true]]);
  assert.equal(heat.max, 27, "ölçek bitmiş haftalardan");
});

// ---------- 15. tur: seyrek veri (oyuncuların çoğu haftaların azında oynadı) ----------
function sparse() {
  const full = (h, a) => at([...Array(MATCHES_PER_WEEK).keys()].map((i) => [i, [h, a]]));
  return mk({
    kickoffs: { "1:0": "2026-08-10T17:00:00Z", "2:0": "2026-08-17T17:00:00Z", "3:0": "2026-08-24T17:00:00Z", "4:0": "2026-08-31T17:00:00Z" },
    results: { 1: full(1, 0), 2: full(1, 0), 3: full(1, 0) },          // 4. hafta kapandı, sonucu yok
    preds: {
      Batuhan: { 1: full(1, 0), 2: full(0, 1), 3: full(2, 0) },        // 27 · 0 (oynadı!) · 9
      Bora: { 2: full(2, 0), 4: full(1, 0) },                          // — · 9 · —
      Samet: { 1: full(2, 0) },                                        // 9 · — · —
      Ahmet: { 2: at([[0, [1, null]]]) },                              // yarım tahmin: oynamadı
      Emre: { 2: full(0, 2) },
    },
  });
}

test("seyrek veri: oynamadığı hafta 0 değil 'oynamadı'; toplam ve sıra aynı, ort oynadığı haftaya", () => {
  const m = sparse();
  const heat = S.seasonHeat(m, NOW);
  const w2 = heat.weeks.find((w) => w.week === 2);
  assert.deepEqual(w2.cells.filter((c) => c.joined).map((c) => [c.player, c.points]), [["Batuhan", 0], ["Bora", 9], ["Emre", 0]]);
  assert.equal(w2.avg, 3);
  const tot = S.weekMatrix(m, 2, NOW).totals;
  assert.deepEqual(tot.filter((t) => t.joined).map((t) => t.player), ["Batuhan", "Bora", "Emre"], "yarım tahmin oynamış saymaz");
  const t = seasonTable(m), v = S.standingsView(m, t, "puan");
  assert.deepEqual(v.rows.map((r) => [r.player, r.total, r.rank]), t.rows.map((r) => [r.player, r.total, r.rank]));
  const row = (p) => v.rows.find((r) => r.player === p);
  assert.deepEqual([row("Batuhan").avgWeek, row("Bora").avgWeek, row("Furkan").avgWeek], [12, 9, null]);
  assert.equal(S.standingsDetail(m, t.rows.find((r) => r.player === "Furkan")).best, null);
});

test("seyrek veri: düello ve kafa kafaya yalnız ortak haftalar; puan farkı toplam kalır; ortak hafta yoksa boş", () => {
  const m = sparse();
  const c = S.compareDetail(m, "Batuhan", "Bora", NOW);
  assert.deepEqual(c.duel.weeks.map((w) => w.week), [2]);
  assert.deepEqual([c.duel.won, c.duel.drawn, c.duel.lost, c.duel.common], [0, 0, 1, 1]);
  assert.equal(c.gap.series.at(-1).diff, 36 - 9);
  const none = S.compareDetail(m, "Bora", "Samet", NOW);
  assert.deepEqual([none.duel.common, none.duel.weeks, none.duel.maxAbs, none.same.common], [0, [], 0, 0]);
  assert.equal(headToHead(m, "Bora", "Samet").weeks.length, 3, "scoring.headToHead (bütün haftalar) değişmedi");
  const pm = S.pairMatrix(m), ix = (p) => PLAYERS.indexOf(p);
  assert.deepEqual([pm.matrix[ix("Batuhan")][ix("Bora")], pm.matrix[ix("Bora")][ix("Batuhan")], pm.common[ix("Bora")][ix("Samet")]], [0, 1, 0]);
});

test("Kimse bilemedi: Rekorlar ve Haftalar aynı kural (en az 3 tahminci)", () => {
  const m = mk({
    kickoffs: { "1:0": "2026-08-10T17:00:00Z" },
    results: { 1: at([[0, [1, 0]], [1, [1, 0]], [2, [0, 1]]]) },
    preds: {
      Batuhan: { 1: at([[0, [0, 1]], [1, [0, 1]], [2, [0, 1]]]) },
      Bora: { 1: at([[0, [0, 0]], [1, [0, 0]], [2, [0, 2]]]) },
      Samet: { 1: at([[0, [0, 2]], [2, [1, 2]]]) },                    // 1. maçta yalnız 2 tahminci
    },
  });
  const r = S.records(m);
  assert.deepEqual(r.nobodyKnew.map((x) => x.idx), [0]);
  assert.deepEqual(r.everyoneKnew.map((x) => x.idx), [2]);
  assert.deepEqual(S.weekMatrix(m, 1, NOW).summary.nobodyKnew.map((x) => x.idx), [0]);
});

test("1 · X · 2 yüzdeleri 100'e tamamlanır", () => {
  for (const c of [[5, 5, 2], [5, 5, 3], [1, 1, 1], [14, 14, 6]]) assert.equal(S.percents(c).reduce((a, b) => a + b, 0), 100);
});
