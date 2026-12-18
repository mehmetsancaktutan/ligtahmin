// Süper Lig motoru (7. tur): lig tablosu, takım fikstürü, maç bağlamı, sıra geçmişi, geçmiş karşılaşmalar, goller, hafta programı.
// Saf modül (DOM yok, ağ yok). Kaynak yalnız bizim veri: model.fixtures + model.results (+ model.goals) ve statik
// js/data-history.js (geçmiş sezonlar), js/data-teams.js (stadyum, kuruluş). Tarayıcı TheSportsDB'ye hiç gitmez.
//
// Kurallar:
//   * Tablo: galibiyet 3, beraberlik 1. Sıralama P↓, AV↓, AG↓, ad. İkili averaj UYGULANMAZ (LEAGUE_NOTE); TFF puan silme yok.
//   * "Kronolojik": başlama saatine göre (ertelenip sonra oynanan maç oynandığı yerde). Saatler bilinmiyorsa hafta sırası.
//   * Form: son 5 oynanmış maç, eskiden yeniye; "G" galibiyet, "B" beraberlik, "M" mağlubiyet.
//   * upToWeek: fikstür haftası ≤ upToWeek olan maçlar (ertelenen maç oynanınca kendi haftasına sayılır).
//   * Goller (model.goals) ücretsiz katmanda çoğu maçta eksik: matchGoals.complete gol sayısı skorla tutuyorsa true.

import { CLUBS, FIXTURES, WEEKS, MATCHES_PER_WEEK, SEASON } from "./data.js";
import { isComplete, relegationCount } from "./scoring.js";
import { compareNames } from "./util.js";
import { weekCloseInfo, POSTPONED_STATUSES } from "./lock.js";
import { HISTORY_MATCHES } from "./data-history.js";
import { TEAM_INFO } from "./data-teams.js";

export const LEAGUE_NOTE = "Resmî tablo eşitlikte ikili averaja bakar; küçük farklar olabilir";
export const FORM_LEN = 5;
export const EUROPE_COUNT = 4;
const VENUES = new Set(["all", "home", "away"]);
const POSTPONED = new Set(POSTPONED_STATUSES);
const IST = 3 * 3600000;

const ts = (iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};
const fx = (model, w, i) => model.fixtures?.[w]?.[i] || null;
const teamsAt = (model, w, i) => {
  const f = fx(model, w, i);
  const [h, a] = FIXTURES[w - 1][i];
  return [f?.home || h, f?.away || a];
};
const resultChar = (gf, ga) => (gf > ga ? "G" : gf === ga ? "B" : "M");
/** İstanbul günü "YYYY-MM-DD". */
export const istanbulDate = (ms) => new Date(ms + IST).toISOString().slice(0, 10);

/**
 * Oynanmış (iki skoru da girili) bütün maçlar, kronolojik.
 * @returns {[{week, idx, home, away, hg, ag, kickoff: number|null, order: number}]}  order: kronolojik sıra (0..)
 */
export function playedMatches(model) {
  const list = [];
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const r = model.results?.[w]?.[i];
      if (!isComplete(r)) continue;
      const [home, away] = teamsAt(model, w, i);
      list.push({ week: w, idx: i, home, away, hg: r.home, ag: r.away, kickoff: ts(fx(model, w, i)?.kickoff) });
    }
  }
  const allKnown = list.every((m) => m.kickoff !== null);
  list.sort(allKnown
    ? (a, b) => a.kickoff - b.kickoff || a.week - b.week || a.idx - b.idx
    : (a, b) => a.week - b.week || a.idx - b.idx);
  list.forEach((m, k) => { m.order = k; });
  return list;
}

function emptyRow(team) {
  return { team, code: CLUBS[team]?.code ?? team, played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, gd: 0, points: 0,
    form: [], formMatches: [], _all: [] };
}

function addMatch(row, m, venue) {
  const home = venue === "home";
  const gf = home ? m.hg : m.ag, ga = home ? m.ag : m.hg;
  row.played++;
  row.gf += gf; row.ga += ga;
  if (gf > ga) row.won++; else if (gf === ga) row.drawn++; else row.lost++;
  row._all.push({ week: m.week, idx: m.idx, opponent: home ? m.away : m.home, venue, gf, ga, result: resultChar(gf, ga) });
}

/**
 * Lig tablosu.
 * @param {object} model
 * @param {{upToWeek?: number, venue?: "all"|"home"|"away", matches?: Array}} opts  matches: playedMatches(model) önbelleği
 * @returns {{venue, upToWeek, played: number, relegation: number, note: string,
 *   rows: [{team, code, rank, played, won, drawn, lost, gf, ga, gd, points, form: ("G"|"B"|"M")[],
 *           formMatches: [{week, idx, opponent, venue, gf, ga, result}], zone: "top4"|"relegated"|null}]}}
 *   played: tabloya giren maç sayısı; form eskiden yeniye (en çok 5).
 */
export function leagueTable(model, opts = {}) {
  const venue = VENUES.has(opts.venue) ? opts.venue : "all";
  const upTo = Number.isInteger(opts.upToWeek) ? Math.max(0, Math.min(WEEKS, opts.upToWeek)) : WEEKS;
  const acc = new Map(Object.keys(CLUBS).map((t) => [t, emptyRow(t)]));
  let played = 0;
  for (const m of opts.matches || playedMatches(model)) {
    if (m.week > upTo) continue;
    const h = acc.get(m.home), a = acc.get(m.away);
    if (!h || !a) continue;
    played++;
    if (venue !== "away") addMatch(h, m, "home");
    if (venue !== "home") addMatch(a, m, "away");
  }
  const relegation = relegationCount(model);
  const n = acc.size;
  const rows = [...acc.values()].map((r) => {
    const formMatches = r._all.slice(-FORM_LEN);
    const { _all, ...rest } = r;
    return { ...rest, gd: r.gf - r.ga, points: r.won * 3 + r.drawn, formMatches, form: formMatches.map((x) => x.result) };
  }).sort((a, b) => b.points - a.points || b.gd - a.gd || b.gf - a.gf || compareNames(a.team, b.team));
  rows.forEach((r, k) => {
    r.rank = k + 1;
    r.zone = r.rank <= EUROPE_COUNT ? "top4" : r.rank > n - relegation ? "relegated" : null;
  });
  return { venue, upToWeek: upTo, played, relegation, note: LEAGUE_NOTE, rows };
}

/** Takımın tablodaki satırı (yoksa null). */
export function teamRow(table, team) {
  return table.rows.find((r) => r.team === team) || null;
}

/**
 * Takımın 34 maçı (fikstür haftası sırasıyla).
 * @returns {[{week, idx, opponent, venue: "home"|"away", kickoff: ISO|null, tentative: boolean, status: string|null,
 *   postponed: boolean, played: boolean, score: {gf, ga}|null, result: "G"|"B"|"M"|null}]}
 */
export function teamFixtures(model, team) {
  const out = [];
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const [home, away] = teamsAt(model, w, i);
      if (home !== team && away !== team) continue;
      const f = fx(model, w, i);
      const r = model.results?.[w]?.[i];
      const venue = home === team ? "home" : "away";
      const played = isComplete(r);
      const gf = played ? (venue === "home" ? r.home : r.away) : null;
      const ga = played ? (venue === "home" ? r.away : r.home) : null;
      out.push({
        week: w, idx: i, opponent: venue === "home" ? away : home, venue,
        kickoff: f?.kickoff ?? null, tentative: !!f?.tentative, status: f?.status ?? null,
        postponed: POSTPONED.has(f?.status), played,
        score: played ? { gf, ga } : null, result: played ? resultChar(gf, ga) : null,
      });
    }
  }
  return out;
}

/** Maçın kronolojik referansı (oynanmamış maç için de): bu maçtan ÖNCE oynanmış maçları seçmek için. */
function isBefore(m, ref, allKnown) {
  if (m.week === ref.week && m.idx === ref.idx) return false;
  if (ref.order !== null) return m.order < ref.order;
  if (allKnown && ref.kickoff !== null) return m.kickoff < ref.kickoff;
  return m.week < ref.week;
}

function sideContext(team, before, rank) {
  const all = [];
  for (const m of before) {
    if (m.home === team) all.push({ week: m.week, idx: m.idx, opponent: m.away, venue: "home", gf: m.hg, ga: m.ag, result: resultChar(m.hg, m.ag) });
    else if (m.away === team) all.push({ week: m.week, idx: m.idx, opponent: m.home, venue: "away", gf: m.ag, ga: m.hg, result: resultChar(m.ag, m.hg) });
  }
  const formMatches = all.slice(-FORM_LEN);
  const gf = all.reduce((n, x) => n + x.gf, 0), ga = all.reduce((n, x) => n + x.ga, 0);
  return {
    team, code: CLUBS[team]?.code ?? team, rank, played: all.length,
    form: formMatches.map((x) => x.result), formMatches,
    gfAvg: all.length ? gf / all.length : null, gaAvg: all.length ? ga / all.length : null,
  };
}

/**
 * Maç kartı bağlamı: iki takımın bu maçtan ÖNCEKİ son 5 formu ve gol ortalamaları, o haftadan önceki tabloya göre sıraları,
 * bu sezonki önceki karşılaşma (ilk yarı maçı, varsa skoru), son karşılaşmalar (geçmiş sezonlar dahil).
 * @returns {{week, idx, home: Side, away: Side, firstLeg: {week, idx, home, away, homeGoals, awayGoals}|null,
 *   h2h: ReturnType<typeof headToHeadHistory>}}
 *   Side: {team, code, rank: number|null, played, form, formMatches, gfAvg: number|null, gaAvg: number|null}
 */
export function matchContext(model, week, idx) {
  const matches = playedMatches(model);
  const allKnown = matches.every((m) => m.kickoff !== null);
  const self = matches.find((m) => m.week === week && m.idx === idx);
  const ref = { week, idx, order: self ? self.order : null, kickoff: ts(fx(model, week, idx)?.kickoff) };
  const before = matches.filter((m) => isBefore(m, ref, allKnown));
  const [home, away] = teamsAt(model, week, idx);
  const prev = leagueTable(model, { upToWeek: week - 1, matches });
  const rankOf = (t) => (prev.played ? teamRow(prev, t)?.rank ?? null : null);
  let firstLeg = null;
  for (const m of before) {
    if (m.home === away && m.away === home) firstLeg = { week: m.week, idx: m.idx, home: m.home, away: m.away, homeGoals: m.hg, awayGoals: m.ag };
  }
  return {
    week, idx,
    home: sideContext(home, before, rankOf(home)),
    away: sideContext(away, before, rankOf(away)),
    firstLeg,
    h2h: headToHeadHistory(model, home, away, { before: ref.kickoff ?? null, exclude: { week, idx } }),
  };
}

/**
 * Hafta hafta lig sırası (sıra grafiği): her fikstür haftası sonundaki tabloya göre. Yalnız en az bir sonucu olan son haftaya kadar.
 * @returns {[{week, rank, points, played}]}
 */
export function positionHistory(model, team) {
  const matches = playedMatches(model);
  const last = matches.reduce((w, m) => Math.max(w, m.week), 0);
  const out = [];
  for (let w = 1; w <= last; w++) {
    const row = teamRow(leagueTable(model, { upToWeek: w, matches }), team);
    if (row) out.push({ week: w, rank: row.rank, points: row.points, played: row.played });
  }
  return out;
}

// ---------- Geçmiş karşılaşmalar (H2H) ----------

/**
 * İki takımın son karşılaşmaları: bu sezon (model) + geçmiş sezonlar (js/data-history.js), en yeniden eskiye.
 * opts.before (ms): yalnız bu andan önceki maçlar; opts.exclude {week, idx}: bu sezonun o maçı hariç; opts.limit (5).
 * @returns {{matches: [{season, date: "YYYY-MM-DD"|null, home, away, homeGoals, awayGoals, winner: string|null, week?, idx?}],
 *   summary: {teams: [a, b], wins: {[a]: n, [b]: n}, draws: n, total: n}}}
 */
export function headToHeadHistory(model, a, b, opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 5;
  const list = [];
  for (const m of playedMatches(model)) {
    if (!((m.home === a && m.away === b) || (m.home === b && m.away === a))) continue;
    if (opts.exclude && m.week === opts.exclude.week && m.idx === opts.exclude.idx) continue;
    if (opts.before != null && m.kickoff !== null && m.kickoff >= opts.before) continue;
    list.push({ season: SEASON, date: m.kickoff === null ? null : istanbulDate(m.kickoff), home: m.home, away: m.away,
      homeGoals: m.hg, awayGoals: m.ag, week: m.week, idx: m.idx, _t: m.kickoff ?? Infinity, _w: m.week });
  }
  for (const [season, date, home, away, hg, ag] of HISTORY_MATCHES) {
    if (!((home === a && away === b) || (home === b && away === a))) continue;
    list.push({ season, date, home, away, homeGoals: hg, awayGoals: ag, _t: Date.parse(`${date}T12:00:00Z`), _w: 0 });
  }
  list.sort((x, y) => (y._t - x._t) || (y._w - x._w));
  const matches = list.slice(0, limit).map(({ _t, _w, ...m }) => ({
    ...m, winner: m.homeGoals > m.awayGoals ? m.home : m.homeGoals < m.awayGoals ? m.away : null,
  }));
  const wins = { [a]: 0, [b]: 0 };
  let draws = 0;
  for (const m of matches) if (m.winner) wins[m.winner]++; else draws++;
  return { matches, summary: { teams: [a, b], wins, draws, total: matches.length } };
}

// ---------- Goller ----------

/**
 * Maçın golleri (dakikaya göre) ya da null (veri yok). complete: sonuç tam ve gol sayıları skorla aynı.
 * @returns {{home: Goal[], away: Goal[], complete: boolean} | null}  Goal: {minute, side, player, assist, kind}
 */
export function matchGoals(model, week, idx) {
  const list = model.goals?.[week]?.[idx];
  if (!Array.isArray(list) || !list.length) return null;
  const home = list.filter((g) => g.side === "home"), away = list.filter((g) => g.side === "away");
  const r = model.results?.[week]?.[idx];
  return { home, away, complete: isComplete(r) && home.length === r.home && away.length === r.away };
}

/**
 * Gol krallığı (kendi kalesine gol sayılmaz). Oyuncu = ad + gol attığı takım (veride oyuncu kimliği yok; farklı takımlarda
 * aynı adlı iki oyuncu birleşmesin — takım değiştiren oyuncunun golleri de takım başına ayrı satır). Sıra: gol↓, penaltı↑, ad.
 * opts.team: yalnız o takım için atılan goller (takımın golcüleri); opts.limit (10; 0 = hepsi).
 * @returns {{rows: [{player, team, goals, penalties, rank}], total: number, matches: number, complete: boolean}}
 *   matches: gol verisi olan maç; complete: golü olan her oynanmış maçın gol listesi tam mı (değilse sayılar eksik olabilir).
 */
export function topScorers(model, opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit >= 0 ? opts.limit : 10;
  const acc = new Map();
  let matches = 0, complete = true, total = 0;
  for (const m of playedMatches(model)) {
    const g = matchGoals(model, m.week, m.idx);
    if (!g) { if (m.hg + m.ag > 0) complete = false; continue; }
    matches++;
    if (!g.complete) complete = false;
    for (const goal of [...g.home, ...g.away]) {
      if (goal.kind === "own") continue;
      const team = goal.side === "home" ? m.home : m.away;
      if (opts.team && team !== opts.team) continue;
      total++;
      const key = `${goal.player}|${team}`;
      const row = acc.get(key) || { player: goal.player, team, goals: 0, penalties: 0 };
      row.goals++;
      if (goal.kind === "penalty") row.penalties++;
      acc.set(key, row);
    }
  }
  const rows = [...acc.values()]
    .sort((a, b) => b.goals - a.goals || a.penalties - b.penalties || compareNames(a.player, b.player));
  let prev = null;
  rows.forEach((r, k) => { r.rank = prev && prev.goals === r.goals ? prev.rank : k + 1; prev = r; });
  return { rows: limit ? rows.slice(0, limit) : rows, total, matches, complete };
}

/** Takımın golcüleri (topScorers, takım süzgeci; limit 0 = hepsi). */
export const teamScorers = (model, team, limit = 0) => topScorers(model, { team, limit });

// ---------- Takım bilgisi ----------

/** {team, code, logo, stadium: string|null, founded: number|null, short: string|null} — arşivde yoksa alanlar null. */
export function teamInfo(team) {
  const c = CLUBS[team];
  if (!c) return null;
  const t = TEAM_INFO[team] || {};
  return { team, code: c.code, logo: c.logo, stadium: t.stadium ?? null, founded: t.founded ?? null, short: t.short ?? null };
}

// ---------- Hafta programı (Tahmin ekranındaki durum satırından açılır) ----------

/**
 * Haftanın programı gün gün (İstanbul günü) ve kapanış saati.
 * @returns {{week, close: ReturnType<typeof weekCloseInfo>, tentative: boolean,
 *   days: [{date: "YYYY-MM-DD", matches: [{idx, home, away, kickoff, tentative, status, postponed, played, score}]}],
 *   unknown: [aynı biçim]}}  unknown: saati hiç bilinmeyen maçlar. Ertelenen maç eski gününde, postponed işaretli.
 */
export function weekProgram(model, week, now = Date.now()) {
  const byDay = new Map();
  const unknown = [];
  let tentative = false;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const [home, away] = teamsAt(model, week, i);
    const f = fx(model, week, i);
    const r = model.results?.[week]?.[i];
    const k = ts(f?.kickoff);
    const item = { idx: i, home, away, kickoff: f?.kickoff ?? null, tentative: !!f?.tentative, status: f?.status ?? null,
      postponed: POSTPONED.has(f?.status), played: isComplete(r), score: isComplete(r) ? { home: r.home, away: r.away } : null, _k: k };
    if (item.tentative) tentative = true;
    if (k === null) { unknown.push(item); continue; }
    const d = istanbulDate(k);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(item);
  }
  const clean = ({ _k, ...x }) => x;
  const days = [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, list]) => ({ date, matches: list.sort((x, y) => x._k - y._k || x.idx - y.idx).map(clean) }));
  return { week, close: weekCloseInfo(model, week, now), tentative, days, unknown: unknown.map(clean) };
}
