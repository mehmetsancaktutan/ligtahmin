// Service worker: bildirim gösterme, bildirime dokununca uygulamayı açma, çevrimdışı yedek.
// Yalnız aynı kökenli GET istekleri önbelleğe girer (önce ağ, olmazsa önbellek). Supabase ve diğer
// kökenler (veri, giriş) hiç önbelleklenmez. Sürüm değişince eski önbellek silinir.

const VERSION = "tahmin-v16-1";   // 15. iş: gerçek veriyle ekran düzeltmeleri, yerel fontlar, hatırlatma 24/3/1 saat. Önceki: v14-1 admin yetkileri (kilidi aç, tahmin düzelt, maç saati). Önceki: v13-1 (tahmin kapanışı ayarı), v11-1 (11. tur genel kontrol), v10-2 (Supabase bağlandı, derbiye joker yok)
// Uygulamanın açılması için gereken her dosya (sayfa, stil, BÜTÜN modüller, ikonlar). Kurulumda hepsi birden önbelleğe girer;
// biri bile inmezse kurulum başarısız olur ve eski sürüm (tam önbelleğiyle) çalışmaya devam eder, tarayıcı sonra yeniden dener.
// Modül eklenince/silinince bu liste de değişmeli: tools/test/static.test.js js/ ve css/ altındaki dosyalarla karşılaştırır.
const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/fonts.css",
  "./css/themes.css",
  "./css/app.css",
  "./js/app.js", "./js/config.js", "./js/data-history.js", "./js/data-teams.js", "./js/data.js", "./js/demo-real.js",
  "./js/demo-seed.js", "./js/league.js", "./js/legacy.js", "./js/lock.js", "./js/push.js", "./js/scoring.js",
  "./js/stats-core.js", "./js/stats-extra.js", "./js/stats-history.js", "./js/stats-season.js", "./js/stats.js",
  "./js/store-demo.js", "./js/store-supabase.js", "./js/store.js", "./js/util.js",
  "./js/ui/admin.js", "./js/ui/admin-tools.js", "./js/ui/dom.js", "./js/ui/h2h.js", "./js/ui/history.js", "./js/ui/lig.js", "./js/ui/live.js",
  "./js/ui/login.js", "./js/ui/moments.js", "./js/ui/predict.js", "./js/ui/season.js", "./js/ui/settings.js",
  "./js/ui/share.js", "./js/ui/standings.js", "./js/ui/stats.js", "./js/ui/viz.js",
  "./fonts/barlow-400-latin-ext.woff2", "./fonts/barlow-400-latin.woff2", "./fonts/barlow-500-latin-ext.woff2", "./fonts/barlow-500-latin.woff2",
  "./fonts/barlow-600-latin-ext.woff2", "./fonts/barlow-600-latin.woff2", "./fonts/barlow-700-latin-ext.woff2", "./fonts/barlow-700-latin.woff2",
  "./fonts/barlow-condensed-500-latin-ext.woff2", "./fonts/barlow-condensed-500-latin.woff2", "./fonts/barlow-condensed-600-latin-ext.woff2", "./fonts/barlow-condensed-600-latin.woff2",
  "./fonts/barlow-condensed-700-latin-ext.woff2", "./fonts/barlow-condensed-700-latin.woff2", "./fonts/barlow-condensed-800-latin-ext.woff2", "./fonts/barlow-condensed-800-latin.woff2",
  "./lib/supabase-js-2.120.0.js",
  "./icons/favicon-64.png", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png", "./icons/badge-96.png",
];
// Takım logoları (~2 MB): kurulumu bekletmez, inemeyen atlanır (logo yoksa kartta kısaltma görünür).
const LOGOS = [
  "./Erzurumsporfk.png", "./alanyaspor1.png", "./corumfk.png", "./exbesiktas51.png", "./exgalatasaray.png", "./eyupspor.png",
  "./fenerbahce.png", "./gaziantepfk.png", "./genclerbirligi.png", "./goztepe1.png", "./istanbulbasaksehir.png",
  "./kasimpasa.png", "./kocaelispor11.png", "./konyaspor2.png", "./rize.png", "./samsunspor.png", "./tff02.png", "./ts.png",
];
// cache: "reload": GitHub Pages'in 10 dakikalık HTTP önbelleğinden eski bir modül yeni önbelleğe karışmasın.
const fresh = (u) => new Request(u, { cache: "reload" });

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL.map(fresh));
    self.skipWaiting();
    // logolar arka planda (kurulumu bekletmez)
    Promise.allSettled(LOGOS.map((u) => c.add(fresh(u)))).catch(() => {});
  })());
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
  if (url.origin !== self.location.origin) return;   // Supabase: dokunma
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
    badge: "./icons/badge-96.png",   // Android rozeti yalnız saydamlığı kullanır: tek renk, saydam zemin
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
