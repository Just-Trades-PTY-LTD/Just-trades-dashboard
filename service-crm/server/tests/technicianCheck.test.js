import test from 'node:test';
import assert from 'node:assert/strict';
import { run as dbRun } from '../src/db/index.js';
import { technicianCheck } from '../src/aroflo/activity.js';

// Full-stack tests of the live AroFlo lookup's read-only activity and
// draft-invoice flag (GET /api/aroflo/lookup) against a stubbed AroFlo.
// AROFLO_PAT must be set before config.js is first loaded, hence the
// dynamic import.
process.env.AROFLO_PAT = 'test-token-should-never-appear-anywhere';
process.env.AROFLO_BASE_URL = 'http://mock.test/v2';

const { startTestServer } = await import('./helpers.js');

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
  };
}

function stubAroFloFetch(handler) {
  const original = global.fetch;
  const requests = [];
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.origin === 'http://mock.test') {
      requests.push({ method: init?.method || 'GET', path: u.pathname });
      return handler(u, init);
    }
    return original(url, init);
  };
  return {
    requests,
    restore: () => {
      global.fetch = original;
    },
  };
}

const TASK = { id: 'T2432', jobNumber: 2432, status: 'PENDING', locationText: '40 Example Parade Blackwood SA 5051 AUSTRALIA', client: null };
const RYAN = { id: 'U2', givenName: 'Ryan S', familyName: 'El Install', position: 'Electrician - Installer', email: 'ryans@example.test', mobile: '0421 000 000' };

function arofloHandler({ laboursStatus = 200, schedulesStatus = 200 } = {}) {
  return async (u) => {
    if (u.pathname === '/v2/businessunits') return jsonResponse(200, { items: [{ id: 'BU-1' }] });
    if (u.pathname === '/v2/tasks') return jsonResponse(200, { items: u.searchParams.get('page') === '1' ? [{ id: TASK.id, jobNumber: 2432 }] : [] });
    if (u.pathname === '/v2/tasks/T2432') return jsonResponse(200, TASK);
    if (u.pathname === '/v2/invoices') {
      return jsonResponse(200, {
        items: [
          { invoiceNumber: 'INV-1', invoicedDateTime: '2026-10-08T00:00:00', totalAmountEx: 450, status: 'Pending Approval' },
          { invoiceNumber: 'INV-2', invoicedDateTime: '2026-10-09T00:00:00', totalAmountEx: 900, status: 'Processed' },
        ],
      });
    }
    if (u.pathname === '/v2/tasks/T2432/labours') {
      if (laboursStatus !== 200) return jsonResponse(laboursStatus, { error: 'Forbidden' });
      return jsonResponse(200, {
        items: [{ date: '2026-10-07', startTime: '2026-10-07T09:05:00', finishTime: '2026-10-07T11:24:00', hours: '2.32', sellRate: 120, user: { ...RYAN, givenName: 'Cody W', familyName: 'El Service' } }],
      });
    }
    if (u.pathname === '/v2/schedules') {
      if (schedulesStatus !== 200) return jsonResponse(schedulesStatus, { error: 'Forbidden' });
      return jsonResponse(200, { items: [{ startTime: '2026-10-27T20:30:00.000Z', endTime: '2026-10-28T05:30:00.000Z', hours: 9, resource: RYAN }] });
    }
    return jsonResponse(404, { error: 'not found' });
  };
}


test('technicianCheck: matches CRM technicians by name, ignores unknown people and Unassigned', () => {
  const techs = [{ id: 1, name: 'Unassigned' }, { id: 2, name: 'Cody' }, { id: 3, name: 'Ryan' }, { id: 4, name: 'Kurt' }];
  const activity = {
    labour: [{ technician: 'Cody W El Service' }, { technician: 'Office Admin' }],
    visits: [{ technician: 'Cody W El Service' }],
  };
  assert.deepEqual(technicianCheck(activity, techs), {
    technicianIds: [2],
    technicianNames: ['Cody'],
    arofloNames: ['Cody W El Service', 'Office Admin'],
  });
  // Nothing to compare: no warning possible.
  assert.equal(technicianCheck({ labour: [{ technician: 'Office Admin' }], visits: [] }, techs), null);
  assert.equal(technicianCheck({ labour: null, visits: null }, techs), null);
  assert.equal(technicianCheck(undefined, techs), null);
  // Two CRM names fit one AroFlo person: not confident, so not used.
  assert.equal(technicianCheck({ labour: [{ technician: 'Ryan Kurt' }], visits: [] }, techs), null);
});

test('lookup with activity=1 returns which CRM technicians AroFlo shows on the job (read-only)', async () => {
  const server = await startTestServer();
  try {
    await server.login();
    const cody = dbRun('INSERT INTO technicians (name, sort_order) VALUES (?, ?)', ['Cody W', 50]).lastInsertRowid;
    const ryan = dbRun('INSERT INTO technicians (name, sort_order) VALUES (?, ?)', ['Ryan S', 51]).lastInsertRowid;
    const stub = stubAroFloFetch(arofloHandler());
    try {
      const res = await server.request('GET', '/aroflo/lookup?jn=2432&activity=1');
      assert.equal(res.status, 200);
      assert.deepEqual(res.data.technicianCheck.technicianIds.map(Number).sort(), [Number(cody), Number(ryan)].sort());
      assert.deepEqual(res.data.technicianCheck.technicianNames.sort(), ['Cody W', 'Ryan S']);
      assert.ok(stub.requests.every((r) => r.method === 'GET'));
      const plain = await server.request('GET', '/aroflo/lookup?jn=2432');
      assert.equal(plain.data.technicianCheck, undefined);
    } finally {
      stub.restore();
    }
  } finally {
    await server.close();
  }
});
