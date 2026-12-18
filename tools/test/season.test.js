// 5. tur motoru (js/stats-season.js) ve veri katmanı: 2. Yarı, devre dondurma, Kış Kupası (Robot dahil), bir üstteki fark,
// lig tablosu, sezon tahmini (kilit, puan, eski biçim), sonuç uyarıları/kaydı, yedek hatırlatması, demo "şimdi".
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAYERS, FIXTURES, SEASON, DEFAULT_SEASON_LOCK_AT, MATCHES_PER_WEEK } from "../../js/data.js";
import { emptyModel, fromLegacy, toLegacy } from "../../js/legacy.js";
import { baseFixtures, seasonPickProblem, applySeasonPick, applySeasonAnswer, applySetting, settingProblem, resultWarnings,
  normalizeResultLog, normalizeWarnings, backupStatus, cleanHalfFreeze, cloneFull, seasonTeamCount } from "../../js/store.js";
import { seasonTable, oneAboveGap, weekTable, relegationCount } from "../../js/scoring.js";
import { seasonLocked, canSeeSeasonPick, seasonLockAt } from "../../js/lock.js";
import * as S from "../../js/stats.js";
import { createDemoStore, parseDemoNow, demoClock } from "../../js/store-demo.js";
import { buildSeed, buildSeedRecord, DEMO_BASE_NOW, demoFixtureTimes, DEMO_SEASON_PICKS } from "../../js/demo-seed.js";
import { dict } from "../../js/util.js";

const DAY = 86400000, HOUR = 3600000;
const T0 = Date.parse("2026-08-07T17:00:00Z");   // 1. hafta Cuma
const kick = (w, i) => T0 + (w - 1) * 7 * DAY + i * 2 * HOUR;
const P = PLAYERS;   // Batuhan, Bora, Furkan, Ahmet, Rıdvan, Emre, Samet

/** Boş model + her maça kesin saat (hafta w Cuma'sından iki saat arayla). */
function model0() {
  const m = emptyModel();
  m.fixtures = baseFixtures();
  m.resultSource = dict();
  for (let w = 1; w <= 34; w++) for (let i = 0; i < 9; i++) m.fixtures[w][i].kickoff = new Date(kick(w, i)).toISOString();
  return m;
}
const res = (m, w, i, h, a) => { (m.results[w] ??= dict())[i] = { home: h, away: a }; };
const pred = (m, p, w, i, h, a) => { ((m.predictions[p] ??= dict())[w] ??= dict())[i] = { home: h, away: a }; };

/**
 * Kupa senaryosu: 1–17 hepsi 2-2; oyuncu k (0..6) 1. haftada (7-k) maçta 2-2 der → ilk yarı: Batuhan 21 … Samet 3, Robot 0.
 * 17/8 dondurmadan sonra oynandı (Samet tam bildi: sayılmaz). 18–20 hepsi 1-0 (Robot her maçı tam bilir).
 */
function cupModel() {
  const m = model0();
  for (let w = 1; w <= 17; w++) for (let i = 0; i < 9; i++) res(m, w, i, 2, 2);
  P.forEach((p, k) => { for (let i = 0; i < 7 - k; i++) pred(m, p, 1, i, 2, 2); });
  m.fixtures[17][8].kickoff = new Date(kick(18, 0) + DAY).toISOString();
  pred(m, "Samet", 17, 8, 2, 2);
  for (let w = 18; w <= 20; w++) for (let i = 0; i < 9; i++) res(m, w, i, 1, 0);
  // 18/8 ertelendi: yeni tarihi 21. haftada (kupa turuna sayılmaz)
  m.fixtures[18][8].kickoff = new Date(kick(21, 0)).toISOString();
  // çeyrek final tahminleri
  pred(m, "Bora", 18, 0, 1, 0); pred(m, "Samet", 18, 0, 1, 0);                    // 3-3, tam 1-1 → sıra: Bora
  pred(m, "Emre", 18, 0, 2, 0);                                                   // Emre 1 – Furkan 0
  pred(m, "Ahmet", 18, 0, 1, 0); pred(m, "Ahmet", 18, 1, 1, 0);                   // 6 (2 tam)
  for (let i = 0; i < 6; i++) pred(m, "Rıdvan", 18, i, 3, 1);                     // 6 (0 tam) → Ahmet
  return m;
}

test("oneAboveGap: yalnız kendi satırı; lider null; eşit puanda 0; aynı sıradakiler üstte sayılmaz", () => {
  const rows = [
    { player: "A", total: 30, rank: 1 }, { player: "B", total: 27, rank: 2 }, { player: "C", total: 27, rank: 2 },
    { player: "D", total: 27, rank: 4 }, { player: "E", total: 20, rank: 5 },
  ];
  assert.equal(oneAboveGap(rows, "A"), null);
  assert.deepEqual(oneAboveGap(rows, "B"), { gap: 3, above: ["A"], rank: 2 });
  assert.deepEqual(oneAboveGap(rows, "C"), { gap: 3, above: ["A"], rank: 2 });
  assert.deepEqual(oneAboveGap(rows, "D"), { gap: 0, above: ["B", "C"], rank: 4 }, "puan eşit, tam/taraf ile geride");
  assert.deepEqual(oneAboveGap(rows, "E"), { gap: 7, above: ["D"], rank: 5 });
  assert.equal(oneAboveGap(rows, "Mallory"), null);
  const m = cupModel();
  const st = seasonTable(m).rows;
  const g = oneAboveGap(st, st[3].player);
  assert.equal(g.gap, st[2].total - st[3].total);
});

test("2. Yarı: fikstür haftası 18+; 17. haftaya kadar gizli; ana tablo değişmez", () => {
  const m = cupModel();
  const half = S.secondHalfTable(m);
  assert.deepEqual(half.weeks, [18, 19, 20]);
  const ahmet = half.rows.find((r) => r.player === "Ahmet");
  assert.equal(ahmet.total, weekTable(m, 18).rows.find((r) => r.player === "Ahmet").points);
  assert.equal(half.rows.find((r) => r.player === "Batuhan").total, 0, "ilk yarı puanı 2. yarıya girmez");
  assert.ok(half.rows.every((r, k) => k === 0 || half.rows[k - 1].total >= r.total));
  const season = seasonTable(m).rows.find((r) => r.player === "Batuhan").total;
  assert.equal(season, 21, "ana tablo aynen sürer");
  // görünürlük: 18. hafta başlamadan gizli
  const early = model0();
  for (let i = 0; i < 9; i++) res(early, 17, i, 1, 1);
  assert.equal(S.secondHalfVisible(early, kick(18, 0) - HOUR - 1), false);
  assert.equal(S.secondHalfVisible(early, kick(18, 0) - HOUR), true, "18. hafta kapandı (ilk maçtan 1 saat önce)");
  res(early, 18, 3, 0, 0);
  assert.equal(S.secondHalfVisible(early, kick(17, 0)), true, "18. haftada sonuç var");
});

test("devre dondurma: 18. hafta kapanırken (18/0'dan 1 saat önce); sonradan oynanan 17. hafta maçı sayılmaz; Robot puanıyla sıraya girer", () => {
  const m = cupModel();
  assert.equal(S.halfFreezeAt(m), kick(18, 0) - HOUR);
  const before = S.firstHalfStandings(m, kick(18, 0) - HOUR - 1);
  assert.equal(before.frozen, false);
  const st = S.firstHalfStandings(m, kick(18, 0) + HOUR);
  assert.equal(st.frozen, true);
  assert.equal(st.source, "hesap");
  assert.deepEqual(st.rows.map((r) => [r.id, r.points, r.seed]), [
    ["Batuhan", 21, 1], ["Bora", 18, 2], ["Furkan", 15, 3], ["Ahmet", 12, 4], ["Rıdvan", 9, 5], ["Emre", 6, 6], ["Samet", 3, 7], ["Robot", 0, 8],
  ]);
  assert.equal(seasonTable(m).rows.find((r) => r.player === "Samet").total, 3 + 3 + 3, "ana tabloda 17/8 sayılır (18/0'da da tam bildi)");
  const champ = S.halfChampion(m, kick(18, 0) + HOUR);
  assert.deepEqual(champ.champions, ["Batuhan"]);
  assert.equal(champ.table.length, 7, "Robot devre şampiyonu olamaz");
  // 17. hafta bitmeden önce: bekleyen maç
  const open = model0();
  for (let w = 1; w <= 16; w++) for (let i = 0; i < 9; i++) res(open, w, i, 1, 0);
  const st2 = S.firstHalfStandings(open, kick(17, 3));
  assert.equal(st2.pending, 9);
  assert.equal(st2.rows[0].id, "Robot", "Robot her maçı 1-0 bildi");
  assert.equal(S.halfChampion(open, kick(17, 3)).week17Done, false);
  assert.deepEqual(S.halfChampion(open, kick(17, 3)).champions, [], "kimse puan almadı");
});

test("devre dondurma: sunucu görüntüsü varsa o kullanılır (geç sonuç değiştirmez); bozuk görüntü yok sayılır", () => {
  const m = cupModel();
  const players = {};
  P.forEach((p, k) => { players[p] = { points: 100 - k, exact: 1, outcome: 1 }; });
  m.settings = { ...m.settings, halfFreeze: { at: new Date(kick(18, 0)).toISOString(), players, robot: { points: 200, exact: 0, outcome: 0 } } };
  const st = S.firstHalfStandings(m, kick(17, 0));
  assert.equal(st.source, "sunucu");
  assert.equal(st.frozen, true);
  assert.deepEqual(st.rows.slice(0, 2).map((r) => r.id), ["Robot", "Batuhan"]);
  assert.equal(cleanHalfFreeze({ ...m.settings.halfFreeze, robot: null }), null);
  assert.equal(cleanHalfFreeze({ at: "x", players, robot: { points: 1, exact: 0, outcome: 0 } }), null);
  assert.equal(cleanHalfFreeze({ at: "2027-01-22T17:00:00Z", players: { Batuhan: players.Batuhan }, robot: { points: 1, exact: 0, outcome: 0 } }), null, "7 oyuncu şart");
  // cloneFull görüntüyü taşır
  assert.deepEqual(cloneFull(m).settings.halfFreeze.robot, { points: 200, exact: 0, outcome: 0 });
});

test("Kış Kupası: kura 1–8/2–7/3–6/4–5; tur haftanın puanıyla; eşitlikte tam, sonra sıra; ertelenen maç sayılmaz; Robot jokersiz", () => {
  const m = cupModel();
  const now = kick(21, 0);
  const cup = S.winterCup(m, now);
  assert.equal(cup.visible, true);
  assert.deepEqual(cup.seeds.map((s) => s.id), ["Batuhan", "Bora", "Furkan", "Ahmet", "Rıdvan", "Emre", "Samet", "Robot"]);
  const qf = cup.rounds[0];
  assert.equal(qf.label, "Çeyrek final");
  assert.deepEqual(qf.matches.map((x) => [x.a.id, x.b.id, x.winner]), [
    ["Batuhan", "Robot", "Robot"], ["Bora", "Samet", "Bora"], ["Furkan", "Emre", "Emre"], ["Ahmet", "Rıdvan", "Ahmet"],
  ]);
  assert.equal(qf.matches[0].b.points, 8 * 3, "18/8 ertelendi (21. haftada oynandı): sayılmaz");
  // yeni tarihi yalnız günüyle (kesin olmayan saat) belli olsa da aralık dışındaysa sayılmaz
  m.fixtures[18][8].tentative = true;
  assert.equal(S.winterCup(m, now).rounds[0].matches[0].b.points, 8 * 3, "18/8 yer tutucu saatle 21. haftada: sayılmaz");
  m.fixtures[18][8].kickoff = new Date(kick(18, 0) + DAY).toISOString();
  assert.equal(S.winterCup(m, now).rounds[0].matches[0].b.points, 9 * 3, "kesin olmayan saat ama günü aralıkta: sayılır");
  m.fixtures[18][8].kickoff = new Date(kick(21, 0)).toISOString();
  m.fixtures[18][8].tentative = false;
  assert.deepEqual([qf.matches[1].a.points, qf.matches[1].b.points], [3, 3]);
  assert.deepEqual([qf.matches[3].a.exact, qf.matches[3].b.exact], [2, 0]);
  // yarı final: (1–8) – (4–5), (2–7) – (3–6)
  const sf = cup.rounds[1];
  assert.deepEqual(sf.matches.map((x) => [x.a.id, x.b.id]), [["Robot", "Ahmet"], ["Bora", "Emre"]]);
  assert.equal(sf.matches[0].winner, "Robot");
  assert.equal(sf.matches[1].winner, "Bora", "0-0, tam 0-0 → ilk yarı sırası");
  assert.deepEqual(cup.rounds[2].matches.map((x) => [x.a.id, x.b.id, x.winner]), [["Robot", "Bora", "Robot"]]);
  assert.equal(cup.champion, "Robot");
  assert.deepEqual(S.cupOpponent(cup, "Ahmet", 19), { round: "yari", label: "Yarı final", opponent: { id: "Robot", robot: true, seed: 8 }, done: true, won: false });
  assert.equal(S.cupOpponent(cup, "Batuhan", 19), null, "elendi");
  assert.equal(S.cupOpponent(cup, "Bora", 17), null, "kupa haftası değil");
});

test("Kış Kupası: derbi çarpanı Robot'a da işler, joker işlemez; tur kesinleşmeden kazanan yok, aralıktan 48 saat sonra kesin", () => {
  const m = cupModel();
  m.settings = { rulesFromWeek: 18 };
  // 19. haftada derbi var mı? yoksa 19/0'ı derbi yap
  m.fixtures[19][0].home = "Galatasaray"; m.fixtures[19][0].away = "Fenerbahçe";
  m.jokers = dict(); m.jokers.Ahmet = dict(); m.jokers.Ahmet[19] = 0;
  pred(m, "Ahmet", 19, 0, 1, 0);
  const now = kick(21, 0);
  const sf = S.winterCup(m, now).rounds[1].matches[0];
  assert.equal(sf.a.id, "Robot");
  assert.equal(sf.a.points, 9 * 3 + 3, "Robot: 9 tam, derbi ×2, joker yok");
  assert.equal(sf.b.points, 3 * 2, "Ahmet: derbi ×2; derbideki (eski) joker çarpılmaz");
  // 19. haftada bir sonuç eksik: kesinleşmez (önde olan görünür)
  delete m.results[19][5];
  const mid = S.winterCup(m, kick(19, 8) + 3 * HOUR);
  const x = mid.rounds[1].matches[0];
  assert.equal(x.done, false);
  assert.equal(x.winner, null);
  assert.equal(x.live, true);
  assert.equal(x.leader, "Robot");
  assert.equal(mid.rounds[2].matches[0].a, null, "final rakibi henüz belli değil");
  const win = S.cupWindow(m, 19);
  assert.equal(win.start, kick(19, 0));
  assert.equal(win.end, kick(19, 0) + 5 * DAY);
  assert.equal(S.winterCup(m, win.end + 48 * HOUR).rounds[1].matches[0].done, true, "48 saat sonra eksik maç sayılmadan kesin");
  // kupa görünmez: 18. hafta başlamadan
  assert.equal(S.winterCup(m, kick(17, 0)).visible, false);
  assert.equal(S.cupOpponent(S.winterCup(m, kick(17, 0)), "Bora", 18), null);
});

test("onurlar ve ad yanı ikon: taç > kupa > yok (en fazla 1)", () => {
  const m = cupModel();
  const now = kick(21, 0);
  assert.deepEqual(S.honors(m, "Batuhan", now), [{ kind: "devre", title: "Devre şampiyonu" }]);
  let icons = S.nameIcons(m, now);
  assert.deepEqual(icons.Batuhan, { kind: "cup", title: "Devre şampiyonu" }, "20. haftada kimse puan almadı: taç yok");
  assert.equal(icons.Samet, null);
  assert.equal(Object.keys(icons).length, 7);
  pred(m, "Emre", 20, 0, 1, 0);
  pred(m, "Batuhan", 20, 1, 1, 0);
  icons = S.nameIcons(m, now);
  assert.deepEqual(icons.Emre, { kind: "crown", title: "20. haftanın birincisi" });
  assert.deepEqual(icons.Batuhan, { kind: "crown", title: "20. haftanın birincisi" }, "taç kupadan önce gelir");
});

test("lig tablosu: puan/averaj/gol; ilk 4 ve düşme hattı ayardan; sezon tahmini puanı ve 'şu an tutuyor'", () => {
  const m = model0();
  res(m, 1, 0, 3, 0);   // Galatasaray – Arca Çorum FK
  res(m, 1, 1, 1, 1);
  const t = S.leagueTable(m);
  assert.equal(t.played, 2);
  assert.equal(t.rows[0].team, FIXTURES[0][0][0]);
  assert.deepEqual([t.rows[0].points, t.rows[0].gd, t.rows[0].zone], [3, 3, "top4"]);
  assert.equal(t.rows[17].zone, "relegated");
  assert.equal(t.rows.filter((r) => r.zone === "relegated").length, 3);
  m.settings = { ...m.settings, relegationCount: 4 };
  assert.equal(relegationCount(m), 4);
  assert.equal(S.leagueTable(m).rows.filter((r) => r.zone === "relegated").length, 4);
  m.settings.relegationCount = 3;
  // sezon tahmini
  m.seasonPicks = dict();
  m.seasonPicks.Bora = { champion: ["Galatasaray"], top4: ["Galatasaray", "Fenerbahçe", "Göztepe", "Samsunspor"], relegated: [t.rows[17].team, "Kocaelispor", "Eyüpspor"] };
  m.seasonPicks.Emre = { champion: ["Fenerbahçe"] };
  const status = S.seasonPickStatus(m, "Bora");
  assert.equal(status.champion[0].holds, true);
  assert.equal(status.relegated[0].holds, true);
  assert.equal(S.seasonPickStatus(m, "Furkan").champion, null);
  let pts = S.seasonPickPoints(m);
  assert.deepEqual(pts.answered, []);
  assert.ok(pts.rows.every((r) => r.points === 0), "cevap yokken puan yok");
  m.seasonAnswers = { champion: ["Galatasaray"], top4: ["Galatasaray", "Fenerbahçe", "Trabzonspor", "Beşiktaş"] };
  pts = S.seasonPickPoints(m);
  const bora = pts.rows.find((r) => r.player === "Bora");
  assert.deepEqual([bora.champion, bora.top4, bora.relegated, bora.points, bora.picked, bora.rank], [1, 2, 0, 16, 3, 1]);
  assert.equal(pts.rows.find((r) => r.player === "Emre").picked, 1);
});

test("karne: en fazla 5 kutu (puan, tam + doğru fark, taraf, kıl payı, ruh ikizi); az veride kesir", async () => {
  const m = await createDemoStore({ storage: null, now: () => Date.parse("2026-12-12T09:00:00Z") }).load();
  const boxes = S.karneBoxes(m, "Batuhan");
  assert.deepEqual(boxes.map((b) => b.id), ["puan", "tam", "taraf", "kilpayi", "ikiz"]);
  assert.ok(boxes.length <= 5);
  assert.equal(boxes[0].value, seasonTable(m).rows.find((r) => r.player === "Batuhan").total);
  assert.match(boxes[1].sub, /^doğru fark %\d+$/);
  assert.match(boxes[1].text, /^%\d+$/);
  const near = S.nearMisses(m, "Batuhan");
  assert.equal(boxes[3].value, near.count);
  assert.ok(near.examples.length <= 3);
  for (const e of near.examples) assert.equal(Math.abs(e.pred.home - e.actual.home) + Math.abs(e.pred.away - e.actual.away), 1);
  const twin = S.soulMate(m, "Batuhan");
  assert.equal(boxes[4].text, twin.player);
  assert.notEqual(twin.player, "Batuhan");
  // az veri: kesir, ruh ikizi yok → hafta birinciliği
  const small = model0();
  res(small, 1, 0, 2, 0); res(small, 1, 1, 1, 1);
  pred(small, "Bora", 1, 0, 2, 0); pred(small, "Bora", 1, 1, 2, 2);
  const b2 = S.karneBoxes(small, "Bora");
  assert.equal(b2[1].text, "1/2");
  assert.equal(b2[1].sub, "doğru fark 1/2", "1-1 dedi değil 2-2 dedi, 1-1 bitti: fark doğru");
  assert.equal(b2[4].id, "birincilik");
  assert.equal(S.goalDiffHits(small, "Bora").count, 1);
});

test("sezon tahmini: kural (1 / 4 / düşen sayısı, bilinen ve farklı takımlar), kilit, görünürlük; cevap ve ayarlar", () => {
  const m = model0();
  const before = Date.parse(DEFAULT_SEASON_LOCK_AT) - 1;
  assert.equal(seasonLockAt(m), Date.parse(DEFAULT_SEASON_LOCK_AT));
  assert.equal(seasonLocked(m, before), false);
  assert.equal(seasonPickProblem(m, "Bora", "champion", ["Galatasaray"], before), null);
  assert.equal(seasonPickProblem(m, "Bora", "champion", ["Galatasaray", "Fenerbahçe"], before), "INVALID");
  assert.equal(seasonPickProblem(m, "Bora", "top4", ["Galatasaray", "Galatasaray", "Göztepe", "Samsunspor"], before), "INVALID");
  assert.equal(seasonPickProblem(m, "Bora", "relegated", ["Kocaelispor", "Mallory", "Göztepe"], before), "INVALID");
  assert.equal(seasonPickProblem(m, "Bora", "golkrali", ["Galatasaray"], before), "INVALID");
  assert.equal(seasonPickProblem(m, "Mallory", "champion", ["Galatasaray"], before), "INVALID");
  assert.equal(seasonPickProblem(m, "Bora", "champion", ["Galatasaray"], before + 1), "LOCKED");
  assert.equal(seasonPickProblem(m, "Bora", "champion", null, before + 1), "LOCKED", "kilitten sonra silinmez");
  assert.equal(applySeasonPick(m, "Bora", "champion", ["Galatasaray"], before), true);
  assert.equal(applySeasonPick(m, "Bora", "champion", ["Galatasaray"], before), false, "değişiklik yok");
  assert.throws(() => applySeasonPick(m, "Bora", "champion", ["Göztepe"], before + 1), { code: "LOCKED" });
  assert.equal(canSeeSeasonPick(m, "Emre", "Bora", before), false);
  assert.equal(canSeeSeasonPick(m, "Bora", "Bora", before), true);
  assert.equal(canSeeSeasonPick(m, "Emre", "Bora", before, true), true, "admin");
  assert.equal(canSeeSeasonPick(m, "Emre", "Bora", before + 1), true);
  // ayarlar
  assert.equal(seasonTeamCount(m, "relegated"), 3);
  applySetting(m, "relegation_count", 4, before);
  assert.equal(seasonTeamCount(m, "relegated"), 4);
  assert.throws(() => applySetting(m, "relegation_count", 7, before), { code: "INVALID" });
  assert.match(settingProblem(m, "season_lock_at", "2027-01-20", before), /saat dilimli/);
  applySetting(m, "season_lock_at", "2027-01-20T18:00:00+03:00", before);
  assert.equal(m.settings.seasonLockAt, "2027-01-20T15:00:00.000Z");
  const after = Date.parse("2027-01-20T15:00:00Z") + 1;
  assert.match(settingProblem(m, "season_lock_at", "2027-02-01T00:00:00Z", after), /yeniden açılamaz/);
  assert.equal(settingProblem(m, "season_lock_at", "2027-01-01T00:00:00Z", after), null, "geri almak serbest");
  assert.equal(settingProblem(m, "rules_from_week", 99, after), null);
  assert.equal(settingProblem(m, "baska", 1, after), "Bilinmeyen ayar.");
  // cevap (admin; kilitten bağımsız, sayı kuralı)
  applySeasonAnswer(m, "champion", ["Galatasaray"]);
  assert.throws(() => applySeasonAnswer(m, "relegated", ["Kocaelispor"]), { code: "INVALID" });
  applySeasonAnswer(m, "champion", null);
  assert.equal(m.seasonAnswers.champion, undefined);
});

test("eski biçim: __SEASON__ ve yeni ayarlar geri dönüşte korunur; düşmanca girdi rapora düşer; başka sezon yok sayılır", () => {
  const m = model0();
  m.settings = { rulesFromWeek: 16, seasonLockAt: "2027-01-15T09:00:00.000Z", relegationCount: 4 };
  m.seasonPicks = dict(); m.seasonPicks.Bora = { champion: ["Galatasaray"], top4: ["Galatasaray", "Fenerbahçe", "Göztepe", "Samsunspor"] };
  m.seasonAnswers = { champion: ["Fenerbahçe"] };
  const rec = toLegacy(m);
  assert.deepEqual(rec.__SETTINGS__, { rulesFromWeek: 16, seasonLockAt: "2027-01-15T09:00:00.000Z", relegationCount: 4 });
  assert.deepEqual(rec.__SEASON__, { season: SEASON, picks: { Bora: m.seasonPicks.Bora }, answers: { champion: ["Fenerbahçe"] } });
  const back = fromLegacy(JSON.parse(JSON.stringify(rec)));
  assert.deepEqual(back.report.skipped, []);
  assert.deepEqual({ ...back.model.seasonPicks.Bora }, m.seasonPicks.Bora);
  assert.equal(back.model.settings.relegationCount, 4);
  // sezon verisi olmayan kayıt: anahtar yazılmaz (eski site ve eski testler etkilenmez)
  assert.equal("__SEASON__" in toLegacy(model0()), false);
  // düşmanca
  const bad = fromLegacy({
    __SEASON__: { picks: { Mallory: {}, Bora: { champion: ["Galatasaray", "Galatasaray"], golkrali: ["X"], top4: "<img>" } }, answers: [] },
    __SETTINGS__: { seasonLockAt: "yarın", relegationCount: 9 },
  });
  const paths = bad.report.skipped.map((s) => s.path);
  for (const p of ["/__SEASON__/picks/Mallory", "/__SEASON__/picks/Bora/champion", "/__SEASON__/picks/Bora/golkrali",
    "/__SEASON__/picks/Bora/top4", "/__SEASON__/answers", "/__SETTINGS__/seasonLockAt", "/__SETTINGS__/relegationCount"]) {
    assert.ok(paths.includes(p), p);
  }
  assert.deepEqual(Object.keys(bad.model.seasonPicks), []);
  const other = fromLegacy({ __SEASON__: { season: "2025-26", picks: { Bora: { champion: ["Galatasaray"] } } } });
  assert.deepEqual(Object.keys(other.model.seasonPicks), []);
  assert.equal(other.report.skipped[0].path, "/__SEASON__/season");
});

test("sonuç uyarıları, sonuç kaydı biçimi, yedek hatırlatması", () => {
  const m = model0();
  const now = kick(20, 0) + 8 * HOUR;
  res(m, 20, 1, 1, 0);
  m.fixtures[20][2].status = "PST";
  m.fixtures[20][3].tentative = true;
  const w = resultWarnings(m, now);
  assert.deepEqual(w.filter((x) => x.week === 20).map((x) => [x.idx, x.kind]), [[0, "gecikti"]]);
  assert.ok(w.filter((x) => x.kind === "takip_bitti").length > 100, "eski haftaların sonuçsuz maçları");
  assert.ok(w.every((x, k) => k === 0 || Date.parse(w[k - 1].kickoff) <= Date.parse(x.kickoff)));
  // kayıt biçimi
  const log = normalizeResultLog([
    { id: 2, week: 3, idx: 1, home: "A", away: "B", op: "update", old_home: 1, old_away: 0, new_home: 2, new_away: 0,
      old_source: "api", new_source: "admin", actor: "Admin", at: "2026-12-12T10:00:00Z" },
    { id: 3, week: 99, idx: 1, op: "update", at: "2026-12-12T10:00:00Z" },
    { id: 4, week: 3, idx: 1, op: "drop", at: "2026-12-12T10:00:00Z" },
    { id: 5, week: 4, idx: 0, op: "insert", new_home: 1, new_away: 1, new_source: "hack", actor: "<b>", at: new Date("2026-12-12T11:00:00Z") },
  ]);
  assert.equal(log.length, 2);
  assert.deepEqual(log[0].old, { home: 1, away: 0, source: "api" });
  assert.deepEqual([log[1].home, log[1].new.source, log[1].actor], [FIXTURES[3][0][0], null, "<b>"]);
  assert.equal(normalizeWarnings([{ week: 3, idx: 1, kind: "gecikti", kickoff: "2026-12-12T10:00:00Z" }, { week: 3, idx: 1, kind: "x" }]).length, 1);
  // yedek: İstanbul takvim günü
  const t = Date.parse("2026-12-20T09:00:00Z");
  assert.deepEqual(backupStatus(null, t), { last: null, days: null, due: true });
  assert.deepEqual(backupStatus("2026-12-13T20:59:00Z", t), { last: "2026-12-13T20:59:00.000Z", days: 7, due: true });
  assert.equal(backupStatus("2026-12-13T21:01:00Z", t).days, 6, "İstanbul'da 14 Aralık");
  assert.equal(backupStatus("2026-12-19T10:00:00Z", t).due, false);
  assert.deepEqual(backupStatus("2027-02-02T09:00:00Z", t), { last: null, days: null, due: true }, "ileri tarihli damga yok sayılır");
});

test("demo şimdi: ?simdi ayrıştırma; verilmezse ya da taban andan önceyse veri BİREBİR aynı; sonrası maçlar tamamlanır", () => {
  assert.equal(parseDemoNow("?demo&simdi=2027-01-25T12:00:00+03:00"), Date.parse("2027-01-25T09:00:00Z"));
  assert.equal(parseDemoNow("?simdi=2027-01-25T12:00:00 03:00"), Date.parse("2027-01-25T09:00:00Z"), "+ boşluğa dönmüş");
  assert.equal(parseDemoNow("?simdi=2027-01-25T09:00:00Z"), Date.parse("2027-01-25T09:00:00Z"));
  for (const bad of ["?simdi=2027-01-25", "?simdi=2027-01-25T12:00", "?simdi=yarin", "?simdi=1999-01-01T00:00:00Z", "", "?demo"]) {
    assert.equal(parseDemoNow(bad), null, bad);
  }
  let real = 1000;
  const clock = demoClock("?simdi=2027-02-02T12:00:00+03:00", () => real);
  assert.equal(clock(), Date.parse("2027-02-02T09:00:00Z"));
  real += 5000;
  assert.equal(clock(), Date.parse("2027-02-02T09:00:05Z"), "saat ilerler");
  assert.equal(demoClock("?demo"), null);
  // taban veri: şimdi verilmezse verinin anı (gerçek sonuçlar); şimdiden sonra başlayan maç sonuçsuz
  assert.deepEqual(buildSeedRecord(), buildSeedRecord(DEMO_BASE_NOW));
  assert.deepEqual(buildSeedRecord().__RESULTS__["15"], { 5: { home: 0, away: 4 } }, "15. haftada yalnız Cuma maçı (Çorum 0–4 Amed)");
  const early = buildSeedRecord(Date.parse("2026-12-11T12:00:00Z"));
  assert.equal(early.__RESULTS__["15"], undefined, "Cuma maçı henüz oynanmadı");
  assert.deepEqual(early.__RESULTS__["14"], buildSeedRecord().__RESULTS__["14"]);
  // gerçek program: 16. hafta 18 Aralık Cuma; devre arasından sonra 17. hafta TheSportsDB yer tutucusu (kesin değil)
  const times = demoFixtureTimes();
  assert.equal(times[16][1].kickoff, "2026-12-18T17:00:00.000Z");
  assert.deepEqual({ ...times[17][0] }, { kickoff: "2027-01-17T12:00:00.000Z", status: null, tentative: true });
  // sonrası: 2027-02-09 → 18–20. haftalar sonuçlu, 21 değil; aynı maç her zaman aynı skor
  const late = buildSeed(Date.parse("2027-02-09T12:00:00Z")).model;
  for (const w of [15, 16, 17, 18, 19, 20]) assert.equal(Object.keys(late.results[w] || {}).length, MATCHES_PER_WEEK, `${w}. hafta`);
  assert.equal(late.results[21], undefined);
  const mid = buildSeed(Date.parse("2027-01-26T12:00:00Z")).model;
  assert.deepEqual({ ...mid.results[18][4] }, { ...late.results[18][4] });
  assert.ok(late.predictions.Batuhan[20], "açılmış haftaların tahminleri");
  assert.ok(Number.isInteger(late.jokers.Bora[19]), "jokerler");
  assert.equal(late.jokers.Samet?.[19], undefined, "Samet tek haftalarda jokeri unutur");
});

test("demo deposu: ?simdi ile kayıtsız zaman yolculuğu; kupa ve 2. yarı görünür; sezon tahmini, ayar, sonuç kaydı, uyarılar", async () => {
  const store = createDemoStore({ search: "?demo&simdi=2027-02-09T12:00:00+03:00" });
  assert.equal(store.persistent, false);
  assert.ok(Math.abs(store.now() - Date.parse("2027-02-09T09:00:00Z")) < 5000);
  const m = await store.load();
  const cup = S.winterCup(m, store.now());
  assert.equal(cup.visible, true);
  assert.ok(cup.champion, "final oynandı");
  assert.equal(S.secondHalfVisible(m, store.now()), true);
  assert.deepEqual(S.secondHalfTable(m).weeks, [18, 19, 20]);
  assert.equal(S.halfChampion(m, store.now()).frozen, true);
  // örnek sezon tahminleri; kilit geçti → yazılamaz
  assert.deepEqual({ ...m.seasonPicks.Batuhan }, DEMO_SEASON_PICKS.Batuhan);
  assert.equal(m.seasonPicks.Emre, undefined);
  await assert.rejects(store.saveSeasonPick("Emre", "champion", ["Galatasaray"]), { code: "LOCKED" });
  // gerçek demo (kilitten önce): yaz, sil, kalıcı
  const storage = new Map();
  const mem = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  const NOW = Date.parse("2026-12-12T09:00:00Z");
  const live = createDemoStore({ storage: mem, now: () => NOW });
  await live.saveSeasonPick("Emre", "champion", ["Fenerbahçe"]);
  await live.saveSeasonPick("Batuhan", "champion", null);
  await assert.rejects(live.saveSeasonPick("Emre", "top4", ["Fenerbahçe"]), { code: "INVALID" });
  await live.setSetting("relegation_count", 4);
  const again = await createDemoStore({ storage: mem, now: () => NOW }).load();
  assert.deepEqual([...again.seasonPicks.Emre.champion], ["Fenerbahçe"]);
  assert.equal(again.seasonPicks.Batuhan.champion, undefined, "silinen geri gelmez");
  assert.equal(again.settings.relegationCount, 4);
  assert.equal(again.settings.rulesFromWeek, 15, "kural haftası korunur");
  // sonuç kaydı: örnek + elle giriş
  let log = await live.resultLog();
  assert.ok(log.length > 0 && log.length <= 20);
  assert.ok(log.some((r) => r.actor === "Admin" && r.week === 13 && r.idx === 2), "elle düzeltme örneği");
  await live.saveResults(15, { 3: { home: 2, away: 2 } });
  log = await live.resultLog(5);
  assert.equal(log.length, 5);
  assert.deepEqual([log[0].op, log[0].week, log[0].idx, log[0].new.home, log[0].new.source, log[0].actor], ["insert", 15, 3, 2, "admin", "Admin"]);
  await live.saveResults(15, { 3: null });
  assert.equal((await live.resultLog(1))[0].op, "delete");
  // uyarılar: 15. haftanın Cumartesi maçı (12 Aralık 13:00 UTC) sonucu silinince "gecikti"
  const w = createDemoStore({ storage: null, now: () => Date.parse("2026-12-13T12:00:00Z") });
  assert.ok(!(await w.resultWarnings()).some((x) => x.week === 15), "verinin anından sonra oynanan maçlar örnek skorla dolu");
  await w.saveResults(15, { 2: null });
  const warn = await w.resultWarnings();
  assert.ok(warn.some((x) => x.week === 15 && x.idx === 2 && x.kind === "gecikti"));
});
