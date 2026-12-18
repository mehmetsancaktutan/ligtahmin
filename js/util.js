// Saf yardımcılar (DOM yok). Tarayıcı ve Node testleri aynı dosyayı kullanır.

/** Prototipsiz sözlük: "__proto__" gibi anahtarlar güvenli. */
export const dict = () => Object.create(null);

export const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

export const isPlainObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Metni HTML'e güvenle koymak için tek kaçış yardımcısı. (Arayüz çoğunlukla textContent kullanır.) */
export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** "12" -> 12; "012", "1e1", " 3" gibi biçimler -> null. */
export function canonicalInt(key) {
  if (typeof key !== "string" || !/^(0|[1-9][0-9]{0,3})$/.test(key)) return null;
  return Number(key);
}

// ---------- Saat: Europe/Istanbul (2016'dan beri sabit UTC+3, yaz saati yok) ----------
const IST_OFFSET_MS = 3 * 60 * 60 * 1000;
const pad = (n) => String(n).padStart(2, "0");

/** ISO -> datetime-local değeri ("2026-12-13T19:00"), İstanbul saatiyle. */
export function isoToIstanbulInput(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** datetime-local değeri (İstanbul saati) -> ISO (UTC). Geçersizse null. */
export function istanbulInputToIso(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(value);
  if (!m) return null;
  const [, y, mo, da, h, mi] = m.map(Number);
  const utc = Date.UTC(y, mo - 1, da, h, mi) - IST_OFFSET_MS;
  return Number.isFinite(utc) ? new Date(utc).toISOString() : null;
}

/** Geçerli bir ISO zaman damgası mı? Normalleştirilmiş hali ya da null döner. */
export function normalizeIso(value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const DATE_FMT = (() => {
  try {
    return new Intl.DateTimeFormat("tr-TR", {
      timeZone: "Europe/Istanbul", weekday: "short", day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit",
    });
  } catch {
    return null;
  }
})();

/** "13 Ara Paz 19:00" biçiminde İstanbul saati. */
export function formatIstanbul(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  if (DATE_FMT) return DATE_FMT.format(new Date(t));
  return isoToIstanbulInput(iso).replace("T", " ");
}

/** Kalan süre: "1 g 4 s", "3 s 12 dk", "12 dk", "1 dk". */
export function formatCountdown(ms) {
  if (!(ms > 0)) return "0 dk";
  const min = Math.floor(ms / 60000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return `${d} g ${h} s`;
  if (h > 0) return `${h} s ${m} dk`;
  return `${Math.max(1, m)} dk`;
}

/** Tohumlu, deterministik rastgele sayı üreteci (mulberry32). */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Türkçe isim sıralaması. */
export const compareNames = (a, b) => a.localeCompare(b, "tr");

/** Asılı kalan isteğe süre sınırı (zayıf mobil bağlantı): süre dolunca code="TIMEOUT" hatasıyla reddeder. */
export function withTimeout(promise, ms, message = "Bağlantı yavaş; tekrar dene.") {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(message), { code: "TIMEOUT" })), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
