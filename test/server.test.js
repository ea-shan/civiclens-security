import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createApp, errorHandler, inferenceReport } from '../server/app.js';
import { hashPassword } from '../server/auth.js';
import { loadConfig } from '../server/config.js';
import { createIncidents } from '../server/incidents.js';
import { DEFAULT_SITES } from '../server/sites.js';
import { openDocument } from '../server/store.js';
import { buildWorkflow, sessionPlan } from '../server/workflow.js';

const PASSWORD = 'correct horse battery';
const HASH = hashPassword(PASSWORD);
const cleanup = [];
after(() => cleanup.forEach((work) => work()));
const folder = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'civiclens-'));
  cleanup.unshift(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);

async function boot(env = {}, parts = {}) {
  const config = loadConfig({
    NODE_ENV: 'production', DATA_DIR: folder(), SESSION_SECRET: 'test-secret', TRUST_PROXY: '0',
    CIVICLENS_USERS: `boss:admin:${HASH},desk:operator:${HASH},wall:viewer:${HASH}`, ...env
  });
  const { app, close } = createApp(config, parts);
  app.use(errorHandler);
  const server = await new Promise((resolve) => { const it = app.listen(0, '127.0.0.1', () => resolve(it)); });
  cleanup.unshift(() => { close(); server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { as, body, headers = {}, type } = {}) => {
    const response = await fetch(base + url, {
      method, headers: { ...(as ? { cookie: as } : {}), ...(body ? { 'content-type': type || 'application/json' } : {}), ...headers },
      body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body)
    });
    const raw = Buffer.from(await response.arrayBuffer());
    let data = null;
    try { data = JSON.parse(raw); } catch { /* a picture */ }
    return { status: response.status, headers: response.headers, data, raw };
  };
  const signIn = async (name) => (await call('POST', '/api/login', { body: { name, password: PASSWORD } })).headers.get('set-cookie').split(';')[0];
  return { config, call, signIn };
}
const report = { type: 'accident', siteId: 'circle-office', evidence: 'Two bikes' };

test('nothing but health and session answers without signing in', async () => {
  const { call } = await boot();
  for (const [method, url] of [['GET', '/api/state'], ['GET', '/api/events'], ['GET', '/api/cameras'], ['POST', '/api/init-webrtc'], ['GET', '/api/turn-config'], ['POST', '/api/voice'], ['POST', '/api/assess'], ['POST', '/api/incidents'], ['GET', '/api/sites/dhansiri/frame']]) {
    assert.equal((await call(method, url)).status, 401, `${method} ${url}`);
  }
  const health = await call('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.match(health.headers.get('content-security-policy'), /default-src 'self'/);
});

test('production without accounts stays shut, development is open', async () => {
  const shut = await boot({ CIVICLENS_USERS: '' });
  assert.equal((await shut.call('GET', '/api/state')).status, 401);
  assert.equal((await shut.call('POST', '/api/login', { body: { name: 'boss', password: PASSWORD } })).status, 503);
  const local = await boot({ CIVICLENS_USERS: '', NODE_ENV: 'development' });
  assert.equal((await local.call('GET', '/api/state')).data.user.role, 'admin');
});

test('sign-in rejects wrong passwords, forged cookies and too many tries', async () => {
  const { call, signIn } = await boot();
  const cookie = await signIn('boss');
  assert.equal((await call('GET', '/api/state', { as: cookie })).status, 200);
  assert.equal((await call('GET', '/api/state', { as: `${cookie.slice(0, -2)}xx` })).status, 401);
  assert.equal((await call('POST', '/api/login', { body: { name: 'boss', password: 'wrong' } })).status, 401);
  assert.equal((await call('POST', '/api/login', { body: { name: { a: 1 }, password: [] } })).status, 400);
  let last;
  for (let i = 0; i < 8; i++) last = await call('POST', '/api/login', { body: { name: 'boss', password: 'wrong' } });
  assert.equal(last.status, 429);
});

test('roles hold: viewers watch, operators act, admins change sites', async () => {
  const { call, signIn } = await boot();
  const [boss, desk, wall] = [await signIn('boss'), await signIn('desk'), await signIn('wall')];
  assert.equal((await call('POST', '/api/incidents', { as: wall, body: report })).status, 403);
  assert.equal((await call('PATCH', '/api/sites/dhansiri', { as: desk, body: { capacity: 30 } })).status, 403);
  assert.equal((await call('PATCH', '/api/sites/dhansiri', { as: boss, body: { lat: 999, lng: 0 } })).status, 400);
  const moved = await call('PATCH', '/api/sites/dhansiri', { as: boss, body: { lat: 26.5, lng: 93.95 } });
  assert.equal(moved.data.site.pin, 'surveyed');
});

test('writes from another website are refused', async () => {
  const { call, signIn } = await boot();
  const as = await signIn('desk');
  assert.equal((await call('POST', '/api/incidents', { as, body: report, headers: { origin: 'https://evil.example' } })).status, 403);
});

test('an incident goes from report to dispatch to closed, and nothing is sent by default', async () => {
  const calls = [];
  const fetcher = async (...args) => { calls.push(args); return { ok: true }; };
  // Even with a webhook set, log-only mode must not call it.
  const { call, signIn } = await boot({ DISPATCH_WEBHOOK_POLICE: 'https://police.example/hook' }, { fetcher });
  const as = await signIn('desk');
  const { incident } = (await call('POST', '/api/incidents', { as, body: report })).data;
  assert.match(incident.ref, /^CL-\d{8}-0001$/);
  const step = (name, body) => call('POST', `/api/incidents/${incident.id}/${name}`, { as, body });
  assert.equal((await step('status', { status: 'resolved' })).status, 409);
  const sent = await step('dispatch', { agency: 'police', note: 'Near lane' });
  assert.equal(sent.data.dispatch.state, 'logged');
  assert.equal(sent.data.incident.status, 'dispatched');
  assert.equal(calls.length, 0);
  assert.equal((await step('status', { status: 'resolved' })).data.incident.status, 'resolved');
  assert.equal((await step('dispatch', { agency: 'police' })).status, 409);
});

test('live dispatch signs the message, and a failed one leaves the incident open', async () => {
  const calls = [];
  let ok = false;
  const fetcher = async (...args) => { calls.push(args); return { ok, status: ok ? 200 : 503 }; };
  const { call, signIn } = await boot({ DISPATCH_MODE: 'live', DISPATCH_SECRET: 's', DISPATCH_WEBHOOK_POLICE: 'https://police.example/hook' }, { fetcher });
  const as = await signIn('desk');
  const state = await call('GET', '/api/state', { as });
  assert.ok(!JSON.stringify(state.data).includes('police.example'));
  const { incident } = (await call('POST', '/api/incidents', { as, body: report })).data;
  assert.equal(calls.length, 0);
  const send = () => call('POST', `/api/incidents/${incident.id}/dispatch`, { as, body: { agency: 'police' } });
  const failed = await send();
  assert.equal(failed.data.dispatch.state, 'failed');
  assert.equal(failed.data.incident.status, 'new');
  ok = true;
  const delivered = await send();
  assert.equal(delivered.data.dispatch.state, 'delivered');
  assert.equal(delivered.data.incident.status, 'dispatched');
  assert.match(calls[1][1].headers['x-civiclens-signature'], /^sha256=[0-9a-f]{64}$/);
});

test('evidence pictures must be JPEGs and are saved once', async () => {
  const { call, signIn } = await boot();
  const as = await signIn('desk');
  const { incident } = (await call('POST', '/api/incidents', { as, body: report })).data;
  const put = (body) => call('PUT', `/api/incidents/${incident.id}/snapshot`, { as, body, type: 'image/jpeg' });
  assert.equal((await put(Buffer.from('<script>'.repeat(30)))).status, 400);
  assert.equal((await put(JPEG)).status, 200);
  assert.equal((await put(JPEG)).status, 409);
  assert.deepEqual((await call('GET', `/api/incidents/${incident.id}/snapshot`, { as })).raw, JPEG);
});

test('a plate stays a machine reading until a person checks it, and only then leaves with a dispatch', async () => {
  const sent = [];
  const fetcher = async (url, options) => { sent.push(JSON.parse(options.body)); return { ok: true, status: 200 }; };
  const { call, signIn } = await boot({ DISPATCH_MODE: 'live', DISPATCH_WEBHOOK_POLICE: 'https://police.example/hook' }, { fetcher });
  const [as, wall] = [await signIn('desk'), await signIn('wall')];
  const seen = (key, more = {}) => ({ type: 'no_helmet', siteId: 'circle-office', source: 'ai', confidence: 0.8, vehicle: { key, kind: 'motorcycle', status: 'unclear', frames: 3, ...more } });
  const first = (await call('POST', '/api/incidents', { as, body: seen('s:7') })).data;
  const second = (await call('POST', '/api/incidents', { as, body: seen('s:8', { status: 'read', plate: 'AS03B9876', confidence: 0.9 }) })).data;
  assert.equal(second.merged, true);
  assert.deepEqual(second.incident.vehicles.map((item) => [item.status, item.plate]), [['unclear', null], ['read', 'AS03B9876']]);
  const url = `/api/incidents/${first.incident.id}`;
  const later = (await call('POST', `${url}/vehicles`, { as, body: { key: 's:7', kind: 'motorcycle', status: 'read', plate: 'AS05K1234', frames: 6 } })).data;
  assert.equal(later.vehicleId, first.vehicleId);
  assert.equal(later.incident.vehicles.length, 2);

  const picture = `${url}/vehicles/${first.vehicleId}/picture`;
  assert.equal((await call('PUT', picture, { as, body: Buffer.from('no'), type: 'image/jpeg' })).status, 400);
  assert.equal((await call('PUT', picture, { as, body: JPEG, type: 'image/jpeg' })).status, 200);
  assert.deepEqual((await call('GET', picture, { as: wall })).raw, JPEG);

  await call('POST', `${url}/dispatch`, { as, body: { agency: 'police' } });
  assert.deepEqual(sent[0].incident.vehicles, []);
  const check = (who, plate) => call('POST', `${url}/vehicles/${first.vehicleId}/plate`, { as: who, body: { plate } });
  assert.equal((await check(wall, 'AS05K1234')).status, 403);
  assert.equal((await check(as, '!!')).status, 400);
  assert.equal((await check(as, 'as 05 k 1235')).data.incident.vehicles[0].plate, 'AS05K1235');
  // A later machine reading and picture must not replace what the person decided.
  const again = (await call('POST', `${url}/vehicles`, { as, body: { key: 's:7', kind: 'motorcycle', status: 'read', plate: 'AS05K1234', frames: 9 } })).data.incident.vehicles[0];
  assert.deepEqual([again.status, again.plate, again.checkedBy], ['checked', 'AS05K1235', 'desk']);
  assert.equal((await call('PUT', picture, { as, body: JPEG, type: 'image/jpeg' })).status, 409);
  await call('POST', `${url}/dispatch`, { as, body: { agency: 'police' } });
  assert.deepEqual(sent[1].incident.vehicles, [{ kind: 'motorcycle', plate: 'AS05K1235', checkedBy: 'desk' }]);
  assert.equal((await check(as, '')).data.incident.vehicles[0].status, 'unclear');
});

test('the zoomed-in steps never feed the video, and blurred video is never read for plates', () => {
  const { steps, outputs } = buildWorkflow({ readPlates: true });
  const zoomed = new Set(['bikes', 'plated']);
  for (const step of steps) if ([...zoomed].some((name) => JSON.stringify(step).includes(`$steps.${name}.`))) zoomed.add(step.name);
  assert.ok(zoomed.has('helmet_joined') && zoomed.has('plate_ocr'));
  for (const name of ['annotated', 'blurred']) assert.ok(!zoomed.has(outputs.find((item) => item.name === name).selector.split('.')[1]), name);
  const names = (request) => sessionPlan({ mode: 'traffic', readPlates: true, ...request }).workflow.workflowSpec.outputs.map((item) => item.name);
  assert.ok(names({}).includes('plates'));
  assert.ok(!names({ privacy: true }).includes('plates'));
});

test('a live site shows on other screens, then ends', async () => {
  const { call, signIn } = await boot();
  const [desk, wall] = [await signIn('desk'), await signIn('wall')];
  assert.equal((await call('PUT', '/api/sites/dhansiri/frame', { as: desk, body: JPEG, type: 'image/jpeg' })).status, 409);
  await call('POST', '/api/sites/dhansiri/telemetry', { as: desk, body: { metrics: { risk: 9999, density: 'x' } } });
  await call('PUT', '/api/sites/dhansiri/frame', { as: desk, body: JPEG, type: 'image/jpeg' });
  const [node] = (await call('GET', '/api/state', { as: wall })).data.nodes;
  assert.deepEqual([node.metrics.risk, node.metrics.density, node.hasFrame], [100, 0, true]);
  assert.equal((await call('GET', '/api/sites/dhansiri/frame', { as: wall })).status, 200);
  await call('POST', '/api/sites/dhansiri/telemetry', { as: desk, body: { ended: true } });
  assert.equal((await call('GET', '/api/state', { as: wall })).data.nodes.length, 0);
});

test('starting a camera ignores a workflow sent by the browser and hides upstream errors', async () => {
  let asked;
  const roboflow = { initializeWebrtcWorker: async (value) => { asked = value; return { sdp: 'v=0', type: 'answer' }; } };
  const { call, signIn } = await boot({ ROBOFLOW_API_KEY: 'topsecret', CAMERA_RTSP_DHANSIRI: 'rtsp://u:p@10.0.0.1/a' }, { roboflow });
  const as = await signIn('desk');
  const start = (request, more = {}) => call('POST', '/api/init-webrtc', { as, body: { offer: { type: 'offer', sdp: 'v=0' }, wrtcParams: { ...more, workflowsParameters: { civiclens: request } } } });
  assert.equal((await start({ mode: 'traffic' }, { workflowSpec: { steps: ['mine'] }, requestedPlan: 'webrtc-gpu-large' })).status, 200);
  assert.equal(asked.workflowSpec.steps[0].model_id, 'rfdetr-small');
  assert.equal(asked.config.requestedPlan, 'webrtc-gpu-small');
  await start({ rtspSite: 'dhansiri' });
  assert.equal(asked.config.rtspUrl, 'rtsp://u:p@10.0.0.1/a');
  assert.equal((await start({ rtspSite: 'bokakhat' })).status, 404);
  assert.equal((await start({ custom: { workspaceName: '../x', workflowId: 'y' } })).status, 400);
  const { error } = console;
  const logged = [];
  console.error = (...parts) => logged.push(parts.join(' '));
  roboflow.initializeWebrtcWorker = async () => { throw new Error('failed (401): key topsecret for rtsp://u:p@10.0.0.1/a'); };
  const broken = await start({});
  console.error = error;
  assert.deepEqual([broken.status, broken.data.error], [502, 'Roboflow rejected the API key (error 401)']);
  assert.ok(!logged.join().includes('topsecret') && !logged.join().includes('u:p@'));
});

test('duplex conversation needs a Gemini key and stays with the operator who started it', async () => {
  const asked = [];
  const fetcher = async (url, options) => {
    asked.push(String(url));
    if (String(url).includes('openrouter')) return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    if (String(url).endsWith(':webrtc')) return { ok: true, json: async () => ({ answer_sdp: 'v=0\r\nanswer' }) };
    return { ok: true, json: async () => ({ id: 'ix-1' }) };
  };
  const bare = await boot({}, { fetcher });
  const deskBare = await bare.signIn('desk');
  assert.equal((await bare.call('POST', '/api/chat/duplex', { as: deskBare, body: {} })).status, 503);
  const { call, signIn } = await boot({ GEMINI_API_KEY: 'k' }, { fetcher });
  const desk = await signIn('desk');
  const other = await signIn('boss');
  assert.equal((await call('POST', '/api/chat/duplex', { body: {} })).status, 401);
  const started = await call('POST', '/api/chat/duplex', { as: desk, body: {} });
  assert.deepEqual([started.status, started.data.id, started.data.model], [200, 'ix-1', 'gemini-live-duplex-1']);
  assert.equal((await call('POST', '/api/chat/duplex/webrtc', { as: other, body: { id: 'ix-1', offer_sdp: 'v=0' } })).status, 404);
  assert.equal((await call('POST', '/api/chat/duplex/webrtc', { as: desk, body: { id: 'ix-1', offer_sdp: 'nope' } })).status, 400);
  const answered = await call('POST', '/api/chat/duplex/webrtc', { as: desk, body: { id: 'ix-1', offer_sdp: 'v=0\r\noffer' } });
  assert.deepEqual([answered.status, answered.data.answer_sdp], [200, 'v=0\r\nanswer']);
  assert.ok(asked.some((url) => url.includes('gemini-live-duplex-1') || url.includes('/interactions')));
});

test('voice and scene check validate input and limit each person separately', async () => {
  const gemini = { speak: async () => ({ data: 'AA==', mimeType: 'audio/wav' }), assess: async () => ({ summary: 'ok', hazards: [] }) };
  const { call, signIn } = await boot({ GEMINI_API_KEY: 'k' }, { gemini });
  const [boss, desk] = [await signIn('boss'), await signIn('desk')];
  assert.equal((await call('POST', '/api/voice', { as: desk, body: { lang: 'xx', text: 'hi' } })).status, 400);
  assert.equal((await call('POST', '/api/assess', { as: desk, body: Buffer.from('no'), type: 'image/jpeg' })).status, 400);
  let last;
  for (let i = 0; i < 30; i++) last = await call('POST', '/api/voice', { as: desk, body: { lang: 'en', text: 'hi' } });
  assert.equal(last.status, 429);
  assert.equal((await call('POST', '/api/voice', { as: boss, body: { lang: 'en', text: 'hi' } })).status, 200);
});

test('scene descriptions need an operator, a picture and a language', async () => {
  const got = [];
  const gemini = { narrate: async (_jpeg, facts, lang) => { got.push([facts, lang]); return 'A quiet road.'; } };
  const { call, signIn } = await boot({ GEMINI_API_KEY: 'k' }, { gemini });
  const [desk, wall] = [await signIn('desk'), await signIn('wall')];
  const body = { lang: 'en', picture: JPEG.toString('base64'), facts: { counts: { car: 2 }, density: 12, mode: 'traffic' } };
  assert.equal((await call('POST', '/api/narrate', { body })).status, 401);
  assert.equal((await call('POST', '/api/narrate', { as: wall, body })).status, 403);
  assert.equal((await call('POST', '/api/narrate', { as: desk, body: { ...body, picture: 'bm8=' } })).status, 400);
  assert.deepEqual((await call('POST', '/api/narrate', { as: desk, body })).data, { text: 'A quiet road.' });
  assert.deepEqual(got, [[{ counts: { car: 2 }, mode: 'traffic', density: 12 }, 'en']]);
});

test('repeat AI alerts merge, untouched ones escalate, and old closed ones are deleted', () => {
  let time = Date.parse('2026-12-30T20:00:00Z');
  const incidents = createIncidents(openDocument(folder(), 'incidents', []), { sites: () => DEFAULT_SITES, now: () => time });
  const seen = { type: 'elephant', siteId: 'bokakhat', source: 'ai', confidence: 0.7, severity: 'low' };
  const first = incidents.report(seen, 'desk').incident;
  // The day in the reference is India's, which is already the 31st.
  assert.equal(first.ref, 'CL-20261231-0001');
  assert.equal(first.severity, 'critical');
  assert.equal(incidents.report({ ...seen, confidence: 0.9 }, 'desk').merged, true);
  assert.deepEqual([first.sightings, first.confidence], [2, 0.9]);
  assert.equal(incidents.report({ ...seen, siteId: 'dhansiri' }, 'desk').merged, false);
  time += 59000;
  incidents.escalate();
  assert.equal(first.escalated, false);
  time += 2000;
  incidents.escalate();
  assert.equal(first.escalated, true);
  incidents.setStatus(first.id, 'dismissed', 'desk');
  time += 31 * 86400000;
  assert.deepEqual(incidents.prune(30), [first.id]);
  assert.equal(incidents.list().length, 1);
});

test('the store survives a restart and sets a damaged file aside', async () => {
  const dir = folder();
  const doc = openDocument(dir, 'x', []);
  doc.value.push(1);
  doc.flush();
  assert.deepEqual(openDocument(dir, 'x', []).value, [1]);
  writeFileSync(path.join(dir, 'x.json'), '{broken');
  const { error } = console;
  console.error = () => {};
  assert.deepEqual(openDocument(dir, 'x', []).value, []);
  console.error = error;
  assert.ok(readdirSync(dir).some((name) => name.includes('damaged')) && !existsSync(path.join(dir, 'x.json')));
});

test('bad settings stop the server at start', () => {
  assert.throws(() => loadConfig({ CIVICLENS_USERS: 'bob:admin:plaintext' }), /CIVICLENS_USERS/);
  assert.equal(loadConfig({ CIVICLENS_USERS: `'boss:admin:${HASH}'` }).users[0].name, 'boss');
  assert.deepEqual(loadConfig({ CIVICLENS_USERS: `'boss:admin:${HASH}'`, DB_HOST: 'db.example' }).users[0].role, 'admin');
  assert.deepEqual(loadConfig({ CIVICLENS_USERS: 'not-valid', DB_HOST: 'db.example' }).users, []);
  assert.throws(() => loadConfig({ DISPATCH_WEBHOOK_FIRE: 'http://plain.example' }));
  assert.throws(() => loadConfig({ CAMERA_RTSP_DHANSIRI: 'http://x' }), /rtsp/);
});

test('every workflow step only points at steps before it', () => {
  for (const mode of ['traffic', 'everyday']) for (const readPlates of [false, true]) {
    const spec = buildWorkflow({ mode, readPlates });
    const known = new Set();
    for (const step of spec.steps) {
      for (const [, name] of JSON.stringify(step).matchAll(/\$steps\.(\w+)/g)) assert.ok(known.has(name), `${step.name} uses ${name}`);
      assert.ok(!known.has(step.name));
      known.add(step.name);
    }
    for (const { selector } of spec.outputs) assert.ok(known.has(selector.match(/\$steps\.(\w+)/)[1]));
  }
  assert.deepEqual(sessionPlan({ privacy: true }).config.streamOutputNames, ['blurred']);
});

test('turn config is fetched once and reused', async () => {
  let n = 0;
  const roboflow = {
    initializeWebrtcWorker: async () => ({ sdp: 'v=0', type: 'answer' }),
    fetchTurnConfig: async () => { n += 1; return [{ urls: 'turn:example' }]; }
  };
  const { call, signIn } = await boot({ ROBOFLOW_API_KEY: 'topsecret' }, { roboflow });
  const as = await signIn('desk');
  const first = await call('GET', '/api/turn-config', { as });
  const second = await call('GET', '/api/turn-config', { as });
  assert.equal(n, 1);
  assert.deepEqual(first.data.iceServers, [{ urls: 'turn:example' }]);
  assert.deepEqual(second.data.iceServers, first.data.iceServers);
});


test('telemetry records Traffic and Everyday modes on inference snapshots', async () => {
  const { call, signIn } = await boot();
  const desk = await signIn('desk');
  await call('POST', '/api/sites/dhansiri/telemetry', { as: desk, body: { mode: 'traffic', metrics: { risk: 4 }, detections: { person: 1 }, helmet: { on: 0, off: 0 } } });
  await call('POST', '/api/sites/dhansiri/telemetry', { as: desk, body: { mode: 'everyday', metrics: { risk: 2 }, detections: { person: 2 }, helmet: { on: 0, off: 0 } } });
  const rows = (await call('GET', '/api/inferences', { as: desk })).data.inferences;
  assert.deepEqual(rows.slice(-2).map((item) => item.mode), ['traffic', 'everyday']);
});

test('inference report keeps Traffic and Everyday apart and lists what was seen', () => {
  const report = inferenceReport([
    { at: 1, siteId: 'dhansiri', mode: 'traffic', metrics: { risk: 12, density: 40, people: 3, vehicles: 2 }, detections: { car: 2, person: 3 }, helmet: { on: 1, off: 1 } },
    { at: 2, siteId: 'dhansiri', mode: 'everyday', metrics: { risk: 4, density: 0, people: 1, vehicles: 0 }, detections: { person: 1, 'cell phone': 1 }, helmet: { on: 0, off: 0 } },
    { at: 3, siteId: 'dhansiri', mode: 'everyday', metrics: { risk: 4, density: 0, people: 1, vehicles: 0 }, detections: { person: 1, chair: 1 }, helmet: { on: 0, off: 0 } }
  ]);
  assert.equal(report.traffic.seen.car, 2);
  assert.equal(report.everyday.seen.person, 1);
  assert.equal(report.everyday.seen['cell phone'], 1);
  assert.equal(report.everyday.seen.chair, 1);
  assert.equal(report.traffic.inferred[0].helmetOff, 1);
  assert.equal(report.unknown.frames, 0);
  assert.equal(typeof report.traffic.latest[0].atIst, 'string');
  assert.ok(report.traffic.latest[0].atIst.length > 8);
  assert.equal(report.everyday.recent.length, 2);
});

test('admins can attach a third-party camera without exposing the password', async () => {
  const asked = [];
  const roboflow = { initializeWebrtcWorker: async (body) => { asked.push(body); return { sdp: 'answer', type: 'answer' }; } };
  const { call, signIn } = await boot({ ROBOFLOW_API_KEY: 'topsecret' }, { roboflow });
  const [boss, desk] = [await signIn('boss'), await signIn('desk')];
  assert.equal((await call('PUT', '/api/sites/dhansiri/camera', { as: desk, body: { rtspUrl: 'rtsp://u:secret@10.0.0.8/Streaming/Channels/102' } })).status, 403);
  assert.equal((await call('PUT', '/api/sites/dhansiri/camera', { as: boss, body: { rtspUrl: 'http://camera' } })).status, 400);
  const saved = await call('PUT', '/api/sites/dhansiri/camera', { as: boss, body: { rtspUrl: 'rtsp://u:secret@10.0.0.8/Streaming/Channels/102' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.camera.address.includes('secret'), false);
  assert.deepEqual((await call('GET', '/api/state', { as: desk })).data.rtspSites, ['dhansiri']);
  const listed = await call('GET', '/api/cameras', { as: boss });
  assert.equal(listed.data.cameras[0].address.includes('secret'), false);
  await call('POST', '/api/init-webrtc', { as: desk, body: { offer: { sdp: 'v=0', type: 'offer' }, wrtcParams: { workflowsParameters: { civiclens: { rtspSite: 'dhansiri', mode: 'traffic' } } } } });
  assert.equal(asked[0].config.rtspUrl, 'rtsp://u:secret@10.0.0.8/Streaming/Channels/102');
  assert.equal((await call('DELETE', '/api/sites/dhansiri/camera', { as: boss })).status, 200);
  assert.deepEqual((await call('GET', '/api/state', { as: desk })).data.rtspSites, []);
});
