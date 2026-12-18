// Canlılık (4. tur): ölçülü hareket, renk değil. prefers-reduced-motion açıksa hiçbiri çalışmaz.
//   - yeni gelen sonuç: skorbord çevirme + rozet "pop" (sonuç ilk kez çizildiği kartta, bir kez)
//   - senin tam skorun: tek seferlik küçük konfeti (maç başına bir kez; localStorage)
//   - son girişten beri: kapatılabilir ince bant (stats.sinceLastVisit; özet localStorage'da)
//   - puan tablosu: sıra değişince FLIP kayma + toplam puan sayacı (önceki tablo localStorage'da)

import { isPlayer } from "../data.js";
import { snapshotOf, sinceLastVisit } from "../stats.js";
import { isComplete } from "../scoring.js";
import { h, icon } from "./dom.js";
import { reducedMotion } from "./viz.js";

const VISIT_KEY = (p) => `akd-visit-v1:${p}`;
const CONFETTI_KEY = "akd-confetti-v1";
const TABLE_KEY = "akd-table-v1";

const store = {
  get(k) { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } },
  set(k, v) { try { globalThis.localStorage?.setItem(k, v); } catch { /* yok say */ } },
};
const readJson = (k) => { try { const v = store.get(k); return v ? JSON.parse(v) : null; } catch { return null; } };

// ---------- yeni sonuçlar ----------
const fresh = new Map();          // "hafta:idx" -> null (henüz çizilmedi) | ilk çizimden sonraki son geçerlilik zamanı
const FRESH_GRACE_MS = 1500;      // ilk çizimden hemen sonra gelen yeniden çizimde (tepkiler vb.) hareket kaybolmasın
let lastResults = null;           // önceki modelin sonuç anahtarları (oturum içi canlı güncelleme)

function resultKeys(model) {
  const out = new Set();
  for (const w of Object.keys(model.results || {})) {
    for (const i of Object.keys(model.results[w] || {})) if (isComplete(model.results[w][i])) out.add(`${w}:${i}`);
  }
  return out;
}

/**
 * Her model yüklemesinde çağrılır. İlk yüklemede son ziyaret özetiyle karşılaştırır (bant + yeni sonuçlar),
 * sonrakilerde önceki modelle (canlı gelen sonuçlar). Özeti hemen günceller.
 * @returns {null | {pointsDiff, rankDiff, newResults, newExacts, total, rank, meaningful}} ilk yüklemede bant verisi
 */
export function onModel(model, me) {
  const keys = resultKeys(model);
  let since = null;
  if (lastResults === null) {
    if (isPlayer(me)) {
      since = sinceLastVisit(model, me, readJson(VISIT_KEY(me)));
      for (const r of since?.newResults || []) fresh.set(`${r.week}:${r.idx}`, null);
    }
  } else {
    for (const k of keys) if (!lastResults.has(k)) fresh.set(k, null);
  }
  lastResults = keys;
  if (isPlayer(me)) store.set(VISIT_KEY(me), JSON.stringify(snapshotOf(model, me)));
  return since && since.meaningful ? since : null;
}

/** "Ben" değişince: o oyuncunun son ziyaretine göre yeniden karşılaştır. */
export function resetFor() { lastResults = null; fresh.clear(); }

/**
 * Kart çizilirken: bu sonuç yeni mi? İlk çizimde işaret silinmez, FRESH_GRACE_MS boyunca geçerli kalır: hemen ardından
 * gelen ikinci çizim (ör. tepkiler gelince) eski kartı söker; hareket yeni kartta yine oynar. Süre dolunca false.
 */
export function takeFresh(week, idx) {
  const k = `${week}:${idx}`;
  if (!fresh.has(k)) return false;
  const until = fresh.get(k);
  const t = Date.now();
  if (until === null) fresh.set(k, t + FRESH_GRACE_MS);
  else if (t > until) { fresh.delete(k); return false; }
  return !reducedMotion();
}

// ---------- konfeti ----------
function celebrated() {
  const v = readJson(CONFETTI_KEY);
  return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(-400) : [];
}

/**
 * Senin tam skorun yeni geldiyse kartın üstünde küçük konfeti (maç başına bir kez). Kart sayfadan sökülmüşse
 * (yeniden çizim) hiçbir şey yapmaz ve kaydı yazmaz; kayıt katman gerçekten eklendikten sonra yazılır.
 */
export function maybeConfetti(card, week, idx, player) {
  const key = `${player}|${week}:${idx}`;
  const done = celebrated();
  if (done.includes(key) || reducedMotion() || !card?.isConnected) return;
  const layer = h("span", { class: "confetti", "aria-hidden": "true" });
  const N = 14;
  for (let k = 0; k < N; k++) {
    const a = (-150 + (120 * k) / (N - 1)) * (Math.PI / 180);
    const d = 34 + (k % 3) * 14;
    layer.append(h("i", { style: { "--dx": `${Math.cos(a) * d}px`, "--dy": `${Math.sin(a) * d}px`, "--r": `${(k * 47) % 360}deg`, "--c": `var(--p${(k % 7) + 1})`, "--t": `${(k % 4) * 30}ms` } }));
  }
  card.append(layer);
  store.set(CONFETTI_KEY, JSON.stringify([...done, key]));
  setTimeout(() => layer.remove(), 1400);
}

// ---------- son girişten beri bandı ----------
export function sinceBand(since, onClose) {
  if (!since) return null;
  const parts = [];
  if (since.pointsDiff) parts.push(`${since.pointsDiff > 0 ? "+" : ""}${since.pointsDiff} puan`);
  if (since.rankDiff > 0) parts.push(`${since.rankDiff} sıra yükseldin`);
  else if (since.rankDiff < 0) parts.push(`${-since.rankDiff} sıra düştün`);
  if (!parts.length && since.newResults.length) parts.push(`${since.newResults.length} yeni sonuç`);
  if (!parts.length) return null;
  return h("div", { class: "since", role: "status" },
    h("span", { class: "since-text" }, "Son girişinden beri ", h("b", null, parts.join(" · "))),
    h("button", { type: "button", class: "since-x", "aria-label": "Kapat", onclick: onClose }, icon("close", 16)));
}

// ---------- puan tablosu: FLIP + sayaç ----------
/**
 * Tablo çizildikten sonra çağrılır. rowsEl: {player: element}, totals: {player: puan}, valueEl: {player: element}.
 * Önceki tabloyla (localStorage) sıra ya da puan farkı varsa satırlar eski yerinden kayar, puan sayılır.
 */
export function animateTable(order, totals, rowsEl, valueEl) {
  const prev = readJson(TABLE_KEY);
  store.set(TABLE_KEY, JSON.stringify({ order, totals }));
  if (!prev || !Array.isArray(prev.order) || typeof prev.totals !== "object" || reducedMotion()) return;
  const same = prev.order.join("|") === order.join("|") && order.every((p) => prev.totals[p] === totals[p]);
  if (same) return;
  requestAnimationFrame(() => {
    const tops = order.map((p) => rowsEl[p]?.offsetTop ?? 0);
    order.forEach((p, i) => {
      const was = prev.order.indexOf(p);
      const el = rowsEl[p];
      if (!el) return;
      if (was >= 0 && was !== i && tops[was] !== undefined) {
        const dy = tops[was] - tops[i];
        el.animate?.([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 650, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
      const from = Number.isInteger(prev.totals[p]) ? prev.totals[p] : null;
      const to = totals[p];
      const out = valueEl[p];
      if (out && from !== null && from !== to) countUp(out, from, to);
    });
  });
}

function countUp(el, from, to, ms = 800) {
  const t0 = performance.now();
  el.classList.add("is-counting");
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    const e = 1 - (1 - k) ** 3;
    el.textContent = String(Math.round(from + (to - from) * e));
    if (k < 1) requestAnimationFrame(step);
    else { el.textContent = String(to); el.classList.remove("is-counting"); }
  };
  el.textContent = String(from);
  requestAnimationFrame(step);
}
