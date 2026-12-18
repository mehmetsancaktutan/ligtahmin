// Puanlama. Saf modül. Eski sitenin recomputeWeek kuralıyla birebir:
//   tam skor 3, doğru taraf/beraberlik 1, değilse 0; tahminin ya da gerçeğin bir tarafı boşsa maç sayılmaz.
//   Bir hafta, en az bir maçının iki skoru da girilince puan durumuna girer.
//
// 4. tur — JOKER ve DERBİ (yalnız week >= rulesFromWeek haftalarda; öncesi eski siteyle BİREBİR aynı):
//   puan = taban (3/1/0) × çarpan; çarpan derbide 2, joker maçında 2, değilse 1 (en çok ×2).
//   Derbi: iki takım da {Galatasaray, Fenerbahçe, Beşiktaş, Trabzonspor} içinde.
//   Joker: oyuncu başına hafta başına en fazla 1 maç (model.jokers[oyuncu][hafta] = idx).
//   10. tur (Mehmet, 14 Ara): derbiye joker konmaz (derbi zaten ×2; lock.js jokerProblem "DERBY"). Savunma: kayıtta derbide
//   joker varsa çarpan yine 2, joker sayılmaz (joker: false, jokerExtra 0).
//   model.settings.rulesFromWeek yoksa RULES_OFF (99) = kapalı.

import { PLAYERS, WEEKS, MATCHES_PER_WEEK, FIXTURES, isScore, isWeek, isIdx, DEFAULT_RELEGATION_COUNT } from "./data.js";
import { compareNames } from "./util.js";

export const KIND_POINTS = Object.freeze({ exact: 3, outcome: 1, wrong: 0 });

/** İki tarafı da girilmiş skor mu? */
export const isComplete = (e) => !!e && isScore(e.home) && isScore(e.away);

const sideOf = (e) => (e.home === e.away ? "X" : e.home > e.away ? "1" : "2");

/**
 * @returns {"exact"|"outcome"|"wrong"|"none"|null}
 *   null: gerçek skor yok (puanlanmaz) · "none": tahmin yok/yarım (puanlanmaz)
 */
export function matchKind(pred, actual) {
  if (!isComplete(actual)) return null;
  if (!isComplete(pred)) return "none";
  if (pred.home === actual.home && pred.away === actual.away) return "exact";
  return sideOf(pred) === sideOf(actual) ? "outcome" : "wrong";
}

// ---------- JOKER / DERBİ ----------

/** Kurallar kapalı: hiçbir hafta bu değere ulaşmaz. */
export const RULES_OFF = 99;
export const DERBY_TEAMS = Object.freeze(["Galatasaray", "Fenerbahçe", "Beşiktaş", "Trabzonspor"]);
const DERBY_SET = new Set(DERBY_TEAMS);
export const DERBY_MULT = 2;
export const JOKER_MULT = 2;

/** İki takım da büyük dörtten mi? */
export function isDerby(home, away) {
  return DERBY_SET.has(home) && DERBY_SET.has(away) && home !== away;
}

/** Çarpanların başladığı hafta (1..99); geçersiz ya da yoksa RULES_OFF. */
export function rulesFromWeek(model) {
  const v = model?.settings?.rulesFromWeek;
  return Number.isInteger(v) && v >= 1 && v <= RULES_OFF ? v : RULES_OFF;
}

/** Düşen takım sayısı (app_settings relegation_count, 1-6); geçersiz ya da yoksa 3. */
export function relegationCount(model) {
  const v = model?.settings?.relegationCount;
  return Number.isInteger(v) && v >= 1 && v <= 6 ? v : DEFAULT_RELEGATION_COUNT;
}

/** Bu haftada joker/derbi çarpanları geçerli mi? */
export const rulesActive = (model, week) => Number.isInteger(week) && week >= rulesFromWeek(model);

/** Maçın takımları: model.fixtures (varsa) yoksa sabit fikstür. */
export function fixtureTeams(model, week, idx) {
  const f = model?.fixtures?.[week]?.[idx];
  if (f && typeof f.home === "string" && typeof f.away === "string") return { home: f.home, away: f.away };
  const base = FIXTURES[week - 1]?.[idx];
  return base ? { home: base[0], away: base[1] } : null;
}

/** Bu maç derbi mi (kurallardan bağımsız, yalnız takımlara bakar)? */
export function isDerbyMatch(model, week, idx) {
  const t = fixtureTeams(model, week, idx);
  return !!t && isDerby(t.home, t.away);
}

/** Oyuncunun o haftaki joker maçı (idx) ya da null. Modelde ne varsa (görünürlük çağıranın işi: lock.js canSeeJoker). */
export function jokerOf(model, player, week) {
  const v = model?.jokers?.[player]?.[week];
  return isIdx(v) ? v : null;
}

/** Haftada derbi olan maçların sırası (artan). */
export function derbyIdxs(model, week) {
  const out = [];
  for (let i = 0; i < MATCHES_PER_WEEK; i++) if (isDerbyMatch(model, week, i)) out.push(i);
  return out;
}

/**
 * Maçın çarpanı. derby/joker yalnız kurallar o haftada geçerliyse true (yani etkin çarpanı anlatır).
 * Derbiye joker konmaz: kayıtta derbide joker olsa da joker false, mult 2 (en çok ×2).
 * @returns {{derby: boolean, joker: boolean, mult: number}}
 */
export function multiplier(model, player, week, idx) {
  if (!rulesActive(model, week) || !isWeek(week) || !isIdx(idx)) return { derby: false, joker: false, mult: 1 };
  const derby = isDerbyMatch(model, week, idx);
  const joker = !derby && jokerOf(model, player, week) === idx;
  return { derby, joker, mult: derby ? DERBY_MULT : joker ? JOKER_MULT : 1 };
}

/**
 * Bir oyuncunun bir maçtaki puanı. Gerçek skor ya da tam tahmin yoksa null.
 * @returns {null | {kind: "exact"|"outcome"|"wrong", base: number, mult: number, points: number, derby: boolean, joker: boolean}}
 */
export function pointsFor(model, player, week, idx) {
  const kind = matchKind(model?.predictions?.[player]?.[week]?.[idx], model?.results?.[week]?.[idx]);
  if (kind === null || kind === "none") return null;
  const base = KIND_POINTS[kind];
  const { derby, joker, mult } = multiplier(model, player, week, idx);
  return { kind, base, mult, points: base * mult, derby, joker };
}

/** Çarpanın eklediği puanları ayırır: points = base + derbyExtra + jokerExtra. */
function extras(p) {
  const derbyExtra = p.derby ? p.base * (DERBY_MULT - 1) : 0;
  const jokerExtra = p.joker && !p.derby ? p.base * (JOKER_MULT - 1) : 0;   // derbide joker çarpanı yok
  return { derbyExtra, jokerExtra };
}

export function resolvedCount(model, week) {
  const res = model.results[week];
  if (!res) return 0;
  let n = 0;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) if (isComplete(res[i])) n++;
  return n;
}

/** Puan durumuna giren haftalar (artan). */
export function resolvedWeeks(model) {
  const out = [];
  for (let w = 1; w <= WEEKS; w++) if (resolvedCount(model, w) > 0) out.push(w);
  return out;
}

const byRank = (a, b) =>
  b.points - a.points || b.exact - a.exact || b.outcome - a.outcome || compareNames(a.player, b.player);

/**
 * Bir haftanın puan tablosu (hafta kesinleşmemiş olsa da hesaplanır; resolved=0 ise hepsi 0).
 * Satır: player, points (çarpanlı), exact, outcome, wrong, played (puanlanan maç), entered (girilen tahmin kaydı), rank,
 *        basePoints (çarpansız toplam), derbyPoints (derbi çarpanının eklediği), jokerPoints (jokerin eklediği);
 *        points = basePoints + derbyPoints + jokerPoints. Kurallar öncesi haftada ikisi de 0.
 */
export function weekTable(model, week) {
  const resolved = resolvedCount(model, week);
  const rows = PLAYERS.map((player) => {
    const preds = model.predictions[player]?.[week] || {};
    const row = {
      player, points: 0, exact: 0, outcome: 0, wrong: 0, played: 0, entered: Object.keys(preds).length,
      basePoints: 0, derbyPoints: 0, jokerPoints: 0,
    };
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const p = pointsFor(model, player, week, i);
      if (!p) continue;
      row[p.kind]++;
      row.points += p.points;
      row.basePoints += p.base;
      const { derbyExtra, jokerExtra } = extras(p);
      row.derbyPoints += derbyExtra;
      row.jokerPoints += jokerExtra;
      row.played++;
    }
    return row;
  }).sort(byRank);
  assignRanks(rows, (r) => [r.points, r.exact, r.outcome]);
  return { week, resolved, rows };
}

/** Eşit puan/tam/taraf olanlar aynı sırayı alır. */
function assignRanks(rows, keyOf) {
  let prev = null;
  rows.forEach((r, i) => {
    const key = keyOf(r).join("|");
    r.rank = prev && prev.key === key ? prev.rank : i + 1;
    prev = { key, rank: r.rank };
  });
}

function totalsThrough(model, weeks) {
  const acc = new Map(PLAYERS.map((p) => [p, {
    player: p, total: 0, exact: 0, outcome: 0, wrong: 0, played: 0, weeksWon: 0, weekly: {},
    basePoints: 0, derbyPoints: 0, jokerPoints: 0,
  }]));
  for (const w of weeks) {
    const t = weekTable(model, w);
    const top = t.rows[0].points;
    for (const r of t.rows) {
      const a = acc.get(r.player);
      a.total += r.points;
      a.exact += r.exact;
      a.outcome += r.outcome;
      a.wrong += r.wrong;
      a.played += r.played;
      a.basePoints += r.basePoints;
      a.derbyPoints += r.derbyPoints;
      a.jokerPoints += r.jokerPoints;
      a.weekly[w] = r.points;
      if (top > 0 && r.points === top) a.weeksWon++;
    }
  }
  const rows = [...acc.values()].sort((a, b) =>
    b.total - a.total || b.exact - a.exact || b.outcome - a.outcome || compareNames(a.player, b.player));
  assignRanks(rows, (r) => [r.total, r.exact, r.outcome]);
  return rows;
}

/**
 * Sezon puan durumu.
 * Satır: player, total (çarpanlı), exact, outcome, wrong, played, weeksWon, weekly{hafta:puan},
 *        basePoints, derbyPoints, jokerPoints (total = basePoints + derbyPoints + jokerPoints),
 *        form [{week, points}] (son 5 kesinleşen hafta), rankDelta (+ yükseldi, − düştü).
 */
export function seasonTable(model) {
  const weeks = resolvedWeeks(model);
  const rows = totalsThrough(model, weeks);
  const prevRank = new Map();
  if (weeks.length >= 2) {
    for (const r of totalsThrough(model, weeks.slice(0, -1))) prevRank.set(r.player, r.rank);
  }
  const last5 = weeks.slice(-5);
  for (const r of rows) {
    r.form = last5.map((w) => ({ week: w, points: r.weekly[w] }));
    r.rankDelta = prevRank.has(r.player) ? prevRank.get(r.player) - r.rank : 0;
  }
  return { weeks, rows };
}

/**
 * Verilen haftaların toplam tablosu (seasonTable ile aynı toplama ve sıra kuralı; form/rankDelta yok).
 * Örn. "geçen haftaya göre sıra": seasonTableFor(model, weeks.slice(0, -1)). weeks: artan hafta numaraları.
 * @returns {{weeks: number[], rows: [{player, total, exact, outcome, wrong, played, weeksWon, weekly, basePoints, derbyPoints, jokerPoints, rank}]}}
 */
export function seasonTableFor(model, weeks) {
  const list = (Array.isArray(weeks) ? weeks : []).filter(isWeek);
  return { weeks: list, rows: totalsThrough(model, list) };
}

/**
 * "Bir üstteki" farkı (puan tablosunda yalnız kendi satırında): sıralamada hemen üstündeki satırla puan farkı.
 * rows: seasonTable(...).rows (ya da aynı biçimde total/rank taşıyan sıralı satırlar).
 * @returns {null | {gap: number, above: string[], rank: number}}  gap ≥ 0 (eşit puanda tam/taraf ile geride: 0);
 *   above: hemen üstteki sıradaki oyuncu(lar). Lider (sıra 1) ya da oyuncu yoksa null.
 */
export function oneAboveGap(rows, player) {
  const list = Array.isArray(rows) ? rows : [];
  const k = list.findIndex((r) => r.player === player);
  if (k < 0) return null;
  const me = list[k];
  if (me.rank === 1) return null;
  let j = k - 1;
  while (j >= 0 && list[j].rank === me.rank) j--;      // aynı sıradakiler "üstte" sayılmaz
  if (j < 0) return null;
  const rank = list[j].rank;
  const above = list.filter((r) => r.rank === rank).map((r) => r.player);
  return { gap: Math.max(0, (list[j].total ?? list[j].points ?? 0) - (me.total ?? me.points ?? 0)), above, rank: me.rank };
}

/** İki oyuncu karşılaştırması, kesinleşen haftalar üzerinden. */
export function headToHead(model, a, b) {
  const out = { a, b, totalA: 0, totalB: 0, winsA: 0, winsB: 0, ties: 0, weeks: [] };
  for (const w of resolvedWeeks(model)) {
    const t = weekTable(model, w);
    const pa = t.rows.find((r) => r.player === a)?.points ?? 0;
    const pb = t.rows.find((r) => r.player === b)?.points ?? 0;
    out.totalA += pa;
    out.totalB += pb;
    if (pa > pb) out.winsA++;
    else if (pb > pa) out.winsB++;
    else out.ties++;
    out.weeks.push({ week: w, a: pa, b: pb });
  }
  return out;
}

/**
 * Açılışta gösterilecek hafta:
 *  1) son saati gelecekte olan ilk hafta;
 *  2) yoksa "sürmekte olan" hafta: en son kesinleşen hafta ile son saati geçmiş en son haftanın büyüğü —
 *     skoru girilmemiş maçı varsa o (hafta sonu maçlar oynanırken atlanmasın), yoksa ondan sonraki ilk eksik hafta;
 *  3) yoksa 34.
 */
export function currentWeek(model, now = Date.now()) {
  let lastPassed = 0;
  for (let w = 1; w <= WEEKS; w++) {
    const t = Date.parse(model.deadlines[w] ?? "");
    if (!Number.isFinite(t)) continue;
    if (t > now) return w;
    lastPassed = w;
  }
  const resolved = resolvedWeeks(model);
  const last = resolved.length ? resolved[resolved.length - 1] : 0;
  for (let w = Math.max(last, lastPassed, 1); w <= WEEKS; w++) {
    if (resolvedCount(model, w) < MATCHES_PER_WEEK) return w;
  }
  return WEEKS;
}
