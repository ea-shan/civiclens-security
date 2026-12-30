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

export async function startDuplex({ onEvent, onState } = {}) {
  onState?.("connecting");
  const session = await api("/chat/duplex", { method: "POST", body: {} });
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
  channel.onmessage = (event) => {
    try { onEvent?.(JSON.parse(event.data)); } catch { /* ignore non-json frames */ }
  };
  const stop = () => {
    try { if (channel.readyState === "open") channel.send(JSON.stringify({ event_type: "interaction.complete" })); } catch { /* already closed */ }
    channel.close();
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
    onState?.("live");
  } catch (error) {
    stop();
    throw error;
  }
  return {
    send(payload) {
      if (channel.readyState === "open") channel.send(JSON.stringify(payload));
    },
    stop
  };
}
