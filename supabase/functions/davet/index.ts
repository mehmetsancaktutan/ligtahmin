// Edge Function "davet" (verify_jwt = false: giriş yapmamış kişi çağırır; yetki davet kodunun kendisidir).
//
//   POST {code: "AKD-XXXX-XXXX", password: "en az 8 karakter"}
//     → 200 {ok:true, login}                      hesap açıldı ya da şifre değişti; ön yüz bu login + şifreyle girer
//     → 400 {ok:false, error}                     kod geçersiz / süresi dolmuş (ayrıntı yok) ya da şifre kuralı
//     → 429 {ok:false, error}                     aynı IP'den 10 dakikada 10 ya da toplam 100 başarısız deneme
//
// Akış: şifre kuralı → invite_claim (kaba kuvvet freni + tek kullanım: update ... where used_at is null returning)
//   → hedefin hesabı varsa şifresini değiştir (şifre sıfırlama), yoksa <login>@akd.example.com hesabını aç
//   → invite_link (players.user_id ya da admins). Hesap işlemi başarısızsa invite_release ile kod geri açılır;
//   hesap işlemi olduktan sonraki hatada (invite_link) açılmaz: şifre değişmiş olabilir, kod ikinci kez kullanılmasın.
// Service role anahtarı yalnız ortamdan; yanıta ya da kayda sır, kod ya da şifre yazılmaz.
// Saf kısım logic.ts'de (deno test). Bu dosya yerelde indirilip çalıştırılmadı.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";
import {
  authErrorMessage,
  claimOutcome,
  clientIp,
  CORS,
  errorFor,
  hashCode,
  loginEmail,
  MAX_BODY,
  parseClaim,
  serviceKey,
  type Target,
} from "./logic.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const fail = (kind: Parameters<typeof errorFor>[0]) => {
  const e = errorFor(kind);
  return json(e.status, e.body);
};

class AuthFail extends Error {
  constructor(readonly userMessage: string | null, detail: string) { super(detail); }
}

/** Hedef hesabı açar ya da şifresini değiştirir; hesap kimliğini döndürür. */
async function upsertAccount(db: SupabaseClient, t: Target, password: string): Promise<string> {
  const email = loginEmail(t.login);
  if (t.userId) {
    // e-posta da düzeltilir: elle farklı yazılmışsa giriş <login>@akd.example.com ile çalışsın
    const { data, error } = await db.auth.admin.updateUserById(t.userId, { password, email, email_confirm: true });
    if (error || !data?.user) throw new AuthFail(authErrorMessage(error), `updateUserById: ${error?.message ?? "kullanıcı yok"}`);
    return data.user.id;
  }
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data?.user) throw new AuthFail(authErrorMessage(error), `createUser: ${error?.message ?? "kullanıcı yok"}`);
  return data.user.id;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { ok: false, error: "yalnız POST" });

  const url = Deno.env.get("SUPABASE_URL");
  const key = serviceKey((n) => Deno.env.get(n));
  if (!url || !key) return fail("server");

  const raw = await req.text();
  if (raw.length > MAX_BODY) return fail("invalid");
  let body: unknown = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { return fail("invalid"); }
  const claim = parseClaim(body);
  if (!claim.ok) return json(claim.status, { ok: false, error: claim.error });

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const hash = claim.code ? await hashCode(claim.code) : null;
  const ip = clientIp((n) => req.headers.get(n));
  if (!ip) console.warn("davet: istemci IP başlığı yok; yalnız genel deneme tavanı uygulanır");

  const res = await db.rpc("invite_claim", { p_hash: hash, p_ip: ip });
  if (res.error) {
    console.error(`invite_claim: ${res.error.message}`);
    return fail("server");
  }
  const out = claimOutcome(res.data);
  if (out.kind === "rate") return fail("rate");
  if (out.kind === "invalid") return fail("invalid");
  if (out.kind === "bad") {
    console.error("invite_claim: beklenmeyen dönüş");
    if (hash) await db.rpc("invite_release", { p_hash: hash });
    return fail("server");
  }

  let uid: string;
  try {
    uid = await upsertAccount(db, out.target, claim.password);
  } catch (e) {
    console.error(`davet başarısız (${out.target.login}): ${e instanceof Error ? e.message : String(e)}`);
    const rel = await db.rpc("invite_release", { p_hash: hash });
    if (rel.error) console.error(`invite_release: ${rel.error.message}`);
    if (e instanceof AuthFail && e.userMessage) return fail("weak");
    return fail("server");
  }
  // hesap açıldı / şifre değişti: bundan sonraki hatada kod kullanılmış kalır (admin yeni kod üretir; hesap e-postadan bulunur)
  const link = await db.rpc("invite_link", { p_hash: hash, p_user: uid });
  if (link.error) {
    console.error(`invite_link (${out.target.login}): ${link.error.message}`);
    return fail("server");
  }

  return json(200, { ok: true, login: out.target.login });
});
