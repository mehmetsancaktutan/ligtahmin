#!/usr/bin/env node
// Takım bilgisi (stadyum, kuruluş yılı, kısa ad) → js/data-teams.js. Kaynak: TheSportsDB arşivi takim/<tsdb kimliği>.json
// (lookupteam). Ağ yok. Arşivde olmayan takımın alanları null (takım penceresinde satır görünmez); arşiv gelince yeniden çalıştır.
//
//   node tools/build-teams.mjs [arşiv klasörü]     (varsayılan: ../../araclar/tsdb-arsiv ya da AKD_TSDB_ARSIV)
//
// Açıklama, logo adresi gibi alanlar ALINMAZ (dış adres ve uzun metin yok).

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, DEFAULT_ARCHIVE, TSDB_IDS, data, readJson } from "./tsdb-lib.mjs";

export const OUT = join(ROOT, "js", "data-teams.js");

const clean = (v, n) => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s && s.length <= n && !/https?:|www\.|[<>]/i.test(s) ? s : null;
};

export function buildTeams(archive = DEFAULT_ARCHIVE) {
  const out = {};
  let found = 0;
  for (const team of Object.keys(data.CLUBS)) {
    const j = readJson(join(archive, "takim", `${TSDB_IDS[team]}.json`));
    const t = Array.isArray(j?.teams) ? j.teams.find((x) => String(x?.idTeam) === TSDB_IDS[team]) || j.teams[0] : null;
    const year = Number(String(t?.intFormedYear ?? "").trim());
    out[team] = {
      stadium: clean(t?.strStadium, 80),
      founded: Number.isInteger(year) && year >= 1850 && year <= 2030 ? year : null,
      short: clean(t?.strTeamShort, 8),
    };
    if (t) found++;
  }
  const text = [
    "// js/data-teams.js — tools/build-teams.mjs ile TheSportsDB arşivinden ÜRETİLDİ. Elle değiştirme.",
    `// ${found}/${Object.keys(out).length} takımın bilgisi arşivde; olmayanların alanları null (gösterilmez).`,
    "",
    "/** takım → {stadium, founded, short} */",
    "export const TEAM_INFO = Object.freeze({",
    ...Object.entries(out).map(([k, v]) => `  ${JSON.stringify(k)}: Object.freeze(${JSON.stringify(v)}),`),
    "});",
    "",
  ].join("\n");
  return { text, found, total: Object.keys(out).length };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const r = buildTeams(process.argv[2] || DEFAULT_ARCHIVE);
  writeFileSync(OUT, r.text);
  console.log(`yazıldı: js/data-teams.js (${r.found}/${r.total} takım arşivde)`);
}
