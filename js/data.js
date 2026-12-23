// Sabit veri: kulüpler, 34 haftalık fikstür, oyuncular. Eski siteden birebir alındı.

export const WEEKS = 34;
export const MATCHES_PER_WEEK = 9;
export const SCORE_MAX = 99;   // veri sınırı (Supabase şemasıyla aynı)
export const INPUT_MAX = 20;   // ekrandaki giriş sınırı

/** Kulüp adı -> kısa kod, forma renkleri, logo dosyası (depo kökünde). */
export const CLUBS = Object.freeze({
  "Galatasaray": { code: "GS", c1: "#A32638", c2: "#F5B301", logo: "exgalatasaray.png" },
  "Arca Çorum FK": { code: "ÇOR", c1: "#B01E2C", c2: "#151515", logo: "corumfk.png" },
  "Kasımpaşa": { code: "KAS", c1: "#0F2A5C", c2: "#3a5a9c", logo: "kasimpasa.png" },
  "Trabzonspor": { code: "TS", c1: "#7A1F3D", c2: "#122A55", logo: "ts.png" },
  "Konyaspor": { code: "KON", c1: "#0E7A3D", c2: "#3aa866", logo: "konyaspor2.png" },
  "Çaykur Rizespor": { code: "RİZ", c1: "#127A4E", c2: "#0B2A55", logo: "rize.png" },
  "Gençlerbirliği": { code: "GB", c1: "#A6192E", c2: "#151515", logo: "genclerbirligi.png" },
  "Fenerbahçe": { code: "FB", c1: "#132A6B", c2: "#F6C500", logo: "fenerbahce.png" },
  "Gaziantep FK": { code: "GFK", c1: "#A6192E", c2: "#151515", logo: "gaziantepfk.png" },
  "Corendon Alanyaspor": { code: "ALN", c1: "#E8720C", c2: "#127A4E", logo: "alanyaspor1.png" },
  "İstanbul Başakşehir": { code: "İBFK", c1: "#E8720C", c2: "#0F2A5C", logo: "istanbulbasaksehir.png" },
  "Kocaelispor": { code: "KCE", c1: "#127A4E", c2: "#151515", logo: "kocaelispor11.png" },
  "Amed Sportif Faaliyetler": { code: "AMED", c1: "#C8102E", c2: "#127A4E", logo: "tff02.png" },
  "Erzurumspor FK": { code: "EZS", c1: "#0F3E8C", c2: "#3a6ac2", logo: "Erzurumsporfk.png" },
  "Beşiktaş": { code: "BJK", c1: "#151515", c2: "#3a3a3a", logo: "exbesiktas51.png" },
  "Eyüpspor": { code: "EYP", c1: "#5B2A86", c2: "#F6C500", logo: "eyupspor.png" },
  "Samsunspor": { code: "SAM", c1: "#C8102E", c2: "#151515", logo: "samsunspor.png" },
  "Göztepe": { code: "GÖZ", c1: "#F2C230", c2: "#C8102E", logo: "goztepe1.png" },
});

/** FIXTURES[hafta-1][maçSırası] = [ev, deplasman] */
export const FIXTURES = Object.freeze([
  /*  1 */ [["Galatasaray","Arca Çorum FK"],["Kasımpaşa","Trabzonspor"],["Konyaspor","Çaykur Rizespor"],["Gaziantep FK","Corendon Alanyaspor"],["Gençlerbirliği","Fenerbahçe"],["İstanbul Başakşehir","Kocaelispor"],["Amed Sportif Faaliyetler","Erzurumspor FK"],["Beşiktaş","Eyüpspor"],["Samsunspor","Göztepe"]],
  /*  2 */ [["Erzurumspor FK","Galatasaray"],["Çaykur Rizespor","Samsunspor"],["Arca Çorum FK","Kasımpaşa"],["Fenerbahçe","Konyaspor"],["Trabzonspor","İstanbul Başakşehir"],["Eyüpspor","Gaziantep FK"],["Corendon Alanyaspor","Beşiktaş"],["Göztepe","Gençlerbirliği"],["Kocaelispor","Amed Sportif Faaliyetler"]],
  /*  3 */ [["Gençlerbirliği","Erzurumspor FK"],["Konyaspor","Kocaelispor"],["Gaziantep FK","Çaykur Rizespor"],["Galatasaray","Göztepe"],["Eyüpspor","Corendon Alanyaspor"],["İstanbul Başakşehir","Kasımpaşa"],["Samsunspor","Fenerbahçe"],["Amed Sportif Faaliyetler","Trabzonspor"],["Beşiktaş","Arca Çorum FK"]],
  /*  4 */ [["Trabzonspor","Gençlerbirliği"],["Kasımpaşa","Amed Sportif Faaliyetler"],["İstanbul Başakşehir","Galatasaray"],["Çaykur Rizespor","Corendon Alanyaspor"],["Göztepe","Gaziantep FK"],["Arca Çorum FK","Eyüpspor"],["Fenerbahçe","Beşiktaş"],["Kocaelispor","Samsunspor"],["Erzurumspor FK","Konyaspor"]],
  /*  5 */ [["Gaziantep FK","Fenerbahçe"],["Eyüpspor","Çaykur Rizespor"],["Corendon Alanyaspor","Göztepe"],["Amed Sportif Faaliyetler","İstanbul Başakşehir"],["Gençlerbirliği","Kasımpaşa"],["Konyaspor","Trabzonspor"],["Galatasaray","Kocaelispor"],["Beşiktaş","Erzurumspor FK"],["Samsunspor","Arca Çorum FK"]],
  /*  6 */ [["Trabzonspor","Galatasaray"],["Kasımpaşa","Konyaspor"],["İstanbul Başakşehir","Gençlerbirliği"],["Amed Sportif Faaliyetler","Beşiktaş"],["Göztepe","Çaykur Rizespor"],["Arca Çorum FK","Corendon Alanyaspor"],["Fenerbahçe","Eyüpspor"],["Kocaelispor","Gaziantep FK"],["Erzurumspor FK","Samsunspor"]],
  /*  7 */ [["Gaziantep FK","Arca Çorum FK"],["Eyüpspor","Göztepe"],["Corendon Alanyaspor","Erzurumspor FK"],["Çaykur Rizespor","Fenerbahçe"],["Gençlerbirliği","Amed Sportif Faaliyetler"],["Konyaspor","İstanbul Başakşehir"],["Galatasaray","Kasımpaşa"],["Beşiktaş","Kocaelispor"],["Samsunspor","Trabzonspor"]],
  /*  8 */ [["Trabzonspor","Beşiktaş"],["Kasımpaşa","Samsunspor"],["İstanbul Başakşehir","Gaziantep FK"],["Amed Sportif Faaliyetler","Konyaspor"],["Gençlerbirliği","Galatasaray"],["Arca Çorum FK","Çaykur Rizespor"],["Fenerbahçe","Corendon Alanyaspor"],["Kocaelispor","Göztepe"],["Erzurumspor FK","Eyüpspor"]],
  /*  9 */ [["Gaziantep FK","Erzurumspor FK"],["Eyüpspor","Kasımpaşa"],["Corendon Alanyaspor","Kocaelispor"],["Çaykur Rizespor","Trabzonspor"],["Göztepe","Arca Çorum FK"],["Konyaspor","Gençlerbirliği"],["Galatasaray","Fenerbahçe"],["Beşiktaş","İstanbul Başakşehir"],["Samsunspor","Amed Sportif Faaliyetler"]],
  /* 10 */ [["Trabzonspor","Gaziantep FK"],["Kasımpaşa","Beşiktaş"],["İstanbul Başakşehir","Samsunspor"],["Amed Sportif Faaliyetler","Eyüpspor"],["Gençlerbirliği","Corendon Alanyaspor"],["Konyaspor","Galatasaray"],["Fenerbahçe","Göztepe"],["Kocaelispor","Çaykur Rizespor"],["Erzurumspor FK","Arca Çorum FK"]],
  /* 11 */ [["Gaziantep FK","Kasımpaşa"],["Eyüpspor","Kocaelispor"],["Corendon Alanyaspor","Trabzonspor"],["Çaykur Rizespor","Erzurumspor FK"],["Göztepe","İstanbul Başakşehir"],["Arca Çorum FK","Fenerbahçe"],["Galatasaray","Amed Sportif Faaliyetler"],["Beşiktaş","Gençlerbirliği"],["Samsunspor","Konyaspor"]],
  /* 12 */ [["Trabzonspor","Eyüpspor"],["Kasımpaşa","Corendon Alanyaspor"],["İstanbul Başakşehir","Arca Çorum FK"],["Amed Sportif Faaliyetler","Çaykur Rizespor"],["Gençlerbirliği","Gaziantep FK"],["Konyaspor","Beşiktaş"],["Galatasaray","Samsunspor"],["Kocaelispor","Fenerbahçe"],["Erzurumspor FK","Göztepe"]],
  /* 13 */ [["Gaziantep FK","Amed Sportif Faaliyetler"],["Eyüpspor","İstanbul Başakşehir"],["Corendon Alanyaspor","Konyaspor"],["Çaykur Rizespor","Kasımpaşa"],["Göztepe","Trabzonspor"],["Arca Çorum FK","Kocaelispor"],["Fenerbahçe","Erzurumspor FK"],["Beşiktaş","Galatasaray"],["Samsunspor","Gençlerbirliği"]],
  /* 14 */ [["Trabzonspor","Arca Çorum FK"],["Kasımpaşa","Göztepe"],["İstanbul Başakşehir","Fenerbahçe"],["Amed Sportif Faaliyetler","Corendon Alanyaspor"],["Gençlerbirliği","Eyüpspor"],["Konyaspor","Gaziantep FK"],["Galatasaray","Çaykur Rizespor"],["Beşiktaş","Samsunspor"],["Erzurumspor FK","Kocaelispor"]],
  /* 15 */ [["Gaziantep FK","Beşiktaş"],["Eyüpspor","Galatasaray"],["Corendon Alanyaspor","Samsunspor"],["Çaykur Rizespor","İstanbul Başakşehir"],["Göztepe","Konyaspor"],["Arca Çorum FK","Amed Sportif Faaliyetler"],["Fenerbahçe","Trabzonspor"],["Kocaelispor","Gençlerbirliği"],["Erzurumspor FK","Kasımpaşa"]],
  /* 16 */ [["Trabzonspor","Kocaelispor"],["Kasımpaşa","Fenerbahçe"],["İstanbul Başakşehir","Erzurumspor FK"],["Amed Sportif Faaliyetler","Göztepe"],["Gençlerbirliği","Arca Çorum FK"],["Konyaspor","Eyüpspor"],["Galatasaray","Corendon Alanyaspor"],["Beşiktaş","Çaykur Rizespor"],["Samsunspor","Gaziantep FK"]],
  /* 17 */ [["Gaziantep FK","Galatasaray"],["Eyüpspor","Samsunspor"],["Corendon Alanyaspor","İstanbul Başakşehir"],["Çaykur Rizespor","Gençlerbirliği"],["Göztepe","Beşiktaş"],["Arca Çorum FK","Konyaspor"],["Fenerbahçe","Amed Sportif Faaliyetler"],["Kocaelispor","Kasımpaşa"],["Erzurumspor FK","Trabzonspor"]],
  /* 18 */ [["Corendon Alanyaspor","Gaziantep FK"],["Trabzonspor","Kasımpaşa"],["Kocaelispor","İstanbul Başakşehir"],["Erzurumspor FK","Amed Sportif Faaliyetler"],["Fenerbahçe","Gençlerbirliği"],["Çaykur Rizespor","Konyaspor"],["Arca Çorum FK","Galatasaray"],["Eyüpspor","Beşiktaş"],["Göztepe","Samsunspor"]],
  /* 19 */ [["İstanbul Başakşehir","Trabzonspor"],["Gaziantep FK","Eyüpspor"],["Beşiktaş","Corendon Alanyaspor"],["Samsunspor","Çaykur Rizespor"],["Gençlerbirliği","Göztepe"],["Kasımpaşa","Arca Çorum FK"],["Konyaspor","Fenerbahçe"],["Amed Sportif Faaliyetler","Kocaelispor"],["Galatasaray","Erzurumspor FK"]],
  /* 20 */ [["Çaykur Rizespor","Gaziantep FK"],["Corendon Alanyaspor","Eyüpspor"],["Kasımpaşa","İstanbul Başakşehir"],["Trabzonspor","Amed Sportif Faaliyetler"],["Erzurumspor FK","Gençlerbirliği"],["Kocaelispor","Konyaspor"],["Göztepe","Galatasaray"],["Arca Çorum FK","Beşiktaş"],["Fenerbahçe","Samsunspor"]],
  /* 21 */ [["Gençlerbirliği","Trabzonspor"],["Amed Sportif Faaliyetler","Kasımpaşa"],["Galatasaray","İstanbul Başakşehir"],["Corendon Alanyaspor","Çaykur Rizespor"],["Gaziantep FK","Göztepe"],["Eyüpspor","Arca Çorum FK"],["Beşiktaş","Fenerbahçe"],["Samsunspor","Kocaelispor"],["Konyaspor","Erzurumspor FK"]],
  /* 22 */ [["Fenerbahçe","Gaziantep FK"],["Çaykur Rizespor","Eyüpspor"],["Göztepe","Corendon Alanyaspor"],["İstanbul Başakşehir","Amed Sportif Faaliyetler"],["Kasımpaşa","Gençlerbirliği"],["Trabzonspor","Konyaspor"],["Kocaelispor","Galatasaray"],["Erzurumspor FK","Beşiktaş"],["Arca Çorum FK","Samsunspor"]],
  /* 23 */ [["Galatasaray","Trabzonspor"],["Konyaspor","Kasımpaşa"],["Gençlerbirliği","İstanbul Başakşehir"],["Beşiktaş","Amed Sportif Faaliyetler"],["Çaykur Rizespor","Göztepe"],["Corendon Alanyaspor","Arca Çorum FK"],["Eyüpspor","Fenerbahçe"],["Gaziantep FK","Kocaelispor"],["Samsunspor","Erzurumspor FK"]],
  /* 24 */ [["Arca Çorum FK","Gaziantep FK"],["Göztepe","Eyüpspor"],["Erzurumspor FK","Corendon Alanyaspor"],["Fenerbahçe","Çaykur Rizespor"],["Amed Sportif Faaliyetler","Gençlerbirliği"],["İstanbul Başakşehir","Konyaspor"],["Kasımpaşa","Galatasaray"],["Kocaelispor","Beşiktaş"],["Trabzonspor","Samsunspor"]],
  /* 25 */ [["Beşiktaş","Trabzonspor"],["Samsunspor","Kasımpaşa"],["Gaziantep FK","İstanbul Başakşehir"],["Konyaspor","Amed Sportif Faaliyetler"],["Galatasaray","Gençlerbirliği"],["Çaykur Rizespor","Arca Çorum FK"],["Corendon Alanyaspor","Fenerbahçe"],["Göztepe","Kocaelispor"],["Eyüpspor","Erzurumspor FK"]],
  /* 26 */ [["Erzurumspor FK","Gaziantep FK"],["Kasımpaşa","Eyüpspor"],["Kocaelispor","Corendon Alanyaspor"],["Trabzonspor","Çaykur Rizespor"],["Arca Çorum FK","Göztepe"],["Gençlerbirliği","Konyaspor"],["Fenerbahçe","Galatasaray"],["İstanbul Başakşehir","Beşiktaş"],["Amed Sportif Faaliyetler","Samsunspor"]],
  /* 27 */ [["Gaziantep FK","Trabzonspor"],["Beşiktaş","Kasımpaşa"],["Samsunspor","İstanbul Başakşehir"],["Eyüpspor","Amed Sportif Faaliyetler"],["Corendon Alanyaspor","Gençlerbirliği"],["Galatasaray","Konyaspor"],["Göztepe","Fenerbahçe"],["Çaykur Rizespor","Kocaelispor"],["Arca Çorum FK","Erzurumspor FK"]],
  /* 28 */ [["Kasımpaşa","Gaziantep FK"],["Kocaelispor","Eyüpspor"],["Trabzonspor","Corendon Alanyaspor"],["Erzurumspor FK","Çaykur Rizespor"],["İstanbul Başakşehir","Göztepe"],["Fenerbahçe","Arca Çorum FK"],["Amed Sportif Faaliyetler","Galatasaray"],["Gençlerbirliği","Beşiktaş"],["Konyaspor","Samsunspor"]],
  /* 29 */ [["Eyüpspor","Trabzonspor"],["Corendon Alanyaspor","Kasımpaşa"],["Arca Çorum FK","İstanbul Başakşehir"],["Çaykur Rizespor","Amed Sportif Faaliyetler"],["Gaziantep FK","Gençlerbirliği"],["Beşiktaş","Konyaspor"],["Samsunspor","Galatasaray"],["Fenerbahçe","Kocaelispor"],["Göztepe","Erzurumspor FK"]],
  /* 30 */ [["Amed Sportif Faaliyetler","Gaziantep FK"],["İstanbul Başakşehir","Eyüpspor"],["Konyaspor","Corendon Alanyaspor"],["Kasımpaşa","Çaykur Rizespor"],["Trabzonspor","Göztepe"],["Kocaelispor","Arca Çorum FK"],["Erzurumspor FK","Fenerbahçe"],["Galatasaray","Beşiktaş"],["Gençlerbirliği","Samsunspor"]],
  /* 31 */ [["Arca Çorum FK","Trabzonspor"],["Göztepe","Kasımpaşa"],["Fenerbahçe","İstanbul Başakşehir"],["Corendon Alanyaspor","Amed Sportif Faaliyetler"],["Eyüpspor","Gençlerbirliği"],["Gaziantep FK","Konyaspor"],["Çaykur Rizespor","Galatasaray"],["Samsunspor","Beşiktaş"],["Kocaelispor","Erzurumspor FK"]],
  /* 32 */ [["Beşiktaş","Gaziantep FK"],["Galatasaray","Eyüpspor"],["Samsunspor","Corendon Alanyaspor"],["İstanbul Başakşehir","Çaykur Rizespor"],["Konyaspor","Göztepe"],["Amed Sportif Faaliyetler","Arca Çorum FK"],["Trabzonspor","Fenerbahçe"],["Gençlerbirliği","Kocaelispor"],["Kasımpaşa","Erzurumspor FK"]],
  /* 33 */ [["Kocaelispor","Trabzonspor"],["Fenerbahçe","Kasımpaşa"],["Erzurumspor FK","İstanbul Başakşehir"],["Göztepe","Amed Sportif Faaliyetler"],["Arca Çorum FK","Gençlerbirliği"],["Eyüpspor","Konyaspor"],["Corendon Alanyaspor","Galatasaray"],["Çaykur Rizespor","Beşiktaş"],["Gaziantep FK","Samsunspor"]],
  /* 34 */ [["Galatasaray","Gaziantep FK"],["Samsunspor","Eyüpspor"],["İstanbul Başakşehir","Corendon Alanyaspor"],["Gençlerbirliği","Çaykur Rizespor"],["Beşiktaş","Göztepe"],["Konyaspor","Arca Çorum FK"],["Amed Sportif Faaliyetler","Fenerbahçe"],["Kasımpaşa","Kocaelispor"],["Trabzonspor","Erzurumspor FK"]],
]);

export const PLAYERS = Object.freeze(["Batuhan", "Bora", "Furkan", "Ahmet", "Rıdvan", "Emre", "Samet"]);
export const ADMIN = "Admin";

/** Oyuncu -> takım kodu (kurulum değeri; güncel takım playerTeam — admin değiştirebilir, Supabase players.team). */
export const PLAYER_TEAM = Object.freeze({
  "Batuhan": "gs", "Bora": "gs",
  "Furkan": "bjk", "Ahmet": "bjk", "Samet": "bjk",
  "Emre": "fb",
  "Rıdvan": "tr",
});

/** Forma seçenekleri (SQL admin_set_team ile aynı kodlar). */
export const TEAM_NAMES = Object.freeze({ gs: "Galatasaray", fb: "Fenerbahçe", bjk: "Beşiktaş", ts: "Trabzonspor", tr: "Milli Takım" });

/** Takım kodu -> [renk1, renk2] (çapraz ikiye bölünmüş rozet). */
export const TEAM_COLORS = Object.freeze({
  ts: ["#7A1F3D", "#5AB0E2"],
  gs: ["#A32638", "#F2A93B"],
  bjk: ["#0a0a0a", "#ffffff"],
  fb: ["#132A6B", "#F6C500"],
  tr: ["#E30A17", "#ffffff"],
});

// 14. iş: admin'in değiştirdiği takımlar (depo yükleyince app.js yazar; yoksa kurulum değeri).
let teamOverride = {};
/** {oyuncu: takım kodu}; bilinmeyen oyuncu/kod atlanır. */
export function setPlayerTeams(map) {
  teamOverride = {};
  for (const p of PLAYERS) if (Object.prototype.hasOwnProperty.call(TEAM_NAMES, map?.[p])) teamOverride[p] = map[p];
}
/** Oyuncunun güncel takım kodu. */
export const playerTeam = (p) => teamOverride[p] ?? PLAYER_TEAM[p];

const PLAYER_SET = new Set(PLAYERS);
export const isPlayer = (name) => typeof name === "string" && PLAYER_SET.has(name);
export const isWeek = (w) => Number.isInteger(w) && w >= 1 && w <= WEEKS;
export const isIdx = (i) => Number.isInteger(i) && i >= 0 && i < MATCHES_PER_WEEK;
export const isScore = (v) => Number.isInteger(v) && v >= 0 && v <= SCORE_MAX;
export const weekList = () => Array.from({ length: WEEKS }, (_, i) => i + 1);

// ---------- 5. tur: sezon içi yarışmalar (supabase/80_season.sql ile aynı) ----------
/** Güncel sezon (yeni tabloların season sütunu; public.current_season()). */
export const SEASON = "2026-27";
/** İlk yarının son haftası: devre şampiyonu 1–17, 2. Yarı tablosu 18–34 (fikstür haftası). */
export const HALF_WEEK = 17;
/** Kış Kupası: çeyrek final 18, yarı final 19, final 20. hafta. */
export const CUP_WEEKS = Object.freeze({ ceyrek: 18, yari: 19, final: 20 });
/** Sezon soruları; sıra ekrandaki sıradır. */
export const SEASON_QUESTIONS = Object.freeze(["champion", "top4", "relegated"]);
/** Sezon tahmini kilidi (app_settings season_lock_at varsayılanı). */
export const DEFAULT_SEASON_LOCK_AT = "2027-01-15T09:00:00.000Z";   // 15 Ocak 2027 12:00 İstanbul
export const DEFAULT_RELEGATION_COUNT = 3;
/** Sezon tahmini puanı: şampiyon 10, ilk 4'te bilinen her takım 3, düşen bilinen her takım 3. */
export const SEASON_POINTS = Object.freeze({ champion: 10, top4: 3, relegated: 3 });
export const isTeam = (t) => typeof t === "string" && Object.prototype.hasOwnProperty.call(CLUBS, t);
