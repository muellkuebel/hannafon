// V2.0.3: camera track ended before/at call start or during a call is
// reacquired and sent; a remote stream whose video never delivers frames is
// still heard through the separate audio element; one camera stream only.
import assert from "node:assert/strict";
import { webkit, devices } from "playwright";

const APP = "http://127.0.0.1:4173/hannafon/";
const GUEST = 22;

async function openDevice(browser, nr, device, code, init) {
  const ctx = await browser.newContext({ ...device, serviceWorkers: "block", hasTouch: true });
  await ctx.grantPermissions(["camera", "microphone"], { origin: "http://127.0.0.1:4173" }).catch(() => {});
  await ctx.addInitScript(({ code, nr }) => {
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("hannafon-family-code", code);
      localStorage.setItem("hannafon-identity", String(nr));
      localStorage.setItem("hannafon-device-id", `v203-${nr}-${Math.random().toString(36).slice(2)}`);
      localStorage.setItem("hannafon-photo-migration-v2.0.1", JSON.stringify([nr]));
      sessionStorage.setItem("seeded", "1");
    }
    window.__pcs = [];
    const O = window.RTCPeerConnection;
    window.RTCPeerConnection = new Proxy(O, { construct(t, a) { const pc = new t(...a); window.__pcs.push(pc); return pc; } });
    // Count getUserMedia calls and track live camera tracks.
    window.__gum = 0;
    window.__camTracks = [];
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      window.__gum++;
      window.__gumConstraints = JSON.stringify(c);
      if (window.__failNextVideo && c && c.video && typeof c.video === "object") {
        window.__failNextVideo = false;
        throw new DOMException("constraints", "OverconstrainedError");
      }
      const s = await orig(c);
      for (const t of s.getVideoTracks()) window.__camTracks.push(t);
      if (window.__endNextVideo) {
        window.__endNextVideo = false;
        for (const t of s.getVideoTracks()) t.stop();
      }
      return s;
    };
  }, { code, nr });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(APP);
  await page.waitForFunction(() => window.__hannafonTest && [...document.querySelectorAll("section.screen")].some((e) => !e.hidden && e.id !== "screen-loading"), null, { timeout: 30000 });
  return { ctx, page, errors };
}

async function stats(page) {
  return page.evaluate(async () => {
    const res = { audio: 0, video: 0, sendVideo: 0, sendAudio: 0, tx: [] };
    for (const pc of window.__pcs) {
      if (pc.connectionState === "closed") continue;
      res.tx.push(...pc.getTransceivers().map((t) => `${t.sender.track?.kind || "?"}:${t.sender.track?.readyState || "none"}:${t.currentDirection || t.direction}`));
      const s = await pc.getStats();
      s.forEach((r) => {
        if (r.type === "inbound-rtp" && r.kind === "audio") res.audio += r.packetsReceived || 0;
        if (r.type === "inbound-rtp" && r.kind === "video") res.video += r.framesDecoded || 0;
        if (r.type === "outbound-rtp" && r.kind === "video") res.sendVideo += r.framesEncoded || 0;
        if (r.type === "outbound-rtp" && r.kind === "audio") res.sendAudio += r.packetsSent || 0;
      });
    }
    const lv = document.getElementById("local-video");
    res.localPreview = lv.videoWidth > 0 && !lv.paused;
    res.liveCameras = window.__camTracks.filter((t) => t.readyState === "live").length;
    res.gum = window.__gum;
    const a = document.getElementById("remote-audio");
    res.audioEl = a ? { paused: a.paused, muted: a.muted, tracks: a.srcObject ? a.srcObject.getAudioTracks().map((t) => t.readyState).join(",") : "", rs: a.readyState } : null;
    res.videoMuted = document.getElementById("remote-video").muted;
    const hint = document.getElementById("camera-hint");
    res.hint = !!hint && !hint.hidden;
    return res;
  });
}

async function hannaCalls(hanna) {
  await hanna.evaluate((n) => window.__hannafonTest.setRegistered?.([n], { pin: true }), GUEST);
  const pt = await hanna.evaluate((n) => { const h = window.__hannafonTest; return h.ensureFaceVisible ? h.ensureFaceVisible(n) : h.facePoint(n); }, GUEST);
  assert.ok(pt, "face point for guest");
  await hanna.mouse.click(pt.x, pt.y);
  await hanna.locator("#btn-call").click({ timeout: 8000 });
}
const tap = (page, sel) => page.locator(sel).tap({ timeout: 6000 });

async function runWebKit(code) {
  const wk = await webkit.launch();
  const out = [];
  try {
    const h = await openDevice(wk, 10, devices["iPad Pro 11 landscape"], code);
    const g = await openDevice(wk, GUEST, devices["iPhone 13"], code);
    try {
      await h.page.waitForTimeout(1500);

      // A) Camera stream handed to the call already has an ended video track
      //    (the real iPad symptom). Also the 4:3 constraints fail once.
      await h.page.evaluate(() => { window.__endNextVideo = true; window.__failNextVideo = true; });
      await hannaCalls(h.page);
      await g.page.locator("#btn-accept").waitFor({ state: "visible", timeout: 15000 });
      await tap(g.page, "#btn-accept");
      await h.page.waitForTimeout(8000);
      let gs = await stats(g.page);
      let hs = await stats(h.page);
      assert.ok(gs.video > 0, `A: guest must decode Hanna video after ended start track ${JSON.stringify(gs)} / hanna ${JSON.stringify(hs)}`);
      assert.ok(gs.audio > 0, `A: guest must receive Hanna audio ${JSON.stringify(gs)}`);
      assert.ok(hs.localPreview, `A: Hanna self preview must show picture ${JSON.stringify(hs)}`);
      assert.equal(hs.liveCameras, 1, `A: exactly one live camera ${JSON.stringify(hs)}`);
      assert.ok(!hs.hint, "A: no camera hint when recovered");
      out.push(`A ended-at-start recovered: guest frames ${gs.video}, audio ${gs.audio}, gum ${hs.gum}`);
      await tap(g.page, "#btn-hangup");
      await g.page.locator("#screen-standby").waitFor({ state: "visible", timeout: 8000 });
      await h.page.waitForTimeout(800);
      const afterA = await stats(h.page);
      assert.equal(afterA.liveCameras, 0, "A: camera released after hangup");

      // B) Camera ends during the call.
      await tap(g.page, "#btn-call-host");
      await h.page.locator("#btn-accept").waitFor({ state: "visible", timeout: 15000 });
      await tap(h.page, "#btn-accept");
      await h.page.waitForTimeout(5000);
      const before = await stats(g.page);
      await h.page.evaluate(() => { for (const t of window.__camTracks) if (t.readyState === "live") t.stop(); });
      await h.page.waitForTimeout(5000);
      gs = await stats(g.page);
      hs = await stats(h.page);
      assert.ok(gs.video > before.video + 10, `B: guest video must continue after camera ended mid-call ${before.video} -> ${gs.video}; hanna ${JSON.stringify(hs)}`);
      assert.ok(hs.tx.some((t) => t.startsWith("video:live:sendrecv")), `B: Hanna video sender live ${hs.tx}`);
      assert.equal(hs.liveCameras, 1, `B: exactly one live camera ${JSON.stringify(hs)}`);
      out.push(`B ended-during-call recovered: guest frames ${before.video} -> ${gs.video}`);

      // C) Remote audio plays through separate audio element even if the
      //    remote video never gets frames (guest side receives Hanna).
      const gAudio = await g.page.evaluate(() => {
        const a = document.getElementById("remote-audio");
        return { paused: a.paused, muted: a.muted, tracks: a.srcObject ? a.srcObject.getAudioTracks().map((t) => t.readyState).join(",") : "", rs: a.readyState, videoMuted: document.getElementById("remote-video").muted };
      });
      assert.ok(gAudio.tracks.includes("live") && !gAudio.paused && !gAudio.muted && gAudio.videoMuted, `C: guest remote audio element plays ${JSON.stringify(gAudio)}`);
      // Simulate: video element gets no frames -> audio element unaffected.
      const stillAudio = await g.page.evaluate(async () => {
        const v = document.getElementById("remote-video");
        const s = v.srcObject;
        const a = document.getElementById("remote-audio");
        v.srcObject = new MediaStream(s.getAudioTracks());
        await new Promise((r) => setTimeout(r, 1500));
        return { paused: a.paused, rs: a.readyState, videoRs: v.readyState, videoW: v.videoWidth };
      });
      assert.ok(!stillAudio.paused && stillAudio.rs >= 2, `C: audio keeps playing without video frames ${JSON.stringify(stillAudio)}`);
      out.push(`C remote audio via <audio>: ${JSON.stringify(gAudio)}; without video frames ${JSON.stringify(stillAudio)}`);
      await tap(h.page, "#btn-hangup");
      await g.page.locator("#screen-standby").waitFor({ state: "visible", timeout: 8000 });
      assert.deepEqual([...h.errors, ...g.errors], [], "no page errors");
    } finally {
      await h.ctx.close();
      await g.ctx.close();
    }
  } finally {
    await wk.close();
  }
  return "V2.0.3 WebKit " + out.join("; ");
}

export async function runV203Tests({ familyCode }) {
  return runWebKit(familyCode);
}
