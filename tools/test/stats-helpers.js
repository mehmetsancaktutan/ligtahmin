// İstatistik testleri için ortak kurucular (test dosyası değil; *.test.js olmadığı için yüklenmez).
import { fromLegacy } from "../../js/legacy.js";
import { FIXTURES, PLAYERS } from "../../js/data.js";
import { createDemoStore } from "../../js/store-demo.js";
import { dict } from "../../js/util.js";

export const NOW = Date.parse("2026-12-12T09:00:00Z");

/**
 * Elle kurulmuş küçük model.
 * preds {player: {week: [[h,a]|null ×≤9]}}, results {week: [[h,a]|null ×≤9]},
 * kickoffs {"w:i": ISO}, rules: rulesFromWeek (yoksa kapalı), jokers {player: {week: idx}}
 */
export function mk({ preds = {}, results = {}, kickoffs = {}, rules = null, jokers = {} } = {}) {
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
  m.fixtures = dict();
  for (const [key, iso] of Object.entries(kickoffs)) {
    const [w, i] = key.split(":").map(Number);
    ((m.fixtures[w] ??= dict())[i] ??= { home: FIXTURES[w - 1][i][0], away: FIXTURES[w - 1][i][1] }).kickoff = iso;
  }
  if (rules !== null) m.settings = { rulesFromWeek: rules };
  m.jokers = dict();
  for (const [p, weeks] of Object.entries(jokers)) {
    m.jokers[p] = dict();
    for (const [w, i] of Object.entries(weeks)) m.jokers[p][w] = i;
  }
  return m;
}

/** Gerçek demo deposunun modeli (ağsız, saklamasız). */
export async function demoModel() {
  return createDemoStore({ storage: null, now: () => NOW }).load();
}

/** Demo modelinin çarpanlı kopyası: kurallar 10. haftadan, her oyuncuya 10–14. haftalarda joker (biri derbiye denk gelebilir). */
export async function demoWithRules() {
  const m = await demoModel();
  m.settings = { rulesFromWeek: 10 };
  m.jokers = dict();
  PLAYERS.forEach((p, k) => {
    m.jokers[p] = dict();
    for (let w = 10; w <= 14; w++) m.jokers[p][w] = (k * 2 + w) % 9;
  });
  return m;
}
