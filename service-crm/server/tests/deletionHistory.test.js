import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { all } from '../src/db/index.js';

// A permanent delete leaves a history line: who, when, and what it was.
test('deleting a call or a Jobs & Sales entry is recorded in Activity history; a refused delete records nothing', async () => {
  const server = await startTestServer();
  try {
    const me = await server.login();
    const b = (await server.request('GET', '/settings/bundle')).data;
    const plumbing = b.trades.find((t) => t.name === 'Plumbing');
    const tech = (await server.request('POST', '/settings/technicians', { name: 'Tylor' })).data;

    const call = (await server.request('POST', '/calls', {
      direction: 'Inbound', callAt: '2026-11-19T09:58', callType: 'Lead', booked: 'Yes', tradeId: plumbing.id,
      leadSourceId: b.lists.lead_source[0].id, jobNumber: '2847', suburb: 'Happy Valley (5159)',
    })).data;
    assert.equal((await server.request('DELETE', `/calls/${call.id}`)).status, 200);

    const job = (await server.request('POST', '/tech/new-job', {
      kind: 'new_job_no_sale', visitDate: '2026-11-20', technicianId: tech.id, jobNumber: '3001', tradeId: plumbing.id,
      jobTypeId: plumbing.jobTypes[0].id, lead: 'Not Qualified', inspectionSheet: 'N/A', optionSheet: 'N/A',
    })).data;
    const jobId = job.id ?? job.entry?.id;
    assert.equal((await server.request('DELETE', `/tech/entries/new_job_no_sale/${jobId}`)).status, 200);

    const act = (await server.request('GET', '/audit/activity')).data;
    const deleted = act.rows.filter((r) => r.action === 'deleted');
    assert.equal(deleted.length, 2, JSON.stringify(act.rows.map((r) => [r.action, r.entityType])));
    const callRow = deleted.find((r) => r.entityType === 'call');
    assert.equal(callRow.by, me.name);
    assert.match(callRow.record, /JN 2847.*deleted/);
    assert.equal(callRow.readable[0], 'Deleted permanently');
    assert.ok(callRow.readable.some((t) => /2847/.test(t)), callRow.readable.join(' | '));
    assert.ok(deleted.find((r) => r.entityType === 'job' && /JN 3001/.test(r.record)));

    // A Sale Made job with its sale can't be deleted — and nothing is recorded.
    const sm = (await server.request('POST', '/tech/new-job', {
      kind: 'new_job_sale_made', visitDate: '2026-11-20', technicianId: tech.id, jobNumber: '3002', tradeId: plumbing.id,
      jobTypeId: plumbing.jobTypes[0].id, lead: 'Qualified', invoiceNumber: 'I3002', invoiceDate: '2026-11-20', saleValueExGst: 100,
    })).data;
    const smId = sm.id ?? sm.entry?.id;
    const before = all('SELECT COUNT(*) AS n FROM audit_log')[0].n;
    assert.equal((await server.request('DELETE', `/tech/entries/new_job_sale_made/${smId}`)).status, 409);
    assert.equal(all('SELECT COUNT(*) AS n FROM audit_log')[0].n, before, 'refused delete leaves no history line');
    assert.equal(all('SELECT COUNT(*) AS n FROM jobs WHERE id = ?', [smId])[0].n, 1, 'and the job is still there');
  } finally {
    server.close();
  }
});
