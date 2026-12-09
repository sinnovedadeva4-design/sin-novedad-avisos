// Service worker de Sin Novedad: permite instalar la app, abrirla sin conexión y recibir avisos.
const CACHE = "sin-novedad-v5";
const EXT = "sin-novedad-ext-v1"; // librerías de Firebase y letras (no cambian: versión fija)
const SHELL = ["./", "index.html", "config.js", "firebase-shim.js", "push.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== EXT).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Red primero, pero sin esperar eternamente: si la red tarda más de 2,5 s se abre lo guardado
// (y la versión nueva queda guardada para la próxima vez).
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  // Sin conexión: las librerías de Firebase (versión fija) y las letras se guardan la primera vez y luego salen de la caché.
  if (e.request.method === "GET" && (u.href.startsWith("https://www.gstatic.com/firebasejs/") || u.hostname === "fonts.googleapis.com" || u.hostname === "fonts.gstatic.com")) {
    e.respondWith(caches.open(EXT).then((c) => c.match(e.request).then((hit) => {
      const red = fetch(e.request).then((r) => { if (r && (r.ok || r.type === "opaque")) c.put(e.request, r.clone()).catch(() => {}); return r; });
      if (hit) { e.waitUntil(red.catch(() => {})); return hit; }
      return red;
    })));
    return;
  }
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/__/")) return;
  if (u.searchParams.has("nv")) return; // comprobación de versión nueva: siempre a la red, sin guardar
  const red = fetch(e.request).then((r) => {
    if (r && r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {}); }
    return r;
  });
  e.waitUntil(red.catch(() => {}));
  e.respondWith(new Promise((ok) => {
    let hecho = false;
    const fin = (r) => { if (!hecho && r) { hecho = true; ok(r); } };
    const t = setTimeout(() => caches.match(e.request).then(fin), 2500);
    red.then((r) => { clearTimeout(t); fin(r); })
       .catch(() => caches.match(e.request).then((r) => fin(r)).then(() => !hecho && caches.match("index.html").then(fin)));
  }));
});

// ---- avisos ----
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { notification: { title: "Sin Novedad", body: e.data && e.data.text() } }; }
  const n = d.notification || d.data || {};
  const title = n.title || "Sin Novedad";
  e.waitUntil(self.registration.showNotification(title, {
    body: n.body || "",
    icon: "icons/icon-192.png",
    badge: "icons/badge-72.png",
    tag: "vispera",
    renotify: true,
    data: { url: (d.fcmOptions && d.fcmOptions.link) || (d.data && d.data.link) || "./" }
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if ("focus" in c) return c.focus();
    return self.clients.openWindow(e.notification.data && e.notification.data.url || "./");
  }));
});
