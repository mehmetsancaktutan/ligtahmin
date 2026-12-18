// 6. tur motoru: kaçırılan maç (tahminsiz = 0 puan, puan kuralı değişmez), "Tahmin yok · 0" kartı, haftalık kilitte joker/
// görünürlük, demo bildirim durumu, eski haftaların puanı kilitten bağımsız.
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyModel } from "../../js/legacy.js";
import { baseFixtures } from "../../js/store.js";
import { dict } from "../../js/util.js";
import { seasonTable, weekTable } from "../../js/scoring.js";
import { jokerProblem, canSeeJoker, jokerFrozen, isLocked } from "../../js/lock.js";
import * as S from "../../js/stats.js";
import { createDemoStore, createBackupStore } from "../../js/store-demo.js";
import { buildSeed, buildSeedRecord } from "../../js/demo-seed.js";

function model() {
  const m = emptyModel();
  m.fixtures = baseFixtures();
  for (let i = 0; i < 9; i++) m.fixtures[16][i].kickoff = `2026-12-${18 + Math.floor(i / 3)}T17:00:00.000Z`;
  m.settings = { rulesFromWeek: 16 };
  return m;
}
const res = (m, w, i, h, a) => { (m.results[w] ??= dict())[i] = { home: h, away: a }; };
const pred = (m, p, w, i, h, a) => { ((m.predictions[p] ??= dict())[w] ??= dict())[i] = { home: h, away: a }; };

test("kaçırılan maç: sonuçlu maçta tahmin yok ya da yarım → sayılır (0 puan); sonuçsuz maç sayılmaz; satır ayrıntısında", () => {
  const m = model();
  for (let i = 0; i < 9; i++) res(m, 15, i, 1, 0);
  res(m, 16, 0, 2, 2);
  for (let i = 0; i < 7; i++) pred(m, "Bora", 15, i, 1, 0);        // 15/7, 15/8 yok
  pred(m, "Bora", 15, 7, 1, null);                                  // yarım
  pred(m, "Bora", 16, 1, 0, 0);                                     // sonuçsuz maç: kaçırma değil
  assert.deepEqual(S.missedMatches(m, "Bora"), { count: 3, weeks: { 15: 2, 16: 1 } });
  assert.deepEqual(S.missedMatches(m, "Samet"), { count: 10, weeks: { 15: 9, 16: 1 } });
  const row = seasonTable(m).rows.find((r) => r.player === "Bora");
  assert.equal(S.standingsDetail(m, row).missed, 3);
  assert.equal(row.total, 21, "puan kuralı aynı: 7 × 3, kaçırılan 0");
  assert.equal(weekTable(m, 15).rows.find((r) => r.player === "Samet").points, 0);
});

test("'Tahmin yok · 0': yalnız kilitli maçta; yarım tahmin half=true; tam tahmin ya da açık hafta null", () => {
  const m = model();
  pred(m, "Bora", 16, 0, 1, 0);
  pred(m, "Bora", 16, 1, 1, null);
  const open = Date.parse("2026-12-18T15:00:00Z"), closed = Date.parse("2026-12-18T16:00:00Z");
  assert.equal(S.missedPrediction(m, "Bora", 16, 2, open), null, "hafta açık");
  assert.deepEqual(S.missedPrediction(m, "Bora", 16, 2, closed), { missing: true, half: false });
  assert.deepEqual(S.missedPrediction(m, "Bora", 16, 1, closed), { missing: true, half: true });
  assert.equal(S.missedPrediction(m, "Bora", 16, 0, closed), null);
  assert.deepEqual(S.missedPrediction(m, "Samet", 16, 8, closed), { missing: true, half: false }, "Pazartesi maçı da (hafta bazında)");
});

test("joker (haftalık kilit): hafta kapanınca konmaz/taşınmaz/kaldırılmaz; başkasının jokeri hafta kapanınca görünür", () => {
  const m = model();
  m.jokers = dict();
  m.jokers.Bora = dict();
  m.jokers.Bora[16] = 8;   // Pazartesi maçı
  const open = Date.parse("2026-12-18T15:59:00Z"), closed = Date.parse("2026-12-18T16:00:00Z");
  assert.equal(jokerProblem(m, "Bora", 16, 3, open), null);
  assert.equal(jokerProblem(m, "Samet", 16, 3, open), null);
  for (const [p, i] of [["Bora", 3], ["Bora", null], ["Samet", 3]]) assert.equal(jokerProblem(m, p, 16, i, closed), "LOCKED", `${p} ${i}`);
  assert.equal(jokerProblem(m, "Bora", 16, 8, closed), null, "aynı maça dokunmak değişiklik değil");
  assert.equal(jokerFrozen(m, "Bora", 16, closed), true);
  assert.equal(canSeeJoker(m, "Samet", "Bora", 16, open), false);
  assert.equal(canSeeJoker(m, "Samet", "Bora", 16, closed), true, "joker maçı başlamadan, hafta kapanınca");
  assert.equal(isLocked(m, 16, 8, closed), true);
});

test("demo bildirim durumu (admin): adres yok, bağlı olmayan oyuncuda kapalı; yedek deposunda boş", async () => {
  const store = createDemoStore({ storage: null, now: () => Date.parse("2026-12-13T09:00:00Z") });
  const s = await store.pushStatus();
  assert.equal(s.length, 8);
  assert.deepEqual(s.find((x) => x.player === "Bora"), { player: "Bora", admin: false, linked: true, push: true, reminders: true });
  assert.equal(s.find((x) => x.player === "Emre").push, false, "hesabı bağlı değil");
  assert.equal(s.at(-1).admin, true);
  assert.ok(!JSON.stringify(s).includes("http"));
  assert.deepEqual(await createBackupStore(buildSeedRecord()).pushStatus(), []);
});

test("demo verisi: 15. hafta kapanmış, bazı oyuncular hiç girmemiş (kaçırılan maç görünür); 16. hafta açık", async () => {
  const now = Date.parse("2026-12-13T09:00:00Z");
  const m = await createDemoStore({ storage: null, now: () => now }).load();
  assert.equal(isLocked(m, 15, 8, now), true);
  assert.equal(isLocked(m, 16, 0, now), false);
  assert.equal(m.predictions.Samet?.[15], undefined, "Samet 15. haftayı kaçırdı");
  assert.ok(S.missedPrediction(m, "Samet", 15, 5, now)?.missing);
  const base = buildSeed().model;
  assert.ok(S.missedMatches(base, "Samet").count >= 18, "4. ve 9. hafta + 15/5");
});
