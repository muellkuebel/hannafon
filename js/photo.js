// V2.0 self photos: decode (EXIF orientation, HEIC via the browser), crop to a
// portrait 5:6 frame and re-encode small (WebP if supported, else JPEG).
import { apiOrigin, authHeader, credential } from "./config.js";
import { reportUnauthorized } from "./api.js";

export const OUT_W = 500;
export const OUT_H = 600; // long edge 600 px
export const TARGET_MAX_BYTES = 80 * 1024;

let webpOk = null;
export function supportsWebp() {
  if (webpOk !== null) return webpOk;
  try {
    const c = document.createElement("canvas");
    c.width = 2;
    c.height = 2;
    webpOk = c.toDataURL("image/webp").startsWith("data:image/webp");
  } catch {
    webpOk = false;
  }
  return webpOk;
}

export async function decodeImageFile(file) {
  if (!file) throw new Error("kein Bild");
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      if (bmp && bmp.width && bmp.height) return bmp;
    } catch {
      /* fall back to <img> (older Safari applies EXIF orientation itself) */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

export function sourceSize(src) {
  return { w: src.naturalWidth || src.width, h: src.naturalHeight || src.height };
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

// crop = source rectangle { sx, sy, sw, sh } in decoded image pixels.
export async function encodeCrop(src, crop) {
  const canvas = document.createElement("canvas");
  canvas.width = OUT_W;
  canvas.height = OUT_H;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#F6EFE3";
  ctx.fillRect(0, 0, OUT_W, OUT_H);
  ctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, OUT_W, OUT_H);
  const type = supportsWebp() ? "image/webp" : "image/jpeg";
  let blob = null;
  for (const q of [0.82, 0.74, 0.66, 0.58, 0.5]) {
    blob = await canvasToBlob(canvas, type, q);
    if (!blob) break;
    // Some browsers silently return PNG when the type is unsupported.
    if (blob.type !== type) {
      blob = await canvasToBlob(canvas, "image/jpeg", q);
    }
    if (!blob || blob.size <= TARGET_MAX_BYTES) break;
  }
  if (!blob) throw new Error("Bild konnte nicht verarbeitet werden");
  return blob;
}

export async function uploadPhoto(code, { nr, deviceId, blob }) {
  const res = await fetch(`${apiOrigin()}/api/photo`, {
    method: "POST",
    headers: {
      ...authHeader(code),
      "X-Device-Id": String(deviceId || ""),
      "X-Person-Nr": String(nr),
      "Content-Type": blob.type || "image/webp",
    },
    body: blob,
  });
  if (res.status === 401) reportUnauthorized(credential(code));
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && !!data.ok, status: res.status, data };
}

// ---- pending upload (offline / transient failure): keep locally, retry later ----
const DB_NAME = "hannafon-photo";
const STORE = "pending";

function openDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("no idb"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function savePendingPhoto(entry) {
  try { await idb("readwrite", (s) => s.put(entry, "self")); } catch { /* ignore */ }
}
export async function loadPendingPhoto() {
  try { return (await idb("readonly", (s) => s.get("self"))) || null; } catch { return null; }
}
export async function clearPendingPhoto() {
  try { await idb("readwrite", (s) => s.delete("self")); } catch { /* ignore */ }
}
