// DOM yardımcıları. Dışarıdan gelen hiçbir değer HTML olarak yorumlanmaz:
// metinler textContent / createTextNode ile girer; HTML dizesi hiç basılmaz.

import { CLUBS, playerTeam, TEAM_COLORS, INPUT_MAX } from "../data.js";

/**
 * h("div", {class: "x", onclick: fn, "aria-label": "..."}, "metin", çocukEleman, [liste], null)
 * Metin çocuklar her zaman metin düğümü olur.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  append(el, children);
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";
export function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  setAttrs(el, attrs);
  append(el, children);
  return el;
}

function setAttrs(el, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.setAttribute("class", Array.isArray(v) ? v.filter(Boolean).join(" ") : v);
    else if (k === "style" && typeof v === "object") {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith("--")) el.style.setProperty(prop, val);
        else el.style[prop] = val;
      }
    }
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "value") el.value = v;
    else if (k === "checked" || k === "disabled" || k === "selected") el[k] = !!v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

// ---------- Oyuncu rozeti: tuttuğu takımın forması (yazının yanında; yazı düz zeminde kalır) ----------
export function teamColors(player) {
  return TEAM_COLORS[playerTeam(player)] || ["#888888", "#bbbbbb"];
}

/** Forma deseni: Galatasaray yarım yarım, diğerleri dikey çubuklu. Şekli CSS verir (.pbadge clip-path). */
export function playerBadge(player, size = "sm") {
  return kitBadge(playerTeam(player), size);
}

/** Takım koduyla forma rozeti (admin forma seçicisi). */
export function kitBadge(team, size = "sm") {
  const [c1, c2] = TEAM_COLORS[team] || ["#888888", "#bbbbbb"];
  const kit = team === "gs"
    ? `linear-gradient(90deg, ${c1} 0 50%, ${c2} 50% 100%)`
    : `repeating-linear-gradient(90deg, ${c1} 0 20%, ${c2} 20% 40%)`;
  return h("span", {
    class: ["pbadge", `pbadge-${size}`],
    "aria-hidden": "true",
    style: { "--kit": kit },
  });
}

export function playerTag(player, extraClass) {
  return h("span", { class: ["ptag", extraClass] }, playerBadge(player), h("span", { class: "ptag-name" }, player));
}

/** Uygulama işareti: klasik futbol topu (ortada beşgen, kenara uzanan dikişler). Renk tarzdan gelir. */
export function ballMark(size = 26) {
  const pts = [];
  for (let k = 0; k < 5; k++) {
    const a = (-90 + k * 72) * Math.PI / 180;
    pts.push([12 + 4.2 * Math.cos(a), 12 + 4.2 * Math.sin(a)]);
  }
  const seams = pts.map(([x, y]) => {
    const dx = x - 12, dy = y - 12, len = Math.hypot(dx, dy);
    return `M${x.toFixed(2)} ${y.toFixed(2)}L${(12 + (dx / len) * 10).toFixed(2)} ${(12 + (dy / len) * 10).toFixed(2)}`;
  }).join("");
  return s("svg", { viewBox: "0 0 24 24", width: size, height: size, class: "brand-mark", "aria-hidden": "true", focusable: "false" },
    s("circle", { cx: 12, cy: 12, r: 10.6, class: "ball-skin" }),
    s("path", { d: seams, class: "ball-seam" }),
    s("path", { d: `M${pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`, class: "ball-patch" }));
}

// ---------- Kulüp logosu ----------
export function crest(team, size = 44) {
  const club = CLUBS[team];
  const box = h("span", { class: "crest", style: { width: `${size}px`, height: `${size}px` } });
  const fallback = () => {
    clear(box);
    box.append(h("span", {
      class: "crest-ph",
      style: { background: club ? `linear-gradient(135deg, ${club.c1}, ${club.c2})` : "#777" },
    }, club ? club.code : "?"));
  };
  if (club?.logo) {
    const img = h("img", { alt: "", width: size, height: size, loading: "lazy", decoding: "async", src: club.logo });
    img.addEventListener("error", fallback, { once: true });
    box.append(img);
  } else {
    fallback();
  }
  return box;
}

// ---------- Skor ----------
export const fmtScore = (e) =>
  e ? `${e.home ?? "·"}-${e.away ?? "·"}` : "–";

/** Skorbord gibi salt okunur skor. */
export function board(entry, cls) {
  const cell = (v) => h("span", { class: ["board-cell", v === null || v === undefined ? "is-empty" : null] },
    v === null || v === undefined ? "–" : String(v));
  return h("span", { class: ["board", cls] }, cell(entry?.home), h("span", { class: "board-colon" }, ":"), cell(entry?.away));
}

const KIND_LABEL = { exact: "+3", outcome: "+1", wrong: "0", none: "yok" };
const KIND_TITLE = { exact: "Tam skor", outcome: "Doğru taraf", wrong: "Tutmadı", none: "Tahmin yok" };
/** Renge ek şekil (renk körlüğü): tam skor ★, doğru taraf ✓, tutmadı ✕. */
const KIND_SHAPE = { exact: ["star", "ico-fill"], outcome: ["check", null], wrong: ["close", null] };

/** Sonuç şekli: ★ tam skor, ✓ doğru taraf, ✕ tutmadı (anlamı rozetin aria-label'ı taşır). */
export function kindShape(kind, size = 11) {
  const sh = KIND_SHAPE[kind];
  return sh ? h("span", { class: "pts-shape", "aria-hidden": "true" }, icon(sh[0], size, sh[1])) : null;
}

/**
 * Puan rozeti. Anlamı işaretli sayı ve şekil taşır (★ +3 / ✓ +1 / ✕ 0; renk tek başına anlam taşımaz). Tutmadı (0) nötr, soluk.
 * opts.points / opts.mult (4. tur): çarpanlı puan "+6 ×2" (derbi ya da joker; en çok ×2). Çarpan 1 ya da tutmadıysa yalnız puan.
 * opts.pop: yalnız yeni gelen sonuçta "pop" hareketi.
 */
export function pointBadge(kind, opts = {}) {
  if (!kind) return null;
  const mult = Number.isInteger(opts.mult) && opts.mult > 1 && kind !== "wrong" && kind !== "none" ? opts.mult : 1;
  const pts = Number.isInteger(opts.points) ? opts.points : null;
  const label = kind === "none" ? KIND_LABEL.none : pts !== null ? (pts > 0 ? `+${pts}` : "0") : KIND_LABEL[kind];
  const aria = `${KIND_TITLE[kind]}${kind === "none" ? "" : `, ${label} puan`}${mult > 1 ? `, çarpan ${mult}` : ""}`;
  return h("span", {
    class: ["pts", `pts-${kind}`, opts.pop ? "pop" : null, opts.small ? "pts-sm" : null, mult > 1 ? "pts-mult" : null],
    title: `${KIND_TITLE[kind]}${mult > 1 ? ` · ×${mult}` : ""}`,
    "aria-label": aria,
  }, kindShape(kind, opts.small ? 11 : 12),
  // tutmayan: yalnız ✕ şekli (yanında "0" çarpan gibi okunuyordu); puan ekran okuyucuda
  kind === "wrong" ? null : h("span", { "aria-hidden": "true" }, label),
  mult > 1 ? h("span", { class: "pts-x", "aria-hidden": "true" }, `×${mult}`) : null);
}

/**
 * Skor girişi, yatay: − · rakam · +. Doğrudan da yazılabilir (0–20, yalnız rakam).
 * Boşken + 0'dan başlar; 0'da − boşaltır.
 */
export function scoreControl({ value, label, onChange, disabled }) {
  let current = value ?? null;
  const input = h("input", {
    class: "sc-num", type: "text", inputmode: "numeric", pattern: "[0-9]*", maxlength: "2",
    autocomplete: "off", enterkeyhint: "next", "aria-label": label, placeholder: "–",
    value: current === null ? "" : String(current), disabled,
  });
  let plus, minus;
  const syncButtons = () => {
    if (disabled) return;
    plus.disabled = current !== null && current >= INPUT_MAX;
    minus.disabled = current === null;
  };
  const set = (v, fromInput) => {
    if (v === current && !fromInput) return;
    current = v;
    if (!fromInput) input.value = v === null ? "" : String(v);
    syncButtons();
    onChange(v);
  };
  input.addEventListener("input", () => {
    const digits = input.value.replace(/[^0-9]/g, "").slice(0, 2);
    let v = digits === "" ? null : Math.min(INPUT_MAX, Number(digits));
    const shown = v === null ? "" : String(v);
    if (input.value !== shown) input.value = shown;
    set(v, true);
  });
  input.addEventListener("focus", () => input.select());
  plus = h("button", {
    type: "button", class: "sc-btn sc-plus", "aria-label": `${label}: artır`, disabled,
    onclick: () => set(current === null ? 0 : Math.max(current, Math.min(INPUT_MAX, current + 1))),
  }, "+");
  minus = h("button", {
    type: "button", class: "sc-btn sc-minus", "aria-label": `${label}: azalt`, disabled,
    onclick: () => set(current === null || current === 0 ? null : current - 1),
  }, "−");
  syncButtons();
  return h("span", { class: "sc" }, minus, input, plus);
}

// ---------- Modal (pencere) ve bildirim ----------
// Pencere davranışı (5. tur): tek seviye (yeni pencere açılınca eskisi kapanır, üst üste yok); geri tuşu (history),
// Esc, X ve arka plana dokunma kapatır; odak pencereye taşınır, Tab pencerede döner, kapanınca açan düğmeye döner.
// Geçmiş: pencere açılınca tek kayıt eklenir (zincirleme pencerede aynı kayıt kullanılır), düğmeyle kapanınca kayıt geri
// alınır. Pencere açıkken sayfa yenilenirse açılışta kayıt temizlenir (settleHistory).
let modalOpen = null;          // açık pencerenin kapatma işlevi
let openerFocus = null;        // zincirin ilk penceresini açan öğe (odak buraya döner)
let restorePending = false;    // bir pencere az önce kapandı, odak dönüşü sırada (hemen açılan pencere zinciri sürdürür)
let pendingBack = 0;           // düğmeyle kapanınca geçmiş kaydını geri alma (yeni pencere hemen açılırsa iptal)
let ignorePopUntil = 0;        // kendi history.back() çağrımızın popstate'i (bu ana kadar gelirse yok sayılır)
const HIST_KEY = "akdModal";
const BEHIND = ["top", "main", "foot", "savebar"];
const setBehindInert = (on) => {
  for (const id of BEHIND) {
    const el = document.getElementById(id);
    if (el) el.inert = on;
  }
};
const hasEntry = () => { try { return !!history.state?.[HIST_KEY]; } catch { return false; } };

function dropEntrySoon() {
  clearTimeout(pendingBack);
  pendingBack = setTimeout(() => {
    pendingBack = 0;
    if (!modalOpen && hasEntry()) { ignorePopUntil = Date.now() + 1000; history.back(); }
  }, 0);
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    if (ignorePopUntil && Date.now() < ignorePopUntil) { ignorePopUntil = 0; return; }
    ignorePopUntil = 0;
    if (modalOpen) modalOpen(null, { fromPop: true });
  });
}

/** Açılışta: yenilenmiş sayfada pencere kaydı kaldıysa geri al (boş geçmiş kaydı kalmasın). */
export function settleHistory() {
  if (hasEntry()) { ignorePopUntil = Date.now() + 1000; history.back(); }
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Pencere. buttons: [{label, value, kind}] — Promise, seçilen value ile çözülür (Esc / geri / X = null).
 * dismissable=false: yalnız düğmeyle kapanır (geri tuşu pencereyi kapatmaz, kayıt yeniden eklenir).
 */
export function modal({ title, body, buttons, dismissable = true, wide = false }) {
  return new Promise((resolve) => {
    const chained = !!modalOpen;
    if (modalOpen) modalOpen(null, { replaced: true });
    if (pendingBack) { clearTimeout(pendingBack); pendingBack = 0; }   // zincir: aynı geçmiş kaydı
    if (!chained && !restorePending) openerFocus = document.activeElement;
    let closed = false;
    const close = (v, { fromPop = false, replaced = false } = {}) => {
      if (closed) return;
      if (fromPop && !dismissable) {   // geri tuşu zorunlu pencereyi kapatmaz
        try { history.pushState({ [HIST_KEY]: 1 }, ""); } catch { /* yok say */ }
        return;
      }
      closed = true;
      backdrop.remove();
      document.removeEventListener("keydown", onKey, true);
      modalOpen = null;
      if (!replaced) {
        document.body.classList.remove("has-modal");
        setBehindInert(false);
        if (!fromPop) dropEntrySoon();
        // odak açan öğeye (yeniden çizimle söküldüyse ana bölgeye) — yeni pencere hemen açılırsa o alır
        restorePending = true;
        queueMicrotask(() => {
          restorePending = false;
          if (modalOpen) return;
          const back = openerFocus;
          openerFocus = null;
          const target = back && back.isConnected && typeof back.focus === "function" ? back : document.getElementById("main");
          target?.focus?.({ preventScroll: true });
        });
      }
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        if (dismissable) { e.preventDefault(); close(null); }
        return;
      }
      if (e.key !== "Tab") return;
      // odak pencerede döner
      const items = [...dialog.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!items.length) { e.preventDefault(); dialog.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    const btns = (buttons || []).map((b) =>
      h("button", { type: "button", class: ["btn", b.kind ? `btn-${b.kind}` : null], onclick: () => close(b.value) }, b.label));
    const x = dismissable
      ? h("button", { type: "button", class: "modal-x", "aria-label": "Kapat", onclick: () => close(null) }, icon("close", 20))
      : null;
    const titleId = `modal-t-${Date.now().toString(36)}`;
    const dialog = h("div", {
      class: ["modal", wide ? "modal-wide" : null], role: "dialog", "aria-modal": "true", tabindex: "-1",
      "aria-labelledby": title ? titleId : null, "aria-label": title ? null : "Pencere",
    },
    title || x ? h("div", { class: "modal-head" }, title ? h("h2", { class: "modal-title", id: titleId }, title) : h("span"), x) : null,
    body ? h("div", { class: "modal-body" }, body) : null,
    btns.length ? h("div", { class: "modal-actions" }, btns) : null);
    const backdrop = h("div", { class: ["modal-backdrop", chained ? "is-chained" : null] }, dialog);
    if (dismissable) backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(null); });
    document.addEventListener("keydown", onKey, true);
    document.body.classList.add("has-modal");
    setBehindInert(true);
    document.body.append(backdrop);
    modalOpen = close;
    try {
      if (hasEntry()) history.replaceState({ [HIST_KEY]: 1 }, "");
      else history.pushState({ [HIST_KEY]: 1 }, "");
    } catch { /* yok say */ }
    // odak: pencerenin kendisi (başlık okunur); ilk Tab ilk düğmeye gider. Tehlikeli düğmeye kendiliğinden odak yok.
    dialog.focus({ preventScroll: true });
    // modal içeriği kendi kapatma işini çağırabilsin
    dialog.closeModal = close;
  });
}

export function closeModal() {
  if (modalOpen) modalOpen(null);
}

let toastTimer = 0;
export function toast(message, kind = "info") {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" });
    document.body.append(el);
  }
  el.textContent = message;
  el.className = `toast toast-${kind} show`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), kind === "error" ? 4500 : 2200);
}

// ---------- Maç saati, durum, sonuç kaynağı ----------
const KICK_FMT = (() => {
  try {
    return new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  } catch { return null; }
})();
const DAY_FMT = (() => {
  try { return new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", day: "numeric", month: "short" }); } catch { return null; }
})();

const DOM_FMT = (() => {
  try { return new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", day: "numeric" }); } catch { return null; }
})();

/**
 * "Cmt 19:00" (İstanbul). 6 günden uzaksa "20 Oca Çar 20:00". Saat kesin değilse yalnız gün: "17 Oca Paz".
 * withDate: yakın tarihte de ayın günü ("Pzt 21 20:00"; maç kartı — Cuma ile sonraki Pazartesi karışmasın).
 */
export function fmtKickoff(iso, now = Date.now(), { tentative = false, withDate = false } = {}) {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t) || !KICK_FMT) return "";
  const d = new Date(t);
  const parts = KICK_FMT.formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  if (tentative) return DAY_FMT ? `${DAY_FMT.format(d)} ${get("weekday")}` : get("weekday");
  const hm = `${get("hour")}:${get("minute")}`;
  if (Math.abs(t - now) > 6 * 86400000 && DAY_FMT) return `${DAY_FMT.format(d)} ${get("weekday")} ${hm}`;
  return withDate && DOM_FMT ? `${get("weekday")} ${DOM_FMT.format(d)} ${hm}` : `${get("weekday")} ${hm}`;
}

// Ertelenen/iptal durumları SQL'deki pick_round ve bildirimdeki OFF_STATUSES ile aynı adlar.
const STATUS = {
  FT: "Bitti", AET: "Bitti", PEN: "Bitti",
  PST: "Ertelendi", CANC: "İptal", ABD: "Yarıda kaldı",
  "Match Postponed": "Ertelendi", "Match Cancelled": "İptal", "Match Abandoned": "Yarıda kaldı",
  "1H": "Oynanıyor", HT: "Devre arası", "2H": "Oynanıyor", ET: "Uzatma", LIVE: "Oynanıyor",
};
/** TheSportsDB durumunu kısa Türkçe etikete çevirir; NS ve bilinmeyenler için null. */
export function statusLabel(status) {
  return STATUS[status] || null;
}

const SOURCE = { api: "Otomatik", admin: "Elle", legacy: "Eski site" };
export function sourceTag(source) {
  if (!SOURCE[source]) return null;
  return h("span", { class: ["tag", `tag-src-${source}`], title: "Sonucun kaynağı" }, SOURCE[source]);
}

/** Küçük çizgi ikonlar (SVG, 24×24). */
const ICONS = {
  share: "M12 3v12M7.5 7.5 12 3l4.5 4.5M5 11v9h14v-9",
  plus: "M4 4h16v16H4zM12 8v8M8 12h8",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  phone: "M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2",
  key: "M14 10a4 4 0 1 0-3 3.87V16h2v2h2v2h3v-3l-4-4.13A4 4 0 0 0 14 10z",
  palette: "M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.5S13 18 13 17a2 2 0 0 1 2-2h2a4 4 0 0 0 4-4c0-4.4-4-8-9-8zM7.5 11.5h.01M10 7.5h.01M15 7.5h.01",
  out: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12.5l4.5 4.5L19 7",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z",
  unlock: "M7 11V8a5 5 0 0 1 9.6-2M5 11h14v9H5z",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  star: "M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z",
  derby: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z",
  crown: "M4 17h16l-1.4-9-4.1 3.6L12 6l-2.5 5.6L5.4 8zM5 20h14",
  react: "M12 21a9 9 0 1 1 9-9M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01M19 15v6M16 18h6",
  rules: "M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7",
  cup: "M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4",
  season: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h3M8 17h6",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  download: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14",
};
export function icon(name, size = 20, cls = null) {
  return s("svg", { viewBox: "0 0 24 24", width: size, height: size, class: ["ico", cls], "aria-hidden": "true", focusable: "false" },
    s("path", { d: ICONS[name] || "", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round" }));
}

/** Taç (haftanın birincisi). Dolgulu küçük işaret; anlamı title/aria ile de verilir. */
export function crownMark(title = "Haftanın birincisi", size = 16) {
  return h("span", { class: "crown", title, role: "img", "aria-label": title },
    s("svg", { viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true", focusable: "false" },
      s("path", { d: "M3.5 17.5h17l-1.6-10.2-4.4 3.9L12 5.2 9.5 11.2 5.1 7.3z", class: "crown-fill" }),
      s("path", { d: "M5 20.5h14", class: "crown-base" })));
}

/** Kupa (devre şampiyonu / Kış Kupası). Dolgulu küçük işaret; anlamı title/aria ile de verilir. */
export function cupMark(title = "Kupa", size = 16) {
  return h("span", { class: "cupmark", title, role: "img", "aria-label": title },
    s("svg", { viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true", focusable: "false" },
      s("path", { d: "M7.5 3.5h9v5.5a4.5 4.5 0 0 1-9 0z", class: "cup-fill" }),
      s("path", { d: "M7.5 5.5H5a2.8 2.8 0 0 0 2.8 3.6M16.5 5.5H19a2.8 2.8 0 0 1-2.8 3.6M12 13.6v3.4M8.5 20.5h7M10 17h4", class: "cup-line" })));
}

/** Ad yanında tek onur ikonu (stats-season.nameIcons çıktısı): taç ya da kupa; yoksa null. */
export function honorMark(mark, size = 16) {
  if (!mark) return null;
  return mark.kind === "crown" ? crownMark(mark.title, size) : cupMark(mark.title, size);
}
