// 60_invite.sql: davet kodları (yalnız özet saklanır), tek kullanım, eski davetin geçersizleşmesi, kaba kuvvet freni,
// tarayıcıya kapalı tablolar ve Edge Function'ın (service_role) çağırdığı invite_* fonksiyonları.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SKIP, freshDb, createUser, asUser, asAnon, asService, rejects, one, rows, EMAIL_DOMAIN } from "./helpers.js";

const CODE_RE = /^AKD-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;
const sha = (code) => createHash("sha256").update(code.toUpperCase(), "utf8").digest("hex");

/** Boş kurulum + yalnız admin hesabı (oyuncular henüz bağlı değil: davet akışının başlangıcı). */
async function setup() {
  const db = await freshDb();
  const admin = await createUser(db, "admin" + EMAIL_DOMAIN);
  await db.query("insert into public.admins (user_id) values ($1)", [admin]);
  return { db, admin };
}
const createInvite = (db, admin, player, isAdmin = false) =>
  asUser(db, admin, async (tx) => (await one(tx, "select public.admin_create_invite($1::smallint, $2) c", [player, isAdmin])).c);
const claim = (db, hash, ip = "10.0.0.1") =>
  asService(db, async (tx) => (await one(tx, "select public.invite_claim($1, $2) r", [hash, ip])).r);

test("davet: tablolar tarayıcıya kapalı (RLS açık, politika yok, anon/authenticated yetkisi yok)", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  await createInvite(db, admin, 3);
  const rls = await rows(db, `select relname, relrowsecurity from pg_class
    where relname in ('invites', 'invite_attempts') and relnamespace = 'public'::regnamespace`);
  assert.equal(rls.length, 2);
  for (const r of rls) assert.equal(r.relrowsecurity, true, r.relname);
  assert.equal((await one(db, "select count(*)::int n from pg_policies where tablename in ('invites', 'invite_attempts')")).n, 0);
  for (const t of ["public.invites", "public.invite_attempts"]) {
    await rejects(asUser(db, admin, (tx) => tx.query(`select * from ${t}`)), /permission denied/);
    await rejects(asAnon(db, (tx) => tx.query(`select * from ${t}`)), /permission denied/);
  }
  await rejects(asUser(db, admin, (tx) => tx.query(
    "insert into public.invites (code_hash, player_id) values (repeat('a', 64), 1)")), /permission denied/);
});

test("davet: admin_create_invite yalnız admin; kod okunur biçimde, tabloda yalnız sha256 özeti var", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const furkan = await createUser(db, "furkan" + EMAIL_DOMAIN);
  await db.query("update public.players set user_id = $1 where login = 'furkan'", [furkan]);
  await rejects(asUser(db, furkan, (tx) => tx.query("select public.admin_create_invite(1::smallint)")), /yalnız admin/);
  await rejects(asAnon(db, (tx) => tx.query("select public.admin_create_invite(1::smallint)")), /permission denied/);

  const code = await createInvite(db, admin, 3);
  assert.match(code, CODE_RE);
  const inv = await rows(db, "select * from public.invites");
  assert.equal(inv.length, 1);
  assert.equal(inv[0].code_hash, sha(code));
  assert.equal(inv[0].player_id, 3);
  assert.equal(inv[0].is_admin, false);
  assert.equal(inv[0].used_at, null);
  const days = (inv[0].expires_at - inv[0].created_at) / 86400000;
  assert.ok(Math.abs(days - 7) < 0.01, `7 gün geçerli (${days})`);
  // düz kod hiçbir sütunda yok
  assert.ok(!JSON.stringify(inv).includes(code) && !JSON.stringify(inv).includes(code.slice(4)));

  // hedef doğrulaması
  await rejects(createInvite(db, admin, 99), /oyuncu yok/);
  await rejects(createInvite(db, admin, null), /oyuncu yok/);
  await rejects(createInvite(db, admin, 2, true), /admin daveti oyuncuya bağlanmaz/);
  const adm = await createInvite(db, admin, null, true);
  assert.match(adm, CODE_RE);
  assert.equal((await one(db, "select is_admin, player_id from public.invites where code_hash = $1", [sha(adm)])).is_admin, true);
});

test("davet: aynı hedefe yeni kod üretilince eski kullanılmamış kod geçersiz olur; başka oyuncunun kodu durur", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const old = await createInvite(db, admin, 3);
  const other = await createInvite(db, admin, 4);
  const fresh = await createInvite(db, admin, 3);
  assert.notEqual(old, fresh);
  assert.deepEqual(await claim(db, sha(old)), { error: "invalid" });
  const r = await claim(db, sha(fresh));
  assert.equal(r.login, "furkan");
  assert.equal(r.player_id, 3);
  assert.equal(r.is_admin, false);
  assert.equal(r.user_id, null);
  assert.equal((await claim(db, sha(other))).login, "ahmet");
});

test("davet: tek kullanım, süresi dolan kod geçersiz, release kodu geri açar; invite_link oyuncuyu bağlar", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const code = await createInvite(db, admin, 5);
  const h = sha(code);
  const first = await claim(db, h);
  assert.equal(first.login, "ridvan");
  assert.deepEqual(await claim(db, h), { error: "invalid" }, "ikinci kullanım");

  // hesap açılamadı → geri aç → yeniden denenir
  await asService(db, (tx) => tx.query("select public.invite_release($1)", [h]));
  assert.equal((await claim(db, h)).login, "ridvan");

  const uid = await createUser(db, "ridvan" + EMAIL_DOMAIN);
  await asService(db, (tx) => tx.query("select public.invite_link($1, $2)", [h, uid]));
  assert.equal((await one(db, "select user_id from public.players where id = 5")).user_id, uid);
  // bağlanan hesap artık oyuncu olarak tahmin girebilir
  await db.query("update public.fixtures set kickoff = now() + interval '1 day' where week = 20");
  await asUser(db, uid, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (5, 20, 0, 2, 0)"));

  // süresi dolmuş kod
  const exp = await createInvite(db, admin, 6);
  await db.query("update public.invites set expires_at = now() - interval '1 minute' where code_hash = $1", [sha(exp)]);
  assert.deepEqual(await claim(db, sha(exp)), { error: "invalid" });
  // biçimi bozuk kod (Edge Function özet yerine null verir)
  assert.deepEqual(await claim(db, null), { error: "invalid" });
});

test("davet: şifre sıfırlama — bağlı oyuncunun ve elle açılmış hesabın kimliği döner; admin daveti admins'e ekler", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const bora = await createUser(db, "bora" + EMAIL_DOMAIN);
  await db.query("update public.players set user_id = $1 where login = 'bora'", [bora]);
  assert.equal((await claim(db, sha(await createInvite(db, admin, 2)))).user_id, bora, "bağlı oyuncu");

  const samet = await createUser(db, "Samet" + EMAIL_DOMAIN);   // elle açılmış, bağlanmamış
  assert.equal((await claim(db, sha(await createInvite(db, admin, 7)))).user_id, samet, "e-postadan bulunur");

  // admin daveti: var olan admin hesabı (şifre sıfırlama)
  const ac = await createInvite(db, admin, null, true);
  const ar = await claim(db, sha(ac));
  assert.deepEqual({ login: ar.login, is_admin: ar.is_admin, player_id: ar.player_id, user_id: ar.user_id },
    { login: "admin", is_admin: true, player_id: null, user_id: admin });

  // yeni kurulumda admin hesabı yok: bootstrap kodu → yeni hesap → admins
  const db2 = await freshDb();
  const boot = (await one(db2, "select private.bootstrap_admin_invite() c")).c;
  assert.match(boot, CODE_RE);
  const br = await claim(db2, sha(boot));
  assert.equal(br.login, "admin");
  assert.equal(br.user_id, null);
  const newAdmin = await createUser(db2, "admin" + EMAIL_DOMAIN);
  await asService(db2, (tx) => tx.query("select public.invite_link($1, $2)", [sha(boot), newAdmin]));
  assert.equal(await asUser(db2, newAdmin, async (tx) => (await one(tx, "select public.is_admin() a")).a), true);
  // oyuncu daveti admin yapmaz
  const pc = await asUser(db2, newAdmin, async (tx) => (await one(tx, "select public.admin_create_invite(1::smallint) c")).c);
  await claim(db2, sha(pc));
  const u1 = await createUser(db2, "batuhan" + EMAIL_DOMAIN);
  await asService(db2, (tx) => tx.query("select public.invite_link($1, $2)", [sha(pc), u1]));
  assert.equal(await asUser(db2, u1, async (tx) => (await one(tx, "select public.is_admin() a")).a), false);
  assert.equal(await asUser(db2, u1, async (tx) => (await one(tx, "select public.my_player_id() p")).p), 1);
  // kullanılmamış davetle bağlama olmaz
  const unused = await asUser(db2, newAdmin, async (tx) => (await one(tx, "select public.admin_create_invite(2::smallint) c")).c);
  await rejects(asService(db2, (tx) => tx.query("select public.invite_link($1, $2)", [sha(unused), u1])), /davet yok/);
});

test("davet: aynı IP'den 10 dakikada 10 başarısız deneme → rate; başka IP etkilenmez; IP düz saklanmaz", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const code = await createInvite(db, admin, 1);
  for (let k = 0; k < 10; k++) assert.deepEqual(await claim(db, sha(`AKD-XXXX-${k}`), "1.2.3.4"), { error: "invalid" });
  assert.deepEqual(await claim(db, sha(code), "1.2.3.4"), { error: "rate" }, "doğru kod bile beklemeli");
  assert.equal((await claim(db, sha(code), "5.6.7.8")).login, "batuhan");
  const att = await rows(db, "select ip_hash from public.invite_attempts");
  assert.equal(att.length, 10);
  assert.ok(att.every((a) => /^[0-9a-f]{64}$/.test(a.ip_hash) && !a.ip_hash.includes("1.2.3.4")));
  // 10 dakika geçince yeniden denenebilir
  await db.query("update public.invite_attempts set at = now() - interval '11 minutes'");
  const c2 = await createInvite(db, admin, 2);
  assert.equal((await claim(db, sha(c2), "1.2.3.4")).login, "bora");
});

test("davet: genel tavan — IP uydurmak freni atlatmaz; IP gelmeyenler tek kovada birbirini kilitlemez", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const code = await createInvite(db, admin, 1);
  // her denemede başka IP: IP başına sınıra hiç takılmaz, ama toplam 100'de herkes bekler
  for (let k = 0; k < 100; k++) assert.deepEqual(await claim(db, sha(`AKD-XXXX-${k}`), `9.9.${k >> 8}.${k & 255}`), { error: "invalid" });
  assert.deepEqual(await claim(db, sha(code), "5.6.7.8"), { error: "rate" }, "yeni IP de bekler");
  await db.query("update public.invite_attempts set at = now() - interval '11 minutes'");
  // IP boş: 10 yanlış denemeden sonra doğru kod yine geçer (yalnız genel tavan)
  for (let k = 0; k < 10; k++) assert.deepEqual(await claim(db, sha(`AKD-YYYY-${k}`), ""), { error: "invalid" });
  assert.equal((await claim(db, sha(code), "")).login, "batuhan");
});

test("davet: release, admin aynı hedefe yeni kod ürettiyse eski kodu açmaz", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const old = await createInvite(db, admin, 4);
  assert.equal((await claim(db, sha(old))).login, "ahmet");
  const fresh = await createInvite(db, admin, 4);       // kullanılmakta olan eski kod silinmez
  await asService(db, (tx) => tx.query("select public.invite_release($1)", [sha(old)]));
  assert.deepEqual(await claim(db, sha(old)), { error: "invalid" }, "eski kod kapalı kalır");
  const open = await one(db, "select count(*)::int n from public.invites where player_id = 4 and used_at is null");
  assert.equal(open.n, 1, "Ahmet için tek geçerli kod");
  assert.equal((await claim(db, sha(fresh))).login, "ahmet");
});

test("davet: invite_* yalnız service_role; private fonksiyonlar tarayıcıya kapalı", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  for (const sql of ["select public.invite_claim('x', 'ip')", "select public.invite_release('x')",
                     "select public.invite_link('x', gen_random_uuid())"]) {
    await rejects(asUser(db, admin, (tx) => tx.query(sql)), /permission denied/);
    await rejects(asAnon(db, (tx) => tx.query(sql)), /permission denied/);
  }
  for (const sql of ["select private.bootstrap_admin_invite()", "select private.new_invite(1::smallint, false)"]) {
    await rejects(asUser(db, admin, (tx) => tx.query(sql)), /permission denied/);
    await rejects(asService(db, (tx) => tx.query(sql)), /permission denied/);
  }
});

test("davet: admin_invite_status — bağlı / davet bekliyor / yok, admin satırı; yalnız admin", { skip: SKIP }, async () => {
  const { db, admin } = await setup();
  const emre = await createUser(db, "emre" + EMAIL_DOMAIN);
  await db.query("update public.players set user_id = $1 where login = 'emre'", [emre]);
  await createInvite(db, admin, 3);
  const used = await createInvite(db, admin, 4);
  await claim(db, sha(used));
  const exp = await createInvite(db, admin, 5);
  await db.query("update public.invites set expires_at = now() - interval '1 second' where code_hash = $1", [sha(exp)]);

  const st = await asUser(db, admin, (tx) => rows(tx, "select * from public.admin_invite_status()"));
  assert.equal(st.length, 8);
  const by = Object.fromEntries(st.map((r) => [r.name, r]));
  assert.deepEqual(st.map((r) => r.player_id), [1, 2, 3, 4, 5, 6, 7, null]);
  assert.equal(by.Emre.linked, true);
  assert.equal(by.Emre.pending, false);
  assert.equal(by.Furkan.pending, true);
  assert.ok(by.Furkan.expires_at instanceof Date);
  assert.equal(by.Ahmet.pending, false, "kullanılmış davet beklemez");
  assert.equal(by["Rıdvan"].pending, false, "süresi dolan davet beklemez");
  assert.equal(by.Batuhan.linked, false);
  assert.deepEqual([by.Admin.linked, by.Admin.pending], [true, false]);
  await rejects(asUser(db, emre, (tx) => tx.query("select * from public.admin_invite_status()")), /yalnız admin/);
});

test("davet: kod üretimi rastgele ve alfabe dışı karakter yok (200 kod)", { skip: SKIP }, async () => {
  const db = await freshDb();
  const codes = (await rows(db, "select private.invite_code() c from generate_series(1, 200)")).map((r) => r.c);
  for (const c of codes) assert.match(c, CODE_RE);
  assert.equal(new Set(codes).size, 200);
  assert.equal((await one(db, "select private.invite_hash('akd-abcd-2345') = private.invite_hash('AKD-ABCD-2345') same")).same, true);
  assert.equal((await one(db, "select private.invite_hash('AKD-ABCD-2345') h")).h, sha("AKD-ABCD-2345"));
});
