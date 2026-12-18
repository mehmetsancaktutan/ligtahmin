// Puanlama ayrıntıları: maç türü, sıralama, form, sıra değişimi, kafa kafaya, açılış haftası.
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchKind, weekTable, seasonTable, headToHead, currentWeek, resolvedWeeks } from "../../js/scoring.js";
import { fromLegacy } from "../../js/legacy.js";
import { buildSeed } from "../../js/demo-seed.js";

test("matchKind", () => {
  assert.equal(matchKind({ home: 2, away: 1 }, { home: 2, away: 1 }), "exact");
  assert.equal(matchKind({ home: 3, away: 0 }, { home: 2, away: 1 }), "outcome");
  assert.equal(matchKind({ home: 1, away: 1 }, { home: 0, away: 0 }), "outcome");
  assert.equal(matchKind({ home: 0, away: 1 }, { home: 2, away: 1 }), "wrong");
  assert.equal(matchKind(null, { home: 2, away: 1 }), "none");
  assert.equal(matchKind({ home: 2, away: null }, { home: 2, away: 1 }), "none", "yarım tahmin sayılmaz");
  assert.equal(matchKind({ home: 2, away: 1 }, { home: 2, away: null }), null, "yarım sonuç puanlanmaz");
  assert.equal(matchKind({ home: 2, away: 1 }, null), null);
});

test("sıralama: puan, sonra tam skor, sonra taraf, sonra isim; P = puanlanan maç", () => {
  const { model } = fromLegacy({
    __RESULTS__: { 1: { 0: { home: 1, away: 0 }, 1: { home: 0, away: 0 }, 2: { home: 2, away: 2 } } },
    Bora: { 1: { 0: { home: 1, away: 0 } } },                                            // 3 puan, 1 tam
    Ahmet: { 1: { 0: { home: 2, away: 0 }, 1: { home: 1, away: 1 }, 2: { home: 3, away: 3 } } }, // 3 puan, 0 tam
    Emre: { 1: { 0: { home: 2, away: 0 }, 1: { home: 1, away: 1 }, 2: { home: 0, away: 5 } } },  // 2 puan
    Samet: { 1: { 0: { home: 9, away: null } } },                                        // yarım: 0
  });
  const t = weekTable(model, 1);
  assert.deepEqual(t.rows.slice(0, 3).map((r) => r.player), ["Bora", "Ahmet", "Emre"]);
  assert.equal(t.rows.find((r) => r.player === "Ahmet").played, 3);
  assert.equal(t.rows.find((r) => r.player === "Samet").played, 0);
  assert.equal(t.rows.find((r) => r.player === "Samet").entered, 1);
  const s = seasonTable(model);
  assert.equal(s.rows[0].player, "Bora");
  assert.equal(s.rows[0].weeksWon, 1);
  assert.equal(s.rows[1].weeksWon, 1, "aynı puanla birinci olanlar da hafta birinciliği alır");
});

test("form son 5 kesinleşen hafta, sıra değişimi önceki haftaya göre", () => {
  const { model } = buildSeed();
  const s = seasonTable(model);
  assert.deepEqual(s.weeks, resolvedWeeks(model));
  for (const r of s.rows) {
    assert.equal(r.form.length, 5);
    assert.deepEqual(r.form.map((f) => f.week), [11, 12, 13, 14, 15]);
    assert.equal(r.form.at(-1).points, r.weekly[15]);
  }
  // sıra değişimlerinin toplamı (eşitlik yoksa) sıfırdır ve her biri tutarlıdır
  const prev = seasonTable({ ...model, results: Object.fromEntries(Object.entries(model.results).filter(([w]) => w !== "15")) });
  for (const r of s.rows) {
    const p = prev.rows.find((x) => x.player === r.player);
    assert.equal(r.rankDelta, p.rank - r.rank);
  }
});

test("kafa kafaya", () => {
  const { model } = buildSeed();
  const r = headToHead(model, "Bora", "Emre");
  assert.equal(r.weeks.length, 15);
  assert.equal(r.winsA + r.winsB + r.ties, 15);
  assert.equal(r.totalA, seasonTable(model).rows.find((x) => x.player === "Bora").total);
});

test("currentWeek", () => {
  const { model } = buildSeed();
  assert.equal(currentWeek(model, Date.parse("2026-12-11T12:00:00Z")), 15, "son saat yoksa: son kesinleşenden sonraki ilk eksik hafta");
  const withDeadline = { ...model, deadlines: { 15: "2026-12-11T16:00:00.000Z", 16: "2026-12-18T16:00:00.000Z" } };
  assert.equal(currentWeek(withDeadline, Date.parse("2026-12-11T12:00:00Z")), 15, "son saati gelecekte olan ilk hafta");
  assert.equal(currentWeek(withDeadline, Date.parse("2026-12-13T16:00:00Z")), 16);
  const partial = fromLegacy({ __RESULTS__: { "13": Object.fromEntries([...Array(9)].map((_, i) => [i, { home: 1, away: 1 }])), "14": { "0": { home: 2, away: 0 } } } }).model;
  assert.equal(currentWeek(partial, 0), 14, "maçları süren son hafta açılır, atlanmaz");
  const empty = fromLegacy({}).model;
  assert.equal(currentWeek(empty, 0), 1);
  const full = { results: {}, predictions: {}, deadlines: {} };
  for (let w = 1; w <= 34; w++) {
    full.results[w] = {};
    for (let i = 0; i < 9; i++) full.results[w][i] = { home: 1, away: 0 };
  }
  assert.equal(currentWeek(full, 0), 34);
});
