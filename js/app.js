import {
  VERSION,
  STORAGE_CODE,
  STORAGE_IDENTITY,
  STORAGE_DEVICE,
  MEDIA_CACHE,
  normalizeCode,
  credential,
  isHostSession,
  STORAGE_HOST_SECRET,
  STORAGE_CODE_RENEWAL,
  isHostPerson,
  isTappable,
  getDeviceId,
  apiOrigin,
} from "./config.js";
import {
  auth,
  codeHeaders,
  loadConfig,
  mediaUrl,
  clearMediaCache,
  purgeLegacyMedia,
  revokeMedia,
  postSubscribe,
  postUnsubscribe,
  postPushTest,
  urlBase64ToUint8Array,
  onUnauthorized,
  enrollHostDevice,
  recoverHostSession,
  checkAuth,
  reportUnauthorized,
  postDiag,
} from "./api.js";
import {
  decodeImageFile,
  sourceSize,
  encodeCrop,
  uploadPhoto,
  savePendingPhoto,
  loadPendingPhoto,
  clearPendingPhoto,
} from "./photo.js";
import { Signaling } from "./signaling.js";
import {
  getLocalStream,
  reacquireCamera,
  releaseLocalStream,
  videoTrackLive,
  cameraLog,
  gumCallCount,
  onCameraEvent,
  primeMediaPermission,
  refreshMediaPermissionState,
  mediaPermissionState,
  mediaPrimeLog,
  createPeer,
  addIce,
  flushIce,
  closePeer,
  applySendCaps,
  readSendCaps,
  SEND_CAPS,
  streamIsLive,
  ensureSending,
  summarizePeer,
} from "./webrtc.js";
import {
  startRingtone,
  sharedAudioContext,
  stopRingtone,
  unlockAudio,
  isAudioUnlocked,
  audioContextState,
  bindAudioUnlock,
  setCallActive,
  isRingAudible,
  audioDebug,
  setKeepAliveAllowed,
  isKeepAliveAllowed,
  setRingtoneSrc,
} from "./audio.js";

const $ = (id) => document.getElementById(id);

// V1.08: local cache of Hanna's missed calls (face numbers + timestamps only).
const STORAGE_MISSED = "hannafon-missed-v1";
// V1.11: per-device choice of a guest: "1" = keep the quiet background sound
// running (custom ringtone can ring), anything else = off (default).
const STORAGE_KEEPALIVE = "hannafon-ring-keepalive";
const STORAGE_REGISTERED = "hannafon-registered-v1";

const ui = {
  onboardDevice: $("screen-onboard-device"),
  onboardGuide: $("screen-onboard-guide"),
  setupList: $("screen-setup-list"),
  setupPeopleList: $("setup-people-list"),
  setupConfirmSheet: $("setup-confirm-sheet"),
  setupConfirmAvatar: $("setup-confirm-avatar"),
  setupConfirmTitle: $("setup-confirm-title"),
  selfPhoto: $("screen-selfphoto"),
  btnSetupConfirmYes: $("btn-setup-confirm-yes"),
  btnSetupConfirmNo: $("btn-setup-confirm-no"),
  btnChooseIphone: $("btn-choose-iphone"),
  btnChooseAndroid: $("btn-choose-android"),
  btnSkipOnboard: $("btn-skip-onboard"),
  guideTitle: $("guide-title"),
  guideSteps: $("guide-steps"),
  btnPwaInstall: $("btn-pwa-install"),
  btnGuideContinue: $("btn-guide-continue"),
  btnGuideBack: $("btn-guide-back"),
  btnCodeBackGuide: $("btn-code-back-guide"),
  code: $("screen-code"),
  photo: $("screen-photo"),
  standby: $("screen-standby"),
  incoming: $("screen-incoming"),
  call: $("screen-call"),
  stage: $("photo-stage"),
  sharp: $("photo-sharp"),
  wall: $("gallery-wall"),
  wallCanvas: $("gallery-canvas"),
  greeting: $("greeting"),
  greet1: $("greeting-line1"),
  greet2: $("greeting-line2"),
  setupTitle: $("setup-title"),
  zoomCard: $("zoom-card"),
  zoomName: $("zoom-name"),
  btnConfirm: $("btn-confirm"),
  btnCall: $("btn-call"),
  zoomSoon: $("zoom-soon"),
  wordmark: $("wordmark"),
  resetSheet: $("reset-sheet"),
  codeForm: $("code-form"),
  codeInput: $("code-input"),
  codeError: $("code-error"),
  standbyHello: $("standby-hello"),
  standbySub: $("standby-sub"),
  standbyNote: $("standby-note"),
  btnCallHost: $("btn-call-host"),
  btnCallHostLabel: $("btn-call-host-label"),
  hostFaceWrap: $("host-face-wrap"),
  hostFace: $("host-face"),
  installHint: $("install-hint"),
  btnNotify: $("btn-notify"),
  btnPushTest: $("btn-push-test"),
  pushStatus: $("push-status"),
  incomingTitle: $("incoming-title"),
  incomingHostWrap: $("incoming-host-wrap"),
  incomingHostFace: $("incoming-host-face"),
  ringHint: $("ring-hint"),
  btnAccept: $("btn-accept"),
  btnDecline: $("btn-decline"),
  remoteVideo: $("remote-video"),
  localVideo: $("local-video"),
  callStatus: $("call-status"),
  btnHangup: $("btn-hangup"),
  btnReset: $("btn-reset"),
  btnResetCancel: $("btn-reset-cancel"),
  btnDisconnect: $("btn-disconnect"),
  disconnectSheet: $("disconnect-sheet"),
  disconnectCopy: $("disconnect-copy"),
  btnDisconnectConfirm: $("btn-disconnect-confirm"),
  btnDisconnectCancel: $("btn-disconnect-cancel"),
  takenToast: $("taken-toast"),
  btnAddressbook: $("btn-addressbook"),
  btnBackPhoto: $("btn-back-photo"),
  addressbook: $("screen-addressbook"),
  abList: $("ab-list"),
  abRowTpl: $("ab-row-tpl"),
  btnAbClose: $("btn-ab-close"),
  btnMissed: $("btn-missed"),
  missedBadge: $("missed-badge"),
  abEmpty: $("ab-empty"),
  abTitle: document.querySelector("#screen-addressbook .ab-title"),
  // V1.09 group calls
  btnAddMore: $("btn-add-more"),
  selectBar: $("select-bar"),
  btnGroupCall: $("btn-group-call"),
  btnGroupCallLabel: $("btn-group-call-label"),
  selectHint: $("select-hint"),
  incomingSub: $("incoming-sub"),
  callGrid: $("call-grid"),
  // V1.11 guest setting
  btnRingSettings: $("btn-ring-settings"),
  ringSheet: $("ring-sheet"),
  btnKeepToggle: $("btn-keepalive-toggle"),
  ringToggleState: $("ring-toggle-state"),
  ringSheetCopy: $("ring-sheet-copy"),
  btnRingSheetClose: $("btn-ring-sheet-close"),
};

const state = {
  code: "",
  config: null,
  identity: null,
  mode: null, // "setup" | "host" | "standby"
  zoomed: null,
  layout: null,
  maskUrls: new Map(),
  signaling: new Signaling(),
  pc: null,
  localStream: null,
  remoteStream: null,
  pendingOffer: null,
  pendingFrom: null,
  inCallWith: null,
  outgoing: false,
  nav: { s: 1, x: 0, y: 0 },
  view: { tx: 0, ty: 0, s: 1 },
  navUser: false,
  lastViewportKey: "",
  callId: null,
  peerDevice: null,
  pendingFromDevice: null,
  gestureMoved: false,
  // V1.08: missed calls for Hanna ([{ from, count, last }]), worker is the source of truth.
  missed: loadMissedCache(),
  bookMode: "all", // "all" (Adressbuch) | "missed" (Verpasste Anrufe)
  // V1.08: when Hanna calls, the receiver sees the app-icon portrait, not the family photo.
  incomingShowHostIcon: false,
  // V1.09: group select mode ({ nrs: [face numbers] }) and the running group call.
  select: null,
  group: null,
  pendingGroup: null,
  // V2.0: registered devices (grayed-out until configured), per-person photo URLs, onboarding
  registeredNrs: new Set(),
  registeredKnown: false,
  personPhotoUrls: new Map(),
  loadedSharpKey: "",
  loadedPersonPhotoKeys: new Map(),
  configFp: "",
  lastConfigCheck: 0,
  onboardPlatform: null,
  pendingSetupPerson: null,
};

function showScreen(name) {
  const incomingUsesIcon = name === "incoming" && !!state.incomingShowHostIcon;
  const showPhoto = name === "photo" || (name === "incoming" && !incomingUsesIcon);
  for (const key of ["onboardDevice", "onboardGuide", "code", "setupList", "selfPhoto", "photo", "standby", "incoming", "call"]) {
    const el = ui[key];
    const on = key === name || (key === "photo" && showPhoto);
    el.classList.toggle("hidden", !on);
    el.hidden = !on;
  }
  ui.incoming?.classList.toggle("has-host-icon", incomingUsesIcon);
  show(ui.incomingHostWrap, incomingUsesIcon);
  const app = document.getElementById("app");
  app.classList.toggle("is-photo", showPhoto);
  app.classList.toggle("is-in-call", name === "call");
  // V1.06: pause the audio keep-alive while WebRTC owns the audio session.
  setCallActive(name === "call");
  if (!showPhoto) app.classList.remove("is-zoomed");
  if (name !== "photo") closeAddressbook();
  if (name !== "standby") show(ui.ringSheet, false);
  updateCornerButtons();
  if (name === "call" && state.screen !== "call") startCallDiag();
  state.screen = name;
  syncInstallHandoff(name);
  requestEdgeColors();
}

// Bottom-right corner (V1.06): "Adressbuch" on the host overview, "Zum Foto"
// while zoomed on a person (same spot as "Zum Foto" in the list). Never both,
// never on incoming/call.
function updateCornerButtons() {
  const onPhoto = !ui.photo.hidden && ui.incoming.hidden && ui.call.hidden;
  const bookOpen = !ui.addressbook.hidden;
  const zoomed = !!state.zoomed;
  const selecting = !!state.select;
  const canBack = onPhoto && !bookOpen && (zoomed || selecting) && (state.mode === "host" || state.mode === "setup");
  const canBook =
    onPhoto && !bookOpen && !zoomed && !selecting && state.mode === "host" &&
    !!state.identity && isHostPerson(state.identity, state.config);
  show(ui.btnBackPhoto, canBack);
  // V1.10: in group select mode the same corner pill reads "Abbrechen" (no
  // three-heads icon) and restores the photo home; elsewhere "Zum Foto".
  const cancelMode = selecting && !zoomed;
  ui.btnBackPhoto.classList.toggle("is-cancel", cancelMode);
  // V1.11: on Hanna's zoom card "Zum Foto" sits bottom-left, so Anrufen can be
  // exactly centred with "Noch jemanden dazu" right beside it.
  ui.btnBackPhoto.classList.toggle("at-left", zoomed && !cancelMode && state.mode === "host");
  const backLabel = ui.btnBackPhoto.querySelector(".back-label");
  const wantLabel = cancelMode ? "Abbrechen" : "Zur Wand";
  if (backLabel && backLabel.textContent !== wantLabel) backLabel.textContent = wantLabel;
  ui.btnBackPhoto.setAttribute("aria-label", wantLabel);
  show(ui.btnAddressbook, canBook);
  // V1.08: "Verpasste Anrufe" bottom left, only while calls are waiting.
  const missed = missedPeople();
  show(ui.btnMissed, canBook && missed.length > 0);
  ui.missedBadge.textContent = String(missed.length);
  show(ui.missedBadge, missed.length > 0);
  ui.btnMissed.classList.toggle("has-missed", missed.length > 0);
  ui.btnMissed.setAttribute("aria-label", `Verpasste Anrufe: ${missed.length}`);
  document.getElementById("app").classList.toggle("has-back-pill", canBack);
}

// Everyone Hanna can call: callable, tappable, not the host (so never 7, 12, or 10).
function addressbookPeople() {
  const cfg = state.config;
  if (!cfg) return [];
  return (cfg.people || [])
    .filter((p) => p && p.callable && isTappable(p) && !isHostPerson(p, cfg))
    .slice()
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "de"));
}

const AVATAR_TINTS = ["#6a8f6b", "#3d6b7a", "#8a5a4a", "#7a6a3d", "#5a5f8a", "#8a4a6a", "#4a7a6a"];

function paintAvatar(el, person) {
  const letter = el.querySelector(".ab-letter");
  const initial = String(person.name || "?").trim().charAt(0).toUpperCase();
  if (letter) letter.textContent = initial;
  const tint = AVATAR_TINTS[Number(person.nr) % AVATAR_TINTS.length];
  el.style.background = `radial-gradient(circle at 35% 30%, color-mix(in srgb, ${tint} 76%, #fff), ${tint})`;
  el.style.backgroundSize = "";
  el.style.backgroundPosition = "";
  el.style.backgroundRepeat = "";
  el.classList.remove("has-photo");
  const customUrl = state.personPhotoUrls.get(Number(person.nr));
  if (customUrl) {
    el.style.background = tint;
    el.style.backgroundImage = `url("${customUrl}")`;
    el.style.backgroundSize = "cover";
    el.style.backgroundPosition = "center 25%";
    el.style.backgroundRepeat = "no-repeat";
    el.classList.add("has-photo");
    return;
  }
  if (person.hasPhoto === false || !isHostPerson(person, state.config)) return;
  // Round face crop from the already loaded (code-gated) family photo.
  const photo = state.config?.photo;
  const src = ui.sharp?.currentSrc || ui.sharp?.src;
  if (!photo || !src || !ui.sharp.naturalWidth) return;
  const f = origToPhoto(person, photo);
  if (!(f.r > 0)) return;
  const size = el.offsetWidth || el.getBoundingClientRect().width || 52;
  const k = size / (f.r * 2.5); // face fills most of the circle
  el.style.background = tint;
  el.style.backgroundImage = `url("${src}")`;
  el.style.backgroundSize = `${photo.width * k}px ${photo.height * k}px`;
  el.style.backgroundPosition = `${size / 2 - f.x * k}px ${size / 2 - f.y * k}px`;
  el.style.backgroundRepeat = "no-repeat";
  el.classList.add("has-photo");
}

// ---- V1.08 missed calls ---------------------------------------------------
function sanitizeMissed(items) {
  return (Array.isArray(items) ? items : [])
    .map((m) => ({ from: Number(m?.from) || 0, count: Math.max(1, Number(m?.count) || 1), last: Number(m?.last) || 0 }))
    .filter((m) => m.from > 0 && m.last > 0);
}

function loadMissedCache() {
  try {
    return sanitizeMissed(JSON.parse(localStorage.getItem(STORAGE_MISSED) || "[]"));
  } catch {
    return [];
  }
}

function saveMissedCache() {
  try {
    if (state.missed.length) localStorage.setItem(STORAGE_MISSED, JSON.stringify(state.missed));
    else localStorage.removeItem(STORAGE_MISSED);
  } catch {
    /* ignore */
  }
}

// Only for Hanna, only people she can call back (never 7, 12, or herself),
// newest first, one row per person.
function missedPeople() {
  const cfg = state.config;
  if (!cfg || state.mode !== "host" || !state.identity || !isHostPerson(state.identity, cfg)) return [];
  const callable = new Set(addressbookPeople().map((p) => Number(p.nr)));
  return state.missed
    .filter((m) => callable.has(m.from))
    .slice()
    .sort((a, b) => b.last - a.last)
    .map((m) => ({ ...m, person: personByNr(m.from) }))
    .filter((m) => m.person);
}

function onMissed(data) {
  state.missed = sanitizeMissed(data?.items);
  saveMissedCache();
  if (!ui.addressbook.hidden && state.bookMode === "missed") renderAddressbook();
  updateCornerButtons();
}

const BERLIN = "Europe/Berlin";
function berlinDay(ts) {
  return new Date(ts).toLocaleDateString("de-DE", { timeZone: BERLIN });
}
function berlinTime(ts) {
  return new Date(ts).toLocaleTimeString("de-DE", { timeZone: BERLIN, hour: "2-digit", minute: "2-digit" });
}
// "gerade eben", "vor 5 Minuten", "heute 14:30", "gestern 9:05", "Mo., 10.11., 14:30"
function missedWhen(ts, now = Date.now()) {
  const min = Math.floor((now - ts) / 60000);
  if (min < 1) return "gerade eben";
  if (min < 60) return min === 1 ? "vor 1 Minute" : `vor ${min} Minuten`;
  if (berlinDay(ts) === berlinDay(now)) return `heute ${berlinTime(ts)}`;
  if (berlinDay(ts) === berlinDay(now - 86400000)) return `gestern ${berlinTime(ts)}`;
  const day = new Date(ts).toLocaleDateString("de-DE", { timeZone: BERLIN, weekday: "short", day: "numeric", month: "numeric" });
  return `${day}, ${berlinTime(ts)}`;
}

function missedLine(m) {
  const when = missedWhen(m.last);
  return m.count > 1 ? `${m.count} Anrufe · ${when}` : when;
}

let missedTicker = null;

function renderAddressbook() {
  ui.abList.innerHTML = "";
  const missedMode = state.bookMode === "missed";
  ui.abTitle.textContent = missedMode ? "Verpasste Anrufe" : "Adressbuch";
  ui.addressbook.setAttribute("aria-label", missedMode ? "Verpasste Anrufe" : "Adressbuch");
  ui.addressbook.classList.toggle("is-missed", missedMode);
  const rows = missedMode
    ? missedPeople()
    : addressbookPeople()
        .filter((p) => state.mode !== "host" || isPersonRegistered(p.nr))
        .map((p) => ({ person: p }));
  ui.abEmpty.textContent = missedMode ? "Keine verpassten Anrufe" : "Noch hat sich niemand aus deiner Familie eingerichtet.";
  show(ui.abEmpty, rows.length === 0);
  for (const entry of rows) {
    const p = entry.person;
    const row = ui.abRowTpl.content.firstElementChild.cloneNode(true);
    row.dataset.nr = String(p.nr);
    row.querySelector(".ab-name").textContent = p.name;
    const meta = row.querySelector(".ab-meta");
    const reg = missedMode || isPersonRegistered(p.nr);
    if (missedMode) {
      meta.textContent = missedLine(entry);
      row.dataset.count = String(entry.count);
      show(meta, true);
    } else if (!reg) {
      row.classList.add("is-unregistered");
      meta.textContent = "Noch nicht eingerichtet";
      show(meta, true);
    }
    const btn = row.querySelector(".ab-call");
    btn.dataset.nr = String(p.nr);
    btn.setAttribute("aria-label", reg ? `${p.name} anrufen` : `${p.name} noch nicht eingerichtet`);
    if (!reg) {
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
    } else {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        warmRemotePlayback();
        callFromAddressbook(p);
      });
    }
    ui.abList.appendChild(row);
  }
  for (const row of ui.abList.querySelectorAll(".ab-row")) {
    paintAvatar(row.querySelector(".ab-avatar"), personByNr(row.dataset.nr));
  }
}

function openAddressbook(mode = "all") {
  if (state.mode !== "host" || !isHostPerson(state.identity, state.config)) return;
  if (state.zoomed) unzoom();
  state.bookMode = mode === "missed" ? "missed" : "all";
  show(ui.addressbook, true);
  renderAddressbook();
  clearInterval(missedTicker);
  if (state.bookMode === "missed") missedTicker = setInterval(() => {
    if (!ui.addressbook.hidden && state.bookMode === "missed") renderAddressbook();
  }, 30000);
  ui.abList.scrollTop = 0;
  document.getElementById("app").classList.add("is-addressbook");
  updateCornerButtons();
  requestEdgeColors();
}

// V1.08: leaving "Verpasste Anrufe" on purpose (Zum Foto or Anrufen) means
// Hanna has seen them: clear them here and on the worker, so the button goes
// away and does not come back after a reload. An incoming call that pushes the
// list away does not count as leaving.
function closeAddressbook({ ack = false } = {}) {
  if (!ui.addressbook || ui.addressbook.hidden) return;
  if (ack && state.bookMode === "missed") acknowledgeMissed();
  clearInterval(missedTicker);
  state.bookMode = "all";
  show(ui.addressbook, false);
  document.getElementById("app").classList.remove("is-addressbook");
  updateCornerButtons();
  requestEdgeColors();
}

function acknowledgeMissed() {
  state.missed = [];
  saveMissedCache();
  state.signaling.send({ type: "missed-clear", nr: 0 });
}

function callFromAddressbook(person) {
  // Same path as choosing the person on the photo and tapping "Anrufen".
  closeAddressbook({ ack: true });
  startCall(person);
}

function setZoomedClass(on) {
  ui.stage.classList.toggle("is-zoomed", on);
  document.getElementById("app").classList.toggle("is-zoomed", on);
}

function show(el, on) {
  if (!el) return;
  el.classList.toggle("hidden", !on);
  el.hidden = !on;
}

function hostPerson() {
  const cfg = state.config;
  if (!cfg) return null;
  return (cfg.people || []).find((p) => isHostPerson(p, cfg)) || null;
}

function personByNr(nr) {
  return (state.config?.people || []).find((p) => Number(p.nr) === Number(nr)) || null;
}

function photoLayout(viewW, viewH, photoW, photoH) {
  // Portrait (iPhone): contain the whole group so every head is tappable.
  // Landscape (iPad): cover the viewport as in the mockups.
  const contain = viewH > viewW;
  const scale = contain
    ? Math.min(viewW / photoW, viewH / photoH)
    : Math.max(viewW / photoW, viewH / photoH);
  const dw = photoW * scale;
  const dh = photoH * scale;
  const ox = (viewW - dw) / 2;
  const oy = (viewH - dh) / 2;
  return { scale, ox, oy, dw, dh, contain };
}

function origToPhoto(p, photo) {
  if (!p || p.hasPhoto === false || !(Number(p.r) > 0)) return { x: 0, y: 0, r: 0 };
  const sx = photo.width / photo.original[0];
  const sy = photo.height / photo.original[1];
  return { x: p.cx * sx, y: p.cy * sy, r: p.r * sx };
}

// ===========================================================================
// V2.0 Museum Gallery Wall (Salonhängung) + True Smooth Frame Zoom
// ===========================================================================

// Curated per-person frame, passepartout, size/shape, and vertical offset so
// the wall looks like a hand-hung museum gallery (never a uniform grid).
const GALLERY_STYLES = {
  15: { frame: "walnut",     mat: "wide",    size: "hero",    dy: -4 }, // Anja
   9: { frame: "gold",       mat: "classic", size: "tall",    dy:  5 }, // Anna-Sophia
  11: { frame: "cream-gold", mat: "double",  size: "std",     dy: -6 }, // Dagmar
  22: { frame: "espresso",   mat: "wide",    size: "hero",    dy:  4 }, // Daniel
  17: { frame: "ornate",     mat: "classic", size: "oval",    dy: -5 }, // Elena
  24: { frame: "cream-gold", mat: "classic", size: "tall",    dy:  5 }, // Elly (no photo yet)
  10: { frame: "ornate",     mat: "wide",    size: "hero",    dy:  0 }, // Hanna (setup only)
  21: { frame: "oak",        mat: "linen",   size: "compact", dy:  6 }, // Hannah
  18: { frame: "walnut",     mat: "double",  size: "square",  dy: -3 }, // Helene
   2: { frame: "espresso",   mat: "classic", size: "std",     dy:  5 }, // Helmut
  20: { frame: "oak",        mat: "wide",    size: "hero",    dy: -5 }, // Johannes
  16: { frame: "gold",       mat: "linen",   size: "compact", dy:  4 }, // Katy
  14: { frame: "walnut",     mat: "classic", size: "tall",    dy: -6 }, // Lars
  13: { frame: "cream-gold", mat: "wide",    size: "oval",    dy:  5 }, // Luisa
   1: { frame: "ornate",     mat: "double",  size: "hero",    dy: -3 }, // Maria
  23: { frame: "espresso",   mat: "linen",   size: "std",     dy:  6 }, // Melanie
   4: { frame: "gold",       mat: "double",  size: "square",  dy: -4 }, // Regine
   8: { frame: "walnut",     mat: "wide",    size: "tall",    dy:  5 }, // Sebastian
   6: { frame: "oak",        mat: "classic", size: "std",     dy: -5 }, // Stefan
   5: { frame: "cream-gold", mat: "linen",   size: "compact", dy:  4 }, // Tim
   3: { frame: "gold",       mat: "wide",    size: "oval",    dy: -4 }, // Tobias
  19: { frame: "espresso",   mat: "double",  size: "hero",    dy:  3 }, // Vincent
};
const DEFAULT_FRAME = { frame: "walnut", mat: "classic", size: "std", dy: 0 };

function galleryStyleFor(nr) {
  return GALLERY_STYLES[Number(nr)] || DEFAULT_FRAME;
}

// Setup mode shows all 22 tappable people (including Hanna #10); host mode
// shows the 21 callable family members (never #10, #7, or #12).
function wallPeople() {
  const cfg = state.config;
  if (!cfg) return [];
  if (state.mode === "setup") {
    return (cfg.people || [])
      .filter((p) => p && isTappable(p))
      .slice()
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "de"));
  }
  const all = addressbookPeople();
  // V2.0: Hanna only sees people who have already set up the app.
  if (state.mode === "host") return all.filter((p) => isPersonRegistered(p.nr));
  return all;
}

function pinchAllowed() {
  return false;
}

// Warm museum studio portrait placeholder (for people without a photo yet, e.g. Elly).
const PLACEHOLDER_PALETTES = [
  { bg1: "#7B6878", bg2: "#50404E", bust: "#9E6D6B", head: "#F3E3CF", ink: "#4E342A" },
  { bg1: "#687D70", bg2: "#44564B", bust: "#B87A57", head: "#F3E3CF", ink: "#3F2C22" },
  { bg1: "#5E7485", bg2: "#3B4E5C", bust: "#7C647E", head: "#F3E3CF", ink: "#3A2B24" },
  { bg1: "#8C7662", bg2: "#5E4D3E", bust: "#5A7D74", head: "#F3E3CF", ink: "#422E22" },
];

function placeholderPortraitSvg(person) {
  const pal = PLACEHOLDER_PALETTES[Number(person.nr) % PLACEHOLDER_PALETTES.length];
  const initial = String(person.name || "?").trim().charAt(0).toUpperCase().replace(/[<>&"]/g, "");
  const gid = `phg-${Number(person.nr) || 0}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <radialGradient id="${gid}" cx="50%" cy="36%" r="68%">
        <stop offset="0%" stop-color="${pal.bg1}"/>
        <stop offset="100%" stop-color="${pal.bg2}"/>
      </radialGradient>
    </defs>
    <rect width="200" height="240" fill="url(#${gid})"/>
    <circle cx="100" cy="120" r="65" fill="none" stroke="rgba(255,250,242,0.45)" stroke-width="2"/>
    <text x="100" y="143" text-anchor="middle" font-family="Fraunces, Georgia, serif" font-size="76" font-weight="600" fill="#F6EFE3">${initial}</text>
  </svg>`;
}

function paintPortrait(el, person, shape = "std") {
  if (!el || !person) return;
  const ph = el.querySelector(".frame-placeholder");
  if (ph && !ph.dataset.painted) {
    ph.innerHTML = placeholderPortraitSvg(person);
    ph.dataset.painted = "1";
  }
  el.style.backgroundColor = AVATAR_TINTS[Number(person.nr) % AVATAR_TINTS.length];
  const customUrl = state.personPhotoUrls.get(Number(person.nr));
  if (customUrl) {
    el.style.backgroundImage = `url("${customUrl}")`;
    el.style.backgroundSize = "cover";
    el.style.backgroundPosition = "center 25%";
    el.classList.add("has-photo");
    return;
  }
  if (person.hasPhoto === false || !isHostPerson(person, state.config)) {
    el.style.backgroundImage = "";
    el.classList.remove("has-photo");
    return;
  }
  const photo = state.config?.photo;
  const src = ui.sharp?.currentSrc || ui.sharp?.src;
  if (!photo || !src || !ui.sharp.naturalWidth) return;
  const f = origToPhoto(person, photo);
  if (!(f.r > 0)) {
    el.style.backgroundImage = "";
    el.classList.remove("has-photo");
    return;
  }
  // Use unscaled layout dimensions (offsetWidth/Height) so zooming the canvas
  // never distorts background-size or background-position.
  const pw = el.offsetWidth || el.getBoundingClientRect().width || 110;
  const phh = el.offsetHeight || el.getBoundingClientRect().height || (shape === "square" ? 110 : 132);
  // Generous head-and-shoulders framing centered on the face.
  const k = shape === "square"
    ? Math.max(pw / (f.r * 3.3), phh / (f.r * 3.3))
    : shape === "oval"
      ? Math.max(pw / (f.r * 3.2), phh / (f.r * 4.1))
      : Math.max(pw / (f.r * 3.4), phh / (f.r * 4.4));
  const bgW = photo.width * k;
  const bgH = photo.height * k;
  const anchorY = shape === "square" || shape === "oval" ? 0.43 : 0.40;
  const bx = Math.min(0, Math.max(pw - bgW, pw * 0.5 - f.x * k));
  const by = Math.min(0, Math.max(phh - bgH, phh * anchorY - f.y * k));
  el.style.backgroundImage = `url("${src}")`;
  el.style.backgroundSize = `${bgW}px ${bgH}px`;
  el.style.backgroundPosition = `${bx}px ${by}px`;
  el.classList.add("has-photo");
}

function paintAllWallPortraits() {
  if (!ui.wallCanvas) return;
  for (const item of ui.wallCanvas.querySelectorAll(".wall-item")) {
    const p = personByNr(item.dataset.nr);
    const st = galleryStyleFor(item.dataset.nr);
    if (p) paintPortrait(item.querySelector(".frame-art"), p, st.size);
  }
}

// V2.0: Registered contacts (grayed-out & non-tappable until configured).
function loadRegisteredCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_REGISTERED) || "null");
    if (Array.isArray(raw)) {
      state.registeredNrs = new Set(raw.map(Number).filter((n) => n > 0));
      state.registeredKnown = true;
    }
  } catch {
    /* ignore */
  }
}
loadRegisteredCache();

function isPersonRegistered(nr) {
  if (state.mode === "setup" || !state.registeredKnown) return true;
  return state.registeredNrs.has(Number(nr));
}

function setRegisteredNrs(nrs) {
  if (!Array.isArray(nrs)) return;
  const clean = [...new Set(nrs.map(Number).filter((n) => n > 0))].sort((a, b) => a - b);
  state.registeredNrs = new Set(clean);
  state.registeredKnown = true;
  try {
    localStorage.setItem(STORAGE_REGISTERED, JSON.stringify(clean));
  } catch {
    /* ignore */
  }
  syncWallRegistered();
  if (state.mode === "host") queueHostWallUpdate();
  if (ui.addressbook && !ui.addressbook.hidden && state.bookMode === "all") renderAddressbook();
}

function syncWallRegistered() {
  if (!ui.wallCanvas) return;
  for (const item of ui.wallCanvas.querySelectorAll(".wall-item")) {
    const nr = Number(item.dataset.nr);
    // Hanna's wall never shows grayed-out people; a removed frame stays as it is
    // only while she is zoomed in and disappears after zooming out.
    const reg = state.mode === "host" ? true : isPersonRegistered(nr);
    item.classList.toggle("is-unregistered", !reg);
    item.disabled = !reg;
    if (!reg) {
      item.setAttribute("aria-disabled", "true");
      item.tabIndex = -1;
    } else {
      item.removeAttribute("aria-disabled");
      item.removeAttribute("tabindex");
    }
  }
  // If zoomed or selected on someone who just disconnected their last device:
  if (state.zoomed && state.mode !== "setup" && !isPersonRegistered(state.zoomed.nr)) {
    unzoom();
  }
  if (state.select) {
    const kept = state.select.nrs.filter((nr) => isPersonRegistered(nr));
    if (kept.length !== state.select.nrs.length) {
      if (kept.length === 0) clearSelectMode();
      else {
        state.select.nrs = kept;
        renderSelection();
      }
    }
  }
}

function syncWallSelection() {
  if (!ui.wallCanvas) return;
  const chosen = new Set(state.select?.nrs || []);
  for (const item of ui.wallCanvas.querySelectorAll(".wall-item")) {
    const on = chosen.has(Number(item.dataset.nr));
    item.classList.toggle("is-selected", on);
    if (state.select) item.setAttribute("aria-pressed", on ? "true" : "false");
    else item.removeAttribute("aria-pressed");
  }
}

const CHECK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>`;

function buildFrameItem(person) {
  const st = galleryStyleFor(person.nr);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `wall-item frame-${st.frame} mat-${st.mat} sz-${st.size}`;
  btn.dataset.nr = String(person.nr);
  btn.dataset.frame = st.frame;
  btn.dataset.mat = st.mat;
  btn.dataset.size = st.size;
  btn.style.setProperty("--dy", `${st.dy}px`);
  btn.setAttribute("aria-label", person.name);
  btn.innerHTML =
    `<span class="frame-outer">` +
      `<span class="frame-mat">` +
        `<span class="frame-art"><span class="frame-placeholder"></span></span>` +
      `</span>` +
      `<span class="frame-check" aria-hidden="true">${CHECK_SVG}</span>` +
    `</span>` +
    `<span class="frame-plaque"></span>`;
  btn.querySelector(".frame-plaque").textContent = person.name;
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (state.mode !== "setup" && !isPersonRegistered(person.nr)) return;
    if (state.select) toggleSelect(person);
    else onPersonTap(person);
  });
  return btn;
}

let wallRenderKey = "";
let wallRebuilds = 0;
let hostWallPending = false;
let hostWallTimer = 0;

function wallKey(people = wallPeople()) {
  return `${state.mode}:${people.map((p) => p.nr).join(",")}`;
}

function hostWallHeld() {
  return state.mode === "host" && (!!state.zoomed || !!hostWallTimer) && wallRenderKey.startsWith("host:");
}

function queueHostWallUpdate() {
  if (!ui.wallCanvas || !state.config || state.mode !== "host") return;
  if (!wallRenderKey.startsWith("host:")) return; // goHome renders the host wall
  if (wallKey() === wallRenderKey) {
    if (!hostWallTimer) hostWallPending = false;
    return;
  }
  if (hostWallHeld()) {
    hostWallPending = true;
    return;
  }
  hostWallPending = false;
  renderGalleryWall(false, { animate: true });
}

function flushHostWallUpdate() {
  clearTimeout(hostWallTimer);
  hostWallTimer = 0;
  if (state.zoomed || state.mode !== "host") return;
  hostWallPending = false;
  if (state.config && wallRenderKey.startsWith("host:") && wallKey() !== wallRenderKey) {
    renderGalleryWall(false, { animate: true });
  }
}

const WALL_BASE = {
  hero: { w: 142, mini: 126, r: 4.7 / 4 },
  tall: { w: 122, mini: 110, r: 3.9 / 3 },
  std: { w: 132, mini: 118, r: 4.7 / 4 },
  compact: { w: 118, mini: 106, r: 4.6 / 4 },
  square: { w: 134, mini: 120, r: 1 },
  oval: { w: 126, mini: 114, r: 4.9 / 4 },
};

function splitWallRows(n, rows) {
  const out = [];
  // Upper rows get the smaller count: a balanced, slightly pyramid-like hanging.
  for (let i = 0; i < rows; i++) out.push(Math.floor(n / rows) + (i >= rows - (n % rows) ? 1 : 0));
  return out;
}

function wallAvailable() {
  const cs = getComputedStyle(ui.wallCanvas);
  const width = ui.wall?.clientWidth || window.innerWidth;
  const height = ui.wall?.clientHeight || window.innerHeight;
  return {
    w: Math.min(width, window.innerWidth) - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0),
    h: Math.min(height, window.innerHeight) - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0),
  };
}

function wallGaps(rows, n) {
  if (n <= 3) return { col: 56, row: 28 };
  if (rows === 1) return { col: 40, row: 24 };
  if (rows === 2) return { col: window.innerWidth < 1160 ? 26 : 32, row: 24 };
  return { col: window.matchMedia("(max-height: 760px)").matches ? 12 : 15, row: window.matchMedia("(max-height: 760px)").matches ? 8 : 10 };
}

// Estimate the largest uniform scale for a given row split.
function estimateWallScale(people, rowSizes, avail) {
  const mini = window.matchMedia("(min-width: 961px) and (max-height: 760px)").matches;
  const gaps = wallGaps(rowSizes.length, people.length);
  const fixed = mini ? 24 : 38;
  let maxS = 2.6;
  let idx = 0;
  const rows = rowSizes.map((c) => {
    const part = people.slice(idx, idx + c);
    idx += c;
    return part.map((p) => {
      const b = WALL_BASE[galleryStyleFor(p.nr).size] || WALL_BASE.std;
      return { w: mini ? b.mini : b.w, r: b.r };
    });
  });
  for (const row of rows) {
    const sum = row.reduce((a, f) => a + f.w, 0);
    if (sum) maxS = Math.min(maxS, (avail.w - gaps.col * (row.length - 1)) / sum);
  }
  const heightAt = (sc) => {
    let total = gaps.row * (rows.length - 1) + 14;
    for (const row of rows) {
      let mh = 0;
      for (const f of row) mh = Math.max(mh, (f.w * sc - fixed) * f.r + fixed + 30);
      total += mh;
    }
    return total;
  };
  let lo = 0.3;
  let hi = Math.max(lo, maxS);
  if (heightAt(hi) <= avail.h) return hi;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (heightAt(mid) <= avail.h) lo = mid;
    else hi = mid;
  }
  return lo;
}

function hostWallLayout(people) {
  const n = people.length;
  if (!n) return { rows: [], scale: 1 };
  if (n >= 21) return { rows: n >= 22 ? [8, 7, n - 15] : [7, 7, n - 14], scale: 1 };
  // Portrait uses a CSS grid; keep the landscape row plan stable in any case.
  let avail = wallAvailable();
  if (!window.matchMedia("(min-width: 961px)").matches) {
    avail = { w: 1140, h: 650 };
  }
  let best = null;
  const maxRows = Math.min(3, n);
  for (let r = 1; r <= maxRows; r++) {
    if (n >= 11 && r === 1) continue;
    if (n >= 17 && r < 3) continue;
    if (n <= 3 && r > 1) continue;
    const rows = splitWallRows(n, r);
    // Check later when actual viewport is portrait: still produce reasonable rows.
    const sc = estimateWallScale(people, rows, avail);
    // Slight preference for more rows only when sizes are very similar.
    const score = sc * (r === 1 && n >= 5 ? 0.94 : 1);
    if (!best || score > best.score + 0.001) best = { rows, scale: sc, score };
  }
  return { rows: best.rows, scale: Math.min(best.scale, n === 1 ? 2.35 : 2.4) };
}

function applyHostWallSizing(layout) {
  const c = ui.wallCanvas;
  c.classList.toggle("is-host-wall", !!layout);
  if (!layout) {
    c.style.removeProperty("--wall-scale");
    c.style.removeProperty("--wall-col-gap");
    c.style.removeProperty("--wall-row-gap");
    c.dataset.density = "";
    return;
  }
  const n = wallPeople().length;
  c.style.setProperty("--wall-scale", layout.scale.toFixed(3));
  const gaps = wallGaps(layout.rows.length, n);
  c.style.setProperty("--wall-col-gap", `${gaps.col}px`);
  c.style.setProperty("--wall-row-gap", `${gaps.row}px`);
  c.dataset.density = n === 0 ? "empty" : n <= 3 ? "few" : n <= 6 ? "some" : "many";
}

// Correct the estimated size against the real layout (larger nameplates,
// staggered offsets) so Hanna's landscape wall never scrolls or overlaps controls.
function enforceHostWallFit() {
  const c = ui.wallCanvas;
  if (state.mode !== "host" || !c || !ui.wall) return;
  if (!window.matchMedia("(min-width: 961px)").matches) return;
  const items = [...c.querySelectorAll(".wall-item")];
  if (!items.length || items.length >= 21) return;
  const cs = getComputedStyle(c);
  const wallH = ui.wall.clientHeight;
  const wallW = ui.wall.clientWidth;
  if (!wallH || !wallW) return;
  const top = parseFloat(cs.paddingTop) || 0;
  const bottom = wallH - (parseFloat(cs.paddingBottom) || 0);
  const left = parseFloat(cs.paddingLeft) || 0;
  const right = wallW - (parseFloat(cs.paddingRight) || 0);
  const controls = [ui.greeting, ui.btnAddressbook, ui.btnMissed]
    .filter((el) => el && !el.hidden && getComputedStyle(el).display !== "none")
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width && r.height);
  for (let i = 0; i < 12; i++) {
    const cr = c.getBoundingClientRect();
    let fits = true;
    for (const el of items) {
      const r = el.getBoundingClientRect();
      const hit = controls.some((o) => r.left < o.right + 4 && r.right > o.left - 4 && r.top < o.bottom + 4 && r.bottom > o.top - 4);
      if (hit || r.top - cr.top < top - 0.5 || r.bottom - cr.top > bottom + 0.5 ||
          r.left - cr.left < left - 0.5 || r.right - cr.left > right + 0.5) {
        fits = false;
        break;
      }
    }
    if (fits) break;
    const sc = parseFloat(c.style.getPropertyValue("--wall-scale")) || 1;
    c.style.setProperty("--wall-scale", (sc * 0.96).toFixed(3));
  }
}

let hostWallLayoutKey = "";

function clearHostWallAnimations() {
  for (const el of ui.wallCanvas.querySelectorAll(".wall-item")) {
    if (typeof el.getAnimations === "function") {
      for (const a of el.getAnimations()) {
        if (typeof CSSTransition !== "undefined" && a instanceof CSSTransition) continue;
        try { a.cancel(); } catch { /* ignore */ }
      }
    }
    el.classList.remove("wall-appear");
  }
}

function renderGalleryWall(force = false, { animate = false } = {}) {
  if (!ui.wallCanvas || !state.config) return;
  const people = wallPeople();
  const key = wallKey(people);
  const host = state.mode === "host";

  // Never rearrange Hanna's wall while she is zoomed in (or zooming back out).
  if (hostWallHeld()) {
    if (key !== wallRenderKey) hostWallPending = true;
    if (force) paintAllWallPortraits();
    syncWallSelection();
    return;
  }

  const viewport = host && window.matchMedia("(min-width: 961px)").matches
    ? `${ui.wall?.clientWidth || 0}x${ui.wall?.clientHeight || 0}`
    : "";
  if (!force && wallRenderKey === key && ui.wallCanvas.childElementCount) {
    if (host && hostWallLayoutKey !== viewport) rebuildHostLayoutForViewport(people, viewport);
    paintAllWallPortraits();
    syncWallSelection();
    return;
  }

  const reuse = host && wallRenderKey.startsWith("host:") && ui.wallCanvas.childElementCount > 0;
  const oldItems = new Map();
  const before = new Map();
  if (reuse) {
    clearHostWallAnimations();
    for (const el of ui.wallCanvas.querySelectorAll(".wall-item")) {
      oldItems.set(Number(el.dataset.nr), el);
      if (animate) before.set(Number(el.dataset.nr), { x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2, w: el.offsetWidth });
    }
  }

  wallRenderKey = key;
  wallRebuilds += 1;
  hostWallPending = false;
  const layout = host ? hostWallLayout(people) : null;
  hostWallLayoutKey = viewport;
  applyHostWallSizing(layout);

  const frag = document.createDocumentFragment();
  // 21 callable people -> 7 + 7 + 7; 22 tappable in setup -> 8 + 7 + 7.
  const rowSizes = layout ? layout.rows : people.length >= 22 ? [8, 7, people.length - 15] : [7, 7, people.length - 14];
  let idx = 0;
  const added = [];
  for (const count of rowSizes) {
    if (count <= 0) continue;
    const row = document.createElement("div");
    row.className = count >= 8 ? "wall-row row-8" : "wall-row";
    for (let i = 0; i < count && idx < people.length; i++, idx++) {
      const p = people[idx];
      let item = oldItems.get(Number(p.nr));
      if (!item) {
        item = buildFrameItem(p);
        added.push(item);
      }
      row.appendChild(item);
    }
    frag.appendChild(row);
  }
  if (host && people.length === 0) {
    const empty = document.createElement("div");
    empty.id = "wall-empty";
    empty.className = "wall-empty";
    empty.setAttribute("role", "status");
    empty.innerHTML =
      `<span class="wall-empty-frame" aria-hidden="true">` +
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M24 39s-15-9.2-15-19.5A8.5 8.5 0 0 1 24 14a8.5 8.5 0 0 1 15 5.5C39 29.8 24 39 24 39Z"/></svg>` +
      `</span>` +
      `<h2>Bald hängen hier deine Lieben</h2>` +
      `<p>Sobald sich jemand aus deiner Familie auf dem Handy eingerichtet hat, erscheint hier sein Foto.</p>`;
    frag.appendChild(empty);
  }
  ui.wallCanvas.replaceChildren(frag);
  if (host) enforceHostWallFit();
  syncWallSelection();
  syncWallRegistered();
  paintAllWallPortraits();

  if (animate && reuse && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    // FLIP: existing frames glide to their new place; new frames fade in.
    // Transform and opacity only (iPad Pro 2018).
    const moves = [];
    for (const el of ui.wallCanvas.querySelectorAll(".wall-item")) {
      const old = before.get(Number(el.dataset.nr));
      if (!old || typeof el.animate !== "function") continue;
      const dx = old.x - (el.offsetLeft + el.offsetWidth / 2);
      const dy = old.y - (el.offsetTop + el.offsetHeight / 2);
      const sc = el.offsetWidth ? old.w / el.offsetWidth : 1;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(sc - 1) > 0.01) moves.push({ el, dx, dy, sc });
    }
    for (const { el, dx, dy, sc } of moves) {
      const base = getComputedStyle(el).getPropertyValue("--dy").trim() || "0px";
      el.animate(
        [
          { transform: `translate(${dx.toFixed(1)}px, calc(${base} + ${dy.toFixed(1)}px)) scale(${sc.toFixed(3)})` },
          { transform: `translate(0px, ${base}) scale(1)` },
        ],
        { duration: 380, easing: "cubic-bezier(0.22, 0.88, 0.28, 1)" }
      );
    }
    for (const el of added) {
      el.classList.add("wall-appear");
      el.addEventListener("animationend", () => el.classList.remove("wall-appear"), { once: true });
    }
  }
  requestAnimationFrame(() => paintAllWallPortraits());
}

// Orientation/size change: choose rows and frame size again, reusing frames.
function rebuildHostLayoutForViewport(people, viewport) {
  hostWallLayoutKey = viewport;
  const layout = hostWallLayout(people);
  const current = [...ui.wallCanvas.querySelectorAll(".wall-row")].map((r) => r.childElementCount);
  applyHostWallSizing(layout);
  if (current.join(",") === layout.rows.join(",")) {
    enforceHostWallFit();
    return;
  }
  const items = [...ui.wallCanvas.querySelectorAll(".wall-item")];
  const frag = document.createDocumentFragment();
  let idx = 0;
  for (const count of layout.rows) {
    const row = document.createElement("div");
    row.className = count >= 8 ? "wall-row row-8" : "wall-row";
    for (let i = 0; i < count && idx < items.length; i++) row.appendChild(items[idx++]);
    frag.appendChild(row);
  }
  if (items.length) ui.wallCanvas.replaceChildren(frag);
  enforceHostWallFit();
}

// Smoothly zoom the real gallery wall onto the tapped framed portrait so it
// lands large and dead-center above the zoom-card controls (including corner/edge
// frames and scrolled portrait viewports).
function zoomWallTo(person, { instant = false } = {}) {
  if (!ui.wallCanvas || !ui.stage || !person) return;
  if (state.mode === "host" && ui.wallCanvas.childElementCount) {
    // Measure the resting frame, not a frame in the middle of a move animation.
    clearHostWallAnimations();
  }
  const item = ui.wallCanvas.querySelector(`.wall-item[data-nr="${person.nr}"]`);
  const frameEl = item?.querySelector(".frame-outer");
  if (!item || !frameEl) return;

  for (const el of ui.wallCanvas.querySelectorAll(".wall-item.is-focused")) {
    if (el !== item) el.classList.remove("is-focused");
  }
  item.classList.add("is-focused");

  // Capture current live visual transform so even rapid taps mid-unzoom
  // measure cleanly at identity and animate smoothly from the live position.
  const curTransform = getComputedStyle(ui.wallCanvas).transform;
  ui.wallCanvas.style.transition = "none";
  ui.wallCanvas.style.transform = "translate3d(0, 0, 0) scale(1)";
  void ui.wallCanvas.offsetWidth;

  const sr = ui.stage.getBoundingClientRect();
  const cr = ui.wallCanvas.getBoundingClientRect();
  const fr = frameEl.getBoundingClientRect();
  const fw = fr.width || 130;
  const fh = fr.height || 156;
  const fx = (fr.left + fw / 2) - cr.left;
  const fy = (fr.top + fh / 2) - cr.top;

  const isTablet = document.documentElement.classList.contains("is-tablet");
  const topPad = isTablet ? 44 : 24;
  const narrow = sr.width < 600;
  const bottomReserve = narrow
    ? Math.min(285, Math.max(248, sr.height * 0.31))
    : Math.min(210, Math.max(176, sr.height * 0.24));
  const availH = Math.max(180, sr.height - topPad - bottomReserve);
  const targetH = Math.min(availH * 0.86, sr.height * 0.56);
  const targetW = sr.width * (narrow ? 0.76 : 0.62);
  const s = state.mode === "host" && Math.min(targetW / fw, targetH / fh) < 1.25
    ? Math.max(1, Math.min(1.25, targetW / fw, targetH / fh))
    : Math.max(1.25, Math.min(4.2, targetW / fw, targetH / fh));

  const targetCx = sr.width / 2;
  const targetCy = topPad + availH / 2;
  const tx = targetCx - (cr.left - sr.left) - fx * s;
  const ty = targetCy - (cr.top - sr.top) - fy * s;

  if (!instant) {
    if (curTransform && curTransform !== "none") {
      ui.wallCanvas.style.transform = curTransform;
      void ui.wallCanvas.offsetWidth;
    }
    ui.wallCanvas.style.transition = "";
    void ui.wallCanvas.offsetWidth;
  }
  ui.wallCanvas.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${s.toFixed(4)})`;
  if (instant) {
    void ui.wallCanvas.offsetWidth;
    ui.wallCanvas.style.transition = "";
  }
  state.wallZoom = { nr: Number(person.nr), scale: s, tx, ty };
}

function applyStageLayout() {
  if (!state.config || !ui.stage) return;
  const w = ui.stage.clientWidth;
  const h = ui.stage.clientHeight;
  if (!w || !h) return;
  state.layout = { wall: true, w, h, scale: 1, dw: w, dh: h, ox: 0, oy: 0 };
  renderGalleryWall();
  if (state.zoomed) zoomWallTo(state.zoomed, { instant: true });
  updateCornerButtons();
}

function layoutHits() {
  syncWallSelection();
}

function photoCoverage() {
  const w = ui.stage?.clientWidth || 0;
  const h = ui.stage?.clientHeight || 0;
  return { w, h, dw: w, dh: h, left: 0, top: 0, contain: false, coverX: true, coverY: true, covers: true, fits: true };
}

function photoExtendInfo() {
  return { mode: "wall", side: 0, stats: null, tiles: [] };
}

function updateChromeContrast() {
  const app = document.getElementById("app");
  if (app) app.classList.remove("is-letterboxed");
}

async function applyZoom(person) {
  zoomWallTo(person);
  setZoomedClass(true);
  ui.greeting.classList.add("is-hidden");
  ui.setupTitle.classList.add("is-hidden");
  updateCornerButtons();
}

function unzoom() {
  const wasZoomed = !!state.zoomed;
  state.zoomed = null;
  state.wallZoom = null;
  setZoomedClass(false);
  if (ui.wallCanvas) {
    ui.wallCanvas.style.transform = "translate3d(0, 0, 0) scale(1)";
    for (const el of ui.wallCanvas.querySelectorAll(".wall-item.is-focused")) {
      el.classList.remove("is-focused");
    }
  }
  ui.greeting.classList.remove("is-hidden");
  ui.setupTitle.classList.remove("is-hidden");
  show(ui.btnConfirm, false);
  show(ui.btnCall, false);
  show(ui.btnAddMore, false);
  document.getElementById("app").classList.remove("has-add-more");
  show(ui.zoomSoon, false);
  show(ui.zoomCard, false);
  syncWallSelection();
  updateCornerButtons();
  if (wasZoomed && state.mode === "host" && (hostWallPending || (state.config && wallRenderKey.startsWith("host:") && wallKey() !== wallRenderKey))) {
    hostWallPending = true;
    clearTimeout(hostWallTimer);
    // Apply after the zoom-out animation so the camera doesn't jump.
    hostWallTimer = setTimeout(flushHostWallUpdate, 480);
  }
}

async function onPersonTap(person) {
  if (!isTappable(person)) return;
  if (state.mode !== "setup" && !isPersonRegistered(person.nr)) return;
  if (state.zoomed && state.zoomed.nr === person.nr) return;
  if (hostWallTimer && state.mode === "host") {
    // A second tap shortly after zooming out: re-check the frame still exists.
    clearTimeout(hostWallTimer);
    hostWallTimer = 0;
  }
  state.zoomed = person;
  ui.zoomName.textContent = person.name;
  const setup = state.mode === "setup";
  show(ui.btnConfirm, setup);
  const isSelf = state.identity && Number(state.identity.nr) === Number(person.nr);
  const canCall = !setup && state.mode === "host" && person.callable && !isHostPerson(person, state.config);
  show(ui.btnCall, canCall);
  // V1.09: "Noch jemanden dazu" next to Anrufen (group call from the wall).
  show(ui.btnAddMore, canCall);
  document.getElementById("app").classList.toggle("has-add-more", canCall);
  show(ui.zoomSoon, !setup && state.mode === "host" && !canCall && !isSelf);
  show(ui.zoomCard, true);
  await applyZoom(person);
}

function onStageBackground(ev) {
  if (ev.target.closest(".zoom-card, .pill, .sheet, .wall-item.is-focused")) return;
  if (state.zoomed) {
    unzoom();
  }
}

function setGreeting() {
  const me = state.identity;
  const setup = state.mode === "setup";
  show(ui.setupTitle, setup);
  show(ui.greeting, !setup && state.mode === "host");
  if (!setup && me && state.select) {
    ui.greet1.textContent = "Wen noch?";
    ui.greet2.textContent = "Tippe auf alle, die mit dabei sein sollen.";
  } else if (!setup && me) {
    ui.greet1.textContent = `Hallo ${me.name},`;
    ui.greet2.textContent = "wen willst du anrufen?";
  }
}

async function paintHostPortrait() {
  if (!ui.hostFace || !ui.hostFaceWrap) return;
  const host = hostPerson();
  ui.hostFace.src = "./icons/icon-512.png";
  ui.hostFace.alt = host?.name ? `Hannafon · ${host.name}` : "Hannafon";
  ui.hostFaceWrap.classList.add("app-icon-tile");
  show(ui.hostFaceWrap, true);
}

function paintIncomingHostPortrait(from) {
  if (!ui.incomingHostFace || !ui.incomingHostWrap) return;
  const host = from || hostPerson();
  ui.incomingHostFace.src = "./icons/icon-512.png";
  ui.incomingHostFace.alt = host?.name || "Hannafon";
  ui.incomingHostWrap.classList.add("app-icon-tile");
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

function paintStandby() {
  const me = state.identity;
  const host = hostPerson();
  const hostName = host?.name || "";
  ui.standbyHello.textContent = `Hallo ${me.name},`;
  ui.standbySub.textContent = `du bist bereit für Anrufe von ${hostName}.`;
  ui.btnCallHostLabel.textContent = `${hostName} anrufen`;
  if (ui.standbyNote) {
    ui.standbyNote.textContent = `Bitte Mitteilungen erlauben, damit du hörst, wenn ${hostName} anruft.`;
  }
  show(ui.installHint, !isStandalone());
  show(ui.btnDisconnect, true);
  show(ui.btnRingSettings, true);
  syncKeepToggle();
  refreshPushUi();
}

async function subscribePushIfPossible() {
  if (!("Notification" in window) || !navigator.serviceWorker || !("PushManager" in window)) {
    return { ok: false, reason: "unsupported" };
  }
  if (Notification.permission !== "granted") {
    return { ok: false, reason: Notification.permission };
  }
  const vapid = state.config?.vapidPublicKey;
  if (!vapid || !state.identity) return { ok: false, reason: "no-vapid" };
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapid),
    });
  }
  const posted = await postSubscribe(state.code, state.identity.nr, sub.toJSON(), getDeviceId());
  return { ok: !!posted, reason: posted ? "active" : "post-failed" };
}

async function refreshPushUi() {
  const pushOk = "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
  let label = "Mitteilungen nicht verfügbar";
  let kind = "is-off";
  let subscribed = false;
  let perm = pushOk ? Notification.permission : "unsupported";
  if (pushOk && perm === "granted") {
    try {
      const res = await subscribePushIfPossible();
      subscribed = !!res.ok;
    } catch {
      subscribed = false;
    }
  }
  if (!pushOk) {
    label = "Mitteilungen nicht verfügbar";
  } else if (subscribed) {
    label = "Mitteilungen aktiv";
    kind = "is-on";
  } else {
    label = "Mitteilungen nicht aktiv";
  }
  if (ui.pushStatus) {
    ui.pushStatus.textContent = label;
    ui.pushStatus.className = `push-status ${kind}`;
  }
  show(ui.btnNotify, pushOk && perm !== "denied" && !subscribed);
  show(ui.btnPushTest, subscribed);
}

function goHome() {
  closeAddressbook();
  state.incomingShowHostIcon = false;
  clearSelectMode();
  unzoom();
  if (!state.identity) {
    state.mode = "setup";
    renderSetupList();
    showScreen("setupList");
    return;
  }
  // V2.0: guests must choose a photo right after first setup (mandatory).
  if (!isHostPerson(state.identity, state.config) && photoRequiredFor(state.identity.nr)) {
    openSelfPhoto({ required: true });
    return;
  }
  if (isHostPerson(state.identity, state.config)) {
    state.mode = "host";
    setGreeting();
    showScreen("photo");
    applyStageLayout();
  } else {
    state.mode = "standby";
    paintStandby();
    showScreen("standby");
  }
}

function configFingerprint(cfg) {
  if (!cfg) return "";
  return JSON.stringify({
    photo: cfg.photo,
    people: (cfg.people || []).map((p) => ({
      nr: p.nr, name: p.name, hasPhoto: p.hasPhoto,
      photoUrl: p.photoUrl || null, photoVersion: p.photoVersion || null,
      cx: p.cx, cy: p.cy, r: p.r, callable: p.callable, tappable: p.tappable,
    })),
  });
}

async function loadPersonPhotos() {
  const people = state.config?.people || [];
  await Promise.all(people.map(async (p) => {
    const nr = Number(p?.nr);
    // A photo chosen on this device but not uploaded yet stays visible locally.
    if (String(state.loadedPersonPhotoKeys.get(nr) || "").startsWith("local:") && state.personPhotoUrls.has(nr)) return;
    if (!p?.photoUrl) {
      state.personPhotoUrls.delete(nr);
      state.loadedPersonPhotoKeys.delete(nr);
      return;
    }
    const rel = String(p.photoUrl).replace(/^\/?api\/media\//, "").replace(/^\/+/, "");
    const pathKey = p.photoVersion ? `${rel}?v=${encodeURIComponent(p.photoVersion)}` : rel;
    // SIM-data protection: skip network & cache work if this exact version is already loaded.
    if (state.loadedPersonPhotoKeys.get(nr) === pathKey && state.personPhotoUrls.has(nr)) return;
    try {
      const url = await mediaUrl(state.code, pathKey);
      state.personPhotoUrls.set(nr, url);
      state.loadedPersonPhotoKeys.set(nr, pathKey);
    } catch {
      /* keep fallback crop or placeholder */
    }
  }));
}

async function loadMedia() {
  await purgeLegacyMedia();
  const files = state.config.photo?.files || {};
  const sharp = files.webp || files.jpg;
  const sharpKey = state.config.photo?.version ? `${sharp}?v=${encodeURIComponent(state.config.photo.version)}` : sharp;
  const identity = Number(state.identity?.nr || localStorage.getItem(STORAGE_IDENTITY) || 0);
  // Hanna's own iPad never displays her portrait. V2.0.1 therefore needs no
  // new image download there; self-uploaded guest photos remain cached.
  const hostSkipsOwnPhoto = !!state.config.photo?.legacyOnlyHost && identity === Number(state.config.hostNr);
  state.sharedMediaSkipped = hostSkipsOwnPhoto;
  if (hostSkipsOwnPhoto) {
    if (ui.sharp.getAttribute("src")) {
      ui.sharp.removeAttribute("src");
      state.loadedSharpKey = "";
    }
  } else if (sharp && (sharpKey !== state.loadedSharpKey || !ui.sharp.naturalWidth)) {
    // SIM-data protection: reuse the cached portrait unless its version changed.
    if (state.loadedSharpKey && /^family/.test(state.loadedSharpKey)) {
      ui.sharp.removeAttribute("src");
      state.loadedSharpKey = "";
    }
    const sharpUrl = await mediaUrl(state.code, sharpKey);
    ui.sharp.src = sharpUrl;
    ui.sharp.alt = "Porträt von Hanna";
    await ui.sharp.decode().catch(() => {});
    state.loadedSharpKey = sharpKey;
  }
  await loadPersonPhotos();
  await paintHostPortrait();
  renderGalleryWall(true);
  if (ui.setupList && !ui.setupList.hidden) renderSetupList();
  if (ui.addressbook && !ui.addressbook.hidden) renderAddressbook();
}

// V2.0: SIM-data-friendly remote photo & people auto-refresh (10 GB cellular SIM).
// Only fetches /api/config (~2-3 KB gzipped JSON), throttled to >= 5 min on
// reconnect/visibility return and 30 min when idle. Downloads 0 bytes of image
// data when unchanged, and only fetches the specific portrait whose version changed.
const CONFIG_REFRESH_MIN_MS = 5 * 60 * 1000;
async function refreshConfigIfChanged({ force = false } = {}) {
  if (!state.code || state.inCallWith || state.zoomed) return false;
  const now = Date.now();
  if (!force && now - state.lastConfigCheck < CONFIG_REFRESH_MIN_MS) return false;
  state.lastConfigCheck = now;
  try {
    const next = await loadConfig(state.code);
    if (!state.registeredPinned && Array.isArray(next.registered)) setRegisteredNrs(next.registered);
    const nextFp = configFingerprint(next);
    if (nextFp && nextFp !== state.configFp) {
      state.config = next;
      state.configFp = nextFp;
      if (state.identity) state.identity = personByNr(state.identity.nr) || state.identity;
      await loadMedia();
      return true;
    }
  } catch {
    /* offline or transient error — keep current wall */
  }
  return false;
}

const STORAGE_PENDING_INVITE = "hannafon-pending-invite";
const STORAGE_INSTALL_HANDOFF = "hannafon-install-handoff";
let browserOnboardingPending = false;
let pendingInviteMemory = "";
let pendingInviteExplicit = false;
let launchHandoff = "";
let installManifestCode = "";
let installManifestUrl = "";

function onboardingGet(key) {
  try { return localStorage.getItem(key) || ""; } catch { return ""; }
}
function onboardingSet(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* keep in memory */ }
}
function clearInstallStorage() {
  onboardingSet(STORAGE_PENDING_INVITE, "");
  pendingInviteMemory = "";
  pendingInviteExplicit = false;
}
function isDesktopBrowser() {
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPod|iPad/i.test(ua)) return false;
  if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return false;
  return true;
}
function installationCode() {
  if (pendingInviteMemory) return pendingInviteMemory;
  const pending = onboardingGet(STORAGE_PENDING_INVITE);
  if (pending) return pending;
  const stored = state.code || onboardingGet(STORAGE_CODE);
  return stored && !isHostSession(stored) ? stored : "";
}

function consumeInviteCode() {
  const url = new URL(location.href);
  let raw = url.searchParams.get("code") || url.searchParams.get("familie") || "";
  const handoff = url.searchParams.get("installation") === "1";
  if (raw || url.searchParams.has("installation")) {
    url.searchParams.delete("code");
    url.searchParams.delete("familie");
    url.searchParams.delete("installation");
    history.replaceState({}, "", url.pathname + url.search + url.hash);
  }
  // A home-screen icon opens the same start URL on every launch. Use its
  // embedded invitation only once, so an old installation cannot undo a
  // later family-code renewal or replace Hanna's device-bound session.
  if (raw && handoff && (isStandaloneApp() || onboardingGet(STORAGE_IDENTITY))) {
    const normalized = normalizeCode(raw);
    const stored = onboardingGet(STORAGE_CODE);
    if (isStandaloneApp()) {
      if (onboardingGet(STORAGE_INSTALL_HANDOFF) === normalized || isHostSession(stored) ||
          Number(onboardingGet(STORAGE_IDENTITY)) === 10 && stored) {
        raw = "";
      } else if (stored && normalizeCode(stored) === normalized) {
        onboardingSet(STORAGE_INSTALL_HANDOFF, normalized);
        raw = "";
      } else {
        launchHandoff = normalized;
      }
    }
  }
  return raw;
}

function absoluteInstallManifest(base, code) {
  const origin = location.origin;
  const app = new URL("/hannafon/", origin).href;
  const start = new URL(app);
  start.searchParams.set("code", code);
  start.searchParams.set("installation", "1");
  return {
    ...base,
    id: base.id || "/hannafon/",
    start_url: start.href,
    scope: new URL(base.scope || "/hannafon/", origin).href,
    icons: (base.icons || []).map((icon) => ({ ...icon, src: new URL(icon.src, app).href })),
  };
}

const INSTALL_MANIFEST = {"id": "/hannafon/", "name": "Hannafon", "short_name": "Hannafon", "description": "Familien-Videoanrufe", "start_url": "/hannafon/", "scope": "/hannafon/", "display": "standalone", "display_override": ["fullscreen", "standalone"], "orientation": "any", "background_color": "#000000", "theme_color": "#000000", "lang": "de", "icons": [{"src": "./icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"}, {"src": "./icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}, {"src": "./icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}]};

function syncInstallHandoff(screen = state.screen) {
  if (isStandaloneApp()) return;
  const code = onboardingGet(STORAGE_IDENTITY) === "10" ? "" : installationCode();
  const link = document.querySelector('link[rel="manifest"]');
  if (link) {
    const useServiceWorker = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
    const wanted = code ? `${useServiceWorker ? "sw" : "blob"}:${code}` : "";
    if (wanted !== installManifestCode) {
      const next = link.cloneNode();
      let href = "./manifest.webmanifest";
      const previous = installManifestUrl;
      installManifestUrl = "";
      if (code && useServiceWorker) {
        const u = new URL("./manifest.webmanifest", new URL("/hannafon/", location.origin));
        u.searchParams.set("installation", code);
        href = u.href;
      } else if (code) {
        const blob = new Blob([JSON.stringify(absoluteInstallManifest(INSTALL_MANIFEST, code))], { type: "application/manifest+json" });
        installManifestUrl = URL.createObjectURL(blob);
        href = installManifestUrl;
      }
      next.setAttribute("href", href);
      link.replaceWith(next);
      if (previous) URL.revokeObjectURL(previous);
      installManifestCode = wanted;
    }
  }

  // Some iOS versions save the current page URL instead of manifest.start_url.
  // Keep the same invitation in that URL throughout the browser setup.
  try {
    const url = new URL(location.href);
    const keep = !!code && !onboardingGet(STORAGE_IDENTITY) &&
      ["onboardDevice", "onboardGuide", "code", "setupList"].includes(screen);
    const had = url.searchParams.get("installation") === "1";
    if (keep) {
      url.searchParams.delete("familie");
      url.searchParams.set("code", code);
      url.searchParams.set("installation", "1");
    } else if (had) {
      url.searchParams.delete("code");
      url.searchParams.delete("installation");
    }
    if (url.href !== location.href) history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  } catch { /* ignore */ }

  const note = document.getElementById("guide-invite-note");
  if (note) {
    show(note, !!code);
  }
}

navigator.serviceWorker?.addEventListener?.("controllerchange", () => syncInstallHandoff());

function incomingFromUrl() {
  const url = new URL(location.href);
  const inc = url.searchParams.get("incoming");
  if (inc) {
    url.searchParams.delete("incoming");
    history.replaceState({}, "", url.pathname + url.search + url.hash);
  }
  return inc ? Number(inc) : null;
}

async function afterAuth(cfg, code) {
  state.config = cfg;
  state.configFp = configFingerprint(cfg);
  state.lastConfigCheck = Date.now();
  if (Array.isArray(cfg.registered)) setRegisteredNrs(cfg.registered);
  state.code = credential(code);
  localStorage.setItem(STORAGE_CODE, state.code);
  localStorage.removeItem(STORAGE_CODE_RENEWAL);
  clearInstallStorage();
  browserOnboardingPending = false;
  if (launchHandoff) {
    onboardingSet(STORAGE_INSTALL_HANDOFF, launchHandoff);
    launchHandoff = "";
  }
  setCodeNotice("");
  await loadMedia();
  const idNr = Number(localStorage.getItem(STORAGE_IDENTITY) || 0);
  state.identity = idNr ? personByNr(idNr) : null;
  await restorePendingPhoto();
  prepareExistingDevicePhoto();
  applyKeepAlivePref();
  syncWakeLock();
  if (state.identity) connectSignaling();
  const incoming = incomingFromUrl();
  goHome();
  if (incoming && state.identity) {
    // Push click opened the app (cold start). The Worker replays the
    // still-ringing offer on connect; until then don't let "Anrufen" place a
    // callback, and if nothing arrives the call is over.
    expectIncoming(incoming);
  }
}

// ---------------------------------------------------------------------------
// V1.06: opened from a call notification
const EXPECT_INCOMING_MS = 8000;
function expectIncoming(fromNr) {
  const nr = Number(fromNr) || 0;
  if (!nr || !state.identity) return;
  if (state.pendingFrom && Number(state.pendingFrom.nr) === nr) return; // already showing
  if (state.inCallWith && !state.outgoing) return;
  state.expectIncoming = { from: nr, until: Date.now() + EXPECT_INCOMING_MS };
  document.getElementById("app").classList.add("is-expecting-call");
  // Fresh socket: replay arrives on "hello". (Also covers a dead iOS socket.)
  state.signaling.reconnect();
  clearTimeout(state.expectTimer);
  state.expectTimer = setTimeout(() => {
    if (!state.expectIncoming) return;
    endExpectIncoming();
    if (!state.pendingFrom && !state.inCallWith) {
      ui.takenToast.textContent = "Anruf vorbei";
      show(ui.takenToast, true);
      setTimeout(() => {
        show(ui.takenToast, false);
        ui.takenToast.textContent = "Anderswo angenommen";
      }, 2600);
    }
  }, EXPECT_INCOMING_MS);
}

function endExpectIncoming() {
  state.expectIncoming = null;
  clearTimeout(state.expectTimer);
  document.getElementById("app").classList.remove("is-expecting-call");
}

function expectingFrom(nr) {
  const e = state.expectIncoming;
  return !!(e && Date.now() < e.until && Number(e.from) === Number(nr));
}

// V2.0: Style-A 4-step Onboarding Wizard (platform -> install guide -> code -> photo+name list)
function isStandaloneApp() {
  return !!(window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator?.standalone === true);
}

const ONBOARD_GUIDES = {
  iphone: {
    title: "Auf dem iPhone installieren",
    steps: [
      { head: "In Safari öffnen", body: "Öffne diesen Hannafon-Link direkt in Safari (nicht in WhatsApp oder einem anderen Browser)." },
      { head: "Teilen-Symbol antippen", body: "Tippe unten in der Mitte auf das Teilen-Symbol (Viereck mit Pfeil nach oben)." },
      { head: "„Zum Home-Bildschirm“ wählen", body: "Scrolle ein Stück nach unten und tippe auf „Zum Home-Bildschirm“." },
      { head: "Hinzufügen & App öffnen", body: "Tippe oben rechts auf „Hinzufügen“. Öffne danach die neue Hannafon-App auf deinem Startbildschirm." },
    ],
  },
  android: {
    title: "Auf Android installieren",
    steps: [
      { head: "In Chrome öffnen", body: "Öffne diesen Hannafon-Link im Chrome-Browser auf deinem Handy." },
      { head: "Menü oben rechts antippen", body: "Tippe oben rechts auf die drei Punkte (⋮)." },
      { head: "„App installieren“ wählen", body: "Tippe auf „App installieren“ oder „Zum Startbildschirm hinzufügen“." },
      { head: "Installieren & App öffnen", body: "Bestätige mit „Installieren“ und öffne danach die neue Hannafon-App auf deinem Startbildschirm." },
    ],
  },
};

let deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (ev) => {
  ev.preventDefault();
  deferredInstallPrompt = ev;
  if (state.onboardPlatform === "android" && ui.btnPwaInstall) show(ui.btnPwaInstall, true);
});

function showInstallGuide(platform) {
  const key = platform === "android" ? "android" : "iphone";
  state.onboardPlatform = key;
  const g = ONBOARD_GUIDES[key];
  if (ui.guideTitle) ui.guideTitle.textContent = g.title;
  if (ui.guideSteps) {
    ui.guideSteps.innerHTML = "";
    g.steps.forEach((st, i) => {
      const li = document.createElement("li");
      li.className = "guide-step";
      li.innerHTML = `<span class="guide-num">${i + 1}</span><div class="guide-body"><strong></strong><span></span></div>`;
      li.querySelector("strong").textContent = st.head;
      li.querySelector(".guide-body > span").textContent = st.body;
      ui.guideSteps.appendChild(li);
    });
  }
  show(ui.btnPwaInstall, key === "android" && !!deferredInstallPrompt);
  showScreen("onboardGuide");
}

function showDeviceOnboarding() {
  const hint = document.getElementById("onboard-desktop-hint");
  if (hint) show(hint, isDesktopBrowser());
  const guideHint = document.getElementById("guide-desktop-hint");
  if (guideHint) show(guideHint, isDesktopBrowser());
  showScreen("onboardDevice");
}

function showCodeScreen() {
  setCodeNotice("");
  show(ui.btnCodeBackGuide, !isStandaloneApp());
  if (browserOnboardingPending) {
    const value = installationCode();
    ui.codeInput.value = value || "";
  }
  showScreen("code");
}

ui.btnChooseIphone?.addEventListener("click", () => showInstallGuide("iphone"));
ui.btnChooseAndroid?.addEventListener("click", () => showInstallGuide("android"));
async function continueAfterInstallGuide() {
  const identity = Number(onboardingGet(STORAGE_IDENTITY) || 0);
  const stored = state.code || onboardingGet(STORAGE_CODE);
  const code = installationCode();
  // Existing devices can return directly to their app after reading the guide.
  if (browserOnboardingPending && identity && stored &&
      (!code || normalizeCode(code) === normalizeCode(stored))) {
    browserOnboardingPending = false;
    if (state.code && state.config) {
      clearInstallStorage();
      goHome();
      return;
    }
    try {
      authBooting = true;
      const cfg = await loadConfig(stored);
      clearInstallStorage();
      await afterAuth(cfg, stored);
      return;
    } catch (err) {
      showCodeScreen();
      if (!transientAuthError(err)) showRenewalScreen();
      else {
        ui.codeError.textContent = "Keine Verbindung – bitte versuche es erneut.";
        show(ui.codeError, true);
      }
      return;
    } finally {
      authBooting = false;
    }
  }
  showCodeScreen();
  if (browserOnboardingPending && code) {
    setCodeNotice("Dein Familiencode wurde übernommen. Tippe auf „Weiter“.");
  }
}
ui.btnSkipOnboard?.addEventListener("click", () => continueAfterInstallGuide());
ui.btnGuideContinue?.addEventListener("click", () => continueAfterInstallGuide());
ui.btnGuideBack?.addEventListener("click", () => showDeviceOnboarding());
document.getElementById("btn-copy-invite-code")?.addEventListener("click", async () => {
  const code = installationCode();
  if (!code) return;
  const status = document.getElementById("guide-copy-status");
  try {
    await navigator.clipboard.writeText(code);
    if (status) status.textContent = "Familiencode kopiert.";
  } catch {
    if (status) status.textContent = "Kopieren nicht möglich. Gehe auf „Weiter zum Familiencode“, um den Code zu sehen.";
  }
});
ui.btnCodeBackGuide?.addEventListener("click", () => {
  if (state.onboardPlatform) showInstallGuide(state.onboardPlatform);
  else showScreen("onboardDevice");
});
ui.btnPwaInstall?.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  try { await deferredInstallPrompt.userChoice; } catch { /* ignore */ }
  deferredInstallPrompt = null;
  show(ui.btnPwaInstall, false);
});

function setupPersonName(person) {
  return Number(person.nr) === 10 ? "Oma Hanna" : person.name;
}

// Step 4: "Wer bist du?" photo + name list with confirmation dialog
function renderSetupList() {
  if (!ui.setupPeopleList || !state.config) return;
  ui.setupPeopleList.innerHTML = "";
  const people = (state.config.people || [])
    .filter((p) => p && isTappable(p))
    .slice()
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "de"));
  for (const p of people) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "setup-person-btn";
    btn.dataset.nr = String(p.nr);
    btn.innerHTML =
      `<span class="ab-avatar"><span class="ab-letter"></span></span>` +
      `<span class="setup-person-name"></span>` +
      `<span class="setup-person-chev" aria-hidden="true">›</span>`;
    btn.querySelector(".setup-person-name").textContent = setupPersonName(p);
    btn.addEventListener("click", () => openSetupConfirm(p));
    li.appendChild(btn);
    ui.setupPeopleList.appendChild(li);
    paintAvatar(btn.querySelector(".ab-avatar"), p);
  }
}

function openSetupConfirm(person) {
  state.pendingSetupPerson = person;
  if (ui.setupConfirmTitle) ui.setupConfirmTitle.textContent = `Bist du ${setupPersonName(person)}?`;
  if (ui.setupConfirmAvatar) paintAvatar(ui.setupConfirmAvatar, person);
  show(ui.setupConfirmSheet, true);
}

function confirmIdentity(person) {
  if (!person) return;
  show(ui.setupConfirmSheet, false);
  state.pendingSetupPerson = null;
  primeMediaPermission("setup");
  state.identity = person;
  localStorage.setItem(STORAGE_IDENTITY, String(state.identity.nr));
  if (!isHostPerson(person, state.config)) setPhotoRequired(person.nr);
  applyKeepAlivePref();
  syncWakeLock();
  connectSignaling();
  goHome();
  // Pick up photos uploaded while this device was still on the selection list.
  if (isHostPerson(person, state.config)) refreshConfigIfChanged({ force: true });
}

ui.btnSetupConfirmYes?.addEventListener("click", () => confirmIdentity(state.pendingSetupPerson));
ui.btnSetupConfirmNo?.addEventListener("click", () => {
  state.pendingSetupPerson = null;
  show(ui.setupConfirmSheet, false);
});

// ---- V2.0: family code rotation --------------------------------------------
const CODE_RENEWAL_TEXT = "Der Familiencode wurde erneuert – bitte neuen Code eingeben";
let authBooting = false;
let authRecovery = null;
let hostEnrollment = null;
let hostReplaceOnEnroll = false;
let startupRetryTimer = null;
let lastAuthProbe = 0;

function storedIdentityNr() {
  return Number(state.identity?.nr || localStorage.getItem(STORAGE_IDENTITY) || 0);
}

function setCodeNotice(text) {
  const lede = document.querySelector("#screen-code .lede");
  if (lede) lede.textContent = text || "Bitte den Code eingeben, den du von der Familie bekommen hast.";
}

function showRenewalScreen() {
  localStorage.setItem(STORAGE_CODE_RENEWAL, "1");
  showCodeScreen();
  setCodeNotice(CODE_RENEWAL_TEXT);
  show(ui.btnCodeBackGuide, false);
  ui.codeInput.value = "";
}

function transientAuthError(err) {
  const status = Number(err?.status || 0);
  return !status || status === 408 || status === 429 || status >= 500;
}

function sharedHostRecovery() {
  if (!authRecovery) {
    authRecovery = recoverHostSession().finally(() => { authRecovery = null; });
  }
  return authRecovery;
}

// Hanna starts the app while offline: keep her credentials and try again
// automatically. No input required.
function waitForStartupConnection() {
  showCodeScreen();
  setCodeNotice("Keine Verbindung – Hannafon verbindet sich automatisch wieder.");
  clearTimeout(startupRetryTimer);
  startupRetryTimer = setTimeout(retryStartup, 5000);
}

function retryStartup() {
  clearTimeout(startupRetryTimer);
  startupRetryTimer = null;
  if (state.code || authBooting) return;
  if (storedIdentityNr() === 10 && ui.code && !ui.code.hidden) tryStoredCode();
}
window.addEventListener("online", () => { if (startupRetryTimer) retryStartup(); });

async function enrollCurrentHost() {
  if (!state.code || !state.identity || !isHostPerson(state.identity, state.config)) return;
  if (isHostSession(state.code) || hostEnrollment) return;
  const code = state.code;
  const deviceId = getDeviceId();
  hostEnrollment = (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await enrollHostDevice(code, deviceId, { replace: hostReplaceOnEnroll });
        hostReplaceOnEnroll = false;
        return;
      } catch (err) {
        if (err?.status === 401 || err?.status === 403) return;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        if (state.code !== code) return;
      }
    }
  })().finally(() => { hostEnrollment = null; });
  return hostEnrollment;
}

function lockGuestForRenewal() {
  clearInstallStorage();
  state.signaling.close();
  const wasActive = !!(state.inCallWith || state.group || state.outgoing || state.pendingFrom);
  stopRingtone();
  if (wasActive) {
    try { hangup(true); } catch { /* ignore */ }
  }
  // Keep identity, device ID, photos and push subscription for after re-entry.
  state.code = "";
  localStorage.removeItem(STORAGE_CODE);
  showRenewalScreen();
}

async function handleUnauthorized(used) {
  if (authBooting || !used || !state.code || credential(used) !== state.code) return;
  if (storedIdentityNr() !== 10) {
    lockGuestForRenewal();
    return;
  }
  if (isHostSession(state.code)) {
    // Revoked device session: only a new family code can grant access again.
    lockGuestForRenewal();
    return;
  }
  const old = state.code;
  try {
    const session = await sharedHostRecovery();
    if (state.code !== old) {
      // Parallel request already switched, or the device was reset.
      return;
    }
    state.code = session;
    localStorage.setItem(STORAGE_CODE, session);
    state.signaling.code = session;
    state.signaling.personNr = 10;
    state.signaling.deviceId = getDeviceId();
    state.signaling.wanted = true;
    state.signaling._open();
    retryHostMediaAfterRotation();
  } catch (err) {
    if (state.code !== old) return;
    if (transientAuthError(err)) return; // next reconnect/probe retries
    lockGuestForRenewal();
  }
}
onUnauthorized(handleUnauthorized);

function retryHostMediaAfterRotation() {
  if (!state.config || state.inCallWith) return;
  // Only missing images are fetched; cached photos remain cached.
  loadPersonPhotos()
    .then(() => {
      for (const p of state.config?.people || []) {
        if (p.photoUrl) repaintPersonPhoto(p.nr);
      }
    })
    .catch(() => {});
}

function probeAuth(closeCode = 0) {
  if (authBooting || !state.code) return;
  const now = Date.now();
  if (closeCode !== 4001 && now - lastAuthProbe < 3000) return;
  lastAuthProbe = now;
  checkAuth(state.code).catch(() => {});
}
state.signaling.onDisconnect = probeAuth;

async function tryStoredCode() {
  if (authBooting) return;
  clearTimeout(startupRetryTimer);
  startupRetryTimer = null;
  authBooting = true;
  try {
    await startWithStoredCode();
  } finally {
    authBooting = false;
  }
}

async function startWithStoredCode() {
  const stored = localStorage.getItem(STORAGE_CODE) || "";
  let invite = consumeInviteCode();
  const identity = Number(localStorage.getItem(STORAGE_IDENTITY) || 0);

  // V2.0.1: a normal browser always starts the invitation/setup flow with the
  // installation tutorial. Existing Hanna devices keep starting directly.
  if (!isStandaloneApp() && identity !== 10) {
    const renewal = !!localStorage.getItem(STORAGE_CODE_RENEWAL);
    if (invite || (!identity && !(renewal && !stored))) {
      if (invite) {
        pendingInviteMemory = invite.trim();
        pendingInviteExplicit = true;
        onboardingSet(STORAGE_PENDING_INVITE, pendingInviteMemory);
      }
      browserOnboardingPending = true;
      showDeviceOnboarding();
      return;
    }
  }
  // Android may share the browser's storage; standalone iOS uses its manifest.
  if (isStandaloneApp() && !invite) {
    const pending = onboardingGet(STORAGE_PENDING_INVITE);
    if (pending && !identity) invite = pending;
    else if (pending && identity && !stored) invite = pending;
  }
  const code = invite || stored;

  if (!code) {
    // The previous app version (V1.12) erased an expired code on startup,
    // but identity and device ID remain.
    if (identity === 10 && localStorage.getItem(STORAGE_DEVICE)) {
      await recoverHostAtStartup(false);
      return;
    }
    if (identity || localStorage.getItem(STORAGE_CODE_RENEWAL)) {
      showRenewalScreen();
      return;
    }
    if (isStandaloneApp()) showCodeScreen();
    else showDeviceOnboarding();
    return;
  }

  try {
    const cfg = stored && !invite ? await loadConfig(code) : await auth(code);
    if (invite && identity === 10) hostReplaceOnEnroll = true;
    await afterAuth(cfg, code);
  } catch (err) {
    if (identity === 10) {
      if (transientAuthError(err)) {
        waitForStartupConnection();
        return;
      }
      // Hanna's own registered device: continue automatically.
      const recovered = await recoverHostAtStartup(!!invite);
      if (recovered) return;
      if (invite) {
        ui.codeError.textContent = "Der Link-Code war ungültig.";
        show(ui.codeError, true);
      }
      return;
    }

    if (identity && !transientAuthError(err)) {
      localStorage.removeItem(STORAGE_CODE);
      showRenewalScreen();
      if (invite) {
        ui.codeError.textContent = "Der Link-Code war ungültig.";
        show(ui.codeError, true);
      }
      return;
    }
    localStorage.removeItem(STORAGE_CODE);
    showCodeScreen();
    if (invite) {
      ui.codeError.textContent = "Der Link-Code war ungültig.";
      show(ui.codeError, true);
    }
  }
}

async function recoverHostAtStartup(fromInvite) {
  try {
    const session = await sharedHostRecovery();
    localStorage.setItem(STORAGE_CODE, session);
    const cfg = await loadConfig(session);
    hostReplaceOnEnroll = false;
    await afterAuth(cfg, session);
    return true;
  } catch (err) {
    if (transientAuthError(err)) {
      waitForStartupConnection();
      return true;
    }
    localStorage.removeItem(STORAGE_CODE);
    showRenewalScreen();
    if (fromInvite) {
      ui.codeError.textContent = "Der Link-Code war ungültig.";
      show(ui.codeError, true);
    }
    return false;
  }
}

ui.codeForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  show(ui.codeError, false);
  const raw = ui.codeInput.value;
  try {
    const cfg = await auth(raw);
    clearTimeout(startupRetryTimer);
    startupRetryTimer = null;
    if (Number(localStorage.getItem(STORAGE_IDENTITY) || 0) === 10) hostReplaceOnEnroll = true;
    await afterAuth(cfg, raw);
    ui.codeInput.value = "";
    setCodeNotice("");
  } catch (err) {
    ui.codeError.textContent = err.message || "ungültiger Code";
    show(ui.codeError, true);
  }
});

ui.btnConfirm.addEventListener("click", () => {
  if (!state.zoomed) return;
  // Ask iOS for camera + microphone now, on this tap, instead of at the first
  // call. Tracks are stopped immediately; nothing keeps the camera running.
  primeMediaPermission("setup");
  state.identity = state.zoomed;
  localStorage.setItem(STORAGE_IDENTITY, String(state.identity.nr));
  if (!isHostPerson(state.identity, state.config)) setPhotoRequired(state.identity.nr);
  applyKeepAlivePref();
  syncWakeLock();
  connectSignaling();
  goHome();
});

ui.btnCall.addEventListener("click", () => {
  warmRemotePlayback();
  if (state.zoomed) startCall(state.zoomed);
});

ui.btnCallHost.addEventListener("click", () => {
  warmRemotePlayback();
  const host = hostPerson();
  if (host) startCall(host);
});

ui.stage.addEventListener("click", onStageBackground);

ui.btnBackPhoto.addEventListener("click", (ev) => {
  ev.stopPropagation();
  // V1.10: "Abbrechen" in select mode: back to the plain photo home
  // (selection cleared, nothing zoomed, normal greeting).
  if (state.select) goHome();
  else if (state.zoomed) unzoom();
});
ui.btnAddMore.addEventListener("click", (ev) => {
  ev.stopPropagation();
  if (state.zoomed) enterSelectMode(state.zoomed);
});
ui.btnGroupCall.addEventListener("click", (ev) => {
  ev.stopPropagation();
  warmRemotePlayback();
  startFromSelection();
});
ui.btnAddressbook.addEventListener("click", (ev) => {
  ev.stopPropagation();
  openAddressbook();
});
ui.btnAbClose.addEventListener("click", (ev) => {
  ev.stopPropagation();
  closeAddressbook({ ack: true });
});
ui.btnMissed.addEventListener("click", (ev) => {
  ev.stopPropagation();
  openAddressbook("missed");
});

function viewportKey() {
  const vv = window.visualViewport;
  const w = vv?.width || window.innerWidth;
  const h = vv?.height || window.innerHeight;
  return `${Math.round(w)}x${Math.round(h)}:${w > h ? "L" : "P"}`;
}

let layoutTimer = null;
let layoutTimerLate = null;

function requestStageLayout() {
  if (ui.photo.hidden) return;
  const key = viewportKey();
  const prev = state.lastViewportKey;
  const flipped = !!(prev && prev.split(":")[1] !== key.split(":")[1]);
  state.lastViewportKey = key;
  if (flipped && !state.zoomed) {
    state.navUser = false;
  }
  const run = () => {
    if (!ui.photo.hidden) applyStageLayout();
  };
  if (layoutTimer) clearTimeout(layoutTimer);
  layoutTimer = setTimeout(run, 50);
  if (layoutTimerLate) clearTimeout(layoutTimerLate);
  // iOS often reports stale sizes until after the rotation animation.
  layoutTimerLate = setTimeout(run, 300);
}

window.addEventListener("resize", requestStageLayout);
window.addEventListener("orientationchange", requestStageLayout);
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", requestStageLayout);
}

// ---------------------------------------------------------------------------
// iOS home-screen viewport (V1.05)
//
// WebKit bug (iOS/iPadOS 17–26, home-screen web apps installed with
// black-translucent or a manifest): the page is drawn from the physical top of
// the screen but sized as if the status bar still took its slice. The missing
// height falls off the bottom as an unpaintable strip (the "weißer Streifen").
// Signature: screen height − innerHeight === safe-area-inset-top, at full
// screen width. When that matches, grow html/body/#app by exactly that gap so
// the photo and the bottom controls reach the real bottom edge. In every other
// situation (Safari tab, Split View, a correctly inset web view) the gap is 0.
function computeIosBottomGap({ standalone, screenW, screenH, innerW, innerH, safeTop }) {
  if (!standalone) return 0;
  if (!(screenW > 0 && screenH > 0 && innerW > 0 && innerH > 0)) return 0;
  const long = Math.max(screenW, screenH);
  const short = Math.min(screenW, screenH);
  const landscape = innerW > innerH;
  const fullW = landscape ? long : short;
  const fullH = landscape ? short : long;
  if (Math.abs(innerW - fullW) > 2) return 0; // Split View / Stage Manager window
  const gap = Math.round(fullH - innerH);
  if (gap < 8 || gap > 80) return 0;
  if (!(safeTop >= 8) || Math.abs(gap - safeTop) > 3) return 0;
  return gap;
}

// V1.07: iPad / iPad mini (any orientation): touch screen whose short side is
// at least 600pt. iPhones (short side <= 440pt) and desktops (no touch) are not.
function isTabletScreen(t = {}) {
  if (typeof t.tablet === "boolean") return t.tablet;
  const touch = (navigator.maxTouchPoints || 0) > 0 || window.matchMedia("(any-pointer: coarse)").matches;
  if (!touch) return false;
  const sw = t.screenW ?? window.screen?.width ?? window.innerWidth;
  const sh = t.screenH ?? window.screen?.height ?? window.innerHeight;
  return Math.min(sw || 0, sh || 0) >= 600;
}

let safeProbe = null;
function readSafeTop() {
  if (!safeProbe) {
    safeProbe = document.createElement("div");
    safeProbe.setAttribute("aria-hidden", "true");
    safeProbe.style.cssText =
      "position:fixed;left:0;top:0;width:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top,0px)";
    document.body.appendChild(safeProbe);
  }
  return safeProbe.getBoundingClientRect().height || 0;
}

function updateViewportFix() {
  const t = window.__HANNAFON_VIEWPORT_TEST__ || {};
  const gap = computeIosBottomGap({
    standalone: t.standalone ?? isStandalone(),
    screenW: t.screenW ?? window.screen?.width,
    screenH: t.screenH ?? window.screen?.height,
    innerW: window.innerWidth,
    innerH: window.innerHeight,
    safeTop: t.safeTop ?? readSafeTop(),
  });
  const root = document.documentElement;
  // V1.07: black status-bar strip only in the Home Screen app; simulated
  // bottom display rounding only on iPad-sized touch screens.
  root.classList.toggle("is-standalone", Boolean(t.standalone ?? isStandalone()));
  root.classList.toggle("is-tablet", isTabletScreen(t));
  const prev = root.style.getPropertyValue("--ios-gap");
  const next = `${gap}px`;
  if (prev !== next) {
    root.style.setProperty("--ios-gap", next);
    state.iosGap = gap;
    return true;
  }
  return false;
}

function onViewportChange() {
  if (updateViewportFix()) requestStageLayout();
}
updateViewportFix();
window.addEventListener("resize", onViewportChange);
window.addEventListener("orientationchange", () => setTimeout(onViewportChange, 350));
window.addEventListener("pageshow", onViewportChange);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) onViewportChange();
});
window.visualViewport?.addEventListener("resize", onViewportChange);

// V1.08: the self-view box takes the real shape of the camera frame (portrait
// or landscape, it changes when the device rotates), so contain shows the whole
// frame without bars inside the small tile.
function syncLocalAspect() {
  const v = ui.localVideo;
  if (!v?.videoWidth || !v?.videoHeight) return;
  v.style.setProperty("--local-ar", String(v.videoWidth / v.videoHeight));
  v.dataset.aspect = v.videoWidth > v.videoHeight ? "landscape" : v.videoWidth < v.videoHeight ? "portrait" : "square";
}
for (const ev of ["loadedmetadata", "resize"]) ui.localVideo.addEventListener(ev, syncLocalAspect);
function syncRemoteAspect() {
  const v = ui.remoteVideo;
  if (!v?.videoWidth || !v?.videoHeight) return;
  v.dataset.aspect = v.videoWidth > v.videoHeight ? "landscape" : v.videoWidth < v.videoHeight ? "portrait" : "square";
}
for (const ev of ["loadedmetadata", "resize"]) ui.remoteVideo.addEventListener(ev, syncRemoteAspect);

// ---------------------------------------------------------------------------
// Status bar + page edge colours (V1.05, V1.06)
//
// V1.06: the status bar is always solid black ("black" status-bar style,
// theme-color #000000). It is no longer tinted from the photo or cream.
// The opaque style keeps iOS 26's Liquid Glass blur off the photo (the
// translucent style put the photo under the bar). We still sample the photo's
// bottom edge for the html/page background, so any area iOS paints outside
// the page blends into the photo instead of showing cream/white.
const STATUS_BAR = "#000000";
const CREAM = "#F6EFE3";
const CALL_BG = "#111111";
function setEdgeColors(top, bottom) {
  // V1.07: every theme-color meta (plain, light, dark) stays black.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    if (meta.getAttribute("content") !== STATUS_BAR) meta.setAttribute("content", STATUS_BAR);
  }
  const root = document.documentElement;
  root.style.setProperty("--edge-top", top);
  root.style.setProperty("--edge-bottom", bottom);
  state.edge = { top, bottom };
}

function updateEdgeColors() {
  const screen = state.screen;
  if (screen === "call") return setEdgeColors(CALL_BG, CALL_BG);
  setEdgeColors(CREAM, CREAM);
}

function requestEdgeColors() {
  updateEdgeColors();
}

// ---------------------------------------------------------------------------
// Camera/microphone permission (V1.05)
// Already set up? Then the first tap after launch asks iOS for camera and
// microphone (only if the Permissions API does not already say granted or
// denied). This moves the system prompt away from the moment of a call.
refreshMediaPermissionState();
document.getElementById("app").addEventListener(
  "pointerdown",
  () => {
    if (!state.identity || !state.config) return;
    if (state.mode !== "host" && state.mode !== "standby" && ui.incoming.hidden) return;
    primeMediaPermission("first-tap");
  },
  { capture: true }
);

let pressTimer = null;
ui.wordmark.addEventListener("pointerdown", () => {
  pressTimer = setTimeout(() => show(ui.resetSheet, true), 5000);
});
for (const ev of ["pointerup", "pointerleave", "pointercancel"]) {
  ui.wordmark.addEventListener(ev, () => {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
  });
}
ui.btnResetCancel.addEventListener("click", () => show(ui.resetSheet, false));
ui.btnReset.addEventListener("click", async () => {
  await fullReset();
});

async function fullReset() {
  stopRingtone();
  hangup(false);
  state.signaling.close();
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      await postUnsubscribe(state.code, { endpoint: sub.endpoint, deviceId: getDeviceId() });
      await sub.unsubscribe();
    } else if (state.code) {
      await postUnsubscribe(state.code, { deviceId: getDeviceId() });
    }
  } catch {
    /* ignore */
  }
  localStorage.removeItem(STORAGE_CODE);
  localStorage.removeItem(STORAGE_HOST_SECRET);
  localStorage.removeItem(STORAGE_CODE_RENEWAL);
  localStorage.removeItem(STORAGE_IDENTITY);
  localStorage.removeItem(STORAGE_DEVICE);
  localStorage.removeItem(STORAGE_MISSED);
  localStorage.removeItem(STORAGE_KEEPALIVE);
  localStorage.removeItem(STORAGE_REGISTERED);
  localStorage.removeItem(STORAGE_PHOTO_REQUIRED);
  localStorage.removeItem(STORAGE_PHOTO_MIGRATION);
  localStorage.removeItem(STORAGE_INSTALL_HANDOFF);
  clearInstallStorage();
  await clearPendingPhoto();
  await clearMediaCache();
  revokeMedia();
  location.reload();
}

function connectSignaling() {
  if (!state.identity) return;
  state.signaling.connect(state.code, state.identity.nr, getDeviceId());
  state.signaling.on("call", onRemoteCall);
  state.signaling.on("offer", onRemoteCall);
  state.signaling.on("answer", onRemoteAnswer);
  state.signaling.on("ice", onRemoteIce);
  state.signaling.on("hangup", onRemoteHangup);
  state.signaling.on("declined", onRemoteDeclined);
  state.signaling.on("peer-join", onPeerJoin);
  state.signaling.on("peer-offer", onPeerOffer);
  state.signaling.on("peer-answer", onPeerAnswer);
  state.signaling.on("peer-ice", onPeerIce);
  state.signaling.on("peer-leave", onPeerLeave);
  state.signaling.on("group-state", onGroupState);
  state.signaling.on("reject", () => hangup(true));
  state.signaling.on("taken", onCallTakenElsewhere);
  state.signaling.on("missed", onMissed);
  state.signaling.on("callee-offline", onCalleeOffline);
  state.signaling.on("callee-ringing", onCalleeRinging);
  state.signaling.on("registered", (d) => {
    if (!state.registeredPinned && Array.isArray(d?.nrs)) setRegisteredNrs(d.nrs);
    enrollCurrentHost();
  });
  state.signaling.on("auth-expired", () => probeAuth(4001));
  state.signaling.on("photo", (d) => { applyRemotePhoto(d); });
  state.signaling.on("open", () => { refreshConfigIfChanged(); retryPendingPhoto(); });
}

// V1.12: the Worker saw no live device of the person we are calling. The call
// stays pending there and rings as soon as one of their devices is back.
function calleeOfflineText(name) {
  return `${name} ist gerade nicht verbunden. Es klingelt, sobald ${name} wieder online ist.`;
}
function onCalleeOffline(data) {
  const p = state.inCallWith;
  if (!state.outgoing || state.group || !p || Number(p.nr) !== Number(data?.from)) return;
  if (state.pc && state.pc.remoteDescription) return; // already answered
  ui.callStatus.textContent = calleeOfflineText(p.name);
  ui.callStatus.dataset.offline = "1";
}
function onCalleeRinging(data) {
  const p = state.inCallWith;
  if (!state.outgoing || state.group || !p || Number(p.nr) !== Number(data?.from)) return;
  if (ui.callStatus.dataset.offline !== "1") return;
  delete ui.callStatus.dataset.offline;
  ui.callStatus.textContent = `Warten auf ${p.name}…`;
}

// V1.12: Hanna's iPad stays awake while Hannafon is open (screen wake lock),
// so the display does not auto-lock and suspend the page (and its socket).
// Guests are not affected. Re-acquired when the page becomes visible again.
let wakeLock = null;
async function syncWakeLock() {
  const want =
    document.visibilityState === "visible" && !!state.identity && !!state.config &&
    isHostPerson(state.identity, state.config) && !!navigator.wakeLock;
  if (want && !wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch {
      wakeLock = null;
    }
  } else if (!want && wakeLock) {
    try { await wakeLock.release(); } catch { /* ignore */ }
    wakeLock = null;
  }
}
document.addEventListener("visibilitychange", () => { syncWakeLock(); });
document.addEventListener("pointerdown", () => { if (!wakeLock) syncWakeLock(); }, { passive: true });

function onCallTakenElsewhere() {
  if (state.outgoing || state.pc) return;
  stopRingtone();
  state.pendingFrom = null;
  state.pendingFromDevice = null;
  state.pendingOffer = null;
  show(ui.incoming, false);
  goHome();
  show(ui.takenToast, true);
  setTimeout(() => show(ui.takenToast, false), 2400);
  cleanupAfterCall();
}

function peerHandlers(peerNr) {
  return {
    onIce: (candidate) =>
      state.signaling.send({
        type: "ice",
        to: peerNr,
        toDevice: state.peerDevice,
        fromDevice: getDeviceId(),
        candidate,
      }),
    onTrack: (stream) => {
      state.remoteStream = stream;
      attachRemoteStream(ui.remoteVideo, stream);
      bindRemoteTrackEvents(stream);
      tryPlayRemote();
    },
    onState: (s) => {
      if (s === "connected") {
        ui.callStatus.textContent = "";
        // V1.09: (re)apply the 1:1 send cap once negotiated (WebKit).
        if (state.pc && !state.group) applySendCaps(state.pc, 1);
        if (state.pc && !state.group) repairSendingSoon(state.pc);
        tryPlayRemote();
      }
      if (s === "failed" || s === "disconnected") {
        ui.callStatus.textContent = "Verbindung unterbrochen";
      }
    },
  };
}


// V2.0: fetch /api/config fresh before every call / answer (2 s timeout) so the
// newest STUN/TURN servers are used; on timeout/offline keep the last known
// config. Only ICE servers (and registered list) are taken over, so no photo
// or wall work happens here.
async function refreshIceBeforeCall() {
  if (!state.code || !state.config) return;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => { try { ctrl?.abort(); } catch { /* ignore */ } }, 2000);
  try {
    const res = await fetch(`${apiOrigin()}/api/config`, {
      headers: codeHeaders(state.code, false),
      cache: "no-store",
      signal: ctrl?.signal,
    });
    if (res.status === 401) {
      if (storedIdentityNr() === 10 && !isHostSession(state.code)) {
        await handleUnauthorized(state.code);
      } else {
        reportUnauthorized(state.code);
      }
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && Array.isArray(data.iceServers) && data.iceServers.length) {
      state.config.iceServers = data.iceServers;
      state.iceRefreshedAt = Date.now();
    }
  } catch {
    /* timeout / offline: keep last known ICE servers */
  } finally {
    clearTimeout(timer);
  }
}

// ---- V2.0 iPad playback -----------------------------------------------------
const remoteAudioNodes = new Map(); // video element -> { src, gain }
let remoteWarmed = false;

function remoteVideos() {
  const list = [];
  if (ui.remoteVideo && ui.remoteVideo.srcObject && !state.group) list.push(ui.remoteVideo);
  if (state.group && ui.callGrid) list.push(...ui.callGrid.querySelectorAll("video"));
  return list.filter((v) => v && v.srcObject);
}

// Called synchronously inside the tap on Anrufen / Annehmen (user gesture).
function warmRemotePlayback() {
  remoteWarmed = true;
  const v = ui.remoteVideo;
  if (v) {
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    v.playsInline = true;
    try {
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    } catch { /* ignore */ }
  }
  // V2.0.3: unlock the separate remote audio element inside the tap.
  const a = remoteAudioEl();
  if (a) {
    try {
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    } catch { /* ignore */ }
  }
  try { sharedAudioContext?.()?.resume?.()?.catch?.(() => {}); } catch { /* ignore */ }
}

function remoteAudioEl() {
  return document.getElementById("remote-audio");
}

function stopRemoteAudioFallback(v) {
  const node = remoteAudioNodes.get(v);
  if (node) {
    try { node.src.disconnect(); } catch { /* ignore */ }
    remoteAudioNodes.delete(v);
  }
  const a = remoteAudioEl();
  if (a && (!v || v === ui.remoteVideo || state.group)) {
    try { a.pause(); } catch { /* ignore */ }
    a.srcObject = null;
  }
  for (const el of document.querySelectorAll("audio.remote-audio-tile")) {
    try { el.pause(); } catch { /* ignore */ }
    el.srcObject = null;
    el.remove();
  }
}

function routeRemoteAudioViaContext(v) {
  const stream = v.srcObject;
  if (!stream || !stream.getAudioTracks || !stream.getAudioTracks().length) return false;
  const ctx = sharedAudioContext ? sharedAudioContext() : null;
  if (!ctx) return false;
  const existing = remoteAudioNodes.get(v);
  if (existing && existing.stream === stream) return true;
  if (existing) {
    try { existing.src.disconnect(); } catch { /* ignore */ }
    remoteAudioNodes.delete(v);
  }
  try {
    const src = ctx.createMediaStreamSource(stream);
    src.connect(ctx.destination);
    remoteAudioNodes.set(v, { src, stream });
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

// V2.0.2: assign the remote stream and, when tracks are added later (audio and
// video often arrive as two "track" events), re-assign it so older WebKit
// picks up the newly added track.
function attachRemoteStream(v, stream) {
  if (!v || !stream) return;
  if (v.srcObject !== stream) v.srcObject = stream;
  else if (v._attachedTracks !== stream.getTracks().length) {
    v.srcObject = null;
    v.srcObject = stream;
  }
  v._attachedTracks = stream.getTracks().length;
}

// V2.0.3: remote sound plays through its own <audio> element, independent of
// whether the <video> element ever receives frames. On iOS a <video> whose
// video track delivers nothing (readyState 0) does not play its audio either.
function audioSinkFor(v) {
  if (v === ui.remoteVideo && !state.group) return remoteAudioEl();
  let a = v._audioSink;
  if (!a || !a.isConnected) {
    a = document.createElement("audio");
    a.className = "remote-audio-tile";
    a.autoplay = true;
    a.setAttribute("playsinline", "");
    a.setAttribute("webkit-playsinline", "");
    a.hidden = true;
    document.body.appendChild(a);
    v._audioSink = a;
  }
  return a;
}

async function playRemoteAudio(v) {
  const stream = v.srcObject;
  const tracks = stream?.getAudioTracks?.() || [];
  if (!tracks.length) return;
  const a = audioSinkFor(v);
  if (!a) return;
  let sink = a.srcObject;
  const same = sink && sink.getAudioTracks().length === tracks.length && tracks.every((t) => sink.getAudioTracks().includes(t));
  if (!same) {
    sink = new MediaStream(tracks);
    a.srcObject = sink;
  }
  a.muted = false;
  if (!a.paused && a.readyState >= 2) return;
  try {
    await a.play();
    if (remoteAudioNodes.has(v)) {
      const node = remoteAudioNodes.get(v);
      try { node.src.disconnect(); } catch { /* ignore */ }
      remoteAudioNodes.delete(v);
    }
  } catch {
    // Audio element blocked: use the unlocked AudioContext instead.
    routeRemoteAudioViaContext(v);
  }
}

async function tryPlayRemote() {
  for (const v of remoteVideos()) {
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    // Picture only; sound comes from the separate audio element.
    v.muted = true;
    playRemoteAudio(v);
    try {
      if (v.paused) await v.play();
    } catch {
      /* retried on next connected/unmute/tap */
    }
  }
}

function bindRemoteTrackEvents(stream) {
  if (!stream || stream._playbackBound) return;
  stream._playbackBound = true;
  for (const t of stream.getTracks()) {
    t.addEventListener("unmute", () => tryPlayRemote());
  }
  stream.addEventListener?.("addtrack", (ev) => {
    ev.track?.addEventListener?.("unmute", () => tryPlayRemote());
    tryPlayRemote();
  });
}

// ---------------------------------------------------------------------------
// V2.0.2 call diagnostics: a few compact WebRTC statistics per call are sent
// to the Worker (POST /api/diag) so problems on devices we cannot inspect
// (Hanna's iPad) become visible. No images, no SDP, no addresses, no secrets.
const diag = { notes: [], errors: [], sent: 0, timers: [], started: 0, endedAt: 0, call: "" };

function diagNotesForReport() {
  const extra = [`gum:${gumCallCount()}`].concat(cameraLog().slice(-8));
  return diag.notes.concat(extra).slice(0, 24).map((x) => String(x).slice(0, 70));
}

function diagNote(note) {
  if (diag.notes.length < 12 && !diag.notes.includes(note)) diag.notes.push(String(note).slice(0, 60));
}
window.addEventListener("error", (ev) => {
  if (diag.errors.length < 6) diag.errors.push(String(ev?.message || "error").slice(0, 120));
});
window.addEventListener("unhandledrejection", (ev) => {
  const r = ev?.reason;
  if (diag.errors.length < 6) diag.errors.push(("rejection: " + (r?.name ? r.name + " " : "") + (r?.message || r || "")).slice(0, 120));
});

function diagPeers() {
  const list = [];
  const g = state.group;
  if (g) {
    for (const p of g.peers.values()) if (p.pc) list.push(p.pc);
  } else if (state.pc) list.push(state.pc);
  return [...new Set(list)];
}

function mediaElementInfo(v) {
  if (!v) return null;
  const tracks = v.srcObject?.getTracks?.() || [];
  return {
    paused: !!v.paused,
    muted: !!v.muted,
    rs: v.readyState,
    w: v.videoWidth || 0,
    tracks: tracks.map((t) => t.kind[0] + ":" + t.readyState + (t.muted ? ":m" : "")).join(","),
  };
}

async function collectDiag(event) {
  // Read synchronous state first: the call may be torn down while stats load.
  const local = state.localStream ? state.localStream.getTracks().map((t) => t.kind[0] + ":" + t.readyState + (t.enabled ? "" : ":off") + (t.muted ? ":m" : "")).join(",") : "";
  const remote = mediaElementInfo(ui.remoteVideo);
  const outgoing = !!state.outgoing;
  const group = !!state.group;
  const elapsed = diag.started ? Math.round((Date.now() - diag.started) / 1000) : diag.endedAt;
  const pcs = diagPeers().slice(0, 3);
  const peers = [];
  for (const pc of pcs) peers.push(await summarizePeer(pc));
  const ua = navigator.userAgent || "";
  const device = /iPad|Macintosh.*Mobile/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ? "ipad" : /iPhone/.test(ua) ? "iphone" : /Android/.test(ua) ? "android" : "desktop";
  return {
    event,
    version: VERSION,
    person: Number(state.identity?.nr) || 0,
    role: state.identity && state.config && isHostPerson(state.identity, state.config) ? "host" : "guest",
    device,
    standalone: isStandaloneApp(),
    outgoing,
    group,
    call: diag.call,
    t: elapsed || 0,
    local,
    peers,
    remote,
    notes: diagNotesForReport(),
    errors: diag.errors.slice(),
  };
}

async function sendDiag(event) {
  if (!state.code || !state.identity) return;
  try {
    const payload = await collectDiag(event);
    diag.sent++;
    await postDiag(state.code, payload);
  } catch {
    /* diagnostics must never disturb a call */
  }
}

function startCallDiag() {
  for (const t of diag.timers) clearTimeout(t);
  diag.timers = [];
  diag.notes = [];
  diag.sent = 0;
  diag.started = Date.now();
  diag.call = String(state.callId || state.group?.id || "").slice(-8);
  diag.timers.push(setTimeout(() => sendDiag("call-6s"), 6000));
  diag.timers.push(setTimeout(() => sendDiag("call-20s"), 20000));
}

async function finishCallDiag() {
  for (const t of diag.timers) clearTimeout(t);
  diag.timers = [];
  if (!diag.started) return;
  diag.endedAt = Math.round((Date.now() - diag.started) / 1000);
  diag.started = 0;
  // Only report calls that actually created a connection.
  if (diagPeers().length) await sendDiag("call-end");
}

// After "connected": if we send nothing although our tracks should be live,
// repair the senders once and note it.
function repairSendingSoon(pc) {
  if (!pc || pc._repairScheduled) return;
  pc._repairScheduled = true;
  setTimeout(async () => {
    try {
      if (pc.connectionState === "closed" || !state.localStream) return;
      const before = await summarizePeer(pc);
      const sentAudio = before?.send?.audio?.p || 0;
      const sentVideo = before?.send?.video?.f || before?.send?.video?.p || 0;
      const r = await ensureSending(pc, state.localStream);
      if (r.repaired.length) diagNote("repair:" + r.repaired.join("+"));
      if (!sentAudio || !sentVideo) {
        diagNote("no-send:" + (sentAudio ? "" : "a") + (sentVideo ? "" : "v"));
        if (!streamIsLive(state.localStream)) {
          diagNote("local-ended-during-call");
          await recoverCamera("repair");
        }
      }
    } catch (e) {
      diagNote("repair-error:" + (e?.name || "error"));
    }
  }, 4000);
}

// V2.0.2: always start a call with live microphone and camera tracks. If a
// previous stream survived or iOS ended the tracks (background, several
// calls), get fresh ones instead of attaching ended tracks.
// V2.0.3: start the single camera stream synchronously (user gesture), before
// any network await. Resolves to the stream; errors are kept for the caller.
function startCameraForCall() {
  diag.callStartedAt = Date.now();
  const p = getLocalStream().then((stream) => {
    if (!videoTrackLive(stream)) {
      diagNote("local-video-not-live");
      showCameraHint(true);
      // Track already ended when handed to us: try once more shortly after.
      setTimeout(() => { if (!videoTrackLive(state.localStream)) recoverCamera("initial"); }, 500);
    } else {
      showCameraHint(false);
    }
    if (!stream.getAudioTracks().some((t) => t.readyState === "live")) diagNote("local-audio-not-live");
    watchLocalVideo(stream);
    return stream;
  });
  p.catch((err) => diagNote("gum-error:" + (err?.name || "error")));
  return p;
}

function showCameraHint(on) {
  const el = document.getElementById("camera-hint");
  if (!el) return;
  el.hidden = !on;
  el.classList.toggle("hidden", !on);
}

let watchedVideo = null;
function watchLocalVideo(stream) {
  const track = stream?.getVideoTracks?.()[0];
  if (!track || track === watchedVideo) return;
  watchedVideo = track;
  track.addEventListener("ended", () => {
    const rel = diag.callStartedAt ? ((Date.now() - diag.callStartedAt) / 1000).toFixed(1) : "?";
    diagNote(`video-ended@${rel}s`);
    if (state.inCallWith || state.group || state.outgoing) recoverCamera("ended");
  });
}

let recovering = false;
async function recoverCamera(why) {
  if (recovering) return;
  if (!(state.inCallWith || state.group || state.outgoing)) return;
  recovering = true;
  try {
    diagNote("reacquire:" + why);
    const fresh = await reacquireCamera();
    if (!(state.inCallWith || state.group || state.outgoing)) {
      releaseLocalStream();
      return;
    }
    state.localStream = fresh;
    ui.localVideo.srcObject = fresh;
    watchLocalVideo(fresh);
    for (const pc of diagPeers()) await ensureSending(pc, fresh);
    const ok = videoTrackLive(fresh);
    diagNote(ok ? "reacquire-ok" : "reacquire-no-video");
    showCameraHint(!ok);
  } catch (err) {
    diagNote("reacquire-error:" + (err?.name || "error"));
    showCameraHint(true);
  } finally {
    recovering = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (!(state.inCallWith || state.group) || !state.localStream) return;
  if (!videoTrackLive(state.localStream)) recoverCamera("visible");
});

// track.stop() (and some iPadOS camera losses) do not fire "ended", so check
// the camera every 2 s while a call is running.
setInterval(() => {
  if (!(state.inCallWith || state.group) || !state.localStream) return;
  if (document.visibilityState !== "visible") return;
  if (!videoTrackLive(state.localStream)) {
    diagNote("video-dead-poll");
    recoverCamera("poll");
  }
}, 2000);

async function startCall(person) {
  if (!state.identity || !person) return;
  if (isHostPerson(state.identity, state.config)) {
    if (!person.callable || isHostPerson(person, state.config)) return;
  } else if (!isHostPerson(person, state.config)) {
    return; // receivers only call the host
  }
  // V1.06: that person is calling us right now: answer instead of calling back.
  if (state.pendingFrom && Number(state.pendingFrom.nr) === Number(person.nr) && state.pendingOffer) {
    acceptIncoming();
    return;
  }
  // Opened from their call notification and the offer is still on its way:
  // fetch it again instead of ringing them back.
  if (expectingFrom(person.nr)) {
    state.signaling.reconnect();
    return;
  }
  hangup(false);
  // V2.0.3: start the camera request inside the tap, before any await
  // (/api/config), as V1.12 did.
  const cameraReady = startCameraForCall();
  await refreshIceBeforeCall();
  state.inCallWith = person;
  state.outgoing = true;
  state.callId = (crypto.randomUUID && crypto.randomUUID()) || `c-${Date.now()}`;
  state.peerDevice = null;
  showScreen("call");
  ui.callStatus.textContent = `Warten auf ${person.name}…`;
  delete ui.callStatus.dataset.offline;
  try {
    state.localStream = await cameraReady;
    ui.localVideo.srcObject = state.localStream;
    state.pc = createPeer(state.config.iceServers, state.localStream, peerHandlers(person.nr));
    await ensureSending(state.pc, state.localStream);
    const offer = await state.pc.createOffer();
    await state.pc.setLocalDescription(offer);
    applySendCaps(state.pc, 1);
    state.signaling.send({
      type: "call",
      to: person.nr,
      fromDevice: getDeviceId(),
      fromName: state.identity.name,
      callId: state.callId,
      sdp: state.pc.localDescription,
    });
  } catch (err) {
    ui.callStatus.textContent = "Kamera oder Mikrofon nicht verfügbar";
    diagNote("call-setup-error:" + (err?.name || "error"));
    if (err && /NotAllowed|NotFound|NotReadable|Overconstrained|Abort|Security/.test(err.name || "")) showCameraHint(true);
  }
}

function onRemoteCall(data) {
  // V1.09: nothing interrupts a running group call.
  if (state.group) return;
  if (state.inCallWith && !state.outgoing) return;
  if (!data?.sdp) return;
  const from = personByNr(data.from);
  // Same offer again (replay after reconnect): keep the screen, add any ICE.
  if (state.pendingFrom && from && Number(state.pendingFrom.nr) === Number(from.nr) &&
      data.callId && data.callId === state.pendingCallId && !ui.incoming.hidden) {
    for (const c of data.ice || []) queuePendingIce(c);
    endExpectIncoming();
    return;
  }
  // We were calling them ourselves (glare / callback): drop our own outgoing
  // attempt silently (no hangup to them) and take their call instead.
  if (state.outgoing && state.inCallWith && from && Number(state.inCallWith.nr) === Number(from.nr)) {
    dropLocalCall();
  }
  endExpectIncoming();
  state.pendingOffer = data.sdp;
  state.pendingFrom = from;
  state.pendingFromDevice = data.fromDevice || null;
  state.pendingCallId = data.callId || null;
  state.pendingIce = [];
  for (const c of data.ice || []) queuePendingIce(c);
  ui.incomingTitle.textContent = `${from?.name || "Jemand"} ruft an`;
  // V1.09: group call: remember the group and name the other invitees.
  state.pendingGroup = data.group && data.group.id ? data.group : null;
  const others = (state.pendingGroup?.members || [])
    .map(Number)
    .filter((nr) => nr && nr !== Number(state.identity?.nr) && nr !== Number(from?.nr))
    .map((nr) => personByNr(nr)?.name)
    .filter(Boolean);
  ui.incomingSub.textContent = others.length ? `mit ${joinNames(others)}` : "";
  show(ui.incomingSub, others.length > 0);
  show(ui.zoomCard, false);
  // When Hanna calls, show her app-icon portrait on cream — never a zoom of the family photo.
  const fromHost = !!(from && isHostPerson(from, state.config));
  state.incomingShowHostIcon = fromHost;
  if (fromHost) {
    if (state.zoomed) unzoom();
    paintIncomingHostPortrait(from);
    showScreen("incoming");
  } else {
    showScreen("incoming");
    applyStageLayout();
    if (from) {
      state.zoomed = from;
      applyZoom(from);
    }
  }
  beginIncomingRing();
}

function updateRingHint() {
  // Hint only when nothing is audible (iOS refused both the ringtone file and
  // the Web Audio fallback, e.g. no tap since launch).
  const locked = !isRingAudible();
  ui.incoming?.classList.toggle("is-waiting-audio", locked && !ui.incoming.hidden);
  show(ui.ringHint, locked && !ui.incoming.hidden);
}

async function beginIncomingRing() {
  await startRingtone();
  updateRingHint();
}

async function onRemoteAnswer(data) {
  if (state.group) {
    await onGroupAnswer(data);
    return;
  }
  if (!state.pc || !data.sdp) return;
  await state.pc.setRemoteDescription(data.sdp);
  await flushIce(state.pc);
}

function queuePendingIce(c) {
  if (!c) return;
  state.pendingIce = state.pendingIce || [];
  if (state.pendingIce.length < 60) state.pendingIce.push(c);
}

// Tear down our own outgoing attempt without telling the other side.
function dropLocalCall() {
  stopRingtone();
  closePeer(state.pc);
  state.pc = null;
  releaseLocalStream();
  state.localStream = null;
  ui.localVideo.srcObject = null;
  state.inCallWith = null;
  state.outgoing = false;
  state.callId = null;
  state.peerDevice = null;
}

async function onRemoteIce(data) {
  if (state.group) {
    const p = groupPeer(data.from);
    if (p?.pc && data.candidate) await addIce(p.pc, data.candidate);
    return;
  }
  // V1.06: before Annehmen there is no peer yet; keep the caller's candidates.
  if (!state.pc && data.candidate && state.pendingFrom && Number(data.from) === Number(state.pendingFrom.nr)) {
    queuePendingIce(data.candidate);
    return;
  }
  if (state.pc && data.candidate) await addIce(state.pc, data.candidate);
}

ui.btnAccept.addEventListener("click", () => {
  warmRemotePlayback();
  acceptIncoming();
});

async function acceptIncoming() {
  stopRingtone();
  show(ui.ringHint, false);
  ui.incoming?.classList.remove("is-waiting-audio");
  // V2.0.3: camera request starts in the "Annehmen" tap, before /api/config.
  const cameraReady = startCameraForCall();
  await refreshIceBeforeCall();
  const from = state.pendingFrom;
  const offer = state.pendingOffer;
  if (!from || !offer) {
    releaseLocalStream();
    return;
  }
  state.inCallWith = from;
  state.outgoing = false;
  state.incomingShowHostIcon = false;
  // V1.09: joining a group call (Hanna plus others, mesh).
  const grp = state.pendingGroup;
  state.pendingGroup = null;
  if (grp) {
    state.group = {
      id: grp.id,
      isHost: false,
      hostNr: Number(from.nr),
      peers: new Map(),
      ready: false,
      waiters: [],
      iceWait: new Map(),
    };
    ensureGroupPeer(from.nr, { status: "joined", device: state.pendingFromDevice || null });
  }
  showScreen("call");
  renderGrid();
  ui.callStatus.textContent = "Verbinden…";
  try {
    state.localStream = await cameraReady;
    ui.localVideo.srcObject = state.localStream;
    const g = state.group && grp && state.group.id === grp.id ? state.group : null;
    state.pc = createPeer(
      state.config.iceServers,
      state.localStream,
      g ? groupPeerHandlers(from.nr) : peerHandlers(from.nr)
    );
    if (g) groupPeer(from.nr).pc = state.pc;
    await state.pc.setRemoteDescription(offer);
    for (const c of state.pendingIce || []) await addIce(state.pc, c);
    state.pendingIce = [];
    await flushIce(state.pc);
    await ensureSending(state.pc, state.localStream);
    const answer = await state.pc.createAnswer();
    await state.pc.setLocalDescription(answer);
    applySendCaps(state.pc, g ? groupRemoteCount() : 1);
    state.signaling.send({
      type: "answer",
      to: from.nr,
      toDevice: state.pendingFromDevice,
      fromDevice: getDeviceId(),
      callId: state.pendingCallId || undefined,
      sdp: state.pc.localDescription,
    });
    state.peerDevice = state.pendingFromDevice;
    if (g && state.group === g) {
      g.ready = true;
      const waiting = g.waiters.splice(0);
      for (const fn of waiting) fn();
    }
  } catch (err) {
    ui.callStatus.textContent = "Kamera oder Mikrofon nicht verfügbar";
    diagNote("call-setup-error:" + (err?.name || "error"));
    if (err && /NotAllowed|NotFound|NotReadable|Overconstrained|Abort|Security/.test(err.name || "")) showCameraHint(true);
  }
}

// V2.0.2: after any call end (hangup, remote hangup, decline, taken elsewhere)
// make sure no leftover call layer, sheet or pointer capture can block taps on
// the standby screen, e.g. Einstellungen → "Mein Foto ändern".
function cleanupAfterCall() {
  if (state.inCallWith || state.group || state.pendingFrom) return;
  for (const el of [ui.call, ui.incoming]) {
    if (el && !el.hidden) {
      el.hidden = true;
      el.classList.add("hidden");
      diagNote("cleanup:" + el.id);
    }
  }
  ui.incoming?.classList.remove("is-waiting-audio");
  document.getElementById("app")?.classList.remove("is-in-call");
  try {
    for (const v of [ui.remoteVideo, ui.localVideo, ...(ui.callGrid ? ui.callGrid.querySelectorAll("video") : [])]) {
      if (v && v.srcObject && !state.localStream) v.srcObject = null;
    }
  } catch { /* ignore */ }
  stopRingtone();
}

ui.btnDecline.addEventListener("click", () => {
  stopRingtone();
  show(ui.ringHint, false);
  ui.incoming?.classList.remove("is-waiting-audio");
  if (state.pendingFrom) {
    state.signaling.send({ type: "reject", to: state.pendingFrom.nr, callId: state.pendingCallId || undefined });
  }
  state.pendingGroup = null;
  state.pendingFrom = null;
  state.pendingOffer = null;
  state.pendingCallId = null;
  state.pendingIce = [];
  goHome();
  cleanupAfterCall();
});

ui.btnHangup.addEventListener("click", () => hangup(false));

function hangup(remote) {
  // V2.0.3: remember whether a call was actually running. Starting a new call
  // calls hangup(false) first; when nothing was running, a camera stream that
  // the permission prime just opened for this very tap must not be stopped
  // and reopened.
  const hadCall = !!(state.inCallWith || state.group || state.localStream || state.pc || state.outgoing);
  stopRingtone();
  const g = state.group;
  if (!remote && g) {
    // V1.09: Hanna ends the whole group call (ringing ones get a hangup too,
    // which the Worker records as missed). A guest only leaves: hangup to
    // Hanna, peer-leave to everyone else.
    if (g.isHost) {
      for (const p of g.peers.values()) {
        state.signaling.send({ type: "hangup", to: p.nr, fromDevice: getDeviceId(), callId: g.id });
      }
    } else {
      state.signaling.send({ type: "hangup", to: g.hostNr, fromDevice: getDeviceId(), callId: g.id });
      for (const p of g.peers.values()) {
        if (p.nr === g.hostNr) continue;
        state.signaling.send({ type: "peer-leave", to: p.nr, toDevice: p.device || undefined, groupId: g.id });
      }
    }
  } else if (!remote && state.inCallWith) {
    state.signaling.send({ type: "hangup", to: state.inCallWith.nr, fromDevice: getDeviceId() });
  }
  if (g) {
    for (const p of g.peers.values()) {
      clearTimeout(p.ring);
      if (p.pc !== state.pc) closePeer(p.pc);
    }
  }
  state.group = null;
  state.pendingGroup = null;
  renderGrid();
  show(ui.incomingSub, false);
  // Diagnostics read the connections before they are closed (fire and forget).
  const diagDone = finishCallDiag();
  closePeer(state.pc);
  state.pc = null;
  if (hadCall) releaseLocalStream();
  showCameraHint(false);
  state.localStream = null;
  state.remoteStream = null;
  ui.localVideo.srcObject = null;
  ui.remoteVideo.srcObject = null;
  stopRemoteAudioFallback(ui.remoteVideo);
  state.inCallWith = null;
  state.outgoing = false;
  state.pendingFrom = null;
  state.pendingFromDevice = null;
  state.pendingOffer = null;
  state.pendingCallId = null;
  state.pendingIce = [];
  state.peerDevice = null;
  state.callId = null;
  if (state.identity && state.config) goHome();
  cleanupAfterCall();
  void diagDone;
}

// ---------------------------------------------------------------------------
// V1.09 group calls (Hanna + up to three others, mesh, STUN only)
//
// Signalling:
// - Hanna sends a normal "call" (with group: { id, members }) to every
//   invitee, one RTCPeerConnection each. Ringing, push, replay, taken and
//   missed work exactly like a 1:1 call, per person.
// - When an invitee answers, Hanna tells every guest already in the call
//   ("peer-join"). The EXISTING guest offers to the newcomer ("peer-offer" →
//   "peer-answer", "peer-ice"), so each pair negotiates once, no glare.
// - Hanna broadcasts the roster ("group-state": ringing / joined) so every
//   guest shows the same tiles. A guest leaving sends "hangup" to Hanna and
//   "peer-leave" to the others; Hanna's Auflegen hangs up on everyone.
const GROUP_MAX_OTHERS = 3;
let groupRingMs = 60000; // unanswered invitee: tile goes, Worker counts a missed call

function joinNames(names) {
  const n = (names || []).filter(Boolean);
  if (n.length <= 1) return n[0] || "";
  return `${n.slice(0, -1).join(", ")} und ${n[n.length - 1]}`;
}

function canSelect(person) {
  return !!(
    person && isTappable(person) && person.callable && !isHostPerson(person, state.config) &&
    (state.mode !== "host" || isPersonRegistered(person.nr))
  );
}

// ---- select mode on the photo ----------------------------------------------
function enterSelectMode(first) {
  if (state.mode !== "host" || !canSelect(first)) return;
  state.select = { nrs: [Number(first.nr)] };
  document.getElementById("app").classList.add("is-selecting");
  unzoom();
  setGreeting();
  renderSelection();
}

function renderSelection() {
  const sel = state.select;
  show(ui.selectBar, !!sel);
  if (!sel) return;
  const names = sel.nrs.map((nr) => personByNr(nr)?.name || "");
  ui.btnGroupCallLabel.textContent = `${joinNames(names)} anrufen`;
  ui.btnGroupCall.dataset.nrs = sel.nrs.join(",");
  layoutHits();
  updateCornerButtons();
}

function toggleSelect(person) {
  const sel = state.select;
  if (!sel || !canSelect(person)) return;
  const nr = Number(person.nr);
  const i = sel.nrs.indexOf(nr);
  if (i >= 0) {
    if (sel.nrs.length > 1) sel.nrs.splice(i, 1); // at least one stays chosen
  } else if (sel.nrs.length >= GROUP_MAX_OTHERS) {
    showSelectHint("Höchstens drei Personen auf einmal.");
    return;
  } else {
    sel.nrs.push(nr);
  }
  show(ui.selectHint, false);
  renderSelection();
}

let selectHintTimer = null;
function showSelectHint(text) {
  ui.selectHint.textContent = text;
  show(ui.selectHint, true);
  clearTimeout(selectHintTimer);
  selectHintTimer = setTimeout(() => show(ui.selectHint, false), 2600);
}

// Leave select mode without touching the rest of the screen.
function clearSelectMode() {
  if (!state.select) return false;
  state.select = null;
  document.getElementById("app").classList.remove("is-selecting");
  show(ui.selectBar, false);
  show(ui.selectHint, false);
  return true;
}

function exitSelectMode() {
  if (!clearSelectMode()) return;
  setGreeting();
  layoutHits();
  updateCornerButtons();
}

function startFromSelection() {
  const sel = state.select;
  if (!sel || !sel.nrs.length) return;
  const people = sel.nrs.map(personByNr).filter(canSelect);
  exitSelectMode();
  if (people.length === 1) startCall(people[0]); // one person: the familiar 1:1 call
  else if (people.length > 1) startGroupCall(people);
}

// ---- call state ----------------------------------------------------------------
function groupPeer(nr) {
  return state.group?.peers.get(Number(nr)) || null;
}

function ensureGroupPeer(nr, { status = "joined", device = null } = {}) {
  const g = state.group;
  if (!g) return null;
  const key = Number(nr);
  let p = g.peers.get(key);
  if (!p) {
    p = { nr: key, status, device, pc: null, stream: null, ring: null, conn: "" };
    g.peers.set(key, p);
  } else if (device && !p.device) {
    p.device = device;
  }
  return p;
}

// Everyone else in the call (ringing included): sets the per-stream cap.
function groupRemoteCount() {
  return state.group ? Math.max(1, state.group.peers.size) : 1;
}

function applyGroupCaps() {
  const g = state.group;
  if (!g) return;
  const n = groupRemoteCount();
  for (const p of g.peers.values()) if (p.pc) applySendCaps(p.pc, n);
}

function groupPeerHandlers(nr) {
  const peerNr = Number(nr);
  return {
    onIce: (candidate) => {
      const g = state.group;
      if (!g) return;
      const p = groupPeer(peerNr);
      // Hanna <-> guest ICE uses the normal "ice" (kept with the ringing offer
      // for push replay); guest <-> guest uses "peer-ice".
      const viaCall = g.isHost || peerNr === Number(g.hostNr);
      state.signaling.send({
        type: viaCall ? "ice" : "peer-ice",
        to: peerNr,
        toDevice: p?.device || undefined,
        fromDevice: getDeviceId(),
        groupId: g.id,
        candidate,
      });
    },
    onTrack: (stream) => {
      const p = groupPeer(peerNr);
      if (!p) return;
      p.stream = stream;
      renderGrid();
      bindRemoteTrackEvents(stream);
      tryPlayRemote();
    },
    onState: (s) => {
      const p = groupPeer(peerNr);
      if (!p) return;
      p.conn = s;
      if (s === "connected") {
        ui.callStatus.textContent = "";
        applySendCaps(p.pc, groupRemoteCount());
        repairSendingSoon(p.pc);
        tryPlayRemote();
      }
    },
  };
}

async function startGroupCall(people) {
  if (!state.identity || !isHostPerson(state.identity, state.config)) return;
  const list = (people || []).filter(canSelect).slice(0, GROUP_MAX_OTHERS);
  if (list.length < 2) {
    if (list[0]) startCall(list[0]);
    return;
  }
  hangup(false);
  const cameraReady = startCameraForCall();
  await refreshIceBeforeCall();
  const id = (crypto.randomUUID && crypto.randomUUID()) || `g-${Date.now()}`;
  const members = list.map((p) => Number(p.nr));
  const g = {
    id,
    isHost: true,
    hostNr: Number(state.identity.nr),
    peers: new Map(),
    ready: true,
    waiters: [],
    iceWait: new Map(),
  };
  state.group = g;
  state.callId = id;
  state.inCallWith = list[0];
  state.outgoing = true;
  state.peerDevice = null;
  for (const nr of members) ensureGroupPeer(nr, { status: "ringing" });
  showScreen("call");
  ui.callStatus.textContent = "";
  renderGrid();
  try {
    const stream = await cameraReady;
    if (state.group !== g) {
      releaseLocalStream();
      return;
    }
    state.localStream = stream;
    ui.localVideo.srcObject = stream;
    for (const nr of members) {
      const p = groupPeer(nr);
      if (!p || state.group !== g) continue;
      p.pc = createPeer(state.config.iceServers, stream, groupPeerHandlers(nr));
      await ensureSending(p.pc, stream);
      const offer = await p.pc.createOffer();
      await p.pc.setLocalDescription(offer);
      applySendCaps(p.pc, members.length);
      state.signaling.send({
        type: "call",
        to: nr,
        fromDevice: getDeviceId(),
        fromName: state.identity.name,
        callId: id,
        group: { id, members },
        sdp: p.pc.localDescription,
      });
      p.ring = setTimeout(() => onGroupRingTimeout(g, nr), groupRingMs);
    }
  } catch (err) {
    ui.callStatus.textContent = "Kamera oder Mikrofon nicht verfügbar";
    diagNote("call-setup-error:" + (err?.name || "error"));
    if (err && /NotAllowed|NotFound|NotReadable|Overconstrained|Abort|Security/.test(err.name || "")) showCameraHint(true);
  }
}

function onGroupRingTimeout(g, nr) {
  if (state.group !== g) return;
  const p = groupPeer(nr);
  if (!p || p.status !== "ringing") return;
  // The hangup ends the ring on all of that person's devices; the Worker
  // records it as missed (nobody declined).
  groupDropPeer(nr, { sendHangup: true });
}

// Remove one person from the call (declined, timed out, left).
function groupDropPeer(nr, { sendHangup = false } = {}) {
  const g = state.group;
  if (!g) return;
  const key = Number(nr);
  const p = g.peers.get(key);
  if (!p) return;
  clearTimeout(p.ring);
  if (sendHangup) {
    state.signaling.send({ type: "hangup", to: key, fromDevice: getDeviceId(), callId: g.id });
  }
  if (p.pc !== state.pc || g.isHost) closePeer(p.pc);
  g.peers.delete(key);
  g.iceWait.delete(key);
  if (g.isHost) {
    if (!g.peers.size) {
      hangup(true); // nobody left
      return;
    }
    broadcastGroupState();
  } else if (key === Number(g.hostNr)) {
    hangup(true);
    return;
  }
  applyGroupCaps();
  renderGrid();
}

function groupRoster() {
  return [...(state.group?.peers.values() || [])].map((p) => ({ nr: p.nr, state: p.status }));
}

function broadcastGroupState() {
  const g = state.group;
  if (!g?.isHost) return;
  const members = groupRoster();
  for (const p of g.peers.values()) {
    if (p.status !== "joined") continue;
    state.signaling.send({ type: "group-state", to: p.nr, toDevice: p.device || undefined, groupId: g.id, members });
  }
}

// Hanna: an invitee answered.
async function onGroupAnswer(data) {
  const g = state.group;
  if (!g?.isHost || !data?.sdp) return;
  const p = groupPeer(data.from);
  if (!p || !p.pc || p.status === "joined") return;
  clearTimeout(p.ring);
  p.status = "joined";
  p.device = data.fromDevice || null;
  const before = [...g.peers.values()].filter((q) => q.status === "joined" && q.nr !== p.nr);
  try {
    await p.pc.setRemoteDescription(data.sdp);
    await flushIce(p.pc);
  } catch {
    /* connection state shows it */
  }
  if (state.group !== g) return;
  // Mesh: guests already in the call connect to the newcomer.
  for (const q of before) {
    state.signaling.send({
      type: "peer-join",
      to: q.nr,
      toDevice: q.device || undefined,
      groupId: g.id,
      nr: p.nr,
      device: p.device || undefined,
    });
  }
  broadcastGroupState();
  applyGroupCaps();
  renderGrid();
}

function onRemoteHangup(data) {
  const g = state.group;
  if (!g) {
    hangup(true);
    return;
  }
  const from = Number(data?.from);
  if (!g.isHost && from === Number(g.hostNr)) {
    hangup(true); // Hanna ended the group call
    return;
  }
  if (g.peers.has(from)) groupDropPeer(from);
}

// Worker: every device of that person declined. Group: drop the tile and end
// the ring (no missed call, she noticed). 1:1 keeps waiting as before.
function onRemoteDeclined(data) {
  const g = state.group;
  if (!g?.isHost) return;
  const p = groupPeer(data?.from);
  if (p && p.status === "ringing") groupDropPeer(p.nr, { sendHangup: true });
}

function groupMsgOk(data) {
  const g = state.group;
  return !!(g && !g.isHost && data && data.groupId === g.id && Number(data.from) !== Number(state.identity?.nr));
}

function drainGroupIce(nr) {
  const g = state.group;
  const p = groupPeer(nr);
  if (!g || !p?.pc) return;
  const list = g.iceWait.get(Number(nr)) || [];
  g.iceWait.delete(Number(nr));
  for (const c of list) addIce(p.pc, c);
}

// Existing guest: Hanna says someone new joined → offer to them.
async function onPeerJoin(data) {
  if (!groupMsgOk(data)) return;
  const g = state.group;
  if (Number(data.from) !== Number(g.hostNr)) return;
  if (!g.ready) {
    g.waiters.push(() => onPeerJoin(data));
    return;
  }
  const nr = Number(data.nr);
  if (!nr || nr === Number(state.identity?.nr) || nr === Number(g.hostNr)) return;
  const p = ensureGroupPeer(nr, { status: "joined", device: data.device || null });
  if (data.device) p.device = data.device;
  p.status = "joined";
  if (p.pc) return;
  p.pc = createPeer(state.config.iceServers, state.localStream, groupPeerHandlers(nr));
  drainGroupIce(nr);
  renderGrid();
  try {
    await ensureSending(p.pc, state.localStream);
    const offer = await p.pc.createOffer();
    await p.pc.setLocalDescription(offer);
    applyGroupCaps();
    state.signaling.send({
      type: "peer-offer",
      to: nr,
      toDevice: p.device || undefined,
      fromDevice: getDeviceId(),
      groupId: g.id,
      sdp: p.pc.localDescription,
    });
  } catch {
    /* tile stays black with the name */
  }
}

// Newcomer: an existing guest offers.
async function onPeerOffer(data) {
  if (!groupMsgOk(data) || !data.sdp) return;
  const g = state.group;
  if (!g.ready) {
    g.waiters.push(() => onPeerOffer(data));
    return;
  }
  const nr = Number(data.from);
  if (nr === Number(g.hostNr)) return;
  const p = ensureGroupPeer(nr, { status: "joined", device: data.fromDevice || null });
  if (data.fromDevice) p.device = data.fromDevice;
  p.status = "joined";
  if (p.pc) closePeer(p.pc);
  p.pc = createPeer(state.config.iceServers, state.localStream, groupPeerHandlers(nr));
  renderGrid();
  try {
    await p.pc.setRemoteDescription(data.sdp);
    drainGroupIce(nr);
    await flushIce(p.pc);
    await ensureSending(p.pc, state.localStream);
    const answer = await p.pc.createAnswer();
    await p.pc.setLocalDescription(answer);
    applyGroupCaps();
    state.signaling.send({
      type: "peer-answer",
      to: nr,
      toDevice: p.device || undefined,
      fromDevice: getDeviceId(),
      groupId: g.id,
      sdp: p.pc.localDescription,
    });
  } catch {
    /* tile stays black with the name */
  }
}

async function onPeerAnswer(data) {
  if (!groupMsgOk(data) || !data.sdp) return;
  const p = groupPeer(data.from);
  if (!p?.pc || p.pc.signalingState !== "have-local-offer") return;
  try {
    await p.pc.setRemoteDescription(data.sdp);
    await flushIce(p.pc);
  } catch {
    /* ignore */
  }
}

function onPeerIce(data) {
  if (!groupMsgOk(data) || !data.candidate) return;
  const g = state.group;
  const p = groupPeer(data.from);
  if (p?.pc) {
    addIce(p.pc, data.candidate);
    return;
  }
  const key = Number(data.from);
  const list = g.iceWait.get(key) || [];
  if (list.length < 60) list.push(data.candidate);
  g.iceWait.set(key, list);
}

function onPeerLeave(data) {
  if (!groupMsgOk(data)) return;
  const nr = Number(data.from);
  if (nr === Number(state.group.hostNr)) return;
  groupDropPeer(nr);
}

// Guests: Hanna's roster (who rings, who is in). Anyone missing is gone.
function onGroupState(data) {
  if (!groupMsgOk(data)) return;
  const g = state.group;
  if (Number(data.from) !== Number(g.hostNr)) return;
  const me = Number(state.identity?.nr);
  const listed = new Set();
  for (const m of data.members || []) {
    const nr = Number(m.nr);
    if (!nr || nr === me || nr === Number(g.hostNr)) continue;
    listed.add(nr);
    const p = ensureGroupPeer(nr, { status: m.state === "joined" ? "joined" : "ringing" });
    if (m.state === "joined") p.status = "joined";
  }
  for (const p of [...g.peers.values()]) {
    if (p.nr !== Number(g.hostNr) && !listed.has(p.nr)) groupDropPeer(p.nr);
  }
  if (state.group !== g) return;
  applyGroupCaps();
  renderGrid();
}

// ---- in-call grid ------------------------------------------------------------
function makeTile(p) {
  const person = personByNr(p.nr);
  const name = person?.name || "";
  const tile = document.createElement("div");
  tile.className = "tile";
  tile.dataset.nr = String(p.nr);
  const label = document.createElement("p");
  label.className = "tile-name";
  label.textContent = name;
  if (p.status === "ringing") {
    tile.dataset.kind = "ringing";
    tile.classList.add("is-ringing");
    const av = document.createElement("span");
    av.className = "tile-avatar";
    av.textContent = String(name || "?").trim().charAt(0).toUpperCase();
    av.style.background = AVATAR_TINTS[Number(p.nr) % AVATAR_TINTS.length];
    const ring = document.createElement("p");
    ring.className = "tile-ring";
    ring.textContent = "klingelt…";
    tile.append(av, label, ring);
  } else {
    tile.dataset.kind = "video";
    const v = document.createElement("video");
    v.autoplay = true;
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    tile.append(v, label);
  }
  return tile;
}

function renderGrid() {
  const grid = ui.callGrid;
  if (!grid) return;
  const g = state.group;
  if (!g) {
    for (const v of grid.querySelectorAll("video")) v.srcObject = null;
    grid.innerHTML = "";
    show(grid, false);
    ui.call.classList.remove("is-group");
    return;
  }
  ui.call.classList.add("is-group");
  show(grid, true);
  const peers = [...g.peers.values()];
  const want = new Set(peers.map((p) => String(p.nr)));
  for (const t of [...grid.children]) {
    if (!want.has(t.dataset.nr)) {
      const v = t.querySelector("video");
      if (v) v.srcObject = null;
      t.remove();
    }
  }
  peers.forEach((p, i) => {
    let tile = grid.querySelector(`.tile[data-nr="${p.nr}"]`);
    const kind = p.status === "ringing" ? "ringing" : "video";
    if (tile && tile.dataset.kind !== kind) {
      tile.remove();
      tile = null;
    }
    if (!tile) tile = makeTile(p);
    if (grid.children[i] !== tile) grid.insertBefore(tile, grid.children[i] || null);
    if (kind === "video") {
      const v = tile.querySelector("video");
      if (p.stream && v.srcObject !== p.stream) {
        v.srcObject = p.stream;
        v.play().catch(() => {});
      }
    }
  });
  grid.dataset.count = String(peers.length);
}

// ---------------------------------------------------------------------------
// V1.11: "Klingelton bei offener App" (guests only, per device, default off).
// Hanna (host, face 10) always keeps the quiet background sound; no setting.
function isHostDevice() {
  return !!(state.identity && isHostPerson(state.identity, state.config));
}

function guestKeepAliveOn() {
  return localStorage.getItem(STORAGE_KEEPALIVE) === "1";
}

function keepAlivePref() {
  if (!state.identity) return false;
  if (isHostDevice()) return true;
  return guestKeepAliveOn();
}

function applyKeepAlivePref() {
  const isHost = !!(state.identity && state.config && isHostPerson(state.identity, state.config));
  setRingtoneSrc(isHost ? "./sounds/ringtone-hanna.m4a" : "./sounds/ringtone.m4a");
  setKeepAliveAllowed(keepAlivePref());
  syncKeepToggle();
}

function syncKeepToggle() {
  if (!ui.btnKeepToggle) return;
  const on = guestKeepAliveOn();
  const hostName = hostPerson()?.name || "Hanna";
  ui.btnKeepToggle.setAttribute("aria-checked", on ? "true" : "false");
  ui.ringToggleState.textContent = on ? "An" : "Aus";
  ui.ringSheetCopy.textContent = on
    ? `Hannafon spielt im Hintergrund fast unhörbar weiter. So kann dein Hannafon-Klingelton klingeln, wenn ${hostName} anruft, solange die App offen ist – auch bei gesperrtem iPhone. Hannafon kann dabei auf dem Sperrbildschirm unter „Wird gespielt“ erscheinen.`
    : `Wenn ${hostName} anruft und Hannafon nicht vorne offen ist, bekommst du nur die Mitteilung mit dem normalen iPhone-Ton. Auf dem Sperrbildschirm erscheint nichts von Hannafon.`;
}

ui.btnRingSettings?.addEventListener("click", () => {
  if (isHostDevice()) return;
  syncKeepToggle();
  show(ui.ringSheet, true);
});
ui.btnRingSheetClose?.addEventListener("click", () => show(ui.ringSheet, false));
ui.btnKeepToggle?.addEventListener("click", () => {
  if (!state.identity || isHostDevice()) return;
  const on = !guestKeepAliveOn();
  if (on) localStorage.setItem(STORAGE_KEEPALIVE, "1");
  else localStorage.removeItem(STORAGE_KEEPALIVE);
  // This tap is the gesture iOS needs: starting the sound right here works.
  setKeepAliveAllowed(on);
  syncKeepToggle();
});

ui.btnNotify.addEventListener("click", async () => {
  // Permission + subscribe only inside this tap handler (iOS requirement).
  try {
    if (!("Notification" in window) || !navigator.serviceWorker) return;
    await Notification.requestPermission();
    await subscribePushIfPossible();
    await refreshPushUi();
  } catch {
    await refreshPushUi();
  }
});

ui.btnPushTest?.addEventListener("click", async () => {
  if (!state.code || !state.identity) return;
  try {
    const res = await postPushTest(state.code, {
      deviceId: getDeviceId(),
      personNr: state.identity.nr,
    });
    if (ui.pushStatus) {
      ui.pushStatus.textContent = res.ok ? "Test-Mitteilung gesendet" : "Test-Mitteilung fehlgeschlagen";
      ui.pushStatus.className = `push-status ${res.ok ? "is-on" : "is-off"}`;
    }
  } catch {
    if (ui.pushStatus) {
      ui.pushStatus.textContent = "Test-Mitteilung fehlgeschlagen";
      ui.pushStatus.className = "push-status is-off";
    }
  }
});

ui.incoming?.addEventListener("pointerdown", async (ev) => {
  if (ev.target.closest("#btn-accept, #btn-decline")) return;
  await unlockAudio(true);
  if (state.pendingFrom && !isRingAudible()) await startRingtone();
  updateRingHint();
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
  navigator.serviceWorker.addEventListener("message", (ev) => {
    // V1.06: notification tapped while the app was in memory: reconnect so the
    // Worker replays the ringing offer and Annehmen appears.
    if (ev.data?.type === "incoming" && ev.data.data?.from) expectIncoming(ev.data.data.from);
  });
  navigator.serviceWorker.startMessages?.();
}

if (ui.btnDisconnect) {
  ui.btnDisconnect.addEventListener("click", () => {
    const name = state.identity?.name || "dir";
    ui.disconnectCopy.textContent =
      `Dieses Gerät von ${name} trennen? Du bekommst dann keine Anrufe von Hanna mehr auf diesem Gerät.`;
    show(ui.disconnectSheet, true);
  });
}
ui.btnDisconnectCancel?.addEventListener("click", () => show(ui.disconnectSheet, false));
ui.btnDisconnectConfirm?.addEventListener("click", () => disconnectThisDevice());

async function disconnectThisDevice() {
  const code = state.code;
  const deviceId = getDeviceId();
  stopRingtone();
  hangup(false);
  state.signaling.close();
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    await postUnsubscribe(code, { endpoint: sub?.endpoint, deviceId });
    if (sub) await sub.unsubscribe();
  } catch {
    /* ignore */
  }
  localStorage.removeItem(STORAGE_IDENTITY);
  localStorage.removeItem(STORAGE_HOST_SECRET);
  localStorage.removeItem(STORAGE_MISSED);
  localStorage.removeItem(STORAGE_KEEPALIVE);
  localStorage.removeItem(STORAGE_PHOTO_REQUIRED);
  clearPendingPhoto();
  state.missed = [];
  state.identity = null;
  await loadMedia().catch(() => {});
  applyKeepAlivePref();
  syncWakeLock();
  show(ui.ringSheet, false);
  state.mode = "setup";
  show(ui.disconnectSheet, false);
  goHome();
}

// V1.06: no page zoom (Safari pinch, double-tap, trackpad ctrl+wheel). The
// viewport meta and touch-action already ask for this; iOS honours these
// events more reliably in Home Screen apps. Two-finger moves on the photo stay
// allowed only where the app's own phone pinch is active.
(function blockPageZoom() {
  const block = (ev) => ev.preventDefault();
  for (const ev of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(ev, block, { passive: false });
  }
  document.addEventListener(
    "touchmove",
    (ev) => {
      if (ev.touches && ev.touches.length > 1) {
        if (pinchAllowed() && !state.zoomed && ui.stage.contains(ev.target)) return;
        ev.preventDefault();
      }
    },
    { passive: false }
  );
  document.addEventListener(
    "wheel",
    (ev) => {
      if (ev.ctrlKey && !(pinchAllowed() && ui.stage.contains(ev.target))) ev.preventDefault();
    },
    { passive: false }
  );
})();

// V1.06: back from background (iOS suspends sockets): reconnect when idle so a
// call that started meanwhile is replayed by the Worker.
function reviveSignaling() {
  if (document.visibilityState !== "visible") return;
  syncWakeLock();
  if (!state.identity || !state.config || state.inCallWith) return;
  state.signaling.reconnect();
  refreshConfigIfChanged();
}
setInterval(() => {
  if (document.visibilityState === "visible" && state.identity && !state.inCallWith) {
    refreshConfigIfChanged();
  }
}, 30 * 60 * 1000);
document.addEventListener("visibilitychange", reviveSignaling);
window.addEventListener("pageshow", (ev) => { if (ev.persisted) reviveSignaling(); });


// ---------------------------------------------------------------------------
// V2.0: self photo — guests choose/take a portrait for Hanna's wall.
// Mandatory right after the first "Wer bist du?" confirmation (never Hanna #10),
// later changeable via Einstellungen → "Mein Foto ändern".
// ---------------------------------------------------------------------------
const STORAGE_PHOTO_REQUIRED = "hannafon-photo-required-v1";

function photoRequiredFor(nr) {
  try {
    return Number(localStorage.getItem(STORAGE_PHOTO_REQUIRED) || 0) === Number(nr) && Number(nr) > 0;
  } catch {
    return false;
  }
}
function setPhotoRequired(nr) {
  try { localStorage.setItem(STORAGE_PHOTO_REQUIRED, String(nr)); } catch { /* ignore */ }
}
function clearPhotoRequired() {
  try { localStorage.removeItem(STORAGE_PHOTO_REQUIRED); } catch { /* ignore */ }
}

// V2.0.1: existing guest devices without a self-uploaded photo get the
// mandatory photo step once. Keep requiring it across reloads until completed.
const STORAGE_PHOTO_MIGRATION = "hannafon-photo-migration-v2.0.1";
function markPhotoMigration(nr) {
  try {
    const done = JSON.parse(localStorage.getItem(STORAGE_PHOTO_MIGRATION) || "[]");
    if (!done.includes(Number(nr))) done.push(Number(nr));
    localStorage.setItem(STORAGE_PHOTO_MIGRATION, JSON.stringify(done));
  } catch { /* ignore */ }
}
function prepareExistingDevicePhoto() {
  const person = state.identity && personByNr(state.identity.nr);
  if (!person) return;
  if (Number(person.nr) === 10 || isHostPerson(person, state.config)) return;
  let done = [];
  try { done = JSON.parse(localStorage.getItem(STORAGE_PHOTO_MIGRATION) || "[]"); } catch { /* ignore */ }
  if (!Array.isArray(done)) done = [];
  if (done.includes(Number(person.nr))) return;
  const local = String(state.loadedPersonPhotoKeys.get(Number(person.nr)) || "").startsWith("local:");
  if (!person.selfPhoto && !person.photoUrl && !local) {
    setPhotoRequired(person.nr);
  }
  // If the server has a photo, keep any still-unfinished initial setup requirement.
  markPhotoMigration(person.nr);
}

const selfPhoto = {
  required: false,
  person: null,
  source: null,
  crop: { zoom: 1, ox: 0, oy: 0 },
  blob: null,
  previewUrl: "",
  pointers: new Map(),
  pinch: null,
  uploading: false,
};

const spUi = {
  choose: $("selfphoto-choose"),
  cropStep: $("selfphoto-crop"),
  preview: $("selfphoto-preview"),
  kicker: $("selfphoto-kicker"),
  current: $("selfphoto-current"),
  error: $("selfphoto-error"),
  requiredNote: $("selfphoto-required-note"),
  cancel: $("btn-selfphoto-cancel"),
  camBtn: $("btn-photo-camera"),
  galBtn: $("btn-photo-gallery"),
  camInput: $("input-photo-camera"),
  galInput: $("input-photo-gallery"),
  stage: $("crop-stage"),
  canvas: $("crop-canvas"),
  zoom: $("crop-zoom"),
  cropNext: $("btn-crop-next"),
  cropOther: $("btn-crop-other"),
  prevOval: $("selfphoto-preview-oval"),
  prevRect: $("selfphoto-preview-rect"),
  ok: $("btn-photo-ok"),
  recrop: $("btn-photo-recrop"),
  changeBtn: $("btn-change-photo"),
};

function showSelfPhotoStep(step) {
  show(spUi.choose, step === "choose");
  show(spUi.cropStep, step === "crop");
  show(spUi.preview, step === "preview");
}

function paintSelfPhotoCurrent() {
  const el = spUi.current;
  if (!el || !selfPhoto.person) return;
  const url = state.personPhotoUrls.get(Number(selfPhoto.person.nr));
  el.classList.toggle("selfphoto-empty", !url);
  el.style.backgroundImage = url ? `url("${url}")` : "";
  const icon = el.querySelector(".selfphoto-empty-icon");
  if (icon) icon.style.display = url ? "none" : "";
}

function openSelfPhoto({ required }) {
  if (!state.identity || isHostPerson(state.identity, state.config)) return;
  selfPhoto.required = !!required;
  selfPhoto.person = state.identity;
  selfPhoto.blob = null;
  show(spUi.error, false);
  if (spUi.kicker) spUi.kicker.textContent = required ? "Schritt 5 · Dein Foto" : "Mein Foto";
  show(spUi.requiredNote, !!required);
  show(spUi.cancel, !required);
  paintSelfPhotoCurrent();
  showSelfPhotoStep("choose");
  show(ui.ringSheet, false);
  state.mode = required ? "setup" : state.mode;
  showScreen("selfPhoto");
}

async function onSelfPhotoFile(input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  show(spUi.error, false);
  try {
    const src = await decodeImageFile(file);
    if (selfPhoto.source && typeof selfPhoto.source.close === "function") selfPhoto.source.close();
    selfPhoto.source = src;
    selfPhoto.crop = { zoom: 1, ox: 0, oy: 0 };
    if (spUi.zoom) spUi.zoom.value = "1";
    showSelfPhotoStep("crop");
    requestAnimationFrame(() => drawCrop());
  } catch {
    if (spUi.error) spUi.error.textContent = "Dieses Bild konnte nicht gelesen werden. Bitte ein anderes Foto wählen.";
    show(spUi.error, true);
    showSelfPhotoStep("choose");
  }
}

// Crop geometry: the portrait frame is 5:6. At zoom 1 the image covers the
// frame; offsets are in CSS px of the stage. The oval guide shows how oval
// wall frames will mask the portrait.
function cropGeometry() {
  const stage = spUi.stage;
  const rect = stage.getBoundingClientRect();
  const fw = rect.width || 300;
  const fh = rect.height || fw * 1.2;
  const { w: iw, h: ih } = sourceSize(selfPhoto.source);
  const base = Math.max(fw / iw, fh / ih);
  const scale = base * selfPhoto.crop.zoom;
  const maxOx = Math.max(0, (iw * scale - fw) / 2);
  const maxOy = Math.max(0, (ih * scale - fh) / 2);
  selfPhoto.crop.ox = Math.min(maxOx, Math.max(-maxOx, selfPhoto.crop.ox));
  selfPhoto.crop.oy = Math.min(maxOy, Math.max(-maxOy, selfPhoto.crop.oy));
  return { fw, fh, iw, ih, scale };
}

function drawCrop() {
  if (!selfPhoto.source || !spUi.canvas) return;
  const { fw, fh, iw, ih, scale } = cropGeometry();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.round(fw * dpr);
  const ch = Math.round(fh * dpr);
  if (spUi.canvas.width !== cw || spUi.canvas.height !== ch) {
    spUi.canvas.width = cw;
    spUi.canvas.height = ch;
  }
  const ctx = spUi.canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#2a211a";
  ctx.fillRect(0, 0, fw, fh);
  ctx.imageSmoothingQuality = "high";
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(selfPhoto.source, (fw - dw) / 2 + selfPhoto.crop.ox, (fh - dh) / 2 + selfPhoto.crop.oy, dw, dh);
}

function cropSourceRect() {
  const { fw, fh, iw, ih, scale } = cropGeometry();
  const sw = fw / scale;
  const sh = fh / scale;
  const left = (fw - iw * scale) / 2 + selfPhoto.crop.ox;
  const top = (fh - ih * scale) / 2 + selfPhoto.crop.oy;
  return { sx: -left / scale, sy: -top / scale, sw, sh };
}

function setCropZoom(z, anchor) {
  const prev = selfPhoto.crop.zoom;
  const next = Math.min(4, Math.max(1, z));
  if (anchor) {
    // keep the point under the fingers stable
    const r = next / prev;
    selfPhoto.crop.ox = anchor.x + (selfPhoto.crop.ox - anchor.x) * r;
    selfPhoto.crop.oy = anchor.y + (selfPhoto.crop.oy - anchor.y) * r;
  }
  selfPhoto.crop.zoom = next;
  if (spUi.zoom) spUi.zoom.value = String(next);
  drawCrop();
}

function bindCropGestures() {
  const stage = spUi.stage;
  if (!stage) return;
  const pts = selfPhoto.pointers;
  const center = () => {
    const r = stage.getBoundingClientRect();
    return { r };
  };
  stage.addEventListener("pointerdown", (ev) => {
    stage.setPointerCapture?.(ev.pointerId);
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      selfPhoto.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: selfPhoto.crop.zoom };
    }
  });
  stage.addEventListener("pointermove", (ev) => {
    if (!pts.has(ev.pointerId) || !selfPhoto.source) return;
    const prev = pts.get(ev.pointerId);
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pts.size === 1) {
      selfPhoto.crop.ox += ev.clientX - prev.x;
      selfPhoto.crop.oy += ev.clientY - prev.y;
      drawCrop();
    } else if (pts.size === 2 && selfPhoto.pinch) {
      const [a, b] = [...pts.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const { r } = center();
      const mx = (a.x + b.x) / 2 - r.left - r.width / 2;
      const my = (a.y + b.y) / 2 - r.top - r.height / 2;
      if (selfPhoto.pinch.dist > 0) setCropZoom(selfPhoto.pinch.zoom * (dist / selfPhoto.pinch.dist), { x: mx, y: my });
    }
  });
  const up = (ev) => {
    pts.delete(ev.pointerId);
    if (pts.size < 2) selfPhoto.pinch = null;
  };
  stage.addEventListener("pointerup", up);
  stage.addEventListener("pointercancel", up);
  stage.addEventListener("wheel", (ev) => {
    if (!selfPhoto.source) return;
    ev.preventDefault();
    setCropZoom(selfPhoto.crop.zoom * (ev.deltaY < 0 ? 1.06 : 0.94));
  }, { passive: false });
  spUi.zoom?.addEventListener("input", () => setCropZoom(Number(spUi.zoom.value) || 1));
  window.addEventListener("resize", () => { if (ui.selfPhoto && !ui.selfPhoto.hidden && !spUi.cropStep.hidden) drawCrop(); });
}

async function showSelfPhotoPreview() {
  if (!selfPhoto.source) return;
  try {
    const blob = await encodeCrop(selfPhoto.source, cropSourceRect());
    selfPhoto.blob = blob;
    if (selfPhoto.previewUrl) URL.revokeObjectURL(selfPhoto.previewUrl);
    selfPhoto.previewUrl = URL.createObjectURL(blob);
    spUi.prevOval.src = selfPhoto.previewUrl;
    spUi.prevRect.src = selfPhoto.previewUrl;
    showSelfPhotoStep("preview");
  } catch {
    showSelfPhotoStep("choose");
  }
}

async function acceptSelfPhoto() {
  if (!selfPhoto.blob || !state.identity) return;
  const nr = Number(state.identity.nr);
  const blob = selfPhoto.blob;
  // Show it locally right away (no extra download needed).
  const localUrl = URL.createObjectURL(blob);
  state.personPhotoUrls.set(nr, localUrl);
  state.loadedPersonPhotoKeys.set(nr, `local:${Date.now()}`);
  await savePendingPhoto({ nr, blob, type: blob.type, saved: Date.now() });
  clearPhotoRequired();
  selfPhoto.required = false;
  goHome();
  retryPendingPhoto({ force: true });
}

// Upload the locally stored photo; on failure keep it and retry later
// (reconnect, back online, app returns to foreground). Never blocks the user.
async function restorePendingPhoto() {
  if (!state.identity || isHostPerson(state.identity, state.config)) return;
  const pending = await loadPendingPhoto();
  if (!pending?.blob || Number(pending.nr) !== Number(state.identity.nr)) return;
  const nr = Number(pending.nr);
  if (String(state.loadedPersonPhotoKeys.get(nr) || "").startsWith("local:")) return;
  state.personPhotoUrls.set(nr, URL.createObjectURL(pending.blob));
  state.loadedPersonPhotoKeys.set(nr, `local:${pending.saved || Date.now()}`);
}

async function retryPendingPhoto({ force = false } = {}) {
  if (selfPhoto.uploading || !state.code || !state.identity) return;
  if (isHostPerson(state.identity, state.config)) return;
  const pending = await loadPendingPhoto();
  if (!pending || !pending.blob) return;
  if (Number(pending.nr) !== Number(state.identity.nr)) {
    await clearPendingPhoto();
    return;
  }
  if (!force && navigator.onLine === false) return;
  selfPhoto.uploading = true;
  try {
    const blob = pending.blob instanceof Blob ? pending.blob : new Blob([pending.blob], { type: pending.type || "image/webp" });
    const res = await uploadPhoto(state.code, { nr: pending.nr, deviceId: getDeviceId(), blob });
    if (res.ok) {
      await clearPendingPhoto();
      const p = personByNr(pending.nr);
      if (p && res.data?.photoVersion) {
        p.photoUrl = res.data.photoUrl;
        p.photoVersion = String(res.data.photoVersion);
        p.hasPhoto = true;
        // Mark this version as already loaded: the local blob is the same image.
        const rel = String(p.photoUrl).replace(/^\/?api\/media\//, "");
        state.loadedPersonPhotoKeys.set(Number(p.nr), `${rel}?v=${encodeURIComponent(p.photoVersion)}`);
        state.configFp = configFingerprint(state.config);
      }
    } else if (res.status === 413 || res.status === 415 || res.status === 400) {
      await clearPendingPhoto(); // permanently rejected, retrying won't help
    }
  } catch {
    /* offline: keep pending */
  } finally {
    selfPhoto.uploading = false;
  }
}

// Live update from the Worker: { type: "photo", nr, photoVersion, photoUrl }.
// Only the one changed portrait is fetched; everything else stays untouched.
async function applyRemotePhoto(d) {
  const nr = Number(d?.nr) || 0;
  if (!nr || !state.config) return;
  const p = personByNr(nr);
  if (!p) return;
  const version = d.photoVersion != null ? String(d.photoVersion) : null;
  const url = d.photoUrl || p.photoUrl;
  if (url && version && p.photoUrl === url && String(p.photoVersion || "") === version && state.personPhotoUrls.has(nr)) return;
  if (url) p.photoUrl = url;
  if (version) p.photoVersion = version;
  if (url) p.hasPhoto = true;
  state.configFp = configFingerprint(state.config);
  await loadPersonPhotos();
  repaintPersonPhoto(nr);
}

// Repaint only the affected frame / avatars (iPad Pro 2018 friendly).
function repaintPersonPhoto(nr) {
  const p = personByNr(nr);
  if (!p) return;
  const item = ui.wallCanvas?.querySelector(`.wall-item[data-nr="${nr}"]`);
  if (item) {
    const st = galleryStyleFor(item.dataset.nr);
    paintPortrait(item.querySelector(".frame-art"), p, st.size);
  }
  for (const row of document.querySelectorAll(`.ab-row[data-nr="${nr}"] .ab-avatar, .setup-person-btn[data-nr="${nr}"] .ab-avatar`)) {
    paintAvatar(row, p);
  }
  if (ui.setupConfirmAvatar && Number(state.pendingSetupPerson?.nr) === Number(nr)) paintAvatar(ui.setupConfirmAvatar, p);
  if (selfPhoto.person && Number(selfPhoto.person.nr) === Number(nr)) paintSelfPhotoCurrent();
}

spUi.camBtn?.addEventListener("click", () => spUi.camInput?.click());
spUi.galBtn?.addEventListener("click", () => spUi.galInput?.click());
spUi.camInput?.addEventListener("change", () => onSelfPhotoFile(spUi.camInput));
spUi.galInput?.addEventListener("change", () => onSelfPhotoFile(spUi.galInput));
spUi.cropNext?.addEventListener("click", () => showSelfPhotoPreview());
spUi.cropOther?.addEventListener("click", () => showSelfPhotoStep("choose"));
spUi.recrop?.addEventListener("click", () => { showSelfPhotoStep("crop"); requestAnimationFrame(() => drawCrop()); });
spUi.ok?.addEventListener("click", () => acceptSelfPhoto());
spUi.cancel?.addEventListener("click", () => { if (!selfPhoto.required) goHome(); });
spUi.changeBtn?.addEventListener("click", () => {
  if (!state.identity || isHostPerson(state.identity, state.config)) return;
  openSelfPhoto({ required: false });
});
bindCropGestures();
window.addEventListener("online", () => retryPendingPhoto({ force: true }));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") retryPendingPhoto(); });

bindAudioUnlock();
tryStoredCode();

window.__hannafonTest = {
  signalingDebug: () => state.signaling.debug(),
  signalingStall: () => state.signaling.testStall(),
  signalingPause: () => state.signaling.pause(),
  signalingResume: () => state.signaling.resume(),
  signalingTiming: (hb, pong) => state.signaling.setTiming(hb, pong),
  wakeLockHeld: () => !!wakeLock,
  syncWakeLock: () => syncWakeLock(),
  ready: () => !!(state.config && state.layout && (ui.sharp?.naturalWidth || state.sharedMediaSkipped)),
  localStream: () => state.localStream,
  // V2.0.1 UI checks: render local call/missed-call presentations without placing a call.
  showTestMissed: (nr) => {
    onMissed({ items: [{ from: Number(nr), count: 1, last: Date.now() }] });
    openAddressbook("missed");
  },
  showTestIncoming: (nr) => onRemoteCall({ from: Number(nr), sdp: "v=0", callId: "test-" + Date.now() }),
  facePoint(nr) {
    const p = personByNr(nr);
    if (!p) return null;
    const el =
      ui.wallCanvas?.querySelector(`.wall-item[data-nr="${nr}"] .frame-outer`) ||
      ui.wall?.querySelector(`.wall-item[data-nr="${nr}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: Math.min(r.width, r.height) / 2, nr: p.nr, name: p.name };
  },
  ensureFaceVisible(nr) {
    const el = ui.wall?.querySelector(`.wall-item[data-nr="${nr}"]`);
    if (el && !state.zoomed) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const pt = this.facePoint(nr);
    if (!pt) return null;
    const rect = ui.stage.getBoundingClientRect();
    const on = pt.x >= rect.left && pt.x <= rect.right && pt.y >= rect.top && pt.y <= rect.bottom;
    return { ...pt, onScreen: !!on };
  },
  wallInfo() {
    if (!ui.wall) return null;
    const items = [...ui.wall.querySelectorAll(".wall-item")].map((el) => {
      const r = el.getBoundingClientRect();
      const pl = el.querySelector(".frame-plaque")?.getBoundingClientRect();
      const art = el.querySelector(".frame-art");
      return {
        nr: Number(el.dataset.nr),
        name: el.querySelector(".frame-plaque")?.textContent || "",
        frame: el.dataset.frame,
        mat: el.dataset.mat,
        size: el.dataset.size,
        selected: el.classList.contains("is-selected"),
        hasPhoto: !!art?.classList.contains("has-photo"),
        hasPlaceholder: !!art?.querySelector(".frame-placeholder svg"),
        box: { x: r.x, y: r.y, w: r.width, h: r.height },
        plaque: pl ? { x: pl.x, y: pl.y, w: pl.width, h: pl.height } : null,
      };
    });
    const sp = ui.wallCanvas?.querySelector(".wall-item.is-focused .frame-outer")?.getBoundingClientRect();
    return {
      count: items.length,
      scrollH: ui.wall.scrollHeight,
      clientH: ui.wall.clientHeight,
      scrollW: ui.wall.scrollWidth,
      clientW: ui.wall.clientWidth,
      focused: sp ? { x: sp.x, y: sp.y, w: sp.width, h: sp.height } : null,
      zoom: state.wallZoom ? { ...state.wallZoom } : null,
      items,
    };
  },
  addressbookNrs: () => addressbookPeople().map((p) => p.nr),
  missed: () => missedPeople().map((m) => ({ from: m.from, count: m.count, last: m.last })),
  missedRaw: () => state.missed.slice(),
  dismissBook: () => closeAddressbook(),
  injectMissed: (items) => onMissed({ items }),
  openMissed: () => openAddressbook("missed"),
  resyncMissed: () => { state.missed = []; saveMissedCache(); updateCornerButtons(); state.signaling.reconnect(); },
  missedWhen: (ts, now) => missedWhen(ts, now),
  clearMissedAll: () => { state.missed = []; saveMissedCache(); state.signaling.send({ type: "missed-clear", nr: 0 }); updateCornerButtons(); },
  pickAt(x, y) {
    const hit = document.elementFromPoint(x, y)?.closest?.(".wall-item");
    const p = hit ? personByNr(hit.dataset.nr) : null;
    return p ? { nr: p.nr, name: p.name } : null;
  },
  photoCoverage,
  photoExtendInfo,
  wallZoomInfo() {
    const z = state.wallZoom;
    if (!z || !ui.wallCanvas || !ui.stage) return null;
    const item = ui.wallCanvas.querySelector(`.wall-item[data-nr="${z.nr}"]`);
    const fr = item?.querySelector(".frame-outer")?.getBoundingClientRect();
    const sr = ui.stage.getBoundingClientRect();
    return {
      ...z,
      frame: fr ? { x: fr.left, y: fr.top, w: fr.width, h: fr.height, cx: fr.left + fr.width / 2, cy: fr.top + fr.height / 2 } : null,
      stage: { w: sr.width, h: sr.height },
    };
  },
  layout: () => ({ ...state.layout, view: { tx: 0, ty: 0, s: 1 }, nav: { x: 0, y: 0, s: 1 } }),
  pinchPan() {},
  resetNav() {
    if (ui.wall) ui.wall.scrollTop = 0;
    applyStageLayout();
  },
  applyLayout: () => applyStageLayout(),
  computeIosBottomGap,
  updateViewportFix: () => {
    updateViewportFix();
    applyStageLayout();
    return state.iosGap || 0;
  },
  iosGap: () => state.iosGap || 0,
  edgeColors: () => {
    updateEdgeColors();
    return { ...(state.edge || {}) };
  },
  mediaPermissionState,
  mediaPrimeLog,
  audioState: () => audioContextState(),
  isAudioUnlocked,
  unlockAudio,
  startRingtone,
  stopRingtone,
  audioDebug,
  isRingAudible,
  pinchAllowed: () => pinchAllowed(),
  registeredNrs: () => [...state.registeredNrs].sort((a, b) => a - b),
  wallBuildCount: () => wallRebuilds,
  setRegistered: (nrs, opts = {}) => { state.registeredPinned = !!opts.pin; if (Array.isArray(nrs)) setRegisteredNrs(nrs); },
  refreshConfig: () => refreshConfigIfChanged({ force: true }),
  photoState: () => ({
    required: state.identity ? photoRequiredFor(state.identity.nr) : false,
    screen: state.screen,
    loadedKeys: Object.fromEntries([...state.loadedPersonPhotoKeys.entries()]),
    sharpKey: state.loadedSharpKey,
    versions: Object.fromEntries((state.config?.people || []).filter((p) => p.photoUrl).map((p) => [p.nr, p.photoVersion])),
  }),
  retryPendingPhoto: () => retryPendingPhoto({ force: true }),
  incomingState: () => ({
    screen: state.screen,
    pendingFrom: state.pendingFrom?.nr || null,
    hasOffer: !!state.pendingOffer,
    pendingIce: (state.pendingIce || []).length,
    expecting: state.expectIncoming ? state.expectIncoming.from : null,
    inCallWith: state.inCallWith?.nr || null,
    outgoing: !!state.outgoing,
    showHostIcon: !!state.incomingShowHostIcon,
  }),
  expectIncoming: (nr) => expectIncoming(nr),
  dropSocket: () => {
    // Simulate iOS killing the socket while backgrounded (no reconnect).
    state.signaling.wanted = false;
    try { state.signaling.ws?.close(); } catch { /* ignore */ }
    state.signaling.ws = null;
  },
  muteCalls: (on) => {
    // Simulate "offer never reached this page" while the socket stays up.
    if (on) state.signaling.handlers.delete("call");
    else state.signaling.on("call", onRemoteCall);
  },
  restoreSocket: () => {
    state.signaling.wanted = true;
    state.signaling.reconnect();
  },
  photoScale: () => ({ scale: 1, dx: 0, dy: 0, navUser: false }),
  // V1.11 keep-alive setting
  keepAliveAllowed: () => isKeepAliveAllowed(),
  keepAlivePref: () => localStorage.getItem(STORAGE_KEEPALIVE),
  // V1.09 group calls + send caps
  joinNames: (names) => joinNames(names),
  selectState: () => (state.select ? { nrs: state.select.nrs.slice() } : null),
  setGroupRingMs: (ms) => { groupRingMs = Number(ms) || 60000; },
  groupState: () => {
    const g = state.group;
    if (!g) return null;
    return {
      id: g.id,
      isHost: g.isHost,
      hostNr: g.hostNr,
      peers: [...g.peers.values()].map((p) => ({
        nr: p.nr,
        status: p.status,
        hasPc: !!p.pc,
        conn: p.pc ? p.pc.connectionState : "",
        live: !!p.stream && p.stream.getVideoTracks().some((t) => t.readyState === "live"),
      })),
    };
  },
  sendCaps: () => {
    const g = state.group;
    const peers = g ? [...g.peers.values()].filter((p) => p.pc) : [];
    return {
      config: { audioBps: SEND_CAPS.audioBps, maxFramerate: SEND_CAPS.maxFramerate, videoBps: { ...SEND_CAPS.videoBps } },
      oneToOne: !g && state.pc ? readSendCaps(state.pc) : null,
      group: peers.map((p) => ({ nr: p.nr, senders: readSendCaps(p.pc) })),
    };
  },
};

// V2.0: any tap during a call counts as a user gesture -> retry remote playback.
document.addEventListener("pointerup", () => {
  if (state.inCallWith || state.group) tryPlayRemote();
}, true);
