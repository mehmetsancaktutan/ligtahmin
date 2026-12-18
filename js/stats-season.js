// Sezon içi yarışmalar (5. tur). Saf modül (DOM yok). js/stats.js bu dosyayı yeniden dışa açar.
// Puan her zaman scoring.js'ten (pointsFor / weekTable); Robot'un puanı aynı kuralla (1-0, derbi çarpanı, joker yok).
//
//   secondHalfTable(model)            2. Yarı tablosu: fikstür haftası 18–34 (ertelenip sonra oynanan 1–17 maçı ilk yarıya sayılır)
//   secondHalfVisible(model, now)     segment 18. hafta başlayana kadar gizli
//   halfFreezeAt(model)               devre dondurma anı (JS kuralı): 18. haftanın en erken kesin başlama saati / kilidi / son saati
//   firstHalfStandings(model, now)    dondurulmuş ilk yarı sırası (7 oyuncu + Robot); sunucu görüntüsü varsa o
//   halfChampion(model, now)          devre şampiyonu (Robot hariç)
//   winterCup(model, now)             Kış Kupası: 18 çeyrek, 19 yarı, 20 final; kura 1–8, 2–7, 3–6, 4–5
//   cupOpponent(cup, player, week)    "Bu hafta" satırı için rakip
//   honors / nameIcons                kupa satırı ve ad yanında en fazla 1 ikon (taç > kupa)
//   leagueTable(model)                kendi lig tablomuz (sezon soruları penceresinde referans; "şu an tutuyor")
//   seasonPickPoints / seasonPickPointsNow / seasonPickStatus   Sezon Tahmini yan yarışı (ana toplama EKLENMEZ);
//                                     Now: sezon bugün bitseydi (kendi tablomuza göre)
//   karneBoxes(model, player, now)    oyuncu karnesi: en fazla 5 kutu
//
// Kurallar (kurallar penceresinde tek satır olarak anlatılır):
//   * Devre şampiyonu: 1–17. haftaların puanı, 18. haftanın ilk maçı başlarken dondurulur. Dondurma anından sonra başlayan
//     (ertelenmiş) 1–17 maçları ana tabloya işler ama devre şampiyonunu ve kupa kurasını değiştirmez. Supabase'de sunucu
//     dondurma anında görüntü yazar (app_settings half_freeze, supabase/80_season.sql); o andan sonra gelen geç sonuç ve
//     düzeltmeler de değiştirmez. Görüntü yoksa (demo, ya da cron henüz çalışmadı) aynı kural modelden hesaplanır; bu
//     yedek hesap sonucun geliş zamanını bilmez (geç sonucu sayar), görüntü yazılınca sunucunun değeri geçerlidir.
//   * Kış Kupası turu o haftanın puanıyla (çarpanlı; Robot jokersiz) oynanır; eşitlikte haftanın tam skor sayısı, sonra
//     ilk yarı sırası (iyi olan geçer). Tur, o haftanın tarih aralığında oynanan maçlarla kapanır: aralık haftanın en erken
//     kesin başlama saatinden 5 gün (ya da sonraki haftanın ilk maçına kadar, hangisi önceyse). Ertelenen maç sayılmaz.
//     Tur, aralıktaki bütün maçların sonucu gelince ya da aralık bittikten 48 saat sonra kesinleşir.

import { PLAYERS, WEEKS, MATCHES_PER_WEEK, CLUBS, HALF_WEEK, CUP_WEEKS, SEASON_QUESTIONS, SEASON_POINTS } from "./data.js";
import {
  isComplete, pointsFor, weekTable, resolvedWeeks, resolvedCount, seasonTable, isDerbyMatch, rulesActive,
  relegationCount, matchKind, KIND_POINTS,
} from "./scoring.js";
import { isLocked, weekCloseAt } from "./lock.js";
import { leagueTable as leagueTableFull } from "./league.js";
import { compareNames, dict } from "./util.js";
import { chronoMatches, ptsAt, predOf, sideOf, teamsOf } from "./stats-core.js";
import { ROBOT_PICK } from "./stats-extra.js";
import { cleanHalfFreeze } from "./store.js";

/** Robot'un katılımcı kimliği (oyuncu adlarıyla çakışmaz). */
export const ROBOT = "Robot";
export const SECOND_HALF_FROM = HALF_WEEK + 1;
const DAY = 86400000;
const HOUR = 3600000;
const CUP_WINDOW_MS = 5 * DAY;
const CUP_GRACE_MS = 48 * HOUR;
const OFF_STATUSES = new Set(["PST", "CANC", "ABD", "Match Postponed", "Match Cancelled", "Match Abandoned"]);
/** Karnede yüzde yerine kesir yazılan eşik (puanlanan maç). */
export const MIN_KARNE = 10;
/** Ruh ikizi için en az ortak (sonuçlu, ikisinin de tahmini olan) maç. */
export const MIN_TWIN = 10;

const ts = (iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};
const fx = (model, w, i) => model.fixtures?.[w]?.[i] || null;
const isOff = (model, w, i) => OFF_STATUSES.has(fx(model, w, i)?.status);
/** Kesin başlama saati (ms) ya da null (saat yok / yer tutucu). */
const sureKickoff = (model, w, i) => {
  const f = fx(model, w, i);
  return f && !f.tentative ? ts(f.kickoff) : null;
};

/** Robot'un maç puanı: her maça ev sahibi 1-0; derbi çarpanı (kurallar o haftada geçerliyse), joker yok. */
export function robotPoints(model, week, idx) {
  const kind = matchKind(ROBOT_PICK, model.results?.[week]?.[idx]);
  if (kind === null || kind === "none") return null;
  const mult = rulesActive(model, week) && isDerbyMatch(model, week, idx) ? 2 : 1;
  return { kind, base: KIND_POINTS[kind], points: KIND_POINTS[kind] * mult };
}

/** Katılımcının (oyuncu ya da Robot) maç puanı. */
const pointsOf = (model, id, w, i) => (id === ROBOT ? robotPoints(model, w, i) : pointsFor(model, id, w, i));

const byTotals = (a, b) =>
  b.total - a.total || b.exact - a.exact || b.outcome - a.outcome || compareNames(a.player, b.player);

function rankBy(rows, keyOf) {
  let prev = null;
  rows.forEach((r, i) => {
    const key = keyOf(r).join("|");
    r.rank = prev && prev.key === key ? prev.rank : i + 1;
    prev = { key, rank: r.rank };
  });
  return rows;
}

// =============================================================================================
// 2. YARI
// =============================================================================================

/**
 * 2. Yarı tablosu: fikstür haftası ≥ 18 olan kesinleşen/kısmi haftalar (seasonTable ile aynı kural, aynı satır alanları).
 * @returns {{weeks:number[], rows:[{player, total, exact, outcome, wrong, played, weeksWon, weekly, rank}]}}
 */
export function secondHalfTable(model, fromWeek = SECOND_HALF_FROM) {
  const weeks = resolvedWeeks(model).filter((w) => w >= fromWeek);
  const acc = new Map(PLAYERS.map((p) => [p, { player: p, total: 0, exact: 0, outcome: 0, wrong: 0, played: 0, weeksWon: 0, weekly: {} }]));
  for (const w of weeks) {
    const t = weekTable(model, w);
    const top = t.rows[0].points;
    for (const r of t.rows) {
      const a = acc.get(r.player);
      a.total += r.points; a.exact += r.exact; a.outcome += r.outcome; a.wrong += r.wrong; a.played += r.played;
      a.weekly[w] = r.points;
      if (top > 0 && r.points === top) a.weeksWon++;
    }
  }
  const rows = rankBy([...acc.values()].sort(byTotals), (r) => [r.total, r.exact, r.outcome]);
  return { weeks, rows };
}

/** 2. Yarı segmenti görünür mü: 18. haftanın bir maçı kilitlendi (başladı / son saat / sonuç) ya da 18+ haftada sonuç var. */
export function secondHalfVisible(model, now = Date.now()) {
  for (let i = 0; i < MATCHES_PER_WEEK; i++) if (isLocked(model, SECOND_HALF_FROM, i, now)) return true;
  return resolvedWeeks(model).some((w) => w >= SECOND_HALF_FROM);
}

// =============================================================================================
// DEVRE ŞAMPİYONU (ilk yarı dondurma)
// =============================================================================================

/**
 * Dondurma anı (ms) JS kuralıyla (SQL private.freeze_half ile aynı): 18. haftanın kapanış anı (lock.js weekCloseAt: ilk maçtan
 * 1 saat önce, tentatif hafta kuralı, admin son saati) ya da daha erken bir locked_at damgası; yoksa null.
 */
export function halfFreezeAt(model) {
  const w = SECOND_HALF_FROM;
  let best = weekCloseAt(model, w);
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const t = ts(fx(model, w, i)?.lockedAt);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

/** İlk yarıya sayılan maç: hafta ≤ 17, sonucu tam, başlama saati dondurma anından önce (ya da bilinmiyor). */
function countsFirstHalf(model, w, i, freezeAt) {
  if (w > HALF_WEEK || !isComplete(model.results?.[w]?.[i])) return false;
  if (freezeAt === null) return true;
  const k = ts(fx(model, w, i)?.kickoff);
  return k === null || k < freezeAt;
}

const participantSort = (a, b) =>
  b.points - a.points || b.exact - a.exact || b.outcome - a.outcome ||
  (a.robot === b.robot ? compareNames(a.id, b.id) : a.robot ? 1 : -1);

/**
 * Dondurulmuş ilk yarı sırası: 7 oyuncu + Robot (Robot sıralamaya puanıyla girer; tam eşitlikte oyuncuların arkasında).
 * model.settings.halfFreeze (sunucu görüntüsü) varsa o kullanılır; yoksa JS kuralı (halfFreezeAt) ile hesaplanır.
 * @returns {{frozen: boolean, at: ISO|null, source: "sunucu"|"hesap", pending: number,
 *   rows: [{id, robot, points, exact, outcome, seed, rank}]}}
 *   seed: 1..8 kesin sıra (kupa kurası); rank: eşitler aynı sırayı alır (gösterim). pending: ilk yarıya sayılacak ama sonucu
 *   gelmemiş maç sayısı (ertelenen/iptal hariç).
 */
export function firstHalfStandings(model, now = Date.now()) {
  const snap = cleanHalfFreeze(model.settings?.halfFreeze);
  let rows, frozen, at, source;
  let pending = 0;
  if (snap) {
    rows = PLAYERS.map((p) => ({ id: p, robot: false, ...snap.players[p] }));
    rows.push({ id: ROBOT, robot: true, ...snap.robot });
    frozen = true; at = snap.at; source = "sunucu";
  } else {
    const freezeAt = halfFreezeAt(model);
    frozen = freezeAt !== null && now >= freezeAt;
    at = freezeAt !== null ? new Date(freezeAt).toISOString() : null;
    source = "hesap";
    const acc = new Map([...PLAYERS, ROBOT].map((id) => [id, { id, robot: id === ROBOT, points: 0, exact: 0, outcome: 0 }]));
    for (let w = 1; w <= HALF_WEEK; w++) {
      for (let i = 0; i < MATCHES_PER_WEEK; i++) {
        if (!countsFirstHalf(model, w, i, freezeAt)) {
          if (!isComplete(model.results?.[w]?.[i]) && !isOff(model, w, i)) {
            const k = ts(fx(model, w, i)?.kickoff);
            if (freezeAt === null || k === null || k < freezeAt) pending++;
          }
          continue;
        }
        for (const a of acc.values()) {
          const r = pointsOf(model, a.id, w, i);
          if (!r) continue;
          a.points += r.points;
          if (r.kind === "exact") a.exact++;
          else if (r.kind === "outcome") a.outcome++;
        }
      }
    }
    rows = [...acc.values()];
  }
  rows.sort(participantSort);
  rows.forEach((r, k) => { r.seed = k + 1; });
  rankBy(rows, (r) => [r.points, r.exact, r.outcome]);
  return { frozen, at, source, pending, rows };
}

/**
 * Devre şampiyonu (Robot hariç; eşit puan/tam/taraf olanların hepsi).
 * @returns {{frozen, at, week17Done: boolean, champions: string[], points: number,
 *   table: [{player, points, exact, outcome, rank}]}}
 *   week17Done: 17. haftanın 9 sonucu girildi ve ilk yarıya sayılacak bekleyen maç yok. Kart yalnız frozen iken gösterilir.
 */
export function halfChampion(model, now = Date.now()) {
  const st = firstHalfStandings(model, now);
  const table = rankBy(st.rows.filter((r) => !r.robot).map((r) => ({
    player: r.id, points: r.points, exact: r.exact, outcome: r.outcome,
  })), (r) => [r.points, r.exact, r.outcome]);
  const top = table[0];
  const champions = top && top.points > 0 ? table.filter((r) => r.rank === 1).map((r) => r.player) : [];
  return {
    frozen: st.frozen, at: st.at,
    week17Done: resolvedCount(model, HALF_WEEK) === MATCHES_PER_WEEK && st.pending === 0,
    champions, points: top ? top.points : 0, table,
  };
}

// =============================================================================================
// KIŞ KUPASI
// =============================================================================================

/** Haftanın kupa aralığı {start, end} (ms) ya da null (kesin saat yok: haftanın bütün sonuçları sayılır). */
export function cupWindow(model, week) {
  const earliest = (w) => {
    let best = null;
    if (w < 1 || w > WEEKS) return null;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const k = sureKickoff(model, w, i);
      if (k !== null && (best === null || k < best)) best = k;
    }
    return best;
  };
  const start = earliest(week);
  if (start === null) return null;
  let end = start + CUP_WINDOW_MS;
  const next = earliest(week + 1);
  if (next !== null && next > start && next < end) end = next;
  return { start, end };
}

/**
 * Maç aralıkta mı? Aralık ya da saat yoksa evet. Saati kesin değilse (yer tutucu / yalnız günü belli) günü aralıkla
 * kesişiyorsa evet: ertelenip yer tutucu saatle başka güne alınan maç sayılmaz.
 */
function inWindow(model, w, i, win) {
  if (!win) return true;
  const f = fx(model, w, i);
  const k = ts(f?.kickoff);
  if (k === null) return true;
  return f.tentative ? k + DAY > win.start && k < win.end : k >= win.start && k < win.end;
}

/** Kupa turunda sayılan maç: sonucu tam, ertelenmemiş/iptal değil, haftanın aralığında. */
function cupCounts(model, w, i, win) {
  return isComplete(model.results?.[w]?.[i]) && !isOff(model, w, i) && inWindow(model, w, i, win);
}

/** Katılımcının kupa haftası puanı: {points, exact} (yalnız sayılan maçlar). */
export function cupWeekScore(model, id, week, win = cupWindow(model, week)) {
  let points = 0, exact = 0;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    if (!cupCounts(model, week, i, win)) continue;
    const r = pointsOf(model, id, week, i);
    if (!r) continue;
    points += r.points;
    if (r.kind === "exact") exact++;
  }
  return { points, exact };
}

/** Turun durumu: started (haftanın bir maçı kilitli), done (kesinleşti). */
function roundState(model, week, now, win) {
  let started = false, pending = false;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    if (isLocked(model, week, i, now)) started = true;
    if (isOff(model, week, i) || !inWindow(model, week, i, win)) continue;
    if (!isComplete(model.results?.[week]?.[i])) pending = true;
  }
  const graceOver = !!win && now >= win.end + CUP_GRACE_MS;
  return { started, done: started && (!pending || graceOver) };
}

const ROUNDS = Object.freeze([
  { key: "ceyrek", label: "Çeyrek final", week: CUP_WEEKS.ceyrek },
  { key: "yari", label: "Yarı final", week: CUP_WEEKS.yari },
  { key: "final", label: "Final", week: CUP_WEEKS.final },
]);

function playMatch(model, week, now, a, b) {
  const win = cupWindow(model, week);
  const { started, done } = roundState(model, week, now, win);
  if (!a || !b) return { week, a, b, leader: null, winner: null, started, done: false, live: false };
  const sa = { ...a, ...cupWeekScore(model, a.id, week, win) };
  const sb = { ...b, ...cupWeekScore(model, b.id, week, win) };
  const aFirst = sa.points - sb.points || sa.exact - sb.exact || sb.seed - sa.seed;
  const leader = aFirst > 0 ? sa : sb;
  return {
    week, a: sa, b: sb,
    leader: started ? leader.id : null,
    winner: done ? leader.id : null,
    started, done, live: started && !done,
  };
}

const slim = (m, side) => {
  const x = m[side];
  return x ? { id: x.id, robot: x.robot, seed: x.seed } : null;
};
const winnerOf = (m) => (m.winner === null ? null : slim(m, m.a.id === m.winner ? "a" : "b"));

/**
 * Kış Kupası. Katılımcılar: firstHalfStandings'in ilk 8'i (7 oyuncu + Robot), kura 1–8, 2–7, 3–6, 4–5.
 * Yarı final: (1–8 galibi) – (4–5 galibi), (2–7 galibi) – (3–6 galibi). Final 20. hafta.
 * @returns {{visible: boolean, seeds: [{id, robot, seed}], champion: string|null,
 *   rounds: [{key, label, week, matches: [{week, a, b, leader, winner, started, done, live}]}]}}
 *   a/b: {id, robot, seed, points, exact} ya da null (önceki tur kesinleşmedi). leader: tur başladıysa önde olan;
 *   winner: yalnız tur kesinleşince. visible: ilk yarı donduruldu (18. hafta başladı).
 */
export function winterCup(model, now = Date.now()) {
  const st = firstHalfStandings(model, now);
  const seeds = st.rows.slice(0, 8).map((r) => ({ id: r.id, robot: r.robot, seed: r.seed }));
  const s = (n) => seeds[n - 1] || null;
  const qf = [[1, 8], [2, 7], [3, 6], [4, 5]].map(([x, y]) => playMatch(model, CUP_WEEKS.ceyrek, now, s(x), s(y)));
  const sf = [[0, 3], [1, 2]].map(([x, y]) => playMatch(model, CUP_WEEKS.yari, now, winnerOf(qf[x]), winnerOf(qf[y])));
  const fin = [playMatch(model, CUP_WEEKS.final, now, winnerOf(sf[0]), winnerOf(sf[1]))];
  const lists = [qf, sf, fin];
  return {
    visible: st.frozen,
    seeds,
    champion: fin[0].winner,
    rounds: ROUNDS.map((r, k) => ({ ...r, matches: lists[k] })),
  };
}

/**
 * "Bu hafta" satırı: oyuncunun o haftaki kupa eşleşmesi. Oynamıyorsa (elendi / kupa haftası değil / görünmüyor) null.
 * @returns {null | {round, label, opponent: {id, robot, seed} | null, done, won: boolean|null}}
 */
export function cupOpponent(cup, player, week) {
  if (!cup?.visible) return null;
  const round = cup.rounds.find((r) => r.week === week);
  if (!round) return null;
  for (const m of round.matches) {
    const side = m.a?.id === player ? "a" : m.b?.id === player ? "b" : null;
    if (!side) continue;
    const other = slim(m, side === "a" ? "b" : "a");
    return { round: round.key, label: round.label, opponent: other, done: m.done, won: m.done ? m.winner === player : null };
  }
  return null;
}

// =============================================================================================
// ONURLAR VE AD YANI İKON
// =============================================================================================

/** Oyuncunun kupaları (oyuncu penceresindeki kupa satırı). [{kind: "devre"|"kupa", title}] */
export function honors(model, player, now = Date.now(), cache = {}) {
  const half = cache.half ?? halfChampion(model, now);
  const cup = cache.cup ?? winterCup(model, now);
  const out = [];
  if (half.frozen && half.champions.includes(player)) out.push({ kind: "devre", title: "Devre şampiyonu" });
  if (cup.champion === player) out.push({ kind: "kupa", title: "Kış Kupası şampiyonu" });
  return out;
}

/**
 * Ad yanında en fazla 1 ikon, öncelik: taç (son puanlanan haftanın birincisi, puan > 0) > kupa (devre şampiyonu ya da
 * Kış Kupası) > yok. @returns {{[oyuncu]: null | {kind: "crown"|"cup", title}}}
 */
export function nameIcons(model, now = Date.now()) {
  const out = dict();
  const weeks = resolvedWeeks(model);
  const last = weeks.length ? weeks[weeks.length - 1] : null;
  const t = last ? weekTable(model, last) : null;
  const top = t ? t.rows[0].points : 0;
  const cache = { half: halfChampion(model, now), cup: winterCup(model, now) };
  for (const p of PLAYERS) {
    const row = t?.rows.find((r) => r.player === p);
    if (top > 0 && row && row.points === top) { out[p] = { kind: "crown", title: `${last}. haftanın birincisi` }; continue; }
    const h = honors(model, p, now, cache);
    out[p] = h.length ? { kind: "cup", title: h[0].title } : null;
  }
  return out;
}

// =============================================================================================
// LİG TABLOSU VE SEZON TAHMİNİ
// =============================================================================================

/**
 * Kendi lig tablomuz (bizim sonuçlarımızdan; her hafta 9 maçın hepsini giriyoruz). Sıralama: puan, averaj, atılan gol, ad.
 * Not: Süper Lig'de eşitlikte önce ikili averaj bakılır ve TFF puan silebilir; bu tablo yalnız "şu an tutuyor" işareti
 * içindir, nihai cevabı admin girer (season_answers).
 * @returns {{played: number, relegation: number, rows: [{team, code, played, won, drawn, lost, gf, ga, gd, points, rank,
 *   zone: "top4"|"relegated"|null}]}}
 */
export function leagueTable(model) {
  // 7. tur: tek tanım js/league.js'te (ev/deplasman, form, haftaya kadar); burada eski imza korunur.
  return leagueTableFull(model);
}

const hitsOf = (picked, answer) => (Array.isArray(picked) && Array.isArray(answer) ? picked.filter((t) => answer.includes(t)).length : 0);

/**
 * Sezon Tahmini puanları (SQL season_points ile aynı): şampiyon 10, ilk 4'te bilinen her takım 3, düşen bilinen her takım 3.
 * Yalnız cevabı girilmiş sorular puan verir. Modeldeki (görünen) tahminler kullanılır.
 * @returns {{answered: string[], rows: [{player, champion, top4, relegated, points, picked, rank}]}}
 *   champion/top4/relegated: bilinen takım sayısı; picked: tahmin girilmiş soru sayısı (0–3).
 */
export function seasonPickPoints(model) {
  const answers = model.seasonAnswers || {};
  const answered = SEASON_QUESTIONS.filter((q) => Array.isArray(answers[q]));
  const rows = PLAYERS.map((player) => {
    const picks = model.seasonPicks?.[player] || {};
    const row = { player, champion: 0, top4: 0, relegated: 0, points: 0, picked: 0 };
    for (const q of SEASON_QUESTIONS) {
      if (Array.isArray(picks[q])) row.picked++;
      const hits = hitsOf(picks[q], answers[q]);
      row[q] = hits;
      row.points += hits * SEASON_POINTS[q];
    }
    return row;
  }).sort((a, b) => b.points - a.points || b.champion - a.champion || b.top4 + b.relegated - (a.top4 + a.relegated) ||
    compareNames(a.player, b.player));
  rankBy(rows, (r) => [r.points, r.champion, r.top4 + r.relegated]);
  return { answered, rows };
}

/**
 * Sezon bugün bitseydi (kendi lig tablomuza göre) Sezon Tahmini puanları: seasonPickPoints'in aynısı, cevap yerine tablo
 * (1. sıra, ilk 4 bölgesi, düşme bölgesi). Maç yoksa herkes 0. Yalnız gösterim; nihai puan admin cevabıyla.
 * @returns {{answered: string[], rows: [{player, champion, top4, relegated, points, picked, rank}]}}
 */
export function seasonPickPointsNow(model, table = leagueTable(model)) {
  const answers = table.played ? {
    champion: table.rows.filter((r) => r.rank === 1).map((r) => r.team),
    top4: table.rows.filter((r) => r.zone === "top4").map((r) => r.team),
    relegated: table.rows.filter((r) => r.zone === "relegated").map((r) => r.team),
  } : {};
  return seasonPickPoints({ ...model, seasonAnswers: answers });
}

/**
 * Oyuncunun sezon tahmini ve "şu an tutuyor" işaretleri (kendi lig tablomuza göre; yalnız işaret, puan değil).
 * @returns {{[soru]: null | [{team, holds: boolean, rank: number}]}}
 */
export function seasonPickStatus(model, player, table = leagueTable(model)) {
  const rankOf = new Map(table.rows.map((r) => [r.team, r]));
  const out = dict();
  for (const q of SEASON_QUESTIONS) {
    const picks = model.seasonPicks?.[player]?.[q];
    if (!Array.isArray(picks)) { out[q] = null; continue; }
    out[q] = picks.map((team) => {
      const r = rankOf.get(team);
      const holds = !!r && table.played > 0 &&
        (q === "champion" ? r.rank === 1 : q === "top4" ? r.zone === "top4" : r.zone === "relegated");
      return { team, holds, rank: r ? r.rank : null };
    });
  }
  return out;
}

// =============================================================================================
// KARNE (en fazla 5 kutu)
// =============================================================================================

/** Oyuncunun puanlanan maçları (sonuç ve tahmin iki tarafı dolu), kronolojik. */
function scored(model, player) {
  const out = [];
  for (const m of chronoMatches(model)) {
    const r = ptsAt(model, player, m.week, m.idx);
    if (r) out.push({ m, pred: predOf(model, player, m.week, m.idx), r });
  }
  return out;
}

/**
 * Kıl payı: tam skoru tek golle kaçıran tahminler (|ev farkı| + |deplasman farkı| = 1).
 * @returns {{count, played, examples: [{week, idx, home, away, pred, actual}]}}  examples: en yeni 3.
 */
export function nearMisses(model, player) {
  const list = scored(model, player);
  const miss = list.filter(({ pred, m, r }) => r.kind !== "exact" &&
    Math.abs(pred.home - m.actual.home) + Math.abs(pred.away - m.actual.away) === 1);
  return {
    count: miss.length, played: list.length,
    examples: miss.slice(-3).reverse().map(({ m, pred }) => ({
      week: m.week, idx: m.idx, home: m.home, away: m.away, pred: { home: pred.home, away: pred.away }, actual: { ...m.actual },
    })),
  };
}

/** Doğru fark: tam skor değil ama gol farkı doğru (2-0 dedin, 3-1 bitti; 1-1 dedin, 2-2 bitti). {count, played, pct} */
export function goalDiffHits(model, player) {
  const list = scored(model, player);
  const count = list.filter(({ pred, m, r }) => r.kind === "outcome" && pred.home - pred.away === m.actual.home - m.actual.away).length;
  return { count, played: list.length, pct: list.length ? Math.round((count / list.length) * 100) : null };
}

/**
 * Ruh ikizi: tahminleri en çok benzeyen oyuncu (sonuçlu maçlarda aynı taraf oranı; en az MIN_TWIN ortak maç).
 * @returns {null | {player, common, same, pct}}
 */
export function soulMate(model, player) {
  const matches = chronoMatches(model);
  let best = null;
  for (const other of PLAYERS) {
    if (other === player) continue;
    let common = 0, same = 0;
    for (const m of matches) {
      const a = predOf(model, player, m.week, m.idx), b = predOf(model, other, m.week, m.idx);
      if (!isComplete(a) || !isComplete(b)) continue;
      common++;
      if (sideOf(a) === sideOf(b)) same++;
    }
    if (common < MIN_TWIN) continue;
    const pct = Math.round((same / common) * 100);
    if (!best || pct > best.pct || (pct === best.pct && (common > best.common ||
      (common === best.common && compareNames(other, best.player) < 0)))) best = { player: other, common, same, pct };
  }
  return best;
}

const pctOrFrac = (n, d) => (d >= MIN_KARNE ? { value: Math.round((n / d) * 100), unit: "%", text: `%${Math.round((n / d) * 100)}` }
  : { value: d ? Math.round((n / d) * 100) : null, unit: "", text: `${n}/${d}` });

/**
 * Oyuncu karnesi: en fazla 5 kutu, sabit sıra: puan, tam skor (alt satır: doğru fark), taraf, kıl payı, ruh ikizi
 * (ruh ikizi hesaplanamazsa hafta birinciliği). Az veride (puanlanan maç < 10) yüzde yerine kesir ("5/8").
 * @returns {[{id, label, value: number|null, unit: "%"|"", text: string, sub: string|null, ratio: number|null}]}
 *   ratio 0–1: kutudaki küçük çubuk için (yoksa null).
 */
export function karneBoxes(model, player, now = Date.now()) {
  void now;
  const season = seasonTable(model);
  const row = season.rows.find((r) => r.player === player) || { total: 0, exact: 0, outcome: 0, played: 0, rank: null, weeksWon: 0 };
  const leader = season.rows.reduce((m, r) => Math.max(m, r.total), 0);
  const played = row.played;
  const exact = pctOrFrac(row.exact, played);
  const side = pctOrFrac(row.exact + row.outcome, played);
  const diff = goalDiffHits(model, player);
  const near = nearMisses(model, player);
  const twin = soulMate(model, player);
  const boxes = [
    { id: "puan", label: "puan", value: row.total, unit: "", text: String(row.total),
      sub: row.rank ? `${row.rank}. sırada` : null, ratio: leader ? row.total / leader : null },
    { id: "tam", label: "tam skor", ...exact,
      sub: played ? `doğru fark ${played >= MIN_KARNE ? `%${diff.pct}` : `${diff.count}/${played}`}` : null,
      ratio: played ? row.exact / played : null },
    { id: "taraf", label: "taraf", ...side, sub: null, ratio: played ? (row.exact + row.outcome) / played : null },
    { id: "kilpayi", label: "tek golle kaçan", value: near.count, unit: "", text: String(near.count),
      sub: near.examples[0] ? `${near.examples[0].pred.home}-${near.examples[0].pred.away} → ${near.examples[0].actual.home}-${near.examples[0].actual.away}` : null,
      ratio: played ? near.count / played : null },
    twin
      ? { id: "ikiz", label: "en çok benzeyen", value: twin.pct, unit: "%", text: twin.player, sub: `%${twin.pct} aynı tahmin yönü`, ratio: twin.pct / 100 }
      : { id: "birincilik", label: "hafta birinciliği", value: row.weeksWon, unit: "", text: String(row.weeksWon), sub: null, ratio: null },
  ];
  return boxes.slice(0, 5);
}
