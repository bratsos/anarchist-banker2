// The only saved resources are the generic offline page and its icon.
const cacheName = "banker-offline-v5";
const bypassPrefixes = ["/api/", "/authorize", "/oauth/", "/mcp", "/.well-known/", "/START.md"];

function isBypassed(pathname) {
  return bypassPrefixes.some((prefix) =>
    prefix.endsWith("/")
      ? pathname.startsWith(prefix)
      : pathname === prefix || pathname.startsWith(prefix + "/"),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((c) => c.addAll(["/offline", "/mark.svg"]))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith("banker-offline-") && k !== cacheName).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || isBypassed(url.pathname)) return;
  if (req.mode === "navigate" || url.pathname === "/mark.svg") {
    const fallback = req.mode === "navigate" ? "/offline" : "/mark.svg";
    event.respondWith(fetch(req).catch(() => caches.open(cacheName).then((c) => c.match(fallback))));
  }
});
