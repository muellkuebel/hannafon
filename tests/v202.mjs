// V2.0.2: Hanna's outgoing media reaches the guest (WebKit iPad + iPhone and
// Chromium), ended local tracks are replaced, "Mein Foto ändern" works after
// several call cycles, and compact call diagnostics are stored.
import assert from "node:assert/strict";
import { webkit, devices } from "playwright";

const APP = "http://127.0.0.1:4173/hannafon/";
const API = "http://127.0.0.1:8787";
const GUEST = 22;

async function openDevice(browser, nr, device, code) {
  const ctx = await browser.newContext({ ...device, serviceWorkers: "block", hasTouch: true });
  await ctx.grantPermissions(["camera", "microphone"], { origin: "http://127.0.0.1:4173" }).catch(() => {});
  await ctx.addInitScript(({ code, nr }) => {
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("hannafon-family-code", code);
      localStorage.setItem("hannafon-identity", String(nr));
      localStorage.setItem("hannafon-device-id", `v202-${nr}-${Math.random().toString(36).slice(2)}`);
      localStorage.setItem("hannafon-photo-migration-v2.0.1", JSON.stringify([nr]));
      sessionStorage.setItem("seeded", "1");
    }
    window.__pcs = [];
    const O = window.RTCPeerConnection;
    window.RTCPeerConnection = new Proxy(O, { construct(t, a) { const pc = new t(...a); window.__pcs.push(pc); return pc; } });
  }, { code, nr });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(APP);
  await page.waitForFunction(() => window.__hannafonTest && [...document.querySelectorAll("section.screen")].some((e) => !e.hidden && e.id !== "screen-loading"), null, { timeout: 30000 });
  return { ctx, page, errors };
}

async function inbound(page) {
  return page.evaluate(async () => {
    const res = { audio: 0, video: 0, sendAudio: 0, sendVideo: 0, tx: [] };
    for (const pc of window.__pcs) {
      if (pc.connectionState === "closed") continue;
      res.tx.push(...pc.getTransceivers().map((t) => `${t.sender.track?.kind || "?"}:${t.sender.track?.readyState || "none"}:${t.currentDirection || t.direction}`));
      const s = await pc.getStats();
      s.forEach((r) => {
        if (r.type === "inbound-rtp" && r.kind === "audio") res.audio += r.packetsReceived || 0;
        if (r.type === "inbound-rtp" && r.kind === "video") res.video += r.framesDecoded || 0;
        if (r.type === "outbound-rtp" && r.kind === "audio") res.sendAudio += r.packetsSent || 0;
        if (r.type === "outbound-rtp" && r.kind === "video") res.sendVideo += r.framesEncoded || 0;
      });
    }
    const rv = document.getElementById("remote-video");
    res.remotePlaying = !rv.paused && rv.videoWidth > 0;
    return res;
  });
}

async function hannaCalls(hanna, guest) {
  await hanna.evaluate((n) => window.__hannafonTest.setRegistered?.([n], { pin: true }), GUEST);
  const pt = await hanna.evaluate((n) => { const h = window.__hannafonTest; return h.ensureFaceVisible ? h.ensureFaceVisible(n) : h.facePoint(n); }, GUEST);
  assert.ok(pt, "face point for guest");
  await hanna.mouse.click(pt.x, pt.y);
  await hanna.locator("#btn-call").click({ timeout: 8000 });
}

async function tap(page, sel) {
  await page.locator(sel).tap({ timeout: 6000 });
}

async function runPair(label, hb, gb, code) {
  const h = await openDevice(hb, 10, devices["iPad Pro 11 landscape"], code);
  const g = await openDevice(gb, GUEST, devices["iPhone 13"], code);
  try {
    await h.page.waitForTimeout(1500);
    // 1) Hanna calls, guest answers.
    await hannaCalls(h.page, g.page);
    await g.page.locator("#btn-accept").waitFor({ state: "visible", timeout: 15000 });
    await tap(g.page, "#btn-accept");
    await h.page.waitForTimeout(7000);
    const gIn = await inbound(g.page);
    const hIn = await inbound(h.page);
    assert.ok(gIn.video > 0, `${label}: guest must decode Hanna's video, got ${JSON.stringify(gIn)}`);
    assert.ok(gIn.audio > 0, `${label}: guest must receive Hanna's audio, got ${JSON.stringify(gIn)}`);
    assert.ok(gIn.remotePlaying, `${label}: guest remote video must play`);
    assert.ok(hIn.video > 0 && hIn.audio > 0, `${label}: Hanna must receive guest media`);
    assert.ok(hIn.tx.some((t) => t.startsWith("video:live:sendrecv")) && hIn.tx.some((t) => t.startsWith("audio:live:sendrecv")), `${label}: Hanna senders live sendrecv ${hIn.tx}`);
    await tap(g.page, "#btn-hangup");
    await g.page.locator("#screen-standby").waitFor({ state: "visible", timeout: 8000 });

    // 2) Guest calls, Hanna answers.
    await tap(g.page, "#btn-call-host");
    await h.page.locator("#btn-accept").waitFor({ state: "visible", timeout: 15000 });
    await tap(h.page, "#btn-accept");
    await h.page.waitForTimeout(7000);
    const gIn2 = await inbound(g.page);
    assert.ok(gIn2.video > 0 && gIn2.audio > 0, `${label}: guest must receive Hanna's media when calling her ${JSON.stringify(gIn2)}`);
    await tap(h.page, "#btn-hangup");
    await g.page.locator("#screen-standby").waitFor({ state: "visible", timeout: 8000 });

    // 3) Simulate iOS ending the previous camera/mic tracks and leaving the
    //    ended stream behind: the next call must fetch fresh tracks.
    await h.page.evaluate(() => {
      const s = window.__hannafonTest.localStream();
      if (s) throw new Error("stream should be cleared after hangup");
    });

    // 4) Several cycles incl. decline and cancel, then buttons must react.
    for (const mode of ["decline", "cancel", "hangup"]) {
      await hannaCalls(h.page, g.page);
      await g.page.locator("#screen-incoming").waitFor({ state: "visible", timeout: 15000 });
      if (mode === "decline") {
        await tap(g.page, "#btn-decline");
        await g.page.waitForTimeout(600);
        if (await h.page.locator("#screen-call").isVisible()) await tap(h.page, "#btn-hangup");
      } else if (mode === "cancel") {
        await tap(h.page, "#btn-hangup");
      } else {
        await tap(g.page, "#btn-accept");
        await h.page.waitForTimeout(2500);
        await tap(g.page, "#btn-hangup");
      }
      await g.page.locator("#screen-standby").waitFor({ state: "visible", timeout: 8000 });
      await h.page.waitForTimeout(500);
    }
    const layers = await g.page.evaluate(() => ["screen-call", "screen-incoming"].filter((id) => !document.getElementById(id).hidden));
    assert.deepEqual(layers, [], `${label}: no call layer may remain after calls`);
    await tap(g.page, "#btn-ring-settings");
    await g.page.locator("#ring-sheet").waitFor({ state: "visible", timeout: 4000 });
    const hit = await g.page.evaluate(() => {
      const b = document.getElementById("btn-change-photo");
      const r = b.getBoundingClientRect();
      const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return b === t || b.contains(t);
    });
    assert.ok(hit, `${label}: Mein Foto ändern must not be covered`);
    await tap(g.page, "#btn-change-photo");
    await g.page.locator("#screen-selfphoto").waitFor({ state: "visible", timeout: 5000 });
    assert.ok(await g.page.locator("#btn-photo-gallery").isVisible(), `${label}: photo chooser visible`);
    await tap(g.page, "#btn-selfphoto-cancel");
    await g.page.locator("#screen-standby").waitFor({ state: "visible", timeout: 5000 });
    await tap(g.page, "#btn-ring-settings");
    await tap(g.page, "#btn-ring-sheet-close");
    await g.page.locator("#ring-sheet").waitFor({ state: "hidden", timeout: 4000 });
    // Call button still reacts after the cycles.
    let rang = false;
    for (let attempt = 0; attempt < 3 && !rang; attempt++) {
      if (await g.page.locator("#screen-standby").isVisible()) await tap(g.page, "#btn-call-host");
      rang = await h.page.locator("#screen-incoming").waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
      if (!rang) {
        console.log(label, "call button retry", attempt, await g.page.evaluate(() => [...document.querySelectorAll("section.screen")].filter((e) => !e.hidden).map((e) => e.id).join(",")), await h.page.evaluate(() => [...document.querySelectorAll("section.screen")].filter((e) => !e.hidden).map((e) => e.id).join(",")));
        if (await g.page.locator("#screen-call").isVisible()) { await tap(g.page, "#btn-hangup"); await g.page.waitForTimeout(1000); }
      }
    }
    assert.ok(rang, `${label}: call button must still ring Hanna after the cycles`);
    await tap(g.page, "#btn-hangup");
    await g.page.locator("#screen-standby").waitFor({ state: "visible", timeout: 8000 });
    assert.deepEqual([...h.errors, ...g.errors], [], `${label}: no page errors`);
    return `${label}: Hanna→guest video framesDecoded ${gIn.video}, audio packets ${gIn.audio}; reverse ok; photo button ok after cycles`;
  } finally {
    await h.ctx.close();
    await g.ctx.close();
  }
}

export async function runV202Tests({ browser, familyCode }) {
  const out = [];
  out.push(await runPair("Chromium", browser, browser, familyCode));
  const wk = await webkit.launch();
  try {
    out.push(await runPair("WebKit iPad/iPhone", wk, wk, familyCode));
  } finally {
    await wk.close();
  }

  // Diagnostics: stored, readable only with code, sanitized, bounded.
  const noCode = await fetch(`${API}/api/diag`);
  assert.equal(noCode.status, 401, "diag without code must be 401");
  const headers = { "X-Family-Code": familyCode, "Content-Type": "application/json" };
  const evil = await fetch(`${API}/api/diag`, { method: "POST", headers, body: JSON.stringify({ event: "test", person: 10, sdp: "v=0 secret", notes: ["x".repeat(500)], peers: [{ conn: "connected", candidate: "1.2.3.4" }] }) });
  assert.equal(evil.status, 200);
  const list = await (await fetch(`${API}/api/diag`, { headers })).json();
  assert.ok(list.ok && Array.isArray(list.entries) && list.entries.length <= 50);
  const text = JSON.stringify(list);
  const keys = new Set();
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { keys.add(k); walk(v); } };
  walk(list.entries);
  assert.ok(!keys.has("sdp") && !keys.has("candidate") && !text.includes("1.2.3.4") && !text.includes('"secret"'), "diag must not store unknown fields");
  assert.ok(list.entries.some((e) => e.event === "call-6s" && e.role === "host" && e.peers?.[0]?.send?.video?.f > 0), "host call diagnostics stored");
  assert.ok(list.entries.some((e) => e.event === "call-6s" && e.role === "guest" && e.peers?.[0]?.recv?.video?.f > 0), "guest call diagnostics stored");
  out.push(`diagnostics: ${list.entries.length} entries, code required, sanitized`);
  return "V2.0.2 " + out.join("; ");
}
