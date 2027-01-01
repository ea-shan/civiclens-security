import assert from 'node:assert/strict';
import test from 'node:test';
import { startFailure } from '../server/streams.js';
import { sessionPlan, workflowSummary } from '../server/workflow.js';
import { serverReply, startWithRetries } from '../src/lib/retry.js';

const upstream = (status, errorData) => Object.assign(new Error(`Failed to initialize WebRTC worker (${status}): key SECRET rtsp://u:p@h/a`), errorData && { statusCode: status, errorData });
const proxied = (body, status = 502) => new Error(`Proxy request failed (${status}): ${typeof body === 'string' ? body : JSON.stringify(body)}`);
const request = { mode: 'traffic', profile: 'balanced', readPlates: true };

test('a failed start says why without leaking the upstream message', () => {
  const cases = [[401, null], [402, null], [429, null], [410, null], [503, 'same'], [504, 'same'], [400, 'lighter'], [500, 'lighter'], [502, 'lighter']];
  for (const [status, retry] of cases) {
    const reply = startFailure(upstream(status));
    assert.equal(reply.retry, retry, String(status));
    assert.ok(reply.error.includes(String(status)) && !/SECRET|rtsp/.test(reply.error));
  }
  const reply = startFailure(upstream(400, { message: 'SECRET', error_type: 'WorkflowSyntaxError', blocks_errors: [{ block_id: 'plate_ocr' }, { block_id: 'rtsp://u:p@h' }] }));
  assert.equal(reply.error, 'Roboflow could not start the stream (error 400, WorkflowSyntaxError, step plate_ocr)');
  assert.deepEqual(startFailure(new TypeError('fetch failed')), { error: 'The server could not reach Roboflow', retry: 'same' });
});

test('a start is retried, then retried without plates and zoom', async () => {
  const run = async (failures, ask = request) => {
    const asked = [];
    const result = await startWithRetries(ask, async (value) => {
      asked.push(value);
      if (failures.length) throw failures.shift();
      return 'live';
    }).catch((error) => serverReply(error)?.error || error.message);
    return [result, asked.map((value) => value.readPlates)];
  };
  const slow = () => proxied({ error: 'slow', retry: 'same' });
  const refused = () => proxied({ error: 'refused', retry: 'lighter' });
  assert.deepEqual(await run([slow()]), ['live', [true, true]]);
  assert.deepEqual(await run([slow(), slow()]), ['live', [true, true, false]]);
  assert.deepEqual(await run([refused()]), ['live', [true, false]]);
  assert.deepEqual(await run([refused(), refused()]), ['refused', [true, false]]);
  assert.deepEqual(await run([proxied({ error: 'bad key', retry: null })]), ['bad key', [true]]);
  assert.deepEqual(await run([proxied('<html>gateway timeout</html>', 504)]), ['live', [true, true]]);
  assert.deepEqual(await run([new Error('no camera')]), ['no camera', [true]]);
  assert.deepEqual(await run([refused()], { ...request, custom: {} }), ['refused', [true]]);
});

test('the lighter workflow has no plate or zoom steps', () => {
  const { workflow, config } = sessionPlan({ ...request, readPlates: false, zoom: false });
  assert.ok(!workflow.workflowSpec.steps.some((step) => /zoom|plate|helmet_close/.test(step.name)));
  assert.ok(config.dataOutputNames.includes('helmets') && !config.dataOutputNames.includes('helmets_close'));
  assert.ok(!workflowSummary({ mode: 'traffic', profile: 'balanced', zoom: false }).some((item) => item.source === 'helmets_close'));
});
