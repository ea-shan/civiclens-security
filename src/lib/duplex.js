import { api } from "./api.js";

function waitIce(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      if (pc.iceGatheringState !== "complete") return;
      pc.removeEventListener("icegatheringstatechange", done);
      resolve();
    };
    pc.addEventListener("icegatheringstatechange", done);
    // ponytail: some browsers never fire complete; 2s ceiling, then send the offer we have
    setTimeout(resolve, 2000);
  });
}

async function readEvent(data) {
  const text = typeof data === "string" ? data
    : data instanceof ArrayBuffer ? new TextDecoder().decode(data)
    : typeof Blob !== "undefined" && data instanceof Blob ? await data.text()
    : "";
  const payload = JSON.parse(text);
  return payload?.event_type ? payload : payload?.event || payload;
}

export async function startDuplex({ onEvent, onState, siteId, getFrame } = {}) {
  onState?.("connecting");
  const session = await api("/chat/duplex", { method: "POST", body: { siteId: siteId || "" } });
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  });
  const pc = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  pc.ontrack = (event) => {
    audio.srcObject = event.streams[0];
    audio.play().catch(() => {});
  };
  for (const track of stream.getTracks()) pc.addTrack(track, stream);
  const channel = pc.createDataChannel("events");
  let inbound = channel;
  let timer = null;
  const bind = (ch) => {
    ch.binaryType = "arraybuffer";
    ch.addEventListener("message", async (event) => {
      inbound = ch;
      try { onEvent?.(await readEvent(event.data)); } catch { /* ignore non-json frames */ }
    });
  };
  bind(channel);
  pc.addEventListener("datachannel", (event) => bind(event.channel));
  const send = (payload) => {
    const target = inbound.readyState === "open" ? inbound : channel;
    if (target.readyState === "open") target.send(JSON.stringify(payload));
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    try { send({ event_type: "interaction.complete" }); } catch { /* already closed */ }
    channel.close();
    if (inbound !== channel) inbound.close();
    pc.close();
    for (const track of stream.getTracks()) track.stop();
    audio.pause();
    audio.srcObject = null;
  };
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIce(pc);
    const answer = await api("/chat/duplex/webrtc", {
      method: "POST",
      body: { id: session.id, offer_sdp: pc.localDescription.sdp }
    });
    await pc.setRemoteDescription({ type: "answer", sdp: answer.answer_sdp });
    if (getFrame) {
      const pump = async () => {
        const data = await getFrame();
        if (data) send({ event_type: "input.video.append", mime_type: "image/jpeg", data });
      };
      pump().catch(() => {});
      timer = setInterval(() => { pump().catch(() => {}); }, 1000);
    }
    onState?.("live");
  } catch (error) {
    stop();
    throw error;
  }
  return { send, stop };
}
