// Veri deposu arayüzü. Üç uygulama: demo (store-demo.js), yedek (salt okunur) ve Supabase (store-supabase.js).
//
//   store.mode                         "demo" | "yedek" | "supabase"
//   store.readOnly                     true ise yazma çağrıları reddedilir
//   await store.load()              -> model  (legacy.js'teki model + fixtures + resultSource; kopya döner)
//   await store.savePredictions(player, week, {idx: {home, away} | null})   null = sil
//   await store.saveResults(week, {idx: {home, away} | null})
//   await store.setDeadline(week, iso | null)
//   await store.exportLegacy()      -> eski biçimde kayıt
//   Oturum:   session() -> {player, isAdmin, userId} | null · signIn(login, pw) · signOut() · changePassword(pw)
//   Canlı:    subscribe(onChange, onStatus) -> abonelikten çık fonksiyonu
//   Admin:    importLegacy(preds, res) · acceptApi(w, i) · conflicts() · syncStatus()
//   Bildirim: prefs() · setPrefs({reminders, results}) · vapidKey() · savePushSub(sub) · deletePushSub(endpoint) · sendTestPush()
//   Davet:    claimInvite(code, pw) -> {login}  (giriş yapmadan; sonra signIn(login, pw))
//             createInvite({player} | {admin: true}) -> "AKD-XXXX-XXXX" (admin) · inviteStatus() -> [{player, admin,
//             linked, pending, expiresAt}] (admin; son satır admin hesabı)
//
//   Oyun (4. tur): setJoker(player, week, idx | null)   null = jokeri kaldır; kilit kuralı (lock.js jokerProblem)
//             setRulesFromWeek(week) (admin; 99 = kapalı)
//   Tepki:    reactions(week) -> {[idx]: {[target]: {[emoji]: count, mine?: emoji}}}   (yalnız kilitli maçlar)
//             setReaction(target, week, idx, emoji | null)   null = tepkiyi kaldır
//             Demo: kim adına? actAs(player) ile seçilir (ya da son parametre: reactions(week, viewer),
//             setReaction(target, week, idx, emoji, reactor)). Supabase oturumdaki oyuncuyu kullanır.
//             Tepkiler model'e karışmaz; ayrı yüklenir. Supabase'de subscribe() "reactions" tablosu için de haber verir.
//
//   5. tur:   saveSeasonPick(player, question, teams | null)   sezon tahmini (kilit: lock.js seasonLocked; kural seasonPickProblem)
//             setSeasonAnswer(question, teams | null)          (admin) nihai cevap
//             setSetting(key, value)                           (admin) "rules_from_week" | "season_lock_at" | "relegation_count"
//             resultLog(limit = 20) -> [{id, week, idx, home, away, op, old:{home, away, source}, new:{...}, actor, at}] (admin)
//             resultWarnings() -> [{week, idx, home, away, kickoff, kind: "gecikti"|"takip_bitti"}]           (admin)
//             now() -> ms   deponun saati (demo ?simdi=... ile değişebilir; Supabase'de gerçek saat)
//
//   14. iş:   (hepsi admin; hata StoreError)
//             reopen(week, idx | null, untilIso, started) -> {opened, skippedStarted}   kilidi aç (yalnız yazma; lock.js isWritable)
//             reclose(week, idx | null) -> {closed}                                     hemen kapat
//             setPredictionFor(player, week, idx, {home, away} | null) · setJokerFor(player, week, idx | null) -> değişti mi
//             setFixture(week, idx, {kickoff?, status?}) · autoFixture(week, idx)       elle saat/erteleme · otomatiğe dön
//             setTeam(player, takımKodu) · unlink(player) -> yeni davet kodu · adminLog(limit) -> [{id, at, actor, action, detail}]
//             players() -> [{id, name, login, team}] · openNames() -> hesabı açılmamış adlar (giriş ekranı)
//
// Model'e eklenenler (eski biçim yalnız settings/jokers'ı __SETTINGS__/__JOKERS__ olarak taşır):
//   fixtures:     {hafta: {idx: {home, away, kickoff: ISO|null, status: string|null, tentative, lockedAt,
//                 reopenUntil: ISO|null, reopenStarted: bool, manual: bool, autoState: {kickoff, tentative, status}|null}}}   (son dördü 14. iş)
//   byAdmin:      {oyuncu: {hafta: {idx: true}}}   tahmini admin girdi (herkese görünür işaret)
//   resultSource: {hafta: {idx: "admin"|"api"|"legacy"}}
//   settings:     {rulesFromWeek}   joker/derbi çarpanlarının başladığı hafta (99 = kapalı)
//   jokers:       {oyuncu: {hafta: idx}}   (Supabase'de başkasının jokeri ancak joker maçı kilitlenince gelir)
//   settings:     + seasonLockAt (ISO), relegationCount (1-6), halfFreeze (sunucunun devre dondurma görüntüsü ya da yok:
//                 {at: ISO, players: {oyuncu: {points, exact, outcome}}, robot: {points, exact, outcome}})
//   seasonPicks:  {oyuncu: {champion|top4|relegated: [takım]}}  (Supabase'de başkasınınki ancak kilitten sonra gelir)
//   seasonAnswers:{soru: [takım]}  (admin girer)
//   7. tur:   goals: {hafta: {idx: [{minute, side: "home"|"away", player, assist, kind: "goal"|"penalty"|"own"}]}} (dakikaya göre;
//             Supabase public.goals, demo js/demo-real.js; ücretsiz katmanda eksik olabilir — js/league.js matchGoals.complete)
//             programAt: {hafta: ISO}  saatleri kesinleştiği an (weeks.program_at; demoda yok)
//   6. tur:   pushStatus() -> [{player, admin, linked, push, reminders}] (admin; admin_push_status RPC'si, adres dönmez)
//
// Depo kilidi kendisi de uygular: kilitli maça tahmin yazma StoreError("LOCKED") ile reddedilir
// (Supabase'de asıl kilidi RLS yapar). Toplu kayıt ya hep ya hiç: bir maç bile kilitliyse hiçbiri yazılmaz.

import { FIXTURES, PLAYERS, TEAM_NAMES, isPlayer, isWeek, isIdx, isScore, WEEKS, MATCHES_PER_WEEK, SEASON_QUESTIONS } from "./data.js";
import { dict, hasOwn, isPlainObject, canonicalInt, normalizeIso } from "./util.js";
import {
  isLocked, isWritable, matchStarted, isPostponed, jokerProblem, seasonLocked, JOKER_DERBY_MESSAGE, isCloseMode, isCloseBefore, stampLocks,
} from "./lock.js";
import { cloneModel, cleanTeamList } from "./legacy.js";
import { isComplete, relegationCount, RULES_OFF, rulesActive, isDerbyMatch } from "./scoring.js";

export const RESULT_SOURCES = Object.freeze(["admin", "api", "legacy"]);

export class StoreError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = "StoreError";
    this.code = code;
    this.detail = detail;
  }
}

/** {idx: {home,away}|null} -> [[idx, entry|null]]; geçersizse StoreError. */
export function normalizeChanges(changes) {
  if (!isPlainObject(changes)) throw new StoreError("INVALID", "Değişiklik listesi geçersiz.");
  const out = [];
  for (const key of Object.keys(changes)) {
    const idx = canonicalInt(key);
    if (idx === null || !isIdx(idx)) throw new StoreError("INVALID", "Maç sırası geçersiz.", { idx: key });
    const v = changes[key];
    if (v === null) { out.push([idx, null]); continue; }
    if (!isPlainObject(v)) throw new StoreError("INVALID", "Skor geçersiz.", { idx });
    const home = hasOwn(v, "home") ? v.home : null;
    const away = hasOwn(v, "away") ? v.away : null;
    if ((home !== null && !isScore(home)) || (away !== null && !isScore(away))) {
      throw new StoreError("INVALID", "Skor geçersiz.", { idx });
    }
    if (home === null && away === null) { out.push([idx, null]); continue; }
    out.push([idx, { home, away }]);
  }
  return out;
}

/** Tahminleri modele uygular (yerinde). Kilit ve doğrulama burada. */
export function applyPredictions(model, player, week, changes, now) {
  if (!isPlayer(player)) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
  if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
  const list = normalizeChanges(changes);
  const locked = list.filter(([idx]) => !isWritable(model, week, idx, now)).map(([idx]) => idx);
  if (locked.length) {
    throw new StoreError("LOCKED", "Kilitli maçın tahmini değiştirilemez.", { week, idx: locked });
  }
  // skor değişmediyse "admin girdi" işareti durur (SQL predictions_by_admin tetiği)
  for (const [idx, entry] of list) putPrediction(model, player, week, idx, entry, isByAdmin(model, player, week, idx) && sameEntry(model.predictions[player]?.[week]?.[idx], entry));
  return list.length;
}

const sameEntry = (a, b) => (a?.home ?? null) === (b?.home ?? null) && (a?.away ?? null) === (b?.away ?? null);

/** Tahmini yazar/siler (yerinde, kuralsız) ve "admin girdi" işaretini günceller. */
function putPrediction(model, player, week, idx, entry, byAdmin) {
  if (entry) {
    ((model.predictions[player] ??= dict())[week] ??= dict())[idx] = entry;
  } else if (model.predictions[player]?.[week]) {
    delete model.predictions[player][week][idx];
    if (!Object.keys(model.predictions[player][week]).length) delete model.predictions[player][week];
  }
  if (entry && byAdmin) (((model.byAdmin ??= dict())[player] ??= dict())[week] ??= dict())[idx] = true;
  else if (model.byAdmin?.[player]?.[week]) delete model.byAdmin[player][week][idx];
}

/** Bu tahmini admin mi girdi (SQL predictions.by_admin)? */
export const isByAdmin = (model, player, week, idx) => model?.byAdmin?.[player]?.[week]?.[idx] === true;

// ---------- 14. iş: admin yetkileri (SQL 90_admin.sql ile aynı kurallar; hepsi yerinde uygular) ----------

export const REOPEN_MAX_MS = 14 * 86400000;
const needWeek = (week) => { if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz."); };
const needMatch = (week, idx) => { needWeek(week); if (!isIdx(idx)) throw new StoreError("INVALID", "Maç geçersiz."); };
const scopeOf = (week, idx) => {
  needWeek(week);
  if (idx === null) return Array.from({ length: MATCHES_PER_WEEK }, (_, i) => i);
  needMatch(week, idx);
  return [idx];
};

/**
 * Kilidi aç (admin_reopen): haftanın (idx null) kapalı maçları ya da tek maç, until'e kadar. started false: başlamış/sonuçlanmış maç atlanır,
 * açılan maç başlayınca kapanır (reopenStarted false). started true: hepsi süre dolana kadar açık. @returns {{opened, skippedStarted}}
 */
export function applyReopen(model, week, idx, untilIso, started = false, now = Date.now()) {
  const list = scopeOf(week, idx);
  const until = Date.parse(untilIso ?? "");
  if (!Number.isFinite(until) || until <= now || until > now + REOPEN_MAX_MS) {
    throw new StoreError("INVALID", "Süre şimdi ile 14 gün arasında olmalı.");
  }
  let opened = 0, skippedStarted = 0;
  for (const i of list) {
    if (!started && matchStarted(model, week, i, now)) { skippedStarted++; continue; }
    if (!isLocked(model, week, i, now)) continue;   // hâlâ açık maç kendi kuralında kalır
    const f = model.fixtures[week][i];
    const ko = Date.parse(f.kickoff ?? "");
    const cut = !started && Number.isFinite(ko) && !isPostponed(model, week, i) ? Math.min(until, ko) : until;
    f.reopenUntil = new Date(cut).toISOString();
    f.reopenStarted = !!started;
    opened++;
  }
  return { opened, skippedStarted };
}

/** Hemen kapat (admin_reclose): yeniden açma biter, açık maç damgalanır. @returns {{closed}} yazmaya açıkken kapanan maç sayısı */
export function applyReclose(model, week, idx, now = Date.now()) {
  const list = scopeOf(week, idx);
  const closed = list.filter((i) => isWritable(model, week, i, now)).length;
  if (closed) {
    for (const i of list) {
      const f = model.fixtures[week][i];
      f.reopenUntil = null;
      f.reopenStarted = false;
      f.lockedAt ??= new Date(now).toISOString();
    }
  }
  return { closed };
}

/** Admin oyuncunun tahminini yazar (kilitli maç dahil); entry null = sil. @returns {boolean} değişti mi */
export function applyAdminPrediction(model, player, week, idx, entry) {
  if (!isPlayer(player)) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
  needMatch(week, idx);
  const [[, next]] = normalizeChanges({ [idx]: entry });
  if (next && !isComplete(next)) throw new StoreError("INVALID", "İki skoru da gir.", { week, idx });
  const cur = model.predictions[player]?.[week]?.[idx] || null;
  if (sameEntry(cur, next)) return false;
  putPrediction(model, player, week, idx, next, true);
  return true;
}

/** Admin oyuncunun jokerini koyar/taşır/kaldırır (kilitli maç dahil); derbi yasağı ve kural haftası geçerli. */
export function applyAdminJoker(model, player, week, idx) {
  if (!isPlayer(player)) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
  needWeek(week);
  if (idx !== null) {
    needMatch(week, idx);
    if (!rulesActive(model, week)) throw new StoreError("RULES", "Bu hafta joker yok.", { week });
    if (isDerbyMatch(model, week, idx)) throw new StoreError("DERBY", JOKER_DERBY_MESSAGE, { week, idx });
  }
  if ((model.jokers?.[player]?.[week] ?? null) === idx) return false;
  model.jokers ??= dict();
  if (idx === null) {
    delete model.jokers[player][week];
    if (!Object.keys(model.jokers[player]).length) delete model.jokers[player];
  } else (model.jokers[player] ??= dict())[week] = idx;
  return true;
}

/** Elle ayarlanabilen maç durumları (admin_set_fixture). */
export const FIXTURE_STATUSES = Object.freeze(["NS", "PST", "CANC"]);
const KICKOFF_RANGE_MS = 400 * 86400000;

/** Maç saatini/durumunu elle ayarlar (verilmeyen alan kalır). Önce damga: kapanmış maçı açmaz. */
export function applyFixture(model, week, idx, { kickoff = null, status = null } = {}, now = Date.now()) {
  needMatch(week, idx);
  if (kickoff === null && status === null) throw new StoreError("INVALID", "Saat ya da durum gerekli.");
  if (status !== null && !FIXTURE_STATUSES.includes(status)) throw new StoreError("INVALID", "Durum geçersiz.");
  const iso = kickoff === null ? null : normalizeIso(kickoff);
  if (kickoff !== null && (!iso || Math.abs(Date.parse(iso) - now) > KICKOFF_RANGE_MS)) throw new StoreError("INVALID", "Saat geçersiz.");
  stampLocks(model, now, week);
  const f = model.fixtures[week][idx];
  if (!f.manual) f.autoState = { kickoff: f.kickoff, tentative: f.tentative, status: f.status };
  if (iso) { f.kickoff = iso; f.tentative = false; }
  if (status !== null) f.status = status;
  f.manual = true;
}

/** Otomatiğe dön: saat/durum otomatiğin son değerine döner. @returns {boolean} değişti mi */
export function applyAutoFixture(model, week, idx, now = Date.now()) {
  needMatch(week, idx);
  const f = model.fixtures[week][idx];
  if (!f.manual) return false;
  stampLocks(model, now, week);
  const a = f.autoState || {};
  f.kickoff = normalizeIso(a.kickoff) || null;
  f.tentative = a.tentative === true;
  f.status = cleanStatus(a.status);
  f.manual = false;
  f.autoState = null;
  return true;
}

/** admin_recent_log satırları → [{id, at, actor, action, detail}]; bozuk satır atlanır (metni ui/admin.js adminLogText). */
export function normalizeAdminLog(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(r) || typeof r.action !== "string") continue;
    const at = normalizeIso(typeof r.at === "string" ? r.at : r.at instanceof Date ? r.at.toISOString() : "");
    if (!at) continue;
    out.push({
      id: Number(r.id) || 0, at, action: r.action, detail: isPlainObject(r.detail) ? r.detail : {},
      actor: typeof r.actor === "string" && r.actor.length <= 40 ? r.actor : null,
    });
  }
  return out;
}

/** Takım kodunun geçerliliği (admin_set_team). */
export const isTeamCode = (t) => typeof t === "string" && hasOwn(TEAM_NAMES, t);

/** Gerçek skorları uygular (admin; kaynak "admin" olur). Gerçek skor kilitten etkilenmez. */
export function applyResults(model, week, changes) {
  if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
  const list = normalizeChanges(changes);
  for (const [idx, entry] of list) {
    if (entry) {
      (model.results[week] ??= dict())[idx] = entry;
      ((model.resultSource ??= dict())[week] ??= dict())[idx] = "admin";
    } else if (model.results[week]) {
      delete model.results[week][idx];
      if (!Object.keys(model.results[week]).length) delete model.results[week];
      if (model.resultSource?.[week]) delete model.resultSource[week][idx];
    }
  }
  return list.length;
}

/**
 * Jokeri uygular (yerinde). idx null = kaldır. Kural: lock.js jokerProblem.
 * @returns {boolean} değişiklik oldu mu
 */
export function applyJoker(model, player, week, idx, now) {
  if (!isPlayer(player)) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
  if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
  if (idx !== null && !isIdx(idx)) throw new StoreError("INVALID", "Maç sırası geçersiz.");
  const problem = jokerProblem(model, player, week, idx, now);
  if (problem === "RULES") throw new StoreError("RULES", "Bu hafta joker yok.", { week });
  if (problem === "LOCKED") throw new StoreError("LOCKED", "Joker maçı kilitli; joker artık değişmez.", { week, idx });
  if (problem === "DERBY") throw new StoreError("DERBY", JOKER_DERBY_MESSAGE, { week, idx });
  model.jokers ??= dict();
  const current = model.jokers[player]?.[week] ?? null;
  if (current === idx) return false;
  if (idx === null) {
    delete model.jokers[player][week];
    if (!Object.keys(model.jokers[player]).length) delete model.jokers[player];
  } else {
    (model.jokers[player] ??= dict())[week] = idx;
  }
  return true;
}

// ---------- 5. tur: sezon tahmini ve ayarlar ----------

/** Sorunun istediği takım sayısı: şampiyon 1, ilk 4: 4, düşenler: relegationCount (ayar). */
export function seasonTeamCount(model, question) {
  return question === "champion" ? 1 : question === "top4" ? 4 : question === "relegated" ? relegationCount(model) : 0;
}

/**
 * Sezon tahmini yazılabilir mi? null: evet; yoksa kod: INVALID (oyuncu/soru/takım listesi/sayı) ya da LOCKED (kilit geçti).
 * teams null = tahmini sil. Sıra önemsiz (ilk 4 ve düşenler), takımlar birbirinden farklı ve bilinen takımlar.
 */
export function seasonPickProblem(model, player, question, teams, now = Date.now()) {
  if (!isPlayer(player) || !SEASON_QUESTIONS.includes(question)) return "INVALID";
  if (teams !== null) {
    const list = cleanTeamList(teams);
    if (!list || list.length !== seasonTeamCount(model, question)) return "INVALID";
  }
  if (seasonLocked(model, now)) return "LOCKED";
  return null;
}

const SEASON_MESSAGES = {
  INVALID: "Sezon tahmini geçersiz.",
  LOCKED: "Sezon tahminleri kilitlendi.",
};
export const seasonError = (code, detail) => new StoreError(code, SEASON_MESSAGES[code] || "Sezon tahmini kaydedilemedi.", detail);

/** Sezon tahminini uygular (yerinde). @returns {boolean} değişiklik oldu mu */
export function applySeasonPick(model, player, question, teams, now) {
  const problem = seasonPickProblem(model, player, question, teams, now);
  if (problem) throw seasonError(problem, { question });
  model.seasonPicks ??= dict();
  const cur = model.seasonPicks[player]?.[question] ?? null;
  if (teams === null) {
    if (!cur) return false;
    delete model.seasonPicks[player][question];
    if (!Object.keys(model.seasonPicks[player]).length) delete model.seasonPicks[player];
    return true;
  }
  const list = cleanTeamList(teams);
  if (cur && cur.length === list.length && cur.every((t, i) => t === list[i])) return false;
  (model.seasonPicks[player] ??= dict())[question] = list;
  return true;
}

/** Nihai cevabı uygular (admin; kilitten bağımsız). teams null = sil. */
export function applySeasonAnswer(model, question, teams) {
  if (!SEASON_QUESTIONS.includes(question)) throw seasonError("INVALID", { question });
  model.seasonAnswers ??= dict();
  if (teams === null) { delete model.seasonAnswers[question]; return; }
  const list = cleanTeamList(teams);
  if (!list || list.length !== seasonTeamCount(model, question)) throw seasonError("INVALID", { question });
  model.seasonAnswers[question] = list;
}

const ISO_ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$/;
/** Saat dilimli ISO zaman (SQL private.json_ts_problem ile aynı biçim, 2020–2100) → normalleştirilmiş ISO ya da null. */
export function isoWithZone(value) {
  if (typeof value !== "string" || !ISO_ZONED.test(value)) return null;
  const iso = normalizeIso(value);
  if (!iso) return null;
  const t = Date.parse(iso);
  return t >= Date.UTC(2020, 0, 1) && t <= Date.UTC(2100, 0, 1) ? iso : null;
}

/** Admin ayarları (SQL admin_set_setting ile aynı kural). Anahtar → model.settings alanı. */
export const SETTING_KEYS = Object.freeze({
  rules_from_week: "rulesFromWeek", season_lock_at: "seasonLockAt", relegation_count: "relegationCount",
  close_mode: "closeMode", close_before_min: "closeBeforeMin",
});
/**
 * Tahmin kapanışı ayarları (13. iş): değişmeden önce kilitli maçlar damgalanır (lock.stampLocks; SQL admin_set_setting).
 * "close_rule" = {close_mode?, close_before_min?}: ikisini TEK damgayla birlikte yazar (Admin "Kaydet"); kendisi saklanmaz.
 */
export const CLOSE_SETTING_KEYS = Object.freeze(["close_mode", "close_before_min", "close_rule"]);

/** Ayar değeri geçerli mi? null: evet; yoksa kullanıcıya gösterilecek kısa metin. */
export function settingProblem(model, key, value, now = Date.now()) {
  if (key === "close_rule") {
    if (!isPlainObject(value)) return "Kapanış ayarı geçersiz.";
    const keys = Object.keys(value);
    if (!keys.length || keys.some((k) => k !== "close_mode" && k !== "close_before_min")) return "Kapanış ayarı geçersiz.";
    for (const k of keys) { const p = settingProblem(model, k, value[k], now); if (p) return p; }
    return null;
  }
  if (!hasOwn(SETTING_KEYS, key)) return "Bilinmeyen ayar.";
  if (key === "rules_from_week") return Number.isInteger(value) && value >= 1 && value <= RULES_OFF ? null : "Hafta 1-99 olmalı (99 = kapalı).";
  if (key === "relegation_count") return Number.isInteger(value) && value >= 1 && value <= 6 ? null : "Düşen takım sayısı 1-6 olmalı.";
  if (key === "close_mode") return isCloseMode(value) ? null : "Kapanış kipi geçersiz.";
  if (key === "close_before_min") return isCloseBefore(value) ? null : "Süre 0, 15, 30, 60, 120 ya da 180 dakika olmalı.";
  const iso = isoWithZone(value);
  if (!iso) return "Tarih geçersiz (saat dilimli olmalı).";
  if (seasonLocked(model, now) && Date.parse(iso) > now) return "Sezon tahminleri kilitlendi; yeniden açılamaz.";
  return null;
}

/**
 * Ayarı uygular (yerinde). season_lock_at normalleştirilmiş ISO olarak saklanır. Kapanış ayarında önce o an kilitli maçlar
 * damgalanır (geriye dönük kilit açılmaz; SQL admin_set_setting → private.stamp_locks ile aynı).
 */
export function applySetting(model, key, value, now = Date.now()) {
  const problem = settingProblem(model, key, value, now);
  if (problem) throw new StoreError("INVALID", problem, { key });
  if (CLOSE_SETTING_KEYS.includes(key)) stampLocks(model, now);
  model.settings = { ...(model.settings || {}), ...settingFields(key, value) };
}

/** Ayarın model.settings alanları: {alan: değer} (close_rule iki alan; season_lock_at normalleştirilmiş ISO). */
export function settingFields(key, value) {
  if (key === "close_rule") {
    const out = {};
    for (const k of ["close_mode", "close_before_min"]) if (hasOwn(value, k)) out[SETTING_KEYS[k]] = value[k];
    return out;
  }
  return { [SETTING_KEYS[key]]: key === "season_lock_at" ? normalizeIso(value) : value };
}

// ---------- 5. tur: sonuç güveni ----------

const OFF_STATUSES = new Set(["PST", "CANC", "ABD", "Match Postponed", "Match Cancelled", "Match Abandoned"]);
const HOUR = 3600000;

/**
 * Sonuç uyarıları (SQL admin_result_warnings ile aynı kural), başlama saatine göre sıralı:
 *   gecikti:     başlama + 105 dk + 6 saat geçti, sonuç yok (son 3 gün içinde; saati kesin maç)
 *   takip_bitti: başlama üstünden 3 gün geçti, sonuç yok — otomatik takip bitti, elle gir
 * Ertelenen/iptal maç uyarı vermez. @returns {[{week, idx, home, away, kickoff, kind}]}
 */
export function resultWarnings(model, now = Date.now()) {
  const out = [];
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const f = model.fixtures?.[w]?.[i];
      const k = Date.parse(f?.kickoff ?? "");
      if (!f || !Number.isFinite(k) || OFF_STATUSES.has(f.status) || isComplete(model.results?.[w]?.[i])) continue;
      let kind = null;
      if (k <= now - 72 * HOUR) kind = "takip_bitti";
      else if (!f.tentative && k + 105 * 60000 + 6 * HOUR <= now) kind = "gecikti";
      if (!kind) continue;
      const base = FIXTURES[w - 1][i];
      out.push({ week: w, idx: i, home: f.home || base[0], away: f.away || base[1], kickoff: new Date(k).toISOString(), kind, _k: k });
    }
  }
  return out.sort((a, b) => a._k - b._k || a.week - b.week || a.idx - b.idx).map(({ _k, ...r }) => r);
}

const smallScore = (v) => (v === null || v === undefined ? null : isScore(v) ? v : null);
const LOG_OPS = new Set(["insert", "update", "delete"]);

/** admin_result_log satırlarını ön yüz biçimine çevirir; bozuk satır atlanır. */
export function normalizeResultLog(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(r) || !isWeek(Number(r.week)) || !isIdx(Number(r.idx)) || !LOG_OPS.has(r.op)) continue;
    const at = normalizeIso(typeof r.at === "string" ? r.at : r.at instanceof Date ? r.at.toISOString() : "");
    if (!at) continue;
    const base = FIXTURES[Number(r.week) - 1][Number(r.idx)];
    const src = (v) => (RESULT_SOURCES.includes(v) ? v : null);
    out.push({
      id: Number(r.id) || 0, week: Number(r.week), idx: Number(r.idx),
      home: typeof r.home === "string" ? r.home : base[0], away: typeof r.away === "string" ? r.away : base[1],
      op: r.op,
      old: { home: smallScore(r.old_home), away: smallScore(r.old_away), source: src(r.old_source) },
      new: { home: smallScore(r.new_home), away: smallScore(r.new_away), source: src(r.new_source) },
      actor: typeof r.actor === "string" && r.actor.length <= 40 ? r.actor : null,
      at,
    });
  }
  return out;
}

/** admin_result_warnings satırlarını doğrular. */
export function normalizeWarnings(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(r) || !isWeek(Number(r.week)) || !isIdx(Number(r.idx))) continue;
    if (r.kind !== "gecikti" && r.kind !== "takip_bitti") continue;
    const base = FIXTURES[Number(r.week) - 1][Number(r.idx)];
    out.push({
      week: Number(r.week), idx: Number(r.idx),
      home: typeof r.home === "string" ? r.home : base[0], away: typeof r.away === "string" ? r.away : base[1],
      kickoff: normalizeIso(typeof r.kickoff === "string" ? r.kickoff : r.kickoff instanceof Date ? r.kickoff.toISOString() : "") || null,
      kind: r.kind,
    });
  }
  return out;
}

// ---------- 5. tur: yedek hatırlatması (Admin; zaman localStorage'da, anahtar BACKUP_KEY) ----------
export const BACKUP_KEY = "akd-son-yedek";
export const BACKUP_EVERY_DAYS = 7;
const IST = 3 * HOUR;
const istDay = (t) => Math.floor((t + IST) / 86400000);

/**
 * Son yedeğin durumu. lastIso: son "Eski biçimde indir" zamanı (yoksa null).
 * @returns {{last: ISO|null, days: number|null, due: boolean}}  days: İstanbul takvim günü farkı; due: hiç yok ya da ≥ 7 gün.
 */
export function backupStatus(lastIso, now = Date.now(), every = BACKUP_EVERY_DAYS) {
  const last = normalizeIso(lastIso);
  if (!last) return { last: null, days: null, due: true };
  // ileri tarihli damga (ör. saat kaydırılmışken yazılmış) geçersiz: yedek alınmamış sayılır
  if (Date.parse(last) > now) return { last: null, days: null, due: true };
  const days = istDay(now) - istDay(Date.parse(last));
  return { last, days, due: days >= every };
}

export function applyRulesFromWeek(model, week) {
  if (!Number.isInteger(week) || week < 1 || week > 99) throw new StoreError("INVALID", "Hafta 1-99 olmalı (99 = kapalı).");
  model.settings = { ...(model.settings || {}), rulesFromWeek: week };
}

// ---------- Tepkiler ----------
export const REACTION_EMOJIS = Object.freeze(["👏", "😂", "🔥", "🤡", "😱"]);
export const isReactionEmoji = (e) => typeof e === "string" && REACTION_EMOJIS.includes(e);

/**
 * Tepki verilebilir mi? null: evet; yoksa StoreError kodu.
 *   INVALID (oyuncu/hafta/maç/emoji), SELF (kendine), LOCKED (maç kilitli değil), NO_PREDICTION (hedefin tahmini yok)
 */
export function reactionProblem(model, reactor, target, week, idx, emoji, now = Date.now()) {
  if (!isPlayer(reactor) || !isPlayer(target)) return "INVALID";
  if (!Number.isInteger(week) || !isWeek(week) || !Number.isInteger(idx) || !isIdx(idx)) return "INVALID";
  if (emoji !== null && !isReactionEmoji(emoji)) return "INVALID";
  if (reactor === target) return "SELF";
  if (!isLocked(model, week, idx, now)) return "LOCKED";
  if (emoji !== null && !model.predictions[target]?.[week]?.[idx]) return "NO_PREDICTION";
  return null;
}

const REACTION_MESSAGES = {
  INVALID: "Tepki geçersiz.",
  SELF: "Kendi tahminine tepki verilmez.",
  LOCKED: "Tepki maç kilitlenince açılır.",
  NO_PREDICTION: "Bu oyuncunun tahmini yok.",
};
export const reactionError = (code, detail) => new StoreError(code, REACTION_MESSAGES[code] || "Tepki verilemedi.", detail);

/**
 * Tepki satırlarını özetler. rows: [{reactor, target, idx, emoji}] (oyuncu adlarıyla).
 * Dönüş: {[idx]: {[target]: {[emoji]: sayı, mine?: emoji}}} — prototipsiz sözlükler; geçersiz satır atlanır.
 */
export function summarizeReactions(rows, viewer = null) {
  const out = dict();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(r) || !isPlayer(r.reactor) || !isPlayer(r.target) || r.reactor === r.target) continue;
    if (!Number.isInteger(r.idx) || !isIdx(r.idx) || !isReactionEmoji(r.emoji)) continue;
    const t = ((out[r.idx] ??= dict())[r.target] ??= dict());
    t[r.emoji] = (t[r.emoji] || 0) + 1;
    if (viewer && r.reactor === viewer) t.mine = r.emoji;
  }
  return out;
}

/** Son saati uygular (admin). Önce o an kilitli maçlar damgalanır (SQL weeks_keep_lock): son saat kapanmış maçı açmaz. */
export function applyDeadline(model, week, iso, now = Date.now()) {
  if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
  const norm = iso === null ? null : normalizeIso(iso);
  if (iso !== null && !norm) throw new StoreError("INVALID", "Tarih geçersiz.");
  stampLocks(model, now, week);
  if (norm === null) { delete model.deadlines[week]; return; }
  model.deadlines[week] = norm;
}

/** Sabit fikstürden {hafta:{idx:{home,away,kickoff:null,status:null}}}. */
export function baseFixtures() {
  const out = dict();
  FIXTURES.forEach((list, wi) => {
    const wk = (out[wi + 1] = dict());
    list.forEach(([home, away], i) => { wk[i] = { home, away, kickoff: null, status: null, tentative: false, lockedAt: null, reopenUntil: null, reopenStarted: false, manual: false, autoState: null }; });
  });
  return out;
}

/** {kickoff, tentative, status} (fixtures.auto_state) doğrulanmış kopyası ya da null. */
export const cleanAutoState = (v) => (isPlainObject(v)
  ? { kickoff: normalizeIso(v.kickoff) || null, tentative: v.tentative === true, status: cleanStatus(v.status) } : null);

/** "Admin girdi" işaretleri: yalnız var olan tahminler için {oyuncu: {hafta: {idx: true}}}. */
function cleanByAdmin(src, predictions) {
  const out = dict();
  for (const p of Object.keys(src || {})) {
    for (const w of Object.keys(src[p] || {})) {
      for (const i of Object.keys(src[p][w] || {})) {
        if (src[p][w][i] === true && predictions[p]?.[w]?.[i]) ((out[p] ??= dict())[w] ??= dict())[i] = true;
      }
    }
  }
  return out;
}

const cleanStatus = (v) => (typeof v === "string" && v.length <= 24 ? v : null);

/** Modelin derin kopyası: eski biçim alanları + fixtures + resultSource. */
export function cloneFull(model) {
  const out = cloneModel(model);
  out.fixtures = baseFixtures();
  for (const w of Object.keys(model.fixtures || {})) {
    for (const i of Object.keys(model.fixtures[w] || {})) {
      const f = model.fixtures[w][i];
      const base = out.fixtures[w]?.[i];
      if (!base || !f) continue;
      base.kickoff = normalizeIso(f.kickoff) || null;
      base.status = cleanStatus(f.status);
      base.tentative = f.tentative === true;
      base.lockedAt = normalizeIso(f.lockedAt) || null;
      base.reopenUntil = normalizeIso(f.reopenUntil) || null;
      base.reopenStarted = f.reopenStarted === true;
      base.manual = f.manual === true;
      base.autoState = base.manual ? cleanAutoState(f.autoState) : null;
    }
  }
  const hf = cleanHalfFreeze(model.settings?.halfFreeze);
  if (hf) out.settings = { ...out.settings, halfFreeze: hf };
  out.byAdmin = cleanByAdmin(model.byAdmin, out.predictions);
  out.goals = cleanGoals(model.goals);
  out.programAt = dict();
  for (const w of Object.keys(model.programAt || {})) {
    const week = canonicalInt(w);
    const iso = normalizeIso(model.programAt[w]);
    if (week !== null && isWeek(week) && iso) out.programAt[week] = iso;
  }
  out.resultSource = dict();
  for (const w of Object.keys(out.results)) {
    for (const i of Object.keys(out.results[w])) {
      const src = model.resultSource?.[w]?.[i];
      (out.resultSource[w] ??= dict())[i] = RESULT_SOURCES.includes(src) ? src : "admin";
    }
  }
  return out;
}

// ---------- 7. tur: goller (public.goals; demo js/demo-real.js) ----------
export const GOAL_KINDS = Object.freeze(["goal", "penalty", "own"]);
const cleanName = (v) => (typeof v === "string" && v.trim() && v.length <= 80 ? v.trim() : null);

/** Tek gol kaydı {minute, side, player, assist, kind} doğrulanmış kopyası ya da null. Oyuncu adı olduğu gibi (gösterimde textContent). */
export function cleanGoal(g) {
  if (!isPlainObject(g)) return null;
  const side = g.side === "home" || g.side === "away" ? g.side : null;
  const player = cleanName(g.player);
  if (!side || !player) return null;
  const minute = Number.isInteger(g.minute) && g.minute >= 0 && g.minute <= 130 ? g.minute : null;
  const kind = GOAL_KINDS.includes(g.kind) ? g.kind : "goal";
  return { minute, side, player, assist: kind === "own" ? null : cleanName(g.assist), kind };
}

/** {hafta: {idx: [gol]}} doğrulanmış, dakikaya göre sıralı kopyası (prototipsiz sözlükler). */
export function cleanGoals(goals) {
  const out = dict();
  if (!isPlainObject(goals)) return out;
  for (const w of Object.keys(goals)) {
    const week = canonicalInt(w);
    if (week === null || !isWeek(week) || !isPlainObject(goals[w])) continue;
    for (const i of Object.keys(goals[w])) {
      const idx = canonicalInt(i);
      if (idx === null || !isIdx(idx) || !Array.isArray(goals[w][i])) continue;
      const list = goals[w][i].slice(0, 40).map(cleanGoal).filter(Boolean)
        .sort((a, b) => (a.minute ?? 999) - (b.minute ?? 999));
      if (list.length) (out[week] ??= dict())[idx] = list;
    }
  }
  return out;
}

/** goals tablosu satırları [{week, idx, minute, team_side, player, assist, kind}] → {hafta: {idx: [gol]}}. */
export function goalsFromRows(rows) {
  const out = dict();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(r)) continue;
    const w = Number(r.week), i = Number(r.idx);
    if (!isWeek(w) || !isIdx(i)) continue;
    ((out[w] ??= dict())[i] ??= []).push({ minute: r.minute ?? null, side: r.team_side, player: r.player, assist: r.assist ?? null, kind: r.kind });
  }
  return cleanGoals(out);
}

const cleanCounts = (v) => {
  if (!isPlainObject(v)) return null;
  const ok = (n) => Number.isInteger(n) && n >= 0 && n <= 100000;
  return ok(v.points) && ok(v.exact) && ok(v.outcome) ? { points: v.points, exact: v.exact, outcome: v.outcome } : null;
};

/** Devre dondurma görüntüsü {at, players: {oyuncu: {points, exact, outcome}}, robot} doğrulanmış kopyası ya da null. */
export function cleanHalfFreeze(v) {
  if (!isPlainObject(v) || !isPlainObject(v.players)) return null;
  const at = normalizeIso(v.at);
  const robot = cleanCounts(v.robot);
  if (!at || !robot) return null;
  const players = dict();
  for (const p of PLAYERS) {
    const c = cleanCounts(v.players[p]);
    if (!c) return null;
    players[p] = c;
  }
  return { at, players, robot };
}

/** Eski modelden import_legacy RPC'sinin girdisi: {preds:[{player,week,idx,home,away}], res:[{week,idx,home,away}]}. */
export function legacyPayload(model) {
  const preds = [];
  const res = [];
  const nums = (o) => Object.keys(o || {}).map(Number).sort((a, b) => a - b);
  for (const player of PLAYERS) {
    const weeks = model.predictions[player];
    for (const w of nums(weeks)) {
      for (const i of nums(weeks[w])) {
        const e = weeks[w][i];
        preds.push({ player, week: w, idx: i, home: e.home ?? null, away: e.away ?? null });
      }
    }
  }
  for (const w of nums(model.results)) {
    for (const i of nums(model.results[w])) {
      const e = model.results[w][i];
      res.push({ week: w, idx: i, home: e.home ?? null, away: e.away ?? null });
    }
  }
  return { preds, res };
}

const okSide = (v) => v === null || v === undefined || isScore(v);

/**
 * import_legacy'nin ağsız eşi (demo ve test için): var olanın üstüne yazmaz, kilidi atlar,
 * sonuçlar "legacy" kaynaklı. Sunucunun dönüşüyle aynı biçim.
 */
export function applyImport(model, preds, res, now = Date.now()) {
  const out = { predictions_inserted: 0, predictions_existing: 0, results_inserted: 0, results_existing: 0, results_replaced_api: 0, skipped: [] };
  const skip = (item, reason) => out.skipped.push({ item, reason });
  for (const p of Array.isArray(preds) ? preds : []) {
    if (!isPlainObject(p)) { skip(p, "kayıt nesne değil"); continue; }
    const { player, week, idx } = p;
    const home = p.home ?? null, away = p.away ?? null;
    if (!isPlayer(player)) { skip(p, "bilinmeyen oyuncu"); continue; }
    if (!isWeek(week) || !isIdx(idx)) { skip(p, "hafta/maç aralık dışı"); continue; }
    if (!okSide(home) || !okSide(away) || (home === null && away === null)) { skip(p, "skor geçersiz"); continue; }
    const wk = ((model.predictions[player] ??= dict())[week] ??= dict());
    if (wk[idx]) { out.predictions_existing++; continue; }
    wk[idx] = { home, away };
    out.predictions_inserted++;
  }
  for (const r of Array.isArray(res) ? res : []) {
    if (!isPlainObject(r)) { skip(r, "kayıt nesne değil"); continue; }
    const { week, idx } = r;
    const home = r.home ?? null, away = r.away ?? null;
    if (!isWeek(week) || !isIdx(idx)) { skip(r, "hafta/maç aralık dışı"); continue; }
    if (!okSide(home) || !okSide(away) || (home === null && away === null)) { skip(r, "skor geçersiz"); continue; }
    // SQL import_legacy ile aynı: oynanmamış maçın sonucu atlanır; otomatikten farklıysa eski değer yazılır
    const k = Date.parse(model.fixtures?.[week]?.[idx]?.kickoff ?? "");
    if (Number.isFinite(k) && k > now) { skip(r, "maç henüz oynanmadı"); continue; }
    const wk = (model.results[week] ??= dict());
    const src = ((model.resultSource ??= dict())[week] ??= dict());
    if (wk[idx]) {
      if (src[idx] === "api" && (wk[idx].home !== home || wk[idx].away !== away)) {
        wk[idx] = { home, away };
        src[idx] = "legacy";
        out.results_replaced_api++;
      } else out.results_existing++;
      continue;
    }
    wk[idx] = { home, away };
    src[idx] = "legacy";
    out.results_inserted++;
  }
  return out;
}

// ---------- Davet kodu (supabase/functions/davet/logic.ts ve 60_invite.sql ile aynı biçim) ----------

/** Karışan harfler yok: 0/O, 1/I/L. */
export const INVITE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const INVITE_ERROR = "Kod geçersiz ya da süresi dolmuş";
export const INVITE_DAYS = 7;

/** "akd xk7m 9pqr" / "XK7M9PQR" → "AKD-XK7M-9PQR"; biçim tutmuyorsa null. */
export function normalizeInviteCode(input) {
  if (typeof input !== "string" || input.length > 40) return null;
  let s = input.toUpperCase().replace(/[\s\-_.]/g, "");
  if (s.length === 11 && s.startsWith("AKD")) s = s.slice(3);
  if (s.length !== 8) return null;
  for (const ch of s) if (!INVITE_ALPHABET.includes(ch)) return null;
  return `AKD-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Şifre kuralı (davet ve şifre değiştirme); uygunsa null. */
export function passwordProblem(pw) {
  if (typeof pw !== "string" || !pw) return "Şifre gerekli.";
  if (pw.length < 8) return "Şifre en az 8 karakter olmalı.";
  if (pw.length > 72) return "Şifre çok uzun (en çok 72 karakter).";
  return null;
}

/** Kopyalanacak hazır davet metni. */
export function inviteShareText(siteUrl, code) {
  return `Süper Lig Tahmin'e katıl: ${siteUrl}\nDavet kodun: ${code} (${INVITE_DAYS} gün geçerli)`;
}

/**
 * admin_push_status satırları → [{player, admin, linked, push, reminders}] (oyuncular sırayla, admin sonda). Bilinmeyen satır atlanır.
 * push: hesabın en az bir bildirim aboneliği var (adres gelmez); reminders: "hatırlatma" tercihi.
 */
export function normalizePushStatus(rows) {
  const out = [];
  let admin = null;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(r)) continue;
    const row = { linked: r.linked === true, push: r.push === true, reminders: r.reminders !== false };
    if (r.player_id === null && r.name === "Admin") admin = { player: null, admin: true, ...row };
    else if (isPlayer(r.name)) out.push({ player: r.name, admin: false, ...row });
  }
  out.sort((a, b) => PLAYERS.indexOf(a.player) - PLAYERS.indexOf(b.player));
  if (admin) out.push(admin);
  return out;
}

/** admin_invite_status satırlarını ön yüz biçimine çevirir; bilinmeyen satır atlanır. Oyuncular sırayla, admin sonda. */
export function normalizeInviteStatus(rows) {
  const out = [];
  let admin = null;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(r)) continue;
    const row = {
      linked: r.linked === true,
      pending: r.pending === true,
      expiresAt: r.expires_at ? normalizeIso(r.expires_at) || null : null,
    };
    if (r.player_id === null && r.name === "Admin") admin = { player: null, admin: true, ...row };
    else if (isPlayer(r.name)) out.push({ player: r.name, admin: false, ...row });
  }
  out.sort((a, b) => PLAYERS.indexOf(a.player) - PLAYERS.indexOf(b.player));
  if (admin) out.push(admin);
  return out;
}
