"use strict";
/* Service Worker der Handy-Version: legt die Programmdateien auf dem Handy ab, damit die App auch
   ohne Internet startet. Die Daten liegen nicht hier, sondern im localStorage (lokal.js).
   1.5.0-571df1dca014 ersetzt handy_bauen.py durch eine Kennung des Programmstands: Nach dem Hochladen einer
   neuen Version holt sich die App beim nächsten Öffnen mit Internet die neuen Dateien. */
const CACHE = "opengym-1.5.0-571df1dca014";
const FILES = ["./", "app.js", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "index.html", "konfig.js", "lokal.js", "manifest.webmanifest", "style.css"];

self.addEventListener("install", ev => {
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", ev => {
  ev.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("opengym-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", ev => {
  if (ev.request.method !== "GET") return;
  ev.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(ev.request, {ignoreSearch: true});
    if (hit) return hit;
    try {
      return await fetch(ev.request);
    } catch (e) {                            // ohne Internet: beim Öffnen immer die App-Seite zeigen
      const page = ev.request.mode === "navigate" && await c.match("./index.html");
      if (page) return page;
      throw e;
    }
  }));
});
