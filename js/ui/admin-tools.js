// Admin'in hızlı araçları (14. iş; Mehmet, 23 Ara: "admine bayağı yetki ver, rahat kullansın, kilidi falan da açamadı"):
//   weekControlCard   en üstte "Hafta kontrolü": durum + Kilidi aç · Şimdi kapat · Tahmin düzelt
//   openReopen        "Kilidi aç" penceresi: süre, kapsam (bütün hafta / tek maç), başlamış maçlar anahtarı, önizleme
//   lockButton        maç kartındaki kilit simgesi: tek maçı aç/kapat
//   openFix           "Tahmin düzelt": hafta + oyuncu → 9 maç (aynı −/+) + joker, tek Kaydet
//   openMatchEdit     maç saati / ertelendi / otomatiğe dön
//   openPlayerEdit    forma, hesap bağlantısını kopar
//   adminLogPanel     "Son işlemler · 20"
// Kurallar store.js (applyReopen …) ve SQL 90_admin.sql'de; burada yalnız arayüz. Dış metin textContent ile (h).

import { PLAYERS, MATCHES_PER_WEEK, WEEKS, HALF_WEEK, CLUBS, TEAM_NAMES, playerTeam } from "../data.js";
import { isComplete, isDerbyMatch, rulesActive, jokerOf, fixtureTeams, JOKER_MULT } from "../scoring.js";
import { isLocked, isWritable, isPostponed, matchCloseAt, matchStarted, reopenInfo, reopenUntil, weekCloseInfo } from "../lock.js";
import { applyReopen, cloneFull, isByAdmin, REOPEN_MAX_MS } from "../store.js";
import { firstHalfStandings } from "../stats-season.js";
import { formatIstanbul, isoToIstanbulInput, istanbulInputToIso } from "../util.js";
import { h, icon, modal, playerBadge, kitBadge, scoreControl, fmtScore, fmtKickoff, statusLabel } from "./dom.js";
import { teamRows, matchOrder } from "./predict.js";
import { toggle } from "./settings.js";
import { whenShort, whenFull, hhmm, atSuffix, untilText, sinceText } from "./lig.js";

const MIN = 60000, HOUR = 3600000, DAY = 86400000, IST = 3 * HOUR;
const code = (t) => CLUBS[t]?.code || t || "?";
const pair = (model, w, i) => { const t = fixtureTeams(model, w, i); return t ? `${code(t.home)}–${code(t.away)}` : `${i + 1}. maç`; };
const idxs = Array.from({ length: MATCHES_PER_WEEK }, (_, i) => i);
const closeWith = (el, v) => el.closest(".modal")?.closeModal(v);
/** Bu depo admin araçlarını destekliyor mu (yedek görüntülenirken yok)? */
export const hasAdminTools = (app) => !app.readOnly() && typeof app.state.store?.reopen === "function";

/** "20:00'de" / "Paz 19:00'da". */
const atText = (ms, now) => `${whenShort(ms, now)}${atSuffix(hhmm(ms))}`;

// ---------- Hafta kontrolü ----------

/** Geç son saatli haftada (maçlar kendi saatinde ayrı kapanır) son kapanış: ", hepsi en geç Paz 19:00'da"; yoksa "". */
function lateEnd(model, week, info, now) {
  if (info.mode !== "mac" || !model.deadlines?.[week]) return "";
  const last = Math.max(...idxs.filter((i) => !isLocked(model, week, i, now)).map((i) => matchCloseAt(model, week, i) ?? 0));
  return last > Date.parse(info.at) ? `, hepsi en geç ${atText(last, now)}` : "";
}

/**
 * Seçili haftanın durumu (saf): {state: "open"|"closed"|"reopened"|"partial", text, canOpen, canClose}.
 *   "Açık · Cum 19:00'da kapanıyor" · "Kapalı · Cum 19:00'dan beri" · "Admin açtı · 21:30'a kadar" ·
 *   "3 maç kapalı · sıradaki Cmt 15:00'te kapanıyor". Maçlar ayrı ayrı kapanıyorsa (geç son saat, süre içinde başlayan maç) iki uç
 *   da yazılır: "Açık · ilk maç 20:00'de, hepsi en geç Paz 19:00'da kapanıyor". canOpen: kapalı maç var; canClose: yazılabilen maç var.
 */
export function weekControl(model, week, now) {
  const locked = idxs.filter((i) => isLocked(model, week, i, now));
  const shut = idxs.filter((i) => !isWritable(model, week, i, now));
  const flags = { canOpen: shut.length > 0, canClose: shut.length < MATCHES_PER_WEEK };
  const re = reopenInfo(model, week, now);
  if (re) {
    const part = re.idxs.length < MATCHES_PER_WEEK ? ` · ${re.idxs.length} maç` : "";
    const text = re.next < re.until ? `sıradaki maç ${atText(re.next, now)}, hepsi en geç ${atText(re.until, now)} kapanır` : untilText(re.until, now);
    return { state: "reopened", text: `Admin açtı · ${text}${part}`, ...flags };
  }
  const info = weekCloseInfo(model, week, now);
  if (locked.length === MATCHES_PER_WEEK) {
    const stamps = locked.map((i) => Date.parse(model.fixtures?.[week]?.[i]?.lockedAt ?? "")).filter((t) => t <= now);
    const at = info.closed && info.at ? Date.parse(info.at) : stamps.length ? Math.max(...stamps) : null;
    return { state: "closed", text: at === null ? "Kapalı" : `Kapalı · ${sinceText(at, now)}`, ...flags };
  }
  const at = info.at && !info.closed ? Date.parse(info.at) : null;
  const when = at === null ? "kapanış saati belli değil"
    : info.source === "tentative" ? `en geç ${whenFull(at)}${atSuffix(hhmm(at))} kapanıyor`
      : `${atText(at, now)}${lateEnd(model, week, info, now)} kapanıyor`;
  if (locked.length) return { state: "partial", text: `${locked.length} maç kapalı · ${info.mode === "mac" ? "sıradaki" : "kalanı"} ${when}`, ...flags };
  return { state: "open", text: `Açık · ${info.mode === "mac" && at !== null ? "ilk maç " : ""}${when}`, ...flags };
}

/** En üstteki kart: durum satırı + büyük düğmeler. */
export function weekControlCard(app, week) {
  const c = weekControl(app.state.model, week, app.now());
  const re = c.state === "reopened";
  const status = h("p", { class: "ctl-status" }, icon(c.state === "closed" ? "lock" : "unlock", 20), h("span", null, c.text));
  const btn = (cls, ico, label, onclick) => h("button", { type: "button", class: ["btn", "ctl-btn", cls], onclick }, icon(ico, 18), label);
  return h("section", { class: ["panel", "panel-ctl", `is-${c.state}`], "aria-label": "Hafta kontrolü" },
    h("h2", { class: "panel-title" }, "Hafta kontrolü", h("span", { class: "panel-sub" }, ` · ${week}. hafta`)),
    status,
    h("div", { class: "ctl-btns" },
      c.canOpen || re ? btn(re ? null : "btn-primary", "unlock", re ? "Süreyi değiştir" : "Kilidi aç", () => openReopen(app, week)) : null,
      c.canClose ? btn(null, "lock", "Şimdi kapat", () => closeNow(app, week)) : null,
      btn(null, "edit", "Tahmin düzelt", () => openFix(app, { week }))));
}

/**
 * Bu kapatma ilk devreyi dondurur mu (SQL private.freeze_half): 18. haftanın İLK kilidi, sonraki senkron turunda devre tablosunu
 * kalıcı yazar; Kilidi aç geri almaz.
 */
export const freezesHalf = (model, week, now) => week === HALF_WEEK + 1 && !model.settings?.halfFreeze && !idxs.some((i) => isLocked(model, week, i, now));

/** Şimdi kapat: hiç kapanmamış maç da kapanacaksa (tahminler görünür olur) önce sorar. */
async function closeNow(app, week, idx = null) {
  const now = app.now();
  const fresh = (idx === null ? idxs : [idx]).filter((i) => !isLocked(app.state.model, week, i, now)).length;
  if (fresh) {
    const ok = await modal({
      title: "Şimdi kapat",
      body: h("div", null,
        h("p", null, h("b", null, idx === null ? `${fresh} maç` : pair(app.state.model, week, idx)),
          " hemen kapanır ve herkesin tahmini görünür. Sonra Kilidi aç ile yeniden yazdırabilirsin; tahminler gizlenmez."),
        freezesHalf(app.state.model, week, now)
          ? h("p", { class: "note note-warn" }, "İlk devre de şimdi donar: devre şampiyonu ve Kış Kupası eşleşmeleri bugünkü puanla kesinleşir. Geri alınmaz.") : null),
      buttons: [{ label: "Kapat", value: true, kind: "danger" }, { label: "Vazgeç", value: null, kind: "ghost" }],
    });
    if (!ok) return;
  }
  await app.adminAct((s) => s.reclose(week, idx), (r) => `${r.closed} maç kapandı.`);
}

/** Maç kartındaki kilit simgesi: kapalıysa "Kilidi aç" (o maç seçili), yazılabiliyorsa kapatır. */
export function lockButton(app, week, idx) {
  const model = app.state.model;
  const now = app.now();
  const open = isWritable(model, week, idx, now);
  const until = isLocked(model, week, idx, now) ? reopenUntil(model, week, idx, now) : null;
  const label = !open ? "Kilitli: bu maçı aç" : until !== null ? `Admin açtı, ${untilText(until, now)}: şimdi kapat` : "Açık: şimdi kapat";
  return h("button", {
    type: "button", class: ["lock-btn", until !== null ? "is-reopen" : null], "aria-label": `${pair(model, week, idx)} · ${label}`, title: label,
    onclick: () => (open ? closeNow(app, week, idx) : openReopen(app, week, idx)),
  }, icon(open ? "unlock" : "lock", 19));
}

// ---------- Kilidi aç ----------

/** Süre seçeneğinin bitişi (ms): "1" / "3" saat sonrası, "gun" bugün 23:59 (İstanbul). */
export function reopenEnd(choice, now) {
  if (choice === "gun") return Math.floor((now + IST) / DAY) * DAY + DAY - MIN - IST;
  return now + Number(choice) * HOUR;
}

/** Önizleme (saf): kaç maç açılır, kaçı süre dolmadan başlayıp kapanır (early), kaç başlamış maç atlanır; süre geçersizse null. */
export function reopenPreview(model, week, idx, until, started, now) {
  if (!Number.isFinite(until) || until <= now || until > now + REOPEN_MAX_MS) return null;
  const m = cloneFull(model);
  const r = applyReopen(m, week, idx, new Date(until).toISOString(), started, now);
  const early = started ? 0 : (idx === null ? idxs : [idx]).filter((i) => {
    const t = matchStarted(m, week, i, now) ? null : reopenUntil(m, week, i, now);
    return t !== null && t < until && isLocked(m, week, i, now);
  }).length;
  return { ...r, early };
}

/** Önizleme satırı (saf): hangi maç ne zaman kapanır, tek cümle. */
export function reopenPreviewText(p, until, started, now) {
  const n = `${p.opened} maç`;
  const skip = p.skippedStarted ? ` · ${p.skippedStarted} başlamış maç kapalı kalır` : "";
  if (started) return `${n} ${untilText(until, now)} açılır · maç başlasa da kapanmaz`;
  if (!p.early) return `${n} ${untilText(until, now)} açılır${skip}`;
  if (p.early === p.opened) return `${n} açılır · ${p.opened > 1 ? "her maç" : "maç"} başlayınca kapanır${skip}`;
  return `${n} açılır · ${p.early} maç başlayınca, kalanı ${atText(until, now)} kapanır${skip}`;
}

const segCtl = (cls, label, items, onPick) => {
  const btns = new Map();
  const el = h("div", { class: ["seg-ctl", "seg-wrap", cls], role: "group", "aria-label": label }, items.map(([k, text]) => {
    const b = h("button", { type: "button", class: "seg-btn", onclick: () => onPick(k) }, text);
    btns.set(k, b);
    return b;
  }));
  const set = (v) => { for (const [k, b] of btns) { b.classList.toggle("is-on", k === v); b.setAttribute("aria-pressed", k === v ? "true" : "false"); } };
  return { el, set };
};

const STARTED_OFF = "Başlayan ve biten maçlar açılmaz";

export function openReopen(app, week, idx = null) {
  const model = app.state.model;
  const order = matchOrder(model, week).filter((i) => isLocked(model, week, i, app.now()));   // yalnız kapalı maçlar açılır
  const st = { time: "3", scope: idx === null ? "hafta" : "mac", idx: idx ?? order[0], started: false };
  const time = segCtl("seg-4", "Ne kadar açık kalsın", [["1", "1 sa"], ["3", "3 sa"], ["gun", "Bugün 23:59"], ["tarih", "Tarih, saat"]],
    (k) => { st.time = k; paint(); });
  const scope = segCtl("seg-2", "Neresi açılsın", [["hafta", "Bütün hafta"], ["mac", "Tek maç"]], (k) => { st.scope = k; paint(); });
  const date = h("input", {
    type: "datetime-local", class: "input", "aria-label": "Şu saate kadar (İstanbul)", value: isoToIstanbulInput(new Date(app.now() + 3 * HOUR).toISOString()),
    oninput: () => paint(),
  });
  const pick = h("select", { class: "input", "aria-label": "Maç", onchange: (e) => { st.idx = Number(e.target.value); paint(); } },
    order.map((i) => {
      const f = model.fixtures?.[week]?.[i];
      const ko = f?.kickoff ? ` · ${fmtKickoff(f.kickoff, app.now(), { tentative: f.tentative })}` : "";
      return h("option", { value: String(i), selected: i === st.idx }, `${pair(model, week, i)}${ko}`);
    }));
  const sw = toggle("Başlamış maçları da aç", STARTED_OFF, false, (v) => { st.started = v; paint(); });
  const hint = sw.querySelector(".switch-hint");
  const preview = h("p", { class: "close-preview", "aria-live": "polite" });
  const go = h("button", { type: "button", class: "btn btn-primary btn-block" }, icon("unlock", 18), "Kilidi aç");
  const until = () => (st.time === "tarih" ? Date.parse(istanbulInputToIso(date.value) ?? "") : reopenEnd(st.time, app.now()));
  function paint() {
    time.set(st.time);
    scope.set(st.scope);
    date.hidden = st.time !== "tarih";
    pick.hidden = st.scope !== "mac";
    hint.textContent = st.started ? "Skoru belli maça tahmin girilebilir" : STARTED_OFF;
    hint.classList.toggle("is-warn", st.started);
    const t = until();
    const p = reopenPreview(model, week, st.scope === "mac" ? st.idx : null, t, st.started, app.now());
    go.disabled = !p || p.opened === 0;
    preview.textContent = !p ? "Süre şimdi ile 14 gün arasında olmalı."
      : p.opened === 0 ? (st.scope === "mac" ? "Bu maç başlamış; açmak için üstteki anahtarı aç." : p.skippedStarted ? "Kapalı maçların hepsi başlamış; açmak için üstteki anahtarı aç." : "Kapalı maç yok.")
        : reopenPreviewText(p, t, st.started, app.now());
  }
  go.addEventListener("click", () => closeWith(go, { until: until(), idx: st.scope === "mac" ? st.idx : null, started: st.started }));
  paint();
  const body = h("div", { class: "stack reopen" },
    h("div", { class: "set-row" }, h("span", { class: "set-k" }, "Ne kadar açık kalsın"), time.el, date),
    h("div", { class: "set-row" }, h("span", { class: "set-k" }, "Neresi açılsın"), scope.el, pick),
    sw, preview, go,
    h("p", { class: "fine" }, "Herkes tahminleri görmeye devam eder."));
  return modal({ title: `Kilidi aç · ${week}. hafta`, body }).then((v) => {
    if (!v) return null;
    return app.adminAct((s) => s.reopen(week, v.idx, new Date(v.until).toISOString(), v.started),
      (r) => `${r.opened} maç açıldı`);
  });
}

// ---------- Tahmin düzelt ----------

/** Kaydedilmemiş düzeltmeler: "oyuncu|hafta" → {preds: Map<idx, {home, away}>, joker: idx|null|undefined}. */
const fixKey = (player, week) => `${player}|${week}`;

/** Taslaktaki gerçek değişiklikler (saf): {changes: [{player, week, idx, entry} | {player, week, joker}], half: sayı}. */
export function fixChanges(model, drafts) {
  const changes = [];
  let half = 0;
  for (const [key, d] of drafts) {
    const [player, w] = key.split("|");
    const week = Number(w);
    for (const [idx, e] of d.preds) {
      const cur = model.predictions[player]?.[week]?.[idx] || null;
      if ((cur?.home ?? null) === e.home && (cur?.away ?? null) === e.away) continue;
      if ((e.home === null) !== (e.away === null)) { half++; continue; }
      changes.push({ player, week, idx, entry: e.home === null ? null : { home: e.home, away: e.away } });
    }
    if (d.joker !== undefined && d.joker !== jokerOf(model, player, week)) changes.push({ player, week, joker: d.joker });
  }
  return { changes, half };
}

/** Alt çubuk (saf): kaydedilecekler kimin — "Bora · 2 değişiklik", ikiden çok kişi "3 oyuncu · 5 değişiklik". */
export function fixInfoText({ changes, half }) {
  if (half) return `${half} yarım skor`;
  if (!changes.length) return "Değişiklik yok";
  const names = [...new Set(changes.map((c) => c.player))];
  return `${names.length > 2 ? `${names.length} oyuncu` : names.join(", ")} · ${changes.length} değişiklik`;
}

export function openFix(app, { week, player } = {}) {
  const { state } = app;
  // taslak pencere kapanınca da durur (yanlışlıkla dokunmayla kaybolmasın); depo değişince sıfırlanır
  if (!state.fix || state.fix.store !== state.store) state.fix = { store: state.store, player: PLAYERS[0], drafts: new Map() };
  const fix = state.fix;
  fix.week = week ?? state.week;
  if (player) fix.player = player;
  let busy = false;

  const who = h("div", { class: "fix-who", role: "group", "aria-label": "Oyuncu" });
  const weekNo = h("b", { class: "fix-week-n", "aria-live": "polite" });
  const step = (d, label) => h("button", {
    type: "button", class: "wm-nav", "aria-label": label,
    onclick: () => { const w = fix.week + d; if (w >= 1 && w <= WEEKS) { fix.week = w; paint(); } },
  }, h("span", { class: ["wm-chev", d < 0 ? "is-prev" : null], "aria-hidden": "true" }));
  const prev = step(-1, "Önceki hafta"), next = step(1, "Sonraki hafta");
  const list = h("div", { class: "matches fix-list" });
  const frozenNote = h("p", { class: "fine", hidden: true }, "İlk devre dondu: düzeltme genel puana işler, devre tablosu ve Kış Kupası değişmez.");
  const info = h("span", { class: "fix-info", "aria-live": "polite" });
  const undo = h("button", { type: "button", class: "btn btn-ghost", onclick: () => { fix.drafts.clear(); paint(); } }, "Geri al");
  const save = h("button", { type: "button", class: "btn btn-primary", onclick: () => doSave() }, "Kaydet");

  const draftOf = () => {
    const k = fixKey(fix.player, fix.week);
    if (!fix.drafts.has(k)) fix.drafts.set(k, { preds: new Map(), joker: undefined });
    return fix.drafts.get(k);
  };
  function bar() {
    const { changes, half } = fixChanges(state.model, fix.drafts);
    info.textContent = fixInfoText({ changes, half });
    info.classList.toggle("is-warn", half > 0);
    save.disabled = busy || half > 0 || !changes.length;
    save.textContent = busy ? "Kaydediliyor…" : "Kaydet";
    undo.disabled = busy || (!changes.length && !half);
  }
  function row(i) {
    const model = state.model;
    const t = fixtureTeams(model, fix.week, i);
    const d = draftOf();
    const saved = model.predictions[fix.player]?.[fix.week]?.[i] || null;
    const cur = () => d.preds.get(i) || { home: saved?.home ?? null, away: saved?.away ?? null };
    const f = model.fixtures?.[fix.week]?.[i];
    const res = model.results[fix.week]?.[i];
    const savedJoker = jokerOf(model, fix.player, fix.week);
    const joker = d.joker === undefined ? savedJoker : d.joker;
    // altın çerçeve her yerde olduğu gibi joker; değişen kartta "değişti" etiketi (joker konan ya da kaldırılan kart dahil)
    const card = h("article", { class: ["match", "is-edit", "match-fix", joker === i ? "is-joker" : null] });
    const jokerMoved = joker !== savedJoker && (joker === null ? savedJoker : joker) === i;
    const changed = h("span", { class: "tag tag-changed" }, "değişti");
    const mark = () => {
      const only = new Map([[fixKey(fix.player, fix.week), { preds: new Map(d.preds.has(i) ? [[i, d.preds.get(i)]] : []) }]]);
      changed.hidden = !jokerMoved && !fixChanges(model, only).changes.length;
    };
    const side = (k) => (v) => { d.preds.set(i, { ...cur(), [k]: v }); mark(); bar(); };
    const e = cur();
    const derby = isDerbyMatch(model, fix.week, i);
    const right = h("span", { class: "match-mine" });
    if (isComplete(res)) right.append(h("span", { class: "tag" }, `Sonuç ${fmtScore(res)}`));
    if (rulesActive(model, fix.week) && !derby) {
      const on = joker === i;
      right.append(h("button", {
        type: "button", class: ["joker-btn", on ? "is-on" : null], "aria-pressed": on ? "true" : "false",
        "aria-label": `${pair(model, fix.week, i)}: joker (×${JOKER_MULT})`, title: `Joker: puan ×${JOKER_MULT}`,
        onclick: () => { d.joker = on ? null : i; paint(); },
      }, icon("star", 20, on ? "ico-fill" : null)));
    } else if (derby && rulesActive(model, fix.week)) {
      right.append(h("span", { class: "tag tag-derby tag-derby-x", title: "Derbi ×2 · joker konmaz" }, icon("derby", 13), "×2"));
    }
    card.append(h("span", { class: "match-meta" },
      h("span", { class: "match-when" },
        h("span", { class: "match-time" }, f?.kickoff ? fmtKickoff(f.kickoff, app.now(), { tentative: f.tentative, withDate: true }) : "Saat belli değil"),
        isByAdmin(model, fix.player, fix.week, i) ? h("span", { class: "by-admin", title: "Admin girdi", "aria-label": "Admin girdi" }, "admin") : null,
        changed),
      right),
    teamRows(t.home, t.away, [
      scoreControl({ value: e.home, label: `${fix.player}: ${t.home} golü`, onChange: side("home") }),
      scoreControl({ value: e.away, label: `${fix.player}: ${t.away} golü`, onChange: side("away") }),
    ]));
    mark();
    return card;
  }
  function paint() {
    weekNo.textContent = `${fix.week}. hafta`;
    prev.disabled = fix.week <= 1;
    next.disabled = fix.week >= WEEKS;
    who.replaceChildren(...PLAYERS.map((p) => h("button", {
      type: "button", class: ["pchip", p === fix.player ? "is-active" : null], "aria-pressed": p === fix.player ? "true" : "false",
      onclick: () => { fix.player = p; paint(); },
    }, playerBadge(p), h("span", null, p))));
    list.replaceChildren(...matchOrder(state.model, fix.week).map(row));
    // dondurulmuş devre sonradan değişmez (SQL private.freeze_half): düzeltme yalnız genel puana işler
    frozenNote.hidden = fix.week > HALF_WEEK || !firstHalfStandings(state.model, app.now()).frozen;
    bar();
  }
  async function doSave() {
    const { changes } = fixChanges(state.model, fix.drafts);
    if (!changes.length || busy) return;
    busy = true;
    bar();
    // sırayla: biri reddedilirse öncekiler yazılmış olur, kalanı taslakta durur (fixChanges kaydedilenleri eler)
    const names = [...new Set(changes.map((c) => c.player))].join(", ");
    const ok = await app.adminAct(async (s) => {
      for (const c of changes) {
        if ("joker" in c) await s.setJokerFor(c.player, c.week, c.joker);
        else await s.setPredictionFor(c.player, c.week, c.idx, c.entry);
      }
      return true;
    }, `Kaydedildi · ${names}`);
    busy = false;
    if (ok) fix.drafts.clear();
    if (list.isConnected) paint();
  }
  paint();
  const body = h("div", { class: "fix" },
    h("div", { class: "fix-week" }, prev, weekNo, next), who, frozenNote, list,
    h("div", { class: "fix-bar" }, info, undo, save));
  return modal({ title: "Tahmin düzelt", body, wide: true });
}

// ---------- Maç saati / erteleme ----------

export function openMatchEdit(app, week, idx) {
  const model = app.state.model;
  const f = model.fixtures[week][idx];
  const off = isPostponed(model, week, idx);
  const input = h("input", { type: "datetime-local", class: "input", "aria-label": "Başlama saati (İstanbul)", value: f.kickoff ? isoToIstanbulInput(f.kickoff) : "" });
  let postponed = off;
  const save = h("button", { type: "button", class: "btn btn-primary btn-block" }, "Kaydet");
  save.addEventListener("click", () => {
    const iso = istanbulInputToIso(input.value);
    if (input.value && !iso) { input.focus(); return; }
    const change = {};
    if (iso && (f.tentative || input.value !== (f.kickoff ? isoToIstanbulInput(f.kickoff) : ""))) change.kickoff = iso;
    if (postponed !== off) change.status = postponed ? "PST" : "NS";
    closeWith(save, Object.keys(change).length ? change : null);
  });
  const auto = f.manual ? h("button", { type: "button", class: "btn btn-block", onclick: () => closeWith(auto, "auto") }, "Otomatiğe dön") : null;
  const body = h("div", { class: "stack" },
    h("div", { class: "set-row" }, h("span", { class: "set-k" }, "Başlama saati"), input),
    toggle("Ertelendi", "Kapanış hesabına girmez", off, (v) => { postponed = v; }),
    save, auto,
    h("p", { class: "fine" }, "Elle girilen saati otomatik çekme değiştirmez; skor yine kendiliğinden gelir. Kapanmış maçı açmaz."));
  return modal({ title: pair(model, week, idx), body }).then((v) => {
    if (v === "auto") return app.adminAct((s) => s.autoFixture(week, idx), "Otomatiğe döndü.");
    return v ? app.adminAct((s) => s.setFixture(week, idx, v)) : null;
  });
}

/** Maç kartında saatin yanındaki kalem (saat / erteleme) ve elle ayarlandıysa "elle" etiketi. */
export function matchEditTools(app, week, idx) {
  const f = app.state.model.fixtures?.[week]?.[idx];
  if (!f) return [];
  return [
    f.manual ? h("span", { class: "tag tag-src-admin", title: "Saat ya da durum elle girildi" }, "Saat elle") : null,
    h("button", {
      type: "button", class: "meta-ico", "aria-label": `${pair(app.state.model, week, idx)}: maç saati ve erteleme`, title: "Maç saati ve erteleme",
      onclick: () => openMatchEdit(app, week, idx),
    }, icon("edit", 16)),
  ];
}

// ---------- Oyuncu ----------

/** Oyuncu ayarı: forma ve hesap bağlantısı. onCode(kod): koparınca üretilen yeni davet kodunu gösterir. */
export function openPlayerEdit(app, player, { linked, onCode }) {
  const kits = h("div", { class: "kit-list", role: "group", "aria-label": "Forma" });
  const paint = () => kits.replaceChildren(...Object.entries(TEAM_NAMES).map(([t, name]) => h("button", {
    type: "button", class: ["who-item", playerTeam(player) === t ? "is-active" : null], "aria-pressed": playerTeam(player) === t ? "true" : "false",
    onclick: async () => { await app.adminAct((s) => s.setTeam(player, t), "Forma değişti."); paint(); },
  }, kitBadge(t), h("span", { class: "who-item-name" }, name), playerTeam(player) === t ? icon("check", 18) : null)));
  paint();
  const cut = linked ? h("button", { type: "button", class: "btn btn-danger btn-block", onclick: () => closeWith(cut, "cut") }, "Hesap bağlantısını kopar") : null;
  const body = h("div", { class: "stack" },
    h("span", { class: "set-k" }, "Forma"), kits, cut,
    cut ? h("p", { class: "fine" }, "Telefonunda oturumu kapanır; girmek için yeni davet kodu gerekir. Tahminler ve puanlar silinmez.") : null);
  modal({ title: player, body }).then(async (v) => {
    if (v !== "cut") return;
    const ok = await modal({
      title: "Bağlantı kopsun mu?",
      body: h("p", null, h("b", null, player), " yeniden girmek için yeni davet kodu kullanır. Tahminleri ve puanları aynen kalır."),
      buttons: [{ label: "Kopar", value: true, kind: "danger" }, { label: "Vazgeç", value: null, kind: "ghost" }],
    });
    if (!ok) return;
    const c = await app.adminAct((s) => s.unlink(player), "Bağlantı koptu.");
    if (c) onCode?.(c);
  });
}

// ---------- Son işlemler ----------

const SETTING_LABEL = {
  rules_from_week: "Joker/derbi başlangıcı", season_lock_at: "Sezon tahmini kilidi", relegation_count: "Düşen takım",
  close_mode: "Kapanış kipi", close_before_min: "Kapanış süresi",
};
const settingValue = (key, v) => (v === null || v === undefined ? "–"
  : key === "rules_from_week" ? (v === 99 ? "kapalı" : `${v}. hafta`) : key === "close_mode" ? (v === "mac" ? "her maç ayrı" : "ilk maça göre")
    : key === "close_before_min" ? `${v} dk` : key === "season_lock_at" ? formatIstanbul(v) : String(v));
const day = (iso) => (iso ? formatIstanbul(iso) : "–");
const score = (e) => (e ? `${e.home ?? "·"}-${e.away ?? "·"}` : "–");

/** İşlem satırının metni (saf): {what, change}. Bilinmeyen işlem adı olduğu gibi yazılır. */
export function adminLogText(model, r) {
  const d = r.detail || {};
  const wk = `${d.week}. hafta`;
  const at = d.idx === null || d.idx === undefined ? wk : `${wk} ${pair(model, d.week, d.idx)}`;
  const jk = (i) => (i === null || i === undefined ? "–" : pair(model, d.week, i));
  // yalnız değişen parça: saat ve/ya durum
  const stat = (o) => statusLabel(o?.status) || "Oynanacak";
  const fx = () => [d.old?.kickoff !== d.new?.kickoff ? `${day(d.old?.kickoff)} → ${day(d.new?.kickoff)}` : null,
    stat(d.old) !== stat(d.new) ? `${stat(d.old)} → ${stat(d.new)}` : null].filter(Boolean).join(" · ") || day(d.new?.kickoff);
  switch (r.action) {
    case "reopen": return { what: `${at} açıldı`, change: `${d.opened} maç · ${day(d.new)}${d.started ? " · başlamışlar dahil" : ""}` };
    case "reclose": return { what: `${at} kapatıldı`, change: `${d.closed} maç` };
    case "prediction": return { what: `${d.player} · ${at}`, change: `${score(d.old)} → ${score(d.new)}` };
    case "joker": return { what: `${d.player} · ${wk} joker`, change: `${jk(d.old)} → ${jk(d.new)}` };
    case "fixture": return { what: `${at} maç ayarı`, change: fx() };
    case "fixture_auto": return { what: `${at} otomatiğe döndü`, change: fx() };
    case "deadline": return { what: `${wk} son saat`, change: `${day(d.old)} → ${day(d.new)}` };
    case "setting": return { what: SETTING_LABEL[d.key] || String(d.key), change: `${settingValue(d.key, d.old)} → ${settingValue(d.key, d.new)}` };
    case "team": return { what: `${d.player} · forma`, change: `${TEAM_NAMES[d.old] || "–"} → ${TEAM_NAMES[d.new] || "–"}` };
    case "unlink": return { what: `${d.player} · bağlantı`, change: "koparıldı, yeni kod" };
    default: return { what: r.action, change: "" };
  }
}

/** Son işlemler: açılınca okunur; her admin işleminden sonra yeniden çizilir. */
export function adminLogPanel(app) {
  const { state } = app;
  const open = (state.adminLogOpen ??= { v: false });
  const body = h("div", null, h("p", { class: "fine" }, "Yükleniyor…"));
  const load = () => Promise.resolve().then(() => state.store.adminLog(20)).then((rows) => {
    if (!rows.length) { body.replaceChildren(h("p", { class: "fine" }, "Henüz işlem yok.")); return; }
    body.replaceChildren(h("ol", { class: "log-list" }, rows.map((r) => {
      const t = adminLogText(state.model, r);
      return h("li", { class: "log-row log-admin" },
        h("span", { class: "log-match" }, h("b", null, t.what)), h("span", { class: "log-at" }, formatIstanbul(r.at)),
        h("span", { class: "log-detail" }, t.change));
    })));
  }, (err) => { body.replaceChildren(h("p", { class: "fine" }, err?.message || "Okunamadı.")); });
  let loaded = false;
  const panel = h("details", {
    class: "panel panel-fold panel-log", open: open.v,
    ontoggle: () => { open.v = panel.open; if (panel.open && !loaded) { loaded = true; load(); } },
  }, h("summary", { class: "panel-title" }, "Son işlemler", h("span", { class: "panel-sub" }, " · 20")), body);
  return panel;
}

