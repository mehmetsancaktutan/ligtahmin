// TheSportsDB arşivini okuyan üretici betiklerin ortak yardımcıları (ağ YOK; yalnız diskteki JSON).
// Kural SQL ile aynı (supabase/20_sync.sql tsdb_kickoff/tsdb_day/apply_round_json, 85_goals.sql apply_timeline_json):
//   * strTimestamp UTC'dir; yoksa dateEvent + strTime. "00:00" saat = belli değil → o günün başı (İstanbul), kesin değil.
//   * Turdaki bütün olaylar (en az 3) aynı tarih ve saatteyse yer tutucudur → kesin değil.
//   * Takım eşlemesi teams.tsdb_id (tools/build-setup.mjs TSDB_IDS); maç eşlemesi (ev, deplasman) çifti.
//   * Gol: strTimeline "Goal" ve ayrıntı Normal Goal / Penalty / Own Goal (Missed Penalty sayılmaz). strHome golün YAZILDIĞI
//     taraftır (kendi kalesine gol dahil). Ücretsiz katman zaman çizelgesini çoğu maçta kısaltıyor: gol listesi eksik olabilir.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURE_DIR = join(ROOT, "tools", "test", "fixtures", "tsdb");
/** Arşivin varsayılan yeri (deponun iki üstündeki araclar/tsdb-arsiv); AKD_TSDB_ARSIV ile değişir. */
export const DEFAULT_ARCHIVE = process.env.AKD_TSDB_ARSIV || join(ROOT, "..", "..", "araclar", "tsdb-arsiv");

export const data = await import(pathToFileURL(join(ROOT, "js", "data.js")).href);
export const { TSDB_IDS } = await import(pathToFileURL(join(ROOT, "tools", "build-setup.mjs")).href);

/** tsdb takım kimliği → bizim ad. */
export const NAME_BY_TSDB = Object.freeze(Object.fromEntries(Object.entries(TSDB_IDS).map(([n, id]) => [id, n])));

/** "ev|deplasman" → {week, idx} (bu sezonun fikstürü). */
export const FIXTURE_INDEX = (() => {
  const m = new Map();
  data.FIXTURES.forEach((list, wi) => list.forEach(([h, a], i) => m.set(`${h}|${a}`, { week: wi + 1, idx: i })));
  return m;
})();

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

/** Dizindeki *.json dosyaları (yoksa boş). */
export function listJson(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => join(dir, f));
}

const str = (v) => (typeof v === "string" ? v.trim() : "");

/** SQL private.tsdb_kickoff ile aynı: ms ya da null (saat 00:00 = belli değil). */
export function tsdbKickoff(ev) {
  let t = str(ev.strTimestamp);
  const d = str(ev.dateEvent), tm = str(ev.strTime);
  if (!t && d && tm) t = `${d}T${tm}`;
  if (!t || /[T ]00:00(:00)?([+-]00(:?00)?|Z)?$/.test(t)) return null;
  if (!/(Z|[+-]\d{2}(:?\d{2})?)$/.test(t)) t += "Z";
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? ms : null;
}

/** SQL private.tsdb_day: "YYYY-MM-DD" ya da null. */
export function tsdbDay(ev) {
  let d = str(ev.dateEvent);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) d = str(ev.strTimestamp).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

/** SQL private.tsdb_score: 0..99 tam sayı ya da null. */
export function tsdbScore(v) {
  const s = typeof v === "number" ? String(v) : str(v);
  return /^\d{1,2}$/.test(s) ? Number(s) : null;
}

/** Turun olayları yer tutucu mu (en az 3 olay, hepsi aynı zaman)? */
export function isPlaceholderRound(events) {
  const list = (events || []).filter((e) => e && typeof e === "object");
  if (list.length < 3) return false;
  const keys = new Set(list.map((e) => str(e.strTimestamp) || `${str(e.dateEvent)}T${str(e.strTime)}`));
  return keys.size === 1;
}

/**
 * Bu sezonun bir tur yanıtını bizim maçlara çevirir.
 * @returns {[{week, idx, eventId, kickoff: ISO|null, tentative: boolean, status: string|null, home: number|null,
 *   away: number|null, finished: boolean}]}  eşleşmeyen olay atlanır.
 */
export function parseRound(json) {
  const events = Array.isArray(json?.events) ? json.events : [];
  const placeholder = isPlaceholderRound(events);
  const out = [];
  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    const h = NAME_BY_TSDB[ev.idHomeTeam], a = NAME_BY_TSDB[ev.idAwayTeam];
    if (!h || !a) continue;
    const pos = FIXTURE_INDEX.get(`${h}|${a}`);
    if (!pos) continue;
    let ko = tsdbKickoff(ev);
    let tentative = placeholder;
    if (ko === null) {
      const day = tsdbDay(ev);
      if (day) { ko = Date.parse(`${day}T00:00:00+03:00`); tentative = true; }
    }
    const status = str(ev.strStatus) || null;
    const hs = tsdbScore(ev.intHomeScore), as = tsdbScore(ev.intAwayScore);
    const finished = ["FT", "AET", "PEN"].includes(status) && hs !== null && as !== null;
    out.push({
      ...pos, eventId: str(ev.idEvent) || null, kickoff: ko === null ? null : new Date(ko).toISOString(), tentative,
      status, home: finished ? hs : null, away: finished ? as : null, finished,
    });
  }
  return out;
}

/** Bu sezonun bütün turları (tools/test/fixtures/tsdb/r1..r34.json); eksik tur atlanır. */
export function seasonMatches(dir = FIXTURE_DIR) {
  const out = [];
  for (let r = 1; r <= data.WEEKS; r++) {
    const j = readJson(join(dir, `r${r}.json`));
    if (j) out.push(...parseRound(j));
  }
  return out.sort((x, y) => x.week - y.week || x.idx - y.idx);
}

const GOAL_KINDS = { "Normal Goal": "goal", "Penalty": "penalty", "Own Goal": "own" };
const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);

/**
 * lookuptimeline yanıtından goller (dakikaya göre sıralı).
 * @returns {[{minute: number|null, side: "home"|"away", player: string, assist: string|null, kind: "goal"|"penalty"|"own",
 *   tsdbId: string|null}]}
 */
export function parseTimeline(json) {
  const list = Array.isArray(json?.timeline) ? json.timeline : [];
  const out = [];
  for (const t of list) {
    if (!t || typeof t !== "object" || str(t.strTimeline) !== "Goal") continue;
    const kind = GOAL_KINDS[str(t.strTimelineDetail)];
    if (!kind) continue;
    const player = clip(str(t.strPlayer), 80);
    if (!player) continue;
    const m = /^\d{1,3}$/.test(str(t.intTime)) ? Number(str(t.intTime)) : null;
    const assist = clip(str(t.strAssist), 80);
    out.push({
      minute: m !== null && m <= 130 ? m : null,
      side: str(t.strHome) === "Yes" ? "home" : "away",
      player,
      assist: assist && kind !== "own" ? assist : null,
      kind,
      tsdbId: /^\d{1,12}$/.test(str(t.idTimeline)) ? str(t.idTimeline) : null,
    });
  }
  return out.sort((a, b) => (a.minute ?? 999) - (b.minute ?? 999));
}

/** Arşivdeki goller: eventId → [gol] (dosyası olmayan maç yok; "timeline": null olan maç boş liste). */
export function archiveGoals(archive = DEFAULT_ARCHIVE) {
  const out = new Map();
  for (const f of listJson(join(archive, "gol"))) {
    const id = f.split("/").pop().replace(/\.json$/, "");
    const j = readJson(f);
    if (!j || !/^\d+$/.test(id)) continue;
    out.set(id, parseTimeline(j));
  }
  return out;
}
