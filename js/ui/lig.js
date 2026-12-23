// Süper Lig arayüzü (7. tur): takım penceresi, maç kartı bağlamı, bitmiş maçın golleri, Puan > Süper Lig tablosu,
// hafta programı ve İstatistik > Sezon'daki gol krallığı. Bütün sayılar js/league.js motorundan (saf; ağ yok) gelir;
// tarayıcı TheSportsDB'ye hiç gitmez. Dış metinler (takım, oyuncu, stadyum adı) yalnız textContent ile girer (h / s).
// Kapanış metinleri 6. turun tek tanımından (js/lock.js weekCloseInfo).

import { CLUBS } from "../data.js";
import {
  leagueTable, teamRow, teamFixtures, positionHistory, headToHeadHistory, matchContext, matchGoals, topScorers,
  teamScorers, teamInfo, weekProgram, LEAGUE_NOTE,
} from "../league.js";
import { h, crest, modal, icon, fmtKickoff } from "./dom.js";
import { lineChart, tableView, hBars, vizBlock } from "./viz.js";
import { weekRuleText, reopenInfo } from "../lock.js";

const DAY = 86400000;
const IST = 3 * 3600000;

/** Dar yerlerde takımın kısa adı (uzun resmî adlar). Tam ad ipucunda / ekran okuyucuda. */
const SHORT = Object.freeze({
  "Amed Sportif Faaliyetler": "Amedspor",
  "İstanbul Başakşehir": "Başakşehir",
  "Corendon Alanyaspor": "Alanyaspor",
  "Çaykur Rizespor": "Rizespor",
  "Arca Çorum FK": "Çorum FK",
  "Erzurumspor FK": "Erzurumspor",
  "Gaziantep FK": "Gaziantep",
});
export const shortName = (t) => SHORT[t] || t;
const code = (t) => CLUBS[t]?.code || t;

// ---------- Tarih ve saat (İstanbul) ----------
const fmt = (opts) => { try { return new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", ...opts }); } catch { return null; } };
const HM = fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DAY_LONG = fmt({ day: "numeric", month: "long", weekday: "long" });
const DAY_SHORT = fmt({ day: "numeric", month: "short" });
const WD = fmt({ weekday: "short" });
const DATE_Y = fmt({ day: "numeric", month: "short", year: "numeric" });
const istDay = (ms) => Math.floor((ms + IST) / DAY);
/** İki an arasındaki İstanbul takvim günü farkı (23 Ara 12:00 → 15 Oca 19:00 = 23). */
export const daysUntil = (ms, now) => istDay(ms) - istDay(now);

/** "19:00" (İstanbul). */
export const hhmm = (ms) => (HM ? HM.format(new Date(ms)) : new Date(ms + IST).toISOString().slice(11, 16));

/** Saatin okunuşundaki son sözcük: 19:00 → "dokuz", 21:30 → "otuz". */
function lastWord(time) {
  const [hh, mm] = time.split(":").map(Number);
  const n = mm === 0 ? hh : mm;
  const ones = ["sıfır", "bir", "iki", "üç", "dört", "beş", "altı", "yedi", "sekiz", "dokuz"];
  const tens = ["sıfır", "on", "yirmi", "otuz", "kırk", "elli"];
  return n % 10 ? ones[n % 10] : tens[Math.floor(n / 10)];
}

/** Saatin bulunma eki: 19:00'da, 20:00'de, 18:45'te (Türkçe okunuşa göre). */
export function atSuffix(time) {
  const word = lastWord(time);
  const hard = /[çfhkpsşt]$/.test(word);
  const back = /[aıou][^aeıioöuü]*$/.test(word);
  return `'${hard ? "t" : "d"}${back ? "a" : "e"}`;
}

/** Saatin yönelme eki: 21:30'a, 20:00'ye, 19:45'e. */
export function toSuffix(time) {
  const word = lastWord(time);
  const v = /[aıou][^aeıioöuü]*$/.test(word) ? "a" : "e";
  return `'${/[aeıioöuü]$/.test(word) ? "y" : ""}${v}`;
}

/** "21:30'a kadar" / "Cmt 21:30'a kadar" (yeniden açılan maç; lock.reopenInfo). */
export const untilText = (ms, now) => `${whenShort(ms, now)}${toSuffix(hhmm(ms))} kadar`;
/** Yeniden açılan haftanın durumu (lock.reopenInfo): hepsi birlikte kapanıyorsa "22:20'ye kadar", ayrı ayrıysa "sıradaki 20:00'ye kadar". */
export const reopenText = (re, now) => `Admin açtı · ${re.next < re.until ? "sıradaki " : ""}${untilText(re.next, now)}`;
/** "19:00'dan beri" / "Cum 19:00'dan beri". */
export const sinceText = (ms, now) => `${whenShort(ms, now)}${atSuffix(hhmm(ms))}n beri`;

/** Kapanış anı kısa: bugünse "19:00", 6 gün içindeyse "Cum 19:00", uzaksa "15 Oca 19:00". */
export function whenShort(ms, now) {
  const t = hhmm(ms);
  if (istDay(ms) === istDay(now)) return t;
  if (Math.abs(ms - now) <= 6 * DAY && WD) return `${WD.format(new Date(ms))} ${t}`;
  return DAY_SHORT ? `${DAY_SHORT.format(new Date(ms))} ${t}` : t;
}

/** Mutlak an, tarih + gün + saat: "15 Oca Cum 19:00" (tarihsiz "Cum" hangi Cuma belli olmaz). */
export function whenFull(ms) {
  return `${DAY_SHORT ? `${DAY_SHORT.format(new Date(ms))} ` : ""}${WD ? `${WD.format(new Date(ms))} ` : ""}${hhmm(ms)}`;
}

/** Kalan süre: "2 g 4 sa", "1 sa 20 dk", "12 dk". */
export function closeCountdown(ms) {
  if (!(ms > 0)) return "0 dk";
  const min = Math.floor(ms / 60000);
  const d = Math.floor(min / 1440), hr = Math.floor((min % 1440) / 60), m = min % 60;
  if (d > 0) return `${d} g ${hr} sa`;
  if (hr > 0) return `${hr} sa ${m} dk`;
  return `${Math.max(1, m)} dk`;
}

/**
 * Haftanın kapanış metni (durum satırı ve program penceresi aynı sözleri kullanır). info: lock.weekCloseInfo.
 * short: dar satır (kupa çipi / admin): "Tahminler" sözü düşer. Kapanalı 6 günden çok olduysa saat yazılmaz.
 * 13. iş: "mac" kipinde (info.mode) açık haftada sıradaki maçın kapanışı: "Sıradaki maç 1 sa 20 dk sonra kapanıyor".
 * @returns {{state: "open"|"closed"|"unknown", text: (now) => string, tentative: boolean}}
 */
export function closeText(info, { short = false } = {}) {
  if (!info || info.at === null) return { state: "unknown", tentative: false, text: () => "Saat belli değil" };
  const at = Date.parse(info.at);
  const mac = info.mode === "mac";
  const lead = short ? (mac ? "Sıradaki " : "") : mac ? "Sıradaki maç " : "Tahminler ";
  if (info.closed) {
    return {
      state: "closed", tentative: false,
      text: (now) => {
        const base = short ? "Kapandı" : "Tahminler kapandı";
        return now - at > 6 * DAY ? base : `${base} · ${whenShort(at, now)}`;
      },
    };
  }
  // saat kesin değilse geri sayım yanıltır ve kapanış yalnız bir üst sınırdır: "en geç" + tarih, gün ve saat
  // (kesinleşince geri sayım). Maçların gerçek saati gelince kapanış öne kayabilir. Son 24 saatte normal geri sayım.
  const count = (now) => (at - now > 0 ? (mac && short ? `${lead}${closeCountdown(at - now)}` : `${lead}${closeCountdown(at - now)} sonra kapanıyor`)
    : mac ? `${short ? "K" : "Sıradaki maç k"}apandı` : `${short ? "K" : "Tahminler k"}apandı`);
  if (info.source === "tentative") {
    const tlead = mac ? (short ? "Sıradaki en geç" : "Sıradaki maç en geç") : short ? "En geç" : "Tahminler en geç";
    const abs = short ? `${tlead} ${DAY_SHORT ? `${DAY_SHORT.format(new Date(at))} ` : ""}${hhmm(at)}` : `${tlead} ${whenFull(at)}${atSuffix(hhmm(at))} kapanır`;
    return { state: "open", tentative: true, text: (now) => (at - now <= DAY ? count(now) : abs) };
  }
  return {
    state: "open", tentative: false,
    // dar satırda (admin, kupa çipi) maç kipi kısa: "Sıradaki 1 sa 20 dk" (375 px'te ek çiple tek satır)
    text: count,
  };
}

// ---------- Küçük parçalar ----------
const RES_WORD = { G: "galibiyet", B: "beraberlik", M: "mağlubiyet" };

/** Form kutuları: G / B / M harfi + renk (renk tek başına anlam taşımaz; harf şekildir). Eskiden yeniye. */
export function formDots(form, { label = "Son 5" } = {}) {
  if (!form || !form.length) return null;
  return h("span", { class: "fdots", role: "img", "aria-label": `${label}: ${form.map((r) => RES_WORD[r]).join(", ")}` },
    form.map((r) => h("span", { class: ["fdot", `fd-${r}`], "aria-hidden": "true" }, r)));
}

/** Tek sonuç işareti (G/B/M). */
const resMark = (r) => h("span", { class: ["fdot", `fd-${r}`], title: RES_WORD[r], "aria-label": RES_WORD[r], role: "img" }, r);

/** Takım düğmesi (arma + ad): takım penceresini açar. Ad satırı genişlemez; yalnız arma + yazı dokunma alanı. */
export function teamLink(app, team, { size = 28, cls = "team-name", label = null, vs = null } = {}) {
  return h("button", {
    type: "button", class: "team-link", "aria-label": `${team}: takım sayfası`,
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); openTeam(app, team, { vs }); },
  }, crest(team, size), h("span", { class: cls }, label ?? team));
}

/**
 * İki takımın son karşılaşmaları (headToHeadHistory). Yoksa null (blok görünmez). Özet tek satır "Son 5 maç: 3 FB · 2 ber. ·
 * 0 KAS" ("B" Beşiktaş'la karışmasın diye "ber.") ve altında liste — 9. tur: düğme yok, liste her zaman açık.
 * compact: maç kartı bağlamında (üstte ince çizgi).
 */
function h2hView(res, { compact = false } = {}) {
  if (!res || !res.matches.length) return null;
  const [a, b] = res.summary.teams;
  const sum = `Son ${res.summary.total} maç: ${res.summary.wins[a]} ${code(a)} · ${res.summary.draws} ber. · ${res.summary.wins[b]} ${code(b)}`;
  const date = (m) => {
    const t = Date.parse(`${m.date}T12:00:00Z`);
    return m.date && DATE_Y && Number.isFinite(t) ? DATE_Y.format(new Date(t)) : m.season;
  };
  const list = h("ul", { class: "h2h-list" }, res.matches.map((m) => h("li", { class: "h2h-item" },
    h("span", { class: "h2h-date" }, date(m)),
    h("span", { class: ["h2h-t", "is-home", m.winner === m.home ? "is-win" : null] }, code(m.home)),
    h("b", { class: "h2h-score" }, `${m.homeGoals}–${m.awayGoals}`),
    h("span", { class: ["h2h-t", m.winner === m.away ? "is-win" : null] }, code(m.away)),
    h("span", { class: "visually-hidden" }, m.winner ? ` ${m.winner} kazandı` : " berabere"))));
  return h("div", { class: ["h2h-hist", compact ? "is-compact" : null] }, h("p", { class: "h2h-sum" }, sum), list);
}

// ---------- Maç kartı bağlamı (açık kart; varsayılan kapalı, kart içinde açılır) ----------
/** İki takımın son 5 formu ve sırası (o haftadan önceki tabloya göre), ilk yarı skoru, son karşılaşmalar. */
export function matchContextPanel(app, week, idx, id) {
  const model = app.state.model;
  const c = matchContext(model, week, idx);
  const side = (sd) => h("div", { class: "ctx-team" },
    crest(sd.team, 22),
    h("span", { class: "ctx-name", title: sd.team }, shortName(sd.team)),
    h("span", { class: "ctx-rank", title: "Lig sırası" }, sd.rank ? `${sd.rank}.` : "–"),
    formDots(sd.form) || h("span", { class: "ctx-none" }, "maç yok"));
  const leg = c.firstLeg
    ? h("p", { class: "ctx-line" }, h("span", { class: "ctx-k" }, `İlk yarı · ${c.firstLeg.week}. hafta`),
      h("b", null, `${code(c.firstLeg.home)} ${c.firstLeg.homeGoals}–${c.firstLeg.awayGoals} ${code(c.firstLeg.away)}`))
    : null;
  return h("div", { class: "ctx", id },
    h("div", { class: "ctx-head", "aria-hidden": "true" }, h("span", null, "sıra · son 5 maç")),
    side(c.home), side(c.away),
    leg,
    h2hView(c.h2h, { compact: true }));
}

// ---------- Bitmiş maçın golleri (kart açılınca skorun altında) ----------
const KIND = { penalty: "pen.", own: "k.k." };
/**
 * İki sütun: ev solda, deplasman sağda (skor satırlarının hizasında), "23′ Oyuncu pen.". Uyarı satırı yok. Veri yoksa ya da
 * liste eksikse (9. tur: matchGoals.complete false — ücretsiz API 3-2 biten maçta 2 gol verebiliyor) null: yarım liste hiç
 * gösterilmez.
 */
export function goalList(model, week, idx) {
  const g = matchGoals(model, week, idx);
  if (!g || !g.complete) return null;
  const t = fixtureTeamsOf(model, week, idx);
  const col = (list, side) => h("ul", { class: ["goals-col", `goals-${side}`], "aria-label": t ? `${t[side]} golleri` : null },
    list.map((x) => h("li", { class: "goal" },
      h("span", { class: "goal-min" }, `${x.minute}′`),
      h("span", { class: "goal-who" }, x.player, KIND[x.kind] ? h("span", { class: "goal-kind" }, ` ${KIND[x.kind]}`) : null))));
  return h("div", { class: "goals", "aria-label": "Goller" }, col(g.home, "home"), col(g.away, "away"));
}
const fixtureTeamsOf = (model, week, idx) => {
  const f = model.fixtures?.[week]?.[idx];
  return f?.home && f?.away ? { home: f.home, away: f.away } : null;
};

// ---------- Takım penceresi ----------
/** Takımın sonraki (oynanmamış) rakibi; yoksa son rakibi. */
function nextOpponent(fixtures, fromWeek) {
  return fixtures.find((f) => !f.played && !f.postponed && f.week >= fromWeek)?.opponent
    || [...fixtures].reverse().find((f) => f.played)?.opponent || null;
}

function fixtureRow(f, cur, now) {
  let right;
  if (f.played) {
    right = h("span", { class: "fx-res" }, resMark(f.result), h("b", { class: "fx-score" }, `${f.score.gf}–${f.score.ga}`));
  } else if (f.postponed) {
    right = h("span", { class: "tag tag-warn" }, "Ertelendi");
  } else if (f.kickoff) {
    // saati belli olmayan maçta yalnız tarih ("17 Oca Paz"); açıklama satır satır tekrar etmez (ekran okuyucuya söylenir)
    right = h("span", { class: ["fx-when", f.tentative ? "is-tent" : null], title: f.tentative ? "Saat belli değil" : null },
      fmtKickoff(f.kickoff, now, { tentative: f.tentative }),
      f.tentative ? h("span", { class: "visually-hidden" }, ", saat belli değil") : null);
  } else {
    right = h("span", { class: "fx-when" }, "–");
  }
  return h("li", { class: ["fx", f.week === cur ? "is-cur" : null, f.played ? "is-played" : null] },
    h("span", { class: "fx-w" }, String(f.week)),
    h("span", { class: "fx-v", title: f.venue === "home" ? "İç saha" : "Deplasman" }, f.venue === "home" ? "ev" : "dep"),
    crest(f.opponent, 22),
    h("span", { class: "fx-opp", title: f.opponent }, shortName(f.opponent)),
    right,
    f.week === cur ? h("span", { class: "visually-hidden" }, " (bu hafta)") : null);
}

/** Küçük bölüm başlığı + isteğe bağlı sağ öğe. */
const sheetHead = (title, sub, right = null) => h("div", { class: "sheet-head" },
  h("h3", { class: "sheet-k" }, title, sub ? h("span", { class: "panel-sub" }, ` · ${sub}`) : null), right);

/** Sıra grafiği (tek çizgi; 1. üstte). "Tablo" düğmesi yerinde tabloya çevirir (pencere yeniden çizilmez). */
function rankBlock(team, hist) {
  if (hist.length < 2) return null;
  const xs = hist.map((x) => x.week);
  const values = hist.map((x) => x.rank);
  const last = hist[hist.length - 1];
  const chart = () => lineChart({
    xs, invert: true, yMin: 1, yMax: 18, yTicks: [1, 6, 12, 18], height: 140,
    aria: `${team} hafta hafta lig sırası: ${last.week}. hafta sonunda ${last.rank}.`,
    series: [{ key: "r", label: "", color: "var(--viz-bar)", values, emph: true, endLabel: `${last.rank}.` }],
    tipTitle: (k) => `${xs[k]}. hafta`,
    tipRows: (k) => [{ value: `${hist[k].rank}.`, label: `sıra · ${hist[k].points} puan`, emph: true }],
  });
  const table = () => tableView(["Hafta", "Sıra", "Puan"], hist.map((x) => [`${x.week}.`, `${x.rank}.`, String(x.points)]), `${team} sıra geçmişi`);
  const box = h("div", { class: "sheet-chart" }, chart());
  let asTable = false;
  const btn = h("button", {
    type: "button", class: "viz-tbtn", "aria-pressed": "false",
    onclick: () => {
      asTable = !asTable;
      btn.textContent = asTable ? "Grafiğe çevir" : "Tabloya çevir";
      btn.setAttribute("aria-pressed", asTable ? "true" : "false");
      btn.classList.toggle("is-on", asTable);
      box.replaceChildren(asTable ? table() : chart());
    },
  }, "Tabloya çevir");
  return h("section", { class: "sheet-sec" }, sheetHead("Sıra", "hafta hafta", btn), box);
}

/** Takımın golcüleri: hepsi (9. tur: "Tümü" yok). Veri yoksa null. */
function scorersBlock(model, team) {
  const sc = teamScorers(model, team, 0);
  if (!sc.rows.length) return null;
  const max = sc.rows[0].goals;
  return h("section", { class: "sheet-sec" }, sheetHead("Golcüler", `${sc.total} gol`),
    hBars(sc.rows.map((r) => ({ label: h("span", { class: "sc-name", title: r.player }, r.player), value: r.goals, text: String(r.goals) })), { max, labelW: 150, inline: true }));
}

/**
 * Takım penceresi (alttan açılır, tek seviye, TEK kaydırma — iç kaydırma yok). 9. tur: göster/gizle düğmesi yok, her şey
 * açık: başlık (arma, sıra, puan, G-B-M ve goller, son 5 form) + stadyum satırı, 34 maçlık fikstür, sıra grafiği, golcüler,
 * son karşılaşmalar. Pencere fikstürde bu haftaya kaydırılmış açılır (başlık yapışık kalır).
 */
export function openTeam(app, team, { vs = null } = {}) {
  const model = app.state.model;
  const now = app.now();
  const table = leagueTable(model);
  const row = table.played ? teamRow(table, team) : null;
  const info = teamInfo(team);
  const fixtures = teamFixtures(model, team);
  const cur = typeof app.thisWeek === "function" ? app.thisWeek() : app.state.week;
  const rival = vs && vs !== team ? vs : nextOpponent(fixtures, cur);
  const infoText = [shortName(team) !== team ? team : null, info?.stadium, info?.founded ? `kuruluş ${info.founded}` : null]
    .filter(Boolean).join(" · ");

  const head = h("div", { class: "sheet-top" },
    crest(team, 52),
    h("div", { class: "sheet-top-text" },
      row
        ? h("p", { class: "sheet-rank" }, h("b", null, `${row.rank}.`), ` sıra · ${row.points} puan`)
        : h("p", { class: "sheet-rank" }, "Henüz maç yok"),
      row ? h("p", { class: "sheet-sub sheet-rec" }, `${row.won} G · ${row.drawn} B · ${row.lost} M · goller ${row.gf}–${row.ga}`,
        h("span", { class: "visually-hidden" }, `, ${row.played} maç`)) : null,
      row && row.form.length ? h("p", { class: "sheet-form" }, formDots(row.form), h("span", { class: "sheet-sub" }, "son 5")) : null));

  const list = h("ol", { class: "fx-list", "aria-label": `${team} fikstürü` }, fixtures.map((f) => fixtureRow(f, cur, now)));
  const fxSec = h("section", { class: "sheet-sec" }, sheetHead("Fikstür", `${fixtures.length} maç`), h("div", { class: "fx-box" }, list));
  const h2h = rival ? h2hView(headToHeadHistory(model, team, rival, { limit: 5 })) : null;

  const body = h("div", { class: "team-sheet" }, ...[
    head,
    infoText ? h("p", { class: "sheet-info" }, infoText) : null,
    fxSec,
    rankBlock(team, positionHistory(model, team)),
    scorersBlock(model, team),
    h2h ? h("section", { class: "sheet-sec" }, sheetHead("Son karşılaşmalar", shortName(rival)), h2h) : null,
  ].filter(Boolean));
  modal({ title: shortName(team), body, dismissable: true, wide: true });
  scrollToWeek(body, list);
}

/** Pencere açılınca fikstürde bu haftanın satırı görünsün (bir önceki maç da üstünde). */
function scrollToWeek(body, list) {
  requestAnimationFrame(() => {
    const box = body.closest(".modal");
    const rowEl = list.querySelector(".fx.is-cur") || list.querySelector(".fx:not(.is-played)");
    if (!box || !rowEl) return;
    const prev = rowEl.previousElementSibling || rowEl;
    const head = box.querySelector(".modal-head");
    const top = prev.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - (head ? head.offsetHeight : 0) - 8;
    if (top > 0) box.scrollTop = top;
  });
}

// ---------- Puan > Süper Lig ----------
const VENUES = [
  { id: "all", label: "Genel" },
  { id: "home", label: "İç saha" },
  { id: "away", label: "Deplasman" },
];

const sign = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

/**
 * Süper Lig puan durumu: Genel · İç saha · Deplasman seçici; altında (genelde) Avrupa / düşme açıklaması ve "?" (eşitlik
 * notu, dokununca açılır). Satır: sıra, arma + kısa ad, AV, P (yatay kaydırma yok); O sütunu yalnız iç saha / deplasman
 * görünümünde (genelde herkes aynı maçı oynamıştır). G-B-M, goller ve son 5 form takım penceresinde: satıra dokununca
 * doğrudan o açılır. İlk 4 (Avrupa) ve son N (düşme, relegation_count) ince sol kenar.
 */
export function leagueSection(app) {
  const { state } = app;
  const model = state.model;
  const venue = VENUES.some((v) => v.id === state.ligVenue) ? state.ligVenue : "all";
  const t = leagueTable(model, { venue });
  const wrap = h("div", { class: "lig" });
  wrap.append(h("div", { class: "lig-top" },
    h("div", { class: "mseg", role: "group", "aria-label": "Tablo türü" },
      VENUES.map((v) => h("button", {
        type: "button", class: ["mseg-btn", venue === v.id ? "is-on" : null], "aria-pressed": venue === v.id ? "true" : "false",
        onclick: () => { if (state.ligVenue !== v.id) { state.ligVenue = v.id; app.render(); } },
      }, v.label)))));
  if (!t.played) {
    wrap.append(h("div", { class: "empty empty-sm" }, "Henüz oynanan maç yok."));
    return wrap;
  }
  const zones = venue === "all";
  const noteOn = !!state.ligNote;
  wrap.append(h("div", { class: "fine legend lg-legend" },
    zones ? [h("span", { class: "lg-key is-top4", "aria-hidden": "true" }), h("span", null, "İlk 4 · Avrupa"),
      h("span", { class: "lg-key is-relegated", "aria-hidden": "true" }), h("span", null, `Son ${t.relegation} · düşme`)] : null,
    h("button", {
      type: "button", class: ["lg-help", noteOn ? "is-on" : null], "aria-expanded": noteOn ? "true" : "false",
      "aria-label": "Sıralama notu", title: "Sıralama notu",
      onclick: () => { state.ligNote = !noteOn; app.render(); },
    }, h("span", { "aria-hidden": "true" }, "?"))));
  if (noteOn) wrap.append(h("p", { class: "fine lg-note" }, LEAGUE_NOTE));
  const showPlayed = !zones;
  const table = h("div", { class: ["table", "lg-table", showPlayed ? "has-played" : null] },
    h("div", { class: "lrow lhead", "aria-hidden": "true" },
      h("span", { class: "l-rank" }, "#"), h("span", { class: "l-team" }, "Takım"),
      showPlayed ? h("span", { class: "l-num" }, "O") : null,
      h("span", { class: "l-num l-av" }, "AV"), h("span", { class: "l-pts" }, "P")));
  for (const r of t.rows) {
    const zone = zones ? r.zone : null;
    table.append(h("button", {
      type: "button",
      class: ["lrow", zone ? `is-${zone}` : null],
      "aria-haspopup": "dialog",
      "aria-label": `${r.rank}. ${r.team}, ${r.played} maç, averaj ${sign(r.gd)}, ${r.points} puan${zone === "top4" ? ", Avrupa" : zone === "relegated" ? ", düşme hattı" : ""}. Takım sayfası`,
      onclick: () => openTeam(app, r.team),
    },
      h("span", { class: "l-rank" }, String(r.rank)),
      h("span", { class: "l-team" }, crest(r.team, 22), h("span", { class: "l-name" }, shortName(r.team)), h("span", { class: "row-chev", "aria-hidden": "true" })),
      showPlayed ? h("span", { class: "l-num" }, String(r.played)) : null,
      h("span", { class: "l-num l-av" }, sign(r.gd)),
      h("span", { class: "l-pts" }, String(r.points))));
  }
  wrap.append(table);
  return wrap;
}

// ---------- Hafta programı (Tahmin > durum satırı) ----------
function dayTitle(date) {
  const t = Date.parse(`${date}T12:00:00Z`);
  return DAY_LONG && Number.isFinite(t) ? DAY_LONG.format(new Date(t)) : date;
}

function programRow(m) {
  let time;
  if (m.postponed) time = h("span", { class: "tag tag-warn" }, "Ert.");
  else if (m.tentative || !m.kickoff) time = h("span", { class: "pg-time is-tent", title: "Saat belli değil" }, "–");
  else time = h("span", { class: "pg-time" }, hhmm(Date.parse(m.kickoff)));
  return h("li", { class: ["pg-row", m.played ? "is-played" : null] },
    time,
    h("span", { class: "pg-team is-home" }, h("span", { class: "pg-name", title: m.home }, shortName(m.home)), crest(m.home, 20)),
    h("b", { class: "pg-mid" }, m.score ? `${m.score.home}–${m.score.away}` : "–"),
    h("span", { class: "pg-team" }, crest(m.away, 20), h("span", { class: "pg-name", title: m.away }, shortName(m.away))));
}

/** Haftanın programı: gün gün liste ve kapanış saati (lock.weekCloseInfo; league.weekProgram). */
export function openWeekProgram(app, week, { progress = null } = {}) {
  const now = app.now();
  const p = weekProgram(app.state.model, week, now);
  const ct = closeText(p.close);
  const re = reopenInfo(app.state.model, week, now);
  let closeLine;
  if (re) closeLine = reopenText(re, now);
  else if (ct.state === "open") {
    const at = Date.parse(p.close.at);
    const abs = whenFull(at);
    const mac = p.close.mode === "mac";
    closeLine = ct.tentative
      ? `Saatler belli değil · ${mac ? "sıradaki maç" : "tahminler"} en geç ${abs}${atSuffix(hhmm(at))} kapanır`
      : `${mac ? "Sıradaki maç" : "Tahminler"} ${abs}${atSuffix(hhmm(at))} kapanıyor`;
  } else closeLine = ct.state === "closed" ? ct.text(now) : "Kapanış saati belli değil";
  // tahmin ilerlemesi (durum satırındaki ayrı çip yerine burada): "Tahminin: 5/9 · 4 eksik" / "Tahminin: 9/9 tamam"
  const prog = typeof progress === "function" ? progress() : null;
  const body = h("div", { class: "program" },
    h("p", { class: ["pg-close", re || ct.state === "open" ? "is-open" : null] },
      icon(re ? "unlock" : ct.state === "closed" ? "lock" : "season", 18), h("span", null, closeLine)),
    prog ? h("p", { class: ["pg-prog", prog.done === prog.total ? "is-full" : null] }, prog.done === prog.total ? icon("check", 16) : null,
      h("span", null, `Tahminin: ${prog.done}/${prog.total}${prog.done === prog.total ? " tamam" : ` · ${prog.total - prog.done} eksik`}`)) : null,
    p.days.map((d) => {
      const tent = d.matches.every((m) => m.tentative);
      return h("section", { class: "pg-day" },
        h("h3", { class: "pg-day-k" }, dayTitle(d.date), tent ? h("span", { class: "panel-sub" }, " · saat belli değil") : null),
        h("ul", { class: "pg-list" }, d.matches.map(programRow)));
    }),
    p.unknown.length ? h("section", { class: "pg-day" },
      h("h3", { class: "pg-day-k" }, "Saati bilinmeyen"),
      h("ul", { class: "pg-list" }, p.unknown.map(programRow))) : null,
    h("p", { class: "fine" }, weekRuleText(app.state.model, week, now)));
  modal({ title: `${week}. hafta programı`, body, dismissable: true });
}

// ---------- İstatistik > Sezon: gol krallığı ----------
/** Grafikte kaç oyuncu (tam liste "Tablo" görünümünde). */
export const TOP_SHORT = 10;
/**
 * Gol krallığı: ilk 10 (takım arması, gol sayısı + hemen yanında kısa çubuk); 9. tur: "Tümü" yok — tam liste "Tablo"
 * görünümünde (vizBlock). Alt başlık "kayıtlı goller" (ücretsiz API bazı maçlarda gollerin bir kısmını veriyor). Veri yoksa null.
 */
export function topScorersBlock(app) {
  const ts = topScorers(app.state.model, { limit: 0 });
  if (!ts.rows.length) return null;
  const max = ts.rows[0].goals;
  const chart = hBars(ts.rows.slice(0, TOP_SHORT).map((r) => ({
    label: h("span", { class: "gk-label" },
      h("span", { class: "gk-rank" }, String(r.rank)), crest(r.team, 20),
      h("span", { class: "gk-name", title: `${r.player} · ${r.team}` }, r.player)),
    value: r.goals, text: String(r.goals), title: `${r.player} · ${r.team}${r.penalties ? ` · ${r.penalties} penaltı` : ""}`,
  })), { max, labelW: 196, inline: true });
  return vizBlock(app, {
    id: "gk", cls: "gk", title: "Gol krallığı", sub: `kayıtlı goller · ${ts.total}`, chart,
    table: () => tableView(["#", "Oyuncu", "Takım", "Gol"],
      ts.rows.map((r) => [String(r.rank), r.player, shortName(r.team), String(r.goals)]), "Gol krallığı, kayıtlı goller"),
  });
}
