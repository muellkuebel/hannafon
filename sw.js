const VERSION = "V2.0.1";
const CACHE = "hannafon-v2.0.1";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./js/app.js",
  "./js/api.js",
  "./js/config.js",
  "./js/signaling.js",
  "./js/webrtc.js",
  "./js/audio.js",
  "./js/photo.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
  "./icons/favicon.ico",
  "./icons/family-heads.svg",
  "./sounds/ringtone.m4a",
  "./sounds/ringtone-hanna.m4a",
  "./sounds/keepalive.m4a",
  "./fonts/Fraunces-Variable.ttf",
  "./fonts/Fraunces-Italic-Variable.ttf",
  "./fonts/Nunito-Variable.ttf",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const upgraded = keys.some((k) => k.startsWith("hannafon-") && k !== CACHE && !k.startsWith("hannafon-media-"));
      await Promise.all(keys.filter((k) => k !== CACHE && !k.startsWith("hannafon-media-")).map((k) => caches.delete(k)));
      // Keep the media cache name and self-uploaded photos; drop retired images only.
      for (const name of keys.filter((k) => k.startsWith("hannafon-media-"))) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          const path = new URL(req.url).pathname;
          const i = path.indexOf("/api/media/");
          if (i < 0) continue;
          const key = path.slice(i + "/api/media/".length);
          if (/^family(?:-blur)?\.(?:webp|jpe?g)$/.test(key) || (key.startsWith("masks/") && key !== "masks/10.webp")) {
            await cache.delete(req);
          }
        }
      }
      await self.clients.claim();
      if (upgraded) await reloadLegacyClients();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.pathname.includes("/api/")) return;
  if (url.pathname.endsWith("/manifest.webmanifest") && url.searchParams.get("installation")) {
    event.respondWith((async () => {
      const baseUrl = new URL("./manifest.webmanifest", self.registration.scope).href;
      let res = await caches.match(baseUrl);
      if (!res) res = await fetch(baseUrl);
      if (!res || !res.ok) return res || new Response("not found", { status: 404 });
      const manifest = await res.json();
      const start = new URL(manifest.start_url || "./", baseUrl);
      start.searchParams.set("code", url.searchParams.get("installation"));
      start.searchParams.set("installation", "1");
      manifest.start_url = start.href;
      return new Response(JSON.stringify(manifest), {
        headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-store" },
      });
    })());
    return;
  }
  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request))
  );
});

self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let data = {};
    try {
      data = event.data ? event.data.json() : {};
    } catch {
      try {
        data = { body: event.data ? event.data.text() : "" };
      } catch {
        data = {};
      }
    }
    const title = data.title || "Hannafon";
    const body = data.body || "Eingehender Anruf";
    const extra = data.data || {};
    if (!extra.url) extra.url = "/hannafon/";
    await self.registration.showNotification(title, {
      body,
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-192.png",
      data: extra,
      lang: "de",
      requireInteraction: true,
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = data.url || "/hannafon/";
  event.waitUntil(
    (async () => {
      const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of all) {
        const href = client.url || "";
        if (href.includes("/hannafon") && "focus" in client) {
          // V1.06: no navigate/reload (that dropped the live socket and the
          // offer). Focus, then tell the page; it reconnects and the Worker
          // replays the still-ringing call so Annehmen appears.
          let focused = client;
          try { focused = (await client.focus()) || client; } catch { /* ignore */ }
          try { focused.postMessage({ type: "incoming", data }); } catch { /* ignore */ }
          return focused;
        }
      }
      if (clients.openWindow) return clients.openWindow(target);
    })()
  );
});

// Older cached apps (cache-first) do not reload themselves after an update.
// Reload only those clients, so Hanna's iPad switches to V2.0 without a tap.
function supportsRotation(client, timeoutMs) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(false);
    }, timeoutMs);
    channel.port1.onmessage = (ev) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(ev.data === "v2-auth");
    };
    try {
      client.postMessage({ type: "hannafon-client-check" }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

async function reloadLegacyClients() {
  try {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    await Promise.all(windows.map(async (client) => {
      if (await supportsRotation(client, 1200)) return;
      if (await supportsRotation(client, 1200)) return;
      try {
        // Navigation may wait for activation to finish, so don't await it here.
        if (typeof client.navigate === "function") Promise.resolve(client.navigate(client.url)).catch(() => {});
      } catch { /* client closed or navigation unavailable */ }
    }));
  } catch { /* ignore */ }
}
