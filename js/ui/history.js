// Geçmiş tahminler (9. tur, SPEC9 B; Mehmet 13 Ara: "önceki maç tahminlerini daha rahat gözlemleyelim").
//   Puan > Haftalar:  üstte SEZON ISI TABLOSU (satır = hafta, en yeni üstte; sütun = 7 oyuncu; hücrede haftalık puan, tek renk
//                     sıralı skala — renk tek başına anlam taşımaz, sayı her hücrede yazılı; haftanın birincisi kalın + ★ + alt çizgi;
//                     oynamayan "—", zeminsiz; sağda o hafta oynayanların ortalaması). Satıra dokununca o haftanın matrisi açılır.
//                     Altında HAFTA MATRİSİ (‹ hafta ›): satır = maç ("GS–FB" + gerçek skor), sütun = oyuncu; hücrede tahmin ve
//                     şekil (★ tam · ✓ taraf · ✕ tutmadı · — tahmin yok = 0, soluk), joker hücresi altın çerçeve + ×2 (derbiye joker konmaz), derbi
//                     satırı işaretli; en altta hafta toplamı ve sıra; tek satır özet.
//   Maç kartı:        kapanmış haftanın kartında skorun altında 7 küçük çip (forma + ad + tahmin + şekil), kendi çipin önde.
// v8 düzeltme (inceleme): ölçek ve "satıra dokun" ipucu ısı tablosunun başında; süren hafta soluk, ★ ve ortalama yok ("sürüyor");
//   seçili haftanın satırı vurgulu (matris başlığıyla aynı hafta); kısa ad büyük/kalın, kendi sütunun boyunca ince çerçeve;
//   matriste anahtar tablonun üstünde, şekiller büyük.
// Gizlilik (SPEC6): bütün veri stats-history.js'ten; kapanmamış hafta oradan hiç dönmez (weekMatrix/matchPicks null). Puan burada
// hesaplanmaz. 375 px'te yatay kaydırma yok (8–9 sütun sığar). Dış metin textContent ile (h / s).

import { isPlayer } from "../data.js";
import { seasonHeat, weekMatrix, matchPicks, closedWeeks } from "../stats.js";
import { h, playerBadge, icon } from "./dom.js";
import { fmt1, seqStep } from "./viz.js";
import { closeRule, beforeText } from "../lock.js";

/** Kapanmış hafta yokken tek satır (13. iş: kapanış ayarına göre). */
function emptyHistoryText(model) {
  const { mode, beforeMin } = closeRule(model);
  if (mode === "mac") return "Haftanın bütün maçları kapanınca herkesin tahmini burada görünür.";
  const b = beforeText(beforeMin);
  return b ? `Tahminler haftanın ilk maçından ${b} önce kapanınca herkesinki burada görünür.`
    : "Tahminler haftanın ilk maçı başlayınca kapanır; herkesinki burada görünür.";
}

/** Başlıklarda oyuncunun kısa adı (İstatistik'teki kafa kafaya tablosuyla aynı: ilk 3 harf). */
export const shortP = (p) => p.slice(0, 3);

/**
 * Isı hücresinin sıralı skala basamağı (1..6; themes.css --heat-1..6, tek tonlu altın rampa, Gece yüzeyinde doğrulandı). min = max ise orta
 * basamak (tek değer "yüksek" gibi okunmasın). Değer yoksa 0.
 */
export function heatStep(points, min, max) {
  if (!Number.isFinite(points) || !Number.isFinite(min) || !Number.isFinite(max)) return 0;
  if (max <= min) return 3;
  return seqStep((points - min) / (max - min));
}

/** Hücre şeklinin anlamı (ekran okuyucu ve ipucu). */
const KIND_WORD = { exact: "tam skor", outcome: "doğru taraf", wrong: "tutmadı", none: "tahmin yok" };

/** Hücre metni ekran okuyucu için: "Batuhan: 2-1, tam skor, 6 puan, joker ×2". */
export function cellLabel(cell, name = cell.player) {
  const parts = [`${name}: ${cell.pred ? cell.text : "tahmin yok"}`];
  if (cell.kind && cell.kind !== "none") parts.push(KIND_WORD[cell.kind]);
  if (cell.points !== null && cell.points !== undefined) parts.push(`${cell.points} puan`);
  if (cell.joker) parts.push(`joker ×${cell.mult}`);
  else if (cell.mult > 1) parts.push(`derbi ×${cell.mult}`);
  if (cell.byAdmin) parts.push("admin girdi");
  return parts.join(", ");
}

/** Haftanın tek satırlık özeti: "Birinci: Samet 8 · en çok tutturulan maç: GS–FB (5/7) · kimsenin bilemediği: BJK–TS". */
export function summaryText(sum, name = (p) => p) {
  const parts = [];
  if (sum.winners.length) parts.push(`Birinci: ${sum.winners.map(name).join(", ")} ${sum.winnerPoints}`);
  if (sum.mostKnown) parts.push(`en çok tutturulan maç: ${sum.mostKnown.label} (${sum.mostKnown.known}/${sum.mostKnown.predictors})`);
  if (sum.nobodyKnew.length) parts.push(`kimsenin bilemediği: ${sum.nobodyKnew.map((x) => x.label).join(", ")}`);
  return parts.join(" · ");
}

/** Oyuncu başlıkları (ısı tablosu ve matris ortak): forma + kısa ad; kendi sütunun altı çizili, seçili oyuncu çerçeveli. */
function headCells(app, players, focus) {
  return players.map((p) => h("span", {
    class: ["hx-h", p === app.state.me ? "is-me" : null, p === focus ? "is-focus" : null], title: p, role: "columnheader",
  }, playerBadge(p), h("span", { class: "hx-hn" }, shortP(p)), h("span", { class: "visually-hidden" }, p)));
}

// ---------- Sezon ısı tablosu ----------
function heatSection(app, heat, cur, focus) {
  const players = heat.players;
  const rows = heat.weeks.map((w) => {
    const on = w.week === cur;
    // süren hafta (motor: final false): soluk, ★ ve ortalama yok — biten haftalarla karşılaştırılabilir görünmesin
    const running = !w.final;
    const btn = h("button", {
      type: "button", role: "row", class: ["hx-row", on ? "is-on" : null, running ? "is-running" : null], "aria-pressed": on ? "true" : "false",
      "aria-label": `${w.week}. hafta${running ? `, sürüyor (${w.resolved}/9 maç)` : ""}: ${w.cells.map((c) => `${c.player} ${c.joined ? c.points : "oynamadı"}`).join(", ")}`
        + `${running ? "" : `; birinci ${w.winners.join(", ") || "yok"}; ortalama ${fmt1(w.avg)}`}. Matrisi aç.`,
      onclick: () => openWeek(app, w.week),
    },
    h("span", { class: "hx-wk", role: "rowheader" }, String(w.week)),
    w.cells.map((c) => {
      const mine = [c.player === app.state.me ? "is-me" : null, c.player === focus ? "is-focus" : null];
      if (!c.joined) return h("span", { class: ["hx-c", "is-none", ...mine], role: "cell" }, "—");
      const k = heatStep(c.points, heat.min, heat.max);
      const win = c.winner && !running;
      return h("span", {
        class: ["hx-c", win ? "is-win" : null, ...mine], role: "cell",
        style: k ? { background: `var(--heat-${k})`, color: `var(--heat-ink-${k})` } : null,
      }, String(c.points), win ? h("i", { class: "hx-star", "aria-hidden": "true" }, "★") : null);
    }),
    h("span", { class: ["hx-avg", running ? "is-running" : null], role: "cell" }, running ? "sürüyor" : fmt1(w.avg)));
    return btn;
  });
  return h("section", { class: "panel hx", "aria-label": "Sezon ısı tablosu" },
    h("div", { class: "viz-head" }, h("h2", { class: "panel-title" }, "Sezon", h("span", { class: "panel-sub" }, " · haftalık puan")),
      h("span", { class: "heat-legend", "aria-hidden": "true" }, String(heat.min ?? 0),
        h("span", { class: "heat-ramp" }, [1, 2, 3, 4, 5, 6].map((k) => h("i", { style: { background: `var(--heat-${k})` } }))),
        String(heat.max ?? 0))),
    h("p", { class: "viz-note hx-hint" }, "Satıra dokun: maçlar aşağıda · ★ birinci · ort: oynayanlar"),
    h("div", { class: "hx-grid", role: "table", "aria-label": "Hafta hafta puanlar" },
      h("div", { class: "hx-row hx-head", role: "row" },
        h("span", { class: "hx-wk", role: "columnheader" }, "Hf"),
        headCells(app, players, focus),
        h("span", { class: "hx-avg", role: "columnheader", title: "O hafta oynayanların ortalaması" }, "ort")),
      rows));
}

/** Isı satırına dokununca: o hafta seçilir, matris görünür yere kayar. */
function openWeek(app, week) {
  app.state.histWeek = week;
  app.render();
  requestAnimationFrame(() => {
    const el = document.querySelector(".wm");
    if (!el) return;
    const top = el.getBoundingClientRect().top + scrollY - (document.getElementById("top")?.offsetHeight || 0) + 40;
    scrollTo({ top: Math.max(0, top - 8), behavior: "instant" });
  });
}

/** Tahmini admin girdiyse küçük "A" (matris hücresi; anlamı ipucunda, lejantta ve aria-label'da). Çipte yalnız aria-label: yanındaki listede "admin" etiketi var. */
const adminDot = (c) => (c.byAdmin ? h("i", { class: "by-admin-dot", title: "Admin girdi", "aria-hidden": "true" }, "A") : null);

// ---------- Hafta matrisi ----------
function cellEl(app, c, focus) {
  return h("span", {
    class: ["wm-c", c.kind ? `k-${c.kind}` : null, c.joker ? "is-joker" : null, c.player === app.state.me ? "is-me" : null,
      c.player === focus ? "is-focus" : null],
    role: "cell", "aria-label": cellLabel(c, c.player === app.state.me ? "Sen" : c.player),
  },
  adminDot(c),
  h("span", { class: "wm-p", "aria-hidden": "true" }, c.text),
  h("span", { class: "wm-m", "aria-hidden": "true" },
    c.mark ? h("b", { class: "wm-mark" }, c.mark) : null,
    c.joker ? h("span", { class: "wm-x" }, `×${c.mult}`) : null));
}

function matrixSection(app, m, focus) {
  const { state } = app;
  const nav = (to, dir) => h("button", {
    type: "button", class: "wm-nav", disabled: to === null,
    "aria-label": to === null ? (dir < 0 ? "Önceki hafta yok" : "Sonraki hafta yok") : `${to}. hafta`,
    onclick: () => { if (to !== null) { state.histWeek = to; app.render(); } },
  }, h("span", { class: ["wm-chev", dir < 0 ? "is-prev" : null], "aria-hidden": "true" }));
  const sum = summaryText(m.summary);   // adlar düz ("Sen" değil): başlıktaki kısa adla aynı kişi
  const rows = m.rows.map((r) => h("div", {
    class: ["wm-row", r.derbyActive ? "is-derby" : null], role: "row",
  },
  h("span", { class: "wm-lab", role: "rowheader", title: `${r.home} – ${r.away}` },
    h("span", { class: "wm-pair" }, r.derbyActive ? icon("derby", 11, "ico-fill") : null, r.label),
    h("span", { class: ["wm-act", r.actual ? null : "is-none"] }, r.actual ? `${r.actual.home}-${r.actual.away}` : "–"),
    r.derbyActive ? h("span", { class: "visually-hidden" }, ", derbi ×2") : null),
  r.cells.map((c) => cellEl(app, c, focus))));
  const totals = h("div", { class: "wm-row wm-tot", role: "row" },
    h("span", { class: "wm-lab", role: "rowheader" }, h("span", { class: "wm-pair" }, "Toplam"), h("span", { class: "wm-act" }, "sıra")),
    m.totals.map((t) => {
      const name = t.player === state.me ? "Sen" : t.player;
      // oynamadı ya da hafta sonuçsuz: puan ve sıra yok ("0 · 1." yanıltıcı)
      if (!t.joined || !m.resolved) {
        return h("span", { class: ["wm-c", "wm-t", "is-none", t.player === focus ? "is-focus" : null], role: "cell",
          "aria-label": `${name}: ${t.joined ? "sonuç yok" : "oynamadı"}` }, h("span", { class: "wm-tp", "aria-hidden": "true" }, t.joined ? "" : "—"));
      }
      const win = m.summary.winners.includes(t.player);
      return h("span", {
        class: ["wm-c", "wm-t", win ? "is-win" : null, t.player === focus ? "is-focus" : null], role: "cell",
        "aria-label": `${name}: ${t.points} puan, ${t.rank}. sıra${t.missed ? `, ${t.missed} tahminsiz` : ""}`,
      }, h("span", { class: "wm-tp", "aria-hidden": "true" }, String(t.points)),
      h("span", { class: "wm-tr", "aria-hidden": "true" }, win ? "★ 1." : `${t.rank}.`));
    }));
  return h("section", { class: "panel wm", "aria-label": `${m.week}. hafta tahminleri` },
    h("div", { class: "wm-top" },
      nav(m.nav.prev, -1),
      h("h2", { class: "wm-title" }, `${m.week}. hafta`, m.final ? null : h("span", { class: "panel-sub" }, ` · ${m.resolved}/9 maç`)),
      nav(m.nav.next, 1)),
    sum ? h("p", { class: "wm-sum" }, sum) : null,
    h("p", { class: "viz-note wm-key" }, "★ tam · ✓ taraf · ✕ tutmadı · — yok (0) · altın çerçeve: joker",
      m.rows.some((r) => r.derbyActive) ? " · altın çizgi: derbi ×2 (joker konmaz)" : "",
      m.rows.some((r) => r.cells.some((c) => c.byAdmin)) ? " · A: admin girdi" : ""),
    h("div", { class: "wm-grid", role: "table", "aria-label": `${m.week}. hafta: maç × oyuncu tahminleri` },
      h("div", { class: "wm-row wm-head", role: "row" },
        h("span", { class: "wm-lab", role: "columnheader" }, "Maç"),
        headCells(app, m.players, focus)),
      rows, totals));
}

/**
 * Puan > Haftalar: ısı tablosu + seçili haftanın matrisi. Seçili hafta yoksa en son kapanmış hafta (sonucu gelmemiş olsa da). state.histPlayer
 * (puan tablosundaki "Haftalar ›" bağlantısı) o oyuncunun sütununu iki tabloda da çerçeveler.
 */
export function weeksSection(app) {
  const { state } = app;
  const model = state.model;
  const now = app.now();
  const heat = seasonHeat(model, now);
  const closed = closedWeeks(model, now);
  if (!closed.length) {
    return h("div", { class: "empty empty-sm" }, "Henüz kapanmış hafta yok.",
      h("p", { class: "fine" }, emptyHistoryText(model)));
  }
  if (!closed.includes(state.histWeek)) state.histWeek = closed[closed.length - 1];
  const focus = isPlayer(state.histPlayer) ? state.histPlayer : null;
  const m = weekMatrix(model, state.histWeek, now);
  const wrap = h("div", { class: "hist" });
  if (heat.weeks.length) wrap.append(heatSection(app, heat, state.histWeek, focus));
  if (m) wrap.append(matrixSection(app, m, focus));
  return wrap;
}

/**
 * Kapanmış haftanın maç kartında herkesin tahmini: 7 küçük çip (forma + ad + tahmin + şekil), kendi çipin önde.
 * Kapanmamış hafta: null (stats.matchPicks gizlilik kuralı).
 */
export function matchChips(app, week, idx) {
  const { state } = app;
  const picks = matchPicks(state.model, week, idx, app.now(), isPlayer(state.me) ? state.me : null);
  if (!picks) return null;
  return h("ul", { class: "mp-row", "aria-label": "Herkesin tahmini" }, picks.cells.map((c) => {
    const me = c.player === state.me;
    return h("li", {
      class: ["mp", c.kind ? `k-${c.kind}` : null, c.joker ? "is-joker" : null, me ? "is-me" : null, c.pred ? null : "is-empty"],
      "aria-label": cellLabel(c, me ? "Sen" : c.player), title: c.player,
    },
    h("span", { class: "mp-who", "aria-hidden": "true" }, playerBadge(c.player), h("span", { class: "mp-n" }, me ? "Sen" : shortP(c.player))),
    // tahmin yok: çipte "yok" (lejantsız "—" belirsiz kalıyordu); matriste lejantlı "—"
    h("span", { class: "mp-s", "aria-hidden": "true" }, c.pred ? c.text : "yok", c.mark && c.kind !== "none" ? h("b", { class: "mp-mark" }, c.mark) : null));
  }));
}
