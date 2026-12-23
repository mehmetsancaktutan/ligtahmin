// Sezon Tahmini (5. tur, Y6): üç soru — şampiyon, ilk 4, düşenler. Ana toplama EKLENMEZ; ayrı küçük tablo.
//   openSeasonPicker(app, {admin})   tek pencere, her ekranda tek soru, büyük armalar; "İleri" altta (başparmak).
//                                   admin: nihai cevabı girer (season_answers). Lig sırası (kendi tablomuz) armada küçük sayı.
//   openSeasonView(app, player)      salt okunur: seçimler + "şu an tutuyor" ✓ (yalnız işaret; puan değil)
//   seasonCta(app, {compact})        kilitten önce "tahminini yap" kartı (Puan) / ara kartındaki satır (Tahmin)
//   seasonPicksSection(app)          Puan > "Sezon Tahmini" segmenti (kilitten sonra): küçük tablo
// Kilit ve görünürlük lock.js'ten (sunucuda RLS aynı kural). Puan stats-season.seasonPickPoints'ten.

import { CLUBS, SEASON_QUESTIONS, SEASON_POINTS, isPlayer } from "../data.js";
import { seasonLockAt, seasonLocked, canSeeSeasonPick } from "../lock.js";
import { seasonTeamCount } from "../store.js";
import { leagueTable, seasonPickPoints, seasonPickPointsNow, seasonPickStatus } from "../stats.js";
import { h, crest, icon, modal, toast, playerBadge } from "./dom.js";
import { daysUntil } from "./lig.js";

const Q = {
  champion: { label: "Şampiyon", ask: "Şampiyon kim olur?" },
  top4: { label: "İlk 4", ask: "İlk 4'e kimler girer?", hint: "Sıra önemsiz" },
  relegated: { label: "Düşenler", ask: "Hangi takımlar düşer?" },
};
const code = (t) => CLUBS[t]?.code || t;

const LOCK_FMT = (() => {
  try { return new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); } catch { return null; }
})();
export const lockText = (model) => {
  const t = seasonLockAt(model);
  return LOCK_FMT ? LOCK_FMT.format(new Date(t)) : new Date(t).toISOString().slice(0, 16);
};

/** Oyuncunun kaç soruyu cevapladığı (0–3). */
export function picksDone(model, player) {
  const p = model.seasonPicks?.[player] || {};
  return SEASON_QUESTIONS.filter((q) => Array.isArray(p[q]) && p[q].length === seasonTeamCount(model, q)).length;
}

/** Tahmin girilebilir ve eksik mi (ara kartındaki satır / Puan kartı için). */
export const seasonOpenFor = (app) =>
  isPlayer(app.state.me) && !app.readOnly() && !seasonLocked(app.state.model, app.now()) && typeof app.state.store?.saveSeasonPick === "function";

/**
 * Seçici pencere: her ekranda tek soru. Seçim ekran değişince (İleri) kaydedilir. admin: nihai cevap.
 * @param {{admin?: boolean, start?: number}} opts
 */
export function openSeasonPicker(app, { admin = false, start = 0 } = {}) {
  const { state } = app;
  const model = state.model;
  const me = state.me;
  const table = leagueTable(model);
  const rankOf = new Map(table.rows.map((r) => [r.team, r.rank]));
  // armalar kendi lig tablomuzun sırasıyla (seçerken referans); maç yoksa alfabetik
  const teams = table.played ? table.rows.map((r) => r.team) : Object.keys(CLUBS).sort((a, b) => a.localeCompare(b, "tr"));
  const source = admin ? (model.seasonAnswers || {}) : (model.seasonPicks?.[me] || {});
  const picks = Object.fromEntries(SEASON_QUESTIONS.map((q) => [q, Array.isArray(source[q]) ? [...source[q]] : []]));
  const saved = Object.fromEntries(SEASON_QUESTIONS.map((q) => [q, Array.isArray(source[q]) ? [...source[q]] : null]));
  let step = Math.max(0, Math.min(SEASON_QUESTIONS.length - 1, start));
  let busy = false;
  const body = h("div", { class: "sq" });
  let closeFn = null;

  const same = (a, b) => !!a && !!b && a.length === b.length && a.every((t) => b.includes(t));

  async function commit(q) {
    const list = picks[q];
    const need = seasonTeamCount(model, q);
    if (list.length !== need || same(list, saved[q])) return true;
    busy = true;
    paint();
    try {
      if (admin) await app.setSeasonAnswer(q, list);
      else await app.saveSeasonPick(q, list);
      saved[q] = [...list];
      return true;
    } catch (err) {
      busy = false;
      toast(err?.message || "Kaydedilemedi.", "error");
      paint();
      return false;
    } finally {
      busy = false;
    }
  }

  function paint() {
    const q = SEASON_QUESTIONS[step];
    const need = seasonTeamCount(model, q);
    const list = picks[q];
    const full = list.length >= need;
    const tile = (team) => {
      const on = list.includes(team);
      const rank = rankOf.get(team);
      return h("button", {
        type: "button", class: ["sq-team", on ? "is-on" : null], "aria-pressed": on ? "true" : "false",
        "aria-label": `${team}${table.played ? `, ligde ${rank}.` : ""}`,
        disabled: busy || (!on && full && need > 1),
        onclick: () => {
          if (on) picks[q] = list.filter((t) => t !== team);
          else if (need === 1) picks[q] = [team];
          else if (!full) picks[q] = [...list, team];
          paint();
        },
      },
      crest(team, 46),
      h("span", { class: "sq-code" }, code(team)),
      on ? h("span", { class: "sq-check", "aria-hidden": "true" }, icon("check", 14)) : null);
    };
    const last = step === SEASON_QUESTIONS.length - 1;
    // tek gösterge: soru + seçim sayacı; altında tek küçük satır (soru sırası · puan · ipucu). Armalar kendi tablomuzun
    // sırasıyla dizili (sıra numarası yazılmaz).
    const pts = admin ? "nihai cevap" : q === "champion" ? `${SEASON_POINTS.champion} puan` : `takım başı ${SEASON_POINTS[q]}`;
    body.replaceChildren(
      h("div", { class: "sq-head" },
        h("p", { class: "sq-ask" }, Q[q].ask),
        h("span", { class: ["sq-count", full ? "is-full" : null], "aria-label": `${list.length}/${need} seçildi` }, `${list.length}/${need}`)),
      h("p", { class: "sq-step" }, [`${step + 1}/${SEASON_QUESTIONS.length}`, pts, Q[q].hint].filter(Boolean).join(" · ")),
      h("div", { class: "sq-grid", role: "group", "aria-label": Q[q].label }, teams.map(tile)),
      h("div", { class: "sq-foot" },
        h("button", {
          type: "button", class: "btn btn-ghost", disabled: busy,
          onclick: async () => {
            if (step === 0) { closeFn?.(null); return; }
            if (!(await commit(q))) return;
            step--; paint();
          },
        }, step === 0 ? "Vazgeç" : "Geri"),
        admin && saved[q] ? h("button", {
          type: "button", class: "btn btn-ghost", disabled: busy,
          onclick: async () => {
            busy = true; paint();
            try { await app.setSeasonAnswer(q, null); saved[q] = null; picks[q] = []; } catch (err) { toast(err?.message || "Silinemedi.", "error"); }
            busy = false; paint();
          },
        }, "Sil") : null,
        h("button", {
          type: "button", class: "btn btn-primary sq-next", disabled: busy || (list.length > 0 && !full),
          onclick: async () => {
            if (!(await commit(q))) return;
            if (last) { closeFn?.(true); return; }
            step++; paint();
          },
        }, busy ? "Kaydediliyor…" : last ? "Bitti" : "İleri")));
    // ekran değişince başa (pencere içi kaydırma)
    body.closest(".modal-body")?.scrollTo?.({ top: 0 });
  }

  paint();
  const p = modal({ title: admin ? "Sezon cevapları" : "Sezon tahmini", body, wide: true });
  closeFn = body.closest(".modal")?.closeModal || null;
  p.then((v) => {
    const done = picksDone({ ...model, seasonPicks: { [me]: saved } }, me);
    if (v === true && !admin) toast(done === SEASON_QUESTIONS.length ? "Sezon tahminin kaydedildi ✓" : `Sezon tahmini: ${done}/3 soru`);
    app.render();
  });
}

/** Salt okunur seçimler; "şu an tutuyor" ✓ (bizim tabloya göre). Başkasınınki yalnız kilitten sonra. */
export function openSeasonView(app, player) {
  const { state } = app;
  const model = state.model;
  if (!canSeeSeasonPick(model, state.me, player, app.now(), app.isAdmin())) {
    toast("Sezon tahminleri kilitlenince görünür.", "info");
    return;
  }
  const status = seasonPickStatus(model, player);
  const answers = model.seasonAnswers || {};
  const sections = SEASON_QUESTIONS.map((q) => {
    const list = status[q];
    return h("section", { class: "sv-q" },
      h("h3", { class: "sv-k" }, Q[q].label, Array.isArray(answers[q]) ? h("span", { class: "panel-sub" }, " · cevap girildi") : null),
      list ? h("ul", { class: "sv-list" }, list.map((x) => {
        const hit = Array.isArray(answers[q]) ? answers[q].includes(x.team) : null;
        const ok = hit ?? x.holds;
        return h("li", { class: ["sv-team", ok ? "is-hold" : null], title: hit !== null ? (hit ? "Bildi" : "Bilemedi") : x.holds ? "Şu an tutuyor" : "Şu an tutmuyor" },
          crest(x.team, 40),
          h("span", { class: "sv-code" }, code(x.team)),
          ok ? h("span", { class: "sv-mark" }, icon("check", 14)) : null);
      })) : h("p", { class: "fine" }, "Girilmedi"));
  });
  modal({
    title: player === state.me ? "Sezon tahminin" : `${player} · sezon tahmini`,
    body: h("div", { class: "sv" }, sections,
      h("p", { class: "fine" }, Object.keys(answers).length ? "✓ bildi" : "✓ bizim tabloya göre şu an tutuyor")),
    wide: true,
  });
}

/**
 * Kilitten önce: "Sezon tahmini · 2/3 soru · kilit 15 Oca 12:00" kartı (dokununca seçici). compact: ara kartının içindeki
 * tek satır (yalnız eksikse). Kilitten sonra ya da oyuncu değilse null.
 */
export function seasonCta(app, { compact = false } = {}) {
  if (!seasonOpenFor(app)) return null;
  const { state } = app;
  const model = state.model;
  const done = picksDone(model, state.me);
  if (compact && done === SEASON_QUESTIONS.length) return null;
  const days = Math.max(0, daysUntil(seasonLockAt(model), app.now()));
  const status = done === SEASON_QUESTIONS.length ? "Hazır" : `${done}/3 soru`;
  if (compact) {
    return h("button", {
      type: "button", class: "chip chip-season", "aria-label": `Sezon tahmini, ${status}, kilit ${lockText(model)}. Yap`,
      onclick: () => openSeasonPicker(app),
    }, icon("season", 16), h("span", null, "Sezon tahmini ", h("b", null, `${done}/3`)), h("span", { class: "chip-go", "aria-hidden": "true" }, "›"));
  }
  return h("button", {
    type: "button", class: ["sq-cta", done === SEASON_QUESTIONS.length ? "is-done" : null],
    "aria-label": `Sezon tahmini, ${status}, kilit ${lockText(model)}`,
    onclick: () => openSeasonPicker(app),
  },
  h("span", { class: "sq-cta-ico", "aria-hidden": "true" }, icon(done === SEASON_QUESTIONS.length ? "check" : "season", 22)),
  h("span", { class: "sq-cta-text" },
    h("b", null, "Sezon tahmini"),
    h("span", { class: "sq-cta-sub" }, `${status} · kilit ${lockText(model)}${days <= 7 ? ` · ${days ? `${days} gün` : "bugün"}` : ""}`)),
  h("span", { class: "sq-cta-go" }, done === SEASON_QUESTIONS.length ? "Değiştir" : "Yap ›"));
}

/**
 * Puan > Sezon Tahmini (kilitten sonra). Cevap girilmeden: tek sayı "Şu an" = sezon bugün bitseydi alınacak puan
 * (seasonPickPointsNow, kendi tablomuza göre). Cevap girilince: puan (seasonPickPoints). Satıra dokununca seçimler.
 */
export function seasonPicksSection(app) {
  const { state } = app;
  const model = state.model;
  const final = seasonPickPoints(model);
  const live = final.answered.length === 0;
  const table = leagueTable(model);
  const { rows } = live ? seasonPickPointsNow(model, table) : final;
  const cls = ["trow", "sp-row"];
  const list = h("div", { class: "table sp-table" },
    h("div", { class: [...cls, "thead"], "aria-hidden": "true" },
      h("span", { class: "c-rank" }, "#"),
      h("span", { class: "c-name" }, "Oyuncu"),
      h("span", { class: "c-num" }, "Şamp."),
      h("span", { class: "c-pts", title: live ? "Sezon bugün bitseydi" : "Sezon tahmini puanı" }, live ? icon("season", 14) : null, live ? " Şu an" : "Puan")));
  for (const r of rows) {
    const champ = model.seasonPicks?.[r.player]?.champion?.[0] || null;
    const none = r.picked === 0;
    const hits = r.champion + r.top4 + r.relegated;
    list.append(h("button", {
      type: "button", class: [...cls, r.player === state.me ? "is-me" : null],
      "aria-label": `${none ? "" : `${r.rank}. `}${r.player}, ${none ? "tahmin yok" : `${r.points} puan, ${hits} takım ${live ? "şu an tutuyor" : "bildi"}`}`,
      onclick: () => openSeasonView(app, r.player),
    },
    h("span", { class: "c-rank" }, h("span", { class: "rank-num" }, none ? "–" : String(r.rank))),
    h("span", { class: "c-name" }, h("span", { class: "name-line" }, playerBadge(r.player), h("span", { class: "name-text" }, r.player),
      r.picked < 3 ? h("span", { class: "sp-miss", title: "Cevapladığı soru" }, `${r.picked}/3`) : null)),
    h("span", { class: "c-num" }, champ ? crest(champ, 26) : "–"),
    h("span", { class: "c-pts" }, none ? "–" : String(r.points))));
  }
  return h("div", { class: "sp" }, list,
    h("p", { class: "fine legend" }, live ? "Bugünkü tabloya göre · ana puana eklenmez" : "Ana puana eklenmez"));
}
