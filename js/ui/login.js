// Giriş (Supabase modu): 7 büyük oyuncu kartı + küçük "Admin"; kart seçilince tek şifre alanı.
// Altta "Davet kodum var": kod + yeni şifre (2 kez) → davet fonksiyonu → otomatik giriş. Şifresini unutan admin'den
// yeni kod ister (aynı yol). Kullanıcı e-posta görmez; e-posta <login>@akd.example.com olarak depo içinde kurulur.
//
// Yeni CSS sınıfları (tasarımcı için): login-links, login-link, login-note, input-code.

import { PLAYERS } from "../data.js";
import { PLAYER_LOGIN, ADMIN_LOGIN } from "../config.js";
import { normalizeInviteCode, passwordProblem } from "../store.js";
import { h, teamColors, playerBadge } from "./dom.js";
import { withTimeout } from "../util.js";

const NAME_BY_LOGIN = Object.fromEntries(Object.entries(PLAYER_LOGIN).map(([name, login]) => [login, name]));

function go(app, patch) {
  Object.assign(app.state, { loginError: null, ...patch });
  app.render();
}

function head(sub) {
  return h("header", { class: "login-head" },
    h("span", { class: "login-mark", "aria-hidden": "true" }),
    h("h1", { class: "page-title" }, "Süper Lig ", h("span", { class: "accent" }, "Tahmin")),
    h("p", { class: "page-sub" }, sub));
}

const inviteLink = (app) => h("button", {
  type: "button", class: "login-link",
  onclick: () => go(app, { loginInvite: true, loginPick: null, loginForgot: false }),
}, "Davet kodum var");

export function renderLogin(app) {
  const { state } = app;
  if (state.loginInvite) return renderInvite(app);
  const pick = state.loginPick;   // oyuncu adı | "Admin" | null
  const view = h("div", { class: "view view-login" });
  view.append(head(pick ? "Şifreni gir" : "Sen kimsin?"));

  if (!pick) {
    const card = (name) => {
      const [c1, c2] = teamColors(name);
      return h("button", {
        type: "button", class: "me-card login-card", style: { "--c1": c1, "--c2": c2 },
        onclick: () => go(app, { loginPick: name, loginForgot: false }),
      }, h("span", { class: "me-card-band", "aria-hidden": "true" }), h("span", { class: "me-card-name" }, name));
    };
    view.append(h("div", { class: "me-grid login-grid" }, PLAYERS.map(card)),
      h("div", { class: "login-links" },
        h("button", {
          type: "button", class: "login-admin",
          onclick: () => go(app, { loginPick: "Admin", loginForgot: false }),
        }, "Admin"),
        inviteLink(app)));
    return view;
  }

  const login = pick === "Admin" ? ADMIN_LOGIN : PLAYER_LOGIN[pick];
  const pw = h("input", {
    class: "input input-lg", type: "password", name: "password", autocomplete: "current-password",
    "aria-label": "Şifre", placeholder: "Şifre", required: true, enterkeyhint: "go",
  });
  // parola yöneticileri için gizli kullanıcı adı alanı
  const user = h("input", { type: "text", name: "username", autocomplete: "username", value: login, class: "visually-hidden", tabindex: "-1", "aria-hidden": "true", readonly: true });
  const err = h("p", { class: "login-error", role: "alert" }, state.loginError || "");
  err.hidden = !state.loginError;
  const submit = h("button", { type: "submit", class: "btn btn-primary btn-block" }, "Giriş");
  const note = h("p", { class: "login-note" },
    "Admin'den yeni davet kodu iste; kodla yeni şifreni kendin belirlersin. ", inviteLink(app));
  note.hidden = !state.loginForgot;
  const form = h("form", {
    class: "login-form",
    onsubmit: async (e) => {
      e.preventDefault();
      if (!pw.value) { pw.focus(); return; }
      submit.disabled = true;
      submit.textContent = "Giriliyor…";
      let msg = await app.signIn(login, pw.value);
      if (msg) {
        if (pick !== "Admin" && /şifre/i.test(msg)) msg += " · İlk kez giriyorsan aşağıdan kodunu gir.";
        state.loginError = msg;
        err.textContent = msg;
        err.hidden = false;
        submit.disabled = false;
        submit.textContent = "Giriş";
        pw.select();
      }
    },
  },
  h("div", { class: "login-who" },
    pick === "Admin" ? h("span", { class: "login-who-admin" }, "Admin") : [playerBadge(pick, "md"), h("span", null, pick)]),
  user, pw, err, submit,
  pick === "Admin" ? null : h("button", {
    type: "button", class: "btn btn-ghost btn-block",
    onclick: () => go(app, { loginInvite: true, loginPick: null, loginForgot: false }),
  }, "İlk kez mi giriyorsun? Kodunu gir"),
  h("button", {
    type: "button", class: "login-link", "aria-expanded": state.loginForgot ? "true" : "false",
    onclick: (e) => {
      state.loginForgot = !state.loginForgot;
      note.hidden = !state.loginForgot;
      e.currentTarget.setAttribute("aria-expanded", state.loginForgot ? "true" : "false");
    },
  }, "Şifremi unuttum"),
  note,
  h("button", {
    type: "button", class: "btn btn-ghost btn-block",
    onclick: () => go(app, { loginPick: null, loginForgot: false }),
  }, "Geri"));
  view.append(form);
  requestAnimationFrame(() => pw.focus({ preventScroll: true }));
  return view;
}

/** Davet kodu + yeni şifre (2 kez). Başarılıysa aynı şifreyle otomatik giriş. */
function renderInvite(app) {
  const { state } = app;
  const view = h("div", { class: "view view-login" });
  view.append(head("Davet kodunu gir, şifreni belirle"));

  const code = h("input", {
    class: "input input-lg input-code", type: "text", name: "invite-code", autocomplete: "off",
    autocapitalize: "characters", autocorrect: "off", spellcheck: "false", maxlength: "20",
    "aria-label": "Davet kodu", placeholder: "AKD-XXXX-XXXX", required: true, enterkeyhint: "next",
  });
  const pw1 = h("input", {
    class: "input input-lg", type: "password", name: "new-password", autocomplete: "new-password",
    "aria-label": "Yeni şifre", placeholder: "Yeni şifre (en az 8)", required: true, maxlength: "72",
  });
  const pw2 = h("input", {
    class: "input input-lg", type: "password", name: "new-password-2", autocomplete: "new-password",
    "aria-label": "Yeni şifre tekrar", placeholder: "Yeni şifre tekrar", required: true, maxlength: "72",
    enterkeyhint: "go",
  });
  const err = h("p", { class: "login-error", role: "alert" });
  err.hidden = true;
  const show = (msg, field) => {
    err.textContent = msg;
    err.hidden = false;
    field?.focus();
  };
  const submit = h("button", { type: "submit", class: "btn btn-primary btn-block" }, "Katıl");
  const form = h("form", {
    class: "login-form",
    onsubmit: async (e) => {
      e.preventDefault();
      const c = normalizeInviteCode(code.value);
      if (!c) return show("Kod AKD-XXXX-XXXX biçiminde olmalı.", code);
      const pwErr = passwordProblem(pw1.value);
      if (pwErr) return show(pwErr, pw1);
      if (pw1.value !== pw2.value) return show("Şifreler aynı değil.", pw2);
      err.hidden = true;
      code.value = c;
      submit.disabled = true;
      submit.textContent = "Bekle…";
      let login;
      try {
        ({ login } = await withTimeout(state.store.claimInvite(c, pw1.value), 20000,
          "Bağlantı yavaş. Kod kullanıldıysa yeni şifrenle girebilirsin; değilse tekrar dene."));
      } catch (ex) {
        submit.disabled = false;
        submit.textContent = "Katıl";
        return show(ex?.message || "Davet kullanılamadı.", ex?.code === "INVALID" ? pw1 : code);
      }
      submit.textContent = "Giriliyor…";
      state.loginInvite = false;
      const msg = await app.signIn(login, pw1.value);
      if (msg) {
        // şifre kaydedildi ama giriş olmadı: oyuncunun şifre ekranına geç
        go(app, { loginPick: login === ADMIN_LOGIN ? "Admin" : NAME_BY_LOGIN[login] ?? null, loginError: `Şifren kaydedildi. ${msg}` });
      }
    },
  },
  code, pw1, pw2, err, submit,
  h("button", {
    type: "button", class: "btn btn-ghost btn-block",
    onclick: () => go(app, { loginInvite: false }),
  }, "Geri"));
  view.append(form);
  requestAnimationFrame(() => code.focus({ preventScroll: true }));
  return view;
}
