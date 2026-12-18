// "davet" fonksiyonunun saf mantığı (dış import yok; deno test ile sınanır).
// Kod biçimi ön yüzdeki js/store.js (normalizeInviteCode) ve SQL'deki private.invite_code ile aynı.

/** Karışan harfler yok: 0/O, 1/I/L. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_PREFIX = "AKD";
export const EMAIL_DOMAIN = "akd.example.com";
export const MAX_BODY = 2048;
export const PW_MIN = 8;
export const PW_MAX = 72; // bcrypt sınırı

export const GENERIC_ERROR = "Kod geçersiz ya da süresi dolmuş";
export const RATE_ERROR = "Çok fazla deneme. 10 dakika sonra yeniden dene.";
export const WEAK_ERROR = "Bu şifre kabul edilmedi, başka bir şifre seç.";
export const SERVER_ERROR = "Şu an olmadı, biraz sonra yeniden dene.";

export const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/**
 * Kullanıcının yazdığı kodu standart biçime çevirir: "akd xk7m 9pqr", "XK7M9PQR" → "AKD-XK7M-9PQR".
 * Biçim tutmuyorsa null. Boşluk, tire, nokta, alt çizgi yok sayılır.
 */
export function normalizeCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  let s = input.toUpperCase().replace(/[\s\-_.]/g, "");
  if (s.length === 11 && s.startsWith(CODE_PREFIX)) s = s.slice(3);
  if (s.length !== 8) return null;
  for (const ch of s) if (!CODE_ALPHABET.includes(ch)) return null;
  return `${CODE_PREFIX}-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Şifre kuralı; uygunsa null. */
export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== "string" || !pw) return "Şifre gerekli.";
  if (pw.length < PW_MIN) return `Şifre en az ${PW_MIN} karakter olmalı.`;
  if (pw.length > PW_MAX) return `Şifre çok uzun (en çok ${PW_MAX} karakter).`;
  return null;
}

export type Claim =
  | { ok: true; code: string | null; password: string }
  | { ok: false; status: number; error: string };

/**
 * İstek gövdesi {code, password}. Şifre kuralı önce (deneme sayılmaz); kod biçimi bozuksa code = null döner
 * (yine de başarısız deneme olarak sayılır, böylece biçim denemesiyle fren atlatılamaz).
 */
export function parseClaim(body: unknown): Claim {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, status: 400, error: GENERIC_ERROR };
  const b = body as Record<string, unknown>;
  const pwErr = passwordProblem(b.password);
  if (pwErr) return { ok: false, status: 400, error: pwErr };
  return { ok: true, code: normalizeCode(b.code), password: b.password as string };
}

/** SQL ile aynı özet: encode(extensions.digest(upper(code), 'sha256'), 'hex'). */
export async function hashCode(code: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code.toUpperCase()));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** İstemci IP'si (Supabase önündeki vekilin eklediği başlıklar). Yoksa "". */
export function clientIp(get: (name: string) => string | null): string {
  const first = (v: string | null) => (v ?? "").split(",")[0].trim();
  const ip = first(get("x-forwarded-for")) || first(get("cf-connecting-ip")) || first(get("x-real-ip"));
  return /^[0-9A-Fa-f:.]{2,64}$/.test(ip) ? ip : "";
}

export const isLogin = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9]{1,32}$/.test(v);
export const loginEmail = (login: string) => `${login}@${EMAIL_DOMAIN}`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Target { login: string; userId: string | null; isAdmin: boolean }
export type Outcome =
  | { kind: "ok"; target: Target }
  | { kind: "rate" }
  | { kind: "invalid" }
  | { kind: "bad" };

/** invite_claim RPC dönüşünü yorumlar. Beklenmeyen biçim "bad" (sunucu hatası). */
export function claimOutcome(r: unknown): Outcome {
  if (!r || typeof r !== "object") return { kind: "bad" };
  const o = r as Record<string, unknown>;
  if (o.error === "rate") return { kind: "rate" };
  if (o.error === "invalid") return { kind: "invalid" };
  if (!isLogin(o.login)) return { kind: "bad" };
  const uid = o.user_id ?? null;
  if (uid !== null && !(typeof uid === "string" && UUID_RE.test(uid))) return { kind: "bad" };
  const isAdmin = o.is_admin === true;
  if (isAdmin !== (o.login === "admin")) return { kind: "bad" };
  return { kind: "ok", target: { login: o.login, userId: uid as string | null, isAdmin } };
}

/** Auth hatasından kullanıcıya gösterilecek metin (zayıf şifre) ya da null (genel sunucu hatası). */
export function authErrorMessage(err: unknown): string | null {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  const text = `${e.code ?? ""} ${e.message ?? ""}`;
  if (/weak_password|password.*(weak|short|pwned|leaked)/i.test(text)) return WEAK_ERROR;
  return null;
}

/** Hata yanıtı (durum + gövde). Kod hatalarında ayrıntı yok. */
export function errorFor(kind: "rate" | "invalid" | "server" | "weak"): { status: number; body: { ok: false; error: string } } {
  switch (kind) {
    case "rate": return { status: 429, body: { ok: false, error: RATE_ERROR } };
    case "invalid": return { status: 400, body: { ok: false, error: GENERIC_ERROR } };
    case "weak": return { status: 400, body: { ok: false, error: WEAK_ERROR } };
    default: return { status: 500, body: { ok: false, error: SERVER_ERROR } };
  }
}

/** Service role anahtarı: SUPABASE_SECRET_KEYS JSON'undan 'default', yoksa SUPABASE_SERVICE_ROLE_KEY. */
export function serviceKey(env: (name: string) => string | undefined): string | null {
  const raw = env("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object" && typeof obj.default === "string" && obj.default) return obj.default;
    } catch { /* bozuksa eski anahtara düş */ }
  }
  const legacy = env("SUPABASE_SERVICE_ROLE_KEY");
  return legacy ? legacy : null;
}
