// NeuroPearls service worker: offline shell + daily pearl notification.
const SHELL = "np-shell-v1";
const FILES = ["/", "/index.html", "/styles.css", "/app.js", "/manifest.webmanifest", "/icon-192.png"];

self.addEventListener("install", (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("np-shell-") && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // network first, fall back to the cached shell when offline
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request).then((r) => r || caches.match("/"))));
});

async function todayText() {
  try {
    const cfg = await caches.open("np-cfg"), saved = await cfg.match("/__code");
    const code = saved ? await saved.text() : "";
    const r = await fetch("/api/today", { headers: { "x-join-code": code } });
    if (r.ok) return await r.json();
  } catch {}
  return { title: "NeuroPearls", body: "Today's pearl is waiting. Tap to read it." };
}
self.addEventListener("push", (e) => {
  e.waitUntil(todayText().then((t) => self.registration.showNotification(t.title, {
    body: t.soon ? `${t.body}\n\nComing up: ${t.soon}` : t.body,
    icon: "/icon-192.png", badge: "/badge-96.png", tag: "np-daily", data: { url: "/#pearls" },
  })));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if ("focus" in c) { c.navigate(e.notification.data.url).catch(() => {}); return c.focus(); }
    return self.clients.openWindow(e.notification.data.url);
  }));
});
