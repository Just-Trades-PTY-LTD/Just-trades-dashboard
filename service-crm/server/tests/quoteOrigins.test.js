import test from 'node:test';
import assert from 'node:assert/strict';

// Quote Approved Later: suggested Original Job Numbers from the New Job
// Number's customer's earlier AroFlo jobs. Suggestions only; the usual origin
// (a CRM knockback at the same address) is marked Likely, everything else
// says why it probably isn't. GET only; no addresses/phones/emails returned;
// nothing written.
process.env.AROFLO_PAT = 'test-token-should-never-appear-anywhere';
process.env.AROFLO_BASE_URL = 'http://mock.test/v2';
const { startTestServer } = await import('./helpers.js');
const { all: dbAll } = await import('../src/db/index.js');

const ok = (res) => {
  assert.ok(res.status === 200 || res.status === 201, JSON.stringify(res.data));
  return res.data;
};
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => body });
const HOME = '11 Example Terrace Kilkenny SA 5009 AUSTRALIA';
const OTHER = '40 Other Road Prospect SA 5082';
const EARLIER = [
  { jn: 2753, addr: HOME, type: 'Tapware' }, // CRM knockback, same address -> Likely
  { jn: 2700, addr: HOME, type: 'Hot Water' }, // CRM Sale Made -> not likely
  { jn: 2600, addr: OTHER, type: 'Tapware' }, // not in CRM, different address
];

function fakeAroflo() {
  const original = global.fetch;
  const methods = [];
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.origin !== 'http://mock.test') return original(url, init);
    methods.push(init?.method || 'GET');
    const p = u.searchParams;
    if (u.pathname === '/v2/businessunits') return json(200, { items: [{ id: 'BU-1' }] });
    const current = { id: 'T2785', jobNumber: 2785, status: 'COMPLETED', client: { id: 'C1', name: 'Customer' }, location: null, locationText: HOME, taskType: { name: 'Tapware' } };
    if (u.pathname === '/v2/tasks' && p.get('clientId')) {
      const items = p.get('status') === '4' ? [] : [...EARLIER.map((e) => ({ id: `E${e.jn}`, jobNumber: e.jn, status: 'COMPLETED', taskType: { name: e.type }, requestedDateTime: '2026-11-12T10:00:00', client: { id: 'C1' }, location: null })), current];
      return json(200, { count: items.length, items: p.get('page') === '1' ? items : [] });
    }
    if (u.pathname === '/v2/tasks') return json(200, { items: p.get('page') === '1' ? [{ id: 'T2785', jobNumber: 2785 }] : [] });
    if (u.pathname === '/v2/tasks/T2785') return json(200, current);
    const m = u.pathname.match(/^\/v2\/tasks\/E(\d+)$/);
    if (m) return json(200, { id: `E${m[1]}`, location: null, locationText: EARLIER.find((e) => String(e.jn) === m[1]).addr });
    if (u.pathname === '/v2/locations') return json(200, { items: [] });
    return json(404, null);
  };
  return { methods, restore: () => (global.fetch = original) };
}

test('earlier jobs are suggested, the knockback at the same address is Likely, nothing is filled or written', async () => {
  const server = await startTestServer();
  const fake = fakeAroflo();
  try {
    await server.login();
    const b = ok(await server.request('GET', '/settings/bundle'));
    const trade = b.trades[0];
    const tech = ok(await server.request('POST', '/settings/technicians', { name: 'Shayne' }));
    const base = { visitDate: '2026-11-12', technicianId: tech.id, tradeId: trade.id, jobTypeId: trade.jobTypes[0].id };
    ok(await server.request('POST', '/tech/new-job', { ...base, kind: 'new_job_no_sale', jobNumber: '2753', lead: 'Qualified', knockbackReasonId: b.lists.knockback_reason[0].id, inspectionSheet: 'Yes', optionSheet: 'Yes', comments: 'quote' }));
    ok(await server.request('POST', '/tech/new-job', { ...base, kind: 'new_job_sale_made', jobNumber: '2700', lead: 'Qualified', invoiceNumber: 'I2700', invoiceDate: '2026-11-12', saleValueExGst: 100 }));
    const before = JSON.stringify(['jobs', 'sales', 'audit_log'].map((t) => dbAll(`SELECT * FROM ${t} ORDER BY rowid`)));

    const r = ok(await server.request('GET', '/aroflo/quote-origins?jn=2785'));
    assert.equal(r.found, true);
    assert.deepEqual(r.jobs.map((j) => j.jobNumber), ['2753', '2700', '2600'], 'most recent first');
    const [k, s, o] = r.jobs;
    assert.equal(k.likely, true);
    assert.equal(k.sameAddress, true);
    assert.equal(k.crm.kind, 'knockback');
    assert.equal(s.likely, false);
    assert.equal(s.crm.kind, 'sale_made');
    assert.equal(o.likely, false);
    assert.equal(o.sameAddress, false);
    assert.equal(o.crm.kind, 'not_in_crm');

    const text = JSON.stringify(r);
    for (const secret of ['Example Terrace', 'Other Road', 'test-token']) assert.ok(!text.includes(secret), `never returns ${secret}`);
    assert.ok(fake.methods.every((m) => m === 'GET'), 'AroFlo: GET only');
    assert.equal(JSON.stringify(['jobs', 'sales', 'audit_log'].map((t) => dbAll(`SELECT * FROM ${t} ORDER BY rowid`))), before, 'nothing written');
  } finally {
    fake.restore();
    server.close();
  }
});
