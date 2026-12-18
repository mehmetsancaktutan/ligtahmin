// Kilit ve görünürlük kuralı (SQL'deki public.week_close_at / match_locked ve predictions_read ile aynı). Saf modül.
//
// 6. tur — HAFTALIK KİLİT (tek tanım; SQL, bildirim logic.ts ve arayüz metinleri aynı):
//   Haftanın kapanış anı weekCloseAt(w) = haftanın ertelenmemiş/iptal olmamış maçlarının en erken (kesin) kickoff'u − 1 saat.
//   Saati kesin olmayan (tentatif) maç varsa: (en erken kesin kickoff − 1 saat) ile (en erken tentatif kickoff'un İstanbul
//   günü − 2 gün, 19:00) değerlerinin ERKEN olanı. Admin haftaya son saat (deadlines[w]) koyduysa: son saat ile kesin
//   kickoff − 1 saatin erken olanı (tentatif tahmin yerine adminin saati geçer). Kickoff hiç yoksa yalnız son saat.
//   Ertelenen/iptal maç (PST/CANC/"Match Postponed"/"Match Cancelled") hesaba GİRMEZ ama haftayla birlikte kilitlenir.
//   Maç kilitli ⇔ hafta kapandı VEYA o maçın sonuç satırı var VEYA daha önce kilitlenmişti (fixtures.lockedAt; kapanışta
//   haftanın bütün maçlarına basılır, sonradan saat değişse de hafta yeniden açılmaz).
//   Görünürlük hafta bazında: kapanınca herkesin o haftaki tahmini, jokeri, grup dağılımı ve tepkiler açılır.
//   Kendi tahminin ve admin her zaman görür. Kilit puanlamayı değiştirmez.

import { ADMIN, WEEKS, MATCHES_PER_WEEK, isIdx, DEFAULT_SEASON_LOCK_AT } from "./data.js";
import { jokerOf, rulesActive, isDerbyMatch } from "./scoring.js";

const ts = (iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};
const HOUR = 3600000;
const DAY = 24 * HOUR;
const IST = 3 * HOUR;   // Europe/Istanbul: 2016'dan beri sabit UTC+3

/** Kapanış ilk (kesin) maçtan bu kadar önce. */
export const CLOSE_BEFORE_MS = HOUR;
/** Tentatif haftada kapanış: ilk tentatif maçın İstanbul günü − TENTATIVE_DAYS_BEFORE gün, TENTATIVE_CLOSE_HOUR:00. */
export const TENTATIVE_DAYS_BEFORE = 2;
export const TENTATIVE_CLOSE_HOUR = 19;
/** Kapanış hesabına girmeyen (ertelenen/iptal) maç durumları (SQL week_close_at ile aynı liste). */
export const POSTPONED_STATUSES = Object.freeze(["PST", "CANC", "Match Postponed", "Match Cancelled"]);
const POSTPONED = new Set(POSTPONED_STATUSES);

export function deadlinePassed(model, week, now = Date.now()) {
  const t = ts(model.deadlines?.[week]);
  return t !== null && t <= now;
}

/** Maçın başlama saati (ISO) ya da null. */
export function kickoffOf(model, week, idx) {
  return model.fixtures?.[week]?.[idx]?.kickoff || null;
}

export function kickoffPassed(model, week, idx, now = Date.now()) {
  const t = ts(kickoffOf(model, week, idx));
  return t !== null && t <= now;
}

export function hasResult(model, week, idx) {
  return !!model.results[week]?.[idx];
}

/** Saat kesin değil: başlama saati yok ya da TheSportsDB yer tutucusu / yalnız gün. */
export function kickoffUncertain(model, week, idx) {
  const f = model.fixtures?.[week]?.[idx];
  return !f || !ts(f.kickoff) || !!f.tentative;
}

/** Maç ertelendi/iptal (kapanış hesabına girmez). */
export function isPostponed(model, week, idx) {
  return POSTPONED.has(model.fixtures?.[week]?.[idx]?.status);
}

/** Tentatif kickoff'tan kapanış: İstanbul günü − 2 gün, 19:00 İstanbul (ms). */
export function tentativeCloseMs(kickoffMs) {
  const day = Math.floor((kickoffMs + IST) / DAY);
  return (day - TENTATIVE_DAYS_BEFORE) * DAY + TENTATIVE_CLOSE_HOUR * HOUR - IST;
}

/**
 * Haftanın kapanış ayrıntısı (saf; şimdiye bağlı değil).
 * @returns {{at: number|null, source: "kickoff"|"tentative"|"deadline"|"stamp"|null, tentative: boolean,
 *   firstKickoff: number|null, firstTentative: number|null, stamped: boolean}}
 *   at: kapanış anı (ms) ya da null (ne kickoff ne son saat); source: kapanışı belirleyen; tentative: haftada kesin olmayan saat var;
 *   firstKickoff: en erken kesin kickoff; stamped: haftanın bütün maçlarına kilit damgası basılmış (kapanmış hafta).
 */
export function weekClose(model, week) {
  let firm = null, tent = null, stampMin = null, stamps = 0;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const f = model.fixtures?.[week]?.[i];
    if (!f) continue;
    const s = ts(f.lockedAt);
    if (s !== null) { stamps++; if (stampMin === null || s < stampMin) stampMin = s; }
    if (POSTPONED.has(f.status)) continue;
    const t = ts(f.kickoff);
    if (t === null) continue;
    if (f.tentative) { if (tent === null || t < tent) tent = t; } else if (firm === null || t < firm) firm = t;
  }
  const deadline = ts(model.deadlines?.[week]);
  const cands = [];
  if (firm !== null) cands.push([firm - CLOSE_BEFORE_MS, "kickoff"]);
  if (tent !== null && deadline === null) cands.push([tentativeCloseMs(tent), "tentative"]);
  if (deadline !== null) cands.push([deadline, "deadline"]);
  const stamped = stamps === MATCHES_PER_WEEK;
  if (stamped) cands.push([stampMin, "stamp"]);
  let at = null, source = null;
  for (const [t, s] of cands) if (at === null || t < at) { at = t; source = s; }
  return { at, source, tentative: tent !== null, firstKickoff: firm, firstTentative: tent, stamped };
}

/** Haftanın kapanış anı (ms) ya da null. now yalnız imza uyumu için (kural şimdiye bağlı değil). */
// eslint-disable-next-line no-unused-vars
export function weekCloseAt(model, week, now = Date.now()) {
  return weekClose(model, week).at;
}

/** Hafta kapandı mı (tahmin ve joker yazma kapalı, herkesin tahmini görünür)? */
export function isWeekClosed(model, week, now = Date.now()) {
  const at = weekCloseAt(model, week, now);
  return at !== null && now >= at;
}

/**
 * Arayüz için kapanış durumu: {at: ISO|null, closed, left: ms|null (kapanmadıysa kalan), source, tentative,
 * firstKickoff: ISO|null}. Durum satırı: "Tahminler 1 sa 20 dk sonra kapanıyor" / "Tahminler kapandı · 19:00".
 */
export function weekCloseInfo(model, week, now = Date.now()) {
  const c = weekClose(model, week);
  const closed = c.at !== null && now >= c.at;
  return {
    at: c.at === null ? null : new Date(c.at).toISOString(),
    closed,
    left: c.at === null || closed ? null : c.at - now,
    source: c.source,
    tentative: c.tentative,
    firstKickoff: c.firstKickoff === null ? null : new Date(c.firstKickoff).toISOString(),
  };
}

/** Görünürlük hafta bazında: hafta kapanınca herkesin o haftaki tahmini/jokeri/dağılımı/tepkileri açılır. */
export const weekVisible = (model, week, now = Date.now()) => isWeekClosed(model, week, now);

export function isLocked(model, week, idx, now = Date.now()) {
  return !!model.fixtures?.[week]?.[idx]?.lockedAt || hasResult(model, week, idx) || isWeekClosed(model, week, now);
}

/** isAdmin: viewer oyuncu olsa da admin yetkisi varsa (Supabase'de admins tablosu) hepsini görür. */
export function canSeePrediction(model, viewer, owner, week, idx, now = Date.now(), isAdmin = false) {
  return isAdmin || viewer === ADMIN || viewer === owner || isLocked(model, week, idx, now);
}

// ---------- JOKER (SQL 70_game.sql jokers kuralıyla aynı) ----------

/**
 * Jokerin değiştirilip değiştirilemeyeceği. null: değiştirilebilir; yoksa neden kodu:
 *   "RULES"  — bu hafta çarpanlar geçerli değil (week < rulesFromWeek)
 *   "LOCKED" — mevcut joker maçı kilitli (o haftanın jokeri artık değişmez) ya da yeni maç kilitli
 *   "DERBY"  — derbi maçı (10. tur): derbi zaten ×2, joker konmaz (SQL jokers politikası da reddeder)
 * idx null = jokeri kaldır. Aynı maça yeniden dokunmak (değişiklik yok) her zaman serbest.
 */
export function jokerProblem(model, player, week, idx, now = Date.now()) {
  if (!rulesActive(model, week)) return "RULES";
  const current = jokerOf(model, player, week);
  if (current === idx) return null;
  if (current !== null && isLocked(model, week, current, now)) return "LOCKED";
  if (idx !== null && (!isIdx(idx) || isLocked(model, week, idx, now))) return "LOCKED";
  if (idx !== null && isDerbyMatch(model, week, idx)) return "DERBY";
  return null;
}

/** Derbiye joker hatasının metni (depo, Supabase deposu ve arayüz aynı metni kullanır). */
export const JOKER_DERBY_MESSAGE = "Derbi zaten ×2, joker konmaz.";

/** Haftanın jokeri artık değişmez mi (joker maçı kilitlendi)? */
export function jokerFrozen(model, player, week, now = Date.now()) {
  const current = jokerOf(model, player, week);
  return current !== null && isLocked(model, week, current, now);
}

/** Başkasının jokeri hafta kapanınca (ya da joker maçı kilitlenince) görünür; kendi ve admin her zaman. */
export function canSeeJoker(model, viewer, owner, week, now = Date.now(), isAdmin = false) {
  if (isAdmin || viewer === ADMIN || viewer === owner) return true;
  const current = jokerOf(model, owner, week);
  return current !== null && (isWeekClosed(model, week, now) || isLocked(model, week, current, now));
}

/**
 * Haftanın sıradaki (tek) kilidi: kapanış anı henüz gelmediyse {at: ISO, started: bool (haftada kilitli maç var mı)},
 * kapandıysa ya da kapanış bilinmiyorsa null. (6. tur: maç maç değil, hafta bir kerede kapanır.)
 */
export function nextLock(model, week, now = Date.now()) {
  const at = weekCloseAt(model, week, now);
  if (at === null || at <= now) return null;
  let started = false;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) if (isLocked(model, week, i, now)) { started = true; break; }
  return { at: new Date(at).toISOString(), started };
}

/**
 * Son saat kullanılmıyorsa açılış haftası: en az 5 maçı hâlâ oynanmamış (sonuçsuz ve başlama saati
 * en çok 12 saat önce ya da bilinmiyor) ilk hafta. Tek tük ertelenen maçlar haftayı öne çekmez.
 * Başlama saatleri hiç bilinmiyorsa null (çağıran eski kurala döner).
 */
export function kickoffWeek(model, now = Date.now()) {
  let known = false;
  for (let w = 1; w <= WEEKS && !known; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) if (ts(kickoffOf(model, w, i)) !== null) { known = true; break; }
  }
  if (!known) return null;
  for (let w = 1; w <= WEEKS; w++) {
    let open = 0;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      if (hasResult(model, w, i)) continue;
      const t = ts(kickoffOf(model, w, i));
      if (t === null || t >= now - 12 * 3600 * 1000) open++;
    }
    if (open >= 5) return w;
  }
  return null;
}

// ---------- SEZON TAHMİNİ (SQL 80_season.sql season_picks kuralıyla aynı) ----------

/** Sezon tahmini kilidi (ms): model.settings.seasonLockAt geçerliyse o, değilse varsayılan (15 Ocak 2027 12:00 TSİ). */
export function seasonLockAt(model) {
  return ts(model?.settings?.seasonLockAt) ?? Date.parse(DEFAULT_SEASON_LOCK_AT);
}

/** Sezon tahminleri kilitli mi (kilit anı geldi)? Kilitten sonra kimse yazamaz, herkes herkesinkini görür. */
export function seasonLocked(model, now = Date.now()) {
  return now >= seasonLockAt(model);
}

/** Başkasının sezon tahmini kilitten sonra görünür; kendi ve admin her zaman. */
export function canSeeSeasonPick(model, viewer, owner, now = Date.now(), isAdmin = false) {
  return isAdmin || viewer === ADMIN || viewer === owner || seasonLocked(model, now);
}
