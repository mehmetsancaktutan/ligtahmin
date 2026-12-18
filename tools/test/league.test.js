// 7. tur motoru (js/league.js) — gerçek TheSportsDB verisiyle (tools/test/fixtures/tsdb): lig tablosu (elle doğrulanmış
// 1. hafta), ev/deplasman toplamı = genel, form kronolojik, takım fikstürü, maç bağlamı, sıra geçmişi, H2H, goller, hafta programı;
// üretici betikler (demo-real, geçmiş, takımlar, gol SQL'i) eksik arşivle çalışır.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyModel } from "../../js/legacy.js";
import { baseFixtures } from "../../js/store.js";
import { dict } from "../../js/util.js";
import * as L from "../../js/league.js";
import { leagueTable as seasonLeagueTable } from "../../js/stats-season.js";
import { seasonMatches, parseRound, parseTimeline, isPlaceholderRound } from "../tsdb-lib.mjs";
import { buildDemoReal, dataAt } from "../build-demo-real.mjs";
import { buildHistory } from "../build-history.mjs";
import { buildTeams } from "../build-teams.mjs";
import { buildGoalsSql } from "../build-goals-sql.mjs";
import { DEMO_REAL_MATCHES, DEMO_REAL_AT } from "../../js/demo-real.js";
import { HISTORY_MATCHES } from "../../js/data-history.js";
import { createDemoStore } from "../../js/store-demo.js";

/** Gerçek veriden model: saatler, durum, tentatif; upToWeek'e kadar sonuçlar. */
function realModel(upToWeek = 34) {
  const m = emptyModel();
  m.fixtures = baseFixtures();
  for (const x of seasonMatches()) {
    Object.assign(m.fixtures[x.week][x.idx], { kickoff: x.kickoff, status: x.status, tentative: x.tentative });
    if (x.finished && x.week <= upToWeek) (m.results[x.week] ??= dict())[x.idx] = { home: x.home, away: x.away };
  }
  return m;
}
const row = (t, team) => t.rows.find((r) => r.team === team);

test("lig tablosu: 1. hafta sonrası (elle doğrulandı) — P, AV, AG, ad (Türkçe sıra)", () => {
  const t = L.leagueTable(realModel(1));
  assert.equal(t.played, 9);
  assert.deepEqual(t.rows.map((r) => r.team), [
    "Amed Sportif Faaliyetler", "İstanbul Başakşehir", "Gençlerbirliği", "Beşiktaş", "Çaykur Rizespor", "Göztepe", "Samsunspor",
    "Arca Çorum FK", "Galatasaray", "Corendon Alanyaspor", "Gaziantep FK", "Kasımpaşa", "Trabzonspor", "Fenerbahçe", "Eyüpspor",
    "Konyaspor", "Kocaelispor", "Erzurumspor FK",
  ]);
  const amed = row(t, "Amed Sportif Faaliyetler");
  assert.deepEqual([amed.rank, amed.played, amed.won, amed.drawn, amed.lost, amed.gf, amed.ga, amed.gd, amed.points, amed.zone],
    [1, 1, 1, 0, 0, 3, 0, 3, 3, "top4"]);
  const fb = row(t, "Fenerbahçe");
  assert.deepEqual([fb.won, fb.lost, fb.gf, fb.ga, fb.gd, fb.points, fb.form], [0, 1, 1, 2, -1, 0, ["M"]]);
  assert.equal(row(t, "Erzurumspor FK").zone, "relegated");
  assert.equal(row(t, "Kocaelispor").zone, "relegated");
  assert.equal(row(t, "Konyaspor").zone, "relegated", "son 3 (relegation_count varsayılan 3)");
  assert.equal(row(t, "Eyüpspor").zone, null);
  assert.equal(t.note, L.LEAGUE_NOTE);
  // 2. hafta: Galatasaray B + G (4-0 Erzurum deplasmanı)
  const t2 = L.leagueTable(realModel(34), { upToWeek: 2 });
  const gs = row(t2, "Galatasaray");
  assert.deepEqual([gs.played, gs.points, gs.gf, gs.ga, gs.form], [2, 4, 6, 2, ["B", "G"]]);
  assert.deepEqual(gs.formMatches.map((x) => [x.week, x.opponent, x.venue, x.gf, x.ga]),
    [[1, "Arca Çorum FK", "home", 2, 2], [2, "Erzurumspor FK", "away", 4, 0]]);
});

test("lig tablosu: iç saha + deplasman toplamı = genel (her takım, her sütun); stats-season eski imza aynı sırayı verir", () => {
  const m = realModel();
  const all = L.leagueTable(m), home = L.leagueTable(m, { venue: "home" }), away = L.leagueTable(m, { venue: "away" });
  assert.equal(all.played, 127, "12 Aralık: 14 hafta + 15. haftanın Cuma maçı");
  for (const r of all.rows) {
    const h = row(home, r.team), a = row(away, r.team);
    for (const k of ["played", "won", "drawn", "lost", "gf", "ga", "gd", "points"]) assert.equal(h[k] + a[k], r[k], `${r.team} ${k}`);
  }
  assert.equal(all.rows.reduce((n, r) => n + r.played, 0), 2 * 127);
  assert.equal(home.venue, "home");
  assert.deepEqual(seasonLeagueTable(m).rows.map((r) => [r.team, r.rank, r.points]), all.rows.map((r) => [r.team, r.rank, r.points]));
  assert.ok(all.rows.every((r, k) => k === 0 || all.rows[k - 1].points >= r.points));
});

test("form kronolojik (başlama saatine göre, son 5) ve takım fikstürü (34 maç, 17 iç saha, tentatif işaretli)", () => {
  const m = realModel();
  const t = L.leagueTable(m);
  for (const team of ["Galatasaray", "Arca Çorum FK", "Fenerbahçe"]) {
    const fixtures = L.teamFixtures(m, team);
    assert.equal(fixtures.length, 34);
    assert.equal(fixtures.filter((f) => f.venue === "home").length, 17);
    const played = fixtures.filter((f) => f.played).sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
    assert.deepEqual(row(t, team).form, played.slice(-5).map((f) => f.result), team);
    assert.equal(row(t, team).played, played.length);
  }
  const gs = L.teamFixtures(m, "Galatasaray");
  assert.deepEqual(gs[1], {
    week: 2, idx: 0, opponent: "Erzurumspor FK", venue: "away", kickoff: "2026-08-21T18:30:00.000Z", tentative: false, status: "FT",
    postponed: false, played: true, score: { gf: 4, ga: 0 }, result: "G",
  });
  assert.equal(gs[16].tentative, true, "17. hafta TheSportsDB yer tutucusu");
  assert.equal(gs[16].played, false);
  // ertelenen maç işaretli
  m.fixtures[16][0].status = "PST";
  assert.equal(L.teamFixtures(m, "Trabzonspor").find((f) => f.week === 16).postponed, true);
});

test("maç bağlamı: maçtan ÖNCEKİ form ve gol ortalaması, önceki haftanın sırası, ilk yarı maçı, son karşılaşmalar", () => {
  const m = realModel();
  // 2. hafta Erzurumspor – Galatasaray (0-4): önce yalnız 1. hafta
  const c = L.matchContext(m, 2, 0);
  assert.deepEqual([c.home.team, c.home.rank, c.home.form, c.home.played, c.home.gfAvg, c.home.gaAvg],
    ["Erzurumspor FK", 18, ["M"], 1, 0, 3]);
  assert.deepEqual([c.away.team, c.away.rank, c.away.form, c.away.gfAvg], ["Galatasaray", 9, ["B"], 2]);
  assert.equal(c.firstLeg, null);
  // 1. hafta: sıra yok (önceki tablo boş)
  assert.equal(L.matchContext(m, 1, 0).home.rank, null);
  // 18. hafta Çorum – Galatasaray: ilk yarı maçı 1. hafta GS 2–2 Çorum; form son 5
  const r = L.matchContext(m, 18, 6);
  assert.deepEqual(r.firstLeg, { week: 1, idx: 0, home: "Galatasaray", away: "Arca Çorum FK", homeGoals: 2, awayGoals: 2 });
  assert.equal(r.home.form.length, 5);
  assert.deepEqual(r.away.form, L.leagueTable(m).rows.find((x) => x.team === "Galatasaray").form);
  assert.ok(r.h2h.matches.length >= 1 && r.h2h.matches[0].season === "2026-27", "bu sezonki maç en üstte");
});

test("sıra geçmişi: hafta hafta, tabloyla aynı; oynanan son haftaya kadar", () => {
  const m = realModel();
  const h = L.positionHistory(m, "Galatasaray");
  assert.equal(h.length, 15);
  assert.deepEqual(h[0], { week: 1, rank: 9, points: 1, played: 1 });
  for (const x of h) assert.equal(x.rank, row(L.leagueTable(m, { upToWeek: x.week }), "Galatasaray").rank);
  assert.deepEqual(L.positionHistory(realModel(0), "Galatasaray"), []);
});

test("son karşılaşmalar (H2H): bu sezon + geçmiş sezonlar, en yeniden eskiye, en çok 5; özet", () => {
  const m = realModel();
  const h = L.headToHeadHistory(m, "Galatasaray", "Fenerbahçe");
  assert.equal(h.matches.length, 5);
  assert.equal(h.matches[0].season, "2026-27");
  assert.deepEqual([h.matches[0].home, h.matches[0].away, h.matches[0].date], ["Galatasaray", "Fenerbahçe", "2026-10-26"]);
  for (let k = 1; k < h.matches.length; k++) assert.ok(h.matches[k - 1].date >= h.matches[k].date);
  assert.equal(h.summary.wins.Galatasaray + h.summary.wins["Fenerbahçe"] + h.summary.draws, 5);
  for (const x of h.matches) {
    assert.equal(x.winner, x.homeGoals > x.awayGoals ? x.home : x.homeGoals < x.awayGoals ? x.away : null);
  }
  // geçmiş veri yalnız bu sezonun takımları arasında
  assert.ok(HISTORY_MATCHES.length > 100);
  const names = new Set(Object.keys((await_import_data()).CLUBS));
  assert.ok(HISTORY_MATCHES.every(([, , a, b]) => names.has(a) && names.has(b)));
  // hiç karşılaşmamışlar
  assert.deepEqual(L.headToHeadHistory(emptyModel(), "Kocaelispor", "Arca Çorum FK", { limit: 3 }).summary.total <= 3, true);
});
import * as DATA from "../../js/data.js";
const await_import_data = () => DATA;

test("goller: maç listesi (tam/eksik), gol krallığı (kendi kalesine sayılmaz, takım), takımın golcüleri", () => {
  const m = emptyModel();
  m.fixtures = baseFixtures();
  m.results[1] = { 0: { home: 2, away: 2 }, 1: { home: 1, away: 1 } };
  m.results[2] = { 0: { home: 0, away: 4 } };
  m.goals = {
    1: {
      0: [{ minute: 53, side: "home", player: "Osimhen", assist: null, kind: "goal" },
        { minute: 59, side: "away", player: "Kyziridis", assist: null, kind: "goal" },
        { minute: 61, side: "away", player: "Ramírez", assist: null, kind: "goal" },
        { minute: 80, side: "home", player: "Söyüncü", assist: null, kind: "own" }],
      1: [{ minute: 10, side: "home", player: "X", assist: null, kind: "goal" }],
    },
    2: { 0: [{ minute: 5, side: "away", player: "Osimhen", assist: null, kind: "penalty" }] },
  };
  const g = L.matchGoals(m, 1, 0);
  assert.equal(g.complete, true);
  assert.deepEqual(g.home.map((x) => x.player), ["Osimhen", "Söyüncü"]);
  assert.equal(L.matchGoals(m, 1, 1).complete, false, "1-1 ama tek gol kayıtlı");
  assert.equal(L.matchGoals(m, 3, 0), null);
  const top = L.topScorers(m);
  assert.deepEqual(top.rows.map((r) => [r.rank, r.player, r.team, r.goals, r.penalties]), [
    [1, "Osimhen", "Galatasaray", 2, 1], [2, "Kyziridis", "Arca Çorum FK", 1, 0], [2, "Ramírez", "Arca Çorum FK", 1, 0], [2, "X", "Kasımpaşa", 1, 0],
  ]);
  assert.equal(top.total, 5);
  assert.equal(top.complete, false);
  assert.deepEqual(L.teamScorers(m, "Arca Çorum FK").rows.map((r) => r.player), ["Kyziridis", "Ramírez"]);
  assert.equal(L.topScorers(m, { limit: 1 }).rows.length, 1);
  // farklı takımlarda aynı ad: iki ayrı satır (gol sayıları toplanmaz)
  m.results[2][1] = { home: 1, away: 0 };
  m.goals[2][1] = [{ minute: 30, side: "home", player: "Kyziridis", assist: null, kind: "goal" }];
  const homeOf21 = m.fixtures[2][1].home;
  assert.notEqual(homeOf21, "Arca Çorum FK");
  const same = L.topScorers(m, { limit: 0 }).rows.filter((r) => r.player === "Kyziridis");
  assert.deepEqual(same.map((r) => [r.team, r.goals]).sort(), [["Arca Çorum FK", 1], [homeOf21, 1]].sort());
  // demo: gerçek arşiv golleri, oyuncu adları olduğu gibi
  return createDemoStore({ storage: null, now: () => Date.parse(DEMO_REAL_AT) }).load().then((dm) => {
    const t = L.topScorers(dm);
    assert.ok(t.rows.length === 10 && t.rows[0].goals >= 3, `gol kralı ${t.rows[0]?.player}`);
    assert.ok(t.matches > 30);
  });
});

test("hafta programı: gün gün (İstanbul), kapanış; tentatif hafta; takım bilgisi", () => {
  const m = realModel();
  const p = L.weekProgram(m, 15, Date.parse("2026-12-10T12:00:00Z"));
  assert.deepEqual(p.days.map((d) => [d.date, d.matches.length]), [["2026-12-11", 1], ["2026-12-12", 3], ["2026-12-13", 4], ["2026-12-14", 1]]);
  assert.equal(p.days[0].matches[0].home, "Arca Çorum FK");
  assert.equal(p.close.at, "2026-12-11T16:00:00.000Z");
  assert.equal(p.close.closed, false);
  assert.equal(p.tentative, false);
  const t = L.weekProgram(m, 17, Date.parse("2027-01-10T12:00:00Z"));
  assert.equal(t.tentative, true);
  assert.equal(t.close.at, "2027-01-15T16:00:00.000Z");
  assert.deepEqual(L.weekProgram(emptyModel(), 3, 0).unknown.length, 9);
  const info = L.teamInfo("Galatasaray");
  assert.equal(info.code, "GS");
  assert.ok(info.stadium === null || typeof info.stadium === "string");
  assert.equal(L.teamInfo("Mallory"), null);
});

test("üretici betikler: gerçek veriyle tutarlı; eksik/boş arşivle çalışır (alanlar null, gol yok)", () => {
  // demo-real.js güncel üretimle aynı biçimde: 306 maç, 127 sonuç, veri anı
  const empty = mkdtempSync(join(tmpdir(), "akd-arsiv-"));
  const r = buildDemoReal(empty);
  assert.equal(r.matches, 306);
  assert.equal(r.finished, 127);
  assert.equal(r.goals, 0, "gol arşivi yokken gol yok");
  assert.equal(r.at, DEMO_REAL_AT);
  assert.equal(DEMO_REAL_MATCHES.length, 306);
  assert.equal(dataAt([{ kickoff: "2026-01-01T10:00:00Z", finished: true }]), "2026-01-01T12:00:00.000Z");
  assert.equal(buildHistory(empty).matches, 0);
  const teams = buildTeams(empty);
  assert.equal(teams.found, 0);
  assert.match(teams.text, /"Galatasaray": Object\.freeze\(\{"stadium":null,"founded":null,"short":null\}\)/);
  assert.match(buildGoalsSql(empty).text, /arşivde gol yok/);
  // küçük sahte arşiv: bir gol dosyası, bir geçmiş tur, bir takım (dış adres alınmaz)
  const dir = mkdtempSync(join(tmpdir(), "akd-arsiv-"));
  for (const d of ["gol", "sezon", "takim"]) mkdirSync(join(dir, d));
  const ev = JSON.parse(readFileSync(new URL("../test/fixtures/tsdb/r1.json", import.meta.url))).events[0];
  writeFileSync(join(dir, "gol", `${ev.idEvent}.json`), JSON.stringify({ timeline: [
    { idTimeline: "9", strTimeline: "Goal", strTimelineDetail: "Normal Goal", strHome: "Yes", strPlayer: "O'Neil", intTime: "7" }] }));
  writeFileSync(join(dir, "sezon", "2025-2026-r1.json"), JSON.stringify({ events: [
    { idEvent: "1", strStatus: "FT", idHomeTeam: "133804", idAwayTeam: "133807", intHomeScore: "1", intAwayScore: "0", strTimestamp: "2025-09-20T17:00:00" },
    { idEvent: "2", strStatus: "FT", idHomeTeam: "133804", idAwayTeam: "999999", intHomeScore: "1", intAwayScore: "0", strTimestamp: "2025-09-27T17:00:00" }] }));
  writeFileSync(join(dir, "takim", "133804.json"), JSON.stringify({ teams: [{ idTeam: "133804", strStadium: "Rams Park", intFormedYear: "1905", strTeamShort: "GAL", strWebsite: "www.x.com" }] }));
  assert.equal(buildDemoReal(dir).goals, 1);
  const sql = buildGoalsSql(dir).text;
  assert.ok(sql.includes("'O''Neil'"), "tırnak kaçışı");
  assert.ok(sql.includes("on conflict (tsdb_id) do nothing"));
  const hist = buildHistory(dir);
  assert.equal(hist.matches, 1, "ligde olmayan takımla maç alınmaz");
  assert.ok(hist.text.includes('["2025-26","2025-09-20","Galatasaray","Fenerbahçe",1,0]'));
  const tm = buildTeams(dir);
  assert.equal(tm.found, 1);
  assert.ok(tm.text.includes('"Galatasaray": Object.freeze({"stadium":"Rams Park","founded":1905,"short":"GAL"})'));
  assert.ok(!tm.text.includes("www"));
});

test("TheSportsDB ayrıştırma: yer tutucu tur kesin değil, 00:00 o günün başı, kaçan penaltı gol değil", () => {
  const r17 = JSON.parse(readFileSync(new URL("../test/fixtures/tsdb/r17.json", import.meta.url)));
  assert.equal(isPlaceholderRound(r17.events), true);
  assert.ok(parseRound(r17).every((x) => x.tentative && !x.finished));
  const ev = { ...r17.events[0], strTimestamp: "2027-01-20T00:00:00", dateEvent: "2027-01-20", strTime: "00:00:00" };
  const [x] = parseRound({ events: [ev] });
  assert.deepEqual([x.kickoff, x.tentative], ["2027-01-19T21:00:00.000Z", true]);
  const goals = parseTimeline({ timeline: [
    { strTimeline: "Goal", strTimelineDetail: "Missed Penalty", strHome: "Yes", strPlayer: "A", intTime: "5" },
    { strTimeline: "Goal", strTimelineDetail: "Own Goal", strHome: "No", strPlayer: "B", strAssist: "C", intTime: "9" },
    { strTimeline: "subst", strTimelineDetail: "Substitution 1", strHome: "No", strPlayer: "D", intTime: "46" },
  ] });
  assert.deepEqual(goals, [{ minute: 9, side: "away", player: "B", assist: null, kind: "own", tsdbId: null }]);
});
