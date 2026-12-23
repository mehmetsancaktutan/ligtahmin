// 14. iş: admin yetkileri (90_admin.sql) — kilidi aç/kapat (yalnız yazma), başkasının tahmini/jokeri, maç saati ve senkron, takım,
// hesap bağlantısı, işlem kaydı; geç son saat; SQL = js/lock.js (rastgele, reopen ve son saatle); update-14.sql kurulu projeye iki kez.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP, ROOT, SUPA, PGlite, MOCK_SQL, freshDb, setupUsers, asUser, asAnon, rejects, one, rows, tsdbRound } from "./helpers.js";
import { emptyModel } from "../../../js/legacy.js";
import { baseFixtures } from "../../../js/store.js";
import { isLocked, isWritable, isWeekClosed, matchCloseAt, weekCloseAt, CLOSE_BEFORE_OPTIONS } from "../../../js/lock.js";
import { seededRandom, dict } from "../../../js/util.js";
import { partStart, partEnd, buildTur14Update, buildSetup, TUR14_PARTS, EXAMPLE_URL } from "../../build-setup.mjs";

const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const code = async (p) => (await rejects(p)).code;
const adm = (db, ids, sql, params) => asUser(db, ids.admin, (tx) => one(tx, sql, params));
const insPred = (tx, pid, w, i, h, a) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values ($1, $2, $3, $4, $5)", [pid, w, i, h, a]);

test("SQL match_locked / match_writable / week_closed / kapanışlar js/lock.js ile birebir (rastgele: reopen, erken ve geç son saat, damga, sonuç, iki kip)", { skip: SKIP }, async () => {
  const db = await freshDb();
  const rng = seededRandom(141414);
  const now0 = Date.now();
  const model = emptyModel();
  model.fixtures = baseFixtures();
  const q = [];
  for (let w = 1; w <= 34; w++) {
    const spread = w % 4 === 0 ? 6 * 24 : 30;   // saat: bazı haftalar şimdinin çevresinde sıkışık
    for (let i = 0; i < 9; i++) {
      const f = model.fixtures[w][i];
      // eşik değerlerin hiçbiri "şimdi"ye 3 dakikadan yakın olmasın (kickoff ≡ 7, son saat ≡ 4 mod 15 dk)
      f.kickoff = rng() < 0.08 ? null : iso(now0 + (Math.floor((rng() - 0.45) * spread * 4) * 15 + 7) * MIN);
      f.tentative = f.kickoff !== null && rng() < 0.12;
      f.status = rng() < 0.1 ? ["PST", "CANC", "Match Postponed"][Math.floor(rng() * 3)] : null;
      f.lockedAt = rng() < 0.15 ? iso(now0 - Math.floor(rng() * 600 + 5) * MIN) : null;
      f.reopenUntil = rng() < 0.4 ? iso(now0 + (rng() < 0.6 ? 1 : -1) * Math.floor(rng() * 600 + 5) * MIN) : null;
      f.reopenStarted = rng() < 0.4;
      q.push(db.query("update public.fixtures set kickoff = $3, kickoff_tentative = $4, status = $5, locked_at = $6, reopen_until = $7, reopen_started = $8 where week = $1 and idx = $2",
        [w, i, f.kickoff, f.tentative, f.status, f.lockedAt, f.reopenUntil, f.reopenStarted]));
      if (rng() < 0.1) {
        (model.results[w] ??= dict())[i] = { home: 1, away: 0 };
        q.push(db.query("insert into public.results (week, idx, home, away) values ($1, $2, 1, 0)", [w, i]));
      }
    }
    if (rng() < 0.6) {
      model.deadlines[w] = iso(now0 + (Math.floor((rng() - 0.4) * 40 * 4) * 15 + 4) * MIN);
      q.push(db.query("update public.weeks set deadline = $2 where week = $1", [w, model.deadlines[w]]));
    }
  }
  await Promise.all(q);
  // son saat yazılırken damga basılır (weeks_keep_lock): modeldeki damgalar esas, geri yazılır
  for (let w = 1; w <= 34; w++) for (let i = 0; i < 9; i++) {
    await db.query("update public.fixtures set locked_at = $3 where week = $1 and idx = $2", [w, i, model.fixtures[w][i].lockedAt]);
  }
  let reopened = 0, late = 0, closedByAll = 0, ended = 0;
  for (const mode of ["hafta", "mac"]) {
    for (const min of [CLOSE_BEFORE_OPTIONS[0], 60, 180]) {
      await db.query(`insert into public.app_settings (key, value) values ('close_mode', $1::jsonb), ('close_before_min', $2::jsonb)
        on conflict (key) do update set value = excluded.value`, [JSON.stringify(mode), JSON.stringify(min)]);
      model.settings = { closeMode: mode, closeBeforeMin: min };
      const now = Date.now();
      for (const r of await rows(db, `select week, idx, public.match_locked(week, idx) l, public.match_writable(week, idx) w, public.match_close_at(week, idx) c
                                        from public.fixtures order by week, idx`)) {
        const at = `${mode}/${min}: ${r.week}/${r.idx}`;
        assert.equal(r.c ? r.c.getTime() : null, matchCloseAt(model, r.week, r.idx), at);
        assert.equal(r.l, isLocked(model, r.week, r.idx, now), `kilit ${at}`);
        assert.equal(r.w, isWritable(model, r.week, r.idx, now), `yazma ${at}`);
        if (r.l && r.w) reopened++;
        else if (r.l && Date.parse(model.fixtures[r.week][r.idx].reopenUntil ?? "") > now) ended++;
        const ko = Date.parse(model.fixtures[r.week][r.idx].kickoff ?? "");
        if (!r.l && model.deadlines[r.week] && ko - min * MIN < now) late++;
      }
      for (const r of await rows(db, "select week, public.week_closed(week) d, public.week_close_at(week) c from public.weeks order by week")) {
        assert.equal(r.d, isWeekClosed(model, r.week, now), `hafta kapandı ${mode}/${min}: ${r.week}`);
        assert.equal(r.c ? r.c.getTime() : null, weekCloseAt(model, r.week), `hafta kapanışı ${mode}/${min}: ${r.week}`);
        if (r.d && mode === "hafta" && weekCloseAt(model, r.week) > now) closedByAll++;
      }
    }
  }
  assert.ok(reopened > 50 && ended > 20 && late > 5, `yeniden açık ${reopened}, başladığı için kapanan ${ended}, geç son saatle açık ${late}, hepsi başlayıp kapanan ${closedByAll}`);
});

/** 16. hafta kapandı (ilk maç 30 dk sonra), hepsi damgalı; Bora'nın bir tahmini var. */
async function closedWeek() {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() + interval '2 days' + idx * interval '3 hours' where week in (16, 17)");
  await asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 1, 1, 0));
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes' where week = 16 and idx = 0");
  await db.query("select private.stamp_locks()");
  return { db, ids };
}

test("kilidi aç: oyuncu tahmin ve joker yazar; stamp_locks turu kapatmaz; görünürlük kapanmaz; süre dolunca ve 'şimdi kapat'ta kilitlenir", { skip: SKIP }, async () => {
  const { db, ids } = await closedWeek();
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 3, 2, 0)), /row-level security/);
  assert.deepEqual((await adm(db, ids, "select public.admin_reopen(16::smallint, null, now() + interval '3 hours') r")).r, { opened: 9, skipped_started: 0 });
  const st = await one(db, "select count(*) filter (where locked_at is not null)::int stamped, count(*) filter (where public.match_locked(week, idx))::int locked, count(*) filter (where public.match_writable(week, idx))::int w from public.fixtures where week = 16");
  assert.deepEqual(st, { stamped: 9, locked: 9, w: 9 }, "damga ve kilit durur, yalnız yazma açık");
  await asUser(db, ids.Bora, async (tx) => {
    await insPred(tx, 2, 16, 3, 2, 0);
    await tx.query("update public.predictions set home = 3 where player_id = 2 and week = 16 and idx = 1");
    await tx.query("insert into public.jokers (player_id, week, idx) values (2, 16, 3)");
    await tx.query("update public.jokers set idx = 4 where player_id = 2 and week = 16");
  });
  assert.equal((await asUser(db, ids.Emre, (tx) => rows(tx, "select * from public.predictions where player_id = 2 and week = 16"))).length, 2, "herkes görmeye devam eder");
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 6, 16, 3, 2, 0)), /row-level security/, "başkasının adına yine yazılmaz");
  // cron turu
  await db.query("select private.stamp_locks()");
  await asUser(db, ids.Bora, (tx) => tx.query("delete from public.predictions where player_id = 2 and week = 16 and idx = 3"));
  // süre doldu
  await db.query("update public.fixtures set reopen_until = now() - interval '1 second' where week = 16");
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 5, 1, 1)), /row-level security/);
  assert.equal((await asUser(db, ids.Bora, (tx) => tx.query("update public.predictions set home = 5 where player_id = 2 and week = 16"))).affectedRows, 0);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("update public.jokers set idx = 5 where player_id = 2 and week = 16")).then((r) => {
    if (!r.affectedRows) throw new Error("row-level security: değişmedi");
  }), /row-level security|kilitli/);
  // tek maç aç, şimdi kapat
  assert.deepEqual((await adm(db, ids, "select public.admin_reopen(p_week => 16::smallint, p_idx => 5::smallint, p_until => now() + interval '1 hour') r")).r, { opened: 1, skipped_started: 0 });
  await asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 5, 1, 1));
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 6, 1, 1)), /row-level security/);
  assert.deepEqual((await adm(db, ids, "select public.admin_reclose(16::smallint) r")).r, { closed: 1 });
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 7, 1, 1)), /row-level security/);
  assert.deepEqual((await adm(db, ids, "select public.admin_reclose(16::smallint) r")).r, { closed: 0 });
  // hiç kapanmamış maçı kapatmak damgalar; yeniden açılabilir
  assert.deepEqual((await adm(db, ids, "select public.admin_reclose(17::smallint, 2::smallint) r")).r, { closed: 1 });
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 2, 17, 2, 1, 1)), /row-level security/);
  await asUser(db, ids.Bora, (tx) => insPred(tx, 2, 17, 3, 1, 1));
});

test("kilidi aç: başlamış/sonuçlu maç p_started olmadan atlanır, başlamamış maç en geç kendi saatine kadar; p_started ile sonuçlu maça da yazılır; süre denetimi", { skip: SKIP }, async () => {
  const { db, ids } = await closedWeek();
  await db.query("update public.fixtures set kickoff = now() - interval '1 hour' where week = 16 and idx = 0");
  await db.query("insert into public.results (week, idx, home, away) values (16, 1, 1, 0)");
  await db.query("update public.fixtures set kickoff = now() - interval '1 day', status = 'PST' where week = 16 and idx = 2");
  await db.query("update public.fixtures set kickoff = now() + interval '20 minutes' where week = 16 and idx = 3");
  assert.deepEqual((await adm(db, ids, "select public.admin_reopen(16::smallint, null, now() + interval '3 hours') r")).r, { opened: 7, skipped_started: 2 });
  const f = await rows(db, "select idx, public.match_writable(week, idx) w, reopen_until = kickoff k from public.fixtures where week = 16 order by idx");
  assert.deepEqual(f.map((x) => x.w), [false, false, true, true, true, true, true, true, true], "ertelenen maç başlamış sayılmaz");
  assert.equal(f[3].k, true, "başlayınca kendiliğinden kapanır");
  assert.equal(f[2].k, false);
  await rejects(asUser(db, ids.Emre, (tx) => insPred(tx, 6, 16, 1, 1, 0)), /row-level security/);
  assert.deepEqual((await adm(db, ids, "select public.admin_reopen(16::smallint, null, now() + interval '3 hours', true) r")).r, { opened: 9, skipped_started: 0 });
  await asUser(db, ids.Emre, (tx) => insPred(tx, 6, 16, 1, 1, 0));
  assert.equal((await one(db, "select points from public.match_points where player_id = 6 and week = 16 and idx = 1")).points, 3);
  assert.deepEqual((await adm(db, ids, "select public.admin_reopen(17::smallint, null, now() + interval '3 hours') r")).r, { opened: 0, skipped_started: 0 }, "açık haftaya dokunmaz");
  assert.equal((await one(db, "select count(reopen_until)::int n from public.fixtures where week = 17")).n, 0);
  for (const until of ["null", "now()", "now() - interval '1 minute'", "now() + interval '15 days'", "'infinity'"]) {
    assert.equal(await code(adm(db, ids, `select public.admin_reopen(16::smallint, null, ${until})`)), "22023", until);
  }
  assert.equal(await code(adm(db, ids, "select public.admin_reopen(35::smallint, null, now() + interval '1 hour')")), "22023");
  assert.equal(await code(adm(db, ids, "select public.admin_reopen(16::smallint, 9::smallint, now() + interval '1 hour')")), "22023");
});

test("başlamışlar dahil değilken açılan maç, saati sonradan değişse ya da sonucu gelse de yazmaya açık kalmaz (senkron, elle saat, erteleme, hükmen)", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const w = (wk, i) => one(db, "select public.match_writable($1::smallint, $2::smallint) w", [wk, i]).then((r) => r.w);
  const reopen = (wk, i, started = false) => adm(db, ids, "select public.admin_reopen($1::smallint, $2::smallint, now() + interval '30 hours', $3) r", [wk, i, started]).then((x) => x.r.opened);
  // 16. hafta: yer tutucu saatle kapandı, açıldı; senkron maçı 2 saat önce başlamış ve 3-2 bitmiş yazar
  const events = JSON.parse(tsdbRound(16)).events;
  const apply = (p) => one(db, "select private.apply_round_json(16::smallint, $1::jsonb) r", [JSON.stringify(p)]).then((x) => x.r);
  await apply({ events });
  // yarınki yer tutucu → kapanış dün 19:00 (gün − 2): günün her saatinde kapalı
  await db.query("update public.fixtures set kickoff = now() + interval '24 hours', kickoff_tentative = true, status = 'NS' where week = 16");
  await db.query("select private.stamp_locks()");
  assert.equal(await reopen(16, null), 9);
  const ev = events[0];
  const f = await one(db, "select idx from public.fixtures where tsdb_event_id = $1", [ev.idEvent]);
  assert.equal(await w(16, f.idx), true);
  const played = new Date(Date.now() - 120 * MIN).toISOString().slice(0, 19);
  assert.equal((await apply({ events: [{ ...ev, strTimestamp: played, strStatus: "FT", intHomeScore: "3", intAwayScore: "2" }] })).results_written, 1);
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, f.idx, 3, 2)), /row-level security/, "biten maça skor yazılamaz");
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("insert into public.jokers (player_id, week, idx) values (2, 16, $1)", [f.idx])), /kilitli|row-level security/);
  assert.equal(await w(16, (f.idx + 1) % 9), true, "başlamayan maç açık kalır");
  // 17. hafta: elle saat öne, ertelenmişken açılıp oynanan, saatsizken başlayan, hükmen sonuç
  await db.query("update public.fixtures set kickoff = now() + interval '20 hours', locked_at = now() where week = 17");
  await db.query("update public.fixtures set status = 'PST', kickoff = now() - interval '3 days' where week = 17 and idx = 1");
  await db.query("update public.fixtures set kickoff = null where week = 17 and idx = 2");
  assert.equal(await reopen(17, null), 9);
  await adm(db, ids, "select public.admin_set_fixture(17::smallint, 0::smallint, now() - interval '1 hour')");
  await db.query("update public.fixtures set status = 'NS', kickoff = now() - interval '1 minute' where week = 17 and idx in (1, 2)");
  await db.query("insert into public.results (week, idx, home, away) values (17, 3, 3, 0)");
  assert.deepEqual(await Promise.all([0, 1, 2, 3, 4].map((i) => w(17, i))), [false, false, false, false, true]);
  // bilerek (başlamışlar dahil) açılınca açık; kapatınca bayrak da sıfırlanır
  assert.equal(await reopen(17, 3, true), 1);
  assert.equal(await w(17, 3), true);
  await adm(db, ids, "select public.admin_reclose(17::smallint)");
  assert.equal((await one(db, "select count(*) filter (where reopen_started or reopen_until is not null)::int n from public.fixtures where week = 17 and idx = 3")).n, 0);
});

test("admin olmayan her RPC'de 42501, anon çağıramaz; işlem kaydını yalnız admin okur, kimse yazamaz; private kapalı", { skip: SKIP }, async () => {
  const { db, ids } = await closedWeek();
  const calls = [
    "public.admin_reopen(16::smallint, null, now() + interval '1 hour')", "public.admin_reclose(16::smallint)",
    "public.admin_set_prediction(2::smallint, 16::smallint, 0::smallint, 1::smallint, 0::smallint)",
    "public.admin_set_joker(2::smallint, 16::smallint, 0::smallint)", "public.admin_set_fixture(16::smallint, 0::smallint, now(), null)",
    "public.admin_auto_fixture(16::smallint, 0::smallint)", "public.admin_set_team(2::smallint, 'fb')", "public.admin_unlink(2::smallint)",
    "public.admin_recent_log(5)",
  ];
  for (const c of calls) {
    assert.equal(await code(asUser(db, ids.Bora, (tx) => tx.query(`select ${c}`))), "42501", c);
    await rejects(asAnon(db, (tx) => tx.query(`select ${c}`)), /permission denied/);
  }
  assert.equal((await one(db, "select count(*)::int n from public.admin_log")).n, 0, "reddedilen çağrı iz bırakmaz");
  await adm(db, ids, "select public.admin_set_team(2::smallint, 'fb')");
  assert.equal((await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_log"))).length, 1);
  assert.equal((await asUser(db, ids.Bora, (tx) => rows(tx, "select * from public.admin_log"))).length, 0);
  for (const uid of [ids.Bora, ids.admin]) {
    await rejects(asUser(db, uid, (tx) => tx.query("insert into public.admin_log (actor, action) values (null, 'x')")), /permission denied/);
    await rejects(asUser(db, uid, (tx) => tx.query("delete from public.admin_log")), /permission denied/);
    await rejects(asUser(db, uid, (tx) => tx.query("select private.log_admin('x', '{}')")), /permission denied/);
    await rejects(asUser(db, uid, (tx) => tx.query("update public.fixtures set reopen_until = now() + interval '1 day' where week = 16")), /permission denied/);
  }
});

test("admin_set_prediction / admin_set_joker: kilitli ve oynanmış maçta yazar, by_admin işareti; oyuncu değiştirince kalkar ve alanı yazamaz; derbi ve kural haftası geçerli", { skip: SKIP }, async () => {
  const { db, ids } = await closedWeek();
  const set = (p, w, i, h, a) => adm(db, ids, "select public.admin_set_prediction($1::smallint, $2::smallint, $3::smallint, $4::smallint, $5::smallint) r", [p, w, i, h, a]).then((x) => x.r);
  const joker = (p, w, i) => adm(db, ids, "select public.admin_set_joker($1::smallint, $2::smallint, $3::smallint) r", [p, w, i]).then((x) => x.r);
  const pred = (i) => one(db, "select home, away, by_admin from public.predictions where player_id = 2 and week = 16 and idx = $1", [i]);
  await db.query("insert into public.results (week, idx, home, away) values (16, 1, 2, 1)");
  assert.equal(await set(2, 16, 1, 1, 0), false, "aynı değer: değişiklik yok, işaret yok");
  assert.equal((await pred(1)).by_admin, false);
  assert.equal(await set(2, 16, 1, 2, 1), true);
  assert.deepEqual(await pred(1), { home: 2, away: 1, by_admin: true });
  assert.equal((await one(db, "select points from public.match_points where player_id = 2 and week = 16 and idx = 1")).points, 3);
  assert.equal(await set(2, 16, 4, 0, 0), true);
  assert.equal((await asUser(db, ids.Emre, (tx) => one(tx, "select by_admin from public.predictions where player_id = 2 and week = 16 and idx = 4"))).by_admin, true, "gruba açık");
  assert.equal(await set(2, 16, 4, null, null), true, "sil");
  assert.equal(await pred(4), undefined);
  assert.equal(await set(2, 16, 4, null, null), false);
  for (const bad of [[2, 16, 4, 1, null], [2, 16, 4, -1, 0], [2, 16, 4, 100, 0], [99, 16, 4, 1, 0], [2, 16, 9, 1, 0], [2, 40, 0, 1, 0]]) {
    assert.equal(await code(set(...bad)), "22023", bad.join());
  }
  // oyuncu kendisi değiştirir (17. hafta açık): işaret kalkar; aynı skoru yeniden yazmak silmez; tarayıcı işareti yazamaz
  await set(2, 17, 0, 1, 1);
  const mark = () => one(db, "select by_admin from public.predictions where player_id = 2 and week = 17 and idx = 0").then((r) => r.by_admin);
  await asUser(db, ids.Bora, (tx) => tx.query("update public.predictions set home = home, by_admin = false where player_id = 2 and week = 17 and idx = 0"));
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 0, 1, 1) on conflict (player_id, week, idx) do update set home = excluded.home, away = excluded.away"));
  assert.equal(await mark(), true);
  await asUser(db, ids.Bora, (tx) => tx.query("update public.predictions set home = 2, by_admin = true where player_id = 2 and week = 17 and idx = 0"));
  assert.equal((await one(db, "select by_admin from public.predictions where player_id = 2 and week = 17 and idx = 0")).by_admin, false);
  await asUser(db, ids.Bora, (tx) => tx.query("update public.predictions set by_admin = true where player_id = 2 and week = 17 and idx = 0"));
  assert.equal(await mark(), false, "skor aynıyken de işaret konamaz");
  await asUser(db, ids.Emre, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away, by_admin) values (6, 17, 0, 1, 1, true)"));
  assert.equal((await one(db, "select by_admin from public.predictions where player_id = 6 and week = 17")).by_admin, false);

  assert.equal(await joker(2, 16, 1), true, "sonuçlu maça joker");
  assert.equal((await one(db, "select points from public.match_points where player_id = 2 and week = 16 and idx = 1")).points, 6);
  assert.equal(await joker(2, 16, 1), false);
  assert.equal(await joker(2, 16, 3), true, "taşı");
  assert.equal((await one(db, "select count(*)::int n from public.jokers where player_id = 2")).n, 1);
  assert.equal(await joker(2, 16, null), true);
  const d = await one(db, "select week, idx from public.fixtures where week >= 16 and public.is_derby(home, away) order by week limit 1");
  assert.equal(await code(joker(2, d.week, d.idx)), "22023", "derbi");
  assert.equal(await code(joker(2, 5, 0)), "22023", "kural haftasından önce");
  const log = await asUser(db, ids.admin, (tx) => rows(tx, "select actor, action, detail from public.admin_recent_log(50)"));
  assert.ok(log.every((l) => l.actor === "Admin"));
  assert.deepEqual(log.map((l) => l.action), ["joker", "joker", "joker", "prediction", "prediction", "prediction", "prediction"], "yalnız gerçek değişiklikler");
  assert.deepEqual(log.at(-1).detail, { player: "Bora", week: 16, idx: 1, old: { home: 1, away: 0 }, new: { home: 2, away: 1 } });
  assert.deepEqual(log[4].detail, { player: "Bora", week: 16, idx: 4, old: { home: 0, away: 0 }, new: null });
});

test("elle maç saati: senkron saat/durumu ezmez, skoru ve sonucu alır; otomatiğe dönünce son otomatik değer; kapanmış maçı açmaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const apply = (p) => one(db, "select private.apply_round_json(16::smallint, $1::jsonb) r", [JSON.stringify(p)]).then((x) => x.r);
  const events = JSON.parse(tsdbRound(16)).events;
  await apply({ events });
  const ev = events[0];
  const get = () => one(db, "select week, idx, kickoff, status, manual, auto_state, api_home, kickoff_tentative t from public.fixtures where tsdb_event_id = $1", [ev.idEvent]);
  const f0 = await get();
  const mine = iso(Math.floor(Date.now() / MIN) * MIN + 5 * 24 * 60 * MIN);
  await adm(db, ids, "select public.admin_set_fixture($1::smallint, $2::smallint, $3::timestamptz, 'PST')", [f0.week, f0.idx, mine]);
  let f = await get();
  assert.deepEqual([f.kickoff.toISOString(), f.status, f.manual, f.t], [mine, "PST", true, false]);
  assert.equal(Date.parse(f.auto_state.kickoff), f0.kickoff.getTime());
  assert.equal(f.auto_state.status, f0.status);
  // senkron yeni saat ve bitmiş skor getirir
  const moved = "2026-12-20T15:00:00";
  const r = await apply({ events: [{ ...ev, strTimestamp: moved, strStatus: "FT", intHomeScore: "2", intAwayScore: "1" }] });
  assert.equal(r.results_written, 1, "skor alınır");
  f = await get();
  assert.deepEqual([f.kickoff.toISOString(), f.status, f.manual, f.api_home], [mine, "PST", true, 2]);
  assert.deepEqual(f.auto_state, { kickoff: `${moved}Z`, tentative: false, status: "FT" });
  assert.equal((await apply({ events: [{ ...ev, strTimestamp: moved, strStatus: "FT", intHomeScore: "2", intAwayScore: "1" }] })).fixtures_updated, 0, "aynı yanıt satır yazmaz");
  await adm(db, ids, "select public.admin_auto_fixture($1::smallint, $2::smallint)", [f0.week, f0.idx]);
  f = await get();
  assert.deepEqual([f.kickoff.toISOString(), f.status, f.manual, f.auto_state], [`${moved}.000Z`, "FT", false, null]);
  await apply({ events: [{ ...ev, strTimestamp: "2026-12-21T15:00:00", strStatus: "FT", intHomeScore: "2", intAwayScore: "1" }] });
  assert.equal((await get()).kickoff.toISOString(), "2026-12-21T15:00:00.000Z", "yeniden otomatik");
  // kapanmış hafta: saat ileri alınınca açılmaz
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes', locked_at = null where week = 18");
  await adm(db, ids, "select public.admin_set_fixture(18::smallint, 0::smallint, now() + interval '3 days')");
  await adm(db, ids, "select public.admin_set_fixture(18::smallint, 1::smallint, null, 'PST')");
  assert.equal((await one(db, "select bool_and(public.match_locked(week, idx)) l from public.fixtures where week = 18")).l, true);
  for (const bad of ["null, null", "now(), 'FT'", "now() + interval '900 days', null"]) {
    assert.equal(await code(adm(db, ids, `select public.admin_set_fixture(17::smallint, 0::smallint, ${bad})`)), "22023", bad);
  }
  const log = await asUser(db, ids.admin, (tx) => rows(tx, "select action, detail from public.admin_recent_log(20)"));
  assert.deepEqual(log.map((l) => l.action), ["fixture", "fixture", "fixture_auto", "fixture"]);
  assert.equal(log[3].detail.new.status, "PST");
});

test("geç son saat: kuralın kapattığı saatten sonra da yazılır, başlayan maç kilitlenir; kapanmış haftayı açmaz; son saat ve ayarlar kayda geçer", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() + interval '1 day' where week in (16, 17)");
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = now() + interval '20 hours' where week = 16"));
  await db.query("update public.fixtures set kickoff = now() + interval '10 minutes' where week = 16 and idx = 0");   // kural 50 dk önce kapatırdı
  await asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 0, 1, 0));
  await db.query("update public.fixtures set kickoff = now() - interval '1 minute' where week = 16 and idx = 0");
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("delete from public.predictions where player_id = 2")).then((r) => { if (!r.affectedRows) throw new Error("silinmedi"); }), /silinmedi/);
  await asUser(db, ids.Bora, (tx) => insPred(tx, 2, 16, 1, 1, 0));
  assert.deepEqual((await asUser(db, ids.Emre, (tx) => rows(tx, "select idx from public.predictions where player_id = 2"))).map((r) => r.idx), [0], "yalnız başlayan maç görünür");
  // kapanmış hafta: geç son saat açmaz
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes' where week = 17 and idx = 0");
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = now() + interval '20 hours' where week = 17"));
  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, 2, 17, 3, 1, 0)), /row-level security/);
  await adm(db, ids, "select public.admin_set_setting('rules_from_week', '18')");
  await adm(db, ids, "select public.admin_set_setting('rules_from_week', '18')");
  await db.query("update public.weeks set deadline = null where week = 16");   // sunucu işi: oturum yok, kayda geçmez
  const log = await asUser(db, ids.admin, (tx) => rows(tx, "select action, detail from public.admin_recent_log(20)"));
  assert.deepEqual(log.map((l) => l.action), ["setting", "deadline", "deadline"]);
  assert.deepEqual(log[0].detail, { key: "rules_from_week", old: 16, new: 18 });
  assert.equal(log[2].detail.old, null);
});

test("takım ve hesap bağlantısı: kopunca tahminler durur, abonelik silinir, eski hesap okuyamaz, yeni kod bağlar", { skip: SKIP }, async () => {
  const { db, ids } = await closedWeek();
  await db.exec("create table auth.sessions (id int, user_id uuid)");
  await db.query("insert into auth.sessions values (1, $1), (2, $2)", [ids.Bora, ids.Emre]);
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/x', repeat('p', 87), repeat('a', 22))"));
  await adm(db, ids, "select public.admin_set_team(2::smallint, 'ts')");
  assert.equal((await one(db, "select team from public.players where id = 2")).team, "ts");
  assert.equal(await code(adm(db, ids, "select public.admin_set_team(2::smallint, 'xx')")), "22023");
  const c = (await adm(db, ids, "select public.admin_unlink(2::smallint) c")).c;
  assert.match(c, /^AKD-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.equal((await one(db, "select user_id from public.players where id = 2")).user_id, null);
  assert.equal((await one(db, "select count(*)::int n from public.predictions where player_id = 2")).n, 1);
  assert.equal((await one(db, "select count(*)::int n from public.push_subscriptions")).n, 0);
  assert.deepEqual((await rows(db, "select id from auth.sessions")).map((r) => r.id), [2]);
  assert.equal((await asUser(db, ids.Bora, (tx) => rows(tx, "select * from public.predictions"))).length, 0);
  const cl = (await one(db, "select public.invite_claim(encode(extensions.digest($1, 'sha256'), 'hex'), 'ip') r", [c])).r;
  assert.equal(cl.player_id, 2);
  const log = JSON.stringify(await rows(db, "select action, detail from public.admin_log"));
  assert.ok(!log.includes(c) && !log.includes(ids.Bora), "kod ve hesap kimliği kayda yazılmaz");
});

test("giriş listesi: oturumsuz ziyaretçi yalnız 'claimed' okur (user_id kapalı); hesap açılınca true, admin koparınca false; kimse yazamaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  const get = () => asAnon(db, (tx) => rows(tx, "select name from public.players where not claimed order by id")).then((r) => r.map((x) => x.name));
  assert.equal((await get()).length, 7);
  const ids = await setupUsers(db);
  const linked = (await rows(db, "select name from public.players where user_id is not null")).map((x) => x.name);
  assert.ok(linked.includes("Bora"));
  assert.ok((await get()).every((n) => !linked.includes(n)), "hesabı açılan isim listede yok");
  await rejects(asAnon(db, (tx) => tx.query("select user_id from public.players")), /permission denied/);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("update public.players set user_id = null where id = 2")), /permission denied/);
  await adm(db, ids, "select public.admin_unlink(2::smallint) r");
  assert.ok((await get()).includes("Bora"), "admin koparınca isim geri gelir");
});

// ---------- update-14.sql ----------

test("build-setup tur14: parçalar sırayla, tek işlem, cron'a dokunmaz; diskteki update-14.sql güncel", () => {
  const up = buildTur14Update();
  let last = -1;
  for (const p of TUR14_PARTS) { const i = up.indexOf(partStart(p)); assert.ok(i > last, `${p} sırası`); last = i; }
  assert.ok(up.indexOf("select private.stamp_locks();") < up.indexOf(partStart(TUR14_PARTS[0])), "önce eski kuralla damga");
  assert.ok(!up.includes("cron.schedule") && !/\{\{[A-Z_]+\}\}/.test(up));
  assert.match(up, /^begin;$/m);
  assert.match(up.trimEnd(), /commit;$/);
  assert.equal(readFileSync(join(SUPA, "update-14.sql"), "utf8"), up, "node tools/build-setup.mjs tur14 ile yeniden üret");
});

const withoutCron = (sql) => {
  const a = sql.indexOf(partStart("40_cron.sql")), b = sql.indexOf(partEnd("40_cron.sql"));
  return a < 0 ? sql : sql.slice(0, a) + sql.slice(b + partEnd("40_cron.sql").length);
};
/** 14. işten önceki son KURULUM.sql (git geçmişinde public.match_writable içermeyen en yeni sürüm); git yoksa null. */
function previousKurulum() {
  try {
    const hashes = execFileSync("git", ["log", "--format=%H", "--", "supabase/KURULUM.sql"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n");
    for (const h of hashes.filter(Boolean)) {
      const sql = execFileSync("git", ["show", `${h}:supabase/KURULUM.sql`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
      if (!sql.includes("public.match_writable")) return sql;
    }
  } catch { /* git yok */ }
  return null;
}
const OLD = SKIP ? null : previousKurulum();

test("update-14.sql önceki kurulum + update-13 + örnek veri üstünde iki kez: tahmin, kilit, puan aynı; şema yeni kurulumla birebir; yetkiler çalışır", { skip: SKIP || (OLD ? false : "git geçmişi yok") }, async () => {
  const db = new PGlite();
  await db.exec(MOCK_SQL);
  await db.exec(withoutCron(OLD));
  await db.exec(readFileSync(join(SUPA, "update-13.sql"), "utf8"));
  // canlıda freeze_half eski sürüm: güncellemenin yenisini getirdiği görülsün
  await db.exec("create or replace function private.freeze_half() returns jsonb language sql security definer set search_path = '' as $$ select null::jsonb $$;");
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() + interval '5 days' + idx * interval '3 hours' where week in (14, 15, 16, 17)");
  for (const [p, w, i, h, a] of [[1, 14, 0, 1, 0], [2, 14, 0, 2, 2], [2, 15, 1, 1, 0], [3, 16, 2, 0, 0], [4, 17, 3, 1, 1]]) {
    await db.query("insert into public.predictions (player_id, week, idx, home, away) values ($1, $2, $3, $4, $5)", [p, w, i, h, a]);
  }
  await db.query("insert into public.jokers (player_id, week, idx) values (3, 16, 2)");
  await db.query("insert into public.results (week, idx, home, away, source) values (14, 0, 1, 0, 'admin')");
  await db.query("update public.fixtures set kickoff = now() - interval '6 days', locked_at = now() - interval '6 days' where week = 14");
  // 15: kuralla kapandı, damga henüz basılmadı ve üstünde GEÇ son saat var (eski kuralda etkisizdi) → güncelleme açmamalı
  await db.query("update public.weeks set deadline = now() + interval '3 days' where week = 15");
  await db.query("update public.fixtures set kickoff = now() + interval '40 minutes' where week = 15 and idx = 0");
  const snap = async () => ({
    locked: await rows(db, "select week, idx, public.match_locked(week, idx) l from public.fixtures order by week, idx"),
    closed: await rows(db, "select week, public.week_closed(week) c from public.weeks order by week"),
    preds: await rows(db, "select player_id, week, idx, home, away from public.predictions order by 1, 2, 3"),
    jokers: await rows(db, "select player_id, week, idx from public.jokers"),
    results: await rows(db, "select week, idx, home, away, source from public.results"),
    points: await rows(db, "select player_id, week, points from public.week_points order by 1, 2"),
    settings: await rows(db, "select key, value from public.app_settings order by key"),
    players: await rows(db, "select id, name, team, user_id from public.players order by id"),
  });
  const before = await snap();
  assert.equal(before.locked.filter((r) => r.l).length, 18);
  const up = readFileSync(join(SUPA, "update-14.sql"), "utf8");
  await db.exec(up);
  assert.deepEqual(await snap(), before, "ilk uygulama");
  await db.exec(up);
  assert.deepEqual(await snap(), before, "ikinci uygulama");

  // yeni kurulumla aynı nesneler: fonksiyon gövdeleri, yetkileri, politikalar, tetikler, sütunlar
  const fresh = new PGlite();
  await fresh.exec(MOCK_SQL);
  await fresh.exec(withoutCron(buildSetup(EXAMPLE_URL, undefined, 17)));
  const shape = async (d) => ({
    fns: await rows(d, `select p.oid::regprocedure::text f, md5(p.prosrc) src, p.prosecdef, p.proconfig::text cfg, p.proacl::text acl
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') order by 1`),
    pol: await rows(d, "select schemaname, tablename, policyname, cmd, qual, with_check from pg_policies order by 1, 2, 3"),
    trg: await rows(d, "select tgrelid::regclass::text t, tgname, pg_get_triggerdef(oid) def from pg_trigger where not tgisinternal order by 1, 2"),
    cols: await rows(d, `select table_schema, table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
      where table_schema in ('public', 'private') order by 1, 2, 3`),
  });
  const [a, b] = [await shape(db), await shape(fresh)];
  for (const k of Object.keys(b)) assert.deepEqual(a[k], b[k], k);

  assert.equal((await adm(db, ids, "select public.admin_reopen(15::smallint, null, now() + interval '1 hour') r")).r.opened, 9);
  await asUser(db, ids.Emre, (tx) => insPred(tx, 6, 15, 4, 1, 0));
});
