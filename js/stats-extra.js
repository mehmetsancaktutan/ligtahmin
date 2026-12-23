// Ek istatistikler (4. tur, E bölümü). Saf modül (DOM yok). Puan scoring.js'ten (pointsFor / multiplier / isDerby).
// js/stats.js bu dosyayı yeniden dışa açar; arayüz `../stats.js`'ten alır.

import { PLAYERS, WEEKS, MATCHES_PER_WEEK } from "./data.js";
import { isComplete, isDerby, multiplier, resolvedWeeks } from "./scoring.js";
import { compareNames, dict } from "./util.js";
import { chronoMatches, ptsAt, rankRows, weekTables, ratio, playedWeek } from "./stats-core.js";

const IST_OFFSET_MS = 3 * 3600 * 1000;   // Europe/Istanbul: sabit UTC+3

/** ISO -> "2026-12" (İstanbul takvim ayı) ya da null. */
export function istanbulMonth(iso) {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const emptyRow = (player) => ({ player, points: 0, base: 0, exact: 0, outcome: 0, wrong: 0, played: 0 });
const addTo = (row, r) => {
  row.points += r.points; row.base += r.base; row.played++;
  row[r.kind]++;
};

/**
 * Ayın oyuncusu: maçlar başlama saatinin İstanbul takvim ayına göre (saat yoksa haftanın son saati; o da yoksa sayılmaz).
 * @returns {[{month:"2026-12", matches, table:[{player, points, base, exact, outcome, wrong, played, rank}], top:[...]}]}
 *   Aylar kronolojik. table: 7 oyuncu, sıralı (puan↓, tam↓, taraf↓, isim; eşitler aynı sıra). top: sırası ≤ 3 ve puanı > 0 olanlar (eşitlikte 3'ten fazla olabilir).
 */
export function monthlyMVP(model) {
  const months = new Map();
  for (const m of chronoMatches(model)) {
    const key = istanbulMonth(m.kickoff) ?? istanbulMonth(model.deadlines?.[m.week]);
    if (!key) continue;
    let e = months.get(key);
    if (!e) months.set(key, (e = { month: key, matches: 0, rows: new Map(PLAYERS.map((p) => [p, emptyRow(p)])) }));
    e.matches++;
    for (const p of PLAYERS) {
      const r = ptsAt(model, p, m.week, m.idx);
      if (r) addTo(e.rows.get(p), r);
    }
  }
  return [...months.values()]
    .sort((a, b) => (a.month < b.month ? -1 : 1))
    .map((e) => {
      const table = rankRows([...e.rows.values()]);
      return { month: e.month, matches: e.matches, table, top: table.filter((r) => r.rank <= 3 && r.points > 0) };
    });
}

/** Model'in jokersiz kopyası (puan farkı = jokerden gelen ek puan). */
const withoutJokers = (model) => ({ ...model, jokers: dict() });

/** Oyuncunun geçerli (rulesFromWeek'ten sonraki) ve sonucu girilmiş joker maçları. */
function settledJokers(model, player) {
  const out = [];
  const byWeek = model.jokers?.[player];
  if (!byWeek || typeof byWeek !== "object") return out;
  const plain = withoutJokers(model);
  for (const wk of Object.keys(byWeek)) {
    const w = Number(wk), i = byWeek[wk];
    if (!Number.isInteger(w) || w < 1 || w > WEEKS || !Number.isInteger(i) || i < 0 || i >= MATCHES_PER_WEEK) continue;
    if (!isComplete(model.results?.[w]?.[i])) continue;            // sonuçsuz joker sayılmaz (gizli olabilir)
    if (!multiplier(model, player, w, i)?.joker) continue;          // kurallar başlamadan önceki hafta: joker etkisiz
    const r = ptsAt(model, player, w, i);
    const points = r ? r.points : 0;
    const plainPts = ptsAt(plain, player, w, i)?.points ?? 0;
    out.push({ week: w, idx: i, points, extra: points - plainPts, hit: points > 0, predicted: !!r });
  }
  return out.sort((a, b) => a.week - b.week);
}

/**
 * Joker karnesi.
 * @returns {{player, used, hits, hitPct:number|null, extraPoints, rank, list:[{week, idx, points, extra, hit, predicted}],
 *   table:[{player, used, hits, hitPct, extraPoints, rank}]}}
 *   used: sonucu girilmiş geçerli joker sayısı; hitPct 0–100 tam sayı; rank: gruptaki sıra (ek puan↓, tutan↓, isim; eşitler aynı).
 */
export function jokerStats(model, player) {
  const table = PLAYERS.map((p) => {
    const list = settledJokers(model, p);
    const hits = list.filter((j) => j.hit).length;
    return {
      player: p, used: list.length, hits,
      hitPct: list.length ? Math.round((hits / list.length) * 100) : null,
      extraPoints: list.reduce((s, j) => s + j.extra, 0), list,
    };
  }).sort((a, b) => b.extraPoints - a.extraPoints || b.hits - a.hits || compareNames(a.player, b.player));
  let prev = null;
  table.forEach((r, k) => {
    const key = `${r.extraPoints}|${r.hits}`;
    r.rank = prev && prev.key === key ? prev.rank : k + 1;
    prev = { key, rank: r.rank };
  });
  const me = table.find((r) => r.player === player) || { used: 0, hits: 0, hitPct: null, extraPoints: 0, rank: null, list: [] };
  return {
    player, used: me.used, hits: me.hits, hitPct: me.hitPct, extraPoints: me.extraPoints, rank: me.rank, list: me.list,
    table: table.map(({ list, ...rest }) => rest),
  };
}

/**
 * Derbi karnesi (iki takım da büyük dörtlüden: scoring.isDerby).
 * @returns {{player, derbies, played, points, base, avg:number|null, baseAvg:number|null, exact, outcome, wrong}}
 *   derbies: sonucu girilmiş derbi sayısı; played: oyuncunun puanlanan derbi tahmini; points çarpanlı, base taban (3/1/0).
 */
export function derbyRecord(model, player) {
  const row = { ...emptyRow(player), derbies: 0 };
  for (const m of chronoMatches(model)) {
    if (!isDerby(m.home, m.away)) continue;
    row.derbies++;
    const r = ptsAt(model, player, m.week, m.idx);
    if (r) addTo(row, r);
  }
  return { ...row, avg: ratio(row.points, row.played), baseAvg: ratio(row.base, row.played) };
}

/**
 * Kafa kafaya hafta galibiyetleri: matrix[i][j] = PLAYERS[i]'nin PLAYERS[j]'yi haftalık puanda geçtiği hafta sayısı.
 * Yalnız ikisinin de oynadığı (playedWeek) kesinleşen/kısmi haftalar sayılır; common[i][j] = ortak hafta. Köşegenler null.
 */
export function pairMatrix(model) {
  const tables = weekTables(model);
  const n = PLAYERS.length;
  const matrix = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? null : 0)));
  const common = matrix.map((r) => [...r]);
  for (const [w, t] of tables) {
    const pts = PLAYERS.map((p) => t.rows.find((r) => r.player === p).points);
    const on = PLAYERS.map((p) => playedWeek(model, p, w));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j || !on[i] || !on[j]) continue;
        common[i][j]++;
        if (pts[i] > pts[j]) matrix[i][j]++;
      }
    }
  }
  return { players: [...PLAYERS], weeks: tables.size, matrix, common };
}

export const ROBOT_PICK = Object.freeze({ home: 1, away: 0 });

/**
 * "Ev sahibi 1-0" diyen robot: her sonuçlu maça 1-0 tahmini, aynı kurallarla (derbi çarpanı dahil), joker yok.
 * Puanı pointsFor ile hesaplanır (robot için geçici, jokersiz bir model kopyası).
 * @returns {{total, base, exact, outcome, wrong, played, weekly:{[hafta]:puan},
 *   table:[{player, total, diff, beats}], beaten:string[]}}  beaten: robotu geçenler (toplam > robot).
 */
export function robotBaseline(model) {
  const ROBOT = PLAYERS[0];   // pointsFor'a geçerli bir oyuncu adı verilir; tahminleri robotunkiyle değiştirilmiş kopyada
  const preds = dict();
  const matches = chronoMatches(model);
  for (const m of matches) ((preds[m.week] ??= dict())[m.idx] = { ...ROBOT_PICK });
  const predictions = dict();
  predictions[ROBOT] = preds;
  const shadow = { ...model, predictions, jokers: dict() };
  const robot = { ...emptyRow("robot"), weekly: dict() };
  for (const m of matches) {
    const r = ptsAt(shadow, ROBOT, m.week, m.idx);
    if (!r) continue;
    addTo(robot, r);
    robot.weekly[m.week] = (robot.weekly[m.week] || 0) + r.points;
  }
  for (const w of resolvedWeeks(model)) robot.weekly[w] ??= 0;
  const tables = weekTables(model);
  const table = PLAYERS.map((p) => {
    let total = 0;
    for (const t of tables.values()) total += t.rows.find((r) => r.player === p).points;
    return { player: p, total, diff: total - robot.points, beats: total > robot.points };
  }).sort((a, b) => b.total - a.total || compareNames(a.player, b.player));
  const { player, points, ...rest } = robot;
  return { total: points, ...rest, table, beaten: table.filter((r) => r.beats).map((r) => r.player) };
}

/**
 * Form trendi: her kesinleşen/kısmi hafta için son `window` haftanın kayan maç başı puanı.
 * @returns {[{week, points, base, played, avg:number|null, baseAvg:number|null}]}
 *   points/base/played o haftanın; avg = son window haftanın puan toplamı / puanlanan maç toplamı (çarpanlı), baseAvg taban.
 */
export function accuracyTrend(model, player, window = 5) {
  const perWeek = new Map(resolvedWeeks(model).map((w) => [w, { week: w, points: 0, base: 0, played: 0 }]));
  for (const m of chronoMatches(model)) {
    const r = ptsAt(model, player, m.week, m.idx);
    const e = perWeek.get(m.week);
    if (!r || !e) continue;
    e.points += r.points; e.base += r.base; e.played++;
  }
  const list = [...perWeek.values()];
  return list.map((e, k) => {
    const win = list.slice(Math.max(0, k - window + 1), k + 1);
    const pts = win.reduce((s, x) => s + x.points, 0);
    const bs = win.reduce((s, x) => s + x.base, 0);
    const pl = win.reduce((s, x) => s + x.played, 0);
    return { ...e, avg: ratio(pts, pl), baseAvg: ratio(bs, pl) };
  });
}

/**
 * Puan dağılımı (sonuçlu maçlar).
 * @returns {{played, missed, byKind:{exact, outcome, wrong}, byPoints:[{points, count}]}}
 *   missed: sonucu girilmiş ama oyuncunun iki taraflı tahmini olmayan maç. byPoints çarpanlı puana göre (artan; 0,1,2,3,4,6,…).
 */
export function pointsDistribution(model, player) {
  const out = { played: 0, missed: 0, byKind: { exact: 0, outcome: 0, wrong: 0 } };
  const pts = new Map();
  for (const m of chronoMatches(model)) {
    const r = ptsAt(model, player, m.week, m.idx);
    if (!r) { out.missed++; continue; }
    out.played++;
    out.byKind[r.kind]++;
    pts.set(r.points, (pts.get(r.points) || 0) + 1);
  }
  out.byPoints = [...pts].map(([points, count]) => ({ points, count })).sort((a, b) => a.points - b.points);
  return out;
}
