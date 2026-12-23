// "Ben" menüsü ve ayarlar: Kurallar · Şifremi değiştir · Bildirimler · Telefona kur · Çıkış.
// 8. tur: tek tarz (Gece); tarz seçici ve üst şeritteki tarz düğmesi kaldırıldı.

import { CLUBS, HALF_WEEK, SEASON_POINTS } from "../data.js";
import { KIND_POINTS, DERBY_TEAMS, DERBY_MULT, JOKER_MULT, rulesFromWeek, RULES_OFF } from "../scoring.js";
import { h, modal, toast, icon } from "./dom.js";
import { closeRuleText, tentativeRuleText, hasTentativeWeek } from "../lock.js";
import {
  platformInfo, enablePush, disablePush, currentSubscription, canPromptInstall, promptInstall,
} from "../push.js";

const closeWith = (e, v) => e.currentTarget.closest(".modal").closeModal(v);

function menuItem(ico, label, value, extra) {
  return h("button", { type: "button", class: ["menu-item", extra], onclick: (e) => closeWith(e, value) },
    icon(ico, 22), h("span", null, label));
}

/** Ben menüsü. */
export async function openMenu(app) {
  const { state } = app;
  const demo = app.mode() === "demo";
  // başlık kişinin adı (ayrı "Menü" başlığı ve isim satırı yok)
  const body = h("div", { class: "menu" },
    app.isAdmin() && state.me && state.me !== "Admin" ? h("p", { class: "fine menu-note" }, "Admin yetkin var.") : null,
    menuItem("rules", "Kurallar", "rules"),
    demo ? menuItem("user", "Oyuncu değiştir", "who") : menuItem("key", "Şifremi değiştir", "password"),
    menuItem("bell", "Bildirimler", "push"),
    menuItem("phone", "Telefona kur", "install"),
    demo ? null : menuItem("out", "Çıkış", "logout", "menu-danger"));
  const choice = await modal({ title: state.me || "Menü", body, dismissable: true });
  if (choice === "rules") openRules(app);
  else if (choice === "who") app.openMePicker(false);
  else if (choice === "password") openPassword(app);
  else if (choice === "push") openNotifications(app);
  else if (choice === "install") openInstall(app);
  else if (choice === "logout") app.signOut();
}

// ---------- Kurallar ----------
/**
 * Kurallar: her kural tek satır (ad + kısa metin, 375 px'te sarmaz). Sayılar koddaki sabitlerden (scoring.js, data.js).
 * Erteleme ve dondurma tek satır; eşitlik kupa satırında (5. tur tarifi: puan, joker, derbi, kilit, erteleme/dondurma,
 * kupa, sezon soruları). Joker ve derbi satırları çarpanlar açıksa görünür.
 * 6. tur: kilit haftalık (lock.js tek tanım) ve "Tahmin girmediğin maç 0 puan." satırı (Mehmet'in sözleri; bu iki satır sarabilir).
 * now verilirse ve saati kesin olmayan açık hafta varsa kilit satırına onun kuralı eklenir (lock.tentativeRuleText).
 * 10. tur: derbiye joker konmaz — "Joker: Haftada 1 maç ×2 (derbi hariç)", "Derbi: GS, FB, BJK, TS arasında ×2 · joker konmaz"
 * (tarifteki sözler; derbi satırı 375 px'te iki satıra sarar).
 */
export function rulesList(model, now = null) {
  const p = KIND_POINTS;
  const derby = DERBY_TEAMS.map((t) => CLUBS[t]?.code || t).join(", ");
  const multOn = rulesFromWeek(model) !== RULES_OFF;
  return [
    ["Puan", `Tam skor ${p.exact} · taraf ${p.outcome} · tutmayan ${p.wrong}`],
    ["Tahminsiz", "Tahmin girmediğin maç 0 puan."],
    ["Kilit", now !== null && hasTentativeWeek(model, now) ? `${closeRuleText(model)} ${tentativeRuleText(model)}` : closeRuleText(model)],
    multOn ? ["Joker", `Haftada 1 maç ×${JOKER_MULT} (derbi hariç)`] : null,
    multOn ? ["Derbi", `${derby} arasında ×${DERBY_MULT} · joker konmaz`] : null,
    ["Erteleme", `Kupa beklemez · devre ${HALF_WEEK + 1}'de donar`],
    ["Kupa", "Haftanın puanı · eşitlikte tam skor"],
    ["Sezon", `Şampiyon ${SEASON_POINTS.champion} · ilk 4, düşen ${SEASON_POINTS.top4} · ayrı tablo`],
  ].filter(Boolean);
}

export function openRules(app) {
  const body = h("ul", { class: "rules" }, rulesList(app.state.model, app.now()).map(([k, v]) =>
    h("li", { class: "rule" }, h("span", { class: "rule-k" }, k), h("span", { class: "rule-v" }, v))));
  modal({ title: "Kurallar", body, dismissable: true, wide: true });
}

export function openPassword(app) {
  const a = h("input", { class: "input input-lg", type: "password", autocomplete: "new-password", placeholder: "Yeni şifre", "aria-label": "Yeni şifre", minlength: "8" });
  const b = h("input", { class: "input input-lg", type: "password", autocomplete: "new-password", placeholder: "Tekrar", "aria-label": "Yeni şifre tekrar", minlength: "8" });
  const err = h("p", { class: "login-error", role: "alert" });
  err.hidden = true;
  const show = (m) => { err.textContent = m; err.hidden = !m; };
  const save = h("button", { type: "submit", class: "btn btn-primary btn-block" }, "Kaydet");
  const form = h("form", {
    class: "stack",
    onsubmit: async (e) => {
      e.preventDefault();
      if (a.value.length < 8) { show("En az 8 karakter."); a.focus(); return; }
      if (a.value !== b.value) { show("İki şifre aynı değil."); b.focus(); return; }
      save.disabled = true;
      try {
        await app.state.store.changePassword(a.value);
        form.closest(".modal").closeModal(true);
        toast(app.mode() === "demo" ? "Demo: şifre hiçbir yere yazılmadı." : "Şifre değişti ✓");
      } catch (ex) {
        show(ex?.message || "Değiştirilemedi.");
        save.disabled = false;
      }
    },
  }, a, b, err, save,
  h("p", { class: "fine" }, "En az 8 karakter. Unutursan admin panelden sıfırlar."));
  modal({ title: "Şifremi değiştir", body: form, dismissable: true });
  requestAnimationFrame(() => a.focus({ preventScroll: true }));
}

export function toggle(label, hint, checked, onChange) {
  const input = h("input", { type: "checkbox", class: "switch-input", checked, onchange: (e) => onChange(e.target.checked, e.target) });
  return h("label", { class: "switch" },
    h("span", { class: "switch-text" }, h("b", null, label), h("span", { class: "switch-hint" }, hint)),
    input, h("span", { class: "switch-ui", "aria-hidden": "true" }));
}

export async function openNotifications(app) {
  const store = app.state.store;
  const info = platformInfo();
  const demo = app.mode() === "demo";
  let key = null, prefs = { reminders: true, results: true }, sub = null, loadErr = null;
  const body = h("div", { class: "stack" });
  const status = h("p", { class: "push-status" }, "Yükleniyor…");
  const action = h("div", { class: "stack" });
  const switches = h("div", { class: "switches", hidden: true });

  const paint = () => {
    action.replaceChildren();
    // tercih anahtarları yalnız bu cihazda bildirim açıkken (demo'da her zaman)
    switches.hidden = !(demo || (sub && !loadErr));
    if (demo) {
      status.textContent = "Demo: bildirim gönderilmez.";
      return;
    }
    if (loadErr) { status.textContent = loadErr; return; }
    if (info.needsInstallForPush) {
      status.textContent = "Bildirim için önce ana ekrana ekle.";
      action.append(h("button", { type: "button", class: "btn btn-block", onclick: (e) => { closeWith(e, null); openInstall(app); } },
        icon("phone"), "Nasıl eklenir?"));
      return;
    }
    if (!info.pushSupported) { status.textContent = "Bu tarayıcı bildirim desteklemiyor."; return; }
    if (!key) { status.textContent = "Bildirim sunucuda henüz hazır değil."; return; }
    if (typeof Notification !== "undefined" && Notification.permission === "denied") {
      status.textContent = "Bildirim izni kapalı. Telefon/tarayıcı ayarlarından aç.";
      return;
    }
    if (sub) {
      status.textContent = "Bu cihazda bildirim açık ✓";
      action.append(
        h("button", {
          type: "button", class: "btn btn-block",
          onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try { await store.sendTestPush(); toast("Deneme bildirimi gönderildi."); } catch (err) { toast(err?.message || "Gönderilemedi.", "error"); }
            btn.disabled = false;
          },
        }, "Deneme bildirimi gönder"),
        h("button", {
          type: "button", class: "btn btn-ghost btn-block",
          onclick: async () => {
            await disablePush(store); sub = null;
            if (app.state.push) app.state.push.on = false;
            paint(); toast("Bu cihazda kapatıldı.");
          },
        }, "Bu cihazda kapat"));
    } else {
      status.textContent = "Bu cihazda bildirim kapalı.";
      action.append(h("button", {
        type: "button", class: "btn btn-primary btn-block",
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          let r;
          try { r = await enablePush(store, key); } catch (err) { r = err?.message || "hata"; }
          btn.disabled = false;
          if (r === "ok") { sub = await currentSubscription(); if (app.state.push) app.state.push.on = true; toast("Bildirimler açık ✓"); app.render(); }
          else if (r === "denied") toast("İzin verilmedi.", "warn");
          else if (r === "default") toast("İzin sorusu kapandı; tekrar dene.", "warn");
          else toast(typeof r === "string" && r.length > 12 ? r : "Açılamadı.", "error");
          paint();
        },
      }, icon("bell"), "Bildirimleri aç"));
    }
  };

  const setPref = async (k, v, input) => {
    const next = { ...prefs, [k]: v };
    try { prefs = await store.setPrefs(next); } catch (err) { input.checked = !v; toast(err?.message || "Kaydedilemedi.", "error"); }
  };
  // pencere hemen açılır; anahtar ve tercihler gelince boyanır. İzin isteği "Bildirimleri aç" dokunuşunda, ilk
  // beklemeden önce yapılır (iOS) — anahtar o zamana kadar alınmış olur.
  body.append(status, action, switches);
  modal({ title: "Bildirimler", body, dismissable: true });
  try {
    [key, prefs, sub] = await Promise.all([store.vapidKey(), store.prefs(), currentSubscription()]);
  } catch (err) {
    loadErr = err?.message || "Okunamadı.";
  }
  if (!body.isConnected) return; // bu arada kapatıldı
  switches.append(
    toggle("Hatırlatma", "Kapanıştan 24 sa, 3 sa ve 1 sa önce (eksik varsa) · hafta programı belli olunca · admin kilidi yeniden açınca", prefs.reminders, (v, el) => setPref("reminders", v, el)),
    toggle("Hafta sonucu", "Hafta bitince birinci ve senin puanın", prefs.results, (v, el) => setPref("results", v, el)));
  paint();
}

export function openInstall(app) {
  const info = platformInfo();
  const body = h("div", { class: "stack" });
  if (info.standalone) {
    body.append(h("p", { class: "push-status" }, "Uygulama olarak açık ✓"));
  } else if (info.ios) {
    // uygulama içi tarayıcıda (Instagram, WhatsApp…) "Ana Ekrana Ekle" yok: önce Safari'de açılmalı (11. tur)
    body.append(h("p", { class: "fine" }, "Instagram ya da WhatsApp içinde açtıysan önce ", h("b", null, "⋯"), " menüsünden ",
      h("b", null, "Safari'de aç"), "."));
    body.append(h("ol", { class: "steps" },
      h("li", null, h("span", { class: "step-ico" }, icon("share", 22)), h("span", null, "Safari'de ", h("b", null, "Paylaş"), " düğmesine dokun (görünmüyorsa ", h("b", null, "⋯"), " menüsünde)")),
      h("li", null, h("span", { class: "step-ico" }, icon("plus", 22)), h("span", null, h("b", null, "Ana Ekrana Ekle"), "'yi seç")),
      h("li", null, h("span", { class: "step-ico step-ico-app" }, h("img", { src: "icons/icon-192.png", alt: "", width: 28, height: 28 })),
        h("span", null, h("b", null, "Ekle"), " · sonra ana ekrandaki ikondan aç"))),
    h("p", { class: "fine" }, "Ana ekrandan açınca bir kez daha giriş yap. Bildirimler yalnız ana ekrandan açılınca çalışır (iOS 16.4+)."));
  } else if (canPromptInstall()) {
    body.append(h("p", null, "Tek dokunuşla ana ekrana eklenir."),
      h("button", {
        type: "button", class: "btn btn-primary btn-block",
        onclick: async (e) => {
          closeWith(e, null);
          const r = await promptInstall();
          if (r === "accepted") toast("Kuruldu ✓");
        },
      }, icon("phone"), "Kur"));
  } else {
    body.append(h("ol", { class: "steps" },
      h("li", null, h("span", { class: "step-ico" }, icon("menu", 22)), h("span", null, "Tarayıcı menüsü ", h("b", null, "⋮"))),
      h("li", null, h("span", { class: "step-ico" }, icon("plus", 22)), h("span", null, h("b", null, "Uygulamayı yükle"), " ya da ", h("b", null, "Ana ekrana ekle")))));
  }
  // tek dokunuşla kurulabiliyorsa "Kur" tek birincil düğme; adım anlatılıyorsa "Tamam"
  const oneTap = !info.standalone && !info.ios && canPromptInstall();
  modal({ title: "Telefona kur", body, dismissable: true, buttons: oneTap ? [] : [{ label: "Tamam", value: true, kind: "primary" }] });
}
