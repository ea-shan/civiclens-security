import { connectors, webrtc } from "@roboflow/inference-sdk";
import { serverReply, startWithRetries } from "./retry.js";

/** One camera running through the Roboflow workflow. */
export class LiveCamera {
  constructor({ onFrame, onState, onPreview, onLighter }) {
    Object.assign(this, { onFrame, onState, onPreview, onLighter, connection: null, source: null, run: 0 });
  }

  get active() { return Boolean(this.connection); }
  get preview() { return this.source; }

  async start({ request, camera }) {
    const run = ++this.run;
    const fixed = Boolean(request.rtspSite);
    let source = null;
    try {
      this.onState("connecting", fixed ? "Connecting to the fixed camera" : "Opening the camera");
      const warming = fetch("/api/turn-config").catch(() => {});
      if (!fixed) {
        source = await openCamera(camera);
        if (run !== this.run) return stopTracks(source);
        this.source = source;
        this.onPreview?.(source);
        // The tab can lose its camera without any WebRTC event: unplugged, or taken by another app.
        source.getVideoTracks()[0].addEventListener("ended", () => this.#lost(run, "The camera was disconnected"));
      }
      await warming;
      this.onState("connecting", "Starting the detection models");
      const options = (request) => ({
        connector: connectors.withProxyUrl("/api/init-webrtc", { turnConfigUrl: "/api/turn-config" }),
        // The server builds the workflow. The placeholder only satisfies the SDK's own check.
        wrtcParams: { workspaceName: "civiclens", workflowId: "server-side", workflowsParameters: { civiclens: request } },
        onData: (message) => { if (run === this.run) this.onFrame(message); },
        hooks: {
          onPeerConnectionCreated: (peer) => peer.addEventListener("connectionstatechange", () => {
            if (["failed", "closed"].includes(peer.connectionState)) this.#lost(run, "The connection to the detection service dropped");
          }),
          onTrackAdded: (track) => { track.contentHint = "motion"; }
        }
      });
      const connect = (request) => fixed
        ? webrtc.useRtspStream({ ...options(request), rtspUrl: "rtsp://set-on-server" })
        : webrtc.useStream({ ...options(request), source, options: { disableInputStreamDownscaling: true } });
      const connection = await startWithRetries(request, connect, {
        current: () => run === this.run,
        onRetry: (next, why) => {
          this.onState("connecting", next === request ? "Roboflow is slow to start. Trying again" : "Trying again with fewer detection steps");
          if (next !== request) this.onLighter?.(why);
        }
      });
      if (run !== this.run) {
        await connection.cleanup().catch(() => {});
        return null;
      }
      this.connection = connection;
      connection.dataChannel.addEventListener("close", () => this.#lost(run, "The detection session ended"));
      this.onState("connecting", "Loading the detection models");
      const picture = await connection.remoteStream();
      if (run !== this.run) return null;
      this.onState("connecting", "Waiting for the first annotated frame");
      return picture;
    } catch (error) {
      stopTracks(source);
      if (run !== this.run) return null;
      this.source = null;
      await this.stop(false);
      this.onState("error", explain(error));
      return null;
    }
  }

  #lost(run, reason) {
    if (run !== this.run || !this.connection) return;
    this.stop(false).then(() => this.onState("lost", reason));
  }

  async stop(announce = true) {
    this.run += 1;
    const { connection, source } = this;
    this.connection = this.source = null;
    stopTracks(source);
    await connection?.cleanup().catch(() => {});
    if (announce) this.onState("idle", "Camera off");
  }

  async roundTrip() {
    const stats = await this.connection?.peerConnection.getStats().catch(() => null);
    for (const item of stats?.values() || []) {
      if (item.type === "candidate-pair" && item.nominated && item.currentRoundTripTime !== undefined) return Math.round(item.currentRoundTripTime * 1000);
    }
    return null;
  }
}

function stopTracks(stream) {
  stream?.getTracks().forEach((track) => track.stop());
  return null;
}

async function openCamera({ deviceId, facing, width, height, fps }) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("insecure");
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: fps, max: fps },
      ...(facing ? { facingMode: { ideal: facing } } : deviceId ? { deviceId: { exact: deviceId } } : {})
    }
  });
}

export async function listCameras() {
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) || [];
  return devices.filter((device) => device.kind === "videoinput" && device.deviceId)
    .map((device, index) => ({ id: device.deviceId, label: device.label || `Camera ${index + 1}` }));
}

export function explain(error) {
  const known = {
    NotAllowedError: "Camera access was blocked. Allow it in the browser's address bar, then start again.",
    NotFoundError: "No camera was found on this device.",
    NotReadableError: "Another app is using the camera. Close it, then start again.",
    OverconstrainedError: "The chosen camera is not available. Pick another one in Settings."
  };
  if (known[error?.name]) return known[error.name];
  if (error?.message === "insecure") return "Browsers only allow the camera on https:// or localhost.";
  const text = String(error?.message || error);
  const server = serverReply(error);
  if (server?.error) return server.error;
  return /timeout|failed/i.test(text) ? "The detection service did not connect. Check the network, then start again." : text;
}

/** A still from a playing video, for evidence and for the wall on other screens. */
export async function still(video, width = 960, quality = 0.82) {
  if (!video.videoWidth) return null;
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(width, video.videoWidth);
  canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob && blob.size > 100 ? blob : null), "image/jpeg", quality));
}


/** Enlarges one vehicle and its riders from the picture, with its number plate blown up underneath. */
export async function closeUp(video, box, frame, plate) {
  if (!video.videoWidth || !(box?.width > 0) || !(frame?.width > 0)) return null;
  const scale = video.videoWidth / frame.width;
  // The same area the detector zooms into: room above a motorcycle for the riders' heads.
  const left = Math.max(0, (box.x - box.width * 0.8) * scale);
  const top = Math.max(0, (box.y - box.height * 1.5) * scale);
  const width = Math.min(video.videoWidth - left, box.width * 1.6 * scale);
  const height = Math.min(video.videoHeight - top, box.height * 2.1 * scale);
  if (width < 8 || height < 8) return null;
  const zoom = Math.min(640 / width, 640 / height, 4);
  const number = plate ? await picture(plate) : null;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * zoom);
  const strip = number ? Math.min(160, Math.round(number.height * canvas.width / number.width)) : 0;
  const body = Math.round(height * zoom);
  canvas.height = body + strip;
  const pen = canvas.getContext("2d");
  pen.imageSmoothingQuality = "high";
  pen.drawImage(video, left, top, width, height, 0, 0, canvas.width, body);
  if (number) {
    const wide = Math.min(canvas.width, number.width * strip / number.height);
    pen.drawImage(number, (canvas.width - wide) / 2, body, wide, strip);
  }
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob && blob.size > 100 ? blob : null), "image/jpeg", 0.85));
}
export const plateImage = (value) => `data:image/jpeg;base64,${value}`;
async function picture(value) {
  const image = new Image();
  image.src = plateImage(value);
  return image.decode().then(() => image, () => null);
}
