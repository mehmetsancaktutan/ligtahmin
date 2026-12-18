// İstatistik ve rozetler (js/stats.js): elle kurulmuş küçük modellerle kesin değerler.
import { test } from "node:test";
import assert from "node:assert/strict";
import { playerStats, chronoMatches, BADGES } from "../../js/stats.js";
import { fromLegacy } from "../../js/legacy.js";
import { seasonTable } from "../../js/scoring.js";
import { buildSeed } from "../../js/demo-seed.js";
import { FIXTURES, PLAYERS } from "../../js/data.js";

const NOW = Date.parse("2026-12-12T09:00:00Z");

/** {player: {week: [[h,a]|null ×9]}}, results {week: [[h,a]|null ×9]} -> model */
function model(preds, results, kickoffs = {}) {
  const rec = { __RESULTS__: {} };
  for (const [w, list] of Object.entries(results)) {
    rec.__RESULTS__[w] = {};
    list.forEach((e, i) => { if (e) rec.__RESULTS__[w][i] = { home: e[0], away: e[1] }; });
  }
  for (const [p, weeks] of Object.entries(preds)) {
    rec[p] = {};
    for (const [w, list] of Object.entries(weeks)) {
      rec[p][w] = {};
      list.forEach((e, i) => { if (e) rec[p][w][i] = { home: e[0], away: e[1] }; });
    }
  }
  const m = fromLegacy(rec).model;
  m.fixtures = {};
  for (const [key, iso] of Object.entries(kickoffs)) {
    const [w, i] = key.split(":").map(Number);
    ((m.fixtures[w] ??= {})[i] ??= { home: FIXTURES[w - 1][i][0], away: FIXTURES[w - 1][i][1] }).kickoff = iso;
  }
  return m;
}
const nine = (e) => Array(9).fill(e);
const badge = (st, id) => st.badges.find((b) => b.id === id);

test("stats: yüzdeler, toplam ve hafta birinciliği puan tablosuyla aynı", () => {
  const m = model(
    { Batuhan: { 1: [[1, 0], [2, 2], [0, 1], [1, 1], null, null, null, null, null] }, Bora: { 1: [[1, 0], [0, 0], [3, 0], null, null, null, null, null, null] } },
    { 1: [[1, 0], [1, 1], [0, 2], [2, 0], null, null, null, null, null] });
  const b = playerStats(m, "Batuhan", NOW);
  // Batuhan: exact(1-0) + outcome(2-2 vs 1-1) + outcome(0-1 vs 0-2) + wrong(1-1 vs 2-0) = 3+1+1+0 = 5, played 4
  assert.equal(b.total, 5);
  assert.equal(b.played, 4);
  assert.equal(b.exactPct, 25);
  assert.equal(b.sidePct, 75);
  const row = seasonTable(m).rows.find((r) => r.player === "Batuhan");
  assert.equal(b.total, row.total);
  assert.equal(b.weeksWon, row.weeksWon);
  assert.equal(b.weeksWon, 1);   // Bora 3+1+0 = 4
  const none = playerStats(m, "Samet", NOW);
  assert.equal(none.played, 0);
  assert.equal(none.exactPct, null);
  assert.ok(none.badges.every((x) => !x.earned));
});

test("stats: rozet listesi 7 rozet, kurallar tek satır", () => {
  assert.deepEqual(BADGES.map((b) => b.name), ["Kâhin", "Seri", "Derbi Ustası", "Haftanın Adamı", "Üçleme", "Tek Başına", "Eksiksiz"]);
  for (const b of BADGES) assert.ok(b.rule.length <= 40 && !b.rule.includes("\n"));
});

test("stats: Kâhin — bir haftada 3 tam skor", () => {
  const r = { 1: [[1, 0], [2, 1], [0, 0], [3, 1], null, null, null, null, null] };
  const two = model({ Emre: { 1: [[1, 0], [2, 1], [1, 1], null, null, null, null, null, null] } }, r);
  assert.equal(badge(playerStats(two, "Emre", NOW), "kahin").earned, false);
  const three = model({ Emre: { 1: [[1, 0], [2, 1], [0, 0], null, null, null, null, null, null] } }, r);
  const k = badge(playerStats(three, "Emre", NOW), "kahin");
  assert.equal(k.earned, true);
  assert.match(k.detail, /1\. hafta · 3 tam skor/);
});

test("stats: Seri — 8 maç üst üste puan, kronolojik sıraya göre (başlama saati)", () => {
  // 1. hafta 9 maç: 8'inde taraf doğru, 1'i yanlış. Yanlış maç (idx 4) saat olarak EN SONA alınınca seri 8 olur.
  const res = { 1: nine([1, 0]) };
  const pr = nine([2, 0]);
  pr[4] = [0, 1];
  const plain = model({ Furkan: { 1: pr } }, res);
  const st1 = playerStats(plain, "Furkan", NOW);
  assert.equal(st1.streak, 4);                  // sıra: 0-3 puan, 4 yanlış, 5-8 puan
  assert.equal(badge(st1, "seri").earned, false);
  const ko = {};
  for (let i = 0; i < 9; i++) ko[`1:${i}`] = new Date(Date.UTC(2026, 7, 14, 12 + i)).toISOString();
  ko["1:4"] = "2026-08-30T12:00:00Z";           // ertelenen maç sonradan oynandı
  const timed = model({ Furkan: { 1: pr } }, res, ko);
  const st2 = playerStats(timed, "Furkan", NOW);
  assert.equal(st2.streak, 8);
  assert.equal(badge(st2, "seri").earned, true);
  assert.deepEqual(chronoMatches(timed).map((m) => m.idx), [0, 1, 2, 3, 5, 6, 7, 8, 4]);
});

test("stats: Seri — tahminsiz maç seriyi bozar", () => {
  const pr = nine([1, 0]);
  pr[4] = null;
  const st = playerStats(model({ Ahmet: { 1: pr } }, { 1: nine([1, 0]) }), "Ahmet", NOW);
  assert.equal(st.streak, 4);
});

test("stats: Derbi Ustası — büyük dörtlü arasındaki maçta tam skor", () => {
  // 9. hafta 6. maç: Galatasaray – Fenerbahçe
  assert.deepEqual(FIXTURES[8][6], ["Galatasaray", "Fenerbahçe"]);
  const res = { 9: [null, null, null, null, null, null, [2, 2], null, null] };
  const hit = model({ Bora: { 9: [null, null, null, null, null, null, [2, 2], null, null] } }, res);
  const d = badge(playerStats(hit, "Bora", NOW), "derbi");
  assert.equal(d.earned, true);
  assert.match(d.detail, /Galatasaray – Fenerbahçe/);
  const miss = model({ Bora: { 9: [null, null, null, null, null, null, [1, 1], null, null] } }, res);
  assert.equal(badge(playerStats(miss, "Bora", NOW), "derbi").earned, false);
  // büyük dörtlüden yalnız biri: derbi değil (1. hafta 0. maç Galatasaray – Arca Çorum FK)
  const notDerby = model({ Bora: { 1: [[3, 0], null, null, null, null, null, null, null, null] } }, { 1: [[3, 0], null, null, null, null, null, null, null, null] });
  assert.equal(badge(playerStats(notDerby, "Bora", NOW), "derbi").earned, false);
});

test("stats: Haftanın Adamı ve Üçleme — hafta birinciliği sayısı (eşitlik ikisine de sayılır)", () => {
  const preds = { Rıdvan: {}, Emre: {} };
  const res = {};
  for (let w = 1; w <= 3; w++) {
    res[w] = [[1, 0], null, null, null, null, null, null, null, null];
    preds.Rıdvan[w] = [[1, 0], null, null, null, null, null, null, null, null];
    preds.Emre[w] = [w === 1 ? [1, 0] : [0, 1], null, null, null, null, null, null, null, null];
  }
  const m = model(preds, res);
  const r = playerStats(m, "Rıdvan", NOW), e = playerStats(m, "Emre", NOW);
  assert.equal(r.weeksWon, 3);
  assert.equal(badge(r, "haftanin-adami").earned, true);
  assert.equal(badge(r, "ucleme").earned, true);
  assert.equal(e.weeksWon, 1);
  assert.equal(badge(e, "haftanin-adami").earned, true);
  assert.equal(badge(e, "ucleme").earned, false);
});

test("stats: Tek Başına — maçın tarafını doğru bilen tek kişi", () => {
  const res = { 2: [[0, 2], null, null, null, null, null, null, null, null] };
  const solo = model({
    Samet: { 2: [[1, 3], null, null, null, null, null, null, null, null] },
    Bora: { 2: [[2, 0], null, null, null, null, null, null, null, null] },
    Emre: { 2: [[1, 1], null, null, null, null, null, null, null, null] },
  }, res);
  assert.equal(badge(playerStats(solo, "Samet", NOW), "tek-basina").earned, true);
  const two = model({
    Samet: { 2: [[1, 3], null, null, null, null, null, null, null, null] },
    Bora: { 2: [[0, 1], null, null, null, null, null, null, null, null] },
  }, res);
  assert.equal(badge(playerStats(two, "Samet", NOW), "tek-basina").earned, false);
});

test("stats: Eksiksiz — 5 hafta üst üste 9/9 (yalnız kilitli haftalar)", () => {
  const preds = { Batuhan: {} };
  const res = {};
  for (let w = 1; w <= 5; w++) { preds.Batuhan[w] = nine([1, 1]); res[w] = nine([0, 0]); }
  const m = model(preds, res);
  assert.equal(badge(playerStats(m, "Batuhan", NOW), "eksiksiz").earned, true);
  // 3. haftada bir maç yarım: seri kırılır
  preds.Batuhan[3] = nine([1, 1]);
  const half = model(preds, res);
  half.predictions.Batuhan[3][5] = { home: 1, away: null };
  assert.equal(badge(playerStats(half, "Batuhan", NOW), "eksiksiz").earned, false);
  // 5. hafta henüz kilitli değil (sonuç yok, saat yok): sayılmaz
  const open = model(preds, { 1: nine([0, 0]), 2: nine([0, 0]), 3: nine([0, 0]), 4: nine([0, 0]) });
  assert.equal(badge(playerStats(open, "Batuhan", NOW), "eksiksiz").earned, false);
});

test("stats: en iyi/en kötü takım (en az 4 maç) ve en sık skor; açık maçlardaki tahmin sayılmaz", () => {
  const m = buildSeed().model;
  for (const p of PLAYERS) {
    const st = playerStats(m, p, NOW);
    if (st.bestTeam) assert.ok(st.bestTeam.matches >= 4);
    if (st.worstTeam) assert.ok(st.worstTeam.avg <= st.bestTeam.avg);
    assert.ok(st.favourite && /^\d+-\d+$/.test(st.favourite.score));
  }
  // 16. hafta açık: oraya girilen 9 tane 7-7, en sık skoru değiştirmemeli
  const before = playerStats(m, "Bora", NOW).favourite;
  m.predictions.Bora[16] = Object.fromEntries([...Array(9).keys()].map((i) => [i, { home: 7, away: 7 }]));
  m.predictions.Bora[17] = Object.fromEntries([...Array(9).keys()].map((i) => [i, { home: 7, away: 7 }]));
  assert.deepEqual(playerStats(m, "Bora", NOW).favourite, before);
});

test("stats: takım kartı — maç başı puan hesabı", () => {
  // Galatasaray 1, 3, 9 ve 14. haftalarda... burada 4 maçlık elle kurulmuş örnek: 1. hafta 0. maç GS evde
  const res = {}, pr = {};
  const gsWeeks = [];
  FIXTURES.forEach((list, wi) => list.forEach(([hm, aw], i) => {
    if ((hm === "Galatasaray" || aw === "Galatasaray") && gsWeeks.length < 4) gsWeeks.push([wi + 1, i]);
  }));
  for (const [w, i] of gsWeeks) {
    res[w] = Array(9).fill(null); res[w][i] = [1, 0];
    pr[w] = Array(9).fill(null); pr[w][i] = [1, 0];
  }
  const st = playerStats(model({ Emre: pr }, res), "Emre", NOW);
  assert.equal(st.bestTeam.team, "Galatasaray");
  assert.equal(st.bestTeam.matches, 4);
  assert.equal(st.bestTeam.avg, 3);
});
