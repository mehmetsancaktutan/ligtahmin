// Supabase bağlantısı. Buraya YALNIZ Project URL ve publishable key (sb_publishable_...) yazılır.
// Gizli (secret) anahtar ya da veritabanı şifresi ASLA buraya ya da tarayıcıya girmez.
// İkisi de boşsa (ya da adreste ?demo varsa) site demo modunda, örnek veriyle ve ağsız çalışır.
// Gerçek proje bağlı (bölge eu-west-1). Veritabanı kurulmadan (supabase/KURULUM.sql) site yayına alınmamalı;
// o zamana kadar denemek için adrese ?demo ekleyin.

export const SUPABASE_URL = "https://pnupjyczsxwagipaecyf.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_4Lzm1W6IBhuzVW1qOhtqsQ_wQDe17lk";

/** supabase-js: sitenin kendi dosyası (sürüm sabit; dış siteye istek yok). Yol js/app.js'e göredir. */
export const SUPABASE_JS_URL = "../lib/supabase-js-2.120.0.js";

/** Giriş e-postası: <login>@akd.example.com (kullanıcı e-posta görmez). */
export const EMAIL_DOMAIN = "akd.example.com";
export const ADMIN_LOGIN = "admin";

/** Oyuncu adı -> giriş adı (players.login ile aynı). */
export const PLAYER_LOGIN = Object.freeze({
  "Batuhan": "batuhan", "Bora": "bora", "Furkan": "furkan", "Ahmet": "ahmet",
  "Rıdvan": "ridvan", "Emre": "emre", "Samet": "samet",
});

export const loginEmail = (login) => `${login}@${EMAIL_DOMAIN}`;

/**
 * Hangi depo? "supabase" yalnız URL ve anahtar doluysa ve adreste ?demo yoksa.
 * @param {{url?: string, key?: string, search?: string}} opts
 */
export function pickMode({ url = SUPABASE_URL, key = SUPABASE_PUBLISHABLE_KEY, search = "" } = {}) {
  let demo = false;
  try { demo = new URLSearchParams(search || "").has("demo"); } catch { demo = false; }
  if (demo) return "demo";
  const okUrl = typeof url === "string" && /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(url.trim());
  // yalnız publishable anahtar kabul edilir; başka bir şey yazılırsa demo açılır (sır tarayıcıya gitmesin)
  const okKey = typeof key === "string" && /^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key.trim());
  return okUrl && okKey ? "supabase" : "demo";
}
