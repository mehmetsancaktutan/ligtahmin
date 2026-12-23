// Uygulama: mod seçimi (demo / Supabase), giriş, üst şerit, sekmeler, taslak (kaydedilmemiş değişiklik; 5. turdan beri
// tahmin taslağı localStorage'da da durur ve açılışta geri gelir), kaydetme çubuğu, anında güncelleme, saat (geri sayım ve
// kilit geçişi).
// 6. tur: haftalık kilit (lock.js tek tanım; saat geçişi tick'te), bildirim kartı için bu cihazın bildirim durumu (checkPush).
// 7. tur: app.thisWeek() (takım penceresi fikstürü bu haftaya kaydırır), Puan > Süper Lig durumu (ligVenue, ligNote).
// 8. tur: tek tarz (Gece); tarz düğmesi yok, eski "akd-theme" tercihi açılışta silinir.
// 9. tur: Puan > Haftalar durumu (histWeek, histPlayer).

import { PLAYERS, ADMIN, WEEKS, MATCHES_PER_WEEK, INPUT_MAX, isPlayer, isIdx, setPlayerTeams } from "./data.js";
import { currentWeek, resolvedCount, isComplete } from "./scoring.js";
import { isLocked, isWritable, deadlinePassed, kickoffWeek, kickoffPassed } from "./lock.js";
import { StoreError, legacyPayload, BACKUP_KEY } from "./store.js";
import { createDemoStore, createBackupStore, parseDemoNow } from "./store-demo.js";
import { fromLegacy } from "./legacy.js";
import {
  pickMode, PLAYER_LOGIN, ADMIN_LOGIN, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_JS_URL,
} from "./config.js";
import { registerServiceWorker, updateServiceWorker, listenInstallPrompt, currentSubscription, setBadge, platformInfo } from "./push.js";
import { h, clear, playerBadge, teamColors, modal, closeModal, toast, icon, ballMark, settleHistory } from "./ui/dom.js";
import { renderPredict } from "./ui/predict.js";
import { renderStandings } from "./ui/standings.js";
import { renderStats } from "./ui/stats.js";
import { renderAdmin, reportView, importResultView } from "./ui/admin.js";
import { renderLogin } from "./ui/login.js";
import { openMenu } from "./ui/settings.js";
import { onModel, resetFor, sinceBand } from "./ui/live.js";
import { reducedMotion } from "./ui/viz.js";
import { formatIstanbul, withTimeout } from "./util.js";

const ME_KEY = "akd-me";
const LOGIN_KEY = "akd-login";   // bu cihazda en son girilen giriş adı (şifre değil)
/** 8. tur: tek tarz (Gece). Eski tarz tercihi okunmaz, açılışta silinir. */
const OLD_THEME_KEY = "akd-theme";
const THEME = "gece";
const DRAFT_KEY = (mode, player) => `akd-draft-v1:${mode}:${player}`;
const backupKey = () => `${BACKUP_KEY}:${state.mode}`;
const TABS = [
  { id: "tahmin", label: "Tahmin" },
  { id: "puan", label: "Puan" },
  { id: "istatistik", label: "İstatistik" },
  { id: "admin", label: "Admin", adminOnly: true },
];
const LIVE_DEBOUNCE = 800;

const prefs = {
  get(key) { try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; } },
  set(key, v) { try { globalThis.localStorage?.setItem(key, v); } catch { /* yok say */ } },
  remove(key) { try { globalThis.localStorage?.removeItem(key); } catch { /* yok say */ } },
};

let demoStore = null;
let liveStore = null;        // demo ya da Supabase deposu (yedek açıkken geri dönülecek olan)

const state = {
  mode: "demo",              // "demo" | "supabase"
  store: null,
  session: null,             // Supabase: {userId, playerId, player, isAdmin}
  needLogin: false,
  loginPick: null,           // davet kodu ekranında seçilen boştaki isim
  loginView: null,           // null (kendiliğinden) | "list" | "form"
  loginName: null,           // "Hesabım var" alanındaki ad
  openNames: undefined,      // hesabı açılmamış isimler; undefined: okunmadı, null: okunamadı
  loginError: null,
  model: null,
  me: null,
  tab: "tahmin",
  week: 1,
  viewPlayer: PLAYERS[0],
  statsPlayer: null,
  h2hA: PLAYERS[0],
  h2hB: PLAYERS[1],
  openRow: null,
  nowTs: Date.now(),
  loadError: null,
  justSaved: false,
  liveOk: true,
  netOk: typeof navigator === "undefined" ? true : navigator.onLine !== false,
  statsSeg: "sezon",         // İstatistik: "sezon" | "oyuncu" | "karsilastir"
  puanSeg: "sezon",          // Puan: "sezon" | "haftalar" | "ikinci" | "tahmin" | "kupa" | "lig" (yalnız aktif olanlar görünür)
  histWeek: null,            // Puan > Haftalar: matrisi açık hafta (yoksa en son kapanmış hafta)
  histPlayer: null,          // Puan > Haftalar: çerçeveli oyuncu sütunu (puan tablosundaki "Haftalar ›")
  puanBy: "puan",            // Puan > Sezon sıralama ölçütü: stats.STANDING_KEYS
  reactions: {},             // {hafta: store.reactions(hafta)} — model'e karışmaz, ayrı yüklenir
  reactionsStore: null,      // önbelleğin ait olduğu depo (depo değişince sıfırlanır)
  reactOpen: null,           // açık tepki seçici "hafta:idx:oyuncu"
  since: null,               // son girişten beri özeti (bant); kapatılınca ya da Puan'dan çıkınca null
  sinceShown: false,         // bant bir kez Puan'da gösterildi
  push: null,                // bu cihazın bildirim durumu {on, key, info, perm} (bilinmiyorsa null; bildirim kartı)
  pushFor: null,             // durumun okunduğu depo
  ligVenue: "all",           // Puan > Süper Lig: "all" | "home" | "away"
  ligNote: false,            // Süper Lig tablosunda "?" sıralama notu açık mı (satıra dokununca takım penceresi açılır)
};

let draft = null; // {kind: "pred"|"res", player, week, values: Map<idx, {home, away}>}

// ---------- Yardımcılar ----------
/** Saat: depo veriyorsa onunki (demo ?simdi=... zaman yolculuğu), yoksa gerçek saat. Supabase deposu gerçek saati verir. */
const clock = () => {
  const t = typeof state.store?.now === "function" ? state.store.now() : NaN;
  return Number.isFinite(t) ? t : Date.now();
};
const isAdmin = () => (state.mode === "supabase" && state.store === liveStore ? !!state.session?.isAdmin : state.me === ADMIN);
const readOnly = () => state.store.readOnly;
const now = () => state.nowTs;
// Realtime kanalı (websocket) kopukken HTTP çalışır ve kayıt yapılabilir: "çevrimdışı" yalnız ağ yokken (11. tur).
// Kanal geri gelince kaçırılanlar yeniden okunur (startLive), uygulamaya dönünce de okunur (visibilitychange).
const online = () => state.netOk;

function savedEntry(kind, player, week, idx) {
  const e = kind === "pred" ? state.model.predictions[player]?.[week]?.[idx] : state.model.results[week]?.[idx];
  return e || null;
}

const sameEntry = (a, b) => (a?.home ?? null) === (b?.home ?? null) && (a?.away ?? null) === (b?.away ?? null);

/** Açılış haftası: son saat varsa eski kural; yoksa başlama saatlerine göre. */
function openingWeek(model, t) {
  for (let w = 1; w <= WEEKS; w++) {
    const d = Date.parse(model.deadlines[w] ?? "");
    if (Number.isFinite(d) && d > t) return currentWeek(model, t);
  }
  return kickoffWeek(model, t) ?? currentWeek(model, t);
}

// ---------- Taslak ----------
// Kaydedilmemiş tahmin taslağı localStorage'da da durur (oyuncu başına tek hafta): uygulama kapanırsa ya da bağlantı
// koparsa açılışta geri gelir. Kilitlenen maçların taslağı atılır. Sonuç taslağı (admin) yalnız bellekte.
const draftStorable = () => state.store && state.store === liveStore && !state.store.readOnly && state.mode;

function readStoredDraft(player) {
  if (!isPlayer(player) || !draftStorable()) return null;
  try {
    const v = JSON.parse(prefs.get(DRAFT_KEY(state.mode, player)) || "null");
    if (!v || v.player !== player || !Number.isInteger(v.week) || v.week < 1 || v.week > WEEKS || typeof v.values !== "object" || !v.values) return null;
    const values = new Map();
    const ok = (x) => x === null || (Number.isInteger(x) && x >= 0 && x <= INPUT_MAX);
    for (const [k, e] of Object.entries(v.values)) {
      const idx = Number(k);
      if (!isIdx(idx) || !e || !ok(e.home ?? null) || !ok(e.away ?? null)) continue;
      values.set(idx, { home: e.home ?? null, away: e.away ?? null });
    }
    return { week: v.week, values };
  } catch { return null; }
}

function persistDraft() {
  if (draft?.kind !== "pred" || !isPlayer(draft.player) || !draftStorable()) return;
  const key = DRAFT_KEY(state.mode, draft.player);
  if (!draft.values.size) { prefs.remove(key); return; }
  const values = {};
  for (const [idx, e] of draft.values) values[idx] = { home: e.home, away: e.away };
  prefs.set(key, JSON.stringify({ v: 1, player: draft.player, week: draft.week, values, at: Date.now() }));
}

function forgetStoredDraft(player) {
  if (isPlayer(player) && state.mode) prefs.remove(DRAFT_KEY(state.mode, player));
}

/** Açılış haftası için: bu oyuncunun hâlâ açık maçta kaydedilmemiş taslağı olan hafta (yoksa null). */
function storedDraftWeek(player) {
  const st = readStoredDraft(player);
  if (!st || !state.model) return null;
  for (const idx of st.values.keys()) if (isWritable(state.model, st.week, idx, state.nowTs)) return st.week;
  return null;
}

function beginDraft(kind, player, week) {
  if (draft && draft.kind === kind && draft.player === player && draft.week === week) return;
  draft = { kind, player, week, values: new Map() };
  if (kind !== "pred") return;
  const st = readStoredDraft(player);
  if (!st || st.week !== week) return;
  let restored = 0, dropped = 0;
  for (const [idx, e] of st.values) {
    if (!isWritable(state.model, week, idx, state.nowTs)) { dropped++; continue; }
    if (sameEntry(e, savedEntry(kind, player, week, idx))) continue;
    draft.values.set(idx, e);
    restored++;
  }
  persistDraft();   // atılanlar depodan da gitsin
  // çizim sürerken değil, hemen sonra bildir (kaydet çubuğu zaten görünür)
  if (restored || dropped) {
    setTimeout(() => {
      if (dropped && !restored) toast("Maç başladı; kaydedilmemiş tahminler gitti.", "warn");
      else toast(`Kaydedilmemiş ${restored} tahmin geri geldi${dropped ? ` · ${dropped} maç başladı, gitti` : ""}. Kaydet'e bas.`, dropped ? "warn" : "info");
    }, 0);
  }
}

function draftEntry(idx) {
  if (draft?.values.has(idx)) return draft.values.get(idx);
  return draft ? savedEntry(draft.kind, draft.player, draft.week, idx) : null;
}

function setDraftSide(idx, side, value) {
  if (!draft) return;
  const cur = { home: null, away: null, ...(draftEntry(idx) || {}) };
  cur[side] = value;
  const saved = savedEntry(draft.kind, draft.player, draft.week, idx);
  if (sameEntry(cur, saved)) draft.values.delete(idx);
  else draft.values.set(idx, { home: cur.home, away: cur.away });
  persistDraft();
  updateSaveBar();
}

function clearDraftMatch(idx) {
  if (!draft) return;
  const saved = savedEntry(draft.kind, draft.player, draft.week, idx);
  if (!saved) draft.values.delete(idx);
  else draft.values.set(idx, { home: null, away: null });
  persistDraft();
  updateSaveBar();
}

function pending() {
  const changes = {};
  const half = [];
  let count = 0;
  if (!draft || !state.model) return { changes, half, count };
  for (const [idx, e] of draft.values) {
    const saved = savedEntry(draft.kind, draft.player, draft.week, idx);
    if (sameEntry(e, saved)) continue;
    if (e.home === null && e.away === null) {
      if (saved) { changes[idx] = null; count++; }
    } else if (e.home === null || e.away === null) {
      half.push(idx);
    } else {
      changes[idx] = { home: e.home, away: e.away };
      count++;
    }
  }
  return { changes, half, count };
}

const isDirty = () => {
  const p = pending();
  return p.count > 0 || p.half.length > 0;
};

/** Kilitlenen maçların kaydedilmemiş tahminlerini taslaktan atar; atılan sayısını döner. */
function pruneLockedDraft() {
  if (draft?.kind !== "pred" || !state.model) return 0;
  let dropped = 0;
  for (const idx of [...draft.values.keys()]) {
    if (!isWritable(state.model, draft.week, idx, state.nowTs)) { draft.values.delete(idx); dropped++; }
  }
  if (dropped) persistDraft();
  return dropped;
}

async function save() {
  if (!draft || readOnly()) return false;
  const { changes, half, count } = pending();
  if (count === 0) {
    if (half.length) toast(`Yarım ${draft.kind === "res" ? "skor" : "tahmin"} kaydedilmez — iki skoru da gir.`, "warn");
    return false;
  }
  const d = draft;
  if (d.kind === "res") {
    // başlamamış maça sonuç: kaydedilince maç herkes için kilitlenir ve tahminler açılır (geri alınmaz)
    const early = Object.entries(changes)
      .filter(([idx, e]) => e && !state.model.results[d.week]?.[idx] && !kickoffPassed(state.model, d.week, Number(idx), clock()))
      .map(([idx]) => Number(idx) + 1);
    if (early.length) {
      const ok = await modal({
        title: "Maç başlamadı",
        body: h("div", null,
          h("p", null, `${early.join(", ")}. maç henüz başlamadı.`),
          h("p", null, "Kaydedersen maç kilitlenir ve herkesin tahmini açılır. Sonucu silmek kilidi açmaz.")),
        buttons: [
          { label: "Yine de kaydet", value: true, kind: "danger" },
          { label: "Vazgeç", value: null, kind: "ghost" },
        ],
      });
      if (!ok) return false;
    }
  }
  setSaveBusy(true);
  try {
    if (d.kind === "pred") await state.store.savePredictions(d.player, d.week, changes);
    else await state.store.saveResults(d.week, changes);
    // yazma oldu; yeniden okuma ayrı: okuma ağdan düşerse "Kaydedilemedi" denmez (11. tur)
    let fresh = true;
    try { state.model = await state.store.load(); } catch { fresh = false; }
    if (!fresh && d.kind === "pred") {
      // kaydedilen tahminleri eldeki modele yaz (ekran eski değeri göstermesin); tam veri az sonra yeniden okunur
      const byWeek = (state.model.predictions[d.player] ??= {});
      const cur = (byWeek[d.week] ??= {});
      for (const [idx, e] of Object.entries(changes)) { if (e) cur[idx] = { ...e }; else delete cur[idx]; }
    }
    if (!fresh) scheduleReload(1500);
    // sonuç (admin) yeniden okunamadıysa taslak kalır; yeniden okuma gelince kaydedilenler taslaktan düşer
    if (fresh || d.kind === "pred") for (const idx of Object.keys(changes)) d.values.delete(Number(idx));
    if (draft === d) persistDraft();
    state.justSaved = true;
    setTimeout(() => { state.justSaved = false; updateSaveBar(); }, 1800);
    render();
    if (pending().half.length) toast(`Kaydedildi ✓ · ${count} ${d.kind === "res" ? "skor" : "tahmin"}`);
    if (swReloadPending) setTimeout(reloadForNewVersion, 1500);   // bekleyen yeni sürüm: kayıttan sonra yenile
    return true;
  } catch (err) {
    if (err instanceof StoreError && err.code === "LOCKED") {
      state.nowTs = clock();
      let reloaded = true;
      try { state.model = await state.store.load(); } catch { reloaded = false; /* eski model kalır */ }
      state.nowTs = clock();   // sunucu saati farkı yüklemede ölçülür
      const idxs = err.detail?.idx || [];
      // yalnız taze modelle: eski modelde açık görünen maç için taslak silinmesin
      const serverOnly = reloaded && idxs.length > 0 && idxs.every((idx) => isWritable(state.model, d.week, idx, state.nowTs));
      for (const idx of idxs) {
        // sunucu reddetti ama bu cihazın saatine göre maç açık (telefon saati geride): yine de taslaktan at, döngü olmasın
        if (serverOnly || !isWritable(state.model, d.week, idx, state.nowTs)) d.values.delete(idx);
      }
      if (draft === d) persistDraft();
      if (serverOnly) {
        toast("Sunucuya göre tahminler kapandı; kaydedilmedi. Telefonunun saatini kontrol et.", "error");
        render();
        return false;
      }
      toast(pending().count
        ? "Maç başladı: kilitli maçlar kaydedilmedi. Diğerlerini tekrar kaydet."
        : "Maç başladı: kilitli maçlar kaydedilmedi.", "error");
      render();
    } else if (err instanceof StoreError && err.code === "AUTH" && state.mode === "supabase") {
      toast("Oturum süresi doldu; yeniden gir. Değişiklikler bu sayfada duruyor.", "error");
    } else {
      toast(`Kaydedilemedi: ${err?.message || "bilinmeyen hata"}`, "error");
    }
    return false;
  } finally {
    setSaveBusy(false);
  }
}

function discard() {
  if (draft) { draft.values.clear(); persistDraft(); }
  render();
}

/** Kaydedilmemiş değişiklik varsa sorar; devam edilecekse fn çalışır. */
async function guard(fn) {
  if (isDirty()) {
    const { count, half } = pending();
    const parts = [];
    if (count) parts.push(`${count} değişiklik`);
    if (half.length) parts.push(`${half.length} yarım ${draft?.kind === "res" ? "skor" : "tahmin"}`);
    const choice = await modal({
      title: "Kaydedilmedi",
      body: h("p", null, `${parts.join(" ve ")} kaydedilmedi.`),
      buttons: [
        ...(count ? [{ label: "Kaydet ve geç", value: "save", kind: "primary" }] : []),
        { label: "Kaydetmeden geç", value: "drop", kind: "danger" },
        { label: "Vazgeç", value: null, kind: "ghost" },
      ],
    });
    if (choice === null) return false;
    if (choice === "save") {
      const ok = await save();
      if (!ok) return false;
    }
  }
  // geçildi: bellekteki taslak (kaydedilen dışındakiler) atıldı; depodaki kopyası da
  if (draft?.kind === "pred") forgetStoredDraft(draft.player);
  draft = null;
  await fn();
  return true;
}

// ---------- Gezinme ----------
const setWeek = (w) => {
  const week = Math.min(WEEKS, Math.max(1, w));
  if (week === state.week) return;
  guard(() => { state.week = week; render(); });
};

const setTab = (tab) => {
  if (tab === state.tab) return;
  guard(() => { state.tab = tab; render({ animate: true }); window.scrollTo({ top: 0 }); });
};

const setViewPlayer = (p) => {
  if (p === state.viewPlayer) return;
  guard(() => { state.viewPlayer = p; render(); });
};

function setMe(me) {
  return guard(() => {
    state.me = me;
    prefs.set(ME_KEY, me);
    state.viewPlayer = isPlayer(me) ? me : state.viewPlayer;
    if (isPlayer(me)) state.statsPlayer = me;
    if (state.tab === "admin" && me !== ADMIN) state.tab = "tahmin";
    state.store?.actAs?.(isPlayer(me) ? me : null);   // demo: tepki kim adına
    state.reactions = {};
    state.reactOpen = null;
    resetFor();
    state.since = state.model ? onModel(state.model, me) : null;
    state.sinceShown = false;
    checkPush();
    render();
  });
}

/** Tek tarz: Gece sabit (index.html'de de data-theme="gece"). Eski "kupon"/"saha" tercihi silinir, okunmaz. */
function applyTheme() {
  document.documentElement.dataset.theme = THEME;
  prefs.remove(OLD_THEME_KEY);
}

// ---------- Hafta seçici (Tahmin ve Admin ortak) ----------
function weekStatus(w) {
  const res = resolvedCount(state.model, w);
  if (res === MATCHES_PER_WEEK) return { cls: "st-done", label: "kesinleşti" };
  if (res > 0) return { cls: "st-partial", label: "kısmi" };
  if (isPlayer(state.me)) {
    const mine = state.model.predictions[state.me]?.[w] || {};
    let n = 0;
    for (let i = 0; i < MATCHES_PER_WEEK; i++) if (isComplete(mine[i])) n++;
    if (n === MATCHES_PER_WEEK) return { cls: "st-full", label: "tahminim tam" };
    if (n > 0) return { cls: "st-some", label: `${n}/9 tahmin` };
  }
  return { cls: "st-empty", label: "boş" };
}

function weekPicker() {
  const strip = h("div", { class: "wk-strip", role: "group", "aria-label": "Haftalar" });
  for (let w = 1; w <= WEEKS; w++) {
    const st = weekStatus(w);
    strip.append(h("button", {
      type: "button",
      class: ["wk-pill", st.cls, w === state.week ? "is-active" : null],
      "aria-current": w === state.week ? "true" : null,
      "aria-label": `${w}. hafta, ${st.label}`,
      title: `${w}. hafta · ${st.label}`,
      onclick: () => setWeek(w),
    }, h("span", { class: "wk-num" }, String(w)), h("span", { class: "wk-dot", "aria-hidden": "true" })));
  }
  const prev = h("button", {
    type: "button", class: "wk-arrow", "aria-label": "Önceki hafta", disabled: state.week <= 1,
    onclick: () => setWeek(state.week - 1),
  }, "‹");
  const next = h("button", {
    type: "button", class: "wk-arrow", "aria-label": "Sonraki hafta", disabled: state.week >= WEEKS,
    onclick: () => setWeek(state.week + 1),
  }, "›");
  const wrap = h("div", { class: "wk" }, prev, strip, next);
  requestAnimationFrame(() => {
    const active = strip.querySelector(".is-active");
    if (active) strip.scrollLeft = active.offsetLeft - strip.clientWidth / 2 + active.offsetWidth / 2;
  });
  return wrap;
}

// ---------- Kaydetme çubuğu ----------
let saveBusy = false;
function setSaveBusy(v) { saveBusy = v; updateSaveBar(); }

function updateSaveBar() {
  const bar = document.getElementById("savebar");
  if (!bar) return;
  clear(bar);
  const { count, half } = pending();
  if (state.needLogin || (count === 0 && half.length === 0)) {
    if (state.justSaved && !state.needLogin) {
      bar.append(h("div", { class: "savebar-inner is-saved" }, h("span", { class: "savebar-ok" }, "Kaydedildi ✓")));
      bar.hidden = false;
    } else {
      bar.hidden = true;
    }
    return;
  }
  const info = [];
  if (count) info.push(`${count} değişiklik`);
  if (half.length) info.push(h("span", { class: "savebar-warn" }, `${half.length} yarım`));
  const label = [];
  info.forEach((x, i) => { if (i) label.push(" · "); label.push(x); });
  bar.append(h("div", { class: "savebar-inner" },
    h("span", { class: "savebar-info" }, label),
    h("button", { type: "button", class: "btn btn-ghost", onclick: discard, disabled: saveBusy }, "Geri al"),
    h("button", {
      type: "button", class: "btn btn-primary savebar-save", onclick: save, disabled: saveBusy || count === 0,
    }, saveBusy ? "Kaydediliyor…" : draft?.kind === "res" ? "Sonuçları kaydet" : "Kaydet")));
  bar.hidden = false;
}

// ---------- Demo: "Sen kimsin?" ----------
function openMePicker(first = false) {
  const card = (name) => {
    const [c1, c2] = teamColors(name);
    return h("button", {
      type: "button", class: ["me-card", state.me === name ? "is-active" : null],
      style: { "--c1": c1, "--c2": c2 },
      onclick: (e) => { e.currentTarget.closest(".modal").closeModal(name); },
    }, h("span", { class: "me-card-band", "aria-hidden": "true" }), h("span", { class: "me-card-name" }, name));
  };
  const body = h("div", null,
    h("div", { class: "me-grid" }, PLAYERS.map(card)),
    h("button", {
      type: "button", class: ["me-admin", state.me === ADMIN ? "is-active" : null],
      onclick: (e) => { e.currentTarget.closest(".modal").closeModal(ADMIN); },
    }, "Admin"),
    h("p", { class: "fine" }, "Demo: seçimin bu cihazda hatırlanır."));
  modal({ title: first ? "Sen kimsin?" : "Oyuncu değiştir", body, dismissable: !first, wide: true }).then((choice) => {
    if (choice && choice !== state.me) setMe(choice);
  });
}

// ---------- Supabase: oturum ----------
async function signIn(login, password) {
  try {
    const sess = await withTimeout(state.store.signIn(login, password), 15000);
    if (!sess) return "Giriş yapılamadı.";
    state.loginPick = null;
    state.loginView = null;
    state.loginName = null;
    state.loginError = null;
    await afterLogin(sess);
    return null;
  } catch (err) {
    if (err instanceof StoreError && err.code === "AUTH") return "Şifre yanlış";
    return err?.message || "Giriş yapılamadı.";
  }
}

async function afterLogin(sess) {
  state.session = sess;
  state.needLogin = false;
  state.me = sess.player || (sess.isAdmin ? ADMIN : null);
  if (state.me) prefs.set(LOGIN_KEY, state.me === ADMIN ? ADMIN_LOGIN : PLAYER_LOGIN[state.me]);
  if (isPlayer(state.me)) { state.viewPlayer = state.me; state.statsPlayer = state.me; }
  if (!state.me) {
    state.loadError = "Bu hesap bir oyuncuya bağlı değil. Admin'e haber ver.";
    render();
    return;
  }
  await loadModel({ pickWeek: true });
  startLive();
}

async function signOut() {
  await guard(async () => {
    // bu cihazın bildirimi çıkan kişiye gitmesin
    try {
      const sub = await currentSubscription();
      if (sub) {
        try { await state.store.deletePushSub(sub.endpoint); } catch { /* yok say */ }
        try { await sub.unsubscribe(); } catch { /* yok say */ }
      }
    } catch { /* yok say */ }
    stopLive();
    // kaydedilmemiş taslak aynı cihazı kullanan bir sonraki kişiye kalmasın
    forgetStoredDraft(state.me);
    await state.store.signOut();
    toLogin();
  });
}

function toLogin() {
  stopLive();
  draft = null;
  closeModal();
  state.push = null;
  state.pushFor = null;
  state.session = null;
  state.me = null;
  state.model = null;
  state.loadError = null;
  state.needLogin = true;
  state.loginView = null;
  state.openNames = undefined;
  state.tab = "tahmin";
  render();
  loadOpenNames().then(() => {
    // liste gelince yalnız liste ekranı yeniden çizilir (yazılan ad/şifre silinmesin)
    if (state.needLogin && !state.loginInvite && !document.activeElement?.closest?.(".login-form")) render();
  });
}

/** Giriş ekranındaki boştaki isimler. Okunamazsa null: liste yerine ad + şifre ekranı çıkar (sahipli isim hiç görünmez). */
async function loadOpenNames() {
  try { state.openNames = await withTimeout(liveStore.openNames(), 6000); } catch { state.openNames = null; }
}

// ---------- Anında güncelleme ----------
let unsubLive = null;
let liveTimer = 0;

function startLive() {
  stopLive();
  if (state.mode !== "supabase") return;
  unsubLive = liveStore.subscribe((ev) => {
    // tepki değişikliği modeli değiştirmez: yalnız tepki önbelleği yenilenir (7 tabloyu baştan okumaya gerek yok)
    if (ev?.table === "reactions") { refreshReactions(); return; }
    scheduleReload();
  }, (ok) => {
    const was = state.liveOk;
    state.liveOk = ok;
    if (was !== ok) renderStatusChip();
    if (ok && !was) { state.reactions = {}; scheduleReload(); }   // yeniden bağlandı: kaçırılanları al
  });
}

/** Realtime tepki olayı: önbelleği sil, Tahmin ekranındaysa o haftayı yeniden oku (gelince çizer). */
let rxTimer = 0;
function refreshReactions() {
  clearTimeout(rxTimer);
  rxTimer = setTimeout(() => {
    state.reactions = {};
    if (state.tab === "tahmin" && state.model) app.ensureReactions(state.week);
  }, 300);
}

function stopLive() {
  if (unsubLive) { try { unsubLive(); } catch { /* yok say */ } }
  unsubLive = null;
  clearTimeout(liveTimer);
}

function scheduleReload(delay = LIVE_DEBOUNCE) {
  // liveStore yokken (açılış sürüyor: kütüphane iniyor) yenileme yok; ilk yükleme start() işi, yarıda kaldıysa retryStart()
  if (state.mode !== "supabase" || state.needLogin || !state.model || !liveStore || state.store !== liveStore) return;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(reloadLive, delay);
}

async function reloadLive() {
  // skor yazarken ekranı yeniden çizme (odak ve iOS klavyesi gitmesin): kutudan çıkınca yenile.
  // Kilit geçişleri bundan bağımsız olarak saatle (tick) işlenir.
  const active = document.activeElement;
  if (active?.classList?.contains("sc-num")) {
    active.addEventListener("focusout", () => scheduleReload(300), { once: true });
    return;
  }
  await loadModel({ quiet: true });
}

async function loadModel({ pickWeek = false, quiet = false } = {}) {
  if (!state.store) return;   // açılış daha bitmedi: start() yükleyecek
  try {
    state.model = await state.store.load();
    state.loadError = null;
    state.netOk = navigator.onLine !== false;
  } catch (err) {
    if (err instanceof StoreError && err.code === "AUTH" && state.mode === "supabase") { toLogin(); return; }
    if (quiet && state.model) {
      state.netOk = false;
      renderStatusChip();
      return;
    }
    state.loadError = err?.message || "bilinmeyen hata";
    render();
    return;
  }
  state.nowTs = clock();
  if (typeof state.store?.players === "function") {
    try { setPlayerTeams(Object.fromEntries((await state.store.players()).map((p) => [p.name, p.team]))); } catch { /* kurulum değeri kalır */ }
  }
  state.store?.actAs?.(isPlayer(state.me) ? state.me : null);
  // tepki önbelleği model yüklemesinde silinmez (tepkiler ayrı tabloda; realtime "reactions" olayı, kilit geçişi ve
  // kendi tepkin siler). Yalnız depo değişince sıfırlanır.
  if (state.reactionsStore !== state.store) { state.reactions = {}; state.reactionsStore = state.store; }
  const since = onModel(state.model, state.me);
  if (since) { state.since = since; state.sinceShown = false; }
  if (pickWeek) {
    const fromUrl = readUrlTarget();
    // kaydedilmemiş taslak varsa onun haftası açılır (geri yüklenir); yoksa açılış haftası
    state.week = fromUrl.week ?? storedDraftWeek(state.me) ?? openingWeek(state.model, state.nowTs);
    if (fromUrl.tab) state.tab = fromUrl.tab;
  }
  const dropped = pruneLockedDraft();
  if (dropped) toast("Maç başladı; kaydedilmemiş tahminler gitti.", "warn");
  await preloadReactions();
  checkPush();   // demoda hemen (eşzamanlı) dolar; Supabase'de sonra gelir ve gerekirse yeniden çizer
  render();
  updateAppBadge();
}

/**
 * Bildirim kartı için bu cihazın durumu (depo başına bir kez): abonelik var mı, sunucu anahtarı (izin isteği dokunuşta
 * beklemeden yapılabilsin diye önceden alınır), platform (iOS ana ekran). Demoda kart her zaman örnek olarak çıkar.
 */
async function checkPush() {
  const store = state.store;
  if (!store || store.readOnly || state.pushFor === store || !isPlayer(state.me)) return;
  state.pushFor = store;
  const info = platformInfo();
  if (state.mode === "demo") { state.push = { on: false, key: null, info, perm: info.permission }; return; }
  let sub = null, key = null;
  try {
    [sub, key] = await Promise.all([
      currentSubscription(),
      info.pushSupported && typeof store.vapidKey === "function" ? store.vapidKey().catch(() => null) : null,
    ]);
  } catch { /* bilinmiyor: kart çıkmaz */ return; }
  if (state.store !== store) return;
  state.push = { on: !!sub, key, info, perm: info.permission };
  if (sub || state.tab !== "tahmin") return;
  const active = document.activeElement;
  if (active?.classList?.contains("sc-num")) active.addEventListener("focusout", () => render(), { once: true });
  else render();
}

/**
 * Tahmin ekranında kilitli maç varsa haftanın tepkilerini ilk çizimden önce oku: tepkiler sonradan gelip bütün
 * görünümü ikinci kez çizmesin (yeni sonuç çevirmesi ve konfeti yarıda kesilmesin).
 */
async function preloadReactions() {
  const week = state.week;
  if (state.tab !== "tahmin" || typeof state.store?.reactions !== "function" || state.reactions[week] !== undefined) return;
  let anyLocked = false;
  for (let i = 0; i < MATCHES_PER_WEEK && !anyLocked; i++) anyLocked = isLocked(state.model, week, i, state.nowTs);
  if (!anyLocked) return;
  const store = state.store;
  try {
    const data = await store.reactions(week);
    if (state.store === store) state.reactions[week] = data || {};
  } catch { /* ensureReactions sonra yeniden dener */ }
}

/** Bildirimden gelen adres: ?hafta=15&sekme=puan */
function readUrlTarget() {
  const out = {};
  try {
    const q = new URLSearchParams(location.search);
    const w = Number(q.get("hafta"));
    if (Number.isInteger(w) && w >= 1 && w <= WEEKS) out.week = w;
    const tab = q.get("sekme");
    if (TABS.some((t) => t.id === tab && !t.adminOnly)) out.tab = tab;
  } catch { /* yok say */ }
  return out;
}

/** Ana ekran ikonunda: bu haftanın açık ve tahminsiz maç sayısı. */
function updateAppBadge() {
  if (state.mode !== "supabase" || !isPlayer(state.me) || !state.model) return;
  const w = openingWeek(state.model, state.nowTs);
  let n = 0;
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    if (isWritable(state.model, w, i, state.nowTs) && !isComplete(state.model.predictions[state.me]?.[w]?.[i])) n++;
  }
  setBadge(n);
}

// ---------- Yedek (demo aracı) ----------
async function readJsonFile(file) {
  if (!file) return null;
  if (file.size > 10 * 1024 * 1024) { toast("Dosya çok büyük (10 MB üstü).", "error"); return null; }
  try {
    return JSON.parse(await file.text());
  } catch {
    toast("Dosya okunamadı: geçerli bir JSON değil.", "error");
    return null;
  }
}

async function openBackupFile(file) {
  const json = await readJsonFile(file);
  if (json === null) return;
  await guard(async () => {
    let store, model;
    try {
      store = createBackupStore(json, file.name);
      model = await store.load();
    } catch {
      toast("Yedek açılamadı: dosya okunamadı.", "error");
      render();
      return;
    }
    state.store = store;
    state.model = model;
    state.reactions = {};
    state.week = openingWeek(state.model, now());
    render();
    modal({ title: "Yedek açıldı", body: reportView(store.report), buttons: [{ label: "Tamam", value: true, kind: "primary" }], wide: true });
  });
}

async function exitBackup() {
  state.store = liveStore;
  draft = null;
  await loadModel({ pickWeek: true });
}

// ---------- Eski veriyi aktar (admin) ----------
async function importLegacyFile(file) {
  const json = await readJsonFile(file);
  if (json === null) return;
  const { model, report } = fromLegacy(json);
  const { preds, res } = legacyPayload(model);
  if (!preds.length && !res.length) {
    modal({ title: "Aktarılacak kayıt yok", body: reportView(report), buttons: [{ label: "Tamam", value: true, kind: "ghost" }], wide: true });
    return;
  }
  const ok = await modal({
    title: "Eski veriyi aktar",
    body: h("div", null,
      h("p", null, h("b", null, `${preds.length} tahmin, ${res.length} sonuç`), " aktarılacak. Var olanların üstüne yazılmaz; otomatik skordan farklı eski sonuç yazılır ve Çakışmalar'da görünür. Oynanmamış maçın sonucu atlanır."),
      reportView(report)),
    buttons: [
      { label: "Aktar", value: true, kind: "primary" },
      { label: "Vazgeç", value: null, kind: "ghost" },
    ],
    wide: true,
  });
  if (!ok) return;
  try {
    const result = await state.store.importLegacy(preds, res);
    await loadModel({ quiet: true });
    modal({ title: "Aktarıldı", body: importResultView(result), buttons: [{ label: "Tamam", value: true, kind: "primary" }], wide: true });
  } catch (err) {
    toast(`Aktarılamadı: ${err?.message || "hata"}`, "error");
  }
}

async function exportLegacy() {
  const backup = state.store.mode === "yedek";
  const skipped = backup ? state.store.report?.skipped?.length || 0 : 0;
  if (skipped) {
    const ok = await modal({
      title: "Temiz kopya",
      body: h("div", null,
        h("p", null, `Rapordaki ${skipped} atlanan kayıt bu dosyada olmayacak.`),
        h("p", null, "Asıl yedek dosyasını silme; onun yerine bunu kullanma.")),
      buttons: [
        { label: "Yine de indir", value: true, kind: "primary" },
        { label: "Vazgeç", value: null, kind: "ghost" },
      ],
    });
    if (!ok) return;
  }
  try {
    const record = await state.store.exportLegacy();
    const blob = new Blob([JSON.stringify(record, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const day = new Date(now()).toISOString().slice(0, 10);
    const a = h("a", { href: url, download: `super-lig-tahmin-${backup ? "yedek-temiz" : state.store.mode}-${day}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    // son yedek zamanı (Admin'deki "Son yedek" satırı ve 7 günlük hatırlatma); yedek görüntülerken yazılmaz
    // anahtar moda bağlı: demoda (?simdi ile kaydırılmış saatle) yapılan indirme gerçek yedeği saymaz
    if (!backup) { prefs.set(backupKey(), new Date(clock()).toISOString()); if (state.tab === "admin") render(); }
  } catch (err) {
    toast(`İndirilemedi: ${err?.message || "hata"}`, "error");
  }
}

async function resetDemo() {
  const ok = await modal({
    title: "Demo sıfırlansın mı?",
    body: h("p", null, "Bu tarayıcıdaki demo değişiklikleri silinir, örnek veri baştan kurulur."),
    buttons: [
      { label: "Sıfırla", value: true, kind: "danger" },
      { label: "Vazgeç", value: null, kind: "ghost" },
    ],
  });
  if (!ok) return;
  draft = null;
  await demoStore.reset();
  state.store = demoStore;
  await loadModel({ pickWeek: true });
  toast("Demo sıfırlandı.");
}

// ---------- Çizim ----------
let jokerBusy = false;
let jokerAt = 0;
const app = {
  state, isAdmin, readOnly, now,
  mode: () => state.mode,
  /** "Bu hafta" (açılış haftası kuralı): takım penceresinde fikstür buraya kaydırılır. */
  thisWeek: () => (state.model ? openingWeek(state.model, state.nowTs) : state.week),
  beginDraft, draftEntry, setDraftSide, clearDraftMatch, pending,
  setWeek, setTab, setViewPlayer, weekPicker, openMePicker,
  openBackupFile, exportLegacy, resetDemo, importLegacyFile,
  signIn, signOut,
  get draft() { return draft; },
  async setDeadline(week, iso) {
    try {
      await state.store.setDeadline(week, iso);
      state.model = await state.store.load();
      render();
      toast(iso ? "Son saat kaydedildi." : "Son saat kaldırıldı.");
    } catch (err) {
      toast(`Kaydedilemedi: ${err?.message || "hata"}`, "error");
    }
  },
  /** Joker: haftada tek; aynı maça dokununca kalkar. Kural ve kilit depoda (lock.js jokerProblem). */
  async setJoker(week, idx) {
    if (!isPlayer(state.me) || readOnly()) return;
    // çift dokunuş: ilki jokeri koyar, ikincisi yeniden çizilen düğmeye denk gelip kaldırmasın (11. tur)
    if (jokerBusy || Date.now() - jokerAt < 450) return;
    jokerBusy = true;
    try {
      await state.store.setJoker(state.me, week, idx);
      state.model = await state.store.load();
      render();   // geri bildirim kartın kendisinde (dolu yıldız, "Jokerin" satırı); üstte bildirim yok
    } catch (err) {
      if (err instanceof StoreError && err.code === "LOCKED") {
        state.nowTs = clock();
        try { state.model = await state.store.load(); } catch { /* eski model kalır */ }
        render();
      }
      toast(err?.message || "Joker kaydedilemedi.", "error");
    } finally {
      jokerBusy = false;
      jokerAt = Date.now();
    }
  },
  /** Haftanın tepkilerini bir kez okur (kilitli maçlar); gelince yeniden çizer. */
  ensureReactions(week) {
    if (typeof state.store?.reactions !== "function" || state.reactions[week] !== undefined) return;
    state.reactions[week] = null;   // yükleniyor
    const store = state.store;
    store.reactions(week).then((data) => {
      if (state.store !== store) return;
      state.reactions[week] = data || {};
      if (state.tab !== "tahmin" || state.week !== week) return;
      const active = document.activeElement;
      if (active?.classList?.contains("sc-num")) {
        active.addEventListener("focusout", () => render(), { once: true });
        return;
      }
      render();
    }).catch(() => { if (state.store === store) state.reactions[week] = {}; });
  },
  async setReaction(target, week, idx, emoji) {
    try {
      await state.store.setReaction(target, week, idx, emoji);
      delete state.reactions[week];
      render();
    } catch (err) {
      toast(err?.message || "Tepki verilemedi.", "error");
      render();
    }
  },
  /** Puan tablosundan oyuncu karnesine (İstatistik > Oyuncu). */
  openKarne(player) {
    if (!isPlayer(player)) return;
    guard(() => { state.tab = "istatistik"; state.statsSeg = "oyuncu"; state.statsPlayer = player; state.badgeOpen = null; render({ animate: true }); window.scrollTo({ top: 0 }); });
  },
  /** Puan sekmesinde bir segmente git (ör. durum satırındaki kupa çipi). */
  openPuan(seg) {
    guard(() => { state.tab = "puan"; state.puanSeg = seg; state.openRow = null; render({ animate: true }); window.scrollTo({ top: 0 }); });
  },
  /** Sezon tahmini (kendi; kilit ve kural depoda/sunucuda). Hata fırlatır (pencere gösterir). */
  async saveSeasonPick(question, teams) {
    if (!isPlayer(state.me) || readOnly()) throw new StoreError("AUTH", "Önce kim olduğunu seç.");
    try {
      await state.store.saveSeasonPick(state.me, question, teams);
    } finally {
      try { state.model = await state.store.load(); } catch { /* eski model kalır */ }
    }
  },
  /** Nihai sezon cevabı (admin). */
  async setSeasonAnswer(question, teams) {
    await state.store.setSeasonAnswer(question, teams);
    state.model = await state.store.load();
  },
  /** Admin ayarı (season_lock_at, relegation_count; 13. iş: close_rule = tahmin kapanışı kipi + dakika birlikte). */
  async setSetting(key, value) {
    try {
      await state.store.setSetting(key, value);
      state.model = await state.store.load();
      toast("Kaydedildi.");
    } catch (err) {
      toast(err?.message || "Kaydedilemedi.", "error");
    }
    render();
  },
  /**
   * 14. iş: admin işlemi (kilit, başkasının tahmini, maç saati, takım...). fn(store) → sonuç; ardından model yeniden okunur ve çizilir.
   * done: başarı metni ya da (sonuç) => metin. Hatada toast ve undefined.
   */
  async adminAct(fn, done = "Kaydedildi.") {
    let out;
    try {
      out = await fn(state.store);
      toast(typeof done === "function" ? done(out) : done);
    } catch (err) {
      toast(err?.message || "Olmadı.", "error");
    }
    await loadModel({ quiet: true });
    return out;
  },
  get backupKey() { return backupKey(); },
  readPref: (k) => prefs.get(k),
  lastLogin: () => prefs.get(LOGIN_KEY),
  setStatsSeg(seg) {
    if (seg === state.statsSeg) return;
    state.statsSeg = seg;
    render();
  },
  /** Rekor kartından o haftaya git. */
  goWeek(week) {
    guard(() => { state.tab = "tahmin"; state.week = Math.min(WEEKS, Math.max(1, week)); render({ animate: true }); window.scrollTo({ top: 0 }); });
  },
  async acceptApi(week, idx) {
    try {
      await state.store.acceptApi(week, idx);
      await loadModel({ quiet: true });
      toast("Otomatik skor kabul edildi.");
    } catch (err) {
      toast(`Olmadı: ${err?.message || "hata"}`, "error");
      render();
    }
  },
  render: () => render(),
};

function renderStatusChip() {
  const slot = document.getElementById("net-status");
  if (!slot) return;
  clear(slot);
  if (!online()) slot.append(h("span", { class: "net-off", role: "status" }, h("span", { class: "net-dot", "aria-hidden": "true" }), "çevrimdışı"));
}

function renderHeader() {
  const top = document.getElementById("top");
  clear(top);
  const brand = h("div", { class: "brand" },
    ballMark(26),
    h("span", { class: "brand-text" }, h("b", null, "Süper Lig"), " Tahmin"),
    h("span", { id: "net-status", class: "net" }));
  if (state.needLogin || !state.store) {
    top.style.removeProperty("--top-hide");
    top.append(h("div", { class: "shell top-row" }, brand));
    renderStatusChip();
    return;
  }
  const meBtn = h("button", {
    type: "button", class: "me-btn", onclick: () => openMenu(app),
    "aria-label": `Menü${state.me ? `: ${state.me}` : ""}`, "aria-haspopup": "dialog",
  },
  state.me && isPlayer(state.me) ? playerBadge(state.me) : null,
  h("span", { class: "me-btn-name" }, state.me || "Ben"),
  icon("menu", 18));
  const shown = TABS.filter((t) => !t.adminOnly || isAdmin());
  const tabs = h("nav", { class: ["tabs", `tabs-${shown.length}`], "aria-label": "Bölümler" },
    shown.map((t) => h("button", {
      type: "button", class: ["tab", state.tab === t.id ? "is-active" : null],
      "aria-current": state.tab === t.id ? "page" : null,
      onclick: () => setTab(t.id),
    }, t.label)));
  if (state.store.mode === "yedek") {
    top.append(h("div", { class: "banner" }, h("div", { class: "shell banner-row" },
      h("span", null, h("b", null, "Yedek görüntüleniyor"), " — hiçbir şey kaydedilmez.",
        state.store.fileName ? h("span", { class: "banner-file" }, ` ${state.store.fileName}`) : null),
      h("button", { type: "button", class: "btn btn-small", onclick: () => exitBackup() }, "Yedekten çık"))));
  } else if (state.store.mode === "demo") {
    // ?simdi=... (yalnız demo): saat o ana kayar; bantta görünür ki karışmasın
    const travel = parseDemoNow(location.search);
    top.append(h("div", { class: "banner banner-demo" }, h("div", { class: "shell banner-row" },
      h("span", null, h("b", null, "Demo"), travel !== null
        ? ` · saat ${formatIstanbul(new Date(travel).toISOString())} · kaydedilmez`
        : demoStore?.persistent === false
          ? " · örnek veri, sayfa kapanınca silinir"
          : " · örnek veri, yalnız bu tarayıcıda"))));
  }
  const nav = h("div", { class: "shell top-tabs" }, tabs);
  top.append(h("div", { class: "shell top-row" }, brand, h("div", { class: "top-actions" }, meBtn)), nav);
  // kaydırınca üst kısım (bant + isim satırı) kayıp gider, yalnız sekmeler yapışık kalır
  const stick = () => {
    if (!nav.isConnected) return;
    const pad = parseFloat(getComputedStyle(top).paddingTop) || 0;
    top.style.setProperty("--top-hide", `${pad - nav.offsetTop}px`);
  };
  requestAnimationFrame(stick);
  document.fonts?.ready?.then(stick);
  renderStatusChip();
}

function renderFooter() {
  const foot = document.getElementById("foot");
  if (!foot) return;
  clear(foot);
  let text = null;
  // demo bilgisi yalnız üstteki bantta (tekrar yok)
  if (state.store?.mode === "yedek") text = "Yedek yalnız bu sekmede, bellekte açık.";
  if (text) foot.append(h("div", { class: "shell foot-row" }, h("p", { class: "fine" }, text)));
}

function render(opts = {}) {
  renderHeader();
  renderFooter();
  const main = document.getElementById("main");
  clear(main);
  if (state.needLogin) {
    main.append(renderLogin(app));
    updateSaveBar();
    return;
  }
  if (state.loadError) {
    main.append(h("div", { class: "empty" },
      h("p", null, state.model ? "Bir sorun var." : "Veri yüklenemedi."),
      h("p", { class: "fine" }, state.loadError),
      h("div", { class: "row-wrap center" },
        h("button", { type: "button", class: "btn btn-primary", onclick: () => start() }, "Tekrar dene"),
        state.mode === "supabase" && state.session ? h("button", { type: "button", class: "btn btn-ghost", onclick: () => signOut() }, "Çıkış") : null)));
    updateSaveBar();
    return;
  }
  if (!state.model) {
    main.append(h("div", { class: "empty" }, "Yükleniyor…"));
    return;
  }
  let view;
  if (state.tab === "puan") view = renderStandings(app);
  else if (state.tab === "istatistik") view = renderStats(app);
  else if (state.tab === "admin" && isAdmin()) view = renderAdmin(app);
  else { state.tab = "tahmin"; view = renderPredict(app); }
  if (opts.animate && !reducedMotion()) view.classList.add("view-enter");
  // son girişten beri bandı: yalnız Puan'da ve tek seferlik — Puan'dan çıkınca (ya da kapatınca) bir daha çıkmaz
  if (state.since && state.tab !== "puan" && state.sinceShown) state.since = null;
  if (state.since && state.tab === "puan") {
    const band = sinceBand(state.since, () => { state.since = null; band?.remove(); });
    if (band) { main.append(band); state.sinceShown = true; }
  }
  main.append(view);
  if (state.tab !== "tahmin" && state.tab !== "admin") draft = null;
  updateSaveBar();
}

// ---------- Saat: geri sayım ve kilit geçişi ----------
function lockSignature() {
  if (!state.model) return "";
  let sig = deadlinePassed(state.model, state.week, state.nowTs) ? "D" : "d";
  for (let i = 0; i < MATCHES_PER_WEEK; i++) {
    // kilit + yazılabilirlik: admin'in yeniden açtığı süre dolunca da yeniden çizilir (14. iş)
    sig += (isLocked(state.model, state.week, i, state.nowTs) ? 1 : 0) + (isWritable(state.model, state.week, i, state.nowTs) ? 2 : 0);
  }
  return sig;
}

function tick() {
  if (!state.model || state.needLogin) return;
  const before = lockSignature();
  state.nowTs = clock();
  if (lockSignature() !== before) {
    if (pruneLockedDraft()) toast("Tahminler kapandı; kaydedilmemiş olanlar gitti.", "warn");
    state.reactions = {};   // yeni kilitlenen maçın tepkileri de okunsun
    render();
    updateAppBadge();
    // Supabase: başkalarının tahminleri kilitten sonra okunabilir (RLS sunucu saatine bağlı); 2 sn sonra yeniden oku,
    // yoksa sunucunun 5 dakikalık işini bekleyene kadar herkes "Tahmin yok" görünür (11. tur)
    scheduleReload(2000);
    return;
  }
  for (const el of document.querySelectorAll("[data-countdown]")) {
    const fn = el.countdownText;
    if (typeof fn === "function") el.textContent = fn(state.nowTs);
    // geri sayım çipinin aciliyet rengi (son 2 saat / son 30 dakika; ui/predict.js weekHeader)
    if (typeof el.countdownState === "function") el.countdownState(state.nowTs);
  }
}

// ---------- Yeni sürüm (service worker) ----------
// Yeni sw etkinleşince (skipWaiting + clients.claim) sayfa hâlâ eski JS'i çalıştırır: yeniden yükle. İlk ziyarette
// (önceden denetleyen sw yokken) yükleme yok. Kaydedilmemiş taslak, açık pencere ya da skor kutusunda odak varken
// yükleme yok; uygulama arka plandan dönünce ya da kayıttan sonra yeniden denenir (taslak zaten localStorage'da).
let swReloadPending = false;
function watchNewVersion() {
  const sw = globalThis.navigator?.serviceWorker;
  if (!sw) return;
  let hadController = !!sw.controller;
  const loadedAt = Date.now();
  sw.addEventListener("controllerchange", () => {
    if (!hadController) { hadController = true; return; }
    // açılıştan hemen sonra: sayfa zaten yeni dosyalarla açıldı (eski sw de önce ağdan alır), yenilemeye gerek yok
    if (Date.now() - loadedAt < 60000) return;
    swReloadPending = true;
    reloadForNewVersion();
  });
}
let swReloading = false;
function reloadForNewVersion() {
  if (swReloading) return;
  const tag = document.activeElement?.tagName;
  const busy = isDirty() || state.needLogin || document.querySelector(".modal-backdrop")
    || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || saveBusy;
  if (busy) {
    toast("Yeni sürüm hazır; kaydettikten sonra sayfa yenilenecek.");
    return;
  }
  swReloading = true;
  location.reload();
}

// ---------- Açılış ----------
async function startDemo() {
  demoStore ??= createDemoStore();
  liveStore = demoStore;
  state.store = demoStore;
  const savedMe = prefs.get(ME_KEY);
  if (savedMe === ADMIN || isPlayer(savedMe)) {
    state.me = savedMe;
    if (isPlayer(savedMe)) { state.viewPlayer = savedMe; state.statsPlayer = savedMe; }
  }
  await loadModel({ pickWeek: true });
  if (!state.me && state.model) openMePicker(true);
}

async function startSupabase() {
  if (!liveStore) {
    const [{ createClient }, { createSupabaseStore }] = await Promise.all([
      import(SUPABASE_JS_URL),
      import("./store-supabase.js"),
    ]);
    const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });
    liveStore = createSupabaseStore({ client, userAgent: navigator.userAgent });
    liveStore.onAuthChange((event) => {
      if (event === "SIGNED_OUT" && !state.needLogin) toLogin();
    });
  }
  state.store = liveStore;
  const sess = await liveStore.session();
  if (!sess) {
    await loadOpenNames();
    state.needLogin = true;
    render();
    return;
  }
  await afterLogin(sess);
}

let starting = false;
/** Açılış yarıda kaldıysa (kopuk internet) bağlantı gelince ya da uygulamaya dönünce kendiliğinden yeniden dener. */
function retryStart() {
  if (state.loadError && !state.model && !state.needLogin && !starting && navigator.onLine !== false) start();
}

async function start() {
  if (starting) return;
  starting = true;
  state.loadError = null;
  if (!state.model) render();   // "Tekrar dene"den sonra eski hata yerine "Yükleniyor…"
  try {
    if (state.mode === "supabase") await startSupabase();
    else await startDemo();
  } catch (err) {
    state.loadError = err instanceof StoreError ? err.message : "Bağlantı kurulamadı. İnternetini kontrol et.";
    state.store ??= { mode: state.mode, readOnly: true };
    render();
  } finally {
    starting = false;
  }
}

function init() {
  globalThis.__akdBoot = true;   // index.html açılış bekçisi: uygulama açıldı
  applyTheme();
  state.mode = pickMode({ search: location.search });
  window.addEventListener("beforeunload", (e) => {
    if (isDirty()) { e.preventDefault(); e.returnValue = ""; }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    tick();
    retryStart();
    scheduleReload(50);   // arka plandayken kaçırılan değişiklikler
    // ana ekran uygulaması yeniden yüklenmeden devam eder: yeni sürüm var mı bak (11. tur)
    updateServiceWorker();
    if (swReloadPending) reloadForNewVersion();
  });
  watchNewVersion();
  window.addEventListener("online", () => { state.netOk = true; renderStatusChip(); retryStart(); scheduleReload(50); });
  window.addEventListener("offline", () => { state.netOk = false; renderStatusChip(); });
  setInterval(tick, 20000);
  closeModal();
  settleHistory();   // pencere açıkken yenilendiyse geçmişte boş kayıt kalmasın
  listenInstallPrompt();
  registerServiceWorker();
  start();
}

init();
