import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startTestServer } from './helpers.js';

// Marketing report Excel export: Admin only, and its figures are the Calls
// and Jobs & Sales reports' own figures for the same filters.
test('Marketing Excel export is Admin only and matches the Calls and Jobs & Sales reports', async () => {
  const server = await startTestServer();
  try {
    await server.login();
    const b = (await server.request('GET', '/settings/bundle')).data;
    const trade = b.trades[0];
    const tech = (await server.request('POST', '/settings/technicians', { name: 'Tylor' })).data;
    await server.request('POST', '/calls', { direction: 'Outbound', callAt: '2026-12-01T10:00', callType: 'Not lead', tradeId: trade.id });
    await server.request('POST', '/calls', { direction: 'Inbound', callAt: '2026-12-01T09:00', callType: 'Lead', booked: 'Yes', tradeId: trade.id, leadSourceId: b.lists.lead_source[0].id, jobNumber: '5001' });
    await server.request('POST', '/tech/new-job', {
      kind: 'new_job_sale_made', visitDate: '2026-12-02', technicianId: tech.id, jobNumber: '5001', tradeId: trade.id,
      jobTypeId: trade.jobTypes[0].id, lead: 'Qualified', invoiceNumber: 'I5001', invoiceDate: '2026-12-02', saleValueExGst: 750,
    });
    const q = 'from=2026-12-01&to=2026-12-07';
    const res = await server.rawGet(`/reports/marketing.xlsx?${q}`);
    assert.equal(res.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Summary', 'Leads by Category', 'Sales by Category', 'Conversion by Category', 'Value by Source', 'Month by Month', 'By Trade and Job Type']);
    const calls = (await server.request('GET', `/reports/calls?${q}`)).data.kpis;
    const techRep = (await server.request('GET', `/reports/tech?${q}`)).data.company;
    const values = {};
    wb.getWorksheet('Summary').eachRow((row) => {
      values[String(row.getCell(1).value)] = row.getCell(2).value;
    });
    assert.equal(values.Leads, calls.leadsCount);
    assert.equal(values['Total contacts'], calls.total);
    assert.equal(values['Contacts that weren’t leads'], calls.total - calls.leadsCount);
    const nonLeads = (await server.request('GET', `/reports/calls/drilldown?${q}&metric=nonLeads`)).data;
    assert.ok(nonLeads.rows.every((r) => r.call_type !== 'Lead'));
    assert.equal(nonLeads.rows.length, calls.total - calls.leadsCount);
    assert.equal(values['Sales (invoices)'], techRep.sales);
    assert.equal(values['Total sale value (ex GST)'], techRep.totalSaleExGst);

    await server.request('POST', '/users', { name: 'Staff', email: 'staff-mk@test.local', password: 'password123', role: 'staff' });
    await server.login('staff-mk@test.local', 'password123');
    assert.equal((await server.rawGet(`/reports/marketing.xlsx?${q}`)).status, 403, 'Admin only');
  } finally {
    server.close();
  }
});
