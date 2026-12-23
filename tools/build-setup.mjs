#!/usr/bin/env node
// Supabase kurulum dosyalarını üretir. Ağ yok, paket yok.
//
//   node tools/build-setup.mjs https://<proje-ref>.supabase.co [hafta]   -> supabase/KURULUM.sql
//   node tools/build-setup.mjs seed                                      -> supabase/10_seed.sql (js/data.js'ten)
//   node tools/build-setup.mjs oyun [hafta]                              -> 70_game + 70_reactions, doldurulmuş, ekrana
//                                                                           (kurulu projeye 4. tur güncellemesi; tek işlem)
//   node tools/build-setup.mjs sezon https://<proje-ref>.supabase.co     -> 40_cron + 80_season, doldurulmuş, ekrana
//                                                                           (kurulu projeye 5. tur güncellemesi; tek işlem)
//   node tools/build-setup.mjs tur7 https://<proje-ref>.supabase.co      -> 00_schema KİLİT bölümü + 20_sync + 30_push + 40_cron
//                                                                           + 80_season + 85_goals + 85_goals_seed, ekrana
//                                                                           (kurulu projeye 6–7. tur güncellemesi: haftalık kilit,
//                                                                           bildirim kademeleri, program, goller; tek işlem)
//   node tools/build-setup.mjs tur14                                     -> supabase/update-14.sql: 00_schema KİLİT ve TAHMİN YAZMA
//                                                                           bölümleri + 20_sync + 70_game + 80_season + 90_admin
//                                                                           (kurulu projeye 14. iş güncellemesi: admin yetkileri;
//                                                                           tek işlem, yeniden çalıştırılabilir)
//   supabase/update-13.sql canlıya uygulandı; olduğu gibi durur, yeniden üretilmez.
//
// KURULUM.sql = 00_schema + 10_seed + 20_sync + 30_push + 40_cron + 50_admin + 60_invite + 70_game + 70_reactions + 80_season
// + 85_goals + 85_goals_seed + 90_admin, tek işlemde (begin/commit). 85_goals_seed.sql tools/build-goals-sql.mjs ile üretilir. 40_cron.sql içindeki {{PROJECT_URL}} verilen adresle, 70_game.sql içindeki
// {{RULES_FROM_WEEK}} joker/derbi kurallarının başlayacağı haftayla (varsayılan 16; 99 = kapalı) doldurulur.
// Supabase SQL Editor'e yapıştırılıp boş projede bir kez çalıştırılır.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUPA = join(ROOT, "supabase");

export const PARTS = ["00_schema.sql", "10_seed.sql", "20_sync.sql", "30_push.sql", "40_cron.sql", "50_admin.sql", "60_invite.sql",
  "70_game.sql", "70_reactions.sql", "80_season.sql", "85_goals.sql", "85_goals_seed.sql", "90_admin.sql"];
export const GAME_PARTS = ["70_game.sql", "70_reactions.sql"];
/** 5. tur güncellemesi: sync_tick devre dondurmayı çağırsın diye 40_cron da yeniden uygulanır (cron işleri aynı adla güncellenir). */
export const SEASON_PARTS = ["40_cron.sql", "80_season.sql"];
/** 6–7. tur güncellemesi: "00_schema.sql#KİLİT" 00_schema'nın işaretli (yeniden çalıştırılabilir) kilit bölümüdür. */
export const TUR7_PARTS = ["00_schema.sql#KİLİT", "20_sync.sql", "30_push.sql", "40_cron.sql", "80_season.sql", "85_goals.sql",
  "85_goals_seed.sql"];
export const LOCK_START = "-- ======== KİLİT (6. tur;";
export const LOCK_END = "-- ======== KİLİT SONU ========";
export const WRITE_START = "-- ======== TAHMİN YAZMA (yeniden çalıştırılabilir";
export const WRITE_END = "-- ======== TAHMİN YAZMA SONU ========";
/**
 * 14. iş güncellemesi. 70_game ayar varsayılanını ezmez (on conflict do nothing); admin_set_setting'in eski halini kurduğu için
 * 80_season ondan SONRA gelir (güncel admin_set_setting ve freeze_half orada).
 */
export const TUR14_PARTS = ["00_schema.sql#KİLİT", "00_schema.sql#TAHMİN YAZMA", "20_sync.sql", "70_game.sql", "80_season.sql", "90_admin.sql"];
export const EXAMPLE_URL = "https://ornek-proje.supabase.co";
export const DEFAULT_RULES_FROM_WEEK = 16;
const RULES_LINE = "-- Joker/derbi kurallarının başladığı hafta: ";

// Bölüm işaretleri: testler 40_cron bölümünü bunlarla ayırır (PGlite'ta pg_cron/pg_net yok).
export const partStart = (name) => `-- ======== BAŞLA ${name} ========`;
export const partEnd = (name) => `-- ======== BİTTİ ${name} ========`;

/** Proje adresini doğrular ve sondaki "/" işaretini atar. SQL dizgesine girdiği için tırnak, boşluk vb. yasak. */
export function normalizeProjectUrl(url) {
  const u = String(url ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(u)) {
    throw new Error(`Geçersiz proje adresi: ${JSON.stringify(url)} (ör. https://abcd1234.supabase.co)`);
  }
  return u;
}

const sqlStr = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/** Joker/derbi başlangıç haftası: 1..99 tam sayı (99 = kapalı). */
export function normalizeRulesFromWeek(v) {
  const n = typeof v === "string" && /^\d{1,2}$/.test(v.trim()) ? Number(v.trim()) : v;
  if (!Number.isInteger(n) || n < 1 || n > 99) throw new Error(`Geçersiz kural haftası: ${JSON.stringify(v)} (1-99; 99 = kapalı)`);
  return n;
}

/** Bir parçanın yer tutucularını doldurur. */
function fillPart(name, text, url, rules) {
  if (name === "40_cron.sql") {
    if (!text.includes("{{PROJECT_URL}}")) throw new Error("40_cron.sql içinde {{PROJECT_URL}} yok");
    text = text.split("{{PROJECT_URL}}").join(url);
  }
  if (name === "70_game.sql") {
    if (!text.includes("{{RULES_FROM_WEEK}}")) throw new Error("70_game.sql içinde {{RULES_FROM_WEEK}} yok");
    text = text.split("{{RULES_FROM_WEEK}}").join(String(rules));
  }
  if (/\{\{[A-Z_]+\}\}/.test(text)) throw new Error(`${name}: doldurulmamış yer tutucu`);
  if (/^\s*(begin|commit|rollback)\s*;/im.test(text)) throw new Error(`${name}: begin/commit içermemeli`);
  return text;
}

// TheSportsDB takım kimlikleri (TheSportsDB adı farklıysa yorumda).
export const TSDB_IDS = Object.freeze({
  "Corendon Alanyaspor": "135676",      // Alanyaspor
  "Amed Sportif Faaliyetler": "138959", // Amed
  "Beşiktaş": "133794",
  "Erzurumspor FK": "134272",           // Erzurumspor
  "Eyüpspor": "138977",
  "Fenerbahçe": "133807",
  "Galatasaray": "133804",
  "Gaziantep FK": "138092",             // Gaziantep
  "Gençlerbirliği": "133798",
  "Göztepe": "135891",
  "Kasımpaşa": "133834",
  "Kocaelispor": "133870",
  "Konyaspor": "133835",
  "Çaykur Rizespor": "133885",          // Rizespor
  "Samsunspor": "133797",
  "Trabzonspor": "133796",
  "Arca Çorum FK": "138951",            // Çorum
  "İstanbul Başakşehir": "134589",
});

// Oyuncular: id, ad, giriş adı (e-posta: <login>@akd.example.com).
export const PLAYER_ROWS = Object.freeze([
  [1, "Batuhan", "batuhan"], [2, "Bora", "bora"], [3, "Furkan", "furkan"], [4, "Ahmet", "ahmet"],
  [5, "Rıdvan", "ridvan"], [6, "Emre", "emre"], [7, "Samet", "samet"],
]);

/** 10_seed.sql metnini js/data.js'ten üretir (elle yazılmaz). */
export async function buildSeed() {
  const data = await import(pathToFileURL(join(ROOT, "js", "data.js")).href);
  const { CLUBS, FIXTURES, PLAYER_TEAM, WEEKS, MATCHES_PER_WEEK } = data;
  const out = [];
  out.push("-- 10_seed.sql — tools/build-setup.mjs seed ile js/data.js'ten ÜRETİLDİ. Elle değiştirme.");
  out.push("-- Takımlar, oyuncular, 34 hafta ve 306 maç (eski sitenin FIXTURES_BY_WEEK listesi birebir).");
  out.push("");
  out.push("insert into public.teams (name, short, tsdb_id, logo) values");
  const teams = Object.keys(CLUBS);
  for (const t of teams) if (!TSDB_IDS[t]) throw new Error(`TheSportsDB kimliği yok: ${t}`);
  if (teams.length !== Object.keys(TSDB_IDS).length) throw new Error("Takım listesi TSDB_IDS ile uyuşmuyor");
  out.push(teams.map((t) => `  (${sqlStr(t)}, ${sqlStr(CLUBS[t].code)}, ${sqlStr(TSDB_IDS[t])}, ${sqlStr(CLUBS[t].logo)})`).join(",\n") + ";");
  out.push("");
  out.push("insert into public.players (id, name, login, team) values");
  out.push(PLAYER_ROWS.map(([id, name, login]) => {
    const team = PLAYER_TEAM[name];
    if (!team) throw new Error(`Oyuncunun takımı yok: ${name}`);
    return `  (${id}, ${sqlStr(name)}, ${sqlStr(login)}, ${sqlStr(team)})`;
  }).join(",\n") + ";");
  out.push("");
  out.push(`insert into public.weeks (week) select g from generate_series(1, ${WEEKS}) g;`);
  out.push("");
  if (FIXTURES.length !== WEEKS) throw new Error("FIXTURES hafta sayısı yanlış");
  out.push("insert into public.fixtures (week, idx, home, away) values");
  const rows = [];
  FIXTURES.forEach((matches, wi) => {
    if (matches.length !== MATCHES_PER_WEEK) throw new Error(`${wi + 1}. hafta ${matches.length} maç`);
    matches.forEach(([home, away], idx) => {
      rows.push(`  (${wi + 1}, ${idx}, ${sqlStr(home)}, ${sqlStr(away)})`);
    });
  });
  out.push(rows.join(",\n") + ";");
  out.push("");
  return out.join("\n");
}

/** KURULUM.sql metni. */
export function buildSetup(projectUrl = EXAMPLE_URL, readPart = (n) => readFileSync(join(SUPA, n), "utf8"),
  rulesFromWeek = DEFAULT_RULES_FROM_WEEK) {
  const url = normalizeProjectUrl(projectUrl);
  const rules = normalizeRulesFromWeek(rulesFromWeek);
  const out = [];
  out.push("-- KURULUM.sql — Süper Lig Tahmin, Supabase kurulumu (tools/build-setup.mjs ile ÜRETİLDİ, elle değiştirme).");
  out.push(`-- Proje adresi: ${url}`);
  out.push(`${RULES_LINE}${rules}`);
  out.push("-- Boş projede SQL Editor'e yapıştırıp bir kez çalıştırın. Hata olursa hiçbir şey kalmaz (tek işlem).");
  out.push("-- Sonra SQL Editor'de ilk admin davet kodunu üretin:  select private.bootstrap_admin_invite();");
  out.push("-- Sitede \"Davet kodum var\" ile bu kodu ve kendi şifrenizi girin; oyuncuların kodlarını Admin > Oyuncular'dan üretin.");
  out.push("");
  out.push("begin;");
  out.push("");
  for (const name of PARTS) {
    const text = fillPart(name, readPart(name), url, rules);
    out.push(partStart(name));
    out.push(text.trimEnd());
    out.push(partEnd(name));
    out.push("");
  }
  out.push("commit;");
  out.push("");
  return out.join("\n");
}

/** KURULUM.sql başlığından kural haftası (yoksa varsayılan). */
export function rulesFromHeader(sql) {
  const m = String(sql).match(/^-- Joker\/derbi kurallarının başladığı hafta: (\d+)$/m);
  return m ? Number(m[1]) : DEFAULT_RULES_FROM_WEEK;
}

/** Kurulu projeye 4. tur güncellemesi (70_game + 70_reactions), tek işlem. */
export function buildGameUpdate(rulesFromWeek = DEFAULT_RULES_FROM_WEEK, readPart = (n) => readFileSync(join(SUPA, n), "utf8")) {
  const rules = normalizeRulesFromWeek(rulesFromWeek);
  const out = ["-- 4. tur güncellemesi (joker/derbi + tepkiler) — tools/build-setup.mjs oyun ile ÜRETİLDİ.", `${RULES_LINE}${rules}`, "", "begin;", ""];
  for (const name of GAME_PARTS) {
    out.push(partStart(name), fillPart(name, readPart(name), EXAMPLE_URL, rules).trimEnd(), partEnd(name), "");
  }
  out.push("commit;", "");
  return out.join("\n");
}

/** 00_schema.sql içindeki işaretli kilit bölümü (week_close_at, week_closed, match_locked, stamp_locks, weeks_keep_lock). */
export function lockSection(schemaText) {
  const a = schemaText.indexOf(LOCK_START), b = schemaText.indexOf(LOCK_END);
  if (a < 0 || b < a) throw new Error("00_schema.sql: KİLİT bölümü işaretleri yok");
  return schemaText.slice(a, b + LOCK_END.length);
}

/** 00_schema.sql içindeki işaretli tahmin yazma politikaları (14. iş: public.match_writable). */
export function writeSection(schemaText) {
  const a = schemaText.indexOf(WRITE_START), b = schemaText.indexOf(WRITE_END);
  if (a < 0 || b < a) throw new Error("00_schema.sql: TAHMİN YAZMA bölümü işaretleri yok");
  return schemaText.slice(a, b + WRITE_END.length);
}

/**
 * Kurulu projeye (KURULUM + update-13) 14. iş güncellemesi: admin'e geniş yetki. Tek işlem, yeniden çalıştırılabilir. En başta o an
 * kapalı bütün maçlar ESKİ kuralla damgalanır: geç son saatin artık geçerli olması hiçbir kapanmış maçı açmaz.
 */
export function buildTur14Update(readPart = (n) => readFileSync(join(SUPA, n), "utf8")) {
  const out = ["-- update-14.sql — 14. iş: admin'e geniş yetki (kilidi aç/kapat, başkasının tahmini/jokeri, maç saati, takım, hesap bağlantısı, işlem",
    "-- kaydı) — tools/build-setup.mjs tur14 ile ÜRETİLDİ. Kurulu projede (KURULUM.sql + update-13.sql) SQL Editor'de çalıştırın: tek işlem,",
    "-- yeniden çalıştırmak zararsız. Zamanlanmış işlere (40_cron) dokunmaz. private.freeze_half da güncel haline gelir (80_season).",
    "-- Sonra Edge Function `bildirim`i (index.ts + logic.ts) ve siteyi yeniden yayınlayın.", "", "begin;", "",
    "-- Şu an kapalı maçlar yürürlükteki kuralla damgalanır (kural değişikliği geriye dönük kilit açmasın).",
    "select private.stamp_locks();", ""];
  for (const name of TUR14_PARTS) {
    const text = name === "00_schema.sql#KİLİT" ? lockSection(readPart("00_schema.sql"))
      : name === "00_schema.sql#TAHMİN YAZMA" ? writeSection(readPart("00_schema.sql"))
      : fillPart(name, readPart(name), EXAMPLE_URL, DEFAULT_RULES_FROM_WEEK);
    out.push(partStart(name), text.trimEnd(), partEnd(name), "");
  }
  out.push("commit;", "");
  return out.join("\n");
}

/** Kurulu projeye 6–7. tur güncellemesi (haftalık kilit, bildirim kademeleri ve durumu, program işareti, goller), tek işlem. */
export function buildTur7Update(projectUrl, readPart = (n) => readFileSync(join(SUPA, n), "utf8")) {
  const url = normalizeProjectUrl(projectUrl);
  const out = ["-- 6–7. tur güncellemesi (haftalık kilit, bildirim kademeleri, bildirim durumu, program, goller) — tools/build-setup.mjs tur7 ile ÜRETİLDİ.",
    `-- Proje adresi: ${url}`, "-- Yeniden çalıştırmak zararsız. Sonra Edge Function `bildirim`i yeniden kur (index.ts + logic.ts).", "", "begin;", ""];
  for (const name of TUR7_PARTS) {
    const text = name === "00_schema.sql#KİLİT" ? lockSection(readPart("00_schema.sql"))
      : fillPart(name, readPart(name), url, DEFAULT_RULES_FROM_WEEK);
    out.push(partStart(name), text.trimEnd(), partEnd(name), "");
  }
  out.push("commit;", "");
  return out.join("\n");
}

/** Kurulu projeye 5. tur güncellemesi (40_cron + 80_season), tek işlem. 40_cron proje adresiyle doldurulur. */
export function buildSeasonUpdate(projectUrl, readPart = (n) => readFileSync(join(SUPA, n), "utf8")) {
  const url = normalizeProjectUrl(projectUrl);
  const out = ["-- 5. tur güncellemesi (sezon ayarları, sonuç kaydı/uyarıları, sezon tahmini, devre dondurma) — tools/build-setup.mjs sezon ile ÜRETİLDİ.",
    `-- Proje adresi: ${url}`, "", "begin;", ""];
  for (const name of SEASON_PARTS) {
    out.push(partStart(name), fillPart(name, readPart(name), url, DEFAULT_RULES_FROM_WEEK).trimEnd(), partEnd(name), "");
  }
  out.push("commit;", "");
  return out.join("\n");
}

async function main(argv) {
  const arg = argv[2];
  if (arg === "seed") {
    writeFileSync(join(SUPA, "10_seed.sql"), await buildSeed());
    console.log("yazıldı: supabase/10_seed.sql");
    return;
  }
  if (arg === "oyun") {
    process.stdout.write(buildGameUpdate(argv[3] ?? DEFAULT_RULES_FROM_WEEK));
    return;
  }
  if (arg === "sezon") {
    if (!argv[3]) throw new Error("kullanım: node tools/build-setup.mjs sezon https://<proje-ref>.supabase.co");
    process.stdout.write(buildSeasonUpdate(argv[3]));
    return;
  }
  if (arg === "tur7") {
    if (!argv[3]) throw new Error("kullanım: node tools/build-setup.mjs tur7 https://<proje-ref>.supabase.co");
    process.stdout.write(buildTur7Update(argv[3]));
    return;
  }
  if (arg === "tur14") {
    writeFileSync(join(SUPA, "update-14.sql"), buildTur14Update());
    console.log("yazıldı: supabase/update-14.sql");
    return;
  }
  if (arg === "-h" || arg === "--help") {
    console.log("kullanım: node tools/build-setup.mjs <https://proje.supabase.co> [kural haftası] | seed | oyun [kural haftası] | sezon <https://proje.supabase.co> | tur7 <https://proje.supabase.co> | tur14");
    return;
  }
  const url = arg ?? EXAMPLE_URL;
  const rules = argv[3] ?? DEFAULT_RULES_FROM_WEEK;
  if (!arg) console.log(`Adres verilmedi, örnek adres kullanılıyor: ${EXAMPLE_URL}`);
  writeFileSync(join(SUPA, "KURULUM.sql"), buildSetup(url, undefined, rules));
  console.log(`yazıldı: supabase/KURULUM.sql (joker/derbi ${normalizeRulesFromWeek(rules)}. haftadan)`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv).catch((e) => { console.error(e.message); process.exit(1); });
}
