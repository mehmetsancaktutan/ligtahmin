// tools/build-setup.mjs ve supabase/KURULUM.sql: tek dosya, adres doldurulmuş, 40_cron hariç PGlite'ta baştan sona çalışır.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { SKIP, SUPA, PGlite, MOCK_SQL, setupUsers, asUser, one, rows } from "./helpers.js";
import {
  buildSetup, buildGameUpdate, buildSeasonUpdate, buildTur7Update, normalizeProjectUrl, normalizeRulesFromWeek, rulesFromHeader,
  partStart, partEnd, PARTS, TUR7_PARTS, EXAMPLE_URL,
} from "../../build-setup.mjs";

const KURULUM = join(SUPA, "KURULUM.sql");

/** 40_cron bölümünü (pg_cron/pg_net) çıkarır. */
function withoutCron(sql) {
  const a = sql.indexOf(partStart("40_cron.sql"));
  const b = sql.indexOf(partEnd("40_cron.sql"));
  assert.ok(a > 0 && b > a, "40_cron bölüm işaretleri yok");
  return sql.slice(0, a) + sql.slice(b + partEnd("40_cron.sql").length);
}

test("build-setup: adres doldurulur, bütün parçalar sırayla ve tek işlemde", () => {
  const sql = buildSetup("https://abcd1234.supabase.co/");
  assert.ok(!sql.includes("{{PROJECT_URL}}"));
  assert.ok(sql.includes("'https://abcd1234.supabase.co/functions/v1/bildirim'"));
  assert.ok(sql.includes("eventsround.php?id=4339&r="));
  let last = -1;
  for (const p of PARTS) {
    const i = sql.indexOf(partStart(p));
    assert.ok(i > last, `${p} sırası`);
    assert.ok(sql.indexOf(partEnd(p)) > i);
    last = i;
  }
  assert.match(sql, /^begin;$/m);
  assert.match(sql.trimEnd(), /commit;$/);
  // kaynak dosyalarda yer tutucu kalır
  assert.ok(readFileSync(join(SUPA, "40_cron.sql"), "utf8").includes("{{PROJECT_URL}}"));
});

test("build-setup: kural haftası argümanı (varsayılan 16, 1-99) KURULUM ve oyun güncellemesine yazılır", () => {
  const sql = buildSetup(EXAMPLE_URL, undefined, "18");
  assert.match(sql, /^-- Joker\/derbi kurallarının başladığı hafta: 18$/m);
  assert.ok(sql.includes("('rules_from_week', '18'::jsonb)"));
  assert.ok(!sql.includes("{{RULES_FROM_WEEK}}"));
  assert.equal(rulesFromHeader(sql), 18);
  assert.ok(buildSetup().includes("('rules_from_week', '16'::jsonb)"));
  for (const bad of [0, 100, "1e1", "16; drop", -3, 2.5, null, "abc"]) {
    assert.throws(() => normalizeRulesFromWeek(bad), /Geçersiz kural haftası/, String(bad));
  }
  const up = buildGameUpdate(20);
  assert.ok(up.includes("('rules_from_week', '20'::jsonb)"));
  assert.ok(up.indexOf(partStart("70_game.sql")) < up.indexOf(partStart("70_reactions.sql")));
  assert.match(up, /^begin;$/m);
  assert.ok(!up.includes(partStart("00_schema.sql")));
});

test("build-setup: geçersiz adres reddedilir (SQL dizgesine girer)", () => {
  for (const bad of ["", "http://x.supabase.co", "https://x.supabase.co/'; drop table x; --", "https://a b.co", "javascript:1", null]) {
    assert.throws(() => normalizeProjectUrl(bad), /Geçersiz proje adresi/, String(bad));
  }
  assert.equal(normalizeProjectUrl(" https://abc.supabase.co// "), "https://abc.supabase.co");
});

test("KURULUM.sql kaynak dosyalarla güncel", () => {
  assert.ok(existsSync(KURULUM), "node tools/build-setup.mjs <adres> ile üretin");
  const onDisk = readFileSync(KURULUM, "utf8");
  const url = onDisk.match(/^-- Proje adresi: (\S+)$/m)?.[1] ?? EXAMPLE_URL;
  const rules = rulesFromHeader(onDisk);
  assert.equal(onDisk, buildSetup(url, undefined, rules), `KURULUM.sql eski: node tools/build-setup.mjs ${url} ${rules}`);
});

test("KURULUM.sql (40_cron hariç) boş Supabase taklidinde baştan sona çalışır ve uygulama çalışır durumda", { skip: SKIP }, async () => {
  const db = new PGlite();
  await db.exec(MOCK_SQL);
  await db.exec(withoutCron(readFileSync(KURULUM, "utf8")));
  assert.equal((await one(db, "select count(*)::int n from public.fixtures")).n, 306);
  assert.equal((await one(db, "select count(*)::int n from public.teams where tsdb_id is not null")).n, 18);
  assert.match((await one(db, "select value from public.app_secrets where name = 'cron_token'")).value, /^[0-9a-f]{48}$/);
  const fns = (await rows(db, `select n.nspname || '.' || p.proname f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')`)).map((r) => r.f);
  for (const f of ["public.is_admin", "public.my_player_id", "public.match_locked", "public.vapid_public_key", "public.import_legacy",
                   "public.admin_accept_api", "public.admin_conflicts", "public.admin_sync_status", "public.link_users",
                   "private.apply_round_json", "private.pick_round", "private.process_fetch",
                   "public.admin_create_invite", "public.admin_invite_status", "public.invite_claim", "public.invite_link",
                   "public.invite_release", "private.bootstrap_admin_invite",
                   "public.admin_result_log", "public.admin_result_warnings", "public.season_lock_at", "public.relegation_count",
                   "public.current_season", "private.freeze_half", "private.log_result",
                   "public.week_close_at", "public.week_closed", "private.stamp_locks", "public.admin_push_status",
                   "private.mark_program", "private.pick_job", "private.pick_timeline", "private.apply_timeline_json",
                   "public.close_mode", "public.close_before", "public.match_close_at", "private.week_close_hafta",
                   "private.match_close_mac",
                   "public.match_writable", "public.admin_reopen", "public.admin_reclose", "public.admin_set_prediction", "public.admin_set_joker",
                   "public.admin_set_fixture", "public.admin_auto_fixture", "public.admin_set_team", "public.admin_unlink", "public.admin_recent_log"]) {
    assert.ok(fns.includes(f), f);
  }
  // kurulumdan sonraki adım (davet yolu): ilk admin kodu SQL Editor'den
  assert.match((await one(db, "select private.bootstrap_admin_invite() c")).c, /^AKD-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  // yedek yol: hesaplar + link_users, sonra bir oyuncu tahmin girer
  const ids = await setupUsers(db);
  assert.deepEqual(ids.link.missing, []);
  await db.query("update public.fixtures set kickoff = now() + interval '1 day' where week = 20");
  await asUser(db, ids.Samet, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (7, 20, 0, 1, 1)"));
  assert.equal((await asUser(db, ids.Samet, (tx) => rows(tx, "select * from public.predictions"))).length, 1);
});

test("KURULUM.sql hata olursa yarım kurulum bırakmaz (tek işlem)", { skip: SKIP }, async () => {
  const db = new PGlite();
  await db.exec(MOCK_SQL);
  const broken = withoutCron(readFileSync(KURULUM, "utf8")).replace(partEnd("50_admin.sql"), "select 1/0;\n" + partEnd("50_admin.sql"));
  await assert.rejects(db.exec(broken), /division by zero/);
  await db.exec("rollback").catch(() => {});
  assert.equal((await one(db, "select to_regclass('public.fixtures') r")).r, null);
});

test("build-setup sezon: 40_cron (adresli, devre dondurma çağrısıyla) + 80_season, tek işlem; adres zorunlu", () => {
  const up = buildSeasonUpdate("https://abcd1234.supabase.co");
  assert.ok(up.indexOf(partStart("40_cron.sql")) < up.indexOf(partStart("80_season.sql")));
  assert.ok(up.includes("'https://abcd1234.supabase.co/functions/v1/bildirim'"));
  assert.ok(up.includes("perform private.freeze_half();"));
  assert.ok(!up.includes(partStart("00_schema.sql")));
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(up));
  assert.match(up, /^begin;$/m);
  assert.match(up.trimEnd(), /commit;$/);
  assert.throws(() => buildSeasonUpdate("http://x"), /Geçersiz proje adresi/);
  assert.equal(PARTS.at(-1), "90_admin.sql");
});

test("build-setup tur7: 00_schema'nın yalnız KİLİT bölümü + 20_sync + 30_push + 40_cron + 80_season + 85_goals + seed; adres zorunlu", () => {
  const up = buildTur7Update("https://abcd1234.supabase.co");
  let last = -1;
  for (const p of TUR7_PARTS) {
    const i = up.indexOf(partStart(p));
    assert.ok(i > last, `${p} sırası`);
    last = i;
  }
  assert.ok(up.includes("create or replace function public.week_close_at"));
  assert.ok(!up.includes("create table public.fixtures"), "tablolar yeniden kurulmaz");
  assert.ok(up.includes("'https://abcd1234.supabase.co/functions/v1/bildirim'"));
  assert.ok(up.includes("'*/5 * * * *', $cron$select private.call_bildirim()$cron$"));
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(up));
  assert.match(up, /^begin;$/m);
  assert.match(up.trimEnd(), /commit;$/);
  assert.throws(() => buildTur7Update("http://x"), /Geçersiz proje adresi/);
});

test("tur7 güncellemesi (40_cron hariç) kurulu projeye iki kez uygulanır; veri ve kilit durur", { skip: SKIP }, async () => {
  const db = new PGlite();
  await db.exec(MOCK_SQL);
  await db.exec(withoutCron(readFileSync(KURULUM, "utf8")));
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() + interval '2 days' where week = 16");
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 16, 0, 1, 0)"));
  const goals = (await one(db, "select count(*)::int n from public.goals")).n;
  const up = withoutCron(buildTur7Update(EXAMPLE_URL));
  await db.exec(up);
  await db.exec(up);
  assert.equal((await one(db, "select count(*)::int n from public.predictions")).n, 1);
  assert.equal((await one(db, "select count(*)::int n from public.goals")).n, goals, "seed ikinci kez yazılmaz");
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes' where week = 16 and idx = 3");
  const l = await asUser(db, ids.Bora, (tx) => one(tx, "select public.match_locked(16::smallint, 0::smallint) l"));
  assert.equal(l.l, true, "haftalık kilit güncellemeden sonra da");
});
