#!/usr/bin/env node
// Bu sezonun geçmiş golleri (TheSportsDB arşivi) → supabase/85_goals_seed.sql. Ağ yok; eksik arşivle çalışır,
// arşiv büyüdükçe yeniden çalıştırılır (KURULUM.sql'i de yeniden üretmeyi unutma: node tools/build-setup.mjs).
//
//   node tools/build-goals-sql.mjs [arşiv klasörü]     (varsayılan: ../../araclar/tsdb-arsiv ya da AKD_TSDB_ARSIV)
//
// Maç eşlemesi olay kimliğiyle (tools/test/fixtures/tsdb/r*.json → hafta/sıra). tsdb_id = idTimeline: sunucunun sonradan
// çektiği zaman çizelgesi aynı golü ikinci kez yazmaz (on conflict do nothing).

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, DEFAULT_ARCHIVE, seasonMatches, archiveGoals } from "./tsdb-lib.mjs";

export const OUT = join(ROOT, "supabase", "85_goals_seed.sql");

const sqlStr = (s) => (s === null || s === undefined ? "null" : "'" + String(s).replace(/'/g, "''") + "'");

export function buildGoalsSql(archive = DEFAULT_ARCHIVE) {
  const goalsByEvent = archiveGoals(archive);
  const rows = [];
  let matches = 0;
  for (const m of seasonMatches()) {
    if (!m.finished || !m.eventId || !goalsByEvent.has(m.eventId)) continue;
    const list = goalsByEvent.get(m.eventId);
    if (list.length) matches++;
    for (const g of list) {
      const tid = g.tsdbId ?? `x${m.eventId}:${g.minute ?? "-"}:${g.player}`.slice(0, 160);
      rows.push(`  (${m.week}, ${m.idx}, ${g.minute ?? "null"}, ${sqlStr(g.side)}, ${sqlStr(g.player)}, ${sqlStr(g.assist)}, ${sqlStr(g.kind)}, ${sqlStr(tid)})`);
    }
  }
  const out = [
    "-- 85_goals_seed.sql — tools/build-goals-sql.mjs ile TheSportsDB arşivinden ÜRETİLDİ. Elle değiştirme.",
    `-- Bu sezonun geçmiş golleri: ${rows.length} gol, ${matches} maç (ücretsiz katmanda zaman çizelgesi kısmi olabilir).`,
    "-- 85_goals.sql'den sonra. Yeniden çalıştırmak zararsız (var olan gol atlanır).",
    "",
  ];
  if (rows.length) {
    out.push("insert into public.goals (week, idx, minute, team_side, player, assist, kind, tsdb_id) values");
    out.push(rows.join(",\n"));
    out.push("on conflict (tsdb_id) do nothing;");
  } else {
    out.push("-- (arşivde gol yok)");
  }
  out.push("");
  return { text: out.join("\n"), goals: rows.length, matches };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const r = buildGoalsSql(process.argv[2] || DEFAULT_ARCHIVE);
  writeFileSync(OUT, r.text);
  console.log(`yazıldı: supabase/85_goals_seed.sql (${r.goals} gol, ${r.matches} maç)`);
}
