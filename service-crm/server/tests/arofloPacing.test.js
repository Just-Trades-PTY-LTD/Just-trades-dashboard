import { test } from 'node:test';
import assert from 'node:assert/strict';

// AroFlo "too many requests" (429): the CRM waits and tries again instead of
// failing, and still only ever sends GET requests.
process.env.AROFLO_PAT = 'test-token';
process.env.AROFLO_BASE_URL = 'http://mock.test/v2';
const { listBusinessUnits } = await import('../src/aroflo/client.js');

test('a 429 is waited out (Retry-After) and retried; GET only', async () => {
  const original = global.fetch;
  const methods = [];
  let calls = 0;
  global.fetch = async (url, init) => {
    methods.push(init?.method || 'GET');
    calls += 1;
    if (calls === 1) return { ok: false, status: 429, headers: { get: (h) => (h.toLowerCase() === 'retry-after' ? '1' : 'application/json') }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ items: [{ id: 'BU-1' }] }) };
  };
  try {
    const started = Date.now();
    const units = await listBusinessUnits();
    assert.equal(calls, 2, 'retried once');
    assert.ok(Date.now() - started >= 900, 'waited about the Retry-After second');
    assert.equal(units[0].id, 'BU-1');
    assert.ok(methods.every((m) => m === 'GET'));
  } finally {
    global.fetch = original;
  }
});
