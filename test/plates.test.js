import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePlate } from '../src/plates.js';
import { readDetections, readText, SceneEngine } from '../src/scene.js';

const SIZE = { width: 1280, height: 720 };
const group = (...predictions) => ({ image: SIZE, predictions });
const bike = (id, x = 400, extra = {}) => ({ class: 'motorcycle', confidence: 0.9, x, y: 400, width: 100, height: 120, tracker_id: id, ...extra });
const head = (name, x = 400, extra = {}) => ({ class: name, confidence: 0.8, x, y: 310, width: 30, height: 34, ...extra });
const plate = (text, { x = 400, y = 430, width = 90, sure = 0.95 } = {}) => ({
  box: { class: 'license_plate', confidence: 0.9, x, y, width, height: 30 }, text, scores: Array(10).fill(sure)
});
const frame = ({ vehicles = [], heads = [], close = [], plates = [] }) => ({
  predictions: group(...vehicles), helmets: group(...heads), helmets_close: close.length ? group(...close) : null,
  plate_boxes: plates.length ? group(...plates.map((item) => item.box)) : null, plates: plates.map((item) => item.text),
  plate_scores: plates.map((item) => item.scores), plate_sharpness: plates.map(() => 50),
  plate_pictures: plates.map((item) => ({ type: 'base64', value: `pic-${item.text}` }))
});
function play(engine, frames) {
  const alerts = [];
  let view;
  frames.forEach((payload, index) => { view = engine.read(payload, { now: 1_000_000 + index * 100 }); alerts.push(...view.alerts); });
  return { alerts, view };
}
const times = (count, payload) => Array(count).fill(payload);

test('only the shape of an Indian plate is accepted', () => {
  assert.equal(parsePlate('as-05 k 1234').shown, 'AS 05 K 1234');
  assert.equal(parsePlate('AS05K1234').registered, 'Assam');
  assert.equal(parsePlate('22BH1234AA').shown, '22 BH 1234 AA');
  for (const bad of ['', null, 'XX05K1234', 'AS05K123', 'HELLO', 'ASO5K1234']) assert.equal(parsePlate(bad), null);
});

test('a plate is read only when enough sure frames agree', () => {
  const look = (...texts) => play(new SceneEngine(), texts.map((item) => frame({ vehicles: [bike(7)], plates: [item] }))).view.vehicles[0];
  const good = plate('AS05K1234');
  assert.equal(look(...times(4, good)).status, 'unclear');
  const read = look(...times(6, good));
  assert.deepEqual([read.status, read.plate, read.frames, read.picture], ['read', 'AS05K1234', 6, 'pic-AS05K1234']);
  const split = look(...times(6, good), ...times(4, plate('AS05K1284')));
  assert.deepEqual([split.status, split.plate, split.reason], ['unclear', null, 'Frames disagree']);
  assert.equal(look(...times(20, plate('AS05K1234', { sure: 0.7 }))).plate, null);
  assert.match(look(...times(20, plate('5K12', { width: 40 }))).reason, /Too small to read, 40 pixels/);
});

test('a plate inside two vehicles, or lists that do not line up, is not given to anyone', () => {
  const car = { class: 'car', confidence: 0.9, x: 420, y: 380, width: 400, height: 300, tracker_id: 9 };
  const shared = frame({ vehicles: [bike(7), car], plates: [plate('AS05K1234')] });
  assert.ok(play(new SceneEngine(), times(10, shared)).view.vehicles.every((item) => item.status === 'none'));
  const odd = { ...frame({ vehicles: [bike(7)], plates: [plate('AS05K1234')] }), plates: ['AS05K1234', 'AS01A1111'] };
  assert.equal(play(new SceneEngine(), times(10, odd)).view.vehicles[0].status, 'none');
});

test('each bare-headed rider is tied to their own motorcycle and plate', () => {
  const payload = frame({
    vehicles: [bike(7), bike(8, 800)], heads: [head('no-helmet'), head('no-helmet', 800)],
    plates: [plate('AS05K1234'), plate('AS03B9876', { x: 800 })]
  });
  const { alerts } = play(new SceneEngine(), times(20, payload));
  assert.deepEqual(alerts.map((item) => [item.type, item.vehicle.id, item.vehicle.plate]), [['no_helmet', 7, 'AS05K1234'], ['no_helmet', 8, 'AS03B9876']]);
});

test('the zoomed-in pass adds heads the full picture missed, without counting one twice', () => {
  const names = (payload) => readDetections(payload).filter((item) => /helmet/.test(item.name)).map((item) => item.name);
  assert.deepEqual(names(frame({ vehicles: [bike(7)], close: [head('no-helmet')] })), ['rider without a helmet']);
  assert.deepEqual(names(frame({ heads: [head('no-helmet')], close: [head('no-helmet', 402)] })), ['rider without a helmet']);
  assert.deepEqual(names(frame({ heads: [head('helmet', 400, { confidence: 0.5 })], close: [head('no-helmet')] })), ['rider with a helmet']);
  assert.deepEqual(names(frame({ close: [head('no-helmet', 400, { width: 10, height: 12 })] })), []);
});

test('a rider mostly seen with a helmet is not reported, and a bare-headed passenger is', () => {
  const on = frame({ vehicles: [bike(7)], heads: [head('helmet')] });
  const off = frame({ vehicles: [bike(7)], heads: [head('no-helmet')] });
  assert.equal(play(new SceneEngine(), Array.from({ length: 40 }, (_, i) => (i % 2 ? on : off))).alerts.length, 0);
  const pair = frame({ vehicles: [bike(7)], heads: [head('helmet', 380), head('no-helmet', 425)] });
  assert.equal(play(new SceneEngine(), times(20, pair)).alerts.length, 1);
});

test('a plate reading is never spoken or written into the evidence', () => {
  const payload = frame({ vehicles: [bike(7)], heads: [head('no-helmet')], plates: [plate('AS05K1234')] });
  assert.deepEqual(readText(payload), []);
  const { alerts, view } = play(new SceneEngine(), times(20, payload));
  assert.doesNotMatch(alerts[0].evidence, /1234/);
  assert.doesNotMatch(JSON.stringify(view.detections), /1234/);
});
