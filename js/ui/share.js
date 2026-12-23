// Paylaş kartı (5. tur, T1 + U1): tek sabit tasarım, yalnız Gece renkleri (8. tur; SHARE_COLORS). Canvas ile çizilir
// (kütüphane yok), PNG olur; navigator.share({files}) varsa paylaşılır, yoksa indirilir.
// Şablonlar: hafta özeti, oyuncu karnesi, devre şampiyonu, 2026 karnesi. Sayılar motordan (scoring.js / stats.js);
// burada puan hesaplanmaz, yalnız biçimlenir.

import { PLAYERS, HALF_WEEK, WEEKS, CLUBS } from "../data.js";
import { seasonTable, oneAboveGap } from "../scoring.js";
import { weekSummary, karneBoxes, playerStats, halfChampion, honors } from "../stats.js";
import { teamColors, toast } from "./dom.js";

const W = 1080, H = 1350;
const PAD = 72;

/** Gece renkleri (8. tur: tek tarz; css/themes.css :root ile aynı değerler, canvas'ın anladığı biçimde). */
export const SHARE_COLORS = Object.freeze({
  bg: "#1a0a20",
  surface: "#241029",
  surface2: "#2d1533",
  line: "rgba(255,255,255,.18)",
  text: "#fbf6ff",
  muted: "rgba(251,246,255,.74)",
  accent: "#f0c341",
  onAccent: "#241029",
  boardBg: "#0d0410",
  boardInk: "#ffd25a",
});

const DISPLAY = '"Barlow Condensed", "Arial Narrow", system-ui, sans-serif';
const BODY = '"Barlow", system-ui, -apple-system, "Segoe UI", sans-serif';
const font = (w, size, fam = DISPLAY) => `${w} ${size}px ${fam}`;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Metni genişliğe sığdırır (sığmazsa sonuna "…"). */
function fit(ctx, text, max) {
  const t = String(text ?? "");
  if (ctx.measureText(t).width <= max) return t;
  let s = t;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

/** Oyuncunun forması (tuttuğu takımın renkleri), küçük kalkan biçiminde. */
function kit(ctx, player, x, y, size) {
  const [c1, c2] = teamColors(player);
  ctx.save();
  ctx.beginPath();
  const s = size;
  ctx.moveTo(x + s * 0.28, y);
  ctx.lineTo(x + s * 0.72, y);
  ctx.lineTo(x + s, y + s * 0.22);
  ctx.lineTo(x + s * 0.86, y + s * 0.42);
  ctx.lineTo(x + s * 0.78, y + s * 0.38);
  ctx.lineTo(x + s * 0.78, y + s);
  ctx.lineTo(x + s * 0.22, y + s);
  ctx.lineTo(x + s * 0.22, y + s * 0.38);
  ctx.lineTo(x + s * 0.14, y + s * 0.42);
  ctx.lineTo(x, y + s * 0.22);
  ctx.closePath();
  ctx.clip();
  const stripes = 5;
  for (let k = 0; k < stripes; k++) {
    ctx.fillStyle = k % 2 ? c2 : c1;
    ctx.fillRect(x + (k * s) / stripes, y, s / stripes + 1, s);
  }
  ctx.restore();
}

/** Kupa çizimi (devre şampiyonu kartı). */
function trophy(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = s * 0.07;
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.32, cy - s * 0.42);
  ctx.lineTo(cx + s * 0.32, cy - s * 0.42);
  ctx.lineTo(cx + s * 0.3, cy - s * 0.1);
  ctx.quadraticCurveTo(cx + s * 0.26, cy + s * 0.14, cx, cy + s * 0.16);
  ctx.quadraticCurveTo(cx - s * 0.26, cy + s * 0.14, cx - s * 0.3, cy - s * 0.1);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx - s * 0.34, cy - s * 0.22, s * 0.13, Math.PI * 0.5, Math.PI * 1.5);
  ctx.moveTo(cx + s * 0.34, cy - s * 0.35);
  ctx.arc(cx + s * 0.34, cy - s * 0.22, s * 0.13, -Math.PI * 0.5, Math.PI * 0.5);
  ctx.stroke();
  ctx.fillRect(cx - s * 0.05, cy + s * 0.14, s * 0.1, s * 0.16);
  roundRect(ctx, cx - s * 0.22, cy + s * 0.3, s * 0.44, s * 0.1, s * 0.03);
  ctx.fill();
  ctx.restore();
}

/**
 * Kartı çizer. spec: {kicker, title, sub, trophy?, rows?: [{rank, player, value, note, hi}], boxes?: [{label, text, sub}],
 *   lines?: [string], foot}. @returns {HTMLCanvasElement}
 */
export function drawCard(spec) {
  const c = SHARE_COLORS;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  // zemin + üst ışık
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W / 2, -200, 50, W / 2, -200, 900);
  g.addColorStop(0, c.surface2);
  g.addColorStop(1, c.bg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, 760);

  // marka
  ctx.fillStyle = c.accent;
  ctx.beginPath();
  ctx.arc(PAD + 22, PAD + 22, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = c.bg;
  ctx.beginPath();
  for (let k = 0; k < 5; k++) {
    const a = (-90 + k * 72) * Math.PI / 180;
    const x = PAD + 22 + 9 * Math.cos(a), y = PAD + 22 + 9 * Math.sin(a);
    if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = c.text;
  ctx.font = font(800, 40);
  ctx.textBaseline = "middle";
  ctx.fillText("SÜPER LİG TAHMİN", PAD + 62, PAD + 24);

  // başlık
  let y = PAD + 120;
  ctx.textBaseline = "alphabetic";
  if (spec.kicker) {
    ctx.fillStyle = c.accent;
    ctx.font = font(800, 38);
    ctx.fillText(spec.kicker.toLocaleUpperCase("tr"), PAD, y);
    y += 82;
  }
  ctx.fillStyle = c.text;
  ctx.font = font(800, 96);
  ctx.fillText(fit(ctx, spec.title, W - PAD * 2 - (spec.trophy ? 170 : 0)), PAD, y);
  if (spec.trophy) trophy(ctx, W - PAD - 70, y - 40, 150, c.accent);
  y += 56;
  if (spec.sub) {
    ctx.fillStyle = c.muted;
    ctx.font = font(500, 38, BODY);
    ctx.fillText(fit(ctx, spec.sub, W - PAD * 2), PAD, y);
    y += 40;
  }
  y += 36;

  // satırlar (tablo)
  if (spec.rows?.length) {
    const rowH = Math.min(104, Math.floor((H - y - 190) / spec.rows.length));
    const boxH = rowH * spec.rows.length;
    ctx.fillStyle = c.surface;
    roundRect(ctx, PAD, y, W - PAD * 2, boxH, 28);
    ctx.fill();
    spec.rows.forEach((r, k) => {
      const ry = y + k * rowH;
      if (r.hi) {
        ctx.save();
        roundRect(ctx, PAD, y, W - PAD * 2, boxH, 28);
        ctx.clip();
        ctx.fillStyle = c.surface2;
        ctx.fillRect(PAD, ry, W - PAD * 2, rowH);
        ctx.fillStyle = c.accent;
        ctx.fillRect(PAD, ry, 8, rowH);
        ctx.restore();
      }
      if (k) {
        ctx.fillStyle = c.line;
        ctx.fillRect(PAD + 24, ry, W - PAD * 2 - 48, 2);
      }
      const mid = ry + rowH / 2;
      ctx.textBaseline = "middle";
      ctx.fillStyle = c.muted;
      ctx.font = font(800, 44);
      ctx.textAlign = "center";
      ctx.fillText(String(r.rank ?? ""), PAD + 56, mid);
      ctx.textAlign = "left";
      if (r.player && PLAYERS.includes(r.player)) kit(ctx, r.player, PAD + 100, mid - 24, 48);
      ctx.fillStyle = c.text;
      ctx.font = font(r.hi ? 800 : 700, 50);
      ctx.fillText(fit(ctx, r.name ?? r.player, W - PAD * 2 - 420), PAD + 170, mid + 2);
      if (r.note) {
        ctx.fillStyle = c.muted;
        ctx.font = font(500, 32, BODY);
        ctx.textAlign = "right";
        ctx.fillText(r.note, W - PAD - 170, mid + 2);
      }
      ctx.fillStyle = c.accent;
      ctx.font = font(800, 60);
      ctx.textAlign = "right";
      ctx.fillText(String(r.value), W - PAD - 32, mid + 2);
      ctx.textAlign = "left";
    });
    y += boxH + 36;
  }

  // kutular (karne)
  if (spec.boxes?.length) {
    const cols = 2, gap = 24;
    const bw = (W - PAD * 2 - gap) / cols, bh = 196;
    spec.boxes.forEach((b, k) => {
      const wide = spec.boxes.length % 2 === 1 && k === 0;
      const col = wide ? 0 : (k - (spec.boxes.length % 2)) % cols;
      const row = wide ? 0 : Math.floor((k - (spec.boxes.length % 2)) / cols) + (spec.boxes.length % 2);
      const bx = PAD + col * (bw + gap), by = y + row * (bh + gap);
      const w = wide ? W - PAD * 2 : bw;
      ctx.fillStyle = c.surface;
      roundRect(ctx, bx, by, w, bh, 28);
      ctx.fill();
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = c.accent;
      ctx.font = font(800, 84);
      ctx.fillText(fit(ctx, b.text, w - 56), bx + 28, by + 100);
      ctx.fillStyle = c.text;
      ctx.font = font(700, 34, BODY);
      ctx.fillText(fit(ctx, b.label, w - 56), bx + 28, by + 146);
      if (b.sub) {
        ctx.fillStyle = c.muted;
        ctx.font = font(500, 30, BODY);
        ctx.fillText(fit(ctx, b.sub, w - 56), bx + 28, by + 180);
      }
    });
    const rows = Math.ceil(spec.boxes.length / 2);
    y += rows * (bh + gap) + 12;
  }

  // satır metinleri
  if (spec.lines?.length) {
    ctx.textBaseline = "alphabetic";
    for (const line of spec.lines) {
      if (y > H - 170) break;
      ctx.fillStyle = c.text;
      ctx.font = font(500, 40, BODY);
      ctx.fillText(fit(ctx, line, W - PAD * 2), PAD, y + 40);
      y += 64;
    }
  }

  // alt şerit
  ctx.fillStyle = c.accent;
  ctx.fillRect(0, H - 96, W, 96);
  ctx.fillStyle = c.onAccent;
  ctx.font = font(800, 38);
  ctx.textBaseline = "middle";
  ctx.fillText(spec.foot || "2026-27 · arkadaş ligi", PAD, H - 48);
  return canvas;
}

const toBlob = (canvas) => new Promise((resolve) => {
  try { canvas.toBlob((b) => resolve(b), "image/png"); } catch { resolve(null); }
});

/** Kartı çizer, paylaşır (destek varsa) ya da indirir. @returns {"shared"|"downloaded"|"cancel"|"error"} */
export async function shareCard(spec, fileName) {
  try { await document.fonts?.ready; } catch { /* yazı tipi yoksa sistem yazısı */ }
  const blob = await toBlob(drawCard(spec));
  if (!blob) { toast("Kart çizilemedi.", "error"); return "error"; }
  const name = `${fileName}.png`;
  let file = null;
  try { file = new File([blob], name, { type: "image/png" }); } catch { file = null; }
  if (file && typeof navigator !== "undefined" && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: spec.title });
      return "shared";
    } catch (err) {
      if (err?.name === "AbortError") return "cancel";
      // paylaşım reddedildi: indirmeye düş
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast("Kart indirildi.");
  return "downloaded";
}

// ---------- Şablonlar ----------
const minus = (n) => `−${n}`;

/** Hafta özeti kartı. */
export function weekCardSpec(model, week, me = null) {
  const sum = weekSummary(model, week);
  if (!sum) return null;
  const top = sum.table[0]?.points ?? 0;
  const lines = [];
  const code = (t) => CLUBS[t]?.code || t;
  if (sum.bestPick) lines.push(`Haftanın tahmini: ${sum.bestPick.players.slice(0, 2).join(", ")} · ${code(sum.bestPick.home)} ${sum.bestPick.actual.home}-${sum.bestPick.actual.away} ${code(sum.bestPick.away)}`);
  return {
    kicker: sum.final ? "Hafta özeti" : `Hafta özeti · ${sum.resolved}/9 maç`,
    title: `${week}. hafta`,
    sub: sum.winners.length ? `Birinci: ${sum.winners.join(", ")} · ${top} puan` : "Puan yok",
    rows: sum.table.map((r) => ({ rank: r.rank, player: r.player, value: r.points, note: `${r.exact} tam`, hi: r.player === me })),
    lines,
    foot: "2026-27 · haftalık puan",
  };
}

/** Oyuncu karnesi kartı (en fazla 5 kutu). */
export function karneCardSpec(model, player, now = Date.now()) {
  const boxes = karneBoxes(model, player, now);
  const h = honors(model, player, now);
  return {
    kicker: "Karne",
    title: player,
    sub: h.length ? h.map((x) => x.title).join(" · ") : `${seasonTable(model).weeks.length} hafta`,
    trophy: h.length > 0,
    boxes: boxes.map((b) => ({ label: b.label, text: b.text, sub: b.sub })),
    foot: "2026-27 · oyuncu karnesi",
  };
}

/** Devre şampiyonu kartı (dondurulmuş ilk yarı tablosu). */
export function halfCardSpec(model, now = Date.now(), me = null) {
  const half = halfChampion(model, now);
  if (!half.champions.length) return null;
  return {
    kicker: "Devre şampiyonu",
    title: half.champions.join(", "),
    sub: `1–${HALF_WEEK}. hafta · ${half.points} puan`,
    trophy: true,
    rows: half.table.map((r) => ({ rank: r.rank, player: r.player, value: r.points, note: `${r.exact} tam`, hi: r.player === me })),
    foot: "2026-27 · ilk yarı",
  };
}

const TITLE_ORDER = ["ucleme", "kahin", "derbi", "haftanin-adami", "tek-basina", "seri", "eksiksiz"];

/**
 * 2026 karnesi (devre arası, tek kart): sıran, ünvanın (en değerli rozetin), 2. yarı hedefi (bir üstteki fark ve kalan
 * haftaya bölünmüş hali; lider için "liderliği koru").
 */
export function yearCardSpec(model, player, now = Date.now()) {
  const season = seasonTable(model);
  const row = season.rows.find((r) => r.player === player);
  if (!row) return null;
  const st = playerStats(model, player, now);
  const badge = TITLE_ORDER.map((id) => st.badges.find((b) => b.id === id && b.earned)).find(Boolean);
  const gap = oneAboveGap(season.rows, player);
  const left = Math.max(1, WEEKS - season.weeks.length);
  const goal = gap
    ? `${gap.above.join(", ")} ${gap.gap ? minus(gap.gap) : "eşit puan"} · haftada +${(Math.max(gap.gap, 1) / left).toFixed(1).replace(".", ",")}`
    : "Liderliği koru";
  return {
    kicker: "2026 karnesi",
    title: player,
    sub: `${season.weeks.length} hafta · ${row.total} puan`,
    boxes: [
      { label: "sıra", text: `${row.rank}.`, sub: `${PLAYERS.length} oyuncu` },
      { label: "ünvan", text: badge ? badge.name : "Sahada", sub: badge ? badge.detail : null },
      { label: "2. yarı hedefi", text: gap ? (gap.gap ? minus(gap.gap) : "0") : "1.", sub: goal },
    ],
    lines: [
      st.exactPct === null ? null : `Tam skor %${st.exactPct} · taraf %${st.sidePct}`,
      `${st.weeksWon} hafta birinciliği · en uzun seri ${st.streak} maç`,
    ].filter(Boolean),
    foot: "2026 · devre arası",
  };
}
