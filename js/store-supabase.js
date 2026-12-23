// Supabase deposu. store.js'teki arayüzün gerçek veritabanlı hali.
// İstemci dışarıdan verilir (tarayıcıda supabase-js createClient; testte sahte istemci), bu dosya ağ kodu içermez.
// Asıl güvenlik veritabanında (RLS + security definer RPC'ler); buradaki kontroller kullanıcıya erken ve anlaşılır
// hata vermek için.

import { isPlayer, isWeek, isIdx, isScore, CLUBS, SEASON, SEASON_QUESTIONS } from "./data.js";
import { dict, normalizeIso } from "./util.js";
import { emptyModel, toLegacy, cleanTeamList } from "./legacy.js";
import { isWritable, JOKER_DERBY_MESSAGE, isCloseMode, isCloseBefore, stampLocks } from "./lock.js";
import {
  StoreError, normalizeChanges, cloneFull, baseFixtures, RESULT_SOURCES,
  normalizeInviteCode, normalizeInviteStatus, passwordProblem, INVITE_ERROR,
  applyJoker, reactionProblem, reactionError, summarizeReactions,
  seasonPickProblem, seasonError, applySeasonPick, applySeasonAnswer, settingProblem, settingFields, CLOSE_SETTING_KEYS,
  normalizeResultLog, normalizeWarnings, cleanHalfFreeze, isoWithZone, goalsFromRows, normalizePushStatus,
  applyReopen, applyReclose, applyAdminPrediction, applyAdminJoker, applyFixture, applyAutoFixture, normalizeAdminLog, isTeamCode, cleanAutoState,
} from "./store.js";
import { RULES_OFF, isDerbyMatch } from "./scoring.js";
import { PLAYER_LOGIN, ADMIN_LOGIN, loginEmail } from "./config.js";

const PAGE = 1000;   // PostgREST varsayılan en çok satır
// predictions yayında değil (DELETE olayları RLS'siz yayılır; bkz. 00_schema.sql). Kendi kaydımızdan sonra zaten yükleriz.
// reactions gizli değil (yayında); jokers yayında değil (predictions ile aynı neden).
// goals (7. tur) gizli değil: yayında.
// 13. iş: app_settings da (admin kapanış ayarını değiştirince açık siteler yeniden yükler)
const LIVE_TABLES = ["results", "fixtures", "weeks", "reactions", "goals", "app_settings"];
const LOGINS = new Set([...Object.values(PLAYER_LOGIN), ADMIN_LOGIN]);

/** Supabase/PostgREST hatasını StoreError'a çevirir. */
export function toStoreError(err, fallback = "İşlem yapılamadı.") {
  if (err instanceof StoreError) return err;
  const code = String(err?.code ?? "");
  const msg = String(err?.message ?? "");
  const status = Number(err?.status ?? err?.context?.status ?? 0);
  if (code === "42501" || /row-level security/i.test(msg)) return new StoreError("FORBIDDEN", "Yetki yok ya da maç kilitli.", { code });
  if (code === "23505") return new StoreError("CONFLICT", "Kayıt zaten var.", { code });
  if (code === "PGRST301" || /jwt expired|invalid jwt/i.test(msg) || status === 401) {
    return new StoreError("AUTH", "Oturum süresi doldu, yeniden gir.", { code });
  }
  if (/failed to fetch|network|load failed|fetch failed/i.test(msg)) {
    return new StoreError("NETWORK", "Bağlantı yok. İnternetini kontrol et.", { code });
  }
  return new StoreError("SERVER", msg ? `${fallback} (${msg.slice(0, 120)})` : fallback, { code });
}

const num = (v) => (typeof v === "string" && /^\d{1,3}$/.test(v) ? Number(v) : v);
const side = (v) => {
  const n = num(v);
  return n === null || n === undefined ? null : isScore(n) ? n : undefined;
};

/** Tablo henüz yok (4. tur SQL'i uygulanmadan önce): 42P01 / PostgREST PGRST205. */
const errCodes = (err) => [err?.code, err?.detail?.code].map((c) => String(c ?? ""));
const missingTable = (err) => {
  const codes = errCodes(err);
  return codes.includes("42P01") || codes.includes("PGRST205") || /does not exist|could not find the table/i.test(String(err?.message ?? ""));
};

/** RPC henüz yok (5. tur SQL'i uygulanmadan önce): 42883 / PostgREST PGRST202. */
const missingFn = (err) => {
  const codes = errCodes(err);
  return codes.includes("42883") || codes.includes("PGRST202") || /could not find the function/i.test(String(err?.message ?? ""));
};

/**
 * app_settings satırlarından ayarlar: {rulesFromWeek, seasonLockAt?, relegationCount?, closeMode?, closeBeforeMin?, halfFreeze?}.
 * rules_from_week yoksa ya da bozuksa kurallar kapalı (99); diğerleri bozuksa yok sayılır (varsayılan kullanılır).
 * half_freeze görüntüsündeki oyuncu kimlikleri idToName (Map<id, ad>) ile adlara çevrilir.
 */
export function settingsFrom(rows, idToName = null) {
  const out = { rulesFromWeek: RULES_OFF };
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r?.key === "rules_from_week") {
      const v = num(r.value);
      if (Number.isInteger(v) && v >= 1 && v <= RULES_OFF) out.rulesFromWeek = v;
    } else if (r?.key === "season_lock_at") {
      const iso = isoWithZone(r.value);
      if (iso) out.seasonLockAt = iso;
    } else if (r?.key === "relegation_count") {
      const v = num(r.value);
      if (Number.isInteger(v) && v >= 1 && v <= 6) out.relegationCount = v;
    } else if (r?.key === "close_mode") {
      if (isCloseMode(r.value)) out.closeMode = r.value;
    } else if (r?.key === "close_before_min") {
      const v = num(r.value);
      if (isCloseBefore(v)) out.closeBeforeMin = v;
    } else if (r?.key === "half_freeze" && r.value && typeof r.value === "object" && idToName) {
      const players = {};
      for (const [id, c] of Object.entries(r.value.players || {})) {
        const name = idToName.get(Number(id));
        if (name) players[name] = c;
      }
      const hf = cleanHalfFreeze({ at: r.value.at, players, robot: r.value.robot });
      if (hf) out.halfFreeze = hf;
    }
  }
  return out;
}

/** Sunucu satırlarından model kurar. Geçersiz satırlar atlanır (sayısı döner). */
export function buildModel({
  players = [], weeks = [], fixtures = [], results = [], predictions = [], jokers = [], settings = [],
  seasonPicks = [], seasonAnswers = [], goals = [],
}) {
  const model = emptyModel();
  model.fixtures = baseFixtures();
  model.resultSource = dict();
  let bad = 0;
  const idToName = new Map();
  for (const p of players) if (isPlayer(p?.name)) idToName.set(Number(p.id), p.name);

  for (const r of weeks) {
    const w = num(r?.week);
    if (!isWeek(w)) { bad++; continue; }
    const iso = r.deadline ? normalizeIso(r.deadline) : null;
    if (iso) model.deadlines[w] = iso;
    const prog = r.program_at ? normalizeIso(r.program_at) : null;
    if (prog) (model.programAt ??= dict())[w] = prog;
  }
  for (const r of fixtures) {
    const w = num(r?.week), i = num(r?.idx);
    if (!isWeek(w) || !isIdx(i)) { bad++; continue; }
    const f = model.fixtures[w][i];
    if (typeof r.home === "string" && CLUBS[r.home]) f.home = r.home;
    if (typeof r.away === "string" && CLUBS[r.away]) f.away = r.away;
    f.kickoff = r.kickoff ? normalizeIso(r.kickoff) : null;
    f.status = typeof r.status === "string" && r.status.length <= 24 ? r.status : null;
    f.tentative = r.kickoff_tentative === true;
    f.lockedAt = r.locked_at ? normalizeIso(r.locked_at) : null;
    f.reopenUntil = r.reopen_until ? normalizeIso(r.reopen_until) : null;
    f.reopenStarted = r.reopen_started === true;
    f.manual = r.manual === true;
    f.autoState = f.manual ? cleanAutoState(r.auto_state) : null;
  }
  for (const r of results) {
    const w = num(r?.week), i = num(r?.idx);
    const home = side(r?.home), away = side(r?.away);
    if (!isWeek(w) || !isIdx(i) || home === undefined || away === undefined || (home === null && away === null)) { bad++; continue; }
    (model.results[w] ??= dict())[i] = { home, away };
    (model.resultSource[w] ??= dict())[i] = RESULT_SOURCES.includes(r.source) ? r.source : "admin";
  }
  for (const r of predictions) {
    const name = idToName.get(Number(r?.player_id));
    const w = num(r?.week), i = num(r?.idx);
    const home = side(r?.home), away = side(r?.away);
    if (!name || !isWeek(w) || !isIdx(i) || home === undefined || away === undefined || (home === null && away === null)) { bad++; continue; }
    ((model.predictions[name] ??= dict())[w] ??= dict())[i] = { home, away };
    if (r.by_admin === true) (((model.byAdmin ??= dict())[name] ??= dict())[w] ??= dict())[i] = true;
  }
  model.settings = settingsFrom(settings, idToName);
  for (const r of jokers) {
    const name = idToName.get(Number(r?.player_id));
    const w = num(r?.week), i = num(r?.idx);
    if (!name || !isWeek(w) || !isIdx(i)) { bad++; continue; }
    (model.jokers[name] ??= dict())[w] = i;
  }
  // sezon tahmini: yalnız güncel sezon (eski sezon satırları atlanır, hata sayılmaz)
  for (const r of seasonPicks) {
    if (r?.season !== undefined && r.season !== SEASON) continue;
    const name = idToName.get(Number(r?.player_id));
    const teams = cleanTeamList(r?.teams);
    if (!name || !SEASON_QUESTIONS.includes(r?.question) || !teams) { bad++; continue; }
    (model.seasonPicks[name] ??= dict())[r.question] = teams;
  }
  for (const r of seasonAnswers) {
    if (r?.season !== undefined && r.season !== SEASON) continue;
    const teams = cleanTeamList(r?.teams);
    if (!SEASON_QUESTIONS.includes(r?.question) || !teams) { bad++; continue; }
    model.seasonAnswers[r.question] = teams;
  }
  model.goals = goalsFromRows(goals);
  return { model, bad };
}

/**
 * "davet" fonksiyonunun hata yanıtını StoreError'a çevirir. supabase-js FunctionsHttpError'da yanıt error.context'tedir.
 * Kod: RATE (429), INVITE (400: kod geçersiz / şifre kuralı; sunucunun kısa metni gösterilir), NETWORK, SERVER.
 */
export async function inviteError(err) {
  const name = String(err?.name ?? "");
  if (name === "FunctionsFetchError" || name === "FunctionsRelayError") {
    return new StoreError("NETWORK", "Bağlantı yok. İnternetini kontrol et.");
  }
  const res = err?.context;
  const status = Number(res?.status ?? err?.status ?? 0);
  let msg = "";
  try {
    const body = typeof res?.json === "function" ? await res.json() : null;
    if (typeof body?.error === "string") msg = body.error.slice(0, 160);
  } catch { /* gövde okunamadı */ }
  if (status === 429) return new StoreError("RATE", msg || "Çok fazla deneme. 10 dakika sonra yeniden dene.");
  if (status === 400) return new StoreError("INVITE", msg || INVITE_ERROR);
  if (!status) return toStoreError(err, "Davet kullanılamadı.");
  return new StoreError("SERVER", msg || "Şu an olmadı, biraz sonra yeniden dene.");
}

/**
 * @param {{client: object, now?: () => number, userAgent?: string}} opts
 */
export function createSupabaseStore({ client, now = () => Date.now(), userAgent = "" }) {
  if (!client) throw new Error("Supabase istemcisi yok.");
  // 11. tur: telefonun saati yanlışsa kilit ve geri sayım sunucuyla çelişmesin. Sunucu saati (rpc server_now, ms)
  // yüklemede en çok 5 dakikada bir ölçülür; fark 1 sn'den büyükse bütün saat kullanımları ona göre kayar.
  // Fonksiyon henüz yoksa (SQL uygulanmadan önce) ya da ağ hatasında fark 0 kalır, site eskisi gibi çalışır.
  let skew = 0;
  let skewAt = -Infinity;
  let skewOff = false;
  const clockNow = () => now() + skew;
  async function syncClock() {
    if (skewOff || now() - skewAt < 5 * 60 * 1000) return;
    skewAt = now();
    try {
      const t0 = now();
      const res = await client.rpc("server_now");
      const t1 = now();
      if (res?.error) { if (missingFn(res.error)) skewOff = true; else skewAt = -Infinity; return; }
      const srv = Number(res?.data);
      if (!Number.isFinite(srv) || srv <= 0 || t1 - t0 > 10000) { skewAt = -Infinity; return; }
      const off = srv - (t0 + t1) / 2;
      skew = Math.abs(off) > 1000 ? Math.round(off) : 0;
    } catch {
      skewAt = -Infinity;   // ağ: bir sonraki yüklemede yeniden
    }
  }

  let model = null;
  let players = null;        // [{id, name, login, team}]
  let sess = undefined;      // undefined: bilinmiyor · null: oturum yok · {...}
  let sessUid = null;

  async function run(promise, fallback) {
    let res;
    try { res = await promise; } catch (err) { throw toStoreError(err, fallback); }
    if (res?.error) throw toStoreError(res.error, fallback);
    return res?.data;
  }

  async function selectAll(table, cols, order) {
    const out = [];
    for (let from = 0; ; from += PAGE) {
      let q = client.from(table).select(cols);
      for (const c of order) q = q.order(c, { ascending: true });
      const data = await run(q.range(from, from + PAGE - 1), "Veri yüklenemedi.");
      const rows = Array.isArray(data) ? data : [];
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
    return out;
  }

  /** 4. tur tabloları: SQL henüz uygulanmadıysa boş döner (site çalışmaya devam eder, kurallar kapalı). */
  async function selectOptional(table, cols, order) {
    try {
      return await selectAll(table, cols, order);
    } catch (err) {
      if (missingTable(err)) return [];
      throw err;
    }
  }

  /** Sonradan eklenen sütunlarla okur; SQL güncellemesi henüz uygulanmadıysa (42703) onlarsız. */
  async function selectWith(table, cols, extra, order) {
    try {
      return await selectAll(table, `${cols}, ${extra}`, order);
    } catch (err) {
      if (errCodes(err).includes("42703") || extra.split(", ").some((c) => String(err?.message ?? "").includes(c))) {
        return selectAll(table, cols, order);
      }
      throw err;
    }
  }

  const idOf = async (name) => {
    const p = (await loadPlayers()).find((x) => x.name === name);
    return p ? Number(p.id) : null;
  };

  async function loadPlayers() {
    if (players) return players;
    const rows = await run(client.from("players").select("id, name, login, team").order("id", { ascending: true }), "Oyuncular yüklenemedi.");
    players = (Array.isArray(rows) ? rows : []).filter((p) => isPlayer(p?.name));
    return players;
  }

  async function session() {
    const data = await run(client.auth.getSession(), "Oturum okunamadı.");
    const s = data?.session;
    if (!s?.user?.id) { sess = null; sessUid = null; return null; }
    if (sess && sessUid === s.user.id) return sess;
    const [pid, adm, list] = await Promise.all([
      run(client.rpc("my_player_id"), "Oturum okunamadı."),
      run(client.rpc("is_admin"), "Oturum okunamadı."),
      loadPlayers(),
    ]);
    const me = list.find((p) => Number(p.id) === Number(pid)) || null;
    sess = { userId: s.user.id, playerId: me ? Number(me.id) : null, player: me ? me.name : null, isAdmin: adm === true };
    sessUid = s.user.id;
    return sess;
  }

  async function requireSession() {
    const s = sess && sessUid ? sess : await session();
    if (!s) throw new StoreError("AUTH", "Önce giriş yap.");
    return s;
  }

  /**
   * 14. iş admin çağrısı: önce yerel kopyada aynı kural (erken ve anlaşılır hata), sonra RPC. apply: (kopya model) → dönüş;
   * false dönerse değişiklik yok, istek gitmez.
   */
  async function adminCall(apply, fn, args, fallback) {
    await requireAdmin();
    const next = cloneFull(await currentModel());
    const local = apply(next);
    if (local === false) return false;
    const out = await adminRpc(fn, args, fallback);
    model = next;
    return out ?? local ?? true;
  }
  async function requireAdmin() {
    const s = await requireSession();
    if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin yapabilir.");
  }
  async function adminRpc(fn, args, fallback) {
    try {
      return await run(client.rpc(fn, args), fallback);
    } catch (err) {
      if (missingFn(err)) throw new StoreError("SERVER", "Sunucu güncellenmemiş (update-14.sql).");
      throw err;
    }
  }

  async function currentModel() {
    if (!model) await api.load();
    return model;
  }

  const api = {
    mode: "supabase",
    readOnly: false,
    persistent: true,

    async load() {
      const clockSync = syncClock();   // fırlatmaz
      const [list, weeks, fixtures, results, predictions, jokers, settings, seasonPicks, seasonAnswers, goals] = await Promise.all([
        loadPlayers(),
        selectWith("weeks", "week, deadline", "program_at", ["week"]),
        selectWith("fixtures", "week, idx, home, away, kickoff, status, kickoff_tentative, locked_at", "reopen_until, reopen_started, manual, auto_state",
          ["week", "idx"]),
        selectAll("results", "week, idx, home, away, source", ["week", "idx"]),
        selectWith("predictions", "player_id, week, idx, home, away", "by_admin", ["player_id", "week", "idx"]),
        selectOptional("jokers", "player_id, week, idx", ["player_id", "week"]),
        selectOptional("app_settings", "key, value", ["key"]),
        selectOptional("season_picks", "season, player_id, question, teams", ["season", "player_id", "question"]),
        selectOptional("season_answers", "season, question, teams", ["season", "question"]),
        selectOptional("goals", "week, idx, minute, team_side, player, assist, kind", ["week", "idx", "id"]),
      ]);
      await clockSync;
      model = buildModel({ players: list, weeks, fixtures, results, predictions, jokers, settings, seasonPicks, seasonAnswers, goals }).model;
      return cloneFull(model);
    },

    async savePredictions(player, week, changes) {
      const s = await requireSession();
      if (!s.player || s.playerId === null) throw new StoreError("FORBIDDEN", "Bu hesap bir oyuncuya bağlı değil.");
      if (player !== s.player) throw new StoreError("FORBIDDEN", "Yalnız kendi tahminini yazabilirsin.");
      if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
      const list = normalizeChanges(changes);
      if (!list.length) return 0;
      const m = await currentModel();
      const locked = list.filter(([idx]) => !isWritable(m, week, idx, clockNow())).map(([idx]) => idx);
      if (locked.length) throw new StoreError("LOCKED", "Kilitli maçın tahmini değiştirilemez.", { week, idx: locked });
      const rows = list.filter(([, e]) => e).map(([idx, e]) => ({ player_id: s.playerId, week, idx, home: e.home, away: e.away }));
      const dels = list.filter(([, e]) => !e).map(([idx]) => idx);
      try {
        if (rows.length) {
          await run(client.from("predictions").upsert(rows, { onConflict: "player_id,week,idx" }), "Tahmin kaydedilemedi.");
        }
        if (dels.length) {
          await run(client.from("predictions").delete().eq("player_id", s.playerId).eq("week", week).in("idx", dels), "Tahmin silinemedi.");
        }
      } catch (err) {
        // RLS reddi: sunucuya göre maç kilitli (saat farkı ya da yeni girilen sonuç)
        if (err.code === "FORBIDDEN") throw new StoreError("LOCKED", "Kilitli maçın tahmini değiştirilemez.", { week, idx: list.map(([i]) => i) });
        throw err;
      }
      return list.length;
    },

    async saveResults(week, changes) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Sonucu yalnız admin girer.");
      if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
      const list = normalizeChanges(changes);
      const rows = list.filter(([, e]) => e).map(([idx, e]) => ({ week, idx, home: e.home, away: e.away, source: "admin" }));
      const dels = list.filter(([, e]) => !e).map(([idx]) => idx);
      if (rows.length) await run(client.from("results").upsert(rows, { onConflict: "week,idx" }), "Sonuç kaydedilemedi.");
      if (dels.length) await run(client.from("results").delete().eq("week", week).in("idx", dels), "Sonuç silinemedi.");
      return list.length;
    },

    async setDeadline(week, iso) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Son saati yalnız admin girer.");
      if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
      const value = iso === null ? null : normalizeIso(iso);
      if (iso !== null && !value) throw new StoreError("INVALID", "Tarih geçersiz.");
      const data = await run(client.from("weeks").update({ deadline: value }).eq("week", week).select("week"), "Son saat kaydedilemedi.");
      if (!Array.isArray(data) || !data.length) throw new StoreError("FORBIDDEN", "Son saat kaydedilemedi (yetki yok).");
    },

    async exportLegacy() {
      return toLegacy(await currentModel());
    },

    // ---------- oyun: joker ----------
    /** Jokeri koyar/taşır (idx) ya da kaldırır (null). Kilit kuralı önce burada, asıl sınır RLS + tetik. */
    async setJoker(player, week, idx) {
      const s = await requireSession();
      if (!s.player || s.playerId === null) throw new StoreError("FORBIDDEN", "Bu hesap bir oyuncuya bağlı değil.");
      if (player !== s.player) throw new StoreError("FORBIDDEN", "Yalnız kendi jokerini seçebilirsin.");
      const m = await currentModel();
      const next = cloneFull(m);
      if (!applyJoker(next, player, week, idx, clockNow())) return false;   // doğrulama + kilit; değişiklik yoksa istek yok
      try {
        if (idx === null) {
          await run(client.from("jokers").delete().eq("player_id", s.playerId).eq("week", week), "Joker kaldırılamadı.");
        } else {
          await run(client.from("jokers").upsert({ player_id: s.playerId, week, idx }, { onConflict: "player_id,week" }), "Joker kaydedilemedi.");
        }
      } catch (err) {
        // sunucu derbiye jokeri de reddeder (70_game.sql jokers politikası + tetik); istemci kuralı önce yakalar, bu savunma
        if (err.code === "FORBIDDEN" && idx !== null && isDerbyMatch(next, week, idx)) throw new StoreError("DERBY", JOKER_DERBY_MESSAGE, { week, idx });
        if (err.code === "FORBIDDEN") throw new StoreError("LOCKED", "Joker maçı kilitli; joker artık değişmez.", { week, idx });
        throw err;
      }
      model = next;
      return true;
    },
    /** Joker/derbi kurallarının başladığı hafta (admin; 99 = kapalı). */
    async setRulesFromWeek(week) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin değiştirir.");
      if (!Number.isInteger(week) || week < 1 || week > RULES_OFF) throw new StoreError("INVALID", "Hafta 1-99 olmalı (99 = kapalı).");
      await run(client.rpc("admin_set_setting", { p_key: "rules_from_week", p_value: week }), "Ayar kaydedilemedi.");
      if (model) model.settings = { ...model.settings, rulesFromWeek: week };
    },

    // ---------- 5. tur: saat, sezon tahmini, ayarlar, sonuç güveni ----------
    now() { return clockNow(); },
    /** Sezon tahmini (kendi; kilitten önce). teams null = sil. Asıl sınır RLS (season_lock_at) + takım tetiği. */
    async saveSeasonPick(player, question, teams) {
      const s = await requireSession();
      if (!s.player || s.playerId === null) throw new StoreError("FORBIDDEN", "Bu hesap bir oyuncuya bağlı değil.");
      if (player !== s.player) throw new StoreError("FORBIDDEN", "Yalnız kendi tahminini yazabilirsin.");
      const m = await currentModel();
      const problem = seasonPickProblem(m, player, question, teams, clockNow());
      if (problem) throw seasonError(problem, { question });
      const next = cloneFull(m);
      if (!applySeasonPick(next, player, question, teams, clockNow())) return false;
      try {
        if (teams === null) {
          await run(client.from("season_picks").delete().eq("season", SEASON).eq("player_id", s.playerId).eq("question", question),
            "Sezon tahmini silinemedi.");
        } else {
          await run(client.from("season_picks").upsert({ season: SEASON, player_id: s.playerId, question, teams: [...teams] },
            { onConflict: "season,player_id,question" }), "Sezon tahmini kaydedilemedi.");
        }
      } catch (err) {
        if (err.code === "FORBIDDEN") throw seasonError("LOCKED", { question });
        throw err;
      }
      model = next;
      return true;
    },
    /** Nihai cevap (admin). teams null = sil. */
    async setSeasonAnswer(question, teams) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Cevabı yalnız admin girer.");
      const m = await currentModel();
      const next = cloneFull(m);
      applySeasonAnswer(next, question, teams);   // doğrulama
      if (teams === null) {
        await run(client.from("season_answers").delete().eq("season", SEASON).eq("question", question), "Cevap silinemedi.");
      } else {
        await run(client.from("season_answers").upsert({ season: SEASON, question, teams: [...teams] }, { onConflict: "season,question" }),
          "Cevap kaydedilemedi.");
      }
      model = next;
    },
    /**
     * Admin ayarı: "rules_from_week" | "season_lock_at" | "relegation_count" | "close_mode" | "close_before_min" | "close_rule"
     * (SQL admin_set_setting). Kapanış ayarında sunucu önce kilitli maçları damgalar; yerel model de aynısını yapar
     * (app.setSetting ardından modeli sunucudan yeniden yükler).
     */
    async setSetting(key, value) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin değiştirir.");
      const m = await currentModel();
      const problem = settingProblem(m, key, value, clockNow());
      if (problem) throw new StoreError("INVALID", problem, { key });
      const v = key === "season_lock_at" ? normalizeIso(value) : value;
      await run(client.rpc("admin_set_setting", { p_key: key, p_value: v }), "Ayar kaydedilemedi.");
      if (CLOSE_SETTING_KEYS.includes(key)) stampLocks(model, clockNow());
      model.settings = { ...model.settings, ...settingFields(key, v) };
    },
    async resultLog(limit = 20) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin görür.");
      try {
        return normalizeResultLog(await run(client.rpc("admin_result_log", { p_limit: limit }), "Sonuç kaydı okunamadı."));
      } catch (err) {
        if (missingFn(err)) return [];
        throw err;
      }
    },
    async resultWarnings() {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin görür.");
      try {
        return normalizeWarnings(await run(client.rpc("admin_result_warnings"), "Uyarılar okunamadı."));
      } catch (err) {
        if (missingFn(err)) return [];
        throw err;
      }
    },

    // ---------- 14. iş: admin yetkileri (90_admin.sql) ----------
    async reopen(week, idx, untilIso, started = false) {
      const until = normalizeIso(untilIso);
      const r = await adminCall((m) => applyReopen(m, week, idx, until, started, clockNow()), "admin_reopen",
        { p_week: week, p_idx: idx, p_until: until, p_started: !!started }, "Kilit açılamadı.");
      return { opened: Number(r?.opened) || 0, skippedStarted: Number(r?.skipped_started ?? r?.skippedStarted) || 0 };
    },
    async reclose(week, idx = null) {
      const r = await adminCall((m) => applyReclose(m, week, idx, clockNow()), "admin_reclose", { p_week: week, p_idx: idx }, "Kapatılamadı.");
      return { closed: Number(r?.closed) || 0 };
    },
    async setPredictionFor(player, week, idx, entry) {
      const r = await adminCall((m) => applyAdminPrediction(m, player, week, idx, entry), "admin_set_prediction", {
        p_player: await idOf(player), p_week: week, p_idx: idx, p_home: entry?.home ?? null, p_away: entry?.away ?? null,
      }, "Tahmin kaydedilemedi.");
      return r !== false;
    },
    async setJokerFor(player, week, idx) {
      const r = await adminCall((m) => applyAdminJoker(m, player, week, idx), "admin_set_joker",
        { p_player: await idOf(player), p_week: week, p_idx: idx }, "Joker kaydedilemedi.");
      return r !== false;
    },
    async setFixture(week, idx, { kickoff = null, status = null } = {}) {
      const iso = kickoff === null ? null : normalizeIso(kickoff);
      await adminCall((m) => { applyFixture(m, week, idx, { kickoff, status }, clockNow()); }, "admin_set_fixture",
        { p_week: week, p_idx: idx, p_kickoff: iso, p_status: status }, "Maç kaydedilemedi.");
    },
    async autoFixture(week, idx) {
      await adminCall((m) => applyAutoFixture(m, week, idx, clockNow()), "admin_auto_fixture", { p_week: week, p_idx: idx }, "Maç kaydedilemedi.");
    },
    async setTeam(player, team) {
      await requireAdmin();
      const pid = await idOf(player);
      if (pid === null || !isTeamCode(team)) throw new StoreError("INVALID", "Oyuncu ya da takım geçersiz.");
      await adminRpc("admin_set_team", { p_player: pid, p_team: team }, "Takım kaydedilemedi.");
      players = null;   // sonraki okumada yeni takım
    },
    /** Hesap bağlantısını koparır; yeni davet kodunu döner (yalnız bir kez görünür). */
    async unlink(player) {
      await requireAdmin();
      const pid = await idOf(player);
      if (pid === null) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
      const c = normalizeInviteCode(await adminRpc("admin_unlink", { p_player: pid }, "Bağlantı koparılamadı."));
      if (!c) throw new StoreError("SERVER", "Davet kodu üretilemedi.");
      return c;
    },
    async adminLog(limit = 20) {
      await requireAdmin();
      return normalizeAdminLog(await adminRpc("admin_recent_log", { p_limit: limit }, "İşlem kaydı okunamadı."));
    },

    // ---------- tepkiler ----------
    actAs() { /* Supabase'de oturumdaki oyuncu */ },
    /** {[idx]: {[target]: {[emoji]: sayı, mine?}}} — sunucu yalnız kilitli maçların tepkilerini verir (RLS). */
    async reactions(week) {
      if (!Number.isInteger(week) || !isWeek(week)) throw new StoreError("INVALID", "Hafta geçersiz.");
      const s = await requireSession();
      let data;
      try {
        data = await run(client.from("reactions").select("reactor, target, idx, emoji").eq("week", week), "Tepkiler okunamadı.");
      } catch (err) {
        if (missingTable(err)) return dict();
        throw err;
      }
      const list = await loadPlayers();
      const name = (id) => list.find((p) => Number(p.id) === Number(id))?.name ?? null;
      const rows = (Array.isArray(data) ? data : []).map((r) => ({ reactor: name(r?.reactor), target: name(r?.target), idx: num(r?.idx), emoji: r?.emoji }));
      return summarizeReactions(rows, s.player);
    },
    /** Tepki ver / değiştir (emoji) ya da kaldır (null). Kendine, kilitsiz maça, tahmini olmayana tepki yok. */
    async setReaction(target, week, idx, emoji) {
      const s = await requireSession();
      if (!s.player || s.playerId === null) throw new StoreError("FORBIDDEN", "Bu hesap bir oyuncuya bağlı değil.");
      const problem = reactionProblem(await currentModel(), s.player, target, week, idx, emoji, clockNow());
      if (problem) throw reactionError(problem, { week, idx });
      const tid = await idOf(target);
      if (tid === null) throw reactionError("INVALID");
      try {
        if (emoji === null) {
          await run(client.from("reactions").delete().eq("reactor", s.playerId).eq("target", tid).eq("week", week).eq("idx", idx), "Tepki kaldırılamadı.");
        } else {
          await run(client.from("reactions").upsert({ reactor: s.playerId, target: tid, week, idx, emoji }, { onConflict: "reactor,target,week,idx" }), "Tepki kaydedilemedi.");
        }
      } catch (err) {
        if (err.code === "FORBIDDEN") throw reactionError("LOCKED", { week, idx });
        throw err;
      }
    },

    // ---------- oturum ----------
    session,
    async players() { return (await loadPlayers()).map((p) => ({ ...p })); },
    /** Hesabı henüz açılmamış oyuncuların adları (giriş ekranı; oturumsuz okunur, önbelleklenmez). */
    async openNames() {
      const rows = await run(client.from("players").select("name, claimed").order("id", { ascending: true }), "Oyuncular yüklenemedi.");
      return (Array.isArray(rows) ? rows : []).filter((p) => p.claimed === false && isPlayer(p.name)).map((p) => p.name);
    },
    async signIn(login, password) {
      if (typeof login !== "string" || !LOGINS.has(login)) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
      if (typeof password !== "string" || !password) throw new StoreError("AUTH", "Şifre yanlış");
      let res;
      try {
        res = await client.auth.signInWithPassword({ email: loginEmail(login), password });
      } catch (err) {
        throw toStoreError(err, "Giriş yapılamadı.");
      }
      if (res?.error) {
        const e = toStoreError(res.error, "Giriş yapılamadı.");
        if (e.code === "NETWORK") throw e;
        // yalnız geçersiz bilgi "Şifre yanlış" (AUTH: app.js bu kodu hep öyle yazar); diğerleri kendi nedeniyle
        const code = String(res.error.code ?? "");
        const status = Number(res.error.status ?? 0);
        if (code === "invalid_credentials" || /invalid login credentials/i.test(String(res.error.message ?? ""))) throw new StoreError("AUTH", "Şifre yanlış");
        if (status === 429) throw new StoreError("RATE", "Çok fazla deneme, birkaç dakika sonra dene");
        if (status >= 500) throw new StoreError("SERVER", "Sunucu yanıt vermedi, tekrar dene");
        throw new StoreError("SERVER", "Giriş yapılamadı.");
      }
      sess = undefined; sessUid = null; model = null;
      return session();
    },
    async signOut() {
      sess = null; sessUid = null; model = null;
      try { await client.auth.signOut(); } catch { /* yerel oturum yine silinir */ }
    },
    async changePassword(pw) {
      if (typeof pw !== "string" || pw.length < 8) throw new StoreError("INVALID", "Şifre en az 8 karakter olmalı.");
      if (pw.length > 72) throw new StoreError("INVALID", "Şifre çok uzun.");
      await requireSession();
      let res;
      try { res = await client.auth.updateUser({ password: pw }); } catch (err) { throw toStoreError(err, "Şifre değiştirilemedi."); }
      if (res?.error) {
        if (/same_password|different from the old/i.test(`${res.error.code} ${res.error.message}`)) {
          throw new StoreError("INVALID", "Yeni şifre eskisiyle aynı.");
        }
        throw toStoreError(res.error, "Şifre değiştirilemedi.");
      }
      return true;
    },
    // ---------- davet ----------
    /** Davet kodu + yeni şifre → hesap açılır ya da şifre değişir. Dönüş {login}; ardından signIn(login, pw). */
    async claimInvite(code, password) {
      const c = normalizeInviteCode(code);
      if (!c) throw new StoreError("INVITE", INVITE_ERROR);
      const pwErr = passwordProblem(password);
      if (pwErr) throw new StoreError("INVALID", pwErr);
      let res;
      try {
        res = await client.functions.invoke("davet", { body: { code: c, password } });
      } catch (err) {
        throw toStoreError(err, "Davet kullanılamadı.");
      }
      if (res?.error) throw await inviteError(res.error);
      const login = res?.data?.login;
      if (res?.data?.ok !== true || typeof login !== "string" || !LOGINS.has(login)) {
        throw new StoreError("SERVER", "Davet kullanılamadı.");
      }
      return { login };
    },
    /** Yeni davet kodu (admin). {player: "Furkan"} ya da {admin: true}. Aynı kişinin eski kodu geçersiz olur. */
    async createInvite(target) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Davet kodunu yalnız admin üretir.");
      const admin = target?.admin === true;
      let pid = null;
      if (!admin) {
        const p = (await loadPlayers()).find((x) => x.name === target?.player);
        if (!p) throw new StoreError("INVALID", "Oyuncu bilinmiyor.");
        pid = Number(p.id);
      }
      const code = await run(client.rpc("admin_create_invite", { p_player: pid, p_admin: admin }), "Davet kodu üretilemedi.");
      const c = normalizeInviteCode(code);
      if (!c) throw new StoreError("SERVER", "Davet kodu üretilemedi.");
      return c;
    },
    /**
     * 6. tur: oyuncuların bildirim durumu (admin). [{player, admin, linked, push, reminders}] — abonelik adresi gelmez.
     * RPC henüz yoksa (SQL uygulanmadı) boş liste.
     */
    async pushStatus() {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin görür.");
      try {
        return normalizePushStatus(await run(client.rpc("admin_push_status"), "Bildirim durumu okunamadı."));
      } catch (err) {
        if (missingFn(err)) return [];
        throw err;
      }
    },
    /** Oyuncuların hesap/davet durumu (admin). */
    async inviteStatus() {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin görür.");
      return normalizeInviteStatus(await run(client.rpc("admin_invite_status"), "Oyuncu durumu okunamadı."));
    },

    /** Oturum değişince (başka sekmede çıkış, süre dolması) haber verir. */
    onAuthChange(cb) {
      const res = client.auth.onAuthStateChange?.((event) => {
        if (event === "SIGNED_OUT" || event === "SIGNED_IN" || event === "USER_UPDATED") { sess = undefined; sessUid = null; }
        cb(event);
      });
      return () => res?.data?.subscription?.unsubscribe?.();
    },

    // ---------- canlı güncelleme ----------
    subscribe(onChange, onStatus) {
      const ch = client.channel("akd-degisiklik");
      for (const table of LIVE_TABLES) {
        ch.on("postgres_changes", { event: "*", schema: "public", table }, (payload) => {
          onChange?.({ table, type: payload?.eventType || "" });
        });
      }
      ch.subscribe((status) => onStatus?.(status === "SUBSCRIBED", status));
      return () => { try { client.removeChannel(ch); } catch { /* yok say */ } };
    },

    // ---------- admin ----------
    async importLegacy(preds, res) {
      const s = await requireSession();
      if (!s.isAdmin) throw new StoreError("FORBIDDEN", "Yalnız admin aktarır.");
      return run(client.rpc("import_legacy", { preds, res }), "Aktarılamadı.");
    },
    async acceptApi(week, idx) {
      if (!isWeek(week) || !isIdx(idx)) throw new StoreError("INVALID", "Maç geçersiz.");
      await run(client.rpc("admin_accept_api", { w: week, i: idx }), "Kabul edilemedi.");
    },
    async conflicts() {
      const data = await run(client.rpc("admin_conflicts"), "Çakışmalar okunamadı.");
      return Array.isArray(data) ? data : [];
    },
    async syncStatus() {
      const data = await run(client.rpc("admin_sync_status"), "Durum okunamadı.");
      return Array.isArray(data) ? data : data ? [data] : [];
    },

    // ---------- bildirim ----------
    async prefs() {
      await requireSession();
      const data = await run(client.from("notification_prefs").select("reminders, results").maybeSingle(), "Tercihler okunamadı.");
      return { reminders: data?.reminders !== false, results: data?.results !== false };
    },
    async setPrefs(p) {
      const s = await requireSession();
      const row = { user_id: s.userId, reminders: p?.reminders !== false, results: p?.results !== false };
      await run(client.from("notification_prefs").upsert(row, { onConflict: "user_id" }), "Tercih kaydedilemedi.");
      return { reminders: row.reminders, results: row.results };
    },
    async vapidKey() {
      const data = await run(client.rpc("vapid_public_key"), "Bildirim anahtarı alınamadı.");
      return typeof data === "string" && data ? data : null;
    },
    async savePushSub(sub) {
      await requireSession();
      const j = typeof sub?.toJSON === "function" ? sub.toJSON() : sub;
      const endpoint = j?.endpoint, p256dh = j?.keys?.p256dh, auth = j?.keys?.auth;
      if (typeof endpoint !== "string" || !/^https:\/\//.test(endpoint) || typeof p256dh !== "string" || typeof auth !== "string") {
        throw new StoreError("INVALID", "Bildirim aboneliği geçersiz.");
      }
      // aynı cihaz yeniden abone olursa eski satır silinip yenisi yazılır (kendi satırımız; güncelleme izni yok)
      await run(client.from("push_subscriptions").delete().eq("endpoint", endpoint), "Abonelik kaydedilemedi.");
      try {
        await run(client.from("push_subscriptions").insert({
          endpoint, p256dh, auth, user_agent: String(userAgent || "").slice(0, 200) || null,
        }), "Abonelik kaydedilemedi.");
      } catch (err) {
        if (err.code === "CONFLICT") throw new StoreError("PUSH_TAKEN", "Bu cihaz başka bir oyuncuya kayıtlı; o hesaptan çıkış yapılmalı.");
        throw err;
      }
    },
    async deletePushSub(endpoint) {
      if (typeof endpoint !== "string" || !endpoint) return;
      await run(client.from("push_subscriptions").delete().eq("endpoint", endpoint), "Abonelik silinemedi.");
    },
    async sendTestPush() {
      await requireSession();
      let res;
      try { res = await client.functions.invoke("bildirim", { body: { job: "test" } }); } catch (err) { throw toStoreError(err, "Deneme bildirimi gönderilemedi."); }
      if (res?.error) throw toStoreError(res.error, "Deneme bildirimi gönderilemedi.");
      return res?.data ?? null;
    },
  };
  return api;
}

