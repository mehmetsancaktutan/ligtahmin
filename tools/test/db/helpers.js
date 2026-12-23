// PGlite ile Supabase veritabanı testleri için ortak yardımcılar.
// PGlite ağdan indirilmez; ana oturumun hazırladığı yoldan yüklenir. Yoksa testler "atlandı" der, düşmez.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

export const PGLITE_DIR = process.env.AKD_PGLITE_DIR ||
  "/private/tmp/claude-501/s/273580916019/scratchpad/pglite/node_modules/@electric-sql/pglite";
const PGLITE_ENTRY = join(PGLITE_DIR, "dist", "index.js");

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "..", "..", "..");
export const SUPA = join(ROOT, "supabase");
export const FIXTURE_DIR = join(ROOT, "tools", "test", "fixtures", "tsdb");

export const PGlite = existsSync(PGLITE_ENTRY) ? (await import(pathToFileURL(PGLITE_ENTRY).href)).PGlite : null;
/** node:test seçeneği: PGlite yoksa atla. */
export const SKIP = PGlite ? false : `PGlite bulunamadı (${PGLITE_DIR}) — veritabanı testleri atlandı`;

export const MOCK_SQL = readFileSync(join(HERE, "supabase-mock.sql"), "utf8");
/** 40_cron.sql hariç (pg_cron/pg_net PGlite'ta yok). */
export const DB_PARTS = ["00_schema.sql", "10_seed.sql", "20_sync.sql", "30_push.sql", "50_admin.sql", "60_invite.sql",
  "70_game.sql", "70_reactions.sql", "80_season.sql", "85_goals.sql", "85_goals_seed.sql", "90_admin.sql"];
/** Testlerde joker/derbi kuralları varsayılan olarak bu haftadan (KURULUM varsayılanıyla aynı). */
export const TEST_RULES_FROM_WEEK = 16;
export const readPart = (name, rules = TEST_RULES_FROM_WEEK) =>
  readFileSync(join(SUPA, name), "utf8").split("{{RULES_FROM_WEEK}}").join(String(rules));

/** Taklit + şema dosyalarıyla kurulmuş yeni veritabanı. */
export async function freshDb(parts = DB_PARTS, { rulesFromWeek = TEST_RULES_FROM_WEEK } = {}) {
  const db = new PGlite();
  await db.exec(MOCK_SQL);
  for (const p of parts) {
    try {
      await db.exec(readPart(p, rulesFromWeek));
    } catch (e) {
      throw new Error(`${p}: ${e.message}`);
    }
  }
  return db;
}

export const EMAIL_DOMAIN = "@akd.example.com";
export const LOGINS = { Batuhan: "batuhan", Bora: "bora", Furkan: "furkan", Ahmet: "ahmet", "Rıdvan": "ridvan", Emre: "emre", Samet: "samet" };

/** auth.users'a hesap ekler, kimliğini döner. */
export async function createUser(db, email) {
  const { rows } = await db.query("insert into auth.users (email) values ($1) returning id", [email]);
  return rows[0].id;
}

/** 7 oyuncu + admin hesabı açar, link_users() çalıştırır. Dönüş: {Batuhan: uid, ..., admin: uid, link}. */
export async function setupUsers(db) {
  const ids = {};
  for (const [name, login] of Object.entries(LOGINS)) ids[name] = await createUser(db, login + EMAIL_DOMAIN);
  ids.admin = await createUser(db, "admin" + EMAIL_DOMAIN);
  const { rows } = await db.query("select public.link_users() as r");
  ids.link = rows[0].r;
  return ids;
}

/** fn(tx)'i verilen rol ve kullanıcıyla tek işlemde çalıştırır (PostgREST gibi: set local role + jwt claim). */
export async function as(db, role, uid, fn) {
  return db.transaction(async (tx) => {
    await tx.query(`set local role ${role}`);
    if (uid) await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    return fn(tx);
  });
}
export const asUser = (db, uid, fn) => as(db, "authenticated", uid, fn);
export const asAnon = (db, fn) => as(db, "anon", null, fn);
export const asService = (db, fn) => as(db, "service_role", null, fn);

/** Sorgu hata vermeli (mesaj kalıbıyla). */
export async function rejects(promise, pattern) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `hata bekleniyordu: ${pattern}`);
  if (pattern) assert.match(err.message, pattern);
  return err;
}

export const one = async (q, sql, params) => (await q.query(sql, params)).rows[0];
export const rows = async (q, sql, params) => (await q.query(sql, params)).rows;

/** Gerçek TheSportsDB yanıtı (tools/test/fixtures/tsdb/r<n>.json); yoksa null. */
export function tsdbRound(n) {
  const f = join(FIXTURE_DIR, `r${n}.json`);
  if (!existsSync(f)) return null;
  try { return readFileSync(f, "utf8"); } catch { return null; }
}
