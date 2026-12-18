// Eşitlik testi: eski sitenin recomputeWeek'i (eski index.html'den BİREBİR kopya, aşağıda) ile yeni scoring.js,
// rastgele 500 eski-biçim kayıt üzerinde her oyuncu/hafta için aynı puan/exact/outcome/wrong'u vermeli.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXTURES, PLAYERS, WEEKS, MATCHES_PER_WEEK } from "../../js/data.js";
import { fromLegacy } from "../../js/legacy.js";
import { weekTable, resolvedWeeks } from "../../js/scoring.js";
import { seededRandom } from "../../js/util.js";

// eski sayfanın genel değişkenleri
const FIXTURES_BY_WEEK = FIXTURES;
let cachedData = null;

// ---------- ESKİ KOD (birebir) ----------
// Bir haftanın puanlarını gerçek skorlara ve tahminlere göre yeniden hesaplar.
// Admin skor kaydettiğinde ve bir oyuncu tahmin kaydettiğinde çağrılır.
function recomputeWeek(week){
  const results = (cachedData.__RESULTS__ && cachedData.__RESULTS__[week]) || {};
  const matches = FIXTURES_BY_WEEK[week - 1];

  const resolvedCount = matches.filter((m, idx) => {
    const actual = results[idx];
    return actual && actual.home !== null && actual.away !== null && actual.home !== undefined;
  }).length;
  if(resolvedCount === 0) return; // gerçek skor yoksa puan yazma

  if(!cachedData.__POINTS__) cachedData.__POINTS__ = {};
  if(!cachedData.__STATS__) cachedData.__STATS__ = {};
  if(!cachedData.__WEEK_RESOLVED__) cachedData.__WEEK_RESOLVED__ = {};
  if(!cachedData.__FINALIZED__) cachedData.__FINALIZED__ = {};
  cachedData.__WEEK_RESOLVED__[week] = resolvedCount;

  PLAYERS.forEach(player => {
    const prediction = (cachedData[player] && cachedData[player][week]) || {};
    let total = 0;
    let exactHits = 0;
    let outcomeHits = 0;
    let wrongHits = 0;

    matches.forEach((m, idx) => {
      const actual = results[idx];
      const pred = prediction[idx];
      if(!actual || actual.home === null || actual.away === null) return; // gerçek skor girilmemiş
      if(!pred || pred.home === null || pred.away === null) return; // tahmin girilmemiş -> sayılmaz

      if(pred.home === actual.home && pred.away === actual.away){
        total += 3; // isabetli skor
        exactHits++;
      }else{
        const actualOutcome = actual.home === actual.away ? 'X' : (actual.home > actual.away ? '1' : '2');
        const predOutcome = pred.home === pred.away ? 'X' : (pred.home > pred.away ? '1' : '2');
        if(actualOutcome === predOutcome){
          total += 1; // doğru taraf/beraberlik
          outcomeHits++;
        }else{
          wrongHits++; // ne skor ne taraf tuttu
        }
      }
    });

    if(!cachedData.__POINTS__[player]) cachedData.__POINTS__[player] = {};
    cachedData.__POINTS__[player][week] = total;

    if(!cachedData.__STATS__[player]) cachedData.__STATS__[player] = {};
    cachedData.__STATS__[player][week] = {
      exact: exactHits,
      outcome: outcomeHits,
      wrong: wrongHits,
      played: Object.keys(prediction).length > 0
    };
  });

  cachedData.__FINALIZED__[week] = true; // puan durumu bu haftayı listeler
}
// ---------- ESKİ KOD SONU ----------

/** Eski sitenin yazabileceği biçimde rastgele kayıt: int|null skorlar, tek tarafı boş kayıtlar, eksik haftalar. */
function randomLegacyRecord(rng) {
  const score = () => Math.floor(rng() * rng() * 7);
  const maybe = (p) => rng() < p;
  const entry = (pBoth = 0.9) => {
    const r = rng();
    if (r < pBoth) return { home: score(), away: score() };
    if (r < pBoth + (1 - pBoth) / 3) return { home: score(), away: null };
    if (r < pBoth + 2 * (1 - pBoth) / 3) return { home: null, away: score() };
    return { home: null, away: null };
  };
  const record = { __RESULTS__: {} };
  const weekCount = 1 + Math.floor(rng() * WEEKS);
  for (let w = 1; w <= weekCount; w++) {
    if (maybe(0.15)) continue; // sonuçsuz hafta
    const wk = {};
    for (let i = 0; i < MATCHES_PER_WEEK; i++) if (maybe(0.85)) wk[String(i)] = entry(0.93);
    record.__RESULTS__[String(w)] = wk;
  }
  for (const p of PLAYERS) {
    if (maybe(0.08)) continue; // hiç oynamamış
    const weeks = {};
    for (let w = 1; w <= weekCount; w++) {
      if (maybe(0.12)) continue;
      const wk = {};
      for (let i = 0; i < MATCHES_PER_WEEK; i++) if (maybe(0.9)) wk[String(i)] = entry(0.92);
      weeks[String(w)] = wk;
    }
    record[p] = weeks;
  }
  // eski sitenin bıraktığı türetilmiş alanlar (rastgele, bayat)
  record.__POINTS__ = { [PLAYERS[0]]: { "1": Math.floor(rng() * 30) } };
  record.__FINALIZED__ = { "1": true };
  return record;
}

test("yeni puanlama eski recomputeWeek ile birebir aynı (500 rastgele kayıt)", () => {
  const rng = seededRandom(424242);
  let compared = 0;
  for (let n = 0; n < 500; n++) {
    const record = randomLegacyRecord(rng);
    // eski: her hafta için recomputeWeek (eski site her kayıtta çağırırdı)
    cachedData = JSON.parse(JSON.stringify(record));
    delete cachedData.__POINTS__;
    delete cachedData.__FINALIZED__;
    for (let w = 1; w <= WEEKS; w++) recomputeWeek(w);
    const oldFinal = Object.keys(cachedData.__FINALIZED__ || {}).map(Number).sort((a, b) => a - b);

    const { model } = fromLegacy(record);
    assert.deepEqual(resolvedWeeks(model), oldFinal, `kayıt ${n}: kesinleşen haftalar`);

    for (const w of oldFinal) {
      const table = weekTable(model, w);
      assert.equal(table.resolved, cachedData.__WEEK_RESOLVED__[w], `kayıt ${n} hafta ${w}: çözülen maç`);
      for (const row of table.rows) {
        const oldStats = cachedData.__STATS__[row.player][w];
        const msg = `kayıt ${n} hafta ${w} ${row.player}`;
        assert.equal(row.points, cachedData.__POINTS__[row.player][w], `${msg}: puan`);
        assert.equal(row.exact, oldStats.exact, `${msg}: exact`);
        assert.equal(row.outcome, oldStats.outcome, `${msg}: outcome`);
        assert.equal(row.wrong, oldStats.wrong, `${msg}: wrong`);
        compared++;
      }
    }
  }
  assert.ok(compared > 10000, `yeterli karşılaştırma yapıldı (${compared})`);
});

test("joker/derbi açıkken: rulesFromWeek öncesi haftalar eski recomputeWeek ile birebir; sonrası taban × çarpan (500 rastgele kayıt)", () => {
  const rng = seededRandom(515151);
  let before = 0, after = 0, multiplied = 0;
  for (let n = 0; n < 500; n++) {
    const record = randomLegacyRecord(rng);
    const rules = 1 + Math.floor(rng() * WEEKS);
    record.__SETTINGS__ = { rulesFromWeek: rules };
    record.__JOKERS__ = {};
    for (const p of PLAYERS) {
      const wk = {};
      for (let w = 1; w <= WEEKS; w++) if (rng() < 0.6) wk[String(w)] = Math.floor(rng() * MATCHES_PER_WEEK);
      record.__JOKERS__[p] = wk;
    }
    cachedData = JSON.parse(JSON.stringify(record));
    delete cachedData.__POINTS__;
    delete cachedData.__FINALIZED__;
    for (let w = 1; w <= WEEKS; w++) recomputeWeek(w);
    const oldFinal = Object.keys(cachedData.__FINALIZED__ || {}).map(Number).sort((a, b) => a - b);

    const { model, report } = fromLegacy(record);
    assert.equal(model.settings.rulesFromWeek, rules);
    assert.deepEqual(resolvedWeeks(model), oldFinal, `kayıt ${n}: kesinleşen haftalar`);
    for (const w of oldFinal) {
      const table = weekTable(model, w);
      for (const row of table.rows) {
        const oldStats = cachedData.__STATS__[row.player][w];
        const oldPts = cachedData.__POINTS__[row.player][w];
        const msg = `kayıt ${n} hafta ${w} ${row.player}`;
        // tam/taraf/yanlış sayıları her haftada eskisiyle aynı; çarpansız puan da
        assert.equal(row.exact, oldStats.exact, `${msg}: exact`);
        assert.equal(row.outcome, oldStats.outcome, `${msg}: outcome`);
        assert.equal(row.wrong, oldStats.wrong, `${msg}: wrong`);
        assert.equal(row.basePoints, oldPts, `${msg}: taban puan`);
        if (w < rules) {
          assert.equal(row.points, oldPts, `${msg}: kurallar öncesi puan eskisiyle birebir`);
          assert.equal(row.derbyPoints + row.jokerPoints, 0, msg);
          before++;
        } else {
          // bağımsız hesap: taban × (derbi 2 | joker 2 | 1); rastgele kayıtta derbide joker olabilir: çarpılmaz (10. tur, en çok ×2)
          let expect = 0;
          const preds = record[row.player]?.[w] || {};
          for (let i = 0; i < MATCHES_PER_WEEK; i++) {
            const a = record.__RESULTS__[w]?.[i], p = preds[i];
            if (!a || !p || a.home === null || a.away === null || p.home === null || p.away === null) continue;
            const side = (x) => Math.sign(x.home - x.away);
            const base = p.home === a.home && p.away === a.away ? 3 : side(p) === side(a) ? 1 : 0;
            const [h, aw] = FIXTURES[w - 1][i];
            const big = ["Galatasaray", "Fenerbahçe", "Beşiktaş", "Trabzonspor"];
            const d = big.includes(h) && big.includes(aw) ? 2 : 1;
            const j = d === 1 && record.__JOKERS__[row.player]?.[String(w)] === i ? 2 : 1;
            expect += base * d * j;
          }
          assert.equal(row.points, expect, `${msg}: çarpanlı puan`);
          if (row.points !== row.basePoints) multiplied++;
          after++;
        }
      }
    }
    assert.ok(!report.skipped.some((s) => /__(JOKERS|SETTINGS)__/.test(s.path)), `kayıt ${n}: joker/ayar atlanmadı`);
  }
  assert.ok(before > 3000 && after > 3000, `iki taraf da sınandı (${before} / ${after})`);
  assert.ok(multiplied > 500, `çarpan gerçekten devrede (${multiplied})`);
});
