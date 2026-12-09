/**
 * Roboflow WebRTC Secure Proxy Server
 *
 * This Express server acts as a secure proxy between your frontend and Roboflow's API.
 * Your API key stays on the server and is never exposed to the browser.
 */

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { InferenceHTTPClient } from '@roboflow/inference-sdk';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const isDev = process.env.NODE_ENV !== 'production';

// Middleware
app.use(cors());
app.use(express.json());

/**
 * POST /api/init-webrtc
 *
 * Proxies WebRTC initialization to Roboflow while keeping the API key secure.
 *
 * Request body:
 *   - offer: { sdp, type }
 *   - wrtcParams: { workflowSpec, imageInputName, streamOutputNames, ... }
 *
 * Response:
 *   - sdp: string
 *   - type: string
 *   - context: { request_id, pipeline_id }
 */
app.post('/api/init-webrtc', async (req, res) => {
  try {
    const { offer, wrtcParams } = req.body;

    // Validate request
    if (!offer || !offer.sdp || !offer.type) {
      return res.status(400).json({
        error: 'Missing required field: offer with sdp and type'
      });
    }

    // Validate workflow configuration (either spec or identifier)
    const hasWorkflowSpec = wrtcParams?.workflowSpec;
    const hasWorkflowIdentifier = wrtcParams?.workspaceName && wrtcParams?.workflowId;

    if (!wrtcParams || (!hasWorkflowSpec && !hasWorkflowIdentifier)) {
      return res.status(400).json({
        error: 'Missing required field: wrtcParams must contain either workflowSpec OR (workspaceName + workflowId)'
      });
    }

    // Validate API key
    const apiKey = process.env.ROBOFLOW_API_KEY;
    if (!apiKey) {
      console.error('[Server] ROBOFLOW_API_KEY not set in environment');
      return res.status(500).json({
        error: 'Server configuration error: API key not configured'
      });
    }

    // Optional custom server URL
    const serverUrl = process.env.ROBOFLOW_SERVER_URL;

    console.log('[Server] Initializing WebRTC worker...');

    // Initialize Roboflow client
    const client = InferenceHTTPClient.init({
      apiKey,
      serverUrl
    });

    // Build workflow configuration (either spec or identifier)
    const workflowConfig = hasWorkflowSpec
      ? { workflowSpec: wrtcParams.workflowSpec }
      : { workspaceName: wrtcParams.workspaceName, workflowId: wrtcParams.workflowId };

    // Call Roboflow API
    const answer = await client.initializeWebrtcWorker({
      offer,
      ...workflowConfig,
      config: {
        imageInputName: wrtcParams.imageInputName,
        streamOutputNames: wrtcParams.streamOutputNames,
        dataOutputNames: wrtcParams.dataOutputNames,
        workflowParameters: wrtcParams.workflowParameters,
        threadPoolWorkers: wrtcParams.threadPoolWorkers,
        processingTimeout: wrtcParams.processingTimeout,
        requestedPlan: wrtcParams.requestedPlan,
        requestedRegion: wrtcParams.requestedRegion,
        iceServers: wrtcParams.iceServers
      }
    });

    console.log('[Server] WebRTC worker initialized:', {
      pipelineId: answer?.context?.pipeline_id,
      region: wrtcParams.requestedRegion,
      plan: wrtcParams.requestedPlan
    });

    // Return answer to frontend
    res.json(answer);

  } catch (error) {
    console.error('[Server] Error initializing WebRTC worker:', error);

    res.status(500).json({
      error: error.message || 'Failed to initialize WebRTC worker'
    });
  }
});

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
// ponytail: free tier is 10 calls/day per model. Stay on the first model that answers.
const TTS_MODELS = [...new Set([
  process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-2.5-flash-preview-tts'
])];
let ttsModel = TTS_MODELS[0];
const GEMINI_VOICE = process.env.GEMINI_VOICE || 'Kore';
const VOICE_LANGUAGES = { en: true, hi: true, as: true };
const VOICE_STYLE = {
  en: 'Warm conversational Indian English, like a person standing next to the camera.',
  hi: 'Warm conversational Hindi. Do not switch into English.',
  as: 'Speak pure Assamese, অসমীয়া as spoken in Golaghat. Never Bengali words and never a Bengali accent. Say মই, not আমি.'
};
const VOICE_LIMIT_PER_MINUTE = 30;
const voiceCalls = [];

// ponytail: one global window for the whole server. Per-visitor limits if the site gets real traffic.
function voiceAllowed(now = Date.now()) {
  while (voiceCalls.length && now - voiceCalls[0] > 60000) voiceCalls.shift();
  if (voiceCalls.length >= VOICE_LIMIT_PER_MINUTE) return false;
  voiceCalls.push(now);
  return true;
}


// Browsers can't play raw PCM, so 16-bit mono PCM gets a WAV header.
function playableAudio(data, mimeType = 'audio/wav') {
  if (!/l16|pcm/i.test(mimeType)) return { data, mimeType };
  const pcm = Buffer.from(data, 'base64');
  const rate = Number(mimeType.match(/rate=(\d+)/)?.[1]) || 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return { data: Buffer.concat([header, pcm]).toString('base64'), mimeType: 'audio/wav' };
}

async function callGemini(model, body) {
  const response = await fetch(`${GEMINI_URL}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error?.message || `Gemini returned ${response.status}`);
  return json.candidates?.[0]?.content?.parts || [];
}

function quotaOrMissing(error) {
  return /quota|rate.?limit|resource exhausted|429|not found|not supported/i.test(error.message);
}

async function speakLine(line, lang) {
  const order = [ttsModel, ...TTS_MODELS.filter((model) => model !== ttsModel)];
  let lastError;
  for (const model of order) {
    try {
      const parts = await callGemini(model, {
        contents: [{
          role: 'user',
          parts: [{ text: line, speech_metadata: { style: VOICE_STYLE[lang] } }]
        }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: GEMINI_VOICE } } }
      });
      const audio = parts.find((part) => part.inlineData)?.inlineData;
      if (!audio?.data) throw new Error('Gemini returned no audio');
      if (model !== ttsModel) console.warn(`[Server] ${ttsModel} unavailable, speaking with ${model}`);
      ttsModel = model;
      return playableAudio(audio.data, audio.mimeType);
    } catch (error) {
      lastError = error;
      if (!quotaOrMissing(error)) throw error;
    }
  }
  throw lastError;
}

/**
 * POST /api/voice
 *
 * Request body: { text, kind: "scene" | "mood" | "read", lang: "en" | "hi" | "as" }
 * Response: { line, audio (base64), mimeType }
 * The line is spoken as written. A text rewrite was the delay, and it turned Assamese into Bengali.
 */
app.post('/api/voice', async (req, res) => {
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: 'GEMINI_API_KEY not set' });
  const { lang } = req.body || {};
  const text = req.body?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 600 || !VOICE_LANGUAGES[lang]) {
    return res.status(400).json({ error: 'Need text (up to 600 characters) and lang en, hi, or as' });
  }
  const line = text.trim();
  if (!voiceAllowed()) return res.status(429).json({ error: 'Voice limit reached, try again in a minute' });

  try {
    const playable = await speakLine(line, lang);
    res.json({ line, audio: playable.data, mimeType: playable.mimeType });
  } catch (error) {
    console.error('[Server] Gemini voice failed:', error.message);
    res.status(502).json({ error: error.message });
  }
});

/**
 * Health check endpoint
 */
app.get('/api/health', (req, res) => {
  const hasApiKey = !!process.env.ROBOFLOW_API_KEY;

  res.json({
    status: 'ok',
    apiKeyConfigured: hasApiKey,
    geminiConfigured: !!process.env.GEMINI_API_KEY,
    message: hasApiKey
      ? 'Server is ready'
      : 'Warning: ROBOFLOW_API_KEY not configured'
  });
});

/**
 * GET /api/turn-config
 *
 * Fetches TURN server configuration from Roboflow API.
 * This improves WebRTC connectivity for users behind restrictive firewalls.
 *
 * Response:
 *   - iceServers: Array of RTCIceServer configurations
 */
app.get('/api/turn-config', async (req, res) => {
  try {
    const apiKey = process.env.ROBOFLOW_API_KEY;
    if (!apiKey) {
      console.warn('[Server] TURN config requested but no API key configured');
      return res.json({ iceServers: [] });
    }

    const serverUrl = process.env.ROBOFLOW_SERVER_URL;

    const client = InferenceHTTPClient.init({
      apiKey,
      serverUrl
    });

    const iceServers = await client.fetchTurnConfig();

    console.log('[Server] TURN config fetched:', iceServers ? 'success' : 'none available');

    res.json({ iceServers: iceServers || [] });

  } catch (error) {
    console.error('[Server] Error fetching TURN config:', error);
    res.json({ iceServers: [] });
  }
});

// Setup Vite dev server or static files (AFTER API routes)
if (isDev) {
  // In development, use Vite's middleware for HMR and module resolution
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
    root: 'src'
  });
  app.use(vite.middlewares);
} else {
  // In production, serve from public/
  app.use(express.static('public'));
}

// Start server
app.listen(PORT, () => {
  console.log(`\n🚀 Roboflow WebRTC Proxy Server ${isDev ? '(Development)' : '(Production)'}`);
  console.log(`   Local:    http://localhost:${PORT}`);
  console.log(`   API:      http://localhost:${PORT}/api/init-webrtc`);
  console.log(`   Health:   http://localhost:${PORT}/api/health`);
  console.log(`   Serving:  ${isDev ? 'src/ (via Vite)' : 'public/'}\n`);

  if (!process.env.ROBOFLOW_API_KEY) {
    console.warn('⚠️  Warning: ROBOFLOW_API_KEY not set in .env file\n');
  }
});
