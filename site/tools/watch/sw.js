// Watch Log service worker. It exists so phones can install the Watch Log
// and offer it in the Share menu. It caches nothing: every visit loads fresh.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
