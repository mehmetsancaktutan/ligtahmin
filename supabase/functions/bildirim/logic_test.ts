// deno test supabase/functions/bildirim/logic_test.ts — ağ indirmesi yok (std assert yerine küçük yardımcılar).
import {
  istanbulHMTo,
  reopenedWeeks,
  reopenKey,
  reopenTargets,
  base64url,
  basePoints,
  bearerToken,
  buildPayload,
  closeRuleFrom,
  type CloseRule,
  macReminderText,
  macSlots,
  slotKey,
  matchClosesMs,
  byteLength,
  type FixtureRow,
  istanbulDayHM,
  istanbulHM,
  istanbulHMAt,
  isQuietHour,
  matchLabel,
  seasonKey,
  seasonPicksComplete,
  seasonReminderTargets,
  type SeasonPickRow,
  seasonTtl,
  isDerby,
  isPushEndpoint,
  type JokerRow,
  memberIds,
  parseJob,
  payloadFits,
  type PlayerRow,
  type PredictionRow,
  prefsFor,
  closeWhen,
  currentTier,
  programKey,
  programTargets,
  programText,
  reminderKey,
  reminderTargets,
  reminderText,
  reminderTtl,
  reminderWeeks,
  tentativeCloseMs,
  tierStartMs,
  weekCloseMs,
  resultKey,
  resultPayload,
  resultText,
  type ResultRow,
  safeEqual,
  serviceKey,
  testKey,
  weeksToAnnounce,
  weekSummary,
} from "./logic.ts";

function eq(actual: unknown, expected: unknown, msg = "") {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}\n  beklenen: ${e}\n  gelen:    ${a}`);
}
function ok(cond: unknown, msg = "") {
  if (!cond) throw new Error(msg || "koşul sağlanmadı");
}
function throws(fn: () => unknown, msg = "") {
  try { fn(); } catch { return; }
  throw new Error(msg || "hata bekleniyordu");
}

const PLAYERS: PlayerRow[] = [
  { id: 1, name: "Batuhan", user_id: "u1" },
  { id: 2, name: "Bora", user_id: "u2" },
  { id: 3, name: "Furkan", user_id: "u3" },
  { id: 4, name: "Ahmet", user_id: null }, // henüz bağlanmamış
  { id: 5, name: "Rıdvan", user_id: "u5" },
  { id: 6, name: "Emre", user_id: "u6" },
  { id: 7, name: "Samet", user_id: "u7" },
];

// 2026-12-12 15:00 UTC = 18:00 İstanbul
const NOW = "2026-12-12T15:00:00Z";
const NOW3 = "2026-12-12T14:00:00Z";   // kapanıştan (19:00 İstanbul) 2 saat önce: 3 saatlik kademe
const fx = (week: number, idx: number, kickoff: string | null): FixtureRow =>
  ({ week, idx, home: `H${week}-${idx}`, away: `A${week}-${idx}`, kickoff });

Deno.test("saat: İstanbul UTC+3, Türkçe ek", () => {
  eq(istanbulHM("2026-12-12T16:00:00Z"), "19:00");
  eq(istanbulHM("2026-12-12T21:30:00Z"), "00:30");
  eq(istanbulHM(new Date("2026-06-01T09:05:00Z")), "12:05"); // yaz saati yok
  eq(istanbulHM("bozuk"), "");
  eq(istanbulHMAt("2026-12-12T16:00:00Z"), "19:00'da"); // on dokuz-da
  eq(istanbulHMAt("2026-12-12T17:00:00Z"), "20:00'de"); // yirmi-de
  eq(istanbulHMAt("2026-12-12T16:45:00Z"), "19:45'te"); // beş-te
  eq(istanbulHMAt("2026-12-12T17:30:00Z"), "20:30'da"); // otuz-da
  eq(istanbulHMAt("2026-12-12T13:40:00Z"), "16:40'ta"); // kırk-ta
  eq(istanbulHMAt("2026-12-12T12:00:00Z"), "15:00'te"); // on beş-te
  eq(istanbulHMAt("2026-12-12T18:00:00Z"), "21:00'de"); // yirmi bir-de
  eq(istanbulHMAt("2026-12-12T21:00:00Z"), "00:00'da"); // sıfır-da
  eq(istanbulHMAt("2026-12-12T10:00:00Z"), "13:00'te"); // on üç-te
});

Deno.test("tekrar anahtarları: hatirlat:<user>:<hafta>:<24|3|son>, sonuc:<hafta>, program:<hafta>", () => {
  eq(resultKey(15), "sonuc:15");
  eq(programKey(17), "program:17");
  eq(reminderKey("u1", 15, "24"), "hatirlat:u1:15:24");
  eq(reminderKey("u1", 15, "3"), "hatirlat:u1:15:3");
  eq(reminderKey("u1", 15, "son"), "hatirlat:u1:15:son");
});

Deno.test("yetki başlığı ve iş adı", () => {
  eq(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  eq(bearerToken("bearer   xyz "), "xyz");
  eq(bearerToken("Basic abc"), null);
  eq(bearerToken("Bearer"), null);
  eq(bearerToken("Bearer a b"), null);
  eq(bearerToken(null), null);
  eq(bearerToken(""), null);
  eq(parseJob({ job: "cron" }), "cron");
  eq(parseJob({ job: "test" }), "test");
  eq(parseJob({ job: "sil" }), null);
  eq(parseJob(null), null);
  eq(parseJob("cron"), null);
});

Deno.test("cron belirteci sabit süreli karşılaştırma", () => {
  ok(safeEqual("abc123", "abc123"));
  ok(!safeEqual("abc123", "abc124"));
  ok(!safeEqual("abc", "abc123"));
  ok(!safeEqual("", ""), "boş belirteç asla geçmez");
  ok(!safeEqual(null, null));
  ok(!safeEqual("x", undefined));
});

Deno.test("service role anahtarı seçimi", () => {
  const env = (m: Record<string, string>) => (k: string) => m[k];
  eq(serviceKey(env({ SUPABASE_SECRET_KEYS: '{"default":"sb_x","diger":"y"}', SUPABASE_SERVICE_ROLE_KEY: "eski" })), "sb_x");
  eq(serviceKey(env({ SUPABASE_SECRET_KEYS: "{bozuk", SUPABASE_SERVICE_ROLE_KEY: "eski" })), "eski");
  eq(serviceKey(env({ SUPABASE_SECRET_KEYS: '{"baska":"y"}', SUPABASE_SERVICE_ROLE_KEY: "eski" })), "eski");
  eq(serviceKey(env({ SUPABASE_SERVICE_ROLE_KEY: "eski" })), "eski");
  eq(serviceKey(env({})), null);
});

Deno.test("tercihler: satır yoksa ikisi de açık", () => {
  const prefs = [{ user_id: "u1", reminders: false, results: true }, { user_id: "u2", reminders: null, results: false }];
  eq(prefsFor(prefs, "u1"), { reminders: false, results: true });
  eq(prefsFor(prefs, "u2"), { reminders: true, results: false });
  eq(prefsFor(prefs, "u9"), { reminders: true, results: true });
});

Deno.test("yük: JSON alanları, 4 KB altı, uzun gövde kısaltılır", () => {
  const j = buildPayload({ title: "Hafta sonucu", body: "15. hafta bitti", url: "./", tag: "sonuc-15" });
  eq(JSON.parse(j), { title: "Hafta sonucu", body: "15. hafta bitti", url: "./", tag: "sonuc-15" });
  ok(payloadFits(j));
  const long = buildPayload({ title: "T", body: "ş".repeat(5000), url: "./", tag: "x" });
  ok(byteLength(long) <= 3800, "kısaltılmış yük sınırın altında");
  ok(JSON.parse(long).body.endsWith("…"));
  ok(!payloadFits("x".repeat(3801)));
  throws(() => buildPayload({ title: "x".repeat(5000), body: "", url: "./", tag: "x" }), "başlık sığmıyorsa hata");
});

// ---------- 6. tur: haftalık kapanış ve üç kademeli hatırlatma ----------
const wk = (week: number, ...kicks: (string | null)[]): FixtureRow[] => kicks.map((k, i) => fx(week, i, k));

Deno.test("haftanın kapanışı: ilk kesin maçtan 1 saat önce; ertelenen sayılmaz; tentatif; son saat (js/lock.js ile aynı)", () => {
  const f = wk(15, "2026-12-12T16:00:00Z", "2026-12-13T13:00:00Z", null);
  eq(weekCloseMs(15, f, null), Date.parse("2026-12-12T15:00:00Z"));
  eq(weekCloseMs(16, f, null), null, "başka hafta");
  eq(weekCloseMs(15, f, "2026-12-11T20:00:00Z"), Date.parse("2026-12-11T20:00:00Z"), "son saat daha erken");
  eq(weekCloseMs(15, f, "2026-12-14T20:00:00Z"), Date.parse("2026-12-14T20:00:00Z"), "son saat daha geç: o geçerli (14. iş)");
  eq([...matchClosesMs(15, f, "2026-12-14T20:00:00Z").values()], ["2026-12-12T16:00:00Z", "2026-12-13T13:00:00Z", "2026-12-14T20:00:00Z"].map((x) => Date.parse(x)),
    "geç son saatte başlayan maç kendi saatinde, saatsiz maç son saatte");
  const pst: FixtureRow[] = [{ ...f[0], status: "PST" }, f[1], f[2]];
  eq(weekCloseMs(15, pst, null), Date.parse("2026-12-13T12:00:00Z"), "ertelenen maç hesaba girmez");
  const tent = wk(17, ...Array(9).fill("2027-01-17T12:00:00Z")).map((x) => ({ ...x, kickoff_tentative: true }));
  eq(weekCloseMs(17, tent, null), Date.parse("2027-01-15T16:00:00Z"), "Pazar yer tutucusu → Cuma 19:00 İstanbul");
  eq(tentativeCloseMs(Date.parse("2027-01-16T21:30:00Z")), Date.parse("2027-01-15T16:00:00Z"), "İstanbul günü (Pazar 00:30)");
  eq(weekCloseMs(17, [...tent, { ...fx(17, 9, "2027-01-15T15:30:00Z") }], null), Date.parse("2027-01-15T14:30:00Z"), "kesin maç daha erken");
  eq(weekCloseMs(17, tent, "2027-01-16T10:00:00Z"), Date.parse("2027-01-16T10:00:00Z"), "admin son saati tentatif tahminin yerine");
  eq(weekCloseMs(15, wk(15, null, null), null), null);
});

Deno.test("kapanıp damgalanan hafta: ilk maç sonradan ertelense de kapalı kalır — hatırlatma ve program bildirimi yok", () => {
  // 16. hafta: ilk maç Cuma 20:00 (17:00Z) → 16:00Z'de kapandı, 9 maça locked_at basıldı; sonra ilk maç ertelendi
  const stamp = "2026-12-18T16:00:00Z";
  const fixtures: FixtureRow[] = [
    { ...fx(16, 0, "2026-12-18T17:00:00Z"), status: "Match Postponed", locked_at: stamp },
    ...Array.from({ length: 8 }, (_, i) => ({ ...fx(16, i + 1, "2026-12-19T16:00:00Z"), locked_at: stamp })),
  ];
  const weeks = [{ week: 16, deadline: null, program_at: "2026-12-19T12:00:00Z" }];
  const now = "2026-12-19T13:40:00Z";
  eq(weekCloseMs(16, fixtures, null), Date.parse(stamp), "en erken damga");
  eq(reminderWeeks({ now, weeks, fixtures }), []);
  eq(reminderTargets({ now, players: PLAYERS.slice(0, 1), weeks, fixtures, results: [], predictions: [], prefs: [] }), []);
  eq(programTargets({ now, weeks, fixtures }), []);
  // damga eksikse (ör. 8/9) eski kural: ertelenen sayılmaz, kapanış bir sonraki kesin maça kayar
  const partial = fixtures.map((f, i) => (i === 8 ? { ...f, locked_at: null } : f));
  eq(weekCloseMs(16, partial, null), Date.parse("2026-12-19T15:00:00Z"));
});

Deno.test("kademeler: 24 sa / 3 sa / 1 sa; 24 ve 3 sessiz saate denk gelirse sessiz saatten hemen önce; son çağrı sessiz saatte de", () => {
  const close = Date.parse("2026-12-12T16:00:00Z");   // 19:00 İstanbul
  eq(tierStartMs(close, "24"), Date.parse("2026-12-11T16:00:00Z"));
  eq(tierStartMs(close, "3"), Date.parse("2026-12-12T13:00:00Z"));
  eq(tierStartMs(close, "son"), Date.parse("2026-12-12T15:00:00Z"));
  eq(currentTier(close, Date.parse("2026-12-11T15:59:00Z")), null);
  eq(currentTier(close, Date.parse("2026-12-11T16:00:00Z")), "24");
  eq(currentTier(close, Date.parse("2026-12-12T13:00:00Z")), "3");
  eq(currentTier(close, Date.parse("2026-12-12T14:59:00Z")), "3");
  eq(currentTier(close, Date.parse("2026-12-12T15:00:00Z")), "son");
  eq(currentTier(close, close), null, "kapandı");
  // gece kapanış (00:30 İstanbul = 21:30 UTC): 3 saatlik (21:30) sessiz değil; 24 saatlik (dün 00:30) sessiz → önceki gün 22:50
  const night = Date.parse("2026-12-12T21:30:00Z");
  eq(tierStartMs(night, "3"), Date.parse("2026-12-12T18:30:00Z"));
  eq(tierStartMs(night, "24"), Date.parse("2026-12-11T19:50:00Z"), "22:50 İstanbul");
  eq(tierStartMs(night, "son"), Date.parse("2026-12-12T20:30:00Z"), "son çağrı 23:30'da, sessiz saatte de");
  // sabah kapanış (10:30 İstanbul = 07:30 UTC): 3 saatlik 07:30 sessiz → önceki gece 22:50
  const morning = Date.parse("2026-12-13T07:30:00Z");
  eq(tierStartMs(morning, "3"), Date.parse("2026-12-12T19:50:00Z"));
  eq(tierStartMs(morning, "24"), Date.parse("2026-12-12T07:30:00Z"));
  eq(currentTier(morning, Date.parse("2026-12-12T19:50:00Z")), "3", "22:50'de 3 saatlik kademe başladı");
  eq(closeWhen(close, Date.parse("2026-12-12T10:00:00Z")), "19:00'da");
  eq(closeWhen(close, Date.parse("2026-12-11T16:00:00Z")), "yarın 19:00'da");
  eq(closeWhen(close, Date.parse("2026-12-09T16:00:00Z")), "Cumartesi 19:00'da");
});

Deno.test("hatırlatma hedefleri: 3 saatlik kademe — eksik tahmin ya da joker; metin, anahtar, tercih, abonelik", () => {
  // NOW3 17:00 İstanbul; hafta 19:00'da kapanıyor (ilk maç 20:00), kalanlar yarın
  const fixtures = wk(15, "2026-12-12T17:00:00Z", "2026-12-13T13:00:00Z", "2026-12-13T16:00:00Z", "2026-12-14T17:00:00Z");
  const weeks = [{ week: 15, deadline: null }];
  const full = (player_id: number, idx: number): PredictionRow => ({ player_id, week: 15, idx, home: 1, away: 0 });
  const predictions: PredictionRow[] = [
    // Batuhan: hiç yok → 4 eksik
    full(2, 0), full(2, 1), full(2, 2), full(2, 3),   // Bora: hepsi tam → yok
    { player_id: 3, week: 15, idx: 0, home: 2, away: null }, full(3, 1), // Furkan: yarım sayılmaz → 3 eksik
    full(5, 0), full(5, 1), full(5, 2),                // Rıdvan: 1 eksik
    full(7, 0),                                        // Samet: zaten gönderildi
  ];
  const prefs = [{ user_id: "u6", reminders: false }];
  const t = reminderTargets({
    now: NOW3, players: PLAYERS, weeks, fixtures, results: [], predictions, prefs, sentKeys: [reminderKey("u7", 15, "3")],
  });
  eq(t.map((x) => [x.userId, x.tier, x.missing, x.payload.body]), [
    ["u1", "3", 4, "Tahminler 19:00'da kapanıyor · 4 maç eksik"],
    ["u3", "3", 3, "Tahminler 19:00'da kapanıyor · 3 maç eksik"],
    ["u5", "3", 1, "Tahminler 19:00'da kapanıyor · 1 maç eksik"],
  ]);
  eq(t[0].key, "hatirlat:u1:15:3");
  eq(t[0].closeAt, "2026-12-12T16:00:00.000Z");
  eq(t[0].payload.title, "Tahmin hatırlatma");
  eq(t[0].payload.url, "./?hafta=15");
  eq(t[0].payload.tag, "hatirlat-15");
  // yalnız aboneliği olanlar
  eq(reminderTargets({ now: NOW3, players: PLAYERS, weeks, fixtures, results: [], predictions, prefs, userIds: ["u3"] }).map((x) => x.userId), ["u3"]);
  // sonucu girilen ve ertelenen maç eksik sayılmaz
  const r = reminderTargets({
    now: NOW3, players: PLAYERS.slice(4, 5), weeks, fixtures: [...fixtures.slice(0, 3), { ...fixtures[3], status: "PST" }],
    results: [], predictions, prefs: [],
  });
  eq(r.length, 0, "Rıdvan'ın tek eksiği ertelendi");
  // pencere dışı (24 saatten çok var) → boş
  eq(reminderTargets({ now: "2026-12-11T00:00:00Z", players: PLAYERS, weeks, fixtures, results: [], predictions, prefs }), []);
  // kapandıktan sonra → boş
  eq(reminderTargets({ now: "2026-12-12T16:00:00Z", players: PLAYERS, weeks, fixtures, results: [], predictions, prefs }), []);
});

Deno.test("hatırlatma: 24 saatlik kademe yalnız o hafta hiç tahmini olmayana; son çağrı hâlâ eksik olana", () => {
  const fixtures = wk(16, "2026-12-13T17:00:00Z", "2026-12-14T17:00:00Z");   // kapanış 13 Ara 16:00 UTC (19:00)
  const weeks = [{ week: 16, deadline: null }];
  const predictions: PredictionRow[] = [
    { player_id: 2, week: 16, idx: 0, home: 1, away: 0 },                  // Bora: 1 eksik ama tahmini var → 24'te yok
    { player_id: 3, week: 16, idx: 0, home: 1, away: null },               // Furkan: yarım da "tahmin girdi" sayılır
  ];
  const t24 = reminderTargets({ now: "2026-12-12T17:00:00Z", players: PLAYERS.slice(0, 3), weeks, fixtures, results: [], predictions, prefs: [] });
  eq(t24.map((x) => [x.userId, x.tier, x.payload.body]), [["u1", "24", "Tahminler yarın 19:00'da kapanıyor · 2 maç eksik"]]);
  eq(t24[0].key, "hatirlat:u1:16:24");
  const son = reminderTargets({ now: "2026-12-13T15:40:00Z", players: PLAYERS.slice(0, 3), weeks, fixtures, results: [], predictions, prefs: [] });
  eq(son.map((x) => [x.userId, x.tier, x.missing]), [["u1", "son", 2], ["u2", "son", 1], ["u3", "son", 2]]);
  eq(son[0].payload.title, "Son çağrı");
  eq(son[1].payload.body, "Son çağrı · tahminler 19:00'da kapanıyor · 1 maç eksik");
  eq(son[0].key, "hatirlat:u1:16:son");
  // her kademe bir kez: gönderilmiş kademe tekrar çıkmaz; son çağrı başladıysa 3 saatlik artık gönderilmez
  eq(reminderTargets({
    now: "2026-12-13T15:40:00Z", players: PLAYERS.slice(0, 1), weeks, fixtures, results: [], predictions, prefs: [],
    sentKeys: ["hatirlat:u1:16:son"],
  }), []);
  eq(reminderWeeks({ now: "2026-12-13T15:40:00Z", weeks, fixtures }).map((w) => [w.week, w.tier]), [[16, "son"]]);
  // tentatif hafta da kapanışına göre hatırlatılır
  const tent = wk(17, "2027-01-17T12:00:00Z").map((x) => ({ ...x, kickoff_tentative: true }));
  eq(reminderTargets({ now: "2027-01-15T14:30:00Z", players: PLAYERS.slice(0, 1), weeks: [{ week: 17, deadline: null }], fixtures: tent, results: [], predictions: [], prefs: [] })
    .map((x) => [x.tier, x.payload.body]), [["3", "Tahminler 19:00'da kapanıyor · 1 maç eksik"]]);
});

Deno.test("hatırlatma yaşam süresi: kapanışa kadar (60 sn – 24 sa)", () => {
  const now = Date.parse(NOW);
  eq(reminderTtl(now, "2026-12-12T16:00:00Z"), 3600);
  eq(reminderTtl(now, "2026-12-12T15:00:10Z"), 60);
  eq(reminderTtl(now, "2026-12-14T15:00:00Z"), 86400);
});

function weekResults(week: number, updated: string, source = "api"): ResultRow[] {
  return Array.from({ length: 9 }, (_, i) => ({ week, idx: i, home: i % 3, away: 1, source, updated_at: updated }));
}
const weekFixtures = (week: number) => Array.from({ length: 9 }, (_, i) => fx(week, i, null));

Deno.test("bildirilecek haftalar: 9/9, yakın zamanda, eski site değil, gönderilmemiş", () => {
  const fixtures = [...weekFixtures(13), ...weekFixtures(14), ...weekFixtures(15), ...weekFixtures(16), ...weekFixtures(17)];
  const results = [
    ...weekResults(13, "2026-10-01T10:00:00Z"), // eski → bildirilmez (ilk kurulum)
    ...weekResults(14, "2026-12-12T10:00:00Z", "legacy"), // eski siteden → bildirilmez
    ...weekResults(15, "2026-12-11T20:00:00Z"), // tamam
    ...weekResults(16, "2026-12-12T14:00:00Z").slice(0, 8), // 8/9 → bekler
    ...weekResults(17, "2026-12-12T14:00:00Z"),
  ];
  // 17. haftanın bir sonucu yarım
  results[results.length - 1] = { ...results[results.length - 1], away: null };
  eq(weeksToAnnounce({ now: NOW, fixtures, results }), [15]);
  eq(weeksToAnnounce({ now: NOW, fixtures, results, sentKeys: ["sonuc:15"] }), []);
  // Bir maçı elle düzeltilen eski hafta: en yeni sonuç yakın → bildirilir
  const r13 = weekResults(13, "2026-10-01T10:00:00Z");
  r13[4] = { ...r13[4], source: "admin", updated_at: "2026-12-12T09:00:00Z" };
  eq(weeksToAnnounce({ now: NOW, fixtures: weekFixtures(13), results: r13 }), [13]);
  // Geçiş haftası: ilk maçlar eski siteden, kalanı sonra API'den → bildirilir
  const r18 = weekResults(18, "2026-12-12T12:00:00Z");
  r18[0] = { ...r18[0], source: "legacy", updated_at: "2026-12-10T12:00:00Z" };
  eq(weeksToAnnounce({ now: NOW, fixtures: weekFixtures(18), results: r18 }), [18]);
  // en yeni sonuç eski siteden (aktarma haftayı tamamladı) → bildirilmez
  const r19 = weekResults(19, "2026-12-11T12:00:00Z");
  r19[8] = { ...r19[8], source: "legacy", updated_at: "2026-12-12T12:00:00Z" };
  eq(weeksToAnnounce({ now: NOW, fixtures: weekFixtures(19), results: r19 }), []);
});

Deno.test("abonelik adresi: yalnız bilinen push servisleri, https", () => {
  ok(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"));
  ok(isPushEndpoint("https://web.push.apple.com/QAbc"));
  ok(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x"));
  ok(isPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x"));
  ok(!isPushEndpoint("http://fcm.googleapis.com/fcm/send/abc"));
  ok(!isPushEndpoint("https://169.254.169.254/latest"));
  ok(!isPushEndpoint("https://fcm.googleapis.com.evil.test/x"));
  ok(!isPushEndpoint("https://u:p@fcm.googleapis.com/x"));
  ok(!isPushEndpoint("https://fcm.googleapis.com:8443/x"));
  ok(!isPushEndpoint("https://notify.windows.com/x"));
  ok(!isPushEndpoint("https://fcm.googleapis.com/" + "x".repeat(1100)));
  ok(!isPushEndpoint(null));
  eq([...memberIds(PLAYERS, ["adm"])].sort(), ["adm", "u1", "u2", "u3", "u5", "u6", "u7"]);
  eq(testKey("u1", Date.parse("2026-12-12T15:00:30Z")), testKey("u1", Date.parse("2026-12-12T15:00:59Z")));
  ok(testKey("u1", Date.parse("2026-12-12T15:00:30Z")) !== testKey("u1", Date.parse("2026-12-12T15:01:00Z")));
});

Deno.test("hafta özeti ve metni", () => {
  const results: ResultRow[] = [
    { week: 15, idx: 0, home: 2, away: 1 },
    { week: 15, idx: 1, home: 0, away: 0 },
    { week: 15, idx: 2, home: 1, away: 3 },
  ];
  const p = (player_id: number, idx: number, home: number | null, away: number | null): PredictionRow =>
    ({ player_id, week: 15, idx, home, away });
  const predictions = [
    p(3, 0, 2, 1), p(3, 1, 0, 0), p(3, 2, 0, 1), // Furkan 3+3+1 = 7
    p(6, 0, 2, 1), p(6, 1, 1, 1), p(6, 2, 1, 3), // Emre 3+1+3 = 7
    p(1, 0, 1, 0), p(1, 1, 2, null), p(1, 2, 2, 0), // Batuhan 1+0(yarım)+0 = 1
    { player_id: 2, week: 14, idx: 0, home: 2, away: 1 }, // başka hafta → sayılmaz
  ];
  const s = weekSummary(15, PLAYERS, predictions, results);
  eq(s.top, 7);
  eq(s.winners, ["Emre", "Furkan"]);
  eq(s.points.get(1), 1);
  eq(s.points.get(2), 0);
  eq(resultText(s, 1), "15. hafta bitti · birinci Emre, Furkan (7) · sen 1 puan · 1 maç tahminsiz kaldı");
  eq(s.missed?.get(1), 1, "yarım tahmin tahminsiz sayılır");
  eq(s.missed?.get(3), 0);
  eq(resultText(s, null), "15. hafta bitti · birinci Emre, Furkan (7)");
  eq(resultPayload(s, 3).tag, "sonuc-15");
  eq(resultPayload(s, 3).title, "Hafta sonucu");
  eq(resultPayload(s, 3).url, "./?hafta=15&sekme=puan");

  const solo = weekSummary(15, PLAYERS, [p(3, 0, 2, 1)], results);
  eq(resultText(solo, 7), "15. hafta bitti · birinci Furkan (3) · sen 0 puan · 3 maç tahminsiz kaldı");
  eq(resultText(solo, 3), "15. hafta bitti · birinci Furkan (3) · sen 3 puan · 2 maç tahminsiz kaldı");

  const none = weekSummary(15, PLAYERS, [], results);
  eq(none.winners, []);
  eq(resultText(none, 2), "15. hafta bitti · kimse puan alamadı · sen 0 puan · 3 maç tahminsiz kaldı");
});

Deno.test("hafta özeti: Türkçe sıralama (İ, Ö, Ç)", () => {
  const players: PlayerRow[] = [
    { id: 1, name: "Ömer", user_id: null }, { id: 2, name: "Can", user_id: null }, { id: 3, name: "Çağrı", user_id: null },
  ];
  const results: ResultRow[] = [{ week: 1, idx: 0, home: 1, away: 0 }];
  const preds: PredictionRow[] = [1, 2, 3].map((id) => ({ player_id: id, week: 1, idx: 0, home: 1, away: 0 }));
  eq(weekSummary(1, players, preds, results).winners, ["Can", "Çağrı", "Ömer"]);
});

Deno.test("base64url", () => {
  eq(base64url(new Uint8Array([251, 255, 191])), "-_-_");
  eq(base64url(new Uint8Array([4, 1])), "BAE");
  eq(base64url(new Uint8Array(65).fill(4)).length, 87); // P-256 açık anahtarı → 87 karakter
});

Deno.test("joker/derbi: kurallar haftasından itibaren derbi ×2, joker ×2; derbide joker çarpılmaz (en çok ×2); öncesi ve parametresiz eski puan", () => {
  ok(isDerby("Fenerbahçe", "Trabzonspor"));
  ok(isDerby("Beşiktaş", "Galatasaray"));
  ok(!isDerby("Galatasaray", "Göztepe"));
  ok(!isDerby("Galatasaray", "Galatasaray"));
  ok(!isDerby(null, "Galatasaray"));
  eq(basePoints({ player_id: 1, week: 1, idx: 0, home: 1, away: 0 }, { week: 1, idx: 0, home: 2, away: 0 }), 1);
  // 23. hafta: 0. maç GS–TS (derbi), 1. maç normal
  const fixtures: FixtureRow[] = [
    { week: 23, idx: 0, home: "Galatasaray", away: "Trabzonspor", kickoff: null },
    { week: 23, idx: 1, home: "Konyaspor", away: "Kasımpaşa", kickoff: null },
  ];
  const results: ResultRow[] = [{ week: 23, idx: 0, home: 2, away: 1 }, { week: 23, idx: 1, home: 3, away: 1 }];
  const p = (player_id: number, idx: number, home: number, away: number): PredictionRow => ({ player_id, week: 23, idx, home, away });
  const predictions = [
    p(2, 0, 2, 1), p(2, 1, 1, 0), // Bora: derbi tam 6 (derbideki eski joker çarpılmaz) + taraf 1 = 7
    p(6, 0, 2, 1), p(6, 1, 1, 0), // Emre: derbi tam 6 + joker taraf 2 = 8
    p(7, 0, 2, 1), p(7, 1, 1, 0), // Samet: derbi tam 6 + 1 = 7
  ];
  const jokers: JokerRow[] = [{ player_id: 2, week: 23, idx: 0 }, { player_id: 6, week: 23, idx: 1 }, { player_id: 7, week: 22, idx: 0 }];
  const s = weekSummary(23, PLAYERS, predictions, results, { fixtures, jokers, rulesFromWeek: 16 });
  eq([s.points.get(2), s.points.get(6), s.points.get(7)], [7, 8, 7]);
  eq(s.winners, ["Emre"]);
  eq(resultText(s, 6), "23. hafta bitti · birinci Emre (8) · sen 8 puan");
  eq(resultText(s, 1), "23. hafta bitti · birinci Emre (8) · sen 0 puan · 2 maç tahminsiz kaldı");
  // kurallar daha sonra başlıyorsa / parametre yoksa / bozuksa: eski puan (4)
  for (const opts of [{ fixtures, jokers, rulesFromWeek: 24 }, {}, { fixtures, jokers }, { fixtures, jokers, rulesFromWeek: Number.NaN }]) {
    const old = weekSummary(23, PLAYERS, predictions, results, opts);
    eq([old.points.get(2), old.points.get(6), old.points.get(7)], [4, 4, 4], JSON.stringify(opts));
  }
  eq(weekSummary(23, PLAYERS, predictions, results).top, 4);
});

Deno.test("hatırlatma: kurallar haftasında jokeri seçilmemişse metne 'jokerini seçmedin'; tahminleri tamsa yalnız joker notu", () => {
  const fixtures = wk(16, "2026-12-12T17:00:00Z", "2026-12-12T17:30:00Z");
  const weeks = [{ week: 16, deadline: null }];
  const players = PLAYERS.slice(0, 3);
  const jokers: JokerRow[] = [{ player_id: 2, week: 16, idx: 1 }];
  const full: PredictionRow[] = [0, 1].map((idx) => ({ player_id: 3, week: 16, idx, home: 1, away: 1 }));
  const t = reminderTargets({ now: NOW3, players, weeks, fixtures, results: [], predictions: full, prefs: [], jokers, rulesFromWeek: 16 });
  eq(t.map((x) => x.payload.body), [
    "Tahminler 19:00'da kapanıyor · 2 maç eksik · jokerini seçmedin",
    "Tahminler 19:00'da kapanıyor · 2 maç eksik",
    "Tahminler 19:00'da kapanıyor · jokerini seçmedin",
  ]);
  // kurallar öncesi hafta ya da joker bilgisi yoksa not yok (tahmini tam olana hiç gitmez)
  const before = reminderTargets({ now: NOW3, players, weeks, fixtures, results: [], predictions: full, prefs: [], jokers, rulesFromWeek: 17 });
  eq(before.map((x) => x.userId), ["u1", "u2"]);
  ok(before.every((x) => !x.payload.body.includes("joker")));
  eq(reminderText("19:00'da", 1, true), "Tahminler 19:00'da kapanıyor · 1 maç eksik · jokerini seçmedin");
  eq(reminderText("yarın 20:00'de", 3), "Tahminler yarın 20:00'de kapanıyor · 3 maç eksik");
  const short = new Map([["Galatasaray", "GS"], ["Fenerbahçe", "FB"]]);
  eq(matchLabel({ home: "Galatasaray", away: "Fenerbahçe" }, short), "GS–FB");
  eq(matchLabel({ home: "Galatasaray", away: "Göztepe" }, short), "GS–Göztepe");
});

Deno.test("hatırlatma (10. tur): derbi olmayan açık maç yoksa 'jokerini seçmedin' gitmez; derbi dışında açık maç varsa gider", () => {
  // 23. hafta: 0. maç GS–TS derbi, 1. maç normal
  const fixtures: FixtureRow[] = [
    { ...fx(23, 0, "2026-12-12T17:00:00Z"), home: "Galatasaray", away: "Trabzonspor" },
    { ...fx(23, 1, "2026-12-12T17:30:00Z"), home: "Konyaspor", away: "Kasımpaşa" },
  ];
  const weeks = [{ week: 23, deadline: null }];
  const players = PLAYERS.slice(2, 3);   // Furkan: iki tahmini de tam, jokeri yok
  const full: PredictionRow[] = [0, 1].map((idx) => ({ player_id: 3, week: 23, idx, home: 1, away: 1 }));
  const base = { now: NOW3, players, weeks, predictions: full, prefs: [], jokers: [] as JokerRow[], rulesFromWeek: 16 };
  // ikisi de açık: joker notu gider
  eq(reminderTargets({ ...base, fixtures, results: [] }).map((x) => x.payload.body), ["Tahminler 19:00'da kapanıyor · jokerini seçmedin"]);
  // normal maçın sonucu girildi, yalnız derbi açık: joker konacak maç yok → hatırlatma yok
  const onlyDerby = reminderTargets({ ...base, fixtures, results: [{ week: 23, idx: 1, home: 1, away: 0 }] });
  eq(onlyDerby.length, 0);
  // normal maç ertelendi: yine yalnız derbi açık
  const pst: FixtureRow[] = [fixtures[0], { ...fixtures[1], status: "PST" }];
  eq(reminderTargets({ ...base, fixtures: pst, results: [] }).length, 0);
  // eksik tahmini olan oyuncuya hatırlatma gider ama joker notu olmadan
  const half = reminderTargets({ ...base, fixtures, results: [{ week: 23, idx: 1, home: 1, away: 0 }], predictions: [] });
  eq(half.map((x) => [x.missing, x.noJoker, x.payload.body]), [[1, false, "Tahminler 19:00'da kapanıyor · 1 maç eksik"]]);
  // eski kayıtta derbide kalan joker seçilmiş sayılmaz (arayüzle aynı): joker notu gider; derbi olmayan maçtaki joker sayılır
  const legacy = reminderTargets({ ...base, fixtures, results: [], jokers: [{ player_id: 3, week: 23, idx: 0 }] });
  eq(legacy.map((x) => x.payload.body), ["Tahminler 19:00'da kapanıyor · jokerini seçmedin"]);
  eq(reminderTargets({ ...base, fixtures, results: [], jokers: [{ player_id: 3, week: 23, idx: 1 }] }).length, 0);
});

Deno.test("sessiz saat: 23:00–09:00 İstanbul (UTC+3)", () => {
  eq(isQuietHour("2026-12-12T19:59:00Z"), false); // 22:59
  eq(isQuietHour("2026-12-12T20:00:00Z"), true);  // 23:00
  eq(isQuietHour("2026-12-13T02:00:00Z"), true);  // 05:00
  eq(isQuietHour("2026-12-13T05:59:00Z"), true);  // 08:59
  eq(isQuietHour("2026-12-13T06:00:00Z"), false); // 09:00
  eq(isQuietHour("bozuk"), false);
  eq(istanbulDayHM("2027-01-15T09:00:00Z"), "15 Oca 12:00");
  eq(istanbulDayHM("2026-12-31T21:30:00Z"), "1 Oca 00:30");
});

Deno.test("program bildirimi: saatler kesinleşen hafta bir kez; metin; geçmiş/kapanmış/eski işaret yok", () => {
  const fixtures = wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z", "2027-01-18T17:00:00Z");
  const weeks = [{ week: 17, deadline: null, program_at: "2027-01-12T10:00:00Z" }, { week: 16, deadline: null, program_at: null }];
  const now = "2027-01-12T10:05:00Z";
  const t = programTargets({ now, weeks, fixtures });
  eq(t.map((x) => [x.week, x.key, x.payload.body]), [[17, "program:17", "17. hafta programı belli · ilk maç Cuma 20:00 · tahminler 19:00'da kapanıyor"]]);
  eq(t[0].payload.url, "./?hafta=17");
  eq(t[0].closeAt, "2027-01-15T16:00:00.000Z");
  eq(programTargets({ now, weeks, fixtures, sentKeys: ["program:17"] }), [], "bir kez");
  eq(programTargets({ now: "2027-01-14T11:00:00Z", weeks, fixtures }), [], "48 saatten eski işaret (ilk kurulumda geçmiş hafta)");
  eq(programTargets({ now: "2027-01-15T16:00:00Z", weeks: [{ ...weeks[0], program_at: "2027-01-15T15:00:00Z" }], fixtures }), [], "hafta kapandı");
  eq(programText(18, Date.parse("2027-01-22T00:30:00Z"), Date.parse("2027-01-21T23:30:00Z")),
    "18. hafta programı belli · ilk maç Cuma 03:30 · tahminler 02:30'da kapanıyor");
  eq(programText(19, Date.parse("2027-01-29T21:30:00Z"), Date.parse("2027-01-29T20:30:00Z")),
    "19. hafta programı belli · ilk maç Cumartesi 00:30 · tahminler Cuma 23:30'da kapanıyor");
});

Deno.test("sezon tahmini hatırlatması: açılışta ve kilitten 48 saat önce, yalnız eksik girenlere, bir kez", () => {
  const lockAt = "2027-01-15T09:00:00Z";
  const full = (pid: number): SeasonPickRow[] => [
    { player_id: pid, question: "champion", teams: ["Galatasaray"], season: "2026-27" },
    { player_id: pid, question: "top4", teams: ["Galatasaray", "Fenerbahçe", "Beşiktaş", "Trabzonspor"], season: "2026-27" },
    { player_id: pid, question: "relegated", teams: ["Kocaelispor", "Göztepe", "Eyüpspor"], season: "2026-27" },
  ];
  const picks = [...full(1), ...full(2).slice(0, 2), { player_id: 3, question: "champion", teams: ["Galatasaray"], season: "2025-26" }];
  eq(seasonPicksComplete(picks, 1), true);
  eq(seasonPicksComplete(picks, 2), false);
  eq(seasonPicksComplete(picks, 1, 4), false, "düşen sayısı 4 ise eksik");
  const base = { players: PLAYERS, picks, lockAt, prefs: [{ user_id: "u5", reminders: false }], season: "2026-27" };
  const open = seasonReminderTargets({ ...base, now: "2026-12-22T10:00:00Z" });
  eq(open.map((t) => [t.userId, t.kind]), [["u2", "acilis"], ["u3", "acilis"], ["u6", "acilis"], ["u7", "acilis"]],
    "Batuhan tam, Ahmet bağlı değil, Rıdvan hatırlatmayı kapattı; başka sezonun satırı sayılmaz");
  eq(open[0].key, "sezon-acilis:2026-27:u2");
  eq(open[0].payload.body, "Şampiyon, ilk 4 ve düşenler · 15 Oca 12:00 kilitleniyor");
  eq(seasonReminderTargets({ ...base, now: "2026-12-22T10:00:00Z", sentKeys: open.map((t) => t.key) }), [], "bir kez");
  const late = seasonReminderTargets({ ...base, now: "2027-01-13T09:00:00Z", sentKeys: open.map((t) => t.key), userIds: ["u2", "u6"] });
  eq(late.map((t) => [t.userId, t.kind, t.key]), [["u2", "48s", seasonKey("48s", "2026-27", "u2")], ["u6", "48s", seasonKey("48s", "2026-27", "u6")]]);
  eq(late[0].payload.body, "Sezon tahminin eksik · 15 Oca 12:00 kilitleniyor");
  eq(seasonReminderTargets({ ...base, now: lockAt }), [], "kilitten sonra yok");
  eq(seasonReminderTargets({ ...base, lockAt: null, now: "2026-12-22T10:00:00Z" }), [], "ayar yoksa yok");
  eq(seasonTtl(Date.parse("2027-01-15T08:00:00Z"), lockAt), 3600);
  eq(seasonTtl(Date.parse("2026-12-22T10:00:00Z"), lockAt), 86400);
});

// ---------- 13. iş: kapanış ayarı (close_mode / close_before_min; js/lock.js ve SQL ile aynı) ----------
const MAC30: CloseRule = { mode: "mac", beforeMin: 30 };

Deno.test("kapanış ayarı: closeRuleFrom varsayılanı; hafta kipinde dakika; mac kipinde maç başına (tentatif, ertelenen, son saat, damga)", () => {
  eq(closeRuleFrom(undefined, undefined), { mode: "hafta", beforeMin: 60 });
  eq(closeRuleFrom("mac", 30), { mode: "mac", beforeMin: 30 });
  eq(closeRuleFrom("mac", "120"), { mode: "mac", beforeMin: 120 });
  eq(closeRuleFrom("MAC", 45), { mode: "hafta", beforeMin: 60 }, "bozuk değer varsayılana");
  const fixtures = wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z", "2027-01-18T17:00:00Z");
  for (const n of [0, 15, 30, 60, 120, 180]) {
    eq(weekCloseMs(17, fixtures, null, { mode: "hafta", beforeMin: n }), Date.parse("2027-01-15T17:00:00Z") - n * 60_000, `hafta ${n}`);
    const m = matchClosesMs(17, fixtures, null, { mode: "mac", beforeMin: n });
    eq([...m.values()], [
      Date.parse("2027-01-15T17:00:00Z") - n * 60_000, Date.parse("2027-01-16T13:00:00Z") - n * 60_000,
      Date.parse("2027-01-18T17:00:00Z") - n * 60_000,
    ], `mac ${n}`);
    eq(weekCloseMs(17, fixtures, null, { mode: "mac", beforeMin: n }), Date.parse("2027-01-15T17:00:00Z") - n * 60_000, "mac: ilk kapanış");
  }
  eq(weekCloseMs(17, fixtures, null), Date.parse("2027-01-15T16:00:00Z"), "ayarsız: 6. tur kuralı");
  // mac: tentatif maç kendi günü − 2 gün 19:00; ertelenen ve saatsiz maç en geç kapanışta; son saat; damga
  const f2: FixtureRow[] = [
    ...wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z"),
    { ...fx(17, 2, "2027-01-19T17:00:00Z"), kickoff_tentative: true },
    { ...fx(17, 3, "2027-03-01T17:00:00Z"), status: "PST" },
    fx(17, 4, null),
    { ...fx(17, 5, "2027-01-16T13:00:00Z"), locked_at: "2027-01-14T09:00:00Z" },
  ];
  const m2 = matchClosesMs(17, f2, null, MAC30);
  eq(m2.get(2), tentativeCloseMs(Date.parse("2027-01-19T17:00:00Z")), "tentatif");
  eq(m2.get(3), Date.parse("2027-01-17T16:00:00Z"), "ertelenen: en geç aday (tentatif 17 Oca 19:00)");
  eq(m2.get(4), m2.get(3), "saatsiz da");
  eq(m2.get(5), Date.parse("2027-01-14T09:00:00Z"), "damga");
  const m3 = matchClosesMs(17, f2, "2027-01-16T00:00:00Z", MAC30);
  eq(m3.get(0), Date.parse("2027-01-15T17:00:00Z"), "son saatten önce başlayan maç kendi saatinde");
  eq(m3.get(3), Date.parse("2027-01-16T00:00:00Z"), "ertelenen: son saatte");
  eq(m3.get(1), Date.parse("2027-01-16T00:00:00Z"), "son saat daha erken");
  eq(m3.get(2), Date.parse("2027-01-16T00:00:00Z"), "son saat tentatif tahmini yerine");
});

Deno.test("kademeler mac kipinde: kapanış grubu başına; '24' haftada bir; eksik yalnız o grubun maçları; anahtar kapanış dakikalı", () => {
  // 0: Cuma 20:00 (kapanış 19:30), 1 ve 2: Cumartesi 16:00 (15:30), 3: Pazar 20:00 (19:30) İstanbul
  const fixtures = wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z", "2027-01-16T13:00:00Z", "2027-01-17T17:00:00Z");
  const weeks = [{ week: 17, deadline: null }];
  const teams = [{ name: "H17-0", short: "GS" }, { name: "A17-0", short: "FB" }, { name: "H17-3", short: "TS" }, { name: "A17-3", short: "BJK" }];
  const full = (player_id: number, idx: number): PredictionRow => ({ player_id, week: 17, idx, home: 1, away: 0 });
  const base = { players: PLAYERS.slice(0, 3), weeks, fixtures, results: [], prefs: [], closeRule: MAC30, teams };
  // Batuhan hiç yok; Bora yalnız Cuma maçını girdi; Furkan Cumartesi'leri girdi, Cuma ve Pazar eksik
  const predictions = [full(2, 0), full(3, 1), full(3, 2)];

  // Perşembe 20:00 İstanbul: ilk grubun 24 saatlik kademesi — yalnız hiç tahmini olmayana, haftada bir
  const t24 = reminderTargets({ ...base, now: "2027-01-14T17:00:00Z", predictions });
  eq(t24.map((x) => [x.userId, x.tier, x.missing, x.key, x.payload.body]), [
    ["u1", "24", 4, "hatirlat:u1:17:24", "İlk maç yarın 19:30'da kapanıyor · 4 maç eksik"],
  ]);

  // Cuma 18:00: ilk grubun (Cuma 19:30) 3 saatlik kademesi — yalnız Cuma maçı eksik olanlar (Bora girmiş)
  const a = reminderTargets({ ...base, now: "2027-01-15T15:00:00Z", predictions });
  eq(a.map((x) => [x.userId, x.tier, x.missing, x.payload.body]), [
    ["u1", "3", 1, "GS–FB 19:30'da kapanıyor"],
    ["u3", "3", 1, "GS–FB 19:30'da kapanıyor"],
  ]);
  const friMin = Math.floor(Date.parse("2027-01-15T16:30:00Z") / 60_000);
  eq(a[0].key, `hatirlat:u1:17:3:${friMin}`);
  eq(a[0].closeAt, "2027-01-15T16:30:00.000Z");

  // Cumartesi 15:10: Cuma grubunun BÜTÜN anahtarları gönderilmiş olsa da Cumartesi grubu (15:30) ayrı hatırlatılır (son çağrı);
  // Cuma maçı kilitli: eksik sayılmaz; Furkan Cumartesi'leri girdiği için çıkmaz
  const sentFri = ["u1", "u2", "u3"].flatMap((u) => [reminderKey(u, 17, "24"), slotKey(u, 17, "3", Date.parse("2027-01-15T16:30:00Z")),
    slotKey(u, 17, "son", Date.parse("2027-01-15T16:30:00Z"))]);
  const b = reminderTargets({ ...base, now: "2027-01-16T12:10:00Z", predictions, sentKeys: sentFri });
  eq(b.map((x) => [x.userId, x.tier, x.missing, x.payload.title, x.payload.body]), [
    ["u1", "son", 2, "Son çağrı", "Son çağrı · 2 maç 15:30'da kapanıyor"],
    ["u2", "son", 2, "Son çağrı", "Son çağrı · 2 maç 15:30'da kapanıyor"],
  ]);
  eq(b[0].key, `hatirlat:u1:17:son:${Math.floor(Date.parse("2027-01-16T12:30:00Z") / 60_000)}`);
  // aynı an hafta kipinde: hafta kapandı → hatırlatma yok
  eq(reminderTargets({ ...base, closeRule: undefined, now: "2027-01-16T12:10:00Z", predictions }), []);

  // Pazar 17:40: son grup (TS–BJK 19:30) — Furkan'ın tek eksiği; kurallar haftasında jokeri yoksa notu
  const c = reminderTargets({ ...base, now: "2027-01-17T14:40:00Z", predictions, jokers: [], rulesFromWeek: 16 });
  eq(c.map((x) => [x.userId, x.missing, x.payload.body]), [
    ["u1", 1, "TS–BJK 19:30'da kapanıyor · jokerini seçmedin"],
    ["u2", 1, "TS–BJK 19:30'da kapanıyor · jokerini seçmedin"],
    ["u3", 1, "TS–BJK 19:30'da kapanıyor · jokerini seçmedin"],
  ]);
  // son grupta tahmini tam ama jokeri yok → "Son maç … · jokerini seçmedin"; önceki grupta yalnız joker eksiği gönderilmez
  const allIn = [0, 1, 2, 3].map((i) => full(1, i));
  eq(reminderTargets({ ...base, players: PLAYERS.slice(0, 1), now: "2027-01-17T14:40:00Z", predictions: allIn, jokers: [], rulesFromWeek: 16 })
    .map((x) => x.payload.body), ["Son maç 19:30'da kapanıyor · jokerini seçmedin"]);
  eq(reminderTargets({ ...base, players: PLAYERS.slice(0, 1), now: "2027-01-15T15:00:00Z", predictions: allIn, jokers: [], rulesFromWeek: 16 }), []);
  // sonucu girilen / damgalı maç yuvaya girmez; hepsi kapanınca yuva yok
  const deadlines = new Map([[17, null]]);
  const now0 = Date.parse("2027-01-15T10:00:00Z");
  eq(macSlots(fixtures, deadlines, [17], MAC30, new Set(["17:0"]), now0).map((x) => x.idxs), []);   // 24 sa dışında
  const stamped = fixtures.map((f) => f.idx === 0 ? { ...f, locked_at: "2027-01-15T09:00:00Z" } : f);
  eq(macSlots(stamped, deadlines, [17], MAC30, new Set(), Date.parse("2027-01-15T15:00:00Z")).map((x) => [x.tier, x.idxs]), [["24", [1, 2, 3]]],
    "Cuma maçı damgalı: ilk açık grup Cumartesi, 24 saatlik kademede");
  eq(reminderWeeks({ now: "2027-01-17T16:40:00Z", weeks, fixtures, results: [], closeRule: MAC30 }), [], "hepsi kapandı");
  // hafta kipi × dakika: kademe kapanışa göre kayar
  const h0 = reminderWeeks({ now: "2027-01-15T15:00:00Z", weeks, fixtures, closeRule: { mode: "hafta", beforeMin: 0 } });
  eq(h0.map((w) => [w.week, w.tier, w.closeMs]), [[17, "3", Date.parse("2027-01-15T17:00:00Z")]]);
  const h180 = reminderWeeks({ now: "2027-01-15T13:40:00Z", weeks, fixtures, closeRule: { mode: "hafta", beforeMin: 180 } });
  eq(h180.map((w) => [w.tier, w.closeMs]), [["son", Date.parse("2027-01-15T14:00:00Z")]]);
  eq(macReminderText("19:00'da", "3", 3, false), "3 maç 19:00'da kapanıyor");
});

Deno.test("program bildirimi mac kipinde: 'her maç 30 dk önce kapanıyor'; kapanış ilk maçın kapanışı", () => {
  const fixtures = wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z");
  const weeks = [{ week: 17, deadline: null, program_at: "2027-01-12T10:00:00Z" }];
  const t = programTargets({ now: "2027-01-12T10:05:00Z", weeks, fixtures, closeRule: MAC30 });
  eq(t.map((x) => [x.payload.body, x.closeAt]), [["17. hafta programı belli · ilk maç Cuma 20:00 · her maç 30 dk önce kapanıyor", "2027-01-15T16:30:00.000Z"]]);
  eq(programText(17, Date.parse("2027-01-15T17:00:00Z"), Date.parse("2027-01-15T17:00:00Z"), { mode: "mac", beforeMin: 0 }),
    "17. hafta programı belli · ilk maç Cuma 20:00 · her maç başlayınca kapanıyor");
  eq(programText(17, Date.parse("2027-01-15T17:00:00Z"), Date.parse("2027-01-15T15:00:00Z"), { mode: "hafta", beforeMin: 120 }),
    "17. hafta programı belli · ilk maç Cuma 20:00 · tahminler 18:00'de kapanıyor");
});

// ---------- 14. iş: admin yeniden açtı ----------
Deno.test("yeniden açılan maç: tahmini eksik olana tek bildirim 'Tahminler yeniden açıldı · 21:30'a kadar'; sessiz saat, tercih, anahtar; kademeler aynı", () => {
  // 17. hafta: ilk maç Cuma 20:00 → 19:00'da kapandı; 19:20'de admin 21:30'a kadar açtı (0. maç başlayınca, 20:00'de kapanır)
  const until = "2027-01-15T18:30:00Z";
  const fixtures: FixtureRow[] = wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z", "2027-01-16T16:00:00Z")
    .map((f, i) => ({ ...f, locked_at: "2027-01-15T16:00:00Z", reopen_until: i === 0 ? "2027-01-15T17:00:00Z" : until }));
  const weeks = [{ week: 17, deadline: null }];
  const now = "2027-01-15T16:20:00Z";
  const full = (pid: number, idx: number) => ({ player_id: pid, week: 17, idx, home: 1, away: 0 });
  const base = { now, players: PLAYERS, weeks, fixtures, results: [], prefs: [], predictions: [] as ReturnType<typeof full>[] };
  eq(reopenedWeeks(base).map((w) => [w.week, w.until, w.fixtures.length]), [[17, Date.parse(until), 3]]);
  // u1 hepsini girmiş → yok; ikinci oyuncunun yalnız 1. maçı eksik → 21:30; diğerleri 0. maç da eksik → 20:00
  const predictions = [full(1, 0), full(1, 1), full(1, 2), full(2, 0), full(2, 2)];
  const linked = PLAYERS.filter((p) => p.user_id);
  const t = reopenTargets({ ...base, predictions });
  eq(t.map((x) => x.userId), linked.slice(1).map((p) => p.user_id));
  eq([t[0].payload.body, t[0].payload.url, t[0].until], ["Tahminler yeniden açıldı · 21:30'a kadar", "./?hafta=17", "2027-01-15T18:30:00.000Z"]);
  eq(t[1]?.payload.body, "Tahminler yeniden açıldı · 20:00'ye kadar", "ilk biten eksik maçının saati");
  // en çok 1: 0. maç başlayıp düşünce ve aynı gün uzatılınca anahtar değişmez
  const later = fixtures.map((f) => f.idx ? { ...f, reopen_until: "2027-01-15T20:00:00Z" } : f);
  const t2 = reopenTargets({ ...base, predictions, now: "2027-01-15T17:30:00Z", fixtures: later });
  eq(t2[0].key, t[0].key);
  eq(reopenTargets({ ...base, predictions, now: "2027-01-15T17:30:00Z", fixtures: later, sentKeys: t.map((x) => x.key) }), []);
  ok(reopenKey("u", 17, Date.parse(until)) !== reopenKey("u", 17, Date.parse(until) + 86_400_000), "başka güne açmak yeni bildirim");
  // sessiz saat, tercih kapalı, abonelik yok, süre doldu, açılmamış
  const quiet = fixtures.map((f) => ({ ...f, reopen_until: "2027-01-16T12:00:00Z" }));
  eq(reopenTargets({ ...base, now: "2027-01-15T21:00:00Z", fixtures: quiet }), [], "00:00 İstanbul: bekler");
  eq(reopenTargets({ ...base, now: "2027-01-16T06:05:00Z", fixtures: quiet })[0].payload.body, "Tahminler yeniden açıldı · 15:00'e kadar", "sabah gider");
  eq(reopenTargets({ ...base, now: "2027-01-15T19:00:00Z", fixtures: quiet })[0].payload.body, "Tahminler yeniden açıldı · yarın 15:00'e kadar");
  eq(reopenTargets({ ...base, prefs: linked.map((p) => ({ user_id: p.user_id!, reminders: false })) }), []);
  eq(reopenTargets({ ...base, userIds: [] }), []);
  eq(reopenTargets({ ...base, now: until }), [], "süre doldu");
  eq(reopenTargets({ ...base, fixtures: fixtures.map((f) => ({ ...f, reopen_until: null })) }), []);
  // açıkken sonucu gelen ya da saati öne alınıp başlayan maç artık açık değil; admin başlamışları da açtıysa açık
  const res0 = [{ week: 17, idx: 1, home: 1, away: 0 }];
  const moved = fixtures.map((f) => f.idx === 2 ? { ...f, kickoff: "2027-01-15T16:10:00Z" } : f);
  eq(reopenedWeeks({ ...base, results: res0, fixtures: moved }).map((w) => w.fixtures.map((f) => f.idx)), [[0]]);
  eq(reopenedWeeks({ ...base, results: res0, fixtures: moved.map((f) => ({ ...f, reopen_started: true })) }).map((w) => w.fixtures.map((f) => f.idx)), [[0, 1, 2]]);
  // mevcut kademeler: kapanmış hafta hatırlatma üretmez; kilitli olmayan maçtaki reopen_until ayrıca bildirilmez
  eq(reminderTargets(base), []);
  eq(reopenTargets({ ...base, now: "2027-01-15T12:00:00Z", fixtures: fixtures.map((f) => ({ ...f, locked_at: null })) }), []);
});

Deno.test("geç son saat (hafta kipi): ilk maçlar kendi saatinde kapanır, her kapanış grubu kendi hatırlatmasını alır", () => {
  // ilk maç Cuma 20:00, diğerleri Cmt 16:00 ve Paz 21:00; son saat Pazar 19:00
  const f = wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z", "2027-01-17T18:00:00Z");
  const base = { players: PLAYERS.slice(0, 1), weeks: [{ week: 17, deadline: "2027-01-17T16:00:00Z" }], fixtures: f, results: [], predictions: [], prefs: [] };
  const sent: string[] = [], log: string[] = [];
  for (let t = Date.parse("2027-01-14T10:00:00Z"); t < Date.parse("2027-01-17T19:00:00Z"); t += 5 * 60_000) {
    const got = reminderTargets({ ...base, now: t, sentKeys: sent });
    eq(got.length > 0 && !reminderWeeks({ ...base, now: t }).some((w) => w.week === 17), false, "index.ts haftanın tahminlerini okur");
    for (const x of got) { sent.push(x.key); log.push(`${new Date(t).toISOString().slice(8, 16)} ${x.tier} ${x.payload.body}`); }
  }
  eq(log, [
    "14T17:00 24 İlk maç yarın 20:00'de kapanıyor · 3 maç eksik",
    "15T14:00 3 H17-0–A17-0 20:00'de kapanıyor",
    "15T16:00 son Son çağrı · H17-0–A17-0 20:00'de kapanıyor",
    "16T10:00 3 H17-1–A17-1 16:00'da kapanıyor",
    "16T12:00 son Son çağrı · H17-1–A17-1 16:00'da kapanıyor",
    "17T13:00 3 H17-2–A17-2 19:00'da kapanıyor",
    "17T15:00 son Son çağrı · H17-2–A17-2 19:00'da kapanıyor",
  ]);
  // erken son saat: hafta tek seferde kapanır, eski metin
  eq(reminderTargets({ ...base, now: "2027-01-15T13:30:00Z", weeks: [{ week: 17, deadline: "2027-01-15T15:00:00Z" }] }).map((x) => x.payload.body),
    ["Tahminler 18:00'de kapanıyor · 3 maç eksik"]);
});

Deno.test("geç son saatli haftada başlamış ve tek başına kapatılmış maç eksik sayılmaz", () => {
  const f: FixtureRow[] = wk(17, "2027-01-15T17:00:00Z", "2027-01-16T13:00:00Z", "2027-01-17T13:00:00Z");
  f[2] = { ...f[2], locked_at: "2027-01-15T10:00:00Z" };
  const t = reminderTargets({ now: "2027-01-16T10:30:00Z", players: PLAYERS.slice(0, 1), weeks: [{ week: 17, deadline: "2027-01-16T12:00:00Z" }], fixtures: f,
    results: [], predictions: [], prefs: [] });
  eq(t.map((x) => [x.tier, x.missing, x.payload.body]), [["3", 1, "H17-1–A17-1 15:00'te kapanıyor"]]);
});

Deno.test("yönelme eki: 21:30'a, 20:00'ye, 19:45'e", () => {
  eq(["2027-01-15T18:30:00Z", "2027-01-15T17:00:00Z", "2027-01-15T16:45:00Z", "2027-01-15T15:06:00Z"].map((x) => istanbulHMTo(x)), ["21:30'a", "20:00'ye", "19:45'e", "18:06'ya"]);
});
