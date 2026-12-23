// Karşılaştır (İstatistik sekmesinin altında; 9. tur, SPEC9 D — Mehmet 13 Ara: "karşılaştır sadece puan olmasın").
// Üstte iki oyuncu seçici (ben varsayılan A) ve toplam + hafta G-B-M. Altında, hepsi açık (göster/gizle yok):
//   1. Yan yana karne: iki sütun, ortada etiket; iyi olan taraf KALIN ve altı çizili (renk tek başına değil).
//   2. Hafta düellosu (yalnız ikisinin de oynadığı haftalar): G-B-M + haftalık fark çubukları (ıraksak: ortada sıfır çizgisi, sola A, sağa B; iki renk + işaretli sayı).
//   3. Puan farkı: kümülatif fark çizgisi (tek çizgi, sıfır çizgisi; üstü A önde, altı B önde) + "kim önde" dönemleri.
//   4. Aynı maça bakış: aynı skor / aynı taraf (%), ikisinin de tam bildiği, en çok ayrıştıkları maçlar (ilk 5).
//   5. Takım bazında: en farklı 3 takım ("GS maçlarında Bora +0,8", maç başı puan).
//   6. Tahmin tarzı: en sık 3 skor yan yana, ortalama tahmin gol.
// v8 düzeltme (inceleme: "7 ekran boyu duvar"): göster/gizle eklenmeden kısaltıldı — karne 7 satır (puan, tam skor, doğru taraf,
//   ort/hafta, en iyi hafta, seri, joker); iyimserlik ve 1/X/2 "Tahmin tarzı"na taşındı; tahminsiz, hafta birinciliği ve derbi
//   karşılaştırmadan çıktı (Puan satırında ve ayrıntısında var). Bölüm başlıklarının altında tek cümlelik sonuç (Aynı maça bakış: üç kutu); daha iyi olan
//   değer altın ve büyük (eşitte ikisi de normal).
// Bütün sayılar stats.compareDetail'den (yalnız kapanmış haftalar); puan burada hesaplanmaz. Dış metin textContent (h / s).

import { PLAYERS } from "../data.js";
import { compareDetail, percents, KIND_MARK } from "../stats.js";
import { h, s, playerBadge, crest } from "./dom.js";
import { vizBlock, tableView, segBar, fmt1 } from "./viz.js";

const num = (v) => (v === null || v === undefined ? "–" : String(v));
const pctText = (v) => (v === null || v === undefined ? "–" : `%${v}`);
/** 1 · X · 2 yüzdeleri (toplamı 100). counts: {home, draw, away} */
const mixPct = (c) => (percents([c.home, c.draw, c.away]) || []).map((p) => `%${p}`);
const signed = (v, f = String) => (v > 0 ? `+${f(v)}` : v < 0 ? `−${f(-v)}` : f(0));

/**
 * Karne satırının bir tarafı: {main, sub?, bar?}. bar: 1/X/2 dağılımı (yalnız "Ev sahibi eğilimi").
 * Değerler motorun biçiminde (compareDetail.card[].a / .b).
 */
export function cardValue(key, v) {
  switch (key) {
    case "exact": return { main: num(v.count), sub: pctText(v.pct) };
    case "sidePct": return { main: pctText(v) };
    case "avgWeek": return { main: fmt1(v) };
    case "bestWeek": return v ? { main: num(v.points), sub: `${v.week}. hafta` } : { main: "–" };
    case "joker": return v.used ? { main: `+${v.extra}`, sub: `${v.used} kez · ${v.hits} tuttu` } : { main: "–", sub: "kullanmadı" };
    case "derby": return v.played ? { main: num(v.points), sub: `${v.played} maç` } : { main: "–" };
    case "optimism": return v.matches ? { main: fmt1(v.predGoals), sub: `gerçek ${fmt1(v.actualGoals)}` } : { main: "–" };
    case "bias": return v.matches
      ? { main: mixPct(v.counts).join(" · "), bar: v.counts }
      : { main: "–" };
    default: return { main: num(v) };
  }
}

/** Karne etiketi (motorun Türkçe etiketi; iki satırlıkları kısaltır). */
const CARD_LABEL = { avgWeek: "Oynadığı hafta ort.", optimism: "İyimserlik (gol)", bias: "1 · X · 2", missed: "Tahminsiz maç" };
/** Karnede gösterilen satırlar (motor hepsini verir; kalabalık olmasın diye 7'si). */
export const KARNE_KEYS = Object.freeze(["points", "exact", "sidePct", "avgWeek", "bestWeek", "streak", "joker"]);

/** Bölüm başlığının altındaki tek cümlelik sonuç. */
const lead = (text) => h("p", { class: "cmp-lead" }, text);

function picker(value, other, onPick, label) {
  const sel = h("select", { class: "select", "aria-label": label, onchange: (e) => onPick(e.target.value) },
    PLAYERS.map((p) => h("option", { value: p, selected: p === value, disabled: p === other }, p)));
  return h("label", { class: "h2h-pick" }, playerBadge(value, "md"), sel);
}

// ---------- 1. karne ----------
function cardSection(cd, a, b) {
  const side = (row, who) => {
    const v = cardValue(row.key, row[who]);
    const best = row.better === who;
    return h("span", { class: ["cmp-v", `cmp-${who}`, best ? "is-better" : null] },
      v.bar ? segBar([
        { label: "1", value: v.bar.home, color: "var(--mix-home)" },
        { label: "X", value: v.bar.draw, color: "var(--mix-draw)" },
        { label: "2", value: v.bar.away, color: "var(--mix-away)" },
      ], { label: who === "a" ? a : b }) : null,
      h("b", { class: "cmp-main" }, v.main),
      v.sub ? h("span", { class: "cmp-sub" }, v.sub) : null,
      best ? h("span", { class: "visually-hidden" }, " (daha iyi)") : null);
  };
  const rows = cd.card.filter((r) => KARNE_KEYS.includes(r.key));
  const na = rows.filter((r) => r.better === "a").length, nb = rows.filter((r) => r.better === "b").length;
  return h("section", { class: "panel cmp-card", "aria-label": "Yan yana karne" },
    lead(na === nb ? `Karne berabere: ${na}–${nb}` : `${na > nb ? a : b} ${Math.max(na, nb)} satırda önde, ${na > nb ? b : a} ${Math.min(na, nb)}`),
    h("div", { class: "cmp-row cmp-head", "aria-hidden": "true" },
      h("span", { class: "cmp-v cmp-a" }, playerBadge(a), h("span", { class: "cmp-hn" }, a)),
      h("span", { class: "cmp-k" }, "Karne"),
      h("span", { class: "cmp-v cmp-b" }, h("span", { class: "cmp-hn" }, b), playerBadge(b))),
    rows.map((row) => h("div", { class: "cmp-row", role: "group", "aria-label": CARD_LABEL[row.key] || row.label },
      side(row, "a"),
      h("span", { class: "cmp-k" }, CARD_LABEL[row.key] || row.label),
      side(row, "b"))),
    h("p", { class: "viz-note" }, "Altın ve altı çizili: o satırda daha iyi olan"));
}

// ---------- 2. hafta düellosu (ıraksak çubuk) ----------
function duelChart(cd, a, b) {
  const max = Math.max(1, cd.duel.maxAbs);
  const rows = [...cd.duel.weeks].reverse().map((w) => {
    const frac = Math.abs(w.diff) / max;
    const bar = (who) => h("span", { class: ["dv-bar", `dv-${who}`], style: { "--f": String(frac) } });
    const val = h("span", { class: "dv-val" }, w.diff === 0 ? "=" : signed(w.diff));
    return h("div", {
      class: ["dv-row", w.diff > 0 ? "is-a" : w.diff < 0 ? "is-b" : "is-tie"], role: "listitem",
      "aria-label": `${w.week}. hafta: ${a} ${w.a}, ${b} ${w.b}${w.diff ? `, ${w.diff > 0 ? a : b} ${Math.abs(w.diff)} fazla` : ", berabere"}`,
      title: `${w.week}. hafta: ${a} ${w.a} – ${w.b} ${b}`,
    },
    h("span", { class: "dv-wk", "aria-hidden": "true" }, String(w.week)),
    h("span", { class: "dv-l", "aria-hidden": "true" }, w.diff > 0 ? [val, bar("a")] : w.diff === 0 ? val : null),
    h("span", { class: "dv-r", "aria-hidden": "true" }, w.diff < 0 ? [bar("b"), val] : null));
  });
  return h("div", { class: "dv" },
    h("div", { class: "dv-key", "aria-hidden": "true" },
      h("span", { class: "dv-ka" }, h("i", { class: "dv-sw dv-a" }), `◀ ${a} fazla`),
      h("span", { class: "dv-kb" }, `${b} fazla ▶`, h("i", { class: "dv-sw dv-b" }))),
    h("div", { class: "dv-list", role: "list", "aria-label": "Haftalık puan farkı" }, rows));
}

// ---------- 3. kümülatif puan farkı ----------
let clipSeq = 0;
function gapChart(cd, a, b) {
  const series = cd.gap.series;
  const W = 340, H = 150, padL = 30, padR = 12, padT = 12, padB = 20;
  const lo = Math.min(0, cd.gap.min), hi = Math.max(0, cd.gap.max);
  const span = Math.max(1, hi - lo);
  const n = series.length;
  const x = (k) => padL + (n <= 1 ? (W - padL - padR) / 2 : (k * (W - padL - padR)) / (n - 1));
  const y = (v) => padT + ((hi - v) / span) * (H - padT - padB);
  const id = `gapclip${++clipSeq}`;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "lc gap", role: "img",
    "aria-label": `Kümülatif puan farkı: son ${series.length ? signed(series[series.length - 1].diff) : 0} (${a} eksi ${b})` });
  // eksen: üstte en büyük, altta en küçük, ortada sıfır (kalın)
  const ticks = [...new Set([hi, 0, lo])];
  for (const t of ticks) {
    svg.append(s("line", { x1: padL, x2: W - padR, y1: y(t), y2: y(t), class: t === 0 ? "lc-base gap-zero" : "lc-grid" }));
    svg.append(s("text", { x: padL - 6, y: y(t) + 3.5, class: "lc-tick", "text-anchor": "end" }, t === 0 ? "0" : signed(t)));
  }
  if (n) {
    const pts = series.map((p, k) => `${x(k).toFixed(1)} ${y(p.diff).toFixed(1)}`);
    const area = `M${x(0).toFixed(1)} ${y(0).toFixed(1)}L${pts.join("L")}L${x(n - 1).toFixed(1)} ${y(0).toFixed(1)}Z`;
    svg.append(s("defs", null,
      s("clipPath", { id: `${id}a` }, s("rect", { x: 0, y: 0, width: W, height: y(0) })),
      s("clipPath", { id: `${id}b` }, s("rect", { x: 0, y: y(0), width: W, height: H - y(0) }))));
    svg.append(s("path", { d: area, class: "gap-area gap-a", "clip-path": `url(#${id}a)` }));
    svg.append(s("path", { d: area, class: "gap-area gap-b", "clip-path": `url(#${id}b)` }));
    svg.append(s("path", { d: `M${pts.join("L")}`, class: "lc-line gap-line" }));
    const last = series[n - 1];
    svg.append(s("circle", { cx: x(n - 1), cy: y(last.diff), r: 4.5, class: "gap-dot" }));
    // x etiketleri: ilk, son ve 5'in katları
    series.forEach((p, k) => {
      if (k === 0 || k === n - 1 || p.week % 5 === 0) svg.append(s("text", { x: x(k), y: H - 5, class: "lc-tick", "text-anchor": "middle" }, String(p.week)));
      svg.append(s("rect", { x: x(k) - (W - padL - padR) / Math.max(1, n) / 2, y: 0, width: (W - padL - padR) / Math.max(1, n), height: H, class: "lc-hit" },
        s("title", null, `${p.week}. hafta: ${p.diff === 0 ? "eşit" : `${p.diff > 0 ? a : b} ${Math.abs(p.diff)} önde`}`)));
    });
    // bölge etiketleri: üst A önde, alt B önde (renk tek başına değil)
    // çizginin ucu o köşedeyse etiket sola geçer (çizginin üstüne binmesin)
    const at = (near) => (near ? { x: padL + 4, "text-anchor": "start" } : { x: W - padR, "text-anchor": "end" });
    if (hi > 0) svg.append(s("text", { ...at(last.diff > hi / 2), y: padT + 9, class: "gap-lab" }, `${a} önde`));
    if (lo < 0) svg.append(s("text", { ...at(last.diff < lo / 2), y: H - padB - 4, class: "gap-lab" }, `${b} önde`));
  }
  const spanText = (sp) => `${sp.from === sp.to ? `${sp.from}.` : `${sp.from}–${sp.to}.`} hf ${sp.lead === "a" ? a : sp.lead === "b" ? b : "eşit"}`;
  return h("div", { class: "gap-wrap" }, svg,
    cd.gap.spans.length ? h("p", { class: "gap-spans" }, cd.gap.spans.map(spanText).join(" · ")) : null);
}

// ---------- 4. aynı maça bakış ----------
function sameSection(cd, a, b) {
  const sm = cd.same;
  const tile = (k, v, sub) => h("div", { class: "cmp-tile" }, h("b", null, v), h("span", { class: "cmp-tk" }, k), sub ? h("span", { class: "cmp-ts" }, sub) : null);
  const pick = (x, win) => h("span", { class: ["dg-p", `k-${x.kind}`, win ? "is-win" : null] },
    x.text, h("b", { class: "dg-m", "aria-hidden": "true" }, KIND_MARK[x.kind] || ""));
  return h("section", { class: "panel cmp-same", "aria-label": "Aynı maça bakış" },
    h("h2", { class: "panel-title" }, "Aynı maça bakış", h("span", { class: "panel-sub" }, ` · ${sm.common} ortak maç`)),
    // bu bölümün sonucu üç kutunun kendisi (ayrı cümle aynı sayıları tekrarlıyordu)
    h("div", { class: "cmp-tiles" },
      tile("aynı skor", num(sm.sameScore.count), pctText(sm.sameScore.pct)),
      tile("aynı taraf", num(sm.sameSide.count), pctText(sm.sameSide.pct)),
      tile("ikisi de tam", num(sm.bothExact), null)),
    sm.diverged.length ? h("div", { class: "dg" },
      h("h3", { class: "panel-sub-title" }, "En çok ayrıştıkları", h("span", { class: "panel-sub" }, " · biri tam bildi, öbürü ters taraf")),
      h("div", { class: "dg-row dg-head", "aria-hidden": "true" },
        h("span", null, "Maç · skor"), h("span", { class: "dg-hn" }, a), h("span", { class: "dg-hn" }, b)),
      sm.diverged.map((d) => h("div", {
        class: "dg-row", "aria-label": `${d.week}. hafta ${d.home} – ${d.away} ${d.actual.home}-${d.actual.away}: ${a} ${d.a.text}, ${b} ${d.b.text}; ${d.winner === "a" ? a : b} tam bildi`,
      },
      h("span", { class: "dg-m0", "aria-hidden": "true" },
        h("span", { class: "dg-l1" }, h("b", null, d.label), h("span", { class: "dg-act" }, `${d.actual.home}-${d.actual.away}`)),
        h("span", { class: "dg-wk" }, `${d.week}. hafta`)),
      h("span", { "aria-hidden": "true" }, pick(d.a, d.winner === "a")),
      h("span", { "aria-hidden": "true" }, pick(d.b, d.winner === "b"))))) : null);
}

// ---------- 5. takım bazında ----------
function teamsSection(cd, a, b) {
  if (!cd.teams.length) return null;
  const na = cd.teams.filter((t) => t.leader === "a").length, nb = cd.teams.length - na;
  return h("section", { class: "panel cmp-teams", "aria-label": "Takım bazında" },
    h("h2", { class: "panel-title" }, "Takım bazında", h("span", { class: "panel-sub" }, " · maç başı puan")),
    lead(!nb ? `En farklı ${cd.teams.length} takımın hepsinde ${a} önde` : !na ? `En farklı ${cd.teams.length} takımın hepsinde ${b} önde`
      : `En farklı takımlarda ${a} ${na}, ${b} ${nb}`),
    h("ul", { class: "ct-list" }, cd.teams.map((t) => {
      const lead = t.leader === "a" ? a : b;
      return h("li", { class: "ct-row" },
        crest(t.team, 28),
        h("span", { class: "ct-t" }, h("span", null, `${t.code} maçlarında `, h("b", null, lead), " ", h("b", { class: "ct-d" }, `+${fmt1(Math.abs(t.diff))}`)),
          h("span", { class: "ct-s" }, `${a} ${fmt1(t.a)} · ${b} ${fmt1(t.b)} · ${t.matches} maç`)));
    })));
}

// ---------- 6. tahmin tarzı ----------
function styleSection(cd, a, b) {
  const opt = cd.card.find((r) => r.key === "optimism");
  const bias = cd.card.find((r) => r.key === "bias");
  const col = (p, st, who) => {
    const o = opt?.[who], bi = bias?.[who];
    const [p1, px, p2] = bi?.matches ? mixPct(bi.counts) : [];
    return h("div", { class: "cs-col" },
      h("span", { class: "cs-h" }, playerBadge(p), h("span", null, p)),
      st.top.length ? h("ol", { class: "cs-list" }, st.top.map((x) => h("li", null, h("b", null, x.score), h("span", null, ` ×${x.count}`))))
        : h("p", { class: "fine" }, "Henüz yok"),
      h("span", { class: "cs-avg" }, "ort. ", h("b", null, fmt1(st.avgGoals)), " gol",
        o?.matches ? h("span", { class: "cs-real" }, ` · gerçek ${fmt1(o.actualGoals)}`) : null),
      bi?.matches ? h("span", { class: "cs-bias" },
        segBar([
          { label: "1", value: bi.counts.home, color: "var(--mix-home)" },
          { label: "X", value: bi.counts.draw, color: "var(--mix-draw)" },
          { label: "2", value: bi.counts.away, color: "var(--mix-away)" },
        ], { label: `${p} 1 · X · 2` }),
        h("span", { class: "cs-bias-t" }, `1 ${p1} · X ${px} · 2 ${p2}`)) : null);
  };
  const ta = cd.style.a.top[0]?.score, tb = cd.style.b.top[0]?.score;
  return h("section", { class: "panel cmp-style", "aria-label": "Tahmin tarzı" },
    h("h2", { class: "panel-title" }, "Tahmin tarzı", h("span", { class: "panel-sub" }, " · en sık skor, gol, 1 · X · 2")),
    ta && tb ? lead(ta === tb ? `İkisi de en çok ${ta} diyor` : `${a} en çok ${ta}, ${b} en çok ${tb} diyor`) : null,
    h("div", { class: "cs-grid" }, col(a, cd.style.a, "a"), col(b, cd.style.b, "b")));
}

export function compareSection(app) {
  const { state } = app;
  if (!PLAYERS.includes(state.h2hA)) state.h2hA = PLAYERS[0];
  if (!PLAYERS.includes(state.h2hB) || state.h2hB === state.h2hA) {
    state.h2hB = PLAYERS.find((p) => p !== state.h2hA);
  }
  const a = state.h2hA, b = state.h2hB;
  const cd = compareDetail(state.model, a, b, app.now());

  const view = h("section", { class: "compare", "aria-label": "Karşılaştır" });
  view.append(h("h2", { class: "section-title" }, "Karşılaştır"));
  view.append(h("div", { class: "h2h-pickers" },
    picker(a, b, (v) => { state.h2hA = v; state.h2hTouched = true; app.render(); }, "Birinci oyuncu"),
    h("span", { class: "h2h-vs", "aria-hidden": "true" }, "VS"),
    picker(b, a, (v) => { state.h2hB = v; state.h2hTouched = true; app.render(); }, "İkinci oyuncu")));

  if (!cd || !cd.weeks.length) {
    view.append(h("div", { class: "empty empty-sm" }, "Henüz kesinleşen hafta yok.",
      h("p", { class: "fine" }, "Karşılaştırma için en az bir haftanın sonucu girilmeli.")));
    return view;
  }

  const pts = cd.card.find((r) => r.key === "points");
  const lead = pts.better;
  view.append(h("section", { class: "h2h-board" },
    h("div", { class: ["h2h-side", lead === "a" ? "is-lead" : null] },
      h("span", { class: "h2h-name" }, a), h("span", { class: "h2h-total" }, String(pts.a))),
    h("div", { class: "h2h-mid" },
      h("span", { class: "h2h-record" },
        cd.duel.common ? [h("b", null, String(cd.duel.won)), " – ", String(cd.duel.drawn), " – ", h("b", null, String(cd.duel.lost))] : "–"),
      h("span", { class: "h2h-record-label", title: `Ortak hafta: ${a} kazandı · berabere · ${b} kazandı` }, cd.duel.common ? "hafta G · B · M" : "ortak hafta yok")),
    h("div", { class: ["h2h-side", lead === "b" ? "is-lead" : null] },
      h("span", { class: "h2h-name" }, b), h("span", { class: "h2h-total" }, String(pts.b)))));

  view.append(cardSection(cd, a, b));
  const d = cd.duel;
  view.append(vizBlock(app, {
    id: "cmp-duel", cls: "cmp-duel", title: "Hafta düellosu", sub: `${d.common} ortak hafta`,
    lead: !d.common ? null : d.won === d.lost ? `Haftalar eşit: ${d.won}–${d.lost}${d.drawn ? `, ${d.drawn} berabere` : ""}`
      : `${d.won > d.lost ? a : b} ${Math.max(d.won, d.lost)} haftayı aldı, ${d.won > d.lost ? b : a} ${Math.min(d.won, d.lost)}${d.drawn ? `, ${d.drawn} berabere` : ""}`,
    chart: d.common ? duelChart(cd, a, b) : h("p", { class: "empty empty-sm" }, "Birlikte oynadıkları hafta yok."),
    table: d.common ? () => tableView(["Hafta", a, b, "Fark"],
      [...cd.duel.weeks].reverse().map((w) => [String(w.week), String(w.a), String(w.b), w.diff === 0 ? "0" : signed(w.diff)]),
      "Hafta düellosu") : null,
  }));
  view.append(vizBlock(app, {
    id: "cmp-gap", cls: "cmp-gap", title: "Puan farkı", sub: "birikimli",
    lead: (() => { const last = cd.gap.series[cd.gap.series.length - 1]?.diff ?? 0; return last ? `${last > 0 ? a : b} ${Math.abs(last)} puan önde` : "Puanlar eşit"; })(),
    chart: gapChart(cd, a, b),
    table: () => tableView(["Hafta", "Fark", "Önde"],
      [...cd.gap.series].reverse().map((p) => [String(p.week), p.diff === 0 ? "0" : signed(p.diff), p.lead === "a" ? a : p.lead === "b" ? b : "eşit"]),
      "Birikimli puan farkı"),
  }));
  if (cd.same.common) view.append(sameSection(cd, a, b));
  const teams = teamsSection(cd, a, b);
  if (teams) view.append(teams);
  view.append(styleSection(cd, a, b));
  return view;
}
