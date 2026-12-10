import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

// Google, Online Enquiry and Webchat show as one combined row in the
// Marketing report's value by source table, sharing their spend, with each
// source still available underneath. Drill-downs on the combined row cover
// all three.
const GROUP = 'Google, Online Enquiry & Webchat';

test('Google, Online Enquiry and Webchat combine into one row with shared spend', async () => {
  const server = await startTestServer();
  try {
    await server.login();
    const b = (await server.request('GET', '/settings/bundle')).data;
    const trade = b.trades[0];
    const src = async (name) => {
      const r = await server.request('POST', '/settings/lists/lead_source', { name });
      assert.equal(r.status, 201);
      return r.data;
    };
    const google = await src('Google');
    const enquiry = await src('Online Enquiry');
    const webchat = await src('Webchat');
    const other = b.lists.lead_source.find((x) => !['Google', 'Online Enquiry', 'Webchat'].includes(x.name));
    const tech = (await server.request('POST', '/settings/technicians', { name: 'Tylor' })).data;
    let jn = 7000;
    const leadAndSale = async (leadSourceId, value) => {
      jn += 1;
      await server.request('POST', '/calls', { direction: 'Inbound', callAt: '2026-11-03T09:00', callType: 'Lead', booked: 'Yes', tradeId: trade.id, jobTypeId: trade.jobTypes[0].id, leadSourceId, jobNumber: String(jn) });
      if (value) {
        const r = await server.request('POST', '/tech/new-job', {
          kind: 'new_job_sale_made', visitDate: '2026-11-10', technicianId: tech.id, jobNumber: String(jn), tradeId: trade.id,
          jobTypeId: trade.jobTypes[0].id, lead: 'Qualified', invoiceNumber: `I${jn}`, invoiceDate: '2026-11-10', saleValueExGst: value,
        });
        assert.equal(r.status, 201);
      }
    };
    await leadAndSale(google.id, 1000);
    await leadAndSale(google.id, 0);
    await leadAndSale(enquiry.id, 500);
    await leadAndSale(webchat.id, 0);
    await leadAndSale(other.id, 300);
    await server.request('PUT', '/reports/marketing/spend/2026-11', { amounts: { [google.id]: '600' } });

    const q = 'from=2026-11-01&to=2026-11-30';
    const r = (await server.request('GET', `/reports/marketing?${q}`)).data;
    const row = r.bySource.grouped.find((x) => x.category === GROUP);
    assert.ok(row, 'combined row present');
    assert.deepEqual(row.parts.map((x) => x.category).sort(), ['Google', 'Online Enquiry', 'Webchat']);
    assert.equal(row.leads, 4);
    assert.equal(row.sales, 2);
    assert.equal(row.saleValue, 1500);
    assert.equal(row.valuePerLead, 375);
    assert.equal(row.spend, 600);
    assert.equal(row.costPerLead, 150);
    assert.equal(row.costPerSale, 300);
    assert.equal(row.returnPerDollar, 2.5);
    assert.ok(!r.bySource.grouped.some((x) => ['Google', 'Online Enquiry', 'Webchat'].includes(x.category)), 'parts are not repeated as their own rows');
    assert.ok(r.bySource.grouped.some((x) => x.category === other.name), 'other sources stay separate');
    assert.ok(r.bySource.rows.some((x) => x.category === 'Google'), 'ungrouped rows still there');

    // Drill-downs on the combined row cover all three sources.
    const leads = (await server.request('GET', `/reports/calls/drilldown?${q}&metric=leadsByCategory&field=leads&category=${encodeURIComponent(GROUP)}`)).data;
    assert.equal(leads.rows.length, 4);
    const sales = (await server.request('GET', `/reports/tech/drilldown?${q}&metric=salesByMarketingCategory&field=sales&category=${encodeURIComponent(GROUP)}`)).data;
    assert.equal(sales.rows.length, 2);
  } finally {
    server.close();
  }
});
