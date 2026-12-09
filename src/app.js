/**
 * Roboflow WebRTC Secure Streaming - Frontend
 *
 * This example uses connectors.withProxyUrl() to keep your API key secure.
 * All communication with Roboflow is proxied through the backend server.
 */

import { connectors, webrtc, streams } from '@roboflow/inference-sdk';
import { decodeInferenceMessage, describeInference, inferencePayload, nextLines, speechLine } from './briefing.js';
import { loadSessions, newSession, record, saveSession } from './sessions.js';

// Get DOM elements
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const statusEl = document.getElementById("status");
const videoEl = document.getElementById("video");
const dataPreviewEl = document.getElementById("dataPreview");
const dataCountEl = document.getElementById("dataCount");

// Data channel message counter
let dataMessageCount = 0;

// Config inputs - Workflow (Custom tab)
const configInputs = {
  workspaceName: document.getElementById("workspaceName"),
  workflowId: document.getElementById("workflowId"),
  imageInputName: document.getElementById("imageInputName"),
  streamOutputNames: document.getElementById("streamOutputNames"),
  dataOutputNames: document.getElementById("dataOutputNames")
};

// Config inputs - Example tab
const exampleInputs = {
  streamOutput: document.getElementById("exampleStreamOutput")
};

// Config inputs - Server settings
const serverInputs = {
  requestedRegion: document.getElementById("requestedRegion"),
  requestedPlan: document.getElementById("requestedPlan"),
  processingTimeout: document.getElementById("processingTimeout")
};

// Tab elements
const tabBtns = document.querySelectorAll(".tab-btn");
const tabContents = document.querySelectorAll(".tab-content");

// Current workflow mode: "example" or "custom"
let workflowMode = "example";

// Config inputs - Camera
const cameraInputs = {
  cameraSelect: document.getElementById("cameraSelect"),
  resolutionSelect: document.getElementById("resolutionSelect"),
  fpsSelect: document.getElementById("fpsSelect"),
  cameraCaps: document.getElementById("cameraCaps")
};

// Track active connection
let activeConnection = null;

// Store camera capabilities
let cameraCapabilities = null;

/**
 * Get server configuration
 */
function getServerConfig() {
  return {
    requestedRegion: serverInputs.requestedRegion?.value || "us",
    requestedPlan: serverInputs.requestedPlan?.value || "webrtc-gpu-small",
    processingTimeout: parseInt(serverInputs.processingTimeout?.value) || 600
  };
}

/**
 * Get current workflow configuration based on selected mode
 */
function getConfig() {
  const serverConfig = getServerConfig();
  
  if (workflowMode === "example") {
    const streamOutput = exampleInputs.streamOutput?.value || "labels";
    return {
      mode: "example",
      workflowSpec: WORKFLOW_SPEC,
      imageInputName: "image",
      streamOutputNames: [sceneMode === "traffic" ? streamOutput : "everyday"],
      dataOutputNames: sceneMode === "traffic"
        ? ["predictions", "count", "text", "emotions", "helmets", "totos", "autos", "riders"]
        : ["predictions", "count", "text", "emotions"],
      ...serverConfig
    };
  } else {
    const workspaceName = configInputs.workspaceName?.value?.trim();
    const workflowId = configInputs.workflowId?.value?.trim();
    
    if (!workspaceName || !workflowId) {
      throw new Error("Please enter both Workspace Name and Workflow ID");
    }
    
    return {
      mode: "custom",
      workspaceName,
      workflowId,
      imageInputName: configInputs.imageInputName?.value?.trim() || "image",
      streamOutputNames: (configInputs.streamOutputNames?.value?.trim() || "output_image")
        .split(",").map(s => s.trim()).filter(Boolean),
      dataOutputNames: (configInputs.dataOutputNames?.value?.trim() || "predictions")
        .split(",").map(s => s.trim()).filter(Boolean),
      ...serverConfig
    };
  }
}

/**
 * Switch workflow tab
 */
function switchTab(tabName) {
  workflowMode = tabName;
  tabBtns.forEach(btn => btn.classList.toggle("active", btn.dataset.tab === tabName));
  tabContents.forEach(content => content.classList.toggle("active", content.id === `tab-${tabName}`));
}

/**
 * Get current camera configuration from form inputs
 */
function getCameraConfig() {
  const resolution = cameraInputs.resolutionSelect?.value?.split("x") || [];
  const fps = parseInt(cameraInputs.fpsSelect?.value) || 30;
  
  return {
    deviceId: face ? undefined : (cameraInputs.cameraSelect?.value || undefined),
    facingMode: face || undefined,
    width: resolution[0] ? parseInt(resolution[0]) : 640,
    height: resolution[1] ? parseInt(resolution[1]) : 480,
    frameRate: fps
  };
}

/**
 * Enumerate available video input devices (cameras)
 */
async function enumerateCameras() {
  try {
  const tempStream = await navigator.mediaDevices.getUserMedia({ video: true });
    tempStream.getTracks().forEach(track => track.stop());
    
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter(device => device.kind === "videoinput");
    
    console.log("[Camera] Found devices:", cameras);
    
    cameraInputs.cameraSelect.innerHTML = "";
    
    if (cameras.length === 0) {
      cameraInputs.cameraSelect.innerHTML = '<option value="">No cameras found</option>';
      return;
    }
    
    cameras.forEach((camera, index) => {
      const option = document.createElement("option");
      option.value = camera.deviceId;
      option.textContent = camera.label || `Camera ${index + 1}`;
      cameraInputs.cameraSelect.appendChild(option);
    });
    
    cameraInputs.cameraSelect.disabled = false;
    
    if (cameras.length > 0) {
      await getCameraCapabilities(cameras[0].deviceId);
    }
    
  } catch (err) {
    console.error("[Camera] Failed to enumerate devices:", err);
    cameraInputs.cameraSelect.innerHTML = '<option value="">Camera access denied</option>';
    cameraInputs.cameraCaps.textContent = "Grant camera permission to see available devices";
  }
}

/**
 * Get capabilities (resolutions, frame rates) for a specific camera
 */
async function getCameraCapabilities(deviceId) {
  cameraInputs.cameraCaps.textContent = "Detecting capabilities...";
  cameraInputs.cameraCaps.classList.add("loading");
  cameraInputs.resolutionSelect.disabled = true;
  cameraInputs.fpsSelect.disabled = true;
  
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: deviceId } }
    });
    
    const track = stream.getVideoTracks()[0];
    const capabilities = track.getCapabilities();
    const settings = track.getSettings();
    
    console.log("[Camera] Capabilities:", capabilities);
    console.log("[Camera] Current settings:", settings);
    
    cameraCapabilities = capabilities;
    stream.getTracks().forEach(t => t.stop());
    
    populateResolutions(capabilities, settings);
    populateFrameRates(capabilities, settings);
    
    const summary = [];
    if (capabilities.width && capabilities.height) {
      summary.push(`${capabilities.width.min}×${capabilities.height.min} - ${capabilities.width.max}×${capabilities.height.max}`);
    }
    if (capabilities.frameRate) {
      summary.push(`${capabilities.frameRate.min}-${capabilities.frameRate.max} fps`);
    }
    cameraInputs.cameraCaps.textContent = summary.join(" • ") || "Capabilities detected";
    cameraInputs.cameraCaps.classList.remove("loading");
  } catch (err) {
    console.error("[Camera] Failed to get capabilities:", err);
    cameraInputs.cameraCaps.textContent = "Failed to detect capabilities";
    cameraInputs.cameraCaps.classList.remove("loading");
    setDefaultCameraOptions();
  }
}

/**
 * Generate common resolutions within camera capabilities
 */
function populateResolutions(capabilities, currentSettings) {
  const commonResolutions = [
    { w: 3840, h: 2160, label: "4K (3840×2160)" },
    { w: 2560, h: 1440, label: "QHD (2560×1440)" },
    { w: 1920, h: 1080, label: "1080p (1920×1080)" },
    { w: 1280, h: 720, label: "720p (1280×720)" },
    { w: 854, h: 480, label: "480p (854×480)" },
    { w: 640, h: 480, label: "VGA (640×480)" },
    { w: 640, h: 360, label: "360p (640×360)" },
    { w: 320, h: 240, label: "QVGA (320×240)" }
  ];
  
  cameraInputs.resolutionSelect.innerHTML = "";
  
  const maxW = capabilities.width?.max || 1920;
  const maxH = capabilities.height?.max || 1080;
  const minW = capabilities.width?.min || 320;
  const minH = capabilities.height?.min || 240;
  
  const availableResolutions = commonResolutions.filter(
    res => res.w >= minW && res.w <= maxW && res.h >= minH && res.h <= maxH
  );
  
  const maxIsStandard = availableResolutions.some(r => r.w === maxW && r.h === maxH);
  if (!maxIsStandard && maxW && maxH) {
    availableResolutions.unshift({ w: maxW, h: maxH, label: `Max (${maxW}×${maxH})` });
  }
  
  if (availableResolutions.length === 0) {
    availableResolutions.push({ w: 640, h: 480, label: "VGA (640×480)" });
  }
  
  availableResolutions.forEach(res => {
    const option = document.createElement("option");
    option.value = `${res.w}x${res.h}`;
    option.textContent = res.label;
    cameraInputs.resolutionSelect.appendChild(option);
  });
  
  const currentRes = `${currentSettings.width}x${currentSettings.height}`;
  const hasCurrentRes = availableResolutions.some(r => `${r.w}x${r.h}` === currentRes);
  
  if (hasCurrentRes) {
    cameraInputs.resolutionSelect.value = currentRes;
  } else {
    const default720 = availableResolutions.find(r => r.w === 1280 && r.h === 720);
    if (default720) {
      cameraInputs.resolutionSelect.value = "1280x720";
    }
  }
  
  cameraInputs.resolutionSelect.disabled = false;
}

/**
 * Generate frame rate options within camera capabilities
 */
function populateFrameRates(capabilities, currentSettings) {
  const commonFps = [60, 30, 24, 15, 10];
  
  cameraInputs.fpsSelect.innerHTML = "";
  
  const maxFps = capabilities.frameRate?.max || 30;
  const minFps = capabilities.frameRate?.min || 1;
  
  const availableFps = commonFps.filter(fps => fps >= minFps && fps <= maxFps);
  
  if (!availableFps.includes(Math.floor(maxFps)) && maxFps > 0) {
    availableFps.unshift(Math.floor(maxFps));
  }
  availableFps.sort((a, b) => b - a);
  
  if (availableFps.length === 0) {
    availableFps.push(30);
  }
  
  availableFps.forEach(fps => {
    const option = document.createElement("option");
    option.value = fps;
    option.textContent = `${fps} fps`;
    cameraInputs.fpsSelect.appendChild(option);
  });
  
  const currentFps = Math.round(currentSettings.frameRate);
  if (availableFps.includes(currentFps)) {
    cameraInputs.fpsSelect.value = currentFps;
  } else if (availableFps.includes(30)) {
    cameraInputs.fpsSelect.value = 30;
  }
  
  cameraInputs.fpsSelect.disabled = false;
}

/**
 * Set default camera options when capabilities can't be detected
 */
function setDefaultCameraOptions() {
  cameraInputs.resolutionSelect.innerHTML = `
    <option value="1920x1080">1080p (1920×1080)</option>
    <option value="1280x720" selected>720p (1280×720)</option>
    <option value="640x480">VGA (640×480)</option>
  `;
  cameraInputs.fpsSelect.innerHTML = `
    <option value="30" selected>30 fps</option>
    <option value="24">24 fps</option>
    <option value="15">15 fps</option>
  `;
  cameraInputs.resolutionSelect.disabled = false;
  cameraInputs.fpsSelect.disabled = false;
}

// Workflow specification for object detection demo
const WORKFLOW_SPEC = {
  "version": "1.0",
  "inputs": [
    {
      "type": "InferenceImage",
      "name": "image"
    }
  ],
  "steps": [
    {
      "type": "roboflow_core/roboflow_object_detection_model@v2",
      "name": "model",
      "images": "$inputs.image",
      "model_id": "rfdetr-nano"
    },
    {
      "type": "roboflow_core/blur_visualization@v1",
      "name": "blur_visualization",
      "image": "$inputs.image",
      "predictions": "$steps.model.predictions"
    },
    {
      "type": "roboflow_core/bounding_box_visualization@v1",
      "name": "bounding_box_visualization",
      "image": "$inputs.image",
      "predictions": "$steps.model.predictions"
    },
    {
      "type": "roboflow_core/label_visualization@v1",
      "name": "label_visualization",
      "image": "$steps.bounding_box_visualization.image",
      "predictions": "$steps.model.predictions"
    },
    {
      "type": "roboflow_core/roboflow_object_detection_model@v2",
      "name": "emotion",
      "images": "$inputs.image",
      "model_id": "emotion-57ymy/2"
    },
    {
      "type": "roboflow_core/bounding_box_visualization@v1",
      "name": "emotion_boxes",
      "image": "$steps.label_visualization.image",
      "predictions": "$steps.emotion.predictions"
    },
    {
      "type": "roboflow_core/label_visualization@v1",
      "name": "emotion_labels",
      "image": "$steps.emotion_boxes.image",
      "predictions": "$steps.emotion.predictions"
    },
    // Universe models, CC BY 4.0. Validation mAP: helmet 97.3, e-rickshaw 97.5, auto 85.1, triple riding 94.9.
    ...[
      ["helmet", "helmet-and-no-helmet-rider-detection/5"],
      ["toto", "e-rickshaw-detection-yfgdc/1"],
      ["auto", "auto-rickshaw-9fpsm/3"],
      ["rider", "triple-riding-model/3"]
    ].flatMap(([name, modelId], index, list) => [
      {
        "type": "roboflow_core/roboflow_object_detection_model@v2",
        "name": name,
        "images": "$inputs.image",
        "model_id": modelId,
        "confidence": 0.5
      },
      {
        "type": "roboflow_core/bounding_box_visualization@v1",
        "name": `${name}_boxes`,
        "image": index ? `$steps.${list[index - 1][0]}_labels.image` : "$steps.emotion_labels.image",
        "predictions": `$steps.${name}.predictions`
      },
      {
        "type": "roboflow_core/label_visualization@v1",
        "name": `${name}_labels`,
        "image": `$steps.${name}_boxes.image`,
        "predictions": `$steps.${name}.predictions`
      }
    ]),
    {
      "type": "roboflow_core/property_definition@v1",
      "name": "property_definition",
      "data": "$steps.model.predictions",
      "operations": [
        { "type": "SequenceLength" }
      ]
    },
    {
      "type": "roboflow_core/ocr_model@v1",
      "name": "ocr",
      "images": "$inputs.image"
    }
  ],
  "outputs": [
    {
      "type": "JsonField",
      "name": "blur",
      "coordinates_system": "own",
      "selector": "$steps.blur_visualization.image"
    },
    {
      "type": "JsonField",
      "name": "everyday",
      "coordinates_system": "own",
      "selector": "$steps.emotion_labels.image"
    },
    {
      "type": "JsonField",
      "name": "labels",
      "coordinates_system": "own",
      "selector": "$steps.rider_labels.image"
    },
    {
      "type": "JsonField",
      "name": "predictions",
      "coordinates_system": "own",
      "selector": "$steps.model.predictions"
    },
    {
      "type": "JsonField",
      "name": "count",
      "coordinates_system": "own",
      "selector": "$steps.property_definition.output"
    },
    {
      "type": "JsonField",
      "name": "text",
      "coordinates_system": "own",
      "selector": "$steps.ocr.result"
    },
    {
      "type": "JsonField",
      "name": "emotions",
      "coordinates_system": "own",
      "selector": "$steps.emotion.predictions"
    },
    ...["helmet", "toto", "auto", "rider"].map((name) => ({
      "type": "JsonField",
      "name": `${name}s`,
      "coordinates_system": "own",
      "selector": `$steps.${name}.predictions`
    }))
  ]
};

/**
 * Update status display
 */
function setStatus(text) {
  statusEl.textContent = text;
  const liveDot = document.getElementById("liveDot");
  if (liveDot) {
    liveDot.textContent = text;
    liveDot.classList.toggle("on", text.startsWith("Connected"));
  }
  console.log("[UI Status]", text);
}

/**
 * Connect to Roboflow WebRTC streaming using secure proxy
 *
 * @param {Object} options - Connection options
 * @param {Object} [options.workflowSpec] - Workflow specification
 * @param {Function} [options.onData] - Callback for data channel messages
 * @returns {Promise<RFWebRTCConnection>} WebRTC connection object
 */
async function connectWebcamToRoboflowWebRTC(options = {}) {
  const { onData } = options;
  const config = getConfig();
  const cameraConfig = getCameraConfig();
  
  console.log("[Config] Workflow:", config);
  console.log("[Config] Camera:", cameraConfig);

  const connector = connectors.withProxyUrl('/api/init-webrtc', {
    turnConfigUrl: '/api/turn-config'
  });
  const videoConstraints = {
    width: { ideal: cameraConfig.width },
    height: { ideal: cameraConfig.height },
    frameRate: { ideal: cameraConfig.frameRate, max: cameraConfig.frameRate }
  };
  if (cameraConfig.deviceId) {
    videoConstraints.deviceId = { exact: cameraConfig.deviceId };
  } else if (cameraConfig.facingMode) {
    // ponytail: ideal, so a laptop with one camera still opens. exact if a phone keeps the wrong lens.
    videoConstraints.facingMode = { ideal: cameraConfig.facingMode };
  }

  const baseParams = {
    imageInputName: config.imageInputName,
    streamOutputNames: config.streamOutputNames,
    dataOutputNames: config.dataOutputNames,
    requestedRegion: config.requestedRegion,
    requestedPlan: config.requestedPlan,
    processingTimeout: config.processingTimeout
  };

  const wrtcParams = config.mode === "example"
    ? { ...baseParams, workflowSpec: config.workflowSpec }
    : { ...baseParams, workspaceName: config.workspaceName, workflowId: config.workflowId };

  const connection = await webrtc.useStream({
    source: await streams.useCamera({
      video: videoConstraints,
      audio: false
    }),
    connector: connector,
    wrtcParams: wrtcParams,
    onData: onData,
    options: {
      disableInputStreamDownscaling: true
    }
  });

  return connection;
}

/**
 * Start WebRTC streaming with Roboflow
 */
async function start() {
  if (activeConnection) {
    console.warn("Already connected");
    return;
  }

  startBtn.disabled = true;
  setStatus("Connecting...");
  unlockSpeech();

  try {
    const connection = await connectWebcamToRoboflowWebRTC();

    activeConnection = connection;
    beginSession();
    listenForInference(connection);
    const remoteStream = await connection.remoteStream();
    videoEl.srcObject = remoteStream;
    videoEl.controls = false;
    try {
      await videoEl.play();
      console.log("[UI] Video playing");
    } catch (err) {
      console.warn("[UI] Autoplay failed:", err);
    }

    setStatus("Connected - Processing video");
    stopBtn.disabled = false;

    console.log("[UI] Successfully connected!");

  } catch (err) {
    console.error("[UI] Connection failed:", err);
    if (err.message.includes('API key')) {
      setStatus("Error: Server API key not configured");
      alert("Server configuration error. Please check that ROBOFLOW_API_KEY is set in the .env file.");
    } else {
      setStatus(`Error: ${err.message}`);
    }

    startBtn.disabled = false;
    activeConnection = null;
  }
}

/**
 * Stop video processing and cleanup
 */
async function stop() {
  if (!activeConnection) {
    return;
  }

  stopBtn.disabled = true;
  setStatus("Stopping...");

  try {
    await activeConnection.cleanup();
    console.log("[UI] Cleanup complete");
  } catch (err) {
    console.error("[UI] Cleanup error:", err);
  } finally {
    endSession();
    activeConnection = null;
    videoEl.srcObject = null;
    startBtn.disabled = false;
    stopBtn.disabled = true;
    setStatus("Idle");
    dataMessageCount = 0;
    dataCountEl.textContent = "0";
    dataPreviewEl.textContent = "";
    latestBrief = null;
    transcript.length = 0;
    frameChunks.clear();
    placeAnnounced = false;
    speechMemory = blankSpeech();
    shownLine = "";
    stopVoice();
    paintBriefing();
  }
}

const DISPLAYS = {
  dhansiri: "Dhansiri ghat",
  "mission-road": "Mission Road",
  "circle-office": "Circle Office",
  "debraj-roy": "Debraj Roy College",
  dergaon: "Dergaon bazaar",
  bokakhat: "Bokakhat chariali"
};

const enlargeDialog = document.getElementById("enlargeDialog");
const enlargeTitle = document.getElementById("enlargeTitle");
const enlargeStage = document.getElementById("enlargeStage");
const enlargeNote = document.getElementById("enlargeNote");
const liveStage = document.getElementById("liveStage");
const enlargedHint = document.getElementById("enlargedHint");
const briefingNow = document.getElementById("briefingNow");
const briefingTime = document.getElementById("briefingTime");
const briefingCards = document.getElementById("briefingCards");
const briefingLog = document.getElementById("briefingLog");
const voiceToggle = document.getElementById("voiceToggle");
const voiceLang = document.getElementById("voiceLang");
const voiceNote = document.getElementById("voiceNote");
const sessionList = document.getElementById("sessionList");
const LIVE_DISPLAY = "dhansiri";
const canSpeak = "speechSynthesis" in window;
const BREATH_MS = 1100;

let currentDisplay = null;
let voiceOn = true;
let latestBrief = null;
let placeAnnounced = false;
let lastSpokenAt = 0;
let speakTimer = 0;
let voiceBusy = false;
let shownLine = "";
let speechMemory = blankSpeech();
const speechQueue = [];

function blankSpeech() {
  return { scene: "", mood: "", reading: "", pendingScene: "", pendingMood: "", pendingReading: "" };
}
const transcript = [];
const frameChunks = new Map();
const VOICE_LANGS = { en: "en-IN", hi: "hi-IN", as: "as-IN" };
let lang = localStorage.getItem("civiclens.lang") || "en";
let sceneMode = localStorage.getItem("civiclens.scene") === "traffic" ? "traffic" : "normal";
let wrongMarks = new Set();
let session = null;
let position = null;
let geminiReady = false;
let speechToken = 0;
let settleTimer = 0;
let fillerToken = 0;
let voiceAbort = null;
let speakerRole = "";
const fillerClips = new Map();
// iOS only lets an audio element play later if a tap started it first, so one element is reused.
const speaker = new Audio();
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
let watchId = null;

function beginSession() {
  wrongMarks = new Set();
  session = newSession(DISPLAYS[LIVE_DISPLAY], lang);
  saveSession(session);
  paintSessions();
  if (!("geolocation" in navigator)) return;
  watchId = navigator.geolocation.watchPosition((fix) => {
    position = {
      lat: Number(fix.coords.latitude.toFixed(6)),
      lon: Number(fix.coords.longitude.toFixed(6)),
      accuracyM: Math.round(fix.coords.accuracy)
    };
    if (session && !session.position) {
      session.position = position;
      saveSession(session);
      paintSessions();
    }
  }, () => {}, { enableHighAccuracy: true, maximumAge: 30000 });
}

function endSession() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  if (!session) return;
  session.endedAt = new Date().toISOString();
  saveSession(session);
  session = null;
  paintSessions();
}

function logToSession(list, entry) {
  if (!session) return;
  record(session, list, { at: new Date().toISOString(), lang, ...(position || {}), ...entry });
  saveSession(session);
  paintSessions();
}

function toggleWrong(name) {
  const marking = !wrongMarks.has(name);
  if (marking) wrongMarks.add(name);
  else wrongMarks.delete(name);
  const row = latestBrief?.cards?.flatMap((card) => card.rows).find((item) => item.name === name);
  logToSession("wrong", { name, marked: marking, confidence: row?.confidence ?? null, count: row?.count ?? null, seen: latestBrief?.headline || "" });
  if (latestBrief?.payload) receiveFrame(latestBrief.payload, latestBrief.errors);
  const hadFocus = briefingCards.contains(document.activeElement);
  paintCards(latestBrief?.cards || [], true);
  if (hadFocus) briefingCards.querySelector(`button[data-name="${CSS.escape(name)}"]`)?.focus();
}

function downloadSession(saved) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(saved, null, 2)], { type: "application/json" }));
  link.download = `civiclens-${saved.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function paintSessions() {
  if (!sessionList) return;
  const saved = loadSessions();
  if (!saved.length) {
    const empty = document.createElement("li");
    empty.textContent = "No sessions yet. Each camera run is saved on this device.";
    sessionList.replaceChildren(empty);
    return;
  }
  sessionList.replaceChildren(...saved.slice(0, 8).map((item) => {
    const row = document.createElement("li");
    row.className = "session-row";
    const text = document.createElement("div");
    const time = document.createElement("time");
    time.dateTime = item.startedAt;
    time.textContent = new Date(item.startedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const where = item.position ? ` · ${item.position.lat}, ${item.position.lon}` : " · no location";
    const live = item.endedAt ? "" : " · live";
    text.append(time, document.createTextNode(` ${item.place}${where} · ${item.transcript.length} lines · ${item.wrong.length} marked${live}`));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ghost";
    button.textContent = "Download";
    button.setAttribute("aria-label", `Download the ${item.place} session from ${time.textContent}`);
    button.addEventListener("click", () => downloadSession(item));
    row.append(text, button);
    return row;
  }));
}

let pressing = false;
briefingCards.addEventListener("pointerdown", () => { pressing = true; });
for (const type of ["pointerup", "pointercancel"]) {
  briefingCards.addEventListener(type, () => setTimeout(() => { pressing = false; }));
}

function paintCards(cards, force = false) {
  // Rebuilding mid-press or under keyboard focus would swallow a Wrong tap.
  if (!force && (pressing || briefingCards.querySelector(":focus-visible"))) return;
  briefingCards.replaceChildren(...cards.map((card) => {
    const box = document.createElement("section");
    box.className = "scene-card";
    box.dataset.card = card.id;
    const title = document.createElement("h4");
    const total = card.rows.reduce((sum, row) => sum + row.count, 0);
    title.append(document.createTextNode(card.title), Object.assign(document.createElement("span"), { textContent: String(total) }));
    const list = document.createElement("ul");
    list.append(...card.rows.map((row) => {
      const item = document.createElement("li");
      item.className = "scene-row";
      item.dataset.wrong = String(row.wrong);
      const name = document.createElement("span");
      name.textContent = `${row.name} × ${row.count}`;
      const confidence = document.createElement("small");
      confidence.textContent = row.confidence ? `${Math.round(row.confidence * 100)}%` : "";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ghost";
      button.textContent = row.wrong ? "Undo" : "Wrong";
      button.dataset.name = row.name;
      button.setAttribute("aria-pressed", String(row.wrong));
      button.setAttribute("aria-label", row.wrong ? `Unmark ${row.name}` : `Mark ${row.name} as a wrong identification`);
      button.addEventListener("click", () => toggleWrong(row.name));
      item.append(name, confidence, button);
      return item;
    }));
    box.append(title, list);
    return box;
  }));
}

function unlockSpeech() {
  if (!voiceOn) return;
  if (geminiReady && speaker.paused) {
    speaker.onplay = speaker.onended = speaker.onerror = null;
    speaker.src = SILENCE;
    speaker.play().catch(() => {});
  }
  if (!canSpeak) return;
  const primer = new SpeechSynthesisUtterance(" ");
  primer.volume = 0;
  speechSynthesis.resume();
  speechSynthesis.speak(primer);
}

function listenForInference(connection) {
  const channel = connection?.dataChannel;
  if (!channel) return;
  channel.binaryType = "arraybuffer";
  channel.addEventListener("message", (event) => {
    const decode = (buffer) => decodeInferenceMessage(buffer, frameChunks)
      .then((message) => {
        if (message) receiveInference(message);
      })
      .catch((error) => console.error("[CivicLens] inference frame", error));
    if (event.data instanceof ArrayBuffer) decode(event.data);
    else if (event.data instanceof Blob) event.data.arrayBuffer().then(decode);
  });
}

function receiveInference(message) {
  const errors = Array.isArray(message?.errors) ? message.errors.filter(Boolean) : [];
  const data = inferencePayload(message);
  dataMessageCount++;
  dataCountEl.textContent = String(dataMessageCount);
  dataPreviewEl.textContent = JSON.stringify(data, null, 2);
  receiveFrame(data, errors);
}

function receiveFrame(data, errors) {
  const described = describeInference(data, DISPLAYS[LIVE_DISPLAY], { lang, ignored: wrongMarks, mode: sceneMode });
  const brief = described.headline === "No inference yet." && errors.length
    ? { headline: errors[0], spoken: `${DISPLAYS[LIVE_DISPLAY]}. ${errors[0]}`, facts: errors, cards: [] }
    : described;
  latestBrief = { ...brief, payload: data, errors, at: new Date() };
  if (brief.headline !== "No inference yet.") absorb(brief);
  else paintBriefing();
}

function paintBriefing() {
  if (!briefingNow) return;
  if (currentDisplay !== LIVE_DISPLAY) {
    briefingNow.textContent = `No camera here. Only ${DISPLAYS[LIVE_DISPLAY]} produces inference.`;
    briefingTime.textContent = "";
    briefingCards.replaceChildren();
    briefingLog.replaceChildren();
    if (voiceToggle) voiceToggle.disabled = true;
    return;
  }
  if (voiceToggle) voiceToggle.disabled = !canSpeak;
  if (!latestBrief) {
    briefingNow.textContent = activeConnection
      ? "Waiting for the first inference."
      : "Start the camera. Inference shows up here.";
    briefingTime.textContent = "";
    briefingCards.replaceChildren();
  } else {
    const line = [latestBrief.scene, latestBrief.mood].filter(Boolean).join(" ") || latestBrief.headline;
    if (briefingNow.textContent !== line) briefingNow.textContent = line;
    briefingTime.textContent = latestBrief.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    paintCards(latestBrief.cards || []);
  }
  briefingLog.replaceChildren(...transcript.map((entry) => {
    const item = document.createElement("li");
    const time = document.createElement("time");
    time.dateTime = entry.at.toISOString();
    time.textContent = entry.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    item.append(time, document.createTextNode(entry.said || entry.line));
    return item;
  }));
}

function silenceSpeaker() {
  speaker.onplay = speaker.onended = speaker.onerror = null;
  speaker.pause();
  speakerRole = "";
}

function stopVoice() {
  clearTimeout(speakTimer);
  speakTimer = 0;
  clearTimeout(settleTimer);
  settleTimer = 0;
  fillerToken += 1;
  speechQueue.length = 0;
  voiceBusy = false;
  speechToken += 1;
  voiceAbort?.abort();
  silenceSpeaker();
  if (canSpeak) speechSynthesis.cancel();
  document.querySelector(".briefing")?.removeAttribute("data-speaking");
}

function speechText() {
  return [latestBrief?.scene, latestBrief?.mood].filter(Boolean).join(" ");
}

function absorb(brief) {
  const plan = nextLines(speechMemory, brief);
  speechMemory = plan.memory;
  const reads = plan.lines.filter((line) => line.kind === "read");
  for (const line of reads) {
    if (transcript[0]?.line === line.text) continue;
    transcript.unshift({ line: line.text, at: latestBrief?.at || new Date() });
    if (transcript.length > 12) transcript.length = 12;
    logToSession("transcript", { kind: line.kind, line: line.text, alerts: brief.alerts || [], seen: brief.facts });
  }
  if (plan.lines.some((line) => line.kind === "scene" || line.kind === "mood")) noteSpeechChange();
  if (reads.length) enqueue(reads);
  paintBriefing();
}

function enqueue(lines) {
  if (!canSpeak || !voiceOn || currentDisplay !== LIVE_DISPLAY) return;
  speechQueue.push(...lines);
  pumpSpeech();
}

function noteSpeechChange() {
  if (!voiceOn || currentDisplay !== LIVE_DISPLAY || settleTimer || voiceBusy) return;
  if (!speechText() || speechText() === transcript[0]?.line) return;
  settleTimer = setTimeout(flushSpeech, 350);
  if (geminiReady) playFiller();
}

function flushSpeech() {
  settleTimer = 0;
  fillerToken += 1;
  const text = speechText();
  if (!text || text === transcript[0]?.line || !voiceOn || currentDisplay !== LIVE_DISPLAY) return;
  commitLine(text);
}

function commitLine(text) {
  if (speakerRole === "line") silenceSpeaker();
  speechToken += 1;
  voiceAbort?.abort();
  voiceBusy = false;
  transcript.unshift({ line: text, at: latestBrief?.at || new Date() });
  if (transcript.length > 12) transcript.length = 12;
  logToSession("transcript", { kind: "scene", line: text, alerts: latestBrief?.alerts || [], seen: latestBrief?.facts });
  paintBriefing();
  speakItem({ kind: "scene", text });
}

function fillerClip(code) {
  const hit = fillerClips.get(code);
  if (hit) return hit;
  const pending = fetch("/api/voice", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "filler", lang: code })
  }).then(async (response) => {
    const reply = await response.json();
    if (!response.ok) throw new Error(reply.error || `voice ${response.status}`);
    return reply;
  }).catch((error) => {
    fillerClips.delete(code);
    throw error;
  });
  fillerClips.set(code, pending);
  return pending;
}

async function playFiller() {
  const token = ++fillerToken;
  const code = lang;
  try {
    const clip = await fillerClip(code);
    if (token !== fillerToken || speakerRole === "line") return;
    speaker.onplay = speaker.onended = speaker.onerror = null;
    speaker.src = `data:${clip.mimeType};base64,${clip.audio}`;
    speakerRole = "filler";
    await speaker.play();
  } catch (error) {
    if (token === fillerToken) console.warn("[CivicLens] filler", error.message);
  }
}

function pumpSpeech() {
  if (voiceBusy || speakTimer || !speechQueue.length) return;
  if (!canSpeak || !voiceOn || currentDisplay !== LIVE_DISPLAY) {
    speechQueue.length = 0;
    return;
  }
  const wait = lastSpokenAt ? Math.max(0, BREATH_MS - (Date.now() - lastSpokenAt)) : 0;
  speakTimer = setTimeout(() => {
    speakTimer = 0;
    const item = speechQueue.shift();
    if (item) speakItem(item);
  }, wait);
}

function speakItem(item) {
  voiceBusy = true;
  const text = speechLine(placeAnnounced, DISPLAYS[LIVE_DISPLAY], item.text);
  placeAnnounced = true;
  const token = speechToken;
  const panel = document.querySelector(".briefing");
  const voice = {
    started(line) {
      shownLine = line;
      panel?.setAttribute("data-speaking", "true");
      if (briefingNow && currentDisplay === LIVE_DISPLAY) briefingNow.textContent = line;
    },
    finished() {
      if (token !== speechToken) return;
      voiceBusy = false;
      lastSpokenAt = Date.now();
      panel?.removeAttribute("data-speaking");
      pumpSpeech();
      noteSpeechChange();
    }
  };
  if (geminiReady) geminiSpeak(item, text, token, voice);
  else if (lang === "as" && !pickVoice("as")?.lang?.toLowerCase().startsWith("as")) voice.finished();
  else browserSpeak(item, text, voice);
}

function browserSpeak(item, text, { started, finished }) {
  if (!canSpeak) return finished();
  const utter = new SpeechSynthesisUtterance(text);
  const voice = pickVoice(lang);
  utter.lang = voice?.lang || VOICE_LANGS[lang];
  utter.voice = voice || undefined;
  utter.rate = item.kind === "read" ? 0.9 : 1;
  utter.onstart = () => started(item.text);
  utter.onend = finished;
  utter.onerror = finished;
  speechSynthesis.speak(utter);
}

async function geminiSpeak(item, text, token, voice) {
  voiceAbort?.abort();
  const controller = new AbortController();
  voiceAbort = controller;
  try {
    const response = await fetch("/api/voice", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, kind: item.kind, lang }),
      signal: controller.signal
    });
    const reply = await response.json();
    if (!response.ok) throw new Error(reply.error || `voice ${response.status}`);
    if (token !== speechToken) return;
    speaker.onplay = () => {
      speakerRole = "line";
      voice.started(reply.line);
    };
    speaker.onended = voice.finished;
    speaker.onerror = voice.finished;
    speaker.src = `data:${reply.mimeType};base64,${reply.audio}`;
    noteSaid(item.text, reply.line);
    speakerRole = "line";
    await speaker.play();
  } catch (error) {
    if (error.name === "AbortError" || token !== speechToken) return;
    console.warn("[CivicLens] Gemini voice failed, using the browser voice:", error.message);
    if (lang === "as" && !pickVoice("as")?.lang?.toLowerCase().startsWith("as")) {
      voice.finished();
      return;
    }
    browserSpeak(item, text, voice);
  }
}

function noteSaid(draft, said) {
  const entry = transcript.find((item) => item.line === draft);
  if (entry) entry.said = said;
  const saved = session?.transcript.findLast((item) => item.line === draft);
  if (saved) {
    saved.said = said;
    saveSession(session);
  }
  paintBriefing();
}

function openDisplay(displayId) {
  const name = DISPLAYS[displayId];
  if (!name || !enlargeDialog) return;
  currentDisplay = displayId;
  enlargeTitle.textContent = name;
  unlockSpeech();
  if (displayId !== LIVE_DISPLAY) {
    placeAnnounced = false;
    stopVoice();
  }
  paintBriefing();
  if (displayId === LIVE_DISPLAY) {
    enlargeStage.replaceChildren(videoEl);
    enlargedHint.hidden = false;
    enlargeNote.textContent = "Live webcam. Close to put it back on the wall. The other displays have no camera.";
    speechMemory = blankSpeech();
    if (latestBrief) absorb(latestBrief);
  } else {
    const empty = document.createElement("p");
    empty.className = "stage-empty";
    empty.textContent = "No live source";
    enlargeStage.replaceChildren(empty);
    enlargeNote.textContent = `This display has no live source. Only ${DISPLAYS[LIVE_DISPLAY]} uses the webcam.`;
  }
  if (!enlargeDialog.open) enlargeDialog.showModal();
}

function closeEnlarge() {
  if (videoEl.parentElement !== liveStage) liveStage.insertBefore(videoEl, enlargedHint);
  enlargedHint.hidden = true;
  enlargeDialog.close();
}

document.querySelectorAll(".tile").forEach((tile) => {
  tile.addEventListener("click", () => openDisplay(tile.dataset.display));
  tile.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openDisplay(tile.dataset.display);
  });
});

document.getElementById("enlargeClose").addEventListener("click", closeEnlarge);
enlargeDialog.addEventListener("close", () => {
  if (videoEl.parentElement !== liveStage) liveStage.insertBefore(videoEl, enlargedHint);
  enlargedHint.hidden = true;
  currentDisplay = null;
  placeAnnounced = false;
  speechMemory = blankSpeech();
  shownLine = "";
  stopVoice();
});

if (voiceToggle) {
  if (!canSpeak) voiceToggle.hidden = true;
  voiceToggle.addEventListener("click", () => {
    voiceOn = !voiceOn;
    voiceToggle.setAttribute("aria-pressed", String(voiceOn));
    voiceToggle.textContent = voiceOn ? "Voice on" : "Voice off";
    if (!voiceOn) stopVoice();
    else pumpSpeech();
  });
}
const NATURAL = /natural|neural|online|premium|enhanced|google/i;
const FEMALE = /samantha|neerja|swara|lekha|kiyara|yashica|priyom|aditi|veena|victoria|karen|moira|serena|fiona|tessa|kathy|allison|ava|susan|female/i;

function bestOf(voices) {
  return voices.find((item) => NATURAL.test(item.name) && FEMALE.test(item.name))
    || voices.find((item) => NATURAL.test(item.name))
    || voices.find((item) => FEMALE.test(item.name))
    || voices[0]
    || null;
}

function pickVoice(code) {
  const voices = canSpeak ? speechSynthesis.getVoices() : [];
  const tagged = (prefix) => voices.filter((item) => item.lang.toLowerCase().replace("_", "-").startsWith(prefix));
  if (code === "en") {
    const english = [...tagged("en-in"), ...tagged("en")];
    return english.find((item) => NATURAL.test(item.name) && FEMALE.test(item.name))
      || english.find((item) => /samantha/i.test(item.name))
      || english.find((item) => FEMALE.test(item.name))
      || bestOf(english);
  }
  if (code === "as") return bestOf(tagged("as"));
  return bestOf(tagged(code));
}

function describeVoice() {
  if (!voiceNote) return;
  if (geminiReady) {
    voiceNote.textContent = lang === "as"
      ? "Voice: Gemini, in Assamese. The words are not rewritten, so Bengali does not slip in."
      : "Voice: Gemini. It speaks the commentary as written. The browser voice takes over if a request fails.";
    return;
  }
  if (!canSpeak) {
    voiceNote.textContent = "This browser cannot speak. The transcript still updates.";
    return;
  }
  const voice = pickVoice(lang);
  if (!voice) voiceNote.textContent = `No ${voiceLang.selectedOptions[0].textContent} voice on this device. Try Chrome or Edge, or read the transcript.`;
  else if (lang === "as" && !voice.lang.toLowerCase().startsWith("as")) voiceNote.textContent = `No Assamese voice here. Using ${voice.name}, close but not exact.`;
  else voiceNote.textContent = `Voice: ${voice.name}`;
}

if (canSpeak) {
  speechSynthesis.addEventListener("voiceschanged", describeVoice);
  speechSynthesis.getVoices();
}

voiceLang.value = lang in VOICE_LANGS ? lang : "en";
lang = voiceLang.value;
const sceneSelect = document.getElementById("sceneMode");
function describeScene() {
  const note = document.getElementById("sceneNote");
  if (!note) return;
  note.textContent = sceneMode === "traffic"
    ? "Traffic: helmets, vehicles, plates, and rickshaws. Use this when the camera faces a road."
    : "Everyday: people, animals, and objects. A close face's mood is spoken. Helmets, cars, and plates stay off.";
}
if (sceneSelect) {
  sceneSelect.value = sceneMode;
  sceneSelect.addEventListener("change", () => {
    sceneMode = sceneSelect.value === "traffic" ? "traffic" : "normal";
    localStorage.setItem("civiclens.scene", sceneMode);
    stopVoice();
    speechMemory = blankSpeech();
    shownLine = "";
    activeConnection?.reconfigureOutputs?.({
      streamOutput: [sceneMode === "traffic" ? (exampleInputs.streamOutput?.value || "labels") : "everyday"],
      dataOutput: sceneMode === "traffic"
        ? ["predictions", "count", "text", "emotions", "helmets", "totos", "autos", "riders"]
        : ["predictions", "count", "text", "emotions"]
    });
    describeScene();
    if (latestBrief?.payload) receiveFrame(latestBrief.payload, latestBrief.errors || []);
  });
}
describeScene();
voiceLang.addEventListener("change", () => {
  lang = voiceLang.value;
  localStorage.setItem("civiclens.lang", lang);
  stopVoice();
  speechMemory = blankSpeech();
  shownLine = "";
  describeVoice();
  if (latestBrief?.payload) receiveFrame(latestBrief.payload, latestBrief.errors);
});
describeVoice();
paintSessions();

const fullBtn = document.getElementById("enlargeFull");
fullBtn.addEventListener("click", async () => {
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }
  try {
    await enlargeStage.requestFullscreen();
    await screen.orientation?.lock?.("landscape").catch(() => {});
  } catch {
    // iPhone Safari only allows fullscreen on the video element itself.
    videoEl.webkitEnterFullscreen?.();
  }
});
document.addEventListener("fullscreenchange", () => {
  fullBtn.textContent = document.fullscreenElement ? "Exit full view" : "Full view";
});
enlargeDialog.addEventListener("click", (event) => {
  if (event.target === enlargeDialog) closeEnlarge();
});

// Attach event listeners
startBtn.addEventListener("click", start);
stopBtn.addEventListener("click", stop);

const TURNS = [0, 90, 180, 270];
let turnIndex = 0;
function rotatePicture() {
  turnIndex = (turnIndex + 1) % TURNS.length;
  const angle = TURNS[turnIndex];
  videoEl.dataset.turn = angle ? String(angle) : "";
  const label = angle ? `Rotate · ${angle}°` : "Rotate";
  for (const button of [document.getElementById("rotateBtn"), document.getElementById("enlargeRotate")]) {
    if (!button) continue;
    button.textContent = label;
    button.setAttribute("aria-label", angle
      ? `Picture rotated ${angle} degrees. Rotate another 90 degrees.`
      : "Rotate the picture 90 degrees.");
  }
}
document.getElementById("rotateBtn").addEventListener("click", rotatePicture);
document.getElementById("enlargeRotate").addEventListener("click", rotatePicture);

let face = null;
let flipping = false;
function flipButtons() {
  return [document.getElementById("flipBtn"), document.getElementById("enlargeFlip")];
}
function labelFace() {
  const toFront = face !== "user";
  const label = toFront ? "Front" : "Back";
  const aria = toFront ? "Switch to the front camera." : "Switch to the back camera.";
  for (const button of flipButtons()) {
    if (!button) continue;
    button.textContent = label;
    button.setAttribute("aria-label", aria);
  }
}
async function flipCamera() {
  if (flipping || (startBtn.disabled && !activeConnection)) return;
  flipping = true;
  face = face === "user" ? "environment" : "user";
  labelFace();
  for (const button of flipButtons()) if (button) button.disabled = true;
  try {
    if (activeConnection) {
      await stop();
      await start();
    }
  } finally {
    flipping = false;
    for (const button of flipButtons()) if (button) button.disabled = false;
  }
}
document.getElementById("flipBtn").addEventListener("click", flipCamera);
document.getElementById("enlargeFlip").addEventListener("click", flipCamera);

// Tab switching
tabBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    switchTab(btn.dataset.tab);
  });
});

// Camera selection change handler
cameraInputs.cameraSelect.addEventListener("change", async (e) => {
  face = null;
  labelFace();
  const deviceId = e.target.value;
  if (deviceId) {
    await getCameraCapabilities(deviceId);
  }
});

// Initialize camera enumeration on load
enumerateCameras();

// Cleanup on page unload
window.addEventListener("pagehide", () => {
  if (activeConnection) {
    activeConnection.cleanup();
  }
});

window.addEventListener("beforeunload", () => {
  if (activeConnection) {
    activeConnection.cleanup();
  }
});

// Check server health on load
fetch('/api/health')
  .then(res => res.json())
  .then(data => {
    console.log('[UI] Server health:', data);
    geminiReady = !!data.geminiConfigured;
    describeVoice();
    if (!data.apiKeyConfigured) {
      console.warn('[UI] Warning: Server API key not configured');
    }
  })
  .catch(err => {
    console.error('[UI] Failed to check server health:', err);
  });
