// 14. iş (Mehmet, 23 Ara: "admine bayağı yetki ver, rahat kullansın, kilidi falan da açamadı"): kilidi aç (yalnız yazma), geç son saat,
// başkasının tahmini/jokeri, elle maç saati, takım, işlem kaydı — lock.js, store.js, demo ve Supabase deposu, arayüz metinleri.
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyModel } from "../../js/legacy.js";
import {
  baseFixtures, cloneFull, applyReopen, applyReclose, applyPredictions, applyJoker, applyAdminPrediction, applyAdminJoker,
  applyFixture, applyAutoFixture, applyDeadline, isByAdmin,
} from "../../js/store.js";
import {
  isLocked, isWritable, isWeekClosed, reopenInfo, reopenUntil, stampLocks, weekCloseInfo, canSeePrediction, jokerFrozen, matchStarted,
} from "../../js/lock.js";
import { createDemoStore, createBackupStore, DEMO_KEY } from "../../js/store-demo.js";
import { createSupabaseStore, buildModel } from "../../js/store-supabase.js";
import { weekMatrix, matchPicks } from "../../js/stats.js";
import { cellLabel } from "../../js/ui/history.js";
import { toSuffix, untilText, sinceText, reopenText, closeText } from "../../js/ui/lig.js";
import { weekControl, reopenEnd, reopenPreview, reopenPreviewText, fixChanges, fixInfoText, freezesHalf, adminLogText } from "../../js/ui/admin-tools.js";
import { PLAYER_TEAM, playerTeam, setPlayerTeams } from "../../js/data.js";
import { rulesList } from "../../js/ui/settings.js";

const MIN = 60000, H = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.parse("2027-01-15T17:00:00Z");   // 17. haftanın ilk maçı: Cuma 20:00 İstanbul → 19:00'da kapanır
const KO = [0, 0, 20, 23, 26, 44, 47, 50, 72].map((h) => T0 + h * H);
function model() {
  const m = emptyModel();
  m.fixtures = baseFixtures();
  for (let i = 0; i < 9; i++) m.fixtures[17][i].kickoff = iso(KO[i]);
  m.settings = { rulesFromWeek: 16 };
  return m;
}
const CLOSED = T0 - 40 * MIN;   // 19:20
const thrown = (code) => (e) => e.code === code;

test("isWritable = kilitli değil ya da reopenUntil gelmedi; görünürlük ve damga değişmez; süre dolunca kapanır", () => {
  const m = model();
  assert.equal(isWritable(m, 17, 0, T0 - 2 * H), true);
  assert.equal(isWritable(m, 17, 0, CLOSED), false);
  assert.deepEqual(applyReopen(m, 17, null, iso(CLOSED + 3 * H), false, CLOSED), { opened: 9, skippedStarted: 0 });
  assert.equal(isLocked(m, 17, 5, CLOSED), true);
  assert.equal(isWeekClosed(m, 17, CLOSED), true);
  assert.equal(canSeePrediction(m, "Bora", "Emre", 17, 5, CLOSED), true, "görünürlük kapanmaz");
  assert.equal(stampLocks(m, CLOSED), 9);
  assert.equal(isWritable(m, 17, 5, CLOSED + H), true, "damga açılışı bozmaz");
  assert.equal(isWritable(m, 17, 0, T0), false, "başlayan maç kendi saatinde kapanır");
  assert.deepEqual(reopenInfo(m, 17, CLOSED), { idxs: [0, 1, 2, 3, 4, 5, 6, 7, 8], next: T0, until: CLOSED + 3 * H });
  assert.deepEqual(reopenInfo(m, 17, T0).idxs, [2, 3, 4, 5, 6, 7, 8]);
  assert.equal(isWritable(m, 17, 5, CLOSED + 3 * H), false);
  assert.equal(reopenInfo(m, 17, CLOSED + 3 * H), null);
  assert.equal(reopenUntil(m, 17, 5, CLOSED + 3 * H), null);
  // tahmin ve joker yazma yolu
  applyPredictions(m, "Bora", 17, { 5: { home: 2, away: 1 } }, CLOSED);
  assert.equal(applyJoker(m, "Bora", 17, 5, CLOSED), true);
  assert.equal(jokerFrozen(m, "Bora", 17, CLOSED), false);
  assert.throws(() => applyPredictions(m, "Bora", 17, { 5: null }, CLOSED + 3 * H), thrown("LOCKED"));
  assert.throws(() => applyJoker(m, "Bora", 17, 6, CLOSED + 3 * H), thrown("LOCKED"));
  assert.equal(jokerFrozen(m, "Bora", 17, CLOSED + 3 * H), true);
});

test("başlamışlar dahil değilken açılan maç: saati değişse, sonucu girilse, ertelenip oynansa da başlayınca kapanır; dahilse süre dolana kadar açık", () => {
  const open = (started = false) => { const m = model(); applyReopen(m, 17, null, iso(CLOSED + 30 * H), started, CLOSED); return m; };
  const later = CLOSED + H;
  for (const [ad, f] of Object.entries({
    "saat öne alındı": (m) => { m.fixtures[17][4].kickoff = iso(later - MIN); },
    "sonuç girildi": (m) => { m.results[17] = { 4: { home: 3, away: 0 } }; },
    "saatsizken saat geldi": (m) => { m.fixtures[17][4].kickoff = iso(later - 2 * MIN); m.fixtures[17][4].tentative = false; },
  })) {
    const m = open();
    assert.equal(isWritable(m, 17, 4, later), true, ad);
    f(m);
    assert.equal(isWritable(m, 17, 4, later), false, ad);
    assert.throws(() => applyPredictions(m, "Bora", 17, { 4: { home: 3, away: 0 } }, later), thrown("LOCKED"), ad);
    const s = open(true);
    f(s);
    assert.equal(isWritable(s, 17, 4, later), true, `${ad}: bilerek açıldı`);
  }
  // saat öne alındı ama gelmedi: kartta yeni saat
  const e = open();
  e.fixtures[17][4].kickoff = iso(later + MIN);
  assert.equal(reopenUntil(e, 17, 4, later), later + MIN);
  // ertelenmişken açıldı, sonra yeni saatinde oynandı
  const p = model();
  p.fixtures[17][4].status = "PST";
  p.fixtures[17][4].kickoff = iso(CLOSED - H);
  applyReopen(p, 17, 4, iso(CLOSED + 30 * H), false, CLOSED);
  assert.equal(isWritable(p, 17, 4, later), true);
  Object.assign(p.fixtures[17][4], { status: "NS", kickoff: iso(later - MIN) });
  assert.equal(isWritable(p, 17, 4, later), false);
  // kopyada durur, kapatınca sıfırlanır
  const c = cloneFull(open(true));
  assert.equal(c.fixtures[17][4].reopenStarted, true);
  applyReclose(c, 17, null, CLOSED);
  assert.deepEqual([c.fixtures[17][4].reopenUntil, c.fixtures[17][4].reopenStarted], [null, false]);
});

test("applyReopen: başlamış/sonuçlu maç atlanır (started ile açılır), ertelenen atlanmaz; süre 14 gün; applyReclose açık maçı damgalar", () => {
  const m = model();
  const now = T0 + 21 * H;   // 0, 1, 2 başladı
  m.results[17] = { 0: { home: 1, away: 0 } };
  m.fixtures[17][1].status = "PST";
  assert.equal(matchStarted(m, 17, 1, now), false);
  assert.deepEqual(applyReopen(m, 17, null, iso(now + H), false, now), { opened: 7, skippedStarted: 2 });
  assert.equal(isWritable(m, 17, 0, now), false);
  assert.deepEqual(applyReopen(m, 17, 0, iso(now + H), true, now), { opened: 1, skippedStarted: 0 });
  assert.equal(isWritable(m, 17, 0, now), true, "sonuçlu maç da");
  for (const bad of [null, "x", iso(now), iso(now + 15 * 24 * H)]) assert.throws(() => applyReopen(m, 17, null, bad, false, now), thrown("INVALID"));
  // hâlâ açık maça dokunulmaz ("mac" kipinde haftanın bir kısmı kapalı)
  const p = model();
  p.settings = { ...p.settings, closeMode: "mac" };
  assert.deepEqual(applyReopen(p, 17, null, iso(CLOSED + 30 * H), false, CLOSED), { opened: 2, skippedStarted: 0 });
  assert.equal(p.fixtures[17][4].reopenUntil, null);
  assert.throws(() => applyReopen(m, 35, null, iso(now + H), false, now), thrown("INVALID"));
  assert.deepEqual(applyReclose(m, 17, 0, now), { closed: 1 });
  assert.equal(isWritable(m, 17, 0, now), false);
  assert.equal(isWritable(m, 17, 3, now), true);
  assert.deepEqual(applyReclose(m, 18, 2, now), { closed: 1 });
  assert.equal(isLocked(m, 18, 2, now), true, "hiç kapanmamış maç da şimdi kilitlenir");
  assert.equal(isLocked(m, 18, 3, now), false);
  // kopya yeni alanları taşır
  const c = cloneFull(m);
  assert.equal(c.fixtures[17][3].reopenUntil, m.fixtures[17][3].reopenUntil);
});

test("geç son saat: hafta o saate kadar açık, başlayan maç kilitli, bütün maçlar başlayınca hafta kapanmış; kapanmış haftayı açmaz", () => {
  const m = model();
  applyDeadline(m, 17, iso(T0 + 100 * H), T0 - 3 * H);
  assert.equal(isWritable(m, 17, 8, T0 + 60 * H), true);
  assert.equal(isLocked(m, 17, 2, T0 + 60 * H), true);
  assert.equal(isWeekClosed(m, 17, T0 + 60 * H), false);
  assert.equal(isWeekClosed(m, 17, T0 + 73 * H), true, "son saat gelmedi ama hepsi başladı");
  assert.deepEqual([weekCloseInfo(m, 17, T0 + 73 * H).closed, weekCloseInfo(m, 17, T0 + 73 * H).at], [true, iso(T0 + 72 * H)]);
  const k = model();
  applyDeadline(k, 17, iso(T0 + 100 * H), CLOSED);
  assert.equal(isLocked(k, 17, 8, CLOSED + MIN), true, "önce damga");
});

test("admin tahmini/jokeri: kilitli maçta yazar, işaret taşır; oyuncu değiştirince işaret kalkar; derbi ve kural haftası geçerli", () => {
  const m = model();
  const late = T0 + 90 * H;
  assert.equal(applyAdminPrediction(m, "Bora", 17, 0, { home: 2, away: 1 }), true);
  assert.equal(isByAdmin(m, "Bora", 17, 0), true);
  assert.equal(applyAdminPrediction(m, "Bora", 17, 0, { home: 2, away: 1 }), false);
  assert.equal(isByAdmin(cloneFull(m), "Bora", 17, 0), true, "kopyada durur");
  assert.throws(() => applyAdminPrediction(m, "Bora", 17, 0, { home: 2, away: null }), thrown("INVALID"));
  assert.throws(() => applyAdminPrediction(m, "Kimse", 17, 0, null), thrown("INVALID"));
  const cell = weekMatrix(m, 17, late).rows[0].cells.find((c) => c.player === "Bora");
  assert.equal(cell.byAdmin, true);
  assert.match(cellLabel(cell), /admin girdi/);
  assert.equal(matchPicks(m, 17, 0, late).cells.find((c) => c.player === "Emre").byAdmin, false);
  applyPredictions(m, "Bora", 17, { 0: { home: 2, away: 1 } }, T0 - 2 * H);
  assert.equal(isByAdmin(m, "Bora", 17, 0), true, "aynı skoru yeniden yazmak işareti silmez");
  applyPredictions(m, "Bora", 17, { 0: { home: 1, away: 1 } }, T0 - 2 * H);
  assert.equal(isByAdmin(m, "Bora", 17, 0), false);
  applyAdminPrediction(m, "Bora", 17, 0, null);
  assert.equal(m.predictions.Bora?.[17]?.[0], undefined);
  assert.equal(applyAdminJoker(m, "Bora", 17, 2), true);
  assert.equal(applyAdminJoker(m, "Bora", 17, 2), false);
  assert.equal(applyAdminJoker(m, "Bora", 17, null), true);
  assert.equal(applyAdminJoker(m, "Bora", 17, null), false);
  assert.throws(() => applyAdminJoker(m, "Bora", 15, 2), thrown("RULES"));
  assert.throws(() => applyAdminJoker(m, "Bora", 21, 6), thrown("DERBY"), "BJK–FB");
});

test("elle maç saati: önce damga (kapanmış hafta açılmaz), ertelendi, otomatiğe dönünce eski değer", () => {
  const m = model();
  m.fixtures[17][3].tentative = true;
  applyFixture(m, 17, 3, { kickoff: iso(T0 + 30 * H) }, T0 - 5 * H);
  applyFixture(m, 17, 3, { status: "PST" }, T0 - 5 * H);
  const f = m.fixtures[17][3];
  assert.deepEqual([f.kickoff, f.tentative, f.status, f.manual], [iso(T0 + 30 * H), false, "PST", true]);
  assert.equal(cloneFull(m).fixtures[17][3].autoState.kickoff, iso(KO[3]));
  assert.equal(applyAutoFixture(m, 17, 3, T0 - 5 * H), true);
  assert.deepEqual([f.kickoff, f.tentative, f.status, f.manual, f.autoState], [iso(KO[3]), true, null, false, null]);
  assert.equal(applyAutoFixture(m, 17, 3, T0), false);
  const k = model();
  applyFixture(k, 17, 0, { kickoff: iso(T0 + 9 * 24 * H) }, CLOSED);
  assert.equal(isLocked(k, 17, 8, CLOSED), true);
  for (const bad of [{}, { status: "FT" }, { kickoff: "x" }, { kickoff: "2040-01-01T00:00:00Z" }]) assert.throws(() => applyFixture(k, 17, 0, bad, CLOSED), thrown("INVALID"));
});

const memory = () => { const s = new Map(); return { getItem: (k) => s.get(k) ?? null, setItem: (k, v) => s.set(k, String(v)), removeItem: (k) => s.delete(k), s }; };

test("demo deposu: kilidi aç → oyuncu yazar; admin düzeltir; maç saati, takım, bağlantı, kayıt; yeniden açılışta durur; yedek reddeder", async () => {
  const storage = memory();
  let t = Date.parse("2026-12-18T16:20:00Z");   // 16. hafta 19:00'da kapandı
  const mk = () => createDemoStore({ storage, now: () => t, search: "" });
  const s = mk();
  await assert.rejects(s.savePredictions("Bora", 16, { 4: { home: 1, away: 1 } }), thrown("LOCKED"));
  assert.deepEqual(await s.reopen(16, null, iso(t + 3 * H), false), { opened: 9, skippedStarted: 0 });
  await s.savePredictions("Bora", 16, { 4: { home: 4, away: 1 } });
  assert.equal(await s.setPredictionFor("Emre", 16, 4, { home: 3, away: 3 }), true);
  assert.equal(await s.setPredictionFor("Emre", 16, 4, { home: 3, away: 3 }), false);
  await s.setJokerFor("Emre", 16, 4);
  await s.setFixture(16, 7, { status: "PST" });
  await s.setTeam("Emre", "ts");
  assert.match(await s.unlink("Bora"), /^AKD-/);
  assert.equal((await s.inviteStatus()).find((x) => x.player === "Bora").linked, false);
  await s.setDeadline(18, "2027-01-24T10:00:00Z");
  await s.setSetting("rules_from_week", 17);
  const s2 = mk();
  const m = await s2.load();
  assert.equal(reopenInfo(m, 16, t).idxs.length, 9);
  assert.deepEqual(await s2.reopen(16, 5, iso(t + 5 * H), true), { opened: 1, skippedStarted: 0 });
  assert.deepEqual([0, 5].map((i) => m.fixtures[16][i].reopenStarted), [false, false]);
  assert.equal((await mk().load()).fixtures[16][5].reopenStarted, true, "yeniden açılışta durur");
  assert.deepEqual({ ...m.predictions.Emre[16][4] }, { home: 3, away: 3 });
  assert.equal(isByAdmin(m, "Emre", 16, 4), true);
  assert.equal(isByAdmin(m, "Bora", 16, 4), false);
  assert.deepEqual([m.fixtures[16][7].status, m.fixtures[16][7].manual], ["PST", true]);
  assert.equal((await s2.players()).find((p) => p.name === "Emre").team, "ts");
  const log = await s2.adminLog(20);
  assert.deepEqual(log.map((r) => r.action), ["reopen", "setting", "deadline", "unlink", "team", "fixture", "joker", "prediction", "reopen"]);
  for (const r of log) { const x = adminLogText(m, r); assert.ok(x.what && !/undefined|null|NaN/.test(x.what + x.change), JSON.stringify(x)); }
  await s2.autoFixture(16, 7);
  assert.equal((await s2.load()).fixtures[16][7].manual, false);
  t += 4 * H;
  await assert.rejects(s2.savePredictions("Bora", 16, { 4: null }), thrown("LOCKED"), "süre doldu");
  assert.deepEqual(await s2.reclose(16, 5), { closed: 1 });
  assert.deepEqual(await s2.reclose(16), { closed: 0 });
  const b = createBackupStore(JSON.parse(storage.getItem(DEMO_KEY)));
  for (const f of ["reopen", "reclose", "setPredictionFor", "setJokerFor", "setFixture", "autoFixture", "setTeam", "unlink"]) await assert.rejects(b[f](), thrown("READ_ONLY"));
});

/** En küçük sahte istemci: tablolar + rpc kaydı. fail: {fn: hata}. */
function fakeClient({ admin = true, old = false, now = T0, rows = {}, rpc = {} } = {}) {
  const calls = [];
  const data = { players: [{ id: 2, name: "Bora", login: "bora", team: "fb" }, { id: 6, name: "Emre", login: "emre", team: "fb" }], ...rows };
  const NEW = ["reopen_until", "reopen_started", "by_admin", "program_at"];
  return {
    calls,
    auth: { async getSession() { return { data: { session: { user: { id: "u" } } }, error: null }; } },
    from: (t) => {
      const q = { select(c) { q.c = c; return q; }, order: () => q, range: () => q, then: (r, j) => Promise.resolve(
        old && NEW.some((n) => q.c.includes(n)) ? { data: null, error: { code: "42703", message: "column does not exist" } } : { data: data[t] || [], error: null }).then(r, j) };
      return q;
    },
    async rpc(fn, args) {
      if (fn === "is_admin") return { data: admin, error: null };
      if (fn === "my_player_id") return { data: admin ? null : 2, error: null };
      if (fn === "server_now") return { data: now, error: null };
      calls.push([fn, args]);
      return rpc[fn] ?? { data: null, error: null };
    },
  };
}
const FX = Array.from({ length: 9 }, (_, i) => ({ week: 17, idx: i, kickoff: iso(KO[i]), locked_at: iso(T0 - H) }));

test("Supabase deposu: RPC adları ve parametreleri; açılan maçta oyuncu yazar; admin değilse istek gitmez; eski sunucuda okur ve anlaşılır hata", async () => {
  const c = fakeClient({ now: CLOSED, rows: { fixtures: FX, app_settings: [{ key: "rules_from_week", value: 16 }], predictions: [{ player_id: 2, week: 17, idx: 1, home: 1, away: 0, by_admin: true }] },
    rpc: { admin_reopen: { data: { opened: 9, skipped_started: 0 }, error: null }, admin_reclose: { data: { closed: 9 }, error: null }, admin_unlink: { data: "AKD-ABCD-EFGH", error: null } } });
  const s = createSupabaseStore({ client: c, now: () => CLOSED });
  assert.equal(isByAdmin(await s.load(), "Bora", 17, 1), true);
  const until = iso(CLOSED + H);
  assert.deepEqual(await s.reopen(17, null, until, false), { opened: 9, skippedStarted: 0 });
  assert.deepEqual(await s.reclose(17), { closed: 9 });
  await s.setPredictionFor("Bora", 17, 0, { home: 2, away: 0 });
  assert.equal(await s.setPredictionFor("Bora", 17, 0, { home: 2, away: 0 }), false, "aynı değer: istek yok");
  await s.setPredictionFor("Bora", 17, 1, null);
  await s.setJokerFor("Emre", 17, 3);
  await s.setFixture(17, 4, { status: "PST" });
  await s.autoFixture(17, 4);
  await s.setTeam("Bora", "gs");
  assert.equal(await s.unlink("Bora"), "AKD-ABCD-EFGH");
  await s.adminLog();
  assert.deepEqual(c.calls, [
    ["admin_reopen", { p_week: 17, p_idx: null, p_until: until, p_started: false }],
    ["admin_reclose", { p_week: 17, p_idx: null }],
    ["admin_set_prediction", { p_player: 2, p_week: 17, p_idx: 0, p_home: 2, p_away: 0 }],
    ["admin_set_prediction", { p_player: 2, p_week: 17, p_idx: 1, p_home: null, p_away: null }],
    ["admin_set_joker", { p_player: 6, p_week: 17, p_idx: 3 }],
    ["admin_set_fixture", { p_week: 17, p_idx: 4, p_kickoff: null, p_status: "PST" }],
    ["admin_auto_fixture", { p_week: 17, p_idx: 4 }],
    ["admin_set_team", { p_player: 2, p_team: "gs" }],
    ["admin_unlink", { p_player: 2 }],
    ["admin_recent_log", { p_limit: 20 }],
  ]);
  const p = fakeClient({ admin: false, now: CLOSED, rows: { fixtures: FX } });
  const ps = createSupabaseStore({ client: p, now: () => CLOSED });
  for (const f of [() => ps.reopen(17, null, until), () => ps.reclose(17), () => ps.setPredictionFor("Emre", 17, 0, null), () => ps.unlink("Emre"), () => ps.adminLog()]) {
    await assert.rejects(f(), thrown("FORBIDDEN"));
  }
  assert.equal(p.calls.length, 0);
  // update-14 henüz uygulanmamış sunucu: site okur, admin işlemi anlaşılır hata verir
  const o = createSupabaseStore({ client: fakeClient({ old: true, now: CLOSED, rows: { fixtures: FX }, rpc: { admin_reopen: { data: null, error: { code: "PGRST202", message: "Could not find the function" } } } }), now: () => CLOSED });
  assert.equal((await o.load()).fixtures[17][0].reopenUntil, null);
  await assert.rejects(o.reopen(17, null, until), /update-14/);
  const { model: bm } = buildModel({ fixtures: [{ week: 17, idx: 0, reopen_until: until, reopen_started: true, manual: true, auto_state: { kickoff: iso(T0), tentative: false, status: "NS" } }] });
  assert.equal(bm.fixtures[17][0].reopenStarted, true);
  assert.deepEqual([bm.fixtures[17][0].reopenUntil, bm.fixtures[17][0].manual, bm.fixtures[17][0].autoState.status], [until, true, "NS"]);
});

test("arayüz: yönelme/çıkma ekleri, Hafta kontrolü durumları, süre seçenekleri, önizleme, düzeltme taslağı", () => {
  assert.deepEqual(["21:30", "20:00", "19:45", "19:00", "22:20", "18:06", "00:00", "17:40", "23:59", "10:00"].map(toSuffix), ["'a", "'ye", "'e", "'a", "'ye", "'ya", "'a", "'a", "'a", "'a"]);
  assert.equal(untilText(CLOSED + 3 * H, CLOSED), "22:20'ye kadar");
  assert.equal(untilText(T0 + 25.5 * H, CLOSED), "Cmt 21:30'a kadar");
  assert.equal(sinceText(T0 - H, T0 + 30 * H), "Cum 19:00'dan beri");
  const m = model();
  assert.deepEqual(weekControl(m, 17, T0 - 3 * H), { state: "open", text: "Açık · 19:00'da kapanıyor", canOpen: false, canClose: true });
  assert.deepEqual(weekControl(m, 17, T0 + 20.5 * H), { state: "closed", text: "Kapalı · Cum 19:00'dan beri", canOpen: true, canClose: false });
  assert.equal(weekControl(m, 18, T0).text, "Açık · kapanış saati belli değil");
  applyReopen(m, 17, null, iso(CLOSED + 3 * H), false, CLOSED);
  assert.deepEqual(weekControl(m, 17, CLOSED), { state: "reopened", text: "Admin açtı · sıradaki maç 20:00'de, hepsi en geç 22:20'de kapanır", canOpen: false, canClose: true });
  assert.equal(reopenText(reopenInfo(m, 17, CLOSED), CLOSED), "Admin açtı · sıradaki 20:00'ye kadar");
  assert.equal(reopenText({ next: T0, until: T0 }, CLOSED), "Admin açtı · 20:00'ye kadar");
  applyReclose(m, 17, null, CLOSED);
  applyReopen(m, 17, 4, iso(CLOSED + H), false, CLOSED);
  assert.equal(weekControl(m, 17, CLOSED).text, "Admin açtı · 20:20'ye kadar · 1 maç");
  const l = model();
  l.deadlines[17] = iso(T0 + 47 * H);
  assert.equal(weekControl(l, 17, CLOSED).text, "Açık · ilk maç 20:00'de, hepsi en geç Paz 19:00'da kapanıyor", "geç son saat: ilk maçlar daha erken");
  assert.equal(weekControl(l, 17, T0 + H).text, "2 maç kapalı · sıradaki Cmt 16:00'da, hepsi en geç Paz 19:00'da kapanıyor");
  assert.equal(closeText(weekCloseInfo(l, 17, CLOSED)).text(CLOSED), "Sıradaki maç 40 dk sonra kapanıyor");
  const p = model();
  applyReclose(p, 17, 2, T0 - 3 * H);
  assert.equal(weekControl(p, 17, T0 - 3 * H).text, "1 maç kapalı · kalanı 19:00'da kapanıyor");

  assert.equal(reopenEnd("3", CLOSED), CLOSED + 3 * H);
  assert.equal(iso(reopenEnd("gun", CLOSED)), "2027-01-15T20:59:00.000Z");
  assert.equal(iso(reopenEnd("gun", Date.parse("2027-01-15T21:30:00Z"))), "2027-01-16T20:59:00.000Z", "gece yarısından sonra İstanbul günü");
  assert.deepEqual(reopenPreview(model(), 17, null, T0 + 22 * H, false, T0 + 21 * H), { opened: 6, skippedStarted: 3, early: 0 });
  const line = (idx, until, started, now) => reopenPreviewText(reopenPreview(model(), 17, idx, until, started, now), until, started, now);
  assert.equal(line(null, CLOSED + 3 * H, false, CLOSED), "9 maç açılır · 2 maç başlayınca, kalanı 22:20'de kapanır");
  assert.equal(line(null, CLOSED + 3 * H, true, CLOSED), "9 maç 22:20'ye kadar açılır · maç başlasa da kapanmaz");
  assert.equal(line(null, CLOSED + 100 * H, false, CLOSED), "9 maç açılır · her maç başlayınca kapanır");
  assert.equal(line(0, CLOSED + 3 * H, false, CLOSED), "1 maç açılır · maç başlayınca kapanır");
  assert.equal(line(4, CLOSED + 3 * H, false, CLOSED), "1 maç 22:20'ye kadar açılır");
  assert.equal(line(null, T0 + 22 * H, false, T0 + 21 * H), "6 maç 18:00'e kadar açılır · 3 başlamış maç kapalı kalır");
  assert.equal(reopenPreview(model(), 17, null, CLOSED - 1, false, CLOSED), null);

  m.predictions.Bora = { 17: { 0: { home: 1, away: 0 } } };
  const drafts = new Map([["Bora|17", { preds: new Map([[0, { home: 1, away: 0 }], [1, { home: 2, away: 2 }], [2, { home: 1, away: null }]]), joker: 3 }],
    ["Emre|16", { preds: new Map([[0, { home: null, away: null }]]), joker: null }]]);
  assert.deepEqual(fixChanges(m, drafts), { half: 1, changes: [{ player: "Bora", week: 17, idx: 1, entry: { home: 2, away: 2 } }, { player: "Bora", week: 17, joker: 3 }] });
  assert.deepEqual([fixInfoText({ changes: [], half: 0 }), fixInfoText({ changes: [{ player: "Bora" }, { player: "Bora" }], half: 0 }),
    fixInfoText({ changes: [{ player: "Bora" }, { player: "Emre" }], half: 0 }), fixInfoText({ changes: ["Bora", "Emre", "Ahmet"].map((player) => ({ player })), half: 0 })],
  ["Değişiklik yok", "Bora · 2 değişiklik", "Bora, Emre · 2 değişiklik", "3 oyuncu · 3 değişiklik"]);
  // 18. haftanın ilk kilidi devreyi dondurur: onay penceresi uyarır
  const h18 = model();
  assert.deepEqual([freezesHalf(h18, 18, T0), freezesHalf(h18, 17, T0)], [true, false]);
  applyReclose(h18, 18, 4, T0);
  assert.equal(freezesHalf(h18, 18, T0), false, "zaten kilit var");
  assert.ok(rulesList(m).length > 5);
});

test("takım: admin'in değiştirdiği forma geçerli; bilinmeyen kod ve oyuncu atlanır", () => {
  setPlayerTeams({ Emre: "ts", Bora: "xx", Kimse: "gs" });
  assert.deepEqual([playerTeam("Emre"), playerTeam("Bora")], ["ts", PLAYER_TEAM.Bora]);
  setPlayerTeams(null);
  assert.equal(playerTeam("Emre"), "fb");
});
