// Grafik parçaları (SVG elle, kütüphane yok). dataviz kuralları: 2px çizgi, ≥8px işaretçi, ince düz ızgara, tek eksen,
// ipucu (dokun / üzerine gel / klavye) yalnız ek bilgi verir; her grafiğin "Tablo" görünümü var. Metin her zaman
// textContent ile girer (h / s yardımcıları); veri rengi yazıya verilmez, yazının yanındaki işarete verilir.

import { PLAYERS } from "../data.js";
import { h, s } from "./dom.js";

export const playerId = (p) => PLAYERS.indexOf(p) + 1;
/** Oyuncu rengi: id 1..7'ye sabit (themes.css --p1..--p7). */
export const pColor = (p) => `var(--p${playerId(p)})`;

export const reducedMotion = () => {
  try { return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true; } catch { return false; }
};

export const fmt1 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "–" : x.toFixed(1).replace(".", ","));
/** Eksen sayısı: ondalık virgül ("2,5"). */
export const fmtAxis = (v) => String(v).replace(".", ",");
export const pct = (x) => (x === null || x === undefined ? "–" : `%${Math.round(x * 100)}`);

/** Sıralı rampa basamağı (1..6) — t: 0..1. */
export function seqStep(t) {
  if (t === null || t === undefined || !Number.isFinite(t)) return 0;
  return Math.max(1, Math.min(6, 1 + Math.round(Math.max(0, Math.min(1, t)) * 5)));
}
export const seqStyle = (t) => {
  const k = seqStep(t);
  return k ? { background: `var(--seq-${k})`, color: `var(--seq-ink-${k})` } : {};
};

/** Kısa çizgi anahtarı (ipucu ve çiplerde seri işareti). */
export function lineKey(color) {
  return h("span", { class: "lkey", "aria-hidden": "true", style: { background: color } });
}

/** Temiz eksen adımları. */
export function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw) || 10 * mag;
  const out = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(Math.round(v * 100) / 100);
  if (out[out.length - 1] < max) out.push(Math.round((out[out.length - 1] + step) * 100) / 100);
  return out;
}

/**
 * Grafik kartı: kısa başlık + (isteğe bağlı) sağda düğmeler + tek görsel + en fazla 1 satır açıklama.
 * table verilirse "Tablo" düğmesi grafiği tabloya çevirir (durum app.state.vizTable'da; yeniden çizimde korunur).
 */
export function vizBlock(app, { id, title, sub, lead, note, chart, table, actions, cls }) {
  const st = (app.state.vizTable ??= new Set());
  const asTable = !!table && st.has(id);
  // görünüm anahtarı: iki seçenek de yazılı ("Grafik | Tablo"), seçili olan dolu (v8 düzeltme: tek "Tablo" yazısı düğme gibi
  // okunmuyordu); her biri 44 px dokunma alanı
  const pick = (v) => { if (v !== asTable) { if (v) st.add(id); else st.delete(id); app.render(); } };
  const opt = (v, label) => h("button", {
    type: "button", class: ["viz-sw-b", v === asTable ? "is-on" : null], "aria-pressed": v === asTable ? "true" : "false",
    onclick: () => pick(v),
  }, h("span", null, label));
  const tools = h("div", { class: "viz-tools" },
    actions || null,
    table ? h("div", { class: "viz-sw", role: "group", "aria-label": `${title}: görünüm` }, opt(false, "Grafik"), opt(true, "Tablo")) : null);
  return h("section", { class: ["panel", "viz", cls], "aria-label": title },
    h("div", { class: "viz-head" },
      h("h2", { class: "panel-title" }, title, sub ? h("span", { class: "panel-sub" }, ` · ${sub}`) : null),
      tools),
    lead ? h("p", { class: "cmp-lead" }, lead) : null,
    asTable ? table() : chart,
    note ? h("p", { class: "viz-note" }, note) : null);
}

/** Basit tablo görünümü. headers: [metin|{text, cls}], rows: [[hücre]] */
export function tableView(headers, rows, caption) {
  const cell = (tag, c) => (c && typeof c === "object" && !(c instanceof Node) && "text" in c
    ? h(tag, { class: c.cls || null, scope: tag === "th" ? "col" : null }, c.text)
    : h(tag, tag === "th" ? { scope: "col" } : null, c));
  return h("div", { class: "vtable-wrap" },
    h("table", { class: "vtable" },
      caption ? h("caption", { class: "visually-hidden" }, caption) : null,
      h("thead", null, h("tr", null, headers.map((x) => cell("th", x)))),
      h("tbody", null, rows.map((r) => h("tr", null, r.map((x, i) => (i === 0 ? cell("th", x) : cell("td", x))))))));
}

/** İnce (8px) ya da uzun (24px) bölünmüş çubuk. parts: [{label, value, color, text?, short?}] — sıfır parça çizilmez; dar dilimde short. */
export function segBar(parts, { tall = false, label = "" } = {}) {
  const total = parts.reduce((a, p) => a + (p.value || 0), 0);
  const bar = h("span", {
    class: ["seg", tall ? "seg-tall" : null], role: "img",
    "aria-label": `${label}${label ? ": " : ""}${parts.map((p) => `${p.label} ${p.value}`).join(", ")}`,
  });
  if (!total) { bar.classList.add("is-empty"); return bar; }
  for (const p of parts) {
    if (!p.value) continue;
    const share = p.value / total;
    const seg = h("span", { class: "seg-part", style: { flexGrow: String(p.value), background: p.color }, title: `${p.label}: ${p.text ?? p.value}` });
    if (tall && share >= 0.16) seg.append(h("span", { class: "seg-txt", style: { color: p.ink || "#ffffff" } }, (share < 0.32 && p.short) || (p.text ?? String(p.value))));
    bar.append(seg);
  }
  return bar;
}

/** Yatay çubuk satırları (HTML). rows: [{label: Node|metin, value, text, color?, me?}], max; ref: {value, label} (kesikli referans çizgisi). */
export function hBars(rows, { max, ref = null, labelW = 92, inline = false } = {}) {
  const m = max ?? Math.max(1, ...rows.map((r) => r.value), ref?.value ?? 0);
  // inline: sayı çubuğun hemen ucunda (sağ kenarda kopuk durmaz); ref çizgisiyle birlikte kullanılmaz
  const list = h("div", { class: ["hbars", inline && !ref ? "is-inline" : null], style: { "--lw": `${labelW}px` } });
  for (const r of rows) {
    const frac = Math.max(0, Math.min(1, r.value / m));
    const fill = h("span", { class: "hbar-fill", style: { width: inline && !ref ? `calc((100% - 40px) * ${frac})` : `${frac * 100}%`, background: r.color || null } });
    const val = h("span", { class: "hbar-val" }, r.text ?? String(r.value));
    list.append(inline && !ref
      ? h("div", { class: ["hbar", r.me ? "is-me" : null], title: r.title || null },
        h("span", { class: "hbar-label" }, r.label), h("span", { class: "hbar-track" }, fill, val))
      : h("div", { class: ["hbar", r.me ? "is-me" : null], title: r.title || null },
        h("span", { class: "hbar-label" }, r.label), h("span", { class: "hbar-track" }, fill), val));
  }
  if (ref) {
    list.append(h("span", { class: "hbar-ref", style: { "--x": String(Math.max(0, Math.min(1, ref.value / m))) }, "aria-hidden": "true" },
      h("span", { class: "hbar-ref-label" }, ref.label)));
  }
  return list;
}

// ---------------------------------------------------------------------------------------------
// Çubukların gelişi (İstatistik): görünüme girince BİR KEZ 320 ms ölçeklenir (sıra gecikmesiyle en çok 400 ms). Çubuk her zaman
// dolu çizilir; hareket yalnız üstüne oynatılır (element.animate) — gözlemci, animasyon ya da hareket izni yoksa dolu kalır.
const GROW_ROWS = ".hbar, .dv-row, .mixrow, .cs-bias, .jd-part, .big, .cc";
const GROW_BARS = ".hbar-fill, .dv-bar, .big-bar > span, .mini-bar > i, .seg, .cc-bar";
const GROW_X = [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }];
const GROW_Y = [{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }];
const GROW_CLIP = [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }];   // yazılı bölünmüş çubuk: yazı ezilmesin
const grown = new Set();
let growObserver = null;

/** root: ekrana konacak görünüm; scope: aynı içeriğin anahtarı (segment + oyuncu) — yeniden çizimde tekrar oynamaz. */
export function growBars(root, scope) {
  growObserver?.disconnect();
  growObserver = null;
  if (reducedMotion() || typeof IntersectionObserver !== "function" || typeof requestAnimationFrame !== "function") return;
  const rows = [...root.querySelectorAll(GROW_ROWS)]
    .map((el, k) => ({ el, key: `${scope}|${el.closest("section")?.getAttribute("aria-label") || ""}|${k}` }))
    .filter((r) => !grown.has(r.key));
  const play = ({ el, key }, order) => {
    grown.add(key);
    for (const bar of el.querySelectorAll(GROW_BARS)) {
      bar.animate?.(bar.matches(".cc-bar") ? GROW_Y : bar.matches(".seg") ? GROW_CLIP : GROW_X,
        { duration: 320, delay: Math.min(80, order * 20), easing: "ease-out", fill: "backwards" });
    }
  };
  requestAnimationFrame(() => {      // ilk boyamadan önce: görünenler hemen, ötekiler görünüme girince
    if (!root.isConnected) return;
    const byEl = new Map(rows.map((r) => [r.el, r]));
    const io = new IntersectionObserver((entries) => {
      entries.filter((e) => e.isIntersecting).forEach((e, k) => { io.unobserve(e.target); play(byEl.get(e.target), k); });
    }, { rootMargin: "0px 0px 16px 0px" });
    growObserver = io;
    let order = 0;
    for (const r of rows) {
      const box = r.el.getBoundingClientRect();
      if (box.top < innerHeight && box.bottom > 0) play(r, order++);
      else io.observe(r.el);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// İpucu: tek bir HTML kutusu; değer önde (kalın), ad arkada. Tooltips enhance, never gate.
function tipBox() {
  return h("div", { class: "viz-tip", role: "status", "aria-live": "polite", hidden: true });
}
function fillTip(tip, title, rows) {
  while (tip.firstChild) tip.removeChild(tip.firstChild);
  tip.append(h("div", { class: "viz-tip-title" }, title));
  for (const r of rows) {
    tip.append(h("div", { class: ["viz-tip-row", r.emph ? "is-emph" : null] },
      r.color ? lineKey(r.color) : null, h("b", null, r.value), h("span", null, r.label)));
  }
  tip.hidden = false;
}
function placeTip(tip, wrap, xPx) {
  const w = wrap.clientWidth;
  const tw = tip.offsetWidth || 150;
  const left = Math.max(0, Math.min(w - tw, xPx - tw / 2));
  tip.style.left = `${left}px`;
}

/**
 * Çok serili çizgi grafiği. Vurgu modu: emph=false seriler ince gri, emph=true seri renkli ve kalın, ucunda doğrudan etiket.
 * opts: {xs: [etiket], series: [{key, label, color, values:[sayı], emph}], yMax, yMin=0, invert=false, yTicks,
 *        yFmt, tipTitle(k), tipRows(k) -> [{color,label,value,emph}], aria, height=190, draw=true}
 */
export function lineChart(opts) {
  const { xs, series, invert = false, height = 190, aria = "Çizgi grafik" } = opts;
  const W = 340, H = height, padL = 30, padR = 64, padT = 10, padB = 20;
  const n = xs.length;
  const yMin = opts.yMin ?? 0;
  const yMax = opts.yMax ?? Math.max(1, ...series.flatMap((s) => s.values.filter(Number.isFinite)));
  const ticks = opts.yTicks || niceTicks(yMax);
  const top = invert ? yMin : Math.max(yMax, ticks[ticks.length - 1]);
  const bottom = invert ? yMax : yMin;
  const x = (k) => padL + (n <= 1 ? (W - padL - padR) / 2 : (k * (W - padL - padR)) / (n - 1));
  const y = (v) => padT + ((invert ? v - top : top - v) / Math.max(1e-9, Math.abs(top - bottom))) * (H - padT - padB);
  const yFmt = opts.yFmt || fmtAxis;

  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "lc", role: "img", "aria-label": aria });
  // ızgara + tek eksen (sol)
  for (const t of ticks) {
    if (t < Math.min(top, bottom) || t > Math.max(top, bottom)) continue;
    svg.append(s("line", { x1: padL, x2: W - padR + 6, y1: y(t), y2: y(t), class: "lc-grid" }));
    svg.append(s("text", { x: padL - 6, y: y(t) + 3.5, class: "lc-tick", "text-anchor": "end" }, yFmt(t)));
  }
  xs.forEach((lab, k) => {
    const show = k === 0 || k === n - 1 || (n > 8 ? (Number(lab) % 5 === 0) : true);
    if (show) svg.append(s("text", { x: x(k), y: H - 5, class: "lc-tick", "text-anchor": "middle" }, String(lab)));
  });
  const pathOf = (vals) => {
    let d = "";
    vals.forEach((v, k) => { if (Number.isFinite(v)) d += `${d ? "L" : "M"}${x(k).toFixed(1)} ${y(v).toFixed(1)}`; });
    return d;
  };
  const dims = series.filter((sr) => !sr.emph);
  const emph = series.filter((sr) => sr.emph);
  for (const sr of dims) svg.append(s("path", { d: pathOf(sr.values), class: "lc-line lc-dim" }));
  for (const sr of emph) {
    svg.append(s("path", { d: pathOf(sr.values), class: ["lc-line", "lc-emph", opts.draw === false || reducedMotion() ? null : "lc-draw"], pathLength: 1, style: { stroke: sr.color } }));
  }
  // uç işaretçileri ve doğrudan etiketler (vurgulananlar); endDim: vurgulanmayan ama ucu adıyla etiketlenen seri (soluk yazı)
  const labelYs = [];
  const endLabel = (sr, cls) => {
    const last = sr.values.length - 1;
    if (last < 0 || !Number.isFinite(sr.values[last])) return;
    const cx = x(last), cy = y(sr.values[last]);
    const clampY = (v) => Math.max(padT + 8, Math.min(H - padB - 2, v));
    let ty = clampY(cy + 4);
    if (cls) {
      // vurgulu etiketle çakışırsa bir satır yukarı ya da aşağı kayar; yer yoksa yazılmaz
      const free = (v) => !labelYs.some((u) => Math.abs(u - v) < 13);
      const alt = [ty, clampY(ty - 13), clampY(ty + 13)].find(free);
      if (alt === undefined) return;
      ty = alt;
    }
    if (!cls) svg.append(s("circle", { cx, cy, r: 4.5, class: "lc-dot", style: { fill: sr.color } }));
    labelYs.push(ty);
    svg.append(s("text", { x: cx + 8, y: ty, class: ["lc-end", cls] }, sr.endLabel ?? `${sr.label} ${yFmt(sr.values[last])}`));
  };
  for (const sr of emph) endLabel(sr, null);
  for (const sr of dims) if (sr.endDim) endLabel(sr, "lc-end-dim");

  // ipucu: dikey kıl çizgi en yakın haftaya oturur; işaretçiler; tek kutuda bütün seriler
  const hair = s("line", { x1: 0, x2: 0, y1: padT, y2: H - padB, class: "lc-hair", visibility: "hidden" });
  const marks = s("g", { class: "lc-marks" });
  svg.append(hair, marks);
  const hit = s("rect", { x: padL - 10, y: 0, width: W - padL - padR + 20, height: H, class: "lc-hit" });
  svg.append(hit);
  const tip = tipBox();
  const wrap = h("div", { class: "lc-wrap", tabindex: "0", "aria-label": `${aria}. Ok tuşlarıyla haftalar arasında gez.` }, svg, tip);
  let cur = -1;
  const show = (k) => {
    if (k < 0 || k >= n) return;
    cur = k;
    hair.setAttribute("x1", x(k)); hair.setAttribute("x2", x(k)); hair.setAttribute("visibility", "visible");
    while (marks.firstChild) marks.removeChild(marks.firstChild);
    for (const sr of series) {
      const v = sr.values[k];
      if (!Number.isFinite(v)) continue;
      marks.append(s("circle", { cx: x(k), cy: y(v), r: sr.emph ? 4.5 : 3, class: ["lc-dot", sr.emph ? null : "lc-dot-dim"], style: sr.emph ? { fill: sr.color } : null }));
    }
    fillTip(tip, opts.tipTitle ? opts.tipTitle(k) : String(xs[k]), opts.tipRows ? opts.tipRows(k) : []);
    const scale = svg.getBoundingClientRect().width / W || 1;
    placeTip(tip, wrap, x(k) * scale);
  };
  const hide = () => { cur = -1; hair.setAttribute("visibility", "hidden"); while (marks.firstChild) marks.removeChild(marks.firstChild); tip.hidden = true; };
  const nearest = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / (r.width || 1)) * W;
    let best = 0, bd = Infinity;
    for (let k = 0; k < n; k++) { const d = Math.abs(x(k) - px); if (d < bd) { bd = d; best = k; } }
    return best;
  };
  hit.addEventListener("pointermove", (e) => show(nearest(e.clientX)));
  hit.addEventListener("pointerdown", (e) => show(nearest(e.clientX)));
  hit.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") { show(Math.min(n - 1, cur < 0 ? n - 1 : cur + 1)); e.preventDefault(); }
    else if (e.key === "ArrowLeft") { show(Math.max(0, cur < 0 ? n - 1 : cur - 1)); e.preventDefault(); }
    else if (e.key === "Escape") hide();
  });
  wrap.addEventListener("focus", () => { if (cur < 0) show(n - 1); });
  wrap.addEventListener("blur", hide);
  return wrap;
}

/**
 * Sütun grafiği (tek seri, tek renk). values: [sayı|null], labels: [x etiketi], tip(k) -> {title, rows}.
 * Sütun ≤ 24px, veri ucu 4px yuvarlak, taban kare; ref: {value, label} kesikli referans çizgisi.
 */
export function columnChart({ labels, values, tip, ref = null, height = 130, aria = "Sütun grafik", yFmt = fmtAxis, labelEvery = 0, hi = -1, partial = [] }) {
  const W = 340, H = height, padL = 26, padR = 8, padT = 12, padB = 18;
  const n = values.length;
  const max = Math.max(1, ...values.filter(Number.isFinite), ref?.value ?? 0);
  const ticks = niceTicks(max, 3);
  const top = ticks[ticks.length - 1];
  const y = (v) => padT + ((top - v) / top) * (H - padT - padB);
  const slot = (W - padL - padR) / Math.max(1, n);
  const bw = Math.min(24, Math.max(3, slot * 0.6));   // sütun yuvanın ~%60'ı: ince, sakin
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "cc", role: "img", "aria-label": aria });
  for (const t of ticks) {
    svg.append(s("line", { x1: padL, x2: W - padR, y1: y(t), y2: y(t), class: t === 0 ? "lc-base" : "lc-grid" }));
    svg.append(s("text", { x: padL - 5, y: y(t) + 3.5, class: "lc-tick", "text-anchor": "end" }, yFmt(t)));
  }
  const tipEl = tipBox();
  const wrap = h("div", { class: "lc-wrap cc-wrap" }, svg, tipEl);
  const bars = [];
  values.forEach((v, k) => {
    const cx = padL + slot * k + slot / 2;
    const every = labelEvery || (n > 12 ? 5 : 1);
    if (k === 0 || k === n - 1 || (Number(labels[k]) % every === 0) || every === 1) {
      svg.append(s("text", { x: cx, y: H - 5, class: "lc-tick", "text-anchor": "middle" }, String(labels[k])));
    }
    if (!Number.isFinite(v) || v <= 0) {
      svg.append(s("rect", { x: cx - bw / 2, y: y(0) - 1, width: bw, height: 1, class: "cc-zero" }));
      bars.push(null);
      return;
    }
    const x0 = cx - bw / 2, y0 = y(v), base = y(0), r = Math.min(4, bw / 2, base - y0);
    const d = `M${x0} ${base}V${y0 + r}Q${x0} ${y0} ${x0 + r} ${y0}H${x0 + bw - r}Q${x0 + bw} ${y0} ${x0 + bw} ${y0 + r}V${base}Z`;
    const bar = s("path", { d, class: ["cc-bar", k === hi ? "is-hi" : null, partial[k] ? "is-partial" : null] });
    svg.append(bar);
    bars.push(bar);
  });
  if (ref && Number.isFinite(ref.value)) {
    svg.append(s("line", { x1: padL, x2: W - padR, y1: y(ref.value), y2: y(ref.value), class: "lc-ref" }));
    svg.append(s("text", { x: W - padR, y: y(ref.value) - 4, class: "lc-ref-label", "text-anchor": "end" }, ref.label));
  }
  // dokunma alanı: her sütunun yuvası (işaretten büyük)
  values.forEach((v, k) => {
    const hit = s("rect", { x: padL + slot * k, y: 0, width: slot, height: H, class: "lc-hit", tabindex: "-1" });
    const on = () => {
      bars.forEach((b, j) => b?.classList.toggle("is-lift", j === k));
      const t = tip ? tip(k) : { title: String(labels[k]), rows: [{ value: String(v ?? "–"), label: "" }] };
      fillTip(tipEl, t.title, t.rows);
      const scale = svg.getBoundingClientRect().width / W || 1;
      placeTip(tipEl, wrap, (padL + slot * k + slot / 2) * scale);
    };
    hit.addEventListener("pointerenter", on);
    hit.addEventListener("pointerdown", on);
    svg.append(hit);
  });
  wrap.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { tipEl.hidden = true; bars.forEach((b) => b?.classList.remove("is-lift")); } });
  return wrap;
}

/** İnce çizgi (tek seri): form trendi gibi. values [sayı|null]. Uçta değer etiketi. */
export function sparkLine({ labels, values, color = "var(--viz-bar)", aria = "Trend", yFmt = fmt1, tip }) {
  return lineChart({
    xs: labels, aria, height: 120, yFmt,
    yMax: Math.max(0.1, ...values.filter(Number.isFinite)),
    yTicks: niceTicks(Math.max(0.1, ...values.filter(Number.isFinite)), 3),
    series: [{ key: "x", label: "", color, values, emph: true, endLabel: yFmt(values.filter(Number.isFinite).slice(-1)[0]) }],
    tipTitle: (k) => (tip ? tip(k).title : String(labels[k])),
    tipRows: (k) => (tip ? tip(k).rows : [{ value: yFmt(values[k]), label: "" }]),
  });
}
