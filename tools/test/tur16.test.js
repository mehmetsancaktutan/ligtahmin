// 16. iş: hesabı açılmış isim giriş listesinde görünmez; ad yazarak giriş.
import test from "node:test";
import assert from "node:assert/strict";
import { createSupabaseStore } from "../../js/store-supabase.js";
import { loginFromName } from "../../js/ui/login.js";

const client = (res) => {
  const seen = [];
  return { seen, auth: { onAuthStateChange() {} }, from: (t) => ({ select: (c) => { seen.push([t, c]); return { order: async () => res }; } }) };
};

test("openNames: yalnız hesabı açılmamış isimler; user_id istenmez; her seferinde sunucudan (önbelleksiz)", async () => {
  const c = client({ data: [{ name: "Batuhan", claimed: true }, { name: "Bora", claimed: false }, { name: "Yabancı", claimed: false }, { name: "Emre", claimed: false }, { name: "Samet" }], error: null });
  const s = createSupabaseStore({ client: c });
  assert.deepEqual(await s.openNames(), ["Bora", "Emre"], "bilinmeyen durum (claimed yok) sahipsiz sayılmaz");
  await s.openNames();
  assert.deepEqual(c.seen, [["players", "name, claimed"], ["players", "name, claimed"]]);
  await assert.rejects(createSupabaseStore({ client: client({ data: null, error: { code: "42703", message: "column does not exist" } }) }).openNames());
});

test("yazılan ad giriş adına çevrilir: büyük/küçük harf, Türkçe harf, boşluk; tanınmayan ad null", () => {
  for (const x of ["Rıdvan", "RIDVAN", "ridvan ", " Ridvan", "rıdvan"]) assert.equal(loginFromName(x), "ridvan", x);
  for (const x of ["ADMIN", "Admin", "admin"]) assert.equal(loginFromName(x), "admin", x);
  assert.equal(loginFromName("BATUHAN"), "batuhan");
  for (const x of ["", null, "Mehmet", "constructor", "__proto__", "furkan@akd"]) assert.equal(loginFromName(x), null, String(x));
});
