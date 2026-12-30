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
