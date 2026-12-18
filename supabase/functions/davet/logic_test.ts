// deno test --no-remote supabase/functions/davet/logic_test.ts — ağ indirmesi yok.
import {
  authErrorMessage,
  claimOutcome,
  clientIp,
  CODE_ALPHABET,
  errorFor,
  GENERIC_ERROR,
  hashCode,
  loginEmail,
  normalizeCode,
  parseClaim,
  passwordProblem,
  RATE_ERROR,
  serviceKey,
  WEAK_ERROR,
} from "./logic.ts";

function eq(actual: unknown, expected: unknown, msg = "") {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}\n  beklenen: ${e}\n  gelen:    ${a}`);
}
function ok(cond: unknown, msg = "") {
  if (!cond) throw new Error(msg || "koşul sağlanmadı");
}

Deno.test("kod alfabesi: 31 karakter, karışanlar (0 O 1 I L) yok", () => {
  eq(CODE_ALPHABET.length, 31);
  eq(new Set(CODE_ALPHABET).size, 31);
  for (const ch of "0O1IL") ok(!CODE_ALPHABET.includes(ch), ch);
});

Deno.test("kod biçimi: standart biçime çevrilir, bozuk olan null", () => {
  eq(normalizeCode("AKD-XK7M-9PQR"), "AKD-XK7M-9PQR");
  eq(normalizeCode("akd-xk7m-9pqr"), "AKD-XK7M-9PQR");
  eq(normalizeCode(" akd xk7m 9pqr "), "AKD-XK7M-9PQR");
  eq(normalizeCode("XK7M9PQR"), "AKD-XK7M-9PQR", "ön ek olmadan");
  eq(normalizeCode("xk7m-9pqr"), "AKD-XK7M-9PQR");
  eq(normalizeCode("AKD.XK7M_9PQR"), "AKD-XK7M-9PQR");
  for (const bad of ["", "AKD-XK7M-9PQ", "AKD-XK7M-9PQRS", "AKD-0K7M-9PQR", "AKD-XK7M-9PQI", "AKD-XK7M-9PQL",
                     "AKD-XK7M-9PQO", "AKD-XK7M-1PQR", "ABC-XK7M-9PQR", "AKD-XK7M-9PQ!", "AKD-XK7M-9PQŞ",
                     "AKD-XK7M-9PQR".repeat(4), null, undefined, 12345678, {}]) {
    eq(normalizeCode(bad), null, String(bad));
  }
});

Deno.test("şifre kuralı: 8–72 karakter", () => {
  eq(passwordProblem("12345678"), null);
  eq(passwordProblem("a".repeat(72)), null);
  eq(passwordProblem("1234567"), "Şifre en az 8 karakter olmalı.");
  eq(passwordProblem("a".repeat(73)), "Şifre çok uzun (en çok 72 karakter).");
  eq(passwordProblem(""), "Şifre gerekli.");
  eq(passwordProblem(undefined), "Şifre gerekli.");
  eq(passwordProblem(12345678), "Şifre gerekli.");
});

Deno.test("istek gövdesi: önce şifre; kod biçimi bozuksa code null (deneme yine sayılır)", () => {
  eq(parseClaim({ code: "akd xk7m 9pqr", password: "uzun-sifre" }), { ok: true, code: "AKD-XK7M-9PQR", password: "uzun-sifre" });
  eq(parseClaim({ code: "yanlis", password: "uzun-sifre" }), { ok: true, code: null, password: "uzun-sifre" });
  eq(parseClaim({ code: "AKD-XK7M-9PQR", password: "kisa" }), { ok: false, status: 400, error: "Şifre en az 8 karakter olmalı." });
  eq(parseClaim(null), { ok: false, status: 400, error: GENERIC_ERROR });
  eq(parseClaim([]), { ok: false, status: 400, error: GENERIC_ERROR });
  eq(parseClaim("AKD-XK7M-9PQR"), { ok: false, status: 400, error: GENERIC_ERROR });
});

Deno.test("özet: SQL ile aynı (sha256(upper(kod)) hex)", async () => {
  // printf %s "AKD-ABCD-2345" | shasum -a 256
  const known = "567c7c496849caa380559ea4c30f4dc7bede430656352fdd56bb6171b6335579";
  eq(await hashCode("AKD-ABCD-2345"), known);
  eq(await hashCode("akd-abcd-2345"), known, "büyük/küçük harf aynı özet");
  eq(await hashCode(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "boş metnin bilinen sha256'sı");
});

Deno.test("hata metinleri: kodda ayrıntı yok; fren 429", () => {
  eq(GENERIC_ERROR, "Kod geçersiz ya da süresi dolmuş");
  eq(errorFor("invalid"), { status: 400, body: { ok: false, error: GENERIC_ERROR } });
  eq(errorFor("rate"), { status: 429, body: { ok: false, error: RATE_ERROR } });
  eq(errorFor("weak"), { status: 400, body: { ok: false, error: WEAK_ERROR } });
  const srv = errorFor("server");
  eq(srv.status, 500);
  ok(!/invite|sql|auth|uuid/i.test(srv.body.error), "sunucu ayrıntısı yok");
  eq(authErrorMessage({ code: "weak_password", message: "Password should be at least 8 characters" }), WEAK_ERROR);
  eq(authErrorMessage({ message: "Password is known to be weak and easy to guess" }), WEAK_ERROR);
  eq(authErrorMessage({ code: "email_exists", message: "already registered" }), null);
  eq(authErrorMessage(null), null);
});

Deno.test("invite_claim dönüşü yorumlanır; tuhaf biçim 'bad'", () => {
  eq(claimOutcome({ error: "rate" }), { kind: "rate" });
  eq(claimOutcome({ error: "invalid" }), { kind: "invalid" });
  eq(claimOutcome({ login: "furkan", user_id: null, is_admin: false, player_id: 3 }),
    { kind: "ok", target: { login: "furkan", userId: null, isAdmin: false } });
  const uid = "0b6c3b1e-8a4f-4b8e-9d1a-2f5e6c7d8e9f";
  eq(claimOutcome({ login: "admin", user_id: uid, is_admin: true, player_id: null }),
    { kind: "ok", target: { login: "admin", userId: uid, isAdmin: true } });
  for (const bad of [null, "x", {}, { login: "Furkan" }, { login: "a@b" }, { login: "furkan", user_id: "nope" },
                     { login: "admin", is_admin: false }, { login: "furkan", is_admin: true }]) {
    eq(claimOutcome(bad).kind, "bad", JSON.stringify(bad));
  }
});

Deno.test("IP: ilk x-forwarded-for, yoksa diğerleri; bozuk değer boş", () => {
  const h = (o: Record<string, string>) => (n: string) => o[n] ?? null;
  eq(clientIp(h({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })), "203.0.113.7");
  eq(clientIp(h({ "cf-connecting-ip": "2001:db8::1" })), "2001:db8::1");
  eq(clientIp(h({ "x-real-ip": "198.51.100.2" })), "198.51.100.2");
  eq(clientIp(h({ "x-forwarded-for": "<script>" })), "");
  eq(clientIp(h({})), "");
});

Deno.test("giriş e-postası ve service role anahtarı", () => {
  eq(loginEmail("furkan"), "furkan@akd.example.com");
  eq(serviceKey((n) => ({ SUPABASE_SECRET_KEYS: '{"default":"k1"}' } as Record<string, string>)[n]), "k1");
  eq(serviceKey((n) => ({ SUPABASE_SECRET_KEYS: "bozuk", SUPABASE_SERVICE_ROLE_KEY: "k2" } as Record<string, string>)[n]), "k2");
  eq(serviceKey(() => undefined), null);
});
