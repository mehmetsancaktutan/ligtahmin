// 11. tur (Mehmet, 18 Ara): genel kontrol — telefona kurulum, çevrimdışı açılış, her telefonda aynı görünüm, bug avı.
// Kaynak denetimi: sw önbellek listesi, manifest kimliği, bildirim rozeti, açılış bekçisi, eski iOS yedekleri, saat farkı.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CLUBS } from "../../js/data.js";
import { withTimeout } from "../../js/util.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const sw = read("sw.js");
const listOf = (name) => {
  const m = sw.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
  assert.ok(m, name);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
};

test("sw.js: açılış için gereken bütün dosyalar kurulumda önbelleğe girer (js/, js/ui/, css/, ikonlar); listede olmayan dosya yok", () => {
  const shell = listOf("SHELL");
  const want = [
    "./", "./index.html", "./manifest.webmanifest",
    ...readdirSync(join(ROOT, "css")).filter((f) => f.endsWith(".css")).map((f) => `./css/${f}`),
    ...readdirSync(join(ROOT, "js")).filter((f) => f.endsWith(".js")).map((f) => `./js/${f}`),
    ...readdirSync(join(ROOT, "js", "ui")).filter((f) => f.endsWith(".js")).map((f) => `./js/ui/${f}`),
    ...readdirSync(join(ROOT, "lib")).filter((f) => f.endsWith(".js")).map((f) => `./lib/${f}`),
    ...readdirSync(join(ROOT, "fonts")).filter((f) => f.endsWith(".woff2")).map((f) => `./fonts/${f}`),
    ...readdirSync(join(ROOT, "icons")).filter((f) => f.endsWith(".png")).map((f) => `./icons/${f}`),
  ];
  assert.deepEqual([...shell].sort(), [...new Set(want)].sort());
  for (const p of shell.filter((x) => x !== "./")) assert.ok(existsSync(join(ROOT, p)), p);   // GitHub Pages büyük/küçük harfe duyarlı
  // kurulum hepsini birden ister, HTTP önbelleğini atlar; biri inmezse kurulum düşer (eski sürüm tam önbelleğiyle kalır)
  assert.match(sw, /c\.addAll\(SHELL\.map\(fresh\)\)/);
  assert.match(sw, /new Request\(u, \{ cache: "reload" \}\)/);
  assert.doesNotMatch(sw, /\.catch\(\(\) => \{ \/\* çevrimdışı kurulum/);
});

test("sw.js: takım logoları ayrı ve kurulumu bekletmeden; js/data.js'teki her logo listede ve dosyası var", () => {
  const logos = listOf("LOGOS");
  const used = [...new Set(Object.values(CLUBS).map((c) => c.logo).filter(Boolean))].map((f) => `./${f}`);
  assert.deepEqual([...logos].sort(), used.sort());
  for (const p of logos) assert.ok(existsSync(join(ROOT, p)), p);
});

test("manifest: id yok (start_url'den türer; './' kökene çözülüp aynı github.io'daki başka uygulamayla çakışıyordu)", () => {
  const m = JSON.parse(read("manifest.webmanifest"));
  assert.equal("id" in m, false);
  assert.equal(m.start_url, "./");
});

/** PNG'nin RGBA piksellerinden saydam olanların oranı (yalnız 8 bit RGBA, filtresiz satırlar dahil hepsi çözülür). */
function alphaStats(buf) {
  let i = 8; let w = 0; let h = 0; let type = 0; const idat = [];
  while (i < buf.length) {
    const len = buf.readUInt32BE(i); const t = buf.toString("ascii", i + 4, i + 8);
    if (t === "IHDR") { w = buf.readUInt32BE(i + 8); h = buf.readUInt32BE(i + 12); type = buf[i + 17]; }
    if (t === "IDAT") idat.push(buf.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  assert.equal(type, 6, "RGBA");
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * 4;
  const prev = Buffer.alloc(stride); const cur = Buffer.alloc(stride);
  let clear = 0; let colored = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x]; const a = x >= 4 ? cur[x - 4] : 0; const b = prev[x]; const c = x >= 4 ? prev[x - 4] : 0;
      const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
      cur[x] = (v + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
    }
    for (let x = 0; x < w; x++) {
      if (cur[x * 4 + 3] === 0) clear++;
      if (cur[x * 4 + 3] > 0 && (cur[x * 4] < 250 || cur[x * 4 + 1] < 250 || cur[x * 4 + 2] < 250)) colored++;
    }
    cur.copy(prev);
  }
  return { w, h, clear: clear / (w * h), colored };
}

test("bildirim rozeti: Android yalnız saydamlığı kullanır — 96×96, saydam zemin, tek renk (beyaz); push işleyicisi onu kullanır", () => {
  const s = alphaStats(readFileSync(join(ROOT, "icons", "badge-96.png")));
  assert.equal(s.w, 96); assert.equal(s.h, 96);
  assert.ok(s.clear > 0.2 && s.clear < 0.8, `saydam oran ${s.clear}`);
  assert.equal(s.colored, 0, "yalnız beyaz");
  assert.match(sw, /badge: "\.\/icons\/badge-96\.png"/);
  assert.match(sw, /icon: "\.\/icons\/icon-192\.png"/);
});

test("index.html açılış bekçisi: modül inemezse 'Tekrar dene'; app.js açılınca bekçi susar; ham HTML yok", () => {
  const html = read("index.html");
  const guard = html.slice(html.indexOf("<script>"), html.indexOf("</script>"));
  assert.match(guard, /addEventListener\("error"[\s\S]*tagName === "SCRIPT"[\s\S]*, true\)/);
  assert.match(guard, /setTimeout\(fail, 15000\)/);
  assert.match(guard, /Tekrar dene/);
  assert.ok(html.indexOf("<script>") < html.indexOf('<script type="module" src="js/app.js"></script>'), "bekçi modülden önce");
  assert.match(read("js/app.js"), /globalThis\.__akdBoot = true/);
});

test("eski iOS: color-mix yok (var() içeren bildirim eski Safari'de yedeğe değil başlangıç değerine düşer); dvh @supports içinde; appearance önekli; .input 16 px", () => {
  const css = read("css/app.css");
  assert.doesNotMatch(css, /color-mix\(/);
  // env()/var() içeren dvh satırı ayrıştırmada düşmez: yalnız @supports içinde olmalı
  for (const m of css.matchAll(/calc\(100dvh[^;]*(env|var)\(/g)) {
    const before = css.slice(0, m.index);
    assert.ok(before.lastIndexOf("@supports (height: 100dvh)") > before.lastIndexOf("}\n}"), `@supports dışında: ${m[0].slice(0, 40)}`);
  }
  assert.match(css, /\.modal \{[^}]*max-height: calc\(100vh - 24px/);
  for (const m of css.matchAll(/(^|[;\s])appearance: none/g)) {
    assert.match(css.slice(Math.max(0, m.index - 30), m.index + 1), /-webkit-appearance: none;\s*$/);
  }
  assert.match(css, /\.input \{[^}]*font-size: 16px/);
});

test("dar ekran: geri sayım çipi satır kırar; grafik başlığı düğmelerin altında kalmaz; 310 px altında ad '…' ile kısalır", () => {
  const css = read("css/app.css");
  assert.match(css, /\.wk-status \.chip \{[^}]*max-width: 100%/);
  assert.match(css, /\.viz-head \{[^}]*flex-wrap: wrap/);
  assert.match(css, /\.viz-head \.panel-title \{[^}]*min-width: min-content/);
  assert.match(css, /@media \(max-width: 310px\) \{\s*\.team-name \{[^}]*text-overflow: ellipsis/);
  // dar ekran kuralları dosyanın sonunda (aynı seçicili önceki kuralları ezsin)
  assert.ok(css.lastIndexOf(".fx {") > css.indexOf("@media (max-width: 340px) {\n  .team-name"), "fx kuralı sonda");
  assert.match(css, /\.jlink \{ min-height: 44px/);
});

test("app.js: kilit geçişinde Supabase yeniden okunur; sw güncellemesi ve yeni sürümde güvenli yenileme; joker çift dokunuş; kayıt ile okuma ayrı", () => {
  const app = read("js/app.js");
  const tick = app.slice(app.indexOf("function tick()"), app.indexOf("// ---------- Yeni sürüm"));
  assert.match(tick, /scheduleReload\(2000\)/);
  assert.match(app, /updateServiceWorker\(\)/);
  assert.match(app, /if \(!hadController\) \{ hadController = true; return; \}/);
  assert.match(app, /const busy = isDirty\(\) \|\| state\.needLogin/);
  assert.match(app, /if \(Date\.now\(\) - loadedAt < 60000\) return;/);
  assert.match(app, /const serverOnly = reloaded &&/);
  assert.match(app, /if \(jokerBusy \|\| Date\.now\(\) - jokerAt < 450\) return;/);
  assert.match(app, /try \{ state\.model = await state\.store\.load\(\); \} catch \{ fresh = false; \}/);
  assert.match(app, /const online = \(\) => state\.netOk;/);
  assert.match(read("js/push.js"), /registration\.update\(\)/);
});

test("withTimeout: süre dolunca TIMEOUT; zamanında biterse sonucu verir", async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 50), 7);
  await assert.rejects(withTimeout(new Promise(() => {}), 20, "yavaş"), { code: "TIMEOUT", message: "yavaş" });
});

test("SQL: server_now yalnız giriş yapmış hesaba; KURULUM.sql'de ve kilit bölümünde", () => {
  const schema = read("supabase/00_schema.sql");
  const lock = schema.slice(schema.indexOf("-- ======== KİLİT (6. tur;"), schema.indexOf("-- ======== KİLİT SONU ========"));
  assert.match(lock, /create or replace function public\.server_now\(\) returns double precision/);
  assert.match(lock, /revoke all on function public\.server_now\(\) from public, anon, authenticated;/);
  assert.match(lock, /grant execute on function public\.server_now\(\) to authenticated;/);
  assert.match(read("supabase/KURULUM.sql"), /function public\.server_now\(\)/);
  assert.match(read("js/store-supabase.js"), /client\.rpc\("server_now"\)/);
});

test("iPhone kurulum yönergesi: uygulama içi tarayıcıdaysa önce Safari'de aç", () => {
  assert.match(read("js/ui/settings.js"), /Instagram ya da WhatsApp içinde açtıysan önce/);
});
