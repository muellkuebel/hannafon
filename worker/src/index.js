import { HannafonRoom } from "./room.js";
import { HOST_NR, parseHostSession } from "./host-auth.js";
export { HannafonRoom };

const VERSION = "V2.0.3";

function normalizeCode(code) {
  return String(code || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

async function sha256Hex(str) {
  const dig = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function codeOk(env, code) {
  const expected = (env.FAMILY_CODE_HASH || "").trim().toLowerCase();
  if (!expected) return false;
  const hash = await sha256Hex(normalizeCode(code));
  if (hash.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function corsHeaders(env, request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Family-Code, X-Device-Id, X-Person-Nr",
    "Access-Control-Max-Age": "86400",
  };
  if (origin && allowed.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  return { allowed: !origin || allowed.includes(origin), headers };
}

function roomPost(env, pathname, body) {
  return roomStub(env).fetch(`https://room${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
}

async function syncRotation(env) {
  await roomStub(env).fetch("https://room/auth-sync");
}

function hostCredential(request, url) {
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer hfhost-")) return { value: auth.slice(7), websocket: false };
  if (url.pathname === "/api/ws") {
    const protocols = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((x) => x.trim());
    const found = protocols.find((x) => x.startsWith("hfhost-"));
    if (found) return { value: found, websocket: true };
  }
  return null;
}

function codeFrom(request) {
  const h = request.headers.get("X-Family-Code") || "";
  if (h) return h;
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7);
  const url = new URL(request.url);
  return url.searchParams.get("code") || "";
}

async function getAsset(env, key) {
  const clean = String(key || "").replace(/^\/+/, "").replace(/\.\./g, "");
  if (!clean || clean.endsWith("/")) return null;

  if (env.ASSETS) {
    try {
      const res = await env.ASSETS.fetch(new Request(new URL("/" + clean, "https://hannafon-assets.local")));
      if (res.ok) return res;
    } catch {
      /* fall through */
    }
  }
  if (env.LOCAL_MEDIA_ORIGIN) {
    try {
      const res = await fetch(`${env.LOCAL_MEDIA_ORIGIN.replace(/\/$/, "")}/${clean}`);
      if (res.ok) return res;
    } catch {
      /* fall through */
    }
  }
  return null;
}

// V2.0 TURN: STUN always; plus TURN from Worker secrets.
//  - Cloudflare Realtime TURN (CF_TURN_KEY_ID + CF_TURN_API_TOKEN): short-lived
//    credentials, takes precedence when configured and reachable.
//  - Metered-style TURN_URL (one or more comma-separated URLs) + TURN_USER + TURN_PASS.
//  - Without secrets: STUN only, exactly as before (never an error).
const STUN_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun.cloudflare.com:3478" }];
const CF_TURN_TTL_S = 6 * 3600;
let cfTurnCache = { key: "", servers: null, expires: 0 };

function meteredTurnServers(env) {
  const urls = String(env.TURN_URL || "")
    .split(",")
    .map((u) => u.trim())
    .filter((u) => /^(turn|turns):/i.test(u));
  if (!urls.length) return [];
  const turn = { urls };
  if (env.TURN_USER) turn.username = String(env.TURN_USER);
  if (env.TURN_PASS) turn.credential = String(env.TURN_PASS);
  return [turn];
}

async function cloudflareTurnServers(env) {
  const keyId = String(env.CF_TURN_KEY_ID || "").trim();
  const token = String(env.CF_TURN_API_TOKEN || "").trim();
  if (!keyId || !token) return null;
  const now = Date.now();
  if (cfTurnCache.servers && cfTurnCache.key === keyId && cfTurnCache.expires > now) return cfTurnCache.servers;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const base = String(env.CF_TURN_API_BASE || "https://rtc.live.cloudflare.com").replace(/\/$/, "");
    const res = await fetch(`${base}/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: CF_TURN_TTL_S }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data?.iceServers) ? data.iceServers : data?.iceServers ? [data.iceServers] : [];
    const servers = list
      .filter((s) => s && s.urls)
      .map((s) => ({ ...s, urls: Array.isArray(s.urls) ? s.urls : [s.urls] }));
    if (!servers.length) return null;
    // Cache well below the credential lifetime to limit API calls.
    cfTurnCache = { key: keyId, servers, expires: now + Math.min(3600, CF_TURN_TTL_S / 2) * 1000 };
    return servers;
  } catch {
    return null;
  }
}

async function iceServers(env) {
  const servers = STUN_SERVERS.map((s) => ({ ...s }));
  const cf = await cloudflareTurnServers(env);
  if (cf && cf.length) return servers.concat(cf);
  return servers.concat(meteredTurnServers(env));
}

async function configPayload(env) {
  const asset = await getAsset(env, "people.json");
  if (!asset) return { ok: false, error: "config unavailable" };
  const data = await asset.json();
  let registered = [];
  try {
    const r = await roomStub(env).fetch("https://room/registered");
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j.nrs)) registered = j.nrs;
    }
  } catch {
    /* ignore */
  }
  // V2.0 self photos: overlay uploaded portraits (tiny metadata only; the
  // image itself is fetched once per new version via versioned ?v= URL).
  let photos = [];
  try {
    const r = await roomStub(env).fetch("https://room/photos");
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j.photos)) photos = j.photos;
    }
  } catch {
    /* ignore */
  }
  const byNr = new Map(photos.map((ph) => [Number(ph.nr), ph]));
  const people = (Array.isArray(data.people) ? data.people : []).map((original) => {
    const isHost = Number(original.nr) === Number(data.hostNr) && Number(original.nr) === 10;
    // V2.0.1: only Hanna retains a supplied portrait. Everyone else uses a
    // self-uploaded portrait or a monogram. Never alter Durable Object uploads.
    const p = isHost ? original : { ...original, cx: null, cy: null, r: null, hasPhoto: false, mask: null };
    const ph = byNr.get(Number(p.nr));
    if (!ph || Number(p.nr) === Number(data.hostNr)) return p;
    const ext = ph.mime === "image/jpeg" ? "jpg" : "webp";
    return { ...p, hasPhoto: true, photoUrl: `person/${Number(p.nr)}.${ext}`, photoVersion: String(ph.version), selfPhoto: true };
  });
  return {
    ok: true,
    version: data.version || VERSION,
    vapidPublicKey: env.VAPID_PUBLIC_KEY || "",
    iceServers: await iceServers(env),
    photo: data.photo,
    hostNr: data.hostNr,
    people,
    registered,
  };
}

function roomStub(env) {
  const id = env.ROOM.idFromName("family");
  return env.ROOM.get(id);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { allowed, headers } = corsHeaders(env, request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: allowed ? 204 : 403, headers });
    }
    if (!allowed) return new Response("origin not allowed", { status: 403, headers });

    try {
      if (url.pathname === "/api/health" && request.method === "GET") {
        return Response.json({ ok: true, version: VERSION }, { headers });
      }

      // Exchange secret of an already registered Hanna device for a device-bound
      // session. Never returns a family code or its hash.
      if (url.pathname === "/api/host/session" && request.method === "POST") {
        if (!(env.FAMILY_CODE_HASH || "").trim()) {
          return Response.json({ ok: false, error: "Code erforderlich" }, { status: 401, headers });
        }
        const body = await request.json().catch(() => ({}));
        const res = await roomPost(env, "/host/session", {
          deviceId: body?.deviceId,
          secret: body?.secret,
          legacySecret: body?.legacySecret,
          pushProof: body?.pushProof,
        });
        const data = await res.json().catch(() => ({ ok: false }));
        return Response.json(data, { status: res.status, headers: { ...headers, "Cache-Control": "no-store" } });
      }

      if (url.pathname === "/api/auth" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        await syncRotation(env);
        if (!(await codeOk(env, body?.code))) {
          return Response.json({ ok: false, error: "ungültiger Code" }, { status: 401, headers });
        }
        const cfg = await configPayload(env);
        if (!cfg.ok) return Response.json(cfg, { status: 503, headers });
        return Response.json(cfg, { headers });
      }

      // Everything else under /api requires a valid family code or Hanna's
      // device-bound session.
      const code = codeFrom(request);
      const presentedHost = hostCredential(request, url);
      let host = null;
      let authorized = false;
      if (presentedHost) {
        const parsed = parseHostSession(presentedHost.value);
        if (parsed && (env.FAMILY_CODE_HASH || "").trim()) {
          const res = await roomPost(env, "/host/verify", parsed);
          if (res.ok) {
            host = parsed;
            authorized = true;
          }
        }
      } else {
        authorized = await codeOk(env, code);
      }
      if (!authorized) {
        if (url.pathname.startsWith("/api/")) {
          await syncRotation(env);
          return Response.json({ ok: false, error: "Code erforderlich", reason: "code-invalid" }, { status: 401, headers });
        }
        return new Response("not found", { status: 404, headers });
      }

      const forbidden = () => Response.json({ ok: false, error: "Nicht erlaubt" }, { status: 403, headers });

      if (url.pathname === "/api/auth-check" && request.method === "GET") {
        await syncRotation(env);
        return Response.json({ ok: true }, { headers: { ...headers, "Cache-Control": "no-store" } });
      }

      if (url.pathname === "/api/host/enroll" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const deviceId = String(body?.deviceId || "");
        if (host && host.deviceId !== deviceId) return forbidden();
        if (host && body?.secret !== host.secret) return forbidden();
        const res = await roomPost(env, "/host/enroll", {
          deviceId,
          secret: body?.secret,
          // Replacing a lost device secret requires the current family code,
          // entered manually by the user.
          replace: !host && body?.replace === true,
        });
        const data = await res.json().catch(() => ({ ok: false }));
        return Response.json(data, { status: res.status, headers: { ...headers, "Cache-Control": "no-store" } });
      }

      if (host) {
        if (url.pathname === "/api/ws") {
          if (Number(url.searchParams.get("person")) !== HOST_NR ||
              String(url.searchParams.get("device") || "") !== host.deviceId) return forbidden();
        } else if (url.pathname === "/api/photo") {
          return forbidden();
        } else if (["/api/subscribe", "/api/unsubscribe", "/api/push-test"].includes(url.pathname) && request.method === "POST") {
          const body = await request.clone().json().catch(() => null);
          if (!body || String(body.deviceId || "") !== host.deviceId) return forbidden();
          if (url.pathname === "/api/subscribe" && Number(body.personNr) !== HOST_NR) return forbidden();
          if (url.pathname === "/api/push-test" && body.personNr != null && Number(body.personNr) !== HOST_NR) return forbidden();
        }
      }

      // V2.0.2 call diagnostics: compact WebRTC statistics from clients.
      // Family code or Hanna's device session required (checked above).
      if (url.pathname === "/api/diag" && (request.method === "POST" || request.method === "GET")) {
        const stub = roomStub(env);
        if (request.method === "GET") {
          const res = await stub.fetch("https://room/diag", { method: "GET" });
          return new Response(await res.text(), { status: res.status, headers: { ...headers, "Content-Type": "application/json", "Cache-Control": "no-store" } });
        }
        const text = await request.text();
        if (text.length > 6000) return Response.json({ ok: false, error: "too large" }, { status: 413, headers });
        let body = null;
        try { body = JSON.parse(text); } catch { /* ignore */ }
        if (!body || typeof body !== "object") return Response.json({ ok: false }, { status: 400, headers });
        const res = await roomPost(env, "/diag", body);
        return new Response(await res.text(), { status: res.status, headers: { ...headers, "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }

      if (url.pathname === "/api/config" && request.method === "GET") {
        await syncRotation(env);
        const cfg = await configPayload(env);
        return Response.json(cfg, { status: cfg.ok ? 200 : 503, headers });
      }

      // V2.0 self photo upload: family code already checked above; the room
      // verifies that the device is registered for exactly this person.
      if (url.pathname === "/api/photo" && request.method === "POST") {
        const nr = Number(request.headers.get("X-Person-Nr") || url.searchParams.get("nr") || 0);
        const device = String(request.headers.get("X-Device-Id") || "");
        const len = Number(request.headers.get("Content-Length") || 0);
        if (len > 300 * 1024) return Response.json({ ok: false, error: "Foto zu groß" }, { status: 413, headers });
        const body = await request.arrayBuffer();
        if (body.byteLength > 300 * 1024) return Response.json({ ok: false, error: "Foto zu groß" }, { status: 413, headers });
        const u = new URL("https://room/photo");
        u.searchParams.set("nr", String(nr));
        u.searchParams.set("device", device);
        const res = await roomStub(env).fetch(u.toString(), {
          method: "POST",
          headers: { "Content-Type": request.headers.get("Content-Type") || "" },
          body,
        });
        const json = await res.json().catch(() => ({ ok: false }));
        return Response.json(json, { status: res.status, headers: { ...headers, "Cache-Control": "no-store" } });
      }

      if (url.pathname.startsWith("/api/media/") && request.method === "GET") {
        const key = url.pathname.slice("/api/media/".length);
        const selfPhoto = key.match(/^person\/(\d{1,3})\.(webp|jpg)$/);
        if (selfPhoto) {
          const res = await roomStub(env).fetch(`https://room/photo?nr=${Number(selfPhoto[1])}`);
          if (!res.ok) return new Response("not found", { status: 404, headers });
          return new Response(await res.arrayBuffer(), {
            status: 200,
            headers: {
              ...headers,
              "Content-Type": res.headers.get("Content-Type") || "image/webp",
              "Cache-Control": "private, max-age=31536000, immutable",
            },
          });
        }
        // Never serve people.json as a raw media file via a guessable listing —
        // config goes through /api/config. Still allow explicit names/masks.
        if (!key || key.endsWith("people.json")) {
          return new Response("not found", { status: 404, headers });
        }
        // Retired family images must never be served again, even if an old
        // private-media copy is present.
        if (!["hanna.webp", "hanna.jpg", "masks/10.webp"].includes(key)) {
          return new Response("not found", { status: 404, headers });
        }
        const asset = await getAsset(env, key);
        if (!asset) return new Response("not found", { status: 404, headers });
        const type = asset.headers.get("Content-Type") || guessType(key);
        const body = await asset.arrayBuffer();
        return new Response(body, {
          status: 200,
          headers: {
            ...headers,
            "Content-Type": type,
            "Cache-Control": "private, max-age=31536000, immutable",
          },
        });
      }

      if (url.pathname === "/api/subscribe" && request.method === "POST") {
        const body = await request.json();
        const stub = roomStub(env);
        const res = await stub.fetch("https://room/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const json = await res.json();
        return Response.json(json, { status: res.status, headers });
      }

      if (url.pathname === "/api/unsubscribe" && request.method === "POST") {
        const body = await request.json();
        const stub = roomStub(env);
        const res = await stub.fetch(host ? `https://room/unsubscribe?hostDevice=${encodeURIComponent(host.deviceId)}` : "https://room/unsubscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const json = await res.json();
        return Response.json(json, { status: res.status, headers });
      }

      if (url.pathname === "/api/push-status" && request.method === "GET") {
        const stub = roomStub(env);
        const res = await stub.fetch("https://room/push-status", { method: "GET" });
        const json = await res.json();
        return Response.json(json, { status: res.status, headers });
      }

      if (url.pathname === "/api/push-test" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const stub = roomStub(env);
        const res = await stub.fetch("https://room/push-test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceId: body.deviceId, personNr: body.personNr }),
        });
        const json = await res.json();
        return Response.json(json, { status: res.status, headers });
      }

      if (url.pathname === "/api/ws") {
        const person = url.searchParams.get("person") || "";
        const device = url.searchParams.get("device") || "";
        const stub = roomStub(env);
        const u = new URL("https://room/ws");
        u.searchParams.set("person", person);
        if (device) u.searchParams.set("device", device);
        if (host) u.searchParams.set("hostSession", "1");
        return stub.fetch(u.toString(), request);
      }

      return new Response("not found", { status: 404, headers });
    } catch (err) {
      return Response.json({ ok: false, error: "server error" }, { status: 500, headers });
    }
  },
};

function guessType(key) {
  if (key.endsWith(".webp")) return "image/webp";
  if (key.endsWith(".jpg") || key.endsWith(".jpeg")) return "image/jpeg";
  if (key.endsWith(".png")) return "image/png";
  if (key.endsWith(".json")) return "application/json";
  return "application/octet-stream";
}
