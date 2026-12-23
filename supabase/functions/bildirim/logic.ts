// Bildirim fonksiyonunun saf mantığı. Dış import YOK: `deno test` ağsız çalışır.
// Ağ, veritabanı ve web push index.ts'de; burada yalnız hesap ve metin.
//
// Kararlar (belgelendi):
// - 6. tur, haftalık kilit (js/lock.js weekCloseAt ve SQL public.week_close_at ile aynı): hafta, ertelenmemiş maçlarının en
//   erken kesin kickoff'undan 1 saat önce kapanır; tentatif saatli hafta ilk tentatif günün 2 gün öncesi 19:00 (İstanbul) ile
//   bunun erkeninde. 14. iş: admin son saati varsa kapanış ODUR (erken ya da geç; başlayan maç kendi saatinde kilitlenir). Hatırlatma haftanın kapanışına göre, üç kademe:
//     "24"  kapanıştan 24 saat önce — o hafta hiç tahmini olmayana
//     "2"   kapanıştan 2 saat önce  — eksik tahmini ya da (kurallar haftasında, derbi olmayan açık maç varken) jokeri olmayana
//     "son" kapanıştan 30 dk önce  — hâlâ eksik olana ("Son çağrı")
//   Her kademe kullanıcı başına hafta başına bir kez (anahtar hatirlat:<user>:<hafta>:<24|2|son>). Daha acil kademe başladıysa
//   önceki kademe artık gönderilmez. Sessiz saat (23:00–09:00) "24" ve "2"yi engeller: denk gelirse sessiz saat başlamadan
//   önceki son turda (22:50'den itibaren) gönderilir; "son" sessiz saatte de gider. İki tarafı dolu olmayan (yarım) tahmin
//   eksik sayılır (puanlanmaz). Sonucu girilmiş ve ertelenen/iptal maç "eksik" sayılmaz.
// - 13. iş, kapanış ayarı (app_settings close_mode / close_before_min; index.ts okur, closeRuleFrom; js/lock.js closeRule ve
//   SQL public.close_mode / close_before ile aynı): "hafta" (varsayılan) yukarıdaki kural, "kesin kickoff − 1 saat" adayı
//   close_before_min dakikayla (0/15/30/60/120/180; varsayılan 60). "mac" kipinde her maç ayrı kapanır (matchClosesMs:
//   kesin kickoff − N · tentatifse o maçın günü − 2 gün 19:00 · son saat varsa ikisinin yerine o, en geç kickoff · damga; kendi saati
//   olmayan maç haftanın saatli maçlarının en geç adayında). "mac" kipinde hatırlatma KAPANIŞ GRUBU başına (aynı anda kapanan
//   açık maçlar: sonuçsuz, damgasız, ertelenmemiş/iptal/yarıda kalmamış, kapanışı gelmemiş):
//     "24"  yalnız haftanın ilk açık grubuna göre, o hafta hiç tahmini olmayana (anahtar hatirlat:<user>:<hafta>:24 — haftada bir)
//     "2" / "son"  her grup için, o grubun maçlarından eksiği olana (anahtar hatirlat:<user>:<hafta>:<2|son>:<kapanış dakikası>);
//           eksiği yoksa yalnız haftanın SON açık grubunda (son şans) jokeri olmayana "jokerini seçmedin".
//   Metin: tek maç "GS–FB 19:30'da kapanıyor", çok maç "2 maç 19:30'da kapanıyor", ilk 24 saat "İlk maç yarın 19:30'da
//   kapanıyor · 9 maç eksik", yalnız joker "Son maç 19:30'da kapanıyor · jokerini seçmedin". Sessiz saat kuralı aynı.
// - 14. iş, yeniden açılan maç (fixtures.reopen_until; js/lock.js isWritable, SQL public.match_writable): admin kilitli maçı açtıysa
//   orada tahmini eksik olana TEK bildirim: "Tahminler yeniden açıldı · 21:30'a kadar" (kendi eksik maçlarının en erken bitişi).
//   Anahtar hatirlat:<user>:<hafta>:acik:<İstanbul günü>; gün = haftanın en geç reopen_until'inin günü, böylece aynı gün içinde
//   uzatma ya da maç maç açma ikinci bildirim üretmez. "Hatırlatma" tercihine bağlı; sessiz saatte bekler (o arada süresi
//   dolarsa gitmez). Yukarıdaki kademeler değişmez (kilitli maçı saymazlar). Açıkken başlayan ya da sonucu gelen maç, admin
//   başlamışları da açmadıysa (reopen_started) artık açık sayılmaz.
// - 14. iş, geç son saat ("hafta" kipi, son saat bir maçın kesin başlama saatinden SONRA): maçlar ayrı ayrı kapanır (başlayan
//   maç kendi saatinde), o haftanın hatırlatması "mac" kipindeki gibi kapanış grubu başına gider (lateWeeks; aynı anahtar ve metin).
// - Program bildirimi (7. tur): haftanın saatleri kesinleşince (20_sync weeks.program_at) bir kez, "hatırlatma" tercihine
//   bağlı, sessiz saatte bekler: "17. hafta programı belli · ilk maç Cuma 20:00 · tahminler 19:00'da kapanıyor".
//   Anahtar program:<hafta>. Yalnız son 48 saatte işaretlenmiş ve henüz kapanmamış hafta (ilk kurulumda geçmiş hafta yok).
// - Hafta sonucu, ilk kurulumda geçmiş haftalar için GİTMESİN diye fonksiyon iki şart koyar:
//   (1) haftanın son sonucu (en yeni results.updated_at) son 48 saat içinde girilmiş olmalı,
//   (2) bu en yeni sonuç source='legacy' olmamalı (eski siteden aktarılarak tamamlanan hafta bildirilmez; geçiş
//       haftası gibi birkaç maçı eski siteden gelip kalanı sonra tamamlanan hafta bildirilir).
//   Kurulum SQL'i kurulumdan önce biten haftaları notifications_sent'e ayrıca yazar; çakışmaz (aynı anahtar).
// - Bildirim yalnız oyunculara bağlı hesaplara ve admin'e gider; abonelik adresi bilinen push servislerinden biri
//   olmalı (isPushEndpoint).
// - Saat gösterimi Europe/Istanbul: 2016'dan beri sabit UTC+3.
// - Joker/derbi (4. tur, js/scoring.js ile aynı): week >= rulesFromWeek haftalarda puan = taban × çarpan (derbi 2, joker 2).
//   10. tur: derbiye joker konmaz; kayıtta derbide joker kalmışsa çarpan yine 2 (joker uygulanmaz, en çok ×2). "Jokerini
//   seçmedin" notu yalnız haftada derbi olmayan açık maç varken.
//   Derbi: iki takım da Galatasaray/Fenerbahçe/Beşiktaş/Trabzonspor. jokers ve rulesFromWeek parametreyle gelir
//   (index.ts okur); verilmezse kurallar kapalı (99) — eski puanlama.
// - 5. tur: sessiz saat 23:00–09:00 (İstanbul). Bu arada "hafta sonucu" ve sezon tahmini hatırlatması GÖNDERİLMEZ, 09:00'dan
//   sonraki ilk turda gider (hafta sonucu 48 saatlik pencerede kalır). Maç hatırlatması zamana bağlı olduğu için sessiz
//   saatte de gider (pratikte 23:00–11:00 arası maç yok).
// - Hatırlatma metninde maç adı (takım kısa kodlarıyla, ör. "GS–FB"); kısa kodlar teams tablosundan (index.ts verir).
// - Sezon tahmini hatırlatması (mevcut "Hatırlatma" tercihine bağlı, yeni tür değil): açılışta bir kez ve kilitten 48 saat
//   önce bir kez; yalnız üç soruyu tam girmemiş oyunculara. Kilitten 48 saatten az kala açılış bildirimi ayrıca gitmez.

export const REMINDER_WINDOW_MIN = 120;
export const CLOSE_BEFORE_MS = 60 * 60 * 1000;          // varsayılan kapanış: ilk kesin maçtan 1 saat önce (13. iş: ayarlı)
export const TENTATIVE_DAYS_BEFORE = 2;                 // tentatif hafta: ilk tentatif gün − 2 gün …
export const TENTATIVE_CLOSE_HOUR = 19;                 // … 19:00 İstanbul
export const REMINDER_TIERS = ["24", "2", "son"] as const;
export type ReminderTier = typeof REMINDER_TIERS[number];
/** Kademenin kapanıştan önceki süresi (ms). */
export const TIER_BEFORE_MS: Record<ReminderTier, number> = { "24": 24 * 3_600_000, "2": 2 * 3_600_000, son: 30 * 60_000 };
/** Sessiz saate denk gelen kademe, sessiz saat başlamadan bu kadar önce gönderilmeye başlar (cron 5 dakikada bir). */
export const QUIET_LEAD_MS = 10 * 60_000;
export const PROGRAM_RECENT_HOURS = 48;
export const RESULT_RECENT_HOURS = 48;
export const MAX_PAYLOAD_BYTES = 3800; // web push şifreli kayıt sınırı ~4 KB; pay bırakıldı.
export const IST_OFFSET_MS = 3 * 60 * 60 * 1000;
export const QUIET_FROM_H = 23; // İstanbul saati, dahil
export const QUIET_UNTIL_H = 9; // İstanbul saati, hariç
export const SEASON_REMIND_BEFORE_H = 48;

// ---------- Tipler (veritabanı satırlarının işimize yarayan alanları) ----------
export interface PlayerRow { id: number; name: string; user_id: string | null }
export interface WeekRow { week: number; deadline: string | null; program_at?: string | null }
export interface FixtureRow {
  week: number; idx: number; home: string; away: string; kickoff: string | null;
  status?: string | null; kickoff_tentative?: boolean | null;
  /** Kalıcı kilit damgası (fixtures.locked_at): kapanışta haftanın bütün maçlarına basılır. */
  locked_at?: string | null;
  /** 14. iş: admin yeniden açtı; bu ana kadar yazılabilir. */
  reopen_until?: string | null;
  /** Açılış başlamış maçları da kapsıyor; yoksa maç başlayınca biter. */
  reopen_started?: boolean | null;
}
export interface ResultRow {
  week: number; idx: number; home: number | null; away: number | null;
  source?: string | null; updated_at?: string | null;
}
export interface PredictionRow { player_id: number; week: number; idx: number; home: number | null; away: number | null }
export interface PrefRow { user_id: string; reminders?: boolean | null; results?: boolean | null }
export interface JokerRow { player_id: number; week: number; idx: number }
export interface TeamRow { name: string; short: string }
export interface SeasonPickRow { player_id: number; question: string; teams: string[] | null; season?: string | null }
export interface Payload { title: string; body: string; url: string; tag: string }

const toMs = (v: string | Date | null | undefined): number | null => {
  if (v == null) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const isScore = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 99;
const complete = (e: { home: number | null; away: number | null } | undefined | null) =>
  !!e && isScore(e.home) && isScore(e.away);
const mkey = (w: number, i: number) => `${w}:${i}`;

// ---------- Saat biçimi ----------
const pad = (n: number) => String(n).padStart(2, "0");

/** "19:00" — Europe/Istanbul (UTC+3). */
export function istanbulHM(at: string | Date | number): string {
  const t = typeof at === "number" ? at : toMs(at);
  if (t == null) return "";
  const d = new Date(t + IST_OFFSET_MS);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

// Sayının okunuşundaki son sözcüğe göre bulunma eki: on dokuz-da, yirmi-de, üç-te, kırk-ta.
const UNIT_SUFFIX = ["da", "de", "de", "te", "te", "te", "da", "de", "de", "da"]; // 0 sıfır, 1 bir … 9 dokuz
const TENS_SUFFIX = ["da", "da", "de", "da", "ta", "de"]; // 0 sıfır, 10 on, 20 yirmi, 30 otuz, 40 kırk, 50 elli
function numberSuffix(n: number): string {
  if (n % 10 !== 0) return UNIT_SUFFIX[n % 10];
  return TENS_SUFFIX[Math.floor(n / 10) % 6];
}

/** "19:00'da", "20:00'de", "19:45'te" — saat + Türkçe bulunma eki. */
export function istanbulHMAt(at: string | Date | number): string {
  const hm = istanbulHM(at);
  if (!hm) return "";
  const [h, m] = hm.split(":").map(Number);
  return `${hm}'${numberSuffix(m === 0 ? h : m)}`;
}

// Yönelme eki: dokuz-a, yirmi-ye, otuz-a, elli-ye …
const UNIT_TO = ["a", "e", "ye", "e", "e", "e", "ya", "ye", "e", "a"];
const TENS_TO = ["a", "a", "ye", "a", "a", "ye"];

/** "21:30'a", "20:00'ye", "19:45'e" — saat + Türkçe yönelme eki ("… kadar"; js/ui/lig.js toSuffix ile aynı). */
export function istanbulHMTo(at: string | Date | number): string {
  const hm = istanbulHM(at);
  if (!hm) return "";
  const [h, m] = hm.split(":").map(Number);
  const n = m === 0 ? h : m;
  return `${hm}'${n % 10 !== 0 ? UNIT_TO[n % 10] : TENS_TO[Math.floor(n / 10) % 6]}`;
}

/** İstanbul saatiyle 0–23. */
export function istanbulHour(at: string | Date | number): number {
  const t = typeof at === "number" ? at : toMs(at);
  if (t == null) return -1;
  return new Date(t + IST_OFFSET_MS).getUTCHours();
}

/** Sessiz saat mi (23:00–09:00 İstanbul)? */
export function isQuietHour(at: string | Date | number): boolean {
  const h = istanbulHour(at);
  return h >= QUIET_FROM_H || (h >= 0 && h < QUIET_UNTIL_H);
}

const TR_MONTHS = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

/** "15 Oca 12:00" — Europe/Istanbul. */
export function istanbulDayHM(at: string | Date | number): string {
  const t = typeof at === "number" ? at : toMs(at);
  if (t == null) return "";
  const d = new Date(t + IST_OFFSET_MS);
  return `${d.getUTCDate()} ${TR_MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Tekrar anahtarındaki zaman: her zaman aynı biçim (UTC ISO, milisaniyeli). */
export function isoKey(at: string | Date | number): string {
  const t = typeof at === "number" ? at : toMs(at);
  return t == null ? "" : new Date(t).toISOString();
}

// ---------- Tekrar anahtarları ----------
export const reminderKey = (userId: string, week: number, tier: ReminderTier) => `hatirlat:${userId}:${week}:${tier}`;
export const resultKey = (week: number) => `sonuc:${week}`;
export const programKey = (week: number) => `program:${week}`;

// ---------- Yük ----------
export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** {title, body, url, tag} JSON'u; sınırı aşarsa gövde kısaltılır. */
export function buildPayload(p: Payload, max = MAX_PAYLOAD_BYTES): string {
  let body = p.body;
  let json = JSON.stringify({ title: p.title, body, url: p.url, tag: p.tag });
  while (byteLength(json) > max && body.length > 0) {
    body = body.slice(0, Math.max(0, Math.floor(body.length * 0.8) - 1)) + "…";
    if (body === "…") body = "";
    json = JSON.stringify({ title: p.title, body, url: p.url, tag: p.tag });
  }
  if (byteLength(json) > max) throw new Error("bildirim yükü çok büyük");
  return json;
}

export function payloadFits(json: string, max = MAX_PAYLOAD_BYTES): boolean {
  return byteLength(json) <= max;
}

// ---------- Yetki ----------
/** "Bearer <token>" → token; başka her şey → null. */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^\s*Bearer\s+([^\s]+)\s*$/i.exec(header);
  return m ? m[1] : null;
}

/** Sabit süreli karşılaştırma (cron belirteci için). Boş değer asla eşit değildir. */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length === 0 || b.length === 0) return false;
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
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

/** İstek gövdesinden iş adı: "cron" | "test" | null. */
export function parseJob(body: unknown): "cron" | "test" | null {
  if (!body || typeof body !== "object") return null;
  const job = (body as { job?: unknown }).job;
  return job === "cron" || job === "test" ? job : null;
}

// ---------- Abonelik adresi ----------
/** Bilinen Web Push servisleri (Chrome/Edge/Opera/Samsung: FCM, Safari: Apple, Firefox: Mozilla, Edge: WNS). */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^(?:[a-z0-9-]+\.)+notify\.windows\.com$/,
];

/** Sunucunun istek atacağı abonelik adresi güvenli mi: https, varsayılan port, kullanıcı bilgisi yok, bilinen servis. */
export function isPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== "string" || endpoint.length > 1024) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  return PUSH_HOSTS.some((re) => re.test(u.hostname.toLowerCase()));
}

/** Bildirim alabilecek hesaplar: oyunculara bağlı hesaplar ∪ admin'ler. */
export function memberIds(players: PlayerRow[], adminIds: Iterable<string>): Set<string> {
  const out = new Set<string>(adminIds);
  for (const p of players) if (p.user_id) out.add(p.user_id);
  return out;
}

/** Deneme bildirimi hız sınırı anahtarı (dakikada bir). */
export function testKey(userId: string, now: number): string {
  return `test:${userId}:${Math.floor(now / 60_000)}`;
}

// ---------- Tercihler ----------
/** Satırı olmayan kullanıcı için ikisi de açık (varsayılan true). */
export function prefsFor(prefs: PrefRow[], userId: string): { reminders: boolean; results: boolean } {
  const p = prefs.find((r) => r.user_id === userId);
  return { reminders: p?.reminders !== false, results: p?.results !== false };
}

// ---------- Kilit (6. tur: haftalık; 13. iş: ayarlı) ----------
export type CloseMode = "hafta" | "mac";
export interface CloseRule { mode: CloseMode; beforeMin: number }
export const CLOSE_BEFORE_OPTIONS = [0, 15, 30, 60, 120, 180] as const;
export const DEFAULT_CLOSE_RULE: CloseRule = Object.freeze({ mode: "hafta", beforeMin: 60 }) as CloseRule;

/** app_settings değerlerinden kapanış kuralı (bozuk/eksikse varsayılan; SQL public.close_mode / close_before ile aynı). */
export function closeRuleFrom(mode: unknown, beforeMin: unknown): CloseRule {
  const n = typeof beforeMin === "string" && /^\d{1,3}$/.test(beforeMin) ? Number(beforeMin) : beforeMin;
  return {
    mode: mode === "mac" ? "mac" : "hafta",
    beforeMin: Number.isInteger(n) && (CLOSE_BEFORE_OPTIONS as readonly number[]).includes(n as number) ? n as number : 60,
  };
}
const ruleOf = (r?: CloseRule | null): CloseRule => r ?? DEFAULT_CLOSE_RULE;
/** Ertelenen / iptal / yarıda kalan maç durumları (TheSportsDB strStatus). */
export const OFF_STATUSES = new Set(["PST", "CANC", "ABD", "Match Postponed", "Match Cancelled", "Match Abandoned"]);
/** Kapanış hesabına girmeyen durumlar (SQL week_close_at, js/lock.js POSTPONED_STATUSES ile aynı). */
export const POSTPONED_STATUSES = new Set(["PST", "CANC", "Match Postponed", "Match Cancelled"]);

const DAY_MS = 86_400_000;

/** Tentatif kickoff'tan kapanış: İstanbul günü − 2 gün, 19:00 İstanbul. */
export function tentativeCloseMs(kickoffMs: number): number {
  const day = Math.floor((kickoffMs + IST_OFFSET_MS) / DAY_MS);
  return (day - TENTATIVE_DAYS_BEFORE) * DAY_MS + TENTATIVE_CLOSE_HOUR * 3_600_000 - IST_OFFSET_MS;
}

/** Haftadaki maç sayısı (bütün maçları damgalı hafta kapanmış sayılır; js/lock.js MATCHES_PER_WEEK). */
export const MATCHES_PER_WEEK = 9;

/**
 * Haftanın kapanış anı (ms) ya da null — js/lock.js weekCloseAt ile aynı kural. Haftanın bütün maçları kilit damgalıysa
 * (locked_at) en erken damga da aday: kapanmış hafta, ilk maç sonradan ertelense de yeniden açılmaz (hatırlatma gitmez).
 * fixtures: yalnız bu haftanın (ya da hepsi; hafta süzülür) satırları.
 */
export function weekCloseMs(
  week: number, fixtures: FixtureRow[], deadline: string | null | undefined, rule?: CloseRule | null,
): number | null {
  const r = ruleOf(rule);
  if (r.mode === "mac") {
    let best: number | null = null;
    for (const c of matchClosesMs(week, fixtures, deadline, r).values()) if (c != null && (best == null || c < best)) best = c;
    return best;
  }
  let firm: number | null = null, tent: number | null = null, stampMin: number | null = null, stamps = 0;
  for (const f of fixtures) {
    if (f.week !== week) continue;
    const s = toMs(f.locked_at ?? null);
    if (s != null) { stamps++; if (stampMin == null || s < stampMin) stampMin = s; }
    if (f.status && POSTPONED_STATUSES.has(f.status)) continue;
    const t = toMs(f.kickoff);
    if (t == null) continue;
    if (f.kickoff_tentative) { if (tent == null || t < tent) tent = t; } else if (firm == null || t < firm) firm = t;
  }
  const d = toMs(deadline ?? null);
  const c: number[] = [];
  if (d != null) c.push(d);
  else {
    if (firm != null) c.push(firm - r.beforeMin * 60_000);
    if (tent != null) c.push(tentativeCloseMs(tent));
  }
  if (stamps >= MATCHES_PER_WEEK && stampMin != null) c.push(stampMin);
  return c.length ? Math.min(...c) : null;
}

/**
 * Haftanın maçlarının kapanışı (idx → ms|null). "hafta" kipinde hepsi haftanın kapanışı (son saatliyse kesin saatli maç en geç
 * kendi kickoff'unda); "mac" kipinde maç başına
 * (js/lock.js matchClosesMac, SQL private.match_close_mac ile aynı).
 */
export function matchClosesMs(
  week: number, fixtures: FixtureRow[], deadline: string | null | undefined, rule?: CloseRule | null,
): Map<number, number | null> {
  const r = ruleOf(rule);
  const rows = fixtures.filter((f) => f.week === week);
  const out = new Map<number, number | null>();
  const d = toMs(deadline ?? null);
  const timed = (f: FixtureRow) => toMs(f.kickoff) != null && !(f.status && POSTPONED_STATUSES.has(f.status));
  if (r.mode !== "mac") {
    const c = weekCloseMs(week, fixtures, deadline, r);
    for (const f of rows) out.set(f.idx, d != null && c != null && timed(f) && !f.kickoff_tentative ? Math.min(c, toMs(f.kickoff)!) : c);
    return out;
  }
  const own = new Map<number, number | null>();
  let latest: number | null = null;
  for (const f of rows) {
    if (!timed(f)) continue;
    const t = toMs(f.kickoff)!;
    const c = d != null ? (f.kickoff_tentative ? null : t) : f.kickoff_tentative ? tentativeCloseMs(t) : t - r.beforeMin * 60_000;
    own.set(f.idx, c);
    if (c != null && (latest == null || c > latest)) latest = c;
  }
  for (const f of rows) {
    const cands: number[] = [];
    const o = timed(f) ? own.get(f.idx) ?? null : d == null ? latest : null;
    if (o != null) cands.push(o);
    if (d != null) cands.push(d);
    const s = toMs(f.locked_at ?? null);
    if (s != null) cands.push(s);
    out.set(f.idx, cands.length ? Math.min(...cands) : null);
  }
  return out;
}

/** Maç kilitli mi (damga, sonuç ya da kapanışı geldi)? res: sonucu olan maçların anahtarları (mkey). */
function lockedAt(f: FixtureRow, close: number | null | undefined, res: Set<string>, now: number): boolean {
  return !!toMs(f.locked_at ?? null) || res.has(mkey(f.week, f.idx)) || (close != null && now >= close);
}

/** Yeniden açılan maçın bitişi (ms) ya da null (js/lock.js reopenUntil, SQL public.match_writable). */
function reopenEndMs(f: FixtureRow, res: Set<string>, now: number): number | null {
  const t = toMs(f.reopen_until ?? null);
  if (t == null || t <= now) return null;
  if (f.reopen_started) return t;
  if (res.has(mkey(f.week, f.idx))) return null;
  const ko = f.status && POSTPONED_STATUSES.has(f.status) ? null : toMs(f.kickoff);
  if (ko == null) return t;
  return ko <= now ? null : Math.min(ko, t);
}

/** Haftanın en erken kesin (ertelenmemiş) kickoff'u (ms) ya da null. */
export function firstFirmKickoff(week: number, fixtures: FixtureRow[]): number | null {
  let best: number | null = null;
  for (const f of fixtures) {
    if (f.week !== week || f.kickoff_tentative || (f.status && POSTPONED_STATUSES.has(f.status))) continue;
    const t = toMs(f.kickoff);
    if (t != null && (best == null || t < best)) best = t;
  }
  return best;
}

/** Sessiz saat başlangıcı (ms): verilen an sessiz saatteyse o gecenin 23:00'ı (İstanbul), değilse null. */
export function quietStartFor(at: number): number | null {
  if (!isQuietHour(at)) return null;
  const local = at + IST_OFFSET_MS;
  const day = Math.floor(local / DAY_MS);
  const h = new Date(local).getUTCHours();
  const startDay = h >= QUIET_FROM_H ? day : day - 1;
  return startDay * DAY_MS + QUIET_FROM_H * 3_600_000 - IST_OFFSET_MS;
}

/** Kademenin gönderilmeye başladığı an: kapanış − süre; "24" ve "2" sessiz saate denk gelirse sessiz saatten hemen önce. */
export function tierStartMs(closeMs: number, tier: ReminderTier): number {
  const nominal = closeMs - TIER_BEFORE_MS[tier];
  if (tier === "son") return nominal;
  const q = quietStartFor(nominal);
  return q == null ? nominal : q - QUIET_LEAD_MS;
}

/** Şu an hangi kademe (en acil başlamış olan) geçerli; hafta kapandıysa ya da 24 saatlik kademe başlamadıysa null. */
export function currentTier(closeMs: number, now: number): ReminderTier | null {
  if (now >= closeMs) return null;
  for (const t of ["son", "2", "24"] as const) if (now >= tierStartMs(closeMs, t)) return t;
  return null;
}

// ---------- Saat metinleri ----------
const TR_DAYS = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
const istDay = (t: number) => Math.floor((t + IST_OFFSET_MS) / DAY_MS);

/** "Cuma" — Europe/Istanbul. */
export function istanbulWeekday(at: string | Date | number): string {
  const t = typeof at === "number" ? at : toMs(at);
  return t == null ? "" : TR_DAYS[new Date(t + IST_OFFSET_MS).getUTCDay()];
}

/** Kapanış saati metni: aynı gün "19:00'da", ertesi gün "yarın 19:00'da", daha ileri "Cuma 19:00'da". */
export function closeWhen(closeMs: number, now: number): string {
  const d = istDay(closeMs) - istDay(now);
  const hm = istanbulHMAt(closeMs);
  if (d <= 0) return hm;
  if (d === 1) return `yarın ${hm}`;
  return `${istanbulWeekday(closeMs)} ${hm}`;
}

// ---------- Hatırlatma hedefleri ----------
export interface ReminderTarget {
  userId: string;
  playerId: number;
  week: number;
  tier: ReminderTier;
  missing: number;
  noJoker: boolean;
  closeAt: string; // ISO
  key: string;
  payload: Payload;
}

export interface ReminderInput {
  now: Date | string | number;
  players: PlayerRow[];
  weeks: WeekRow[];
  fixtures: FixtureRow[];
  results: ResultRow[];
  predictions: PredictionRow[];
  prefs: PrefRow[];
  /** Yalnız bu kullanıcılara (ör. aboneliği olanlar). Verilmezse bütün bağlı oyuncular. */
  userIds?: Iterable<string>;
  sentKeys?: Iterable<string>;
  /** Jokeri seçilmemiş haftayı hatırlatmak için (verilmezse joker sayılmaz). */
  jokers?: JokerRow[];
  rulesFromWeek?: number;
  /** Takım kısa kodları (uyumluluk için; metinde kullanılmıyor). */
  teams?: TeamRow[];
  /** 13. iş: kapanış ayarı (verilmezse varsayılan: "hafta", 60 dk). */
  closeRule?: CloseRule | null;
}

/** "GS–FB" (kısa kod yoksa takımın adı). */
export function matchLabel(f: Pick<FixtureRow, "home" | "away">, shortByName: Map<string, string>): string {
  const s = (n: string) => shortByName.get(n) || n;
  return `${s(f.home)}–${s(f.away)}`;
}

/**
 * Hatırlatma penceresindeki haftalar: kapanışı gelecekte ve bir kademesi başlamış olanlar.
 * @returns [{week, closeMs, tier}] kapanışa göre sıralı
 */
export function reminderWeeks(
  input: Pick<ReminderInput, "now" | "weeks" | "fixtures"> & { results?: ResultRow[]; closeRule?: CloseRule | null },
) {
  const now = typeof input.now === "number" ? input.now : toMs(input.now as string | Date)!;
  const deadlines = new Map(input.weeks.map((w) => [w.week, w.deadline]));
  const weeks = new Set<number>([...input.fixtures.map((f) => f.week), ...input.weeks.map((w) => w.week)]);
  const rule = ruleOf(input.closeRule);
  const res = new Set((input.results ?? []).map((r) => mkey(r.week, r.idx)));
  const split = rule.mode === "mac" ? weeks : lateWeeks(input.fixtures, deadlines, weeks);
  const out: { week: number; closeMs: number; tier: ReminderTier }[] = macSlots(input.fixtures, deadlines, split, rule, res, now)
    .map(({ week, closeMs, tier }) => ({ week, closeMs, tier }));
  for (const w of weeks) {
    if (split.has(w)) continue;
    const c = weekCloseMs(w, input.fixtures, deadlines.get(w), rule);
    if (c == null) continue;
    const tier = currentTier(c, now);
    if (tier) out.push({ week: w, closeMs: c, tier });
  }
  return out.sort((a, b) => a.closeMs - b.closeMs || a.week - b.week);
}

/** Son saati en az bir maçın kesin başlama saatinden sonra olan haftalar: "hafta" kipinde de maçlar ayrı ayrı kapanır. */
export function lateWeeks(
  fixtures: FixtureRow[], deadlines: Map<number, string | null | undefined>, weeks: Iterable<number>,
): Set<number> {
  const out = new Set<number>();
  for (const w of weeks) {
    const d = toMs(deadlines.get(w) ?? null);
    const first = d == null ? null : firstFirmKickoff(w, fixtures);
    if (d != null && first != null && first < d) out.add(w);
  }
  return out;
}

/** "mac" kipinde (ve geç son saatli haftada) hatırlatma yuvası: bir haftanın aynı anda kapanan açık maçları ve şu anki kademesi. */
export interface ReminderSlot {
  week: number; closeMs: number; tier: ReminderTier;
  /** Eksik sayılacak maçlar: "24"te haftanın bütün açık maçları, "2"/"son"da yalnız bu grubun maçları. */
  idxs: number[];
  /** Haftanın son açık grubu (jokerin son şansı). */
  last: boolean;
}

/** "mac" kipinde hatırlatma yuvaları (kapanışa göre sıralı). "24" yalnız haftanın ilk açık grubunda. */
export function macSlots(
  fixtures: FixtureRow[], deadlines: Map<number, string | null | undefined>, weeks: Iterable<number>, rule: CloseRule,
  res: Set<string>, now: number,
): ReminderSlot[] {
  const out: ReminderSlot[] = [];
  for (const w of weeks) {
    const closes = matchClosesMs(w, fixtures, deadlines.get(w), rule);
    const groups = new Map<number, number[]>();
    for (const f of fixtures) {
      if (f.week !== w || (f.status && OFF_STATUSES.has(f.status))) continue;
      const c = closes.get(f.idx) ?? null;
      if (c == null || lockedAt(f, c, res, now)) continue;
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c)!.push(f.idx);
    }
    const sorted = [...groups.entries()].sort((a, b) => a[0] - b[0]);
    const all = sorted.flatMap(([, idxs]) => idxs).sort((a, b) => a - b);
    sorted.forEach(([closeMs, idxs], k) => {
      const tier = currentTier(closeMs, now);
      if (!tier || (tier === "24" && k > 0)) return;
      out.push({ week: w, closeMs, tier, idxs: tier === "24" ? all : idxs.sort((a, b) => a - b), last: k === sorted.length - 1 });
    });
  }
  return out.sort((a, b) => a.closeMs - b.closeMs || a.week - b.week);
}

/** "mac" kipinde yuva anahtarı: "24" haftada bir (hatirlat:<user>:<hafta>:24); "2"/"son" kapanış dakikasıyla. */
export function slotKey(userId: string, week: number, tier: ReminderTier, closeMs: number): string {
  return tier === "24" ? reminderKey(userId, week, tier) : `${reminderKey(userId, week, tier)}:${Math.floor(closeMs / 60_000)}`;
}

/**
 * "mac" kipinde hatırlatma metni: "GS–FB 19:30'da kapanıyor" · "2 maç 19:30'da kapanıyor · jokerini seçmedin" ·
 * "İlk maç yarın 19:30'da kapanıyor · 9 maç eksik" ("24") · "Son maç 19:30'da kapanıyor · jokerini seçmedin" (yalnız joker).
 */
export function macReminderText(
  when: string, tier: ReminderTier, missing: number, noJoker: boolean, label: string | null = null,
): string {
  const joker = noJoker ? " · jokerini seçmedin" : "";
  if (tier === "24") return `İlk maç ${when} kapanıyor · ${missing} maç eksik${joker}`;
  if (missing === 0) return `Son maç ${when} kapanıyor · jokerini seçmedin`;
  if (missing === 1 && label) return `${label} ${when} kapanıyor${joker}`;
  return `${missing} maç ${when} kapanıyor${joker}`;
}

/** Uyumluluk: hatırlatma penceresindeki haftaların açık (sonuçsuz, ertelenmemiş) maçları. */
export function upcomingOpenMatches(input: Pick<ReminderInput, "now" | "weeks" | "fixtures" | "results">) {
  const res = new Set(input.results.map((r) => mkey(r.week, r.idx)));
  const out: { f: FixtureRow; lockAt: number }[] = [];
  for (const w of reminderWeeks(input)) {
    for (const f of input.fixtures) {
      if (f.week !== w.week || res.has(mkey(f.week, f.idx)) || (f.status && OFF_STATUSES.has(f.status))) continue;
      out.push({ f, lockAt: w.closeMs });
    }
  }
  return out;
}

/**
 * Hatırlatma metni: "Tahminler 19:00'da kapanıyor · 3 maç eksik · jokerini seçmedin".
 * when: closeWhen() çıktısı ("19:00'da", "yarın 19:00'da"). missing 0 ise yalnız joker notu.
 */
export function reminderText(when: string, missing: number, noJoker = false): string {
  const parts = [`Tahminler ${when} kapanıyor`];
  if (missing > 0) parts.push(`${missing} maç eksik`);
  if (noJoker) parts.push("jokerini seçmedin");
  return parts.join(" · ");
}

// ---------- 14. iş: admin yeniden açtı ----------
/** Haftanın yeniden açılmış maçları: {week, until: en geç reopen_until (geçmiş olanlar dahil), fixtures: şu an açık olanlar (reopen_until = gerçek bitiş)}. */
export function reopenedWeeks(input: Pick<ReminderInput, "now" | "weeks" | "fixtures" | "results" | "closeRule">) {
  const now = typeof input.now === "number" ? input.now : toMs(input.now as string | Date)!;
  const rule = ruleOf(input.closeRule);
  const res = new Set(input.results.map((r) => mkey(r.week, r.idx)));
  const deadlines = new Map(input.weeks.map((w) => [w.week, w.deadline]));
  const out: { week: number; until: number; fixtures: FixtureRow[] }[] = [];
  for (const w of new Set(input.fixtures.filter((f) => (toMs(f.reopen_until ?? null) ?? 0) > now).map((f) => f.week))) {
    const rows = input.fixtures.filter((f) => f.week === w && toMs(f.reopen_until ?? null) != null);
    const closes = matchClosesMs(w, input.fixtures, deadlines.get(w), rule);
    // kilitli olmayan maç zaten olağan kademelerde; açık sayılan: kilitli ama süresi gelmemiş
    const open = rows.flatMap((f) => {
      const end = reopenEndMs(f, res, now);
      return end != null && lockedAt(f, closes.get(f.idx), res, now) ? [{ ...f, reopen_until: isoKey(end) }] : [];
    });
    if (open.length) out.push({ week: w, until: Math.max(...rows.map((f) => toMs(f.reopen_until!)!)), fixtures: open });
  }
  return out.sort((a, b) => a.week - b.week);
}

export const reopenKey = (userId: string, week: number, untilMs: number) => `hatirlat:${userId}:${week}:acik:${istDay(untilMs)}`;

export interface ReopenTarget { userId: string; playerId: number; week: number; missing: number; until: string; key: string; payload: Payload }

/** Yeniden açılan maçta tahmini eksik (ya da yarım) olanlar; sessiz saatte boş. */
export function reopenTargets(input: ReminderInput): ReopenTarget[] {
  const now = typeof input.now === "number" ? input.now : toMs(input.now as string | Date)!;
  if (isQuietHour(now)) return [];
  const allow = input.userIds ? new Set(input.userIds) : null;
  const sent = new Set(input.sentKeys ?? []);
  const done = new Set(input.predictions.filter((p) => complete(p)).map((p) => `${p.player_id}:${mkey(p.week, p.idx)}`));
  const out: ReopenTarget[] = [];
  for (const w of reopenedWeeks(input)) {
    for (const pl of [...input.players].sort((a, b) => a.id - b.id)) {
      if (!pl.user_id || (allow && !allow.has(pl.user_id)) || !prefsFor(input.prefs, pl.user_id).reminders) continue;
      const key = reopenKey(pl.user_id, w.week, w.until);
      const miss = w.fixtures.filter((f) => !done.has(`${pl.id}:${mkey(f.week, f.idx)}`));
      if (!miss.length || sent.has(key)) continue;
      const until = Math.min(...miss.map((f) => toMs(f.reopen_until!)!));
      const d = istDay(until) - istDay(now);
      const day = d <= 0 ? "" : d === 1 ? "yarın " : `${istanbulWeekday(until)} `;
      out.push({
        userId: pl.user_id, playerId: pl.id, week: w.week, missing: miss.length, until: isoKey(until), key,
        payload: {
          title: `${w.week}. hafta`, body: `Tahminler yeniden açıldı · ${day}${istanbulHMTo(until)} kadar`,
          url: `./?hafta=${w.week}`, tag: `hatirlat-${w.week}`,
        },
      });
    }
  }
  return out;
}

export function reminderTargets(input: ReminderInput): ReminderTarget[] {
  const now = typeof input.now === "number" ? input.now : toMs(input.now as string | Date)!;
  const rule = ruleOf(input.closeRule);
  const deadlines = new Map(input.weeks.map((w) => [w.week, w.deadline]));
  const all = new Set<number>([...input.fixtures.map((f) => f.week), ...input.weeks.map((w) => w.week)]);
  if (rule.mode === "mac") return macReminderTargets(input, rule, now, all);
  const late = lateWeeks(input.fixtures, deadlines, all);
  const out: ReminderTarget[] = late.size ? macReminderTargets(input, rule, now, late) : [];
  const weeks = reminderWeeks({ ...input, closeRule: rule }).filter((w) => !late.has(w.week));
  if (weeks.length === 0) return out;
  const allow = input.userIds ? new Set(input.userIds) : null;
  const sent = new Set(input.sentKeys ?? []);
  const done = new Set(input.predictions.filter((p) => complete(p)).map((p) => `${p.player_id}:${mkey(p.week, p.idx)}`));
  const any = new Set(input.predictions.map((p) => `${p.player_id}:${p.week}`));
  const res = new Set(input.results.map((r) => mkey(r.week, r.idx)));
  const rfw = normRules(input.rulesFromWeek);
  // derbideki eski joker geçersiz (arayüz de "Joker seçmedin" der): seçilmiş sayılmaz
  const fx = new Map(input.fixtures.map((f) => [mkey(f.week, f.idx), f]));
  const onDerby = (j: JokerRow) => { const f = fx.get(mkey(j.week, j.idx)); return !!f && isDerby(f.home, f.away); };
  const jokerWeeks = input.jokers
    ? new Set(input.jokers.filter((j) => !onDerby(j)).map((j) => `${j.player_id}:${j.week}`))
    : null;
  const players = [...input.players].sort((a, b) => a.id - b.id);
  for (const w of weeks) {
    // kilitli maç eksik sayılmaz: sonuçlu ya da tek başına damgalı (admin kapattı)
    const closes = matchClosesMs(w.week, input.fixtures, deadlines.get(w.week), rule);
    const open = input.fixtures.filter((f) =>
      f.week === w.week && !(f.status && OFF_STATUSES.has(f.status)) && !lockedAt(f, closes.get(f.idx), res, now)
    );
    // joker yalnız derbi olmayan maça (10. tur): yalnız derbi açık kaldıysa "jokerini seçmedin" denmez
    const jokerOpen = open.some((f) => !isDerby(f.home, f.away));
    for (const pl of players) {
      if (!pl.user_id) continue;
      if (allow && !allow.has(pl.user_id)) continue;
      if (!prefsFor(input.prefs, pl.user_id).reminders) continue;
      const key = reminderKey(pl.user_id, w.week, w.tier);
      if (sent.has(key)) continue;
      const missing = open.filter((f) => !done.has(`${pl.id}:${mkey(f.week, f.idx)}`)).length;
      const noJoker = !!jokerWeeks && w.week >= rfw && jokerOpen && !jokerWeeks.has(`${pl.id}:${w.week}`);
      if (w.tier === "24" ? any.has(`${pl.id}:${w.week}`) || missing === 0 : missing === 0 && !noJoker) continue;
      const body = reminderText(closeWhen(w.closeMs, now), missing, noJoker);
      out.push({
        userId: pl.user_id, playerId: pl.id, week: w.week, tier: w.tier, missing, noJoker,
        closeAt: isoKey(w.closeMs), key,
        payload: {
          title: w.tier === "son" ? "Son çağrı" : "Tahmin hatırlatma",
          body: w.tier === "son" ? `Son çağrı · ${body.charAt(0).toLowerCase()}${body.slice(1)}` : body,
          url: `./?hafta=${w.week}`, tag: `hatirlat-${w.week}`,
        },
      });
    }
  }
  return out;
}

/** Maçları ayrı kapanan haftaların ("mac" kipi ya da geç son saat) hatırlatma hedefleri (yuva başına; bkz. dosya başı). */
function macReminderTargets(input: ReminderInput, rule: CloseRule, now: number, weekNums: Set<number>): ReminderTarget[] {
  const res = new Set(input.results.map((r) => mkey(r.week, r.idx)));
  const deadlines = new Map(input.weeks.map((w) => [w.week, w.deadline]));
  const slots = macSlots(input.fixtures, deadlines, weekNums, rule, res, now);
  if (slots.length === 0) return [];
  const allow = input.userIds ? new Set(input.userIds) : null;
  const sent = new Set(input.sentKeys ?? []);
  const done = new Set(input.predictions.filter((p) => complete(p)).map((p) => `${p.player_id}:${mkey(p.week, p.idx)}`));
  const any = new Set(input.predictions.map((p) => `${p.player_id}:${p.week}`));
  const rfw = normRules(input.rulesFromWeek);
  const fx = new Map(input.fixtures.map((f) => [mkey(f.week, f.idx), f]));
  const onDerby = (j: JokerRow) => { const f = fx.get(mkey(j.week, j.idx)); return !!f && isDerby(f.home, f.away); };
  const jokerWeeks = input.jokers
    ? new Set(input.jokers.filter((j) => !onDerby(j)).map((j) => `${j.player_id}:${j.week}`))
    : null;
  const short = new Map((input.teams ?? []).map((t) => [t.name, t.short]));
  const players = [...input.players].sort((a, b) => a.id - b.id);
  const out: ReminderTarget[] = [];
  // haftanın hâlâ açık maçları (joker ancak bunlardan derbi olmayana konabilir)
  const openOf = new Map<number, FixtureRow[]>();
  const openFor = (w: number) => {
    if (!openOf.has(w)) {
      const closes = matchClosesMs(w, input.fixtures, deadlines.get(w), rule);
      openOf.set(w, input.fixtures.filter((f) =>
        f.week === w && !(f.status && OFF_STATUSES.has(f.status)) && !lockedAt(f, closes.get(f.idx) ?? null, res, now)
      ));
    }
    return openOf.get(w)!;
  };
  for (const sl of slots) {
    const jokerOpen = openFor(sl.week).some((f) => !isDerby(f.home, f.away));
    for (const pl of players) {
      if (!pl.user_id) continue;
      if (allow && !allow.has(pl.user_id)) continue;
      if (!prefsFor(input.prefs, pl.user_id).reminders) continue;
      const key = slotKey(pl.user_id, sl.week, sl.tier, sl.closeMs);
      if (sent.has(key)) continue;
      const miss = sl.idxs.filter((i) => !done.has(`${pl.id}:${mkey(sl.week, i)}`));
      const noJoker = !!jokerWeeks && sl.week >= rfw && jokerOpen && !jokerWeeks.has(`${pl.id}:${sl.week}`);
      if (sl.tier === "24" ? any.has(`${pl.id}:${sl.week}`) || miss.length === 0 : miss.length === 0 && !(noJoker && sl.last)) continue;
      const f1 = miss.length === 1 ? fx.get(mkey(sl.week, miss[0])) : null;
      const body = macReminderText(closeWhen(sl.closeMs, now), sl.tier, miss.length, noJoker, f1 ? matchLabel(f1, short) : null);
      out.push({
        userId: pl.user_id, playerId: pl.id, week: sl.week, tier: sl.tier, missing: miss.length, noJoker,
        closeAt: isoKey(sl.closeMs), key,
        payload: {
          title: sl.tier === "son" ? "Son çağrı" : "Tahmin hatırlatma",
          // takım kodu / sayı büyük harfle kalır; yalnız "Son maç" küçülür
          body: sl.tier === "son" ? `Son çağrı · ${body.startsWith("Son ") ? `s${body.slice(1)}` : body}` : body,
          url: `./?hafta=${sl.week}`, tag: `hatirlat-${sl.week}`,
        },
      });
    }
  }
  return out;
}

// ---------- Program bildirimi (7. tur) ----------
export interface ProgramTarget { week: number; key: string; payload: Payload; closeAt: string }

/**
 * "17. hafta programı belli · ilk maç Cuma 20:00 · tahminler 19:00'da kapanıyor"; "mac" kipinde son parça
 * "her maç 30 dk önce kapanıyor" (0 dk: "her maç başlayınca kapanıyor").
 */
export function programText(week: number, firstKickoffMs: number, closeMs: number, rule?: CloseRule | null): string {
  const first = `${istanbulWeekday(firstKickoffMs)} ${istanbulHM(firstKickoffMs)}`;
  const r = ruleOf(rule);
  if (r.mode === "mac") {
    const b = r.beforeMin === 0 ? "" : r.beforeMin % 60 === 0 ? `${r.beforeMin / 60} saat` : `${r.beforeMin} dk`;
    return `${week}. hafta programı belli · ilk maç ${first} · ${b ? `her maç ${b} önce kapanıyor` : "her maç başlayınca kapanıyor"}`;
  }
  const sameDay = istDay(firstKickoffMs) === istDay(closeMs);
  const close = sameDay ? istanbulHMAt(closeMs) : `${istanbulWeekday(closeMs)} ${istanbulHMAt(closeMs)}`;
  return `${week}. hafta programı belli · ilk maç ${first} · tahminler ${close} kapanıyor`;
}

/**
 * Programı kesinleşen haftalar: weeks.program_at son PROGRAM_RECENT_HOURS içinde, hafta henüz kapanmamış, kesin bir ilk maç var,
 * program:<hafta> gönderilmemiş. Tek yük (herkese aynı metin); alıcıları index.ts "hatırlatma" tercihine göre seçer.
 */
export function programTargets(input: {
  now: Date | string | number; weeks: WeekRow[]; fixtures: FixtureRow[]; sentKeys?: Iterable<string>; recentHours?: number;
  closeRule?: CloseRule | null;
}): ProgramTarget[] {
  const now = typeof input.now === "number" ? input.now : toMs(input.now as string | Date)!;
  const since = now - (input.recentHours ?? PROGRAM_RECENT_HOURS) * 3_600_000;
  const sent = new Set(input.sentKeys ?? []);
  const out: ProgramTarget[] = [];
  for (const w of [...input.weeks].sort((a, b) => a.week - b.week)) {
    const at = toMs(w.program_at ?? null);
    if (at == null || at < since || at > now || sent.has(programKey(w.week))) continue;
    const first = firstFirmKickoff(w.week, input.fixtures);
    const close = weekCloseMs(w.week, input.fixtures, w.deadline, input.closeRule);
    if (first == null || close == null || close <= now) continue;
    out.push({
      week: w.week, key: programKey(w.week), closeAt: isoKey(close),
      payload: {
        title: "Maç programı", body: programText(w.week, first, close, input.closeRule), url: `./?hafta=${w.week}`,
        tag: `program-${w.week}`,
      },
    });
  }
  return out;
}

// ---------- Sezon tahmini hatırlatması ----------
export const SEASON_QUESTIONS = ["champion", "top4", "relegated"];
export const seasonKey = (kind: "acilis" | "48s", season: string, userId: string) => `sezon-${kind}:${season}:${userId}`;

/** Oyuncu üç soruyu da doğru sayıda takımla girmiş mi (şampiyon 1, ilk 4: 4, düşenler: relegationCount)? */
export function seasonPicksComplete(picks: SeasonPickRow[], playerId: number, relegationCount = 3): boolean {
  const need: Record<string, number> = { champion: 1, top4: 4, relegated: relegationCount };
  return SEASON_QUESTIONS.every((q) =>
    picks.some((p) => p.player_id === playerId && p.question === q && Array.isArray(p.teams) && p.teams.length === need[q])
  );
}

export interface SeasonTarget { userId: string; playerId: number; kind: "acilis" | "48s"; key: string; payload: Payload }

/**
 * Sezon tahmini hatırlatma hedefleri. Kilitten önce: kilide 48 saatten çok varsa "acilis", azsa "48s" (her biri kullanıcı
 * başına bir kez). Yalnız oyunculara bağlı hesaplar, "Hatırlatma" tercihi açık, üç soruyu tam girmemiş olanlar.
 * picks: güncel sezonun satırları (season verilmişse başka sezon atlanır).
 */
export function seasonReminderTargets(input: {
  now: Date | string | number;
  players: PlayerRow[];
  picks: SeasonPickRow[];
  lockAt: string | null | undefined;
  prefs: PrefRow[];
  season: string;
  relegationCount?: number;
  userIds?: Iterable<string>;
  sentKeys?: Iterable<string>;
}): SeasonTarget[] {
  const now = typeof input.now === "number" ? input.now : toMs(input.now as string | Date)!;
  const lock = toMs(input.lockAt ?? null);
  if (lock == null || now >= lock) return [];
  const kind: "acilis" | "48s" = lock - now <= SEASON_REMIND_BEFORE_H * 3_600_000 ? "48s" : "acilis";
  const allow = input.userIds ? new Set(input.userIds) : null;
  const sent = new Set(input.sentKeys ?? []);
  const picks = input.picks.filter((p) => p.season == null || p.season === input.season);
  const rel = Number.isInteger(input.relegationCount) && input.relegationCount! >= 1 && input.relegationCount! <= 6
    ? input.relegationCount! : 3;
  const when = istanbulDayHM(lock);
  const body = kind === "acilis"
    ? `Şampiyon, ilk 4 ve düşenler · ${when} kilitleniyor`
    : `Sezon tahminin eksik · ${when} kilitleniyor`;
  const out: SeasonTarget[] = [];
  for (const pl of [...input.players].sort((a, b) => a.id - b.id)) {
    if (!pl.user_id) continue;
    if (allow && !allow.has(pl.user_id)) continue;
    if (!prefsFor(input.prefs, pl.user_id).reminders) continue;
    if (seasonPicksComplete(picks, pl.id, rel)) continue;
    const key = seasonKey(kind, input.season, pl.user_id);
    if (sent.has(key)) continue;
    out.push({
      userId: pl.user_id, playerId: pl.id, kind, key,
      payload: { title: "Sezon tahmini", body, url: "./?sekme=puan", tag: "sezon" },
    });
  }
  return out;
}

/** Sezon hatırlatmasının yaşam süresi (sn): kilide kadar, en az 60 sn, en çok 24 saat. */
export function seasonTtl(now: number, lockAt: string | null | undefined): number {
  const lock = toMs(lockAt ?? null) ?? now;
  return Math.min(86400, Math.max(60, Math.floor((lock - now) / 1000)));
}

// ---------- Hafta sonucu ----------
/**
 * Bildirilecek tamamlanmış haftalar (artan): fikstürdeki her maçın iki skoru da girilmiş, en yeni sonuç son
 * `recentHours` içinde ve 'legacy' değil, `sonuc:<hafta>` daha önce gönderilmemiş.
 */
export function weeksToAnnounce(input: {
  now: Date | string | number;
  fixtures: FixtureRow[];
  results: ResultRow[];
  sentKeys?: Iterable<string>;
  recentHours?: number;
}): number[] {
  const now = typeof input.now === "number" ? input.now : toMs(input.now as string | Date)!;
  const since = now - (input.recentHours ?? RESULT_RECENT_HOURS) * 3_600_000;
  const sent = new Set(input.sentKeys ?? []);
  const resByKey = new Map(input.results.map((r) => [mkey(r.week, r.idx), r]));
  const byWeek = new Map<number, FixtureRow[]>();
  for (const f of input.fixtures) {
    if (!byWeek.has(f.week)) byWeek.set(f.week, []);
    byWeek.get(f.week)!.push(f);
  }
  const out: number[] = [];
  for (const [week, fx] of byWeek) {
    if (fx.length === 0 || sent.has(resultKey(week))) continue;
    let ok = true;
    let latest = -Infinity;
    let latestLegacy = false;
    for (const f of fx) {
      const r = resByKey.get(mkey(f.week, f.idx));
      if (!r || !complete(r)) { ok = false; break; }
      const u = toMs(r.updated_at ?? null) ?? -Infinity;
      if (u > latest || (u === latest && r.source === "legacy")) { latest = u; latestLegacy = r.source === "legacy"; }
    }
    if (ok && !latestLegacy && latest >= since) out.push(week);
  }
  return out.sort((a, b) => a - b);
}

// ---------- Puan (js/scoring.js pointsFor ile aynı kural) ----------
export const RULES_OFF = 99;
export const DERBY_TEAMS = ["Galatasaray", "Fenerbahçe", "Beşiktaş", "Trabzonspor"];
const DERBY_SET = new Set(DERBY_TEAMS);

export function isDerby(home: string | null | undefined, away: string | null | undefined): boolean {
  return !!home && !!away && home !== away && DERBY_SET.has(home) && DERBY_SET.has(away);
}

/** Geçersiz ya da yoksa kurallar kapalı (99). */
function normRules(v: unknown): number {
  return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= RULES_OFF ? (v as number) : RULES_OFF;
}

/** Taban puan: 3 tam skor, 1 taraf, 0; tahmin ya da sonuç eksikse 0. */
export const basePoints = (p: PredictionRow | undefined, r: ResultRow | undefined): number => {
  if (!complete(r) || !complete(p)) return 0;
  if (p!.home === r!.home && p!.away === r!.away) return 3;
  const side = (h: number, a: number) => Math.sign(h - a);
  return side(p!.home!, p!.away!) === side(r!.home!, r!.away!) ? 1 : 0;
};

export interface GameOptions {
  fixtures?: FixtureRow[];
  jokers?: JokerRow[];
  rulesFromWeek?: number;
}

export interface WeekSummary {
  week: number;
  points: Map<number, number>; // player_id → puan (çarpanlı)
  top: number;
  winners: string[]; // en yüksek puanlılar (top > 0 ise), ada göre
  missed?: Map<number, number>; // player_id → tahminsiz (ya da yarım) kalan sonuçlu maç sayısı (0 puan)
}

/**
 * Haftanın puanları ve birincileri; eski kuralla aynı: top > 0 ise eşit olanların hepsi.
 * opts verilirse ve week >= rulesFromWeek ise derbi ×2, joker ×2; derbide joker çarpanı yok (en çok ×2).
 */
export function weekSummary(
  week: number, players: PlayerRow[], predictions: PredictionRow[], results: ResultRow[], opts: GameOptions = {},
): WeekSummary {
  const res = new Map(results.filter((r) => r.week === week).map((r) => [r.idx, r]));
  const preds = new Map(predictions.filter((p) => p.week === week).map((p) => [`${p.player_id}:${p.idx}`, p]));
  const active = week >= normRules(opts.rulesFromWeek);
  const derby = new Set<number>();
  const joker = new Map<number, number>();
  if (active) {
    for (const f of opts.fixtures ?? []) if (f.week === week && isDerby(f.home, f.away)) derby.add(f.idx);
    for (const j of opts.jokers ?? []) if (j.week === week) joker.set(j.player_id, j.idx);
  }
  const points = new Map<number, number>();
  const missed = new Map<number, number>();
  for (const pl of players) {
    let sum = 0, miss = 0;
    for (const [idx, r] of res) {
      const mult = derby.has(idx) ? 2 : joker.get(pl.id) === idx ? 2 : 1;
      const p = preds.get(`${pl.id}:${idx}`);
      sum += basePoints(p, r) * mult;
      if (complete(r) && !complete(p)) miss++;
    }
    points.set(pl.id, sum);
    missed.set(pl.id, miss);
  }
  const top = Math.max(0, ...points.values());
  const winners = top > 0
    ? players.filter((pl) => points.get(pl.id) === top).map((pl) => pl.name).sort((a, b) => a.localeCompare(b, "tr"))
    : [];
  return { week, points, top, winners, missed };
}

/**
 * "15. hafta bitti · birinci Furkan (14) · sen 9 puan · 2 maç tahminsiz kaldı". Oyuncu olmayan (admin) için "sen" kısmı yok;
 * tahminsiz kısmı yalnız o oyuncunun tahminsiz (ya da yarım) maçı varsa.
 */
export function resultText(s: WeekSummary, myPlayerId: number | null): string {
  const parts = [`${s.week}. hafta bitti`];
  parts.push(s.winners.length ? `birinci ${s.winners.join(", ")} (${s.top})` : "kimse puan alamadı");
  if (myPlayerId != null && s.points.has(myPlayerId)) {
    parts.push(`sen ${s.points.get(myPlayerId)} puan`);
    const miss = s.missed?.get(myPlayerId) ?? 0;
    if (miss > 0) parts.push(`${miss} maç tahminsiz kaldı`);
  }
  return parts.join(" · ");
}

export function resultPayload(s: WeekSummary, myPlayerId: number | null): Payload {
  return { title: "Hafta sonucu", body: resultText(s, myPlayerId), url: `./?hafta=${s.week}&sekme=puan`, tag: `sonuc-${s.week}` };
}

export function testPayload(): Payload {
  return { title: "Süper Lig Tahmin", body: "Deneme bildirimi · bildirimler çalışıyor", url: "./", tag: "deneme" };
}

/** Hatırlatmanın yaşam süresi (sn): haftanın kapanışına kadar, en az 60 sn, en çok 24 saat. */
export function reminderTtl(now: number, closeAtIso: string): number {
  const lock = toMs(closeAtIso) ?? now;
  return Math.min(86400, Math.max(60, Math.floor((lock - now) / 1000)));
}

// ---------- base64url (VAPID açık anahtarı için yardımcı) ----------
export function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
