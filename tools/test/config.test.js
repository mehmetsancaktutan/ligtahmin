// Demo / Supabase seçimi, haftalık kilit (6. tur), push yardımcıları.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickMode, loginEmail, PLAYER_LOGIN, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "../../js/config.js";
import {
  isLocked, canSeePrediction, nextLock, kickoffWeek, weekCloseAt, isWeekClosed, weekCloseInfo, weekVisible, tentativeCloseMs,
} from "../../js/lock.js";
import { emptyModel } from "../../js/legacy.js";
import { baseFixtures } from "../../js/store.js";
import { urlBase64ToUint8Array, platformInfo } from "../../js/push.js";
import { PLAYERS, ADMIN } from "../../js/data.js";

const URL_OK = "https://abcdefghijklmnop.supabase.co";
const KEY_OK = "sb_publishable_AbCdEf0123456789_xyz";

test("config: URL ve anahtar boşsa demo", () => {
  assert.equal(pickMode({ url: "", key: "" }), "demo");
  // depodaki config.js: gerçek proje yazılıysa supabase, boşsa demo; ?demo her zaman demo
  assert.equal(pickMode(), SUPABASE_URL || SUPABASE_PUBLISHABLE_KEY ? "supabase" : "demo");
  assert.equal(pickMode({ search: "?demo" }), "demo");
});

test("config: doluysa supabase; ?demo varsa yine demo", () => {
  assert.equal(pickMode({ url: URL_OK, key: KEY_OK, search: "" }), "supabase");
  assert.equal(pickMode({ url: URL_OK + "/", key: KEY_OK, search: "?hafta=3" }), "supabase");
  assert.equal(pickMode({ url: URL_OK, key: KEY_OK, search: "?demo" }), "demo");
  assert.equal(pickMode({ url: URL_OK, key: KEY_OK, search: "?x=1&demo=1" }), "demo");
});

test("config: yalnız publishable anahtar ve *.supabase.co kabul edilir", () => {
  assert.equal(pickMode({ url: URL_OK, key: "sb_" + "secret_AbCdEf0123456789" }), "demo");
  assert.equal(pickMode({ url: URL_OK, key: "eyJhbGciOiJIUzI1NiJ9.e30.x" }), "demo");
  assert.equal(pickMode({ url: "http://abc.supabase.co", key: KEY_OK }), "demo");
  assert.equal(pickMode({ url: "https://evil.example.com", key: KEY_OK }), "demo");
});

test("config: giriş adları sözleşmeyle aynı, e-posta alanı sabit", () => {
  assert.deepEqual(Object.keys(PLAYER_LOGIN), [...PLAYERS]);
  assert.deepEqual(Object.values(PLAYER_LOGIN), ["batuhan", "bora", "furkan", "ahmet", "ridvan", "emre", "samet"]);
  assert.equal(loginEmail("ridvan"), "ridvan@akd.example.com");
});

function withKickoffs(map) {
  const m = emptyModel();
  m.fixtures = baseFixtures();
  for (const [k, iso] of Object.entries(map)) {
    const [w, i] = k.split(":").map(Number);
    m.fixtures[w][i].kickoff = iso;
  }
  return m;
}

test("kilit (6. tur): haftanın ilk maçından 1 saat önce haftanın BÜTÜN maçları kilitlenir", () => {
  const m = withKickoffs({ "15:0": "2026-12-11T17:00:00Z", "15:1": "2026-12-13T13:00:00Z" });
  assert.equal(weekCloseAt(m, 15), Date.parse("2026-12-11T16:00:00Z"));
  const before = Date.parse("2026-12-11T15:59:59Z");
  const at = Date.parse("2026-12-11T16:00:00Z");
  for (let i = 0; i < 9; i++) {
    assert.equal(isLocked(m, 15, i, before), false, `açık ${i}`);
    assert.equal(isLocked(m, 15, i, at), true, `kapalı ${i}`);   // saati bilinmeyen maç (2..8) da
  }
  assert.equal(isWeekClosed(m, 15, before), false);
  assert.equal(isWeekClosed(m, 15, at), true);
  // başka hafta etkilenmez
  assert.equal(isLocked(m, 16, 0, at), false);
  assert.equal(weekCloseAt(m, 16), null, "kickoff yok, son saat yok → kapanış yok");
  // sonuç satırı yine o maçı kilitler (kapanıştan önce de)
  m.results[15] = { 2: { home: 1, away: null } };
  assert.equal(isLocked(m, 15, 2, before), true);
  assert.equal(isLocked(m, 15, 3, before), false);
});

test("kilit: ertelenen maç kapanış hesabına girmez ama haftayla birlikte kilitlenir", () => {
  const m = withKickoffs({ "15:0": "2026-12-11T17:00:00Z", "15:1": "2026-12-13T13:00:00Z" });
  m.fixtures[15][0].status = "PST";
  assert.equal(weekCloseAt(m, 15), Date.parse("2026-12-13T12:00:00Z"), "ertelenen Cuma maçı sayılmaz");
  assert.equal(isLocked(m, 15, 0, Date.parse("2026-12-12T09:00:00Z")), false, "eski saati geçmiş olsa da hafta kapanmadan açık");
  assert.equal(isLocked(m, 15, 0, Date.parse("2026-12-13T12:00:00Z")), true, "hafta kapanınca o da kilitli");
  for (const st of ["CANC", "Match Postponed", "Match Cancelled"]) {
    m.fixtures[15][0].status = st;
    assert.equal(weekCloseAt(m, 15), Date.parse("2026-12-13T12:00:00Z"), st);
  }
  m.fixtures[15][0].status = "FT";
  assert.equal(weekCloseAt(m, 15), Date.parse("2026-12-11T16:00:00Z"));
  // haftanın bütün maçları ertelendiyse kapanış yok (yalnız son saat / sonuç kilitler)
  for (let i = 0; i < 9; i++) m.fixtures[15][i].status = "PST";
  assert.equal(weekCloseAt(m, 15), null);
});

test("kilit: admin son saati kapanışın kendisi — kuraldan erken de olur geç de; başlayan maç kendi saatinde kilitlenir (14. iş)", () => {
  const m = withKickoffs({ "15:0": "2026-12-11T17:00:00Z" });
  m.deadlines[15] = "2026-12-10T20:00:00.000Z";
  assert.equal(weekCloseAt(m, 15), Date.parse("2026-12-10T20:00:00Z"));
  assert.equal(weekCloseInfo(m, 15, 0).source, "deadline");
  assert.equal(isLocked(m, 15, 4, Date.parse("2026-12-10T20:00:00Z")), true);
  m.deadlines[15] = "2026-12-11T18:00:00.000Z";
  assert.equal(weekCloseAt(m, 15), Date.parse("2026-12-11T18:00:00Z"), "geç son saat geçerli");
  // maçlar ayrı kapanıyor: önce ilk maçın kendi saati, o kilitlenince son saat
  const a = weekCloseInfo(m, 15, 0), b = weekCloseInfo(m, 15, Date.parse("2026-12-11T17:30:00Z"));
  assert.deepEqual([a.source, a.at, a.mode], ["kickoff", "2026-12-11T17:00:00.000Z", "mac"]);
  assert.deepEqual([b.source, b.at, b.mode], ["deadline", "2026-12-11T18:00:00.000Z", undefined]);
  assert.equal(isLocked(m, 15, 4, Date.parse("2026-12-11T17:30:00Z")), false, "diğer maçlar son saate kadar açık");
  assert.equal(isLocked(m, 15, 0, Date.parse("2026-12-11T17:00:00Z") - 1), false);
  assert.equal(isLocked(m, 15, 0, Date.parse("2026-12-11T17:00:00Z")), true, "başlamış maç açık kalmaz");
  // kickoff yoksa yalnız son saat (eski davranış)
  const n = withKickoffs({});
  n.deadlines[15] = "2026-12-12T08:00:00.000Z";
  assert.equal(isLocked(n, 15, 1, Date.parse("2026-12-12T07:59:00Z")), false);
  assert.equal(isLocked(n, 15, 1, Date.parse("2026-12-12T08:00:00Z")), true);
});

test("kilit: saati kesin olmayan hafta — ilk tentatif günün 2 gün öncesi 19:00 (İstanbul) ile kesin kickoff − 1 saatin erkeni", () => {
  // TheSportsDB yer tutucusu: hepsi Pazar 17 Ocak 12:00 UTC (15:00 İstanbul) → Cuma 15 Ocak 19:00 İstanbul = 16:00 UTC
  const m = withKickoffs({});
  for (let i = 0; i < 9; i++) { m.fixtures[17][i].kickoff = "2027-01-17T12:00:00.000Z"; m.fixtures[17][i].tentative = true; }
  assert.equal(weekCloseAt(m, 17), Date.parse("2027-01-15T16:00:00Z"));
  const info = weekCloseInfo(m, 17, Date.parse("2027-01-15T14:00:00Z"));
  assert.deepEqual({ ...info, left: info.left }, {
    at: "2027-01-15T16:00:00.000Z", closed: false, left: 2 * 3600e3, source: "tentative", tentative: true, firstKickoff: null,
  });
  // İstanbul günü UTC gününden farklıysa (Pazar 00:30 İstanbul = Cumartesi 21:30 UTC) İstanbul günü esas
  m.fixtures[17][3].kickoff = "2027-01-16T21:30:00.000Z";
  assert.equal(weekCloseAt(m, 17), Date.parse("2027-01-15T16:00:00Z"));
  // kesin bir maç (Cuma 20:00 İstanbul) daha erken kapatır: 19:00 İstanbul
  m.fixtures[17][0].kickoff = "2027-01-15T17:00:00.000Z";
  m.fixtures[17][0].tentative = false;
  assert.equal(weekCloseAt(m, 17), Date.parse("2027-01-15T16:00:00Z"));
  m.fixtures[17][0].kickoff = "2027-01-15T15:30:00.000Z";
  assert.equal(weekCloseAt(m, 17), Date.parse("2027-01-15T14:30:00Z"));
  assert.equal(weekCloseInfo(m, 17, 0).source, "kickoff");
  // kesin maç Pazartesi ise tentatif tahmin (Cuma 19:00) geçerli
  m.fixtures[17][0].kickoff = "2027-01-18T17:00:00.000Z";
  assert.equal(weekCloseAt(m, 17), Date.parse("2027-01-15T16:00:00Z"));
  // admin son saati koyduysa tentatif tahmin yerine o
  m.deadlines[17] = "2027-01-16T10:00:00.000Z";
  assert.equal(weekCloseAt(m, 17), Date.parse("2027-01-16T10:00:00Z"));
  assert.equal(tentativeCloseMs(Date.parse("2027-01-17T12:00:00Z")), Date.parse("2027-01-15T16:00:00Z"));
});

test("kilit: kapanmış hafta saat değişse de kapalı kalır (kilit damgası); sonuç silinse de", () => {
  const m = withKickoffs({ "15:0": "2026-12-11T17:00:00Z" });
  const now = Date.parse("2026-12-11T16:30:00Z");
  assert.equal(isWeekClosed(m, 15, now), true);
  // sunucu kapanışta damgaladı, sonra maç ertelendi: kickoff 3 gün ileri
  for (let i = 0; i < 9; i++) m.fixtures[15][i].lockedAt = "2026-12-11T16:00:00.000Z";
  m.fixtures[15][0].kickoff = "2026-12-14T17:00:00.000Z";
  assert.equal(isWeekClosed(m, 15, now), true);
  assert.equal(weekCloseInfo(m, 15, now).source, "stamp");
  for (let i = 0; i < 9; i++) assert.equal(isLocked(m, 15, i, now), true);
  // tek maçlık damga (ör. yanlışlıkla girilip silinen sonuç) yalnız o maçı kilitler
  const n = withKickoffs({ "16:0": "2026-12-18T17:00:00Z" });
  n.fixtures[16][3].lockedAt = "2026-12-12T08:00:00.000Z";
  const t = Date.parse("2026-12-12T09:00:00Z");
  assert.equal(isLocked(n, 16, 3, t), true);
  assert.equal(isLocked(n, 16, 4, t), false);
  assert.equal(isWeekClosed(n, 16, t), false);
});

test("kilit: başkasının tahmini hafta kapanmadan görünmez, kapanınca hepsi; admin bayrağı hepsini gösterir", () => {
  const m = withKickoffs({ "15:0": "2026-12-11T17:00:00Z", "15:1": "2026-12-13T13:00:00Z" });
  const open = Date.parse("2026-12-11T15:00:00Z");
  const closed = Date.parse("2026-12-11T16:00:00Z");
  assert.equal(canSeePrediction(m, "Bora", "Emre", 15, 1, open), false);
  assert.equal(canSeePrediction(m, "Bora", "Emre", 15, 1, closed), true, "Pazar maçı da (hafta bazında)");
  assert.equal(weekVisible(m, 15, open), false);
  assert.equal(weekVisible(m, 15, closed), true);
  assert.equal(canSeePrediction(m, "Bora", "Bora", 15, 1, open), true);
  assert.equal(canSeePrediction(m, ADMIN, "Emre", 15, 1, open), true);
  assert.equal(canSeePrediction(m, "Bora", "Emre", 15, 1, open, true), true);
});

test("kilit: sıradaki kilit = haftanın kapanışı; başlama saatine göre açılış haftası", () => {
  const now = Date.parse("2026-12-11T09:00:00Z");
  const m = withKickoffs({
    "15:0": "2026-12-11T17:00:00Z", "15:1": "2026-12-13T13:00:00Z", "15:2": "2026-12-12T10:30:00Z",
    "14:0": "2026-12-05T10:30:00Z",
  });
  assert.deepEqual(nextLock(m, 15, now), { at: "2026-12-11T16:00:00.000Z", started: false });
  m.results[15] = { 4: { home: 1, away: 0 } };
  assert.deepEqual(nextLock(m, 15, now), { at: "2026-12-11T16:00:00.000Z", started: true });
  delete m.results[15];
  assert.equal(nextLock(m, 15, Date.parse("2026-12-11T16:00:00Z")), null, "kapandı");
  assert.equal(nextLock(m, 16, now), null);
  // tentatif hafta da kapanış saatini verir
  m.fixtures[16][0].kickoff = "2026-12-20T12:00:00.000Z";
  m.fixtures[16][0].tentative = true;
  assert.deepEqual(nextLock(m, 16, now), { at: "2026-12-18T16:00:00.000Z", started: false });
  m.fixtures[16][0].kickoff = null;
  m.fixtures[16][0].tentative = false;
  const k = Date.parse("2026-12-12T09:00:00Z");
  for (let w = 1; w <= 14; w++) m.results[w] = Object.fromEntries([...Array(9).keys()].map((i) => [i, { home: 1, away: 0 }]));
  m.results[3] = { 0: { home: 1, away: 1 } };      // 3. hafta: 8 maç eksik ama saatleri bilinmiyor -> açık sayılır
  assert.equal(kickoffWeek(m, k), 3);
  m.results[3] = Object.fromEntries([...Array(8).keys()].map((i) => [i, { home: 1, away: 0 }]));   // tek ertelenen maç haftayı çekmez
  assert.equal(kickoffWeek(m, k), 15);
  assert.equal(kickoffWeek(emptyModel(), k), null);
});

test("push: VAPID anahtarı base64url -> 65 bayt", () => {
  const key = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
  const u = urlBase64ToUint8Array(key);
  assert.equal(u.length, 65);
  assert.equal(u[0], 4);
  assert.equal(urlBase64ToUint8Array("<img>"), null);
  assert.equal(urlBase64ToUint8Array(null), null);
});

test("push: iPhone'da ana ekrana eklenmeden bildirim olmaz; Android'de gerekmez", () => {
  const ios = platformInfo({ navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15", standalone: false, serviceWorker: {} }, PushManager: {}, Notification: { permission: "default" } });
  assert.equal(ios.ios, true);
  assert.equal(ios.needsInstallForPush, true);
  const iosApp = platformInfo({ navigator: { userAgent: "iPhone", standalone: true, serviceWorker: {} }, PushManager: {}, Notification: { permission: "default" } });
  assert.equal(iosApp.needsInstallForPush, false);
  const android = platformInfo({ navigator: { userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/150", serviceWorker: {} }, PushManager: {}, Notification: { permission: "granted" }, matchMedia: () => ({ matches: false }) });
  assert.equal(android.android, true);
  assert.equal(android.needsInstallForPush, false);
  assert.equal(android.pushSupported, true);
  assert.equal(android.permission, "granted");
  const old = platformInfo({ navigator: { userAgent: "x" } });
  assert.equal(old.pushSupported, false);
  assert.equal(old.permission, "unsupported");
});
