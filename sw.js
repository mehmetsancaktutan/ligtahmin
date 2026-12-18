// Service worker: bildirim gösterme, bildirime dokununca uygulamayı açma, çevrimdışı yedek.
// Yalnız aynı kökenli GET istekleri önbelleğe girer (önce ağ, olmazsa önbellek). Supabase ve diğer
// kökenler (veri, giriş, supabase-js) hiç önbelleklenmez. Sürüm değişince eski önbellek silinir.

const VERSION = "tahmin-v10-2";   // 10. tur ek: Supabase projesi bağlandı (config.js), demoda saatten sonraki maç "Bitti" yazmaz. v10-1: derbiye joker konmaz (derbi ×2, joker yalnız derbi olmayan maça ×2; çarpan en çok 2). Önceki: v9-2 (8–9. tur: tek tarz Gece, Puan > Haftalar, iki katlı puan satırı, çok yönlü Karşılaştır)
const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/themes.css",
  "./css/app.css",
  "./js/app.js",
  "./icons/icon-192.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(SHELL))
      .catch(() => { /* çevrimdışı kurulum: önbellek sonra dolar */ })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // Supabase, yazı tipi, CDN: dokunma
  // no-cache: tarayıcının HTTP önbelleği (GitHub Pages max-age=600) yeniden doğrulanır; yayından hemen sonra
  // yeni index/app.js ile eski bir modül karışmaz (değişmemişse 304, ucuz).
  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res && res.ok && res.type === "basic") {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: req.mode === "navigate" });
        if (hit) return hit;
        if (req.mode === "navigate") {
          const shell = await caches.match("./index.html");
          if (shell) return shell;
        }
        return new Response("Çevrimdışı", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }),
  );
});

// iOS: her push'ta mutlaka bildirim gösterilmeli, yoksa izin geri alınır.
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {
    try { data = { body: event.data ? event.data.text() : "" }; } catch { data = {}; }
  }
  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const title = str(data.title, 80) || "Süper Lig Tahmin";
  const options = {
    body: str(data.body, 240),
    tag: str(data.tag, 64) || undefined,
    data: { url: str(data.url, 300) || "./" },
    icon: "./icons/icon-192.png",
    badge: "./icons/icon-192.png",
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let target;
  try {
    target = new URL(event.notification.data?.url || "./", self.registration.scope);
    if (target.origin !== self.location.origin) target = new URL("./", self.registration.scope);
  } catch {
    target = new URL("./", self.registration.scope);
  }
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope)) {
        try { await c.focus(); } catch { /* yok say */ }
        try { if (c.url !== target.href && "navigate" in c) await c.navigate(target.href); } catch { /* yok say */ }
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
