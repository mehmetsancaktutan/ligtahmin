// Tek seferlik kartlar (5. tur): Tahmin ekranının tek üst yuvasında, ara kartından önce. Kapatılınca ya da paylaşılınca
// bir daha çıkmaz (localStorage, oyuncu başına). Konfeti yok (ölçülü).
//   Devre şampiyonu (Y2): ilk yarı dondurulunca (18. haftanın ilk maçı), en geç 4 hafta boyunca.
//   2026 karnesi (U1, T1 şablonu): devre arasında (ara kartı "Devre arası" iken).
// 6. tur — bildirim kartı (Mehmet: "bildirim olsun kesinlikle"): girişten sonra bu cihazda bildirim açık değilse Tahmin
//   ekranında (maç listesinin içinde, 3. karttan sonra) tek satır "Tahmini kaçırma" + "Bildirimleri aç" düğmesi (izin dokunuşla istenir). iOS'ta ana ekrana eklenmemişse düğme "Önce ana
//   ekrana ekle" adımlarını açar. Kapatılırsa 7 gün sonra bir kez daha çıkar, sonra çıkmaz (localStorage, oyuncu başına).
//   Bildirim durumu app.state.push'ta (app.js checkPush: abonelik, anahtar, platform); bilinmeden kart çıkmaz.

import { SEASON, isPlayer } from "../data.js";
import { seasonTable } from "../scoring.js";
import { halfChampion } from "../stats.js";
import { h, icon, cupMark, toast } from "./dom.js";
import { shareCard, halfCardSpec, yearCardSpec } from "./share.js";
import { openInstall } from "./settings.js";
import { enablePush } from "../push.js";

const KEY = (kind, who) => `akd-once-v1:${kind}:${SEASON}:${who || "-"}`;
const STALE_MS = 28 * 86400000;
const WINTER_GAP_MS = 20 * 86400000;

const seen = (k) => { try { return globalThis.localStorage?.getItem(k) === "1"; } catch { return true; } };
const markSeen = (k) => { try { globalThis.localStorage?.setItem(k, "1"); } catch { /* yok say */ } };

/**
 * Tek satırlık kart (üst yuva ≤ ~56 px; 375×812'de 3 maç kartı görünür kalsın): ikon · başlık + kısa metin · paylaş · kapat.
 * Paylaş yalnız ikon ve çerçeveli (dolu vurgu değil: maç kartlarının düğmeleriyle yarışmasın).
 */
function card(app, key, { kicker, ico, title, sub, onShare, label }) {
  const done = () => { markSeen(key); app.render(); };
  return h("section", { class: "once-card", "aria-label": `${label}: ${title}${sub ? `, ${sub}` : ""}` },
    h("span", { class: "once-ico", "aria-hidden": "true" }, ico),
    h("span", { class: "once-text" },
      h("span", { class: "once-k" }, kicker),
      h("span", { class: "once-title" }, title)),
    h("button", {
      type: "button", class: "once-btn once-share", "aria-label": `${label} paylaş`,
      onclick: async () => { const r = await onShare(); if (r === "shared" || r === "downloaded") done(); },
    }, icon("share", 20)),
    h("button", { type: "button", class: "once-btn once-x", "aria-label": "Kapat", onclick: done }, icon("close", 18)));
}

/** Üst yuvanın tek seferlik kartı ya da null. brk: predict.breakInfo çıktısı. */
export function onceCard(app, { brk } = {}) {
  const { state } = app;
  const model = state.model;
  const now = app.now();
  const me = isPlayer(state.me) ? state.me : null;

  const half = halfChampion(model, now);
  const at = Date.parse(half.at ?? "");
  if (half.frozen && half.champions.length && Number.isFinite(at) && now - at < STALE_MS) {
    const key = KEY("devre", me);
    if (!seen(key)) {
      const mine = me && half.champions.includes(me);
      return card(app, key, {
        label: "Devre şampiyonu",
        kicker: "Devre şampiyonu",
        ico: cupMark("Devre şampiyonu", 22),
        title: mine ? `Sen! · ${half.points} puan` : `${half.champions.join(", ")} · ${half.points} puan`,
        sub: "1–17. hafta · kupası oyuncu satırında",
        onShare: () => shareCard(halfCardSpec(model, now, me), "devre-sampiyonu"),
      });
    }
  }

  if (me && brk && brk.gap !== null && brk.gap >= WINTER_GAP_MS) {
    const season = seasonTable(model);
    const row = season.rows.find((r) => r.player === me);
    const key = KEY("2026", me);
    if (row && season.weeks.length && !seen(key)) {
      return card(app, key, {
        label: "2026 karnesi",
        kicker: "2026 karnesi",
        ico: icon("season", 20),
        title: `${row.rank}. sıra · ${row.total} puan`,
        sub: `${season.weeks.length} hafta · ${row.weeksWon} hafta birinciliği`,
        onShare: () => shareCard(yearCardSpec(model, me, now), "2026-karnesi"),
      });
    }
  }
  return null;
}

// ---------- Bildirim kartı (6. tur) ----------
const PUSH_KEY = (mode, who) => `akd-pushcard-v1:${mode}:${who}`;
/** Kapatılınca bir kez daha çıkma süresi. */
export const PUSH_AGAIN_MS = 7 * 86400000;

function readPushRec(key) {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(key) || "null");
    return v && Number.isInteger(v.n) ? v : null;
  } catch { return null; }
}

/**
 * Kart gösterilsin mi (saf): rec = {n: kapatma sayısı, at: son kapatma ms} | null. İlk kez; ya da bir kez kapatıldıysa
 * 7 gün sonra bir kez daha; iki kez kapatıldıysa bir daha hiç.
 */
export function pushCardDue(rec, now) {
  const n = rec?.n || 0;
  if (n <= 0) return true;
  if (n >= 2) return false;
  return Number.isFinite(rec.at) && now - rec.at >= PUSH_AGAIN_MS;
}

/** Üst yuvanın bildirim kartı ya da null (bildirim açıksa, durum henüz bilinmiyorsa ya da açılamıyorsa yok). */
export function pushCard(app) {
  const { state } = app;
  const p = state.push;
  if (!p || p.on || !isPlayer(state.me) || app.readOnly() || state.store?.mode === "yedek") return null;
  const demo = app.mode() === "demo";
  const install = !demo && !!p.info?.needsInstallForPush;
  if (!demo && !install && !(p.info?.pushSupported && p.key && p.perm !== "denied")) return null;
  const key = PUSH_KEY(app.mode(), state.me);
  const rec = readPushRec(key);
  if (!pushCardDue(rec, app.now())) return null;
  const dismiss = () => {
    try { globalThis.localStorage?.setItem(key, JSON.stringify({ n: (rec?.n || 0) + 1, at: app.now() })); } catch { /* yok say */ }
    app.render();
  };
  const enable = async (btn) => {
    if (demo) { toast("Demo: bildirim gönderilmez."); p.on = true; app.render(); return; }
    btn.disabled = true;
    let r;
    // izin isteği bu dokunuşta, ilk beklemeden önce (iOS); anahtar önceden alındı (app.js checkPush)
    try { r = await enablePush(state.store, p.key); } catch (err) { r = err?.message || "hata"; }
    btn.disabled = false;
    if (r === "ok") { p.on = true; toast("Bildirimler açık ✓"); app.render(); }
    else if (r === "denied") { p.perm = "denied"; toast("İzin verilmedi. Telefon ayarlarından açabilirsin.", "warn"); app.render(); }
    else if (r === "default") toast("İzin sorusu kapandı; tekrar dene.", "warn");
    else toast("Açılamadı. Ben menüsü > Bildirimler'den dene.", "error");
  };
  // tek satır: "Tahmini kaçırma" + düğme ne açtığını kendisi söyler ("Bildirimleri aç" / "Ana ekrana ekle"). Çerçeve nötr;
  // tek vurgu düğme. Tahmin ekranında maç listesinin içinde durur (üst yuvada değil; ui/predict.js renderPredict).
  return h("section", { class: "once-card push-card", "aria-label": install ? "Tahmini kaçırma: bildirim için önce ana ekrana ekle" : "Tahmini kaçırma: bildirimleri aç" },
    h("span", { class: "once-text" }, h("span", { class: "once-title" }, "Tahmini kaçırma")),
    h("button", {
      type: "button", class: "btn btn-primary btn-small push-go",
      "aria-label": install ? "Ana ekrana ekleme adımları" : "Bildirimleri aç",
      onclick: (e) => { if (install) openInstall(app); else enable(e.currentTarget); },
    }, icon("bell", 18), install ? "Ana ekrana ekle" : "Bildirimleri aç"),
    h("button", { type: "button", class: "once-btn once-x", "aria-label": "Kapat", onclick: dismiss }, icon("close", 18)));
}
