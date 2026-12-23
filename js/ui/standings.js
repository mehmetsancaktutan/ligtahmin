// Puan: üstte segment (yalnız aktif olanlar, tek segment varsa hiç): Sezon · Haftalar (9. tur; ilk kapanmış haftadan) ·
// 2. Yarı (18. haftadan) · Tahmin (Sezon Tahmini, kilitten sonra) · Kupa (Kış Kupası, ilk yarı donunca) · Süper Lig.
//   Sezon (Mehmet 13 Ara): küçük podyum (ilk 3, ≤150 px) · sıralama ölçütü çipleri (Puan · Bu hafta · Son 5 · Tam skor ·
//   Joker) · tablo: sıra + değişim, forma + ad (+ en fazla 1 onur ikonu), son 5 hafta, Tam/Taraf/Puan, puanın altında
//   "lidere −3"; kendi satırında "Bir üstteki: −3". Satıra dokununca (tek satır açık) ince 34 hafta şeridi ve ayrıntı
//   (en iyi hafta, ortalama, tam %, joker, derbi, seri, birincilik), "Karnesini aç" ve paylaş.
//   2. Yarı: aynı tablo (ölçüt çipi ve podyum yok). Sezon Tahmini: season.js. Kış Kupası: güncel tur açık, biten tur tek satır.
// Kilitten önce Sezon segmentinin üstünde tek "Sezon tahmini" kartı. Puan burada hesaplanmaz (scoring.js / stats.js).
// 6. tur: satır ayrıntısında "kaçırılan maç" (tahminsiz ya da yarım, 0 puan; stats.standingsDetail.missed).
// 7. tur: segmentlerin sonunda her zaman "Süper Lig" (lig tablosu; ui/lig.js leagueSection).
// 9. tur (SPEC9 C): satır iki katlı ve dokunmadan okunur — 1. kat sıra + hareket (▲2 / ▼1 / –, seçili ölçütle geçen haftaya
//   göre), forma + ad, büyük değer, lidere fark; 2. kat (küçük, tek satır) tam · taraf · tahminsiz · ort/hafta · joker katkısı ·
//   son 5 hafta kutuları. Açılan ayrıntıya en iyi / en kötü takım ve "Haftalar ›" (Haftalar segmentinde o oyuncunun sütunu).
//   Tablonun altında "Hafta hafta ›" (Haftalar segmenti; ui/history.js). Kış Kupası'nda biten turlar da açık (göster/gizle yok).
// v8 düzeltme (inceleme): 2. katta sayı kalın, etiket küçük/soluk ("J +1" yerine "+1 joker"); kutuların anlamı tablo başlığında
//   ("son 5 hafta, altın en iyisi"; oynamadığı hafta zeminsiz "—"; ort: oynadığı hafta başına); "Bir üstteki" satırı yok (fark sağda "lidere −x"); eşit puanda 2. sıra "eşit" (lider değil);
//   podyumda "Sen" değil ad; "Sezon tahmini" kartı tablonun altında. Açılan ayrıntı: başlıklı hafta şeridi (yalnız oynanan haftalar,
//   boşluk yok), takım forması + kısa ad (kod değil), "kaçırılan maç" yok (2. katta "tahminsiz" zaten var).

import { MATCHES_PER_WEEK } from "../data.js";
import { seasonTable } from "../scoring.js";
import { seasonLocked } from "../lock.js";
import {
  secondHalfTable, secondHalfVisible, winterCup, nameIcons, honors, ROBOT, standingsView, standingsDetail, closedWeeks, weekDone, playedWeek,
} from "../stats.js";
import { h, s, playerBadge, honorMark, cupMark, icon, crownMark, crest } from "./dom.js";
import { animateTable } from "./live.js";
import { reducedMotion, fmt1 } from "./viz.js";
import { weeksSection } from "./history.js";
import { seasonCta, seasonPicksSection } from "./season.js";
import { leagueSection, shortName } from "./lig.js";
import { shareCard, karneCardSpec } from "./share.js";

/** Hafta sürüyor: sonucu gelmemiş, ertelenmemiş ya da iptal edilmemiş maç var (motor: stats.weekDone; ertelenen maç haftayı açık tutmaz). */
export const isRunning = (model, week) => !weekDone(model, week);

function deltaMark(d) {
  if (d === undefined || d === null) return null;
  if (d > 0) return h("span", { class: "delta delta-up", title: `${d} sıra yükseldi` }, `▲${d}`);
  if (d < 0) return h("span", { class: "delta delta-down", title: `${-d} sıra düştü` }, `▼${-d}`);
  return h("span", { class: "delta delta-same", title: "Değişmedi" }, "–");
}

/** Son 5 haftanın puanı: en iyi hafta dolu ve kalın, süren (kısmi) hafta kesik çerçeveli, oynamadığı hafta zeminsiz "—". */
function formBoxes(model, player, form) {
  if (!form.length) return null;
  const on = new Set(form.filter((f) => playedWeek(model, player, f.week)));
  const best = Math.max(0, ...[...on].map((f) => f.points));
  return h("span", { class: "form", "aria-label": `Son ${form.length} hafta: ${form.map((f) => (on.has(f) ? f.points : "oynamadı")).join(", ")}` },
    form.map((f) => {
      if (!on.has(f)) return h("span", { class: "form-box is-none", title: `${f.week}. hafta: oynamadı` }, "—");
      const partial = isRunning(model, f.week);
      return h("span", {
        class: ["form-box", best > 0 && f.points === best ? "is-best" : null, partial ? "is-partial" : null],
        title: `${f.week}. hafta: ${f.points}${partial ? " (sürüyor)" : ""}`,
      }, String(f.points));
    }));
}

/**
 * Satır ayrıntısındaki hafta şeridi: başlıklı, yalnız oynanan haftalar (from..son puanlanan hafta), boşluksuz; çubuk boyu
 * şeritteki en yüksek haftaya göre. Süren hafta soluk. Puan motordan (row.weekly).
 */
function weekStrip(model, row, from = 1) {
  const weeks = Object.keys(row.weekly || {}).map(Number).filter((w) => w >= from).sort((a, b) => a - b);
  if (!weeks.length) return null;
  const first = weeks[0], last = weeks[weeks.length - 1];
  const n = last - first + 1;
  const W = 340, H = 46, padB = 13, padT = 2;
  const bw = W / n;
  const played = (w) => playedWeek(model, row.player, w);
  const max = Math.max(1, ...weeks.map((w) => row.weekly[w]));
  const scale = (H - padB - padT) / max;
  const base = H - padB;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img",
    "aria-label": `${row.player} hafta hafta puan: ${weeks.map((w) => `${w}. hafta ${played(w) ? row.weekly[w] : "oynamadı"}`).join(", ")}` });
  for (let w = first; w <= last; w++) {
    const x = (w - first) * bw + 1;
    const has = Object.prototype.hasOwnProperty.call(row.weekly, w) && played(w);
    const p = has ? row.weekly[w] : 0;
    const partial = has && isRunning(model, w);
    const hgt = has ? Math.max(2, p * scale) : 2;
    svg.append(s("rect", { x, y: base - hgt, width: Math.max(1, bw - 2), height: hgt, rx: 1.5,
      class: has ? ["chart-bar", partial ? "is-partial" : null] : "chart-empty" },
    s("title", null, `${w}. hafta: ${has ? `${p} puan${partial ? " (sürüyor)" : ""}` : "oynamadı"}`)));
    if (w === first || w === last || w % 5 === 0) {
      svg.append(s("text", { x: x + (bw - 2) / 2, y: H - 2, class: "chart-label", "text-anchor": "middle" }, String(w)));
    }
  }
  return h("div", { class: "chart-wrap chart-thin" }, h("p", { class: "strip-k" }, "Hafta hafta puan"), svg);
}

const RANK_CLASS = ["r1", "r2", "r3"];

/** Puan segmentleri: yalnız aktif olanlar; "Süper Lig" her zaman sonda (5 segmentte kısa "Lig"). */
export function puanSegments(app) {
  const model = app.state.model;
  const now = app.now();
  // kısa etiketler (5 segment tek satıra sığsın); tam ad ipucunda ve ekran okuyucuda
  const segs = [{ id: "sezon", label: "Sezon" }];
  if (closedWeeks(model, now).length) segs.push({ id: "haftalar", label: "Haftalar", full: "Hafta hafta tahminler" });
  if (secondHalfVisible(model, now)) segs.push({ id: "ikinci", label: "2. Yarı" });
  if (seasonLocked(model, now)) segs.push({ id: "tahmin", label: "Tahmin", full: "Sezon Tahmini" });
  if (winterCup(model, now).visible) segs.push({ id: "kupa", label: "Kupa", full: "Kış Kupası" });
  segs.push(segs.length >= 4 ? { id: "lig", label: "Lig", full: "Süper Lig" } : { id: "lig", label: "Süper Lig" });
  return segs;
}

const CRIT = [
  { id: "puan", label: "Puan", head: "Puan" },
  { id: "hafta", label: "Bu hafta", head: "Hafta" },
  { id: "son5", label: "Son 5", head: "Son 5", full: "Son 5 hafta" },
  { id: "tam", label: "Tam skor", head: "Tam" },
  { id: "joker", label: "Joker", head: "Joker", full: "Jokerin eklediği puan" },
];

/** Sıralama ölçütü: tek satır çip (yatay kaydırma). Joker kuralları hiç işlemediyse Joker çipi yok. */
function critChips(app, view) {
  const { state } = app;
  const list = CRIT.filter((c) => c.id !== "joker" || view.jokerActive);
  return h("div", { class: "crit", role: "group", "aria-label": "Sıralama ölçütü" },
    list.map((c) => h("button", {
      type: "button", class: ["crit-chip", view.by === c.id ? "is-on" : null], "aria-pressed": view.by === c.id ? "true" : "false",
      title: c.full || null,
      onclick: () => { if (state.puanBy !== c.id) { state.puanBy = c.id; state.openRow = null; app.render(); } },
    }, c.label)));
}

/** Puanın altı: "lidere −3"; liderle eşit puanda ilk sıra "lider", ötekiler "eşit". first: tablonun ilk satırı mı. */
const behindText = (r, first) => (r.behind ? `lidere −${r.behind}` : first ? "lider" : "eşit");

/**
 * Podyum: ölçüte göre ilk 3 (forma, ad, değer, lidere fark); 1.'ye taç. Yükseklik ≤ 150 px. Puan ölçütünde lider
 * değişince 1. sütunda tek seferlik ölçülü vurgu (azaltılmış harekette yok).
 */
function podium(app, view) {
  const top = view.rows.slice(0, 3);
  if (top.length < 3 || top[0].value <= 0) return null;
  const me = app.state.me;
  let fresh = false;
  if (view.by === "puan") {
    const key = "akd-podium-leader-v1";
    try {
      const was = globalThis.localStorage?.getItem(key);
      const now = top.filter((r) => r.rank === 1).map((r) => r.player).join("|");
      fresh = !!was && was !== now && !reducedMotion();
      globalThis.localStorage?.setItem(key, now);
    } catch { /* yok say */ }
  }
  const col = (r, place) => h("div", { class: ["pod", `pod-${place}`, r.player === me ? "is-me" : null, place === 1 && fresh ? "is-new" : null] },
    place === 1 ? crownMark("Lider", 18) : null,
    playerBadge(r.player, "md"),
    h("span", { class: "pod-name" }, r.player),
    h("span", { class: "pod-val" }, String(r.value)),
    h("span", { class: "pod-gap" }, behindText(r, place === 1)),
    h("span", { class: "pod-step", "aria-hidden": "true" }, String(r.rank)));
  return h("div", { class: "podium", role: "list", "aria-label": "İlk üç" },
    [[top[1], 2], [top[0], 1], [top[2], 3]].map(([r, k]) => {
      const el = col(r, k);
      el.setAttribute("role", "listitem");
      el.setAttribute("aria-label", `${r.rank}. ${r.player}, ${r.value}, ${behindText(r, k === 1)}`);
      return el;
    }));
}

/** En iyi / en kötü takım: forma + maç başı puan; etikette kısa takım adı (motor: standingsDetail.bestTeam / worstTeam). */
const teamKv = (t, word) => h("li", { class: "kv kv-team", title: `${t.team}: maç başı ${fmt1(t.avg)} puan (${t.matches} maç)` },
  h("b", null, crest(t.team, 20), fmt1(t.avg)), h("span", null, `${word}: ${shortName(t.team)}`));

/** Haftalar segmentine git, bu oyuncunun sütunu çerçeveli. */
function goWeeks(app, player = null) {
  const { state } = app;
  state.puanSeg = "haftalar";
  state.histPlayer = player;
  state.openRow = null;
  app.render();
  window.scrollTo({ top: 0 });
}

/** Satır açılınca: ince 34 hafta şeridi + ayrıntı + kupa satırı + "Karnesini aç", "Haftalar" ve paylaş. */
function rowDetail(app, r, from) {
  const model = app.state.model;
  const d = standingsDetail(model, r);
  const won = honors(model, r.player, app.now());
  const num = (v) => String(v).replace(".", ",");
  const kv = (label, value) => h("li", { class: "kv" }, h("b", null, value), h("span", null, label));
  const items = [
    d.best ? kv(`en iyi (${d.best.week}. hf)`, String(d.best.points)) : null,
    d.avg !== null ? kv("oynadığı hafta ort.", num(d.avg.toFixed(1))) : null,
    d.exactPct !== null ? kv("tam skor", `%${d.exactPct}`) : null,
    d.bestTeam ? teamKv(d.bestTeam, "en iyi") : null,
    d.worstTeam ? teamKv(d.worstTeam, "en kötü") : null,
    d.joker.used ? kv(`joker · ${d.joker.hits} tuttu`, `${d.joker.used} · +${d.joker.extra}`) : null,
    d.derby.played ? kv("derbi puanı", String(d.derby.points)) : null,
    kv("en uzun seri", String(d.streak)),
    kv("hafta birinciliği", String(d.weeksWon)),
  ].filter(Boolean);
  const canWeeks = closedWeeks(model, app.now()).length > 0;
  return h("div", { class: "trow-detail" },
    won.length ? h("p", { class: "honor-line" }, won.map((x) => h("span", { class: "honor" }, cupMark(x.title, 18), x.title))) : null,
    weekStrip(model, r, from),
    h("ul", { class: "kv-grid" }, items),
    h("div", { class: "trow-actions" },
      h("button", { type: "button", class: "btn btn-small btn-ghost", onclick: () => app.openKarne(r.player) }, "Karnesini aç ›"),
      canWeeks ? h("button", {
        type: "button", class: "btn btn-small btn-ghost", "aria-label": `${r.player}: hafta hafta tahminler`,
        onclick: () => goWeeks(app, r.player),
      }, "Haftalar ›") : null,
      h("button", {
        type: "button", class: "btn btn-small btn-ghost share-btn", "aria-label": `${r.player} karnesini paylaş`,
        onclick: () => shareCard(karneCardSpec(model, r.player, app.now()), `karne-${r.player}`),
      }, icon("share", 18), "Paylaş")));
}

/**
 * Satırın 2. katı (küçük, tek satır): "12 tam · 30 taraf · 3 tahminsiz · 8,4 ort · +6 joker" + son 5 hafta kutuları
 * (sayı kalın, etiket küçük ve soluk).
 * Hepsi motordan (standingsView: exact, outcome, missed, avgWeek, jokerExtra). Joker katkısı yalnız > 0 ise ("J +0" gürültü).
 * @returns {Array<{k: string, v: string}>}
 */
export function rowFacts(r, { joker = true } = {}) {
  const out = [
    { k: "tam", v: String(r.exact) },
    { k: "taraf", v: String(r.outcome) },
    { k: "tahminsiz", v: String(r.missed ?? 0) },
    { k: "ort", v: fmt1(r.avgWeek) },
  ];
  if (joker && r.jokerExtra) out.push({ k: "joker", v: `+${r.jokerExtra}` });
  return out;
}

/** Sezon ya da 2. Yarı tablosu. view: standingsView çıktısı. Satır iki katlı (9. tur). */
function pointsTable(app, view, { animate, from = 1, icons }) {
  const { state } = app;
  const model = state.model;
  const rows = view.rows;
  const crit = CRIT.find((c) => c.id === view.by) || CRIT[0];
  const byPoints = view.by === "puan";
  const table = h("div", { class: "table" },
    h("div", { class: "trow trow2 thead", "aria-hidden": "true" },
      h("span", { class: "c-rank" }, "#"),
      h("span", { class: "c-name" }, "Oyuncu"),
      h("span", { class: "c-pts", title: crit.full || null }, crit.head),
      h("span", { class: "thead-l2" }, "ort: oynadığı haftalar · kutular: son 5, ", h("b", { class: "thead-best" }, "altın"), " en iyisi")));
  const last5 = (view.weeks || []).slice(-5);
  const rowEls = {}, valEls = {};
  for (const r of rows) {
    const open = state.openRow === r.player;
    const form = r.form || last5.map((w) => ({ week: w, points: r.weekly[w] ?? 0 }));
    const val = h("span", { class: "pts-n" }, String(r.value));
    valEls[r.player] = val;
    const mark = honorMark(icons?.[r.player]);
    const me = r.player === state.me;
    const facts = rowFacts(r, { joker: view.jokerActive });
    const btn = h("button", {
      type: "button",
      "aria-label": `${r.rank}. ${r.player}, ${crit.head} ${r.value}, ${behindText(r, r === rows[0])}; `
        + `${r.exact} tam, ${r.outcome} taraf, ${r.missed} tahminsiz, oynadığı hafta ortalaması ${fmt1(r.avgWeek)}`
        + `${view.jokerActive ? `, joker +${r.jokerExtra}` : ""}${r.move ? `; ${Math.abs(r.move)} sıra ${r.move > 0 ? "yükseldi" : "düştü"}` : ""}`,
      class: ["trow", "trow2", byPoints ? RANK_CLASS[r.rank - 1] || null : null, me ? "is-me" : null, open ? "is-open" : null],
      "aria-expanded": open ? "true" : "false",
      onclick: () => { state.openRow = open ? null : r.player; app.render(); },
    },
      h("span", { class: "c-rank" }, h("span", { class: "rank-num" }, String(r.rank)), deltaMark(r.move)),
      h("span", { class: "c-name" },
        h("span", { class: "name-line" }, playerBadge(r.player), h("span", { class: "name-text" }, r.player), mark,
          h("span", { class: "row-chev", "aria-hidden": "true" }))),
      h("span", { class: "c-pts" }, val, h("span", { class: "trow-behind" }, behindText(r, r === rows[0]))),
      h("span", { class: "trow-l2", "aria-hidden": "true" },
        h("span", { class: "l2-facts" }, facts.map((f) => h("span", { class: "l2-f" }, h("b", null, f.v), h("span", { class: "l2-k" }, f.k)))),
        formBoxes(model, r.player, form)));
    rowEls[r.player] = btn;
    table.append(btn);
    if (open) table.append(rowDetail(app, r, from));
  }
  if (animate && byPoints && !state.openRow) {
    const totals = {};
    for (const r of rows) totals[r.player] = r.total;
    animateTable(rows.map((r) => r.player), totals, rowEls, valEls);
  }
  return table;
}

// ---------- Kış Kupası ----------
const nameOf = (app, x) => (!x ? "?" : x.id === app.state.me ? "Sen" : x.id);

function cupRow(app, m, prevLabel) {
  const me = app.state.me;
  const side = (x, score, right) => {
    if (!x) return h("span", { class: ["cup-side", right ? "is-right" : null, "is-tbd"] }, prevLabel);
    const won = m.winner === x.id;
    const lost = m.winner && m.winner !== x.id;
    const lead = m.live && m.leader === x.id;
    return h("span", { class: ["cup-side", right ? "is-right" : null, won ? "is-won" : null, lost ? "is-lost" : null, x.id === me ? "is-me" : null] },
      x.robot ? h("span", { class: "cup-robot", "aria-hidden": "true" }, "R") : playerBadge(x.id),
      h("span", { class: "cup-name" }, nameOf(app, x)),
      h("span", { class: "cup-seed", title: "İlk yarı sırası" }, String(x.seed)),
      lead ? h("span", { class: "cup-lead", title: "Önde" }, "▲") : null,
      h("span", { class: "visually-hidden" }, `${score === null ? "" : ` ${score} puan`}${won ? ", turu geçti" : lost ? ", elendi" : ""}`));
  };
  const score = (x) => (x && m.started ? x.points : null);
  const sa = score(m.a), sb = score(m.b);
  return h("li", { class: ["cup-row", m.a?.id === me || m.b?.id === me ? "is-mine" : null] },
    side(m.a, sa, false),
    h("span", { class: "cup-score", "aria-hidden": "true" }, sa === null ? "–" : String(sa), h("span", { class: "cup-dash" }, ":"), sb === null ? "–" : String(sb)),
    side(m.b, sb, true));
}

/** Benim bu turdaki durumum (biten tur satırı için): "Geçtin" / "Elendin" / null (oynamadım). */
function myRound(app, r) {
  const m = r.matches.find((x) => x.a?.id === app.state.me || x.b?.id === app.state.me);
  if (!m || !m.winner) return null;
  return m.winner === app.state.me ? "Geçtin" : "Elendin";
}

/**
 * Kış Kupası: güncel tur ve biten turlar açık (eşleşmeler; kazanan kalın, kaybeden soluk; 9. tur: göster/gizle yok, biten
 * tur başlığında "Geçtin / Elendin"), gelecek tur yalnız başlık. Eşitlik kuralı Kurallar penceresinde.
 */
function cupSection(app) {
  const cup = winterCup(app.state.model, app.now());
  const wrap = h("div", { class: "cup" });
  if (cup.champion) {
    const champ = cup.champion === ROBOT ? "Robot" : cup.champion;
    wrap.append(h("p", { class: "cup-champ" }, cupMark("Kış Kupası şampiyonu", 22), h("span", null, "Şampiyon: ", h("b", null, champ === app.state.me ? "Sen" : champ))));
  }
  const prev = { ceyrek: "", yari: "Çeyrek final galibi", final: "Yarı final galibi" };
  const doneOf = (r) => r.matches.every((m) => m.done);
  const cur = cup.rounds.find((r) => !doneOf(r)) || cup.rounds[cup.rounds.length - 1];
  for (const r of cup.rounds) {
    const done = doneOf(r);
    const list = () => h("ul", { class: "cup-list" }, r.matches.map((m) => cupRow(app, m, prev[r.key])));
    if (r === cur) {
      const live = r.matches.some((m) => m.live);
      wrap.append(h("section", { class: "cup-round" },
        h("h2", { class: "cup-k" }, r.label, h("span", { class: ["cup-state", live ? "is-live" : null] }, done ? "" : live ? " · sürüyor" : ` · ${r.week}. hafta`)),
        list()));
    } else if (done) {
      const mine = myRound(app, r);
      wrap.append(h("section", { class: "cup-round cup-past" },
        h("h2", { class: "cup-k" }, r.label, h("span", { class: "cup-state" }, mine ? ` · ${mine}` : "")),
        list()));
    } else {
      wrap.append(h("p", { class: "cup-k cup-next" }, r.label, h("span", { class: "cup-state" }, ` · ${r.week}. hafta`)));
    }
  }
  return wrap;
}

// =============================================================================================
export function renderStandings(app) {
  const { state } = app;
  const model = state.model;
  const view = h("div", { class: "view view-standings" });
  view.append(h("h1", { class: "visually-hidden" }, "Puan durumu"));

  const segs = puanSegments(app);
  if (!segs.some((x) => x.id === state.puanSeg)) state.puanSeg = "sezon";
  const seg = state.puanSeg;
  if (segs.length > 1) {
    view.append(h("div", { class: ["seg-ctl", `seg-${segs.length}`], role: "group", "aria-label": "Puan bölümü" },
      segs.map((x) => h("button", {
        type: "button", class: ["seg-btn", seg === x.id ? "is-on" : null], "aria-pressed": seg === x.id ? "true" : "false",
        title: x.full || null, "aria-label": x.full || null,
        onclick: () => { if (seg !== x.id) { state.puanSeg = x.id; state.openRow = null; state.histPlayer = null; app.render(); } },
      }, x.label))));
  }

  if (seg === "tahmin") { view.append(seasonPicksSection(app)); return view; }
  if (seg === "lig") { view.append(leagueSection(app)); return view; }
  if (seg === "haftalar") { view.append(weeksSection(app)); return view; }
  if (seg === "kupa") { view.append(cupSection(app)); return view; }

  const icons = nameIcons(model, app.now());
  if (seg === "ikinci") {
    const t = secondHalfTable(model);
    if (!t.weeks.length) {
      view.append(h("div", { class: "empty empty-sm" }, "2. Yarı başladı; ilk sonuçlar gelince sıralama burada."));
      return view;
    }
    view.append(pointsTable(app, standingsView(model, t, "puan"), { animate: false, from: 18, icons }));
    view.append(h("p", { class: "fine legend" }, `18. haftadan · herkes 0'dan · ${t.weeks.length} hafta`));
    return view;
  }

  // Sezon ("Sezon tahmini" kartı tablonun altında: ilk ekran sıralamaya ayrılsın)
  const cta = seasonCta(app);
  const t = seasonTable(model);
  if (!t.weeks.length) {
    view.append(h("div", { class: "empty" }, "Henüz kesinleşen hafta yok.",
      h("p", { class: "fine" }, "Admin gerçek skorları girince puanlar burada görünür.")));
    if (cta) view.append(cta);
    return view;
  }
  const sv = standingsView(model, t, state.puanBy);
  if (sv.by === "joker" && !sv.jokerActive) { state.puanBy = "puan"; return renderStandings(app); }
  state.puanBy = sv.by;
  const pod = podium(app, sv);
  if (pod) view.append(pod);
  view.append(critChips(app, sv));
  view.append(pointsTable(app, sv, { animate: true, icons }));
  // tek satır: "Bu hafta"nın durumu (kutuların anlamı tablo başlığında) + "Hafta hafta ›" (Haftalar segmenti: ısı tablosu, matris)
  const canWeeks = puanSegments(app).some((x) => x.id === "haftalar");
  view.append(h("div", { class: "legend-row" },
    h("p", { class: "fine legend" }, sv.by === "hafta" && sv.week ? `${sv.week}. hafta · ${sv.resolved}/${MATCHES_PER_WEEK} maç sonuçlandı` : ""),
    canWeeks ? h("button", { type: "button", class: "link-btn", onclick: () => goWeeks(app) }, "Hafta hafta ›") : null));
  if (cta) view.append(cta);
  return view;
}
