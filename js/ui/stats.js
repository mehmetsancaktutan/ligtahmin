// İstatistik: üstte segment Sezon · Oyuncu · Karşılaştır.
//   Sezon: puan yarışı (Puan/Sıra, vurgu modu), rekorlar, ayın oyuncusu, robotu yen, kafa kafaya ısı tablosu, haftalık grup
//          ortalaması, Süper Lig gol krallığı (ilk 10; tam liste Tablo görünümünde, ui/lig.js topScorersBlock).
//   Oyuncu: karne (en fazla 5 kutu, stats-season.karneBoxes; paylaş), rozet ikon şeridi (7 yer; kazanılana dokununca açıklama), takım haritası,
//           taraftar gözlüğü, 1/X/2 eğilimi, joker ve derbi karnesi (tek kart), form, iyimserlik, puan dağılımı, en sık skorlar.
//   Karşılaştır: ui/h2h.js (9. tur: çok yönlü, compareDetail).
//   9. tur (Mehmet 13 Ara): göster/gizle düğmesi yok — bütün bloklar ve listeler açık (rekorlar, aylar, robot, joker listesi).
// Bütün sayılar js/stats.js motorundan gelir; puan burada hesaplanmaz. Her blok: kısa başlık + tek görsel + en fazla 1 satır.

import { PLAYERS, CLUBS, isPlayer } from "../data.js";
import {
  playerProfile, seasonRace, records, monthlyMVP, robotBaseline, pairMatrix, jokerStats, derbyRecord,
  accuracyTrend, pointsDistribution, karneBoxes, percents,
} from "../stats.js";
import { seasonTable } from "../scoring.js";
import { h, s, crest, icon, playerBadge, crownMark } from "./dom.js";
import { shareCard, karneCardSpec } from "./share.js";
import { compareSection } from "./h2h.js";
import { isRunning } from "./standings.js";
import { topScorersBlock, shortName } from "./lig.js";
import { playerChips } from "./predict.js";
import {
  vizBlock, tableView, lineChart, columnChart, sparkLine, hBars, segBar, lineKey, pColor, fmt1, fmtAxis, seqStyle, growBars,
} from "./viz.js";

const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const short = (p) => p.slice(0, 3);
const SEGMENTS = [
  { id: "sezon", label: "Sezon" },
  { id: "oyuncu", label: "Oyuncu" },
  { id: "karsilastir", label: "Karşılaştır" },
];

// aynı model için motor sonuçlarını yeniden hesaplama (çip/segment değişiminde yeniden çizim ucuz kalsın)
const memo = new WeakMap();
function cached(model, key, fn) {
  let m = memo.get(model);
  if (!m) { m = new Map(); memo.set(model, m); }
  if (!m.has(key)) m.set(key, fn());
  return m.get(key);
}

/** Rozet amblemleri (24×24 çizgi). */
const BADGE_ICON = {
  "kahin": "M12 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM8 20h8M12 8l1.2 2.4 2.6.4-1.9 1.8.5 2.6L12 14l-2.4 1.2.5-2.6-1.9-1.8 2.6-.4z",
  "seri": "M12 3c1 3 4 4.5 4 8.5a4 4 0 0 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-7.5z",
  "derbi": "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 12l2 2 4-4",
  "haftanin-adami": "M4 17h16l-1.5-9-4 3.5L12 6l-2.5 5.5-4-3.5zM5 20h14",
  "ucleme": "M6 14l1 2 2 .3-1.5 1.4.4 2.1L6 18.8l-1.9 1 .4-2.1L3 16.3l2-.3zM18 14l1 2 2 .3-1.5 1.4.4 2.1-1.9-1-1.9 1 .4-2.1-1.5-1.4 2-.3zM12 4l1.2 2.4 2.6.4-1.9 1.8.5 2.6L12 10l-2.4 1.2.5-2.6-1.9-1.8 2.6-.4z",
  "tek-basina": "M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 20a6 6 0 0 1 12 0M4 4l2 2M20 4l-2 2",
  "eksiksiz": "M4 5h16v14H4zM4 9h16M8 13l2.5 2.5L16 11",
};

/**
 * Rozet ikon şeridi: 7 yer hep çizili, yalnız ikon. Kazanılan altın; dokununca altta tek satır ad + açıklama (aynı anda tek).
 * Kazanılmayan kesik çerçeveli soluk daire (düğme değil, yazısız; anlamı ekran okuyucuda).
 */
function badgeStrip(app, badges) {
  const { state } = app;
  const earned = badges.filter((b) => b.earned);
  const open = earned.find((b) => b.id === state.badgeOpen) || null;
  const ico = (b) => s("svg", { viewBox: "0 0 24 24", class: "bchip-ico", "aria-hidden": "true" },
    s("path", { d: BADGE_ICON[b.id] || "", fill: "none", stroke: "currentColor", "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  return h("section", { class: "panel badge-panel", "aria-label": "Rozetler" },
    h("h2", { class: "panel-title" }, "Rozetler", h("span", { class: "panel-sub" }, ` · ${earned.length}/${badges.length}`)),
    h("ul", { class: "bstrip" }, badges.map((b) => h("li", null, !b.earned ? h("span", {
      class: "bchip is-locked", role: "img", "aria-label": `${b.name}: kazanılmadı`, title: b.name,
    }, ico(b)) : h("button", {
      type: "button", class: ["bchip", `badge-${b.id}`, open === b ? "is-open" : null], "aria-pressed": open === b ? "true" : "false",
      "aria-label": `${b.name}: ${b.detail || b.rule}`, title: b.name,
      onclick: () => { state.badgeOpen = open === b ? null : b.id; app.render(); },
    },
    ico(b))))),
    open ? h("p", { class: "bstrip-detail" }, h("b", null, open.name), ` · ${open.rule}${open.detail ? ` · ${open.detail}` : ""}`) : null);
}

/** Karne kutusu: büyük değer + etiket + alt satır + ince çubuk. */
function karneBox(b) {
  const textual = !/^[%\d/.,-]+$/.test(b.text);
  return h("div", { class: ["big", "kbox", `kbox-${b.id}`, textual ? "is-text" : null] },
    h("span", { class: "big-num" }, b.text),
    h("span", { class: "big-label" }, b.label),
    b.sub ? h("span", { class: "kbox-sub" }, b.sub) : null,
    b.ratio !== null && b.ratio !== undefined ? h("span", { class: "big-bar", "aria-hidden": "true" },
      h("span", { style: { width: `${Math.round(Math.max(0, Math.min(1, b.ratio)) * 100)}%` } })) : null);
}

/** Büyük sayı + altında ince çubuk (sayının yanında görsel). fill: 0–1 ya da null. */
function bigNum(value, label, suffix, fill) {
  return h("div", { class: "big" },
    h("span", { class: "big-num" }, value === null ? "–" : String(value), value === null || !suffix ? null : h("small", null, suffix)),
    h("span", { class: "big-label" }, label),
    h("span", { class: "big-bar", "aria-hidden": "true" },
      h("span", { style: { width: `${Math.round(Math.max(0, Math.min(1, fill ?? 0)) * 100)}%` } })));
}

/** Küçük iki seçenekli düğme grubu (Puan/Sıra gibi). */
function miniSeg(options, value, onPick, label) {
  return h("div", { class: "mseg", role: "group", "aria-label": label },
    options.map((o) => h("button", {
      type: "button", class: ["mseg-btn", value === o.id ? "is-on" : null], "aria-pressed": value === o.id ? "true" : "false",
      onclick: () => onPick(o.id),
    }, o.label)));
}

const who = (entries) => (entries.length > 1 ? `${entries[0].player} ve ${entries.length - 1} kişi daha` : entries[0].player);

// =============================================================================================
// SEZON
// =============================================================================================
function raceBlock(app, race) {
  const { state } = app;
  const mode = state.raceMode === "sira" ? "sira" : "puan";
  if (!isPlayer(state.racePick)) state.racePick = isPlayer(state.me) ? state.me : PLAYERS[0];
  const pick = state.racePick;
  const vals = (sr) => (mode === "puan" ? sr.cumulative : sr.rank);
  const nameOf = (p) => (p === state.me ? "Ben" : p);   // çiplerle aynı ad
  const lastK = race.weeks.length - 1;
  // vurgulanmayanlardan liderin ucu da adıyla etiketlenir (kim önde, çipe dokunmadan okunsun)
  const leader = [...race.series].sort((a, b) => a.rank[lastK] - b.rank[lastK] || b.cumulative[lastK] - a.cumulative[lastK])[0]?.player;
  const series = race.series.map((sr) => ({
    key: sr.player, label: nameOf(sr.player), color: pColor(sr.player), values: vals(sr), emph: sr.player === pick,
    endDim: sr.player === leader && sr.player !== pick,
    endLabel: mode === "puan" ? `${nameOf(sr.player)} ${sr.cumulative[lastK]}` : `${nameOf(sr.player)} ${sr.rank[lastK]}.`,
  }));
  const chart = lineChart({
    xs: race.weeks, series, aria: mode === "puan" ? "Puan yarışı: haftalara göre toplam puan" : "Puan yarışı: haftalara göre sıra",
    invert: mode === "sira", yMin: mode === "sira" ? 1 : 0, yMax: mode === "sira" ? PLAYERS.length : undefined,
    yTicks: mode === "sira" ? [1, 3, 5, 7] : undefined,
    yFmt: mode === "sira" ? (v) => `${v}.` : fmtAxis,
    tipTitle: (k) => `${race.weeks[k]}. hafta`,
    tipRows: (k) => race.series
      .map((sr) => ({ p: sr.player, v: vals(sr)[k], c: sr.cumulative[k] }))
      .sort((a, b) => (mode === "puan" ? b.v - a.v : a.v - b.v) || b.c - a.c)
      .map((r) => ({ color: pColor(r.p), label: nameOf(r.p), value: mode === "puan" ? String(r.v) : `${r.v}.`, emph: r.p === pick })),
  });
  // çipler: hem gösterge (renk + rozet + ad) hem vurgu seçici
  const order = isPlayer(state.me) ? [state.me, ...PLAYERS.filter((p) => p !== state.me)] : [...PLAYERS];
  const chips = h("div", { class: "pchips vchips", role: "group", "aria-label": "Vurgulanan oyuncu" },
    order.map((p) => h("button", {
      type: "button", class: ["pchip", "vchip", p === pick ? "is-active" : null], "aria-pressed": p === pick ? "true" : "false",
      onclick: () => { state.racePick = p; app.render(); },
    }, lineKey(pColor(p)), h("span", null, p === state.me ? "Ben" : p))));
  const table = () => tableView(
    ["Hafta", ...PLAYERS.map((p) => ({ text: short(p), cls: p === pick ? "is-pick" : null }))],
    race.weeks.map((w, k) => [String(w), ...race.series.map((sr) => (mode === "puan" ? String(sr.cumulative[k]) : `${sr.rank[k]}.`))]),
    "Puan yarışı tablosu");
  return vizBlock(app, {
    id: "race", title: "Puan yarışı", chart: h("div", null, chart, chips), table,
    actions: miniSeg([{ id: "puan", label: "Puan" }, { id: "sira", label: "Sıra" }], mode, (v) => { state.raceMode = v; app.render(); }, "Grafik türü"),
    note: "Çizgiye dokun.",
  });
}

/** Rekor kartında takım: kısa kod ("GS 1-1 BJK"; uzun ad kart içinde kesiliyordu). */
const code = (t) => CLUBS[t]?.code ?? shortName(t);

function recordCards(app, rec) {
  const cards = [];
  const add = (label, value, sub, entries, week) => cards.push({ label, value, sub, entries, week });
  if (rec.highestWeek) add("En yüksek hafta", `${rec.highestWeek.points} p`, `${rec.highestWeek.entries[0].week}. hafta`, rec.highestWeek.entries, rec.highestWeek.entries[0].week);
  if (rec.mostExactWeek) add("Haftada en çok tam", `${rec.mostExactWeek.exact} tam`, `${rec.mostExactWeek.entries[0].week}. hafta`, rec.mostExactWeek.entries, rec.mostExactWeek.entries[0].week);
  if (rec.longestStreak) {
    const e = rec.longestStreak.entries[0];
    add("En uzun puan serisi", `${rec.longestStreak.length} maç`, `${e.from.week}–${e.to.week}. hafta`, rec.longestStreak.entries, e.to.week);
  }
  if (rec.longestLead) {
    const e = rec.longestLead.entries[0];
    add("En uzun liderlik", `${rec.longestLead.weeks} hafta`, `${e.fromWeek}–${e.toWeek}. hafta`, rec.longestLead.entries, e.toWeek);
  }
  if (rec.biggestClimb) {
    const e = rec.biggestClimb.entries[0];
    add("En büyük yükseliş", `${rec.biggestClimb.places} sıra`, `${e.fromRank}.→${e.toRank}. · ${e.toWeek}. hafta`, rec.biggestClimb.entries, e.toWeek);
  }
  if (rec.worstWeek) add("En düşük hafta", `${rec.worstWeek.points} p`, `${rec.worstWeek.entries[0].week}. hafta`, rec.worstWeek.entries, rec.worstWeek.entries[0].week);
  if (rec.mostExactMatch) {
    const m = rec.mostExactMatch.matches[0];
    add("En çok tam skor", `${rec.mostExactMatch.count} kişi`, `${code(m.home)} ${m.actual.home}-${m.actual.away} ${code(m.away)}`, null, m.week);
  }
  if (rec.nobodyKnew?.length) {
    const m = rec.nobodyKnew[rec.nobodyKnew.length - 1];
    add("Kimse bilemedi", `${rec.nobodyKnew.length} maç`, `son: ${code(m.home)} ${m.actual.home}-${m.actual.away} ${code(m.away)}`, null, m.week);
  }
  if (rec.everyoneKnew?.length) {
    const m = rec.everyoneKnew[rec.everyoneKnew.length - 1];
    add("Herkes bildi", `${rec.everyoneKnew.length} maç`, `son: ${code(m.home)} ${m.actual.home}-${m.actual.away} ${code(m.away)}`, null, m.week);
  }
  if (!cards.length) return null;
  return h("section", { class: "panel", "aria-label": "Rekorlar" },
    h("h2", { class: "panel-title" }, "Rekorlar"),
    h("div", { class: "recs" }, cards.map((c) => h("button", {
      type: "button", class: "rec", onclick: () => app.goWeek(c.week),
      "aria-label": `${c.label}: ${c.value}${c.entries ? `, ${c.entries.map((e) => e.player).join(", ")}` : ""}, ${c.sub}. O haftaya git.`,
    },
    h("span", { class: "rec-label" }, c.label),
    h("span", { class: "rec-value" }, c.value),
    c.entries ? h("span", { class: "rec-who" }, playerBadge(c.entries[0].player), h("span", null, who(c.entries))) : null,
    h("span", { class: "rec-sub" }, c.sub)))));
}

function mvpBlock(app, months) {
  if (!months?.length) return null;
  const last = months[months.length - 1];
  const [, mm] = last.month.split("-").map(Number);
  const top = last.table.slice(0, 3);
  return h("section", { class: "panel", "aria-label": "Ayın oyuncusu" },
    h("h2", { class: "panel-title" }, "Ayın oyuncusu", h("span", { class: "panel-sub" }, ` · ${MONTHS[mm - 1]} · ${last.matches} maç`)),
    hBars(top.map((r) => ({
      label: h("span", { class: "hb-name" }, last.top.includes(r) && r.rank === 1 ? crownMark("Ayın oyuncusu") : null, playerBadge(r.player), h("span", null, r.player)),
      value: r.points, text: `${r.points} p`, me: r.player === app.state.me,
    })), { labelW: 104 }),
    top.length > 1 && top[0].points === top[1].points && top[0].rank !== top[1].rank
      ? h("p", { class: "viz-note" }, top[0].exact !== top[1].exact ? "Eşit puanda çok tam skor öne geçer." : "Eşit puanda çok taraf bilen öne geçer.")
      : null,
    months.length > 1 ? h("ul", { class: "mvp-list" }, months.slice(0, -1).reverse().map((m) => {
      const [, mo] = m.month.split("-").map(Number);
      const firsts = m.table.filter((r) => r.rank === 1 && r.points > 0);
      return h("li", null, h("span", { class: "mvp-m" }, MONTHS[mo - 1]),
        firsts.length ? [crownMark("Ayın oyuncusu", 14), h("b", null, firsts.map((r) => r.player).join(", ")), ` ${firsts[0].points} p`] : "—");
    })) : null);
}

/** Robota fark çubukları: sıfır çizgisi robot; geride kalan sola, geçen sağa uzar (fark uzunluktan okunur). */
function diffBars(rows, robotLabel) {
  const neg = Math.max(0, ...rows.map((r) => -r.diff));
  const pos = Math.max(0, ...rows.map((r) => r.diff));
  const span = neg + pos || 1;
  const zero = neg + pos ? neg / span : 0.5;
  const list = h("div", { class: "hbars dbars", style: { "--lw": "92px" } });
  for (const r of rows) {
    const w = Math.abs(r.diff) / span;
    const left = r.diff < 0 ? zero - w : zero;   // geride: çubuk sıfır çizgisinden sola büyür
    list.append(h("div", { class: ["hbar", r.me ? "is-me" : null], title: r.title },
      h("span", { class: "hbar-label" }, r.label),
      h("span", { class: "hbar-track" },
        h("span", { class: ["hbar-fill", "dbar-fill", r.diff < 0 ? "is-neg" : null], style: { left: `${left * 100}%`, width: `${w * 100}%` } })),
      h("span", { class: "hbar-val" }, r.text)));
  }
  list.append(h("span", { class: "hbar-ref", style: { "--x": String(zero) }, "aria-hidden": "true" },
    h("span", { class: "hbar-ref-label" }, robotLabel)));
  return list;
}

function robotBlock(app, rb) {
  if (!rb || !rb.played) return null;
  const rows = [...rb.table].sort((a, b) => b.total - a.total);
  const me = app.state.me;
  return vizBlock(app, {
    id: "robot", title: "Robotu yen", sub: `${rb.beaten.length}/${PLAYERS.length} geçti`,
    chart: h("div", null,
      diffBars(rows.map((r) => ({
        label: h("span", { class: "hb-name" }, playerBadge(r.player), h("span", null, r.player)),
        diff: r.diff, text: `${r.diff > 0 ? "+" : ""}${r.diff}`, me: r.player === me,
        title: `${r.player}: ${r.total} p (robot ${rb.total})`,
      })), `Robot ${rb.total}`)),
    table: () => tableView(["Oyuncu", "Puan", "Fark"], [...rows.map((r) => [r.player, String(r.total), `${r.diff > 0 ? "+" : ""}${r.diff}`]), ["Robot (1-0)", String(rb.total), "—"]]),
    note: "Her maça \"ev sahibi 1-0\" diyen robota fark.",
  });
}

function heatBlock(app, pm) {
  if (!pm || !pm.weeks) return null;
  // ortak haftası olmayan çift "—": 0 galibiyet gibi okunmasın
  const none = (i, j) => !pm.common[i][j];
  const vals = pm.matrix.flatMap((row, i) => row.filter((v, j) => v !== null && !none(i, j)));
  if (!vals.length) return null;
  const min = Math.min(...vals), max = Math.max(...vals);
  const tOf = (v) => (max > min ? (v - min) / (max - min) : 1);   // en az = en soluk, en çok = en belirgin
  const players = pm.players;
  const table = h("table", { class: "heat" },
    h("caption", { class: "visually-hidden" }, "Kafa kafaya, yalnız ikisinin de oynadığı haftalar: satırdaki oyuncunun sütundakini haftalık puanda geçtiği hafta sayısı"),
    h("thead", null, h("tr", null, h("th", { scope: "col" }, h("span", { class: "visually-hidden" }, "Oyuncu")),
      players.map((p) => h("th", { scope: "col", title: p }, playerBadge(p), h("span", { class: "heat-h" }, short(p)))))),
    h("tbody", null, players.map((p, i) => h("tr", { class: p === app.state.me ? "is-me" : null },
      h("th", { scope: "row" }, h("span", { class: "heat-rn" }, p)),
      players.map((q, j) => {
        const v = pm.matrix[i][j];
        if (v === null || v === undefined) return h("td", { class: "heat-diag", "aria-label": "—" }, "");
        if (none(i, j)) return h("td", { class: "heat-none", title: `${p} – ${q}: ortak hafta yok`, "aria-label": "ortak hafta yok" }, "—");
        return h("td", { style: seqStyle(tOf(v)), title: `${p} – ${q}: ${pm.common[i][j]} ortak haftanın ${v} tanesinde ${p} önde` }, String(v));
      })))));
  return h("section", { class: "panel", "aria-label": "Kafa kafaya" },
    h("h2", { class: "panel-title" }, "Kafa kafaya", h("span", { class: "panel-sub" }, " · ortak haftalar")),
    h("div", { class: "heat-wrap" }, table),
    h("p", { class: "viz-note heat-note" }, h("span", null, "Satırdaki, sütundakini kaç hafta geçti"),
      h("span", { class: "heat-legend", "aria-hidden": "true" }, String(min),
        h("span", { class: "heat-ramp" }, [1, 2, 3, 4, 5, 6].map((k) => h("i", { style: { background: `var(--seq-${k})` } }))),
        String(max))));
}

function groupAvgBlock(app, race) {
  if (!race.weeks.length) return null;
  // yalnız o hafta oynayanlar (Puan > Haftalar'daki "ort" ile aynı); kimse oynamadıysa sütun yok
  const on = race.weeks.map((w, k) => race.series.filter((sr) => sr.joined[k]));
  const avgs = on.map((list, k) => (list.length ? list.reduce((a, sr) => a + sr.weekly[k], 0) / list.length : null));
  const bestOf = (k) => on[k].reduce((b, sr) => (!b || sr.weekly[k] > b.weekly[k] ? sr : b), null);
  const running = race.weeks.map((w) => isRunning(app.state.model, w));
  const done = avgs.filter((v, k) => v !== null && !running[k]);
  const mean = done.length ? done.reduce((a, b) => a + b, 0) / done.length : null;
  return vizBlock(app, {
    id: "gavg", title: "Haftalık grup ortalaması",
    chart: columnChart({
      labels: race.weeks, values: avgs, partial: running, aria: "Haftalara göre oynayanların ortalama puanı",
      ref: mean === null ? null : { value: mean, label: `ort ${fmt1(mean)}` },
      tip: (k) => {
        const b = bestOf(k);
        return { title: `${race.weeks[k]}. hafta${running[k] ? " · sürüyor" : ""}`, rows: [{ value: fmt1(avgs[k]), label: "ortalama" }, ...(b ? [{ value: String(b.weekly[k]), label: `en iyi: ${b.player}` }] : [])] };
      },
    }),
    table: () => tableView(["Hafta", "Ortalama", "En iyi"], race.weeks.map((w, k) => {
      const b = bestOf(k);
      return [`${w}${running[k] ? " (sürüyor)" : ""}`, fmt1(avgs[k]), b ? `${b.player} ${b.weekly[k]}` : "—"];
    })),
    note: running.some(Boolean) ? "Yalnız oynayanlar · çizgi: sezon ortalaması · soluk: süren hafta (katılmaz)" : "Yalnız oynayanlar · çizgi: sezon ortalaması",
  });
}

function seasonView(app) {
  const model = app.state.model;
  const race = cached(model, "race", () => seasonRace(model));
  if (!race.weeks.length) {
    return h("div", { class: "empty empty-sm" }, "Henüz puanlanan hafta yok.");
  }
  const rec = cached(model, "records", () => records(model));
  const months = cached(model, "mvp", () => monthlyMVP(model));
  const rb = cached(model, "robot", () => robotBaseline(model));
  const pm = cached(model, "pairs", () => pairMatrix(model));
  return h("div", { class: "stats-sezon" },
    raceBlock(app, race),
    recordCards(app, rec),
    mvpBlock(app, months),
    robotBlock(app, rb),
    heatBlock(app, pm),
    groupAvgBlock(app, race),
    topScorersBlock(app));
}

// =============================================================================================
// OYUNCU
// =============================================================================================
function teamMap(app, prof) {
  const grid = prof.teamGrid;
  const max = Math.max(0.1, ...grid.map((g) => g.avg).filter(Number.isFinite));
  const cells = h("div", { class: "tmap", role: "list" }, grid.map((g) => {
    const c = CLUBS[g.team];
    const has = Number.isFinite(g.avg);
    return h("div", {
      class: ["tcell", has ? null : "is-none"], role: "listitem", style: has ? seqStyle(g.avg / max) : null,
      title: has ? `${g.team}: ${fmt1(g.avg)} p/maç · ${g.matches} maç` : `${g.team}: ${g.matches} maç (en az 2 gerekli)`,
      "aria-label": has ? `${g.team}, maç başı ${fmt1(g.avg)} puan, ${g.matches} maç` : `${g.team}, yeterli maç yok`,
    }, crest(g.team, 26), h("span", { class: "tcell-v" }, has ? fmt1(g.avg) : "–"), h("span", { class: "visually-hidden" }, c?.code || ""));
  }));
  const sorted = [...grid].sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1));
  return vizBlock(app, {
    id: "tmap", title: "Takım haritası", chart: cells,
    table: () => tableView(["Takım", "Maç", "p/maç"], sorted.map((g) => [shortName(g.team), String(g.matches), Number.isFinite(g.avg) ? fmt1(g.avg) : "–"])),
    note: "Takım takım maç başı puan; belirgin renk = iyi.",
  });
}

function fanBlock(app, fan) {
  if (!fan || !fan.teamMatches) return null;
  const max = Math.max(fan.teamAvg ?? 0, fan.overallAvg ?? 0, 0.1);
  return h("section", { class: "panel", "aria-label": "Taraftar gözlüğü" },
    h("h2", { class: "panel-title" }, "Taraftar gözlüğü", h("span", { class: "panel-sub" }, ` · ${fan.team}`)),
    hBars([
      { label: h("span", { class: "hb-name" }, crest(fan.team, 20), h("span", null, "Maçlarında")), value: fan.teamAvg ?? 0, text: `${fmt1(fan.teamAvg)} p`, me: true },
      { label: h("span", { class: "hb-name" }, h("span", null, "Genel")), value: fan.overallAvg ?? 0, text: `${fmt1(fan.overallAvg)} p` },
    ], { max, labelW: 110 }),
    h("p", { class: "viz-note" }, `Kazanır tahmini %${Math.round((fan.winPredRate ?? 0) * 100)} · kazandı %${Math.round((fan.winActualRate ?? 0) * 100)} (${fan.teamMatches} maç).`));
}

function optimismBlock(app, opt) {
  if (!opt || !opt.matches) return null;
  const d = (opt.predGoals ?? 0) - (opt.actualGoals ?? 0);
  return h("section", { class: "panel", "aria-label": "İyimserlik" },
    h("h2", { class: "panel-title" }, "İyimserlik", h("span", { class: "panel-sub" }, " · gol/maç")),
    hBars([
      { label: "Tahmin", value: opt.predGoals ?? 0, text: fmt1(opt.predGoals), me: true },
      { label: "Gerçek", value: opt.actualGoals ?? 0, text: fmt1(opt.actualGoals) },
    ], { labelW: 84 }),
    h("p", { class: "viz-note" }, Math.abs(d) < 0.15 ? "Gol beklentisi gerçeğe çok yakın." : d > 0 ? `Beklenti maç başı ${fmt1(d)} gol fazla.` : `Beklenti maç başı ${fmt1(-d)} gol az.`));
}

function mixBlock(app, mix) {
  if (!mix || !mix.matches) return null;
  const parts = (m) => {
    const [p1, px, p2] = percents([m.counts.home, m.counts.draw, m.counts.away]) || [0, 0, 0];   // toplamı 100
    return [
      { label: "1", value: m.counts.home, color: "var(--mix-home)", text: `%${p1}`, ink: "var(--mix-home-ink)" },
      { label: "X", value: m.counts.draw, color: "var(--mix-draw)", text: `%${px}`, ink: "var(--mix-draw-ink)" },
      { label: "2", value: m.counts.away, color: "var(--mix-away)", text: `%${p2}`, ink: "var(--mix-away-ink)" },
    ];
  };
  return h("section", { class: "panel", "aria-label": "1/X/2 eğilimi" },
    h("h2", { class: "panel-title" }, "1 / X / 2 eğilimi", h("span", { class: "panel-sub" }, ` · ${mix.matches} maç`)),
    h("div", { class: "mixrows" },
      h("div", { class: "mixrow" }, h("span", { class: "mixrow-l" }, "Tahmin"), segBar(parts(mix.pred), { tall: true, label: "Tahminler" })),
      h("div", { class: "mixrow" }, h("span", { class: "mixrow-l" }, "Gerçek"), segBar(parts(mix.actual), { tall: true, label: "Gerçek sonuçlar" }))),
    h("p", { class: "mix-legend" },
      [["var(--mix-home)", "1 ev sahibi"], ["var(--mix-draw)", "X beraberlik"], ["var(--mix-away)", "2 deplasman"]]
        .map(([c, t]) => h("span", null, h("i", { style: { background: c }, "aria-hidden": "true" }), t))));
}

/** Joker ve derbi karnesi tek kartta. Derbide "çarpansız" ortalama yalnız çarpanlı ortalamadan farklıysa yazılır
 *  (kurallar başlamadan önceki derbiler çarpansızdır; o zaman ikisi aynıdır). */
function jokerDerbyBlock(app, js, dr) {
  const parts = [];
  if (js) {
    const list = [...js.list].reverse();
    parts.push(h("div", { class: "jd-part" },
      h("h3", { class: "jd-h" }, "Joker", js.used ? h("span", { class: "panel-sub" }, ` · grupta ${js.rank}.`) : null),
      js.used
        ? h("div", { class: "trio" },
          h("div", null, h("b", null, String(js.used)), h("span", null, "joker")),
          h("div", null, h("b", null, String(js.hits)), h("span", null, `tuttu${js.hitPct !== null ? ` · %${js.hitPct}` : ""}`),
            h("i", { class: "mini-bar", "aria-hidden": "true" }, h("i", { style: { width: `${js.hitPct ?? 0}%` } }))),
          h("div", null, h("b", null, `+${js.extraPoints}`), h("span", null, "ek puan")))
        : h("p", { class: "viz-note" }, "Henüz sonucu gelen joker yok."),
      list.length ? h("ul", { class: "jlist" }, list.map((j) => h("li", null,
        h("button", { type: "button", class: "jlink", onclick: () => app.goWeek(j.week) }, `${j.week}. hafta`),
        h("span", { class: ["jres", j.hit ? "is-hit" : null] }, j.predicted ? `${j.points} p${j.extra ? ` (+${j.extra})` : ""}` : "tahmin yok")))) : null));
  }
  if (dr && dr.derbies) {
    const base = dr.played && dr.base !== dr.points ? ` (çarpansız ${fmt1(dr.baseAvg)})` : "";
    parts.push(h("div", { class: "jd-part" },
      h("h3", { class: "jd-h" }, "Derbi", h("span", { class: "panel-sub" }, ` · ${dr.played}/${dr.derbies} derbi`)),
      dr.played
        ? segBar([
          { label: "Tam", value: dr.exact, color: "var(--exact)", text: `${dr.exact} tam`, ink: "var(--on-status)" },
          { label: "Taraf", value: dr.outcome, color: "var(--outcome)", text: `${dr.outcome} taraf`, ink: "var(--on-status)" },
          { label: "Tutmadı", value: dr.wrong, color: "var(--wrong)", text: `${dr.wrong} tutmadı`, short: `✕ ${dr.wrong}`, ink: "var(--on-status)" },
        ], { tall: true, label: "Derbi tahminleri" })
        : null,
      h("p", { class: "viz-note" }, dr.played ? `${dr.points} p · maç başı ${fmt1(dr.avg)}${base}` : "Derbi tahmini yok.")));
  }
  if (!parts.length) return null;
  return h("section", { class: "panel", "aria-label": "Joker ve derbi" }, h("h2", { class: "panel-title" }, "Joker ve derbi"), parts);
}

function formBlock(app, trend) {
  const pts = trend.filter((t) => Number.isFinite(t.avg));
  if (pts.length < 2) return null;
  return vizBlock(app, {
    id: "form", title: "Form", sub: "5 haftalık ortalama, p/maç",
    chart: sparkLine({
      labels: trend.map((t) => t.week), values: trend.map((t) => t.avg), aria: "Form: her hafta, son 5 haftanın maç başı puan ortalaması",
      tip: (k) => ({ title: `${trend[k].week}. hafta`, rows: [{ value: fmt1(trend[k].avg), label: "p/maç (5 hafta)" }, { value: String(trend[k].points), label: "o hafta puan" }] }),
    }),
    table: () => tableView(["Hafta", "Puan", "p/maç (5)"], trend.map((t) => [String(t.week), String(t.points), fmt1(t.avg)])),
  });
}

function distBlock(app, dist) {
  if (!dist || !dist.played) return null;
  const by = dist.byPoints;
  return vizBlock(app, {
    id: "dist", title: "Puan dağılımı", sub: `${dist.played} maç`,
    chart: columnChart({
      labels: by.map((b) => b.points), values: by.map((b) => b.count), height: 120, labelEvery: 1,
      aria: "Maç başına alınan puanların dağılımı",
      tip: (k) => ({ title: `${by[k].points} puan`, rows: [{ value: String(by[k].count), label: "maç" }] }),
    }),
    table: () => tableView(["Puan", "Maç"], by.map((b) => [String(b.points), String(b.count)])),
    note: dist.missed ? `${dist.missed} sonuçlu maçta tahmin yok.` : null,
  });
}

function favBlock(app, fav) {
  if (!fav || !fav.top.length) return null;
  return h("section", { class: "panel", "aria-label": "En sık skorlar" },
    h("h2", { class: "panel-title" }, "En sık skorlar", h("span", { class: "panel-sub" }, ` · ${fav.total} tahmin`)),
    hBars(fav.top.map((f) => ({
      label: h("span", { class: "fav-score" }, f.score.replace("-", " – ")), value: f.count, text: `${f.count}`,
    })), { labelW: 70, max: fav.top[0].count }));
}

function playerView(app) {
  const { state } = app;
  const model = state.model;
  if (!isPlayer(state.statsPlayer)) state.statsPlayer = isPlayer(state.me) ? state.me : PLAYERS[0];
  const player = state.statsPlayer;
  const prof = cached(model, `prof:${player}:${Math.floor(app.now() / 60000)}`, () => playerProfile(model, player, app.now()));
  const leader = cached(model, "leader", () => seasonTable(model).rows.reduce((m, r) => Math.max(m, r.total), 0));
  const js = cached(model, `joker:${player}`, () => jokerStats(model, player));
  const dr = cached(model, `derby:${player}`, () => derbyRecord(model, player));
  const trend = cached(model, `trend:${player}`, () => accuracyTrend(model, player));
  const dist = cached(model, `dist:${player}`, () => pointsDistribution(model, player));

  const view = h("div", { class: "stats-oyuncu" });
  view.append(playerChips(app, { value: player, onPick: (p) => { state.statsPlayer = p; state.badgeOpen = null; app.render(); }, label: "Oyuncu" }));
  if (!prof.played) {
    view.append(h("section", { class: "bigs", "aria-label": `${player} özet` },
      bigNum(prof.total, "puan", "", leader ? prof.total / leader : 0), bigNum(null, "tam skor", "%", 0), bigNum(null, "taraf", "%", 0)));
    view.append(h("p", { class: "fine center" }, "Henüz puanlanan maç yok."));
    return view;
  }
  // karne: en fazla 5 kutu (puan, tam skor + doğru fark, taraf, kıl payı, ruh ikizi); yeni bilgi eski kutunun yerine girer
  const boxes = cached(model, `karne:${player}`, () => karneBoxes(model, player, app.now()));
  view.append(h("section", { class: "karne", "aria-label": `${player} karnesi` },
    h("div", { class: "karne-head" },
      h("h2", { class: "panel-title" }, "Karne", h("span", { class: "panel-sub" }, ` · ${prof.played} maç`)),
      h("button", {
        type: "button", class: "btn btn-small btn-ghost share-btn",
        onclick: () => shareCard(karneCardSpec(model, player, app.now()), `karne-${player}`),
      }, icon("share", 18), "Paylaş")),
    h("div", { class: "kboxes" }, boxes.map(karneBox))));
  view.append(badgeStrip(app, prof.badges));
  view.append(teamMap(app, prof));
  for (const b of [
    fanBlock(app, prof.fanLens), mixBlock(app, prof.outcomeMix), jokerDerbyBlock(app, js, dr), formBlock(app, trend),
    optimismBlock(app, prof.optimism), distBlock(app, dist), favBlock(app, prof.favoriteScores),
  ]) if (b) view.append(b);
  return view;
}

// =============================================================================================
export function renderStats(app) {
  const { state } = app;
  const seg = SEGMENTS.some((x) => x.id === state.statsSeg) ? state.statsSeg : "sezon";
  const view = h("div", { class: "view view-stats" });
  view.append(h("h1", { class: "visually-hidden" }, "İstatistik"));
  view.append(h("div", { class: "seg-ctl", role: "group", "aria-label": "İstatistik bölümü" },
    SEGMENTS.map((x) => h("button", {
      type: "button", class: ["seg-btn", seg === x.id ? "is-on" : null], "aria-pressed": seg === x.id ? "true" : "false",
      onclick: () => app.setStatsSeg(x.id),
    }, x.label))));
  if (seg === "sezon") view.append(seasonView(app));
  else if (seg === "oyuncu") view.append(playerView(app));
  else {
    if (!isPlayer(state.statsPlayer)) state.statsPlayer = isPlayer(state.me) ? state.me : PLAYERS[0];
    if (!PLAYERS.includes(state.h2hA) || state.h2hTouched !== true) state.h2hA = state.statsPlayer;
    view.append(compareSection(app));
  }
  growBars(view, `${seg}|${seg === "oyuncu" ? state.statsPlayer : seg === "karsilastir" ? `${state.h2hA}|${state.h2hB}` : ""}`);
  return view;
}
