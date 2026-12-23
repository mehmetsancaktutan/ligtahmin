// Giriş (Supabase modu). Hesabı açılmış isim listede GÖRÜNMEZ (Mehmet): yalnız boştaki isimler kart olur ve karta dokunmak
// davet kodu ekranını açar (kod + yeni şifre 2 kez → davet fonksiyonu → otomatik giriş). Hesabı olan "Hesabım var" ile adını ve
// şifresini yazar; bu cihazda daha önce girdiyse adı hazır gelir. Boşta isim yoksa ya da liste okunamadıysa doğrudan bu ekran.
// Şifresini unutan admin'den yeni kod ister. Kullanıcı e-posta görmez; e-posta <login>@akd.example.com depo içinde kurulur.

import { PLAYER_LOGIN, ADMIN_LOGIN } from "../config.js";
import { normalizeInviteCode, passwordProblem } from "../store.js";
import { h, teamColors, playerBadge, toast } from "./dom.js";
import { withTimeout } from "../util.js";

const NAME_BY_LOGIN = Object.fromEntries([...Object.entries(PLAYER_LOGIN).map(([name, login]) => [login, name]), [ADMIN_LOGIN, "Admin"]]);

/** Yazılan ad → giriş adı ("RIDVAN", "rıdvan ", "Ridvan" → "ridvan"); listede yoksa null. */
export function loginFromName(text) {
  const s = String(text ?? "").trim().toLocaleLowerCase("tr").replace(/ı/g, "i").normalize("NFD").replace(/[^a-z0-9]/g, "");
  return Object.hasOwn(NAME_BY_LOGIN, s) ? s : null;
}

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
  onclick: () => toInvite(app),
}, "Davet kodum var");

const toInvite = (app, name = null) => go(app, { loginInvite: true, loginPick: name, loginForgot: false });

export function renderLogin(app) {
  const { state } = app;
  if (state.loginInvite) return renderInvite(app);
  const open = state.openNames;
  if (open === undefined && !state.loginView) {
    return h("div", { class: "view view-login" }, head("Yükleniyor…"));
  }
  const hasList = Array.isArray(open) && open.length > 0;
  const view = state.loginView ?? (hasList && !NAME_BY_LOGIN[app.lastLogin() ?? ""] ? "list" : "form");
  return view === "list" && hasList ? renderList(app, open) : renderForm(app, hasList);
}

/** Hesabı açılmamış isimler + "Hesabım var". */
function renderList(app, open) {
  const card = (name) => {
    const [c1, c2] = teamColors(name);
    return h("button", {
      type: "button", class: "me-card login-card", style: { "--c1": c1, "--c2": c2 }, onclick: () => toInvite(app, name),
    }, h("span", { class: "me-card-band", "aria-hidden": "true" }), h("span", { class: "me-card-name" }, name));
  };
  return h("div", { class: "view view-login" },
    head("İlk kez giriyorsan ismini seç"),
    h("div", { class: "me-grid login-grid" }, open.map(card)),
    h("button", {
      type: "button", class: "btn btn-primary btn-block login-have",
      onclick: () => go(app, { loginView: "form", loginForgot: false }),
    }, "Hesabım var, giriş yap"),
    h("div", { class: "login-links" },
      h("button", {
        type: "button", class: "login-admin",
        onclick: () => go(app, { loginView: "form", loginName: "Admin", loginForgot: false }),
      }, "Admin")));
}

/** Ad + şifre. */
function renderForm(app, hasList) {
  const { state } = app;
  const view = h("div", { class: "view view-login" });
  view.append(head("Adını ve şifreni yaz"));
  const name = h("input", {
    class: "input input-lg", type: "text", name: "username", autocomplete: "username", autocapitalize: "words", autocorrect: "off",
    spellcheck: "false", maxlength: "30", "aria-label": "Adın", placeholder: "Adın", required: true, enterkeyhint: "next",
    value: state.loginName ?? NAME_BY_LOGIN[app.lastLogin() ?? ""] ?? "",
    oninput: () => { state.loginName = name.value; },
  });
  const pw = h("input", {
    class: "input input-lg", type: "password", name: "password", autocomplete: "current-password",
    "aria-label": "Şifre", placeholder: "Şifre", required: true, enterkeyhint: "go",
  });
  const err = h("p", { class: "login-error", role: "alert" }, state.loginError || "");
  err.hidden = !state.loginError;
  const show = (msg, field) => {
    state.loginError = msg;
    err.textContent = msg;
    err.hidden = false;
    field?.focus();
    field?.select?.();
  };
  const submit = h("button", { type: "submit", class: "btn btn-primary btn-block" }, "Giriş");
  const note = h("p", { class: "login-note" },
    "Admin'den yeni davet kodu iste; kodla yeni şifreni kendin belirlersin. ", inviteLink(app));
  note.hidden = !state.loginForgot;
  view.append(h("form", {
    class: "login-form", novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const login = loginFromName(name.value);
      if (!login) return show("Bu isim yok. Adını kontrol et.", name);
      // hesabı henüz açılmamış isim: şifresi olamaz, doğrudan kod ekranı
      if (Array.isArray(state.openNames) && state.openNames.includes(NAME_BY_LOGIN[login])) return toInvite(app, NAME_BY_LOGIN[login]);
      if (!pw.value) return show("Şifreni yaz.", pw);
      submit.disabled = true;
      submit.textContent = "Giriliyor…";
      const msg = await app.signIn(login, pw.value);
      if (msg) {
        submit.disabled = false;
        submit.textContent = "Giriş";
        show(msg, pw);
      }
    },
  },
  name, pw, err, submit,
  h("button", {
    type: "button", class: "login-link", "aria-expanded": state.loginForgot ? "true" : "false",
    onclick: (e) => {
      state.loginForgot = !state.loginForgot;
      note.hidden = !state.loginForgot;
      e.currentTarget.setAttribute("aria-expanded", state.loginForgot ? "true" : "false");
    },
  }, "Şifremi unuttum"),
  note,
  hasList
    ? h("button", { type: "button", class: "btn btn-ghost btn-block", onclick: () => go(app, { loginView: "list", loginName: null, loginForgot: false }) }, "Hesabım yok")
    // isim listesi okunamadı: ilk kez giren kodunu yine girebilsin (boşta isim kalmadıysa gereksiz)
    : state.openNames === null ? h("button", { type: "button", class: "btn btn-ghost btn-block", onclick: () => toInvite(app) }, "İlk kez giriyorum, kodum var") : null));
  requestAnimationFrame(() => (name.value ? pw : name).focus({ preventScroll: true }));
  return view;
}

/** Davet kodu + yeni şifre (2 kez). Başarılıysa aynı şifreyle otomatik giriş. */
function renderInvite(app) {
  const { state } = app;
  const view = h("div", { class: "view view-login" });
  const pick = state.loginPick;   // listeden seçilen boştaki isim (kod kimin için üretildiyse hesap onundur)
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
        // şifre kaydedildi ama giriş olmadı: ad + şifre ekranına geç (isim artık sahipli)
        const name = NAME_BY_LOGIN[login] ?? null;
        if (Array.isArray(state.openNames)) state.openNames = state.openNames.filter((n) => n !== name);
        go(app, { loginPick: null, loginView: "form", loginName: name, loginError: `Şifren kaydedildi. ${msg}` });
      } else if (pick && NAME_BY_LOGIN[login] !== pick) {
        toast(`Bu kod ${NAME_BY_LOGIN[login] ?? "başka biri"} içindi; o adla girdin.`);
      }
    },
  },
  pick ? h("div", { class: "login-who" }, playerBadge(pick, "md"), h("span", null, pick)) : null,
  code, pw1, pw2, err, submit,
  h("button", {
    type: "button", class: "btn btn-ghost btn-block",
    onclick: () => go(app, { loginInvite: false, loginPick: null }),
  }, "Geri"));
  view.append(form);
  requestAnimationFrame(() => code.focus({ preventScroll: true }));
  return view;
}
