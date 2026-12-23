// Geçmiş tahminler ve çok yönlü karşılaştırma (9. tur, SPEC9 B ve D). Saf modül (DOM yok). js/stats.js yeniden dışa açar.
// Puan her zaman scoring.js'ten (weekTable / pointsFor / multiplier); burada yalnız toplanır, sıralanır, eşleştirilir.
//
// GİZLİLİK (SPEC6): kapanmamış hafta (lock.js weekVisible = isWeekClosed) bu dosyadaki HİÇBİR fonksiyondan dönmez.
// 13. iş: "mac" kipinde tek istisna matchPicks: kilitlenen maçın çipleri (yalnız o maç) hafta bitmeden açılır.
// Toplu hesaplar closedModel(model, now) üzerinden yapılır: kapanmamış haftaların tahmini, jokeri ve sonucu çıkarılmış kopya.
//
//   closedWeeks(model, now)              kapanmış haftalar (artan)
//   closedModel(model, now)              yalnız kapanmış haftaların tahmin/joker/sonucunu taşıyan kopya
//   weekMatrix(model, week, now)         hafta matrisi: maç × oyuncu (tahmin, puan, şekil, joker), toplam, sıra, özet
//   matchPicks(model, week, idx, now, viewer)  maç kartı çipleri (izleyen önde); kapanmamış haftada null
//   seasonHeat(model, now)               sezon ısı tablosu: hafta × oyuncu puanı, birinci, grup ortalaması, min/max
//   compareDetail(model, a, b, now)      iki oyuncu: karne, hafta düellosu, kümülatif fark, aynı maça bakış, takım, tarz

import { PLAYERS, WEEKS, MATCHES_PER_WEEK, CLUBS, isWeek, isIdx } from "./data.js";
import {
  isComplete, pointsFor, multiplier, weekTable, resolvedWeeks, isDerbyMatch, rulesActive, fixtureTeams, jokerOf,
  seasonTable,
} from "./scoring.js";
import { weekVisible, closeRule, isLocked } from "./lock.js";
import { isByAdmin } from "./store.js";
import { compareNames, dict } from "./util.js";
import {
  chronoMatches, predOf, ptsAt, ratio, longestStreak, scoredFor, mixOf, favoriteScores, teamTable, weekDone, doneAvg, playedWeek, nobodyKnewIt,
} from "./stats-core.js";
import { jokerStats, derbyRecord } from "./stats-extra.js";

/** Hücre şekilleri: ★ tam · ✓ taraf · ✕ tutmadı · — tahmin yok (0 puan). Sonuç yoksa "". */
export const KIND_MARK = Object.freeze({ exact: "★", outcome: "✓", wrong: "✕", none: "—" });
/** Karşılaştırmada "en farklı takım" için iki oyuncunun da puanlanan en az ortak maçı. */
export const MIN_COMPARE_TEAM_MATCHES = 3;
/** Karşılaştırmada "en çok ayrıştıkları maçlar" listesinin uzunluğu. */
export const DIVERGE_LIMIT = 5;

/** Takımın kısa kodu ("GS"); bilinmeyen takımda ilk 3 harf. */
export const shortCode = (team) => CLUBS[team]?.code ?? String(team ?? "").slice(0, 3).toLocaleUpperCase("tr");

const pct = (n, d) => (d ? Math.round((n / d) * 100) : null);
const scoreText = (e) => (isComplete(e) ? `${e.home}-${e.away}` : "—");
const copyScore = (e) => (isComplete(e) ? { home: e.home, away: e.away } : null);

/** Kapanmış haftalar (artan). */
export function closedWeeks(model, now = Date.now()) {
  const out = [];
  for (let w = 1; w <= WEEKS; w++) if (weekVisible(model, w, now)) out.push(w);
  return out;
}

/**
 * Yalnız kapanmış haftaların tahminini, jokerini ve sonucunu taşıyan sığ kopya (fikstür, son saat, ayarlar aynı).
 * Toplu istatistikler bunun üzerinden hesaplanır: kapanmamış haftadan hiçbir şey sızmaz.
 */
export function closedModel(model, now = Date.now()) {
  const keep = new Set(closedWeeks(model, now));
  const pick = (byWeek) => {
    const out = dict();
    if (byWeek && typeof byWeek === "object") for (const k of Object.keys(byWeek)) if (keep.has(Number(k))) out[k] = byWeek[k];
    return out;
  };
  const perPlayer = (src) => {
    const out = dict();
    if (src && typeof src === "object") for (const p of Object.keys(src)) out[p] = pick(src[p]);
    return out;
  };
  return { ...model, results: pick(model.results), predictions: perPlayer(model.predictions), jokers: perPlayer(model.jokers) };
}

/** Bir oyuncunun bir maçtaki hücresi (hafta kapanmış olmalı; çağıran denetler). */
function cellFor(model, player, week, idx, actual) {
  const pred = predOf(model, player, week, idx);
  const p = actual ? pointsFor(model, player, week, idx) : null;
  const m = multiplier(model, player, week, idx);
  const kind = actual ? (p ? p.kind : "none") : null;
  return {
    player,
    pred: copyScore(pred),
    text: scoreText(pred),
    kind,                                   // "exact"|"outcome"|"wrong"|"none" (tahmin yok/yarım = 0) | null (sonuç yok)
    mark: kind ? KIND_MARK[kind] : "",
    points: actual ? (p ? p.points : 0) : null,
    byAdmin: !!pred && isByAdmin(model, player, week, idx),   // 14. iş: tahmini admin girdi (gruba açık işaret)
    joker: m.joker,                         // etkin joker (kurallar o haftada geçerli)
    mult: m.mult,                           // 1 ya da 2 (derbi ya da joker; derbiye joker konmaz)
  };
}

function matchInfo(model, week, idx) {
  const t = fixtureTeams(model, week, idx) || { home: "", away: "" };
  const homeCode = shortCode(t.home), awayCode = shortCode(t.away);
  const derby = isDerbyMatch(model, week, idx);
  return {
    week, idx, home: t.home, away: t.away, homeCode, awayCode, label: `${homeCode}–${awayCode}`,
    actual: copyScore(model.results?.[week]?.[idx]),
    derby, derbyActive: derby && rulesActive(model, week),
    kickoff: model.fixtures?.[week]?.[idx]?.kickoff || null,
  };
}

/**
 * Hafta matrisi (Puan > Haftalar). Kapanmamış ya da geçersiz haftada null.
 * @returns {null | {
 *   week, resolved, total: 9, final, players: string[], nav: {prev: number|null, next: number|null},
 *   rows: [{week, idx, home, away, homeCode, awayCode, label: "GS–FB", actual: {home, away}|null, derby, derbyActive, kickoff,
 *           predictors, known, exact,
 *           cells: [{player, pred: {home, away}|null, text: "2-1"|"—", kind, mark: "★"|"✓"|"✕"|"—"|"", points: number|null,
 *                    joker: boolean, mult: number}]}],      cells PLAYERS sırasıyla (sütunlar)
 *   totals: [{player, joined: boolean (o hafta en az bir tam tahmini var; yoksa arayüz "—", sırasız), points, exact, outcome, wrong, played, missed, rank, joker: idx|null}],   PLAYERS sırasıyla (alt satır;
 *            joker etkin olan: derbideki eski kayıt null)
 *   summary: {winners: string[], winnerPoints: number,
 *             mostKnown: null | {idx, label, known, exact, predictors},
 *             nobodyKnew: [{idx, label, predictors}]}
 * }}
 *   kind: sonuç yoksa null; sonuç var tahmin yok/yarımsa "none" (0 puan, soluk). joker hücresi: joker=true, "×{mult}".
 *   winners: en yüksek puanı (> 0) alanlar (weeksWon kuralı). mostKnown: tarafı en çok kişinin bildiği maç (eşitlikte daha çok
 *   tam skor, sonra sıra). nobodyKnew: sonucu girilmiş, en az 3 kişinin tahmin edip hiçbirinin tarafı bilemediği maçlar (Rekorlar ile aynı kural).
 */
export function weekMatrix(model, week, now = Date.now()) {
  if (!isWeek(week) || !weekVisible(model, week, now)) return null;
  const t = weekTable(model, week);
  const rows = [];
  const missed = new Map(PLAYERS.map((p) => [p, 0]));
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const info = matchInfo(model, week, i);
    const cells = PLAYERS.map((p) => cellFor(model, p, week, i, info.actual));
    let predictors = 0, known = 0, exact = 0;
    for (const c of cells) {
      if (c.pred) predictors++;
      if (c.kind === "exact") { exact++; known++; } else if (c.kind === "outcome") known++;
      if (c.kind === "none") missed.set(c.player, missed.get(c.player) + 1);
    }
    rows.push({ ...info, predictors, known, exact, cells });
  }
  const byPlayer = new Map(t.rows.map((r) => [r.player, r]));
  const active = rulesActive(model, week);
  // derbideki eski joker sayılmaz (10. tur: derbiye joker konmaz; scoring.js de çarpmaz)
  const effectiveJoker = (m, p, w) => { const j = jokerOf(m, p, w); return j !== null && isDerbyMatch(m, w, j) ? null : j; };
  const totals = PLAYERS.map((p) => {
    const r = byPlayer.get(p);
    return {
      player: p, joined: playedWeek(model, p, week), points: r.points, exact: r.exact, outcome: r.outcome, wrong: r.wrong, played: r.played,
      missed: missed.get(p), rank: r.rank, joker: active ? effectiveJoker(model, p, week) : null,
    };
  });
  const top = t.rows.length ? t.rows[0].points : 0;
  const winners = top > 0 ? t.rows.filter((r) => r.points === top).map((r) => r.player) : [];
  let mostKnown = null;
  for (const r of rows) {
    if (!r.actual || r.known === 0) continue;
    if (!mostKnown || r.known > mostKnown.known || (r.known === mostKnown.known && r.exact > mostKnown.exact)) mostKnown = r;
  }
  const visible = closedWeeks(model, now);
  const k = visible.indexOf(week);
  return {
    week, resolved: t.resolved, total: MATCHES_PER_WEEK, final: t.resolved === MATCHES_PER_WEEK,
    players: [...PLAYERS],
    nav: { prev: k > 0 ? visible[k - 1] : null, next: k >= 0 && k < visible.length - 1 ? visible[k + 1] : null },
    rows, totals,
    summary: {
      winners, winnerPoints: top,
      mostKnown: mostKnown
        ? { idx: mostKnown.idx, label: mostKnown.label, known: mostKnown.known, exact: mostKnown.exact, predictors: mostKnown.predictors }
        : null,
      nobodyKnew: rows.filter((r) => r.actual && nobodyKnewIt(r))
        .map((r) => ({ idx: r.idx, label: r.label, predictors: r.predictors })),
    },
  };
}

/**
 * Maç kartında "herkesin tahmini" çipleri (kapanmış hafta). Kapanmamış hafta / geçersiz maç: null.
 * 13. iş: "mac" kipinde (her maç ayrı kapanır) maç kilitlenince o maçın çipleri açılır (hafta bitmeden; SQL predictions_read).
 * cells: weekMatrix hücreleriyle aynı biçim; viewer (oyuncuysa) önde, kalanlar PLAYERS sırasıyla.
 * @returns {null | {week, idx, actual: {home, away}|null, cells: [...]}}
 */
export function matchPicks(model, week, idx, now = Date.now(), viewer = null) {
  if (!isWeek(week) || !isIdx(idx)) return null;
  const open = closeRule(model).mode === "mac" ? isLocked(model, week, idx, now) : weekVisible(model, week, now);
  if (!open) return null;
  const actual = copyScore(model.results?.[week]?.[idx]);
  const order = PLAYERS.includes(viewer) ? [viewer, ...PLAYERS.filter((p) => p !== viewer)] : [...PLAYERS];
  return { week, idx, actual, cells: order.map((p) => cellFor(model, p, week, idx, actual)) };
}

/**
 * Sezon ısı tablosu (Puan > Haftalar üstü). Yalnız kapanmış ve en az bir sonucu girilmiş haftalar; en yeni üstte.
 * @returns {{players: string[],
 *   weeks: [{week, resolved, final, top: number, winners: string[], avg: number|null,
 *            cells: [{player, joined: boolean, points, exact, rank, winner: boolean}]}],    cells PLAYERS sırasıyla
 *   min: number|null, max: number|null}}
 *   avg: o hafta oynayanların ortalaması (playedWeek; kimse oynamadıysa null). joined false: arayüz "—" yazar. winner: en yüksek puan (> 0). min/max: bitmiş haftalarda oynayanların hücreleri
 *   (sıralı skala; süren hafta ölçeği daraltmasın). final: hafta bitti (stats-core.weekDone; ertelenen maç haftayı açık tutmaz).
 */
export function seasonHeat(model, now = Date.now()) {
  const vm = closedModel(model, now);
  const weeks = [];
  let min = null, max = null;
  let anyMin = null, anyMax = null;
  for (const w of resolvedWeeks(vm).reverse()) {
    const t = weekTable(vm, w);
    const top = t.rows[0].points;
    const final = weekDone(vm, w);
    const byPlayer = new Map(t.rows.map((r) => [r.player, r]));
    const cells = PLAYERS.map((p) => {
      const r = byPlayer.get(p);
      const joined = playedWeek(vm, p, w);
      const cell = { player: p, joined, points: r.points, exact: r.exact, rank: r.rank, winner: top > 0 && r.points === top };
      if (!joined) return cell;
      if (anyMin === null || r.points < anyMin) anyMin = r.points;
      if (anyMax === null || r.points > anyMax) anyMax = r.points;
      if (final && (min === null || r.points < min)) min = r.points;
      if (final && (max === null || r.points > max)) max = r.points;
      return cell;
    });
    const on = cells.filter((c) => c.joined);
    weeks.push({
      week: w, resolved: t.resolved, final, top,
      winners: cells.filter((c) => c.winner).map((c) => c.player),
      avg: ratio(on.reduce((s, c) => s + c.points, 0), on.length),
      cells,
    });
  }
  if (min === null) { min = anyMin; max = anyMax; }      // bitmiş hafta yoksa bütün hücreler
  return { players: [...PLAYERS], weeks, min, max };
}

// ---------- karşılaştırma ----------

/** better(a, b): "a" | "b" | null (eşit ya da karşılaştırılamaz). dir: +1 büyük iyi, −1 küçük iyi. */
function better(va, vb, dir = 1) {
  if (va === null || va === undefined || vb === null || vb === undefined || va === vb) return null;
  return (va - vb) * dir > 0 ? "a" : "b";
}

/** Bir oyuncunun karne değerleri (vm: closedModel). */
function cardSide(vm, season, player, matches) {
  const row = season.rows.find((r) => r.player === player);
  const weeks = season.weeks;
  let bestWeek = null;
  for (const w of weeks) if (playedWeek(vm, player, w) && (!bestWeek || row.weekly[w] > bestWeek.points)) bestWeek = { week: w, points: row.weekly[w] };
  let missed = 0;
  for (const m of matches) if (!isComplete(predOf(vm, player, m.week, m.idx))) missed++;
  const j = jokerStats(vm, player);
  const d = derbyRecord(vm, player);
  const scored = scoredFor(vm, player, matches);
  const goals = (e) => e.home + e.away;
  const mix = mixOf(scored.map((x) => x.pred));
  return {
    total: row.total, played: row.played, exact: row.exact, outcome: row.outcome,
    exactPct: pct(row.exact, row.played), sidePct: pct(row.exact + row.outcome, row.played),
    missed, avgWeek: doneAvg(vm, player, row.weekly, weeks), bestWeek,
    streak: longestStreak(vm, player, matches), weeksWon: row.weeksWon,
    joker: { used: j.used, hits: j.hits, extra: j.extraPoints },
    derby: { played: d.played, points: d.points },
    optimism: {
      matches: scored.length,
      predGoals: ratio(scored.reduce((s, x) => s + goals(x.pred), 0), scored.length),
      actualGoals: ratio(scored.reduce((s, x) => s + goals(x.m.actual), 0), scored.length),
    },
    bias: { matches: scored.length, counts: mix.counts, rates: mix.rates },
  };
}

const optimismGap = (o) => (o.predGoals === null ? null : Math.abs(o.predGoals - o.actualGoals));

/** Tahmin tarzı: en sık 3 skor ve ortalama tahmin gol (kapanmış haftalardaki bütün iki taraflı tahminler). */
function styleOf(vm, player, now) {
  const fav = favoriteScores(vm, player, now, 3);
  let n = 0, g = 0;
  for (const wk of Object.keys(vm.predictions?.[player] || {})) {
    const byIdx = vm.predictions[player][wk];
    for (const ik of Object.keys(byIdx || {})) {
      const e = byIdx[ik];
      if (!isComplete(e)) continue;
      n++; g += e.home + e.away;
    }
  }
  return { top: fav.top, total: fav.total, avgGoals: ratio(g, n) };
}

/**
 * İki oyuncunun çok yönlü karşılaştırması (Karşılaştır). Yalnız kapanmış haftalar. Geçersiz/aynı oyuncu: null.
 * @returns {null | {a, b, weeks: number[],
 *   card: [{key, label, a, b, better: "a"|"b"|null}],
 *       key: points · exact {count, pct} · sidePct · missed (az iyi) · avgWeek · bestWeek {week, points}|null · streak ·
 *            weeksWon · joker {used, hits, extra} (extra) · derby {played, points} (points) ·
 *            optimism {matches, predGoals, actualGoals} (gerçeğe yakın iyi) · bias {matches, counts, rates{home,draw,away}} (better null)
 *   duel: {won, drawn, lost, weeks: [{week, a, b, diff}], common, maxAbs},      won/lost A'nın gözünden (G-B-M); diff = a − b;
 *         yalnız ikisinin de oynadığı haftalar (common = sayısı). scoring.headToHead (bütün haftalar) değişmedi, burada kullanılmaz
 *   gap: {series: [{week, diff, lead: "a"|"b"|null}], min, max, spans: [{lead, from, to}]},   kümülatif a − b, bütün haftalar (son değer = toplam puan farkı)
 *   same: {common, sameScore: {count, pct}, sameSide: {count, pct}, bothExact,
 *          diverged: [{week, idx, home, away, homeCode, awayCode, label, actual, derby, winner: "a"|"b",
 *                      a: {pred, text, kind, points}, b: {...}}], divergedCount},
 *   teams: [{team, code, matches, a, b, diff, leader: "a"|"b"}],        en çok 3; a/b maç başı puan (ortak maçlar)
 *   style: {a: {top: [{score, count}], total, avgGoals}, b: {...}}
 * }}
 *   same: ikisinin de iki taraflı tahmini olan, sonucu girilmiş maçlar (common); pct 0–100 tam sayı.
 *   diverged: biri tam bildi, öbürü ters taraf; puan farkı büyük olan önce, eşitlikte yeni maç önce; en çok 5.
 */
export function compareDetail(model, a, b, now = Date.now()) {
  if (!PLAYERS.includes(a) || !PLAYERS.includes(b) || a === b) return null;
  const vm = closedModel(model, now);
  const season = seasonTable(vm);
  const matches = chronoMatches(vm);
  const A = cardSide(vm, season, a, matches), B = cardSide(vm, season, b, matches);

  const card = [
    { key: "points", label: "Puan", a: A.total, b: B.total, better: better(A.total, B.total) },
    { key: "exact", label: "Tam skor", a: { count: A.exact, pct: A.exactPct }, b: { count: B.exact, pct: B.exactPct }, better: better(A.exact, B.exact) },
    { key: "sidePct", label: "Doğru taraf", a: A.sidePct, b: B.sidePct, better: better(A.sidePct, B.sidePct) },
    { key: "missed", label: "Tahminsiz", a: A.missed, b: B.missed, better: better(A.missed, B.missed, -1) },
    { key: "avgWeek", label: "Ort/hafta", a: A.avgWeek, b: B.avgWeek, better: better(A.avgWeek, B.avgWeek) },
    { key: "bestWeek", label: "En iyi hafta", a: A.bestWeek, b: B.bestWeek, better: better(A.bestWeek?.points, B.bestWeek?.points) },
    { key: "streak", label: "En uzun seri", a: A.streak, b: B.streak, better: better(A.streak, B.streak) },
    { key: "weeksWon", label: "Hafta birinciliği", a: A.weeksWon, b: B.weeksWon, better: better(A.weeksWon, B.weeksWon) },
    { key: "joker", label: "Joker", a: A.joker, b: B.joker, better: better(A.joker.extra, B.joker.extra) },
    { key: "derby", label: "Derbi puanı", a: A.derby, b: B.derby, better: better(A.derby.points, B.derby.points) },
    { key: "optimism", label: "İyimserlik", a: A.optimism, b: B.optimism, better: better(optimismGap(A.optimism), optimismGap(B.optimism), -1) },
    { key: "bias", label: "Ev sahibi eğilimi", a: A.bias, b: B.bias, better: null },
  ];

  // hafta düellosu ve kümülatif fark
  const wa = season.rows.find((r) => r.player === a).weekly, wb = season.rows.find((r) => r.player === b).weekly;
  const allWeeks = season.weeks.map((w) => ({ week: w, a: wa[w], b: wb[w], diff: wa[w] - wb[w] }));
  const duelWeeks = allWeeks.filter((x) => playedWeek(vm, a, x.week) && playedWeek(vm, b, x.week));
  const lead = (d) => (d > 0 ? "a" : d < 0 ? "b" : null);
  let run = 0, min = 0, max = 0;
  const series = allWeeks.map((x) => {
    run += x.diff;
    if (run < min) min = run;
    if (run > max) max = run;
    return { week: x.week, diff: run, lead: lead(run) };
  });
  const spans = [];
  for (const s of series) {
    const last = spans[spans.length - 1];
    if (last && last.lead === s.lead) last.to = s.week;
    else spans.push({ lead: s.lead, from: s.week, to: s.week });
  }

  // aynı maça bakış
  let common = 0, sameScore = 0, sameSide = 0, bothExact = 0;
  const diverged = [];
  const teamAcc = new Map();
  for (const m of matches) {
    const pa = predOf(vm, a, m.week, m.idx), pb = predOf(vm, b, m.week, m.idx);
    if (!isComplete(pa) || !isComplete(pb)) continue;
    common++;
    if (pa.home === pb.home && pa.away === pb.away) sameScore++;
    const sa = Math.sign(pa.home - pa.away), sb = Math.sign(pb.home - pb.away);
    if (sa === sb) sameSide++;
    const ra = ptsAt(vm, a, m.week, m.idx), rb = ptsAt(vm, b, m.week, m.idx);
    if (ra.kind === "exact" && rb.kind === "exact") bothExact++;
    if ((ra.kind === "exact" && rb.kind === "wrong") || (rb.kind === "exact" && ra.kind === "wrong")) {
      const info = matchInfo(vm, m.week, m.idx);
      diverged.push({
        week: m.week, idx: m.idx, home: info.home, away: info.away, homeCode: info.homeCode, awayCode: info.awayCode,
        label: info.label, actual: info.actual, derby: info.derby,
        winner: ra.kind === "exact" ? "a" : "b",
        a: { pred: copyScore(pa), text: scoreText(pa), kind: ra.kind, points: ra.points },
        b: { pred: copyScore(pb), text: scoreText(pb), kind: rb.kind, points: rb.points },
        _gap: Math.abs(ra.points - rb.points), _order: diverged.length,
      });
    }
    for (const team of [m.home, m.away]) {
      const t = teamAcc.get(team) || { team, matches: 0, a: 0, b: 0 };
      t.matches++; t.a += ra.points; t.b += rb.points;
      teamAcc.set(team, t);
    }
  }
  diverged.sort((x, y) => y._gap - x._gap || y._order - x._order);
  const divergedTop = diverged.slice(0, DIVERGE_LIMIT).map(({ _gap, _order, ...rest }) => rest);

  const teams = [...teamAcc.values()]
    .filter((t) => t.matches >= MIN_COMPARE_TEAM_MATCHES && t.a !== t.b)
    .map((t) => ({ team: t.team, code: shortCode(t.team), matches: t.matches, a: t.a / t.matches, b: t.b / t.matches,
      diff: (t.a - t.b) / t.matches, leader: t.a > t.b ? "a" : "b" }))
    .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff) || y.matches - x.matches || compareNames(x.team, y.team))
    .slice(0, 3);

  return {
    a, b, weeks: season.weeks,
    card,
    duel: {
      won: duelWeeks.filter((x) => x.diff > 0).length, drawn: duelWeeks.filter((x) => x.diff === 0).length,
      lost: duelWeeks.filter((x) => x.diff < 0).length, weeks: duelWeeks, common: duelWeeks.length,
      maxAbs: duelWeeks.reduce((s, x) => Math.max(s, Math.abs(x.diff)), 0),
    },
    gap: { series, min, max, spans },
    same: {
      common, sameScore: { count: sameScore, pct: pct(sameScore, common) }, sameSide: { count: sameSide, pct: pct(sameSide, common) },
      bothExact, diverged: divergedTop, divergedCount: diverged.length,
    },
    teams,
    style: { a: styleOf(vm, a, now), b: styleOf(vm, b, now) },
  };
}

/** Puan tablosu satır ayrıntısında en iyi/en kötü takım için en az maç (SPEC9 C). */
export const MIN_DETAIL_TEAM_MATCHES = 3;

/**
 * Oyuncunun en iyi ve en kötü takımı: maç başı puan (çarpanlı), en az MIN_DETAIL_TEAM_MATCHES puanlanan maç.
 * Sonuçlu maçlar (sonuç = maç kilitli). @returns {{best: T|null, worst: T|null}}  T = {team, code, matches, points, avg}
 */
export function teamExtremes(model, player) {
  const teams = teamTable(model, player, chronoMatches(model)).filter((t) => t.matches >= MIN_DETAIL_TEAM_MATCHES)
    .map((t) => ({ team: t.team, code: shortCode(t.team), matches: t.matches, points: t.points, avg: t.avg }));
  const best = [...teams].sort((x, y) => y.avg - x.avg || y.matches - x.matches || compareNames(x.team, y.team))[0] || null;
  const worst = [...teams].sort((x, y) => x.avg - y.avg || y.matches - x.matches || compareNames(x.team, y.team))[0] || null;
  return { best, worst: worst && best && worst.team !== best.team ? worst : null };
}
