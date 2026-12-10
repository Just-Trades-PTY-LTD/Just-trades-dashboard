import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

// Marketing insights (value / cost by source, month by month, by trade and
// job type) and the monthly spend entry. Admin only; spend writes only the
// marketing_spend tables.
async function setup(server) {
  await server.login();
  const b = (await server.request('GET', '/settings/bundle')).data;
  const trade = b.trades[0];
  const [srcA, srcB] = b.lists.lead_source;
  const tech = (await server.request('POST', '/settings/technicians', { name: 'Tylor' })).data;
  const lead = (callAt, jobNumber, leadSourceId, booked = 'Yes') =>
    server.request('POST', '/calls', { direction: 'Inbound', callAt, callType: 'Lead', booked, tradeId: trade.id, jobTypeId: trade.jobTypes[0].id, leadSourceId, jobNumber, ...(booked === 'No' ? { notBookedReasonId: b.lists.not_booked_reason[0].id } : {}) });
  const sale = (visitDate, jobNumber, value) =>
    server.request('POST', '/tech/new-job', {
      kind: 'new_job_sale_made', visitDate, technicianId: tech.id, jobNumber, tradeId: trade.id, jobTypeId: trade.jobTypes[0].id,
      lead: 'Qualified', invoiceNumber: `I${jobNumber}`, invoiceDate: visitDate, saleValueExGst: value,
    });
  assert.equal((await lead('2026-11-03T09:00', '6001', srcA.id)).status, 201);
  await lead('2026-11-04T09:00', '6002', srcA.id);
  await lead('2026-11-05T09:00', '6003', srcB.id);
  await lead('2026-12-02T09:00', '6004', srcA.id);
  assert.equal((await sale('2026-11-10', '6001', 1000)).status, 201);
  await sale('2026-11-11', '6003', 400);
  await sale('2026-12-03', '6004', 600);
  return { b, trade, srcA, srcB };
}

test('Marketing insights: value per lead by source, month by month and by trade', async () => {
  const server = await startTestServer();
  try {
    const { trade, srcA, srcB } = await setup(server);
    const q = 'from=2026-11-01&to=2026-11-30';
    const r = (await server.request('GET', `/reports/marketing?${q}`)).data;
    const a = r.bySource.rows.find((x) => x.category === srcA.name);
    const bRow = r.bySource.rows.find((x) => x.category === srcB.name);
    assert.equal(a.leads, 2);
    assert.equal(a.sales, 1);
    assert.equal(a.saleValue, 1000);
    assert.equal(a.valuePerLead, 500);
    assert.equal(bRow.valuePerLead, 400);
    assert.equal(a.spend, null, 'no spend entered yet');
    assert.equal(r.bySource.totals.leads, 3);
    assert.equal(r.bySource.totals.saleValue, 1400);

    // Matches the Calls and Jobs & Sales reports for the same filters.
    const calls = (await server.request('GET', `/reports/calls?${q}`)).data.kpis;
    const techRep = (await server.request('GET', `/reports/tech?${q}`)).data.company;
    assert.equal(r.bySource.totals.leads, calls.leadsCount);
    assert.equal(r.bySource.totals.sales, techRep.sales);
    assert.equal(r.bySource.totals.saleValue, techRep.totalSaleExGst);

    const all = (await server.request('GET', '/reports/marketing?from=2026-11-01&to=2026-12-31')).data;
    assert.deepEqual(all.monthly.rows.map((m) => [m.month, m.totalLeads, m.totalValue]), [
      ['2026-11', 3, 1400],
      ['2026-12', 1, 600],
    ]);
    assert.equal(all.monthly.rows[0].value[srcA.name], 1000);
    const tradeRow = all.byTrade.rows.find((x) => x.category === srcA.name);
    assert.equal(tradeRow.cells[trade.id].leads, 3);
    assert.equal(tradeRow.cells[trade.id].saleValue, 1600);
    assert.ok(all.byJobType.some((x) => x.category === srcA.name && x.jobTypeId === trade.jobTypes[0].id && x.saleValue === 1600));
  } finally {
    server.close();
  }
});

test('Marketing spend: saved per month, gives cost per lead / sale and return, part months by days', async () => {
  const server = await startTestServer();
  try {
    const { srcA, srcB } = await setup(server);
    const before = (await server.request('GET', '/reports/marketing/spend/2026-11')).data;
    assert.ok(before.rows.some((x) => x.leadSourceId === srcA.id && x.amount === null));

    const saved = await server.request('PUT', '/reports/marketing/spend/2026-11', { amounts: { [srcA.id]: '$300', [srcB.id]: '100' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.changed, 2);
    assert.equal(saved.data.total, 400);
    assert.equal(saved.data.history.length, 2);

    const r = (await server.request('GET', '/reports/marketing?from=2026-11-01&to=2026-11-30')).data;
    const a = r.bySource.rows.find((x) => x.category === srcA.name);
    assert.equal(a.spend, 300);
    assert.equal(a.costPerLead, 150);
    assert.equal(a.costPerSale, 300);
    assert.ok(Math.abs(a.returnPerDollar - 1000 / 300) < 1e-9);
    assert.equal(r.spend.total, 400);
    assert.equal(r.monthly.rows[0].paidValue, 1400);
    assert.ok(Math.abs(r.bySource.totals.returnPerDollar - 1400 / 400) < 1e-9);

    // Free sources are left out of the Total row's cost figures.
    assert.equal((await server.request('PUT', '/reports/marketing/spend/2026-11', { amounts: { [srcB.id]: '' } })).data.total, 300);
    const paidOnly = (await server.request('GET', '/reports/marketing?from=2026-11-01&to=2026-11-30')).data.bySource.totals;
    assert.ok(Math.abs(paidOnly.returnPerDollar - 1000 / 300) < 1e-9);
    assert.equal(paidOnly.costPerLead, 150);
    await server.request('PUT', '/reports/marketing/spend/2026-11', { amounts: { [srcB.id]: '100' } });

    // Half of a 30-day month counts half the spend.
    const half = (await server.request('GET', '/reports/marketing?from=2026-11-01&to=2026-11-15')).data;
    assert.equal(half.spend.total, 200);

    // A Lead Source filter shows only that source's spend.
    const onlyB = (await server.request('GET', `/reports/marketing?from=2026-11-01&to=2026-11-30&leadSourceId=${srcB.id}`)).data;
    assert.equal(onlyB.spend.total, 100);

    // Spend isn't per trade, so a Trade filter hides the cost figures.
    const byTrade = (await server.request('GET', `/reports/marketing?from=2026-11-01&to=2026-11-30&tradeId=${(await server.request('GET', '/settings/bundle')).data.trades[0].id}`)).data;
    assert.equal(byTrade.spend.applies, false);
    assert.equal(byTrade.bySource.rows.find((x) => x.category === srcA.name).spend, null);

    // Blank removes; a bad amount is refused and nothing is changed.
    assert.equal((await server.request('PUT', '/reports/marketing/spend/2026-11', { amounts: { [srcB.id]: '' } })).data.total, 300);
    assert.equal((await server.request('PUT', '/reports/marketing/spend/2026-11', { amounts: { [srcA.id]: '-5' } })).status, 400);
    assert.equal((await server.request('PUT', '/reports/marketing/spend/2026-13', { amounts: { [srcA.id]: '5' } })).status, 400);
    assert.equal((await server.request('GET', '/reports/marketing/spend/2026-11')).data.total, 300);

    // A Lead Source with spend can't be deleted (hide it instead).
    const del = await server.request('DELETE', `/settings/list-items/${srcA.id}`);
    assert.equal(del.status, 409);

    // Included in backups.
    const backup = (await server.request('GET', '/export/backup.json')).data;
    assert.equal(backup.tables.marketing_spend.length, 1);
    assert.ok(backup.tables.marketing_spend_log.length >= 3);

    // Admin only.
    await server.request('POST', '/users', { name: 'Staff', email: 'staff-ms@test.local', password: 'password123', role: 'staff' });
    await server.login('staff-ms@test.local', 'password123');
    assert.equal((await server.request('GET', '/reports/marketing')).status, 403);
    assert.equal((await server.request('GET', '/reports/marketing/spend/2026-11')).status, 403);
    assert.equal((await server.request('PUT', '/reports/marketing/spend/2026-11', { amounts: { [srcA.id]: '1' } })).status, 403);
  } finally {
    server.close();
  }
});
