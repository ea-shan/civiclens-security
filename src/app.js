import "./styles.css";
import { canonicalName, describeInference, GROUPS, inferencePayload, nextLines } from "./briefing.js";
import { Narrator, sceneFacts, sceneLine, violationLine } from "./narration.js";
import { DEFAULT_RULES, readText, RISK_WORD, riskLevel, RULES, SceneEngine } from "./scene.js";
import { showPlate, parsePlate } from "./plates.js";
import { loadSessions, newSession, record, saveSession } from "./sessions.js";
import { api, settings, whenSignedOut } from "./lib/api.js";
import { classBars, trendChart } from "./lib/charts.js";
import { $, ago, clock, dateTime, el, icon, percent, setText, toast } from "./lib/dom.js";
import { closeUp, explain, LiveCamera, listCameras, plateImage, still } from "./lib/live.js";
import { SiteMap } from "./lib/map.js";
import { Commentator, speakChatLine, stopChatVoice, unlockChatVoice } from "./lib/voice.js";
import { startDuplex } from "./lib/duplex.js";
import { closeIncident, incidentBadges, renderIncident, SEVERITY_ORDER } from "./incidents.js";

const DEFAULTS = {
  site: "dhansiri", mode: "traffic", profile: "balanced", region: "ap", timeout: 3600, privacy: false, plates: true, platesRev: 1,
  resolution: "1280x720", fps: 24, source: "", facing: "", shareLocation: true, sound: true, voice: true, lang: "en", turn: 0, voiceRev: 2,
  rules: DEFAULT_RULES,
  custom: { on: false, workspaceName: "", workflowId: "", imageInputName: "image", streamOutputNames: "output_image", dataOutputNames: "predictions" }
};
const saved = settings.read("prefs", {});
const prefs = { ...DEFAULTS, ...saved, rules: { ...DEFAULT_RULES, ...saved.rules }, custom: { ...DEFAULTS.custom, ...saved.custom } };
if (saved.voiceRev !== 2) { prefs.voice = true; prefs.voiceRev = 2; }
// Plate reading used to be off by default and read the whole frame. Turn it on once; a later choice to turn it off is kept.
if (saved.platesRev !== 1) { prefs.plates = true; prefs.platesRev = 1; }
const savePrefs = () => settings.write("prefs", prefs);

const state = { user: null, sites: [], incidents: [], nodes: new Map(), agencies: [], incidentTypes: {}, capabilities: {}, rtspSites: [], maps: {} };
const OPEN = new Set(["new", "acknowledged", "dispatched"]);
const site = (id = prefs.site) => state.sites.find((item) => item.id === id) || state.sites[0];
const canOperate = () => state.user?.role !== "viewer";

// ---- This device's camera run
const run = {
  site: null, session: null, view: null, errors: [], frames: 0, startedAt: 0, firstFrameAt: 0, fps: 0, rtt: null, dirty: false, picture: null,
  position: null, trail: [], watch: null, ignored: new Set(), speech: {}, narrator: new Narrator(), lines: [], models: [], payload: null, mode: "traffic", cases: [], readPlates: false, platesFailed: false, light: false
};
const history = new Map();
let engine = new SceneEngine();
let map = null;
const voice = new Commentator({
  onLine: (line) => { $("now").dataset.speaking = String(Boolean(line)); },
  onNote: (note) => setText($("voiceNote"), note)
});

function addHistory(siteId, metrics, at = Date.now()) {
  const points = history.get(siteId) || [];
  if (points.length && at - points.at(-1).at < 5000) return;
  points.push({ at, density: Math.round(metrics.density), risk: Math.round(metrics.risk) });
  while (points.length && at - points[0].at > 15 * 60000) points.shift();
  history.set(siteId, points);
}

const camera = new LiveCamera({
  onFrame(message) {
    const errors = Array.isArray(message?.errors) ? message.errors.filter(Boolean).map(String) : [];
    if (errors.length) run.errors = errors;
    // One failing step stops the whole workflow. Losing plates is better than losing every detection.
    if (run.readPlates && errors.some((text) => /plate/i.test(text))) {
      run.readPlates = false;
      run.platesFailed = true;
      toast("The plate reader failed, so the camera is restarting without it", "error");
      restart();
      return;
    }
    const payload = inferencePayload(message);
    if (!payload || typeof payload !== "object") return;
    run.firstFrameAt ||= Date.now();
    run.frames += 1;
    run.fps = message?.video_metadata?.measured_fps || run.fps;
    run.payload = payload;
    readFrame(payload);
    if (run.frames === 1) {
      run.status = "Live";
      $("stage").dataset.state = "live";
      setText($("liveStatus"), "Live");
      if (run.picture) {
        $("video").srcObject = run.picture;
        $("video").play().catch(() => {});
      }
      paintStage();
    }
  },
  onPreview(stream) {
    $("video").srcObject = stream;
    $("video").play().catch(() => {});
    paintStage();
  },
  onLighter(error) {
    run.light = true;
    run.readPlates = false;
    toast(`${explain(error)}. Trying without number plates and the helmet zoom.`, "error");
    api(`/workflow?mode=${run.mode}&profile=${prefs.profile}&zoom=0`).then((reply) => { if (run.light) run.models = reply.models; }).catch(() => {});
  },
  onState(next, text) {
    $("stage").dataset.state = next;
    run.status = text;
    setText($("liveStatus"), text);
    if (next === "lost" || next === "error") {
      endRun();
      toast(text, "error");
    }
    paintStage();
    paintInference();
  }
});

function readFrame(payload) {
  const view = engine.read(payload, { ignored: run.ignored });
  run.view = view;
  run.dirty = true;
  addHistory(run.site, view.metrics);
  if (run.session) {
    const helmetOn = view.detections.filter((item) => item.name === "rider with a helmet").length;
    const helmetOff = view.detections.filter((item) => item.name === "rider without a helmet").length;
    const last = run.session.samples.at(-1);
    if (!last || Date.now() - last.at > 2000) {
      record(run.session, "samples", { at: Date.now(), density: view.metrics.density, risk: view.metrics.risk, vehicles: view.metrics.vehicles, people: view.metrics.people, helmetOn, helmetOff });
      run.sessionDirty = true;
    }
  }
  view.alerts.forEach(raiseAlert);
  const brief = describeInference(
    { found: view.detections.map(({ name, vehicleId, ...rest }) => ({ class: name, ...rest })), text: readText(payload) },
    site(run.site).name, { lang: prefs.lang, mode: run.mode === "traffic" ? "traffic" : "normal" }
  );
  const { facts, alerts, beat } = run.narrator.next(view, { lang: prefs.lang, mode: run.mode === "traffic" ? "traffic" : "everyday", rules: prefs.rules });
  for (const text of alerts) announce(text, "alert", brief);
  if (beat) describeScene(facts, brief);
  // Text held up to the camera is still read out. The scene itself is the narrator's.
  const plan = nextLines(run.speech, { ...brief, scene: "" });
  run.speech = plan.memory;
  for (const line of plan.lines) announce(line.text, line.kind, brief);
}

function announce(text, kind, brief) {
  run.lines.unshift({ text, kind, at: Date.now() });
  run.lines.length = Math.min(run.lines.length, 30);
  keep("transcript", { kind, line: text, alerts: brief.alerts, seen: brief.facts });
  // The chat agent has the same voice. Two of them at once would be noise, and its microphone would hear this one.
  if (!chatTalk) voice.say(text, kind);
}

/** Gemini describes the picture when it can. The confirmed violations always come from the detectors. */
async function describeScene(facts, brief) {
  const { narrator, session } = run;
  const lang = prefs.lang;
  let scene = "";
  if (voice.gemini && voice.on && !chatTalk) {
    try {
      const picture = await stillBase64(640, 0.7);
      if (picture) {
        const reply = await Promise.race([
          api("/narrate", { method: "POST", body: { lang, picture, facts } }),
          new Promise((_, reject) => { setTimeout(() => reject(new Error("slow")), 10000); })
        ]);
        scene = reply.text;
      }
    } catch { /* the detectors' own line is used instead */ }
  }
  // The camera or the language may have changed while Gemini was looking.
  if (run.session !== session || run.narrator !== narrator || !run.view) return;
  const now = narrator.unsaid(sceneFacts(run.view, { mode: facts.mode, rules: prefs.rules }));
  announce([scene || sceneLine(now, lang), violationLine(now, lang)].filter(Boolean).join(" "), "scene", brief);
}

async function stillBase64(width, quality, most = Infinity) {
  const blob = await still($("video"), width, quality);
  if (!blob || blob.size > most) return "";
  let binary = "";
  for (const byte of new Uint8Array(await blob.arrayBuffer())) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function keep(list, entry) {
  if (!run.session) return;
  record(run.session, list, { at: new Date().toISOString(), lang: prefs.lang, ...(run.position || {}), ...entry });
  run.sessionDirty = true;
}

async function raiseAlert(alert) {
  try {
    const { vehicle, ...rest } = alert;
    const session = run.session?.id;
    const zoomed = vehicle ? closeUp($("video"), vehicle.box, run.payload?.predictions?.image, vehicle.picture) : null;
    const picture = await still($("video"));
    const { incident, merged, vehicleId } = await api("/incidents", { method: "POST", body: {
      ...rest, source: "ai", siteId: run.site, position: phonePosition(), ...(vehicle ? { vehicle: vehicleReport(vehicle, session) } : {})
    } });
    if (!merged && picture) await api(`/incidents/${incident.id}/snapshot`, { method: "PUT", jpeg: picture });
    if (!vehicleId) return;
    const close = await zoomed;
    if (close) await api(`/incidents/${incident.id}/vehicles/${vehicleId}/picture`, { method: "PUT", jpeg: close });
    // The plate is often readable only later, when the vehicle is nearer.
    if (vehicle.status !== "read" && run.session?.id === session) run.cases.push({ incident: incident.id, vehicleId, id: vehicle.id, session, until: Date.now() + 60000 });
  } catch (error) {
    toast(`An alert could not be saved: ${error.message}`, "error");
  }
}
const vehicleReport = ({ id, kind, status, plate, frames, confidence, reason }, session) => ({ key: `${session}:${id}`, kind, status, plate, frames, confidence, reason });

/** Adds a plate to an open case once enough frames agree on it. */
async function followCases() {
  for (const item of [...run.cases]) {
    const vehicle = run.view?.vehicles.find((entry) => entry.id === item.id);
    const ended = Date.now() > item.until || !vehicle;
    if (!ended && vehicle.status !== "read") continue;
    run.cases = run.cases.filter((entry) => entry !== item);
    if (!vehicle) continue;
    try {
      const inView = Date.now() - vehicle.last < 500;
      const close = inView ? await closeUp($("video"), vehicle.box, run.payload?.predictions?.image, vehicle.picture) : null;
      await api(`/incidents/${item.incident}/vehicles`, { method: "POST", body: vehicleReport(vehicle, item.session) });
      if (close && vehicle.status === "read") await api(`/incidents/${item.incident}/vehicles/${item.vehicleId}/picture`, { method: "PUT", jpeg: close });
    } catch {
      // The case keeps the picture it already has, and a person can still read the plate from it.
    }
  }
}
const phonePosition = () => (run.position ? { lat: run.position.lat, lng: run.position.lng, accuracyM: run.position.accuracyM } : undefined);

const readsPlates = () => prefs.plates && !prefs.privacy && prefs.mode === "traffic" && !run.platesFailed;

function requestFor() {
  if (prefs.source === "fixed" && !state.rtspSites.includes(prefs.site)) throw new Error(`${site().name} has no fixed camera. Choose this device's camera in Settings.`);
  const list = (text) => text.split(",").map((item) => item.trim()).filter(Boolean);
  const { custom } = prefs;
  return {
    mode: prefs.mode, profile: prefs.profile, region: prefs.region, timeout: prefs.timeout, privacy: prefs.privacy, readPlates: readsPlates(),
    ...(prefs.source === "fixed" ? { rtspSite: prefs.site } : {}),
    ...(custom.on ? { custom: { ...custom, streamOutputNames: list(custom.streamOutputNames), dataOutputNames: list(custom.dataOutputNames) } } : {})
  };
}

async function start() {
  if (camera.active || run.site) return;
  voice.unlock();
  let request;
  try {
    request = requestFor();
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  const here = site();
  Object.assign(run, {
    site: here.id, mode: prefs.mode, frames: 0, firstFrameAt: 0, startedAt: Date.now(), fps: 0, rtt: null, view: null, errors: [], payload: null, picture: null,
    speech: {}, narrator: new Narrator(), lines: [], ignored: new Set(), trail: [], position: null, cases: [], light: false, readPlates: request.readPlates && !request.custom, session: newSession(here.name, prefs.lang)
  });
  engine = new SceneEngine({ capacity: here.capacity, crowdLimit: here.crowdLimit, rules: prefs.rules });
  voice.place = here.name;
  voice.announced = false;
  paintStage();
  watchPosition();
  api("/turn-config").catch(() => {});
  const [width, height] = prefs.resolution.split("x").map(Number);
  const [picture] = await Promise.all([
    camera.start({ request, camera: { width, height, fps: prefs.fps, deviceId: prefs.source === "fixed" ? "" : prefs.source, facing: prefs.facing } }),
    prefs.custom.on ? (run.models = [{ source: null, label: "Custom workflow", model: prefs.custom.workflowId }])
      : api(`/workflow?mode=${prefs.mode}&profile=${prefs.profile}&plates=${readsPlates() ? 1 : 0}`).then((reply) => { if (!run.light) run.models = reply.models; }).catch(() => {})
  ]);
  if (!picture) return;
  run.picture = picture;
  if (run.firstFrameAt) {
    $("video").srcObject = picture;
    await $("video").play().catch(() => {});
  }
  persistSession(run.session);
  sendTelemetry();
  paintAll();
  // Labels are hidden until the camera has been allowed once.
  fillSources();
}

function endRun() {
  if (!run.site) return;
  const ended = run.site;
  // Otherwise this device would briefly show its own last picture as someone else's live camera.
  state.nodes.delete(ended);
  if (run.watch !== null) navigator.geolocation.clearWatch(run.watch);
  if (run.session && run.firstFrameAt) {
    run.session.endedAt = new Date().toISOString();
    persistSession(run.session);
  }
  if (run.telemetry) api(`/sites/${ended}/telemetry`, { method: "POST", body: { ended: true } }).catch(() => {});
  Object.assign(run, { site: null, session: null, view: null, watch: null, position: null, payload: null, picture: null, telemetry: false, trail: [], cases: [] });
  $("video").srcObject = null;
  voice.stop();
  paintAll();
  paintSessions();
}

async function stop() {
  endRun();
  await camera.stop();
}
async function restart() {
  if (!run.site) return;
  await stop();
  await start();
}

function watchPosition() {
  if (!prefs.shareLocation || prefs.source === "fixed" || !navigator.geolocation) return;
  run.watch = navigator.geolocation.watchPosition(({ coords }) => {
    run.position = { lat: Number(coords.latitude.toFixed(6)), lng: Number(coords.longitude.toFixed(6)), accuracyM: Math.round(coords.accuracy) };
    const last = run.trail.at(-1);
    if (!last || Math.hypot(last.lat - run.position.lat, last.lng - run.position.lng) > 0.00005) run.trail.push({ lat: run.position.lat, lng: run.position.lng });
    if (run.trail.length > 500) run.trail.shift();
    if (run.session && !run.session.position) run.session.position = run.position;
    paintMap();
  }, () => {}, { enableHighAccuracy: true, maximumAge: 10000 });
}

let beat = 0;
async function sendTelemetry() {
  if (!run.site || !camera.active) return;
  const id = run.site;
  const metrics = run.view?.metrics || {};
  try {
    const detections = {};
    for (const item of run.view?.detections || []) detections[item.name] = (detections[item.name] || 0) + 1;
    await api(`/sites/${id}/telemetry`, { method: "POST", body: {
      position: phonePosition(), metrics: { ...metrics, fps: run.fps }, detections,
      helmet: { on: detections["rider with a helmet"] || 0, off: detections["rider without a helmet"] || 0 },
      mode: run.mode === "everyday" ? "everyday" : "traffic"
    } });
    run.telemetry = true;
    if (beat++ % 2 === 0) {
      const picture = await still($("video"), 480, 0.6);
      if (picture && run.site === id) await api(`/sites/${id}/frame`, { method: "PUT", jpeg: picture });
    }
  } catch {
    // The connection pill already shows a lost server, and the next beat retries.
  }
}

// ---- Painting
const tile = (label, value, note, level) => el("div", { class: "metric", data: { level: level || "" } }, el("span", {}, label), el("b", {}, value), el("small", {}, note));

function shownMetrics() {
  if (run.site === prefs.site && run.view) return { ...run.view.metrics, local: true };
  const node = state.nodes.get(prefs.site);
  return node && run.site !== prefs.site ? node.metrics : null;
}

function paintMetrics() {
  const data = shownMetrics();
  const open = state.incidents.filter((item) => OPEN.has(item.status));
  const urgent = open.filter((item) => item.severity === "critical" || item.escalated).length;
  const level = data ? riskLevel(data.risk) : "";
  const dash = "–";
  $("metrics").replaceChildren(
    tile("Risk score", data ? String(Math.round(data.risk)) : dash, data ? `${RISK_WORD[level]}, of 100` : "Camera off", level),
    tile("Traffic density", data ? String(Math.round(data.density)) : dash, data ? (data.local ? `${data.units} of ${site().capacity} car spaces` : "of 100") : "Camera off"),
    tile("Vehicles in view", data ? String(data.vehicles) : dash, data?.local ? `${data.counted} counted` : ""),
    tile("Vehicles per minute", data?.local ? String(data.flow) : dash, data?.local ? "last 60 seconds" : ""),
    tile("People in view", data ? String(data.people) : dash, data ? `limit ${site().crowdLimit}` : ""),
    tile("Detection score", data?.confidence ? percent(data.confidence) : dash, data?.confidence ? "mean confidence" : ""),
    tile("Open alerts", String(open.length), urgent ? `${urgent} urgent` : "none urgent", urgent ? "critical" : "")
  );
}

const LOAD_HINT = {
  "Road users": "People, cars, bikes and other road users.",
  "People and objects": "People and everyday objects in view.",
  Helmet: "Riders with a helmet and riders without one.",
  "Helmet, zoomed in": "Each motorcycle is enlarged and checked again for helmets.",
  "Number plate finder": "Each vehicle is enlarged to find its number plate.",
  "E-rickshaw": "E-rickshaws on the road.",
  "Auto rickshaw": "Auto rickshaws on the road.",
  "Triple riding": "More than two people on one two-wheeler.",
  "Text reader": "Signs and other text in the picture.",
  "Plate reader": "Reads each plate over several frames.",
  "Custom workflow": "The custom workflow selected in Settings."
};
function loadStep(status) {
  if (run.firstFrameAt) return "frame";
  if (/first annotated frame/i.test(status)) return "frame";
  if (/Loading the detection models/i.test(status)) return "models";
  if (/Starting the detection models|Connecting/i.test(status)) return "link";
  return "camera";
}
function paintLoader() {
  const box = $("stageLoad");
  if (!box) return;
  const local = run.site === prefs.site;
  const loading = Boolean(local && run.site && !run.firstFrameAt);
  box.hidden = !loading;
  if (!loading) return;
  const status = run.status || $("liveStatus").textContent || "Starting detection";
  const step = loadStep(status);
  const order = ["camera", "link", "models", "frame"];
  const at = order.indexOf(step);
  setText($("loadTitle"), status);
  setText($("loadTime"), `${Math.max(0, Math.round((Date.now() - (run.startedAt || Date.now())) / 1000))} s`);
  const pct = run.firstFrameAt ? 100 : [18, 40, 68, 88][Math.max(0, at)];
  $("loadBar").setAttribute("aria-valuenow", String(pct));
  $("loadBar").firstElementChild.style.width = `${pct}%`;
  for (const item of $("loadSteps").children) {
    const index = order.indexOf(item.dataset.step);
    item.dataset.state = index < at ? "done" : index === at ? "now" : "wait";
    if (index === at) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  }
  const models = $("loadModels");
  const list = run.models || [];
  if (models.childElementCount !== list.length) {
    models.replaceChildren(...list.map((item) => el("button", {
      type: "button",
      "aria-pressed": "false",
      onclick: (click) => {
        setText($("loadHint"), LOAD_HINT[item.label] || `${item.label} is loading.`);
        for (const button of models.children) button.setAttribute("aria-pressed", String(button === click.currentTarget));
      }
    }, item.label)));
  }
}
function paintStage() {
  const local = run.site === prefs.site;
  const live = local && camera.active;
  const preview = local && Boolean(camera.preview);
  const busy = Boolean(run.site) && !run.firstFrameAt;
  const node = state.nodes.get(prefs.site);
  const remote = !local && node;
  const here = site();
  $("video").hidden = !(live || preview);
  $("remote").hidden = !remote || !node.hasFrame;
  if (!remote) $("remote").removeAttribute("src");
  $("stageLive").hidden = !(Boolean(run.firstFrameAt) && live || remote);
  setText($("stageSite"), here.name);
  $("stageFps").hidden = !(live && run.fps);
  setText($("stageFps"), `${Math.round(run.fps)} fps`);
  paintLoader();
  const empty = $("stageEmpty");
  empty.hidden = Boolean(live || preview || (remote && node.hasFrame) || (local && busy));
  if (!empty.hidden) {
    const [title, text] = local && busy ? [$("liveStatus").textContent, "The first frames take a few seconds while the models load."]
      : run.site ? [`${here.name} has no live camera`, `This device is running ${site(run.site).name}.`]
        : !state.capabilities.inference ? ["Detection is not set up", "Add ROBOFLOW_API_KEY on the server to run the models. Everything else works."]
          : [`${here.name} has no live camera`, canOperate() ? "Start the camera to run detection from this device." : "Your account can watch live sites but not start one."];
    empty.replaceChildren(icon("camera"), el("b", {}, title), el("p", {}, text));
  }
  if (!run.site) setText($("liveStatus"), remote ? `Live from ${node.by}'s device` : $("stage").dataset.state === "error" || $("stage").dataset.state === "lost" ? run.status : "Camera off");
  for (const id of ["startBtn", "flipBtn", "checkBtn", "reportBtn", "reportBtn2", "sceneMode"]) $(id).hidden = !canOperate();
  if (run.site) $("startBtn").hidden = true;
  $("startBtn").disabled = !canOperate() || !state.capabilities.inference || Boolean(remote);
  $("stopBtn").hidden = !run.site;
  $("checkBtn").disabled = !live || !state.capabilities.gemini;
  $("checkBtn").title = state.capabilities.gemini ? "" : "Needs GEMINI_API_KEY on the server";
  $("flipBtn").disabled = prefs.source === "fixed" || busy;
  setText($("flipBtn"), prefs.facing === "user" ? "Back camera" : "Front camera");
  $("reportBtn").disabled = $("reportBtn2").disabled = !canOperate();
  for (const button of document.querySelectorAll("[data-mode]")) button.setAttribute("aria-pressed", String(button.dataset.mode === prefs.mode));
  if ($("siteSelect").value !== here.id) $("siteSelect").value = here.id;
}

function paintWall() {
  const stamp = Math.floor(Date.now() / 4000);
  const wall = $("wall");
  if (!wall.children.length || wall.children.length !== state.sites.length) {
    wall.replaceChildren(...state.sites.map((item) => el("button", { type: "button", class: "tile", data: { site: item.id }, onclick: () => selectSite(item.id) },
      el("span", { class: "tile-pic" }, icon("camera"), el("img", { alt: "", hidden: true }), el("span", { class: "tag" }, "Off")), el("b", {}), el("span", { class: "meta" }))));
  }
  for (const box of wall.children) {
    const item = site(box.dataset.site);
    const node = state.nodes.get(item.id);
    const live = Boolean(node) || (run.site === item.id && camera.active);
    const picture = box.querySelector("img");
    const tag = box.querySelector(".tag");
    box.setAttribute("aria-pressed", String(item.id === prefs.site));
    setText(box.querySelector("b"), item.name);
    setText(box.querySelector(".meta"), node ? `Risk ${Math.round(node.metrics.risk)} · ${node.metrics.vehicles} vehicles · ${node.metrics.people} people` : item.area);
    setText(tag, live ? "LIVE" : "Off");
    tag.classList.toggle("live-tag", live);
    if (node?.hasFrame) {
      const src = `/api/sites/${item.id}/frame?t=${stamp}`;
      if (picture.getAttribute("src") !== src) picture.src = src;
    }
    picture.hidden = !node?.hasFrame;
  }
  const node = state.nodes.get(prefs.site);
  if (node?.hasFrame && run.site !== prefs.site) {
    const src = `/api/sites/${prefs.site}/frame?t=${stamp}`;
    if ($("remote").getAttribute("src") !== src) $("remote").src = src;
    $("remote").alt = `Live picture from ${site().name}`;
  }
}

function paintRisk() {
  const data = shownMetrics();
  if (!data) return $("risk").replaceChildren(el("p", { class: "empty" }, "The score appears when this site is live."));
  const level = riskLevel(data.risk);
  const fill = el("i");
  fill.style.width = `${data.risk}%`;
  $("risk").replaceChildren(
    el("div", { class: "risk-head" }, el("b", {}, String(Math.round(data.risk))), el("span", {}, `of 100 · ${RISK_WORD[level]}`)),
    el("div", { class: "meter", data: { level }, role: "meter", "aria-valuenow": String(Math.round(data.risk)), "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Risk score" }, fill),
    data.local ? el("ul", { class: "parts" }, run.view.breakdown.map((part) => el("li", {}, el("span", {}, part.label), el("b", {}, `+${Math.round(part.points)}`), el("small", {}, part.detail))))
      : el("p", { class: "hint" }, "The breakdown is on the device running this camera.")
  );
}

function meter(value) {
  const fill = el("i");
  fill.style.width = `${Math.round((value || 0) * 100)}%`;
  return el("span", { class: "meter" }, fill);
}

function paintInference() {
  const live = camera.active && run.firstFrameAt;
  const phase = live ? "live" : run.errors.length && run.site ? "error" : camera.active ? "loading" : "idle";
  $("aiState").dataset.state = phase;
  setText($("aiState"), { live: "Running", error: "Model error", loading: "Loading models", idle: "Idle" }[phase]);
  setText($("aiNote"), run.errors.length && run.site ? `Latest message from Roboflow: ${run.errors[0].slice(0, 200)}` : "Roboflow workflow: detect, track, settle each class by vote, score, then alert");
  const view = live ? run.view : null;
  const step = (name, value) => el("div", {}, el("span", {}, name), el("b", {}, value));
  const tracked = view ? new Set(view.detections.filter((item) => item.trackId > -1 && item.trackId !== null && !item.source.startsWith("helmets")).map((item) => `${item.source}${item.trackId}`)).size : null;
  $("pipeline").replaceChildren(
    step("Frames read", live ? run.frames.toLocaleString("en-IN") : "–"),
    step("Speed", live && run.fps ? `${run.fps.toFixed(1)} fps` : "–"),
    step("Network delay", run.rtt !== null && live ? `${run.rtt} ms` : "–"),
    step("Detections", view ? String(view.detections.length) : "–"),
    step("Tracked", tracked === null ? "–" : String(tracked))
  );
  const rows = run.models.length ? run.models : [];
  $("models").tBodies[0].replaceChildren(...(rows.length ? rows.map((model) => {
    const mine = view?.detections.filter((item) => model.source === null || item.source === model.source) || [];
    const mean = mine.length ? mine.reduce((sum, item) => sum + (item.confidence || 0), 0) / mine.length : null;
    const texts = model.source === "plates" || model.source === "text";
    const known = model.source === "plates" ? (view?.vehicles || []).filter((item) => item.status === "read").length : 0;
    const reading = model.source === "plates" ? (known ? `${known} read` : "") : texts ? readText(run.payload).join(", ").slice(0, 60) : "";
    return el("tr", {}, el("td", {}, model.label), el("td", {}, el("code", {}, model.model)), el("td", {}, model.threshold ? percent(model.threshold) : "–"),
      el("td", {}, !view ? "–" : texts ? reading || "none" : String(mine.length)),
      el("td", {}, mean === null ? "–" : el("span", { class: "score" }, meter(mean), percent(mean))));
  }) : [el("tr", {}, el("td", { colSpan: 5, class: "empty" }, "The model list appears when the camera starts."))]));
}

const plateBadge = (status) => el("span", { class: "badge", data: { tone: { read: "medium", checked: "good" }[status] || "" } },
  { read: "Machine read", checked: "Checked", unclear: "Unreadable", none: "No plate seen" }[status]);
function paintVehicles() {
  const local = run.site === prefs.site && run.view;
  const list = local ? run.view.vehicles.filter((item) => item.violations.length || item.status !== "none").slice(0, 12) : [];
  setText($("vehicleNote"), local && run.light ? "Number plates and the helmet zoom are off for this session: Roboflow would not start with them. Stop and start to try again"
    : local && !run.readPlates ? "Plate reading is off: turn it on in Settings, in Traffic mode, with blur off"
    : "Vehicles from the last minute, violations first. Check every plate against its picture");
  if (!list.length) return $("vehicles").replaceChildren(el("p", { class: "empty" }, local ? "No violation or number plate seen in the last minute." : "Vehicles appear on the device running the camera."));
  $("vehicles").replaceChildren(...list.map((item) => el("article", { class: "vehicle" },
    el("div", { class: "plate-pic" }, item.picture ? el("img", { src: plateImage(item.picture), alt: `Number plate of ${item.kind} ${item.id}, enlarged` }) : icon("scan")),
    el("div", {},
      item.plate ? el("b", { class: "plate" }, showPlate(item.plate)) : el("b", {}, item.status === "none" ? "No plate in view" : "Plate unreadable"),
      el("p", { class: "meta" }, `${item.kind[0].toUpperCase()}${item.kind.slice(1)} ${item.id}`, item.plate ? ` · registered in ${parsePlate(item.plate).registered} · ${item.frames} frames agree` : item.reason && item.status !== "none" ? ` · ${item.reason.toLowerCase()}` : ""),
      el("div", { class: "row" }, plateBadge(item.status), item.violations.map((type) => el("span", { class: "badge", data: { tone: "high" } }, icon("alert"), RULES[type].label)))))));
}

const GROUP_OF = { person: "people", motorcycle: "bikes", bicycle: "bikes" };
function groupOf(name) {
  if (/without|three riders|overcrowded|elephant/.test(name)) return "alerts";
  if (/rickshaw/.test(name)) return "rickshaws";
  if (/rider/.test(name)) return "bikes";
  return GROUP_OF[name] || (/^(car|bus|truck|train|boat|number plate)$/.test(name) ? "vehicles" : "objects");
}
function paintDetections() {
  const box = $("detections");
  // Repainting under a pressed or focused button would swallow the tap.
  if (box.matches(":active") || box.querySelector(":focus-visible")) return;
  const local = run.site === prefs.site && run.view;
  const rows = new Map();
  if (local) for (const item of run.view.detections) {
    const row = rows.get(item.name) || { name: item.name, count: 0, best: 0 };
    row.count += 1;
    row.best = Math.max(row.best, item.confidence || 0);
    rows.set(item.name, row);
  }
  if (run.site === prefs.site) for (const name of run.ignored) rows.set(name, { name, count: 0, best: 0, wrong: true });
  if (!rows.size) return box.replaceChildren(el("p", { class: "empty" }, local ? "Nothing detected in this frame." : "Detections appear on the device running the camera."));
  box.replaceChildren(...GROUPS.map(([id, title]) => {
    const mine = [...rows.values()].filter((row) => groupOf(row.name) === id).sort((a, b) => b.count - a.count);
    return mine.length ? el("section", {}, el("h3", {}, title), mine.map((row) => el("div", { class: "det", data: { wrong: String(Boolean(row.wrong)) } },
      el("span", {}, row.wrong ? row.name : `${row.name} × ${row.count}`), meter(row.best), el("span", {}, row.best ? percent(row.best) : "–"),
      el("button", { type: "button", "aria-label": row.wrong ? `Count ${row.name} again` : `Mark ${row.name} as wrong`, onclick: () => toggleWrong(row) }, row.wrong ? "Undo" : "Wrong")))) : null;
  }).filter(Boolean));
}
function toggleWrong(row) {
  const marked = !run.ignored.has(row.name);
  if (marked) run.ignored.add(canonicalName(row.name));
  else run.ignored.delete(row.name);
  keep("wrong", { name: row.name, marked, confidence: row.best || null, count: row.count });
  document.activeElement?.blur();
  requestAnimationFrame(paintDetections);
}

function paintTalk() {
  const lines = run.site === prefs.site || !run.site ? run.lines : [];
  setText($("now"), lines[0]?.text || (run.site ? "Waiting for the first scene." : "Start a camera to hear and read what it sees."));
  $("transcript").replaceChildren(...lines.slice(1).map((line) => el("li", {}, el("time", {}, clock(line.at, true)), line.text)));
}

function openIncidents() {
  return state.incidents.filter((item) => OPEN.has(item.status)).sort((a, b) =>
    Number(b.escalated) - Number(a.escalated) || (a.status === "new" ? 0 : 1) - (b.status === "new" ? 0 : 1)
    || SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
function paintQueue() {
  const open = openIncidents();
  const fresh = open.filter((item) => item.status === "new").length;
  setText($("queueNote"), open.length ? `${fresh} waiting for someone, ${open.length - fresh} in progress` : "All clear");
  $("navCount").hidden = !open.length;
  setText($("navCount"), String(open.length));
  document.title = `${fresh ? `(${fresh}) ` : ""}CivicLens control room · AgentiQ Technologies`;
  $("queue").replaceChildren(...(open.length ? open.slice(0, 30).map((item) => el("li", { data: { escalated: String(item.escalated) } },
    el("button", { type: "button", class: "alert-row", onclick: () => showIncident(item.id) },
      el("span", { class: "line" }, el("b", {}, item.title), incidentBadges(item)[0]),
      el("span", { class: "sub" }, `${item.siteName} · ${ago(item.createdAt)}${item.sightings > 1 ? ` · seen ${item.sightings} times` : ""}`),
      el("span", { class: "line" }, el("span", { class: "row" }, incidentBadges(item).slice(1)), el("span", { class: "sub" }, item.confidence === null ? "" : `score ${percent(item.confidence)}`))
    ))) : [el("li", { class: "empty" }, "Nothing needs attention. Confirmed detections and operator reports appear here.")]));
}

function filtered() {
  const [status, severity, place] = [$("filterStatus").value, $("filterSeverity").value, $("filterSite").value];
  return state.incidents.filter((item) => (status === "all" || (status === "open" ? OPEN.has(item.status) : item.status === status)) && (!severity || item.severity === severity) && (!place || item.siteId === place));
}
function paintIncidents() {
  const rows = filtered();
  setText($("incidentNote"), `${rows.length} shown. Closed incidents and their pictures are deleted after ${state.storage.retentionDays} days.`);
  $("incidentTable").tBodies[0].replaceChildren(...(rows.length ? rows.slice(0, 300).map((item) => {
    const [severity, ...others] = incidentBadges(item);
    return el("tr", { onclick: () => showIncident(item.id) }, el("td", {}, el("button", { type: "button" }, item.ref)), el("td", {}, item.title), el("td", {}, severity), el("td", {}, item.siteName),
      el("td", {}, percent(item.confidence)), el("td", {}, el("span", { class: "row" }, others)), el("td", {}, dateTime(item.createdAt)));
  }) : [el("tr", {}, el("td", { colSpan: 7, class: "empty" }, "No incidents match these filters."))]));
}

function paintMap() {
  if (!map) return;
  map.setData({
    sites: state.sites, nodes: [...state.nodes.values()], incidents: openIncidents(), selected: prefs.site,
    trail: { points: run.trail, accuracyM: run.position?.accuracyM || 0 }
  });
}
function paintSites() {
  $("siteList").replaceChildren(...state.sites.map((item) => {
    const live = state.nodes.get(item.id);
    const open = state.incidents.filter((incident) => incident.siteId === item.id && OPEN.has(incident.status)).length;
    return el("li", { class: "site-card" },
      el("div", { class: "row" }, el("b", {}, item.name), el("span", { class: "grow" }), el("span", { class: "badge", data: { tone: live ? "good" : "" } }, live ? "Live" : "Off"), open ? el("span", { class: "badge", data: { tone: "high" } }, `${open} open`) : null),
      el("p", {}, item.area),
      el("p", {}, el("span", { class: "coords" }, `${item.lat.toFixed(5)}, ${item.lng.toFixed(5)}`), item.pin === "approximate" ? " · approximate, set the real spot" : ""),
      el("div", { class: "row" },
        el("button", { type: "button", onclick: () => map?.focus(item) }, "Show"),
        el("button", { type: "button", onclick: () => { selectSite(item.id); location.hash = "operations"; } }, "Open camera"),
        state.user.role === "admin" ? el("button", { type: "button", onclick: () => pinHere(item) }, "Set to my location") : null));
  }));
}
function pinHere(item) {
  if (!navigator.geolocation) return toast("This browser cannot share a location", "error");
  toast("Finding your location");
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (coords.accuracy > 100) return toast(`Your location is only good to ${Math.round(coords.accuracy)} m. Try outdoors, or drag the pin.`, "error");
    movePin(item.id, { lat: coords.latitude, lng: coords.longitude });
  }, () => toast("Your location is not available. Allow it in the browser, or drag the pin.", "error"), { enableHighAccuracy: true, timeout: 15000 });
}
async function movePin(id, point) {
  try {
    await changeSite(id, { lat: Number(point.lat.toFixed(6)), lng: Number(point.lng.toFixed(6)) });
    toast(`${site(id).name} moved`);
  } catch (error) {
    toast(error.message, "error");
    map.key = "";
    paintMap();
  }
}
async function changeSite(id, change) {
  const reply = await api(`/sites/${id}`, { method: "PATCH", body: change });
  mergeSite(reply.site);
}
function mergeSite(next) {
  state.sites = state.sites.map((item) => (item.id === next.id ? next : item));
  if (run.site === next.id) Object.assign(engine, { capacity: next.capacity, crowdLimit: next.crowdLimit });
  paintSites();
  paintWall();
  paintMap();
}

function persistSession(session) {
  saveSession(session);
  api("/sessions", { method: "POST", body: session }).catch(() => {});
}
async function paintSessions() {
  let list = loadSessions();
  try {
    const reply = await api("/sessions");
    if (Array.isArray(reply.sessions) && reply.sessions.length) list = reply.sessions;
  } catch { /* keep the copy on this device */ }
  $("sessions").replaceChildren(...(list.length ? list.slice(0, 10).map((item) => el("li", {},
    el("span", {}, `${dateTime(item.startedAt)} · ${item.place} · ${item.transcript.length} lines · ${item.samples?.length || 0} samples · ${item.wrong.length} marked`),
    el("button", { type: "button", onclick: () => download(`civiclens-${item.id}.json`, JSON.stringify(item, null, 2), "application/json") }, "Download"))) : [el("li", { class: "empty" }, "Each camera run is saved for this signed-in user.")]));
  const latest = list[0];
  if ($("sessionChart")) trendChart($("sessionChart"), (latest?.samples || []).map((item) => ({ at: item.at, density: item.density, risk: item.risk })), 60 * 60000);
}
function download(name, text, type) {
  const link = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function exportCsv() {
  // A leading = + - or @ would run as a formula in a spreadsheet.
  const cell = (value) => `"${String(value ?? "").replace(/^([=+\-@\t\r])/, "'$1").replaceAll('"', '""')}"`;
  const rows = filtered().map((item) => [item.ref, item.title, item.severity, item.siteName, item.status, item.confidence === null ? "" : Math.round(item.confidence * 100), item.position.lat, item.position.lng, item.createdAt, item.owner, item.dispatches.map((entry) => `${entry.agencyName} (${entry.state})`).join("; "), item.evidence,
    (item.vehicles || []).filter((entry) => entry.status === "checked").map((entry) => entry.plate).join("; ")]);
  const lines = [["Reference", "Incident", "Severity", "Site", "Status", "Score %", "Latitude", "Longitude", "Opened", "Owner", "Dispatches", "Evidence", "Checked plates"], ...rows].map((row) => row.map(cell).join(","));
  download(`civiclens-incidents-${new Date().toISOString().slice(0, 10)}.csv`, `\ufeff${lines.join("\r\n")}`, "text/csv");
}

const viewName = () => { const name = location.hash.slice(1); return ["operations", "incidents", "map", "settings"].includes(name) ? name : "operations"; };
function paintLive() {
  paintMetrics();
  paintRisk();
  paintDetections();
  paintVehicles();
  paintInference();
  paintTalk();
  trendChart($("trend"), history.get(prefs.site) || []);
  classBars($("mix"), run.site === prefs.site && run.view ? run.view.totals : []);
  setText($("stageFps"), `${Math.round(run.fps)} fps`);
  $("stageFps").hidden = !(camera.active && run.site === prefs.site && run.fps);
}
function paintAll() {
  paintStage();
  paintWall();
  paintQueue();
  const view = viewName();
  if (view === "operations") paintLive();
  if (view === "incidents") paintIncidents();
  if (view === "map") paintSites();
  paintMap();
}

function selectSite(id) {
  prefs.site = id;
  savePrefs();
  $("sceneCheck").hidden = true;
  paintAll();
}

// ---- Incidents
const drawer = $("drawer");
let openId = null;
const drawerActions = {
  state,
  change: async (path, body) => {
    const reply = await api(`/incidents/${openId}/${path}`, { method: "POST", body });
    mergeIncident(reply.incident);
    return reply;
  },
  showOnMap(item) {
    drawer.close();
    location.hash = "map";
    // The map is made on the first visit, so give it time to arrive.
    const wait = setInterval(() => { if (map?.view) clearInterval(wait), map.focus(item.position, 17); }, 200);
    setTimeout(() => clearInterval(wait), 10000);
  }
};
function showIncident(id) {
  const incident = state.incidents.find((item) => item.id === id);
  if (!incident) return;
  openId = id;
  renderIncident(drawer, incident, drawerActions);
  if (!drawer.open) drawer.showModal();
}
drawer.addEventListener("close", () => { openId = null; closeIncident(); });
drawer.addEventListener("click", (event) => { if (event.target === drawer) drawer.close(); });

function mergeIncident(incident) {
  const index = state.incidents.findIndex((item) => item.id === incident.id);
  if (index < 0) state.incidents.unshift(incident);
  else state.incidents[index] = incident;
  if (openId === incident.id) renderIncident(drawer, incident, drawerActions);
  paintQueue();
  paintMetrics();
  if (viewName() === "incidents") paintIncidents();
  if (viewName() === "map") paintSites();
  paintMap();
}

let audio = null;
function chime(severity) {
  if (!prefs.sound || !["critical", "high"].includes(severity)) return;
  audio ||= new AudioContext();
  if (audio.state === "suspended") audio.resume().catch(() => {});
  (severity === "critical" ? [880, 660, 880, 660] : [660, 880]).forEach((pitch, index) => {
    const tone = audio.createOscillator();
    const level = audio.createGain();
    const at = audio.currentTime + index * 0.18;
    tone.frequency.value = pitch;
    level.gain.setValueAtTime(0.0001, at);
    level.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
    level.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
    tone.connect(level).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.17);
  });
}

function openReport(preset = {}) {
  $("reportSite").value = preset.siteId || prefs.site;
  $("reportType").value = preset.type || "accident";
  $("reportSeverity").value = preset.severity || state.incidentTypes[$("reportType").value].severity;
  $("reportText").value = preset.evidence || "";
  $("reportDialog").preset = preset;
  $("reportDialog").showModal();
}
async function sendReport() {
  const { preset } = $("reportDialog");
  const siteId = $("reportSite").value;
  const onCamera = run.site === siteId && camera.active;
  try {
    const picture = onCamera ? await still($("video")) : null;
    const { incident } = await api("/incidents", { method: "POST", body: {
      type: $("reportType").value, siteId, severity: $("reportSeverity").value, evidence: $("reportText").value,
      source: preset.source || "operator", confidence: preset.confidence ?? null, position: onCamera ? phonePosition() : undefined
    } });
    if (picture && !incident.hasSnapshot) await api(`/incidents/${incident.id}/snapshot`, { method: "PUT", jpeg: picture }).catch(() => {});
    mergeIncident(state.incidents.find((item) => item.id === incident.id) || incident);
    showIncident(incident.id);
  } catch (error) {
    toast(error.message, "error");
  }
}

async function checkScene() {
  const box = $("sceneCheck");
  const button = $("checkBtn");
  const checked = prefs.site;
  button.disabled = true;
  box.hidden = false;
  box.replaceChildren(el("p", {}, "Checking this picture for accidents, fire, flooding and other hazards."));
  try {
    const picture = await still($("video"), 1280, 0.85);
    if (!picture) throw new Error("There is no picture to check yet");
    const reply = await api("/assess", { method: "POST", jpeg: picture });
    box.replaceChildren(
      el("div", { class: "row" }, el("b", {}, "AI scene check"), el("span", { class: "badge" }, `${clock(Date.now(), true)} · ${reply.model}`), reply.visibility === "clear" ? null : el("span", { class: "badge", data: { tone: "medium" } }, `Visibility ${reply.visibility}`)),
      el("p", {}, reply.summary),
      reply.hazards.length ? el("ul", {}, reply.hazards.map((item) => el("li", {}, el("span", {}, el("b", {}, `${item.title} · ${percent(item.confidence)}`), el("br"), item.evidence),
        el("button", { type: "button", onclick: () => openReport({ ...item, siteId: checked, source: "scene-check" }) }, "Open incident")))) : el("p", { class: "hint" }, "No hazards found in this picture. This is an AI reading of one still, so keep watching the feed.")
    );
  } catch (error) {
    box.replaceChildren(el("p", { class: "error" }, error.message));
  }
  paintStage();
}

// ---- Settings
async function setupCameras() {
  const panel = $("thirdPartyPanel");
  const admin = state.user.role === "admin";
  panel.hidden = !admin;
  if (!admin) return;
  $("cameraSite").replaceChildren(...state.sites.map((item) => el("option", { value: item.id }, item.name)));
  $("cameraSite").value = prefs.site;
  const paint = async () => {
    const reply = await api("/cameras");
    const row = reply.cameras.find((item) => item.siteId === $("cameraSite").value);
    $("cameraUrl").value = "";
    $("cameraUrl").placeholder = row ? row.address : "rtsp://user:password@camera-ip:554/Streaming/Channels/102";
    setText($("cameraStatus"), row ? `${row.stored ? "Saved on this server" : "Set in the server environment"}: ${row.address}` : "No third-party camera on this site yet.");
  };
  $("cameraSite").onchange = () => paint().catch((error) => toast(error.message, "error"));
  const busy = (on) => { $("cameraForm").querySelector("button[type=submit]").disabled = on; $("cameraClear").disabled = on; };
  $("cameraForm").onsubmit = async (event) => {
    event.preventDefault();
    busy(true);
    try {
      const reply = await api(`/sites/${$("cameraSite").value}/camera`, { method: "PUT", body: { rtspUrl: $("cameraUrl").value } });
      state.rtspSites = reply.rtspSites;
      $("cameraUrl").value = "";
      await fillSources();
      await paint();
      toast("Camera saved. Choose Fixed camera at the site, then start.");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      busy(false);
    }
  };
  $("cameraClear").onclick = async () => {
    busy(true);
    try {
      const reply = await api(`/sites/${$("cameraSite").value}/camera`, { method: "DELETE" });
      state.rtspSites = reply.rtspSites;
      await fillSources();
      await paint();
      toast("Saved camera removed.");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      busy(false);
    }
  };
  await paint().catch((error) => toast(error.message, "error"));
}
async function fillSources() {
  const cameras = await listCameras();
  const options = [["", "Default camera on this device"], ...cameras.map((item) => [item.id, item.label]), ...(state.rtspSites.length ? [["fixed", `Fixed camera at the site (${state.rtspSites.length} set up)`]] : [])];
  $("sourceSelect").replaceChildren(...options.map(([value, label]) => el("option", { value }, label)));
  if (prefs.source && !options.some(([value]) => value === prefs.source)) prefs.source = "";
  $("sourceSelect").value = prefs.source;
}
function bind(id, key, { number, on = "change", then } = {}) {
  const input = $(id);
  if (input.type === "checkbox") input.checked = prefs[key];
  else input.value = String(prefs[key]);
  input.addEventListener(on, () => {
    prefs[key] = input.type === "checkbox" ? input.checked : number ? Number(input.value) : input.value;
    savePrefs();
    then?.();
  });
}
function setupSettings() {
  bind("resolution", "resolution");
  bind("fps", "fps", { number: true });
  bind("shareLocation", "shareLocation");
  bind("profile", "profile");
  bind("region", "region");
  bind("timeout", "timeout", { number: true });
  bind("privacy", "privacy");
  bind("plates", "plates");
  $("sourceSelect").addEventListener("change", (event) => { prefs.source = event.target.value; prefs.facing = ""; savePrefs(); paintStage(); });
  setupCameras();
  const { custom } = prefs;
  $("custom").checked = custom.on;
  $("customFields").hidden = !custom.on;
  $("custom").addEventListener("change", (event) => { custom.on = event.target.checked; $("customFields").hidden = !custom.on; savePrefs(); });
  for (const [id, key] of [["cWorkspace", "workspaceName"], ["cWorkflow", "workflowId"], ["cInput", "imageInputName"], ["cStream", "streamOutputNames"], ["cData", "dataOutputNames"]]) {
    $(id).value = custom[key];
    $(id).addEventListener("change", () => { custom[key] = $(id).value.trim(); savePrefs(); });
  }
  $("rules").replaceChildren(...Object.entries(RULES).map(([id, rule]) => el("label", { class: "check" },
    el("input", { type: "checkbox", checked: prefs.rules[id], onchange: (event) => { prefs.rules[id] = event.target.checked; savePrefs(); } }), el("span", {}, rule.label, el("small", {}, rule.detail)))));
  $("agencies").replaceChildren(
    ...state.agencies.map((agency) => el("div", { class: "agency" }, icon(agency.id), el("span", {}, el("b", {}, agency.name), el("small", {}, agency.phone ? `${agency.role} · call ${agency.phone}` : `${agency.role} · no number set`)),
      el("span", { class: "badge", data: { tone: agency.connected ? "good" : "" } }, agency.connected ? "Connected" : "Log only"))),
    el("p", { class: "hint" }, state.dispatchLive ? "Live dispatch is on. Connected agencies receive a message when an operator confirms." : "Live dispatch is off. Dispatches are recorded here and no agency is contacted."));
  $("siteForms").replaceChildren(...state.sites.map((item) => {
    const name = el("input", { value: item.name, maxlength: "60" });
    const capacity = el("input", { type: "number", min: "2", max: "500", value: String(item.capacity) });
    const crowd = el("input", { type: "number", min: "3", max: "1000", value: String(item.crowdLimit) });
    const isAdmin = state.user.role === "admin";
    for (const input of [name, capacity, crowd]) input.disabled = !isAdmin;
    return el("form", { class: "site-form", onsubmit: async (event) => {
      event.preventDefault();
      try {
        await changeSite(item.id, { name: name.value, capacity: Number(capacity.value), crowdLimit: Number(crowd.value) });
        toast(`${name.value} saved`);
      } catch (error) { toast(error.message, "error"); }
    } }, el("label", {}, "Site", name), el("label", {}, "Car spaces", capacity), el("label", {}, "Crowd limit", crowd), isAdmin ? el("button", {}, "Save") : null);
  }));
  const yes = (on, good, bad) => el("dd", {}, el("span", { class: "badge", data: { tone: on ? "good" : "medium" } }, on ? good : bad));
  $("system").replaceChildren(
    el("dt", {}, "Detection"), yes(state.capabilities.inference, "Roboflow key set", "Needs ROBOFLOW_API_KEY"),
    el("dt", {}, "Scene check and voice"), yes(state.capabilities.gemini, "Gemini key set", "Needs GEMINI_API_KEY"),
    el("dt", {}, "Map"), yes(Boolean(state.maps.key), "Google Maps key set", "OpenStreetMap, no Google key"),
    el("dt", {}, "Storage"), yes(state.storage.durable, state.storage.database === "postgresql" ? "Saved to PostgreSQL" : "Saved to disk", "Memory only, lost on restart"),
    el("dt", {}, "Dispatch"), yes(state.dispatchLive, "Live", "Log only"),
    el("dt", {}, "Vision model"), el("dd", {}, el("code", {}, state.capabilities.visionModel)));
}

// ---- Start-up
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("themeBtn").replaceChildren(icon(theme === "dark" ? "sun" : "moon"));
  $("themeBtn").setAttribute("aria-label", theme === "dark" ? "Use light mode" : "Use dark mode");
  $("themeBtn").title = $("themeBtn").getAttribute("aria-label");
  map?.setTheme(theme === "dark");
}
function paintSound() {
  $("soundBtn").replaceChildren(icon(prefs.sound ? "sound" : "mute"));
  $("soundBtn").setAttribute("aria-label", prefs.sound ? "Turn alert sounds off" : "Turn alert sounds on");
  $("soundBtn").title = $("soundBtn").getAttribute("aria-label");
}
function paintVoice() {
  $("voiceBtn").setAttribute("aria-pressed", String(prefs.voice));
  setText($("voiceBtn"), prefs.voice ? "Voice on" : "Voice off");
}

function route() {
  const name = viewName();
  for (const section of document.querySelectorAll("[data-view]")) section.hidden = section.dataset.view !== name;
  for (const link of document.querySelectorAll("nav a")) link.toggleAttribute("aria-current", link.hash === `#${name}`);
  // One map serves both views. It moves between them, so Google counts one map load per visit.
  const spot = name === "map" ? $("bigMap") : name === "operations" ? $("miniMap") : null;
  if (spot && !map) {
    const host = el("div", { class: "map-host" });
    spot.append(host);
    map = new SiteMap(host, {
      maps: state.maps, dark: document.documentElement.dataset.theme === "dark",
      onSite: (id) => { selectSite(id); toast(`${site(id).name} selected`); }, onIncident: showIncident, onMove: movePin,
      onProvider(provider, reason) {
        $("mapTraffic").hidden = provider !== "google";
        setText($("miniNote"), provider === "google" ? "Google Maps, live traffic" : "OpenStreetMap");
        setText($("mapNote"), provider === "google" ? "Google Maps with live traffic. Dashed pins are approximate until someone sets the real spot."
          : reason === "refused" ? "Google Maps refused the key, so this is OpenStreetMap. Check the key's billing and allowed websites."
            : "OpenStreetMap. Add GOOGLE_MAPS_API_KEY on the server for Google Maps with live traffic.");
      }
    });
  } else if (spot && map.box.parentElement !== spot) {
    spot.append(map.box);
    requestAnimationFrame(() => { map.resize(); map.showAll(); });
  }
  if (name === "settings") { paintSessions(); paintUsage(); }
  paintAll();
  window.scrollTo(0, 0);
}

let events = null;
let pulse = [];
async function refresh() {
  const next = await api("/state");
  Object.assign(state, next, { nodes: new Map(next.nodes.map((node) => [node.siteId, node])) });
}
function listen() {
  events?.close();
  events = new EventSource("/api/events");
  let first = true;
  events.addEventListener("open", async () => {
    $("link").dataset.state = "up";
    setText($("link"), "Connected");
    // Anything that happened while the stream was down is in the full state.
    if (!first) await refresh().then(paintAll).catch(() => {});
    first = false;
  });
  events.addEventListener("error", () => {
    $("link").dataset.state = "down";
    setText($("link"), "Reconnecting");
    // A stream that ends because the session ended would otherwise retry forever.
    if (events.readyState === EventSource.CLOSED) setTimeout(() => api("/session").then(({ user }) => (user ? listen() : location.reload())).catch(() => listen()), 3000);
  });
  events.addEventListener("notice", (event) => {
    const notice = JSON.parse(event.data);
    toast(notice.text || "The CivicLens agent sent a notice");
    if (notice.proposal) showProposal(notice.proposal);
  });
  events.addEventListener("incident", (event) => {
    const incident = JSON.parse(event.data);
    const known = state.incidents.find((item) => item.id === incident.id);
    mergeIncident(incident);
    if (!known || (incident.escalated && !known.escalated)) {
      chime(incident.severity);
      toast(`${known ? "Not acknowledged" : "New alert"}: ${incident.title}, ${incident.siteName}`, incident.severity === "critical" ? "error" : "info");
    }
  });
  events.addEventListener("node", (event) => {
    const node = JSON.parse(event.data);
    const look = (item) => (item ? `${item.by}${item.hasFrame}` : "");
    const before = look(state.nodes.get(node.siteId));
    if (node.ended) state.nodes.delete(node.siteId);
    else {
      state.nodes.set(node.siteId, node);
      if (run.site !== node.siteId) addHistory(node.siteId, node.metrics);
    }
    if (before !== look(state.nodes.get(node.siteId))) paintStage();
    if (viewName() === "map") paintSites();
    paintMap();
    run.dirty = true;
  });
  events.addEventListener("site", (event) => mergeSite(JSON.parse(event.data)));
}

const every = (ms, work) => pulse.push(setInterval(work, ms));
function open() {
  $("login").hidden = true;
  $("shell").hidden = false;
  setText($("who"), state.user.name === "local" ? "Local admin" : `${state.user.name}, ${state.user.role}`);
  $("signOut").hidden = state.user.name === "local";
  if (!state.sites.some((item) => item.id === prefs.site)) prefs.site = state.sites[0].id;
  const siteOptions = () => state.sites.map((item) => el("option", { value: item.id }, item.name));
  $("siteSelect").replaceChildren(...siteOptions());
  $("reportSite").replaceChildren(...siteOptions());
  $("chatReportSite").replaceChildren(...siteOptions());
  $("filterSite").replaceChildren(el("option", { value: "" }, "All sites"), ...siteOptions());
  $("reportType").replaceChildren(...Object.entries(state.incidentTypes).map(([id, type]) => el("option", { value: id }, type.title)));
  $("chatReportType").replaceChildren(...Object.entries(state.incidentTypes).map(([id, type]) => el("option", { value: id }, type.title)));
  $("reportSeverity").replaceChildren(...SEVERITY_ORDER.map((item) => el("option", { value: item }, item[0].toUpperCase() + item.slice(1))));
  $("chatReportSeverity").replaceChildren(...SEVERITY_ORDER.map((item) => el("option", { value: item }, item[0].toUpperCase() + item.slice(1))));
  const warnings = [
    !state.capabilities.inference && "Detection is off until ROBOFLOW_API_KEY is set on the server.",
    !state.storage.durable && "Incidents are in memory only and will be lost on restart. Check DATA_DIR."
  ].filter(Boolean);
  $("banner").hidden = !warnings.length;
  $("banner").replaceChildren(...warnings.map((text) => el("span", {}, text)));
  voice.gemini = state.capabilities.gemini;
  voice.on = prefs.voice;
  voice.lang = $("langSelect").value = prefs.lang;
  voice.describe();
  $("mapEdit").hidden = state.user.role !== "admin";
  setupSettings();
  setupChat();
  showAgentAlert();
  fillSources();
  paintVoice();
  listen();
  route();
  const tick = () => setText($("clock"), `${clock(Date.now(), true)} IST`);
  tick();
  every(1000, tick);
  every(400, () => {
    if (run.site && !run.firstFrameAt) paintLoader();
    if (!run.dirty || document.hidden) return;
    run.dirty = false;
    if (viewName() === "operations") paintLive();
  });
  every(1000, followCases);
  every(2000, () => { sendTelemetry(); if (viewName() === "operations") paintWall(); });
  every(5000, async () => {
    if (run.sessionDirty && run.session) persistSession(run.session), run.sessionDirty = false;
    if (camera.active) run.rtt = await camera.roundTrip();
    if (viewName() === "settings" && run.payload) {
      setText($("rawCount"), `${run.frames} frames this session. Latest:`);
      setText($("raw"), JSON.stringify(run.payload, (key, value) => (key === "plate_pictures" ? `${value?.length || 0} pictures` : value), 2).slice(0, 20000));
    }
  });
  every(30000, paintQueue);
}

function showLogin(configured) {
  pulse.forEach(clearInterval);
  pulse = [];
  events?.close();
  if (run.site) stop();
  if (drawer.open) drawer.close();
  $("shell").hidden = true;
  $("login").hidden = false;
  $("loginSetup").hidden = configured;
  $("loginForm").querySelector("button").disabled = !configured;
  if (configured) $("loginName").focus();
}
whenSignedOut(() => { if ($("login").hidden) showLogin(true); });

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").hidden = true;
  try {
    await api("/login", { method: "POST", body: { name: $("loginName").value, password: $("loginPassword").value } });
    // A clean load leaves nothing on screen from whoever was signed in before.
    location.reload();
  } catch (error) {
    $("loginError").hidden = false;
    setText($("loginError"), error.message);
  }
});
$("signOut").addEventListener("click", async () => {
  await stop();
  await api("/logout", { method: "POST" }).catch(() => {});
  location.reload();
});

$("startBtn").addEventListener("click", start);
$("stopBtn").addEventListener("click", stop);
$("siteSelect").addEventListener("change", (event) => selectSite(event.target.value));
for (const button of document.querySelectorAll("[data-mode]")) button.addEventListener("click", () => {
  if (prefs.mode === button.dataset.mode) return;
  prefs.mode = button.dataset.mode;
  savePrefs();
  paintStage();
  // Each scene runs its own set of models, so a running camera has to reconnect.
  restart();
});
$("checkBtn").addEventListener("click", checkScene);
$("flipBtn").addEventListener("click", () => {
  prefs.facing = prefs.facing === "user" ? "environment" : "user";
  savePrefs();
  paintStage();
  restart();
});
function turnPicture() {
  const stage = $("stage");
  $("video").dataset.turn = prefs.turn ? String(prefs.turn) : "";
  // Turned a quarter, the picture's width runs along the stage's height.
  $("video").style.setProperty("--turned-w", `${stage.clientHeight}px`);
  $("video").style.setProperty("--turned-h", `${stage.clientWidth}px`);
  $("rotateBtn").setAttribute("aria-label", `Rotate the picture. Now at ${prefs.turn} degrees`);
}
$("rotateBtn").addEventListener("click", () => { prefs.turn = (prefs.turn + 90) % 360; savePrefs(); turnPicture(); });
new ResizeObserver(turnPicture).observe($("stage"));
$("fullBtn").addEventListener("click", async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  try {
    await $("stage").requestFullscreen();
  } catch {
    // iPhone Safari only allows full screen on the video itself.
    $("video").webkitEnterFullscreen?.();
  }
});
$("reportBtn").addEventListener("click", () => openReport());
$("reportBtn2").addEventListener("click", () => openReport());
$("reportType").addEventListener("change", (event) => { $("reportSeverity").value = state.incidentTypes[event.target.value].severity; });
$("reportCancel").addEventListener("click", () => $("reportDialog").close());
$("reportForm").addEventListener("submit", sendReport);
$("exportBtn").addEventListener("click", exportCsv);
for (const id of ["filterStatus", "filterSeverity", "filterSite"]) $(id).addEventListener("change", paintIncidents);
$("mapAll").addEventListener("click", () => map?.showAll());
$("mapTraffic").addEventListener("click", (event) => {
  const on = event.currentTarget.getAttribute("aria-pressed") !== "true";
  event.currentTarget.setAttribute("aria-pressed", String(on));
  map?.setTraffic(on);
});
$("mapEdit").addEventListener("click", (event) => {
  const on = event.currentTarget.getAttribute("aria-pressed") !== "true";
  event.currentTarget.setAttribute("aria-pressed", String(on));
  setText(event.currentTarget, on ? "Done moving pins" : "Move pins");
  map?.setEditing(on);
  if (on) toast("Drag a pin to its real spot. Everyone sees the change.");
});
$("themeBtn").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  settings.write("theme", next);
  applyTheme(next);
});
$("soundBtn").addEventListener("click", () => { prefs.sound = !prefs.sound; savePrefs(); paintSound(); chime("high"); });
$("voiceBtn").addEventListener("click", () => {
  prefs.voice = voice.on = !prefs.voice;
  savePrefs();
  paintVoice();
  if (prefs.voice) voice.unlock();
  else voice.stop();
});
$("langSelect").addEventListener("change", (event) => {
  prefs.lang = event.target.value;
  savePrefs();
  voice.stop();
  voice.lang = prefs.lang;
  voice.describe();
  run.speech = {};
  run.narrator = new Narrator();
});
window.addEventListener("hashchange", () => { if (!$("shell").hidden) route(); });
window.addEventListener("pagehide", () => { camera.stop(false); });
window.addEventListener("resize", () => { if (!$("shell").hidden && viewName() === "operations") paintLive(); });

const chatHistory = [];
const Hear = window.SpeechRecognition || window.webkitSpeechRecognition;
let chatBound = false;
let chatTalk = false;
let chatBusy = false;
let chatHear = null;
let chatDuplex = null;
const liveLines = new Map();
const liveFinal = new Map();
const chatLang = () => ({ en: "en-IN", hi: "hi-IN", as: "as-IN" }[prefs.lang] || "en-IN");
function setChatState(state, label) {
  $("chatPanel").dataset.state = state;
  setText($("chatStatus"), label);
}
function showProposal(proposal) {
  const box = $("chatProposals");
  if (!box || !proposal) return;
  box.hidden = false;
  box.replaceChildren(el("p", {}, `Approve ${proposal.action} for ${proposal.ref}?`),
    el("div", { class: "row" },
      el("button", { type: "button", class: "primary", onclick: () => decideProposal(proposal.id, "approve") }, "Approve"),
      el("button", { type: "button", onclick: () => decideProposal(proposal.id, "reject") }, "Reject")));
}
async function decideProposal(id, decision) {
  try {
    await api(`/chat/proposals/${id}/${decision}`, { method: "POST", body: {} });
    $("chatProposals").hidden = true;
    toast(decision === "approve" ? "Approved" : "Rejected");
    refresh().then(paintAll).catch(() => {});
  } catch (error) { toast(error.message, "error"); }
}
function paintChat(typing = false) {
  const rows = chatHistory.length
    ? chatHistory.map((item) => el("li", { data: { role: item.role } }, item.content))
    : [el("li", { class: "empty" }, "Ask about incidents, camera times, the Golaghat proposal, or say “report a helmet at Dhansiri ghat”.")];
  if (typing) rows.push(el("li", { class: "typing" }, "Gemma is checking the control room…"));
  $("chatLog").replaceChildren(...rows);
  $("chatLog").scrollTop = $("chatLog").scrollHeight;
}
function fillChatReport(draft) {
  if (!draft?.type) return;
  $("chatReportType").value = draft.type;
  if (draft.siteId) $("chatReportSite").value = draft.siteId;
  $("chatReportSeverity").value = draft.severity || state.incidentTypes[draft.type]?.severity || "medium";
  $("chatReportText").value = draft.evidence || "";
  $("chatReport").hidden = false;
}
function speakChat(text) {
  if (!chatTalk || !text) return Promise.resolve();
  voice.stop();
  return speakChatLine(text, { lang: prefs.lang, gemini: voice.gemini });
}
function stopHear() {
  chatHear?.stop();
  chatHear = null;
}
function stopDuplex() {
  chatDuplex?.stop();
  chatDuplex = null;
  liveLines.clear();
  liveFinal.clear();
}
function paintLiveLine(id, role, text, replace = false) {
  let index = liveLines.get(id);
  if (index == null) {
    chatHistory.push({ role, content: "" });
    index = chatHistory.length - 1;
    liveLines.set(id, index);
  }
  chatHistory[index].content = replace ? text : `${chatHistory[index].content}${text}`;
  paintChat();
}
async function onDuplexEvent(event) {
  if (event.event_type === "output.transcript.start") {
    liveFinal.set(event.transcript_id, "");
    paintLiveLine(event.transcript_id, event.source === "user" ? "user" : "assistant", "");
  } else if (event.event_type === "output.transcript.delta" && event.text) {
    const id = event.transcript_id;
    const role = event.source === "user" ? "user" : "assistant";
    if (event.transcription_type === "interim") {
      paintLiveLine(id, role, `${liveFinal.get(id) || ""}${event.text}`, true);
    } else {
      liveFinal.set(id, `${liveFinal.get(id) || ""}${event.text}`);
      paintLiveLine(id, role, liveFinal.get(id), true);
    }
  } else if (event.event_type === "function_call") {
    let args = event.arguments;
    if (typeof args === "string") {
      try { args = JSON.parse(args); } catch { args = {}; }
    }
    try {
      const reply = await api("/chat/duplex/tool", { method: "POST", body: { name: event.name, arguments: args || {} } });
      chatDuplex?.send({ event_type: "function_result", call_id: event.call_id, name: event.name, is_error: Boolean(reply.result?.error), result: reply.result });
      if (reply.proposals?.[0]) showProposal(reply.proposals[0]);
      if (reply.draft) fillChatReport(reply.draft);
    } catch (error) {
      chatDuplex?.send({ event_type: "function_result", call_id: event.call_id, name: event.name, is_error: true, result: { error: error.message } });
    }
  } else if (event.event_type === "interaction.requires_reconnection") {
    toast("The duplex conversation needs the microphone again");
  } else if (event.event_type === "error") {
    toast(event.error?.message || event.message || "Duplex conversation failed", "error");
  }
}
async function startTalk() {
  voice.stop();
  stopHear();
  stopChatVoice();
  try {
    chatDuplex = await startDuplex({
      onEvent: onDuplexEvent,
      onState: (state) => setChatState(state === "live" ? "listen" : "wait", state === "live" ? "Duplex · live" : "Duplex · connecting"),
      siteId: prefs.site,
      getFrame: async () => {
        if (!camera.active) return "";
        return stillBase64(640, 0.7, 48000);
      }
    });
    $("chatMic").setAttribute("aria-pressed", "true");
  } catch (error) {
    stopDuplex();
    toast(error.message, "error");
    startHear();
  }
}
function startHear() {
  if (!Hear) {
    toast("This browser cannot hear voice commands", "error");
    chatTalk = false;
    $("chatMic").setAttribute("aria-pressed", "false");
    setChatState("ready", "Gemma · ready");
    return;
  }
  stopHear();
  chatHear = new Hear();
  chatHear.lang = chatLang();
  chatHear.interimResults = true;
  chatHear.onresult = (event) => {
    const said = [...event.results].map((item) => item[0].transcript).join(" ").trim();
    $("chatInput").value = said;
    if (event.results[event.results.length - 1].isFinal && said) $("chatForm").requestSubmit();
  };
  chatHear.onerror = () => {};
  chatHear.onend = () => {
    if (chatTalk && !chatBusy && !$("chatPanel").hidden) startHear();
  };
  try { chatHear.start(); } catch { /* already started */ }
  $("chatMic").setAttribute("aria-pressed", "true");
  setChatState("listen", "Gemma · listening");
}
async function sendChat(text) {
  if (!text || chatBusy) return;
  chatBusy = true;
  stopDuplex();
  stopHear();
  chatHistory.push({ role: "user", content: text });
  $("chatInput").value = "";
  setChatState("wait", "Gemma · thinking");
  paintChat(true);
  try {
    const reply = await api("/chat", { method: "POST", body: { messages: chatHistory } });
    chatHistory.push({ role: "assistant", content: reply.reply });
    paintChat();
    if (reply.proposals?.[0]) showProposal(reply.proposals[0]);
    if (reply.draft) fillChatReport(reply.draft);
    await speakChat(reply.reply);
  } catch (error) {
    chatHistory.push({ role: "assistant", content: error.message });
    paintChat();
  }
  chatBusy = false;
  if (chatTalk) startTalk();
  else setChatState("ready", "Gemma · ready");
}

function showAgentAlert() {
  const box = $("agentAlert");
  if (!box || sessionStorage.getItem("civiclens.agentAlert") === "1") return;
  box.hidden = false;
  $("agentAlertOpen").onclick = () => {
    box.hidden = true;
    sessionStorage.setItem("civiclens.agentAlert", "1");
    $("chatPanel").hidden = false;
    $("chatBtn").setAttribute("aria-pressed", "true");
    $("chatInput").focus();
  };
  $("agentAlertClose").onclick = () => {
    box.hidden = true;
    sessionStorage.setItem("civiclens.agentAlert", "1");
  };
}
async function paintUsage() {
  const box = $("usage");
  if (!box) return;
  try {
    const data = await api("/usage");
    const names = { roboflow: "Roboflow", gemini: "Gemini", openrouter: "OpenRouter" };
    const cards = Object.entries(names).map(([id, label]) => {
      const item = data.providers?.[id] || { calls: 0, ok: 0, failed: 0 };
      return el("article", {}, el("b", {}, label), el("span", {}, `${item.calls} calls · ${item.ok} ok · ${item.failed} failed`));
    });
    box.replaceChildren(el("div", { class: "usage-grid" }, cards.length ? cards : el("p", { class: "empty" }, "No API calls recorded yet.")));
  } catch (error) {
    box.replaceChildren(el("p", { class: "empty" }, error.message));
  }
}

function setupChat() {
  if (chatBound) return;
  chatBound = true;
  $("chatMic").replaceChildren(icon("mic"));
  $("chatClose").replaceChildren(icon("close"));
  $("chatSend").replaceChildren(icon("send"));
  $("agentAlertClose")?.replaceChildren(icon("close"));
  $("chatBtn").addEventListener("click", () => {
    const open = $("chatPanel").hidden;
    $("chatPanel").hidden = !open;
    $("chatBtn").setAttribute("aria-pressed", String(open));
    if (open) $("chatInput").focus();
    else { chatTalk = false; stopDuplex(); stopHear(); stopChatVoice(); }
  });
  $("chatClose").addEventListener("click", () => {
    $("chatPanel").hidden = true;
    $("chatBtn").setAttribute("aria-pressed", "false");
    chatTalk = false;
    stopDuplex();
    stopHear();
    stopChatVoice();
    $("chatMic").setAttribute("aria-pressed", "false");
  });
  $("chatMic").addEventListener("click", () => {
    chatTalk = !chatTalk;
    if (chatTalk) { unlockChatVoice(); startTalk(); }
    else {
      stopDuplex();
      stopHear();
      stopChatVoice();
      $("chatMic").setAttribute("aria-pressed", "false");
      setChatState("ready", "Gemma · ready");
    }
  });
  $("chatInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("chatForm").requestSubmit();
    }
  });
  $("chatChips").addEventListener("click", (event) => {
    const ask = event.target.closest("button")?.dataset.ask;
    if (ask) sendChat(ask);
  });
  $("chatForm").addEventListener("submit", (event) => {
    event.preventDefault();
    sendChat($("chatInput").value.trim());
  });
  $("chatReportType").addEventListener("change", (event) => {
    $("chatReportSeverity").value = state.incidentTypes[event.target.value].severity;
  });
  $("chatReportCancel").addEventListener("click", () => { $("chatReport").hidden = true; });
  $("chatReport").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const { incident } = await api("/incidents", { method: "POST", body: {
        type: $("chatReportType").value,
        siteId: $("chatReportSite").value,
        severity: $("chatReportSeverity").value,
        evidence: $("chatReportText").value,
        source: "operator"
      } });
      $("chatReport").hidden = true;
      mergeIncident(state.incidents.find((item) => item.id === incident.id) || incident);
      showIncident(incident.id);
      toast(`Opened ${incident.ref || "incident"}`);
    } catch (error) { toast(error.message, "error"); }
  });
  paintChat();
}


applyTheme(settings.read("theme", "light"));
paintSound();
api("/session").then(async ({ user, loginConfigured }) => {
  if (!user) return showLogin(loginConfigured);
  await refresh();
  open();
}).catch((error) => {
  document.body.append(el("p", { class: "login error" }, el("span", { class: "login-card" }, `${error.message}. Reload the page to try again.`)));
});
