import { sendWebPush } from "./push.js";
import { HOST_NR, digest, same, validSecret, makeHostSession } from "./host-auth.js";

export class HannafonRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.byPerson = new Map();
    // V1.12: clients send "ping" every 25 s; the edge answers "pong" without
    // waking this object. Keeps sockets past Cloudflare's ~100 s idle close and
    // lets us tell a live socket from a stale one (see liveCount).
    try {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    } catch {
      /* older runtime / tests */
    }

    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS pushes (
        endpoint TEXT PRIMARY KEY,
        person_nr INTEGER NOT NULL,
        subscription TEXT NOT NULL,
        created INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        person_nr INTEGER NOT NULL,
        endpoint TEXT,
        subscription TEXT,
        created INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS devices_person ON devices(person_nr)`);
    // V1.06: still-ringing offers, so a device that connects late (opened from
    // the push notification, woke from background) still gets the call.
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS pending_calls (
        from_nr INTEGER NOT NULL,
        to_nr INTEGER NOT NULL,
        from_device TEXT,
        call_id TEXT,
        payload TEXT NOT NULL,
        ice TEXT NOT NULL DEFAULT '[]',
        declined TEXT NOT NULL DEFAULT '[]',
        created INTEGER NOT NULL,
        PRIMARY KEY (from_nr, to_nr)
      )
    `);

    // V1.08: missed calls per callee (only numeric face ids + timestamps).
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS missed_calls (
        to_nr INTEGER NOT NULL,
        from_nr INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 1,
        first_ts INTEGER NOT NULL,
        last_ts INTEGER NOT NULL,
        seen INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (to_nr, from_nr)
      )
    `);

    // V2.0 self photos: one uploaded portrait per person (never Hanna #10).
    // Stored only here in the Durable Object SQLite, never in GitHub.
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS person_photos (
        person_nr INTEGER PRIMARY KEY,
        version INTEGER NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        data BLOB NOT NULL,
        updated INTEGER NOT NULL
      )
    `);

    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS host_auth (
        device_id TEXT PRIMARY KEY,
        secret_hash TEXT,
        legacy INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS auth_meta (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      )
    `);

    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      this.add(ws, Number(att.personNr) || 0, att.deviceId || "");
    }
    this.syncAuthGeneration();
  }

  // ---- V2.0 family code rotation ------------------------------------------
  meta(k) {
    for (const r of this.ctx.storage.sql.exec(`SELECT v FROM auth_meta WHERE k = ?`, k)) return String(r.v);
    return null;
  }

  setMeta(k, v) {
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO auth_meta (k, v) VALUES (?, ?)`, k, String(v));
  }

  generation() {
    return Number(this.meta("generation") || 0);
  }

  hostEntry(deviceId) {
    for (const r of this.ctx.storage.sql.exec(`SELECT * FROM host_auth WHERE device_id = ?`, String(deviceId || ""))) return r;
    return null;
  }

  deviceRow(deviceId) {
    for (const r of this.ctx.storage.sql.exec(`SELECT * FROM devices WHERE device_id = ?`, String(deviceId || ""))) return r;
    return null;
  }

  // Remember which Hanna devices existed before a code change. Only these may
  // perform the one-time migration if they never enrolled a device secret.
  snapshotHostDevices() {
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO host_auth (device_id, secret_hash, legacy)
       SELECT device_id, NULL, 1 FROM devices WHERE person_nr = ?`,
      HOST_NR
    );
    this.ctx.storage.sql.exec(
      `UPDATE host_auth SET legacy = 1
       WHERE secret_hash IS NULL AND device_id IN (SELECT device_id FROM devices WHERE person_nr = ?)`,
      HOST_NR
    );
  }

  syncAuthGeneration() {
    const current = String(this.env.FAMILY_CODE_HASH || "").trim().toLowerCase();
    if (!current) return;
    const previous = this.meta("family_hash");
    if (previous === current) return;
    this.snapshotHostDevices();
    this.setMeta("family_hash", current);
    this.setMeta("generation", this.generation() + 1);
    for (const ws of this.ctx.getWebSockets()) {
      if (!this.socketValid(this.att(ws))) this.closeStale(ws);
    }
  }

  socketValid(att) {
    if (att.revoked) return false;
    if (att.hostSession) {
      const e = this.hostEntry(att.deviceId);
      const d = this.deviceRow(att.deviceId);
      return !!(e && e.secret_hash && d && Number(d.person_nr) === HOST_NR && Number(att.personNr) === HOST_NR);
    }
    if (!String(this.env.FAMILY_CODE_HASH || "").trim()) return false;
    return Number(att.authGen || 0) === this.generation();
  }

  closeStale(ws) {
    const att = this.att(ws);
    try { ws.serializeAttachment({ ...att, revoked: true }); } catch { /* ignore */ }
    this.remove(ws);
    try { ws.send(JSON.stringify({ type: "auth-expired" })); } catch { /* ignore */ }
    try { ws.close(4001, "auth expired"); } catch { /* ignore */ }
  }

  // A Hanna device with a host entry keeps its identity; other persons cannot
  // overwrite that device record.
  conflictsWithHost(personNr, deviceId) {
    if (!deviceId || Number(personNr) === HOST_NR) return false;
    return !!this.hostEntry(deviceId);
  }

  revokeHost(deviceId) {
    this.ctx.storage.sql.exec(`DELETE FROM host_auth WHERE device_id = ?`, String(deviceId || ""));
  }

  async hostAuth(url, request) {
    const body = await request.json().catch(() => ({}));
    const deviceId = String(body.deviceId || "");
    const deny = () => Response.json({ ok: false, error: "Code erforderlich" }, { status: 401 });
    if (!deviceId || deviceId.length > 200) return deny();

    if (url.pathname === "/host/verify") {
      if (!validSecret(body.secret)) return deny();
      const h = await digest(body.secret);
      const e = this.hostEntry(deviceId);
      const d = this.deviceRow(deviceId);
      if (!e || !d || Number(d.person_nr) !== HOST_NR || !same(e.secret_hash, h)) return deny();
      return Response.json({ ok: true });
    }

    if (url.pathname === "/host/enroll") {
      // Worker only forwards this after validating the current family code or
      // the device's own host session.
      if (!validSecret(body.secret)) return Response.json({ ok: false }, { status: 400 });
      const h = await digest(body.secret);
      const d = this.deviceRow(deviceId);
      if (!d || Number(d.person_nr) !== HOST_NR) return Response.json({ ok: false, error: "Gerät noch nicht registriert" }, { status: 409 });
      const e = this.hostEntry(deviceId);
      if (e?.secret_hash && !same(e.secret_hash, h) && !body.replace) {
        return Response.json({ ok: false, error: "Gerät bereits geschützt" }, { status: 409 });
      }
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO host_auth (device_id, secret_hash, legacy) VALUES (?, ?, 0)`,
        deviceId, h
      );
      return Response.json({ ok: true });
    }

    if (url.pathname === "/host/session") {
      const candidate = validSecret(body.secret) ? body.secret : "";
      const candidateHash = candidate ? await digest(candidate) : "";
      const legacySecret = validSecret(body.legacySecret) ? body.legacySecret : "";
      const legacyHash = legacySecret ? await digest(legacySecret) : "";

      this.syncAuthGeneration();
      const e = this.hostEntry(deviceId);
      const d = this.deviceRow(deviceId);
      if (!e || !d || Number(d.person_nr) !== HOST_NR) return deny();

      if (e.secret_hash) {
        if (candidateHash && same(e.secret_hash, candidateHash)) {
          return Response.json({ ok: true, session: makeHostSession(deviceId, candidate) });
        }
        return deny();
      }
      if (!Number(e.legacy) || !legacySecret) return deny();

      // One-time migration for a Hanna device that was registered before V2.0
      // (or before a rotation) and therefore has no device secret yet.
      // If the device has a push subscription, its private push auth key is
      // required: other family members may know the device ID from calls.
      let pushAuth = "";
      try { pushAuth = String(JSON.parse(d.subscription || "null")?.keys?.auth || ""); } catch { pushAuth = ""; }
      if (pushAuth) {
        const expected = await digest("hannafon-legacy-push:" + pushAuth);
        if (!same(expected, String(body.pushProof || ""))) return deny();
      }
      // Re-check after any await so only one legacy claim can succeed.
      const again = this.hostEntry(deviceId);
      if (!again || again.secret_hash || !Number(again.legacy)) return deny();
      this.ctx.storage.sql.exec(
        `UPDATE host_auth SET secret_hash = ?, legacy = 0 WHERE device_id = ?`,
        legacyHash, deviceId
      );
      return Response.json({ ok: true, session: makeHostSession(deviceId, legacySecret), migrated: true });
    }
    return new Response("not found", { status: 404 });
  }

  add(ws, personNr, deviceId) {
    let set = this.byPerson.get(personNr);
    if (!set) {
      set = new Set();
      this.byPerson.set(personNr, set);
    }
    set.add(ws);
  }

  remove(ws) {
    for (const [nr, set] of this.byPerson) {
      if (set.delete(ws) && set.size === 0) this.byPerson.delete(nr);
    }
  }

  att(ws) {
    return ws.deserializeAttachment() || {};
  }

  // V2.0: persistent set of person_nrs that have at least one configured device
  // (from WS device registration, push subscriptions, or live sockets).
  registeredNrs({ excludeDeviceId = "" } = {}) {
    const set = new Set();
    for (const row of this.ctx.storage.sql.exec(`SELECT DISTINCT person_nr FROM devices`)) {
      const nr = Number(row.person_nr);
      if (nr > 0) set.add(nr);
    }
    for (const row of this.ctx.storage.sql.exec(`SELECT DISTINCT person_nr FROM pushes`)) {
      const nr = Number(row.person_nr);
      if (nr > 0) set.add(nr);
    }
    for (const [nr, sockets] of this.byPerson) {
      if (!(nr > 0)) continue;
      for (const ws of sockets) {
        if (excludeDeviceId && this.att(ws).deviceId === excludeDeviceId) continue;
        set.add(nr);
        break;
      }
    }
    return [...set].sort((a, b) => a - b);
  }

  recordDevice(personNr, deviceId, { silent = false } = {}) {
    const nr = Number(personNr);
    const id = String(deviceId || "");
    if (!nr || !id) return false;
    const before = this.registeredNrs().join(",");
    this.ctx.storage.sql.exec(
      `INSERT INTO devices (device_id, person_nr, created) VALUES (?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET person_nr = excluded.person_nr`,
      id,
      nr,
      Date.now()
    );
    const after = this.registeredNrs();
    if (!silent && after.join(",") !== before) {
      this.broadcastRegistered(after);
      return true;
    }
    return false;
  }

  sendRegistered(ws, nrs = this.registeredNrs()) {
    try {
      ws.send(JSON.stringify({ type: "registered", nrs }));
    } catch {
      /* ignore */
    }
  }

  broadcastRegistered(nrs = this.registeredNrs()) {
    const msg = JSON.stringify({ type: "registered", nrs });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        /* ignore */
      }
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    this.syncAuthGeneration();

    if (url.pathname === "/auth-sync") return Response.json({ ok: true });
    if (url.pathname.startsWith("/host/") && request.method === "POST") return this.hostAuth(url, request);

    if (request.headers.get("Upgrade") === "websocket") {
      const personNr = Number(url.searchParams.get("person") || "0");
      const deviceId = String(url.searchParams.get("device") || "");
      if (!personNr) return new Response("person required", { status: 400 });
      const hostSession = url.searchParams.get("hostSession") === "1";
      if (hostSession && personNr !== HOST_NR) return new Response("forbidden", { status: 403 });
      if (this.conflictsWithHost(personNr, deviceId)) return new Response("forbidden", { status: 403 });
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({ personNr, deviceId, opened: Date.now(), authGen: this.generation(), hostSession });
      const beforeNrs = this.registeredNrs().join(",");
      this.add(pair[1], personNr, deviceId);
      this.recordDevice(personNr, deviceId, { silent: true });
      const afterNrs = this.registeredNrs();
      if (afterNrs.join(",") !== beforeNrs) this.broadcastRegistered(afterNrs);
      else this.sendRegistered(pair[1], afterNrs);
      if (hostSession) {
        return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": "hannafon" } });
      }
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // V2.0.2: last ~50 call diagnostic reports, sanitized, no media content.
    if (url.pathname === "/diag") {
      this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS call_diag (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        entry TEXT NOT NULL
      )`);
      if (request.method === "GET") {
        const rows = [...this.ctx.storage.sql.exec(`SELECT at, entry FROM call_diag ORDER BY id DESC LIMIT 50`)];
        return Response.json({ ok: true, entries: rows.map((r) => ({ at: r.at, ...JSON.parse(r.entry) })) });
      }
      if (request.method === "POST") {
        const body = await request.json().catch(() => null);
        const clean = sanitizeDiag(body);
        if (!clean) return Response.json({ ok: false }, { status: 400 });
        this.ctx.storage.sql.exec(`INSERT INTO call_diag (at, entry) VALUES (?, ?)`, Date.now(), JSON.stringify(clean));
        this.ctx.storage.sql.exec(`DELETE FROM call_diag WHERE id NOT IN (SELECT id FROM call_diag ORDER BY id DESC LIMIT 50)`);
        return Response.json({ ok: true });
      }
    }

    if (url.pathname === "/subscribe" && request.method === "POST") {
      const body = await request.json();
      const sub = body.subscription;
      const personNr = Number(body.personNr);
      const deviceId = String(body.deviceId || "");
      if (!sub?.endpoint || !personNr || !deviceId) {
        return Response.json({ ok: false }, { status: 400 });
      }
      if (this.conflictsWithHost(personNr, deviceId)) return Response.json({ ok: false }, { status: 403 });
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO devices (device_id, person_nr, endpoint, subscription, created) VALUES (?, ?, ?, ?, ?)`,
        deviceId,
        personNr,
        sub.endpoint,
        JSON.stringify(sub),
        Date.now()
      );
      // Also keep endpoint row so two devices never share one slot.
      const beforeReg = this.registeredNrs().join(",");
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO pushes (endpoint, person_nr, subscription, created) VALUES (?, ?, ?, ?)`,
        sub.endpoint,
        personNr,
        JSON.stringify(sub),
        Date.now()
      );
      const afterReg = this.registeredNrs();
      if (afterReg.join(",") !== beforeReg) this.broadcastRegistered(afterReg);
      return Response.json({ ok: true });
    }

    if (url.pathname === "/unsubscribe" && request.method === "POST") {
      const body = await request.json();
      const removed = new Set();
      if (body.deviceId) removed.add(String(body.deviceId));
      if (body.endpoint) {
        for (const r of this.ctx.storage.sql.exec(`SELECT device_id FROM devices WHERE endpoint = ?`, body.endpoint)) removed.add(String(r.device_id));
      }
      if (url.searchParams.has("hostDevice")) {
        const own = String(url.searchParams.get("hostDevice") || "");
        if ([...removed].some((id) => id !== own)) return Response.json({ ok: false }, { status: 403 });
        if (body.endpoint) {
          const d = this.deviceRow(own);
          if (!d || d.endpoint !== body.endpoint) return Response.json({ ok: false }, { status: 403 });
        }
      }
      for (const id of removed) {
        this.revokeHost(id);
        for (const ws of this.ctx.getWebSockets()) {
          const a = this.att(ws);
          if (a.hostSession && a.deviceId === id) this.closeStale(ws);
        }
      }
      if (body.deviceId) {
        const rows = this.ctx.storage.sql.exec(
          `SELECT endpoint FROM devices WHERE device_id = ?`,
          String(body.deviceId)
        );
        for (const row of rows) {
          if (row.endpoint) {
            this.ctx.storage.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, row.endpoint);
          }
        }
        this.ctx.storage.sql.exec(`DELETE FROM devices WHERE device_id = ?`, String(body.deviceId));
      }
      if (body.endpoint) {
        this.ctx.storage.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, body.endpoint);
        this.ctx.storage.sql.exec(`DELETE FROM devices WHERE endpoint = ?`, body.endpoint);
      }
      const dropDev = String(body.deviceId || "");
      if (dropDev) {
        for (const ws of this.ctx.getWebSockets()) {
          if (this.att(ws).deviceId === dropDev) {
            this.remove(ws);
            try { ws.close(1000, "unsubscribed"); } catch { /* ignore */ }
          }
        }
      }
      this.broadcastRegistered(this.registeredNrs({ excludeDeviceId: dropDev }));
      return Response.json({ ok: true });
    }

    if (url.pathname === "/registered" && request.method === "GET") {
      return Response.json({ ok: true, nrs: this.registeredNrs() });
    }

    if (url.pathname === "/push-status" && request.method === "GET") {
      return Response.json(this.pushStatus());
    }

    if (url.pathname === "/push-test" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const result = await this.sendTestPush(body);
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }

    if (url.pathname === "/photos" && request.method === "GET") {
      return Response.json({ ok: true, photos: this.photoList() });
    }

    if (url.pathname === "/photo" && request.method === "GET") {
      return this.servePhoto(Number(url.searchParams.get("nr") || 0));
    }

    if (url.pathname === "/photo" && request.method === "POST") {
      return this.storePhoto(request, url);
    }

    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws, message) {
    let data;
    try {
      data = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch {
      return;
    }
    if (!data || typeof data !== "object") return;
    this.syncAuthGeneration();
    const att = this.att(ws);
    if (!this.socketValid(att)) {
      if (!att.revoked) this.closeStale(ws);
      return;
    }
    if (data.type === "sync-auth") return;
    if (data.type === "hello") {
      const claimed = String(data.deviceId || att.deviceId || "");
      if (att.hostSession && (claimed !== att.deviceId || (data.personNr && Number(data.personNr) !== HOST_NR))) {
        this.closeStale(ws);
        return;
      }
      if (claimed !== att.deviceId && this.hostEntry(claimed)) {
        this.closeStale(ws);
        return;
      }
    }
    const from = Number(att.personNr) || Number(data.from) || 0;
    const fromDevice = att.deviceId || data.fromDevice || "";
    if (data.type === "hello") {
      if (data.deviceId && data.deviceId !== att.deviceId) {
        ws.serializeAttachment({ ...att, personNr: from, deviceId: String(data.deviceId) });
      }
      const devId = String(data.deviceId || att.deviceId || "");
      const regChanged = this.recordDevice(from, devId);
      if (!regChanged) this.sendRegistered(ws);
      this.replayPending(ws, from, devId);
      this.sendMissed(from, ws);
      return;
    }

    if (data.type === "sync") {
      this.sendRegistered(ws);
      this.replayPending(ws, from, fromDevice);
      this.sendMissed(from, ws);
      return;
    }

    // V1.08: the callee opened the list (badge off on all her devices).
    if (data.type === "missed-seen") {
      this.ctx.storage.sql.exec(`UPDATE missed_calls SET seen = 1 WHERE to_nr = ?`, from);
      this.sendMissed(from);
      return;
    }

    // V1.08: drop one entry (or all with nr 0) without calling back.
    if (data.type === "missed-clear") {
      const nr = Number(data.nr) || 0;
      if (nr) this.ctx.storage.sql.exec(`DELETE FROM missed_calls WHERE to_nr = ? AND from_nr = ?`, from, nr);
      else this.ctx.storage.sql.exec(`DELETE FROM missed_calls WHERE to_nr = ?`, from);
      this.sendMissed(from);
      return;
    }

    const payload = { ...data, from, fromDevice };

    if (data.type === "call") {
      const to = Number(data.to);
      if (!to) return;
      // Glare / callback: the callee is already being called by `to`. Do not
      // ring `to` back; hand the caller that ringing offer instead.
      const reverse = this.getPending(to, from);
      if (reverse) {
        this.replayPending(ws, from, fromDevice, { onlyFrom: to, force: true });
        return;
      }
      this.savePending(from, to, fromDevice, data.callId || null, payload);
      const live = this.liveCount(to);
      this.forwardToPerson(to, payload);
      if (!live) {
        // V1.12: nobody of `to` is connected right now. The call stays pending
        // (replayed when a device says hello) — tell the caller meanwhile.
        try {
          ws.send(JSON.stringify({ type: "callee-offline", from: to, callId: data.callId || null }));
        } catch {
          /* ignore */
        }
        console.log("hannafon call to offline", JSON.stringify({ from, to }));
      }
      await this.notifyPush(from, to, data.fromName || "");
      return;
    }

    if (data.type === "answer") {
      const to = Number(data.to);
      if (!to) return;
      this.clearPending(to, from);
      // V1.08: they talked. The answerer's missed entry for the caller goes
      // (accepted call), and so does the caller's entry for the answerer
      // (successful callback).
      this.clearMissed(from, to);
      this.clearMissed(to, from);
      if (data.toDevice) this.forwardToDevice(to, data.toDevice, payload);
      else this.forwardToPerson(to, payload);
      // First acceptor wins: tell the person's other devices to stop ringing.
      this.forwardToPerson(from, { type: "taken", from, callId: data.callId || null }, { exceptWs: ws });
      return;
    }

    if (data.type === "ice") {
      const to = Number(data.to);
      if (!to) return;
      if (data.candidate) this.addPendingIce(from, to, data.candidate);
      if (data.toDevice) this.forwardToDevice(to, data.toDevice, payload);
      else this.forwardToPerson(to, payload);
      return;
    }

    if (data.type === "hangup") {
      const to = Number(data.to);
      if (!to) return;
      // V1.08: caller gave up while it was still ringing -> missed.
      this.endPending(from, to);
      this.forwardToPerson(to, payload);
      return;
    }

    if (data.type === "reject") {
      // Local decline stays on this device — other devices keep ringing — but
      // this device must not get the offer replayed again.
      const caller = Number(data.to);
      if (caller && fromDevice) {
        this.declinePending(caller, from, fromDevice);
        // V1.09: once every connected device of this person declined, tell the
        // caller (a group call drops that tile; 1:1 ignores it and keeps
        // waiting as before). Nothing is cleared here: the caller's hangup
        // ends the ring, and a declined ring never counts as missed.
        if (this.allDeclined(caller, from)) {
          this.forwardToPerson(caller, { type: "declined", from, callId: data.callId || null });
        }
      }
      return;
    }

    // V1.09 group calls (mesh): pure relays between participants. No pending
    // rows, no push, no missed calls — those stay with the host's "call".
    if (HannafonRoom.GROUP_RELAY.has(data.type)) {
      const to = Number(data.to);
      if (!to || to === from) return;
      if (data.toDevice) this.forwardToDevice(to, data.toDevice, payload);
      else this.forwardToPerson(to, payload);
      return;
    }
  }

  static GROUP_RELAY = new Set(["peer-join", "peer-offer", "peer-answer", "peer-ice", "peer-leave", "group-state"]);

  // Every currently connected device of `toNr` declined the ring from `fromNr`.
  allDeclined(fromNr, toNr) {
    const row = this.getPending(fromNr, toNr);
    if (!row) return false;
    let declined = [];
    try { declined = JSON.parse(row.declined) || []; } catch { declined = []; }
    if (!declined.length) return false;
    const set = this.byPerson.get(toNr);
    if (!set) return true;
    for (const sock of set) {
      const id = this.att(sock).deviceId || "";
      if (id && !declined.includes(id)) return false;
    }
    return true;
  }

  async webSocketClose(ws) {
    this.dropPendingFromSocket(ws);
    this.remove(ws);
  }

  async webSocketError(ws) {
    this.dropPendingFromSocket(ws);
    this.remove(ws);
  }

  // ---- V1.06 pending (still ringing) calls -------------------------------

  static PENDING_TTL_MS = 300000; // caller must also still be connected

  getPending(fromNr, toNr) {
    this.sweepExpired();
    for (const row of this.ctx.storage.sql.exec(
      `SELECT * FROM pending_calls WHERE from_nr = ? AND to_nr = ?`,
      fromNr,
      toNr
    )) return row;
    return null;
  }

  savePending(fromNr, toNr, fromDevice, callId, payload) {
    const { candidate, ...clean } = payload;
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO pending_calls (from_nr, to_nr, from_device, call_id, payload, ice, declined, created)
       VALUES (?, ?, ?, ?, ?, '[]', '[]', ?)`,
      fromNr,
      toNr,
      fromDevice || "",
      callId || "",
      JSON.stringify(clean),
      Date.now()
    );
    // V1.08: wake up when the ring expires, so an unanswered call becomes
    // "missed" even if nobody touches the room again.
    Promise.resolve(this.ctx.storage.setAlarm(Date.now() + HannafonRoom.PENDING_TTL_MS + 2000)).catch(() => {});
  }

  clearPending(fromNr, toNr) {
    this.ctx.storage.sql.exec(`DELETE FROM pending_calls WHERE from_nr = ? AND to_nr = ?`, fromNr, toNr);
  }

  addPendingIce(fromNr, toNr, candidate) {
    const row = this.getPending(fromNr, toNr);
    if (!row) return;
    let ice = [];
    try { ice = JSON.parse(row.ice) || []; } catch { ice = []; }
    if (ice.length >= 40) return;
    ice.push(candidate);
    this.ctx.storage.sql.exec(
      `UPDATE pending_calls SET ice = ? WHERE from_nr = ? AND to_nr = ?`,
      JSON.stringify(ice),
      fromNr,
      toNr
    );
  }

  declinePending(fromNr, toNr, deviceId) {
    const row = this.getPending(fromNr, toNr);
    if (!row) return;
    let declined = [];
    try { declined = JSON.parse(row.declined) || []; } catch { declined = []; }
    if (!declined.includes(deviceId)) declined.push(deviceId);
    this.ctx.storage.sql.exec(
      `UPDATE pending_calls SET declined = ? WHERE from_nr = ? AND to_nr = ?`,
      JSON.stringify(declined),
      fromNr,
      toNr
    );
  }

  // The caller's device went away: its offer can no longer be answered.
  dropPendingFromSocket(ws) {
    const att = this.att(ws);
    const nr = Number(att.personNr) || 0;
    const dev = att.deviceId || "";
    if (!nr || !dev) return;
    const others = [...(this.byPerson.get(nr) || [])].some((s) => s !== ws && (this.att(s).deviceId || "") === dev);
    if (others) return;
    const ended = [];
    for (const row of this.ctx.storage.sql.exec(
      `SELECT from_nr, to_nr FROM pending_calls WHERE from_nr = ? AND from_device = ?`, nr, dev
    )) ended.push([row.from_nr, row.to_nr]);
    for (const [f, t] of ended) this.endPending(f, t);
  }

  // ---- V1.08 missed calls ------------------------------------------------

  static MISSED_KEEP_MS = 14 * 24 * 3600 * 1000;

  async alarm() {
    this.syncAuthGeneration();
    this.sweepExpired();
  }

  // Expired ringing offers are missed calls (unless the callee declined).
  sweepExpired() {
    const cutoff = Date.now() - HannafonRoom.PENDING_TTL_MS;
    const ended = [];
    for (const row of this.ctx.storage.sql.exec(
      `SELECT from_nr, to_nr FROM pending_calls WHERE created < ?`, cutoff
    )) ended.push([row.from_nr, row.to_nr]);
    for (const [f, t] of ended) this.endPending(f, t);
  }

  // A ringing offer ends without an answer: record a missed call for the
  // callee, unless one of her devices declined it (then she noticed).
  endPending(fromNr, toNr) {
    let row = null;
    for (const r of this.ctx.storage.sql.exec(
      `SELECT declined, created FROM pending_calls WHERE from_nr = ? AND to_nr = ?`, fromNr, toNr
    )) row = r;
    if (!row) return false;
    this.clearPending(fromNr, toNr);
    let declined = [];
    try { declined = JSON.parse(row.declined) || []; } catch { declined = []; }
    if (declined.length) return false;
    this.recordMissed(fromNr, toNr, Number(row.created) || Date.now());
    return true;
  }

  recordMissed(fromNr, toNr, ts = Date.now()) {
    if (!fromNr || !toNr || fromNr === toNr) return;
    this.ctx.storage.sql.exec(
      `INSERT INTO missed_calls (to_nr, from_nr, count, first_ts, last_ts, seen) VALUES (?, ?, 1, ?, ?, 0)
       ON CONFLICT(to_nr, from_nr) DO UPDATE SET count = count + 1, last_ts = excluded.last_ts, seen = 0`,
      toNr, fromNr, ts, ts
    );
    this.sendMissed(toNr);
  }

  clearMissed(toNr, fromNr) {
    let had = false;
    for (const _ of this.ctx.storage.sql.exec(
      `SELECT 1 FROM missed_calls WHERE to_nr = ? AND from_nr = ?`, toNr, fromNr
    )) had = true;
    if (!had) return;
    this.ctx.storage.sql.exec(`DELETE FROM missed_calls WHERE to_nr = ? AND from_nr = ?`, toNr, fromNr);
    this.sendMissed(toNr);
  }

  missedFor(toNr) {
    this.ctx.storage.sql.exec(`DELETE FROM missed_calls WHERE last_ts < ?`, Date.now() - HannafonRoom.MISSED_KEEP_MS);
    const items = [];
    for (const r of this.ctx.storage.sql.exec(
      `SELECT from_nr, count, last_ts, seen FROM missed_calls WHERE to_nr = ? ORDER BY last_ts DESC`, toNr
    )) items.push({ from: r.from_nr, count: r.count, last: r.last_ts, seen: !!r.seen });
    return items;
  }

  // To one socket (on hello/sync) or to all of the person's devices.
  sendMissed(toNr, ws = null) {
    if (!toNr) return;
    const msg = { type: "missed", items: this.missedFor(toNr), now: Date.now() };
    if (ws) {
      try { ws.send(JSON.stringify(msg)); } catch { /* ignore */ }
    } else {
      this.forwardToPerson(toNr, msg);
    }
  }

  replayPending(ws, personNr, deviceId, { onlyFrom = 0, force = false } = {}) {
    if (!personNr) return 0;
    this.sweepExpired();
    let n = 0;
    for (const row of this.ctx.storage.sql.exec(`SELECT * FROM pending_calls WHERE to_nr = ?`, personNr)) {
      if (onlyFrom && row.from_nr !== onlyFrom) continue;
      let declined = [];
      try { declined = JSON.parse(row.declined) || []; } catch { declined = []; }
      if (!force && deviceId && declined.includes(deviceId)) continue;
      let msg;
      let ice = [];
      try {
        msg = JSON.parse(row.payload);
        ice = JSON.parse(row.ice) || [];
      } catch {
        continue;
      }
      try {
        ws.send(JSON.stringify({ ...msg, type: "call", replay: true, ice, age: Date.now() - row.created }));
        n++;
        // V1.12: the caller may have been told "not connected": it rings now.
        this.forwardToPerson(row.from_nr, { type: "callee-ringing", from: personNr, callId: msg.callId || null });
      } catch {
        /* ignore */
      }
    }
    return n;
  }

  // V1.12: sockets of a person that are plausibly alive. A socket whose client
  // pings (V1.12+) but has not pinged for STALE_MS is a dead/half-open socket.
  // Sockets that never pinged (older app versions) still count as alive.
  static STALE_MS = 75000;
  liveCount(personNr) {
    const set = this.byPerson.get(personNr);
    if (!set) return 0;
    const now = Date.now();
    let n = 0;
    for (const sock of set) {
      let ts = null;
      try {
        ts = this.ctx.getWebSocketAutoResponseTimestamp(sock);
      } catch {
        ts = null;
      }
      if (ts && now - ts.getTime() > HannafonRoom.STALE_MS) continue;
      n++;
    }
    return n;
  }

  forwardToPerson(to, msg, { exceptWs, exceptDevice } = {}) {
    const set = this.byPerson.get(to);
    if (!set || set.size === 0) return false;
    const s = JSON.stringify(msg);
    let sent = false;
    for (const sock of set) {
      if (exceptWs && sock === exceptWs) continue;
      const id = this.att(sock).deviceId || "";
      if (exceptDevice && id && id === exceptDevice) continue;
      try {
        sock.send(s);
        sent = true;
      } catch {
        /* ignore */
      }
    }
    return sent;
  }

  forwardToDevice(personNr, deviceId, msg) {
    const set = this.byPerson.get(personNr);
    if (!set || !deviceId) return false;
    const s = JSON.stringify(msg);
    let sent = false;
    for (const sock of set) {
      if ((this.att(sock).deviceId || "") !== deviceId) continue;
      try {
        sock.send(s);
        sent = true;
      } catch {
        /* ignore */
      }
    }
    return sent;
  }

  async notifyPush(from, to, fromName) {
    const seen = new Set();
    const queue = [];
    for (const row of this.ctx.storage.sql.exec(
      `SELECT endpoint, subscription FROM devices WHERE person_nr = ? AND subscription IS NOT NULL`,
      to
    )) {
      if (row.endpoint && !seen.has(row.endpoint)) {
        seen.add(row.endpoint);
        queue.push(row);
      }
    }
    for (const row of this.ctx.storage.sql.exec(
      `SELECT endpoint, subscription FROM pushes WHERE person_nr = ?`,
      to
    )) {
      if (row.endpoint && !seen.has(row.endpoint)) {
        seen.add(row.endpoint);
        queue.push(row);
      }
    }

    const body = fromName ? `${fromName} ruft an` : "Eingehender Anruf";
    const payload = {
      title: "Hannafon",
      body,
      data: { url: `/hannafon/?incoming=${from}`, from, fromName },
    };
    const stale = [];
    const results = [];
    for (const row of queue) {
      try {
        const sub = JSON.parse(row.subscription);
        const res = await sendWebPush(this.env, sub, payload);
        results.push({ host: res.host, status: res.status, ok: res.ok });
        if (res.status === 404 || res.status === 410) stale.push(row.endpoint);
      } catch (err) {
        results.push({ ok: false, error: "send_failed" });
        console.log("hannafon push exception", String(err && err.message ? err.message : err).slice(0, 180));
      }
    }
    console.log("hannafon push batch", JSON.stringify({ to, from, count: queue.length, results }));
    for (const endpoint of stale) {
      this.ctx.storage.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, endpoint);
      // An expired push subscription must not lock Hanna's device out.
      this.ctx.storage.sql.exec(
        `UPDATE devices SET endpoint = NULL WHERE endpoint = ? AND person_nr = ?
         AND device_id IN (SELECT device_id FROM host_auth)`, endpoint, HOST_NR
      );
      this.ctx.storage.sql.exec(`DELETE FROM devices WHERE endpoint = ?`, endpoint);
    }
    return { ok: true, count: queue.length, results };
  }

  pushStatus() {
    const devices = [];
    for (const row of this.ctx.storage.sql.exec(
      `SELECT device_id, person_nr, endpoint, subscription, created FROM devices`
    )) {
      let host = "";
      let hasKeys = false;
      try {
        if (row.endpoint) host = new URL(row.endpoint).host;
        const sub = row.subscription ? JSON.parse(row.subscription) : null;
        hasKeys = !!(sub && sub.keys && sub.keys.p256dh && sub.keys.auth);
      } catch {
        /* ignore */
      }
      devices.push({
        personNr: row.person_nr,
        hasDeviceId: !!row.device_id,
        endpointHost: host,
        hasKeys,
        created: row.created,
      });
    }
    return { ok: true, count: devices.length, devices };
  }

  async sendTestPush(body = {}) {
    const deviceId = body.deviceId ? String(body.deviceId) : "";
    const personNr = Number(body.personNr || 0);
    const rows = [];
    if (deviceId) {
      for (const row of this.ctx.storage.sql.exec(
        `SELECT endpoint, subscription, person_nr FROM devices WHERE device_id = ?`,
        deviceId
      )) rows.push(row);
    } else if (personNr) {
      for (const row of this.ctx.storage.sql.exec(
        `SELECT endpoint, subscription, person_nr FROM devices WHERE person_nr = ? AND subscription IS NOT NULL`,
        personNr
      )) rows.push(row);
    }
    if (!rows.length) return { ok: false, error: "no_subscription", sent: 0 };
    const payload = {
      title: "Hannafon",
      body: "Test-Mitteilung · so siehst du, wenn Hanna anruft",
      data: { url: "/hannafon/", test: true },
    };
    const results = [];
    const stale = [];
    for (const row of rows) {
      try {
        const sub = JSON.parse(row.subscription);
        const res = await sendWebPush(this.env, sub, payload);
        results.push({ host: res.host, status: res.status, ok: res.ok });
        if (res.status === 404 || res.status === 410) stale.push(row.endpoint);
      } catch (err) {
        results.push({ ok: false, error: "send_failed" });
        console.log("hannafon push exception", String(err && err.message ? err.message : err).slice(0, 180));
      }
    }
    for (const endpoint of stale) {
      this.ctx.storage.sql.exec(`DELETE FROM pushes WHERE endpoint = ?`, endpoint);
      // An expired push subscription must not lock Hanna's device out.
      this.ctx.storage.sql.exec(
        `UPDATE devices SET endpoint = NULL WHERE endpoint = ? AND person_nr = ?
         AND device_id IN (SELECT device_id FROM host_auth)`, endpoint, HOST_NR
      );
      this.ctx.storage.sql.exec(`DELETE FROM devices WHERE endpoint = ?`, endpoint);
    }
    const ok = results.some((r) => r.ok);
    console.log("hannafon push test", JSON.stringify({ sent: results.length, results }));
    return { ok, sent: results.length, results };
  }

  // ---- V2.0 self photos ---------------------------------------------------
  static PHOTO_MAX_BYTES = 300 * 1024;
  static HOST_NR = 10;

  photoList() {
    const out = [];
    for (const row of this.ctx.storage.sql.exec(`SELECT person_nr, version, mime, size, updated FROM person_photos ORDER BY person_nr`)) {
      out.push({ nr: Number(row.person_nr), version: Number(row.version), mime: String(row.mime), size: Number(row.size), updated: Number(row.updated) });
    }
    return out;
  }

  servePhoto(nr) {
    if (!nr) return new Response("not found", { status: 404 });
    for (const row of this.ctx.storage.sql.exec(`SELECT mime, data FROM person_photos WHERE person_nr = ?`, nr)) {
      const data = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data).buffer;
      return new Response(data, { status: 200, headers: { "Content-Type": String(row.mime), "X-Photo-Served": "1" } });
    }
    return new Response("not found", { status: 404 });
  }

  devicePerson(deviceId) {
    if (!deviceId) return 0;
    for (const row of this.ctx.storage.sql.exec(`SELECT person_nr FROM devices WHERE device_id = ?`, deviceId)) {
      return Number(row.person_nr) || 0;
    }
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.att(ws);
      if (att.deviceId && att.deviceId === deviceId) return Number(att.personNr) || 0;
    }
    return 0;
  }

  async storePhoto(request, url) {
    const nr = Number(url.searchParams.get("nr") || 0);
    const deviceId = String(url.searchParams.get("device") || "");
    if (!nr || !deviceId) return Response.json({ ok: false, error: "Angaben fehlen" }, { status: 400 });
    if (nr === HannafonRoom.HOST_NR) return Response.json({ ok: false, error: "Für Hanna nicht vorgesehen" }, { status: 403 });
    // Only a device that is registered for exactly this person may set this photo.
    const owner = this.devicePerson(deviceId);
    if (!owner) return Response.json({ ok: false, error: "Gerät nicht eingerichtet" }, { status: 403 });
    if (owner !== nr) return Response.json({ ok: false, error: "Nur das eigene Foto" }, { status: 403 });

    const mime = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (mime !== "image/webp" && mime !== "image/jpeg") {
      return Response.json({ ok: false, error: "Nur WebP oder JPEG" }, { status: 415 });
    }
    const declared = Number(request.headers.get("Content-Length") || 0);
    if (declared > HannafonRoom.PHOTO_MAX_BYTES) return Response.json({ ok: false, error: "Foto zu groß" }, { status: 413 });
    const buf = await request.arrayBuffer();
    if (!buf.byteLength) return Response.json({ ok: false, error: "Leeres Foto" }, { status: 400 });
    if (buf.byteLength > HannafonRoom.PHOTO_MAX_BYTES) return Response.json({ ok: false, error: "Foto zu groß" }, { status: 413 });
    const b = new Uint8Array(buf);
    const isJpeg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    const isWebp = b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
    if ((mime === "image/jpeg" && !isJpeg) || (mime === "image/webp" && !isWebp)) {
      return Response.json({ ok: false, error: "Ungültiges Bild" }, { status: 415 });
    }

    let version = 1;
    for (const row of this.ctx.storage.sql.exec(`SELECT version FROM person_photos WHERE person_nr = ?`, nr)) {
      version = (Number(row.version) || 0) + 1;
    }
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO person_photos (person_nr, version, mime, size, data, updated) VALUES (?, ?, ?, ?, ?, ?)`,
      nr, version, mime, b.byteLength, b, Date.now()
    );
    const ext = mime === "image/webp" ? "webp" : "jpg";
    const photoUrl = `person/${nr}.${ext}`;
    // Immediately live (no moderation): tell every connected device.
    const msg = JSON.stringify({ type: "photo", nr, photoVersion: String(version), photoUrl });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); } catch { /* ignore */ }
    }
    return Response.json({ ok: true, nr, photoVersion: String(version), photoUrl, size: b.byteLength });
  }
}

// V2.0.2: keep only known, short diagnostic fields. Strings are clipped; no
// free-form objects, so SDP, candidates, addresses or codes cannot be stored.
function sanitizeDiag(body) {
  if (!body || typeof body !== "object") return null;
  const str = (v, n = 80) => (v == null ? undefined : String(v).slice(0, n));
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
  const rtp = (o) => {
    if (!o || typeof o !== "object") return undefined;
    const out = {};
    for (const k of ["audio", "video"]) {
      const r = o[k];
      if (r && typeof r === "object") out[k] = { p: num(r.p), b: num(r.b), f: num(r.f), c: str(r.c, 20) };
    }
    return out;
  };
  const peers = Array.isArray(body.peers) ? body.peers.slice(0, 3).map((p) => ({
    conn: str(p?.conn, 20),
    ice: str(p?.ice, 20),
    sig: str(p?.sig, 20),
    tx: Array.isArray(p?.tx) ? p.tx.slice(0, 6).map((x) => str(x, 60)) : [],
    send: rtp(p?.send),
    recv: rtp(p?.recv),
    local: Array.isArray(p?.local) ? p.local.slice(0, 5).map((x) => str(x, 16)) : undefined,
  })) : [];
  const remote = body.remote && typeof body.remote === "object" ? {
    paused: !!body.remote.paused,
    muted: !!body.remote.muted,
    rs: num(body.remote.rs),
    w: num(body.remote.w),
    tracks: str(body.remote.tracks, 80),
  } : null;
  return {
    event: str(body.event, 20),
    version: str(body.version, 12),
    person: num(body.person),
    role: str(body.role, 8),
    device: str(body.device, 12),
    standalone: !!body.standalone,
    outgoing: !!body.outgoing,
    group: !!body.group,
    call: str(body.call, 8),
    t: num(body.t),
    local: str(body.local, 80),
    peers,
    remote,
    notes: Array.isArray(body.notes) ? body.notes.slice(0, 12).map((x) => str(x, 60)) : [],
    errors: Array.isArray(body.errors) ? body.errors.slice(0, 6).map((x) => str(x, 120)) : [],
  };
}
