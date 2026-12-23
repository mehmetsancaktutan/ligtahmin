// İstatistik motorunun ortak parçaları. Saf modül (DOM yok).
// Puan buradan HESAPLANMAZ: her maç puanı scoring.js'teki pointsFor'dan gelir (taban × derbi × joker, rulesFromWeek kuralıyla).
// Yalnız sonucu (iki tarafı) girilmiş maçlar kullanılır; sonuçlu maç kilitlidir, yani tahminler zaten görünürdür.

import { FIXTURES, PLAYERS, WEEKS, MATCHES_PER_WEEK } from "./data.js";
import { isComplete, matchKind, pointsFor, resolvedWeeks, weekTable } from "./scoring.js";
import { isLocked } from "./lock.js";
import { compareNames } from "./util.js";

const DAY = 86400000;
/** "Herkes bildi / kimse bilemedi" gibi kalabalık sayımları için en az tahmin sayısı. */
export const MIN_CROWD = 3;
/** "Kimse bilemedi" / "Herkes bildi" kuralı; Rekorlar, hafta özeti ve Puan > Haftalar aynısını kullanır (x: {predictors, known}). */
export const nobodyKnewIt = (x) => x.predictors >= MIN_CROWD && x.known === 0;
export const everyoneKnewIt = (x) => x.predictors >= MIN_CROWD && x.known === x.predictors;

/** "1" ev sahibi, "X" beraberlik, "2" deplasman. */
export const sideOf = (e) => (e.home === e.away ? "X" : e.home > e.away ? "1" : "2");

export const teamsOf = (model, w, i) => {
  const f = model.fixtures?.[w]?.[i];
  const [home, away] = FIXTURES[w - 1][i];
  return [f?.home || home, f?.away || away];
};

export const predOf = (model, player, w, i) => model.predictions?.[player]?.[w]?.[i];

/**
 * Hafta bitti: her maçın sonucu girilmiş ya da maç ertelenmiş/iptal (PST/CANC; ertelenen maç haftayı açık tutmaz).
 * Bitmemiş (süren) hafta: "ort/hafta"ya girmez, ısı tablosunda "sürüyor" (v8 düzeltme: hafta başında ortalama yapay düşmesin).
 */
export function weekDone(model, w) {
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    if (isComplete(model.results?.[w]?.[i])) continue;
    const st = model.fixtures?.[w]?.[i]?.status;
    if (st !== "PST" && st !== "CANC") return false;
  }
  return true;
}

/**
 * Oyuncu o hafta oynadı mı: en az bir tam (iki tarafı dolu) tahmini var. Yalnız GÖSTERİM ve ortalama için ("—" ile 0 ayrılsın);
 * puan, toplam ve sıralama kuralı değişmez (oynamayan yine 0 alır; scoring.js).
 */
export function playedWeek(model, player, w) {
  const byIdx = model.predictions?.[player]?.[w];
  return !!byIdx && Object.keys(byIdx).some((i) => isComplete(byIdx[i]));
}

/** Oynadığı hafta başına puan: yalnız bitmiş (weekDone) ve oynadığı (playedWeek) haftalar. weekly: {hafta: puan}. Yoksa null. */
export function doneAvg(model, player, weekly, weeks) {
  let sum = 0, n = 0;
  for (const w of weeks) {
    if (!weekDone(model, w) || !playedWeek(model, player, w)) continue;
    sum += weekly?.[w] ?? 0; n++;
  }
  return n ? sum / n : null;
}

/** pointsFor sarmalayıcısı: null = puanlanmaz (sonuç yok ya da tahmin yok/yarım). */
export const ptsAt = (model, player, w, i) => pointsFor(model, player, w, i) || null;

/**
 * Sonucu (iki tarafı) girilmiş maçlar, kronolojik: başlama saatine göre; saati bilinmeyen maç
 * haftasının bilinen en erken saatine (yoksa önceki haftadan 7 gün sonrasına) yerleşir. Eşitlikte hafta, sıra.
 * Öğe: {week, idx, home, away, actual, key, kickoff (ISO|null)}
 */
export function chronoMatches(model) {
  const anchor = [];
  let prev = null;
  for (let w = 1; w <= WEEKS; w++) {
    let min = null;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const t = Date.parse(model.fixtures?.[w]?.[i]?.kickoff ?? "");
      if (Number.isFinite(t) && (min === null || t < min)) min = t;
    }
    anchor[w] = min ?? (prev !== null ? prev + 7 * DAY : w * 7 * DAY);
    prev = anchor[w];
  }
  const out = [];
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const actual = model.results?.[w]?.[i];
      if (!isComplete(actual)) continue;
      const t = Date.parse(model.fixtures?.[w]?.[i]?.kickoff ?? "");
      const [home, away] = teamsOf(model, w, i);
      out.push({
        week: w, idx: i, home, away, actual: { home: actual.home, away: actual.away },
        key: Number.isFinite(t) ? t : anchor[w] + i,
        kickoff: Number.isFinite(t) ? new Date(t).toISOString() : null,
      });
    }
  }
  return out.sort((a, b) => a.key - b.key || a.week - b.week || a.idx - b.idx);
}

/**
 * Bir sonuçlu maçta grubun durumu: tahmin eden (iki tarafı dolu) herkes, kaçı taraf bildi, kaçı tam bildi.
 * @returns {{week, idx, home, away, actual, predictors, known, exact, knewPlayers:string[], exactPlayers:string[]}}
 */
export function matchCrowd(model, m) {
  let predictors = 0;
  const knewPlayers = [], exactPlayers = [];
  for (const p of PLAYERS) {
    if (!isComplete(predOf(model, p, m.week, m.idx))) continue;
    predictors++;
    const r = ptsAt(model, p, m.week, m.idx);
    if (!r) continue;
    if (r.kind === "exact") { exactPlayers.push(p); knewPlayers.push(p); }
    else if (r.kind === "outcome") knewPlayers.push(p);
  }
  return {
    week: m.week, idx: m.idx, home: m.home, away: m.away, actual: { ...m.actual },
    predictors, known: knewPlayers.length, exact: exactPlayers.length, knewPlayers, exactPlayers,
  };
}

/** Sıralama: puan↓, tam↓, taraf↓, isim (scoring.js ile aynı). */
export const byTotals = (a, b) =>
  b.points - a.points || b.exact - a.exact || b.outcome - a.outcome || compareNames(a.player, b.player);

/** Eşit puan/tam/taraf olanlar aynı sırayı alır (scoring.js ile aynı kural). Diziyi yerinde sıralar. */
export function rankRows(rows) {
  rows.sort(byTotals);
  let prev = null;
  rows.forEach((r, i) => {
    const key = `${r.points}|${r.exact}|${r.outcome}`;
    r.rank = prev && prev.key === key ? prev.rank : i + 1;
    prev = { key, rank: r.rank };
  });
  return rows;
}

/** Kesinleşen/kısmi haftaların tabloları (bir kez hesaplanır). Map<hafta, weekTable>. */
export function weekTables(model) {
  const out = new Map();
  for (const w of resolvedWeeks(model)) out.set(w, weekTable(model, w));
  return out;
}

/** Üç sayıyı toplamı 100 olan tam sayı yüzdelere çevirir (en büyük kalan yöntemi). Toplam 0 ise null. */
export function percents(counts) {
  const total = counts.reduce((s, n) => s + n, 0);
  if (!total) return null;
  const raw = counts.map((n) => (n * 100) / total);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((s, n) => s + n, 0);
  const order = raw.map((v, k) => [v - out[k], k]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let j = 0; left > 0; j++, left--) out[order[j][1]]++;
  return out;
}

/** Oran (0–1) ya da null. */
export const ratio = (n, d) => (d ? n / d : null);

// ---------- oyuncu yardımcıları (stats.js ve stats-history.js ortak; döngüsel içe aktarma olmasın diye burada) ----------

/** En uzun "üst üste puan" serisi (kronolojik; tahminsiz maç seriyi bozar). */
export function longestStreak(model, player, matches) {
  let best = 0, cur = 0;
  for (const m of matches) {
    const kind = matchKind(model.predictions[player]?.[m.week]?.[m.idx], m.actual);
    if (kind === "exact" || kind === "outcome") { cur++; if (cur > best) best = cur; }
    else cur = 0;
  }
  return best;
}

/** Takım bazında maç başı puan (yalnız tahmin girilmiş, sonuçlu maçlar; puan pointsFor'dan, çarpanlı). */
export function teamTable(model, player, matches) {
  const acc = new Map();
  for (const m of matches) {
    const r = ptsAt(model, player, m.week, m.idx);
    if (!r) continue;
    for (const team of [m.home, m.away]) {
      const a = acc.get(team) || { team, points: 0, base: 0, matches: 0 };
      a.points += r.points;
      a.base += r.base;
      a.matches++;
      acc.set(team, a);
    }
  }
  return [...acc.values()].map((a) => ({ ...a, avg: a.points / a.matches }));
}

/** Oyuncunun puanlanan maçları (sonuç ve tahmin iki tarafı dolu), kronolojik: [{m, pred, r}] */
export function scoredFor(model, player, matches) {
  const out = [];
  for (const m of matches) {
    const r = ptsAt(model, player, m.week, m.idx);
    if (r) out.push({ m, pred: predOf(model, player, m.week, m.idx), r });
  }
  return out;
}

/** 1/X/2 = home/draw/away sayıları ve oranları (0–1). */
export const mixOf = (list) => {
  const c = { home: 0, draw: 0, away: 0 };
  for (const e of list) c[{ "1": "home", X: "draw", "2": "away" }[sideOf(e)]]++;
  const n = list.length;
  return { counts: c, rates: { home: ratio(c.home, n), draw: ratio(c.draw, n), away: ratio(c.away, n) } };
};

/** Tahmin edilen 1/X/2 oranları (oyuncunun puanlanan maçları üzerinden). outcomeMix.pred ile aynı. */
export function homeAwayBias(model, player) {
  const list = scoredFor(model, player, chronoMatches(model));
  const mix = mixOf(list.map((x) => x.pred));
  return { matches: list.length, ...mix };
}

/** En sık verilen skorlar (yalnız kilitli maçlardaki iki tarafı dolu tahminler). [{score, count}] + total */
export function favoriteScores(model, player, now = Date.now(), limit = 3) {
  const counts = new Map();
  let total = 0;
  const weeks = model.predictions?.[player] || {};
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
  const top = [...counts].map(([score, count]) => ({ score, count }))
    .sort((a, b) => b.count - a.count || (a.score < b.score ? -1 : a.score > b.score ? 1 : 0))
    .slice(0, limit);
  return { total, top };
}
