import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanDraft, createAgent } from '../server/agent.js';
import { cleanSession, nearestSample } from '../server/sessions.js';

test('session records keep samples and find the nearest camera moment', () => {
  const session = cleanSession({
    id: 'session-2026-12-31T00-00-00-000Z',
    place: 'Dhansiri ghat',
    startedAt: '2026-12-31T00:00:00.000Z',
    lang: 'as',
    samples: [
      { at: 1000, density: 10, risk: 4, helmetOn: 1, helmetOff: 0 },
      { at: 5000, density: 40, risk: 20, helmetOn: 0, helmetOff: 1 }
    ]
  }, 'admin');
  assert.equal(session.user, 'admin');
  assert.equal(session.samples.length, 2);
  assert.equal(nearestSample(session, 4200).helmetOff, 1);
});

test('the master agent proposes incident changes and never applies them itself', async () => {
  const calls = [];
  const fetcher = async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body.messages.at(-1).role);
    if (body.messages.at(-1).role !== 'tool') {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              tool_calls: [{
                id: 'call-1',
                type: 'function',
                function: { name: 'propose_incident_action', arguments: '{"incidentId":"abc","action":"acknowledged"}' }
              }]
            }
          }]
        })
      };
    }
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Approve acknowledgement of abc.' } }] }) };
  };
  const agent = createAgent({ openrouterKey: 'k', openrouterModel: 'google/gemma-4-26b-a4b-it', openrouterOrigin: 'http://localhost:3000' }, fetcher);
  const seen = [];
  const result = await agent.chat([{ role: 'user', content: 'Acknowledge the latest incident' }], async (name, args) => {
    seen.push({ name, args });
    return { pending: true, id: 'p1' };
  });
  assert.equal(seen[0].name, 'propose_incident_action');
  assert.match(result.reply, /Approve/);
  assert.deepEqual(calls, ['user', 'tool']);
});

test('a helmet report drafts the incident form instead of refusing', () => {
  const draft = cleanDraft({ type: 'helmet', site: 'Dhansiri ghat', details: 'Rider without a helmet' }, [
    { id: 'dhansiri', name: 'Dhansiri ghat', area: 'Golaghat MB Ward 1' }
  ]);
  assert.equal(draft.type, 'no_helmet');
  assert.equal(draft.siteId, 'dhansiri');
  assert.equal(draft.severity, 'medium');
});
