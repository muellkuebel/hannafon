// V2.0: Hanna's (#10) device-bound session. The server never stores or sends
// the plaintext family code; only SHA-256 hashes of device secrets are stored.
export const HOST_NR = 10;

export async function digest(value) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function same(a, b) {
  const x = String(a || "");
  const y = String(b || "");
  if (!x || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export function validSecret(s) {
  return typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
}

export function parseHostSession(value) {
  const m = /^hfhost-([0-9a-f]{2,400})\.([0-9a-f]{64})$/.exec(String(value || ""));
  if (!m || m[1].length % 2) return null;
  try {
    const bytes = new Uint8Array(m[1].length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(m[1].slice(i * 2, i * 2 + 2), 16);
    const deviceId = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
    return deviceId ? { deviceId, secret: m[2] } : null;
  } catch {
    return null;
  }
}

export function makeHostSession(deviceId, secret) {
  const hex = [...new TextEncoder().encode(deviceId)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `hfhost-${hex}.${secret}`;
}

export function normalizeFamilyCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
