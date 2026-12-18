// 5. tur (80_season.sql): sezon ayarları, sonuç kaydı ve uyarıları, sezon tahmini (RLS + kilit + doğrulama + puan),
// devre dondurma (private.freeze_half) — JS motoruyla (js/stats-season.js, js/store.js) birebir.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SKIP, freshDb, setupUsers, createUser, asUser, asAnon, rejects, one, rows, readPart, TEST_RULES_FROM_WEEK,
} from "./helpers.js";
import { PLAYERS, FIXTURES, SEASON, DEFAULT_SEASON_LOCK_AT } from "../../../js/data.js";
import { buildModel } from "../../../js/store-supabase.js";
import { firstHalfStandings, seasonPickPoints } from "../../../js/stats-season.js";
import { resultWarnings } from "../../../js/store.js";
import { seededRandom } from "../../../js/util.js";

const PID = Object.fromEntries(PLAYERS.map((p, i) => [p, i + 1]));
const setLock = (db, sql) => db.query(`update public.app_settings set value = to_jsonb(to_char((${sql}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) where key = 'season_lock_at'`);
const pick = (db, uid, pid, q, teams, season = null) => asUser(db, uid, (tx) => (season
  ? tx.query("insert into public.season_picks (season, player_id, question, teams) values ($1, $2, $3, $4)", [season, pid, q, teams])
  : tx.query("insert into public.season_picks (player_id, question, teams) values ($1, $2, $3)", [pid, q, teams])));
const TOP4 = ["Galatasaray", "Fenerbahçe", "Beşiktaş", "Trabzonspor"];
const REL = ["Kocaelispor", "Erzurumspor FK", "Arca Çorum FK"];

test("80_season: varsayılan ayarlar; admin_set_setting doğrular; kilit geçince ileri alınamaz; yeniden çalıştırılabilir", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const got = await asUser(db, ids.Bora, (tx) => one(tx, "select public.season_lock_at() a, public.relegation_count() r, public.current_season() s"));
  assert.equal(got.a.toISOString(), DEFAULT_SEASON_LOCK_AT);
  assert.equal(got.r, 3);
  assert.equal(got.s, SEASON);
  const set = (uid, k, v) => asUser(db, uid, (tx) => tx.query("select public.admin_set_setting($1, $2::jsonb)", [k, v]));
  await rejects(set(ids.Bora, "relegation_count", "4"), /yalnız admin/);
  for (const bad of ["0", "7", "2.5", '"3"', "null"]) await rejects(set(ids.admin, "relegation_count", bad), /1-6/, bad);
  await set(ids.admin, "relegation_count", "4");
  assert.equal((await one(db, "select public.relegation_count() r")).r, 4);
  for (const bad of ['"2027-01-15"', '"2027-01-15T12:00:00"', '"yarın"', "1700000000", '"1999-01-01T00:00:00Z"']) {
    await rejects(set(ids.admin, "season_lock_at", bad), /ISO zaman/, bad);
  }
  await set(ids.admin, "season_lock_at", '"2027-01-20T18:00:00+03:00"');
  assert.equal((await one(db, "select public.season_lock_at() a")).a.toISOString(), "2027-01-20T15:00:00.000Z");
  // tablo düzeyinde de bozuk değer giremez
  await rejects(db.query("update public.app_settings set value = '\"x\"' where key = 'season_lock_at'"), /app_settings_season_lock_at/);
  await rejects(db.query("update public.app_settings set value = '9' where key = 'relegation_count'"), /app_settings_relegation_count/);
  await rejects(db.query("insert into public.app_settings values ('half_freeze', '[1]')"), /app_settings_half_freeze/);
  await rejects(set(ids.admin, "half_freeze", "{}"), /bilinmeyen ayar/, "dondurma yalnız sunucudan");
  // kilit geçti: ileri alınamaz, geri alınabilir
  await setLock(db, "now() - interval '1 hour'");
  await rejects(set(ids.admin, "season_lock_at", '"2099-01-01T00:00:00Z"'), /yeniden açılamaz/);
  await set(ids.admin, "season_lock_at", '"2026-01-01T00:00:00Z"');
  // yeniden çalıştırma: veri ve ayarlar korunur
  await db.exec(readPart("80_season.sql"));
  assert.equal((await one(db, "select public.relegation_count() r")).r, 4, "var olan ayarın üstüne yazılmaz");
  assert.equal((await one(db, "select public.rules_from_week() r")).r, TEST_RULES_FROM_WEEK);
});

test("season_picks: sahip yazar; kilitten önce başkası göremez; kilitten sonra herkes görür, kimse yazamaz; doğrulama", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await setLock(db, "now() + interval '1 day'");
  await pick(db, ids.Bora, PID.Bora, "champion", ["Galatasaray"]);
  await pick(db, ids.Bora, PID.Bora, "top4", TOP4);
  await pick(db, ids.Furkan, PID.Furkan, "relegated", REL);
  await rejects(pick(db, ids.Bora, PID.Batuhan, "champion", ["Galatasaray"]), /row-level security/, "başkası adına yok");
  await rejects(pick(db, ids.admin, PID.Bora, "relegated", REL), /row-level security/, "admin oyuncu değil");
  await rejects(pick(db, ids.Bora, PID.Bora, "relegated", REL.slice(0, 2)), /3 takım gerekli/);
  await rejects(pick(db, ids.Bora, PID.Bora, "relegated", ["Kocaelispor", "Kocaelispor", "Göztepe"]), /iki kez/);
  await rejects(pick(db, ids.Bora, PID.Bora, "relegated", ["Kocaelispor", "Mallory FK", "Göztepe"]), /bilinmeyen takım/);
  await rejects(pick(db, ids.Bora, PID.Bora, "golkrali", ["Galatasaray"]), /season_picks_question_check|check constraint/);
  await rejects(pick(db, ids.Bora, PID.Bora, "relegated", REL, "2025-26"), /row-level security/, "yalnız güncel sezon");
  // görünürlük
  const seen = (uid) => asUser(db, uid, (tx) => rows(tx, "select player_id, question from public.season_picks order by player_id, question"));
  assert.deepEqual(await seen(ids.Furkan), [{ player_id: 3, question: "relegated" }], "kilitten önce yalnız kendi");
  assert.equal((await seen(ids.admin)).length, 3, "admin hepsini görür");
  await rejects(asAnon(db, (tx) => tx.query("select * from public.season_picks")), /permission denied/);
  const stranger = await createUser(db, "yabanci@example.com");
  // kilitten önce değiştir / sil
  await asUser(db, ids.Bora, (tx) => tx.query("update public.season_picks set teams = '{Fenerbahçe}' where player_id = 2 and question = 'champion'"));
  const upd = await asUser(db, ids.Furkan, (tx) => tx.query("update public.season_picks set teams = '{Göztepe}' where player_id = 2 and question = 'champion'"));
  assert.equal(upd.affectedRows, 0, "başkasınınki değişmez");
  // kilit
  await setLock(db, "now() - interval '1 minute'");
  assert.equal((await seen(ids.Furkan)).length, 3, "kilitten sonra herkes görür");
  assert.deepEqual(await seen(stranger), [], "üye olmayan görmez");
  const up2 = await asUser(db, ids.Bora, (tx) => tx.query("update public.season_picks set teams = '{Galatasaray}' where player_id = 2 and question = 'champion'"));
  assert.equal(up2.affectedRows, 0, "kilitten sonra değişmez");
  await rejects(pick(db, ids.Bora, PID.Bora, "relegated", REL), /row-level security/, "kilitten sonra eklenmez");
  const del = await asUser(db, ids.Bora, (tx) => tx.query("delete from public.season_picks where player_id = 2"));
  assert.equal(del.affectedRows, 0, "kilitten sonra silinmez");
  assert.deepEqual((await one(db, "select teams from public.season_picks where player_id = 2 and question = 'champion'")).teams, ["Fenerbahçe"]);
  // yayında değil
  const pub = (await rows(db, "select tablename from pg_publication_tables where pubname = 'supabase_realtime'")).map((r) => r.tablename);
  for (const t of ["season_picks", "season_answers", "result_log"]) assert.ok(!pub.includes(t), t);
});

test("season_answers yalnız admin; season_points js seasonPickPoints ile aynı (10 / 3 / 3)", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await setLock(db, "now() + interval '1 day'");
  const plan = {
    Batuhan: { champion: ["Galatasaray"], top4: TOP4, relegated: REL },
    Bora: { champion: ["Fenerbahçe"], top4: ["Galatasaray", "Göztepe", "Samsunspor", "Konyaspor"], relegated: ["Kocaelispor", "Kasımpaşa", "Eyüpspor"] },
    Furkan: { top4: ["Beşiktaş", "Göztepe", "Kasımpaşa", "Eyüpspor"] },
    Emre: { champion: ["Galatasaray"] },
  };
  for (const [p, qs] of Object.entries(plan)) for (const [q, teams] of Object.entries(qs)) await pick(db, ids[p], PID[p], q, teams);
  const ans = (uid, q, teams) => asUser(db, uid, (tx) => tx.query("insert into public.season_answers (question, teams) values ($1, $2)", [q, teams]));
  await rejects(ans(ids.Bora, "champion", ["Galatasaray"]), /row-level security/);
  await rejects(ans(ids.admin, "top4", TOP4.slice(0, 3)), /4 takım gerekli/);
  await ans(ids.admin, "champion", ["Galatasaray"]);
  await ans(ids.admin, "top4", ["Galatasaray", "Fenerbahçe", "Göztepe", "Samsunspor"]);
  await ans(ids.admin, "relegated", ["Kocaelispor", "Kasımpaşa", "Gençlerbirliği"]);
  assert.equal((await asUser(db, ids.Samet, (tx) => rows(tx, "select * from public.season_answers"))).length, 3, "üyeler okur");
  // kilitten önce oyuncu yalnız kendi puanını görür (başkasının tahmini gizli)
  assert.deepEqual((await asUser(db, ids.Bora, (tx) => rows(tx, "select player_id from public.season_points"))).map((r) => r.player_id), [2]);
  await setLock(db, "now() - interval '1 minute'");
  const sp = await asUser(db, ids.Samet, (tx) => rows(tx, "select player_id, champion_hits, top4_hits, relegated_hits, points from public.season_points"));
  const model = buildModel({
    players: PLAYERS.map((name, k) => ({ id: k + 1, name })),
    seasonPicks: await rows(db, "select season, player_id, question, teams from public.season_picks"),
    seasonAnswers: await rows(db, "select season, question, teams from public.season_answers"),
  }).model;
  const js = seasonPickPoints(model).rows;
  for (const r of js) {
    const got = sp.find((x) => x.player_id === PID[r.player]) ?? { champion_hits: 0, top4_hits: 0, relegated_hits: 0, points: 0 };
    assert.deepEqual([got.champion_hits, got.top4_hits, got.relegated_hits, got.points], [r.champion, r.top4, r.relegated, r.points], r.player);
  }
  assert.equal(js.find((r) => r.player === "Batuhan").points, 10 + 2 * 3 + 1 * 3);
  assert.equal(js.find((r) => r.player === "Bora").points, 0 + 3 * 3 + 2 * 3);
});

test("result_log: results'a her yazma kaydedilir (kim, kaynak, eski, yeni); yalnız admin okur", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const up = (uid, w, i, h, a) => asUser(db, uid, (tx) => tx.query(
    "insert into public.results (week, idx, home, away) values ($1,$2,$3,$4) on conflict (week, idx) do update set home = excluded.home, away = excluded.away",
    [w, i, h, a]));
  await up(ids.admin, 3, 1, 2, 1);
  await up(ids.admin, 3, 1, 2, 1);                 // değişmeyen güncelleme kaydedilmez
  await up(ids.admin, 3, 1, 2, 2);
  await asUser(db, ids.admin, (tx) => tx.query("delete from public.results where week = 3 and idx = 1"));
  // sunucu (otomatik sonuç): kimlik yok, kaynak api
  await db.query("insert into public.results (week, idx, home, away, source) values (4, 0, 0, 0, 'api')");
  // admin aynı zamanda oyuncu olabilir: ad görünür
  await db.query("insert into public.admins (user_id) values ($1)", [ids.Rıdvan]);
  await up(ids.Rıdvan, 4, 0, 1, 0);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("select * from public.admin_result_log()")), /yalnız admin/);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("select * from public.result_log")), /permission denied/);
  await rejects(asUser(db, ids.admin, (tx) => tx.query("insert into public.result_log (week, idx, op) values (1, 0, 'insert')")), /permission denied/);
  const log = await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_result_log(10)"));
  assert.deepEqual(log.map((r) => [r.op, r.week, r.idx, r.old_home, r.old_away, r.new_home, r.new_away, r.old_source, r.new_source, r.actor]), [
    ["update", 4, 0, 0, 0, 1, 0, "api", "admin", "Rıdvan"],
    ["insert", 4, 0, null, null, 0, 0, null, "api", null],
    ["delete", 3, 1, 2, 2, null, null, "admin", null, "Admin"],
    ["update", 3, 1, 2, 1, 2, 2, "admin", "admin", "Admin"],
    ["insert", 3, 1, null, null, 2, 1, null, "admin", "Admin"],
  ]);
  assert.deepEqual([log[0].home, log[0].away], FIXTURES[3][0]);
  assert.equal((await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_result_log(2)"))).length, 2);
  assert.equal((await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_result_log(0)"))).length, 1, "en az 1");
});

test("admin_result_warnings: gecikti (105 dk + 6 saat) / takip_bitti (3 gün); ertelenen ve sonuçlu yok; js resultWarnings ile aynı", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const ko = (w, i, sql, extra = "") => db.query(`update public.fixtures set kickoff = ${sql}${extra} where week = $1 and idx = $2`, [w, i]);
  await ko(20, 0, "now() - interval '8 hours'");                       // gecikti (105 dk + 6 saat = 7 sa 45 dk)
  await ko(20, 1, "now() - interval '7 hours 30 minutes'");            // henüz değil
  await ko(20, 2, "now() - interval '8 hours'", ", status = 'PST'");   // ertelendi
  await ko(20, 3, "now() - interval '8 hours'", ", kickoff_tentative = true");   // yer tutucu saat: gecikti değil
  await ko(19, 0, "now() - interval '4 days'");                        // takip bitti
  await ko(19, 1, "now() - interval '4 days'", ", kickoff_tentative = true");    // yer tutucu da olsa takip bitti
  await ko(19, 2, "now() - interval '4 days'");
  await db.query("insert into public.results (week, idx, home, away) values (19, 2, 1, 0)");
  await ko(19, 3, "now() - interval '4 days'");
  await db.query("insert into public.results (week, idx, home, away) values (19, 3, 1, null)");   // yarım sonuç: sonuç yok sayılır
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("select * from public.admin_result_warnings()")), /yalnız admin/);
  const got = await asUser(db, ids.admin, (tx) => rows(tx, "select week, idx, kind from public.admin_result_warnings()"));
  assert.deepEqual(got.map((r) => [r.week, r.idx, r.kind]).sort(), [[19, 0, "takip_bitti"], [19, 1, "takip_bitti"], [19, 3, "takip_bitti"], [20, 0, "gecikti"]].sort());
  // JS eşi aynı satırları verir
  const fx = (await rows(db, "select week, idx, home, away, kickoff, status, kickoff_tentative, locked_at from public.fixtures"))
    .map((r) => ({ ...r, kickoff: r.kickoff ? r.kickoff.toISOString() : null, locked_at: r.locked_at ? r.locked_at.toISOString() : null }));
  const model = buildModel({ players: PLAYERS.map((name, k) => ({ id: k + 1, name })), fixtures: fx,
    results: await rows(db, "select week, idx, home, away, source from public.results") }).model;
  assert.deepEqual(resultWarnings(model, Date.now()).map((r) => [r.week, r.idx, r.kind]).sort(), got.map((r) => [r.week, r.idx, r.kind]).sort());
});

test("freeze_half: 18. hafta başlayınca bir kez dondurur; js firstHalfStandings ile birebir; sonradan gelen sonuç değiştirmez", { skip: SKIP }, async () => {
  const rng = seededRandom(80808);
  const db = await freshDb();
  await setupUsers(db);
  // 1–17: geçmişte; 18'in ilk maçı 1 saat önce başladı. 17/8 ertelendi, dondurmadan SONRA oynandı (sayılmaz).
  await db.query("update public.fixtures set kickoff = now() - ((18 - week) * interval '7 days') - interval '1 hour' - idx * interval '10 minutes' where week <= 17");
  await db.query("update public.fixtures set kickoff = now() - interval '30 minutes' where week = 17 and idx = 8");
  assert.equal((await one(db, "select private.freeze_half() s")).s, null, "18. hafta başlamadan dondurulmaz");
  await db.query("update public.fixtures set kickoff = now() - interval '1 hour' where week = 18 and idx = 0");
  const preds = [], res = [], jok = [];
  for (let w = 1; w <= 17; w++) {
    for (let i = 0; i < 9; i++) {
      if (!(w === 9 && i === 4)) res.push(`(${w}, ${i}, ${Math.floor(rng() * 4)}, ${Math.floor(rng() * 3)})`);   // 9/4 sonucu yok
      for (const p of PLAYERS) if (rng() < 0.93) preds.push(`(${PID[p]}, ${w}, ${i}, ${Math.floor(rng() * 4)}, ${Math.floor(rng() * 3)})`);
    }
    if (w >= TEST_RULES_FROM_WEEK) for (const p of PLAYERS) jok.push(`(${PID[p]}, ${w}, ${Math.floor(rng() * 9)})`);
  }
  // derbi (16. ve 17. haftada çarpanlı) ve robotun tam skoru kesin olsun
  await db.query(`insert into public.predictions (player_id, week, idx, home, away) values ${preds.join(",")} on conflict do nothing`);
  await db.query(`insert into public.results (week, idx, home, away) values ${res.join(",")}`);
  await db.query("update public.results set home = 1, away = 0 where (week, idx) in ((2, 3), (16, 0))");
  await db.query(`insert into public.jokers (player_id, week, idx) values ${jok.join(",")}`);
  // bu sonuçlar dondurmadan (18. haftanın kapanışı: 18/0'dan 1 saat önce = 2 saat önce) ÖNCE gelmiş sayılsın
  await db.query("update public.result_log set at = now() - interval '3 hours'");

  const loadModel = async () => {
    const fx = (await rows(db, "select week, idx, home, away, kickoff, status, kickoff_tentative, locked_at from public.fixtures"))
      .map((r) => ({ ...r, kickoff: r.kickoff ? r.kickoff.toISOString() : null, locked_at: r.locked_at ? r.locked_at.toISOString() : null }));
    return buildModel({
      players: PLAYERS.map((name, k) => ({ id: k + 1, name })),
      weeks: (await rows(db, "select week, deadline from public.weeks")).map((r) => ({ ...r, deadline: r.deadline ? r.deadline.toISOString() : null })),
      fixtures: fx,
      results: await rows(db, "select week, idx, home, away, source from public.results"),
      predictions: await rows(db, "select player_id, week, idx, home, away from public.predictions"),
      jokers: await rows(db, "select player_id, week, idx from public.jokers"),
      settings: await rows(db, "select key, value from public.app_settings"),
    }).model;
  };
  const before = await loadModel();
  const js = firstHalfStandings(before, Date.now());
  assert.equal(js.source, "hesap");
  assert.equal(js.frozen, true);
  assert.equal(js.pending, 1, "9/4 sonucu bekleniyor");

  // cron geç çalıştı: dondurma anı (2 saat önce) ile görüntü arasında gelen geç sonuç (9/4) ve düzeltme (5/2) sayılmaz
  await db.query("insert into public.results (week, idx, home, away) values (9, 4, 1, 0)");
  await db.query("update public.results set home = home + 2, away = 0 where week = 5 and idx = 2");
  const snap = (await one(db, "select private.freeze_half() s")).s;
  assert.ok(snap, "dondurma yazıldı");
  assert.equal((await one(db, "select private.freeze_half() s")).s, null, "ikinci kez yazılmaz");
  for (const r of js.rows) {
    const got = r.robot ? snap.robot : snap.players[String(PID[r.id])];
    assert.deepEqual([got.points, got.exact, got.outcome], [r.points, r.exact, r.outcome], r.id);
  }
  assert.ok(js.rows.find((r) => r.robot).exact >= 1);
  // 17/8 (dondurmadan sonra başladı) sonucu olsa da sayılmadı; düzeltilse de görüntü değişmez
  await db.query("update public.results set home = home + 1 where week = 17 and idx = 8");
  // 9/4'ün geç sonucu (düzeltme): hesap kuralına girer (maç dondurmadan önce başlamıştı) ama sunucu görüntüsü değişmez
  await db.query("update public.results set home = 2 where week = 9 and idx = 4");
  const after = await loadModel();
  assert.ok(after.settings.halfFreeze, "görüntü modele geldi (oyuncu adlarıyla)");
  const frozen = firstHalfStandings(after, Date.now());
  assert.equal(frozen.source, "sunucu");
  assert.deepEqual(frozen.rows.map((r) => [r.id, r.points, r.exact, r.outcome]), js.rows.map((r) => [r.id, r.points, r.exact, r.outcome]));
  // üyeler görüntüyü okur (app_settings herkese açık), yazamaz
  const ids2 = await rows(db, "select user_id from public.players where id = 2");
  const seen = await asUser(db, ids2[0].user_id, (tx) => rows(tx, "select key from public.app_settings where key = 'half_freeze'"));
  assert.equal(seen.length, 1);
});
