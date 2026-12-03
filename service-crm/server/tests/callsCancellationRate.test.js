import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

// Calls report: Cancellation rate = New Job Cancellations ÷ Booked leads,
// both by call date in the report's range. Pending Cancellations don't count.
test('Calls report cancellation rate and its drill-down', async () => {
  const server = await startTestServer();
  try {
    await server.login();
    const b = (await server.request('GET', '/settings/bundle')).data;
    const trade = b.trades[0];
    const call = (body) => server.request('POST', '/calls', { direction: 'Inbound', tradeId: trade.id, ...body });
    for (const jn of ['1', '2', '3', '4']) {
      const r = await call({ callAt: '2026-11-10T09:00', callType: 'Lead', booked: 'Yes', leadSourceId: b.lists.lead_source[0].id, jobNumber: jn });
      assert.ok(r.status < 300, JSON.stringify(r.data));
    }
    const nj = await call({ callAt: '2026-11-11T09:00', callType: 'Cancellation', cancellationType: 'New Job Cancellation', cancellationReasonId: b.lists.cancellation_reason?.[0]?.id, jobNumber: '1' });
    assert.ok(nj.status < 300, JSON.stringify(nj.data));
    const rep = (await server.request('GET', '/reports/calls?from=2026-11-01&to=2026-11-30')).data;
    assert.equal(rep.kpis.bookedCount, 4);
    assert.equal(rep.kpis.newJobCancellations, 1);
    assert.equal(rep.kpis.cancellationRate, 25);
    const dd = (await server.request('GET', '/reports/calls/drilldown?from=2026-11-01&to=2026-11-30&metric=cancellationRate')).data;
    assert.equal(dd.count, 1);
    assert.deepEqual(dd.outcomes, [{ label: 'New Job Cancellations', count: 1 }, { label: 'Booked leads', count: 4 }]);
    // No bookings in range: 0%, never a division error.
    assert.equal((await server.request('GET', '/reports/calls?from=2026-01-01&to=2026-01-31')).data.kpis.cancellationRate, 0);
  } finally {
    server.close();
  }
});
