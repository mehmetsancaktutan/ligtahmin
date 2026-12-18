// 11. tur: sunucu saati (public.server_now, epoch ms). Site telefon saati farkını bununla düzeltir (js/store-supabase.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIP, freshDb, setupUsers, asUser, asAnon, rejects, one } from "./helpers.js";

test("server_now: giriş yapmış hesap sunucu saatini ms olarak alır; anon çağıramaz", { skip: SKIP }, async () => {
  const db = await freshDb();
  const ids = await setupUsers(db);
  const before = Date.now();
  const r = await asUser(db, ids.Bora, (tx) => one(tx, "select public.server_now() t"));
  const after = Date.now();
  const t = Number(r.t);
  assert.ok(Number.isFinite(t), "sayı");
  assert.ok(t >= before - 2000 && t <= after + 2000, `şimdiye yakın (${t - before} ms)`);
  await rejects(asAnon(db, (tx) => tx.query("select public.server_now()")), /permission denied/);
});
