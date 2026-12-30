import { apiOrigin, MEDIA_CACHE, STORAGE_DEVICE, STORAGE_HOST_SECRET, normalizeCode, authHeader, credential, isHostSession } from "./config.js";

// Notify the app when an active credential is rejected (e.g. family code changed).
let unauthorizedHandler = null;
export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

async function apiFetch(code, url, options) {
  const res = await fetch(url, options);
  if (res.status === 401 && unauthorizedHandler) unauthorizedHandler(credential(code));
  return res;
}

export function codeHeaders(code, json = true) {
  const headers = { ...authHeader(code) };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

export async function auth(code) {
  const res = await fetch(`${apiOrigin()}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: normalizeCode(code) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || "ungültiger Code");
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function loadConfig(code) {
  const res = await apiFetch(code, `${apiOrigin()}/api/config`, { headers: codeHeaders(code, false), cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || "keine Verbindung");
    err.status = res.status;
    throw err;
  }
  return data;
}

const objectUrls = new Map();

export async function mediaUrl(code, path, { bust = false } = {}) {
  if (!bust && objectUrls.has(path)) return objectUrls.get(path);
  const cache = await caches.open(MEDIA_CACHE);
  const key = new Request(`${apiOrigin()}/api/media/${path}`);
  let res = bust ? null : await cache.match(key);
  if (!res) {
    res = await apiFetch(code, key, { headers: authHeader(code), cache: bust ? "no-store" : "default" });
    if (!res.ok) throw new Error("Bild fehlt");
    await cache.put(key, res.clone());
  }
  const prev = objectUrls.get(path);
  if (prev) URL.revokeObjectURL(prev);
  const url = URL.createObjectURL(await res.blob());
  objectUrls.set(path, url);
  return url;
}

// V2.0.1: remove previously supplied family photos from existing caches.
// Keep the media cache itself and all self-uploaded portraits.
export async function purgeLegacyMedia() {
  if (typeof caches === "undefined") return;
  const legacy = (u) => {
    const i = u.indexOf("/api/media/");
    if (i < 0) return false;
    const key = new URL(u).pathname.slice(new URL(u).pathname.indexOf("/api/media/") + "/api/media/".length);
    return /^family(?:-blur)?\.(?:webp|jpe?g)$/.test(key) || (key.startsWith("masks/") && key !== "masks/10.webp");
  };
  try {
    for (const name of await caches.keys()) {
      if (!name.startsWith("hannafon-media-")) continue;
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        if (legacy(req.url)) await cache.delete(req);
      }
    }
    for (const [key, url] of objectUrls) {
      if (legacy(`https://local/api/media/${key}`)) {
        URL.revokeObjectURL(url);
        objectUrls.delete(key);
      }
    }
  } catch {
    /* storage unavailable */
  }
}

export function revokeMedia() {
  for (const u of objectUrls.values()) URL.revokeObjectURL(u);
  objectUrls.clear();
}

export async function clearMediaCache() {
  revokeMedia();
  await caches.delete(MEDIA_CACHE);
}

export async function postSubscribe(code, personNr, subscription, deviceId) {
  const res = await apiFetch(code, `${apiOrigin()}/api/subscribe`, {
    method: "POST",
    headers: codeHeaders(code),
    body: JSON.stringify({ personNr, subscription, deviceId }),
  });
  return res.ok;
}

export async function postUnsubscribe(code, { endpoint, deviceId } = {}) {
  await fetch(`${apiOrigin()}/api/unsubscribe`, {
    method: "POST",
    headers: codeHeaders(code),
    body: JSON.stringify({ endpoint, deviceId }),
  }).catch(() => {});
}

export function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function postPushTest(code, { deviceId, personNr } = {}) {
  const res = await apiFetch(code, `${apiOrigin()}/api/push-test`, {
    method: "POST",
    headers: codeHeaders(code),
    body: JSON.stringify({ deviceId, personNr }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data.ok, status: res.status, data };
}

export async function getPushStatus(code) {
  const res = await apiFetch(code, `${apiOrigin()}/api/push-status`, { headers: codeHeaders(code, false) });
  return res.json().catch(() => ({ ok: false }));
}

// ---- V2.0: Hanna's device-bound session -----------------------------------
function hex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function readHostSecret() {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_HOST_SECRET) || "null");
    const deviceId = localStorage.getItem(STORAGE_DEVICE) || "";
    if (v && v.deviceId === deviceId && /^[0-9a-f]{64}$/.test(v.secret || "")) return v;
  } catch { /* ignore broken entry */ }
  return null;
}

function saveHostSecret(v) {
  localStorage.setItem(STORAGE_HOST_SECRET, JSON.stringify(v));
}

function ensureHostSecret(deviceId) {
  const existing = readHostSecret();
  if (existing && existing.deviceId === deviceId) return existing;
  const v = { deviceId, secret: hex(crypto.getRandomValues(new Uint8Array(32))), confirmed: false };
  saveHostSecret(v);
  return v;
}

export async function enrollHostDevice(code, deviceId, { replace = false } = {}) {
  if (!code || !deviceId || isHostSession(code)) return isHostSession(code);
  const current = readHostSecret();
  if (current?.confirmed && !replace) return true;
  const v = ensureHostSecret(deviceId);
  const res = await apiFetch(code, `${apiOrigin()}/api/host/enroll`, {
    method: "POST",
    headers: codeHeaders(code),
    body: JSON.stringify({ deviceId, secret: v.secret, replace }),
    cache: "no-store",
  });
  if (!res.ok) {
    const err = new Error("host enrollment failed");
    err.status = res.status;
    throw err;
  }
  saveHostSecret({ ...v, confirmed: true });
  return true;
}

export async function recoverHostSession() {
  const deviceId = localStorage.getItem(STORAGE_DEVICE) || "";
  if (!deviceId) {
    const err = new Error("Code erforderlich");
    err.status = 401;
    throw err;
  }
  const v = ensureHostSecret(deviceId);
  let pushProof = "";
  if (!v.confirmed) {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      const key = sub?.toJSON()?.keys?.auth;
      if (key) {
        pushProof = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("hannafon-legacy-push:" + key)));
      }
    } catch { /* no push subscription available */ }
  }
  const res = await fetch(`${apiOrigin()}/api/host/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      deviceId,
      secret: v.secret,
      legacySecret: v.confirmed ? undefined : v.secret,
      pushProof: pushProof || undefined,
    }),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok || !isHostSession(data.session)) {
    const err = new Error(data.error || "Code erforderlich");
    err.status = res.status;
    throw err;
  }
  saveHostSecret({ ...v, confirmed: true });
  return data.session;
}

export async function checkAuth(code) {
  const res = await apiFetch(code, `${apiOrigin()}/api/auth-check`, {
    headers: codeHeaders(code, false),
    cache: "no-store",
  });
  return res.ok;
}

export function reportUnauthorized(code) {
  if (unauthorizedHandler) unauthorizedHandler(code);
}

// V2.0.2: compact call diagnostics (no images, no secrets). Failures are ignored.
export async function postDiag(code, payload) {
  const body = JSON.stringify(payload);
  if (body.length > 6000) return false;
  const res = await fetch(`${apiOrigin()}/api/diag`, {
    method: "POST",
    headers: codeHeaders(code),
    body,
    keepalive: true,
    cache: "no-store",
  });
  return res.ok;
}
