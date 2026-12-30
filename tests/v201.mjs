// V2.0.1: invitation-first installation tutorial, selection names,
// removal of previously supplied photos, and one-time photo migration.
import assert from "node:assert/strict";
import { devices } from "playwright";

export async function runV201Tests({ browser, APP = "http://127.0.0.1:4173/hannafon/", API = "http://127.0.0.1:8787", familyCode, syntheticPortraitFile }) {
  const contexts = [];
  const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const headers = { "X-Family-Code": familyCode };
  const getConfig = async () => (await fetch(`${API}/api/config`, { headers })).json();
  const visible = (p, sel) => p.locator(sel).waitFor({ state: "visible", timeout: 15000 });

  async function context(options = {}, seed = null) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", ...options });
    contexts.push(ctx);
    if (seed) {
      const p = await ctx.newPage();
      // Same-origin static document lets us prepare a pre-V2.0.1 device.
      await p.goto(APP + "manifest.webmanifest");
      await p.evaluate(async (s) => {
        localStorage.clear();
        if (s.code) localStorage.setItem("hannafon-family-code", s.code);
        if (s.nr) localStorage.setItem("hannafon-identity", String(s.nr));
        if (s.device) localStorage.setItem("hannafon-device-id", s.device);
        if (s.cache) {
          const c = await caches.open("hannafon-media-v1.01");
          for (const name of ["family.webp", "family.jpg", "family-blur.webp", "family-blur.jpg", "masks/1.webp", "masks/10.webp"]) {
            await c.put(`${s.api}/api/media/${name}`, new Response("legacy", { headers: { "Content-Type": "image/webp" } }));
          }
          for (const item of s.cache) {
            const res = await fetch(`${s.api}/api/media/${item.path}`, { headers: { "X-Family-Code": s.code } });
            await c.put(`${s.api}/api/media/${item.path}`, res);
          }
        }
      }, { ...seed, api: API });
      await p.close();
    }
    if (options.standalone || seed?.standalone) {
      await ctx.addInitScript((mode) => {
        if (mode === "display") {
          const original = window.matchMedia.bind(window);
          window.matchMedia = (q) => q === "(display-mode: standalone)"
            ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
            : original(q);
        } else {
          Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
        }
      }, options.standalone === "display" ? "display" : "ios");
    }
    return ctx;
  }

  async function manifestOf(page) {
    return page.evaluate(async () => {
      const href = document.querySelector('link[rel="manifest"]').href;
      return (await fetch(href)).json();
    });
  }
  async function guide(page, platform = "iphone") {
    await visible(page, "#screen-onboard-device");
    assert.equal(await page.locator("#btn-skip-onboard").isVisible(), false);
    await page.locator(platform === "android" ? "#btn-choose-android" : "#btn-choose-iphone").click();
    await visible(page, "#screen-onboard-guide");
    assert.equal(await page.locator("#guide-steps .guide-step").count(), 4);
  }

  try {
    const initial = await getConfig();
    for (const p of initial.people) {
      if (Number(p.nr) === 10) {
        assert.notEqual(p.hasPhoto, false, "Hanna retains her portrait");
      } else if (!p.selfPhoto) {
        assert.equal(p.hasPhoto, false, `person ${p.nr} must use a monogram`);
        assert.equal(p.cx, null);
        assert.equal(p.mask, null);
      }
    }
    for (const old of ["family.webp", "family.jpg", "family-blur.webp", "family-blur.jpg", "masks/1.webp", "masks/21.webp"]) {
      assert.equal((await fetch(`${API}/api/media/${old}`, { headers })).status, 404, `${old} must no longer be served`);
    }
    assert.equal((await fetch(`${API}/api/media/hanna.webp`, { headers })).status, 200);
    assert.equal((await fetch(`${API}/api/media/hanna.webp`)).status, 401);

    const profiles = [
      ["iPhone", { ...devices["iPhone 13"] }, "iphone", false],
      ["Android", { ...devices["Pixel 7"] }, "android", false],
      ["Mac Chrome", { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36" }, "iphone", true],
      ["Mac Safari", { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } }, "android", true],
    ];
    let installUrl = "";
    for (const [label, options, platform, desktop] of profiles) {
      const ctx = await context({ ...options, serviceWorkers: label === "Android" ? "allow" : "block" });
      const p = await ctx.newPage();
      const apiCalls = [];
      p.on("request", (r) => { if (r.url().startsWith(API + "/api/")) apiCalls.push(new URL(r.url()).pathname); });
      const param = label === "Android" ? "familie" : "code";
      await p.goto(`${APP}?${param}=${encodeURIComponent(familyCode)}`);
      await visible(p, "#screen-onboard-device");
      assert.equal(apiCalls.length, 0, `${label}: tutorial must appear before authentication`);
      assert.equal(await p.locator("#onboard-desktop-hint").isVisible(), desktop, `${label}: desktop hint`);
      if (desktop) assert.equal((await p.locator("#onboard-desktop-hint").innerText()).trim(), "Öffne diesen Link am besten auf deinem Handy");
      assert.ok(norm(await p.evaluate(() => localStorage.getItem("hannafon-pending-invite"))) === norm(familyCode), `${label}: invitation remembered`);

      if (label === "Android") {
        await p.evaluate(() => navigator.serviceWorker.ready);
        await p.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
        await p.waitForFunction(() => document.querySelector('link[rel="manifest"]').href.includes("/manifest.webmanifest?installation="));
      } else {
        assert.ok((await p.locator('link[rel="manifest"]').getAttribute("href")).startsWith("blob:"), "first visit uses an immediately available manifest");
      }

      // Reloading the clean base URL must retain the remembered invitation.
      await p.goto(APP);
      await guide(p, platform);
      assert.equal(await p.locator("#guide-invite-note").isVisible(), true);
      const manifest = await manifestOf(p);
      const start = new URL(manifest.start_url, APP);
      assert.ok(norm(start.searchParams.get("code")) === norm(familyCode), `${label}: manifest carries invitation`);
      assert.equal(new URL(manifest.id, APP).pathname, "/hannafon/");
      const current = new URL(p.url());
      assert.ok(norm(current.searchParams.get("code")) === norm(familyCode), `${label}: current URL fallback for older iOS`);
      installUrl = start.href;

      await p.locator("#btn-guide-continue").click();
      await visible(p, "#screen-code");
      assert.ok(norm(await p.locator("#code-input").inputValue()) === norm(familyCode), `${label}: code prefilled`);
      await p.locator("#code-form button[type=submit]").click();
      await visible(p, "#screen-setup-list");

      if (label === "iPhone") {
        const rows = await p.evaluate(() => [...document.querySelectorAll(".setup-person-btn")].map((b) => ({
          nr: Number(b.dataset.nr),
          name: b.querySelector(".setup-person-name").textContent,
          photo: b.querySelector(".ab-avatar").classList.contains("has-photo"),
          letter: b.querySelector(".ab-letter").textContent,
        })));
        for (const row of rows) {
          const person = initial.people.find((x) => Number(x.nr) === row.nr);
          const expectedName = row.nr === 10 ? "Oma Hanna" : person.name;
          assert.equal(row.name, expectedName);
          assert.equal(row.photo, row.nr === 10 || !!person.selfPhoto, `selection portrait ${row.nr}`);
          if (!row.photo) assert.equal(row.letter, person.name.trim().charAt(0).toUpperCase());
        }
        assert.equal(rows.find((r) => r.nr === 21)?.name, initial.people.find((p) => p.nr === 21)?.name);
        for (const nr of [10, 21, 7].filter((n) => rows.some((r) => r.nr === n))) {
          await p.locator(`.setup-person-btn[data-nr="${nr}"]`).click();
          await visible(p, "#setup-confirm-sheet");
          const person = initial.people.find((x) => x.nr === nr);
          assert.equal(await p.locator("#setup-confirm-title").innerText(), `Bist du ${nr === 10 ? "Oma Hanna" : person.name}?`);
          assert.equal(await p.locator("#setup-confirm-avatar").evaluate((e) => e.classList.contains("has-photo")), nr === 10 || !!person.selfPhoto);
          await p.locator("#btn-setup-confirm-no").click();
        }
      }
      await ctx.close();
    }

    // Fresh installed PWA: separate storage receives the invitation via start_url.
    let transferredContext;
    {
      const ctx = await context({ standalone: true });
      transferredContext = ctx;
      const p = await ctx.newPage();
      await p.goto(installUrl);
      await visible(p, "#screen-setup-list");
      assert.equal(new URL(p.url()).search, "", "installed app cleans its address bar");
      assert.ok(norm(await p.evaluate(() => localStorage.getItem("hannafon-family-code"))) === norm(familyCode));

      // A later launch must not revive an old installation code after renewal.
      await p.goto(APP + "manifest.webmanifest");
      await p.evaluate(() => {
        localStorage.removeItem("hannafon-family-code");
        localStorage.setItem("hannafon-identity", "21");
        localStorage.setItem("hannafon-code-renewal", "1");
      });
      await p.goto(installUrl);
      await visible(p, "#screen-code");
      assert.equal(await p.evaluate(() => localStorage.getItem("hannafon-family-code")), null);
      assert.match(await p.locator("#code-lede").innerText(), /erneuert/);
      await ctx.close();

      const android = await context({ standalone: "display" });
      const a = await android.newPage();
      await a.goto(installUrl);
      await visible(a, "#screen-setup-list");
      await android.close();
    }
    void transferredContext;

    const selfie = (await getConfig()).people.find((p) => p.selfPhoto);
    assert.ok(selfie, "photo tests provide a self-uploaded portrait");
    const selfiePath = `${selfie.photoUrl}?v=${encodeURIComponent(selfie.photoVersion)}`;

    // Hanna's existing iPad: remove old cached images, preserve uploads, download no new images.
    {
      const ctx = await context({ viewport: { width: 1180, height: 820 }, standalone: true }, {
        code: familyCode, nr: 10, device: "v201-test-host-" + Date.now(),
        cache: [{ path: selfiePath }],
      });
      // Do not enroll this synthetic host locally as a replacement.
      await ctx.route(`${API}/api/host/enroll`, (r) => r.fulfill({ status: 403, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "http://127.0.0.1:4173" }, body: "{}" }));
      const p = await ctx.newPage();
      const media = [];
      ctx.on("request", (r) => { if (r.url().includes("/api/media/")) media.push(new URL(r.url()).pathname); });
      await p.goto(APP);
      await p.waitForFunction(() => window.__hannafonTest?.ready(), null, { timeout: 15000 });
      await visible(p, "#screen-photo");
      assert.equal(await p.locator("#screen-selfphoto").isVisible(), false);
      assert.equal(media.some((u) => /family|hanna\.webp|hanna\.jpg|masks\//.test(u)), false, "Hanna must not download the shared or own portrait");

      const cached = await p.evaluate(async () => {
        const names = await caches.keys();
        const c = await caches.open("hannafon-media-v1.01");
        return { names, entries: (await c.keys()).map((r) => r.url) };
      });
      assert.ok(cached.names.includes("hannafon-media-v1.01"));
      assert.ok(cached.names.includes("hannafon-v2.0.1") || !cached.names.some((n) => /^hannafon-v/.test(n)));
      assert.equal(cached.entries.some((u) => /\/family(?:-blur)?\.|\/masks\/1\.webp/.test(u)), false, "old images removed from cache");
      assert.ok(cached.entries.some((u) => u === `${API}/api/media/${selfiePath}`), "cached self-uploaded photo preserved");

      const people = await getConfig();
      await p.evaluate((nrs) => window.__hannafonTest.setRegistered(nrs, { pin: true }), people.people.map((x) => x.nr));
      await p.waitForTimeout(700);
      const mono = people.people.find((x) => x.callable && x.tappable !== false && x.nr !== 10 && !x.selfPhoto);
      assert.ok(mono, "at least one person without a photo");

      const checkRows = async (selector, where) => {
        const items = await p.evaluate(({ selector, where }) => [...document.querySelectorAll(selector)].map((el) => {
          const art = el.querySelector(where === "wall" ? ".frame-art" : ".ab-avatar");
          return {
            nr: Number(el.dataset.nr),
            photo: !!art?.classList.contains("has-photo"),
            letter: (where === "wall" ? art?.querySelector(".frame-placeholder text") : art?.querySelector(".ab-letter"))?.textContent?.trim(),
          };
        }), { selector, where });
        assert.ok(items.length > 0, `${where} has entries`);
        for (const it of items) {
          const person = people.people.find((x) => x.nr === it.nr);
          assert.equal(it.photo, !!person.selfPhoto, `${where}: photo state for ${it.nr}`);
          if (!it.photo) assert.equal(it.letter, person.name.trim().charAt(0).toUpperCase(), `${where}: monogram ${it.nr}`);
        }
      };
      await checkRows(".wall-item", "wall");
      await p.locator("#btn-addressbook").click();
      await checkRows("#ab-list .ab-row", "addressbook");
      await p.locator("#btn-ab-close").click();
      await p.evaluate((nr) => window.__hannafonTest.showTestMissed(nr), mono.nr);
      await visible(p, "#screen-addressbook");
      await checkRows("#ab-list .ab-row", "missed");
      await p.locator("#btn-ab-close").click();

      await p.evaluate((nr) => window.__hannafonTest.showTestIncoming(nr), mono.nr);
      await visible(p, "#screen-incoming");
      await p.waitForTimeout(500);
      const incoming = await p.evaluate((nr) => {
        const art = document.querySelector(`.wall-item[data-nr="${nr}"] .frame-art`);
        return { photo: !!art?.classList.contains("has-photo"), letter: art?.querySelector(".frame-placeholder text")?.textContent?.trim(), focused: document.querySelector(".wall-item.is-focused")?.dataset.nr };
      }, mono.nr);
      assert.equal(incoming.photo, false);
      assert.equal(incoming.letter, mono.name.trim().charAt(0).toUpperCase());
      assert.equal(Number(incoming.focused), mono.nr);

      const after = await getConfig();
      assert.equal(after.people.find((x) => x.nr === selfie.nr).photoVersion, selfie.photoVersion, "self-uploaded server photo unchanged");
      await ctx.close();
    }

    // Existing guest without a photo: mandatory once. Intercept config so the
    // test does not depend on which local test people have uploaded photos.
    {
      const nr = 21;
      const device = "v201-test-guest-" + Date.now();
      const ctx = await context({ standalone: true }, { code: familyCode, nr, device });
      await ctx.route(`${API}/api/config`, async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        data.people = data.people.map((x) => x.nr === nr ? { ...x, hasPhoto: false, photoUrl: undefined, photoVersion: undefined, selfPhoto: false } : x);
        await route.fulfill({ response, json: data });
      });
      const p = await ctx.newPage();
      await p.goto(APP);
      await visible(p, "#screen-selfphoto");
      assert.equal(await p.locator("#screen-selfphoto h1").first().innerText(), "Dein Foto für Hannas Wand");
      assert.equal(await p.locator("#btn-selfphoto-cancel").isVisible(), false);
      await p.reload();
      await visible(p, "#screen-selfphoto");
      await p.locator("#input-photo-gallery").setInputFiles(await syntheticPortraitFile(p, nr));
      await visible(p, "#selfphoto-crop");
      await p.locator("#btn-crop-next").click();
      await visible(p, "#btn-photo-ok");
      await p.locator("#btn-photo-ok").click();
      await visible(p, "#screen-standby");
      // Even if the intercepted config still reports no photo, do not prompt again.
      await p.reload();
      await visible(p, "#screen-standby");
      assert.equal(await p.locator("#screen-selfphoto").isVisible(), false);
      await ctx.close();
    }

    // Existing device of a person who already uploaded a photo: no prompt.
    {
      const current = (await getConfig()).people.find((x) => x.selfPhoto);
      const ctx = await context({}, { code: familyCode, nr: current.nr, device: "v201-existing-" + Date.now() });
      const p = await ctx.newPage();
      await p.goto(APP);
      await visible(p, "#screen-standby");

      // Opening an invitation in a normal browser still starts with the tutorial.
      await p.goto(`${APP}?code=${encodeURIComponent(familyCode)}`);
      await guide(p, "android");
      await p.locator("#btn-guide-continue").click();
      await visible(p, "#screen-standby");
      await ctx.close();
    }

    const health = await (await fetch(`${API}/api/health`)).json();
    assert.equal(health.version, "V2.0.1");
    return "V2.0.1 installation tutorial (iPhone, Android, Mac Chrome/Safari), iOS/Android PWA invitation transfer, Oma Hanna, monograms, cache cleanup, preserved uploads, one-time photo migration";
  } finally {
    for (const ctx of contexts) await ctx.close().catch(() => {});
  }
}
