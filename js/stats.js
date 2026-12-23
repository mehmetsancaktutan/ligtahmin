// İstatistik ve rozetler. Saf modül (DOM yok). Puan kuralı scoring.js'ten gelir, burada yeniden tanımlanmaz.
// Yalnız kilitli maçlar sayılır: başkasının istatistiği, henüz gizli tahminlerini sızdırmaz.

import { PLAYERS, WEEKS, MATCHES_PER_WEEK, CLUBS, playerTeam } from "./data.js";
import {
  matchKind, isComplete, isDerby, seasonTable, seasonTableFor, weekTable, resolvedWeeks, resolvedCount, rulesActive,
} from "./scoring.js";
import { jokerStats, derbyRecord } from "./stats-extra.js";
import { teamExtremes } from "./stats-history.js";
import { isLocked } from "./lock.js";
import { compareNames } from "./util.js";
import {
  chronoMatches, matchCrowd, ptsAt, predOf, sideOf, rankRows, weekTables, percents, ratio,
  longestStreak, teamTable, scoredFor, mixOf, favoriteScores, doneAvg, playedWeek, nobodyKnewIt, everyoneKnewIt,
} from "./stats-core.js";

export { chronoMatches, MIN_CROWD, homeAwayBias, favoriteScores, weekDone, playedWeek, percents } from "./stats-core.js";
export * from "./stats-extra.js";
export * from "./stats-season.js";
export * from "./stats-history.js";

export const BIG_FOUR = Object.freeze(["Galatasaray", "Fenerbahçe", "Beşiktaş", "Trabzonspor"]);
export const MIN_TEAM_MATCHES = 4;
/** "En düşük hafta" rekoru: o haftada en az bu kadar puanlanan tahmini olanlar yarışır. */
export const MIN_WEEK_PICKS = 5;

/** En sık verilen skor (yalnız kilitli maçlardaki tahminler). */
function favouriteScore(model, player, now) {
  const counts = new Map();
  let total = 0;
  const weeks = model.predictions[player] || {};
  for (const wk of Object.keys(weeks)) {
    const w = Number(wk);
    for (const ik of Object.keys(weeks[wk])) {
      const i = Number(ik);
      const p = weeks[wk][ik];
      if (!isComplete(p) || !isLocked(model, w, i, now)) continue;
      const key = `${p.home}-${p.away}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      total++;
    }
  }
  let best = null;
  for (const [score, n] of counts) {
    if (!best || n > best.count || (n === best.count && score < best.score)) best = { score, count: n };
  }
  return best ? { ...best, total } : null;
}

/** 9 maçın hepsi kilitli ve 9'unda da tam tahmin olan haftalardan en uzun ardışık dizi. */
function fullWeeksRun(model, player, now) {
  let best = 0, cur = 0;
  for (let w = 1; w <= WEEKS; w++) {
    let full = true;
    for (let i = 0; i < MATCHES_PER_WEEK && full; i++) {
      full = isLocked(model, w, i, now) && isComplete(model.predictions[player]?.[w]?.[i]);
    }
    if (full) { cur++; if (cur > best) best = cur; } else cur = 0;
  }
  return best;
}

export const BADGES = Object.freeze([
  { id: "kahin", name: "Kâhin", rule: "Bir haftada 3+ tam skor" },
  { id: "seri", name: "Seri", rule: "8 maç üst üste puan" },
  { id: "derbi", name: "Derbi Ustası", rule: "Derbide tam skor" },
  { id: "haftanin-adami", name: "Haftanın Adamı", rule: "1 hafta birinciliği" },
  { id: "ucleme", name: "Üçleme", rule: "3 hafta birinciliği" },
  { id: "tek-basina", name: "Tek Başına", rule: "Tarafı bilen tek kişi" },
  { id: "eksiksiz", name: "Eksiksiz", rule: "5 hafta üst üste 9/9" },
]);

/**
 * Bir oyuncunun istatistiği.
 * @returns {{player, total, played, exact, outcome, wrong, exactPct, sidePct, weeksWon, streak,
 *   bestTeam, worstTeam, favourite, badges: [{id,name,rule,earned,detail}]}}
 *   exactPct / sidePct: 0–100 tam sayı ya da null (puanlanan maç yoksa). sidePct tam skorları da sayar.
 */
export function playerStats(model, player, now = Date.now()) {
  const season = seasonTable(model);
  const row = season.rows.find((r) => r.player === player) ||
    { total: 0, played: 0, exact: 0, outcome: 0, wrong: 0, weeksWon: 0 };
  const matches = chronoMatches(model);
  const pct = (n) => (row.played ? Math.round((n / row.played) * 100) : null);

  const teams = teamTable(model, player, matches).filter((t) => t.matches >= MIN_TEAM_MATCHES);
  const byBest = [...teams].sort((a, b) => b.avg - a.avg || b.matches - a.matches || a.team.localeCompare(b.team, "tr"));
  const byWorst = [...teams].sort((a, b) => a.avg - b.avg || b.matches - a.matches || a.team.localeCompare(b.team, "tr"));
  const bestTeam = byBest[0] || null;
  const worstTeam = byWorst[0] && byWorst[0] !== bestTeam ? byWorst[0] : null;

  const streak = longestStreak(model, player, matches);

  // rozetler
  let kahin = null;
  for (const w of resolvedWeeks(model)) {
    const r = weekTable(model, w).rows.find((x) => x.player === player);
    if (r && r.exact >= 3 && (!kahin || r.exact > kahin.exact)) kahin = { week: w, exact: r.exact };
  }
  let derbi = null, alone = null;
  for (const m of matches) {
    const pred = model.predictions[player]?.[m.week]?.[m.idx];
    const kind = matchKind(pred, m.actual);
    if (kind === "exact" && !derbi && isDerby(m.home, m.away)) derbi = m;
    if (!alone && (kind === "exact" || kind === "outcome")) {
      const side = sideOf(m.actual);
      const others = PLAYERS.filter((p) => p !== player).some((p) => {
        const o = model.predictions[p]?.[m.week]?.[m.idx];
        return isComplete(o) && sideOf(o) === side;
      });
      if (!others) alone = m;
    }
  }
  const fullRun = fullWeeksRun(model, player, now);
  const vs = (m) => `${m.week}. hafta · ${m.home} – ${m.away}`;
  const earned = {
    "kahin": kahin ? `${kahin.week}. hafta · ${kahin.exact} tam skor` : null,
    "seri": streak >= 8 ? `${streak} maç` : null,
    "derbi": derbi ? vs(derbi) : null,
    "haftanin-adami": row.weeksWon >= 1 ? `${row.weeksWon} kez` : null,
    "ucleme": row.weeksWon >= 3 ? `${row.weeksWon} kez` : null,
    "tek-basina": alone ? vs(alone) : null,
    "eksiksiz": fullRun >= 5 ? `${fullRun} hafta` : null,
  };
  const badges = BADGES.map((b) => ({ ...b, earned: earned[b.id] !== null, detail: earned[b.id] }));

  return {
    player,
    total: row.total, played: row.played, exact: row.exact, outcome: row.outcome, wrong: row.wrong,
    exactPct: pct(row.exact), sidePct: pct(row.exact + row.outcome),
    weeksWon: row.weeksWon, streak, fullRun,
    bestTeam, worstTeam, favourite: favouriteScore(model, player, now),
    badges,
  };
}

// =====================================================================================================
// 4. tur — istatistik motoru (A). Puan her zaman scoring.js'ten (weekTable / pointsFor), burada hesaplanmaz.
// =====================================================================================================

/**
 * Sezon puan yarışı: yalnız kesinleşen/kısmi haftalar (resolvedWeeks).
 * @returns {{weeks:number[], series:[{player, id, weekly:number[], cumulative:number[], rank:number[],
 *   exact:number[], played:number[], joined:boolean[]}]}}   joined: o hafta oynadı mı (playedWeek)
 *   Diziler weeks ile hizalı. id = oyuncu sırası (1..7, grafik rengi buna sabit bağlı).
 *   rank: o haftaya kadarki toplamla sıra (puan↓, tam↓, taraf↓, isim; eşitler aynı sırayı alır — seasonTable ile aynı).
 */
export function seasonRace(model) {
  const tables = weekTables(model);
  const weeks = [...tables.keys()];
  const series = PLAYERS.map((player, k) => ({
    player, id: k + 1, weekly: [], cumulative: [], rank: [], exact: [], played: [], joined: [],
  }));
  const run = PLAYERS.map((player) => ({ player, points: 0, exact: 0, outcome: 0 }));
  for (const w of weeks) {
    const rows = tables.get(w).rows;
    PLAYERS.forEach((p, k) => {
      const r = rows.find((x) => x.player === p);
      const s = series[k], acc = run[k];
      acc.points += r.points; acc.exact += r.exact; acc.outcome += r.outcome;
      s.weekly.push(r.points);
      s.cumulative.push(acc.points);
      s.exact.push(r.exact);
      s.played.push(r.played);
      s.joined.push(playedWeek(model, p, w));
    });
    const ranked = rankRows(run.map((a) => ({ ...a })));
    for (const r of ranked) series[PLAYERS.indexOf(r.player)].rank.push(r.rank);
  }
  return { weeks, series };
}

/** Değeri en iyi olan(lar)ı toplar. better(a,b) > 0 ise a daha iyi. */
function bestOf(items, valueOf, better) {
  let best = null, entries = [];
  for (const it of items) {
    const v = valueOf(it);
    if (v === null || v === undefined) continue;
    const c = best === null ? 1 : better(v, best);
    if (c > 0) { best = v; entries = [it]; }
    else if (c === 0) entries.push(it);
  }
  return best === null ? null : { value: best, entries };
}
const higher = (a, b) => Math.sign(a - b);
const lower = (a, b) => Math.sign(b - a);

/** Oyuncunun kronolojik en uzun "üst üste puan" serisi ve başı-sonu. Tahminsiz maç seriyi bozar. */
function streakRun(model, player, matches) {
  let best = { length: 0, from: null, to: null };
  let cur = 0, start = null;
  for (const m of matches) {
    const r = ptsAt(model, player, m.week, m.idx);
    if (r && r.points > 0) {
      if (cur === 0) start = m;
      cur++;
      if (cur > best.length) best = { length: cur, from: { week: start.week, idx: start.idx }, to: { week: m.week, idx: m.idx } };
    } else cur = 0;
  }
  return best;
}

const matchRef = (c) => ({ week: c.week, idx: c.idx, home: c.home, away: c.away, actual: c.actual,
  predictors: c.predictors, known: c.known, exact: c.exact });

/**
 * Rekorlar. Her alan null olabilir (veri yoksa). Eşitlikte hepsi `entries`/`matches` içinde.
 * - highestWeek  {points, entries:[{player, week}]}          en yüksek hafta puanı (çarpanlı)
 * - longestStreak {length, entries:[{player, from:{week,idx}, to:{week,idx}}]}  en uzun üst üste puan serisi
 * - mostExactWeek {exact, entries:[{player, week}]}           bir haftada en çok tam skor
 * - worstWeek    {points, entries:[{player, week, played}]}   en az puan (o haftada en az 5 puanlanan tahmini olanlar)
 * - everyoneKnew [maç]   tahmin eden herkes tarafı (ya da tam skoru) bildi, en az MIN_CROWD (3) tahmin
 * - nobodyKnew   [maç]   tahmin eden ≥3 kişiden hiçbiri tarafı bilemedi
 * - mostExactMatch {count, matches:[maç]}                    en çok tam skor alınan maç
 * - longestLead  {weeks, entries:[{player, fromWeek, toWeek}]}  en uzun liderlik (üst üste hafta, sıra 1; eşit lider de sayılır)
 * - biggestClimb {places, entries:[{player, fromWeek, toWeek, fromRank, toRank}]}  iki ardışık hafta arasında en büyük yükseliş
 * maç = {week, idx, home, away, actual, predictors, known, exact} (kronolojik).
 */
export function records(model) {
  const race = seasonRace(model);
  const weekCells = [];
  for (const s of race.series) {
    race.weeks.forEach((w, k) => weekCells.push({ player: s.player, week: w, points: s.weekly[k], exact: s.exact[k], played: s.played[k] }));
  }
  const pick = (r, key, map) => (r ? { [key]: r.value, entries: r.entries.map(map) } : null);
  const pw = (c) => ({ player: c.player, week: c.week });

  const hi = bestOf(weekCells, (c) => (c.points > 0 ? c.points : null), higher);
  const ex = bestOf(weekCells, (c) => (c.exact > 0 ? c.exact : null), higher);
  const lo = bestOf(weekCells, (c) => (c.played >= MIN_WEEK_PICKS ? c.points : null), lower);

  const matches = chronoMatches(model);
  const streaks = PLAYERS.map((p) => ({ player: p, ...streakRun(model, p, matches) }));
  const st = bestOf(streaks, (s) => (s.length > 0 ? s.length : null), higher);

  const crowds = matches.map((m) => matchCrowd(model, m));
  const everyoneKnew = crowds.filter(everyoneKnewIt).map(matchRef);
  const nobodyKnew = crowds.filter(nobodyKnewIt).map(matchRef);
  const mx = bestOf(crowds, (c) => (c.exact > 0 ? c.exact : null), higher);

  // liderlik ve yükseliş: sıra geçmişinden
  const leads = [], climbs = [];
  for (const s of race.series) {
    let run = 0, from = null;
    s.rank.forEach((r, k) => {
      if (r === 1) {
        if (run === 0) from = race.weeks[k];
        run++;
        leads.push({ player: s.player, weeks: run, fromWeek: from, toWeek: race.weeks[k] });
      } else run = 0;
      if (k > 0) climbs.push({ player: s.player, places: s.rank[k - 1] - r, fromWeek: race.weeks[k - 1], toWeek: race.weeks[k], fromRank: s.rank[k - 1], toRank: r });
    });
  }
  // bir liderlik serisinin ara adımları da listede; bestOf yalnız en uzunları tutar (aynı uzunlukta iki ayrı seri eşitliktir)
  const ld = bestOf(leads, (l) => l.weeks, higher);
  const cl = bestOf(climbs, (c) => (c.places > 0 ? c.places : null), higher);

  return {
    highestWeek: pick(hi, "points", pw),
    longestStreak: pick(st, "length", (s) => ({ player: s.player, from: s.from, to: s.to })),
    mostExactWeek: pick(ex, "exact", pw),
    worstWeek: pick(lo, "points", (c) => ({ player: c.player, week: c.week, played: c.played })),
    everyoneKnew,
    nobodyKnew,
    mostExactMatch: mx ? { count: mx.value, matches: mx.entries.map(matchRef) } : null,
    longestLead: pick(ld, "weeks", (l) => ({ player: l.player, fromWeek: l.fromWeek, toWeek: l.toWeek })),
    biggestClimb: pick(cl, "places", (c) => ({ player: c.player, fromWeek: c.fromWeek, toWeek: c.toWeek, fromRank: c.fromRank, toRank: c.toRank })),
  };
}

/** Oyuncu takımı kodu -> taraftarı olduğu kulüp (tr: yok). */
export const FAN_TEAM = Object.freeze({ gs: "Galatasaray", bjk: "Beşiktaş", fb: "Fenerbahçe", ts: "Trabzonspor", tr: null });
/** Takım haritasında maç başı puan için en az maç. */
export const MIN_GRID_MATCHES = 2;

/**
 * Oyuncu profili: playerStats özeti + ayrıntılar.
 * - teamGrid: 18 takım (ada göre) [{team, matches, points, base, avg|null}] — avg = maç başı puan (çarpanlı), en az 2 maç yoksa null.
 * - fanLens: null (tr) ya da {team, teamMatches, teamAvg, overallMatches, overallAvg, winPredRate, winActualRate}
 *     (oranlar 0–1; aynı maçlar: oyuncunun o takımın maçlarında puanlanan tahminleri).
 * - optimism: {matches, predGoals, actualGoals} — maç başı toplam gol, aynı maçlar (null: maç yok).
 * - outcomeMix: {matches, pred:{counts, rates}, actual:{counts, rates}} — 1/X/2 = home/draw/away, aynı maçlar.
 * - favoriteScores: {total, top:[{score, count}]} en sık 3 skor (kilitli maçlar).
 */
export function playerProfile(model, player, now = Date.now()) {
  const base = playerStats(model, player, now);
  const matches = chronoMatches(model);
  const scored = scoredFor(model, player, matches);

  const grid = new Map(Object.keys(CLUBS).map((t) => [t, { team: t, matches: 0, points: 0, base: 0 }]));
  for (const { m, r } of scored) {
    for (const t of [m.home, m.away]) {
      const g = grid.get(t);
      if (!g) continue;
      g.matches++; g.points += r.points; g.base += r.base;
    }
  }
  const teamGrid = [...grid.values()]
    .map((g) => ({ ...g, avg: g.matches >= MIN_GRID_MATCHES ? g.points / g.matches : null }))
    .sort((a, b) => compareNames(a.team, b.team));

  const totalPts = scored.reduce((s, x) => s + x.r.points, 0);
  const fanTeam = FAN_TEAM[playerTeam(player)] ?? null;
  let fanLens = null;
  if (fanTeam) {
    const mine = scored.filter(({ m }) => m.home === fanTeam || m.away === fanTeam);
    const win = (e, home) => (home ? e.home > e.away : e.away > e.home);
    let predWins = 0, actualWins = 0;
    for (const { m, pred } of mine) {
      const atHome = m.home === fanTeam;
      if (win(pred, atHome)) predWins++;
      if (win(m.actual, atHome)) actualWins++;
    }
    fanLens = {
      team: fanTeam,
      teamMatches: mine.length,
      teamAvg: ratio(mine.reduce((s, x) => s + x.r.points, 0), mine.length),
      overallMatches: scored.length,
      overallAvg: ratio(totalPts, scored.length),
      winPredRate: ratio(predWins, mine.length),
      winActualRate: ratio(actualWins, mine.length),
    };
  }

  const goals = (e) => e.home + e.away;
  const optimism = {
    matches: scored.length,
    predGoals: ratio(scored.reduce((s, x) => s + goals(x.pred), 0), scored.length),
    actualGoals: ratio(scored.reduce((s, x) => s + goals(x.m.actual), 0), scored.length),
  };
  const outcomeMix = {
    matches: scored.length,
    pred: mixOf(scored.map((x) => x.pred)),
    actual: mixOf(scored.map((x) => x.m.actual)),
  };

  return { ...base, teamGrid, fanLens, optimism, outcomeMix, favoriteScores: favoriteScores(model, player, now) };
}

/**
 * Hafta özeti (kesinleşmiş ya da kısmi hafta). Sonuç girilmemiş haftada null.
 * @returns {{week, resolved, total, final, table:[{player, points, exact, outcome, wrong, played, rank}],
 *   winners:string[], bestPick: null|{...maç, players}, surprise: null|{...maç, players}, allKnew:[maç]}}
 *   bestPick ("haftanın tahmini"): en az kişinin bildiği tam skor (eşitlikte daha az kişinin taraf bildiği, sonra kronolojik ilk).
 *   surprise: tahmin eden olan maçlar içinde en az kişinin taraf bildiği (eşitlikte daha çok tahmin edilen, sonra kronolojik).
 *   allKnew: tahmin eden herkes taraf bildi (en az 3 tahmin). winners: en yüksek puanı (> 0) alanlar (weeksWon kuralı).
 */
export function weekSummary(model, week) {
  const resolved = resolvedCount(model, week);
  if (!resolved) return null;
  const t = weekTable(model, week);
  const table = t.rows.map((r) => ({
    player: r.player, points: r.points, exact: r.exact, outcome: r.outcome, wrong: r.wrong, played: r.played, rank: r.rank,
  }));
  // birinci(ler): seasonTable.weeksWon ile aynı kural — en yüksek puan (> 0) eşitse hepsi birinci (tam/taraf ayırmaz)
  const top = table.length ? table[0].points : 0;
  const winners = top > 0 ? table.filter((r) => r.points === top).map((r) => r.player) : [];
  const crowds = chronoMatches(model).filter((m) => m.week === week).map((m) => matchCrowd(model, m));

  let bestPick = null, surprise = null;
  for (const c of crowds) {
    if (c.exact > 0 && (!bestPick || c.exact < bestPick.exact || (c.exact === bestPick.exact && c.known < bestPick.known))) bestPick = c;
    if (c.predictors > 0 && (!surprise || c.known < surprise.known ||
      (c.known === surprise.known && c.predictors > surprise.predictors))) surprise = c;
  }
  return {
    week, resolved, total: MATCHES_PER_WEEK, final: resolved === MATCHES_PER_WEEK,
    table, winners,
    bestPick: bestPick ? { ...matchRef(bestPick), players: [...bestPick.exactPlayers] } : null,
    surprise: surprise ? { ...matchRef(surprise), players: [...surprise.knewPlayers] } : null,
    allKnew: crowds.filter(everyoneKnewIt).map(matchRef),
  };
}

/**
 * Bir maçta grubun tahmin dağılımı. YALNIZ maç kilitliyse: çağıran isLocked sonucunu `viewerMayView` olarak verir.
 * Kilitsizse (ya da viewerMayView tam olarak true değilse) null — gizli tahminler sızmasın.
 * @returns {null | {week, idx, predictors, counts:{home,draw,away}, pct:{home,draw,away}|null,
 *   topScore: null|{score, count, tied:bool}, result: null|{actual, correct, majorityKnew:bool, exactCount}}}
 *   pct: toplamı 100 olan tam sayılar. topScore.tied: aynı sayıda başka skor da var.
 *   majorityKnew: tahmin edenlerin yarısından fazlası tarafı bildi.
 */
export function crowd(model, week, idx, viewerMayView) {
  if (viewerMayView !== true) return null;
  const preds = PLAYERS.map((p) => predOf(model, p, week, idx)).filter(isComplete);
  const counts = { home: 0, draw: 0, away: 0 };
  const scores = new Map();
  for (const e of preds) {
    counts[{ "1": "home", X: "draw", "2": "away" }[sideOf(e)]]++;
    const k = `${e.home}-${e.away}`;
    scores.set(k, (scores.get(k) || 0) + 1);
  }
  const pc = percents([counts.home, counts.draw, counts.away]);
  let topScore = null;
  for (const [score, count] of [...scores].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (!topScore || count > topScore.count) topScore = { score, count, tied: false };
    else if (count === topScore.count) topScore.tied = true;
  }
  const actual = model.results?.[week]?.[idx];
  let result = null;
  if (isComplete(actual)) {
    const side = sideOf(actual);
    const correct = preds.filter((e) => sideOf(e) === side).length;
    const exactCount = preds.filter((e) => e.home === actual.home && e.away === actual.away).length;
    result = { actual: { home: actual.home, away: actual.away }, correct, exactCount, majorityKnew: preds.length > 0 && correct * 2 > preds.length };
  }
  return {
    week, idx, predictors: preds.length, counts,
    pct: pc ? { home: pc[0], draw: pc[1], away: pc[2] } : null,
    topScore, result,
  };
}

// ---------- son ziyaretten beri ----------
const SNAP_V = 1;
const FULL_MASK = (1 << MATCHES_PER_WEEK) - 1;

/**
 * Ziyaret özeti (localStorage'da saklanır; ~150 bayt): {v, p: oyuncu, t: toplam puan, r: sıra, m: [34 hafta sonuç bit maskesi]}
 */
export function snapshotOf(model, player) {
  const row = seasonTable(model).rows.find((r) => r.player === player);
  const m = [];
  for (let w = 1; w <= WEEKS; w++) {
    let mask = 0;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) if (isComplete(model.results?.[w]?.[i])) mask |= 1 << i;
    m.push(mask);
  }
  return { v: SNAP_V, p: player, t: row ? row.total : 0, r: row ? row.rank : 0, m };
}

const validSnapshot = (s, player) =>
  s !== null && typeof s === "object" && !Array.isArray(s) && s.v === SNAP_V && s.p === player &&
  Number.isInteger(s.t) && Number.isInteger(s.r) && Array.isArray(s.m) && s.m.length === WEEKS &&
  s.m.every((x) => Number.isInteger(x) && x >= 0 && x <= FULL_MASK);

/**
 * Önceki ziyaretin özetiyle karşılaştırma. Özet yok/bozuk/başka oyuncunun ise null (ilk ziyaret gibi davran).
 * @returns {null | {pointsDiff, rankDiff, newResults:[{week, idx}], newExacts:[{week, idx, points}],
 *   total, rank, meaningful:bool}}  rankDiff > 0: o kadar sıra yükseldi.
 */
export function sinceLastVisit(model, player, snapshot) {
  if (!validSnapshot(snapshot, player)) return null;
  const now = snapshotOf(model, player);
  const newResults = [], newExacts = [];
  for (let w = 1; w <= WEEKS; w++) {
    const fresh = now.m[w - 1] & ~snapshot.m[w - 1];
    if (!fresh) continue;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      if (!(fresh & (1 << i))) continue;
      newResults.push({ week: w, idx: i });
      const r = ptsAt(model, player, w, i);
      if (r && r.kind === "exact") newExacts.push({ week: w, idx: i, points: r.points });
    }
  }
  const pointsDiff = now.t - snapshot.t;
  const rankDiff = snapshot.r && now.r ? snapshot.r - now.r : 0;
  return {
    pointsDiff, rankDiff, newResults, newExacts, total: now.t, rank: now.r,
    meaningful: newResults.length > 0 || pointsDiff !== 0 || rankDiff !== 0,
  };
}

// =====================================================================================================
// 5. tur (Mehmet 13 Ara) — Puan durumu: sıralama ölçütü, podyum, satır ayrıntısı. Puan scoring.js'ten; burada yalnız
// toplanır ve sıralanır, arayüz hesap yapmaz.
// =====================================================================================================

/** Puan tablosunun sıralama ölçütleri (Puan sekmesindeki çip satırı). */
export const STANDING_KEYS = Object.freeze(["puan", "hafta", "son5", "tam", "joker"]);

/**
 * Ölçüte göre sıralı puan tablosu.
 * table: seasonTable(model) (ya da aynı biçimde {weeks, rows}, örn. secondHalfTable); by: STANDING_KEYS'ten biri.
 *   puan  toplam (tablonun kendi sırası ve sıra değişimi)
 *   hafta en son puanlanan haftanın (maç günü sürmekte olan) puanı; week ve resolved (kaç maç sonuçlandı) döner
 *   son5  son 5 puanlanan haftanın toplamı
 *   tam   tam skor sayısı
 *   joker jokerin eklediği puan (jokerPoints)
 * Eşitlikte toplam puan, tam, taraf, ad. jokerActive: puanlanan haftalardan biri joker kuralıyla (değilse çip gizlenir).
 * 9. tur (SPEC9 C) satırın 2. katı için ek alanlar (hepsi table.weeks kapsamında):
 *   move       geçen haftaya göre sıra değişimi, aynı ölçütle (+2 = iki sıra yükseldi, −1 = düştü, 0 = aynı / ilk hafta)
 *   missed     kaçırılan maç (sonuçlu maçta tahmin yok ya da yarım; 0 puan)
 *   avgWeek    oynadığı hafta başına puan, yalnız bitmiş haftalar (stats-core.doneAvg; süren ve oynamadığı hafta girmez) ya da null
 *   jokerExtra jokerin eklediği puan (+x)
 * @returns {{by, weeks: number[], week: number|null, resolved: number, jokerActive: boolean,
 *   rows: [{...satır, value, rank, behind, move, missed, avgWeek, jokerExtra}]}}  behind: ölçütün liderine fark (lider 0)
 */
export function standingsView(model, table, by = "puan") {
  const key = STANDING_KEYS.includes(by) ? by : "puan";
  const weeks = table.weeks || [];
  const last = weeks.length ? weeks[weeks.length - 1] : null;
  const wt = last === null ? null : weekTable(model, last);
  const rows = rankByKey(model, table.rows, weeks, key, wt);
  const top = rows.length ? rows[0].value : 0;

  // geçen hafta: aynı ölçütle, son hafta hariç aynı haftalar
  const prevRank = new Map();
  if (weeks.length >= 2) {
    const prevWeeks = weeks.slice(0, -1);
    const prev = seasonTableFor(model, prevWeeks);
    for (const r of rankByKey(model, prev.rows, prevWeeks, key, null)) prevRank.set(r.player, r.rank);
  }
  // joker katkısı: satırda jokerPoints yoksa (2. Yarı tablosu) haftalardan toplanır
  const needJoker = rows.some((r) => r.jokerPoints === undefined);
  const jokerSum = new Map();
  if (needJoker) {
    for (const w of weeks) for (const r of weekTable(model, w).rows) jokerSum.set(r.player, (jokerSum.get(r.player) || 0) + r.jokerPoints);
  }
  const inScope = new Set(weeks);
  for (const r of rows) {
    r.behind = top - r.value;
    r.move = prevRank.has(r.player) ? prevRank.get(r.player) - r.rank : 0;
    const miss = missedMatches(model, r.player).weeks;
    r.missed = Object.keys(miss).reduce((n, w) => n + (inScope.has(Number(w)) ? miss[w] : 0), 0);
    r.avgWeek = doneAvg(model, r.player, r.weekly, weeks);
    r.jokerExtra = r.jokerPoints ?? jokerSum.get(r.player) ?? 0;
  }
  return {
    by: key, weeks, week: last, resolved: wt ? wt.resolved : 0,
    jokerActive: weeks.some((w) => rulesActive(model, w)),
    rows,
  };
}

/** Satırları ölçüte göre değerlendirip sıralar (puan: tablonun kendi sırası). wt: son haftanın tablosu (yoksa hesaplanır). */
function rankByKey(model, tableRows, weeks, key, wt) {
  const last = weeks.length ? weeks[weeks.length - 1] : null;
  let wk = null;
  if (key === "hafta") {
    const t = wt || (last === null ? null : weekTable(model, last));
    wk = new Map((t?.rows || []).map((r) => [r.player, r.points]));
  }
  const last5 = weeks.slice(-5);
  const valueOf = (r) => (key === "hafta" ? (wk.get(r.player) ?? 0)
    : key === "son5" ? last5.reduce((n, w) => n + (r.weekly?.[w] ?? 0), 0)
      : key === "tam" ? r.exact
        : key === "joker" ? (r.jokerPoints ?? 0)
          : r.total);
  const rows = tableRows.map((r) => ({ ...r, value: valueOf(r) }));
  if (key !== "puan") {
    rows.sort((a, b) => b.value - a.value || b.total - a.total || b.exact - a.exact || b.outcome - a.outcome || compareNames(a.player, b.player));
    let prev = null;
    rows.forEach((r, i) => { r.rank = prev !== null && prev.value === r.value ? prev.rank : i + 1; prev = r; });
  }
  return rows;
}

// =====================================================================================================
// 6. tur (Mehmet 13 Ara) — "tahmin yapmayanlar 0 puan alıyor": kaçırılan maç. Puan kuralı değişmez (scoring.js); burada sayılır.
// =====================================================================================================

/**
 * Oyuncunun kaçırdığı maç: sonucu girilmiş (iki skor da) maçta tahmini yok ya da yarım (tek taraf) — puanı 0.
 * Puan durumuna giren haftalar (resolvedWeeks) sayılır. @returns {{count: number, weeks: {[hafta]: sayı}}}
 */
export function missedMatches(model, player) {
  const weeks = {};
  let count = 0;
  for (const w of resolvedWeeks(model)) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      if (!isComplete(model.results?.[w]?.[i]) || isComplete(predOf(model, player, w, i))) continue;
      count++;
      weeks[w] = (weeks[w] || 0) + 1;
    }
  }
  return { count, weeks };
}

/**
 * Maç kartında "Tahmin yok · 0": maç kilitli (hafta kapandı / sonuç var) ve oyuncunun tam tahmini yok.
 * Yarım tahmin de 0 puan ama kartta zaten uyarı var: half=true döner. Kilitsizse null.
 * @returns {{missing: true, half: boolean} | null}
 */
export function missedPrediction(model, player, week, idx, now = Date.now()) {
  if (!isLocked(model, week, idx, now)) return null;
  const p = predOf(model, player, week, idx);
  if (isComplete(p)) return null;
  return { missing: true, half: !!p };
}

/**
 * Puan tablosunda satır açılınca: en iyi hafta, hafta ortalaması, tam skor %, joker karnesi, derbi puanı, en uzun seri,
 * hafta birincilikleri, kaçırılan maç (6. tur), en iyi / en kötü takım (9. tur: maç başı puan, en az 3 maç). row: seasonTable satırı.
 * @returns {{best: {week, points} | null, avg: number | null, exactPct: number | null,
 *   joker: {used, hits, extra}, derby: {played, points}, streak: number, weeksWon: number, missed: number,
 *   bestTeam: T | null, worstTeam: T | null}}  T = {team, code, matches, points, avg}
 */
export function standingsDetail(model, row) {
  const weeks = Object.keys(row.weekly || {}).map(Number).sort((a, b) => a - b);
  let best = null;
  for (const w of weeks) if (playedWeek(model, row.player, w) && (!best || row.weekly[w] > best.points)) best = { week: w, points: row.weekly[w] };
  const j = jokerStats(model, row.player);
  const d = derbyRecord(model, row.player);
  const teams = teamExtremes(model, row.player);
  return {
    best,
    avg: doneAvg(model, row.player, row.weekly, weeks),
    exactPct: row.played ? Math.round((row.exact / row.played) * 100) : null,
    joker: { used: j.used, hits: j.hits, extra: j.extraPoints },
    derby: { played: d.played, points: d.points },
    streak: longestStreak(model, row.player, chronoMatches(model)),
    weeksWon: row.weeksWon || 0,
    missed: missedMatches(model, row.player).count,
    bestTeam: teams.best,
    worstTeam: teams.worst,
  };
}
