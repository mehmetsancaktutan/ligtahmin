// 4. tur: JOKER ve DERBİ (çarpanlı puan, kurallar başlangıç haftası, joker kilidi/gizliliği, eski biçim) ve TEPKİLER (depo).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isDerby, multiplier, pointsFor, weekTable, seasonTable, headToHead, rulesFromWeek, rulesActive, derbyIdxs, RULES_OFF,
} from "../../js/scoring.js";
import { fromLegacy, toLegacy, cloneModel } from "../../js/legacy.js";
import { jokerProblem, jokerFrozen, canSeeJoker } from "../../js/lock.js";
import { applyJoker, summarizeReactions, reactionProblem, REACTION_EMOJIS } from "../../js/store.js";
import { createDemoStore, createBackupStore, DEMO_KEY, DEMO_EXT_KEY } from "../../js/store-demo.js";
import { buildSeed, buildSeedRecord, demoReactions, DEMO_RULES_FROM_WEEK } from "../../js/demo-seed.js";
import { isLocked } from "../../js/lock.js";
import { FIXTURES } from "../../js/data.js";

// 15. hafta: 6. maç Fenerbahçe–Trabzonspor (derbi); 13. hafta 7. maç Beşiktaş–Galatasaray (derbi)
const DERBY = { week: 15, idx: 6 };
const plainJ = (o) => JSON.parse(JSON.stringify(o));

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), raw: m };
}

/**
 * 15. haftada (kurallar 15'ten) Bora'nın jokeri derbide (eski kayıt; 10. turdan beri derbiye joker konmaz):
 * savunma — joker çarpanı derbide uygulanmaz, tam skor 3×2 = 6 (×4 yok).
 */
function sample(rules = 15) {
  return fromLegacy({
    __SETTINGS__: { rulesFromWeek: rules },
    __RESULTS__: {
      14: { 0: { home: 1, away: 0 } },
      15: { 0: { home: 2, away: 1 }, 1: { home: 0, away: 0 }, 6: { home: 1, away: 1 } },
    },
    __JOKERS__: { Bora: { 15: 6, 14: 0 }, Emre: { 15: 0 }, Ahmet: { 15: 2 } },
    Bora: { 14: { 0: { home: 1, away: 0 } }, 15: { 0: { home: 1, away: 0 }, 6: { home: 1, away: 1 } } },   // 15: 1 + 6
    Emre: { 15: { 0: { home: 2, away: 1 }, 6: { home: 0, away: 0 } } },                                // 15: 6 + 2
    Ahmet: { 15: { 0: { home: 0, away: 3 }, 6: { home: 3, away: 0 } } },                               // 15: 0 + 0
    Samet: { 15: { 6: { home: 2, away: 2 }, 1: { home: 0, away: 0 } } },                               // 15: 2 + 3
  }).model;
}

test("isDerby: yalnız GS/FB/BJK/TS kendi aralarında", () => {
  assert.equal(isDerby("Fenerbahçe", "Trabzonspor"), true);
  assert.equal(isDerby("Beşiktaş", "Galatasaray"), true);
  assert.equal(isDerby("Galatasaray", "Göztepe"), false);
  assert.equal(isDerby("Galatasaray", "Galatasaray"), false);
  assert.equal(isDerby("", null), false);
  // fikstürde 12 derbi (her çift iki kez)
  let n = 0;
  FIXTURES.forEach((w) => w.forEach(([h, a]) => { if (isDerby(h, a)) n++; }));
  assert.equal(n, 12);
  assert.deepEqual(derbyIdxs({}, 15), [6]);
});

test("multiplier: kurallar öncesi hep ×1; sonra derbi ×2, joker ×2; derbide joker kaydı çarpılmaz (en çok ×2)", () => {
  const m = sample(15);
  assert.equal(rulesFromWeek(m), 15);
  assert.equal(rulesActive(m, 14), false);
  assert.deepEqual(multiplier(m, "Bora", 14, 0), { derby: false, joker: false, mult: 1 }, "14. haftada joker sayılmaz");
  assert.deepEqual(multiplier(m, "Bora", 15, 6), { derby: true, joker: false, mult: 2 }, "derbide joker: çarpan yine 2");
  assert.deepEqual(multiplier(m, "Emre", 15, 6), { derby: true, joker: false, mult: 2 });
  assert.deepEqual(multiplier(m, "Emre", 15, 0), { derby: false, joker: true, mult: 2 });
  assert.deepEqual(multiplier(m, "Samet", 15, 1), { derby: false, joker: false, mult: 1 });
  const off = sample(RULES_OFF);
  assert.deepEqual(multiplier(off, "Bora", 15, 6), { derby: false, joker: false, mult: 1 }, "99 = kapalı");
  assert.equal(rulesFromWeek({}), RULES_OFF, "ayar yoksa kapalı");
  assert.equal(rulesFromWeek({ settings: { rulesFromWeek: "15" } }), RULES_OFF, "bozuk ayar kapalı sayılır");
});

test("pointsFor: taban × çarpan; sonuç ya da tam tahmin yoksa null", () => {
  const m = sample(15);
  assert.deepEqual(pointsFor(m, "Bora", 15, 6), { kind: "exact", base: 3, mult: 2, points: 6, derby: true, joker: false });
  assert.deepEqual(pointsFor(m, "Emre", 15, 6), { kind: "outcome", base: 1, mult: 2, points: 2, derby: true, joker: false });
  assert.deepEqual(pointsFor(m, "Ahmet", 15, 6), { kind: "wrong", base: 0, mult: 2, points: 0, derby: true, joker: false });
  assert.deepEqual(pointsFor(m, "Emre", 15, 0), { kind: "exact", base: 3, mult: 2, points: 6, derby: false, joker: true });
  assert.equal(pointsFor(m, "Furkan", 15, 6), null, "tahmin yok");
  assert.equal(pointsFor(m, "Bora", 15, 3), null, "sonuç yok");
  assert.deepEqual(pointsFor(m, "Bora", 14, 0), { kind: "exact", base: 3, mult: 1, points: 3, derby: false, joker: false });
});

test("weekTable/seasonTable/headToHead çarpanlı; points = basePoints + derbyPoints + jokerPoints", () => {
  const m = sample(15);
  const t = weekTable(m, 15);
  const row = (p) => t.rows.find((r) => r.player === p);
  assert.deepEqual(t.rows.slice(0, 3).map((r) => r.player), ["Emre", "Bora", "Samet"]);
  assert.deepEqual([row("Bora").points, row("Bora").basePoints, row("Bora").derbyPoints, row("Bora").jokerPoints], [7, 4, 3, 0],
    "derbideki joker eklemez");
  assert.deepEqual([row("Emre").points, row("Emre").basePoints, row("Emre").derbyPoints, row("Emre").jokerPoints], [8, 4, 1, 3]);
  assert.deepEqual([row("Samet").points, row("Samet").exact, row("Samet").derbyPoints], [5, 1, 1]);
  for (const r of t.rows) assert.equal(r.points, r.basePoints + r.derbyPoints + r.jokerPoints, r.player);
  const s = seasonTable(m);
  const bora = s.rows.find((r) => r.player === "Bora");
  assert.equal(bora.total, 10);
  assert.equal(bora.basePoints, 7);
  assert.equal(bora.jokerPoints, 0);
  assert.equal(bora.total, bora.basePoints + bora.derbyPoints + bora.jokerPoints);
  assert.equal(bora.weeksWon, 1);
  const h = headToHead(m, "Bora", "Emre");
  assert.deepEqual([h.totalA, h.totalB], [10, 8]);
  // kurallar kapalıyken aynı veri eski puanı verir
  const off = weekTable(sample(RULES_OFF), 15);
  for (const r of off.rows) {
    assert.equal(r.points, r.basePoints);
    assert.equal(r.derbyPoints + r.jokerPoints, 0);
  }
  // kurallar sonraki haftadan başlarsa 15. hafta eski puanla
  const later = weekTable(sample(16), 15);
  assert.equal(later.rows.find((r) => r.player === "Bora").points, 4);
});

test("eski biçim: __SETTINGS__ / __JOKERS__ geri dönüşte korunur, __POINTS__ çarpanlı; ayar yoksa 99", () => {
  const m = sample(15);
  const rec = toLegacy(m);
  assert.deepEqual(rec.__SETTINGS__, { rulesFromWeek: 15 });
  assert.deepEqual(rec.__JOKERS__, { Bora: { 14: 0, 15: 6 }, Ahmet: { 15: 2 }, Emre: { 15: 0 } });
  assert.equal(rec.__POINTS__.Bora["15"], 7);
  const again = fromLegacy(rec);
  assert.equal(again.report.skipped.length, 0);
  assert.equal(again.report.stalePoints.length, 0);
  assert.deepEqual(plainJ(again.model.jokers), plainJ(m.jokers));
  assert.equal(again.model.settings.rulesFromWeek, 15);
  assert.deepEqual(plainJ(cloneModel(m).jokers), plainJ(m.jokers));
  // kapalı kurallar ve boş joker: anahtar yazılmaz (eski kayıt birebir)
  const plain = toLegacy(fromLegacy({ Bora: { 1: { 0: { home: 1, away: 0 } } } }).model);
  assert.equal("__SETTINGS__" in plain, false);
  assert.equal("__JOKERS__" in plain, false);
  assert.equal(fromLegacy({}).model.settings.rulesFromWeek, RULES_OFF);
});

test("eski biçim: düşmanca __SETTINGS__ / __JOKERS__ çökmez, rapora düşer", () => {
  const evil = JSON.parse(`{
    "__SETTINGS__": {"rulesFromWeek": "<img onerror=x>"},
    "__JOKERS__": {"Mallory": {"15": 1}, "Bora": {"99": 1, "15": "3", "16": 12, "__proto__": 2, "17": 4}, "Emre": [1]},
    "Bora": {"17": {"4": {"home": 1, "away": 1}}}
  }`);
  const { model, report } = fromLegacy(evil);
  assert.equal(model.settings.rulesFromWeek, RULES_OFF);
  assert.deepEqual(plainJ(model.jokers), { Bora: { 17: 4 } });
  const paths = report.skipped.map((s) => s.path);
  for (const p of ["/__SETTINGS__/rulesFromWeek", "/__JOKERS__/Mallory", "/__JOKERS__/Bora/99", "/__JOKERS__/Bora/15",
                   "/__JOKERS__/Bora/16", "/__JOKERS__/Bora/__proto__", "/__JOKERS__/Emre"]) {
    assert.ok(paths.includes(p), p);
  }
  assert.ok(report.skipped.find((s) => s.path === "/__SETTINGS__/rulesFromWeek").reason.length < 60);
  assert.equal(Object.getPrototypeOf(model.jokers), null);
  const bad = fromLegacy({ __SETTINGS__: [1], __JOKERS__: "x" });
  assert.equal(bad.report.skipped.length, 2);
});

test("joker kilidi: kilitli maça konmaz, kilitli joker taşınmaz/silinmez, kurallar öncesi joker yok; görünürlük", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const m = sample(15);
  m.fixtures = { 15: {} };
  for (let i = 0; i < 9; i++) m.fixtures[15][i] = { home: FIXTURES[14][i][0], away: FIXTURES[14][i][1], kickoff: "2026-12-14T17:00:00Z" };
  delete m.results[15][6];   // derbi henüz oynanmadı
  assert.equal(jokerProblem(m, "Bora", 14, 3, now), "RULES");
  assert.equal(jokerProblem(m, "Furkan", 15, 6, now), "DERBY", "derbiye joker konmaz (derbi zaten ×2)");
  assert.equal(jokerProblem(m, "Furkan", 15, 3, now), null);
  assert.equal(jokerProblem(m, "Furkan", 15, null, now), null, "jokersiz: kaldırma değişiklik değil");
  assert.equal(jokerProblem(m, "Furkan", 15, 0, now), "LOCKED", "sonucu girilmiş maça joker konmaz");
  assert.equal(jokerProblem(m, "Emre", 15, 6, now), "LOCKED", "joker maçı (0) kilitli: taşınamaz");
  assert.equal(jokerProblem(m, "Emre", 15, null, now), "LOCKED", "silinemez de");
  assert.equal(jokerProblem(m, "Emre", 15, 0, now), null, "aynı maç: değişiklik yok");
  assert.equal(jokerProblem(m, "Bora", 15, 3, now), null, "joker maçı (6, eski kayıt derbide) açık: derbi olmayana taşınabilir");
  assert.equal(jokerProblem(m, "Bora", 15, null, now), null, "derbideki eski joker kaldırılabilir");
  assert.equal(jokerFrozen(m, "Emre", 15, now), true);
  assert.equal(jokerFrozen(m, "Bora", 15, now), false);
  // görünürlük: Bora'nın jokeri (açık derbi) başkasına gizli; Emre'ninki (kilitli maç) açık
  assert.equal(canSeeJoker(m, "Samet", "Bora", 15, now), false);
  assert.equal(canSeeJoker(m, "Bora", "Bora", 15, now), true);
  assert.equal(canSeeJoker(m, "Samet", "Bora", 15, now, true), true, "admin");
  assert.equal(canSeeJoker(m, "Admin", "Bora", 15, now), true);
  assert.equal(canSeeJoker(m, "Samet", "Emre", 15, now), true);
  assert.equal(canSeeJoker(m, "Samet", "Furkan", 15, now), false, "jokeri yok");
  // applyJoker modele uygular
  assert.equal(applyJoker(m, "Bora", 15, 3, now), true);
  assert.equal(m.jokers.Bora[15], 3);
  assert.equal(applyJoker(m, "Bora", 15, null, now), true);
  assert.equal(m.jokers.Bora[15], undefined);
  assert.throws(() => applyJoker(m, "Emre", 15, 4, now), { code: "LOCKED" });
  assert.throws(() => applyJoker(m, "Bora", 15, 6, now), { code: "DERBY", message: "Derbi zaten ×2, joker konmaz." });
  assert.equal(m.jokers.Bora[15], undefined, "reddedilen joker yazılmaz");
  assert.throws(() => applyJoker(m, "Mallory", 15, 4, now), { code: "INVALID" });
  assert.throws(() => applyJoker(m, "Bora", 15, 9, now), { code: "INVALID" });
});

test("demo: jokerler 15. haftadan, kural haftası 15; setJoker kilit kuralı ve kalıcılık", async () => {
  const BEFORE = Date.parse("2026-12-11T12:00:00Z");   // 15. hafta açık (kapanış 16:00 UTC)
  let now = BEFORE;
  const storage = memoryStorage();
  const store = createDemoStore({ storage, now: () => now });
  let m = await store.load();
  assert.equal(m.settings.rulesFromWeek, DEMO_RULES_FROM_WEEK);
  assert.deepEqual(plainJ(m.jokers), { Batuhan: { 15: 5 }, Furkan: { 15: 4 }, Emre: { 15: 1 } }, "demoda derbide joker yok");
  assert.ok(weekTable(m, 15).rows.find((r) => r.player === "Batuhan").jokerPoints >= 0);
  await assert.rejects(store.setJoker("Bora", 14, 1), { code: "RULES" });
  // sonucu girilmiş maç kilitli: oraya joker konmaz, oradaki joker taşınmaz
  await store.saveResults(15, { 5: { home: 0, away: 4 } });
  await assert.rejects(store.setJoker("Bora", 15, 5), { code: "LOCKED" });
  await assert.rejects(store.setJoker("Batuhan", 15, 4), { code: "LOCKED" }, "jokeri sonuçlu maçta: değişmez");
  await assert.rejects(store.setJoker("Bora", 15, 6), { code: "DERBY" }, "15/6 FB–TS derbi: joker konmaz");
  await store.setJoker("Bora", 15, 3);
  await store.setJoker("Bora", 15, 7);
  await store.setJoker("Furkan", 15, null);
  // yeniden açılış: aynı jokerler
  const again = createDemoStore({ storage, now: () => now });
  m = await again.load();
  assert.deepEqual(plainJ(m.jokers), { Batuhan: { 15: 5 }, Bora: { 15: 7 }, Emre: { 15: 1 } });
  // hafta kapanınca joker hiçbir maça taşınamaz, kaldırılamaz
  now = Date.parse("2026-12-11T16:00:00Z");
  await assert.rejects(again.setJoker("Bora", 15, 8), { code: "LOCKED" });
  await assert.rejects(again.setJoker("Bora", 15, null), { code: "LOCKED" });
  await assert.rejects(again.setJoker("Samet", 15, 2), { code: "LOCKED" }, "jokersiz oyuncu da koyamaz");
  // kural kapatma da kalıcı
  await again.setRulesFromWeek(RULES_OFF);
  m = await createDemoStore({ storage, now: () => now }).load();
  assert.equal(m.settings.rulesFromWeek, RULES_OFF);
});

test("demo: önceki sürümün kaydı (kural/joker yok) demo kurallarıyla açılır", async () => {
  const storage = memoryStorage();
  const old = buildSeedRecord();
  delete old.__SETTINGS__;
  delete old.__JOKERS__;
  storage.setItem(DEMO_KEY, JSON.stringify(old));
  const m = await createDemoStore({ storage, now: () => Date.now() }).load();
  assert.equal(m.settings.rulesFromWeek, DEMO_RULES_FROM_WEEK);
  assert.equal(m.jokers.Furkan[15], 4);
});

test("demo: önceki sürümün kaydında derbideki joker aynı haftanın derbi olmayan maçına taşınır", async () => {
  const storage = memoryStorage();
  const old = buildSeedRecord();
  old.__JOKERS__ = { ...old.__JOKERS__, Furkan: { 15: 6 } };   // 9. tur demosu: Furkan'ın jokeri FB–TS derbisinde (×4)
  storage.setItem(DEMO_KEY, JSON.stringify(old));
  const m = await createDemoStore({ storage, now: () => Date.now() }).load();
  assert.equal(m.jokers.Furkan[15], 4);
  for (const p of Object.keys(m.jokers)) {
    for (const [w, i] of Object.entries(m.jokers[p])) assert.equal(isDerby(...FIXTURES[w - 1][i]), false, `${p} ${w}/${i}`);
  }
});

test("demo verisi: hiçbir joker derbide değil, çarpan hiçbir maçta 2'yi geçmez", () => {
  for (const at of ["2026-12-14T12:00:00Z", "2027-03-01T12:00:00Z", "2027-06-01T12:00:00Z"]) {
    const { model } = buildSeed(Date.parse(at));
    for (const p of Object.keys(model.jokers)) {
      for (const [w, i] of Object.entries(model.jokers[p])) assert.equal(isDerby(...FIXTURES[w - 1][i]), false, `${at} ${p} ${w}/${i}`);
    }
    for (const w of Object.keys(model.results)) {
      for (const p of Object.keys(model.predictions)) {
        for (let i = 0; i < 9; i++) {
          const pf = pointsFor(model, p, Number(w), i);
          if (pf) assert.ok(pf.mult <= 2, `${at} ${p} ${w}/${i} ×${pf.mult}`);
        }
      }
    }
  }
});

test("demo verisi: tepkiler yalnız sonuçlu (kilitli) maçta, tahmini olan hedefe, kendine değil", () => {
  const { model } = buildSeed();
  const list = demoReactions(model);
  assert.ok(list.length >= 6, `birkaç tepki (${list.length})`);
  for (const r of list) {
    assert.notEqual(r.reactor, r.target);
    assert.ok(model.results[r.week]?.[r.idx], "sonuçlu maç");
    assert.ok(model.predictions[r.target]?.[r.week]?.[r.idx], "hedefin tahmini var");
    assert.ok(REACTION_EMOJIS.includes(r.emoji));
  }
});

test("demo: tepkiler — kapanmış hafta, kendine yok, tek tepki, değiştir/kaldır, kalıcı; actAs ya da parametre", async () => {
  const NOW = Date.parse("2026-12-12T12:00:00Z");     // 15. hafta kapandı (11 Ara 16:00 UTC), 16. hafta açık
  const storage = memoryStorage();
  const store = createDemoStore({ storage, now: () => NOW });
  await assert.rejects(store.setReaction("Batuhan", 15, 5, "👏"), { code: "AUTH" }, "kim olduğu seçilmeden yok");
  store.actAs("Bora");
  const r14 = await store.reactions(14);
  assert.equal(r14[0].Batuhan["👏"], 2);
  assert.equal(r14[0].Batuhan.mine, "🔥");
  await assert.rejects(store.setReaction("Bora", 15, 5, "👏"), { code: "SELF" });
  await assert.rejects(store.setReaction("Furkan", 16, 6, "👏"), { code: "LOCKED" }, "16. hafta henüz kapanmadı");
  await assert.rejects(store.setReaction("Samet", 15, 5, "👏"), { code: "NO_PREDICTION" });
  await assert.rejects(store.setReaction("Batuhan", 15, 5, "<b>"), { code: "INVALID" });
  // hafta bazında: sonucu olmayan Pazar derbisinde de (15/6) tepki verilir
  await store.setReaction("Furkan", 15, 6, "😱");
  await store.setReaction("Batuhan", 15, 5, "👏");
  await store.setReaction("Batuhan", 15, 5, "😂");
  let r = await store.reactions(15);
  assert.equal(r[5].Batuhan["😂"], 1);
  assert.equal(r[5].Batuhan["👏"], undefined, "tek tepki: eskisi değişti");
  assert.equal(r[5].Batuhan.mine, "😂");
  assert.equal(r[6].Furkan["😱"], 1);
  assert.equal((await store.reactions(15, "Emre"))[5].Batuhan.mine, undefined, "başka izleyici");
  // başka oyuncu adına parametreyle
  await store.setReaction("Batuhan", 15, 5, "🔥", "Emre");
  // kalıcı
  const again = createDemoStore({ storage, now: () => NOW });
  again.actAs("Bora");
  r = await again.reactions(15);
  assert.equal(r[5].Batuhan["🔥"], 2);
  await again.setReaction("Batuhan", 15, 5, null);
  assert.equal((await again.reactions(15))[5].Batuhan["😂"], undefined);
  assert.ok(JSON.parse(storage.getItem(DEMO_EXT_KEY)).reactions.length > 0);
  // kapanmamış haftanın tepkisi (bozuk kayıttan gelse bile) gösterilmez
  const ext = JSON.parse(storage.getItem(DEMO_EXT_KEY));
  ext.reactions.push({ reactor: "Bora", target: "Furkan", week: 16, idx: 6, emoji: "🤡" }, { reactor: "Bora", target: "Bora", week: 14, idx: 0, emoji: "🤡" }, "x", null);
  storage.setItem(DEMO_EXT_KEY, JSON.stringify(ext));
  const third = createDemoStore({ storage, now: () => NOW });
  r = await third.reactions(16);
  assert.equal(r[6], undefined);
});

test("yedek deposu: joker ve tepki yazılamaz, tepki listesi boş", async () => {
  const store = createBackupStore(toLegacy(sample(15)));
  const m = await store.load();
  assert.equal(m.jokers.Bora[15], 6, "yedekteki jokerler görünür");
  await assert.rejects(store.setJoker("Bora", 15, 1), { code: "READ_ONLY" });
  await assert.rejects(store.setReaction("Bora", 15, 0, "👏"), { code: "READ_ONLY" });
  assert.deepEqual(Object.keys(await store.reactions(15)), []);
});

test("summarizeReactions: düşmanca satırlar atlanır; reactionProblem kuralları", () => {
  const out = summarizeReactions([
    { reactor: "Bora", target: "Emre", idx: 2, emoji: "👏" },
    { reactor: "Ahmet", target: "Emre", idx: 2, emoji: "👏" },
    { reactor: "Ahmet", target: "Emre", idx: 2, emoji: "<img>" },
    { reactor: "Emre", target: "Emre", idx: 2, emoji: "👏" },
    { reactor: "__proto__", target: "Emre", idx: 2, emoji: "👏" },
    { reactor: "Bora", target: "Emre", idx: "2", emoji: "👏" },
    null, 5, [],
  ], "Ahmet");
  assert.deepEqual(plainJ(out), { 2: { Emre: { "👏": 2, mine: "👏" } } });
  assert.deepEqual(plainJ(summarizeReactions("x")), {});
  const m = sample(15);
  const now = Date.parse("2026-12-12T12:00:00Z");
  assert.equal(reactionProblem(m, "Bora", "Emre", 15, 0, "👏", now), null);
  assert.equal(reactionProblem(m, "Bora", "Bora", 15, 0, "👏", now), "SELF");
  assert.equal(reactionProblem(m, "Bora", "Emre", 15, 4, "👏", now), "LOCKED");
  assert.equal(reactionProblem(m, "Bora", "Furkan", 15, 0, "👏", now), "NO_PREDICTION");
  assert.equal(reactionProblem(m, "Bora", "Furkan", 15, 0, null, now), null, "kaldırma: tahmin şartı yok");
  assert.equal(reactionProblem(m, "Bora", "Emre", 15, 0, "x", now), "INVALID");
  assert.equal(reactionProblem(m, "Bora", "Emre", 15, 10, "👏", now), "INVALID");
  assert.equal(isLocked(m, 15, 0, now), true);
});
