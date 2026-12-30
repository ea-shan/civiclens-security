import { SYSTEM, TOOLS } from './agent.js';

export const DUPLEX_MODEL = 'gemini-live-duplex-1';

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
    async start() {
      const created = await google('/v1beta/interactions', {
        model: DUPLEX_MODEL,
        store: false,
        system_instruction: `${SYSTEM} This is a live spoken conversation. The operator can talk over you. Keep replies short.`,
        tools: liveTools(),
        generation_config: {
          thinking_level: 'low',
          speech_config: [{ voice: 'Fola', language: 'en-US' }]
        }
      });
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
