import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SYSTEM, TOOLS } from '../server/agent.js';
import { createDuplex, DUPLEX_MODEL, liveTools } from '../server/duplex.js';

test('duplex tools keep CivicLens names and the live function shape', () => {
  const tools = liveTools();
  assert.equal(tools.length, TOOLS.length);
  assert.equal(tools[0].type, 'function');
  assert.equal(tools.find((item) => item.name === 'latest_inferences').parameters.type, 'object');
  assert.equal(SYSTEM.includes('Do not identify people'), true);
});

test('duplex start asks Gemini for a stored-off live session and WebRTC answers with the offer', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), key: options.headers['x-goog-api-key'] });
    if (String(url).endsWith(':webrtc')) return { ok: true, json: async () => ({ answer_sdp: 'v=0\r\nanswer' }) };
    return { ok: true, json: async () => ({ id: 'ix-duplex' }) };
  };
  const duplex = createDuplex({ geminiKey: 'k' }, fetcher);
  const session = await duplex.start();
  assert.deepEqual(session, { id: 'ix-duplex', model: DUPLEX_MODEL });
  assert.equal(calls[0].body.model, 'gemini-live-duplex-1');
  assert.equal(calls[0].body.store, false);
  assert.equal(calls[0].body.generation_config.thinking_level, 'low');
  assert.equal(calls[0].key, 'k');
  assert.equal(calls[0].body.input_mode, undefined);
  const seeded = await duplex.start('2 riders, 1 without a helmet');
  assert.equal(seeded.id, 'ix-duplex');
  assert.equal(calls[1].body.input_mode, 'silent');
  assert.equal(calls[1].body.input[0].text, '2 riders, 1 without a helmet');
  assert.equal(await duplex.answer('ix-duplex', 'v=0\r\noffer'), 'v=0\r\nanswer');
  assert.equal(calls[2].body.offer_sdp, 'v=0\r\noffer');
});
