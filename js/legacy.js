// Eski veri biçimini okur/yazar. Saf modül: DOM yok, ağ yok.
//
// Eski kayıt:
//   { "<Oyuncu>": { "<hafta>": { "<idx>": {home, away} } },
//     "__RESULTS__": { "<hafta>": { "<idx>": {home, away} } },
//     "__POINTS__", "__STATS__", "__WEEK_RESOLVED__", "__FINALIZED__" }   // bunlar yok sayılır, yeniden hesaplanır
// Yeni sitenin eklediği (eski site yok sayar): "__DEADLINES__": { "<hafta>": ISO },
//   "__SETTINGS__": { "rulesFromWeek": int }  (joker/derbi çarpanlarının başladığı hafta; yoksa 99 = kapalı),
//   "__JOKERS__": { "<Oyuncu>": { "<hafta>": idx } }
//   5. tur: "__SETTINGS__" ayrıca { "seasonLockAt": ISO, "relegationCount": 1-6 } (yalnız ayarlanmışsa),
//   13. iş: ayrıca { "closeMode": "hafta"|"mac", "closeBeforeMin": 0|15|30|60|120|180 } (yalnız varsayılandan farklıysa),
//   "__SEASON__": { "season": "2026-27", "picks": { "<Oyuncu>": { "champion"|"top4"|"relegated": [takım, ...] } },
//                   "answers": { "<soru>": [takım, ...] } }   (sezon tahmini; yedekte kaybolmasın)
//
// Model:
//   { predictions: {oyuncu: {hafta: {idx: {home, away}}}}, results: {hafta: {idx: {home, away}}},
//     deadlines: {hafta: ISO|null}, settings: {rulesFromWeek, seasonLockAt?, relegationCount?}, jokers: {oyuncu: {hafta: idx}},
//     seasonPicks: {oyuncu: {soru: [takım]}}, seasonAnswers: {soru: [takım]} }   (yalnız güncel sezon)
//   — sözlükler prototipsiz.

import { PLAYERS, isPlayer, isWeek, isIdx, isScore, MATCHES_PER_WEEK, SEASON, SEASON_QUESTIONS, isTeam } from "./data.js";
import { dict, hasOwn, isPlainObject, canonicalInt, normalizeIso } from "./util.js";
import { weekTable, resolvedWeeks, isComplete, RULES_OFF } from "./scoring.js";
import { isCloseMode, isCloseBefore, DEFAULT_CLOSE_MODE, DEFAULT_CLOSE_BEFORE_MIN } from "./lock.js";

const RESULTS_KEY = "__RESULTS__";
const DEADLINES_KEY = "__DEADLINES__";
const SETTINGS_KEY = "__SETTINGS__";
const JOKERS_KEY = "__JOKERS__";
const SEASON_KEY = "__SEASON__";
const DERIVED_KEYS = new Set(["__POINTS__", "__STATS__", "__WEEK_RESOLVED__", "__FINALIZED__"]);

export function emptyModel() {
  return {
    predictions: dict(), results: dict(), deadlines: dict(), settings: { rulesFromWeek: RULES_OFF }, jokers: dict(),
    seasonPicks: dict(), seasonAnswers: dict(),
  };
}

/** Rapor yolunda düşmanca uzun anahtarları kısalt. */
const safeKey = (k) => {
  const s = String(k);
  return s.length > 40 ? s.slice(0, 40) + "…" : s;
};

const describe = (v) => {
  if (v === null) return "null";
  if (Array.isArray(v)) return "dizi";
  return typeof v;
};

/** Rapor için değerin kısa gösterimi: sayı ve metin kendisiyle (kısaltılmış), gerisi türüyle. Hiç fırlatmaz. */
const shown = (v) => {
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v.length > 20 ? v.slice(0, 20) + "…" : v;
  return describe(v);
};

/**
 * Bir skor kaydını doğrular. {home, away} döner ya da hata nedeni (string).
 * Eksik taraf null sayılır (yarım kayıt). İki taraf da boşsa kayıt alınmaz.
 */
function readEntry(raw) {
  if (!isPlainObject(raw)) return `kayıt nesne değil (${describe(raw)})`;
  const out = {};
  for (const side of ["home", "away"]) {
    const v = hasOwn(raw, side) ? raw[side] : null;
    if (v === null || v === undefined) out[side] = null;
    else if (isScore(v)) out[side] = v;
    else {
      // eski site negatif ya da büyük tam sayıyı da puanlıyordu: elle kontrol edilsin diye ayrıca belirtilir
      const scoredBefore = Number.isInteger(v) ? " · eski sitede puan almış olabilir, elle kontrol et" : "";
      return `${side === "home" ? "ev" : "deplasman"} skoru geçersiz (${typeof v === "string" ? `metin "${shown(v)}"` : shown(v)})${scoredBefore}`;
    }
  }
  if (out.home === null && out.away === null) return "boş kayıt (iki taraf da boş)";
  return out;
}

/**
 * {hafta: {idx: kayıt}} ağacını okur. `add(week, idx, entry)` geçerli kayıtlar için çağrılır.
 */
function readWeeks(tree, path, skipped, add) {
  if (!isPlainObject(tree)) {
    skipped.push({ path, reason: `hafta listesi nesne değil (${describe(tree)})` });
    return;
  }
  for (const wKey of Object.keys(tree)) {
    const week = canonicalInt(wKey);
    const wPath = `${path}/${safeKey(wKey)}`;
    if (week === null || !isWeek(week)) {
      skipped.push({ path: wPath, reason: "hafta aralık dışı (1-34)" });
      continue;
    }
    const matches = tree[wKey];
    if (!isPlainObject(matches)) {
      skipped.push({ path: wPath, reason: `maç listesi nesne değil (${describe(matches)})` });
      continue;
    }
    for (const iKey of Object.keys(matches)) {
      const idx = canonicalInt(iKey);
      const iPath = `${wPath}/${safeKey(iKey)}`;
      if (idx === null || !isIdx(idx)) {
        skipped.push({ path: iPath, reason: `maç sırası aralık dışı (0-${MATCHES_PER_WEEK - 1})` });
        continue;
      }
      const entry = readEntry(matches[iKey]);
      if (typeof entry === "string") {
        skipped.push({ path: iPath, reason: entry });
        continue;
      }
      add(week, idx, entry);
    }
  }
}

/** Eski bulut dışa aktarımının sarmalını ({record:{...}, metadata}) açar. */
function unwrap(input) {
  if (!isPlainObject(input)) return null;
  if (hasOwn(input, "record") && isPlainObject(input.record)) {
    const keys = Object.keys(input);
    const looksLikeRecord = keys.some((k) => isPlayer(k) || k.startsWith("__"));
    if (!looksLikeRecord) return input.record;
  }
  return input;
}

/**
 * Eski kaydı modele çevirir. Hiçbir zaman fırlatmaz; alınamayan her şey rapora yazılır.
 * @returns {{model, report}}
 */
export function fromLegacy(input) {
  const model = emptyModel();
  const skipped = [];
  const report = { players: 0, predictions: 0, results: 0, partial: 0, skipped, stalePoints: [] };

  const record = unwrap(input);
  if (!record) {
    skipped.push({ path: "/", reason: `kayıt nesne değil (${describe(input)})` });
    return { model, report };
  }

  for (const key of Object.keys(record)) {
    const value = record[key];
    if (key === RESULTS_KEY) {
      readWeeks(value, `/${RESULTS_KEY}`, skipped, (w, i, e) => {
        (model.results[w] ??= dict())[i] = e;
        report.results++;
        if (!isComplete(e)) report.partial++;
      });
    } else if (key === DEADLINES_KEY) {
      if (!isPlainObject(value)) {
        skipped.push({ path: `/${DEADLINES_KEY}`, reason: `nesne değil (${describe(value)})` });
        continue;
      }
      for (const wKey of Object.keys(value)) {
        const week = canonicalInt(wKey);
        const iso = value[wKey] === null ? null : normalizeIso(value[wKey]);
        if (week === null || !isWeek(week)) {
          skipped.push({ path: `/${DEADLINES_KEY}/${safeKey(wKey)}`, reason: "hafta aralık dışı (1-34)" });
        } else if (iso === null && value[wKey] !== null) {
          skipped.push({ path: `/${DEADLINES_KEY}/${safeKey(wKey)}`, reason: "tarih geçersiz" });
        } else if (iso !== null) {
          model.deadlines[week] = iso;
        }
      }
    } else if (key === SETTINGS_KEY) {
      readSettings(value, model, skipped);
    } else if (key === JOKERS_KEY) {
      readJokers(value, model, skipped);
    } else if (key === SEASON_KEY) {
      readSeason(value, model, skipped);
    } else if (DERIVED_KEYS.has(key)) {
      // yeniden hesaplanır; __POINTS__ aşağıda yalnız karşılaştırma için okunur
    } else if (isPlayer(key)) {
      let any = false;
      readWeeks(value, `/${safeKey(key)}`, skipped, (w, i, e) => {
        ((model.predictions[key] ??= dict())[w] ??= dict())[i] = e;
        report.predictions++;
        if (!isComplete(e)) report.partial++;
        any = true;
      });
      if (any) report.players++;
    } else {
      skipped.push({ path: `/${safeKey(key)}`, reason: "bilinmeyen oyuncu" });
    }
  }

  report.stalePoints = findStalePoints(record.__POINTS__, model);
  return { model, report };
}

/** __SETTINGS__: yalnız bilinen ayarlar; geçersiz değer rapora (kural kapalı kalır). */
function readSettings(value, model, skipped) {
  if (!isPlainObject(value)) {
    skipped.push({ path: `/${SETTINGS_KEY}`, reason: `nesne değil (${describe(value)})` });
    return;
  }
  if (hasOwn(value, "rulesFromWeek")) {
    const v = value.rulesFromWeek;
    if (Number.isInteger(v) && v >= 1 && v <= RULES_OFF) model.settings.rulesFromWeek = v;
    else skipped.push({ path: `/${SETTINGS_KEY}/rulesFromWeek`, reason: `geçersiz (${shown(v)})` });
  }
  if (hasOwn(value, "seasonLockAt")) {
    const iso = normalizeIso(value.seasonLockAt);
    if (iso) model.settings.seasonLockAt = iso;
    else skipped.push({ path: `/${SETTINGS_KEY}/seasonLockAt`, reason: `geçersiz (${shown(value.seasonLockAt)})` });
  }
  if (hasOwn(value, "relegationCount")) {
    const v = value.relegationCount;
    if (Number.isInteger(v) && v >= 1 && v <= 6) model.settings.relegationCount = v;
    else skipped.push({ path: `/${SETTINGS_KEY}/relegationCount`, reason: `geçersiz (${shown(v)})` });
  }
  if (hasOwn(value, "closeMode")) {
    if (isCloseMode(value.closeMode)) model.settings.closeMode = value.closeMode;
    else skipped.push({ path: `/${SETTINGS_KEY}/closeMode`, reason: `geçersiz (${shown(value.closeMode)})` });
  }
  if (hasOwn(value, "closeBeforeMin")) {
    if (isCloseBefore(value.closeBeforeMin)) model.settings.closeBeforeMin = value.closeBeforeMin;
    else skipped.push({ path: `/${SETTINGS_KEY}/closeBeforeMin`, reason: `geçersiz (${shown(value.closeBeforeMin)})` });
  }
}

/** Sezon tahmini takım listesi: 1-6 bilinen, birbirinden farklı takım; değilse null. */
export function cleanTeamList(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 6) return null;
  if (!list.every(isTeam) || new Set(list).size !== list.length) return null;
  return [...list];
}

/** __SEASON__: yalnız güncel sezon okunur; başka sezonun kaydı rapora düşer (yok sayılır). */
function readSeason(value, model, skipped) {
  if (!isPlainObject(value)) {
    skipped.push({ path: `/${SEASON_KEY}`, reason: `nesne değil (${describe(value)})` });
    return;
  }
  if (hasOwn(value, "season") && value.season !== SEASON) {
    skipped.push({ path: `/${SEASON_KEY}/season`, reason: `başka sezon (${shown(value.season)})` });
    return;
  }
  const readQs = (obj, path, put) => {
    if (!isPlainObject(obj)) { skipped.push({ path, reason: `nesne değil (${describe(obj)})` }); return; }
    for (const q of Object.keys(obj)) {
      const qPath = `${path}/${safeKey(q)}`;
      if (!SEASON_QUESTIONS.includes(q)) { skipped.push({ path: qPath, reason: "bilinmeyen soru" }); continue; }
      const teams = cleanTeamList(obj[q]);
      if (!teams) { skipped.push({ path: qPath, reason: "takım listesi geçersiz" }); continue; }
      put(q, teams);
    }
  };
  if (hasOwn(value, "picks")) {
    if (!isPlainObject(value.picks)) skipped.push({ path: `/${SEASON_KEY}/picks`, reason: `nesne değil (${describe(value.picks)})` });
    else {
      for (const player of Object.keys(value.picks)) {
        const pPath = `/${SEASON_KEY}/picks/${safeKey(player)}`;
        if (!isPlayer(player)) { skipped.push({ path: pPath, reason: "bilinmeyen oyuncu" }); continue; }
        readQs(value.picks[player], pPath, (q, teams) => { (model.seasonPicks[player] ??= dict())[q] = teams; });
      }
    }
  }
  if (hasOwn(value, "answers")) readQs(value.answers, `/${SEASON_KEY}/answers`, (q, teams) => { model.seasonAnswers[q] = teams; });
}

/** __JOKERS__: {oyuncu: {hafta: idx}}. */
function readJokers(value, model, skipped) {
  if (!isPlainObject(value)) {
    skipped.push({ path: `/${JOKERS_KEY}`, reason: `nesne değil (${describe(value)})` });
    return;
  }
  for (const player of Object.keys(value)) {
    const pPath = `/${JOKERS_KEY}/${safeKey(player)}`;
    if (!isPlayer(player)) { skipped.push({ path: pPath, reason: "bilinmeyen oyuncu" }); continue; }
    const weeks = value[player];
    if (!isPlainObject(weeks)) { skipped.push({ path: pPath, reason: `nesne değil (${describe(weeks)})` }); continue; }
    for (const wKey of Object.keys(weeks)) {
      const week = canonicalInt(wKey);
      const wPath = `${pPath}/${safeKey(wKey)}`;
      if (week === null || !isWeek(week)) { skipped.push({ path: wPath, reason: "hafta aralık dışı (1-34)" }); continue; }
      const idx = weeks[wKey];
      if (!isIdx(idx)) { skipped.push({ path: wPath, reason: `maç sırası geçersiz (${shown(idx)})` }); continue; }
      (model.jokers[player] ??= dict())[week] = idx;
    }
  }
}

/** Saklanmış __POINTS__ ile yeniden hesaplananı karşılaştırır (yalnız rapor için). */
function findStalePoints(stored, model) {
  const out = [];
  if (!isPlainObject(stored)) return out;
  const resolved = new Set(resolvedWeeks(model));
  const tables = new Map();
  for (const player of Object.keys(stored)) {
    if (!isPlayer(player) || !isPlainObject(stored[player])) continue;
    for (const wKey of Object.keys(stored[player])) {
      const week = canonicalInt(wKey);
      if (week === null || !isWeek(week)) continue;
      const raw = stored[player][wKey];
      let computed = 0;
      if (resolved.has(week)) {
        if (!tables.has(week)) tables.set(week, weekTable(model, week));
        computed = tables.get(week).rows.find((r) => r.player === player).points;
      }
      if (raw !== computed) {
        out.push({ player, week, stored: typeof raw === "number" ? raw : shown(raw), computed });
      }
    }
  }
  return out.sort((a, b) => a.week - b.week || PLAYERS.indexOf(a.player) - PLAYERS.indexOf(b.player));
}

const sortedNumKeys = (obj) => Object.keys(obj).map(Number).sort((a, b) => a - b);

/**
 * Modeli eski biçime çevirir; eski sitenin türettiği alanları yeniden hesaplar.
 * Eski site bu kaydı okuyabilir (fazladan __DEADLINES__, __SETTINGS__, __JOKERS__ anahtarlarını yok sayar).
 * __POINTS__ çarpanlı puandır (rulesFromWeek öncesinde eskisiyle aynı).
 */
export function toLegacy(model) {
  const record = {};
  for (const player of PLAYERS) {
    const weeks = model.predictions[player];
    if (!weeks) continue;
    const out = {};
    for (const w of sortedNumKeys(weeks)) {
      const matches = weeks[w];
      const wk = {};
      for (const i of sortedNumKeys(matches)) wk[String(i)] = { home: matches[i].home, away: matches[i].away };
      if (Object.keys(wk).length) out[String(w)] = wk;
    }
    if (Object.keys(out).length) record[player] = out;
  }

  const results = {};
  for (const w of sortedNumKeys(model.results)) {
    const wk = {};
    for (const i of sortedNumKeys(model.results[w])) {
      const e = model.results[w][i];
      wk[String(i)] = { home: e.home, away: e.away };
    }
    if (Object.keys(wk).length) results[String(w)] = wk;
  }
  record[RESULTS_KEY] = results;

  const points = {}, stats = {}, weekResolved = {}, finalized = {};
  for (const w of resolvedWeeks(model)) {
    const table = weekTable(model, w);
    weekResolved[String(w)] = table.resolved;
    finalized[String(w)] = true;
    for (const row of table.rows) {
      (points[row.player] ??= {})[String(w)] = row.points;
      (stats[row.player] ??= {})[String(w)] = {
        exact: row.exact, outcome: row.outcome, wrong: row.wrong, played: row.entered > 0,
      };
    }
  }
  record.__POINTS__ = points;
  record.__STATS__ = stats;
  record.__WEEK_RESOLVED__ = weekResolved;
  record.__FINALIZED__ = finalized;

  const deadlines = {};
  for (const w of sortedNumKeys(model.deadlines)) {
    if (model.deadlines[w]) deadlines[String(w)] = model.deadlines[w];
  }
  if (Object.keys(deadlines).length) record[DEADLINES_KEY] = deadlines;

  const rfw = model.settings?.rulesFromWeek;
  const settings = {};
  if (Number.isInteger(rfw) && rfw >= 1 && rfw < RULES_OFF) settings.rulesFromWeek = rfw;
  const lockAt = normalizeIso(model.settings?.seasonLockAt);
  if (lockAt) settings.seasonLockAt = lockAt;
  const rel = model.settings?.relegationCount;
  if (Number.isInteger(rel) && rel >= 1 && rel <= 6) settings.relegationCount = rel;
  const cm = model.settings?.closeMode;
  if (isCloseMode(cm) && cm !== DEFAULT_CLOSE_MODE) settings.closeMode = cm;
  const cb = model.settings?.closeBeforeMin;
  if (isCloseBefore(cb) && cb !== DEFAULT_CLOSE_BEFORE_MIN) settings.closeBeforeMin = cb;
  if (Object.keys(settings).length) record[SETTINGS_KEY] = settings;
  const jokers = {};
  for (const player of PLAYERS) {
    const weeks = model.jokers?.[player];
    if (!weeks) continue;
    const out = {};
    for (const w of sortedNumKeys(weeks)) if (isIdx(weeks[w])) out[String(w)] = weeks[w];
    if (Object.keys(out).length) jokers[player] = out;
  }
  if (Object.keys(jokers).length) record[JOKERS_KEY] = jokers;

  const picks = {};
  for (const player of PLAYERS) {
    const qs = model.seasonPicks?.[player];
    if (!qs) continue;
    const out = {};
    for (const q of SEASON_QUESTIONS) { const t = cleanTeamList(qs[q]); if (t) out[q] = t; }
    if (Object.keys(out).length) picks[player] = out;
  }
  const answers = {};
  for (const q of SEASON_QUESTIONS) { const t = cleanTeamList(model.seasonAnswers?.[q]); if (t) answers[q] = t; }
  if (Object.keys(picks).length || Object.keys(answers).length) {
    record[SEASON_KEY] = { season: SEASON, picks, answers };
  }
  return record;
}

/** Modelin derin kopyası (prototipsiz sözlükleri korur). */
export function cloneModel(model) {
  return fromLegacy(toLegacy(model)).model;
}
