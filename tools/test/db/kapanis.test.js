// 13. iş: admin'den tahmin kapanışı ayarı (app_settings close_mode / close_before_min). SQL = js/lock.js (iki kip × altı dakika,
// rastgele fikstür), match_locked şimdiye göre, RLS iki kipte (tahmin, joker görünürlüğü/yazma), ayar yalnız admin ve doğrulamalı,
// ayar değişikliği geriye dönük kilit açmaz, update-13.sql eski kuruluma iki kez uygulanır ve davranış aynı kalır.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKIP, ROOT, SUPA, PGlite, MOCK_SQL, freshDb, setupUsers, asUser, asAnon, rejects, one, rows } from "./helpers.js";
import { emptyModel } from "../../../js/legacy.js";
import { baseFixtures } from "../../../js/store.js";
import { weekCloseAt, matchCloseAt, isLocked, closeRule, CLOSE_BEFORE_OPTIONS } from "../../../js/lock.js";
import { settingsFrom } from "../../../js/store-supabase.js";
import { seededRandom } from "../../../js/util.js";
import { partStart, partEnd, buildTur13Update, TUR13_PARTS } from "../../build-setup.mjs";

const H = 3600e3;
const setRule = (db, mode, min) => db.query(
  `insert into public.app_settings (key, value) values ('close_mode', $1::jsonb), ('close_before_min', $2::jsonb)
   on conflict (key) do update set value = excluded.value`, [JSON.stringify(mode), JSON.stringify(min)]);
const iso = (ms) => new Date(ms).toISOString();
const ms = (d) => (d ? d.getTime() : null);

test("SQL week_close_at / match_close_at js/lock.js ile birebir: iki kip × 0/15/30/60/120/180 dk (rastgele: kesin, tentatif, ertelenen, saatsiz, son saat, damga)", { skip: SKIP }, async () => {
  const db = await freshDb();
  const rng = seededRandom(131313);
  const model = emptyModel();
  model.fixtures = baseFixtures();
  const base = Date.parse("2027-01-10T00:00:00Z");
  const sets = [];
  for (let w = 1; w <= 34; w++) {
    const kind = w % 7;   // 0 saatsiz · 1 kesin · 2 tentatif · 3 karışık · 4 ertelenenli · 5 son saatli karışık · 6 tek tük damgalı
    for (let i = 0; i < 9; i++) {
      const f = model.fixtures[w][i];
      const t = base + Math.floor(rng() * 4 * 24 * 60) * 60000 + (rng() < 0.2 ? 21 * H : 0);
      f.kickoff = kind === 0 || (kind === 3 && rng() < 0.25) ? null : iso(t);
      f.tentative = kind === 2 || ((kind === 3 || kind === 5) && rng() < 0.5);
      f.status = kind === 4 && rng() < 0.35 ? ["PST", "CANC", "Match Postponed", "Match Cancelled"][Math.floor(rng() * 4)] : (rng() < 0.1 ? "ABD" : null);
      if (kind === 6 && rng() < 0.3) f.lockedAt = iso(base - Math.floor(rng() * 2 * 24 * 60) * 60000);
      sets.push(db.query("update public.fixtures set kickoff = $3, kickoff_tentative = $4, status = $5, locked_at = $6 where week = $1 and idx = $2",
        [w, i, f.kickoff, f.tentative, f.status, f.lockedAt ?? null]));
    }
    if (w % 12 === 7) {   // bütün maçlar damgalı hafta
      for (let i = 0; i < 9; i++) {
        model.fixtures[w][i].lockedAt = iso(base - Math.floor(rng() * 3 * 24 * 60) * 60000);
        sets.push(db.query("update public.fixtures set locked_at = $3 where week = $1 and idx = $2", [w, i, model.fixtures[w][i].lockedAt]));
      }
    }
    if (kind === 5 || (kind === 0 && w % 2 === 0)) {
      model.deadlines[w] = iso(base + Math.floor(rng() * 3 * 24 * 60) * 60000);
      sets.push(db.query("update public.weeks set deadline = $2 where week = $1", [w, model.deadlines[w]]));
    }
  }
  await Promise.all(sets);
  let compared = 0, nulls = 0, differs = 0;
  for (const mode of ["hafta", "mac"]) {
    for (const min of CLOSE_BEFORE_OPTIONS) {
      await setRule(db, mode, min);
      model.settings = { closeMode: mode, closeBeforeMin: min };
      const wk = await rows(db, "select week, public.week_close_at(week) c from public.weeks order by week");
      for (const { week, c } of wk) assert.equal(ms(c), weekCloseAt(model, week), `${mode}/${min}: ${week}. hafta`);
      const mt = await rows(db, "select week, idx, public.match_close_at(week, idx) c from public.fixtures order by week, idx");
      for (const { week, idx, c } of mt) {
        const js = matchCloseAt(model, week, idx);
        assert.equal(ms(c), js, `${mode}/${min}: ${week}/${idx}`);
        compared++;
        if (js === null) nulls++;
        if (mode === "mac" && js !== weekCloseAt(model, week)) differs++;
      }
    }
  }
  assert.equal(compared, 12 * 306);
  assert.ok(nulls > 50 && differs > 1000, `saatsiz ${nulls}, maç kipinde haftadan farklı ${differs}`);
});

test("match_locked (şimdiye göre) js/lock.js isLocked ile aynı: iki kip × altı dakika; sonuç ve damga her kipte kilitler", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const now0 = Date.now();
  const model = emptyModel();
  model.fixtures = baseFixtures();
  // 17. hafta: maçlar şimdiden −50 dk … +4 sa arası (sınırlardan en az 7 dk uzak); 5. maçın sonucu var, 7.'si damgalı
  const offs = [-50, 23, 52, 97, 127, 157, 203, 233, 247];
  for (let i = 0; i < 9; i++) {
    model.fixtures[17][i].kickoff = iso(now0 + offs[i] * 60000);
    await db.query("update public.fixtures set kickoff = $2 where week = 17 and idx = $1", [i, model.fixtures[17][i].kickoff]);
  }
  model.results[17] = { 5: { home: 1, away: 1 } };
  await db.query("insert into public.results (week, idx, home, away) values (17, 5, 1, 1)");
  model.fixtures[17][7].lockedAt = iso(now0 - H);
  await db.query("update public.fixtures set locked_at = $1 where week = 17 and idx = 7", [model.fixtures[17][7].lockedAt]);
  let open = 0;
  for (const mode of ["hafta", "mac"]) {
    for (const min of CLOSE_BEFORE_OPTIONS) {
      await setRule(db, mode, min);
      model.settings = { closeMode: mode, closeBeforeMin: min };
      const got = await asUser(db, ids.Bora, (tx) => rows(tx, "select idx, public.match_locked(17::smallint, idx) l from public.fixtures where week = 17 order by idx"));
      const now = Date.now();
      for (const { idx, l } of got) {
        assert.equal(l, isLocked(model, 17, idx, now), `${mode}/${min}: ${idx}. maç`);
        if (!l) open++;
      }
      assert.equal(got[5].l, true, "sonuç");
      assert.equal(got[7].l, true, "damga");
    }
  }
  assert.ok(open > 20, `açık maç sayısı ${open}`);
});

test("RLS mac kipinde: kilitlenen maçın tahmini açılır, açık maçınki gizli; kilitli maça tahmin/joker yazılmaz; hafta kipinde hepsi birden", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  // önce ayar (varsayılan 60 dk'da ilk maça 20 dk kala hafta zaten kapalı olurdu ve değişiklik onu damgalardı)
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_before_min', '15')"));
  await db.query("update public.fixtures set kickoff = now() + interval '3 days' where week = 17");
  await db.query("update public.fixtures set kickoff = now() + interval '20 minutes' where week = 17 and idx = 0");
  await db.query("update public.fixtures set kickoff = now() + interval '3 hours' where week = 17 and idx = 1");
  // hafta kipi, 15 dk: ilk maça 20 dk → hafta açık; Batuhan iki tahmin + joker girer
  await asUser(db, ids.Batuhan, (tx) => tx.query(`insert into public.predictions (player_id, week, idx, home, away) values (1, 17, 0, 2, 0), (1, 17, 1, 1, 1)`));
  await asUser(db, ids.Batuhan, (tx) => tx.query("insert into public.jokers (player_id, week, idx) values (1, 17, 1)"));
  const seen = async () => (await asUser(db, ids.Bora, (tx) => rows(tx, "select idx from public.predictions where player_id = 1 and week = 17 order by idx"))).map((r) => r.idx);
  const seenJ = async () => (await asUser(db, ids.Bora, (tx) => rows(tx, "select idx from public.jokers where player_id = 1 and week = 17"))).length;
  assert.deepEqual(await seen(), []);

  // maç kipi, 30 dk: 0. maç (20 dk sonra) kilitli, 1. maç (3 sa sonra) açık
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"mac\"')"));
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_before_min', '30')"));
  assert.deepEqual(await seen(), [0], "yalnız kilitlenen maçın tahmini görünür");
  assert.equal(await seenJ(), 0, "joker açık maçta: gizli");
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 0, 1, 0)")), /row-level security/);
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 1, 1, 0)"));
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("insert into public.jokers (player_id, week, idx) values (2, 17, 0)")), /row-level security|kilitli/);
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.jokers (player_id, week, idx) values (2, 17, 2)"));
  const wc = await one(db, "select public.week_closed(17::smallint) c, public.week_close_at(17::smallint) a");
  assert.equal(wc.c, false, "maç kipinde hafta bütün maçlar kilitlenince kapanır");
  assert.ok(wc.a.getTime() <= Date.now(), "haftanın kapanışı = ilk kapanış (geçti)");

  // 1. maç da kilitlenince joker de görünür
  await db.query("update public.fixtures set kickoff = now() + interval '10 minutes' where week = 17 and idx = 1");
  assert.deepEqual(await seen(), [0, 1]);
  assert.equal(await seenJ(), 1);
  await rejects(asUser(db, ids.Batuhan, (tx) => tx.query("update public.jokers set idx = 3 where player_id = 1 and week = 17")).then(async (r) => {
    if (r.affectedRows === 0) throw new Error("row-level security: değişmedi");
  }), /row-level security|kilitli/);

  // hafta kipine dönüş: ilk maç geçmişte → bütün hafta kapalı
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"hafta\"')"));
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 6, 1, 0)")), /row-level security/);
  assert.equal((await one(db, "select public.week_closed(17::smallint) c")).c, true);
});

test("ayar yalnız admin ve doğrulamalı: close_mode hafta|mac, close_before_min 0/15/30/60/120/180; tablo kısıtı; kurulum varsayılanı", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const st = await rows(db, "select key, value from public.app_settings where key in ('close_mode', 'close_before_min') order by key");
  assert.deepEqual(st.map((r) => [r.key, r.value]), [["close_before_min", 60], ["close_mode", "hafta"]]);
  assert.deepEqual(await one(db, "select public.close_mode() m, extract(epoch from public.close_before())::int s"), { m: "hafta", s: 3600 });
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"mac\"')")), /yalnız admin/);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("update public.app_settings set value = '\"mac\"' where key = 'close_mode'")), /permission denied/);
  await rejects(asAnon(db, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"mac\"')")), /permission denied/);
  for (const bad of ["'\"maç\"'", "'\"MAC\"'", "'1'", "'null'", "null"]) {
    await rejects(asUser(db, ids.admin, (tx) => tx.query(`select public.admin_set_setting('close_mode', ${bad})`)), /close_mode/);
  }
  for (const bad of ["'45'", "'\"60\"'", "'-15'", "'240'", "'60.5'", "null"]) {
    await rejects(asUser(db, ids.admin, (tx) => tx.query(`select public.admin_set_setting('close_before_min', ${bad})`)), /close_before_min/);
  }
  // ondalık yazım (30.0, 3e1) jsonb eşitliğiyle kabul edilir: SQL de JS/TS gibi 30 dk okur (eskiden metin karşılaştırması 60'a düşüyordu)
  for (const v of ["30.0", "3e1"]) {
    await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_before_min', $1::jsonb)", [v]));
    const r = await one(db, "select value, extract(epoch from public.close_before())::int s from public.app_settings where key = 'close_before_min'");
    assert.equal(r.s, 1800, v);
    assert.equal(closeRule({ settings: settingsFrom([{ key: "close_before_min", value: r.value }]) }).beforeMin, 30, v);
  }
  for (const v of CLOSE_BEFORE_OPTIONS) await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_before_min', $1::jsonb)", [String(v)]));
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"mac\"')"));
  assert.deepEqual(await asUser(db, ids.Bora, (tx) => one(tx, "select public.close_mode() m, extract(epoch from public.close_before())::int s")), { m: "mac", s: 10800 });
  await rejects(db.query("update public.app_settings set value = '\"x\"' where key = 'close_mode'"), /app_settings_close_mode/);
  await rejects(db.query("update public.app_settings set value = '7' where key = 'close_before_min'"), /app_settings_close_before_min/);
  // ayar satırı yoksa varsayılan (hafta, 60)
  await db.query("delete from public.app_settings where key in ('close_mode', 'close_before_min')");
  assert.deepEqual(await one(db, "select public.close_mode() m, extract(epoch from public.close_before())::int s"), { m: "hafta", s: 3600 });
});

test("ayar değişikliği geriye dönük kilit açmaz: kapanmış hafta maç kipine ve 0 dk'ya geçince de kapalı (damga); açık hafta etkilenmez", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() + interval '2 days' where week in (17, 18)");
  await db.query("update public.fixtures set kickoff = now() + interval '30 minutes' where week = 17 and idx = 0");
  await asUser(db, ids.Batuhan, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (1, 18, 4, 0, 0)"));
  const locked = (w, i) => asUser(db, ids.Bora, (tx) => one(tx, "select public.match_locked($1::smallint, $2::smallint) l", [w, i])).then((x) => x.l);
  assert.equal(await locked(17, 8), true, "hafta kipi: ilk maçtan 1 saat önce geçti, hepsi kapalı");
  assert.equal((await one(db, "select count(*)::int n from public.fixtures where week = 17 and locked_at is not null")).n, 0, "henüz damga yok (cron basmadı)");
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"mac\"')"));
  assert.equal((await one(db, "select count(*)::int n from public.fixtures where week = 17 and locked_at is not null")).n, 9, "değişiklikten önce damgalandı");
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_before_min', '0')"));
  for (const i of [0, 4, 8]) assert.equal(await locked(17, i), true, `17/${i} kapalı kalır`);
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 8, 1, 0)")), /row-level security/);
  assert.equal(await locked(18, 4), false, "açık hafta damgalanmadı");
  assert.equal((await asUser(db, ids.Bora, (tx) => rows(tx, "select * from public.predictions where player_id = 1 and week = 18"))).length, 0);
  // geri dönüş de açmaz
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"hafta\"')"));
  assert.equal(await locked(17, 8), true);
});

// ---------- update-13.sql ----------

/** 13. işten önceki son KURULUM.sql (git geçmişinde public.close_mode içermeyen en yeni sürüm); git yoksa null. */
function previousKurulum() {
  try {
    const hashes = execFileSync("git", ["log", "--format=%H", "--", "supabase/KURULUM.sql"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n");
    for (const h of hashes.filter(Boolean)) {
      const sql = execFileSync("git", ["show", `${h}:supabase/KURULUM.sql`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
      if (!sql.includes("public.close_mode")) return sql;
    }
  } catch { /* git yok */ }
  return null;
}
const withoutCron = (sql) => {
  const a = sql.indexOf(partStart("40_cron.sql")), b = sql.indexOf(partEnd("40_cron.sql"));
  return a < 0 ? sql : sql.slice(0, a) + sql.slice(b + partEnd("40_cron.sql").length);
};
const OLD = SKIP ? null : previousKurulum();

test("build-setup tur13: KİLİT + 80_season AYARLAR bölümleri, tek işlem; diskteki update-13.sql güncel", () => {
  const up = buildTur13Update();
  let last = -1;
  for (const p of TUR13_PARTS) {
    const i = up.indexOf(partStart(p));
    assert.ok(i > last, `${p} sırası`);
    last = i;
  }
  for (const s of ["create or replace function public.close_mode", "create or replace function public.match_close_at",
    "create or replace function public.week_close_at", "create or replace function public.admin_set_setting",
    "app_settings_close_mode", "('close_mode', '\"hafta\"'::jsonb)"]) assert.ok(up.includes(s), s);
  assert.ok(!up.includes("create table public."), "tablo kurulmaz");
  assert.ok(!up.includes("create policy"), "politika değişmez (aynı fonksiyon adları)");
  assert.match(up, /^begin;$/m);
  assert.match(up.trimEnd(), /commit;$/);
  assert.equal(readFileSync(join(SUPA, "update-13.sql"), "utf8"), up, "node tools/build-setup.mjs tur13 ile yeniden üret");
});

test("update-13.sql 13. işten önceki kuruluma iki kez uygulanır: veri, kilit ve kapanışlar aynı; sonra ayar çalışır", { skip: SKIP || (OLD ? false : "git geçmişi yok") }, async () => {
  const db = new PGlite();
  await db.exec(MOCK_SQL);
  await db.exec(withoutCron(OLD));
  const ids = await setupUsers(db);
  await db.query("update public.fixtures set kickoff = now() + interval '2 days' + (idx * interval '3 hours') where week in (16, 17)");
  await db.query("update public.fixtures set kickoff = now() + interval '40 minutes' where week = 16 and idx = 0");   // 16 kapandı
  await db.query("update public.fixtures set kickoff = '2027-01-17T12:00:00Z', kickoff_tentative = true where week = 20");
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 0, 1, 0)"));
  const snap = async () => ({
    close: await rows(db, "select week, public.week_close_at(week) c, public.week_closed(week) d from public.weeks order by week"),
    locked: await asUser(db, ids.Bora, (tx) => rows(tx, "select week, idx, public.match_locked(week, idx) l from public.fixtures where week in (16, 17, 20) order by week, idx")),
    preds: (await one(db, "select count(*)::int n from public.predictions")).n,
    settings: (await rows(db, "select key from public.app_settings where key not in ('close_mode', 'close_before_min') order by key")).map((r) => r.key),
  });
  const before = await snap();
  const up = readFileSync(join(SUPA, "update-13.sql"), "utf8");
  await db.exec(up);
  await db.exec(up);
  const after = await snap();
  assert.deepEqual(after, before, "varsayılan ayarla davranış aynı");
  assert.deepEqual((await rows(db, "select key, value from public.app_settings where key like 'close%' order by key")).map((r) => [r.key, r.value]),
    [["close_before_min", 60], ["close_mode", "hafta"]]);
  // ayar çalışır: maç kipine geçince 16. hafta (kapanmış) kapalı kalır, 17. haftanın tahmini yazılabilir
  await asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting('close_mode', '\"mac\"')"));
  const l16 = await asUser(db, ids.Bora, (tx) => one(tx, "select public.match_locked(16::smallint, 8::smallint) l"));
  assert.equal(l16.l, true);
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 1, 1, 0)"));
  assert.equal((await one(db, "select extract(epoch from public.match_close_at(17::smallint, 1::smallint) - public.match_close_at(17::smallint, 0::smallint))::int s")).s, 3 * 3600,
    "maç kipinde 17. haftanın maçları ayrı ayrı (3 saat arayla) kapanır");
});

test("close_rule: iki ayar tek çağrıda, tek damgayla (mac/15 → hafta/0: ara kural hafta/15 haftayı kilitlemez); doğrulama", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const set = (k, v) => asUser(db, ids.admin, (tx) => tx.query("select public.admin_set_setting($1, $2::jsonb)", [k, JSON.stringify(v)]));
  await set("close_rule", { close_mode: "mac", close_before_min: 15 });
  assert.deepEqual(await one(db, "select public.close_mode() m, extract(epoch from public.close_before())::int s"), { m: "mac", s: 900 });
  assert.equal((await one(db, "select count(*)::int n from public.app_settings where key = 'close_rule'")).n, 0, "kendisi saklanmaz");
  await db.query("update public.fixtures set kickoff = now() + interval '2 days' where week = 17");
  await db.query("update public.fixtures set kickoff = now() + interval '10 minutes' where week = 17 and idx = 0");
  const locked = (i) => asUser(db, ids.Bora, (tx) => one(tx, "select public.match_locked(17::smallint, $1::smallint) l", [i])).then((x) => x.l);
  assert.equal(await locked(0), true, "mac/15: ilk maça 10 dk → kilitli");
  assert.equal(await locked(1), false);
  await set("close_rule", { close_mode: "hafta", close_before_min: 0 });
  assert.equal(await locked(0), true, "kilitli maç kilitli kalır (damga)");
  assert.equal(await locked(1), false, "hafta/0: hafta ilk maç başlayınca kapanır; ara kural (hafta/15) uygulanmadı");
  assert.equal((await one(db, "select count(*)::int n from public.fixtures where week = 17 and locked_at is not null")).n, 1);
  await asUser(db, ids.Bora, (tx) => tx.query("insert into public.predictions (player_id, week, idx, home, away) values (2, 17, 1, 1, 0)"));
  // tek anahtar da olur
  await set("close_rule", { close_before_min: 120 });
  assert.deepEqual(await one(db, "select public.close_mode() m, extract(epoch from public.close_before())::int s"), { m: "hafta", s: 7200 });
  for (const bad of [{}, { close_mode: "x" }, { close_before_min: 45 }, { close_mode: "mac", baska: 1 }, [1], "mac"]) {
    await rejects(set("close_rule", bad), /close_rule|close_mode|close_before_min/);
  }
  await rejects(asUser(db, ids.Bora, (tx) => tx.query("select public.admin_set_setting('close_rule', '{\"close_mode\":\"mac\"}')")), /yalnız admin/);
});
