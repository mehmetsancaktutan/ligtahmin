// Admin: gerçek skorlar (kaynak etiketiyle), çakışmalar, otomatik sonuç durumu, haftanın son saati,
// eski veriyi aktar, eski biçimde indir (demoda ayrıca yedeği aç, demoyu sıfırla).
// 5. tur: yedek hatırlatması (7 günde bir; son "Eski biçimde indir" zamanı localStorage'da), sonuç uyarıları (gecikti /
// otomatik takip bitti), sonuç kaydı (son 20), sezon ayarları (kilit, düşen sayısı) ve sezon tahmini cevapları.
// 6. tur: "Bu haftaya son saat" kartı, Oyuncular'da her
// oyuncunun bildirim durumu (store.pushStatus → admin_push_status; adres dönmez, yalnız var/yok).
// 14. iş: admin'e geniş yetki — en üstte "Hafta kontrolü" (Kilidi aç · Şimdi kapat · Tahmin düzelt), kartta kilit ve saat düğmeleri,
// oyuncuda forma/bağlantı, "Son işlemler" (hepsi ui/admin-tools.js); son saat kapanışın kendisidir.
// 13. iş: "Tahmin kapanışı" kartı — kip (Haftanın ilk maçına göre · Her maç ayrı) + dakika (0/15/30/60/120/180) + tek satır
// önizleme (seçili hafta); Kaydet ile app_settings close_mode / close_before_min (admin_set_setting; geriye dönük kilit açmaz).
// Açık maçı hemen kapatacak değişiklikte kart "Kaydedince N maç hemen kapanır" der, Kaydet onay ister (closeImpact).

import { FIXTURES, MATCHES_PER_WEEK, WEEKS, CLUBS, SEASON_QUESTIONS } from "../data.js";
import { isoToIstanbulInput, istanbulInputToIso, formatIstanbul } from "../util.js";
import { h, scoreControl, sourceTag, fmtScore } from "./dom.js";
import { weekHeader, matchMeta, teamRows, scoreCell } from "./predict.js";
import {
  isLocked, seasonLockAt, seasonLocked, weekCloseInfo, reopenInfo, closeRule, closeRuleText, closeRuleShort, stampLocks, matchCloseAt,
  CLOSE_BEFORE_OPTIONS, beforeText,
} from "../lock.js";
import { isComplete, relegationCount, rulesFromWeek, RULES_OFF } from "../scoring.js";
import {
  hasAdminTools, weekControlCard, lockButton, openReopen, matchEditTools, openPlayerEdit, adminLogPanel,
} from "./admin-tools.js";
import { playerBadge, toast, icon, modal } from "./dom.js";
import { inviteShareText, backupStatus, cloneFull } from "../store.js";
import { openSeasonPicker, lockText } from "./season.js";
import { whenShort, whenFull, atSuffix, hhmm } from "./lig.js";

/** İçe aktarma raporu (örnek veri ya da açılan yedek). */
export function reportView(report) {
  if (!report) return h("p", { class: "fine" }, "Rapor yok.");
  const stat = (n, label) => h("div", { class: "stat" }, h("b", null, String(n)), h("span", null, label));
  const box = h("div", { class: "report" },
    h("div", { class: "stats" },
      stat(report.players, "oyuncu"),
      stat(report.predictions, "tahmin"),
      stat(report.results, "sonuç"),
      stat(report.partial, "yarım kayıt"),
      stat(report.skipped.length, "atlanan")));
  if (report.skipped.length) {
    const shown = report.skipped.slice(0, 60);
    box.append(h("details", { class: "report-list", open: report.skipped.length <= 8 },
      h("summary", null, `Atlananlar (${report.skipped.length})`),
      h("ul", null, shown.map((s) => h("li", null, h("code", null, s.path), " — ", s.reason))),
      report.skipped.length > shown.length ? h("p", { class: "fine" }, `… ve ${report.skipped.length - shown.length} tane daha`) : null));
  }
  if (report.stalePoints.length) {
    box.append(h("details", { class: "report-list", open: report.stalePoints.length <= 8 },
      h("summary", null, `Bayat saklı puan (${report.stalePoints.length}) — yeniden hesaplandı`),
      h("ul", null, report.stalePoints.slice(0, 60).map((s) =>
        h("li", null, `${s.player}, ${s.week}. hafta: saklı ${s.stored} → doğru ${s.computed}`)))));
  } else {
    box.append(h("p", { class: "fine" }, "Saklı puanlarla yeniden hesaplanan puanlar aynı."));
  }
  return box;
}

/** import_legacy sonucunun raporu. */
export function importResultView(r) {
  const stat = (n, label) => h("div", { class: "stat" }, h("b", null, String(n ?? 0)), h("span", null, label));
  const skipped = Array.isArray(r?.skipped) ? r.skipped : [];
  return h("div", { class: "report" },
    h("div", { class: "stats" },
      stat(r?.predictions_inserted, "yeni tahmin"),
      stat(r?.predictions_existing, "zaten vardı"),
      stat(r?.results_inserted, "yeni sonuç"),
      stat(r?.results_existing, "zaten vardı"),
      r?.results_replaced_api ? stat(r.results_replaced_api, "otomatikten farklı, eski yazıldı") : null,
      stat(skipped.length, "atlanan")),
    skipped.length ? h("details", { class: "report-list", open: skipped.length <= 8 },
      h("summary", null, `Atlananlar (${skipped.length})`),
      h("ul", null, skipped.slice(0, 60).map((x) => h("li", null, describeItem(x.item), " — ", String(x.reason ?? ""))))) : null,
    h("p", { class: "fine" }, r?.results_replaced_api
      ? "Otomatik skordan farklı eski sonuçlar Çakışmalar'da görünür. Diğer kayıtların üstüne yazılmadı."
      : "Var olan kayıtların üstüne yazılmadı."));
}

function describeItem(item) {
  if (!item || typeof item !== "object") return String(item ?? "");
  const parts = [];
  if (typeof item.player === "string") parts.push(item.player.slice(0, 20));
  if (item.week !== undefined) parts.push(`${String(item.week).slice(0, 4)}. hafta`);
  if (item.idx !== undefined) parts.push(`${Number(item.idx) + 1}. maç`);
  return parts.join(", ") || "kayıt";
}

function teamsOf(app, week, idx) {
  const f = app.state.model.fixtures?.[week]?.[idx];
  return f ? [f.home, f.away] : FIXTURES[week - 1][idx];
}

function resultCard(app, week, idx, editable) {
  const [home, away] = teamsOf(app, week, idx);
  const model = app.state.model;
  const card = h("article", { class: ["match", "match-admin", editable ? "is-edit" : null] });
  const saved = model.results[week]?.[idx] || null;
  const meta = matchMeta(app, week, idx, isLocked(model, week, idx, app.now()), isComplete(saved) ? saved : null);
  const src = saved ? sourceTag(model.resultSource?.[week]?.[idx]) : null;
  if (src) meta.querySelector(".match-when").append(src);
  const tools = hasAdminTools(app);
  if (tools) meta.querySelector(".match-when").append(...matchEditTools(app, week, idx).filter(Boolean));
  card.append(meta);
  if (editable) {
    const e = app.draftEntry(idx) || { home: null, away: null };
    const warn = h("p", { class: "card-warn" });
    const clearBtn = h("button", {
      type: "button", class: "meta-btn",
      onclick: () => { app.clearDraftMatch(idx); app.render(); },
    }, "Temizle");
    meta.append(h("span", { class: "match-mine" }, clearBtn, tools ? lockButton(app, week, idx) : null));
    const refresh = () => {
      const cur = app.draftEntry(idx);
      const half = cur && (cur.home === null) !== (cur.away === null);
      warn.textContent = half ? "Tek taraf girildi — iki skoru da gir." : "";
      warn.hidden = !half;
      card.classList.toggle("is-dirty", !!app.draft?.values.has(idx));
      clearBtn.hidden = !(cur && (cur.home !== null || cur.away !== null)) && !saved;
    };
    const onSide = (side) => (v) => { app.setDraftSide(idx, side, v); refresh(); };
    card.append(teamRows(home, away, [
      scoreControl({ value: e.home, label: `${home} golü (gerçek)`, onChange: onSide("home") }),
      scoreControl({ value: e.away, label: `${away} golü (gerçek)`, onChange: onSide("away") }),
    ]), warn);
    refresh();
  } else {
    card.append(teamRows(home, away, [scoreCell(saved?.home), scoreCell(saved?.away)]));
  }
  return card;
}

/**
 * Bu haftaya son saat (14. iş): admin'in koyduğu saat kapanışın kendisidir — kuraldan erken ya da geç; başlayan maç yine kendi
 * saatinde kapanır. Kapanmış haftada son saat kilidi açmaz (Hafta kontrolü > Kilidi aç). Hesaplanan kapanış en üstteki kartta.
 */
function deadlinePanel(app, week) {
  const model = app.state.model;
  const iso = model.deadlines[week] || null;
  const now = app.now();
  const info = weekCloseInfo(model, week, now);
  const reopened = !!reopenInfo(model, week, now);
  const input = h("input", {
    type: "datetime-local", class: "input", value: iso ? isoToIstanbulInput(iso) : "",
    "aria-label": "Son saat (İstanbul)", disabled: app.readOnly(),
  });
  const summary = iso ? ` · ${whenShort(Date.parse(iso), now)}` : " · yok";
  const rule = closeRuleText(model).replace(/\.$/, "");
  return h("details", { class: "panel panel-fold", open: !!iso || (info.tentative && !info.closed) },
    h("summary", { class: "panel-title" }, "Bu haftaya son saat", h("span", { class: "panel-sub" }, summary)),
    // kapalı haftada son saat işe yaramaz: alan ve Kaydet yerine doğrudan Kilidi aç
    info.closed ? h("div", { class: "row-wrap closed-row" },
      h("span", { class: "set-k" }, reopened ? "Admin açtı" : "Hafta kapalı"),
      hasAdminTools(app) ? h("button", { type: "button", class: "btn", onclick: () => openReopen(app, week) }, icon("unlock", 18), reopened ? "Süreyi değiştir" : "Kilidi aç") : null) : [
      h("p", { class: "fine" }, `Tahminler tam bu saatte kapanır, kuraldan erken de olur geç de. Başlayan maç kendi saatinde kapanır.${iso ? "" : ` Son saat yokken: ${rule.charAt(0).toLocaleLowerCase("tr")}${rule.slice(1)}.`}`),
      h("div", { class: "row-wrap" },
        input,
        h("button", {
          type: "button", class: "btn btn-primary", disabled: app.readOnly(),
          onclick: () => {
            const v = istanbulInputToIso(input.value);
            if (!v) { input.focus(); return; }
            app.setDeadline(week, v);
          },
        }, "Kaydet"),
        h("button", {
          type: "button", class: "btn btn-ghost", disabled: app.readOnly() || !iso,
          onclick: () => app.setDeadline(week, null),
        }, "Kaldır"))]);
}

// ---------- 13. iş: tahmin kapanışı ayarı ----------
const MODE_LABEL = Object.freeze({ hafta: "Haftanın ilk maçına göre", mac: "Her maç ayrı" });
const minLabel = (m) => (m === 0 ? "Yok" : m % 60 === 0 ? `${m / 60} sa` : `${m} dk`);
const minFull = (m) => (m === 0 ? "Maç saatinde" : `${beforeText(m)} önce`);

/** Önizleme modeli: o an kilitli maçlar damgalı (ayar değişikliği geriye dönük kilit açmaz), ayar seçilenle. */
export function previewCloseModel(model, mode, beforeMin, now) {
  const m = cloneFull(model);
  stampLocks(m, now);
  m.settings = { ...(m.settings || {}), closeMode: mode, closeBeforeMin: beforeMin };
  return m;
}

/**
 * Kaydedince HEMEN kapanacak maç sayısı (bütün haftalar; sunucu private.stamp_locks gibi): şu an açık, seçilen ayarla kilitli.
 * Bir kez kilitlenen maç damgalanır; ayarı geri almak açmaz (Kaydet bu sayı > 0 ise onay ister).
 */
export function closeImpact(model, mode, beforeMin, now) {
  const pm = previewCloseModel(model, mode, beforeMin, now);
  let n = 0;
  for (let w = 1; w <= WEEKS; w++) {
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      if (model.fixtures?.[w]?.[i] && !isLocked(model, w, i, now) && isLocked(pm, w, i, now)) n++;
    }
  }
  return n;
}

/** Uyarı satırı ("" = uyarı yok): "Kaydedince 3 maç hemen kapanır; ayarı geri almak açmaz." */
export const closeImpactText = (n) => (n > 0 ? `Kaydedince ${n} maç hemen kapanır; ayarı geri almak açmaz.` : "");

/**
 * Önizleme satırı (seçili hafta): "17. hafta: tahminler 16 Oca Cum 19:00'da kapanır" ("hafta" kipi) ya da
 * "17. hafta: maçlar 16 Oca Cum 19:30 ile 18 Oca Paz 20:30 arasında tek tek kapanır" ("mac" kipi; yalnız açık maçlar).
 */
export function closePreviewText(model, week, now) {
  const at = (ms) => `${whenFull(ms)}${atSuffix(hhmm(ms))}`;
  const info = weekCloseInfo(model, week, now);
  if (closeRule(model).mode === "mac" || info.mode === "mac") {   // "mac" kipi ya da geç son saat: maçlar ayrı kapanır
    let first = null, last = null, open = 0;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) {
      if (isLocked(model, week, i, now)) continue;
      open++;
      const t = matchCloseAt(model, week, i);
      if (t === null) continue;
      if (first === null || t < first) first = t;
      if (last === null || t > last) last = t;
    }
    if (!open) return `${week}. hafta: bütün maçlar kapandı`;
    if (first === null) return `${week}. hafta: maç saatleri belli değil`;
    if (first === last) return `${week}. hafta: kalan maç ${at(first)} kapanır`;
    return `${week}. hafta: maçlar ${whenFull(first)} ile ${whenFull(last)} arasında tek tek kapanır`;
  }
  if (info.at === null) return `${week}. hafta: maç saatleri belli değil`;
  const t = Date.parse(info.at);
  if (info.closed) return `${week}. hafta: tahminler kapandı · ${whenFull(t)}`;
  return `${week}. hafta: tahminler ${info.source === "tentative" ? "en geç " : ""}${at(t)} kapanır`;
}

/**
 * "Tahmin kapanışı" kartı (13. iş): iki seçenekli düğme (Haftanın ilk maçına göre · Her maç ayrı) + dakika seçici
 * (0/15/30/60/120/180) + seçili haftanın önizlemesi. Seçim yerinde güncellenir; Kaydet yalnız değişen ayarı yazar.
 */
function closePanel(app, week) {
  const { state } = app;
  if (typeof state.store.setSetting !== "function" || state.store.mode === "yedek") return null;
  const model = state.model;
  const cur = closeRule(model);
  const draft = { mode: cur.mode, beforeMin: cur.beforeMin };
  const ro = app.readOnly();
  const preview = h("p", { class: "close-preview", "aria-live": "polite" });
  const ruleLine = h("p", { class: "fine" });
  const warn = h("p", { class: "note note-warn close-warn", hidden: true });
  const save = h("button", { type: "button", class: "btn btn-primary", disabled: true }, "Kaydet");
  const modeBtns = new Map(), minBtns = new Map();
  const paint = () => {
    for (const [k, b] of modeBtns) { b.classList.toggle("is-on", k === draft.mode); b.setAttribute("aria-pressed", k === draft.mode ? "true" : "false"); }
    for (const [k, b] of minBtns) { b.classList.toggle("is-on", k === draft.beforeMin); b.setAttribute("aria-pressed", k === draft.beforeMin ? "true" : "false"); }
    const now = app.now();
    const pm = previewCloseModel(model, draft.mode, draft.beforeMin, now);
    preview.textContent = closePreviewText(pm, week, now);
    ruleLine.textContent = closeRuleText(pm);
    warn.textContent = closeImpactText(closeImpact(model, draft.mode, draft.beforeMin, now));
    warn.hidden = !warn.textContent;
    save.disabled = ro || (draft.mode === cur.mode && draft.beforeMin === cur.beforeMin);
  };
  const seg = (cls, label, items, map, pick) => h("div", { class: ["seg-ctl", cls], role: "group", "aria-label": label },
    items.map(([k, text, full]) => {
      const b = h("button", {
        type: "button", class: "seg-btn", disabled: ro, title: full || null, "aria-label": full || null,
        onclick: () => { pick(k); paint(); },
      }, text);
      map.set(k, b);
      return b;
    }));
  // iki ayar tek çağrıda (close_rule): sunucu bir kez damgalar, ara bir kuralla kilit basılmaz
  save.addEventListener("click", async () => {
    if (draft.mode === cur.mode && draft.beforeMin === cur.beforeMin) return;
    // açık maçı hemen kapatan değişiklik onaysız yazılmaz (bir kez kilitlenen maç damgalanır, geri açılmaz)
    const n = closeImpact(model, draft.mode, draft.beforeMin, app.now());
    if (n > 0) {
      save.disabled = true;
      const ok = await modal({
        title: "Maçlar hemen kapanacak",
        body: h("div", null,
          h("p", null, h("b", null, `${n} maç`), " şu an tahmine açık; bu ayarla hemen kapanır ve herkesin tahmini açılır."),
          h("p", null, "Ayarı sonra geri almak bu maçları yeniden açmaz.")),
        buttons: [
          { label: "Yine de kaydet", value: true, kind: "danger" },
          { label: "Vazgeç", value: null, kind: "ghost" },
        ],
      });
      if (!ok) { paint(); return; }
    }
    save.disabled = true;
    await app.setSetting("close_rule", { close_mode: draft.mode, close_before_min: draft.beforeMin });
  });
  const open = (state.closePanelOpen ??= { v: false });
  const panel = h("details", {
    class: "panel panel-fold panel-close", open: open.v,
    ontoggle: (e) => { open.v = e.currentTarget.open; },
  },
  h("summary", { class: "panel-title" }, "Tahmin kapanışı", h("span", { class: "panel-sub" }, ` · ${closeRuleShort(model)}`)),
  h("div", { class: "set-row" },
    h("span", { class: "set-k" }, "Neye göre kapansın"),
    seg("seg-2 seg-wrap", "Kapanış kipi", Object.entries(MODE_LABEL).map(([k, t]) => [k, t]), modeBtns, (k) => { draft.mode = k; })),
  h("div", { class: "set-row" },
    h("span", { class: "set-k" }, "Maçtan ne kadar önce"),
    seg("seg-6", "Kapanış süresi", CLOSE_BEFORE_OPTIONS.map((m) => [m, minLabel(m), minFull(m)]), minBtns, (k) => { draft.beforeMin = k; })),
  h("div", { class: "set-row" }, preview, ruleLine, warn,
    h("p", { class: "fine" }, "Kapanmış maçlar kapalı kalır. Değişiklik hemen herkese geçer."),
    h("div", { class: "row-wrap" }, save)));
  paint();
  return panel;
}

/** Bir sözü gelecekte dolan panel (sunucu çağrısı). */
function asyncPanel(title, load, paint) {
  const body = h("div", null, h("p", { class: "fine" }, "Yükleniyor…"));
  const panel = h("section", { class: "panel" }, h("h2", { class: "panel-title" }, title), body);
  Promise.resolve().then(load).then(
    (data) => { body.replaceChildren(...[].concat(paint(data, panel) ?? []).filter(Boolean)); },
    (err) => { body.replaceChildren(h("p", { class: "fine" }, err?.message || "Okunamadı.")); },
  );
  return panel;
}

const ago = (iso, now) => {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "hiç";
  const m = Math.max(0, Math.round((now - t) / 60000));
  if (m < 1) return "az önce";
  if (m < 60) return `${m} dk önce`;
  if (m < 48 * 60) return `${Math.round(m / 60)} sa önce`;
  return formatIstanbul(iso);
};

function syncPanel(app) {
  return asyncPanel("Otomatik sonuç", () => app.state.store.syncStatus(), (rows) => {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return h("p", { class: "fine" }, "Henüz çekme yok. Sunucu her 5 dakikada bir sırayla haftaları çeker.");
    const now = app.now();
    const last = [...list].sort((a, b) => Date.parse(b.last_requested || 0) - Date.parse(a.last_requested || 0))[0];
    const pending = list.reduce((n, r) => Math.max(n, Number(r.pending_results) || 0), 0);
    const bad = list.filter((r) => r.last_note && (!r.last_ok || Date.parse(r.last_ok) < Date.parse(r.last_requested)));
    return [
      h("div", { class: "kv" },
        h("span", null, "Son çekme"), h("b", null, `${last.round ?? "?"}. hafta · ${ago(last.last_requested, now)}`),
        h("span", null, "Sonuç bekleyen"), h("b", null, String(pending))),
      bad.length ? h("ul", { class: "warn-list" }, bad.slice(0, 5).map((r) =>
        h("li", null, `${r.round}. hafta: ${String(r.last_note).slice(0, 80)}`))) : null,
    ];
  });
}

function conflictsPanel(app) {
  return asyncPanel("Çakışmalar", () => app.state.store.conflicts(), (rows) => {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return h("p", { class: "fine" }, "Çakışma yok: elle girilen sonuçlar otomatik skorla aynı.");
    return h("ul", { class: "conflicts" }, list.map((c) => {
      const w = Number(c.week), i = Number(c.idx);
      const [home, away] = FIXTURES[w - 1]?.[i] || ["?", "?"];
      return h("li", { class: "conflict" },
        h("div", { class: "conflict-head" }, h("b", null, `${w}. hafta`), ` ${home} – ${away}`),
        h("div", { class: "conflict-row" },
          h("span", null, sourceTag(c.source), " ", fmtScore({ home: c.res_home ?? c.home, away: c.res_away ?? c.away })),
          h("span", null, h("span", { class: "tag tag-src-api" }, "Otomatik"), " ", fmtScore({ home: c.api_home, away: c.api_away })),
          h("button", {
            type: "button", class: "btn btn-small",
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              await app.acceptApi(w, i);
            },
          }, "Otomatik skoru kullan")));
    }));
  });
}

function dataPanel(app) {
  const demo = app.state.store.mode === "demo";
  const backup = app.state.store.mode === "yedek";
  const importFile = h("input", {
    type: "file", accept: ".json,application/json", class: "visually-hidden", id: "import-file",
    onchange: (e) => { const f = e.target.files?.[0]; e.target.value = ""; app.importLegacyFile(f); },
  });
  const backupFile = h("input", {
    type: "file", accept: ".json,application/json", class: "visually-hidden", id: "backup-file",
    onchange: (e) => { const f = e.target.files?.[0]; e.target.value = ""; app.openBackupFile(f); },
  });
  const fileBtn = (input, id, label, kind) => h("label", {
    class: ["btn", kind], for: id, tabindex: "0",
    onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } },
  }, label);
  // nadir iş: varsayılan kapalı; düğmeler ikincil (sarı/birincil renk günlük işe, skor kaydetmeye kalır)
  const panel = h("details", { class: "panel panel-fold panel-data" },
    h("summary", { class: "panel-title" }, "Veri", h("span", { class: "panel-sub" }, demo || backup ? " · aktar, indir, demo" : " · aktar, indir")),
    h("div", { class: "row-wrap" },
      backup ? null : fileBtn(importFile, "import-file", "Eski veriyi aktar"),
      backup ? null : importFile,
      h("button", { type: "button", class: "btn", onclick: () => app.exportLegacy() },
        backup ? "Temiz kopyayı indir" : "Eski biçimde indir")),
    backup ? null : h("p", { class: "fine" }, `Son yedek: ${backupText(backupStatus(app.readPref(app.backupKey), app.now()))} · bu cihazda`),
    backup ? null : h("p", { class: "fine" }, "Eski sitenin .json yedeğini yükler; önce rapor gösterir, var olan kayıtları ezmez."));
  if (demo || backup) {
    const report = backup ? app.state.store.report : app.state.store.seedReport;
    panel.append(h("h3", { class: "panel-sub-title" }, "Demo"),
      h("div", { class: "row-wrap" },
        fileBtn(backupFile, "backup-file", "Yedeği aç (salt okunur)"),
        backupFile),
      h("details", { class: "report-list" },
        h("summary", null, backup ? "Yedeğin içe aktarma raporu" : "Örnek verinin içe aktarma raporu"),
        reportView(report)),
      demo ? h("div", { class: "row-wrap row-danger" },
        h("button", { type: "button", class: "btn btn-danger", onclick: () => app.resetDemo() }, "Demoyu sıfırla")) : null);
  }
  return panel;
}

// ---------- Oyuncular: hesap durumu + davet kodu ----------
// Yeni CSS sınıfları (tasarımcı için): invite-list, invite-row, invite-who, invite-state, invite-state-linked,
// invite-state-pending, invite-state-none, invite-out, invite-code, invite-share.

/** Davet sayfasının adresi: bu sayfa, sorgu ve çapa olmadan (ör. ?demo eklenmez). */
const siteUrl = () => `${location.origin}${location.pathname}`;

async function copyText(text, field) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // eski tarayıcı / izin yok: metni seçip eski yolla dene; olmazsa seçili kalır, elle kopyalanır
    try {
      field.focus();
      field.select();
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
}

function inviteState(r) {
  if (r.pending) return ["pending", r.linked ? "Yeni kod bekliyor" : "Davet bekliyor"];
  if (r.linked) return ["linked", "Bağlı"];
  return ["none", "Yok"];
}

/** Bildirim durumu: zil (açık: en az bir aktif abonelik) ya da — (kapalı). Hatırlatmayı admin kendisi yapar. */
function pushMark(p) {
  if (!p) return null;
  const on = p.push === true;
  const text = on ? (p.reminders === false ? "Bildirim açık, hatırlatma kapalı" : "Bildirim açık") : p.linked ? "Bildirim kapalı" : "Bildirim yok (hesap bağlı değil)";
  return h("span", { class: ["push-mark", on ? "is-on" : null], title: text, role: "img", "aria-label": text },
    on ? icon("bell", 16) : h("span", { "aria-hidden": "true" }, "—"));
}

/** Davet kodu + "Kopyala" + hazır metin (kod üretilince ve bağlantı koparılınca aynı kutu). */
function codeBox(label, code) {
  const msg = inviteShareText(siteUrl(), code);
  const share = h("textarea", { class: "input invite-share", readonly: true, rows: "3", "aria-label": `${label} için davet metni` });
  share.value = msg;
  return [
    h("b", { class: "invite-code" }, code),
    h("button", {
      type: "button", class: "btn btn-primary btn-small",
      onclick: async () => toast(await copyText(msg, share) ? "Kopyalandı" : "Kopyalanamadı — metni seçip kopyala", "info"),
    }, "Kopyala"),
    share,
  ];
}

function inviteRow(app, r, push = null) {
  const label = r.admin ? "Admin" : r.player;
  const [kind, text] = inviteState(r);
  const state = h("span", {
    class: ["tag", "invite-state", `invite-state-${kind}`],
    title: r.pending && r.expiresAt ? `${formatIstanbul(r.expiresAt)} tarihine kadar geçerli` : null,
  }, text);
  const out = h("div", { class: "invite-out" });
  out.hidden = true;
  const showCode = (code) => {
    out.replaceChildren(...codeBox(label, code));
    out.hidden = false;
    state.className = "tag invite-state invite-state-pending";
    state.textContent = r.linked ? "Yeni kod bekliyor" : "Davet bekliyor";
    btn.textContent = "Yeni kod üret";
  };
  const btn = h("button", {
    type: "button", class: "btn btn-small",
    onclick: async () => {
      btn.disabled = true;
      try {
        showCode(await app.state.store.createInvite(r.admin ? { admin: true } : { player: r.player }));
      } catch (err) {
        toast(`Kod üretilemedi: ${err?.message || "bilinmeyen hata"}`, "error");
      } finally {
        btn.disabled = false;
      }
    },
  }, "Davet kodu üret");
  // 14. iş: forma + hesap bağlantısını koparma (kopunca satır yeniden çizilir; yeni kod ayrı pencerede)
  const edit = !r.admin && hasAdminTools(app) ? h("button", {
    type: "button", class: "btn btn-small btn-ico", "aria-label": `${label}: forma ve hesap`, title: "Forma ve hesap",
    onclick: () => openPlayerEdit(app, r.player, {
      linked: r.linked,
      onCode: (code) => modal({ title: `${label} · yeni kod`, body: h("div", { class: "invite-out" }, codeBox(label, code)) }),
    }),
  }, icon("edit", 18)) : null;
  return h("li", { class: "invite-row" },
    h("span", { class: "invite-who" }, r.admin ? null : playerBadge(r.player, "sm"), h("span", null, label), pushMark(push)),
    state, h("span", { class: "invite-btns" }, btn, edit), out);
}

function playersPanel(app) {
  const store = app.state.store;
  // bildirim durumu okunamazsa (eski sunucu) satırlar zilsiz çizilir
  const load = () => Promise.all([
    store.inviteStatus(),
    typeof store.pushStatus === "function" ? Promise.resolve().then(() => store.pushStatus()).catch(() => null) : null,
  ]);
  return asyncPanel("Oyuncular", load, ([rows, pushRows]) => {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return h("p", { class: "fine" }, "Oyuncu yok.");
    const push = Array.isArray(pushRows) ? pushRows : [];
    const pushOf = (r) => push.find((p) => (r.admin ? p.admin : p.player === r.player)) || null;
    return [
      h("ul", { class: "invite-list" }, list.map((r) => inviteRow(app, r, pushOf(r)))),
      push.length ? h("p", { class: "fine push-legend" }, icon("bell", 14), " bildirim açık · — kapalı: o oyuncuya sen haber ver.") : null,
      h("p", { class: "fine" }, "Kod 7 gün geçerli, tek kullanımlık; yenisi üretilince eskisi geçersiz olur. Şifresini unutana da yeni kod ver."),
    ];
  });
}

// ---------- 5. tur: yedek, sonuç güveni, sezon ayarları ----------
const backupText = (st) => (!st.last ? "hiç" : st.days === 0 ? "bugün" : st.days === 1 ? "dün" : `${st.days} gün önce`);

/** Yedek hatırlatması: hiç yoksa ya da 7+ gün olduysa tek satır + "İndir". Değilse null (satır Veri'de). */
function backupNote(app) {
  if (app.state.store.mode === "yedek") return null;
  const st = backupStatus(app.readPref(app.backupKey), app.now());
  if (!st.due) return null;
  return h("div", { class: "note note-warn admin-note" },
    icon("download", 18),
    h("span", { class: "admin-note-text" }, h("b", null, "Yedek al"), ` · son yedek: ${backupText(st)}`),
    h("button", { type: "button", class: "btn btn-small", onclick: () => app.exportLegacy() }, "İndir"));
}

const WARN_TEXT = { gecikti: "Sonuç gecikti", takip_bitti: "Otomatik takip bitti · elle gir" };

/**
 * Üstte tek satır "Uyarılar (n)": yedek hatırlatması + sonuç uyarıları (yalnız varsa; dokununca açılır). Sonuç uyarıları
 * depodan sonradan gelir, sayı o zaman güncellenir. Satıra dokununca o hafta.
 */
function alertsPanel(app) {
  const open = (app.state.adminAlertsOpen ??= { v: false });
  const items = h("div", { class: "admin-alerts-body" });
  const count = h("span", { class: "admin-alerts-n" });
  const box = h("details", {
    class: "admin-alerts", open: open.v, hidden: true,
    ontoggle: (e) => { open.v = e.currentTarget.open; },
  }, h("summary", { class: "admin-alerts-sum" },
    h("span", { class: "warn-mark", "aria-hidden": "true" }, "!"),
    h("span", null, "Uyarılar ", count),
    h("span", { class: "match-chev", "aria-hidden": "true" })), items);
  let n = 0;
  const bump = (k) => { n += k; count.textContent = `(${n})`; box.hidden = n === 0; };
  const bn = backupNote(app);
  if (bn) { items.append(bn); bump(1); }
  if (typeof app.state.store.resultWarnings !== "function" || app.state.store.mode === "yedek") return box;
  Promise.resolve().then(() => app.state.store.resultWarnings()).then((rows) => {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return;
    items.append(h("ul", { class: "warn-rows" }, list.slice(0, 8).map((r) => h("li", null,
      h("button", {
        type: "button", class: ["warn-row", `is-${r.kind}`],
        onclick: () => { if (app.state.week !== r.week) app.setWeek(r.week); },
      },
      h("span", { class: "warn-mark", "aria-hidden": "true" }, "!"),
      h("span", { class: "warn-text" }, h("b", null, WARN_TEXT[r.kind]),
        h("span", { class: "warn-when" }, `${r.week}. hafta ${CLUBS[r.home]?.code || r.home}–${CLUBS[r.away]?.code || r.away}${r.kickoff ? ` · ${formatIstanbul(r.kickoff)}` : ""}`)),
      h("span", { class: "warn-go", "aria-hidden": "true" }, "›"))))),
      ...(list.length > 8 ? [h("p", { class: "fine" }, `+${list.length - 8} maç daha`)] : []));
    bump(list.length);
  }, () => { /* uyarı okunamadı: sessiz */ });
  return box;
}

const OP_TEXT = { insert: "girildi", update: "değişti", delete: "silindi" };
const SRC_TEXT = { api: "otomatik", admin: "elle", legacy: "eski site" };
const scoreText = (e) => (e.home === null || e.away === null ? "–" : `${e.home}-${e.away}`);

/** Sonuç kaydı: son 20 değişiklik (kim, kaynak, eski → yeni, ne zaman). */
function logPanel(app) {
  if (typeof app.state.store.resultLog !== "function" || app.state.store.mode === "yedek") return null;
  const body = h("div", null, h("p", { class: "fine" }, "Yükleniyor…"));
  const panel = h("details", { class: "panel panel-fold" },
    h("summary", { class: "panel-title" }, "Sonuç kaydı", h("span", { class: "panel-sub" }, " · son 20")), body);
  let loaded = false;
  panel.addEventListener("toggle", () => {
    if (!panel.open || loaded) return;
    loaded = true;
    Promise.resolve().then(() => app.state.store.resultLog(20)).then((rows) => {
      const list = Array.isArray(rows) ? rows : [];
      if (!list.length) { body.replaceChildren(h("p", { class: "fine" }, "Kayıt yok.")); return; }
      body.replaceChildren(h("ol", { class: "log-list" }, list.map((r) => h("li", { class: "log-row" },
        h("span", { class: "log-match" }, h("b", null, `${r.week}.`), ` ${CLUBS[r.home]?.code || r.home}–${CLUBS[r.away]?.code || r.away}`),
        h("span", { class: "log-change" }, r.op === "insert" ? scoreText(r.new) : r.op === "delete" ? `${scoreText(r.old)} → –` : `${scoreText(r.old)} → ${scoreText(r.new)}`,
          h("span", { class: "log-op" }, ` ${OP_TEXT[r.op]}`)),
        h("span", { class: "log-who" }, r.actor || "Sunucu", r.op !== "delete" && SRC_TEXT[r.new.source] ? ` · ${SRC_TEXT[r.new.source]}` : ""),
        h("span", { class: "log-at" }, formatIstanbul(r.at))))));
    }, (err) => { body.replaceChildren(h("p", { class: "fine" }, err?.message || "Okunamadı.")); });
  });
  return panel;
}

/** Sezon ayarları + sezon tahmini cevapları (tek katlı kart). */
function seasonPanel(app) {
  const { state } = app;
  const model = state.model;
  if (typeof state.store.setSetting !== "function" || state.store.mode === "yedek") return null;
  const now = app.now();
  const locked = seasonLocked(model, now);
  const lockIso = new Date(seasonLockAt(model)).toISOString();
  const lockInput = h("input", { type: "datetime-local", class: "input", value: isoToIstanbulInput(lockIso), "aria-label": "Sezon tahmini kilidi (İstanbul)", disabled: app.readOnly() });
  const relInput = h("select", { class: "input input-narrow", "aria-label": "Düşen takım sayısı", disabled: app.readOnly() },
    [1, 2, 3, 4, 5, 6].map((n) => h("option", { value: String(n), selected: n === relegationCount(model) }, String(n))));
  // 14. iş: kural haftası (rules_from_week) Admin'de görünür; değişiklik puanları geriye dönük etkilediği için sorar
  const rules = rulesFromWeek(model);
  const rulesInput = h("select", { class: "input input-narrow input-week", "aria-label": "Joker ve derbinin başladığı hafta", disabled: app.readOnly() },
    Array.from({ length: WEEKS }, (_, i) => i + 1).map((n) => h("option", { value: String(n), selected: n === rules }, `${n}. hafta`)),
    h("option", { value: String(RULES_OFF), selected: rules === RULES_OFF }, "Kapalı"));
  const saveRules = async () => {
    const v = Number(rulesInput.value);
    if (v === rules) return;
    const ok = await modal({
      title: "Puanlar değişebilir",
      body: h("p", null, `Joker ve derbi ×2 ${v === RULES_OFF ? "kapanır" : `${v}. haftadan başlar`}. Oynanmış haftaların puanı da buna göre yeniden hesaplanır.`),
      buttons: [{ label: "Kaydet", value: true, kind: "primary" }, { label: "Vazgeç", value: null, kind: "ghost" }],
    });
    if (ok) app.setSetting("rules_from_week", v);
  };
  const answers = model.seasonAnswers || {};
  const label = { champion: "Şampiyon", top4: "İlk 4", relegated: "Düşenler" };
  return h("details", { class: "panel panel-fold" },
    h("summary", { class: "panel-title" }, "Sezon ayarları", h("span", { class: "panel-sub" }, ` · kilit ${lockText(model)}`)),
    h("div", { class: "set-row" },
      h("span", { class: "set-k" }, "Joker ve derbi ×2 hangi haftadan"),
      h("div", { class: "row-wrap" }, rulesInput,
        h("button", { type: "button", class: "btn btn-small", disabled: app.readOnly(), onclick: () => saveRules() }, "Kaydet"))),
    h("div", { class: "set-row" },
      h("span", { class: "set-k" }, "Sezon tahmini kilidi"),
      h("div", { class: "row-wrap" }, lockInput,
        h("button", {
          type: "button", class: "btn btn-small", disabled: app.readOnly(),
          onclick: () => {
            const v = istanbulInputToIso(lockInput.value);
            if (!v) { lockInput.focus(); return; }
            app.setSetting("season_lock_at", v);
          },
        }, "Kaydet")),
      locked ? h("p", { class: "fine" }, "Kilit geçti: yalnız geri alınabilir, ileri alınamaz.") : null),
    h("div", { class: "set-row" },
      h("span", { class: "set-k" }, "Düşen takım sayısı"),
      h("div", { class: "row-wrap" }, relInput,
        h("button", { type: "button", class: "btn btn-small", disabled: app.readOnly(), onclick: () => app.setSetting("relegation_count", Number(relInput.value)) }, "Kaydet"))),
    h("div", { class: "set-row" },
      h("span", { class: "set-k" }, "Nihai cevaplar", h("span", { class: "panel-sub" }, " · puanlar buna göre")),
      h("ul", { class: "ans-list" }, SEASON_QUESTIONS.map((q, k) => h("li", { class: "ans-row" },
        h("span", { class: "ans-k" }, label[q]),
        h("span", { class: "ans-v" }, Array.isArray(answers[q]) ? answers[q].map((t) => CLUBS[t]?.code || t).join(" · ") : "–"),
        h("button", { type: "button", class: "btn btn-small", disabled: app.readOnly(), onclick: () => openSeasonPicker(app, { admin: true, start: k }) },
          Array.isArray(answers[q]) ? "Değiştir" : "Gir"))))));
}

export function renderAdmin(app) {
  const { state } = app;
  const week = state.week;
  const editable = !app.readOnly();
  if (editable) app.beginDraft("res", null, week);

  const view = h("div", { class: "view view-admin" });
  view.append(alertsPanel(app));
  const tools = hasAdminTools(app);
  view.append(app.weekPicker());
  if (tools) view.append(weekControlCard(app, week));
  // kapanış bilgisi Hafta kontrolü kartında; satırda yalnız "3/9 sonuç" / "Kesinleşti" kalır (sonuç yoksa boş satır çizilmez)
  if (!tools || Object.keys(state.model.results[week] || {}).length) view.append(weekHeader(app, { compact: true, hideLock: tools }));
  const fx = state.model.fixtures?.[week] || {};
  // saati kesin olmayan maç (yer tutucu ya da bilinmiyor); uzak haftalarda (10 günden ileri) uyarı yok
  const soon = (iso) => Date.parse(iso) - app.now() < 10 * 86400000;
  const unsure = Object.values(fx).filter((f) => f && (!f.kickoff || (f.tentative && soon(f.kickoff)))).length;
  if (unsure && !state.model.deadlines[week]) {
    view.append(h("p", { class: "note note-warn" },
      `${unsure} maçın saati kesin değil, kapanış tahmini. İstersen aşağıdan son saat koy.`));
  }
  const list = h("div", { class: "matches" });
  for (let i = 0; i < MATCHES_PER_WEEK; i++) list.append(resultCard(app, week, i, editable));
  // buradaki −/+ tahmin değil gerçek skor: karışmasın diye başlık söyler
  view.append(h("h2", { class: "panel-title res-title" }, "Maç sonuçları",
    h("span", { class: "panel-sub" }, tools ? "Buraya gerçek skor yazılır. Tahmin için: Tahmin düzelt" : "Gerçek skor")), list);
  view.append(deadlinePanel(app, week));
  const cp = closePanel(app, week);
  if (cp) view.append(cp);
  if (tools) view.append(adminLogPanel(app));
  if (state.store.mode !== "yedek") view.append(conflictsPanel(app), syncPanel(app));
  const lp = logPanel(app);
  if (lp) view.append(lp);
  const sp = seasonPanel(app);
  if (sp) view.append(sp);
  if (typeof state.store.inviteStatus === "function") view.append(playersPanel(app));
  view.append(dataPanel(app));
  return view;
}
