import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGemini, readAssessment } from '../server/gemini.js';

test('scene JSON still parses when Gemini wraps it in markdown', () => {
  const result = readAssessment('```json\n{"summary":"Clear road","visibility":"clear","hazards":[]}\n```');
  assert.equal(result.summary, 'Clear road');
  assert.deepEqual(result.hazards, []);
});

test('scene check falls back to the classic JSON schema when the first format fails', async () => {
  const bodies = [];
  const gemini = createGemini({ geminiKey: 'k', geminiVision: 'gemini-3.8-flash', geminiTts: 'tts', geminiVoice: 'Kore' }, async (_url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body.generationConfig);
    if (body.generationConfig.responseFormat) {
      return { ok: false, json: async () => ({ error: { message: 'responseFormat is not supported' } }) };
    }
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ thought: true, text: 'thinking' }, { text: '{"summary":"One rider","visibility":"reduced","hazards":[{"type":"accident","confidence":0.7,"evidence":"A bike is down"}]}' }] } }]
      })
    };
  });
  const result = await gemini.assess(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  assert.equal(result.summary, 'One rider');
  assert.equal(result.hazards[0].type, 'accident');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].responseMimeType, 'application/json');
});

test('voice falls through to the next TTS model after a timeout', async () => {
  const models = [];
  const gemini = createGemini({ geminiKey: 'k', geminiVision: 'gemini-3.8-flash', geminiTts: 'gemini-3.8-flash-tts', geminiVoice: 'Kore' }, async (url, options) => {
    const body = JSON.parse(options.body);
    models.push(body.model);
    if (body.model === 'gemini-3.8-flash-tts') {
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      throw error;
    }
    return {
      ok: true,
      json: async () => ({ output_audio: { data: 'AAAA', mime_type: 'audio/wav' } })
    };
  });
  const audio = await gemini.speak('Control room check.', 'en');
  assert.equal(audio.mimeType, 'audio/wav');
  assert.deepEqual(models, ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']);
});

test('scene check retries once after a transient Gemini error', async () => {
  let calls = 0;
  const gemini = createGemini({ geminiKey: 'k', geminiVision: 'gemini-3.8-flash', geminiTts: 'tts', geminiVoice: 'Kore' }, async () => {
    calls += 1;
    if (calls <= 2) return { ok: false, json: async () => ({ error: { message: 'Unable to process input image. Please retry' } }) };
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"summary":"Clear road","visibility":"clear","hazards":[]}' }] } }]
      })
    };
  });
  const result = await gemini.assess(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  assert.equal(result.summary, 'Clear road');
  assert.equal(calls, 3);
});
