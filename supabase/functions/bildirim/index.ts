// Edge Function "bildirim" (verify_jwt = false; yetkiyi kendisi denetler).
//
//   POST {job:"cron"}  + x-cron-token: <app_secrets.cron_token>   → hatırlatma (haftanın kapanışına göre 24 sa / 3 sa / 1 sa son çağrı)
//                                                                   + admin yeniden açtı (14. iş) + program + hafta sonucu + sezon tahmini bildirimleri
//                                                                   (sessiz saatte 23–09 program, hafta sonucu ve sezon bekler;
//                                                                   24 sa ve 3 sa hatırlatma sessiz saatten önceye alınır)
//   POST {job:"test"}  + Authorization: Bearer <kullanıcı JWT>     → yalnız o kullanıcıya deneme bildirimi
//
// Sırlar: service role anahtarı ortamdan (SUPABASE_SECRET_KEYS 'default', yoksa SUPABASE_SERVICE_ROLE_KEY).
// VAPID anahtarları ilk çalışmada üretilir ve public.app_secrets'ta JWK olarak durur; ön yüz açık anahtarı
// vapid_public_key() RPC'siyle 'vapid_public' satırından okur. Hiçbir sır yanıta ya da kayda yazılmaz.
//
// Hesap ve metinler saf logic.ts'de (deno test ile sınanır). Bu dosya yerelde indirilip çalıştırılmadı.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";
import * as webpush from "jsr:@negrel/webpush@0.5.0";
import {
  bearerToken,
  buildPayload,
  type FixtureRow,
  isPushEndpoint,
  isQuietHour,
  type JokerRow,
  memberIds,
  type Payload,
  parseJob,
  type PlayerRow,
  type PredictionRow,
  prefsFor,
  type PrefRow,
  programTargets,
  reminderTargets,
  closeRuleFrom,
  reminderTtl,
  reopenedWeeks,
  reopenTargets,
  resultKey,
  resultPayload,
  type ResultRow,
  safeEqual,
  seasonReminderTargets,
  type SeasonPickRow,
  seasonTtl,
  serviceKey,
  type TeamRow,
  testKey,
  testPayload,
  reminderWeeks,
  type WeekRow,
  weeksToAnnounce,
  weekSummary,
} from "./logic.ts";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const MAX_BODY = 4096;
const RESULT_TTL = 24 * 3600;
const TEST_TTL = 600;
const MAX_SUBS_PER_USER = 5;

interface SubRow { id: number; user_id: string; endpoint: string; p256dh: string; auth: string }
interface SendTally { sent: number; gone: number; failed: number }

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

type PgRes = { data: unknown; error: { message: string } | null };

function must<T>(res: PgRes, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return (res.data ?? ([] as unknown)) as T;
}

// ---------- Sırlar ----------
async function readSecrets(db: SupabaseClient, names: string[]): Promise<Record<string, string>> {
  const rows = must<{ name: string; value: string }[]>(
    await db.from("app_secrets").select("name, value").in("name", names),
    "app_secrets okunamadı",
  );
  const out: Record<string, string> = {};
  for (const r of rows) if (typeof r.value === "string" && r.value) out[r.name] = r.value;
  return out;
}

const VAPID_NAMES = ["vapid_private_jwk", "vapid_public_jwk", "vapid_public"];

/** VAPID anahtarlarını app_secrets'tan yükler; yoksa üretip saklar. */
async function ensureVapid(db: SupabaseClient): Promise<{ keys: CryptoKeyPair; created: boolean }> {
  let s = await readSecrets(db, VAPID_NAMES);
  let created = false;
  const hasPriv = !!s.vapid_private_jwk, hasPub = !!s.vapid_public_jwk;

  if (!hasPriv || !hasPub) {
    const pair = await webpush.generateVapidKeys({ extractable: true });
    const rows = [
      { name: "vapid_private_jwk", value: JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)) },
      { name: "vapid_public_jwk", value: JSON.stringify(await crypto.subtle.exportKey("jwk", pair.publicKey)) },
      { name: "vapid_public", value: await webpush.exportApplicationServerKey(pair) },
    ];
    if (!hasPriv && !hasPub) {
      // Aynı anda iki çağrı üretirse tek INSERT ... ON CONFLICT DO NOTHING ilkini korur; sonra yeniden okunur.
      must(await db.from("app_secrets").upsert(rows, { onConflict: "name", ignoreDuplicates: true }), "VAPID saklanamadı");
    } else {
      // Çiftin yarısı var: bozuk durum. Üçünü birden yenile (eski abonelikler geçersiz kalır).
      console.warn("VAPID çifti eksikti; anahtarlar yenilendi");
      must(await db.from("app_secrets").upsert(rows, { onConflict: "name" }), "VAPID saklanamadı");
    }
    created = true;
    s = await readSecrets(db, VAPID_NAMES);
  }

  const exported = { publicKey: JSON.parse(s.vapid_public_jwk), privateKey: JSON.parse(s.vapid_private_jwk) };
  if (!s.vapid_public) {
    // JWK'ler var, tarayıcı anahtarı eksik: JWK'den türet.
    const pair = await webpush.importVapidKeys(exported, { extractable: true });
    const value = await webpush.exportApplicationServerKey(pair);
    must(await db.from("app_secrets").upsert([{ name: "vapid_public", value }], { onConflict: "name", ignoreDuplicates: true }),
      "vapid_public saklanamadı");
  }
  const keys = await webpush.importVapidKeys(exported, { extractable: false });
  return { keys, created };
}

// ---------- Gönderim ----------
type Sender = (sub: SubRow, payload: Payload, ttl: number) => Promise<"ok" | "gone" | "fail">;

function makeSender(appServer: webpush.ApplicationServer): Sender {
  return async (sub, payload, ttl) => {
    try {
      const subscriber = appServer.subscribe({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } });
      await subscriber.pushTextMessage(buildPayload(payload), { ttl, urgency: webpush.Urgency.High });
      return "ok";
    } catch (e) {
      if (e instanceof webpush.PushMessageError) {
        const status = (e as unknown as { response?: Response }).response?.status;
        if (e.isGone() || status === 404 || status === 410) return "gone";
        console.warn(`push reddedildi: ${status ?? "?"} @ ${hostOf(sub.endpoint)}`);
      } else {
        console.warn(`push hatası @ ${hostOf(sub.endpoint)}: ${e instanceof Error ? e.message : String(e)}`);
      }
      return "fail";
    }
  };
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return "?"; }
}

/** Bir kullanıcı grubuna (her birine kendi yükü) gönderir; ölü abonelikleri siler, başarılıları işaretler. */
async function deliver(
  db: SupabaseClient,
  send: Sender,
  jobs: { subs: SubRow[]; payload: Payload; ttl: number }[],
): Promise<SendTally> {
  const okIds: number[] = [], goneIds: number[] = [];
  let failed = 0;
  await Promise.all(jobs.flatMap((j) =>
    j.subs.map(async (sub) => {
      const r = await send(sub, j.payload, j.ttl);
      if (r === "ok") okIds.push(sub.id);
      else if (r === "gone") goneIds.push(sub.id);
      else failed++;
    })
  ));
  if (goneIds.length) {
    const { error } = await db.from("push_subscriptions").delete().in("id", goneIds);
    if (error) console.warn(`ölü abonelik silinemedi: ${error.message}`);
  }
  if (okIds.length) {
    const { error } = await db.from("push_subscriptions").update({ last_ok_at: new Date().toISOString() }).in("id", okIds);
    if (error) console.warn(`last_ok_at yazılamadı: ${error.message}`);
  }
  return { sent: okIds.length, gone: goneIds.length, failed };
}

/** Anahtarları notifications_sent'e yazarak sahiplenir; dönen küme bu çağrının yeni yazdıklarıdır (tekrar önleme). */
async function claimKeys(db: SupabaseClient, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = must<{ key: string }[]>(
    await db.from("notifications_sent")
      .upsert(keys.map((key) => ({ key })), { onConflict: "key", ignoreDuplicates: true })
      .select("key"),
    "notifications_sent yazılamadı",
  );
  return new Set(rows.map((r) => r.key));
}

/** Hiç teslim edilemeyen (geçici hata) bildirimin anahtarını geri bırakır; sonraki tur yeniden dener. */
async function releaseKey(db: SupabaseClient, key: string) {
  const { error } = await db.from("notifications_sent").delete().eq("key", key);
  if (error) console.warn(`anahtar geri bırakılamadı: ${error.message}`);
}

const add = (a: SendTally, b: SendTally): SendTally =>
  ({ sent: a.sent + b.sent, gone: a.gone + b.gone, failed: a.failed + b.failed });

// ---------- İşler ----------
/** Kullanıcı başına en yeni MAX_SUBS_PER_USER abonelik; adresi bilinen push servisi olmayanlar atlanır. */
function groupSubs(subs: SubRow[], allowed: Set<string> | null): Map<string, SubRow[]> {
  const out = new Map<string, SubRow[]>();
  for (const s of [...subs].sort((a, b) => b.id - a.id)) {
    if (allowed && !allowed.has(s.user_id)) continue;
    if (!isPushEndpoint(s.endpoint)) continue;
    if (!out.has(s.user_id)) out.set(s.user_id, []);
    const list = out.get(s.user_id)!;
    if (list.length < MAX_SUBS_PER_USER) list.push(s);
  }
  return out;
}

async function runCron(db: SupabaseClient, send: Sender) {
  const now = new Date();
  const [players, admins, prefs, subs, weeks, fixtures, results, settings]: [
    PlayerRow[], { user_id: string }[], PrefRow[], SubRow[], WeekRow[], FixtureRow[], ResultRow[], { key: string; value: unknown }[],
  ] = await Promise.all([
    db.from("players").select("id, name, user_id").then((r: PgRes) => must<PlayerRow[]>(r, "players")),
    db.from("admins").select("user_id").then((r: PgRes) => must<{ user_id: string }[]>(r, "admins")),
    db.from("notification_prefs").select("user_id, reminders, results").then((r: PgRes) => must<PrefRow[]>(r, "notification_prefs")),
    db.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth").then((r: PgRes) => must<SubRow[]>(r, "push_subscriptions")),
    db.from("weeks").select("week, deadline, program_at").then((r: PgRes) => must<WeekRow[]>(r, "weeks")),
    db.from("fixtures").select("week, idx, home, away, kickoff, status, kickoff_tentative, locked_at, reopen_until, reopen_started").order("week").order("idx").limit(1000)
      .then((r: PgRes) => must<FixtureRow[]>(r, "fixtures")),
    db.from("results").select("week, idx, home, away, source, updated_at").limit(1000)
      .then((r: PgRes) => must<ResultRow[]>(r, "results")),
    db.from("app_settings").select("key, value")
      .in("key", ["rules_from_week", "season_lock_at", "relegation_count", "close_mode", "close_before_min"])
      .then((r: PgRes) => must<{ key: string; value: unknown }[]>(r, "app_settings")),
  ]);
  const setting = (k: string) => settings.find((s) => s.key === k)?.value;
  // 13. iş: tahmin kapanışı ayarı (satır yoksa varsayılan: haftanın ilk maçından 1 saat önce, hepsi birden)
  const closeRule = closeRuleFrom(setting("close_mode"), setting("close_before_min"));

  // yalnız oyunculara bağlı hesaplar ve admin'ler
  const subsByUser = groupSubs(subs, memberIds(players, admins.map((a) => a.user_id)));
  let tally: SendTally = { sent: 0, gone: 0, failed: 0 };
  const summary = { reminders: 0, weeks: [] as number[], programs: [] as number[], season: 0, quiet: isQuietHour(now) };
  if (subsByUser.size === 0) return { ...summary, ...tally };

  // Gereken haftaların tahminleri (hatırlatma penceresi + bildirilecek haftalar). Sessiz saatte hafta sonucu bekler.
  const remindWeeks = new Set(reminderWeeks({ now, weeks, fixtures, results, closeRule }).map((w) => w.week));
  const announce = summary.quiet ? [] : weeksToAnnounce({ now, fixtures, results });
  // 14. iş: admin'in yeniden açtığı maçların haftaları (tahminleri okunmalı ki eksiği olan bulunsun)
  const reopened = reopenedWeeks({ now, weeks, fixtures, results, closeRule }).map((w) => w.week);
  const needWeeks = [...new Set([...remindWeeks, ...announce, ...reopened])];
  const [predictions, jokers, teams]: [PredictionRow[], JokerRow[], TeamRow[]] = needWeeks.length
    ? await Promise.all([
      db.from("predictions").select("player_id, week, idx, home, away").in("week", needWeeks).limit(5000)
        .then((r: PgRes) => must<PredictionRow[]>(r, "predictions")),
      db.from("jokers").select("player_id, week, idx").in("week", needWeeks).limit(1000)
        .then((r: PgRes) => must<JokerRow[]>(r, "jokers")),
      db.from("teams").select("name, short").then((r: PgRes) => must<TeamRow[]>(r, "teams")),
    ])
    : [[], [], []];
  // joker/derbi çarpanlarının başladığı hafta (satır yoksa kurallar kapalı: logic.ts 99 sayar)
  const rulesFromWeek = Number(setting("rules_from_week") ?? NaN);

  // (1) Hatırlatma: haftanın kapanışına göre kademe başına (24 sa / 3 sa / 1 sa son çağrı) kullanıcı başına bir kez.
  //     Sessiz saatte 24 ve 2 saatlik kademe gönderilmez (logic.ts kademeyi sessiz saatten önceye alır); son çağrı gider.
  const targets = reminderTargets({
    now, players, weeks, fixtures, results, predictions, prefs, userIds: subsByUser.keys(), jokers, rulesFromWeek, teams, closeRule,
  }).filter((t) => t.tier === "son" || !summary.quiet);
  const claimedR = await claimKeys(db, targets.map((t) => t.key));
  for (const t of targets) {
    if (!claimedR.has(t.key)) continue; // başka bir çağrı ya da önceki tur gönderdi
    const r = await deliver(db, send, [{ subs: subsByUser.get(t.userId) ?? [], payload: t.payload, ttl: reminderTtl(now.getTime(), t.closeAt) }]);
    if (r.sent === 0 && r.failed > 0) await releaseKey(db, t.key);
    if (r.sent > 0) summary.reminders++;
    tally = add(tally, r);
  }

  // (1a) Admin kilidi yeniden açtı (14. iş): o maçlarda tahmini eksik olana bir kez (sessiz saatte logic.ts boş döner).
  const reopenT = reopened.length
    ? reopenTargets({ now, players, weeks, fixtures, results, predictions, prefs, userIds: subsByUser.keys(), closeRule })
    : [];
  const claimedO = await claimKeys(db, reopenT.map((t) => t.key));
  for (const t of reopenT) {
    if (!claimedO.has(t.key)) continue;
    const r = await deliver(db, send, [{ subs: subsByUser.get(t.userId) ?? [], payload: t.payload, ttl: reminderTtl(now.getTime(), t.until) }]);
    if (r.sent === 0 && r.failed > 0) await releaseKey(db, t.key);
    if (r.sent > 0) summary.reminders++;
    tally = add(tally, r);
  }

  // (1b) Program belli oldu (20_sync weeks.program_at): herkese bir kez, "hatırlatma" tercihi açık olanlara; sessiz saatte bekler.
  const programs = summary.quiet ? [] : programTargets({ now, weeks, fixtures, closeRule });
  const claimedP = await claimKeys(db, programs.map((p) => p.key));
  for (const p of programs) {
    if (!claimedP.has(p.key)) continue;
    const jobs: { subs: SubRow[]; payload: Payload; ttl: number }[] = [];
    for (const [userId, userSubs] of subsByUser) {
      if (!prefsFor(prefs, userId).reminders) continue;
      jobs.push({ subs: userSubs, payload: p.payload, ttl: reminderTtl(now.getTime(), p.closeAt) });
    }
    const r = await deliver(db, send, jobs);
    if (r.sent === 0 && r.failed > 0) await releaseKey(db, p.key);
    summary.programs.push(p.week);
    tally = add(tally, r);
  }

  // (2) Hafta sonucu: herkese, kendi puanıyla.
  const claimedW = await claimKeys(db, announce.map(resultKey));
  for (const week of announce) {
    const key = resultKey(week);
    if (!claimedW.has(key)) continue;
    const s = weekSummary(week, players, predictions, results, { fixtures, jokers, rulesFromWeek });
    const jobs: { subs: SubRow[]; payload: Payload; ttl: number }[] = [];
    for (const [userId, userSubs] of subsByUser) {
      if (!prefsFor(prefs, userId).results) continue;
      const me = players.find((p: PlayerRow) => p.user_id === userId)?.id ?? null;
      jobs.push({ subs: userSubs, payload: resultPayload(s, me), ttl: RESULT_TTL });
    }
    const r = await deliver(db, send, jobs);
    if (r.sent === 0 && r.failed > 0) await releaseKey(db, key);
    summary.weeks.push(week);
    tally = add(tally, r);
  }

  // (3) Sezon tahmini: açılışta ve kilitten 48 saat önce, eksik girenlere (sessiz saatte bekler).
  const lockAt = typeof setting("season_lock_at") === "string" ? String(setting("season_lock_at")) : null;
  if (!summary.quiet && lockAt && Date.parse(lockAt) > now.getTime()) {
    const season = "2026-27"; // public.current_season() ile aynı
    const { data: pickRows, error: pickErr } = await db.from("season_picks").select("player_id, question, teams, season")
      .eq("season", season).limit(1000);
    if (pickErr) {
      // 80_season.sql henüz uygulanmadıysa tablo yok: sezon hatırlatması atlanır
      console.warn(`season_picks okunamadı: ${pickErr.message}`);
    } else {
      const seasonTargets = seasonReminderTargets({
        now, players, picks: (pickRows ?? []) as SeasonPickRow[], lockAt, prefs, season,
        relegationCount: Number(setting("relegation_count") ?? 3), userIds: subsByUser.keys(),
      });
      const claimedS = await claimKeys(db, seasonTargets.map((t) => t.key));
      for (const t of seasonTargets) {
        if (!claimedS.has(t.key)) continue;
        const r = await deliver(db, send, [{ subs: subsByUser.get(t.userId) ?? [], payload: t.payload, ttl: seasonTtl(now.getTime(), lockAt) }]);
        if (r.sent === 0 && r.failed > 0) await releaseKey(db, t.key);
        if (r.sent > 0) summary.season++;
        tally = add(tally, r);
      }
    }
  }

  return { ...summary, ...tally };
}

async function runTest(db: SupabaseClient, send: Sender, userId: string) {
  // hız sınırı: kullanıcı başına dakikada bir deneme
  const claimed = await claimKeys(db, [testKey(userId, Date.now())]);
  const { error: cleanErr } = await db.from("notifications_sent").delete().like("key", "test:%")
    .lt("sent_at", new Date(Date.now() - 24 * 3600_000).toISOString());
  if (cleanErr) console.warn(`eski deneme anahtarları silinemedi: ${cleanErr.message}`);
  if (claimed.size === 0) return { subscriptions: 0, sent: 0, gone: 0, failed: 0, limited: true };
  const subs = groupSubs(must<SubRow[]>(
    await db.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth").eq("user_id", userId),
    "push_subscriptions",
  ), null).get(userId) ?? [];
  const r = await deliver(db, send, [{ subs, payload: testPayload(), ttl: TEST_TTL }]);
  return { subscriptions: subs.length, ...r };
}

// ---------- Giriş noktası ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { error: "yalnız POST" });

  const url = Deno.env.get("SUPABASE_URL");
  const key = serviceKey((n) => Deno.env.get(n));
  if (!url || !key) return json(500, { error: "sunucu ayarı eksik" });

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { error: "istek çok büyük" });
  let body: unknown = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { return json(400, { error: "geçersiz JSON" }); }
  const job = parseJob(body);
  if (!job) return json(400, { error: "job: cron | test" });

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });

  try {
    // Yetki
    let userId: string | null = null;
    if (job === "cron") {
      const given = req.headers.get("x-cron-token");
      const { cron_token } = await readSecrets(db, ["cron_token"]);
      if (!safeEqual(given, cron_token)) return json(401, { error: "yetkisiz" });
    } else {
      const jwt = bearerToken(req.headers.get("authorization"));
      if (!jwt) return json(401, { error: "giriş gerekli" });
      const { data, error } = await db.auth.getUser(jwt);
      if (error || !data?.user) return json(401, { error: "giriş gerekli" });
      userId = data.user.id;
      // yalnız oyunculara bağlı hesaplar ve admin
      const [pl, ad] = await Promise.all([
        db.from("players").select("id").eq("user_id", userId).limit(1).then((r: PgRes) => must<unknown[]>(r, "players")),
        db.from("admins").select("user_id").eq("user_id", userId).limit(1).then((r: PgRes) => must<unknown[]>(r, "admins")),
      ]);
      const isMember = pl.length + ad.length > 0;
      if (!isMember) return json(403, { error: "yetkisiz" });
    }

    const { keys, created } = await ensureVapid(db);
    const appServer = await webpush.ApplicationServer.new({ contactInformation: url, vapidKeys: keys });
    const send = makeSender(appServer);

    const out = job === "cron" ? await runCron(db, send) : await runTest(db, send, userId!);
    return json(200, { ok: true, job, vapid_created: created, ...out });
  } catch (e) {
    console.error(`bildirim hatası: ${e instanceof Error ? e.message : String(e)}`);
    return json(500, { error: "sunucu hatası" });
  }
});
