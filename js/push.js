// Telefona kur (PWA) ve web push. Tarayıcı API'leri burada; saf yardımcılar Node'da test edilir.
//   iOS: bildirim yalnız ana ekrana eklenmiş uygulamada (iOS 16.4+). İzin isteği dokunuşla, hemen.
//   Android/masaüstü Chrome: normal sekmede de çalışır; "beforeinstallprompt" gelirse "Kur" düğmesi.

/** base64url (VAPID açık anahtarı) -> Uint8Array. Geçersizse null. */
export function urlBase64ToUint8Array(b64) {
  if (typeof b64 !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(b64)) return null;
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const std = (b64 + pad).replace(/-/g, "+").replace(/_/g, "/");
  let bin;
  try { bin = atob(std); } catch { return null; }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Ortam bilgisi (saf: değerler dışarıdan verilebilir). */
export function platformInfo(env = globalThis) {
  const nav = env.navigator || {};
  const ua = String(nav.userAgent || "");
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && Number(nav.maxTouchPoints) > 1);
  const android = /Android/i.test(ua);
  let standalone = nav.standalone === true;
  try { standalone = standalone || !!env.matchMedia?.("(display-mode: standalone)").matches; } catch { /* yok say */ }
  const hasSW = !!nav.serviceWorker;
  const hasPush = hasSW && "PushManager" in env && "Notification" in env;
  return {
    ios, android, standalone,
    pushSupported: hasPush,
    /** iOS'ta push için önce ana ekrana eklemek gerekir */
    needsInstallForPush: ios && !standalone,
    permission: "Notification" in env ? env.Notification.permission : "unsupported",
  };
}

let registration = null;
let installEvent = null;
const installListeners = new Set();

/** Service worker'ı kaydeder (yoksa sessizce geçer). */
export async function registerServiceWorker() {
  try {
    if (!globalThis.navigator?.serviceWorker) return null;
    registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    return registration;
  } catch {
    return null;
  }
}

/** Yeni sürüm var mı diye sw dosyasını yeniden kontrol ettirir (uygulama arka plandan dönünce; sessiz). */
let lastUpdate = 0;
export function updateServiceWorker() {
  if (!registration || Date.now() - lastUpdate < 60000) return;
  lastUpdate = Date.now();
  try { registration.update()?.catch?.(() => {}); } catch { /* yok say */ }
}

async function readyRegistration() {
  if (!globalThis.navigator?.serviceWorker) return null;
  if (!registration) await registerServiceWorker();
  // kayıt başarısızsa `ready` hiç sonuçlanmaz: en çok 3 sn bekle
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(registration), 3000)),
    ]);
  } catch { return registration; }
}

/** "Kur" düğmesi için Android/Chrome kurulum isteğini yakalar. */
export function listenInstallPrompt() {
  globalThis.addEventListener?.("beforeinstallprompt", (e) => {
    e.preventDefault();
    installEvent = e;
    for (const fn of installListeners) fn(true);
  });
  globalThis.addEventListener?.("appinstalled", () => {
    installEvent = null;
    for (const fn of installListeners) fn(false);
  });
}
export const canPromptInstall = () => !!installEvent;
export function onInstallAvailable(fn) { installListeners.add(fn); return () => installListeners.delete(fn); }
export async function promptInstall() {
  if (!installEvent) return "unavailable";
  const e = installEvent;
  installEvent = null;
  e.prompt();
  try { return (await e.userChoice)?.outcome || "dismissed"; } catch { return "dismissed"; }
}

/** Bu cihazın mevcut aboneliği (yoksa null). */
export async function currentSubscription() {
  try {
    const reg = await readyRegistration();
    return (await reg?.pushManager?.getSubscription()) || null;
  } catch {
    return null;
  }
}

/**
 * Bildirimleri açar. DOKUNUŞ İŞLEYİCİSİNDEN doğrudan çağır; anahtar önceden alınmış olmalı
 * (iOS izin isteğini dokunuşa bağlı ister). Dönüş: "ok" | "denied" | "default" | "unsupported" | "nokey".
 * Abonelik nesnesi store.savePushSub ile kaydedilir.
 */
export async function enablePush(store, vapidKey) {
  const info = platformInfo();
  if (!info.pushSupported) return "unsupported";
  const key = urlBase64ToUint8Array(vapidKey);
  if (!key) return "nokey";
  let perm = Notification.permission;
  if (perm !== "granted") perm = await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "denied" : "default";
  const reg = await readyRegistration();
  if (!reg?.pushManager) return "unsupported";
  let sub = await reg.pushManager.getSubscription();
  // anahtar değiştiyse eski abonelik geçersiz: yenile
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) {
    try { await sub.unsubscribe(); } catch { /* yok say */ }
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await store.savePushSub(sub);
  return "ok";
}

function sameKey(a, b) {
  if (!a) return true; // tarayıcı bildirmiyorsa olduğu gibi bırak
  const x = new Uint8Array(a);
  if (x.length !== b.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== b[i]) return false;
  return true;
}

/** Bu cihazda bildirimleri kapatır (aboneliği siler). */
export async function disablePush(store) {
  const sub = await currentSubscription();
  if (!sub) return;
  try { await store.deletePushSub(sub.endpoint); } catch { /* sunucuda yoksa da devam */ }
  try { await sub.unsubscribe(); } catch { /* yok say */ }
}

/** Uygulama ikonu rozeti (destekleniyorsa): tahminsiz açık maç sayısı. */
export function setBadge(n) {
  try {
    if (n > 0) globalThis.navigator?.setAppBadge?.(n)?.catch?.(() => {});
    else globalThis.navigator?.clearAppBadge?.()?.catch?.(() => {});
  } catch { /* yok say */ }
}
