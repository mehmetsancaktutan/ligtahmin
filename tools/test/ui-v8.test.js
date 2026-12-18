// 8–9. tur arayüzü: tek tarz (Gece), göster/gizle düğmesi yok, Puan > Haftalar (ısı + matris + kart çipleri), iki katlı puan
// satırı, çok yönlü Karşılaştır. DOM'suz parçalar ve kaynak denetimi (statik).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PLAYERS } from "../../js/data.js";
import { createDemoStore } from "../../js/store-demo.js";
import { seasonTable } from "../../js/scoring.js";
import * as S from "../../js/stats.js";
import { heatStep, cellLabel, summaryText, shortP } from "../../js/ui/history.js";
import { rowFacts } from "../../js/ui/standings.js";
import { cardValue } from "../../js/ui/h2h.js";
import * as settings from "../../js/ui/settings.js";
import { SHARE_COLORS } from "../../js/ui/share.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
const uiFiles = () => ["js/app.js", ...readdirSync(join(ROOT, "js/ui")).filter((f) => f.endsWith(".js")).map((f) => `js/ui/${f}`)];
const at = (iso) => Date.parse(iso);
const KAPALI = at("2026-12-12T13:30:00+03:00");

test("8. tur: yalnız Gece — kupon/saha tarzı, tarz düğmesi ve tarz seçici yok; eski tercih okunmaz, silinir", () => {
  for (const css of ["css/themes.css", "css/app.css"]) {
    const src = read(css);
    assert.doesNotMatch(src, /data-theme="(kupon|saha)"/, css);
    assert.doesNotMatch(src, /\.theme-(open|grid|card|swatch)|\.sw-(kupon|saha)/, css);
  }
  assert.equal(settings.THEMES, undefined);
  assert.equal(settings.openThemePicker, undefined);
  const app = read("js/app.js");
  assert.doesNotMatch(stripComments(app), /themeBtn|openThemePicker|setTheme\(/);
  assert.match(app, /prefs\.remove\(OLD_THEME_KEY\)/, "eski akd-theme tercihi silinir");
  const html = read("index.html");
  assert.match(html, /<html lang="tr" data-theme="gece">/);
  assert.doesNotMatch(html, /akd-theme/, "ilk boyamadan önce tarz okuyan betik yok");
  assert.equal(SHARE_COLORS.bg, "#1a0a20", "paylaş kartı yalnız Gece renkleri");
  assert.doesNotMatch(read("sw.js"), /const VERSION = "tahmin-v7-2"/, "sw.js sürümü artırıldı");
});

test("9. tur A/E: arayüzde göster/gizle düğmesi metni yok (Daha fazla · Daha az · Tümü ( · Tüm fikstür · Geçmiş karşılaşmalar)", () => {
  const bad = /Daha fazla|Daha az|Tümü \(|Tümü\b|Tüm fikstür|Geçmiş karşılaşmalar|moreBtn|moreBlocks|more-btn|sheet-more/;
  for (const f of uiFiles()) assert.doesNotMatch(stripComments(read(f)), bad, f);
  assert.doesNotMatch(read("css/app.css"), /\.more-btn|\.sheet-more|\.h2h-more/);
});

test("9. tur E: eksik gol listesi gösterilmez (matchGoals.complete false → goalList null)", () => {
  const src = stripComments(read("js/ui/lig.js"));
  assert.match(src, /if \(!g \|\| !g\.complete\) return null;/);
});

test("ısı tablosu basamağı: tek renk sıralı skala 1..6; eşit değerlerde orta basamak; değer yoksa 0", () => {
  assert.equal(heatStep(0, 0, 14), 1);
  assert.equal(heatStep(14, 0, 14), 6);
  assert.equal(heatStep(7, 0, 14), 4);
  assert.equal(heatStep(5, 5, 5), 3);
  assert.equal(heatStep(null, 0, 10), 0);
  const steps = [0, 2, 4, 6, 8, 10, 12, 14].map((p) => heatStep(p, 0, 14));
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i] >= steps[i - 1], "monoton");
  const themes = read("css/themes.css");
  for (let k = 1; k <= 6; k++) assert.match(themes, new RegExp(`--heat-${k}: #[0-9a-f]{6}`), `--heat-${k}`);
});

test("hafta matrisi ve kart çipleri: metinler motordan; kapanmamış hafta gösterilmez", async () => {
  const model = await createDemoStore({ storage: null, now: () => KAPALI, search: "" }).load();
  const m = S.weekMatrix(model, 14, KAPALI);
  assert.ok(m);
  const sum = summaryText(m.summary);
  assert.match(sum, /^Birinci: /);
  assert.ok(sum.includes(`${m.summary.winners.join(", ")} ${m.summary.winnerPoints}`));
  if (m.summary.mostKnown) assert.ok(sum.includes(`en çok tutturulan maç: ${m.summary.mostKnown.label}`));
  const cell = m.rows[0].cells[0];
  const label = cellLabel(cell);
  assert.ok(label.startsWith(`${cell.player}: `));
  if (cell.points !== null) assert.ok(label.includes(`${cell.points} puan`));
  assert.equal(cellLabel({ player: "Bora", pred: null, text: "—", kind: "none", points: 0, joker: false, mult: 1 }), "Bora: tahmin yok, 0 puan");
  assert.equal(cellLabel({ player: "Sen", pred: { home: 2, away: 1 }, text: "2-1", kind: "exact", points: 6, joker: true, mult: 2 }), "Sen: 2-1, tam skor, 6 puan, joker ×2");
  // 16. hafta 12 Ara'da açık: matris yok, kart çipi yok (gizlilik)
  assert.equal(S.weekMatrix(model, 16, KAPALI), null);
  assert.equal(S.matchPicks(model, 16, 0, KAPALI, "Batuhan"), null);
  const picks = S.matchPicks(model, 15, 0, KAPALI, "Emre");
  assert.equal(picks.cells[0].player, "Emre", "kendi çipin önde");
  assert.equal(picks.cells.length, PLAYERS.length);
  assert.deepEqual(PLAYERS.map(shortP), ["Bat", "Bor", "Fur", "Ahm", "Rıd", "Emr", "Sam"]);
});

test("puan satırı 2. kat: tam · taraf · tahminsiz · ort · joker katkısı (> 0 ise) motordan", async () => {
  const model = await createDemoStore({ storage: null, now: () => KAPALI, search: "" }).load();
  const view = S.standingsView(model, seasonTable(model), "puan");
  for (const r of view.rows) {
    const f = rowFacts(r, { joker: view.jokerActive });
    assert.deepEqual(f.slice(0, 3).map((x) => x.v), [String(r.exact), String(r.outcome), String(r.missed)]);
    assert.equal(f[3].v, r.avgWeek === null ? "–" : r.avgWeek.toFixed(1).replace(".", ","));
    assert.equal(f.some((x) => x.k === "joker"), !!(view.jokerActive && r.jokerExtra), r.player);
    assert.ok(Number.isInteger(r.move));
  }
  assert.deepEqual(rowFacts({ exact: 2, outcome: 5, missed: 1, avgWeek: 4.25, jokerExtra: 3 }).map((x) => `${x.k}:${x.v}`),
    ["tam:2", "taraf:5", "tahminsiz:1", "ort:4,3", "joker:+3"]);
});

test("Karşılaştır karnesi: değer biçimleri (tam %, en iyi hafta, joker, iyimserlik, 1/X/2)", async () => {
  assert.deepEqual(cardValue("exact", { count: 12, pct: 9 }), { main: "12", sub: "%9" });
  assert.deepEqual(cardValue("sidePct", 54), { main: "%54" });
  assert.deepEqual(cardValue("avgWeek", 6.27), { main: "6,3" });
  assert.deepEqual(cardValue("bestWeek", { week: 3, points: 10 }), { main: "10", sub: "3. hafta" });
  assert.deepEqual(cardValue("bestWeek", null), { main: "–" });
  assert.deepEqual(cardValue("joker", { used: 2, hits: 1, extra: 4 }), { main: "+4", sub: "2 kez · 1 tuttu" });
  assert.deepEqual(cardValue("joker", { used: 0, hits: 0, extra: 0 }), { main: "–", sub: "kullanmadı" });
  assert.deepEqual(cardValue("optimism", { matches: 5, predGoals: 2.3, actualGoals: 2.9 }), { main: "2,3", sub: "gerçek 2,9" });
  const bias = cardValue("bias", { matches: 10, counts: { home: 5, draw: 2, away: 3 }, rates: { home: 0.5, draw: 0.2, away: 0.3 } });
  assert.equal(bias.main, "%50 · %20 · %30");
  assert.deepEqual(bias.bar, { home: 5, draw: 2, away: 3 });
  // demo: compareDetail'in her karne satırı biçimlenir (boş/NaN yok)
  const model = await createDemoStore({ storage: null, now: () => KAPALI, search: "" }).load();
  const cd = S.compareDetail(model, "Batuhan", "Bora", KAPALI);
  for (const row of cd.card) for (const side of ["a", "b"]) {
    const v = cardValue(row.key, row[side]);
    assert.ok(typeof v.main === "string" && v.main.length && !/NaN|undefined|null/.test(v.main + (v.sub || "")), `${row.key}.${side}`);
  }
});
