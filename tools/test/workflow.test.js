// .github/workflows/uyku-onleme.yml: haftada 2 kez, sır kullanmadan, js/config.js'teki adres ve publishable key ile tek okuma.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as config from "../../js/config.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const yml = readFileSync(join(root, ".github", "workflows", "uyku-onleme.yml"), "utf8");

test("uyku önleme: haftada 2 zamanlama + elle çalıştırma; sır yok; yalnız okuma izni; tek GET", () => {
  const crons = [...yml.matchAll(/- cron: "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(crons.length, 2);
  for (const c of crons) assert.match(c, /^\d+ \d+ \* \* [0-6]$/, c);
  assert.notEqual(crons[0].split(" ")[4], crons[1].split(" ")[4], "farklı günler");
  assert.match(yml, /workflow_dispatch:/);
  assert.ok(!/secrets\./.test(yml), "depo sırrı kullanılmaz");
  assert.match(yml, /permissions:\s*\n\s*contents: read/);
  assert.match(yml, /sb_publishable_/);
  assert.ok(!/sb_secret_|service_role/.test(yml));
  assert.equal((yml.match(/curl /g) || []).length, 1);
  assert.match(yml, /rest\/v1\/teams\?select=name&limit=1/);
  assert.ok(!/-X\s*(POST|PATCH|DELETE|PUT)/.test(yml), "yazma yok");
});

test("uyku önleme: config.js'ten adres ve anahtarı okuyan sed satırları gerçek biçimle çalışır; boşsa boş döner", () => {
  const seds = [...yml.matchAll(/\$\(sed -n '([^']+)' js\/config\.js/g)].map((m) => m[1]);
  assert.equal(seds.length, 2);
  const dir = mkdtempSync(join(tmpdir(), "akd-wf-"));
  try {
    mkdirSync(join(dir, "js"));
    const repoCfg = readFileSync(join(root, "js", "config.js"), "utf8");
    const setVals = (url, key) => repoCfg
      .replace(/^export const SUPABASE_URL = "[^"]*";$/m, `export const SUPABASE_URL = "${url}";`)
      .replace(/^export const SUPABASE_PUBLISHABLE_KEY = "[^"]*";$/m, `export const SUPABASE_PUBLISHABLE_KEY = "${key}";`);
    const cfg = setVals("https://abcd1234.supabase.co", "sb_publishable_ABCdef123456");
    writeFileSync(join(dir, "js", "config.js"), cfg);
    const run = (expr) => execFileSync("sed", ["-n", expr, "js/config.js"], { cwd: dir, encoding: "utf8" }).trim().split("\n")[0];
    assert.equal(run(seds[0]), "https://abcd1234.supabase.co");
    assert.equal(run(seds[1]), "sb_publishable_ABCdef123456");
    // boş config.js: ikisi de boş → istek atılmaz
    writeFileSync(join(dir, "js", "config.js"), setVals("", ""));
    assert.equal(run(seds[0]), "");
    assert.equal(run(seds[1]), "");
    // depodaki config.js: okunan değerler modüldekiyle aynı
    writeFileSync(join(dir, "js", "config.js"), repoCfg);
    assert.equal(run(seds[0]), config.SUPABASE_URL);
    assert.equal(run(seds[1]), config.SUPABASE_PUBLISHABLE_KEY);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
