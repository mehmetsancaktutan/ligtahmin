// 10. tur (Mehmet, 14 Ara): derbiye joker konmaz — derbi zaten ×2, joker yalnız derbi olmayan maça, ×4 yok.
// Kurallar metni, kaynak denetimi (arayüz, SQL, bildirim) ve sw.js sürümü. Motor testleri game/history/stats-extra'da.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { rulesList } from "../../js/ui/settings.js";
import { JOKER_DERBY_MESSAGE } from "../../js/lock.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const list = (dir, ext) => readdirSync(join(ROOT, dir), { recursive: true })
  .filter((f) => typeof f === "string" && f.endsWith(ext)).map((f) => `${dir}/${f}`);

test("Kurallar: derbi ×2 · joker konmaz; joker haftada 1 maç ×2 (derbi hariç)", () => {
  const rows = Object.fromEntries(rulesList({ settings: { rulesFromWeek: 16 } }));
  assert.equal(rows.Derbi, "GS, FB, BJK, TS arasında ×2 · joker konmaz");
  assert.equal(rows.Joker, "Haftada 1 maç ×2 (derbi hariç)");
  const off = Object.fromEntries(rulesList({ settings: { rulesFromWeek: 99 } }));
  assert.equal(off.Derbi, undefined, "kurallar kapalıyken satır yok");
  assert.equal(JOKER_DERBY_MESSAGE, "Derbi zaten ×2, joker konmaz.");
});

test("×4 izi yok: arayüz, stil, SQL, bildirim ve demo kaynaklarında '×4', 'x4', 'jokerle ×', '4 katı' geçmez", () => {
  const files = [
    ...list("js", ".js"), ...list("css", ".css"), "index.html", "sw.js",
    ...list("supabase", ".sql"), ...list("supabase/functions", ".ts"),
  ].filter((f) => !f.endsWith("_test.ts"));
  for (const f of files) {
    const src = read(f);
    for (const re of [/×\s?4(?!\d)/, /\bx4\b/i, /jokerle ×/, /4 katı/]) assert.doesNotMatch(src, re, `${f}: ${re}`);
  }
});

test("Tahmin kartı: derbide joker düğmesi yok, yerinde derbi kalkanı ×2; görünen joker derbide null", () => {
  const src = read("js/ui/predict.js");
  assert.match(src, /const isJoker = ctx\.joker === idx && !derby;/);
  assert.match(src, /if \(derby\) \{\s*side\.append\(multTag\(true, false, true\)\);\s*\} else if \(ctx\.jokerOpen/);
  assert.match(src, /return j !== null && isDerbyMatch\(state\.model, week, j\) \? null : j;/);
  assert.match(read("css/app.css"), /\.match-mine \.tag-derby-x \{/);
});

test("SQL: derbiye joker yazılamaz (politika + tetik), görünümler derbide joker çarpmaz; bildirim aynı kural", () => {
  const game = read("supabase/70_game.sql");
  assert.match(game, /create or replace function public\.joker_on_derby\(p_week smallint, p_idx smallint\)/);
  assert.equal((game.match(/and not public\.joker_on_derby\(week, idx\)/g) || []).length, 2, "insert + update with check");
  assert.match(game, /if public\.joker_on_derby\(new\.week, new\.idx\) then/);
  assert.match(game, /j\.idx = p\.idx and not public\.is_derby\(f\.home, f\.away\) then 2 else 1 end as jm/);
  assert.match(read("supabase/80_season.sql"), /j\.idx = p\.idx and r\.dm = 1 then 2 else 1 end/);
  const setup = read("supabase/KURULUM.sql");
  assert.match(setup, /public\.joker_on_derby/, "KURULUM.sql yeniden üretildi");
  const logic = read("supabase/functions/bildirim/logic.ts");
  assert.match(logic, /const mult = derby\.has\(idx\) \? 2 : joker\.get\(pl\.id\) === idx \? 2 : 1;/);
  assert.match(logic, /const jokerOpen = open\.some\(\(f\) => !isDerby\(f\.home, f\.away\)\);/);
});

test("sw.js sürümü 10. tur için artırıldı (sonraki turlarda daha da artar)", () => {
  const sw = read("sw.js");
  assert.doesNotMatch(sw, /const VERSION = "tahmin-v9-2"/);
  const m = sw.match(/const VERSION = "tahmin-v(\d+)-(\d+)"/);
  assert.ok(m && (Number(m[1]) > 10 || (Number(m[1]) === 10 && Number(m[2]) >= 2)), "sürüm en az v10-2");
});
