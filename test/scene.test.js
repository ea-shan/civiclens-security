import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_RULES, readDetections, riskLevel, SceneEngine } from '../src/scene.js';

const box = (name, id, extra = {}) => ({ class: name, confidence: 0.9, x: 100, y: 100, width: 80, height: 60, tracker_id: id, ...extra });
const frame = (groups) => Object.fromEntries(Object.entries(groups).map(([key, predictions]) => [key, { image: { width: 1280, height: 720 }, predictions }]));
/** Feeds the same frame at 10 fps and collects every alert. */
function play(engine, payload, seconds, options = {}) {
  const alerts = [];
  let view;
  for (let at = 0; at <= seconds * 1000; at += 100) {
    view = engine.read(payload, { now: 1_000_000 + (options.from || 0) + at, ignored: options.ignored });
    alerts.push(...view.alerts);
  }
  return { alerts, view };
}

test('a rickshaw seen by two models is counted once, as a rickshaw', () => {
  const found = readDetections(frame({ predictions: [box('truck', 1, { confidence: 0.97 })], totos: [box('E-Rickshaw', 1)] }));
  assert.deepEqual(found.map((item) => item.name), ['e-rickshaw']);
});

test('a car beside a rickshaw is kept', () => {
  const found = readDetections(frame({ predictions: [box('car', 1, { x: 400 })], totos: [box('toto', 1)] }));
  assert.deepEqual(found.map((item) => item.name).sort(), ['car', 'e-rickshaw']);
});

test('one lucky frame raises nothing, and a steady violation raises exactly one alert', () => {
  const payload = frame({ helmets: [box('Without Helmet', 7)] });
  assert.equal(new SceneEngine().read(payload).alerts.length, 0);
  const { alerts } = play(new SceneEngine(), payload, 5);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].type, 'no_helmet');
  assert.match(alerts[0].evidence, /track 7/);
  assert.ok(Math.abs(alerts[0].confidence - 0.9) < 1e-9);
});

test('weak, unconfirmed, ignored and switched-off detections do not alert', () => {
  const steady = frame({ helmets: [box('Without Helmet', 7)] });
  assert.equal(play(new SceneEngine(), frame({ helmets: [box('Without Helmet', 7, { confidence: 0.5 })] }), 5).alerts.length, 0);
  assert.equal(play(new SceneEngine(), frame({ helmets: [box('Without Helmet', -1)] }), 5).alerts.length, 0);
  assert.equal(play(new SceneEngine(), steady, 5, { ignored: new Set(['rider without a helmet']) }).alerts.length, 0);
  assert.equal(play(new SceneEngine({ rules: { ...DEFAULT_RULES, no_helmet: false } }), steady, 5).alerts.length, 0);
});

test('vehicles are counted once each and set the density', () => {
  const cars = Array.from({ length: 5 }, (_, i) => box('car', i + 1, { x: i * 200 }));
  const { view } = play(new SceneEngine({ capacity: 10 }), frame({ predictions: cars }), 5);
  assert.equal(view.metrics.density, 50);
  assert.equal(view.metrics.counted, 5);
  assert.deepEqual(view.totals, [['car', 5]]);
  assert.equal(view.metrics.risk, 20);
});

test('congestion needs 20 seconds and does not repeat within 5 minutes', () => {
  const jam = frame({ predictions: Array.from({ length: 10 }, (_, i) => box('car', i + 1, { x: i * 120 })) });
  assert.equal(play(new SceneEngine({ capacity: 10 }), jam, 19).alerts.length, 0);
  assert.deepEqual(play(new SceneEngine({ capacity: 10 }), jam, 60).alerts.map((item) => item.type), ['congestion']);
});

test('an elephant raises the risk while it is in view and not after', () => {
  const engine = new SceneEngine();
  const seen = play(engine, frame({ predictions: [box('elephant', 3)] }), 3);
  assert.equal(seen.alerts[0].type, 'elephant');
  assert.ok(seen.view.metrics.risk >= 40);
  assert.equal(play(engine, frame({ predictions: [] }), 1, { from: 20000 }).view.metrics.risk, 0);
});

test('the score never leaves 0 to 100, and empty or odd payloads are safe', () => {
  const crowd = Array.from({ length: 300 }, (_, i) => box(i % 2 ? 'bus' : 'person', i));
  assert.ok(play(new SceneEngine({ capacity: 2, crowdLimit: 3 }), frame({ predictions: crowd }), 1).view.metrics.risk <= 100);
  for (const odd of [undefined, null, {}, { predictions: null }, { predictions: 'x' }]) assert.deepEqual(new SceneEngine().read(odd).detections, []);
  assert.deepEqual([0, 25, 50, 75].map(riskLevel), ['low', 'medium', 'high', 'critical']);
});
