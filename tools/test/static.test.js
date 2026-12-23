// Kaynak denetimi: tarayıcıya giden dosyalarda sır, eski bulut, ham HTML ve beklenmeyen ağ isteği yok.
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import * as config from "../../js/config.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}
const SW = join(root, "sw.js");
const MANIFEST = join(root, "manifest.webmanifest");
const sources = [join(root, "index.html"), SW, MANIFEST, ...files(join(root, "js")), ...files(join(root, "css"))];
const read = (p) => readFileSync(p, "utf8");
const SUPABASE_JS = "../lib/supabase-js-2.120.0.js";
/** npm @supabase/supabase-js@2.120.0 dist/umd/supabase.js (paket sha512 imzası doğrulandı) */
const SUPABASE_JS_SHA256 = "41d8bb734a812c41b876a55beb410fe817b5f3910effa2c0cae5199efdd1e474";

test("tarayıcı dosyalarında sır ve eski bulut yok (sb_secret_, service_role, jsonbin, bcrypt anahtarı)", () => {
  for (const p of sources) {
    const s = read(p);
    assert.ok(!/jsonbin/i.test(s), `${p}: eski bulut adı`);
    assert.ok(!/sb_secret_/i.test(s), `${p}: gizli anahtar öneki`);
    assert.ok(!/service_role/i.test(s), `${p}: service_role`);
    assert.ok(!/X-Master-Key|\$2[aby]\$\d\d\$/.test(s), `${p}: anahtar`);
  }
});

test("ağ isteği yalnız service worker'da (fetch); başka yerde XHR/beacon/socket yok", () => {
  for (const p of sources) {
    const s = read(p);
    if (p !== SW) assert.ok(!/\bfetch\s*\(/.test(s), `${p}: fetch`);
    assert.ok(!/XMLHttpRequest|sendBeacon|new WebSocket|EventSource/.test(s), `${p}: ağ isteği`);
  }
});

test("HTML'e ham metin basılmıyor (innerHTML / insertAdjacentHTML / document.write yok)", () => {
  for (const p of sources.filter((f) => f.endsWith(".js") || f.endsWith(".html"))) {
    const s = read(p);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s), `${p}`);
  }
});

test("dış adres yok (kütüphane ve fontlar yerel); yalnız veritabanının kendi adresi", () => {
  for (const p of sources) {
    for (const m of read(p).matchAll(/https?:\/\/[^\s"'()<>`]+/g)) {
      const url = m[0];
      if (url.startsWith("http://www.w3.org/2000/svg")) continue;
      // index.html: yalnız erken bağlantı (preconnect), veritabanının kökeni
      if (basename(p) === "index.html" && url === config.SUPABASE_URL) continue;
      // config.js'teki adres deseni (supabase.co) yorum/regex olarak geçebilir
      if (basename(p) === "config.js" && /supabase\\?\.co/.test(url)) continue;
      assert.fail(`${p}: beklenmeyen dış adres ${url}`);
    }
  }
});

test("config.js: URL ve anahtar ya ikisi de boş (demo) ya da *.supabase.co + publishable anahtar; supabase-js sürümü sabit", () => {
  const filled = config.SUPABASE_URL !== "" || config.SUPABASE_PUBLISHABLE_KEY !== "";
  if (filled) {
    assert.match(config.SUPABASE_URL, /^https:\/\/[a-z0-9-]+\.supabase\.co$/);
    assert.match(config.SUPABASE_PUBLISHABLE_KEY, /^sb_publishable_[A-Za-z0-9_-]{10,}$/, "yalnız publishable anahtar");
    assert.equal(config.pickMode(), "supabase");
  }
  assert.ok(!/sb_secret_[A-Za-z0-9]|service_role|eyJ[A-Za-z0-9_-]{10,}/.test(read(join(root, "js", "config.js"))), "config.js'te sır yok");
  assert.equal(config.SUPABASE_JS_URL, SUPABASE_JS);
});

test("supabase-js: npm'deki dosyayla birebir aynı (yalnız ilk yorum ve son export satırı eklendi), createClient veriyor", async () => {
  const lines = read(join(root, "lib", basename(SUPABASE_JS))).trimEnd().split("\n");
  assert.equal(lines.pop(), "export const createClient = supabase.createClient;");
  assert.match(lines.shift(), /^\/\* @supabase\/supabase-js 2\.120\.0 .*\*\/$/);
  assert.equal(createHash("sha256").update(lines.join("\n")).digest("hex"), SUPABASE_JS_SHA256);
  const mod = await import(new URL(SUPABASE_JS, new URL("../../js/app.js", import.meta.url)));
  assert.equal(typeof mod.createClient, "function");
});

test("index.html modül olarak yükler, manifest ve ikonlar bağlı; package.json type=module", () => {
  const html = read(join(root, "index.html"));
  assert.match(html, /<script type="module" src="js\/app\.js"><\/script>/);
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/);
  const pkg = JSON.parse(read(join(root, "package.json")));
  assert.equal(pkg.type, "module");
  assert.equal(pkg.private, true);
});

test("manifest: ad, kapsam, standalone, ikon dosyaları var", () => {
  const m = JSON.parse(read(MANIFEST));
  assert.equal(m.name, "Süper Lig Tahmin");
  assert.equal(m.short_name, "Tahmin");
  assert.equal(m.start_url, "./");
  assert.equal(m.scope, "./");
  assert.equal(m.display, "standalone");
  assert.ok(m.theme_color && m.background_color);
  const sizes = m.icons.map((i) => `${i.sizes}:${i.purpose}`);
  assert.ok(sizes.includes("192x192:any") && sizes.includes("512x512:any") && sizes.includes("512x512:maskable"));
  for (const i of m.icons) assert.ok(statSync(join(root, i.src)).size > 1000, i.src);
  assert.ok(statSync(join(root, "icons", "apple-touch-icon.png")).size > 1000);
});

test("sw.js: her push'ta bildirim, tıklayınca aç, yalnız aynı köken önbellek, sürümlü önbellek", () => {
  const s = read(SW);
  assert.match(s, /const VERSION = "[^"]+"/);
  assert.match(s, /addEventListener\("push"[\s\S]*waitUntil\(self\.registration\.showNotification/);
  assert.match(s, /addEventListener\("notificationclick"/);
  assert.match(s, /url\.origin !== self\.location\.origin\) return/);
  assert.match(s, /caches\.delete/);
});
