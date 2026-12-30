// Same constraints for the early permission "prime" and for real calls, so
// one iOS grant covers both camera and microphone.
const MEDIA_CONSTRAINTS = {
  audio: true,
  // V1.08: 4:3, the native shape of iPhone/iPad front cameras. The old 16:9
  // request (1280x720) made iOS crop the sensor top/bottom (tighter, "zoomed"
  // picture). iOS rotates the frame itself (960x1280 when held upright).
  // resizeMode "none": no crop-and-scale by the browser where supported.
  video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 960 }, resizeMode: { ideal: "none" } },
};

// iOS/iPadOS shows its own system dialog for camera/microphone. A web app can
// neither suppress nor pre-approve it. What we can do: trigger it once, early,
// on a real tap (setup "Das bin ich" or the first tap after launch), stop the
// tracks right away (no camera indicator between calls), and skip it when the
// Permissions API already says "granted" or "denied".
let permState = "unknown"; // "granted" | "denied" | "prompt" | "unknown"
let permWatched = false;
let primeInFlight = null;
let primedThisSession = false;
const primeLog = [];

function combineStates(cam, mic) {
  if (cam === "granted" && mic === "granted") return "granted";
  if (cam === "denied" || mic === "denied") return "denied";
  if (cam === "prompt" || mic === "prompt") return "prompt";
  return "unknown";
}

export async function refreshMediaPermissionState() {
  try {
    if (!navigator.permissions?.query) return permState;
    const [cam, mic] = await Promise.all([
      navigator.permissions.query({ name: "camera" }),
      navigator.permissions.query({ name: "microphone" }),
    ]);
    permState = combineStates(cam.state, mic.state);
    if (!permWatched) {
      permWatched = true;
      const update = () => { permState = combineStates(cam.state, mic.state); };
      try {
        cam.addEventListener?.("change", update);
        mic.addEventListener?.("change", update);
      } catch {
        /* older WebKit */
      }
    }
  } catch {
    // Some WebKit versions reject unknown permission names; keep "unknown".
  }
  return permState;
}

export function mediaPermissionState() {
  return permState;
}

export function mediaPrimeLog() {
  return primeLog.slice();
}

// Call synchronously from a tap handler (no await before it), so the request
// is clearly tied to the user's gesture on iOS.
export function primeMediaPermission(reason = "tap") {
  if (primeInFlight) return primeInFlight;
  if (primedThisSession) return Promise.resolve(permState);
  if (permState === "granted" || permState === "denied") {
    primeLog.push({ reason, skipped: permState });
    return Promise.resolve(permState);
  }
  if (!navigator.mediaDevices?.getUserMedia) return Promise.resolve("unsupported");
  primedThisSession = true;
  primeLog.push({ reason, requested: true });
  primeInFlight = navigator.mediaDevices
    .getUserMedia(MEDIA_CONSTRAINTS)
    .then((stream) => {
      stopStream(stream);
      permState = "granted";
      return "granted";
    })
    .catch((err) => {
      if (err && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
        permState = "denied";
        return "denied";
      }
      return "error";
    })
    .finally(() => {
      primeInFlight = null;
      refreshMediaPermissionState();
    });
  return primeInFlight;
}

export async function getLocalStream() {
  // Never stack a second system prompt on top of a running prime.
  if (primeInFlight) await primeInFlight.catch(() => {});
  const stream = await navigator.mediaDevices.getUserMedia(MEDIA_CONSTRAINTS);
  permState = "granted";
  return stream;
}

// V2.0: prefer H.264, then VP8 (reliable hardware decoding on older iPads).
export function preferVideoCodecs(pc) {
  try {
    if (typeof RTCRtpSender === "undefined" || typeof RTCRtpSender.getCapabilities !== "function") return;
    const caps = RTCRtpSender.getCapabilities("video");
    if (!caps?.codecs?.length) return;
    const rank = (c) => {
      const m = String(c.mimeType || "").toLowerCase();
      if (m === "video/h264") return 0;
      if (m === "video/vp8") return 1;
      if (m === "video/rtx") return 2;
      return 3;
    };
    const sorted = caps.codecs
      .map((c, i) => ({ c, i }))
      .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
      .map((x) => x.c);
    for (const t of pc.getTransceivers()) {
      // V2.0.2: only the video transceiver. Before negotiation the receiver
      // track of the audio transceiver may not tell its kind yet.
      const kind = t.sender?.track?.kind || t.receiver?.track?.kind;
      if (kind !== "video") continue;
      if (typeof t.setCodecPreferences === "function") {
        try { t.setCodecPreferences(sorted); } catch { /* ignore */ }
      }
    }
  } catch {
    /* ignore */
  }
}

export function createPeer(iceServers, localStream, { onIce, onTrack, onState }) {
  const pc = new RTCPeerConnection({ iceServers });
  if (localStream) {
    for (const t of localStream.getTracks()) pc.addTrack(t, localStream);
  }
  const pending = [];
  pc.onicecandidate = (e) => {
    if (e.candidate && onIce) onIce(e.candidate);
  };
  // V2.0 iPad playback: collect ALL remote tracks of this peer into ONE
  // MediaStream (some WebKit versions deliver audio and video separately or
  // without an associated stream).
  const remote = new MediaStream();
  pc._remoteStream = remote;
  pc.ontrack = (e) => {
    const incoming = e.streams && e.streams[0] ? e.streams[0].getTracks() : [];
    for (const t of [e.track, ...incoming]) {
      if (t && !remote.getTracks().includes(t)) remote.addTrack(t);
    }
    if (onTrack) onTrack(remote, e.track);
  };
  let iceFallback = null;
  const report = (s) => { if (onState) onState(s); };
  pc.onconnectionstatechange = () => report(pc.connectionState);
  // V2.0: some iPadOS versions report ICE "connected"/"completed" but leave
  // connectionState behind; after 1.5 s treat that as connected.
  pc.oniceconnectionstatechange = () => {
    const ice = pc.iceConnectionState;
    clearTimeout(iceFallback);
    if ((ice === "connected" || ice === "completed") && pc.connectionState !== "connected") {
      iceFallback = setTimeout(() => {
        const still = pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed";
        if (still && pc.connectionState !== "connected" && pc.connectionState !== "closed") report("connected");
      }, 1500);
    }
  };
  preferVideoCodecs(pc);
  pc._pendingIce = pending;
  return pc;
}

export async function addIce(pc, candidate) {
  if (!candidate) return;
  if (!pc.remoteDescription) {
    pc._pendingIce = pc._pendingIce || [];
    pc._pendingIce.push(candidate);
    return;
  }
  try {
    await pc.addIceCandidate(candidate);
  } catch {
    /* ignore stale candidates */
  }
}

export async function flushIce(pc) {
  const pending = pc._pendingIce || [];
  pc._pendingIce = [];
  for (const c of pending) {
    try {
      await pc.addIceCandidate(c);
    } catch {
      /* ignore */
    }
  }
}

export function stopStream(stream) {
  if (!stream) return;
  for (const t of stream.getTracks()) t.stop();
}

export function closePeer(pc) {
  if (!pc) return;
  try {
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.close();
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// V1.09: moderate send caps ("ein bisschen runter", Hanna's iPad SIM has
// 10 GB/month). Capture stays 4:3 1280x960 ideal; the encoder scales down by
// itself when the bitrate is capped. Every device caps what it SENDS, so one
// call direction never exceeds these numbers. No user-facing setting.
//   1:1          video 1000 kbps, 24 fps, audio 48 kbps  -> ~1.0 GB/h on each device
//   2 remotes    video  600 kbps per stream (2 streams out, 2 in)  -> ~1.2 GB/h
//   3 remotes    video  450 kbps per stream (3 streams out, 3 in)  -> ~1.4 GB/h
export const SEND_CAPS = Object.freeze({
  audioBps: 48000,
  maxFramerate: 24,
  videoBps: Object.freeze({ 1: 1000000, 2: 600000, 3: 450000 }),
});

export function videoCapFor(remoteCount) {
  const n = Math.max(1, Math.min(3, Number(remoteCount) || 1));
  return SEND_CAPS.videoBps[n];
}

// Safe to call repeatedly (after setLocalDescription, on "connected", and when
// the number of people in a group call changes). Errors are ignored: some
// WebKit versions only accept parameters after negotiation; the "connected"
// retry covers that.
export async function applySendCaps(pc, remoteCount = 1) {
  if (!pc || typeof pc.getSenders !== "function") return null;
  const videoBps = videoCapFor(remoteCount);
  const applied = [];
  for (const sender of pc.getSenders()) {
    const kind = sender.track?.kind;
    if (!kind || typeof sender.getParameters !== "function") continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      for (const enc of params.encodings) {
        if (kind === "video") {
          enc.maxBitrate = videoBps;
          enc.maxFramerate = SEND_CAPS.maxFramerate;
        } else if (kind === "audio") {
          enc.maxBitrate = SEND_CAPS.audioBps;
        }
      }
      await sender.setParameters(params);
      applied.push(kind);
    } catch {
      /* retried on "connected" */
    }
  }
  pc._sendCap = { remoteCount: Math.max(1, Math.min(3, Number(remoteCount) || 1)), videoBps, applied };
  return pc._sendCap;
}

export function readSendCaps(pc) {
  if (!pc || typeof pc.getSenders !== "function") return [];
  return pc.getSenders().filter((s) => s.track).map((s) => {
    const e = (s.getParameters().encodings || [])[0] || {};
    return { kind: s.track.kind, maxBitrate: e.maxBitrate ?? null, maxFramerate: e.maxFramerate ?? null };
  });
}

// ---------------------------------------------------------------------------
// V2.0.2: make sure this connection really SENDS our microphone and camera.
// Repairs: a missing sender, a sender whose track ended (e.g. camera stopped
// by iOS after several calls or while the app was in the background), a
// transceiver that is not sendrecv, and a disabled track. Never throws.
export function streamIsLive(stream) {
  if (!stream) return false;
  const audio = stream.getAudioTracks().some((t) => t.readyState === "live");
  const video = stream.getVideoTracks().some((t) => t.readyState === "live");
  return audio && video;
}

export async function ensureSending(pc, stream) {
  const result = { repaired: [], errors: [] };
  if (!pc || !stream || pc.connectionState === "closed") return result;
  try {
    const transceivers = pc.getTransceivers();
    for (const track of stream.getTracks()) {
      if (track.readyState !== "live") continue;
      if (!track.enabled) {
        track.enabled = true;
        result.repaired.push(track.kind + ":enabled");
      }
      let tr = transceivers.find((t) => t.sender?.track === track);
      if (!tr) {
        tr = transceivers.find((t) => (t.sender?.track?.kind || t.receiver?.track?.kind) === track.kind);
      }
      if (!tr) {
        try {
          pc.addTrack(track, stream);
          result.repaired.push(track.kind + ":added");
        } catch (e) {
          result.errors.push(track.kind + ":add:" + (e?.name || "error"));
        }
        continue;
      }
      const current = tr.sender?.track;
      if (!current || current !== track || current.readyState === "ended") {
        try {
          await tr.sender.replaceTrack(track);
          result.repaired.push(track.kind + ":replaced");
        } catch (e) {
          try {
            pc.addTrack(track, stream);
            result.repaired.push(track.kind + ":added");
          } catch (e2) {
            result.errors.push(track.kind + ":replace:" + (e?.name || "error"));
          }
        }
      }
      try {
        if (tr.direction === "recvonly" || tr.direction === "inactive") {
          tr.direction = "sendrecv";
          result.repaired.push(track.kind + ":sendrecv");
        }
      } catch (e) {
        result.errors.push(track.kind + ":direction:" + (e?.name || "error"));
      }
    }
  } catch (e) {
    result.errors.push("ensure:" + (e?.name || "error"));
  }
  return result;
}

// Compact, privacy-safe snapshot of one connection (no SDP, no candidates,
// no addresses, no credentials).
export async function summarizePeer(pc) {
  if (!pc) return null;
  const out = {
    conn: pc.connectionState,
    ice: pc.iceConnectionState,
    sig: pc.signalingState,
    tx: pc.getTransceivers().map((t) => {
      const s = t.sender?.track;
      return [
        t.mid ?? "",
        (s?.kind || t.receiver?.track?.kind || "?")[0],
        t.direction,
        t.currentDirection || "",
        s ? s.readyState + (s.enabled ? "" : "/off") + (s.muted ? "/muted" : "") : "none",
      ].join(":");
    }),
    send: {},
    recv: {},
  };
  try {
    const stats = await pc.getStats();
    const codecs = {};
    stats.forEach((r) => { if (r.type === "codec") codecs[r.id] = String(r.mimeType || "").replace(/^(video|audio)\//, ""); });
    stats.forEach((r) => {
      if (r.type === "outbound-rtp") {
        out.send[r.kind] = { p: r.packetsSent || 0, b: r.bytesSent || 0, f: r.framesEncoded ?? undefined, c: codecs[r.codecId] };
      } else if (r.type === "inbound-rtp") {
        out.recv[r.kind] = { p: r.packetsReceived || 0, b: r.bytesReceived || 0, f: r.framesDecoded ?? undefined, c: codecs[r.codecId] };
      } else if (r.type === "candidate-pair" && (r.nominated || r.state === "succeeded") && r.bytesSent + r.bytesReceived > 0) {
        out.pair = out.pair || r.state;
      }
    });
    stats.forEach((r) => {
      if (r.type === "local-candidate" && r.candidateType) out.local = [...new Set([...(out.local || []), r.candidateType])];
    });
  } catch {
    /* ignore */
  }
  return out;
}
