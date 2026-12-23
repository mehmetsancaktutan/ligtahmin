// Demo deposu: örnek veriyle çalışır, değişiklikleri yalnız bu tarayıcıda (localStorage) tutar.
// Hiçbir sunucuya veri göndermez. Supabase deposunun oturum/bildirim/admin çağrılarını ağsız taklit eder.
// Yedek deposu: eski sitenin yedek dosyasını yalnız bellekte, salt okunur gösterir.
//
// "Şimdi" (5. tur): demo varsayılan olarak gerçek saati kullanır ve örnek veriyi o ana kadar tamamlar (demo-seed buildSeed(now)).
// Adreste ?simdi=2027-01-25T12:00:00+03:00 varsa (YALNIZ demo; Supabase deposu bunu hiç okumaz) saat o andan başlayıp
// ilerler ve veri o ana göre üretilir; bu zaman yolculuğu tarayıcıya KAYDEDİLMEZ (bellekte kalır, gerçek demo kaydı bozulmaz).
// Arayüz saati store.now() ile almalı (kilit, geri sayım, açılış haftası aynı saati görsün).

import { fromLegacy, toLegacy } from "./legacy.js";
import {
  StoreError, applyPredictions, applyResults, applyDeadline, applyImport, cloneFull, baseFixtures, RESULT_SOURCES,
  INVITE_ALPHABET, INVITE_DAYS, normalizeInviteStatus, normalizePushStatus,
  applyJoker, applyRulesFromWeek, reactionProblem, reactionError, summarizeReactions, isReactionEmoji,
  applySeasonPick, applySeasonAnswer, applySetting, resultWarnings, normalizeResultLog,
  applyReopen, applyReclose, applyAdminPrediction, applyAdminJoker, applyFixture, applyAutoFixture, normalizeAdminLog, isTeamCode,
  settingFields, SETTING_KEYS, cleanAutoState,
} from "./store.js";
import {
  buildSeed, demoFixtureTimes, demoSourceFor, demoApiScores, demoReactions, DEMO_RULES_FROM_WEEK, DEMO_JOKERS,
  addDemoSeasonPicks, demoResultLog, demoGoals,
} from "./demo-seed.js";
import { MATCHES_PER_WEEK, WEEKS, PLAYERS, PLAYER_TEAM, isPlayer, isWeek, isIdx } from "./data.js";
import { dict, hasOwn, isPlainObject } from "./util.js";
import { isComplete, isDerbyMatch, RULES_OFF } from "./scoring.js";
import { isLocked } from "./lock.js";

// 7. tur: v2 — demo sonuçları gerçek (js/demo-real.js); eski (uydurma skorlu) demo kaydı kullanılmaz, baştan üretilir.
export const DEMO_KEY = "akd-demo-v2";
export const DEMO_EXT_KEY = "akd-demo-v2-ext";   // kaynak etiketleri, bildirim tercihleri (demo)

function browserStorage() {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    const probe = "akd-probe";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

/**
 * Gerçek fikstür saatlerini (js/demo-real.js) modele ekler; kaynak etiketi yoksa örnek kuralla doldurur.
 * Goller: gerçek sonucu olan ve modelde de aynı sonucu taşıyan maçlar için (admin skoru değiştirdiyse gol listesi gösterilmez).
 * Demo saatinden sonra başlayan maçın arşivdeki "oynandı" durumu (FT, 1H...) alınmaz: sonucu henüz yok, "Bitti" yazmasın.
 */
const PLAYED_STATUSES = new Set(["FT", "AET", "PEN", "1H", "HT", "2H", "ET", "LIVE"]);
function decorate(model, ext, t) {
  const times = demoFixtureTimes();
  const goals = demoGoals();
  model.fixtures = baseFixtures();
  model.goals = dict();
  // 13. iş: kapanış ayarı değişirken basılan kilit damgaları (yeniden açılışta da korunur)
  for (const [w, row] of Object.entries(ext.locks || {})) {
    for (const [i, at] of Object.entries(row)) {
      const f = model.fixtures[Number(w)]?.[Number(i)];
      if (f) f.lockedAt = at;
    }
  }
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const f = model.fixtures[w][i];
      f.kickoff = times[w][i].kickoff;
      f.status = times[w][i].status;
      f.tentative = times[w][i].tentative;
      const r = model.results[w]?.[i];
      if (isComplete(r)) f.status = "FT";
      else if (PLAYED_STATUSES.has(f.status) && Date.parse(f.kickoff || "") > t) f.status = null;
      const list = goals[w]?.[i];
      if (list && isComplete(r) && goalsFit(list, r)) (model.goals[w] ??= dict())[i] = list.map((g) => ({ ...g }));
    }
  }
  // 14. iş: admin'in elle saat/durumu, yeniden açması ve "admin girdi" işaretleri
  for (const [w, row] of Object.entries(ext.fx || {})) {
    for (const [i, x] of Object.entries(row)) {
      const f = model.fixtures[Number(w)]?.[Number(i)];
      if (!f) continue;
      f.reopenUntil = x.reopenUntil ?? null;
      f.reopenStarted = x.reopenStarted === true;
      if (x.manual) {
        Object.assign(f, { manual: true, autoState: { kickoff: f.kickoff, tentative: f.tentative, status: f.status },
          kickoff: x.kickoff, tentative: x.tentative, status: x.status });
      }
    }
  }
  model.byAdmin = dict();
  for (const [p, w, i] of ext.byAdmin || []) (((model.byAdmin[p] ??= dict())[w] ??= dict())[i] = true);
  model.resultSource = dict();
  for (const w of Object.keys(model.results)) {
    for (const i of Object.keys(model.results[w])) {
      const saved = ext.resultSource?.[w]?.[i];
      (model.resultSource[w] ??= dict())[i] = RESULT_SOURCES.includes(saved) ? saved : demoSourceFor(Number(w), Number(i));
    }
  }
  return model;
}

/** Gol listesi skorla çelişmiyor mu (taraf başına gol sayısı skoru aşmaz)? */
function goalsFit(list, r) {
  const h = list.filter((g) => g.side === "home").length, a = list.length - h;
  return h <= r.home && a <= r.away;
}

const defaultExt = () => ({
  resultSource: {}, prefs: { reminders: true, results: true }, subs: [], invites: {}, reactions: null,
  resultLog: null, seasonSeeded: false, locks: {}, fx: {}, byAdmin: [], adminLog: [], teams: {}, unlinked: [],
});

/** Kilit damgaları {hafta: {maç: ISO}} (yalnız geçerli hafta/maç ve zaman). */
function readLocks(v) {
  const out = {};
  if (!isPlainObject(v)) return out;
  for (const [w, row] of Object.entries(v)) {
    if (!isWeek(Number(w)) || !isPlainObject(row)) continue;
    for (const [i, at] of Object.entries(row)) {
      if (isIdx(Number(i)) && typeof at === "string" && Number.isFinite(Date.parse(at))) (out[w] ??= {})[i] = at;
    }
  }
  return out;
}

/** Modelin kilit damgaları (persist için). */
function locksOf(model) {
  const out = {};
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const at = model.fixtures?.[w]?.[i]?.lockedAt;
      if (at) (out[w] ??= {})[i] = at;
    }
  }
  return out;
}

/** Admin'in maç ayarları {hafta: {maç: {reopenUntil, reopenStarted, manual, kickoff, tentative, status}}} (persist için; yalnız dolu olanlar). */
function fxOf(model) {
  const out = {};
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const f = model.fixtures?.[w]?.[i];
      if (!f || (!f.reopenUntil && !f.manual)) continue;
      const open = { reopenUntil: f.reopenUntil, reopenStarted: f.reopenStarted === true };
      (out[w] ??= {})[i] = f.manual ? { ...open, manual: true, kickoff: f.kickoff, tentative: f.tentative, status: f.status } : open;
    }
  }
  return out;
}

/** Kayıtlı maç ayarlarını doğrular. */
function readFx(v) {
  const out = {};
  if (!isPlainObject(v)) return out;
  for (const [w, row] of Object.entries(v)) {
    if (!isWeek(Number(w)) || !isPlainObject(row)) continue;
    for (const [i, x] of Object.entries(row)) {
      if (!isIdx(Number(i)) || !isPlainObject(x)) continue;
      const open = {
        reopenUntil: typeof x.reopenUntil === "string" && Number.isFinite(Date.parse(x.reopenUntil)) ? x.reopenUntil : null,
        reopenStarted: x.reopenStarted === true,
      };
      (out[w] ??= {})[i] = x.manual === true ? { ...open, manual: true, ...cleanAutoState(x) } : open;
    }
  }
  return out;
}

/** "Admin girdi" işaretleri [[oyuncu, hafta, maç]] (persist için). */
function byAdminOf(model) {
  const out = [];
  for (const [p, weeks] of Object.entries(model.byAdmin || {})) {
    for (const [w, row] of Object.entries(weeks)) for (const i of Object.keys(row)) if (row[i] === true) out.push([p, Number(w), Number(i)]);
  }
  return out;
}
const LOG_MAX = 60;

/**
 * Adresteki ?simdi=... değeri (ms) ya da null. Saat dilimi zorunlu (ör. 2027-01-25T12:00:00+03:00 ya da ...Z);
 * adreste "+" boşluğa dönüşmüş olabilir, düzeltilir. 2020–2100 dışı ya da bozuk değer yok sayılır.
 */
export function parseDemoNow(search) {
  let v = null;
  try { v = new URLSearchParams(search || "").get("simdi"); } catch { v = null; }
  if (typeof v !== "string" || v.length > 40) return null;
  v = v.trim().replace(/ (\d{2}(:?\d{2})?)$/, "+$1");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}(:?\d{2})?)$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) && t >= Date.UTC(2020, 0, 1) && t <= Date.UTC(2100, 0, 1) ? t : null;
}

/** ?simdi verilen andan başlayıp gerçek saatle birlikte ilerleyen saat; değer yoksa null. */
export function demoClock(search, real = () => Date.now()) {
  const start = parseDemoNow(search);
  if (start === null) return null;
  const t0 = real();
  return () => start + (real() - t0);
}

/** Kayıtlı sonuç kaydını doğrular (admin_result_log biçimi). */
function readLog(list) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, LOG_MAX).filter((r) => isPlainObject(r) && normalizeResultLog([r]).length === 1);
}

/** Kayıtlı tepki listesini doğrular (en çok 2000 satır). */
function readReactions(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Set();
  for (const r of list.slice(0, 2000)) {
    if (!isPlainObject(r) || !isPlayer(r.reactor) || !isPlayer(r.target) || r.reactor === r.target) continue;
    if (!isWeek(r.week) || !isIdx(r.idx) || !isReactionEmoji(r.emoji)) continue;
    const k = `${r.reactor}|${r.target}|${r.week}|${r.idx}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ reactor: r.reactor, target: r.target, week: r.week, idx: r.idx, emoji: r.emoji });
  }
  return out;
}

/** Önceki sürümün kaydı (joker/derbi öncesi): demo kuralları ve jokerleri eklenir. */
function upgradeSaved(raw, m) {
  if (!isPlainObject(raw) || hasOwn(raw, "__SETTINGS__")) return;
  m.settings = { rulesFromWeek: DEMO_RULES_FROM_WEEK };
  if (hasOwn(raw, "__JOKERS__")) return;
  for (const [p, weeks] of Object.entries(DEMO_JOKERS)) {
    for (const [w, i] of Object.entries(weeks)) {
      if (m.predictions[p]?.[w]?.[i]) ((m.jokers[p] ??= dict())[w] = i);
    }
  }
}

/**
 * 10. tur: derbiye joker konmaz. Önceki sürümün kaydında derbide kalan joker aynı haftanın derbi olmayan, tahmini olan
 * maçına taşınır (örnek veride yeri DEMO_JOKERS'ta; yoksa sıradaki maç); öyle maç yoksa joker kalkar.
 */
function moveDerbyJokers(m) {
  for (const p of Object.keys(m.jokers || {})) {
    for (const w of Object.keys(m.jokers[p])) {
      const week = Number(w);
      const idx = m.jokers[p][w];
      if (!isDerbyMatch(m, week, idx)) continue;
      const ok = (i) => isIdx(i) && !isDerbyMatch(m, week, i) && !!m.predictions[p]?.[week]?.[i];
      const order = [DEMO_JOKERS[p]?.[week], ...Array.from({ length: MATCHES_PER_WEEK }, (_, k) => (idx + 1 + k) % MATCHES_PER_WEEK)];
      const to = order.find(ok);
      if (to === undefined) delete m.jokers[p][w];
      else m.jokers[p][w] = to;
    }
    if (!Object.keys(m.jokers[p]).length) delete m.jokers[p];
  }
}

/** Demoda hesabı henüz bağlı olmayan oyuncular (Oyuncular bölümünde "Yok" görünsün diye). */
export const DEMO_UNLINKED = Object.freeze(["Emre", "Samet"]);

/** Demo davet kodu (gerçek değil; hiçbir yere gönderilmez). */
function demoInviteCode() {
  const bytes = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
  const s = Array.from(bytes, (b) => INVITE_ALPHABET[b % INVITE_ALPHABET.length]).join("");
  return `AKD-${s.slice(0, 4)}-${s.slice(4)}`;
}

/**
 * @param {{storage?: Storage|null, now?: () => number, search?: string}} opts
 *   now verilmezse: adreste (opts.search ya da location.search) ?simdi varsa o saat (kayıtsız), yoksa gerçek saat.
 */
export function createDemoStore(opts = {}) {
  const search = "search" in opts ? opts.search : (globalThis.location?.search ?? "");
  const travel = opts.now ? null : demoClock(search);
  const storage = travel ? null : "storage" in opts ? opts.storage : browserStorage();
  const now = opts.now || travel || (() => Date.now());
  let model = null;
  let report = null;          // örnek verinin içe aktarma raporu
  let ext = defaultExt();
  let api = dict();
  let persistent = !!storage;
  let actor = null;           // demoda tepki kim adına (actAs)

  function persist() {
    if (!storage) return;
    try {
      const record = toLegacy(model);
      // kurallar kapatıldıysa da yaz (yoksa yeniden açılışta demo varsayılanına döner)
      if (model.settings?.rulesFromWeek === RULES_OFF) record.__SETTINGS__ = { ...(record.__SETTINGS__ || {}), rulesFromWeek: RULES_OFF };
      storage.setItem(DEMO_KEY, JSON.stringify(record));
      const src = {};
      for (const w of Object.keys(model.resultSource || {})) src[w] = { ...model.resultSource[w] };
      ext.locks = locksOf(model);
      ext.fx = fxOf(model);
      ext.byAdmin = byAdminOf(model);
      storage.setItem(DEMO_EXT_KEY, JSON.stringify({ ...ext, resultSource: src }));
      persistent = true;
    } catch {
      persistent = false; // dolu ya da kapalı: bellekte devam
    }
  }

  function readExt() {
    try {
      const raw = storage ? storage.getItem(DEMO_EXT_KEY) : null;
      const v = raw ? JSON.parse(raw) : null;
      if (!isPlainObject(v)) return defaultExt();
      const out = defaultExt();
      if (isPlainObject(v.resultSource)) out.resultSource = v.resultSource;
      if (isPlainObject(v.prefs)) out.prefs = { reminders: v.prefs.reminders !== false, results: v.prefs.results !== false };
      if (Array.isArray(v.subs)) out.subs = v.subs.filter((x) => typeof x === "string").slice(0, 10);
      if (isPlainObject(v.invites)) {
        for (const [k, t] of Object.entries(v.invites)) {
          if ((isPlayer(k) || k === "Admin") && typeof t === "string" && Number.isFinite(Date.parse(t))) out.invites[k] = t;
        }
      }
      out.reactions = readReactions(v.reactions);
      out.resultLog = readLog(v.resultLog);
      out.seasonSeeded = v.seasonSeeded === true;
      out.locks = readLocks(v.locks);
      out.fx = readFx(v.fx);
      out.byAdmin = (Array.isArray(v.byAdmin) ? v.byAdmin : [])
        .filter((x) => Array.isArray(x) && isPlayer(x[0]) && isWeek(x[1]) && isIdx(x[2])).slice(0, 3000);
      out.adminLog = normalizeAdminLog(v.adminLog).slice(0, LOG_MAX);
      for (const p of PLAYERS) if (isTeamCode(v.teams?.[p])) out.teams[p] = v.teams[p];
      out.unlinked = (Array.isArray(v.unlinked) ? v.unlinked : []).filter(isPlayer);
      return out;
    } catch {
      return defaultExt();
    }
  }

  function fresh() {
    const t = now();
    const seed = buildSeed(t);
    ext = defaultExt();
    model = decorate(seed.model, ext, t);
    report = seed.report;
    api = demoApiScores(model);
    ext.reactions = demoReactions(model);
    addDemoSeasonPicks(model);
    ext.seasonSeeded = true;
    ext.resultLog = demoResultLog(model, t);
    persist();
  }

  /** Sonuç kaydına satır ekler (admin_result_log biçimi, en yeni önce). */
  function logResult(week, idx, before, after, srcBefore, srcAfter, actor = "Admin") {
    if (before && after && before.home === after.home && before.away === after.away && srcBefore === srcAfter) return;
    if (!before && !after) return;
    const f = model.fixtures?.[week]?.[idx];
    const list = ext.resultLog || [];
    const id = list.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
    list.unshift({
      id, week, idx, home: f?.home, away: f?.away, op: !before ? "insert" : !after ? "delete" : "update",
      old_home: before?.home ?? null, old_away: before?.away ?? null, new_home: after?.home ?? null, new_away: after?.away ?? null,
      old_source: before ? srcBefore ?? null : null, new_source: after ? srcAfter ?? null : null, actor,
      at: new Date(now()).toISOString(),
    });
    ext.resultLog = list.slice(0, LOG_MAX);
  }

  /** Sonuç değişikliklerini (önce/sonra modeli) kayda yazar. */
  function logDiff(before, after, actor) {
    for (let w = 1; w <= WEEKS; w++) {
      for (let i = 0; i < MATCHES_PER_WEEK; i++) {
        const a = before.results[w]?.[i] || null, b = after.results[w]?.[i] || null;
        const sa = before.resultSource?.[w]?.[i], sb = after.resultSource?.[w]?.[i];
        if (!a && !b) continue;
        if (a && b && a.home === b.home && a.away === b.away && sa === sb) continue;
        logResult(w, i, a, b, sa, sb, actor);
      }
    }
  }

  function ensure() {
    if (model) return;
    let saved = null;
    try { saved = storage ? storage.getItem(DEMO_KEY) : null; } catch { saved = null; }
    if (saved) {
      try {
        const raw = JSON.parse(saved);
        const parsed = fromLegacy(raw);
        const m = parsed.model;
        // geçerli JSON ama bozuk/boş kayıt ("null", "[]", "{}"): baştan üret
        if (Object.keys(m.predictions).length || Object.keys(m.results).length) {
          upgradeSaved(raw, m);
          ext = readExt();
          model = decorate(m, ext, now());
          moveDerbyJokers(model);
          if (!ext.reactions) ext.reactions = demoReactions(model);
          if (!ext.seasonSeeded) { addDemoSeasonPicks(model); ext.seasonSeeded = true; }
          if (!ext.resultLog) ext.resultLog = demoResultLog(model, now());
          report = buildSeed().report;
          api = demoApiScores(buildSeed().model);
          return;
        }
      } catch { /* bozuk kayıt: baştan üret */ }
    }
    fresh();
  }

  async function mutate(fn, { log = false, actor = "Admin" } = {}) {
    ensure();
    const next = cloneFull(model);
    const out = fn(next);
    const before = model;
    model = next;
    if (log) logDiff(before, next, actor);
    persist();
    return out;
  }

  /** İşlem kaydına satır ekler (SQL private.log_admin). */
  function logAdmin(action, detail) {
    const id = ext.adminLog.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    ext.adminLog = [{ id, at: new Date(now()).toISOString(), actor: "Admin", action, detail }, ...ext.adminLog].slice(0, LOG_MAX);
    persist();
  }
  const fxState = (f) => ({ kickoff: f.kickoff, status: f.status, manual: f.manual });
  const openMap = (week, idx) => {
    const out = {};
    for (const [i, f] of Object.entries(model.fixtures[week] || {})) {
      if ((idx === null || Number(i) === idx) && Date.parse(f.reopenUntil ?? "") > now()) out[i] = f.reopenUntil;
    }
    return Object.keys(out).length ? out : null;
  };
  const unlinked = (p) => DEMO_UNLINKED.includes(p) || ext.unlinked.includes(p);

  function conflictList() {
    const out = [];
    for (const w of Object.keys(api)) {
      for (const i of Object.keys(api[w])) {
        const a = api[w][i];
        const r = model.results[w]?.[i];
        const src = model.resultSource?.[w]?.[i];
        if (!r || src === "api") continue;
        if (r.home !== a.home || r.away !== a.away) {
          out.push({ week: Number(w), idx: Number(i), res_home: r.home, res_away: r.away, api_home: a.home, api_away: a.away, source: src });
        }
      }
    }
    return out;
  }

  return {
    mode: "demo",
    readOnly: false,
    get persistent() { return persistent; },
    get seedReport() { ensure(); return report; },
    async load() { ensure(); return cloneFull(model); },
    async savePredictions(player, week, changes) {
      await mutate((m) => applyPredictions(m, player, week, changes, now()));
    },
    async saveResults(week, changes) {
      await mutate((m) => applyResults(m, week, changes), { log: true });
    },
    async setDeadline(week, iso) {
      ensure();
      const old = model.deadlines[week] ?? null;
      await mutate((m) => applyDeadline(m, week, iso, now()));
      const next = model.deadlines[week] ?? null;
      if (old !== next) logAdmin("deadline", { week, old, new: next });
    },
    async exportLegacy() { ensure(); return toLegacy(model); },

    // ---- oyun: joker ----
    async setJoker(player, week, idx) {
      await mutate((m) => applyJoker(m, player, week, idx, now()));
    },
    async setRulesFromWeek(week) {
      await mutate((m) => applyRulesFromWeek(m, week));
    },

    // ---- 5. tur: saat, sezon tahmini, ayarlar, sonuç güveni ----
    now() { return now(); },
    async saveSeasonPick(player, question, teams) {
      await mutate((m) => applySeasonPick(m, player, question, teams, now()));
    },
    async setSeasonAnswer(question, teams) {
      await mutate((m) => applySeasonAnswer(m, question, teams));
    },
    async setSetting(key, value) {
      ensure();
      const before = model.settings || {};
      await mutate((m) => applySetting(m, key, value, now()));
      const changed = settingFields(key, value);
      for (const [k, field] of Object.entries(SETTING_KEYS)) {
        if (field in changed && before[field] !== model.settings[field]) logAdmin("setting", { key: k, old: before[field] ?? null, new: model.settings[field] });
      }
    },

    // ---- 14. iş: admin yetkileri (SQL 90_admin.sql) ----
    async reopen(week, idx, untilIso, started = false) {
      ensure();
      const old = isWeek(week) ? openMap(week, idx) : null;
      const r = await mutate((m) => applyReopen(m, week, idx, untilIso, started, now()));
      if (r.opened) logAdmin("reopen", { week, idx, started: !!started, opened: r.opened, skipped_started: r.skippedStarted, old, new: untilIso });
      return r;
    },
    async reclose(week, idx = null) {
      ensure();
      const old = isWeek(week) ? openMap(week, idx) : null;
      const r = await mutate((m) => applyReclose(m, week, idx, now()));
      if (r.closed) logAdmin("reclose", { week, idx, closed: r.closed, old });
      return r;
    },
    async setPredictionFor(player, week, idx, entry) {
      ensure();
      const old = model.predictions[player]?.[week]?.[idx] ?? null;
      const changed = await mutate((m) => applyAdminPrediction(m, player, week, idx, entry));
      if (changed) logAdmin("prediction", { player, week, idx, old, new: entry });
      return changed;
    },
    async setJokerFor(player, week, idx) {
      ensure();
      const old = model.jokers?.[player]?.[week] ?? null;
      const changed = await mutate((m) => applyAdminJoker(m, player, week, idx));
      if (changed) logAdmin("joker", { player, week, old, new: idx });
      return changed;
    },
    async setFixture(week, idx, change) {
      ensure();
      const old = model.fixtures[week]?.[idx];
      await mutate((m) => applyFixture(m, week, idx, change, now()));
      logAdmin("fixture", { week, idx, old: fxState(old), new: fxState(model.fixtures[week][idx]) });
    },
    async autoFixture(week, idx) {
      ensure();
      const old = model.fixtures[week]?.[idx];
      if (await mutate((m) => applyAutoFixture(m, week, idx, now()))) {
        logAdmin("fixture_auto", { week, idx, old: fxState(old), new: fxState(model.fixtures[week][idx]) });
      }
    },
    async players() {
      ensure();
      return PLAYERS.map((p, k) => ({ id: k + 1, name: p, login: "", team: ext.teams[p] ?? PLAYER_TEAM[p] }));
    },
    async setTeam(player, team) {
      ensure();
      if (!isPlayer(player) || !isTeamCode(team)) throw new StoreError("INVALID", "Oyuncu ya da takım geçersiz.");
      const old = ext.teams[player] ?? PLAYER_TEAM[player];
      if (old === team) return;
      ext.teams[player] = team;
      logAdmin("team", { player, old, new: team });
    },
    async unlink(player) {
      ensure();
      if (!isPlayer(player)) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
      const old = !unlinked(player);
      if (old) ext.unlinked.push(player);
      logAdmin("unlink", { player, old, new: false });
      return this.createInvite({ player });
    },
    async adminLog(limit = 20) { ensure(); return normalizeAdminLog(ext.adminLog.slice(0, limit)); },
    async resultLog(limit = 20) {
      ensure();
      const n = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 20, 200));
      return normalizeResultLog((ext.resultLog || []).slice(0, n));
    },
    async resultWarnings() { ensure(); return resultWarnings(model, now()); },

    // ---- tepkiler (demo: "Sen kimsin?" seçimi actAs ile gelir) ----
    actAs(player) { actor = isPlayer(player) ? player : null; },
    async reactions(week, viewer = actor) {
      ensure();
      const t = now();
      const rows = (ext.reactions || []).filter((r) => r.week === week && isLocked(model, week, r.idx, t));
      return summarizeReactions(rows, isPlayer(viewer) ? viewer : null);
    },
    async setReaction(target, week, idx, emoji, reactor = actor) {
      ensure();
      if (!isPlayer(reactor)) throw new StoreError("AUTH", "Önce kim olduğunu seç.");
      const problem = reactionProblem(model, reactor, target, week, idx, emoji, now());
      if (problem) throw reactionError(problem, { week, idx });
      const list = (ext.reactions || []).filter((r) => !(r.reactor === reactor && r.target === target && r.week === week && r.idx === idx));
      if (emoji !== null) list.push({ reactor, target, week, idx, emoji });
      ext.reactions = list;
      persist();
    },

    async reset() {
      try { storage?.removeItem(DEMO_KEY); storage?.removeItem(DEMO_EXT_KEY); } catch { /* yok say */ }
      model = null;
      fresh();
    },

    // ---- oturum: demoda giriş yok ("Sen kimsin?" seçicisi kullanılır) ----
    async session() { return null; },
    async signIn() { throw new StoreError("UNSUPPORTED", "Demoda giriş yok."); },
    async signOut() { /* demoda yok */ },
    async changePassword(pw) {
      if (typeof pw !== "string" || pw.length < 8) throw new StoreError("INVALID", "Şifre en az 8 karakter olmalı.");
      return true; // demoda hiçbir yere yazılmaz
    },
    subscribe() { return () => {}; },

    // ---- admin ----
    async importLegacy(preds, res) {
      return mutate((m) => applyImport(m, preds, res, now()), { log: true });
    },
    async acceptApi(week, idx) {
      const a = api[week]?.[idx];
      if (!a) throw new StoreError("INVALID", "Bu maç için otomatik skor yok.");
      await mutate((m) => {
        (m.results[week] ??= dict())[idx] = { home: a.home, away: a.away };
        (m.resultSource[week] ??= dict())[idx] = "api";
      }, { log: true });
    },
    async conflicts() { ensure(); return conflictList(); },
    async syncStatus() {
      ensure();
      const t = now();
      let pending = 0;
      for (let w = 1; w <= WEEKS; w++) {
        for (let i = 0; i < MATCHES_PER_WEEK; i++) {
          const k = Date.parse(model.fixtures[w][i].kickoff || "");
          if (Number.isFinite(k) && k + 105 * 60000 <= t && !model.results[w]?.[i] && model.fixtures[w][i].status !== "PST") pending++;
        }
      }
      const last = new Date(t - 4 * 60000).toISOString();
      return [{ round: 15, last_requested: last, last_ok: last, last_note: null, pending_results: pending }];
    },

    // ---- bildirim (demo: hiçbir şey gönderilmez) ----
    async prefs() { ensure(); return { ...ext.prefs }; },
    async setPrefs(p) {
      ensure();
      ext.prefs = { reminders: p?.reminders !== false, results: p?.results !== false };
      persist();
      return { ...ext.prefs };
    },
    async vapidKey() { return null; },
    async savePushSub(sub) {
      ensure();
      const ep = sub?.endpoint;
      if (typeof ep === "string" && !ext.subs.includes(ep)) ext.subs.push(ep);
      persist();
    },
    async deletePushSub(endpoint) {
      ensure();
      ext.subs = ext.subs.filter((e) => e !== endpoint);
      persist();
    },
    async sendTestPush() { return { sent: 0, demo: true }; },

    // ---- davet (demo: kod yalnız gösterilir, hiçbir yere yazılmaz ya da gönderilmez) ----
    async claimInvite() { throw new StoreError("UNSUPPORTED", "Demoda giriş yok."); },
    async createInvite(target) {
      ensure();
      const key = target?.admin === true ? "Admin" : target?.player;
      if (key !== "Admin" && !isPlayer(key)) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
      ext.invites[key] = new Date(now() + INVITE_DAYS * 86400000).toISOString();
      persist();
      return demoInviteCode();
    },
    /** 6. tur: bildirim durumu (demo: örnek — bağlı oyunculardan üçünün aboneliği var; bu tarayıcıda abonelik açılırsa Batuhan da). */
    async pushStatus() {
      ensure();
      const on = new Set(["Bora", "Furkan", "Rıdvan"]);
      if (ext.subs.length) on.add("Batuhan");
      return normalizePushStatus([
        ...PLAYERS.map((p, k) => ({ player_id: k + 1, name: p, linked: !unlinked(p), push: !unlinked(p) && on.has(p),
          reminders: p === "Batuhan" ? ext.prefs.reminders : true })),
        { player_id: null, name: "Admin", linked: true, push: false, reminders: true },
      ]);
    },
    async inviteStatus() {
      ensure();
      const t = now();
      const row = (key, linked) => {
        const exp = ext.invites[key];
        const pending = !!exp && Date.parse(exp) > t;
        return { player_id: key === "Admin" ? null : PLAYERS.indexOf(key) + 1, name: key, linked, pending, expires_at: pending ? exp : null };
      };
      return normalizeInviteStatus([...PLAYERS.map((p) => row(p, !unlinked(p))), row("Admin", true)]);
    },
  };
}

/** Yedek dosyası: yalnız bellekte, salt okunur. */
export function createBackupStore(record, fileName = "") {
  const { model, report } = fromLegacy(record);
  const full = cloneFull(model);
  for (const w of Object.keys(full.resultSource)) for (const i of Object.keys(full.resultSource[w])) full.resultSource[w][i] = "legacy";
  const deny = async () => {
    throw new StoreError("READ_ONLY", "Yedek görüntüleniyor — hiçbir şey kaydedilmez.");
  };
  return {
    mode: "yedek",
    readOnly: true,
    persistent: false,
    fileName,
    report,
    async load() { return cloneFull(full); },
    savePredictions: deny,
    saveResults: deny,
    setDeadline: deny,
    async exportLegacy() { return toLegacy(model); },
    async session() { return null; },
    subscribe() { return () => {}; },
    setJoker: deny,
    setRulesFromWeek: deny,
    actAs() {},
    async reactions() { return dict(); },
    setReaction: deny,
    now() { return Date.now(); },
    saveSeasonPick: deny,
    setSeasonAnswer: deny,
    setSetting: deny,
    reopen: deny,
    reclose: deny,
    setPredictionFor: deny,
    setJokerFor: deny,
    setFixture: deny,
    autoFixture: deny,
    setTeam: deny,
    unlink: deny,
    async adminLog() { return []; },
    async resultLog() { return []; },
    async resultWarnings() { return []; },
    async pushStatus() { return []; },
  };
}
