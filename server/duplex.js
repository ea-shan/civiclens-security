import { SYSTEM, TOOLS } from './agent.js';

export const DUPLEX_MODEL = 'gemini-live-duplex-1';
// The announcements use this voice too, so the control room sounds like one person.
export const DUPLEX_VOICE = 'Fola';

export function liveTools(tools = TOOLS) {
  return tools.map((item) => ({
    type: 'function',
    name: item.function.name,
    description: item.function.description,
    parameters: item.function.parameters
  }));
}

export function createDuplex(config, fetcher = fetch) {
  const google = async (path, body) => {
    if (!config.geminiKey) throw new Error('GEMINI_API_KEY is not set on the server');
    const response = await fetcher(`https://generativelanguage.googleapis.com${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiKey },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(20000)
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error?.message || `Gemini returned ${response.status}`);
    return json;
  };

  return {
    async start(seed) {
      const body = {
        model: DUPLEX_MODEL,
        store: false,
        system_instruction: `${SYSTEM} This is a live spoken conversation. The operator can talk over you. Keep replies short. Camera JPEGs may arrive at 1 FPS. When the session begins, greet the operator and say what the live camera currently sees from the seeded CivicLens inference and the arriving frames. Name every class, count, helmet, and score. Before a later camera answer, call latest_inferences and speak every class from that report. Do not invent detections. If there are no frames, say the camera has no inference yet.`,
        tools: liveTools(),
        generation_config: {
          thinking_level: 'low',
          speech_config: [{ voice: DUPLEX_VOICE, language: 'en-US' }]
        }
      };
      if (seed) {
        body.input = [{ type: 'text', text: String(seed) }];
        body.input_mode = 'silent';
      }
      const created = await google('/v1beta/interactions', body);
      if (!created.id) throw new Error('Gemini did not start a duplex session');
      return { id: created.id, model: DUPLEX_MODEL };
    },
    async answer(id, offerSdp) {
      const json = await google(`/v1beta/interactions/${encodeURIComponent(id)}:webrtc`, { offer_sdp: offerSdp });
      if (!json.answer_sdp) throw new Error('Gemini did not return a WebRTC answer');
      return json.answer_sdp;
    }
  };
}

export function checkDuplex() {
  const tools = liveTools();
  if (!tools.find((item) => item.name === 'latest_inferences') || !tools.find((item) => item.name === 'draft_incident_report')) {
    throw new Error('tools');
  }
  if (tools[0].type !== 'function' || tools[0].function) throw new Error('shape');
  if (!SYSTEM.includes('Do not identify people')) throw new Error('prompt');
  console.log('duplex ok');
}

if (typeof process !== 'undefined' && process.argv?.[1]?.endsWith('duplex.js')) checkDuplex();
