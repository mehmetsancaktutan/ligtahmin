// Otomatik sonuç: gerçek TheSportsDB yanıtlarıyla (tools/test/fixtures/tsdb/r*.json) apply_round_json,
// process_fetch (hata 1015 dahil), pick_round öncelikleri, admin_conflicts / admin_accept_api / admin_sync_status.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP, FIXTURE_DIR, freshDb, setupUsers, asUser, rejects, one, rows, tsdbRound } from "./helpers.js";

const ROUNDS = Array.from({ length: 34 }, (_, i) => i + 1).filter((r) => tsdbRound(r) !== null);
const apply = (db, r, payload) =>
  one(db, "select private.apply_round_json($1::smallint, $2::jsonb) j", [r, typeof payload === "string" ? payload : JSON.stringify(payload)])
    .then((x) => x.j);
const ev = (r) => JSON.parse(tsdbRound(r)).events;

test("gerçek yanıt dosyaları var (en az 1., 14. ve 25. hafta)", () => {
  for (const r of [1, 14, 25]) assert.ok(ROUNDS.includes(r), `r${r}.json yok`);
});

test("apply_round_json gerçek yanıtlarla: 18 takımın hepsi eşleşir, kickoff'lar dolar, FT sonuçlar 'api' yazılır", { skip: SKIP }, async () => {
  const db = await freshDb();
  const seenTeams = new Set();
  let ftTotal = 0;
  for (const r of ROUNDS) {
    const events = ev(r);
    const j = await apply(db, r, tsdbRound(r));
    assert.equal(j.events, events.length);
    assert.equal(j.matched, events.length, `r${r}: ${JSON.stringify(j.notes)}`);
    assert.deepEqual(j.notes, [], `r${r}`);
    const ft = events.filter((e) => e.strStatus === "FT" && e.intHomeScore != null && e.intAwayScore != null);
    ftTotal += ft.length;
    assert.equal(j.results_written, ft.length, `r${r}`);
    for (const e of events) { seenTeams.add(e.idHomeTeam); seenTeams.add(e.idAwayTeam); }

    // her olay doğru maça yazıldı: kickoff (UTC), durum, olay kimliği, skor
    for (const e of events) {
      const f = await one(db, `select f.week, f.kickoff, f.status, f.api_home, f.api_away, r.home, r.away, r.source
        from public.fixtures f join public.teams h on h.name = f.home join public.teams a on a.name = f.away
        left join public.results r on r.week = f.week and r.idx = f.idx
        where f.tsdb_event_id = $1 and h.tsdb_id = $2 and a.tsdb_id = $3`, [e.idEvent, e.idHomeTeam, e.idAwayTeam]);
      assert.ok(f, `olay ${e.idEvent} eşleşmedi`);
      assert.equal(f.week, r);
      assert.equal(f.kickoff.toISOString(), new Date(e.strTimestamp + "Z").toISOString());
      assert.equal(f.status, e.strStatus);
      if (e.strStatus === "FT") {
        assert.deepEqual([f.api_home, f.api_away, f.home, f.away, f.source],
          [Number(e.intHomeScore), Number(e.intAwayScore), Number(e.intHomeScore), Number(e.intAwayScore), "api"]);
      } else {
        assert.equal(f.source, null);
      }
    }
  }
  assert.equal(seenTeams.size, 18);
  const known = (await rows(db, "select tsdb_id from public.teams")).map((t) => t.tsdb_id);
  for (const id of seenTeams) assert.ok(known.includes(id), id);
  const counts = await one(db, "select count(*) filter (where kickoff is not null)::int k from public.fixtures");
  assert.equal(counts.k, ROUNDS.length * 9);
  assert.equal((await one(db, "select count(*)::int n from public.results where source = 'api'")).n, ftTotal);

  // aynı yanıtı tekrar uygulamak hiçbir satırı değiştirmez (Realtime gürültüsü yok)
  const again = await apply(db, ROUNDS[0], tsdbRound(ROUNDS[0]));
  assert.equal(again.fixtures_updated, 0);
  assert.equal(again.results_written, 0);
});

test("admin sonucu ezilmez, çakışma görünür; 'API'yi kabul et' sonucu api yapar", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const e = ev(14)[0]; // Galatasaray 3-2 Rizespor (FT)
  const fx = await one(db, `select f.week, f.idx from public.fixtures f join public.teams h on h.name = f.home
    join public.teams a on a.name = f.away where h.tsdb_id = $1 and a.tsdb_id = $2`, [e.idHomeTeam, e.idAwayTeam]);
  await asUser(db, ids.admin, (tx) => tx.query("insert into public.results (week, idx, home, away) values ($1, $2, 0, 0)", [fx.week, fx.idx]));
  // bir başka maç eski siteden, API ile aynı skor → çakışma değil
  const e2 = ev(14)[1];
  const fx2 = await one(db, `select f.week, f.idx from public.fixtures f join public.teams h on h.name = f.home
    join public.teams a on a.name = f.away where h.tsdb_id = $1 and a.tsdb_id = $2`, [e2.idHomeTeam, e2.idAwayTeam]);
  await asUser(db, ids.admin, (tx) => tx.query("select public.import_legacy('[]'::jsonb, $1::jsonb)",
    [JSON.stringify([{ week: fx2.week, idx: fx2.idx, home: Number(e2.intHomeScore), away: Number(e2.intAwayScore) }])]));

  const j = await apply(db, 14, tsdbRound(14));
  assert.equal(j.results_written, 7);
  assert.ok(j.notes.some((n) => /çakışma/.test(n)), JSON.stringify(j.notes));
  assert.deepEqual(await one(db, "select home, away, source from public.results where week = $1 and idx = $2", [fx.week, fx.idx]),
    { home: 0, away: 0, source: "admin" });

  const conflicts = await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_conflicts()"));
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0], {
    week: fx.week, idx: fx.idx, home: "Galatasaray", away: "Çaykur Rizespor",
    res_home: 0, res_away: 0, api_home: 3, api_away: 2, source: "admin",
  });

  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_accept_api($1::smallint, $2::smallint)", [fx.week, fx.idx]));
  assert.deepEqual(await one(db, "select home, away, source from public.results where week = $1 and idx = $2", [fx.week, fx.idx]),
    { home: 3, away: 2, source: "api" });
  assert.equal((await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_conflicts()"))).length, 0);
  // API skoru olmayan maç kabul edilemez
  await rejects(asUser(db, ids.admin, (tx) => tx.query("select public.admin_accept_api(30::smallint, 0::smallint)")), /API skoru yok/);

  // API sonradan düzeltirse 'api' sonucu güncellenir
  const fixed = JSON.parse(tsdbRound(14));
  fixed.events[0].intHomeScore = "4";
  const j2 = await apply(db, 14, fixed);
  assert.equal(j2.results_written, 1);
  assert.deepEqual(await one(db, "select home, away, source from public.results where week = $1 and idx = $2", [fx.week, fx.idx]),
    { home: 4, away: 2, source: "api" });
});

test("apply_round_json kenar durumlar: events null, bilinmeyen takım, yanlış hafta, ertelenen maç, boş saat", { skip: SKIP }, async () => {
  const db = await freshDb();
  const nul = await apply(db, 5, { events: null });
  assert.equal(nul.events, 0);
  assert.deepEqual(nul.notes, ["olay yok"]);
  assert.deepEqual((await apply(db, 5, [1, 2])).notes, ["yanıt nesne değil"]);

  const base = ev(16)[0];
  const unknown = { ...base, idHomeTeam: "999999", strHomeTeam: "Uzaylılar" };
  const j1 = await apply(db, 16, { events: [unknown, "x"] });
  assert.equal(j1.matched, 0);
  assert.equal(j1.notes.length, 2);
  assert.match(j1.notes[0], /bilinmeyen takım: Uzaylılar \(999999\)/);

  // 16. haftanın maçı 17. hafta isteğinde gelirse yine eşlenir, notta yazılır
  const j2 = await apply(db, 17, { events: [base] });
  assert.equal(j2.matched, 1);
  assert.match(j2.notes[0], /16\. haftada \(istenen 17\)/);

  // ertelenen maç: kickoff/status güncellenir, skor olsa da sonuç yazılmaz
  const pst = { ...base, strStatus: "PST", strTimestamp: "2027-01-20T17:00:00", intHomeScore: "0", intAwayScore: "0" };
  const j3 = await apply(db, 16, { events: [pst] });
  assert.equal(j3.results_written, 0);
  const f = await one(db, "select kickoff, status from public.fixtures where tsdb_event_id = $1", [base.idEvent]);
  assert.equal(f.status, "PST");
  assert.equal(f.kickoff.toISOString(), "2027-01-20T17:00:00.000Z");
  assert.equal((await one(db, "select count(*)::int n from public.results")).n, 0);

  // strTimestamp boşsa dateEvent + strTime (UTC); saat 00:00 ise "belli değil" → var olan saat korunur
  const noTs = { ...base, strStatus: "NS", strTimestamp: "", dateEvent: "2027-01-21", strTime: "18:30:00" };
  await apply(db, 16, { events: [noTs] });
  assert.equal((await one(db, "select kickoff from public.fixtures where tsdb_event_id = $1", [base.idEvent])).kickoff.toISOString(),
    "2027-01-21T18:30:00.000Z");
  const tbd = { ...base, strTimestamp: "2027-01-22T00:00:00", dateEvent: "2027-01-22", strTime: "00:00:00" };
  await apply(db, 16, { events: [tbd] });
  assert.equal((await one(db, "select kickoff from public.fixtures where tsdb_event_id = $1", [base.idEvent])).kickoff.toISOString(),
    "2027-01-21T18:30:00.000Z");
  // sayı olmayan skor yazılmaz
  const bad = { ...base, strStatus: "FT", intHomeScore: "<b>", intAwayScore: "1" };
  const j4 = await apply(db, 16, { events: [bad] });
  assert.equal(j4.results_written, 0);
  // api skoru değişmez (önceki PST olayındaki 0-0 kalır)
  assert.equal((await one(db, "select api_home from public.fixtures where tsdb_event_id = $1", [base.idEvent])).api_home, 0);
  assert.equal((await one(db, "select count(*)::int n from public.results")).n, 0);
});

test("process_fetch: 200 + JSON işlenir; 'error code: 1015', HTTP 429 ve ağ hatası ok=false + not", { skip: SKIP }, async () => {
  const db = await freshDb();
  await db.query("insert into private.fetch_log (id, round, requested_at) values (1, 14, now()), (2, 15, now()), (3, 15, now()), (4, 15, now())");
  const err1015 = readFileSync(join(FIXTURE_DIR, "hata-1015.txt"), "utf8");

  const p1 = (await one(db, "select private.process_fetch(1, 200, $1) j", [tsdbRound(14)])).j;
  assert.equal(p1.ok, true);
  assert.match(p1.note, /^9 olay, 9 eşleşti, 9 maç güncellendi, 9 sonuç$/);
  const p2 = (await one(db, "select private.process_fetch(2, 200, $1) j", [err1015])).j;
  assert.deepEqual([p2.ok, p2.note], [false, "error code: 1015"]);
  const p3 = (await one(db, "select private.process_fetch(3, 429, $1) j", [err1015])).j;
  assert.deepEqual([p3.ok, p3.note], [false, "HTTP 429: error code: 1015"]);
  const p4 = (await one(db, "select private.process_fetch(4, null, null, 'Timeout was reached') j")).j;
  assert.deepEqual([p4.ok, p4.note], [false, "Timeout was reached"]);
  await db.query("insert into private.fetch_log (id, round) values (5, 3)");
  const p5 = (await one(db, "select private.process_fetch(5, 200, $1) j", ["<html>" + "x".repeat(200)])).j;
  assert.equal(p5.note.length, 60);

  const log = await rows(db, "select id, ok, processed_at is not null done from private.fetch_log order by id");
  assert.deepEqual(log.map((l) => [l.id, l.ok, l.done]), [[1, true, true], [2, false, true], [3, false, true], [4, false, true], [5, false, true]]);
  assert.equal((await one(db, "select private.process_fetch(999, 200, '{}') j")).j, null);
});

test("pick_round öncelikleri", { skip: SKIP }, async () => {
  const db = await freshDb();
  const T = "2026-12-12T12:00:00Z";
  const pick = async () => (await one(db, "select private.pick_round($1::timestamptz) r", [T])).r;
  const log = (round, ago) => db.query("insert into private.fetch_log (id, round, requested_at, processed_at, ok) values ((select coalesce(max(id), 0) + 1 from private.fetch_log), $1, $2::timestamptz - $3::interval, now(), true)", [round, T, ago]);

  // (2) ilk doldurma: kickoff'u bilinmeyen en küçük hafta
  assert.equal(await pick(), 1);
  await log(1, "1 minute");
  assert.equal(await pick(), 2, "1. hafta yeni istendi → sıradaki bilinmeyen hafta");
  // başarısız istek (1015) yalnız 10 dk sayılır
  const fail = (round, ago) => db.query("insert into private.fetch_log (id, round, requested_at, processed_at, ok, note) values ((select coalesce(max(id), 0) + 1 from private.fetch_log), $1, $2::timestamptz - $3::interval, now(), false, 'error code: 1015')", [round, T, ago]);
  await fail(2, "15 minutes");
  assert.equal(await pick(), 2, "15 dk önceki hata engellemez");
  await fail(2, "4 minutes");
  assert.equal(await pick(), 3, "4 dk önceki hata → 10 dk bekle");
  // istek bekliyorsa (yanıt işlenmemiş) sayılır
  await db.query("insert into private.fetch_log (id, round, requested_at) values (1000, 3, $1::timestamptz - interval '1 minute')", [T]);
  assert.equal(await pick(), 4);
  // bütün haftaların saatlerini doldur: 1–14 geçmişte (sonuçlu), 15 bu hafta, 16+ ileride
  await db.query(`update public.fixtures set kickoff = $1::timestamptz + ((week - 15) * 7) * interval '1 day' + idx * interval '1 hour'`, [T]);
  await db.query("insert into public.results (week, idx, home, away, source) select week, idx, 1, 0, 'api' from public.fixtures where week < 15");
  await db.query("delete from private.fetch_log");
  // 15. hafta: idx 0..8 → T+0..T+8 saat. Hiçbiri 105 dk geçmemiş.
  // (3) önümüzdeki 10 gün içindeki maçların haftası (15 ve 16), hiç istenmemiş → en yakın kickoff: 15
  assert.equal(await pick(), 15);
  await log(15, "1 hour");
  assert.equal(await pick(), 16, "15 yeni istendi (6 saat dolmadı) → 16");
  await log(16, "1 hour");
  // (4) herhangi bir hafta, son istek ≥ 7 gün (hiç istenmemiş en küçük önce)
  assert.equal(await pick(), 1);
  for (let w = 1; w <= 34; w++) if (w !== 15 && w !== 16) await log(w, "8 days");
  assert.equal(await pick(), 1, "hepsi 8 gün önce → en eski/küçük");
  for (let w = 1; w <= 34; w++) if (w !== 15 && w !== 16) await log(w, "1 day");
  assert.equal(await pick(), null, "çekilecek hafta yok");

  // (1) başlama + 105 dk geçmiş, sonucu yok → en yüksek öncelik (10 dk kuralı)
  await db.query("update public.fixtures set kickoff = $1::timestamptz - interval '2 hours' where week = 20 and idx = 3", [T]);
  assert.equal(await pick(), 20);
  await log(20, "5 minutes");
  assert.equal(await pick(), null, "5 dk önce istendi → 10 dk dolmadı");
  await db.query("delete from private.fetch_log where round = 20 and requested_at > $1::timestamptz - interval '6 minutes'", [T]);
  await log(20, "11 minutes");
  assert.equal(await pick(), 20);
  // sonuç gelince (1) düşer
  await db.query("insert into public.results (week, idx, home, away, source) values (20, 3, 2, 2, 'api')");
  assert.equal(await pick(), null);
  // ertelenen maç (1)'e girmez; 3 günden eski maç da girmez
  await db.query("update public.fixtures set kickoff = $1::timestamptz - interval '2 hours', status = 'PST' where week = 21 and idx = 0", [T]);
  await db.query("update public.fixtures set kickoff = $1::timestamptz - interval '4 days' where week = 22 and idx = 0", [T]);
  assert.equal(await pick(), null);
  // (1), (2)'den önce gelir
  await db.query("update public.fixtures set kickoff = null where week = 30 and idx = 0");
  await db.query("update public.fixtures set kickoff = $1::timestamptz - interval '3 hours', status = 'NS' where week = 23 and idx = 0", [T]);
  assert.equal(await pick(), 23);
  await log(23, "1 minute");
  assert.equal(await pick(), 30, "23 yeni istendi → (2): kickoff'u bilinmeyen 30. hafta (son istek 1 gün önce ≥ 6 saat)");
});

test("admin_sync_status: son istek, sonuç, not ve bekleyen sonuç sayısı", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() - interval '3 hours' where week = 15 and idx < 3");
  await db.query(`insert into private.fetch_log (id, round, requested_at, processed_at, ok, note) values
    (1, 15, now() - interval '20 minutes', now() - interval '15 minutes', true, '9 olay'),
    (2, 15, now() - interval '5 minutes', now() - interval '1 minute', false, 'error code: 1015'),
    (3, 16, now() - interval '1 day', now() - interval '1 day', true, 'tamam'),
    (4, 15, now() - interval '1 minute', null, null, null)`);
  const st = await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admin_sync_status()"));
  assert.deepEqual(st.map((s) => [s.round, s.last_note, s.pending_results]), [
    [15, "error code: 1015", 3],
    [16, null, 0],          // son istek başarılı → not yok
  ]);
  assert.ok(st[0].last_requested > st[1].last_requested);
  // last_ok: son başarılı isteğin zamanı (15. hafta: 20 dk önceki)
  assert.ok(st[0].last_ok < st[0].last_requested);
  assert.ok(Date.now() - st[0].last_ok.getTime() > 19 * 60e3);
  assert.ok(st[1].last_ok instanceof Date);
});
