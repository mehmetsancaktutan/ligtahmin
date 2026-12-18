// Demo deposu: kilit, kalıcılık, sıfırlama; yedek deposu: salt okunur.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoStore, createBackupStore, DEMO_KEY } from "../../js/store-demo.js";
import { buildSeedRecord } from "../../js/demo-seed.js";
import { isLocked } from "../../js/lock.js";

const BEFORE = Date.parse("2026-12-11T12:00:00Z");   // 15. hafta açık (ilk maç 11 Ara 17:00 UTC)
const AFTER = Date.parse("2026-12-11T16:00:00Z") + 1; // 15. hafta kapandı (ilk maçtan 1 saat önce)

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    raw: m,
  };
}

test("demo: kapanmış haftaya tahmin yazılamaz", async () => {
  const store = createDemoStore({ storage: null, now: () => BEFORE });
  await assert.rejects(store.savePredictions("Bora", 3, { 0: { home: 1, away: 0 } }), { code: "LOCKED" });
});

test("demo: gerçek skoru girilmiş maça tahmin yazılamaz (son saat olmasa da)", async () => {
  const store = createDemoStore({ storage: null, now: () => BEFORE });
  await store.saveResults(20, { 2: { home: 1, away: null } });
  await assert.rejects(store.savePredictions("Emre", 20, { 2: { home: 1, away: 0 } }), { code: "LOCKED" });
  // aynı haftanın başka maçı açık
  await store.savePredictions("Emre", 20, { 3: { home: 1, away: 0 } });
  const m = await store.load();
  assert.deepEqual({ ...m.predictions.Emre[20][3] }, { home: 1, away: 0 });
});

test("demo: toplu kayıt ya hep ya hiç — kilitli maç varsa hiçbiri yazılmaz", async () => {
  const store = createDemoStore({ storage: null, now: () => BEFORE });
  await store.saveResults(21, { 0: { home: 0, away: 0 } });
  await assert.rejects(store.savePredictions("Ahmet", 21, { 0: { home: 1, away: 1 }, 1: { home: 2, away: 2 } }), { code: "LOCKED" });
  const m = await store.load();
  assert.equal(m.predictions.Ahmet[21], undefined);
});

test("demo: kapanış anı gelince açık hafta kilitlenir; silme de reddedilir", async () => {
  let now = BEFORE;
  const store = createDemoStore({ storage: null, now: () => now });
  await store.savePredictions("Samet", 15, { 8: { home: 2, away: 2 } });
  now = AFTER;
  const m = await store.load();
  assert.equal(isLocked(m, 15, 8, now), true);
  await assert.rejects(store.savePredictions("Samet", 15, { 8: { home: 3, away: 2 } }), { code: "LOCKED" });
  await assert.rejects(store.savePredictions("Samet", 15, { 8: null }), { code: "LOCKED" });
  assert.deepEqual({ ...(await store.load()).predictions.Samet[15][8] }, { home: 2, away: 2 });
});

test("demo: geçersiz girdiler reddedilir", async () => {
  const store = createDemoStore({ storage: null, now: () => BEFORE });
  await assert.rejects(store.savePredictions("Mallory", 16, { 0: { home: 1, away: 1 } }), { code: "INVALID" });
  await assert.rejects(store.savePredictions("Bora", 35, { 0: { home: 1, away: 1 } }), { code: "INVALID" });
  await assert.rejects(store.savePredictions("Bora", 16, { 9: { home: 1, away: 1 } }), { code: "INVALID" });
  await assert.rejects(store.savePredictions("Bora", 16, { 0: { home: "1", away: 1 } }), { code: "INVALID" });
  await assert.rejects(store.savePredictions("Bora", 16, { 0: { home: -1, away: 1 } }), { code: "INVALID" });
  await assert.rejects(store.setDeadline(16, "yarın"), { code: "INVALID" });
});

test("demo: değişiklikler depoda kalır, sıfırlama örnek veriye döner", async () => {
  const storage = memoryStorage();
  const a = createDemoStore({ storage, now: () => BEFORE });
  await a.savePredictions("Bora", 16, { 4: { home: 3, away: 1 } });
  assert.ok(storage.raw.has(DEMO_KEY));
  const b = createDemoStore({ storage, now: () => BEFORE });
  assert.deepEqual({ ...(await b.load()).predictions.Bora[16][4] }, { home: 3, away: 1 });
  await b.reset();
  assert.equal((await b.load()).predictions.Bora[16], undefined);
});

test("demo: bozuk depo kaydı örnek veriyle değişir, çökmez", async () => {
  const storage = memoryStorage();
  storage.setItem(DEMO_KEY, "{bozuk");
  const store = createDemoStore({ storage, now: () => BEFORE });
  const m = await store.load();
  assert.ok(m.results[1]);
});

test("demo: load kopya döner (dışarıdan değiştirilemez)", async () => {
  const store = createDemoStore({ storage: null, now: () => BEFORE });
  const m = await store.load();
  m.results[1][0] = { home: 99, away: 99 };
  assert.notDeepEqual({ ...(await store.load()).results[1][0] }, { home: 99, away: 99 });
});

test("yedek: salt okunur, yazma reddedilir, eski biçimde geri verilebilir", async () => {
  const rec = buildSeedRecord();
  const store = createBackupStore(rec, "yedek.json");
  assert.equal(store.readOnly, true);
  await assert.rejects(store.savePredictions("Bora", 16, { 0: { home: 1, away: 1 } }), { code: "READ_ONLY" });
  await assert.rejects(store.saveResults(16, { 0: { home: 1, away: 1 } }), { code: "READ_ONLY" });
  await assert.rejects(store.setDeadline(16, null), { code: "READ_ONLY" });
  const out = await store.exportLegacy();
  assert.deepEqual(out.Bora, rec.Bora);
  assert.deepEqual(out.__RESULTS__, rec.__RESULTS__);
});

test("demo: geçerli ama bozuk kayıt (null, [], {}) örnek veriyle baştan kurulur", async () => {
  for (const bad of ["null", "[]", "{}", '"metin"']) {
    const storage = memoryStorage();
    storage.setItem(DEMO_KEY, bad);
    const store = createDemoStore({ storage, now: () => BEFORE });
    const model = await store.load();
    assert.ok(Object.keys(model.predictions).length > 0, `${bad}: tahminler var`);
    assert.ok(Object.keys(model.results).length > 0, `${bad}: sonuçlar var`);
  }
});

test("yedek deposu düşmanca __POINTS__ ile açılır", async () => {
  const store = createBackupStore(JSON.parse('{"Batuhan":{"1":{"0":{"home":1,"away":1}}},"__POINTS__":{"Batuhan":{"1":{"toString":1}}}}'));
  const model = await store.load();
  assert.equal(model.predictions.Batuhan[1][0].home, 1);
  assert.equal(store.report.stalePoints.length, 1);
});

// ---------- 2. tur: demo deposunun yeni alanları ----------
import { legacyPayload } from "../../js/store.js";
import { fromLegacy } from "../../js/legacy.js";

test("demo: maç saatleri, durum ve sonuç kaynağı modele gelir", async () => {
  const store = createDemoStore({ storage: null, now: () => BEFORE });
  const m = await store.load();
  assert.equal(m.fixtures[15][5].kickoff, "2026-12-11T17:00:00.000Z", "gerçek program: Çorum–Amed Cuma");
  assert.equal(m.fixtures[1][0].home, "Galatasaray");
  assert.equal(m.fixtures[1][0].status, "FT");
  assert.deepEqual({ ...m.results[1][0] }, { home: 2, away: 2 }, "gerçek sonuç: Galatasaray 2–2 Çorum");
  assert.equal(m.fixtures[17][0].tentative, true, "TheSportsDB yer tutucusu: saat kesin değil");
  assert.equal(m.results[15], undefined, "şimdiden sonra biten maç sonuçsuz");
  assert.equal(m.resultSource[1][0], "legacy");
  assert.equal(m.resultSource[14][0], "api");
  assert.equal(m.resultSource[13][2], "admin");
});

test("demo: haftanın ilk maçından 1 saat önce haftanın bütün maçları kilitlenir (son saat olmadan)", async () => {
  const close = Date.parse("2026-12-11T16:00:00Z");    // 15. haftanın ilk maçı (15/5) 17:00 UTC
  let now = close - 60000;
  const store = createDemoStore({ storage: null, now: () => now });
  await store.savePredictions("Bora", 15, { 8: { home: 1, away: 0 } });   // Pazartesi maçı, kapanıştan önce
  now = close;
  await assert.rejects(store.savePredictions("Bora", 15, { 8: { home: 2, away: 0 } }), { code: "LOCKED" });
  await assert.rejects(store.savePredictions("Bora", 15, { 0: { home: 1, away: 0 } }), { code: "LOCKED" });
  await store.savePredictions("Bora", 16, { 0: { home: 1, away: 0 } });   // sonraki hafta açık
});

test("demo: admin sonucu 'Elle' olur; çakışma listelenir, API kabul edilince kalkar", async () => {
  const storage = memoryStorage();
  const store = createDemoStore({ storage, now: () => BEFORE });
  const c = await store.conflicts();
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].week, c[0].idx, c[0].source], [13, 2, "admin"]);
  await store.acceptApi(13, 2);
  assert.equal((await store.conflicts()).length, 0);
  let m = await store.load();
  assert.equal(m.resultSource[13][2], "api");
  assert.deepEqual({ ...m.results[13][2] }, { home: c[0].api_home, away: c[0].api_away });
  await store.saveResults(20, { 0: { home: 2, away: 2 } });
  m = await store.load();
  assert.equal(m.resultSource[20][0], "admin");
  // kaynak etiketi yeniden açılışta korunur
  const again = createDemoStore({ storage, now: () => BEFORE });
  assert.equal((await again.load()).resultSource[13][2], "api");
});

test("demo: eski veriyi aktar var olanın üstüne yazmaz, tekrar çalıştırınca bir şey eklemez", async () => {
  const store = createDemoStore({ storage: null, now: () => BEFORE });
  const rec = buildSeedRecord();
  rec.Bora["20"] = { 0: { home: 4, away: 4 } };
  rec.__RESULTS__["20"] = { 1: { home: 0, away: 3 } };
  rec.Bora["1"]["0"] = { home: 9, away: 9 };        // var olanla çakışan: yazılmamalı
  const { preds, res } = legacyPayload(fromLegacy(rec).model);
  const before = (await store.load()).predictions.Bora[1][0];
  const r1 = await store.importLegacy(preds, res);
  assert.equal(r1.predictions_inserted, 1);
  // 20. hafta henüz oynanmadı: sonucu aktarılmaz (SQL import_legacy ile aynı)
  assert.equal(r1.results_inserted, 0);
  assert.ok(r1.skipped.some((x) => x.reason === "maç henüz oynanmadı"));
  assert.equal(r1.predictions_existing, preds.length - 1);
  const m = await store.load();
  assert.deepEqual({ ...m.predictions.Bora[1][0] }, { ...before });
  assert.equal(m.results[20]?.[1], undefined);
  const r2 = await store.importLegacy(preds, res);
  assert.equal(r2.predictions_inserted + r2.results_inserted, 0);
  const bad = await store.importLegacy([{ player: "Mallory", week: 1, idx: 0, home: 1, away: 1 }, { player: "Bora", week: 1, idx: 0, home: "<img>", away: 1 }], [{ week: 99, idx: 0, home: 1, away: 1 }]);
  assert.equal(bad.skipped.length, 3);
});

test("demo: bildirim tercihleri ve sahte abonelik ağsız; deneme bildirimi gönderilmez", async () => {
  const storage = memoryStorage();
  const store = createDemoStore({ storage, now: () => BEFORE });
  assert.equal(await store.session(), null);
  assert.equal(await store.vapidKey(), null);
  await store.setPrefs({ reminders: false, results: true });
  const again = createDemoStore({ storage, now: () => BEFORE });
  assert.deepEqual(await again.prefs(), { reminders: false, results: true });
  assert.deepEqual(await store.sendTestPush(), { sent: 0, demo: true });
  await assert.rejects(store.changePassword("kisa"), { code: "INVALID" });
  const st = await store.syncStatus();
  assert.equal(st.length, 1);
  assert.ok(st[0].pending_results >= 0);
});

test("demo: davet taklidi — kod üretilir, durum 'bekliyor' olur; demoda davetle giriş yok", async () => {
  const { createDemoStore, DEMO_UNLINKED } = await import("../../js/store-demo.js");
  const store = createDemoStore({ storage: null, now: () => Date.parse("2026-12-12T09:00:00Z") });
  const st0 = await store.inviteStatus();
  assert.equal(st0.length, 8);
  assert.equal(st0.at(-1).admin, true);
  for (const r of st0.slice(0, 7)) assert.equal(r.linked, !DEMO_UNLINKED.includes(r.player), r.player);
  assert.ok(st0.every((r) => !r.pending));
  const code = await store.createInvite({ player: "Emre" });
  assert.match(code, /^AKD-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
  const emre = (await store.inviteStatus()).find((r) => r.player === "Emre");
  assert.deepEqual(emre, { player: "Emre", admin: false, linked: false, pending: true, expiresAt: "2026-12-19T09:00:00.000Z" });
  await store.createInvite({ admin: true });
  assert.equal((await store.inviteStatus()).at(-1).pending, true);
  await assert.rejects(store.createInvite({ player: "Mallory" }), { code: "INVALID" });
  await assert.rejects(store.claimInvite(code, "uzun-sifre"), { code: "UNSUPPORTED" });
});

test("davet kodu biçimi ön yüzde ve Edge Function'da aynı (alfabe, standart biçim); paylaşım metni", async () => {
  const { normalizeInviteCode, INVITE_ALPHABET, inviteShareText, passwordProblem } = await import("../../js/store.js");
  const { readFileSync } = await import("node:fs");
  const ts = readFileSync(new URL("../../supabase/functions/davet/logic.ts", import.meta.url), "utf8");
  const sql = readFileSync(new URL("../../supabase/60_invite.sql", import.meta.url), "utf8");
  assert.equal(ts.match(/CODE_ALPHABET = "([^"]+)"/)[1], INVITE_ALPHABET);
  assert.equal(sql.match(/alphabet constant text := '([^']+)'/)[1], INVITE_ALPHABET);
  for (const ch of "0O1IL") assert.ok(!INVITE_ALPHABET.includes(ch));
  assert.equal(normalizeInviteCode(" akd xk7m 9pqr "), "AKD-XK7M-9PQR");
  assert.equal(normalizeInviteCode("XK7M9PQR"), "AKD-XK7M-9PQR");
  for (const bad of ["AKD-0K7M-9PQR", "AKD-XK7M-9PQ", "ABC-XK7M-9PQR", null, 5]) assert.equal(normalizeInviteCode(bad), null, String(bad));
  assert.equal(passwordProblem("1234567"), "Şifre en az 8 karakter olmalı.");
  assert.equal(passwordProblem("12345678"), null);
  // düşmanca durum satırları atlanır (yalnız bilinen oyuncu adları ve "Admin")
  const { normalizeInviteStatus } = await import("../../js/store.js");
  const st = normalizeInviteStatus([{ player_id: 1, name: "<img src=x onerror=alert(1)>", linked: true },
    { player_id: 2, name: "Bora", linked: "evet", pending: 1, expires_at: "bozuk" }, null, "x", { player_id: 9, name: "__proto__" }]);
  assert.deepEqual(st, [{ player: "Bora", admin: false, linked: false, pending: false, expiresAt: null }]);
  assert.equal(inviteShareText("https://ornek.github.io/tahmin/", "AKD-XK7M-9PQR"),
    "Süper Lig Tahmin'e katıl: https://ornek.github.io/tahmin/\nDavet kodun: AKD-XK7M-9PQR (7 gün geçerli)");
});
