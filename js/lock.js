// Kilit ve görünürlük kuralı (SQL'deki public.week_close_at / match_close_at / match_locked ve predictions_read ile aynı). Saf modül.
//
// 6. tur — HAFTALIK KİLİT (tek tanım; SQL, bildirim logic.ts ve arayüz metinleri aynı):
//   Haftanın kapanış anı weekCloseAt(w) = haftanın ertelenmemiş/iptal olmamış maçlarının en erken (kesin) kickoff'u − 1 saat.
//   Saati kesin olmayan (tentatif) maç varsa: (en erken kesin kickoff − 1 saat) ile (en erken tentatif kickoff'un İstanbul
//   günü − 2 gün, 19:00) değerlerinin ERKEN olanı. Kickoff hiç yoksa yalnız admin son saati.
//   14. iş — admin haftaya son saat (deadlines[w]) koyduysa kapanış ODUR (kuraldan erken ya da geç; iki kipte de). Tek istisna:
//   kesin saatli maç en geç kendi başlama saatinde kilitlenir (başlamış maç geç son saatle açık kalmaz). Kapanıp damgalanmış
//   haftaya konan son saat kilidi açmaz.
//   Ertelenen/iptal maç (PST/CANC/"Match Postponed"/"Match Cancelled") hesaba GİRMEZ ama haftayla birlikte kilitlenir.
//   Maç kilitli ⇔ hafta kapandı VEYA o maçın sonuç satırı var VEYA daha önce kilitlenmişti (fixtures.lockedAt; kapanışta
//   haftanın bütün maçlarına basılır, sonradan saat değişse de hafta yeniden açılmaz).
//   Görünürlük hafta bazında: kapanınca herkesin o haftaki tahmini, jokeri, grup dağılımı ve tepkiler açılır.
//   Kendi tahminin ve admin her zaman görür. Kilit puanlamayı değiştirmez.
//
// 13. iş — KAPANIŞ AYARI (admin; app_settings, model.settings; SQL public.close_mode / close_before, bildirim logic.ts aynı):
//   closeMode  "hafta" (varsayılan; yukarıdaki kural) | "mac" (her maç kendi saatine göre ayrı kapanır).
//   closeBeforeMin  0 | 15 | 30 | 60 (varsayılan) | 120 | 180: yukarıdaki "kesin kickoff − 1 saat" adayının süresi. Tentatif
//     kural (ilk tentatif günden 2 gün önce 19:00) iki kipte de aynen geçerli.
//   "mac" kipinde maçın kapanışı matchCloseAt(w, i) = en erkeni: (kesin kickoff − N dk) · (tentatifse ve son saat yoksa o
//     maçın İstanbul günü − 2 gün, 19:00) · o maçın kilit damgası; son saat varsa ilk ikisinin yerine son saat ile kesin
//     kickoff'un erkeni. Kendi saati olmayan maç (ertelenen/iptal ya da
//     saatsiz) haftanın saatli maçlarının EN GEÇ kapanışında kilitlenir ("haftayla birlikte"; sonradan oynansa da açılmaz).
//     Haftanın kapanışı weekCloseAt = maçların en erken kapanışı (ilk kilit; program bildirimi ve devre dondurma buna bakar);
//     hafta kapandı (isWeekClosed) ⇔ bütün maçlar kilitli. Görünürlük maç bazında: maç kilitlenince o maçın tahminleri,
//     tepkileri ve (joker o maçtaysa) jokeri açılır. Joker: konduğu maç kilitlenince değişmez; kilitli maça joker konmaz.
//   Ayar değişikliği geriye dönük kilit açmaz: değişiklikten ÖNCE o an kilitli bütün maçlar damgalanır (stampLocks; SQL
//   admin_set_setting → private.stamp_locks). Eski haftaların puanı etkilenmez.
//
// 14. iş — KİLİDİ AÇ (admin; fixtures.reopenUntil, SQL public.match_writable): yalnız YAZMA açılır. isWritable = kilitli değil VEYA
//   reopenUntil gelmedi. Başlamış/sonuçlanmış maç yalnız admin bilerek açtıysa (reopenStarted) açık sayılır; yoksa açıkken başlayan
//   ya da sonucu gelen maç o anda kapanır (saat sonradan değişse de). Tahmin/joker yazma yolları isWritable'a, görünürlük (canSee*, tepkiler, istatistik) isLocked'a bakar:
//   herkes birbirinin tahminini zaten gördü, yeniden açılınca gizlenmez.

import { ADMIN, WEEKS, MATCHES_PER_WEEK, isIdx, DEFAULT_SEASON_LOCK_AT } from "./data.js";
import { jokerOf, rulesActive, isDerbyMatch } from "./scoring.js";

const ts = (iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};
const MIN = 60000;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const IST = 3 * HOUR;   // Europe/Istanbul: 2016'dan beri sabit UTC+3

/** Varsayılan kapanış: ilk (kesin) maçtan bu kadar önce (closeBeforeMin ayarı yoksa). */
export const CLOSE_BEFORE_MS = HOUR;
/** Kapanış kipleri (SQL app_settings close_mode). */
export const CLOSE_MODES = Object.freeze(["hafta", "mac"]);
/** Kapanış dakika seçenekleri (SQL app_settings close_before_min). */
export const CLOSE_BEFORE_OPTIONS = Object.freeze([0, 15, 30, 60, 120, 180]);
export const DEFAULT_CLOSE_MODE = "hafta";
export const DEFAULT_CLOSE_BEFORE_MIN = 60;
/** Tentatif haftada kapanış: ilk tentatif maçın İstanbul günü − TENTATIVE_DAYS_BEFORE gün, TENTATIVE_CLOSE_HOUR:00. */
export const TENTATIVE_DAYS_BEFORE = 2;
export const TENTATIVE_CLOSE_HOUR = 19;
/** Kapanış hesabına girmeyen (ertelenen/iptal) maç durumları (SQL week_close_at ile aynı liste). */
export const POSTPONED_STATUSES = Object.freeze(["PST", "CANC", "Match Postponed", "Match Cancelled"]);
const POSTPONED = new Set(POSTPONED_STATUSES);

/** Geçerli kapanış kipi mi? */
export const isCloseMode = (v) => CLOSE_MODES.includes(v);
/** Geçerli dakika seçeneği mi? */
export const isCloseBefore = (v) => Number.isInteger(v) && CLOSE_BEFORE_OPTIONS.includes(v);

/** Modeldeki kapanış ayarı (bozuk/eksikse varsayılan): {mode, beforeMin, beforeMs}. */
export function closeRule(model) {
  const s = model?.settings || {};
  const mode = isCloseMode(s.closeMode) ? s.closeMode : DEFAULT_CLOSE_MODE;
  const beforeMin = isCloseBefore(s.closeBeforeMin) ? s.closeBeforeMin : DEFAULT_CLOSE_BEFORE_MIN;
  return { mode, beforeMin, beforeMs: beforeMin * MIN };
}

/** Süre metni: 0 → "", 15 → "15 dk", 60 → "1 saat", 120 → "2 saat". */
export function beforeText(min) {
  if (!min) return "";
  return min % 60 === 0 ? `${min / 60} saat` : `${min} dk`;
}

/**
 * Kuralın tek cümlesi (Kurallar penceresi, program penceresi, admin kartı):
 *   hafta: "Haftanın ilk maçından 1 saat önce bütün tahminler ve joker kapanır." (0: "Haftanın ilk maçı başlayınca …")
 *   mac:   "Her maç başlamadan 30 dk önce kapanır; joker konduğu maçla kilitlenir." (0: "Her maç başlayınca kapanır; …")
 */
export function closeRuleText(model) {
  const { mode, beforeMin } = closeRule(model);
  const b = beforeText(beforeMin);
  if (mode === "mac") {
    return `${b ? `Her maç başlamadan ${b} önce kapanır` : "Her maç başlayınca kapanır"}; joker konduğu maçla kilitlenir.`;
  }
  return `${b ? `Haftanın ilk maçından ${b} önce` : "Haftanın ilk maçı başlayınca"} bütün tahminler ve joker kapanır.`;
}

/**
 * Saati kesin olmayan haftanın kuralı (tentativeCloseMs ile aynı sabitler), tek cümle:
 *   hafta: "Saatler belli olmazsa ilk maç gününden 2 gün önce 19:00'da kapanır." · mac: "Saati belli olmayan maç, gününden …"
 */
export function tentativeRuleText(model) {
  const at = `${TENTATIVE_DAYS_BEFORE} gün önce ${TENTATIVE_CLOSE_HOUR}:00'da kapanır.`;   // ek saatin okunuşuna göre (on dokuz → 'da)
  return closeRule(model).mode === "mac" ? `Saati belli olmayan maç, gününden ${at}` : `Saatler belli olmazsa ilk maç gününden ${at}`;
}

/** O haftanın geçerli kural cümlesi: kapanışı saati kesin olmayan maç belirliyorsa onun kuralı, yoksa genel kural. */
export function weekRuleText(model, week, now = Date.now()) {
  return weekCloseInfo(model, week, now).source === "tentative" ? tentativeRuleText(model) : closeRuleText(model);
}

/** Henüz kapanmamış, kapanışı saati kesin olmayan maça bağlı hafta var mı (Kurallar penceresi istisnayı o zaman yazar)? */
export function hasTentativeWeek(model, now = Date.now()) {
  for (let w = 1; w <= WEEKS; w++) {
    const c = weekCloseInfo(model, w, now);
    if (!c.closed && c.source === "tentative") return true;
  }
  return false;
}

/** Kısa kural (dar satırlar, admin özeti): "ilk maçtan 1 saat önce" / "her maç 30 dk önce" / "her maç başlayınca". */
export function closeRuleShort(model) {
  const { mode, beforeMin } = closeRule(model);
  const b = beforeText(beforeMin);
  if (mode === "mac") return b ? `her maç ${b} önce` : "her maç başlayınca";
  return b ? `ilk maçtan ${b} önce` : "ilk maç başlayınca";
}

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

/** "hafta" kipinin kapanışı (saf): 6. tur kuralı, kesin kickoff adayı ayardaki dakikayla; son saat varsa kuralın yerine o. */
function weekCloseHafta(model, week, beforeMs) {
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
  if (deadline !== null) cands.push([deadline, "deadline"]);
  else {
    if (firm !== null) cands.push([firm - beforeMs, "kickoff"]);
    if (tent !== null) cands.push([tentativeCloseMs(tent), "tentative"]);
  }
  const stamped = stamps === MATCHES_PER_WEEK;
  if (stamped) cands.push([stampMin, "stamp"]);
  let at = null, source = null;
  for (const [t, s] of cands) if (at === null || t < at) { at = t; source = s; }
  return { at, source, tentative: tent !== null, firstKickoff: firm, firstTentative: tent, stamped };
}

/** Kesin (tentatif olmayan, ertelenmemiş) başlama saati (ms) ya da null: son saatli haftada maçın en geç kapanışı. */
function firmKickoffMs(model, week, idx) {
  const f = model.fixtures?.[week]?.[idx];
  return !f || f.tentative || POSTPONED.has(f.status) ? null : ts(f.kickoff);
}

/**
 * "mac" kipinde haftanın bütün maçlarının kapanışı (saf): [{at, source}] × 9.
 * Kendi adayı: kesin kickoff − N · tentatifse tentativeCloseMs. Kendi saati olmayan (ertelenen/iptal ya da saatsiz) maçın
 * adayı haftanın saatli maçlarının EN GEÇ adayı. Son saat varsa: son saat, kesin saatli maçta en geç kickoff. Sonra maçın kendi
 * damgasıyla en erkeni.
 */
function matchClosesMac(model, week, beforeMs) {
  const deadline = ts(model.deadlines?.[week]);
  const own = [];
  let latest = null;   // [ms, source]
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const f = model.fixtures?.[week]?.[i];
    const t = f ? ts(f.kickoff) : null;
    let c = null;
    if (f && !POSTPONED.has(f.status) && t !== null) {
      if (deadline !== null) c = f.tentative ? null : [t, "kickoff"];
      else c = f.tentative ? [tentativeCloseMs(t), "tentative"] : [t - beforeMs, "kickoff"];
      if (c && (latest === null || c[0] > latest[0])) latest = c;
      own.push({ c, timed: true });
    } else own.push({ c: null, timed: false });
  }
  const out = [];
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const cands = [];
    const o = own[i].timed ? own[i].c : deadline === null ? latest : null;
    if (o) cands.push(o);
    if (deadline !== null) cands.push([deadline, "deadline"]);
    const s = ts(model.fixtures?.[week]?.[i]?.lockedAt);
    if (s !== null) cands.push([s, "stamp"]);
    let at = null, source = null;
    for (const [t, src] of cands) if (at === null || t < at) { at = t; source = src; }
    out.push({ at, source, tentative: !!model.fixtures?.[week]?.[i]?.tentative && own[i].timed });
  }
  return out;
}

/**
 * Haftanın kapanış ayrıntısı (saf; şimdiye bağlı değil).
 * @returns {{at: number|null, source: "kickoff"|"tentative"|"deadline"|"stamp"|null, tentative: boolean,
 *   firstKickoff: number|null, firstTentative: number|null, stamped: boolean, mode: "hafta"|"mac"}}
 *   at: kapanış anı (ms) ya da null (ne kickoff ne son saat); "mac" kipinde maçların EN ERKEN kapanışı (ilk kilit).
 *   source: kapanışı belirleyen; tentative: haftada kesin olmayan saat var; firstKickoff: en erken kesin kickoff;
 *   stamped: haftanın bütün maçlarına kilit damgası basılmış (kapanmış hafta).
 */
export function weekClose(model, week) {
  const rule = closeRule(model);
  const base = weekCloseHafta(model, week, rule.beforeMs);
  if (rule.mode !== "mac") return { ...base, mode: "hafta" };
  let at = null, source = null;
  for (const c of matchClosesMac(model, week, rule.beforeMs)) if (c.at !== null && (at === null || c.at < at)) { at = c.at; source = c.source; }
  return { ...base, at, source, mode: "mac" };
}

/** Maçın kapanış ayrıntısı (saf): {at: ms|null, source}. "hafta" kipinde haftanın kapanışı (son saatliyse en geç kickoff). */
export function matchClose(model, week, idx) {
  const rule = closeRule(model);
  if (rule.mode !== "mac") {
    const c = weekCloseHafta(model, week, rule.beforeMs);
    const ko = ts(model.deadlines?.[week]) === null ? null : firmKickoffMs(model, week, idx);
    return ko !== null && ko < c.at ? { at: ko, source: "kickoff" } : { at: c.at, source: c.source };
  }
  const c = matchClosesMac(model, week, rule.beforeMs)[idx];
  return c ? { at: c.at, source: c.source } : { at: null, source: null };
}

/** Maçın kapanış anı (ms) ya da null (SQL public.match_close_at). */
export function matchCloseAt(model, week, idx) {
  return matchClose(model, week, idx).at;
}

/** Haftanın kapanış anı (ms) ya da null ("mac" kipinde ilk kapanış). now yalnız imza uyumu için (kural şimdiye bağlı değil). */
// eslint-disable-next-line no-unused-vars
export function weekCloseAt(model, week, now = Date.now()) {
  return weekClose(model, week).at;
}

const allMatches = (fn) => { for (let i = 0; i < MATCHES_PER_WEEK; i++) if (!fn(i)) return false; return true; };

/**
 * Hafta kapandı mı (herkesin tahmini görünür)? "mac" kipinde ve son saatli haftada (maçlar kendi saatinde ayrı kilitlenebilir):
 * bütün maçlar kilitliyse de kapanmıştır.
 */
export function isWeekClosed(model, week, now = Date.now()) {
  const mac = closeRule(model).mode === "mac";
  if (!mac) {
    const at = weekCloseAt(model, week, now);
    if (at !== null && now >= at) return true;
    if (ts(model.deadlines?.[week]) === null) return false;
  }
  return allMatches((i) => isLocked(model, week, i, now));
}

/**
 * Arayüz için kapanış durumu: {at: ISO|null, closed, left: ms|null (kapanmadıysa kalan), source, tentative,
 * firstKickoff: ISO|null}. Durum satırı: "Tahminler 1 sa 20 dk sonra kapanıyor" / "Tahminler kapandı · 19:00".
 * "mac" kipinde ve son saatin bir maçtan sonraya kaldığı haftada (maçlar ayrı kapanır) ayrıca {mode: "mac", next: idx|null,
 * lockedCount}: at = sıradaki (açık maçların en erken) kapanış, next o maç; hepsi kilitliyse closed ve at = en geç kapanış
 * (son kilit). (Diğer "hafta" kipi haftalarında biçim 6. turdaki gibi; kip için closeRule.)
 */
export function weekCloseInfo(model, week, now = Date.now()) {
  const rule = closeRule(model);
  const c = weekClose(model, week);
  const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());
  const closed = isWeekClosed(model, week, now);
  const closes = Array.from({ length: MATCHES_PER_WEEK }, (_, i) => matchClose(model, week, i));
  // geç son saat: açık maçlardan biri son saatten önce başlıyor ve kendi saatinde kapanacak
  const late = !closed && c.at !== null && closes.some((m, i) => m.at < c.at && !isLocked(model, week, i, now));
  if (rule.mode === "mac" || late) {
    const base = { tentative: c.tentative, firstKickoff: iso(c.firstKickoff), mode: "mac" };
    let next = null, nextAt = null, last = null, lastSrc = null, locked = 0, open = 0;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const m = closes[i];
      if (isLocked(model, week, i, now)) {
        locked++;
        const t = m.at ?? ts(model.fixtures?.[week]?.[i]?.lockedAt);
        if (t !== null && t <= now && (last === null || t > last)) { last = t; lastSrc = m.source; }
        continue;
      }
      open++;
      if (m.at !== null && (nextAt === null || m.at < nextAt)) { nextAt = m.at; next = i; }
    }
    if (open === 0) return { ...base, at: iso(last), closed: true, left: null, source: lastSrc, next: null, lockedCount: locked };
    const src = next === null ? null : closes[next].source;
    return {
      ...base, at: iso(nextAt), closed: false, left: nextAt === null ? null : nextAt - now, source: src,
      tentative: next !== null && src === "tentative" ? true : c.tentative, next, lockedCount: locked,
    };
  }
  let at = c.at;
  // geç son saatli haftada bütün maçlar kendi saatinde kilitlendiyse kapanış = en geç kilit (son saat henüz gelmedi)
  if (closed && now < at) at = Math.max(...Array.from({ length: MATCHES_PER_WEEK }, (_, i) => matchCloseAt(model, week, i)).filter((t) => t <= now));
  return {
    at: Number.isFinite(at) ? iso(at) : null,
    closed,
    left: c.at === null || closed ? null : c.at - now,
    source: c.source,
    tentative: c.tentative,
    firstKickoff: iso(c.firstKickoff),
  };
}

/** Görünürlük: "hafta" kipinde hafta kapanınca; "mac" kipinde bütün maçlar kilitlenince (geçmiş/ısı tabloları hafta bazlı). */
export const weekVisible = (model, week, now = Date.now()) => isWeekClosed(model, week, now);

export function isLocked(model, week, idx, now = Date.now()) {
  if (model.fixtures?.[week]?.[idx]?.lockedAt || hasResult(model, week, idx)) return true;
  const at = matchCloseAt(model, week, idx);
  return at !== null && now >= at;
}

// ---------- 14. iş: admin'in yeniden açtığı maç (SQL public.match_writable) ----------

/** Admin'in açtığı süre (ms) ya da null (açılmadı / süresi doldu / başlamışlar dahil değilken maç başladı ya da sonucu geldi). */
export function reopenUntil(model, week, idx, now = Date.now()) {
  const f = model.fixtures?.[week]?.[idx];
  const t = ts(f?.reopenUntil);
  if (t === null || t <= now) return null;
  if (f.reopenStarted) return t;
  if (matchStarted(model, week, idx, now)) return null;
  const ko = isPostponed(model, week, idx) ? null : ts(f.kickoff);   // saat sonradan öne alındıysa o saatte kapanır
  return ko !== null && ko < t ? ko : t;
}

/** YAZMA açık mı (tahmin, joker): kilitli değil ya da admin yeniden açtı. */
export function isWritable(model, week, idx, now = Date.now()) {
  return !isLocked(model, week, idx, now) || reopenUntil(model, week, idx, now) !== null;
}

/**
 * Haftanın yeniden açılmış (kilitli ama yazılabilir) maçları: {idxs, next: ms (sıradaki bitiş), until: ms (en geç bitiş)} ya da
 * null. next < until ise maçlar ayrı ayrı kapanır (maç saati gelen kapanır); durum satırları o zaman sıradakini yazar.
 */
export function reopenInfo(model, week, now = Date.now()) {
  const idxs = [];
  let until = null, next = null;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const t = reopenUntil(model, week, i, now);
    if (t === null || !isLocked(model, week, i, now)) continue;
    idxs.push(i);
    if (until === null || t > until) until = t;
    if (next === null || t < next) next = t;
  }
  return idxs.length ? { idxs, next, until } : null;
}

/** Maç başladı mı (SQL private.match_started): sonucu var ya da başlama saati geldi (ertelenen/iptal maçın saati sayılmaz). */
export function matchStarted(model, week, idx, now = Date.now()) {
  return hasResult(model, week, idx) || (!isPostponed(model, week, idx) && kickoffPassed(model, week, idx, now));
}

/**
 * Yapışkan kilit (SQL private.stamp_locks): şu an kilitli olup damgası olmayan maçlara lockedAt = şimdi basar (yerinde).
 * Kapanışı değiştirebilecek her işlemden (ayar, son saat, elle maç saati) ÖNCE çağrılır: geriye dönük kilit açılmaz.
 * week verilirse yalnız o hafta. Dönüş: damgalanan maç sayısı.
 */
export function stampLocks(model, now = Date.now(), week = null) {
  const stamps = [];
  for (let w = week ?? 1; w <= (week ?? WEEKS); w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const f = model.fixtures?.[w]?.[i];
      if (f && !f.lockedAt && isLocked(model, w, i, now)) stamps.push(f);
    }
  }
  const iso = new Date(now).toISOString();
  for (const f of stamps) f.lockedAt = iso;
  return stamps.length;
}

/** isAdmin: viewer oyuncu olsa da admin yetkisi varsa (Supabase'de admins tablosu) hepsini görür. */
export function canSeePrediction(model, viewer, owner, week, idx, now = Date.now(), isAdmin = false) {
  return isAdmin || viewer === ADMIN || viewer === owner || isLocked(model, week, idx, now);
}

// ---------- JOKER (SQL 70_game.sql jokers kuralıyla aynı) ----------

/**
 * Jokerin değiştirilip değiştirilemeyeceği. null: değiştirilebilir; yoksa neden kodu:
 *   "RULES"  — bu hafta çarpanlar geçerli değil (week < rulesFromWeek)
 *   "LOCKED" — mevcut joker maçı kilitli (o haftanın jokeri artık değişmez) ya da yeni maç kilitli (admin açtıysa değil)
 *   "DERBY"  — derbi maçı (10. tur): derbi zaten ×2, joker konmaz (SQL jokers politikası da reddeder)
 * idx null = jokeri kaldır. Aynı maça yeniden dokunmak (değişiklik yok) her zaman serbest.
 */
export function jokerProblem(model, player, week, idx, now = Date.now()) {
  if (!rulesActive(model, week)) return "RULES";
  const current = jokerOf(model, player, week);
  if (current === idx) return null;
  if (current !== null && !isWritable(model, week, current, now)) return "LOCKED";
  if (idx !== null && (!isIdx(idx) || !isWritable(model, week, idx, now))) return "LOCKED";
  if (idx !== null && isDerbyMatch(model, week, idx)) return "DERBY";
  return null;
}

/** Derbiye joker hatasının metni (depo, Supabase deposu ve arayüz aynı metni kullanır). */
export const JOKER_DERBY_MESSAGE = "Derbi zaten ×2, joker konmaz.";

/** Haftanın jokeri artık değişmez mi (joker maçı kilitlendi ve admin açmadı)? */
export function jokerFrozen(model, player, week, now = Date.now()) {
  const current = jokerOf(model, player, week);
  return current !== null && !isWritable(model, week, current, now);
}

/** Başkasının jokeri hafta kapanınca (ya da joker maçı kilitlenince) görünür; kendi ve admin her zaman. */
export function canSeeJoker(model, viewer, owner, week, now = Date.now(), isAdmin = false) {
  if (isAdmin || viewer === ADMIN || viewer === owner) return true;
  const current = jokerOf(model, owner, week);
  return current !== null && (isWeekClosed(model, week, now) || isLocked(model, week, current, now));
}

/**
 * Haftanın sıradaki kilidi: kapanış anı henüz gelmediyse {at: ISO, started: bool (haftada kilitli maç var mı)},
 * kapandıysa ya da kapanış bilinmiyorsa null. "hafta" kipinde hafta bir kerede kapanır; "mac" kipinde sıradaki açık maçın kapanışı.
 */
export function nextLock(model, week, now = Date.now()) {
  let at = weekCloseAt(model, week, now);
  if (closeRule(model).mode === "mac") {
    const info = weekCloseInfo(model, week, now);
    at = info.closed || info.at === null ? null : Date.parse(info.at);
  }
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
