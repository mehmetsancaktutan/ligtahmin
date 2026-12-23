// Tahmin ekranı. Maç kartlarının üstünde en fazla 3 öğe (5. tur): hafta seçici · tek durum satırı (kilit/geri sayım,
// ilerleme, "Ben ▾" oyuncu seçici) · tek üst yuva (tek seferlik kart > bildirim kartı > ara kartı > derbi/joker satırı >
// hafta özeti > joker satırı).
// 6. tur: haftalık kilit — durum satırında TEK geri sayım ("Tahminler 1 sa 20 dk sonra kapanıyor" / "Tahminler kapandı ·
// 19:00"; lock.weekCloseInfo); dokununca haftanın programı (7. tur). Kapanmış haftada tahminsiz maç "Tahmin yok · 0".
// 7. tur: takım adına/armasına dokununca takım penceresi; açık kartta "i" ile kart içinde maç bağlamı (form, sıra, ilk
// yarı, son karşılaşmalar; kapalı yükseklik değişmez); bitmiş maç açılınca skorun altında goller.
// Bulgu düzeltmeleri (v6 incelemesi): kartlar başlama saatine göre sıralı (ertelenen sonda), kart saatinde ayın günü
// ("Pzt 21 20:00"); geri sayım çipi nötr, yalnız son 2 saatte sarı, son 30 dakikada dolu (renk aciliyeti söyler), takvim
// simgesi programı açar; tahmin ilerlemesi programda; kapanmış haftada "Kilitli" etiketi yok (üstte yazıyor, kartta kilit
// simgesi); tahminsiz maç kartta soluk "—", haftanın özeti listenin başında tek satır; bildirim kartı üst yuvada değil,
// listenin içinde (3. karttan sonra); takım adları her yerde kısa ad (lig.shortName).
// 9. tur (SPEC9 B3): kapanmış haftanın maç kartında herkesin tahmini katlı DEĞİL — skorun altında 7 küçük çip (forma + ad +
// tahmin + şekil, kendi çipin önde; ui/history.js matchChips, gizlilik stats.matchPicks). Kart açılınca goller, grup satırı ve
// tepkili liste. Kapanmış haftada "≥3 kart görünür" kuralı esner; açık haftada aynen geçerli (çip yok).
// Mini tablo hafta özetinin içine indi; oyuncu çipleri "Ben ▾" penceresine; "son giriş" bandı yalnız Puan'da.
// 4. tur: joker düğmesi, derbi etiketi, çarpanlı puan rozetleri, kilitli maçta grup satırı (1/X/2), herkesin tahmininde
// tepkiler. Puan her zaman scoring.js'ten.
// 10. tur (Mehmet, 14 Ara): derbiye joker konmaz. Derbi kartında joker yıldızı yok; düzenlenen derbi kartında yerinde derbi
// kalkanı "×2" etiketi. Eski kayıtta derbide kalan joker yok sayılır (visibleJoker null; scoring.js de çarpmaz).

import { FIXTURES, PLAYERS, MATCHES_PER_WEEK, CLUBS, isPlayer } from "../data.js";
import {
  matchKind, isComplete, weekTable, resolvedCount, pointsFor, rulesActive, jokerOf, isDerbyMatch, derbyIdxs, fixtureTeams,
  DERBY_MULT, JOKER_MULT,
} from "../scoring.js";
import {
  isLocked, isWritable, reopenUntil, reopenInfo, canSeePrediction, kickoffPassed, canSeeJoker, jokerFrozen, weekCloseInfo, isPostponed,
  closeRule, matchCloseAt,
} from "../lock.js";
import { weekSummary, crowd, winterCup, cupOpponent, missedPrediction } from "../stats.js";
import { REACTION_EMOJIS, isByAdmin } from "../store.js";
import { formatCountdown } from "../util.js";
import { h, crest, pointBadge, scoreControl, playerBadge, fmtScore, fmtKickoff, statusLabel, icon, crownMark, modal, cupMark } from "./dom.js";
import { segBar } from "./viz.js";
import { takeFresh, maybeConfetti } from "./live.js";
import { onceCard, pushCard } from "./moments.js";
import { closeText, openWeekProgram, teamLink, matchContextPanel, goalList, shortName, whenShort, whenFull, untilText, reopenText, closeCountdown, daysUntil } from "./lig.js";
import { seasonCta } from "./season.js";
import { shareCard, weekCardSpec } from "./share.js";
import { matchChips } from "./history.js";

const DAY = 86400000;
/** İlk maçı bu kadar uzaktaysa (ve önceki hafta bittiyse) üst yuvada ara kartı çıkar. */
const BREAK_MIN_MS = 6 * DAY;
/** Önceki haftanın son maçıyla bu haftanın ilk maçı arası bundan uzunsa "Devre arası", değilse "Lig arası". */
const WINTER_GAP_MS = 20 * DAY;
const OFF = new Set(["PST", "CANC"]);
const MIN = 60000;
/** Geri sayım çipinin aciliyeti: son 2 saatte "yakın" (sarı çerçeve), son 30 dakikada "acil" (dolu). Öncesi nötr. */
export const SOON_MS = 120 * MIN;
export const URGENT_MS = 30 * MIN;
export const urgency = (left) => (left <= URGENT_MS ? "urgent" : left <= SOON_MS ? "soon" : null);
/** Dar satırlarda takım adı yerine kısa kod (GS, FB...). */
const code = (t) => CLUBS[t]?.code || t;
const pairCode = (model, week, idx) => { const t = fixtureTeams(model, week, idx); return `${code(t.home)}–${code(t.away)}`; };

/**
 * Haftanın tek satırlık durum şeridi (büyük başlık yok: hafta numarası zaten şeritte seçili). İlk çip haftanın TEK kapanış
 * bilgisidir (6. tur, lock.weekCloseInfo) ve dokununca haftanın programını açar (7. tur):
 *   açık hafta "Tahminler 1 sa 20 dk sonra kapanıyor" (saat kesin değilse "Tahminler en geç 15 Oca Cum 19:00'da kapanır"),
 *   kapanmış "Tahminler kapandı · 19:00", kesinleşen "Kesinleşti". Çip nötr; son 2 saatte sarı çerçeve, son 30 dakikada dolu
 *   (urgency; her saniye yeniden değerlendirilir). Sağında takvim simgesi (programı açar). progress: () => {done, total} —
 *   tahmin ilerlemesi program penceresinde yazılır (durum satırı tek amaçlı kalsın).
 *   14. iş: admin haftayı (ya da bir maçını) yeniden açtıysa ilk çip "Admin açtı · 21:30'a kadar · 1 sa 20 dk"; maçlar ayrı ayrı
 *   kapanacaksa (saati gelen kapanır) sıradaki: "Admin açtı · sıradaki 20:00'ye kadar · 40 dk", her kartta kendi bitişi.
 *   extra: satırın sonuna eklenen öğeler (sezon tahmini / kupa çipi, "Ben ▾", salt okunur).
 *   Görünür öğe yoksa satır yer kaplamaz (is-empty; başlık ekran okuyucuda kalır).
 *   hideLock: ara kartı geri sayımı zaten gösteriyorsa kilit çipi yok. noCount: "x/9 sonuç" çipi yok (kupa çipine ya da
 *   "Ben ▾"e yer; kapanmış haftada sonuç sayısı hafta özetinde). compact: dar satır, "Tahminler" sözü düşer.
 */
export function weekHeader(app, { progress, extra, hideLock, noCount, compact } = {}) {
  const { state } = app;
  const model = state.model;
  const week = state.week;
  const now = app.now();
  const res = resolvedCount(model, week);
  const title = h("h1", { class: "visually-hidden" }, `${week}. hafta`);
  const tail = (extra || []).filter(Boolean);
  const progBtn = (cls, ...content) => h("button", {
    type: "button", class: ["chip", "chip-btn", cls], "aria-haspopup": "dialog",
    onclick: () => openWeekProgram(app, week, { progress }),
  }, content, h("span", { class: "visually-hidden" }, ". Haftanın programı"), h("span", { class: "chip-cal", "aria-hidden": "true" }, icon("calendar", 15)));
  const re = hideLock ? null : reopenInfo(model, week, now);
  if (!re && res === MATCHES_PER_WEEK) {
    return h("div", { class: "wk-status" }, title, progBtn("chip-done", icon("check", 16), "Kesinleşti"), tail);
  }
  let allLocked = true;
  for (let i = 0; i < MATCHES_PER_WEEK && allLocked; i++) allLocked = isLocked(model, week, i, now);
  const ct = closeText(weekCloseInfo(model, week, now), { short: !!compact });
  let lockLine = null;
  if (re) {
    const cd = h("span", { dataset: { countdown: "1" } });
    cd.countdownText = (t) => `${reopenText(re, t)}${re.next > t ? ` · ${closeCountdown(re.next - t).replace(/ /g, "\u00a0")}` : ""}`;
    cd.textContent = cd.countdownText(now);
    lockLine = progBtn("chip-open chip-reopen", icon("unlock", 15), cd);
    cd.countdownState = (t) => {
      const u = urgency(re.next - t);
      lockLine.classList.toggle("is-soon", u === "soon");
      lockLine.classList.toggle("is-urgent", u === "urgent");
    };
    cd.countdownState(now);
  } else if (!hideLock) {
    if (ct.state === "closed" || allLocked) {
      lockLine = progBtn("chip-locked", icon("lock", 15), h("span", null, ct.state === "closed" ? ct.text(now) : "Tahminler kapandı"));
    } else if (ct.state === "open") {
      const cd = h("span", { dataset: { countdown: "1" } }, ct.text(now));
      cd.countdownText = ct.text;
      lockLine = progBtn("chip-open", h("span", { class: "chip-dot", "aria-hidden": "true" }), cd);
      // saati kesin olmayan haftada da: son 24 saatte metin geri sayıma döner (lig.closeText), renk aynı eşiklerle
      const at = Date.parse(weekCloseInfo(model, week, now).at);
      const paint = (t) => {
        const u = urgency(at - t);
        lockLine.classList.toggle("is-soon", u === "soon");
        lockLine.classList.toggle("is-urgent", u === "urgent");
      };
      cd.countdownState = paint;
      paint(now);
    } else {
      lockLine = progBtn("chip-muted", "Saat belli değil");
    }
  }
  const count = res > 0 && !noCount;
  return h("div", { class: ["wk-status", !lockLine && !count && !tail.length ? "is-empty" : null] }, title,
    lockLine,
    count ? h("span", { class: "chip chip-muted" }, `${res}/9 sonuç`) : null,
    tail);
}

/** Kartın üst satırı: başlama saati + küçük durum etiketi. Sağ taraf (tahminin, puan) kartta eklenir. */
export function matchMeta(app, week, idx, locked, actual, extra = null) {
  const f = app.state.model.fixtures?.[week]?.[idx];
  const day = f?.kickoff ? fmtKickoff(f.kickoff, app.now(), { tentative: !!f.tentative, withDate: true }) : "";
  const when = day && f.tentative ? `${day} · saat belli değil` : day;
  let label = statusLabel(f?.status);
  // sonuçlu maçta "Bitti" yazılmaz (skor zaten görünür; meta satırı kısa kalsın)
  if (actual && label === "Bitti") label = null;
  if (!label && !actual && f?.kickoff && !f.tentative && kickoffPassed(app.state.model, week, idx, app.now())) label = "Başladı";
  const tags = (extra || []).filter(Boolean);
  const cls = label === "Ertelendi" || label === "İptal" ? "tag-warn" : label ? "tag-live" : null;
  return h("span", { class: "match-meta" },
    h("span", { class: "match-when" },
      h("span", { class: "match-time" }, when || (locked ? "" : "Saat belli değil")),
      label ? h("span", { class: ["tag", cls] }, label) : null,
      tags));
}

/** Takım satırının solundaki 3 px kulüp rengi (css .mrow::before): c1 üstte, c2 altta; koyu renkte ince açık çizgi. */
function clubBar(team) {
  const c = CLUBS[team];
  if (!c?.c1 || !c?.c2) return null;
  const dark = [c.c1, c.c2].some((x) => {
    const n = parseInt(x.slice(1), 16);
    return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 64;
  });
  return { "--club": `linear-gradient(${c.c1} 50%, ${c.c2} 50%)`, "--club-ring": dark ? "var(--line-strong)" : "transparent" };
}

/**
 * İki takım satırı (canlı skor listelerindeki gibi alt alta): arma · ad · sağda skor ya da −/+.
 * right: [ev için öğe, deplasman için öğe] (null olabilir). app verilirse arma + ad takım penceresini açan düğmedir
 * (yalnız yazının genişliği kadar; satırın geri kalanı kartın kendi dokunuşunda kalır).
 */
export function teamRows(home, away, right = [null, null], app = null) {
  // takım adı her yerde kısa ad (tablo, program ve fikstürle aynı); tam ad ipucunda / ekran okuyucuda
  const row = (name, side, cell, other) => h("span", { class: ["mrow", `mrow-${side}`, app ? "has-link" : null], style: clubBar(name) },
    app ? teamLink(app, name, { vs: other, label: shortName(name) })
      : [crest(name, 28), h("span", { class: "team-name", title: shortName(name) !== name ? name : null }, shortName(name))],
    cell ? h("span", { class: "mrow-cell" }, cell) : null);
  return h("span", { class: "match-teams" }, row(home, "home", right[0], away), row(away, "away", right[1], home));
}

/** Gerçek skorun tek hanesi (skorbord). */
export function scoreCell(v, flip = false) {
  const empty = v === null || v === undefined;
  return h("span", { class: ["bcell", empty ? "is-empty" : null, flip && !empty ? "flip" : null] }, empty ? "–" : String(v));
}

/**
 * Tek çarpan etiketi: derbi kalkanı ya da joker yıldızı (ikisi birden olmaz: derbiye joker konmaz, çarpan en çok ×2).
 * Joker yıldızın yanında "×2". Derbi meta satırında küçük simge (çerçeve ve bant zaten derbi diyor; "×2" puan rozetinde);
 * withX: düzenlenen derbi kartında joker yıldızının yerinde kalkan + "×2".
 */
function multTag(derby, joker, withX = false) {
  if (!derby && !joker) return null;
  const label = derby ? `Derbi: puan ×${DERBY_MULT} · joker konmaz` : `Joker: puan ×${JOKER_MULT}`;
  return h("span", { class: ["tag", derby ? "tag-derby" : "tag-joker", withX && derby ? "tag-derby-x" : null], title: label, role: "img", "aria-label": label },
    derby ? icon("derby", 13) : icon("star", 13, "ico-fill"),
    !derby || withX ? h("span", { "aria-hidden": "true" }, `×${derby ? DERBY_MULT : JOKER_MULT}`) : null);
}

/**
 * Bu oyuncunun bu haftaki jokeri, görüntüleyen görebiliyorsa (kilit kuralı lock.js canSeeJoker).
 * Eski kayıtta derbide kalan joker geçersiz (scoring.js çarpmaz): null döner, oyuncu jokerini başka maça koyabilir.
 */
function visibleJoker(app, owner, week) {
  const { state } = app;
  if (!isPlayer(owner) || !rulesActive(state.model, week)) return null;
  if (!canSeeJoker(state.model, state.me, owner, week, app.now(), app.isAdmin())) return null;
  const j = jokerOf(state.model, owner, week);
  return j !== null && isDerbyMatch(state.model, week, j) ? null : j;
}

/** Tepki sayıları (küçük) — {emoji: sayı, mine?}. */
function reactionCounts(rx) {
  if (!rx) return null;
  const items = REACTION_EMOJIS.filter((e) => rx[e] > 0);
  if (!items.length) return null;
  return h("span", { class: "rx-counts", "aria-label": items.map((e) => `${e} ${rx[e]}`).join(", ") },
    items.map((e) => h("span", { class: ["rx-count", rx.mine === e ? "is-mine" : null] }, e, h("b", null, String(rx[e])))));
}

/** Kilitli maçta herkesin tahmini (oyuncu başına satır) + tepkiler (kendi tahminine tepki yok; yalnız kilitli maçta). */
function everyoneList(app, week, idx, actual, locked) {
  const { state } = app;
  const rows = [];
  const rxWeek = locked ? state.reactions?.[week] : null;
  const canReact = locked && isPlayer(state.me) && !app.readOnly() && typeof state.store?.setReaction === "function";
  for (const p of PLAYERS) {
    if (!canSeePrediction(state.model, state.me, p, week, idx, app.now(), app.isAdmin())) continue;
    const pred = state.model.predictions[p]?.[week]?.[idx] || null;
    const kind = matchKind(pred, actual);
    // kapanmış haftada tahmini olmayan ya da yarım: "Tahmin yok · 0" (nötr, soluk; puanlama scoring.js'te zaten 0)
    const missed = missedPrediction(state.model, p, week, idx, app.now());
    const pf = actual ? pointsFor(state.model, p, week, idx) : null;
    const joker = visibleJoker(app, p, week) === idx;
    const rx = rxWeek?.[idx]?.[p] || null;
    const key = `${week}:${idx}:${p}`;
    const open = state.reactOpen === key;
    const reactBtn = canReact && p !== state.me && isComplete(pred)
      ? h("button", {
        type: "button", class: ["rx-btn", open ? "is-open" : null, rx?.mine ? "has-mine" : null],
        "aria-label": `${p} tahminine tepki`, "aria-expanded": open ? "true" : "false",
        onclick: (e) => { e.preventDefault(); e.stopPropagation(); state.reactOpen = open ? null : key; app.render(); },
      }, h("span", { class: "rx-btn-v" }, rx?.mine ? h("span", { class: "rx-mine" }, rx.mine) : icon("react", 18)))
      : null;
    // açık tepsi satırın üstüne katman olarak açılır (liste aşağı itilmez)
    const tray = open && reactBtn
      ? h("div", { class: "rx-pick", role: "group", "aria-label": `${p} tahminine tepki seç` },
        REACTION_EMOJIS.map((e) => h("button", {
          type: "button", class: ["rx-emoji", rx?.mine === e ? "is-mine" : null], "aria-pressed": rx?.mine === e ? "true" : "false",
          "aria-label": rx?.mine === e ? `${e} tepkisini kaldır` : `${e} tepkisi ver`,
          onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); state.reactOpen = null; app.setReaction(p, week, idx, rx?.mine === e ? null : e); },
        }, e)),
        h("button", {
          type: "button", class: "rx-emoji rx-close", "aria-label": "Kapat",
          onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); state.reactOpen = null; app.render(); },
        }, icon("close", 18)))
      : null;
    rows.push(h("li", { class: ["pick", kind ? `pick-${kind}` : null, missed && !missed.half ? "pick-none" : null, p === state.me ? "is-me" : null, tray ? "is-rx-open" : null] },
      playerBadge(p),
      h("span", { class: "pick-name" }, p === state.me ? "Ben" : p,
        joker ? h("span", { class: "pick-joker", title: "Joker", "aria-label": "Joker" }, icon("star", 12, "ico-fill")) : null,
        pred && isByAdmin(state.model, p, week, idx) ? h("span", { class: "by-admin", title: "Admin girdi", "aria-label": "Admin girdi" }, "admin") : null),
      h("span", { class: "pick-score" }, pred ? fmtScore(pred) : missed ? "Tahmin yok" : "—"),
      kind && kind !== "none" ? pointBadge(kind, { small: true, points: pf?.points, mult: pf?.mult })
        : missed ? h("span", { class: "visually-hidden" }, ", 0 puan") : h("span"),
      reactionCounts(rx) || h("span"),
      reactBtn || h("span"),
      tray));
  }
  return rows.length ? h("ul", { class: ["pick-list", locked ? "pick-list-rx" : null] }, rows) : null;
}

/** Kilitli maçta grubun 1/X/2 dağılımı (stats.crowd; kilitsizken null döner, hiç gösterilmez). Yüzdeler çubuğun içinde, altında tek satır. */
function crowdRow(c) {
  if (!c || !c.predictors || !c.pct) return null;
  const pct = { home: c.pct.home, draw: c.pct.draw, away: c.pct.away };
  const parts = [["1", "home"], ["X", "draw"], ["2", "away"]].map(([label, k]) => ({
    label, value: c.counts[k], color: `var(--mix-${k})`, ink: `var(--mix-${k}-ink)`, text: `${label} %${pct[k]}`,
  }));
  // herkes farklı skor yazdıysa (en yüksek tekrar 1) "en sık" anlamsız: yalnız taraf sayısı
  const top = c.topScore && c.topScore.count > 1 ? (c.topScore.tied ? `En sık ${c.topScore.score} (eşit)` : `Çoğunluk ${c.topScore.score}`) : "";
  const res = c.result;
  const known = res ? `${res.correct}/${c.predictors} taraf${res.exactCount ? `, ${res.exactCount} tam` : ""}` : "";
  return h("div", { class: "crowd" },
    segBar(parts, { tall: true, label: "Grubun tahmini" }),
    !top && !known ? null : h("p", { class: ["crowd-line", res ? (res.majorityKnew ? "is-yes" : "is-no") : null] },
      res ? icon(res.majorityKnew ? "check" : "close", 14) : null,
      h("span", null, [top, known].filter(Boolean).join(" · "))));
}

/** Maç bağlamı düğmesi + kart içinde açılan panel (açık/kapalı durumu yeniden çizimde korunur; açıp kapamak çizmez). */
function addContext(app, card, meta, week, idx, before) {
  const { state } = app;
  const open = (state.ctxOpen ??= new Set());
  const key = `${week}:${idx}`;
  const id = `ctx-${week}-${idx}`;
  let panel = null;
  const btn = h("button", {
    type: "button", class: "ctx-btn", "aria-controls": id,
    "aria-label": "Maç bilgisi: form, sıra, son karşılaşmalar", title: "Maç bilgisi",
    onclick: (e) => { e.preventDefault(); set(!panel); },
  }, h("span", { class: "ctx-i", "aria-hidden": "true" }, "i"));
  const set = (on) => {
    if (on && !panel) { panel = matchContextPanel(app, week, idx, id); card.insertBefore(panel, before); open.add(key); }
    if (!on && panel) { panel.remove(); panel = null; open.delete(key); }
    btn.setAttribute("aria-expanded", on ? "true" : "false");
    btn.classList.toggle("is-on", on);
    card.classList.toggle("has-ctx", on);
  };
  meta.querySelector(".match-when")?.append(btn);
  set(open.has(key));
}

/**
 * 13. iş, "mac" kipi: açık kartın meta satırında o maçın kapanışı ("kapanış 15:30"; başka gündeyse "kapanış Cum 19:00").
 * Saat kesin değilse, kapanış maç saatiyse (0 dk) ya da hafta kipindeyse yok (durum satırı yeter).
 */
export function matchCloseNote(model, week, idx, locked) {
  if (locked || closeRule(model).mode !== "mac") return null;
  const f = model.fixtures?.[week]?.[idx];
  const ko = f?.kickoff && !f.tentative ? Date.parse(f.kickoff) : NaN;
  const at = matchCloseAt(model, week, idx);
  if (!Number.isFinite(ko) || at === null || at === ko) return null;
  return `kapanış ${whenShort(at, ko)}`;
}

function matchCard(app, week, idx, ctx) {
  const { state } = app;
  const model = state.model;
  const fx = model.fixtures?.[week]?.[idx];
  const [home, away] = fx ? [fx.home, fx.away] : FIXTURES[week - 1][idx];
  const actualRaw = model.results[week]?.[idx] || null;
  const actual = isComplete(actualRaw) ? actualRaw : null;
  const locked = isLocked(model, week, idx, app.now());
  const owner = ctx.owner;
  const visible = owner ? canSeePrediction(model, state.me, owner, week, idx, app.now(), app.isAdmin()) : false;
  // 14. iş: admin yeniden açtıysa kilitli maç da düzenlenir (herkesin tahmini görünür kalır)
  const editable = ctx.editable && isWritable(model, week, idx, app.now());
  const until = locked ? reopenUntil(model, week, idx, app.now()) : null;
  const saved = owner ? model.predictions[owner]?.[week]?.[idx] || null : null;
  const mineLabel = owner === state.me ? "Tahminin" : owner;
  const rules = rulesActive(model, week);
  const derby = rules && isDerbyMatch(model, week, idx);
  const isJoker = ctx.joker === idx && !derby;   // derbiye joker konmaz (visibleJoker zaten derbide null)
  const fresh = !!actual && takeFresh(week, idx);

  const warn = h("p", { class: "card-warn", role: "status" });
  // düzenlenen derbi kartında kalkan meta satırında değil, joker yıldızının yerinde ("×2" ile)
  const closeNote = until !== null ? (ctx.reopenSplit ? untilText(until, app.now()) : null) : matchCloseNote(model, week, idx, locked);
  const meta = matchMeta(app, week, idx, locked, actual, [multTag(derby && !editable, isJoker && !editable),
    closeNote ? h("span", { class: "match-close" }, closeNote) : null]);
  const side = h("span", { class: "match-mine" });
  meta.append(side);

  let rows;
  if (editable) {
    const e = app.draftEntry(idx) || { home: null, away: null };
    const onSide = (s) => (v) => { app.setDraftSide(idx, s, v); updateWarn(); ctx.onChange?.(); };
    rows = teamRows(home, away, [
      scoreControl({ value: e.home, label: `${home} golü`, onChange: onSide("home") }),
      scoreControl({ value: e.away, label: `${away} golü`, onChange: onSide("away") }),
    ], app);
    if (actualRaw) side.append(h("span", { class: "tag" }, `Sonuç ${fmtScore(actualRaw)}`));
    // joker: haftada tek, derbi olmayan maça; başka maça dokununca taşınır, aynı maça dokununca kalkar. Joker maçı
    // kilitlenince donar. Derbi kartında yıldız yok: yerinde derbi kalkanı "×2" (derbi zaten ×2, joker konmaz).
    if (derby) {
      side.append(multTag(true, false, true));
    } else if (ctx.jokerOpen && (!ctx.jokerFrozen || isJoker)) {
      side.append(h("button", {
        type: "button", class: ["joker-btn", isJoker ? "is-on" : null], "aria-pressed": isJoker ? "true" : "false",
        "aria-label": isJoker ? `Joker bu maçta (×${JOKER_MULT}). Kaldırmak için dokun.` : `Jokeri bu maça koy (puan ×${JOKER_MULT})`,
        title: isJoker ? `Joker bu maçta: puan ×${JOKER_MULT}` : `Joker: haftada 1 maça puan ×${JOKER_MULT} (derbi hariç)`,
        onclick: () => app.setJoker(week, isJoker ? null : idx),
      }, icon("star", 20, isJoker ? "ico-fill" : null)));
    }
  } else {
    // büyük rakamlar her zaman GERÇEK skordur; oyuncunun tahmini sağ üstte küçük yazı
    rows = teamRows(home, away, actualRaw ? [scoreCell(actualRaw.home, fresh), scoreCell(actualRaw.away, fresh)] : [null, null], app);
    if (owner && visible) {
      if (saved) {
        // çarpan etiketi varken "Tahminin" sözü yalnız ekran okuyucuya: meta satırı tek satırda kalsın (kart büyümesin)
        const tagged = derby || isJoker;
        side.append(h("span", { class: "mine-text" }, h("span", { class: tagged ? "visually-hidden" : null }, `${mineLabel} `), h("b", null, fmtScore(saved))));
        if (actual) {
          const pf = pointsFor(model, owner, week, idx);
          side.append(pointBadge(matchKind(saved, actual), { pop: fresh, points: pf?.points, mult: pf?.mult }));
        } else if (locked) side.append(icon("lock", 15));
      } else if (missedPrediction(model, owner, week, idx, app.now())) {
        // kapanmış haftada tahminsiz maç = 0 puan: kartta yalnız soluk "—" (haftanın toplamı listenin başında tek satır)
        side.append(h("span", { class: "mine-text mine-none", title: "Tahmin yok: 0 puan" },
          h("span", { class: "visually-hidden" }, `${owner === state.me ? "Tahmin yok" : `${owner}: tahmin yok`}, 0 puan`),
          h("span", { "aria-hidden": "true" }, "—")));
        if (!actual) side.append(icon("lock", 15));
      } else if (locked && !actual) side.append(icon("lock", 15));
    } else if (owner) {
      side.append(icon("lock", 15), h("span", { class: "mine-text" }, "gizli"));
    }
    if (actualRaw && !actual) side.prepend(h("span", { class: "tag tag-warn" }, "Skor eksik"));
  }

  // sonuçlanmış kart isabete göre: tam skor / doğru taraf çerçevesi (tutmayan ve tahminsiz değişmez)
  const hit = !editable && actual && visible && saved ? matchKind(saved, actual) : null;
  const cls = ["match", hit === "exact" ? "is-hit-exact" : hit === "outcome" ? "is-hit-outcome" : null, editable ? "is-edit" : null, locked && !editable ? "is-locked" : null, actual ? "has-result" : null,
    derby ? "is-derby" : null, isJoker ? "is-joker" : null];
  const list = (locked || app.isAdmin()) ? everyoneList(app, week, idx, actual, locked) : null;
  // grup satırı yalnız kilitli maçta (crowd kilitsizken null döner)
  const c = crowd(model, week, idx, locked === true);
  // kapanmış hafta: herkesin tahmini skorun altında çip satırı (kapanmamış haftada matchPicks null → yok)
  // (yeniden açılıp düzenlenen kartta çip yok: giriş alanı sade kalsın, "Herkesin tahmini" altında katlı)
  const chips = locked && !editable ? matchChips(app, week, idx) : null;
  // tahminsiz oyuncunun çipi: soluk "—" (ekran okuyucuda "tahmin yok"; history.js cellLabel)
  chips?.querySelectorAll(".mp.is-empty .mp-s").forEach((el) => { el.textContent = "—"; });
  let card;
  if (list && !editable) {
    // kartın tamamı dokununca açılır; açık/kapalı durumu yeniden çizimde korunur
    const open = (state.openEveryone ??= new Set());
    const key = `${week}:${idx}`;
    meta.append(h("span", { class: "match-chev", "aria-hidden": "true" }));
    card = h("details", {
      class: [...cls, "match-fold"], open: open.has(key), dataset: { idx: String(idx) },
      ontoggle: (e) => { if (e.currentTarget.open) open.add(key); else open.delete(key); },
    },
    h("summary", { class: "match-sum", "aria-label": `${home} – ${away}: herkesin tahmini` }, meta, rows, chips),
    h("div", { class: "fold-body" }, actual ? goalList(model, week, idx) : null, crowdRow(c), list));
  } else {
    card = h("article", { class: cls, dataset: { idx: String(idx) } }, meta, rows, chips);
    if (list) card.append(h("details", { class: "everyone" }, h("summary", null, "Herkesin tahmini"), list));
  }
  card.append(warn);
  // açık kart: "i" ile kart içinde maç bağlamı (varsayılan kapalı; düğme meta satırında, kartın kapalı yüksekliği değişmez)
  if (!locked || editable) addContext(app, card, meta, week, idx, warn);
  if (fresh && owner === state.me && isPlayer(owner) && matchKind(saved, actual) === "exact") {
    // kart sayfaya girip bir kare boyandıktan sonra (sökülmüş karta konfeti eklenmez; maybeConfetti isConnected bakar)
    requestAnimationFrame(() => requestAnimationFrame(() => maybeConfetti(card, week, idx, owner)));
  }

  function updateWarn() {
    const e = editable ? app.draftEntry(idx) : saved;
    const halfE = e && (e.home === null) !== (e.away === null);
    warn.textContent = halfE
      ? (editable ? "İki skoru da gir — yarım tahmin kaydedilmez." : "Yarım tahmin — puanlanmaz.")
      : "";
    warn.hidden = !halfE;
    card.classList.toggle("is-dirty", editable && !!app.draft?.values.has(idx));
  }
  updateWarn();
  return card;
}

/**
 * Derbi/joker satırı (yalnız kuralların geçerli olduğu haftada), tek satır; takım adı yerine kısa kod (GS–FB):
 *   derbi haftasında "Derbi haftası · Jokerin: GS–FB" ya da "Derbi haftası · GS–FB · BJK–TS";
 *   derbi yoksa "Jokerin: GS–FB" ya da açık maç varken tek satır hatırlatma. j: {idx, hint} | null (yalnız kendi görünümünde).
 */
function weekNote(app, week, j) {
  const model = app.state.model;
  if (!rulesActive(model, week)) return null;
  const idxs = derbyIdxs(model, week);
  let joker = null;
  if (j && j.idx !== null) {
    const t = fixtureTeams(model, week, j.idx);
    joker = h("span", { class: "joker-line-text", title: `Joker: ${t.home} – ${t.away}` }, "Jokerin: ", h("b", null, pairCode(model, week, j.idx)));
  } else if (j && j.hint) {
    joker = h("span", { class: "joker-line-text is-hint" }, idxs.length ? "Joker seçmedin" : `Joker: haftada 1 maça ×${JOKER_MULT} · yıldıza dokun`);
  }
  if (idxs.length) {
    const full = idxs.map((i) => { const t = fixtureTeams(model, week, i); return `${t.home} – ${t.away}`; }).join(" · ");
    const games = idxs.map((i) => pairCode(model, week, i)).join(" · ");
    return h("div", { class: "derby-band", role: "note", title: `Derbi: ${full} (puan ×${DERBY_MULT} · joker konmaz)` },
      h("span", { class: "derby-mark", "aria-hidden": "true" }, icon("derby", 16, "ico-fill")),
      h("span", { class: "derby-title" }, "Derbi haftası"),
      h("span", { class: "derby-games" }, joker || games),
      h("span", { class: "visually-hidden" }, ` Derbi: ${full}, puan ×${DERBY_MULT}, joker konmaz`));
  }
  if (!joker) return null;
  return h("p", { class: ["joker-line", j.idx === null ? "is-hint" : null] }, icon("star", 15, j.idx !== null ? "ico-fill" : null), joker);
}

/** Oyuncunun bu hafta (görünen) tam bir tahmini var mı? Yoksa hafta tablosunda sırasız "—". */
const playedWeek = (model, player, week) => Object.values(model.predictions[player]?.[week] || {}).some(isComplete);

/** Haftanın tablosu: hafta özeti açılınca içinde (Tahmin ekranında kendi başına durmaz). */
function weekTableList(app, week) {
  const table = weekTable(app.state.model, week);
  if (table.resolved === 0) return null;
  const top = table.rows[0].points;
  // hiç tahmin girmeyen: puanı yine 0 (scoring.js), tabloda en sonda, sırasız ve "—"
  const rows = table.rows.map((r) => ({ ...r, out: !playedWeek(app.state.model, r.player, week) })).sort((a, b) => a.out - b.out);
  return h("div", { class: "wsum-table" },
    h("h2", { class: "wsum-k wsum-table-title" }, "Haftanın tablosu",
      table.resolved < MATCHES_PER_WEEK ? h("span", { class: "panel-sub" }, ` · ${table.resolved}/9 maç`) : null),
    h("ol", { class: "mini-list" }, rows.map((r) => h("li", {
      class: ["mini-row", r.out ? "is-out" : null, top > 0 && r.points === top ? "is-top" : null, r.player === app.state.me ? "is-me" : null],
    },
      h("span", { class: "mini-rank" }, r.out ? "" : String(r.rank)),
      playerBadge(r.player),
      h("span", { class: "mini-name" }, r.player),
      top > 0 && r.points === top ? crownMark("Haftanın birincisi") : null,
      r.out ? null : h("span", { class: "mini-stat", title: "Tam skor" }, `${r.exact} tam`),
      h("span", { class: "mini-pts" }, r.out ? [h("span", { "aria-hidden": "true" }, "—"), h("span", { class: "visually-hidden" }, "tahmin yok")] : String(r.points))))));
}

/**
 * Katlanabilir hafta özeti (stats.weekSummary), kapalıyken tek satır: birinci(ler) taçlı + senin sıran.
 * Açılınca haftanın tahmini, sürpriz maç ve haftanın tablosu.
 */
function summaryPanel(app, week) {
  const { state } = app;
  const sum = weekSummary(state.model, week);
  if (!sum) return null;
  const mine = isPlayer(state.me) ? sum.table.find((r) => r.player === state.me) : null;
  const winPts = sum.winners.length ? sum.table.find((r) => r.player === sum.winners[0]).points : 0;
  const open = (state.openSummary ??= new Set());
  const ref = (m) => `${code(m.home)} ${m.actual.home}-${m.actual.away} ${code(m.away)}`;
  const name = (p) => (p === state.me ? "Sen" : p);
  const who = (list) => (list.length <= 2 ? list.map(name).join(", ") : `${list.slice(0, 2).map(name).join(", ")} +${list.length - 2}`);
  const rows = [];
  if (sum.bestPick) {
    rows.push(h("li", { class: "wsum-row" },
      h("span", { class: "wsum-k" }, "Haftanın tahmini"),
      h("span", { class: "wsum-v" }, h("b", null, who(sum.bestPick.players)), ` · ${ref(sum.bestPick)}`)));
  }
  if (sum.surprise) {
    rows.push(h("li", { class: "wsum-row" },
      h("span", { class: "wsum-k" }, "Sürpriz"),
      h("span", { class: "wsum-v" }, `${ref(sum.surprise)} · `, h("b", null, `${sum.surprise.known}/${sum.surprise.predictors}`), " bildi")));
  }
  const table = weekTableList(app, week);
  return h("details", {
    class: ["panel", "wsum", sum.winners.length ? "is-won" : null], open: open.has(week),
    ontoggle: (e) => { if (e.currentTarget.open) open.add(week); else open.delete(week); },
  },
  h("summary", { class: "wsum-sum" },
    h("span", { class: "visually-hidden" }, sum.final ? "Hafta özeti: " : `Hafta özeti, ${sum.resolved}/9 maç: `),
    sum.winners.length
      ? h("span", { class: "wsum-win" }, crownMark("Haftanın birincisi"), h("b", null, who(sum.winners)), h("span", { class: "wsum-pts" }, ` ${winPts} p`))
      : h("span", { class: "wsum-win" }, "Puan yok"),
    mine && !sum.winners.includes(state.me) && playedWeek(state.model, state.me, week) ? h("span", { class: "wsum-me" }, `Sen ${mine.rank}.`) : null,
    // süren haftada sonuç sayısı burada (durum satırında "Ben ▾"e yer kalsın)
    !sum.final ? h("span", { class: "wsum-count", "aria-hidden": "true" }, `${sum.resolved}/9 maç`) : null,
    h("span", { class: "match-chev", "aria-hidden": "true" })),
  rows.length || table ? h("div", { class: "wsum-body" }, rows.length ? h("ul", { class: "wsum-list" }, rows) : null, table,
    h("button", {
      type: "button", class: "btn btn-small btn-ghost share-btn",
      onclick: () => shareCard(weekCardSpec(state.model, week, isPlayer(state.me) ? state.me : null), `hafta-${week}`),
    }, icon("share", 18), "Paylaş")) : null);
}

/**
 * Ara (devre arası / milli ara): haftada kilitli maç yok, önceki hafta bitti (her maçı kilitli, ertelenen/iptal sayılmaz)
 * ve ilk maç en az 6 gün sonra. Saati kesin olmayan maçlar da gün için sayılır (17+ haftalar TheSportsDB'de yer tutucu).
 * {at, tentative, gap: önceki haftanın son maçından bu yana ms | null} ya da null.
 */
export function breakInfo(model, week, now) {
  let first = null, tentative = false;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    if (isLocked(model, week, i, now)) return null;
    const f = model.fixtures?.[week]?.[i];
    const t = Date.parse(f?.kickoff ?? "");
    if (Number.isFinite(t) && (first === null || t < first)) { first = t; tentative = !!f.tentative; }
  }
  if (first === null || first - now < BREAK_MIN_MS) return null;
  let last = null;
  if (week > 1) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      const f = model.fixtures?.[week - 1]?.[i];
      if (OFF.has(f?.status)) continue;
      if (!isLocked(model, week - 1, i, now)) return null;   // önceki hafta sürüyor: ara değil, gelecek hafta
      const t = Date.parse(f?.kickoff ?? "");
      if (Number.isFinite(t) && t <= now && (last === null || t > last)) last = t;
    }
  }
  return { at: new Date(first).toISOString(), tentative, gap: last === null ? null : first - last };
}

/**
 * Ara kartı (tek kart): "Devre arası" · "17. hafta · kapanışa" · geri sayım. 6. turdan beri geri sayım haftanın KAPANIŞINA
 * (lock.weekCloseInfo; durum satırındaki kilit çipi ara boyunca gizli, tek geri sayım burada). Saat kesin değilse İstanbul
 * takvim günü sayısı. Karta dokununca haftanın programı (kapanış tarihi orada). Tarih ekran okuyucuya da yazılır. cta: sezon tahmini eksikse onun çipi kartın içinde (ayrı çip değil).
 */
function breakCard(app, week, info, cta = null, progress = null) {
  const close = weekCloseInfo(app.state.model, week, app.now());
  const target = close.at || info.at;
  const tentative = close.at ? close.tentative && close.source === "tentative" : info.tentative;
  const label = info.gap !== null && info.gap >= WINTER_GAP_MS ? "Devre arası" : "Lig arası";
  const text = (t) => {
    const left = Date.parse(target) - t;
    if (left <= 0) return close.at ? "Kapandı" : "Başlıyor";
    return tentative && left > DAY ? `${daysUntil(Date.parse(target), t)} gün` : formatCountdown(left);
  };
  const cd = h("span", { class: "break-cd", dataset: { countdown: "1" } }, text(app.now()));
  cd.countdownText = text;
  const day = close.at ? whenFull(Date.parse(target)) : fmtKickoff(target, app.now(), { tentative });
  return h("section", { class: "break-card", "aria-label": label },
    h("button", {
      type: "button", class: "break-main", "aria-haspopup": "dialog",
      "aria-label": `${label}: ${week}. hafta${close.at ? `, tahminler ${tentative ? "en geç " : ""}${day} kapanıyor` : ` ${day} başlıyor`}. Haftanın programı`,
      onclick: () => openWeekProgram(app, week, { progress }),
    },
    h("span", { class: "break-k" }, label),
    h("span", { class: "break-when" }, h("b", null, `${week}. hafta`), close.at ? " · kapanışa" : null, h("span", { class: "chip-cal", "aria-hidden": "true" }, icon("calendar", 15))),
    cd),
    cta ? h("span", { class: "break-cta" }, cta) : null);
}

/**
 * Tek üst yuva: aynı anda en fazla bir öğe. Öncelik: ara kartı > derbi/joker satırı (haftada açık maç varken) >
 * hafta özeti (sonuç varsa) > derbi/joker satırı. Tek seferlik kartlar (devre şampiyonu, 2026 karnesi; moments.js)
 * hepsinden önce. Bildirim kartı üst yuvada DEĞİL: maç listesinin içinde (renderPredict), joker satırını gizlemesin.
 * Çevrimdışı uyarısı üst şeritte.
 */
function topSlot(app, week, { brk, note, anyOpen, once, cta, progress }) {
  if (once) return once;
  if (brk) return breakCard(app, week, brk, cta, progress);
  if (note && anyOpen) return note;
  return summaryPanel(app, week) || note;
}

/**
 * Kış Kupası (18–20. hafta): durum satırında tek çip, ikon + rakip adı ("[kupa] Emre ›"); dokununca Puan > Kış Kupası.
 * Elendiyse ya da kupa haftası değilse yok.
 */
function cupChip(app, week) {
  const { state } = app;
  if (!isPlayer(state.me)) return null;
  const cup = winterCup(state.model, app.now());
  const m = cupOpponent(cup, state.me, week);
  if (!m) return null;
  const rival = m.opponent ? m.opponent.id : "?";
  const result = m.done ? (m.won ? " ✓" : " ✕") : "";
  return h("button", {
    type: "button", class: ["chip", "chip-cup", m.done ? (m.won ? "is-won" : "is-lost") : null],
    "aria-label": `Kış Kupası ${m.label}: rakibin ${rival}${m.done ? (m.won ? ", kazandın" : ", elendin") : ""}. Kupaya git`,
    onclick: () => app.openPuan("kupa"),
  }, cupMark(m.label, 16), h("span", { class: "chip-cup-name" }, `${rival}${result}`), h("span", { class: "chip-go", "aria-hidden": "true" }, "›"));
}

/** "Ben ▾": başkasının haftasına bakmak (yalnız seçim mümkünken). Başkasınınki salt okunur; düğme bunu söyler. */
function whoButton(app, owner) {
  const { state } = app;
  const mine = owner === state.me;
  return h("button", {
    type: "button", class: ["who-btn", mine ? null : "is-other"], "aria-haspopup": "dialog",
    "aria-label": mine ? "Kimin tahmini: ben. Değiştir" : `Kimin tahmini: ${owner}, salt okunur. Değiştir`,
    onclick: () => openWhoPicker(app, owner),
  }, playerBadge(owner), h("span", { class: "who-name" }, mine ? "Ben" : owner),
  !mine ? icon("lock", 13) : null,
  h("span", { class: "who-caret", "aria-hidden": "true" }));
}

function openWhoPicker(app, owner) {
  const { state } = app;
  const order = isPlayer(state.me) ? [state.me, ...PLAYERS.filter((p) => p !== state.me)] : [...PLAYERS];
  const body = h("div", { class: "who-list" }, order.map((p) => h("button", {
    type: "button", class: ["who-item", p === owner ? "is-active" : null], "aria-pressed": p === owner ? "true" : "false",
    onclick: (e) => e.currentTarget.closest(".modal").closeModal(p),
  }, playerBadge(p), h("span", { class: "who-item-name" }, p === state.me ? "Ben" : p), p === owner ? icon("check", 18) : null)));
  modal({ title: "Kimin tahmini", body }).then((p) => { if (p && p !== owner) app.setViewPlayer(p); });
}

/** Oyuncu seçici: tek satır, yatay kaydırma; "Ben" başta (İstatistik / Oyuncu'da kullanılır). */
export function playerChips(app, { value, onPick, label }) {
  const { state } = app;
  const order = isPlayer(state.me) ? [state.me, ...PLAYERS.filter((p) => p !== state.me)] : [...PLAYERS];
  const strip = h("div", { class: "pchips", role: "group", "aria-label": label },
    order.map((p) => h("button", {
      type: "button", class: ["pchip", value === p ? "is-active" : null],
      "aria-pressed": value === p ? "true" : "false",
      onclick: () => onPick(p),
    }, playerBadge(p), h("span", null, p === state.me ? "Ben" : p))));
  requestAnimationFrame(() => {
    const active = strip.querySelector(".is-active");
    if (active && active.offsetLeft + active.offsetWidth > strip.clientWidth) strip.scrollLeft = active.offsetLeft - 12;
  });
  return strip;
}

export function renderPredict(app) {
  const { state } = app;
  const week = state.week;
  const now = app.now();
  // başkasının tahmini yalnız kilitli maçta görünür: oyuncu seçici yalnız hafta tamamen kilitliyken (açık haftada
  // kilitli kart açılınca herkesin tahmini zaten görünür); admin ve oyuncu olmayan her zaman seçer
  let anyLocked = false;
  let allLocked = true;
  let anyOpen = false;      // hâlâ yazılabilen maç var (kapanmamış ya da admin yeniden açtı)
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    const l = isLocked(state.model, week, i, now);
    anyLocked ||= l;
    allLocked &&= l;
    anyOpen ||= isWritable(state.model, week, i, now);
  }
  const choose = allLocked || app.isAdmin() || !isPlayer(state.me);
  if (!choose && isPlayer(state.me)) state.viewPlayer = state.me;
  const owner = isPlayer(state.viewPlayer) ? state.viewPlayer : (isPlayer(state.me) ? state.me : PLAYERS[0]);
  state.viewPlayer = owner;
  const mine = owner === state.me;
  const editable = mine && !app.readOnly();
  if (editable) app.beginDraft("pred", owner, week);

  // ilerleme: görünen tahmin sayısı (kendi taslağın dahil). Gizli maçlar sayılmaz, sayı da sızmaz. Yalnız haftada hâlâ açık
  // maç varken; durum satırında ayrı çip değil, program penceresinde ("Tahminin: 5/9 · 4 eksik") — satır tek amaçlı kalsın.
  const visible = [...Array(MATCHES_PER_WEEK).keys()].filter((i) =>
    canSeePrediction(state.model, state.me, owner, week, i, now, app.isAdmin()));
  const countDone = () => {
    let n = 0;
    for (const i of visible) {
      const e = editable ? app.draftEntry(i) : state.model.predictions[owner]?.[week]?.[i];
      if (isComplete(e)) n++;
    }
    return n;
  };
  const progress = visible.length && anyOpen ? () => ({ done: countDone(), total: visible.length }) : null;

  // joker bağlamı: yalnız kuralların geçerli olduğu haftada; başkasınınki kilitlenene kadar görünmez
  const rules = rulesActive(state.model, week);
  const jokerIdx = rules ? visibleJoker(app, owner, week) : null;
  const frozen = rules && isPlayer(owner) ? jokerFrozen(state.model, owner, week, now) : false;
  const jokerOpen = rules && editable && isPlayer(owner) && typeof state.store?.setJoker === "function";
  if (anyLocked) app.ensureReactions(week);

  const brk = breakInfo(state.model, week, now);
  const cup = cupChip(app, week);
  // ara boyunca kilit çipi yok (geri sayım ara kartında); tek seferlik kart ara kartının yerindeyse çip görünür. Sezon tahmini eksikse çipi ara kartının içinde; tek seferlik
  // kart ara kartının yerini aldıysa durum satırında.
  const once = onceCard(app, { brk });
  const cta = brk ? seasonCta(app, { compact: true }) : null;
  const extra = [
    once ? cta : null,
    cup,
    choose ? whoButton(app, owner) : null,
    mine && app.readOnly() ? h("span", { class: "chip chip-muted" }, icon("lock", 14), "salt okunur") : null,
  ];
  const view = h("div", { class: "view view-predict" });
  view.append(app.weekPicker(), weekHeader(app, { progress, extra, hideLock: !!brk && !once, noCount: !!cup || allLocked, compact: !!cup || (!!once && !!cta) || (choose && !allLocked) }));
  // joker hatırlatması yalnız jokerin konabileceği (kilitsiz, derbi olmayan) maç varken
  const jokerSlot = rules && [...Array(MATCHES_PER_WEEK).keys()].some((i) => isWritable(state.model, week, i, now) && !isDerbyMatch(state.model, week, i));
  const note = weekNote(app, week, rules && mine && isPlayer(owner) ? { idx: jokerIdx, hint: jokerOpen && !frozen && jokerSlot } : null);
  const push = once ? null : pushCard(app);
  const slot = topSlot(app, week, { brk, note, anyOpen, once, cta: once ? null : cta, progress });
  if (slot) view.append(slot);

  const list = h("div", { class: "matches" });
  const re = reopenInfo(state.model, week, now);
  const reopenSplit = !!re && re.next < re.until;   // maçlar ayrı kapanıyor: her açık kartta kendi bitişi
  // kendi görünümünde hâlâ girilebilen maç "girmedin" sayılmaz
  const miss = missLine(app, owner, week, editable ? visible.filter((i) => !isWritable(state.model, week, i, now)) : visible);
  if (miss) list.append(miss);
  matchOrder(state.model, week).forEach((i, k) => {
    list.append(matchCard(app, week, i, { owner, editable, joker: jokerIdx, jokerOpen, jokerFrozen: frozen, reopenSplit }));
    // bildirim kartı kaydırılan listenin içinde, 3. karttan sonra (375×812'de ilk 3 kart görünür kalır)
    if (push && k === 2) list.append(push);
  });
  view.append(list);
  return view;
}

/**
 * Kartların sırası: başlama saatine göre (saatsiz maçlar sonra, ertelenen/iptal en sonda; eşitlikte fikstür sırası).
 * Durum satırındaki kapanış ve programla aynı sıra: ilk kart haftanın ilk maçıdır.
 */
export function matchOrder(model, week) {
  const key = (i) => {
    if (isPostponed(model, week, i)) return [2, 0];
    const t = Date.parse(model.fixtures?.[week]?.[i]?.kickoff ?? "");
    return Number.isFinite(t) ? [0, t] : [1, 0];
  };
  return [...Array(MATCHES_PER_WEEK).keys()]
    .map((i) => ({ i, k: key(i) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.i - b.i)
    .map((x) => x.i);
}

/**
 * Kapanmış haftada tahminsiz maçların tek satırlık özeti (kartlarda yalnız "—"): "Bu hafta tahmin girmedin · 9 maç 0 puan"
 * ya da "3 maça tahmin girmedin · 0 puan" (başkasınınki: "Bora …girmedi"). Yarım tahmin sayılmaz (kartında ayrı uyarı var).
 */
function missLine(app, owner, week, visible) {
  if (!isPlayer(owner)) return null;
  const now = app.now();
  let n = 0;
  for (const i of visible) {
    const m = missedPrediction(app.state.model, owner, week, i, now);
    if (m && !m.half) n++;
  }
  if (!n) return null;
  const me = owner === app.state.me;
  const who = me ? "" : `${owner} `;
  const verb = me ? "girmedin" : "girmedi";
  const text = n === MATCHES_PER_WEEK ? `${who}Bu hafta tahmin ${verb} · ${n} maç 0 puan` : `${who}${n} maça tahmin ${verb} · 0 puan`;
  return h("p", { class: "miss-line", role: "note" }, me ? text : text.replace(`${owner} Bu`, `${owner} bu`));
}
