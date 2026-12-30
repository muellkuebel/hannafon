#!/usr/bin/env node
// V2.0 family-code rotation. Isolated local worker, synthetic media and DUMMY
// codes only. Does not read PRIVAT or change the main dev worker.
import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WPORT = 8810;
const APORT = 4185;
const API = `http://127.0.0.1:${WPORT}`;
const APP = `http://127.0.0.1:${APORT}/hannafon/`;
const OLD = "DUMMYOLD1111";
const NEW = "DUMMYNEW2222";
const THIRD = "DUMMYTHIRD3333";
const NOTICE = "Der Familiencode wurde erneuert – bitte neuen Code eingeben";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hannafon-rotation-"));
const results = [];
const logs = [];
let worker = null;
let browser = null;
const sockets = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (c) => crypto.createHash("sha256").update(c).digest("hex");
const token = (device, secret) => `hfhost-${Buffer.from(device).toString("hex")}.${secret}`;
const headers = (c) => c.startsWith("hfhost-") ? { Authorization: `Bearer ${c}` } : { "X-Family-Code": c };

async function until(fn, label, timeout = 15000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
    await sleep(200);
  }
  throw new Error(`timeout: ${label}${last ? " (" + last.message + ")" : ""}`);
}

async function req(route, code, body) {
  const h = code ? headers(code) : {};
  if (body !== undefined) h["Content-Type"] = "application/json";
  const res = await fetch(API + route, {
    method: body !== undefined ? "POST" : "GET",
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const type = res.headers.get("content-type") || "";
  if (type.includes("application/json")) data = await res.json();
  else await res.arrayBuffer();
  return { status: res.status, data };
}

function openWs(code, person, device) {
  return new Promise((resolve, reject) => {
    const u = new URL(`ws://127.0.0.1:${WPORT}/api/ws`);
    u.searchParams.set("person", String(person));
    u.searchParams.set("device", device);
    const host = code.startsWith("hfhost-");
    if (!host) u.searchParams.set("code", code);
    const ws = host ? new WebSocket(u, ["hannafon", code]) : new WebSocket(u);
    sockets.push(ws);
    ws.messages = [];
    ws.addEventListener("message", (ev) => {
      try { ws.messages.push(JSON.parse(ev.data)); } catch { /* pong */ }
    });
    const timer = setTimeout(() => reject(new Error("websocket timeout")), 8000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      ws.send(JSON.stringify({ type: "hello", personNr: person, deviceId: device }));
      resolve(ws);
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("websocket rejected"));
    });
  });
}

async function wsRejected(code, person, device) {
  try {
    const ws = await openWs(code, person, device);
    ws.close();
    return false;
  } catch (e) {
    if (e.message === "websocket rejected") return true;
    throw e;
  }
}

fs.mkdirSync(path.join(tmp, "worker/src"), { recursive: true });
fs.mkdirSync(path.join(tmp, "media/masks"), { recursive: true });
for (const f of fs.readdirSync(path.join(root, "worker/src"))) {
  fs.copyFileSync(path.join(root, "worker/src", f), path.join(tmp, "worker/src", f));
}
execFileSync("python3", ["-c", `
from PIL import Image
import sys, os
d=sys.argv[1]
im=Image.new("RGB",(800,600),(180,160,130))
for n in ["family","family-blur","hanna"]:
 im.save(os.path.join(d,n+".webp"),"WEBP")
 im.save(os.path.join(d,n+".jpg"),"JPEG")
`, path.join(tmp, "media")]);
const people = [1, 2, 3, 10].map((nr, i) => ({
  nr, name: nr === 10 ? "Test-Hanna" : `Testperson ${nr}`,
  cx: 150 + i * 160, cy: 250, r: 60, isHost: nr === 10, callable: true, tappable: true,
}));
fs.writeFileSync(path.join(tmp, "media/people.json"), JSON.stringify({
  version: "V2.0", hostNr: 10,
  photo: { original: [800, 600], width: 800, height: 600, files: { webp: "hanna.webp", jpg: "hanna.jpg" }, version: "hanna-v2.0.1", legacyOnlyHost: true },
  people,
}));
fs.writeFileSync(path.join(tmp, "worker/wrangler.toml"), `
name = "hannafon-rotation-test"
main = "src/index.js"
compatibility_date = "2026-11-01"
[assets]
directory = "../media"
binding = "ASSETS"
run_worker_first = true
[[durable_objects.bindings]]
name = "ROOM"
class_name = "HannafonRoom"
[[migrations]]
tag = "v1"
new_sqlite_classes = ["HannafonRoom"]
[vars]
ALLOWED_ORIGINS = "http://127.0.0.1:${APORT}"
VAPID_PUBLIC_KEY = ""
`);

async function startWorker(code) {
  fs.writeFileSync(path.join(tmp, "worker/.dev.vars"), `FAMILY_CODE_HASH=${hash(code)}\n`, { mode: 0o600 });
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/TOKEN|SECRET|FAMILY|CLOUDFLARE|VAPID|TURN|^CF_/.test(k)) delete env[k];
  }
  env.CI = "1";
  env.WRANGLER_SEND_METRICS = "false";
  worker = spawn(path.join(root, "node_modules/.bin/wrangler"), [
    "dev", "--port", String(WPORT), "--ip", "127.0.0.1",
    "--inspector-port", "0", "--persist-to", path.join(tmp, "state"),
  ], { cwd: path.join(tmp, "worker"), env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  worker.stdout.on("data", (b) => logs.push(b.toString()));
  worker.stderr.on("data", (b) => logs.push(b.toString()));
  await until(async () => (await fetch(API + "/api/health")).ok, "worker start", 60000);
}

async function stopWorker() {
  if (!worker) return;
  const w = worker;
  worker = null;
  try { process.kill(-w.pid, "SIGTERM"); } catch { /* gone */ }
  const start = Date.now();
  while (Date.now() - start < 8000) {
    try { await fetch(API + "/api/health"); } catch { break; }
    await sleep(200);
  }
  try { process.kill(-w.pid, "SIGKILL"); } catch { /* gone */ }
}

const mime = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp",
  ".webmanifest": "application/manifest+json", ".ttf": "font/ttf",
};
let serveLegacyShell = false;
const server = http.createServer((rq, rs) => {
  const u = new URL(rq.url, "http://localhost");
  if (!u.pathname.startsWith("/hannafon/")) { rs.writeHead(404); rs.end(); return; }
  let rel = decodeURIComponent(u.pathname.slice("/hannafon/".length)) || "index.html";
  // A minimal previous-version app, using the same cache-first worker and
  // startup behaviour as V1.12, to test the automatic service-worker upgrade.
  if (serveLegacyShell && (rq.headers.cookie || "").includes("legacy-test=1") && (rel === "sw.js" || rel === "index.html")) {
    rs.writeHead(200, { "Content-Type": mime[path.extname(rel)], "Cache-Control": "no-store" });
    if (rel === "sw.js") {
      rs.end(`self.addEventListener("install",e=>{e.waitUntil(caches.open("hannafon-v1.12").then(c=>c.addAll(["./index.html","./"])).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
self.addEventListener("fetch",e=>{const u=new URL(e.request.url);if(u.pathname.includes("/api/"))return;e.respondWith(caches.match(e.request).then(h=>h||fetch(e.request)));});`);
    } else {
      rs.end(`<!doctype html><html><body id="legacy"><script>
(async()=>{const c=localStorage.getItem("hannafon-family-code")||"";
try{const r=await fetch("${API}/api/config",{headers:{"X-Family-Code":c}});if(!r.ok)throw 0;}
catch{localStorage.removeItem("hannafon-family-code");}
navigator.serviceWorker.register("./sw.js");
})();<\/script></body></html>`);
    }
    return;
  }
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) { rs.writeHead(403); rs.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { rs.writeHead(404); rs.end(); return; }
    rs.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    rs.end(data);
  });
});

async function newPage({ host = false, legacy = false, sw = false } = {}) {
  const ctx = await browser.newContext({
    viewport: host ? { width: 1180, height: 820 } : { width: 390, height: 844 },
    serviceWorkers: sw ? "allow" : "block",
    permissions: ["camera", "microphone"],
  });
  await ctx.addInitScript((api) => { window.__HANNAFON_API__ = api; }, API);
  if (legacy) await ctx.route(`${API}/api/host/enroll`, (r) => r.abort());
  const page = await ctx.newPage();
  page.wsUrls = [];
  page.on("websocket", (ws) => page.wsUrls.push(ws.url()));
  return page;
}

const stored = (page) => page.evaluate(() => ({
  code: localStorage.getItem("hannafon-family-code") || "",
  identity: localStorage.getItem("hannafon-identity") || "",
  device: localStorage.getItem("hannafon-device-id") || "",
  secret: localStorage.getItem("hannafon-host-device-secret") || "",
}));
const connected = (page) => page.evaluate(() => !!window.__hannafonTest?.signalingDebug().open);

async function setup(page, nr, code = OLD) {
  await page.goto(APP, { waitUntil: "load" });
  if (await page.locator("#screen-onboard-device").isVisible({ timeout: 2000 }).catch(() => false)) {
    await page.locator("#btn-choose-iphone").click();
    await page.locator("#btn-guide-continue").click();
  }
  await page.locator("#code-input").fill(code);
  await page.locator("#code-form button[type=submit]").click();
  await page.locator(`.setup-person-btn[data-nr="${nr}"]`).click({ timeout: 15000 });
  await page.locator("#btn-setup-confirm-yes").click();
  if (nr !== 10) {
    await page.locator("#screen-selfphoto").waitFor({ state: "visible", timeout: 10000 });
    const b64 = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 600; c.height = 800;
      const x = c.getContext("2d");
      x.fillStyle = "#668877"; x.fillRect(0, 0, 600, 800);
      return c.toDataURL("image/jpeg").split(",")[1];
    });
    await page.locator("#input-photo-gallery").setInputFiles({ name: "synthetic.jpg", mimeType: "image/jpeg", buffer: Buffer.from(b64, "base64") });
    await page.locator("#btn-crop-next").click();
    await page.locator("#btn-photo-ok").click();
  }
  await page.locator(nr === 10 ? "#screen-photo" : "#screen-standby").waitFor({ state: "visible", timeout: 15000 });
  await until(() => connected(page), "browser connected");
  if (nr === 10) {
    await until(async () => {
      const s = await stored(page);
      return s.secret && JSON.parse(s.secret);
    }, "host secret");
  }
}

async function hostReady(page, codeSession = true) {
  await page.locator("#screen-photo").waitFor({ state: "visible", timeout: 15000 });
  await until(async () => {
    const s = await stored(page);
    return (!codeSession || s.code.startsWith("hfhost-")) && await connected(page);
  }, "host recovered and connected");
}

async function expectRenewal(page) {
  await page.locator("#screen-code").waitFor({ state: "visible", timeout: 15000 });
  await until(async () => (await page.locator("#screen-code .lede").textContent()) === NOTICE, "renewal notice");
}

async function enter(page, code) {
  await page.locator("#code-input").fill(code);
  await page.locator("#code-form button[type=submit]").click();
}

export async function runRotationTests() {
  await new Promise((r) => server.listen(APORT, "127.0.0.1", r));
  try {
    await startWorker(OLD);
    browser = await chromium.launch({
      headless: true,
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    });

    const hanna = await newPage({ host: true });
    await setup(hanna, 10);
    await until(async () => JSON.parse((await stored(hanna)).secret || "{}").confirmed, "hanna enrolled");
    const h0 = await stored(hanna);

    const offline = await newPage({ host: true });
    await setup(offline, 10);
    await until(async () => JSON.parse((await stored(offline)).secret || "{}").confirmed, "offline hanna enrolled");

    const guest = await newPage();
    await setup(guest, 1);
    const g0 = await stored(guest);

    const offlineGuest = await newPage();
    await setup(offlineGuest, 2);

    // Legacy devices: registered before this feature, no enrolled secret.
    const legacy = await newPage({ host: true, legacy: true, sw: true });
    serveLegacyShell = true;
    const legacyDevice = crypto.randomUUID();
    const pushDevice = crypto.randomUUID();
    const pushAuth = crypto.randomBytes(16).toString("base64url");

    const sub = (name, authKey = "dummy-auth") => ({
      endpoint: `https://push.example.invalid/${name}`,
      keys: { p256dh: "dummy-p256dh", auth: authKey },
    });
    assert.equal((await req("/api/subscribe", OLD, { personNr: 10, deviceId: h0.device, subscription: sub("hanna") })).status, 200);
    assert.equal((await req("/api/subscribe", OLD, { personNr: 1, deviceId: g0.device, subscription: sub("guest") })).status, 200);
    const legacyWs = await openWs(OLD, 10, legacyDevice);
    const pushWs = await openWs(OLD, 10, pushDevice);
    assert.equal((await req("/api/subscribe", OLD, { personNr: 10, deviceId: pushDevice, subscription: sub("legacy-push", pushAuth) })).status, 200);
    const pushesBefore = (await req("/api/push-status", OLD)).data.count;
    assert.ok(pushesBefore >= 3);

    await legacy.addInitScript(({ device }) => {
      if (!sessionStorage.getItem("seeded")) {
        sessionStorage.setItem("seeded", "1");
        localStorage.setItem("hannafon-family-code", "DUMMYOLD1111");
        localStorage.setItem("hannafon-identity", "10");
        localStorage.setItem("hannafon-device-id", device);
      }
    }, { device: legacyDevice });
    await legacy.context().addCookies([{ name: "legacy-test", value: "1", url: APP }]);
    await legacy.goto(APP);
    await legacy.evaluate(async () => { await navigator.serviceWorker.ready; });
    await until(() => legacy.evaluate(() => !!navigator.serviceWorker.controller), "legacy service worker");

    // Offline during deploy: close the pages, preserving browser storage.
    const offlineCtx = offline.context();
    await offline.goto("about:blank");
    await offlineGuest.goto("about:blank");
    legacyWs.close();
    pushWs.close();

    await stopWorker();
    await startWorker(NEW);

    // Old code is rejected everywhere; new code works.
    assert.equal((await req("/api/auth", null, { code: OLD })).status, 401);
    assert.equal((await req("/api/config", OLD)).status, 401);
    assert.equal((await req("/api/media/family.webp", OLD)).status, 401);
    assert.equal((await req("/api/subscribe", OLD, { personNr: 3, deviceId: "new-device", subscription: sub("x") })).status, 401);
    assert.equal(await wsRejected(OLD, 10, h0.device), true);
    assert.equal((await req("/api/auth", null, { code: NEW })).status, 200);
    assert.equal((await req("/api/config", NEW)).status, 200);
    results.push("old code rejected, new code accepted");

    await hostReady(hanna);
    await expectRenewal(guest);
    const h1 = await stored(hanna);
    assert.equal(h1.identity, "10");
    assert.equal(h1.device, h0.device);
    assert.equal(h1.code, token(h0.device, JSON.parse(h0.secret).secret));
    assert.equal((await req("/api/media/hanna.webp", h1.code)).status, 200);
    assert.equal((await req("/api/media/family.webp", h1.code)).status, 404);
    assert.ok(hanna.wsUrls.every((u) => !u.includes("hfhost-")), "device secret must not appear in URL");
    results.push("running Hanna iPad switched automatically");

    // Only this exact registered host device may use its secret.
    assert.equal((await req("/api/host/session", null, { deviceId: h0.device, secret: "0".repeat(64), legacySecret: "0".repeat(64) })).status, 401);
    assert.equal((await req("/api/host/session", null, { deviceId: g0.device, legacySecret: "1".repeat(64) })).status, 401);
    assert.equal((await req("/api/host/session", null, { deviceId: "unknown-device", legacySecret: "1".repeat(64) })).status, 401);
    assert.equal((await req("/api/config", token(h0.device, "2".repeat(64)))).status, 401);
    assert.equal(await wsRejected(h1.code, 1, h0.device), true);
    assert.equal(await wsRejected(h1.code, 10, "other-device"), true);
    assert.equal(await wsRejected(NEW, 1, h0.device), true);
    assert.equal((await req("/api/subscribe", h1.code, { personNr: 1, deviceId: h0.device, subscription: sub("bad") })).status, 403);
    assert.equal((await req("/api/unsubscribe", h1.code, { deviceId: g0.device })).status, 403);
    const hostResp = await req("/api/host/session", null, { deviceId: h0.device, secret: JSON.parse(h0.secret).secret });
    assert.equal(hostResp.status, 200);
    assert.ok(!JSON.stringify(hostResp.data).includes(NEW));
    assert.ok(!JSON.stringify(hostResp.data).includes(hash(NEW)));
    results.push("device session restricted to registered Hanna device");

    // Guest: old code fails, new code continues as the same person.
    await enter(guest, OLD);
    await guest.locator("#code-error").waitFor({ state: "visible" });
    assert.equal(await guest.locator("#screen-code .lede").textContent(), NOTICE);
    await guest.reload();
    await expectRenewal(guest);
    await enter(guest, NEW);
    await guest.locator("#screen-standby").waitFor({ state: "visible", timeout: 15000 });
    await until(() => connected(guest), "guest reconnected");
    const g1 = await stored(guest);
    assert.equal(g1.identity, g0.identity);
    assert.equal(g1.device, g0.device);
    assert.equal(g1.code, NEW);
    assert.equal(await guest.locator("#screen-selfphoto").isVisible(), false);
    results.push("guest prompted once and continued as same person");

    await offlineCtx.pages()[0].goto(APP);
    await hostReady(offline);
    await offlineGuest.goto(APP);
    await expectRenewal(offlineGuest);
    await enter(offlineGuest, NEW);
    await offlineGuest.locator("#screen-standby").waitFor({ state: "visible", timeout: 15000 });
    assert.equal((await stored(offlineGuest)).identity, "2");
    results.push("offline Hanna and guest recovered on next start");

    // Legacy cached frontend -> new service worker reloads it automatically.
    serveLegacyShell = false;
    await legacy.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
    });
    await hostReady(legacy);
    assert.equal((await stored(legacy)).device, legacyDevice);
    results.push("legacy cached Hanna app updated and migrated automatically");

    // Legacy migration with a push subscription requires the push auth key.
    const pushSecret = crypto.randomBytes(32).toString("hex");
    assert.equal((await req("/api/host/session", null, { deviceId: pushDevice, legacySecret: pushSecret })).status, 401);
    const migrated = await req("/api/host/session", null, {
      deviceId: pushDevice, legacySecret: pushSecret, pushProof: hash("hannafon-legacy-push:" + pushAuth),
    });
    assert.equal(migrated.status, 200);
    assert.equal((await req("/api/host/session", null, {
      deviceId: pushDevice, legacySecret: "3".repeat(64), pushProof: hash("hannafon-legacy-push:" + pushAuth),
    })).status, 401);
    results.push("legacy migration is one-time");

    assert.equal((await req("/api/push-status", h1.code)).data.count, pushesBefore);

    // Calls still signal between Hanna and the renewed guest.
    const callPeer = await openWs(NEW, 3, "test-call-peer");
    const hWs = await openWs(h1.code, 10, h0.device);
    hWs.send(JSON.stringify({ type: "call", to: 3, callId: "rotation-test", fromName: "Test-Hanna" }));
    await until(() => callPeer.messages.some((m) => m.type === "call" && m.callId === "rotation-test"), "call after rotation");
    hWs.send(JSON.stringify({ type: "hangup", to: 3, callId: "rotation-test" }));
    // Close duplicate test socket without leaving the browser disconnected.
    hWs.close();
    callPeer.close();

    assert.equal((await req("/api/subscribe", h1.code, { personNr: 10, deviceId: h0.device, subscription: sub("hanna") })).status, 200);

    // Guest photo survived the rotation.
    const cfg = (await req("/api/config", h1.code)).data;
    assert.ok(cfg.people.find((p) => p.nr === 1)?.photoUrl, "guest photo retained");
    results.push("calls, push subscriptions and photos retained");

    // Hanna starts while the worker is unreachable: keep credentials, retry.
    await stopWorker();
    await hanna.reload();
    await until(async () => (await hanna.locator("#screen-code .lede").textContent()).includes("automatisch"), "offline retry notice");
    assert.equal((await stored(hanna)).code, h1.code);
    await startWorker(THIRD);
    await hostReady(hanna);
    assert.equal((await stored(hanna)).code, h1.code);
    assert.equal((await req("/api/auth", null, { code: NEW })).status, 401);
    assert.equal((await req("/api/auth", null, { code: THIRD })).status, 200);
    await guest.reload();
    await expectRenewal(guest);
    await enter(guest, THIRD);
    await guest.locator("#screen-standby").waitFor({ state: "visible", timeout: 15000 });
    results.push("startup offline retry and second rotation");

    // Disconnecting revokes the device session.
    assert.equal((await req("/api/unsubscribe", migrated.data.session, { deviceId: pushDevice })).status, 200);
    assert.equal((await req("/api/config", migrated.data.session)).status, 401);
    assert.equal((await req("/api/host/session", null, { deviceId: pushDevice, secret: pushSecret, legacySecret: pushSecret })).status, 401);
    results.push("disconnected device session revoked");

    // New guest device can join with the current code.
    const newGuest = await newPage();
    await setup(newGuest, 3, THIRD);
    assert.equal((await stored(newGuest)).identity, "3");
    results.push("new device joins with current code");

    const logText = logs.join("");
    for (const secret of [OLD, NEW, THIRD, JSON.parse(h0.secret).secret]) {
      assert.ok(!logText.includes(secret), "credential appeared in worker log");
    }
    return "V2.0 code rotation: " + results.join("; ");
  } catch (err) {
    const tail = logs.join("").split("\n").slice(-25).join("\n");
    if (tail.trim()) console.error(tail);
    throw err;
  } finally {
    for (const ws of sockets) { try { ws.close(); } catch { /* ignore */ } }
    if (browser) await browser.close().catch(() => {});
    await stopWorker();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runRotationTests().then((r) => { console.log("ROTATION OK:", r); process.exit(0); })
    .catch((e) => { console.error("ROTATION FAILED:", e.stack || e); process.exit(1); });
}
