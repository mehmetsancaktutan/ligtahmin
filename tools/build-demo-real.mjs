#!/usr/bin/env node
// Demo için gerçek maç programı, sonuçlar ve goller: tools/test/fixtures/tsdb/r1..r34.json (+ arşivdeki gol dosyaları)
// → js/demo-real.js. Ağ yok. Eksik veriyle çalışır (gol arşivi kısmi olabilir); arşiv büyüdükçe yeniden çalıştırılır.
//
//   node tools/build-demo-real.mjs [arşiv klasörü]     (varsayılan: ../../araclar/tsdb-arsiv ya da AKD_TSDB_ARSIV)
//
// Yalnız gerekli alanlar: hafta, maç sırası, başlama (UTC), kesin değil işareti, durum, skor; goller için dakika, taraf,
// oyuncu, asist, tür. Takım adları fikstürden (js/data.js) gelir, dosyada yok.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, DEFAULT_ARCHIVE, seasonMatches, archiveGoals } from "./tsdb-lib.mjs";

export const OUT = join(ROOT, "js", "demo-real.js");
const POSTPONED = new Set(["PST", "CANC", "Match Postponed", "Match Cancelled"]);

/**
 * Verinin "anı": bu andan önce başlayan (kesin saatli, ertelenmemiş) her maçın sonucu veride. Bitmemiş maçların en erken
 * kesin başlama saati; hepsi bittiyse son başlama + 2 saat.
 */
export function dataAt(matches) {
  let open = null, last = null;
  for (const m of matches) {
    const k = Date.parse(m.kickoff ?? "");
    if (!Number.isFinite(k)) continue;
    if (m.finished) { if (last === null || k > last) last = k; continue; }
    if (m.tentative || POSTPONED.has(m.status)) continue;
    if (open === null || k < open) open = k;
  }
  const t = open ?? (last === null ? null : last + 2 * 3600e3);
  return t === null ? null : new Date(t).toISOString();
}

export function buildDemoReal(archive = DEFAULT_ARCHIVE) {
  const matches = seasonMatches();
  const goalsByEvent = archiveGoals(archive);
  const rows = matches.map((m) => [m.week, m.idx, m.kickoff, m.tentative ? 1 : 0, m.status, m.home, m.away]);
  const goals = [];
  let withGoals = 0;
  for (const m of matches) {
    if (!m.finished || !m.eventId || !goalsByEvent.has(m.eventId)) continue;
    const list = goalsByEvent.get(m.eventId);
    if (list.length) withGoals++;
    for (const g of list) goals.push([m.week, m.idx, g.minute, g.side === "home" ? "h" : "a", g.player, g.assist, g.kind]);
  }
  const finished = matches.filter((m) => m.finished).length;
  const at = dataAt(matches);
  const lines = [
    "// js/demo-real.js — tools/build-demo-real.mjs ile ÜRETİLDİ (TheSportsDB arşivinden). Elle değiştirme.",
    `// ${matches.length} maç, ${finished} sonuç; ${withGoals} maçın golleri (ücretsiz katmanda zaman çizelgesi kısmi olabilir).`,
    "// Takım adları js/data.js fikstüründen; burada yalnız saat, durum, skor ve goller.",
    "",
    'export const DEMO_REAL_SEASON = "2026-27";',
    "/** Verinin anı: bu andan önce başlayan (kesin saatli, ertelenmemiş) maçların sonucu veride. */",
    `export const DEMO_REAL_AT = ${JSON.stringify(at)};`,
    "/** [hafta, maç sırası, başlama ISO (UTC) | null, saat kesin değil 0|1, durum | null, ev golü | null, deplasman golü | null] */",
    "export const DEMO_REAL_MATCHES = Object.freeze([",
    ...rows.map((r) => `  ${JSON.stringify(r)},`),
    "]);",
    "/** [hafta, maç sırası, dakika | null, \"h\" | \"a\" (golün yazıldığı taraf), oyuncu, asist | null, \"goal\" | \"penalty\" | \"own\"] */",
    "export const DEMO_REAL_GOALS = Object.freeze([",
    ...goals.map((g) => `  ${JSON.stringify(g)},`),
    "]);",
    "",
  ];
  return { text: lines.join("\n"), matches: matches.length, finished, goals: goals.length, withGoals, at };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const r = buildDemoReal(process.argv[2] || DEFAULT_ARCHIVE);
  writeFileSync(OUT, r.text);
  console.log(`yazıldı: js/demo-real.js (${r.matches} maç, ${r.finished} sonuç, ${r.goals} gol / ${r.withGoals} maç; veri anı ${r.at})`);
}
