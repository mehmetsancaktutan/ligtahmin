// Erişim kuralları: tahmin gizliliği, haftalık kilit (ilk maçtan 1 saat önce / son saat / sonuç), admin yetkisi, bildirim tabloları.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, freshDb, setupUsers, asUser, rejects, one, rows } from "./helpers.js";

const PID = { Batuhan: 1, Bora: 2, Furkan: 3, Ahmet: 4, "Rıdvan": 5, Emre: 6, Samet: 7 };

async function setup() {
  const db = await freshDb();
  const ids = await setupUsers(db);
  // 16. hafta: başlama saatleri gelecekte, son saat yok
  await db.query("update public.fixtures set kickoff = now() + interval '3 days' where week = 16");
  return { db, ids };
}
const insPred = (tx, pid, w, i, h, a) =>
  tx.query("insert into public.predictions (player_id, week, idx, home, away) values ($1,$2,$3,$4,$5)", [pid, w, i, h, a]);
const visiblePreds = (db, uid, w) =>
  asUser(db, uid, (tx) => rows(tx, "select player_id, idx, home, away from public.predictions where week = $1 order by player_id, idx", [w]));

test("başkasının tahmini hafta kapanmadan görünmez; admin görür; hafta kapanınca (ilk maçtan 1 saat önce) haftanın hepsi görünür", { skip: SKIP }, async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.Furkan, (tx) => insPred(tx, PID.Furkan, 16, 0, 2, 1));
  await asUser(db, ids.Emre, (tx) => insPred(tx, PID.Emre, 16, 0, 0, 0));
  await asUser(db, ids.Furkan, (tx) => insPred(tx, PID.Furkan, 16, 8, 1, 1));

  assert.deepEqual((await visiblePreds(db, ids.Furkan, 16)).map((r) => r.player_id), [PID.Furkan, PID.Furkan]);
  assert.deepEqual((await visiblePreds(db, ids.Emre, 16)).map((r) => r.player_id), [PID.Emre]);
  assert.deepEqual((await visiblePreds(db, ids.admin, 16)).map((r) => r.player_id), [PID.Furkan, PID.Furkan, PID.Emre]);

  // ilk maça 61 dk var: hafta açık
  await db.query("update public.fixtures set kickoff = now() + interval '61 minutes' where week = 16 and idx = 0");
  assert.deepEqual((await visiblePreds(db, ids.Emre, 16)).map((r) => r.player_id), [PID.Emre]);
  // ilk maça 59 dk: hafta kapandı — maç başlamadan, Pazartesi maçının (16/8) tahmini de görünür
  await db.query("update public.fixtures set kickoff = now() + interval '59 minutes' where week = 16 and idx = 0");
  assert.deepEqual((await visiblePreds(db, ids.Emre, 16)).map((r) => [r.player_id, r.idx]),
    [[PID.Furkan, 0], [PID.Furkan, 8], [PID.Emre, 0]]);
  const locked = await asUser(db, ids.Emre, (tx) => one(tx, "select public.match_locked(16::smallint, 8::smallint) l, public.week_closed(16::smallint) c"));
  assert.deepEqual(locked, { l: true, c: true });
});

test("hafta kapanınca haftanın BÜTÜN maçlarında yazma/değiştirme/silme reddedilir", { skip: SKIP }, async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.Bora, async (tx) => { await insPred(tx, PID.Bora, 16, 1, 1, 1); await insPred(tx, PID.Bora, 16, 2, 1, 1); });
  // kapanmadan önce değişir
  const before = await asUser(db, ids.Bora, (tx) => tx.query("update public.predictions set home = 4 where week = 16 and idx = 2"));
  assert.equal(before.affectedRows, 1);
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes' where week = 16 and idx = 1");

  await rejects(asUser(db, ids.Bora, (tx) => insPred(tx, PID.Bora, 16, 1, 3, 3)), /duplicate key|row-level security/);
  for (const i of [1, 2]) {
    const upd = await asUser(db, ids.Bora, (tx) => tx.query("update public.predictions set home = 5 where week = 16 and idx = $1", [i]));
    assert.equal(upd.affectedRows, 0, `güncelleme ${i}`);
    const del = await asUser(db, ids.Bora, (tx) => tx.query("delete from public.predictions where week = 16 and idx = $1", [i]));
    assert.equal(del.affectedRows, 0, `silme ${i}`);
  }
  // kilidi açmak için başlama saatini değiştiremez
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("update public.fixtures set kickoff = null where week = 16 and idx = 1")),
    /permission denied/);
  // aynı haftanın başka (henüz başlamamış) maçına yeni tahmin de yok
  await rejects(asUser(db, ids.Furkan, (tx) => insPred(tx, PID.Furkan, 16, 7, 1, 0)), /row-level security/);
  const row = await one(db, "select home from public.predictions where player_id = 2 and week = 16 and idx = 1");
  assert.equal(row.home, 1);
  // sonraki hafta açık
  await db.query("update public.fixtures set kickoff = now() + interval '7 days' where week = 17");
  await asUser(db, ids.Furkan, (tx) => insPred(tx, PID.Furkan, 17, 7, 1, 0));
});

test("haftanın son saati ve sonuç satırı da kilitler", { skip: SKIP }, async () => {
  const { db, ids } = await setup();
  await asUser(db, ids.admin, (tx) => tx.query("update public.weeks set deadline = now() - interval '1 minute' where week = 16"));
  await rejects(asUser(db, ids.Samet, (tx) => insPred(tx, PID.Samet, 16, 4, 1, 0)), /row-level security/);

  await db.query("update public.fixtures set kickoff = now() + interval '3 days' where week = 17");
  await asUser(db, ids.admin, (tx) => tx.query("insert into public.results (week, idx, home, away) values (17, 5, 1, 0)"));
  await rejects(asUser(db, ids.Samet, (tx) => insPred(tx, PID.Samet, 17, 5, 1, 0)), /row-level security/);
  await asUser(db, ids.Samet, (tx) => insPred(tx, PID.Samet, 17, 6, 1, 0)); // aynı haftanın kilitsiz maçı
});

test("yalnız kendi adına tahmin: başka oyuncunun player_id'siyle yazılamaz", { skip: SKIP }, async () => {
  const { db, ids } = await setup();
  await rejects(asUser(db, ids.Ahmet, (tx) => insPred(tx, PID.Furkan, 16, 0, 1, 0)), /row-level security/);
  await asUser(db, ids.Furkan, (tx) => insPred(tx, PID.Furkan, 16, 0, 1, 0));
  const r = await asUser(db, ids.Ahmet, (tx) => tx.query("update public.predictions set home = 9 where player_id = 3"));
  assert.equal(r.affectedRows, 0);
  // yarım tahmin saklanabilir (eski veri uyumu), iki taraf boş saklanamaz
  await asUser(db, ids.Ahmet, (tx) => insPred(tx, PID.Ahmet, 16, 0, 2, null));
  await rejects(asUser(db, ids.Ahmet, (tx) => insPred(tx, PID.Ahmet, 16, 1, null, null)), /check constraint/);
});

test("admin olmayan sonuç ve son saat yazamaz; admin yazar ve kaynak her zaman 'admin' olur", { skip: SKIP }, async () => {
  const { db, ids } = await setup();
  await rejects(asUser(db, ids.Furkan, (tx) => tx.query("insert into public.results (week, idx, home, away) values (16, 0, 1, 0)")),
    /row-level security/);
  const w = await asUser(db, ids.Furkan, (tx) => tx.query("update public.weeks set deadline = now() where week = 16"));
  assert.equal(w.affectedRows, 0);
  await rejects(asUser(db, ids.Furkan, (tx) => tx.query("select * from public.admin_conflicts()")), /yalnız admin/);
  await rejects(asUser(db, ids.Furkan, (tx) => tx.query("select * from public.admin_sync_status()")), /yalnız admin/);
  await rejects(asUser(db, ids.Furkan, (tx) => tx.query("select public.admin_accept_api(16::smallint, 0::smallint)")), /yalnız admin/);

  await asUser(db, ids.admin, (tx) => tx.query(
    "insert into public.results (week, idx, home, away, source) values (16, 0, 2, 2, 'api'), (16, 1, 0, 1, 'legacy')"));
  const src = await rows(db, "select idx, source from public.results where week = 16 order by idx");
  assert.deepEqual(src.map((r) => r.source), ["admin", "admin"]);

  // API sonucu admin tarafından düzeltilince 'admin' olur
  await db.query("insert into public.results (week, idx, home, away, source) values (16, 2, 1, 1, 'api')");
  await asUser(db, ids.admin, (tx) => tx.query("update public.results set home = 3 where week = 16 and idx = 2"));
  assert.deepEqual(await one(db, "select home, away, source from public.results where week = 16 and idx = 2"),
    { home: 3, away: 1, source: "admin" });
  // admin silebilir, oyuncu silemez
  const d1 = await asUser(db, ids.Emre, (tx) => tx.query("delete from public.results where week = 16"));
  assert.equal(d1.affectedRows, 0);
  const d2 = await asUser(db, ids.admin, (tx) => tx.query("delete from public.results where week = 16 and idx = 0"));
  assert.equal(d2.affectedRows, 1);
  // fikstürü kimse tarayıcıdan değiştiremez
  await rejects(asUser(db, ids.admin, (tx) => tx.query("update public.fixtures set kickoff = now() where week = 16")), /permission denied/);
});

test("is_admin / my_player_id doğru; admins tablosunda yalnız kendi satırı görünür", { skip: SKIP }, async () => {
  const { db, ids } = await setup();
  assert.deepEqual(await asUser(db, ids.admin, (tx) => one(tx, "select public.is_admin() a, public.my_player_id() p")), { a: true, p: null });
  assert.deepEqual(await asUser(db, ids["Rıdvan"], (tx) => one(tx, "select public.is_admin() a, public.my_player_id() p")), { a: false, p: 5 });
  assert.equal((await asUser(db, ids.Bora, (tx) => rows(tx, "select * from public.admins"))).length, 0);
  assert.equal((await asUser(db, ids.admin, (tx) => rows(tx, "select * from public.admins"))).length, 1);
});

test("push_subscriptions ve notification_prefs: herkes yalnız kendi satırını ekler/görür/siler", { skip: SKIP }, async () => {
  const { db, ids } = await setup();
  const sub = (tx, ep) => tx.query("insert into public.push_subscriptions (endpoint, p256dh, auth, user_agent) values ($1, repeat('p', 87), repeat('a', 22), 'ua')", [ep]);
  await asUser(db, ids.Furkan, (tx) => sub(tx, "https://push.example/f1"));
  await asUser(db, ids.Emre, (tx) => sub(tx, "https://push.example/e1"));
  const mine = await asUser(db, ids.Furkan, (tx) => rows(tx, "select endpoint, user_id from public.push_subscriptions"));
  assert.deepEqual(mine, [{ endpoint: "https://push.example/f1", user_id: ids.Furkan }]);
  await rejects(asUser(db, ids.Furkan, (tx) => tx.query(
    "insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, 'https://push.example/x', repeat('p', 87), repeat('a', 22))", [ids.Emre])),
    /row-level security/);
  const del = await asUser(db, ids.Furkan, (tx) => tx.query("delete from public.push_subscriptions where endpoint = 'https://push.example/e1'"));
  assert.equal(del.affectedRows, 0);
  const del2 = await asUser(db, ids.Furkan, (tx) => tx.query("delete from public.push_subscriptions where endpoint = 'https://push.example/f1'"));
  assert.equal(del2.affectedRows, 1);

  await asUser(db, ids.Furkan, (tx) => tx.query("insert into public.notification_prefs (reminders) values (false)"));
  assert.deepEqual(await asUser(db, ids.Furkan, (tx) => rows(tx, "select reminders, results from public.notification_prefs")),
    [{ reminders: false, results: true }]);
  assert.equal((await asUser(db, ids.Emre, (tx) => rows(tx, "select * from public.notification_prefs"))).length, 0);
  const u = await asUser(db, ids.Emre, (tx) => tx.query("update public.notification_prefs set results = false"));
  assert.equal(u.affectedRows, 0);
  await asUser(db, ids.Furkan, (tx) => tx.query(
    "insert into public.notification_prefs (reminders, results) values (true, false) on conflict (user_id) do update set reminders = excluded.reminders, results = excluded.results"));
  assert.deepEqual(await one(db, "select reminders, results from public.notification_prefs"), { reminders: true, results: false });
});
