import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startTestServer } from './helpers.js';

// Calls report: "Contacts that weren't leads" = Total Contacts − Leads, with
// a drill-down to exactly those contacts, and the same figures in Excel.
test('Calls report shows contacts that weren’t leads alongside Total Contacts', async () => {
  const server = await startTestServer();
  try {
    await server.login();
    const b = (await server.request('GET', '/settings/bundle')).data;
    const trade = b.trades[0];
    const call = (body) => server.request('POST', '/calls', { direction: 'Inbound', callAt: '2026-12-01T09:00', tradeId: trade.id, ...body });
    assert.equal((await call({ callType: 'Lead', booked: 'Yes', leadSourceId: b.lists.lead_source[0].id, jobNumber: '8001' })).status, 201);
    assert.equal((await call({ callType: 'Not lead' })).status, 201);
    assert.equal((await call({ callType: 'Not lead', direction: 'Outbound' })).status, 201);
    const q = 'from=2026-12-01&to=2026-12-07';
    const kpis = (await server.request('GET', `/reports/calls?${q}`)).data.kpis;
    assert.equal(kpis.total, 3);
    assert.equal(kpis.leadsCount, 1);

    const drill = (await server.request('GET', `/reports/calls/drilldown?${q}&metric=nonLeads`)).data;
    assert.equal(drill.rows.length, 2);
    assert.ok(drill.rows.every((r) => r.call_type !== 'Lead'));

    const res = await server.rawGet(`/reports/calls.xlsx?${q}`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer);
    const summary = {};
    wb.getWorksheet('Summary').eachRow((row) => {
      summary[String(row.getCell(1).value)] = row.getCell(2).value;
    });
    assert.equal(summary['Total Contacts'], 3);
    assert.equal(summary['Contacts that weren’t leads'], undefined, 'no separate card figure on the Summary sheet');
    const byCat = {};
    wb.getWorksheet('Leads by Category').eachRow((row) => {
      byCat[String(row.getCell(1).value)] = row.getCell(2).value;
    });
    assert.equal(byCat['Contacts that weren’t leads'], 2);
    assert.equal(byCat['Total contacts'], 3);
  } finally {
    server.close();
  }
});
