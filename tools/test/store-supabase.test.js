// Supabase deposu, ağsız sahte istemciyle: model kurma, sayfalama, giriş, kilit, RLS çevirisi,
// admin çağrıları, bildirim aboneliği, canlı güncelleme aboneliği.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSupabaseStore, buildModel, toStoreError } from "../../js/store-supabase.js";
import { FIXTURES } from "../../js/data.js";
import { weekTable } from "../../js/scoring.js";
import { legacyPayload, cloneFull, normalizePushStatus } from "../../js/store.js";
import { buildSeed } from "../../js/demo-seed.js";
import { isLocked } from "../../js/lock.js";


const PLAYERS = [
  [1, "Batuhan", "batuhan", "gs"], [2, "Bora", "bora", "gs"], [3, "Furkan", "furkan", "bjk"], [4, "Ahmet", "ahmet", "bjk"],
  [5, "Rıdvan", "ridvan", "tr"], [6, "Emre", "emre", "fb"], [7, "Samet", "samet", "bjk"],
].map(([id, name, login, team]) => ({ id, name, login, team }));

function createFakeSupabase({ now = () => Date.now(), users, game = true } = {}) {
  const db = {
    players: PLAYERS.map((p) => ({ ...p, user_id: `u-${p.login}` })),
    admins: [{ user_id: "u-admin" }],
    weeks: Array.from({ length: 34 }, (_, i) => ({ week: i + 1, deadline: null })),
    fixtures: [],
    results: [],
    predictions: [],
    notification_prefs: [],
    push_subscriptions: [],
  };
  if (game) {   // 4. tur tabloları (game=false: SQL henüz uygulanmamış proje)
    db.jokers = [];
    db.app_settings = [{ key: "rules_from_week", value: 15 }];
    db.reactions = [];
    // 5. tur
    db.app_settings.push({ key: "season_lock_at", value: "2027-01-15T12:00:00+03:00" }, { key: "relegation_count", value: 3 });
    db.season_picks = [];
    db.season_answers = [];
  }
  const passwords = users || { batuhan: "sifre-batuhan", furkan: "sifre-furkan", admin: "sifre-admin" };
  // davet: düz kod → {login, used}; "davet" fonksiyonu taklidi (giriş gerektirmez)
  const invites = new Map();
  let inviteFails = 0;
  let inviteSeq = 0;
  const httpError = (status, body) => ({
    name: "FunctionsHttpError", message: "Edge Function returned a non-2xx status code",
    context: { status, async json() { return body; } },
  });
  let session = null;
  const calls = [];
  const channels = [];

  const uid = () => session?.user?.id || null;
  const myPlayer = () => db.players.find((p) => p.user_id === uid())?.id ?? null;
  const isAdmin = () => db.admins.some((a) => a.user_id === uid());
  // SQL public.week_close_at / match_locked taklidi (6. tur: hafta, ilk kesin maçtan 1 saat önce kapanır; ertelenen sayılmaz)
  const POSTPONED = new Set(["PST", "CANC", "Match Postponed", "Match Cancelled"]);
  const weekCloseAt = (w) => {
    let best = Date.parse(db.weeks.find((x) => x.week === w)?.deadline ?? "");
    if (!Number.isFinite(best)) best = Infinity;
    for (const f of db.fixtures) {
      if (f.week !== w || f.kickoff_tentative || POSTPONED.has(f.status)) continue;
      const k = Date.parse(f.kickoff ?? "");
      if (Number.isFinite(k)) best = Math.min(best, k - 3600e3);
    }
    return best;
  };
  const locked = (w, i) => {
    const f = db.fixtures.find((x) => x.week === w && x.idx === i);
    return !!f?.locked_at || weekCloseAt(w) <= now() || db.results.some((r) => r.week === w && r.idx === i);
  };
  const rls = { code: "42501", message: "new row violates row-level security policy" };
  const seasonLocked = () => now() >= Date.parse(db.app_settings?.find((r) => r.key === "season_lock_at")?.value ?? "2027-01-15T09:00:00Z");

  const visible = (table, row) => {
    if (table === "predictions") return row.player_id === myPlayer() || isAdmin() || locked(row.week, row.idx);
    if (table === "notification_prefs" || table === "push_subscriptions") return row.user_id === uid();
    if (table === "jokers") return row.player_id === myPlayer() || isAdmin() || locked(row.week, row.idx);
    if (table === "reactions") return locked(row.week, row.idx);
    if (table === "season_picks") return row.player_id === myPlayer() || isAdmin() || seasonLocked();
    return true;
  };
  const keyOf = {
    predictions: ["player_id", "week", "idx"], results: ["week", "idx"], notification_prefs: ["user_id"], push_subscriptions: ["endpoint"],
    jokers: ["player_id", "week"], reactions: ["reactor", "target", "week", "idx"], app_settings: ["key"],
    season_picks: ["season", "player_id", "question"], season_answers: ["season", "question"],
  };
  const hasPred = (pid, w, i) => db.predictions.some((x) => x.player_id === pid && x.week === w && x.idx === i);

  function query(table) {
    const st = { table, op: "select", filters: [], order: [], range: null, rows: null, opts: null, values: null, single: false, returning: false };
    const q = {
      select(cols) { if (st.op !== "select") st.returning = true; st.cols = cols; return q; },
      order(c) { st.order.push(c); return q; },
      range(a, b) { st.range = [a, b]; return q; },
      eq(c, v) { st.filters.push((r) => r[c] === v); return q; },
      in(c, vs) { st.filters.push((r) => vs.includes(r[c])); return q; },
      maybeSingle() { st.single = true; return q; },
      upsert(rows, opts) { st.op = "upsert"; st.rows = [].concat(rows); st.opts = opts; return q; },
      insert(rows) { st.op = "insert"; st.rows = [].concat(rows); return q; },
      update(values) { st.op = "update"; st.values = values; return q; },
      delete() { st.op = "delete"; return q; },
      then(res, rej) { return Promise.resolve().then(() => exec(st)).then(res, rej); },
    };
    return q;
  }

  function exec(st) {
    calls.push({ table: st.table, op: st.op, rows: st.rows, range: st.range, values: st.values });
    const t = db[st.table];
    if (!t) return { data: null, error: { code: "42P01", message: "relation does not exist" } };
    if (!session && st.table !== "players") return { data: [], error: null };
    const match = (r) => visible(st.table, r) && st.filters.every((f) => f(r));
    if (st.op === "select") {
      let rows = t.filter(match).map((r) => ({ ...r }));
      for (const c of [...st.order].reverse()) rows.sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0));
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1);
      if (st.single) return { data: rows[0] ?? null, error: null };
      return { data: rows, error: null };
    }
    if (st.op === "upsert" || st.op === "insert") {
      for (const row of st.rows) {
        if (st.table === "predictions" && (row.player_id !== myPlayer() || locked(row.week, row.idx))) return { data: null, error: rls };
        if (st.table === "results" && !isAdmin()) return { data: null, error: rls };
        if (st.table === "jokers") {
          const old = t.find((r) => r.player_id === row.player_id && r.week === row.week);
          if (row.player_id !== myPlayer() || locked(row.week, row.idx) || (old && locked(old.week, old.idx))) return { data: null, error: rls };
        }
        if (st.table === "reactions" && (row.reactor !== myPlayer() || row.reactor === row.target || !locked(row.week, row.idx)
            || !hasPred(row.target, row.week, row.idx))) return { data: null, error: rls };
        if (st.table === "app_settings") return { data: null, error: rls };
        if (st.table === "season_picks" && (row.player_id !== myPlayer() || seasonLocked())) return { data: null, error: rls };
        if (st.table === "season_answers" && !isAdmin()) return { data: null, error: rls };
        if (st.table === "push_subscriptions") row.user_id ??= uid();
      }
      for (const row of st.rows) {
        const keys = keyOf[st.table] || [];
        const i = t.findIndex((r) => keys.every((k) => r[k] === row[k]));
        if (i >= 0 && st.op === "insert") return { data: null, error: { code: "23505", message: "duplicate key" } };
        if (i >= 0) t[i] = { ...t[i], ...row };
        else t.push({ ...row });
      }
      return { data: null, error: null };
    }
    if (st.op === "update") {
      if (st.table === "weeks" && !isAdmin()) return { data: [], error: null };   // RLS: satır görünmez
      const hit = t.filter(match);
      for (const r of hit) Object.assign(r, st.values);
      return { data: st.returning ? hit.map((r) => ({ ...r })) : null, error: null };
    }
    if (st.op === "delete") {
      const del = t.filter((r) => match(r)
        && (st.table !== "predictions" || (r.player_id === myPlayer() && !locked(r.week, r.idx)))
        && (st.table !== "jokers" || (r.player_id === myPlayer() && !locked(r.week, r.idx)))
        && (st.table !== "reactions" || (r.reactor === myPlayer() && locked(r.week, r.idx)))
        && (st.table !== "season_picks" || (r.player_id === myPlayer() && !seasonLocked()))
        && (st.table !== "season_answers" || isAdmin()));
      db[st.table] = t.filter((r) => !del.includes(r));
      return { data: null, error: null };
    }
    return { data: null, error: { message: "bilinmeyen işlem" } };
  }

  const rpcs = {
    my_player_id: () => myPlayer(),
    is_admin: () => isAdmin(),
    vapid_public_key: () => "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
    import_legacy: ({ preds, res }) => {
      if (!isAdmin()) return { error: { code: "42501", message: "yalnız admin" } };
      return { data: { predictions_inserted: preds.length, predictions_existing: 0, results_inserted: res.length, results_existing: 0, skipped: [] } };
    },
    admin_accept_api: () => (isAdmin() ? null : { error: rls }),
    admin_conflicts: () => [],
    admin_set_setting: ({ p_key, p_value }) => {
      if (!isAdmin()) return { error: { code: "42501", message: "yalnız admin" } };
      // 13. iş: close_rule iki ayarı birlikte yazar (kendisi saklanmaz)
      const pairs = p_key === "close_rule" ? Object.entries(p_value) : [[p_key, p_value]];
      for (const [k, v] of pairs) {
        const row = db.app_settings.find((r) => r.key === k);
        if (row) row.value = v; else db.app_settings.push({ key: k, value: v });
      }
      return p_value;
    },
    admin_result_log: ({ p_limit }) => (isAdmin()
      ? [{ id: 9, week: 15, idx: 0, home: "Galatasaray", away: "Arca Çorum FK", op: "update", old_home: 1, old_away: 0, new_home: 2,
        new_away: 0, old_source: "api", new_source: "admin", actor: "Admin", at: "2026-12-12T08:00:00+00:00" }].slice(0, p_limit)
      : { error: { code: "42501", message: "yalnız admin" } }),
    admin_result_warnings: () => (isAdmin()
      ? [{ week: 15, idx: 1, home: "Kasımpaşa", away: "Trabzonspor", kickoff: "2026-12-11T10:00:00+00:00", kind: "gecikti" }]
      : { error: { code: "42501", message: "yalnız admin" } }),
    admin_sync_status: () => [{ round: 15, last_requested: new Date(now()).toISOString(), last_ok: null, last_note: "error code: 1015", pending_results: 2 }],
    admin_create_invite: ({ p_player, p_admin }) => {
      if (!isAdmin()) return { error: { code: "42501", message: "yalnız admin" } };
      const login = p_admin ? "admin" : db.players.find((p) => p.id === p_player)?.login;
      if (!login) return { error: { code: "22023", message: "oyuncu yok" } };
      for (const [c, v] of invites) if (v.login === login && !v.used) invites.delete(c);   // eski kod geçersiz
      inviteSeq++;
      const code = `AKD-${"ABCDEFGH".slice(inviteSeq % 4, inviteSeq % 4 + 4)}-${String(2345 + inviteSeq)}`;
      invites.set(code, { login, used: false });
      return code;
    },
    admin_invite_status: () => {
      if (!isAdmin()) return { error: { code: "42501", message: "yalnız admin" } };
      const pend = (login) => [...invites.values()].some((v) => v.login === login && !v.used);
      return [
        ...db.players.map((p) => ({ player_id: p.id, name: p.name, linked: !!p.user_id, pending: pend(p.login),
          expires_at: pend(p.login) ? "2026-12-19T09:00:00+00:00" : null })),
        { player_id: null, name: "Admin", linked: true, pending: pend("admin"), expires_at: null },
      ];
    },
  };

  const client = {
    db, calls, channels,
    auth: {
      async getSession() { return { data: { session }, error: null }; },
      async signInWithPassword({ email, password }) {
        const login = String(email).split("@")[0];
        if (!String(email).endsWith("@akd.example.com") || passwords[login] !== password) {
          return { data: { session: null }, error: { status: 400, code: "invalid_credentials", message: "Invalid login credentials" } };
        }
        session = { user: { id: `u-${login}`, email } };
        return { data: { session }, error: null };
      },
      async signOut() { session = null; return { error: null }; },
      async updateUser({ password }) {
        if (!session) return { data: null, error: { status: 401, message: "Auth session missing!" } };
        const login = session.user.id.slice(2);
        if (passwords[login] === password) return { data: null, error: { code: "same_password", message: "New password should be different from the old password." } };
        passwords[login] = password;
        return { data: { user: session.user }, error: null };
      },
      onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
    },
    from: (table) => query(table),
    async rpc(name, args) {
      calls.push({ rpc: name, args });
      const fn = rpcs[name];
      if (!fn) return { data: null, error: { code: "PGRST202", message: "function not found" } };
      const out = fn(args || {});
      if (out && typeof out === "object" && ("error" in out || "data" in out) && !Array.isArray(out)) return { data: out.data ?? null, error: out.error ?? null };
      return { data: out, error: null };
    },
    channel(name) {
      const ch = { name, handlers: [], status: null, removed: false,
        on(type, filter, cb) { ch.handlers.push({ type, filter, cb }); return ch; },
        subscribe(cb) { ch.statusCb = cb; cb?.("SUBSCRIBED"); return ch; },
        emit(table, eventType = "INSERT") { for (const h of ch.handlers) if (h.filter.table === table) h.cb({ eventType, table }); },
      };
      channels.push(ch);
      return ch;
    },
    removeChannel(ch) { ch.removed = true; },
    functions: {
      async invoke(name, { body }) {
        calls.push({ fn: name, body });
        if (name === "davet") {
          if (inviteFails >= 10) return { data: null, error: httpError(429, { ok: false, error: "Çok fazla deneme. 10 dakika sonra yeniden dene." }) };
          if (String(body?.password ?? "").length < 8) return { data: null, error: httpError(400, { ok: false, error: "Şifre en az 8 karakter olmalı." }) };
          const inv = invites.get(body?.code);
          if (!inv || inv.used) { inviteFails++; return { data: null, error: httpError(400, { ok: false, error: "Kod geçersiz ya da süresi dolmuş" }) }; }
          inv.used = true;
          passwords[inv.login] = body.password;
          const p = db.players.find((x) => x.login === inv.login);
          if (p) p.user_id = `u-${inv.login}`;
          return { data: { ok: true, login: inv.login }, error: null };
        }
        if (!session) return { data: null, error: { status: 401, message: "unauthorized" } };
        return { data: { sent: 1 }, error: null };
      },
    },
  };
  return client;
}

const NOW = Date.parse("2026-12-12T09:00:00Z");
function seedFixtures(client) {
  FIXTURES.forEach((list, wi) => list.forEach(([home, away], idx) => {
    client.db.fixtures.push({ week: wi + 1, idx, home, away, kickoff: null, status: null, tsdb_event_id: null });
  }));
  // 14. hafta geçen hafta (kapandı). 15. hafta açık: ilk maç yarın 13:00 UTC (kapanış 12:00), kalanlar Pazartesi;
  // 2. maç ertelendi (eski saati dün: kapanış hesabına girmez).
  for (const f of client.db.fixtures) if (f.week === 14) f.kickoff = "2026-12-05T17:00:00+00:00";
  for (const f of client.db.fixtures) if (f.week === 15) f.kickoff = "2026-12-14T17:00:00+00:00";
  client.db.fixtures.find((f) => f.week === 15 && f.idx === 0).kickoff = "2026-12-13T13:00:00+00:00";
  client.db.fixtures.find((f) => f.week === 15 && f.idx === 1).kickoff = "2026-12-13T16:00:00+00:00";
  Object.assign(client.db.fixtures.find((f) => f.week === 15 && f.idx === 2), { kickoff: "2026-12-11T17:00:00+00:00", status: "PST" });
}
function setup() {
  const client = createFakeSupabase({ now: () => NOW });
  seedFixtures(client);
  const store = createSupabaseStore({ client, now: () => NOW, userAgent: "test" });
  return { client, store };
}

test("supabase: oturum yokken session() null; yanlış şifre 'Şifre yanlış'", async () => {
  const { store } = setup();
  assert.equal(await store.session(), null);
  await assert.rejects(store.signIn("batuhan", "yanlis"), { code: "AUTH", message: "Şifre yanlış" });
  await assert.rejects(store.signIn("mallory", "x"), { code: "INVALID" });
});

test("supabase: girişte yalnız geçersiz bilgi 'Şifre yanlış'; 429, 5xx ve diğerleri kendi nedeniyle (AUTH kodu değil)", async () => {
  const { client, store } = setup();
  const fail = (error) => { client.auth.signInWithPassword = async () => ({ data: { session: null }, error }); };
  fail({ status: 429, code: "over_request_rate_limit", message: "Request rate limit reached" });
  await assert.rejects(store.signIn("bora", "x"), { code: "RATE", message: "Çok fazla deneme, birkaç dakika sonra dene" });
  fail({ status: 500, code: "unexpected_failure", message: "boom" });
  await assert.rejects(store.signIn("bora", "x"), { code: "SERVER", message: "Sunucu yanıt vermedi, tekrar dene" });
  fail({ status: 400, code: "user_banned", message: "User is banned" });
  await assert.rejects(store.signIn("bora", "x"), { code: "SERVER", message: "Giriş yapılamadı." });
  fail({ status: 0, name: "AuthRetryableFetchError", message: "Failed to fetch" });
  await assert.rejects(store.signIn("bora", "x"), { code: "NETWORK" });
});

test("supabase: giriş e-postası <login>@akd.example.com; oturum oyuncu adını ve admin bilgisini verir", async () => {
  const { store, client } = setup();
  const s = await store.signIn("batuhan", "sifre-batuhan");
  assert.deepEqual({ player: s.player, playerId: s.playerId, isAdmin: s.isAdmin }, { player: "Batuhan", playerId: 1, isAdmin: false });
  await store.signOut();
  assert.equal(await store.session(), null);
  const a = await store.signIn("admin", "sifre-admin");
  assert.equal(a.player, null);
  assert.equal(a.isAdmin, true);
  assert.ok(client.calls.some((c) => c.rpc === "is_admin"));
});

test("supabase: model kurulur — fikstür saatleri, durum, sonuç kaynağı, tahminler; 1000 satırda sayfalar", async () => {
  const { store, client } = setup();
  // 1500 tahmin satırı (sayfalama)
  for (let w = 1; w <= 24; w++) for (let i = 0; i < 9; i++) for (let p = 1; p <= 7; p++) {
    if (client.db.predictions.length < 1500) client.db.predictions.push({ player_id: p, week: w, idx: i, home: (w + i) % 4, away: p % 3 });
  }
  client.db.results.push({ week: 1, idx: 0, home: 2, away: 1, source: "api" }, { week: 1, idx: 1, home: 0, away: 0, source: "legacy" },
    { week: 1, idx: 2, home: 3, away: null, source: "admin" }, { week: 1, idx: 3, home: "x", away: 1, source: "admin" });
  await store.signIn("admin", "sifre-admin");
  const m = await store.load();
  let n = 0;
  for (const p of Object.keys(m.predictions)) for (const w of Object.keys(m.predictions[p])) n += Object.keys(m.predictions[p][w]).length;
  assert.equal(n, 1500);
  const ranges = client.calls.filter((c) => c.table === "predictions" && c.op === "select").map((c) => c.range);
  assert.deepEqual(ranges, [[0, 999], [1000, 1999]]);
  assert.equal(m.fixtures[15][0].kickoff, "2026-12-13T13:00:00.000Z");
  assert.equal(m.fixtures[15][2].status, "PST");
  assert.equal(m.fixtures[1][0].home, "Galatasaray");
  assert.deepEqual({ ...m.results[1][2] }, { home: 3, away: null });
  assert.equal(m.results[1][3], undefined, "geçersiz skor atlanır");
  assert.equal(m.resultSource[1][0], "api");
  assert.equal(m.resultSource[1][1], "legacy");
  assert.equal(m.resultSource[1][2], "admin");
  assert.equal(Object.getPrototypeOf(m.predictions), null);
  // puanlama eski modelle aynı yoldan
  assert.equal(weekTable(m, 1).resolved, 2);
});

test("supabase: kendi tahminini yazar/siler; başkası adına, kapanmış haftaya ve sonuçlu maça yazamaz", async () => {
  const { store, client } = setup();
  await store.signIn("batuhan", "sifre-batuhan");
  await store.load();
  await store.savePredictions("Batuhan", 15, { 1: { home: 2, away: 1 }, 3: { home: 0, away: 0 } });
  assert.equal(client.db.predictions.filter((p) => p.player_id === 1 && p.week === 15).length, 2);
  await store.savePredictions("Batuhan", 15, { 3: null });
  assert.equal(client.db.predictions.filter((p) => p.player_id === 1 && p.week === 15).length, 1);
  await assert.rejects(store.savePredictions("Bora", 15, { 1: { home: 1, away: 1 } }), { code: "FORBIDDEN" });
  // 14. hafta kapandı: depo kilidi
  await assert.rejects(store.savePredictions("Batuhan", 14, { 5: { home: 1, away: 1 } }), { code: "LOCKED" });
  // açık haftada sonucu girilmiş maç kilitli; toplu kayıt ya hep ya hiç
  client.db.results.push({ week: 15, idx: 0, home: 1, away: 0, source: "admin" });
  await store.load();
  await assert.rejects(store.savePredictions("Batuhan", 15, { 0: { home: 1, away: 1 }, 1: { home: 3, away: 3 } }), { code: "LOCKED" });
  assert.deepEqual(client.db.predictions.find((p) => p.player_id === 1 && p.week === 15 && p.idx === 1), { player_id: 1, week: 15, idx: 1, home: 2, away: 1 });
  await assert.rejects(store.savePredictions("Batuhan", 15, { 1: { home: "2", away: 1 } }), { code: "INVALID" });
});

test("supabase: sunucu kilidi (RLS reddi) LOCKED olarak döner", async () => {
  const { store, client } = setup();
  await store.signIn("batuhan", "sifre-batuhan");
  await store.load();                       // model: 4. maç açık
  client.db.results.push({ week: 15, idx: 4, home: 1, away: 0, source: "api" });   // bu arada sonuç geldi
  await assert.rejects(store.savePredictions("Batuhan", 14, { 4: { home: 1, away: 1 } }), { code: "LOCKED" });
  assert.equal(toStoreError({ code: "42501", message: "x" }).code, "FORBIDDEN");
  assert.equal(toStoreError({ message: "TypeError: Failed to fetch" }).code, "NETWORK");
  assert.equal(toStoreError({ code: "PGRST301", message: "JWT expired" }).code, "AUTH");
});

test("supabase: başkasının açık haftadaki tahmini modele gelmez (RLS), kapanmış haftadaki gelir", async () => {
  const { store, client } = setup();
  client.db.predictions.push({ player_id: 2, week: 14, idx: 8, home: 1, away: 0 }, { player_id: 2, week: 15, idx: 1, home: 4, away: 4 });
  await store.signIn("batuhan", "sifre-batuhan");
  const m = await store.load();
  assert.ok(m.predictions.Bora[14][8]);
  assert.equal(m.predictions.Bora[15], undefined);
});

test("supabase: sonuç ve son saat yalnız admin; admin sonucu 'admin' kaynaklı yazar", async () => {
  const { store, client } = setup();
  await store.signIn("furkan", "sifre-furkan");
  await assert.rejects(store.saveResults(15, { 1: { home: 1, away: 0 } }), { code: "FORBIDDEN" });
  await assert.rejects(store.setDeadline(15, "2026-12-13T16:00:00Z"), { code: "FORBIDDEN" });
  await store.signOut();
  await store.signIn("admin", "sifre-admin");
  await store.saveResults(15, { 1: { home: 1, away: 0 }, 2: null });
  assert.deepEqual(client.db.results.find((r) => r.week === 15 && r.idx === 1), { week: 15, idx: 1, home: 1, away: 0, source: "admin" });
  await store.setDeadline(15, "2026-12-13T16:00:00Z");
  assert.equal(client.db.weeks[14].deadline, "2026-12-13T16:00:00.000Z");
  await store.setDeadline(15, null);
  assert.equal(client.db.weeks[14].deadline, null);
  await assert.rejects(store.setDeadline(15, "yarın"), { code: "INVALID" });
});

test("supabase: eski veriyi aktar import_legacy'ye doğru biçimde gider; admin değilse reddedilir", async () => {
  const { store, client } = setup();
  const { preds, res } = legacyPayload(buildSeed().model);
  await store.signIn("batuhan", "sifre-batuhan");
  await assert.rejects(store.importLegacy(preds, res), { code: "FORBIDDEN" });
  await store.signOut();
  await store.signIn("admin", "sifre-admin");
  const out = await store.importLegacy(preds, res);
  assert.equal(out.predictions_inserted, preds.length);
  const call = client.calls.find((c) => c.rpc === "import_legacy");
  assert.deepEqual(Object.keys(call.args), ["preds", "res"]);
  assert.deepEqual(Object.keys(call.args.preds[0]), ["player", "week", "idx", "home", "away"]);
  assert.ok(call.args.preds.some((p) => p.player === "Ahmet" && p.week === 11 && p.idx === 3 && p.away === null), "yarım kayıt da gider");
  await store.acceptApi(13, 2);
  assert.deepEqual(client.calls.find((c) => c.rpc === "admin_accept_api").args, { w: 13, i: 2 });
  assert.deepEqual(await store.conflicts(), []);
  assert.equal((await store.syncStatus())[0].last_note, "error code: 1015");
});

test("supabase: bildirim tercihi, abonelik kaydı/silme, deneme bildirimi", async () => {
  const { store, client } = setup();
  await store.signIn("furkan", "sifre-furkan");
  assert.deepEqual(await store.prefs(), { reminders: true, results: true });
  await store.setPrefs({ reminders: false, results: true });
  assert.deepEqual(await store.prefs(), { reminders: false, results: true });
  assert.equal(client.db.notification_prefs[0].user_id, "u-furkan");
  assert.equal(typeof (await store.vapidKey()), "string");
  const sub = { endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" } };
  await store.savePushSub({ toJSON: () => sub });
  await store.savePushSub(sub);   // aynı cihaz tekrar: çift kayıt olmaz
  assert.equal(client.db.push_subscriptions.length, 1);
  assert.equal(client.db.push_subscriptions[0].user_agent, "test");
  await assert.rejects(store.savePushSub({ endpoint: "http://x", keys: {} }), { code: "INVALID" });
  assert.deepEqual(await store.sendTestPush(), { sent: 1 });
  assert.deepEqual(client.calls.find((c) => c.fn).body, { job: "test" });
  await store.deletePushSub(sub.endpoint);
  assert.equal(client.db.push_subscriptions.length, 0);
});

test("supabase: şifre değiştirme en az 8 karakter; aynı şifre reddedilir", async () => {
  const { store } = setup();
  await store.signIn("furkan", "sifre-furkan");
  await assert.rejects(store.changePassword("kisa"), { code: "INVALID" });
  await assert.rejects(store.changePassword("sifre-furkan"), { message: "Yeni şifre eskisiyle aynı." });
  assert.equal(await store.changePassword("yeni-sifre-123"), true);
  await store.signOut();
  await store.signIn("furkan", "yeni-sifre-123");
});

test("supabase: canlı güncelleme — results/fixtures/weeks/reactions/goals/app_settings dinlenir (predictions ve jokers değil), çıkınca kanal kapanır", async () => {
  const { store, client } = setup();
  const seen = [];
  const statuses = [];
  const off = store.subscribe((e) => seen.push(e.table), (ok) => statuses.push(ok));
  const ch = client.channels[0];
  // predictions dinlenmez: Realtime DELETE olaylarını RLS'siz yayar (bkz. 00_schema.sql)
  // 13. iş: app_settings (admin kapanış ayarını değiştirince açık siteler yeniden yükler)
  assert.deepEqual(ch.handlers.map((x) => x.filter.table).sort(), ["app_settings", "fixtures", "goals", "reactions", "results", "weeks"]);
  assert.ok(ch.handlers.every((x) => x.type === "postgres_changes" && x.filter.schema === "public" && x.filter.event === "*"));
  ch.emit("results");
  ch.emit("weeks", "UPDATE");
  assert.deepEqual(seen, ["results", "weeks"]);
  assert.deepEqual(statuses, [true]);
  ch.statusCb("CHANNEL_ERROR");
  assert.deepEqual(statuses, [true, false]);
  off();
  assert.equal(ch.removed, true);
});

test("supabase: buildModel düşmanca satırları atlar", () => {
  const { model, bad } = buildModel({
    players: [{ id: 1, name: "Batuhan" }, { id: 9, name: "__proto__" }],
    weeks: [{ week: 99, deadline: "x" }, { week: 3, deadline: "2026-09-01T10:00:00Z" }],
    fixtures: [{ week: 1, idx: 0, home: "<img onerror>", away: "Arca Çorum FK", kickoff: "bozuk", status: "FT" }],
    results: [{ week: 1, idx: 0, home: [1], away: 0 }, { week: 2, idx: 9, home: 1, away: 1 }],
    predictions: [{ player_id: 9, week: 1, idx: 0, home: 1, away: 1 }, { player_id: 1, week: 1, idx: 0, home: 100, away: 1 }],
  });
  assert.equal(bad, 5);
  assert.equal(model.fixtures[1][0].home, "Galatasaray");
  assert.equal(model.fixtures[1][0].kickoff, null);
  assert.equal(model.deadlines[3], "2026-09-01T10:00:00.000Z");
  assert.equal(Object.keys(model.predictions).length, 0);
});

test("supabase: buildModel kesin olmayan saati ve yapışkan kilidi okur; cloneFull korur", async () => {
  const { model } = buildModel({
    fixtures: [
      { week: 17, idx: 0, home: "Galatasaray", away: "Kasımpaşa", kickoff: "2027-01-17T12:00:00+00:00", status: "NS", kickoff_tentative: true, locked_at: null },
      { week: 16, idx: 0, home: "Galatasaray", away: "Kasımpaşa", kickoff: "2027-01-20T17:00:00+00:00", status: "NS", kickoff_tentative: false, locked_at: "2026-12-18T17:00:00+00:00" },
    ],
  });
  assert.equal(model.fixtures[17][0].tentative, true);
  assert.equal(model.fixtures[16][0].lockedAt, "2026-12-18T17:00:00.000Z");
  assert.equal(isLocked(model, 16, 0, Date.parse("2026-12-19T00:00:00Z")), true, "ertelenen maç kilitli kalır");
  const { cloneFull } = await import("../../js/store.js");
  const c = cloneFull(model);
  assert.equal(c.fixtures[17][0].tentative, true);
  assert.equal(c.fixtures[16][0].lockedAt, "2026-12-18T17:00:00.000Z");
});

test("supabase: davet — admin kod üretir, oyuncu kod + kendi şifresiyle hesabını açar ve girer; kod tek kullanımlık", async () => {
  const { store, client } = setup();
  client.db.players.find((p) => p.login === "samet").user_id = null;
  await store.signIn("admin", "sifre-admin");
  const st0 = await store.inviteStatus();
  assert.deepEqual(st0.map((r) => r.player ?? "Admin"), ["Batuhan", "Bora", "Furkan", "Ahmet", "Rıdvan", "Emre", "Samet", "Admin"]);
  assert.equal(st0.find((r) => r.player === "Samet").linked, false);
  const old = await store.createInvite({ player: "Samet" });
  const code = await store.createInvite({ player: "Samet" });
  assert.match(code, /^AKD-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  assert.deepEqual(client.calls.filter((c) => c.rpc === "admin_create_invite").at(-1).args, { p_player: 7, p_admin: false });
  const st1 = await store.inviteStatus();
  assert.deepEqual(st1.find((r) => r.player === "Samet"), { player: "Samet", admin: false, linked: false, pending: true, expiresAt: "2026-12-19T09:00:00.000Z" });
  await store.createInvite({ admin: true });
  assert.deepEqual(client.calls.filter((c) => c.rpc === "admin_create_invite").at(-1).args, { p_player: null, p_admin: true });
  await assert.rejects(store.createInvite({ player: "Mallory" }), { code: "INVALID" });
  await store.signOut();

  // oyuncu: oturum yokken; kod küçük harf ve boşlukla yazılsa da standart biçimde gider
  await assert.rejects(store.claimInvite(old, "samet-sifresi"), { code: "INVITE", message: "Kod geçersiz ya da süresi dolmuş" });
  const out = await store.claimInvite(` ${code.toLowerCase().replaceAll("-", " ")} `, "samet-sifresi");
  assert.deepEqual(out, { login: "samet" });
  assert.deepEqual(client.calls.filter((c) => c.fn === "davet").at(-1).body, { code, password: "samet-sifresi" });
  const s = await store.signIn(out.login, "samet-sifresi");
  assert.equal(s.player, "Samet");
  await store.signOut();
  await assert.rejects(store.claimInvite(code, "baska-sifre"), { code: "INVITE" }, "ikinci kullanım");
});

test("supabase: davet — biçim ve şifre ağa gitmeden reddedilir; 429 RATE; yalnız admin kod üretir", async () => {
  const { store, client } = setup();
  const before = client.calls.length;
  await assert.rejects(store.claimInvite("AKD-0000-1111", "uzun-sifre"), { code: "INVITE" });
  await assert.rejects(store.claimInvite("", "uzun-sifre"), { code: "INVITE" });
  await assert.rejects(store.claimInvite("AKD-ABCD-2345", "kisa"), { code: "INVALID", message: "Şifre en az 8 karakter olmalı." });
  assert.equal(client.calls.length, before, "ağa gitmedi");
  for (let k = 0; k < 10; k++) await assert.rejects(store.claimInvite("AKD-ZZZZ-ZZZZ", "uzun-sifre"), { code: "INVITE" });
  await assert.rejects(store.claimInvite("AKD-ZZZZ-ZZZZ", "uzun-sifre"), { code: "RATE" });
  await store.signIn("furkan", "sifre-furkan");
  await assert.rejects(store.createInvite({ player: "Bora" }), { code: "FORBIDDEN" });
  await assert.rejects(store.inviteStatus(), { code: "FORBIDDEN" });
});

test("supabase: davet hata çevirisi — ağ, sunucu, gövdesiz yanıt", async () => {
  const { inviteError } = await import("../../js/store-supabase.js");
  assert.equal((await inviteError({ name: "FunctionsFetchError", message: "Failed to send a request" })).code, "NETWORK");
  const srv = await inviteError({ name: "FunctionsHttpError", context: { status: 500, async json() { return { ok: false, error: "Şu an olmadı" }; } } });
  assert.deepEqual([srv.code, srv.message], ["SERVER", "Şu an olmadı"]);
  const bare = await inviteError({ name: "FunctionsHttpError", context: { status: 400, async json() { throw new Error("html"); } } });
  assert.deepEqual([bare.code, bare.message], ["INVITE", "Kod geçersiz ya da süresi dolmuş"]);
  // uzun sunucu metni kısaltılır
  const long = await inviteError({ context: { status: 400, async json() { return { error: "x".repeat(500) }; } } });
  assert.equal(long.message.length, 160);
});

// ---------- 4. tur: joker, ayar, tepki ----------

test("supabase: buildModel jokerleri ve kural haftasını okur; bozuk satır atlanır", () => {
  const { model, bad } = buildModel({
    players: PLAYERS,
    jokers: [{ player_id: 1, week: 16, idx: 3 }, { player_id: 3, week: "17", idx: "6" }, { player_id: 99, week: 16, idx: 1 },
             { player_id: 2, week: 16, idx: 9 }],
    settings: [{ key: "rules_from_week", value: 16 }, { key: "baska", value: 1 }],
  });
  assert.equal(model.settings.rulesFromWeek, 16);
  assert.deepEqual(JSON.parse(JSON.stringify(model.jokers)), { Batuhan: { 16: 3 }, Furkan: { 17: 6 } });
  assert.equal(bad, 2);
  for (const v of [0, 100, "x", 2.5, null, { a: 1 }]) {
    assert.equal(buildModel({ settings: [{ key: "rules_from_week", value: v }] }).model.settings.rulesFromWeek, 99, String(v));
  }
  assert.equal(buildModel({}).model.settings.rulesFromWeek, 99, "ayar yoksa kurallar kapalı");
});

test("supabase: 4. tur tabloları yoksa (SQL uygulanmamış) yükleme düşmez, kurallar kapalı, tepki boş", async () => {
  const client = createFakeSupabase({ now: () => NOW, game: false });
  seedFixtures(client);
  const store = createSupabaseStore({ client, now: () => NOW });
  await store.signIn("batuhan", "sifre-batuhan");
  const m = await store.load();
  assert.equal(m.settings.rulesFromWeek, 99);
  assert.deepEqual(Object.keys(m.jokers), []);
  assert.deepEqual(Object.keys(await store.reactions(15)), []);
});

test("supabase: setJoker — yalnız kendi, kilitli maça konmaz, kilitli jokeri taşınmaz; kaldırma; RLS reddi LOCKED olur", async () => {
  const { store, client } = setup();
  await store.signIn("batuhan", "sifre-batuhan");
  let m = await store.load();
  assert.equal(m.settings.rulesFromWeek, 15);
  await assert.rejects(store.setJoker("Bora", 15, 3), { code: "FORBIDDEN" });
  await assert.rejects(store.setJoker("Batuhan", 14, 3), { code: "RULES" });
  client.db.results.push({ week: 15, idx: 0, home: 1, away: 0, source: "admin" });
  m = await store.load();
  await assert.rejects(store.setJoker("Batuhan", 15, 0), { code: "LOCKED" }, "0. maçın sonucu girildi");
  assert.equal(await store.setJoker("Batuhan", 15, 3), true);
  assert.deepEqual(client.db.jokers, [{ player_id: 1, week: 15, idx: 3 }]);
  assert.equal(await store.setJoker("Batuhan", 15, 3), false, "aynı maç: istek yok");
  await store.setJoker("Batuhan", 15, 1);
  assert.deepEqual(client.db.jokers, [{ player_id: 1, week: 15, idx: 1 }], "taşındı (haftada tek joker)");
  m = await store.load();
  assert.equal(m.jokers.Batuhan[15], 1);
  await store.setJoker("Batuhan", 15, null);
  assert.deepEqual(client.db.jokers, []);

  // sunucuya göre kilitli (ör. saat farkı): RLS reddi → LOCKED
  await store.setJoker("Batuhan", 15, 3);
  client.db.results.push({ week: 15, idx: 3, home: 1, away: 0, source: "api" });
  await assert.rejects(store.setJoker("Batuhan", 15, 4), { code: "LOCKED" });
  await store.load();
  await assert.rejects(store.setJoker("Batuhan", 15, 4), { code: "LOCKED" }, "joker maçı kilitlendi: değişmez");
  await assert.rejects(store.setJoker("Batuhan", 15, null), { code: "LOCKED" });
});

test("supabase: başkasının jokeri kilitlenmeden gelmez; çarpanlı puan modelde", async () => {
  const { store, client } = setup();
  client.db.jokers.push({ player_id: 3, week: 15, idx: 4 }, { player_id: 3, week: 14, idx: 0 });
  client.db.predictions.push({ player_id: 3, week: 15, idx: 0, home: 2, away: 1 });
  client.db.results.push({ week: 15, idx: 0, home: 2, away: 1, source: "api" }, { week: 14, idx: 0, home: 0, away: 0, source: "api" });
  await store.signIn("batuhan", "sifre-batuhan");
  let m = await store.load();
  assert.deepEqual(JSON.parse(JSON.stringify(m.jokers)), { Furkan: { 14: 0 } }, "15. hafta jokeri (kilitsiz maç) görünmez");
  client.db.jokers[0].idx = 0;
  m = await store.load();
  assert.equal(m.jokers.Furkan[15], 0);
  assert.equal(weekTable(m, 15).rows.find((r) => r.player === "Furkan").points, 6, "tam skor 3 × joker 2");
});

test("supabase: setRulesFromWeek yalnız admin, admin_set_setting RPC'si", async () => {
  const { store, client } = setup();
  await store.signIn("batuhan", "sifre-batuhan");
  await assert.rejects(store.setRulesFromWeek(16), { code: "FORBIDDEN" });
  await store.signOut();
  await store.signIn("admin", "sifre-admin");
  await assert.rejects(store.setRulesFromWeek(0), { code: "INVALID" });
  await store.setRulesFromWeek(18);
  assert.deepEqual(client.calls.at(-1), { rpc: "admin_set_setting", args: { p_key: "rules_from_week", p_value: 18 } });
  assert.equal((await store.load()).settings.rulesFromWeek, 18);
});

test("supabase: tepkiler — özet ve 'mine'; kendine, kilitsiz maça, tahminsiz hedefe yok; değiştir/kaldır", async () => {
  const { store, client } = setup();
  client.db.predictions.push(
    { player_id: 3, week: 15, idx: 0, home: 2, away: 1 },
    { player_id: 1, week: 15, idx: 0, home: 1, away: 1 },
    { player_id: 3, week: 15, idx: 1, home: 0, away: 0 },
  );
  client.db.reactions.push({ reactor: 2, target: 3, week: 15, idx: 0, emoji: "🔥" }, { reactor: 4, target: 3, week: 15, idx: 1, emoji: "😂" });
  client.db.results.push({ week: 15, idx: 0, home: 2, away: 1, source: "api" });   // 0. maç kilitli (sonuç), hafta açık
  await store.signIn("batuhan", "sifre-batuhan");
  await store.load();
  let r = await store.reactions(15);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { 0: { Furkan: { "🔥": 1 } } }, "kilitsiz maçın tepkisi gelmez");
  await assert.rejects(store.setReaction("Batuhan", 15, 0, "👏"), { code: "SELF" });
  await assert.rejects(store.setReaction("Furkan", 15, 1, "👏"), { code: "LOCKED" });
  await assert.rejects(store.setReaction("Bora", 15, 0, "👏"), { code: "NO_PREDICTION" });
  await assert.rejects(store.setReaction("Furkan", 15, 0, "💩"), { code: "INVALID" });
  await store.setReaction("Furkan", 15, 0, "👏");
  await store.setReaction("Furkan", 15, 0, "🔥");
  r = await store.reactions(15);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { 0: { Furkan: { "🔥": 2, mine: "🔥" } } }, "tek tepki, değişti");
  assert.deepEqual(client.db.reactions.filter((x) => x.reactor === 1), [{ reactor: 1, target: 3, week: 15, idx: 0, emoji: "🔥" }]);
  await store.setReaction("Furkan", 15, 0, null);
  assert.equal(client.db.reactions.filter((x) => x.reactor === 1).length, 0);
  // admin oyuncu değil: tepki veremez
  await store.signOut();
  await store.signIn("admin", "sifre-admin");
  await assert.rejects(store.setReaction("Furkan", 15, 0, "👏"), { code: "FORBIDDEN" });
});

test("supabase (5. tur): ayarlar ve sezon tahmini yüklenir; kilitten önce yalnız kendi; yaz/sil; kilitten sonra LOCKED", async () => {
  let t = NOW;
  const client = createFakeSupabase({ now: () => t });
  seedFixtures(client);
  const store = createSupabaseStore({ client, now: () => t });
  client.db.season_picks.push(
    { season: "2026-27", player_id: 2, question: "champion", teams: ["Fenerbahçe"] },
    { season: "2025-26", player_id: 1, question: "champion", teams: ["Beşiktaş"] },
  );
  await store.signIn("batuhan", "sifre-batuhan");
  let m = await store.load();
  assert.equal(m.settings.seasonLockAt, "2027-01-15T09:00:00.000Z");
  assert.equal(m.settings.relegationCount, 3);
  assert.deepEqual(Object.keys(m.seasonPicks), [], "Bora'nınki gizli; eski sezon atlanır");
  await store.saveSeasonPick("Batuhan", "champion", ["Galatasaray"]);
  await store.saveSeasonPick("Batuhan", "top4", ["Galatasaray", "Fenerbahçe", "Beşiktaş", "Trabzonspor"]);
  assert.deepEqual(client.db.season_picks.find((r) => r.player_id === 1 && r.season === "2026-27" && r.question === "champion").teams, ["Galatasaray"]);
  await assert.rejects(store.saveSeasonPick("Bora", "champion", ["Galatasaray"]), { code: "FORBIDDEN" });
  await assert.rejects(store.saveSeasonPick("Batuhan", "relegated", ["Kocaelispor"]), { code: "INVALID" });
  await store.saveSeasonPick("Batuhan", "top4", null);
  assert.equal(client.db.season_picks.filter((r) => r.player_id === 1 && r.season === "2026-27").length, 1);
  m = await store.load();
  assert.deepEqual([...m.seasonPicks.Batuhan.champion], ["Galatasaray"]);
  // kilit
  t = Date.parse("2027-01-15T09:00:00Z");
  m = await store.load();
  assert.deepEqual([...m.seasonPicks.Bora.champion], ["Fenerbahçe"], "kilitten sonra herkesinki");
  await assert.rejects(store.saveSeasonPick("Batuhan", "champion", ["Göztepe"]), { code: "LOCKED" });
  // sunucu reddi de LOCKED olur (saat farkı)
  t = Date.parse("2027-01-15T08:59:59Z");
  client.db.app_settings.find((r) => r.key === "season_lock_at").value = "2027-01-01T00:00:00Z";
  await assert.rejects(store.saveSeasonPick("Batuhan", "champion", ["Göztepe"]), { code: "LOCKED" });
});

test("supabase (5. tur): admin — cevap, ayar, sonuç kaydı ve uyarılar; oyuncu reddedilir; RPC yoksa boş liste", async () => {
  const { store, client } = setup();
  await store.signIn("furkan", "sifre-furkan");
  await assert.rejects(store.setSeasonAnswer("champion", ["Galatasaray"]), { code: "FORBIDDEN" });
  await assert.rejects(store.setSetting("relegation_count", 4), { code: "FORBIDDEN" });
  await assert.rejects(store.resultLog(), { code: "FORBIDDEN" });
  await store.signOut();
  await store.signIn("admin", "sifre-admin");
  await store.load();
  await store.setSeasonAnswer("champion", ["Galatasaray"]);
  assert.deepEqual(client.db.season_answers, [{ season: "2026-27", question: "champion", teams: ["Galatasaray"] }]);
  await assert.rejects(store.setSeasonAnswer("top4", ["Galatasaray"]), { code: "INVALID" });
  await store.setSetting("season_lock_at", "2027-01-20T18:00:00+03:00");
  assert.deepEqual(client.calls.at(-1), { rpc: "admin_set_setting", args: { p_key: "season_lock_at", p_value: "2027-01-20T15:00:00.000Z" } });
  await assert.rejects(store.setSetting("season_lock_at", "2027-01-20"), { code: "INVALID" });
  await store.setSetting("relegation_count", 4);
  const m = await store.load();
  assert.equal(m.settings.relegationCount, 4);
  assert.equal(m.settings.seasonLockAt, "2027-01-20T15:00:00.000Z");
  assert.deepEqual(m.seasonAnswers.champion, ["Galatasaray"]);
  const log = await store.resultLog(5);
  assert.deepEqual([log[0].week, log[0].old.home, log[0].new.home, log[0].actor], [15, 1, 2, "Admin"]);
  assert.deepEqual(client.calls.at(-1), { rpc: "admin_result_log", args: { p_limit: 5 } });
  assert.deepEqual((await store.resultWarnings()).map((w) => [w.week, w.idx, w.kind]), [[15, 1, "gecikti"]]);
  assert.ok(Math.abs(store.now() - NOW) < 1);
  // 80_season.sql uygulanmamış proje: RPC yok → boş, tablo yok → sezon verisi boş
  const old = createFakeSupabase({ now: () => NOW, game: false });
  seedFixtures(old);
  const s2 = createSupabaseStore({ client: old, now: () => NOW });
  await s2.signIn("admin", "sifre-admin");
  delete old.db.season_picks;
  assert.deepEqual((await s2.load()).seasonPicks, Object.create(null));
});

test("supabase (5. tur): half_freeze görüntüsü oyuncu adlarına çevrilir; bozuksa yok sayılır", () => {
  const players = PLAYERS.map((p) => ({ id: p.id, name: p.name }));
  const snap = { at: "2027-01-22T17:00:00Z", players: {}, robot: { points: 90, exact: 10, outcome: 40 } };
  for (const p of PLAYERS) snap.players[String(p.id)] = { points: 80 + p.id, exact: 9, outcome: 40 };
  let m = buildModel({ players, settings: [{ key: "half_freeze", value: snap }] }).model;
  assert.equal(m.settings.halfFreeze.players.Samet.points, 87);
  assert.equal(m.settings.halfFreeze.at, "2027-01-22T17:00:00.000Z");
  delete snap.players["3"];
  m = buildModel({ players, settings: [{ key: "half_freeze", value: snap }, { key: "season_lock_at", value: "yarın" }, { key: "relegation_count", value: 9 }] }).model;
  assert.equal(m.settings.halfFreeze, undefined);
  assert.equal(m.settings.seasonLockAt, undefined);
  assert.equal(m.settings.relegationCount, undefined);
  const built = buildModel({ players, seasonPicks: [
    { season: "2026-27", player_id: 2, question: "top4", teams: ["Galatasaray"] },   // sayı kuralı sunucuda; liste geçerli
    { season: "2026-27", player_id: 3, question: "champion", teams: ["<img>"] },
    { season: "2026-27", player_id: 4, question: "golkrali", teams: ["Galatasaray"] },
  ] });
  assert.equal(built.bad, 2);
  assert.deepEqual([...built.model.seasonPicks.Bora.top4], ["Galatasaray"]);
});

test("supabase (6–7. tur): goller ve program anı modele gelir (bozuk satır atlanır); pushStatus yalnız admin, RPC yoksa boş", async () => {
  const { model } = buildModel({
    weeks: [{ week: 17, deadline: null, program_at: "2027-01-12T10:00:00+00:00" }, { week: 18, deadline: null, program_at: "bozuk" }],
    goals: [
      { week: 1, idx: 0, minute: 61, team_side: "away", player: "Jesús Ramírez", assist: null, kind: "goal" },
      { week: 1, idx: 0, minute: 53, team_side: "home", player: "Victor Osimhen", assist: "Lucas Torreira", kind: "goal" },
      { week: 1, idx: 0, minute: 70, team_side: "orta", player: "x", kind: "goal" },
      { week: 99, idx: 0, minute: 1, team_side: "home", player: "y", kind: "goal" },
      { week: 2, idx: 3, minute: null, team_side: "home", player: "<img src=x>", assist: "", kind: "own" },
    ],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(model.goals)), {
    1: { 0: [
      { minute: 53, side: "home", player: "Victor Osimhen", assist: "Lucas Torreira", kind: "goal" },
      { minute: 61, side: "away", player: "Jesús Ramírez", assist: null, kind: "goal" },
    ] },
    2: { 3: [{ minute: null, side: "home", player: "<img src=x>", assist: null, kind: "own" }] },
  });
  assert.deepEqual({ ...model.programAt }, { 17: "2027-01-12T10:00:00.000Z" });
  const c = cloneFull(model);
  assert.equal(c.goals[1][0][0].player, "Victor Osimhen");
  assert.equal(c.programAt[17], "2027-01-12T10:00:00.000Z");

  const { store, client } = setup();
  client.rpcHandlers = client.rpcHandlers || {};
  await store.signIn("batuhan", "sifre-batuhan");
  await assert.rejects(store.pushStatus(), { code: "FORBIDDEN" });
  await store.signOut();
  await store.signIn("admin", "sifre-admin");
  assert.deepEqual(await store.pushStatus(), [], "RPC yoksa boş");
  assert.deepEqual(normalizePushStatus([
    { player_id: 2, name: "Bora", linked: true, push: true, reminders: true },
    { player_id: null, name: "Admin", linked: true, push: false, reminders: true },
    { player_id: 1, name: "Batuhan", linked: true, push: false, reminders: false, endpoint: "https://x" },
    { player_id: 9, name: "Mallory", linked: true, push: true },
  ]), [
    { player: "Batuhan", admin: false, linked: true, push: false, reminders: false },
    { player: "Bora", admin: false, linked: true, push: true, reminders: true },
    { player: null, admin: true, linked: true, push: false, reminders: true },
  ]);
});

test("supabase (11. tur): telefon saati yanlışsa sunucu saati (server_now) kilit ve geri sayımda kullanılır; RPC yoksa fark 0", async () => {
  const AFTER_CLOSE = Date.parse("2026-12-13T12:30:00Z");   // 15. hafta 12:00'de kapandı
  const withServer = (phoneNow, serverNow) => {
    const client = createFakeSupabase({ now: () => serverNow });
    seedFixtures(client);
    const orig = client.rpc.bind(client);
    client.rpc = async (name, args) => {
      if (name === "server_now") { client.calls.push({ rpc: name }); return { data: serverNow, error: null }; }
      return orig(name, args);
    };
    return { client, store: createSupabaseStore({ client, now: () => phoneNow, userAgent: "test" }) };
  };
  // telefon geride (hafta açık sanıyor), sunucu kapanmış: depo kilidi sunucu saatiyle → istek atmadan LOCKED
  {
    const { store, client } = withServer(NOW, AFTER_CLOSE);
    await store.signIn("batuhan", "sifre-batuhan");
    await store.load();
    assert.equal(store.now(), AFTER_CLOSE);
    await assert.rejects(store.savePredictions("Batuhan", 15, { 3: { home: 1, away: 0 } }), { code: "LOCKED" });
    assert.equal(client.db.predictions.length, 0);
    await store.load();   // 5 dakika dolmadan yeniden ölçülmez
    assert.equal(client.calls.filter((c) => c.rpc === "server_now").length, 1);
  }
  // telefon ileride (kapandı sanıyor), sunucuya göre açık: yazabilir
  {
    const { store, client } = withServer(AFTER_CLOSE, NOW);
    await store.signIn("batuhan", "sifre-batuhan");
    await store.load();
    assert.equal(store.now(), NOW);
    await store.savePredictions("Batuhan", 15, { 3: { home: 1, away: 0 } });
    assert.equal(client.db.predictions.filter((p) => p.week === 15).length, 1);
  }
  // 1 sn'den küçük fark yok sayılır
  {
    const { store } = withServer(NOW, NOW + 400);
    await store.signIn("batuhan", "sifre-batuhan");
    await store.load();
    assert.equal(store.now(), NOW);
  }
  // SQL henüz uygulanmamış (fonksiyon yok): fark 0, bir daha sorulmaz, yükleme düşmez
  {
    const { store, client } = setup();
    await store.signIn("batuhan", "sifre-batuhan");
    await store.load();
    await store.load();
    assert.equal(store.now(), NOW);
    assert.equal(client.calls.filter((c) => c.rpc === "server_now").length, 1);
  }
});

test("supabase (13. iş): kapanış ayarı tek RPC (close_rule), model hem yerelde hem yeniden yüklemede; oyuncu reddedilir", async () => {
  const { store, client } = setup();
  await store.signIn("furkan", "sifre-furkan");
  await assert.rejects(store.setSetting("close_rule", { close_mode: "mac", close_before_min: 30 }), { code: "FORBIDDEN" });
  await store.signOut();
  await store.signIn("admin", "sifre-admin");
  await store.load();
  await assert.rejects(store.setSetting("close_rule", { close_mode: "maç" }), { code: "INVALID" });
  const before = client.calls.length;
  await store.setSetting("close_rule", { close_mode: "mac", close_before_min: 30 });
  assert.equal(client.calls.length - before, 1, "tek çağrı");
  assert.deepEqual(client.calls.at(-1), { rpc: "admin_set_setting", args: { p_key: "close_rule", p_value: { close_mode: "mac", close_before_min: 30 } } });
  const m = await store.load();
  assert.deepEqual([m.settings.closeMode, m.settings.closeBeforeMin], ["mac", 30]);
  await store.setSetting("close_before_min", 0);
  assert.equal((await store.load()).settings.closeBeforeMin, 0);
});
