// 13. iş (Mehmet, 18 Ara): admin'den tahmin kapanışı ayarı — close_mode ("hafta" | "mac") ve close_before_min
// (0/15/30/60/120/180). lock.js iki kip × dakikalar, tentatif, ertelenen, son saat, damga (geriye dönük kilit açmama),
// joker ve görünürlük, ayar doğrulama/kalıcılık (demo, eski biçim, Supabase ayar satırları), arayüz metinleri.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { emptyModel, fromLegacy, toLegacy } from "../../js/legacy.js";
import { baseFixtures, applySetting, settingProblem, SETTING_KEYS, settingFields } from "../../js/store.js";
import { settingsFrom } from "../../js/store-supabase.js";
import { dict } from "../../js/util.js";
import {
  closeRule, closeRuleText, closeRuleShort, weekCloseAt, matchCloseAt, isLocked, isWeekClosed, weekCloseInfo, weekVisible,
  canSeePrediction, canSeeJoker, jokerProblem, stampLocks, nextLock, tentativeCloseMs, CLOSE_BEFORE_OPTIONS,
} from "../../js/lock.js";
import { closeText } from "../../js/ui/lig.js";
import { rulesList } from "../../js/ui/settings.js";
import { closePreviewText, previewCloseModel, closeImpact, closeImpactText } from "../../js/ui/admin.js";
import { matchCloseNote } from "../../js/ui/predict.js";
import { createDemoStore } from "../../js/store-demo.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIN = 60000, H = 3600000;
const T0 = Date.parse("2027-01-16T16:00:00Z");   // 17. haftanın ilk maçı: Cumartesi 19:00 İstanbul
const KO = [0, 3, 3, 24, 24, 26, 48, 48, 51].map((h) => T0 + h * H);

function model(settings = {}) {
  const m = emptyModel();
  m.fixtures = baseFixtures();
  for (let i = 0; i < 9; i++) m.fixtures[17][i].kickoff = new Date(KO[i]).toISOString();
  m.settings = { rulesFromWeek: 16, ...settings };
  return m;
}
const pred = (m, p, w, i, h, a) => { ((m.predictions[p] ??= dict())[w] ??= dict())[i] = { home: h, away: a }; };

test("closeRule: varsayılan hafta/60; geçersiz ayar varsayılana döner; seçenekler 0/15/30/60/120/180", () => {
  assert.deepEqual(closeRule(model()), { mode: "hafta", beforeMin: 60, beforeMs: H });
  assert.deepEqual(closeRule(model({ closeMode: "mac", closeBeforeMin: 30 })), { mode: "mac", beforeMin: 30, beforeMs: 30 * MIN });
  for (const bad of [{ closeMode: "MAC" }, { closeBeforeMin: 45 }, { closeBeforeMin: "60" }, { closeBeforeMin: -15 }, { closeMode: null }]) {
    const r = closeRule(model(bad));
    assert.equal(r.mode, "hafta");
    assert.equal(r.beforeMin, 60);
  }
  assert.deepEqual([...CLOSE_BEFORE_OPTIONS], [0, 15, 30, 60, 120, 180]);
  assert.equal(closeRule(null).mode, "hafta");
});

test("hafta kipi × dakikalar: hafta ilk kesin maçtan N dk önce hepsi birden kapanır (0 = maç saatinde)", () => {
  for (const n of CLOSE_BEFORE_OPTIONS) {
    const m = model({ closeBeforeMin: n });
    const at = T0 - n * MIN;
    assert.equal(weekCloseAt(m, 17), at, `${n} dk`);
    for (let i = 0; i < 9; i++) assert.equal(matchCloseAt(m, 17, i), at);
    assert.equal(isLocked(m, 17, 8, at - 1), false);
    assert.equal(isLocked(m, 17, 8, at), true, "son maç da ilk maçla kapanır");
    assert.equal(isWeekClosed(m, 17, at), true);
  }
  // varsayılan ayar 6. turla birebir
  assert.equal(weekCloseAt(model(), 17), T0 - H);
});

test("mac kipi × dakikalar: her maç kendi saatinden N dk önce kapanır; hafta = ilk kapanış, kapandı = hepsi kilitli", () => {
  for (const n of CLOSE_BEFORE_OPTIONS) {
    const m = model({ closeMode: "mac", closeBeforeMin: n });
    for (let i = 0; i < 9; i++) assert.equal(matchCloseAt(m, 17, i), KO[i] - n * MIN, `${n} dk, ${i}. maç`);
    assert.equal(weekCloseAt(m, 17), T0 - n * MIN, "haftanın kapanışı = ilk kapanış");
    const mid = KO[3] - n * MIN;                    // 4. maç (Pazar) kapanırken
    assert.deepEqual([...Array(9).keys()].map((i) => isLocked(m, 17, i, mid)), [true, true, true, true, true, false, false, false, false]);
    assert.equal(isWeekClosed(m, 17, mid), false);
    assert.equal(weekVisible(m, 17, mid), false, "geçmiş tabloları hafta bitince");
    assert.equal(isWeekClosed(m, 17, KO[8] - n * MIN), true);
  }
});

test("mac kipi: tentatif maç kendi gününden 2 gün önce 19:00; 14. iş: son saat varsa kapanış o, kesin maç en geç kendi başlama saatinde", () => {
  const m = model({ closeMode: "mac", closeBeforeMin: 30 });
  m.fixtures[17][6].tentative = true;                 // Pazartesi tentatif
  assert.equal(matchCloseAt(m, 17, 6), tentativeCloseMs(KO[6]));
  assert.equal(matchCloseAt(m, 17, 7), KO[7] - 30 * MIN, "aynı gün kesin maç kendi kuralında");
  m.deadlines[17] = new Date(T0 + 30 * H).toISOString();   // Pazar 01:00 TSİ son saat
  assert.equal(matchCloseAt(m, 17, 6), T0 + 30 * H, "son saat tentatif tahmini yerine");
  assert.equal(matchCloseAt(m, 17, 0), T0, "son saatten önce başlayan maç kendi başlama saatinde (dakika kuralı değil)");
  assert.equal(matchCloseAt(m, 17, 8), T0 + 30 * H, "son saatten sonraki maç son saatte");
  m.fixtures[17][2].status = "PST";
  assert.equal(matchCloseAt(m, 17, 2), T0 + 30 * H, "ertelenen maç son saatte");
});

test("mac kipi: ertelenen ve saatsiz maç haftanın saatli maçlarının EN GEÇ kapanışında kilitlenir (yeniden açılmaz)", () => {
  const m = model({ closeMode: "mac", closeBeforeMin: 15 });
  m.fixtures[17][2].status = "PST";
  m.fixtures[17][2].kickoff = new Date(T0 + 30 * 24 * H).toISOString();   // bir ay sonraya ertelendi
  m.fixtures[17][4].kickoff = null;
  const last = KO[8] - 15 * MIN;
  assert.equal(matchCloseAt(m, 17, 2), last);
  assert.equal(matchCloseAt(m, 17, 4), last);
  assert.equal(isLocked(m, 17, 2, last - 1), false);
  assert.equal(isLocked(m, 17, 2, last), true);
  // hafta kipinde ertelenen maç haftayla (ilk maçla) kilitlenir — 6. tur kuralı aynı
  const w = model({ closeBeforeMin: 15 });
  w.fixtures[17][2].status = "PST";
  assert.equal(matchCloseAt(w, 17, 2), T0 - 15 * MIN);
});

test("geriye dönük kilit açılmaz: ayar değişmeden önce kilitli maçlar damgalanır (hafta→mac, 60→0, mac→hafta)", () => {
  const now = T0 - 30 * MIN;                           // hafta kipinde 17. hafta kapandı (ilk maçtan 1 saat önce geçti)
  const m = model();
  assert.equal(isLocked(m, 17, 8, now), true);
  applySetting(m, "close_mode", "mac", now);
  for (let i = 0; i < 9; i++) assert.equal(isLocked(m, 17, i, now), true, `${i}. maç kapalı kalır`);
  assert.ok(m.fixtures[17][8].lockedAt, "damga basıldı");
  assert.equal(isLocked(m, 18, 0, now), false, "açık hafta damgalanmaz");

  const m2 = model({ closeMode: "mac" });
  const now2 = KO[3] - 30 * MIN;                       // mac/60: 0-4 kapandı (3 ve 4 yarım saat önce); 0 dk'da 3-4 açık olurdu
  applySetting(m2, "close_before_min", 0, now2);
  assert.deepEqual([...Array(9).keys()].map((i) => isLocked(m2, 17, i, now2)), [true, true, true, true, true, false, false, false, false]);
  const fresh = model({ closeMode: "mac", closeBeforeMin: 0 });
  assert.equal(isLocked(fresh, 17, 3, now2), false, "damgasız olsa 3. maç 0 dk kuralında açık olurdu");
  applySetting(m2, "close_mode", "hafta", now2);
  assert.equal(isLocked(m2, 17, 8, now2), true, "hafta kipine dönünce ilk maç geçmişte: hepsi kapalı");

  // stampLocks yalnız kilitli maçları damgalar
  const m3 = model({ closeMode: "mac" });
  assert.equal(stampLocks(m3, KO[1] - 59 * MIN), 3, "0, 1 ve aynı saatteki 2");
  assert.equal(stampLocks(m3, KO[1] - 59 * MIN), 0, "ikinci kez damga yok");
});

test("mac kipinde joker: kilitli maça konmaz, kilitli maçtaki joker değişmez; görünürlük maç bazında", () => {
  const m = model({ closeMode: "mac", closeBeforeMin: 60 });
  const now = KO[1] - 30 * MIN;                        // 0 ve 1 kilitli
  m.jokers = { Bora: { 17: 5 } };
  pred(m, "Batuhan", 17, 0, 1, 0);
  pred(m, "Batuhan", 17, 5, 2, 2);
  assert.equal(jokerProblem(m, "Bora", 17, 0, now), "LOCKED", "kilitli maça joker konmaz");
  assert.equal(jokerProblem(m, "Bora", 17, 6, now), null, "açık maçtan açık maça taşınır");
  m.jokers.Bora[17] = 1;
  assert.equal(jokerProblem(m, "Bora", 17, 6, now), "LOCKED", "kilitli maçtaki joker değişmez");
  assert.equal(canSeeJoker(m, "Batuhan", "Bora", 17, now), true, "joker maçı kilitlenince görünür");
  m.jokers.Bora[17] = 5;
  assert.equal(canSeeJoker(m, "Batuhan", "Bora", 17, now), false);
  assert.equal(canSeePrediction(m, "Bora", "Batuhan", 17, 0, now), true, "kilitlenen maçın tahmini açılır");
  assert.equal(canSeePrediction(m, "Bora", "Batuhan", 17, 5, now), false, "açık maçınki gizli");
});

test("weekCloseInfo / nextLock: mac kipinde sıradaki açık maçın kapanışı; hepsi kilitliyse kapandı (son kapanış)", () => {
  const m = model({ closeMode: "mac", closeBeforeMin: 30 });
  const now = KO[1] - 10 * MIN;
  const info = weekCloseInfo(m, 17, now);
  assert.equal(info.mode, "mac");
  assert.equal(info.closed, false);
  assert.equal(info.next, 3);
  assert.equal(Date.parse(info.at), KO[3] - 30 * MIN);
  assert.equal(info.lockedCount, 3);
  assert.equal(nextLock(m, 17, now).at, info.at);
  const end = weekCloseInfo(m, 17, KO[8]);
  assert.equal(end.closed, true);
  assert.equal(Date.parse(end.at), KO[8] - 30 * MIN);
  assert.equal(nextLock(m, 17, KO[8]), null);
  // hafta kipinde biçim 6. turdaki gibi (mode alanı yok)
  assert.equal("mode" in weekCloseInfo(model(), 17, now), false);
});

test("metinler ayara göre: Kurallar, durum satırı, admin özeti ve önizleme", () => {
  assert.equal(closeRuleText(model()), "Haftanın ilk maçından 1 saat önce bütün tahminler ve joker kapanır.");
  assert.equal(closeRuleText(model({ closeBeforeMin: 0 })), "Haftanın ilk maçı başlayınca bütün tahminler ve joker kapanır.");
  assert.equal(closeRuleText(model({ closeBeforeMin: 120 })), "Haftanın ilk maçından 2 saat önce bütün tahminler ve joker kapanır.");
  assert.equal(closeRuleText(model({ closeMode: "mac", closeBeforeMin: 30 })), "Her maç başlamadan 30 dk önce kapanır; joker konduğu maçla kilitlenir.");
  assert.equal(closeRuleText(model({ closeMode: "mac", closeBeforeMin: 0 })), "Her maç başlayınca kapanır; joker konduğu maçla kilitlenir.");
  assert.equal(closeRuleShort(model({ closeMode: "mac", closeBeforeMin: 15 })), "her maç 15 dk önce");
  assert.equal(closeRuleShort(model()), "ilk maçtan 1 saat önce");

  const kilit = (m) => rulesList(m).find(([k]) => k === "Kilit")[1];
  assert.equal(kilit(model()), "Haftanın ilk maçından 1 saat önce bütün tahminler ve joker kapanır.");
  assert.equal(kilit(model({ closeMode: "mac", closeBeforeMin: 30 })), "Her maç başlamadan 30 dk önce kapanır; joker konduğu maçla kilitlenir.");

  const mac = model({ closeMode: "mac", closeBeforeMin: 30 });
  const now = KO[1] - 10 * MIN;
  assert.equal(closeText(weekCloseInfo(mac, 17, now)).text(now), "Sıradaki maç 20 sa 40 dk sonra kapanıyor");
  assert.equal(closeText(weekCloseInfo(model(), 17, T0 - 2 * H)).text(T0 - 2 * H), "Tahminler 1 sa 0 dk sonra kapanıyor");
  assert.match(closeText(weekCloseInfo(mac, 17, KO[8])).text(KO[8]), /^Tahminler kapandı · /);

  // admin önizlemesi: seçili ayarla, o an kilitli maçlar damgalı
  const before = T0 - 3 * H;
  assert.equal(closePreviewText(previewCloseModel(model(), "hafta", 60, before), 17, before), "17. hafta: tahminler 16 Oca Cmt 18:00'de kapanır");
  assert.equal(closePreviewText(previewCloseModel(model(), "hafta", 0, before), 17, before), "17. hafta: tahminler 16 Oca Cmt 19:00'da kapanır");
  assert.equal(closePreviewText(previewCloseModel(model(), "mac", 30, before), 17, before),
    "17. hafta: maçlar 16 Oca Cmt 18:30 ile 18 Oca Pzt 21:30 arasında tek tek kapanır");
  const after = T0 - 30 * MIN;   // hafta kipinde kapandı: maç kipine geçince de kapalı kalır
  assert.equal(closePreviewText(previewCloseModel(model(), "mac", 0, after), 17, after), "17. hafta: bütün maçlar kapandı");
  assert.match(closePreviewText(previewCloseModel(model(), "hafta", 60, after), 17, after), /^17\. hafta: tahminler kapandı · /);
});

test("arayüzde sabit '1 saat önce' kuralı kalmadı (tek kaynak lock.closeRuleText / closeRuleShort)", () => {
  const dir = join(ROOT, "js", "ui");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    const src = readFileSync(join(dir, f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n");
    assert.doesNotMatch(src, /maçından 1 saat önce|maçtan 1 saat önce/, f);
  }
});

test("ayar doğrulama ve kalıcılık: settingProblem, eski biçim __SETTINGS__ (varsayılan yazılmaz), Supabase satırları", () => {
  const m = model();
  assert.equal(SETTING_KEYS.close_mode, "closeMode");
  assert.equal(SETTING_KEYS.close_before_min, "closeBeforeMin");
  assert.equal(settingProblem(m, "close_mode", "mac"), null);
  assert.ok(settingProblem(m, "close_mode", "maç"));
  for (const v of CLOSE_BEFORE_OPTIONS) assert.equal(settingProblem(m, "close_before_min", v), null);
  for (const v of [45, "60", 60.5, -1, null, 240]) assert.ok(settingProblem(m, "close_before_min", v), String(v));
  assert.throws(() => applySetting(m, "close_before_min", 45), /0, 15, 30, 60, 120 ya da 180/);

  const rec = toLegacy(model());
  assert.equal(rec.__SETTINGS__?.closeMode, undefined, "varsayılan yazılmaz (eski kayıt aynı kalır)");
  const rec2 = toLegacy(model({ closeMode: "mac", closeBeforeMin: 120 }));
  assert.deepEqual([rec2.__SETTINGS__.closeMode, rec2.__SETTINGS__.closeBeforeMin], ["mac", 120]);
  const back = fromLegacy(rec2).model;
  assert.deepEqual(closeRule(back), { mode: "mac", beforeMin: 120, beforeMs: 120 * MIN });
  const bad = fromLegacy({ ...rec2, __SETTINGS__: { closeMode: "x", closeBeforeMin: 7 } });
  assert.equal(closeRule(bad.model).mode, "hafta");
  assert.ok(bad.report.skipped.some((s) => s.path === "/__SETTINGS__/closeMode"));
  assert.ok(bad.report.skipped.some((s) => s.path === "/__SETTINGS__/closeBeforeMin"));

  const st = settingsFrom([{ key: "close_mode", value: "mac" }, { key: "close_before_min", value: 30 }]);
  assert.deepEqual([st.closeMode, st.closeBeforeMin], ["mac", 30]);
  const st2 = settingsFrom([{ key: "close_mode", value: "MAC" }, { key: "close_before_min", value: 45 }]);
  assert.equal(st2.closeMode, undefined);
  assert.equal(st2.closeBeforeMin, undefined);
});

test("demo: admin kapanış ayarını değiştirir, damgalar korunur (yeniden açılışta da)", async () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const now = Date.parse("2026-12-11T16:30:00Z");   // demo: 15. hafta kapandı (ilk maçtan 1 saat önce)
  const store = createDemoStore({ storage, now: () => now });
  await store.setSetting("close_mode", "mac");
  await store.setSetting("close_before_min", 0);
  const m = await store.load();
  assert.deepEqual(closeRule(m), { mode: "mac", beforeMin: 0, beforeMs: 0 });
  let locked15 = 0;
  for (let i = 0; i < 9; i++) if (isLocked(m, 15, i, now)) locked15++;
  assert.equal(locked15, 9, "kapanmış 15. hafta maç kipinde de kapalı");
  const again = await createDemoStore({ storage, now: () => now }).load();
  assert.equal(closeRule(again).mode, "mac", "ayar kalıcı");
  let still = 0;
  for (let i = 0; i < 9; i++) if (isLocked(again, 15, i, now)) still++;
  assert.equal(still, 9, "damgalar kalıcı");
});

test("close_rule: kip ve dakika tek seferde, tek damgayla (ara kural uygulanmaz); doğrulama; Supabase deposu tek RPC", async () => {
  // mac/15 → hafta/0, ilk maça 10 dk: ayrı ayrı yazılsa ara kural (hafta/15) bütün haftayı damgalardı
  const now = T0 - 10 * MIN;
  const m = model({ closeMode: "mac", closeBeforeMin: 15 });
  applySetting(m, "close_rule", { close_mode: "hafta", close_before_min: 0 }, now);
  assert.deepEqual(closeRule(m), { mode: "hafta", beforeMin: 0, beforeMs: 0 });
  assert.equal(isLocked(m, 17, 0, now), true, "mac/15'te kilitliydi: kalır");
  assert.equal(isLocked(m, 17, 1, now), false, "hafta/0: ilk maç başlamadı, hafta açık");
  const seq = model({ closeMode: "mac", closeBeforeMin: 15 });
  applySetting(seq, "close_mode", "hafta", now);
  applySetting(seq, "close_before_min", 0, now);
  assert.equal(isLocked(seq, 17, 1, now), true, "iki ayrı çağrıda ara kural haftayı kilitlerdi (bu yüzden close_rule)");

  assert.deepEqual(settingFields("close_rule", { close_before_min: 30 }), { closeBeforeMin: 30 });
  assert.equal(settingProblem(m, "close_rule", { close_mode: "mac", close_before_min: 30 }), null);
  for (const bad of [{}, null, "mac", { close_mode: "x" }, { close_before_min: 45 }, { close_mode: "mac", baska: 1 }]) {
    assert.ok(settingProblem(m, "close_rule", bad), JSON.stringify(bad));
  }
});

test("maç kartı çipleri (matchPicks): mac kipinde kilitlenen maçınki hafta bitmeden açılır, açık maçınki gizli; hafta kipinde hafta bazında", async () => {
  const { matchPicks, closedWeeks } = await import("../../js/stats.js");
  const m = model({ closeMode: "mac", closeBeforeMin: 30 });
  pred(m, "Batuhan", 17, 0, 2, 1);
  pred(m, "Bora", 17, 5, 1, 1);
  const mid = KO[3] - 10 * MIN;   // 0-3 kilitli, 4-8 açık
  const p0 = matchPicks(m, 17, 0, mid, "Bora");
  assert.ok(p0, "kilitli maçın çipleri");
  assert.deepEqual(p0.cells.find((c) => c.player === "Batuhan").pred, { home: 2, away: 1 });
  assert.equal(matchPicks(m, 17, 5, mid, "Batuhan"), null, "açık maçınki gizli");
  assert.ok(!closedWeeks(m, mid).includes(17), "geçmiş tabloları hafta bazında (bütün maçlar kilitlenince)");
  assert.ok(closedWeeks(m, KO[8]).includes(17));
  const h = model({ closeBeforeMin: 30 });
  pred(h, "Batuhan", 17, 0, 2, 1);
  assert.equal(matchPicks(h, 17, 0, T0 - 40 * MIN), null, "hafta kipi: kapanmadan önce yok");
  assert.ok(matchPicks(h, 17, 8, T0 - 30 * MIN), "hafta kipi: kapanınca son maçınki de");
});

test("admin closeImpact: Kaydet'in HEMEN kapatacağı açık maç sayısı (bütün haftalar); 0 ise uyarı yok", () => {
  const before = T0 - 3 * H;
  assert.equal(closeImpact(model(), "mac", 30, before), 0, "maç kipine 30 dk: hiçbir maç hemen kapanmaz");
  assert.equal(closeImpact(model(), "hafta", 60, before), 0, "değişiklik yok");
  assert.equal(closeImpact(model(), "mac", 180, before), 1, "3 sa: ilk maç (19:00) şimdi (16:00) kapanır");
  assert.equal(closeImpact(model(), "hafta", 180, before), 9, "hafta kipinde 3 sa: bütün hafta");
  // bulgu: mac 30 → 180 açık maçları hemen kilitler
  const mac30 = model({ closeMode: "mac", closeBeforeMin: 30 });
  const sun = KO[3] - 2 * H;   // Paz 17:00: 0-2 kapalı, 3-4 18:30'da kapanacak
  assert.equal(closeImpact(mac30, "mac", 180, sun), 2);
  assert.equal(closeImpact(mac30, "mac", 15, sun), 0, "süreyi kısaltmak kapatmaz");
  // bulgu: maç kipinden hafta kipine dönmek ilk kapanıştan sonra kalan bütün maçları kapatır
  assert.equal(closeImpact(mac30, "hafta", 60, T0), 8);
  assert.equal(closeImpactText(0), "");
  assert.equal(closeImpactText(8), "Kaydedince 8 maç hemen kapanır; ayarı geri almak açmaz.");
});

test("maç kipinde açık kartın kapanış notu (predict matchCloseNote); hafta kipinde, 0 dk'da, kilitli ve saati kesin olmayan maçta yok", () => {
  const before = T0 - 3 * H;
  const mac30 = model({ closeMode: "mac", closeBeforeMin: 30 });
  assert.equal(matchCloseNote(mac30, 17, 0, isLocked(mac30, 17, 0, before)), "kapanış 18:30");
  assert.equal(matchCloseNote(mac30, 17, 1, false), "kapanış 21:30");
  assert.equal(matchCloseNote(model({ closeMode: "mac", closeBeforeMin: 180 }), 17, 1, false), "kapanış 19:00");
  assert.equal(matchCloseNote(mac30, 17, 0, true), null, "kilitli");
  assert.equal(matchCloseNote(model(), 17, 0, false), null, "hafta kipi: durum satırı yeter");
  assert.equal(matchCloseNote(model({ closeMode: "mac", closeBeforeMin: 0 }), 17, 0, false), null, "0 dk: maç saati zaten yazıyor");
  const tent = model({ closeMode: "mac", closeBeforeMin: 30 });
  tent.fixtures[17][2].tentative = true;
  assert.equal(matchCloseNote(tent, 17, 2, false), null, "saat kesin değil");
});
