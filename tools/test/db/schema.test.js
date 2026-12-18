// Şema, seed ve erişim: tohum verisi js/data.js ile aynı, sır tablolarına tarayıcı rolleri erişemez.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP, SUPA, freshDb, setupUsers, asUser, asAnon, asService, rejects, one, rows } from "./helpers.js";
import { FIXTURES, CLUBS, PLAYERS, PLAYER_TEAM } from "../../../js/data.js";
import { buildSeed, TSDB_IDS } from "../../build-setup.mjs";

test("10_seed.sql js/data.js'ten üretilmiş haliyle aynı (elle değiştirilmemiş)", async () => {
  const onDisk = readFileSync(join(SUPA, "10_seed.sql"), "utf8");
  assert.equal(onDisk, await buildSeed(), "node tools/build-setup.mjs seed ile yeniden üretin");
});

test("eski supabase/schema.sql kaldırıldı", async () => {
  assert.throws(() => readFileSync(join(SUPA, "schema.sql")));
});

test("seed: 18 takım (hepsinde TheSportsDB kimliği), 7 oyuncu, 34 hafta, 306 maç birebir", { skip: SKIP }, async () => {
  const db = await freshDb();
  const teams = await rows(db, "select name, short, tsdb_id, logo from public.teams order by name");
  assert.equal(teams.length, 18);
  for (const t of teams) {
    assert.equal(t.tsdb_id, TSDB_IDS[t.name], t.name);
    assert.equal(t.short, CLUBS[t.name].code);
    assert.equal(t.logo, CLUBS[t.name].logo);
  }
  assert.deepEqual(new Set(teams.map((t) => t.name)), new Set(Object.keys(CLUBS)));

  const players = await rows(db, "select id, name, login, team from public.players order by id");
  assert.deepEqual(players.map((p) => p.name), [...PLAYERS]);
  assert.deepEqual(players.map((p) => p.login), ["batuhan", "bora", "furkan", "ahmet", "ridvan", "emre", "samet"]);
  for (const p of players) assert.equal(p.team, PLAYER_TEAM[p.name]);

  assert.equal((await one(db, "select count(*)::int n, min(week) lo, max(week) hi from public.weeks")).n, 34);
  const fx = await rows(db, "select week, idx, home, away from public.fixtures order by week, idx");
  assert.equal(fx.length, 306);
  for (const f of fx) assert.deepEqual([f.home, f.away], FIXTURES[f.week - 1][f.idx], `${f.week}/${f.idx}`);
});

test("public tablolarının hepsinde RLS açık; Realtime yayını doğru; definer fonksiyonlarda search_path=''", { skip: SKIP }, async () => {
  const db = await freshDb();
  const noRls = await rows(db, `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private') and c.relkind = 'r' and not c.relrowsecurity`);
  assert.deepEqual(noRls, []);
  const pub = (await rows(db, "select tablename from pg_publication_tables where pubname = 'supabase_realtime'"))
    .map((r) => r.tablename).sort();
  for (const t of ["fixtures", "results", "weeks"]) assert.ok(pub.includes(t), t);
  // DELETE olayları RLS'siz yayılır: tahmin tablosu yayında olmamalı
  assert.ok(!pub.includes("predictions"), "predictions yayında olmamalı");
  const bad = await rows(db, `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef
      and not coalesce(p.proconfig @> array['search_path=""'], false)`);
  assert.deepEqual(bad, []);
  const views = await rows(db, `select relname, reloptions from pg_class where relname in ('match_points','week_points','resolved_weeks')`);
  assert.equal(views.length, 3);
  for (const v of views) assert.ok(String(v.reloptions).includes("security_invoker=true"), v.relname);
});

test("anon: yalnız oyuncu adlarını (user_id hariç) ve takımları okur; tahmin/maç/sonuç okuyamaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  await setupUsers(db);
  const ps = await asAnon(db, (tx) => rows(tx, "select id, name, login, team from public.players order by id"));
  assert.equal(ps.length, 7);
  await rejects(asAnon(db, (tx) => rows(tx, "select user_id from public.players")), /permission denied/);
  assert.equal((await asAnon(db, (tx) => rows(tx, "select * from public.teams"))).length, 18);
  for (const t of ["predictions", "results", "fixtures", "weeks", "admins", "push_subscriptions", "week_points"]) {
    await rejects(asAnon(db, (tx) => rows(tx, `select * from public.${t}`)), /permission denied/);
  }
  await rejects(asAnon(db, (tx) => rows(tx, "select public.is_admin()")), /permission denied/);
  await rejects(asAnon(db, (tx) => rows(tx, "select public.vapid_public_key()")), /permission denied/);
});

test("app_secrets / notifications_sent / private: authenticated erişemez, service_role erişir", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  for (const uid of [ids.Furkan, ids.admin]) {
    for (const sql of [
      "select * from public.app_secrets",
      "select * from public.notifications_sent",
      "insert into public.app_secrets (name, value) values ('x', 'y')",
      "insert into public.notifications_sent (key) values ('sonuc:1')",
      "select * from private.fetch_log",
      "select private.pick_round(now())",
      "select private.apply_round_json(1::smallint, '{}'::jsonb)",
      "select public.link_users()",
    ]) {
      await rejects(asUser(db, uid, (tx) => tx.query(sql)), /permission denied/);
    }
  }
  // cron belirteci kurulumda üretildi (48 hex), service_role okuyabilir
  const tok = await asService(db, (tx) => one(tx, "select value from public.app_secrets where name = 'cron_token'"));
  assert.match(tok.value, /^[0-9a-f]{48}$/);
  await asService(db, (tx) => tx.query("insert into public.notifications_sent (key) values ('sonuc:99')"));
  assert.equal((await asService(db, (tx) => rows(tx, "select * from public.notifications_sent"))).length, 1);
});

test("vapid_public_key(): yokken null, fonksiyon yazınca değeri döner", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  assert.equal((await asUser(db, ids.Emre, (tx) => one(tx, "select public.vapid_public_key() k"))).k, null);
  await asService(db, (tx) => tx.query("insert into public.app_secrets (name, value) values ('vapid_public', 'BAbc_-x')"));
  assert.equal((await asUser(db, ids.Emre, (tx) => one(tx, "select public.vapid_public_key() k"))).k, "BAbc_-x");
});

test("link_users(): e-postaya göre bağlar, eksikleri ve admini bildirir; tekrar çalıştırmak güvenli", { skip: SKIP }, async () => {
  const db = await freshDb();
  await db.query("insert into auth.users (email) values ('furkan@akd.example.com'), ('Admin@akd.example.com'), ('x@y.z')");
  const r1 = (await one(db, "select public.link_users() r")).r;
  assert.deepEqual(r1.linked, ["Furkan"]);
  assert.equal(r1.missing.length, 6);
  assert.equal(r1.admin, true);
  const r2 = (await one(db, "select public.link_users() r")).r;
  assert.deepEqual(r2, r1);
  assert.equal((await one(db, "select count(*)::int n from public.admins")).n, 1);
});

test("service_role (Edge Function `bildirim`) gereken her tabloyu okur/yazar, RLS'ye takılmaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await asUser(db, ids.Furkan, (tx) => tx.query(
    "insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/1', repeat('p', 87), repeat('a', 22))"));
  await asUser(db, ids.Furkan, (tx) => tx.query("insert into public.notification_prefs (reminders) values (false)"));
  await db.query("update public.fixtures set kickoff = now() + interval '1 day' where week = 20");
  await asUser(db, ids.Furkan, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (3, 20, 0, 1, 0)"));
  await asService(db, async (tx) => {
    assert.equal((await rows(tx, "select id, name, user_id from public.players where user_id is not null")).length, 7);
    assert.equal((await rows(tx, "select user_id, reminders, results from public.notification_prefs")).length, 1);
    assert.equal((await rows(tx, "select player_id from public.predictions")).length, 1, "kilitsiz tahmin de görünür");
    assert.equal((await rows(tx, "select week, idx, home, away, source, updated_at from public.results")).length, 0);
    assert.equal((await rows(tx, "select week, deadline from public.weeks")).length, 34);
    await tx.query("insert into public.app_secrets (name, value) values ('vapid_public', 'k') on conflict (name) do nothing");
    await tx.query("update public.push_subscriptions set last_ok_at = now()");
    await tx.query("insert into public.notifications_sent (key) values ('hatirlat:x:y')");
    await tx.query("delete from public.notifications_sent where key = 'hatirlat:x:y'");
    const d = await tx.query("delete from public.push_subscriptions where endpoint = 'https://push.example/1'");
    assert.equal(d.affectedRows, 1);
  });
});
