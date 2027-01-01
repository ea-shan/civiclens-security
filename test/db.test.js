import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesOnly, openPostgres } from '../server/db.js';
import { createIncidents } from '../server/incidents.js';

test('a save writes only what changed, and tries again after a failure', async () => {
  const calls = [];
  let broken = false;
  const items = [{ id: 'a', n: 1 }, { id: 'b', n: 1 }];
  const save = changesOnly(items, async (changed, removed) => {
    if (broken) throw new Error('offline');
    calls.push([changed.map((item) => item.id), removed]);
  });
  await save(items);
  assert.deepEqual(calls, []);
  items[0].n = 2;
  broken = true;
  await assert.rejects(save(items));
  broken = false;
  await save(items);
  await save([items[0]]);
  assert.deepEqual(calls, [[['a'], []], [[], ['b']]]);
});

// Needs an empty PostgreSQL database: TEST_DB_HOST=127.0.0.1 TEST_DB_PORT=5432 TEST_DB_NAME=... TEST_DB_USER=... npm test
const env = process.env;
test('two copies on one database keep each other\'s records', { skip: !env.TEST_DB_HOST && 'TEST_DB_HOST is not set' }, async () => {
  const config = { dbHost: env.TEST_DB_HOST, dbPort: Number(env.TEST_DB_PORT || 5432), dbName: env.TEST_DB_NAME, dbUser: env.TEST_DB_USER, dbPassword: env.TEST_DB_PASSWORD || '', dataDir: '/nonexistent' };
  const first = await openPostgres(config);
  assert.equal(first.incidents.value.length, 0, 'use an empty database');
  const incidentsOf = (store) => createIncidents(store.incidents, { sites: () => store.sites.value });
  const [siteA, siteB] = first.sites.value;
  const report = (store, siteId) => incidentsOf(store).report({ type: 'accident', siteId }, 'desk').incident;
  const shared = report(first, siteA.id);
  first.cameras.save({ [siteA.id]: 'rtsp://10.0.0.1/a' });
  await first.incidents.flush();
  await first.cameras.flush();
  const second = await openPostgres(config);

  const add = (store, name, siteId) => {
    const at = Date.now();
    store.sessions.value.unshift({ id: `session-${name}`, user: name, place: 'x', startedAt: new Date(at).toISOString(), endedAt: null, lang: 'en', transcript: [], wrong: [], samples: [] });
    store.inferences.value.push({ at, siteId, by: name, mode: 'traffic', metrics: {}, detections: {}, helmet: {} });
    store.usage.value.push({ at: new Date(at).toISOString(), provider: 'roboflow', action: name, user: name, ok: true, units: 1, detail: '' });
    for (const doc of [store.sessions, store.inferences, store.usage]) doc.save();
  };
  // Both hand out the same reference, because neither has seen the other's incident.
  const mine = report(first, siteA.id);
  const theirs = report(second, siteB.id);
  assert.equal(mine.ref, theirs.ref);
  add(first, 'one', siteA.id);
  add(second, 'two', siteB.id);
  second.cameras.save({ ...second.cameras.value, [siteB.id]: 'rtsp://10.0.0.2/b' });
  Object.assign(second.sites.value.find((item) => item.id === siteB.id), { capacity: 77 });
  second.sites.save();
  const all = (store) => Promise.all(['sites', 'incidents', 'sessions', 'inferences', 'usage', 'cameras'].map((name) => store[name].flush()));
  await Promise.all([all(first), all(second)]);
  // A later save from the copy that is behind must not undo the other's work.
  Object.assign(first.sites.value.find((item) => item.id === siteA.id), { capacity: 55 });
  incidentsOf(first).setStatus(shared.id, 'acknowledged', 'desk');
  first.sites.save();
  await all(first);
  for (const store of [first, second]) for (const name of ['sites', 'incidents', 'sessions', 'inferences', 'usage', 'cameras']) assert.ok(store[name].durable, name);

  const fresh = await openPostgres(config);
  assert.deepEqual(new Set(fresh.incidents.value.map((item) => item.id)), new Set([shared.id, mine.id, theirs.id]));
  assert.equal(new Set(fresh.incidents.value.map((item) => item.ref)).size, 3);
  assert.equal(fresh.incidents.value.find((item) => item.id === shared.id).status, 'acknowledged');
  assert.deepEqual(fresh.sessions.value.map((item) => item.user).sort(), ['one', 'two']);
  assert.deepEqual(fresh.inferences.value.map((item) => item.by).sort(), ['one', 'two']);
  assert.deepEqual(fresh.usage.value.map((item) => item.action).sort(), ['one', 'two']);
  assert.deepEqual(Object.keys(fresh.cameras.value).sort(), [siteA.id, siteB.id].sort());
  assert.deepEqual([siteA.id, siteB.id].map((id) => fresh.sites.value.find((item) => item.id === id).capacity), [55, 77]);

  // What a person removes on purpose still goes.
  fresh.incidents.value.splice(0, 1);
  fresh.incidents.save();
  fresh.cameras.save({});
  await all(fresh);
  const last = await openPostgres(config);
  assert.equal(last.incidents.value.length, 2);
  assert.deepEqual(last.cameras.value, {});
  await Promise.all([first, second, fresh, last].map((store) => store.pool.end()));
});
