import { INCIDENT_TYPES, SEVERITIES } from './agencies.js';

const ALIASES = {
  helmet: 'no_helmet', 'no helmet': 'no_helmet', nohelmet: 'no_helmet', 'without a helmet': 'no_helmet',
  erickshaw: 'overcrowded', 'e-rickshaw': 'overcrowded', overload: 'overcrowded', overcrowded: 'overcrowded',
  accident: 'accident', crash: 'accident', fire: 'fire', smoke: 'fire', flood: 'flood', waterlogging: 'flood',
  cattle: 'cattle', crowd: 'crowd', congestion: 'congestion', queue: 'congestion', jam: 'congestion',
  triple: 'triple_riding', elephant: 'elephant', medical: 'medical', violence: 'violence', fight: 'violence'
};

export function cleanDraft(args = {}, sites = []) {
  let type = String(args.type || 'other').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!INCIDENT_TYPES[type]) {
    const raw = String(args.type || args.what || '').toLowerCase();
    const hit = Object.keys(ALIASES).find((key) => raw.includes(key));
    type = ALIASES[type] || ALIASES[raw] || (hit && ALIASES[hit]) || 'other';
  }
  if (!INCIDENT_TYPES[type]) type = 'other';
  const wanted = String(args.siteId || args.site || args.location || '').trim().toLowerCase();
  const site = sites.find((item) => item.id === wanted)
    || sites.find((item) => item.name.toLowerCase() === wanted)
    || sites.find((item) => wanted && (item.name.toLowerCase().includes(wanted) || wanted.includes(item.name.toLowerCase()) || item.area.toLowerCase().includes(wanted)))
    || null;
  const severity = SEVERITIES.includes(args.severity) ? args.severity : INCIDENT_TYPES[type].severity;
  const evidence = String(args.details || args.evidence || args.note || '').slice(0, 400);
  return {
    type,
    title: INCIDENT_TYPES[type].title,
    siteId: site?.id || '',
    siteName: site?.name || '',
    severity,
    evidence
  };
}

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_incidents',
      description: 'List the latest incidents, optionally filtered by status.',
      parameters: { type: 'object', properties: { status: { type: 'string' }, limit: { type: 'integer' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'latest_inferences',
      description: 'Read the latest camera inferences for both Traffic and Everyday modes, including every detected class, helmet counts, scores, and what those readings imply.',
      parameters: { type: 'object', properties: { siteId: { type: 'string' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'camera_at',
      description: 'Find camera inference data nearest a timestamp.',
      parameters: { type: 'object', properties: { at: { type: 'string' }, siteId: { type: 'string' } }, required: ['at'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_sessions',
      description: 'List saved camera sessions for this operator.',
      parameters: { type: 'object', properties: { limit: { type: 'integer' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'draft_incident_report',
      description: 'Fill the operator incident report form. Does not open the incident. The operator reviews the form and submits it.',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'accident, fire, medical, elephant, violence, flood, congestion, overcrowded, triple_riding, no_helmet, crowd, cattle, stopped_vehicle, or other' },
          siteId: { type: 'string' },
          site: { type: 'string', description: 'Site name or place, such as Dhansiri ghat' },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          details: { type: 'string' }
        },
        required: ['type']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'propose_incident_action',
      description: 'Propose acknowledge, resolve, dismiss, or dispatch. A human must approve before anything changes.',
      parameters: {
        type: 'object',
        properties: {
          incidentId: { type: 'string' },
          action: { type: 'string', enum: ['acknowledged', 'resolved', 'dismissed', 'dispatch'] },
          agency: { type: 'string' },
          note: { type: 'string' }
        },
        required: ['incidentId', 'action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'notify_operator',
      description: 'Send a notice to the signed-in operator about something that needs attention.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
    }
  }
];

export const SYSTEM = `You are the CivicLens agent for the Golaghat control room, built from the December 2026 district proposal: SEE, UNDERSTAND, RESPOND.
The proposal has two parts: an Integrated Traffic Management System and AI OCR CCTV surveillance. Ordinary CCTV records; this system detects, alerts and advises. An authorised officer verifies every alert before enforcement.
Pilot detections: overloaded e-rickshaw, rider or pillion without a helmet, peak-hour congestion. Optional: triple riding, accident, stray cattle, waterlogging.
You can answer from the live incident list, camera inference snapshots, saved sessions, and this proposal brief. Use tools before guessing.
When the operator asks about cameras, detections, inferences, or what is happening, call latest_inferences. Inspect Traffic, Everyday, and unknown. List every class in seen for each mode, with peak counts, recent detections, helmet counts, scores, and what those readings imply. Use atIst. If a mode has no frames, say so. Do not omit a class that appears in seen even if the latest frame missed it.
If the operator wants to report an incident, call draft_incident_report with the type, site and details. Tell them the form is filled and they must submit it. Never say you cannot create incidents.
Never change an existing incident yourself. If an action is needed, call propose_incident_action and tell the operator to approve it.
Do not identify people. Keep other answers short and specific. Camera and inference answers must report everything seen and inferred, with times from atIst. Voice commands are spoken operator requests; answer them the same way.
Never write full incident IDs or UUIDs. Name an incident by its title, site, and short reference such as CL-1231-0001. Answer in English, Hindi, or Assamese to match the operator. No markdown. Keep spoken answers to a few short sentences, unless the operator asked for inferences, in which case name every class seen.`;

export function createAgent(config, fetcher = fetch) {
  const models = [...new Set([
    config.openrouterModel,
    'google/gemma-4-26b-a4b-it',
    'google/gemma-4-26b-a4b-it:free',
    'google/gemma-3-27b-it'
  ].filter(Boolean))];

  async function complete(model, messages) {
    const response = await fetcher('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.openrouterKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': config.openrouterOrigin,
        'X-Title': 'CivicLens'
      },
      body: JSON.stringify({ model, messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.2 }),
      signal: AbortSignal.timeout(30000)
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error?.message || `OpenRouter returned ${response.status}`);
    return json.choices?.[0]?.message || {};
  }

  return {
    tools: TOOLS,
    async chat(history, runTool) {
      if (!config.openrouterKey) throw new Error('OPENROUTER_API_KEY is not set on the server');
      const messages = [{ role: 'system', content: SYSTEM }, ...history];
      let lastError;
      for (const model of models) {
        try {
          for (let step = 0; step < 4; step += 1) {
            const message = await complete(model, messages);
            const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
            if (!calls.length) return { reply: String(message.content || '').trim() || 'I have nothing new to add.', model };
            messages.push({ role: 'assistant', content: message.content || '', tool_calls: calls });
            for (const call of calls) {
              let args = {};
              try { args = JSON.parse(call.function?.arguments || '{}'); } catch { args = {}; }
              const result = await runTool(call.function?.name, args);
              messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 12000) });
            }
          }
          return { reply: 'I looked through the latest incidents and camera data. Ask me for one site or time if you want more detail.', model };
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError;
    }
  };
}

export function checkAgentTools() {
  const names = TOOLS.map((item) => item.function.name);
  if (!names.includes('propose_incident_action') || !names.includes('camera_at') || !names.includes('draft_incident_report')) throw new Error('tools');
  if (!TOOLS.find((item) => item.function.name === 'propose_incident_action').function.description.includes('human must approve')) {
    throw new Error('approval');
  }
  const draft = cleanDraft({ type: 'helmet', site: 'Dhansiri ghat', details: 'Rider without a helmet' }, [
    { id: 'dhansiri', name: 'Dhansiri ghat', area: 'Golaghat MB Ward 1' }
  ]);
  if (draft.type !== 'no_helmet' || draft.siteId !== 'dhansiri' || draft.severity !== 'medium') throw new Error('draft');
  if (!SYSTEM.includes('UUID') || !SYSTEM.includes('Assamese')) throw new Error('spoken');
  if (!SYSTEM.includes('Traffic') || !SYSTEM.includes('Everyday') || !TOOLS.find((item) => item.function.name === 'latest_inferences').function.description.includes('Everyday')) throw new Error('inferences');
  console.log('agent tools ok');
}

if (typeof process !== 'undefined' && process.argv?.[1]?.endsWith('agent.js')) checkAgentTools();
