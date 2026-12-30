// V2.0 TURN checks against a separate local wrangler dev (port 8799) with DUMMY secrets only.
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const app = "/workspace/Hannafon-V1.03/app";
const code = fs.readFileSync("/workspace/Hannafon-V1.03/PRIVAT/familien-code.txt", "utf8").trim();
const PORT = 8799;
const out = [];
const logs = [];

// Fake Cloudflare Realtime TURN API (dummy credentials).
let cfCalls = 0;
const cfMock = http.createServer((req, res) => {
  cfCalls++;
  const auth = req.headers.authorization || "";
  if (!req.url.includes("/v1/turn/keys/dummy-key-id/credentials/generate-ice-servers") || auth !== "Bearer dummy-cf-token") {
    res.writeHead(401); res.end("{}"); return;
  }
  res.writeHead(201, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ iceServers: { urls: ["stun:stun.cloudflare.com:3478", "turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:5349?transport=tcp"], username: "cf-dummy-user", credential: "cf-dummy-cred" } }));
});
await new Promise((r) => cfMock.listen(8798, "127.0.0.1", r));

async function withWorker(vars, fn) {
  const args = ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", "/tmp/hannafon-turn-state"];
  for (const [k, v] of Object.entries(vars)) args.push("--var", `${k}:${v}`);
  const child = spawn("npx", args, { cwd: path.join(app, "worker"), env: process.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  child.stdout.on("data", (b) => logs.push(b.toString()));
  child.stderr.on("data", (b) => logs.push(b.toString()));
  try {
    const start = Date.now();
    for (;;) {
      try { const r = await fetch(`http://127.0.0.1:${PORT}/api/health`); if (r.ok) break; } catch {}
      if (Date.now() - start > 60000) throw new Error("worker not ready");
      await new Promise((r) => setTimeout(r, 400));
    }
    await fn();
  } finally {
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    const t0 = Date.now();
    for (;;) {
      let up = false;
      try { await fetch(`http://127.0.0.1:${PORT}/api/health`); up = true; } catch {}
      if (!up || Date.now() - t0 > 15000) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
  }
}
const cfg = () => fetch(`http://127.0.0.1:${PORT}/api/config`, { headers: { "X-Family-Code": code } }).then((r) => r.json());
const isStun = (s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).every((u) => String(u).startsWith("stun:"));
const turnEntries = (list) => list.filter((s) => !isStun(s));

fs.rmSync("/tmp/hannafon-turn-state", { recursive: true, force: true });

await withWorker({}, async () => {
  const c = await cfg();
  if (!c.ok || !Array.isArray(c.iceServers)) throw new Error("config without secrets failed");
  if (turnEntries(c.iceServers).length !== 0 || c.iceServers.length !== 2) throw new Error("without secrets expected STUN only: " + JSON.stringify(c.iceServers));
  out.push("ohne Secrets: nur 2 STUN");
});

await withWorker({ TURN_URL: "turn:dummy.example:3478", TURN_USER: "dummy-user", TURN_PASS: "dummy-pass" }, async () => {
  const c = await cfg();
  const t = turnEntries(c.iceServers);
  if (t.length !== 1 || t[0].urls.length !== 1 || t[0].urls[0] !== "turn:dummy.example:3478" || t[0].username !== "dummy-user" || t[0].credential !== "dummy-pass") throw new Error("single TURN: " + JSON.stringify(t) + " pass=" + (t[0] && t[0].credential));
  out.push("eine TURN-URL");
});

await withWorker({ TURN_URL: "turn:dummy.example:80, turn:dummy.example:80?transport=tcp, turns:dummy.example:443?transport=tcp ,https://not-turn.example", TURN_USER: "dummy-user", TURN_PASS: "dummy-pass" }, async () => {
  const c = await cfg();
  const t = turnEntries(c.iceServers);
  if (t.length !== 1 || JSON.stringify(t[0].urls) !== JSON.stringify(["turn:dummy.example:80", "turn:dummy.example:80?transport=tcp", "turns:dummy.example:443?transport=tcp"])) throw new Error("comma list: " + JSON.stringify(t));
  out.push("Komma-Liste (3 URLs, ungültige Einträge ignoriert)");
});

await withWorker({ TURN_URL: "turn:dummy.example:3478", TURN_USER: "dummy-user", TURN_PASS: "dummy-pass", CF_TURN_KEY_ID: "dummy-key-id", CF_TURN_API_TOKEN: "dummy-cf-token", CF_TURN_API_BASE: "http://127.0.0.1:8798" }, async () => {
  const c = await cfg();
  const t = turnEntries(c.iceServers);
  const urls = t.flatMap((s) => s.urls);
  if (!urls.some((u) => u.includes("turn.cloudflare.com"))) throw new Error("CF TURN missing: " + JSON.stringify(t));
  if (urls.some((u) => u.includes("dummy.example"))) throw new Error("CF TURN must take precedence over Metered");
  if (JSON.stringify(c).includes("dummy-cf-token")) throw new Error("CF API token leaked to client");
  const before = cfCalls;
  await cfg();
  if (cfCalls !== before) throw new Error("CF credentials should be cached");
  out.push("Cloudflare TURN hat Vorrang, Token bleibt im Worker, Credentials gecacht");
});

await withWorker({ CF_TURN_KEY_ID: "dummy-key-id", CF_TURN_API_TOKEN: "wrong-token", CF_TURN_API_BASE: "http://127.0.0.1:8798" }, async () => {
  const c = await cfg();
  if (!c.ok || turnEntries(c.iceServers).length !== 0) throw new Error("CF failure without Metered should fall back to STUN");
  out.push("Cloudflare-Fehler ohne Metered: Rückfall auf STUN");
});

cfMock.close();
const logText = logs.join("");
if (logText.includes(code)) throw new Error("family code appeared in worker log");
console.log("TURN OK:", out.join("; "));
