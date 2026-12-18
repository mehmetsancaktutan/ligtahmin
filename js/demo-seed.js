// Demo için örnek veri. ESKİ BİÇİMDE üretilir, sonra fromLegacy'den geçer (uyumluluğun kanıtı).
//
// 7. tur: maç programı, sonuçlar ve goller GERÇEK (js/demo-real.js; tools/build-demo-real.mjs TheSportsDB arşivinden üretir).
//   Tahminler, jokerler ve tepkiler yine uydurma (demo bandı söylüyor). "Şimdi"den sonra başlayan maçların sonucu yok.
//   Gerçek verinin anından (DEMO_REAL_AT) sonra başlayıp oynanmış sayılan (başlama + 2 saat) maçlara deterministik örnek skor
//   üretilir (maç başına sabit tohum) ki ?simdi=... ile 2. Yarı, devre şampiyonu ve Kış Kupası (18–20) demoda görünsün.
// "Şimdi" verilmezse DEMO_BASE_NOW (= verinin anı) kullanılır: 1–14. haftalar ve 15. haftanın Cuma maçı (15/5) bitmiş;
//   15. hafta 11 Aralık 19:00'da (İstanbul) kapanmış — tahminlerin bir kısmı hiç girilmemiş ("Tahmin yok · 0"); 16. hafta açık.
// Kenar durumlar: Samet 4. ve 9. haftayı kaçırmış; 4. haftadan sonra ara ara unutulmuş tek maçlar; iki yarım tahmin;
//   Bora'nın 7. hafta puanı bayat; Batuhan da iki maçı unutmuş ("Eksiksiz" rozeti herkese çıkmasın).
//   Dağılım gerçekçi: oyuncu başına "taraf bilme" yeteneği %42–50, tam skor bunun ~%21'i; tahminler arkadaş grubunda sık
//   görülen skorlardan seçilir.
// 4. tur: joker/derbi kuralları 15. haftadan; 15. haftada Batuhan'ın jokeri oynanmış Cuma maçında (15/5, puanı ×2 görünür),
//   Furkan'ınki derbide (15/6 Fenerbahçe–Trabzonspor), Emre'ninki 15/1'de. Birkaç tepki (14. ve 15. hafta).
// 5. tur: sezon tahmini örnekleri (Emre ve Samet girmemiş), admin için örnek sonuç kaydı ve bir API çakışması (13/2).

import { PLAYERS, MATCHES_PER_WEEK, WEEKS, FIXTURES } from "./data.js";
import { seededRandom, dict } from "./util.js";
import { isDerby } from "./scoring.js";
import { fromLegacy, toLegacy } from "./legacy.js";
import { DEMO_REAL_MATCHES, DEMO_REAL_GOALS, DEMO_REAL_AT } from "./demo-real.js";

export const SEED = 20268535;
/** "Şimdi" verilmezse bu an (gerçek verinin anı). */
export const DEMO_BASE_NOW = Date.parse(DEMO_REAL_AT);
export const DEMO_RULES_FROM_WEEK = 15;
/** Demo jokerleri (yalnız tahmini olan maçlarda). */
// 10. tur: derbiye joker konmaz — Furkan'ın jokeri 15/6 (FB–TS derbisi) yerine aynı haftanın derbi olmayan 4. maçında.
export const DEMO_JOKERS = Object.freeze({ Batuhan: { 15: 5 }, Furkan: { 15: 4 }, Emre: { 15: 1 } });
const DAY = 86400000;
const HOUR = 3600000;

function goals(rng, lambda) {
  // Poisson (Knuth), 6 ile sınırlı
  const L = Math.exp(-lambda);
  let k = 0, p = 1;
  do { k++; p *= rng(); } while (p > L && k < 8);
  return Math.min(k - 1, 6);
}

/** Oyuncunun maçın tarafını (ev / beraberlik / deplasman) bilme olasılığı. */
const SKILL = { Batuhan: 0.5, Bora: 0.47, Furkan: 0.48, Ahmet: 0.44, "Rıdvan": 0.46, Emre: 0.49, Samet: 0.42 };
const EXACT_GIVEN_SIDE = 0.21;
const MISS = 0.025;   // 4. haftadan sonra tek maçı unutma olasılığı
/** Arkadaş tahminlerinde sık skorlar (ağırlık sırasıyla, önde olanlar daha sık seçilir). */
const COMMON = [[1, 0], [2, 1], [1, 1], [2, 0], [1, 2], [0, 1], [2, 2], [3, 1], [0, 0], [0, 2], [3, 0], [1, 3], [3, 2], [2, 3]];
const sideOf = (h, a) => Math.sign(h - a);

function pickCommon(rng, ok) {
  const list = COMMON.filter(([h, a]) => ok(h, a));
  const total = (list.length * (list.length + 1)) / 2;
  let x = rng() * total;
  for (let i = 0; i < list.length; i++) {
    x -= list.length - i;
    if (x < 0) return { home: list[i][0], away: list[i][1] };
  }
  return { home: list[0][0], away: list[0][1] };
}

function predictFor(rng, actual, skill) {
  if (!actual) return pickCommon(rng, () => true);
  const side = sideOf(actual.home, actual.away);
  if (rng() < skill) {
    if (rng() < EXACT_GIVEN_SIDE) return { home: actual.home, away: actual.away };
    return pickCommon(rng, (h, a) => sideOf(h, a) === side && !(h === actual.home && a === actual.away));
  }
  return pickCommon(rng, (h, a) => sideOf(h, a) !== side);
}

const PLAYED_AFTER_MS = 2 * HOUR;          // başlama + 2 saat: sonuç girilmiş sayılır
const OPEN_BEFORE_MS = 5 * DAY;            // haftanın ilk maçından 5 gün önce tahminler girilmeye başlar
const rngFor = (...parts) => seededRandom(parts.reduce((a, n) => (Math.imul(a, 31) + n) >>> 0, SEED));
/** 15. haftada (verinin anında kapanmış) kimin kaç maçı girdiği: diğerleri hiç girmemiş. */
const WEEK15_COUNT = { Batuhan: 9, Furkan: 6, Emre: 3, "Rıdvan": 2 };

/** Haftanın ilk maçının başlama anı (ms; ertelenen hariç) ya da null. */
function firstKickoff(times, w) {
  let best = null;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const f = times[w][i];
    if (f.status === "PST" || f.status === "CANC") continue;
    const k = Date.parse(f.kickoff ?? "");
    if (Number.isFinite(k) && (best === null || k < best)) best = k;
  }
  return best;
}

/** Eski biçimde (eski bulut kaydı gibi) örnek kayıt. now (ms) verilmezse DEMO_BASE_NOW. */
export function buildSeedRecord(now) {
  const t = Number.isFinite(now) ? now : DEMO_BASE_NOW;
  const times = demoFixtureTimes();
  const real = demoRealResults();
  const results = {};
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const k = Date.parse(times[w][i].kickoff ?? "");
      if (!Number.isFinite(k) || k + PLAYED_AFTER_MS > t) continue;
      let r = real[w]?.[i];
      if (!r) {
        // gerçek verinin anından sonra oynanmış sayılan maç: örnek skor (ertelenen maç oynanmaz)
        if (k < DEMO_BASE_NOW || times[w][i].status === "PST") continue;
        const rng = rngFor(1, w, i);
        r = { home: goals(rng, 1.5), away: goals(rng, 1.1) };
      }
      (results[String(w)] ??= {})[String(i)] = { home: r.home, away: r.away };
    }
  }

  const raw = { __RESULTS__: results };
  PLAYERS.forEach((p, pi) => {
    const weeks = {};
    for (let w = 1; w <= WEEKS; w++) {
      const first = firstKickoff(times, w);
      if (first === null || first - OPEN_BEFORE_MS > t) break;
      if (p === "Samet" && (w === 4 || w === 9)) continue;
      const n = w === 15 ? (WEEK15_COUNT[p] ?? 0) : MATCHES_PER_WEEK;
      const wk = {};
      for (let i = 0; i < n; i++) {
        const rng = rngFor(2, pi, w, i);
        const miss = rng() < (w > 15 ? MISS * 2 : MISS);
        if (w >= 4 && w !== 15 && miss) continue;   // unutulan maç
        wk[String(i)] = predictFor(rng, results[String(w)]?.[String(i)], SKILL[p] ?? 0.45);
      }
      if (Object.keys(wk).length) weeks[String(w)] = wk;
    }
    raw[p] = weeks;
  });
  // yarım tahminler (eski sitede tek taraf boş kaydedilebiliyordu)
  if (raw.Ahmet["11"]) raw.Ahmet["11"]["3"] = { home: 2, away: null };
  if (raw["Rıdvan"]["15"]) raw["Rıdvan"]["15"]["1"] = { home: null, away: 1 };
  // Furkan derbiyi (15/6 Fenerbahçe–Trabzonspor) de tahmin etmiş (jokeri derbide değil: derbiye joker konmaz)
  if (raw.Furkan["15"]) raw.Furkan["15"]["6"] = { home: 2, away: 1 };
  // Batuhan 5. ve 10. haftada birer maçı unutmuş: 9/9 serisi en çok 4 hafta
  for (const [w, i] of [["5", "6"], ["10", "2"]]) if (raw.Batuhan[w]) delete raw.Batuhan[w][i];

  raw.__SETTINGS__ = { rulesFromWeek: DEMO_RULES_FROM_WEEK };
  const jokers = {};
  for (const [p, weeks] of Object.entries(DEMO_JOKERS)) {
    for (const [w, i] of Object.entries(weeks)) {
      if (raw[p]?.[w]?.[String(i)]) (jokers[p] ??= {})[w] = i;
    }
  }
  // 16. haftadan sonra açılmış haftalarda joker (Samet tek haftalarda unutur)
  PLAYERS.forEach((p, pi) => {
    for (let w = 16; w <= WEEKS; w++) {
      const wk = raw[p][String(w)];
      if (!wk || w < DEMO_RULES_FROM_WEEK || (p === "Samet" && w % 2 === 1)) continue;
      const idxs = Object.keys(wk).map(Number).sort((a, b) => a - b);
      // derbiye joker konmaz: seçilen maç derbiyse sıradaki derbi olmayan tahminli maça kayar
      const free = idxs.filter((i) => !isDerby(...FIXTURES[w - 1][i]));
      if (!free.length) continue;
      let k = Math.floor(rngFor(3, pi, w)() * idxs.length);
      while (isDerby(...FIXTURES[w - 1][idxs[k]])) k = (k + 1) % idxs.length;
      (jokers[p] ??= {})[String(w)] = idxs[k];
    }
  });
  raw.__JOKERS__ = jokers;

  // eski sitenin sakladığı türetilmiş alanlar; biri bayat
  const derived = toLegacy(fromLegacy(raw).model);
  raw.__POINTS__ = derived.__POINTS__;
  raw.__STATS__ = derived.__STATS__;
  raw.__WEEK_RESOLVED__ = derived.__WEEK_RESOLVED__;
  raw.__FINALIZED__ = derived.__FINALIZED__;
  if (raw.__POINTS__.Bora?.["7"] !== undefined) raw.__POINTS__.Bora["7"] += 2;
  return raw;
}

/** Örnek model + içe aktarma raporu. */
export function buildSeed(now) {
  return fromLegacy(buildSeedRecord(now));
}

// ---------- Gerçek program (js/demo-real.js) ----------
/** {hafta:{idx:{kickoff: ISO|null, status: string|null, tentative: bool}}} — home/away fikstürden. "NS" durumu null. */
export function demoFixtureTimes() {
  const out = dict();
  for (let w = 1; w <= WEEKS; w++) {
    out[w] = dict();
    for (let i = 0; i < MATCHES_PER_WEEK; i++) out[w][i] = { kickoff: null, status: null, tentative: false };
  }
  for (const [w, i, kickoff, tent, status] of DEMO_REAL_MATCHES) {
    if (!out[w]?.[i]) continue;
    out[w][i] = { kickoff: kickoff || null, status: status && status !== "NS" ? status : null, tentative: tent === 1 };
  }
  return out;
}

/** Gerçek sonuçlar {hafta:{idx:{home, away}}} (yalnız bitmiş maçlar). */
export function demoRealResults() {
  const out = dict();
  for (const [w, i, , , status, home, away] of DEMO_REAL_MATCHES) {
    if (Number.isInteger(home) && Number.isInteger(away) && ["FT", "AET", "PEN"].includes(status)) {
      (out[w] ??= dict())[i] = { home, away };
    }
  }
  return out;
}

/** Gerçek goller {hafta:{idx:[{minute, side, player, assist, kind}]}} (dakikaya göre). Arşivde olmayan maç yok. */
export function demoGoals() {
  const out = dict();
  for (const [w, i, minute, side, player, assist, kind] of DEMO_REAL_GOALS) {
    ((out[w] ??= dict())[i] ??= []).push({ minute, side: side === "h" ? "home" : "away", player, assist: assist || null, kind });
  }
  return out;
}

/** Örnek veride sonucun kaynağı: 1–12 eski site, 13–15 otomatik; 13. hafta 3. maç elle girilmiş. */
export function demoSourceFor(week, idx) {
  if (week === 13 && idx === 2) return "admin";
  return week <= 12 ? "legacy" : "api";
}

/** Örnek API skorları (çakışma göstermek için): elle girilen maçta API farklı diyor. */
export function demoApiScores(model) {
  const out = dict();
  const r = model.results[13]?.[2];
  if (r) (out[13] = dict())[2] = { home: (r.home ?? 0) + 1, away: r.away ?? 0 };
  return out;
}

// ---------- 4. tur: tepkiler ----------
/** [hafta, maç, veren, hedef, emoji] — yalnız hedefin tahmini olanlar alınır. */
const DEMO_REACTION_PLAN = [
  [14, 0, "Bora", "Batuhan", "🔥"], [14, 0, "Furkan", "Batuhan", "👏"], [14, 0, "Emre", "Batuhan", "👏"],
  [14, 1, "Batuhan", "Rıdvan", "😂"], [14, 1, "Samet", "Rıdvan", "🤡"],
  [14, 2, "Ahmet", "Emre", "😱"], [14, 6, "Bora", "Furkan", "😂"], [14, 6, "Rıdvan", "Furkan", "😂"],
  [15, 5, "Furkan", "Batuhan", "🔥"], [15, 5, "Rıdvan", "Batuhan", "😱"], [15, 5, "Batuhan", "Furkan", "🤡"],
];

/** Örnek tepkiler: [{reactor, target, week, idx, emoji}] (yalnız kilitli maçta, tahmini olan hedefe). */
export function demoReactions(model) {
  const out = [];
  for (const [week, idx, reactor, target, emoji] of DEMO_REACTION_PLAN) {
    if (!model.results[week]?.[idx] || !model.predictions[target]?.[week]?.[idx]) continue;
    out.push({ reactor, target, week, idx, emoji });
  }
  return out;
}

// ---------- 5. tur: sezon tahmini ve sonuç kaydı ----------
/** Örnek sezon tahminleri (Emre ve Samet henüz girmemiş: hatırlatma ve "tahminini yap" kartı görünsün). */
export const DEMO_SEASON_PICKS = Object.freeze({
  Batuhan: { champion: ["Galatasaray"], top4: ["Galatasaray", "Fenerbahçe", "Trabzonspor", "Beşiktaş"],
    relegated: ["Kocaelispor", "Erzurumspor FK", "Arca Çorum FK"] },
  Bora: { champion: ["Galatasaray"], top4: ["Galatasaray", "Fenerbahçe", "Göztepe", "Samsunspor"],
    relegated: ["Kasımpaşa", "Erzurumspor FK", "Amed Sportif Faaliyetler"] },
  Furkan: { champion: ["Beşiktaş"], top4: ["Beşiktaş", "Galatasaray", "Fenerbahçe", "Trabzonspor"],
    relegated: ["Gençlerbirliği", "Kocaelispor", "Erzurumspor FK"] },
  Ahmet: { champion: ["Fenerbahçe"], top4: ["Fenerbahçe", "Beşiktaş", "Galatasaray", "İstanbul Başakşehir"],
    relegated: ["Kocaelispor", "Arca Çorum FK", "Gaziantep FK"] },
  "Rıdvan": { champion: ["Trabzonspor"], top4: ["Trabzonspor", "Galatasaray", "Fenerbahçe", "Göztepe"] },
});

/** Modele örnek sezon tahminlerini ekler (yerinde; var olanın üstüne yazmaz). */
export function addDemoSeasonPicks(model) {
  model.seasonPicks ??= dict();
  for (const [p, qs] of Object.entries(DEMO_SEASON_PICKS)) {
    for (const [q, teams] of Object.entries(qs)) {
      if (!model.seasonPicks[p]?.[q]) (model.seasonPicks[p] ??= dict())[q] = [...teams];
    }
  }
  return model;
}

/**
 * Örnek sonuç kaydı (admin_result_log biçiminde, en yeni önce): son 12 otomatik sonuç + 13. hafta 3. maçın elle
 * düzeltilmesi (API skoru farklı). Zamanlar maç saatinden türetilir.
 */
export function demoResultLog(model, now) {
  const times = demoFixtureTimes();
  const rows = [];
  let id = 1;
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const r = model.results[w]?.[i];
      if (!r) continue;
      const k = Date.parse(times[w][i].kickoff ?? "");
      if (!Number.isFinite(k)) continue;
      const at = k + 115 * 60000;
      if (Number.isFinite(now) && at > now) continue;
      const src = demoSourceFor(w, i);
      const [home, away] = FIXTURES[w - 1][i];
      const base = { week: w, idx: i, home, away };
      if (src === "admin") {
        rows.push({ id: id++, ...base, op: "insert", old_home: null, old_away: null, new_home: r.home + 1, new_away: r.away,
          old_source: null, new_source: "api", actor: null, at: new Date(at).toISOString() });
        rows.push({ id: id++, ...base, op: "update", old_home: r.home + 1, old_away: r.away, new_home: r.home, new_away: r.away,
          old_source: "api", new_source: "admin", actor: "Admin", at: new Date(at + 20 * 3600000).toISOString() });
      } else if (src === "api") {
        rows.push({ id: id++, ...base, op: "insert", old_home: null, old_away: null, new_home: r.home, new_away: r.away,
          old_source: null, new_source: "api", actor: null, at: new Date(at).toISOString() });
      }
    }
  }
  return rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id - a.id)).slice(0, 40);
}
