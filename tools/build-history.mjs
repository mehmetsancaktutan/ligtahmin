#!/usr/bin/env node
// Geçmiş sezonların karşılaşmaları (H2H) → js/data-history.js. Kaynak: TheSportsDB arşivi sezon/<sezon>-r<tur>.json
// (eventsround). Ağ yok; eksik tur/sezon atlanır, arşiv büyüdükçe yeniden çalıştırılır.
//
//   node tools/build-history.mjs [arşiv klasörü]     (varsayılan: ../../araclar/tsdb-arsiv ya da AKD_TSDB_ARSIV)
//
// Yalnız gerekli alanlar: sezon, tarih (İstanbul günü), ev, deplasman, skor. Yalnız İKİ takımı da bu sezon ligde olan
// (TSDB_IDS ile bizim adlara eşlenen) bitmiş maçlar alınır: H2H yalnız bu sezonun takımları arasında sorulur.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, DEFAULT_ARCHIVE, NAME_BY_TSDB, listJson, readJson, tsdbKickoff, tsdbDay, tsdbScore } from "./tsdb-lib.mjs";

export const OUT = join(ROOT, "js", "data-history.js");

/** "2025-2026" → "2025-26" */
const shortSeason = (s) => (/^\d{4}-\d{4}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(7)}` : null);

export function buildHistory(archive = DEFAULT_ARCHIVE) {
  const rows = [];
  const seen = new Set();
  const seasons = new Map();
  for (const f of listJson(join(archive, "sezon"))) {
    const m = /(\d{4}-\d{4})-r\d+\.json$/.exec(f);
    if (!m) continue;
    const season = shortSeason(m[1]);
    const events = readJson(f)?.events;
    if (!season || !Array.isArray(events)) continue;
    for (const ev of events) {
      if (!ev || typeof ev !== "object" || !["FT", "AET", "PEN"].includes(String(ev.strStatus ?? "").trim())) continue;
      const home = NAME_BY_TSDB[ev.idHomeTeam], away = NAME_BY_TSDB[ev.idAwayTeam];
      const hg = tsdbScore(ev.intHomeScore), ag = tsdbScore(ev.intAwayScore);
      if (!home || !away || home === away || hg === null || ag === null) continue;
      const ko = tsdbKickoff(ev);
      const date = ko !== null ? new Date(ko + 3 * 3600e3).toISOString().slice(0, 10) : tsdbDay(ev);
      if (!date) continue;
      const key = String(ev.idEvent || `${season}|${date}|${home}|${away}`);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push([season, date, home, away, hg, ag]);
      seasons.set(season, (seasons.get(season) || 0) + 1);
    }
  }
  rows.sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[2].localeCompare(b[2], "tr")));
  const list = [...seasons.keys()].sort().reverse();
  const text = [
    "// js/data-history.js — tools/build-history.mjs ile TheSportsDB arşivinden ÜRETİLDİ. Elle değiştirme.",
    `// Geçmiş sezonlar: ${list.map((s) => `${s} (${seasons.get(s)} maç)`).join(", ") || "yok"}.`,
    "// Yalnız iki takımı da bu sezon Süper Lig'de olan bitmiş maçlar; takım adları js/data.js'teki adlar.",
    "",
    `export const HISTORY_SEASONS = Object.freeze(${JSON.stringify(list)});`,
    "/** [sezon, tarih (İstanbul günü), ev, deplasman, ev golü, deplasman golü] — en yeniden eskiye */",
    "export const HISTORY_MATCHES = Object.freeze([",
    ...rows.map((r) => `  ${JSON.stringify(r)},`),
    "]);",
    "",
  ].join("\n");
  return { text, matches: rows.length, seasons: list };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const r = buildHistory(process.argv[2] || DEFAULT_ARCHIVE);
  writeFileSync(OUT, r.text);
  console.log(`yazıldı: js/data-history.js (${r.matches} maç; ${r.seasons.join(", ") || "sezon yok"})`);
}
