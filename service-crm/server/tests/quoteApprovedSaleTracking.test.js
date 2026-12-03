import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { all } from '../src/db/index.js';

// Quote approved calls: the Contact history label and the Data Health check
// only read records. A call is "sale logged" once an active Quote Approved
// Later sale carries its Job Number (original or New JN).

test('Quote approved call shows No sale logged until its Quote Approved Later sale is logged, and Data Health lists it until then', async () => {
  const server = await startTestServer();
  try {
    await server.login();
    const before = all('SELECT COUNT(*) AS n FROM sales')[0].n;
    const call = await server.request('POST', '/calls', {
      direction: 'Inbound',
      callAt: '2026-11-17T10:41',
      callType: 'Quote approved',
      jobNumber: ' 2785 ',
      suburb: 'Kilkenny (5009)',
    });
    assert.ok(call.status < 300, JSON.stringify(call.data));

    const list1 = (await server.request('GET', '/calls')).data;
    const row1 = list1.find((c) => c.callType === 'Quote approved');
    assert.deepEqual(row1.quoteSale, { logged: false });

    const health1 = (await server.request('GET', '/data-health')).data.checks.find((c) => c.id === 'quoteApprovedNoSale');
    assert.equal(health1.count, 1);
    assert.equal(health1.rows[0].jobNumber.trim(), '2785');

    // Reading never changes anything.
    assert.equal(all('SELECT COUNT(*) AS n FROM sales')[0].n, before);

    // A Quote Approved Later sale with that Job Number as its New JN clears both.
    const trade = all('SELECT id FROM trades ORDER BY id LIMIT 1')[0];
    const jobType = all('SELECT id FROM job_types WHERE trade_id = ? ORDER BY id LIMIT 1', [trade.id])[0];
    const tech = all('SELECT id FROM technicians ORDER BY id LIMIT 1')[0];
    const { run } = await import('../src/db/index.js');
    run(
      `INSERT INTO sales (job_number, new_job_number, source, is_upsell, date_logged, credited_technician_id, trade_id, job_type_id,
        invoice_number, invoice_date, sale_value_ex_gst, comments, suburb)
       VALUES ('2700', '2785', 'quote_approved_later', 0, '2026-12-02', ?, ?, ?, 'INV-1', '2026-12-02', 500, '', 'Kilkenny (5009)')`,
      [tech.id, trade.id, jobType.id]
    );
    const row2 = (await server.request('GET', '/calls')).data.find((c) => c.callType === 'Quote approved');
    assert.equal(row2.quoteSale.logged, true);
    assert.equal(row2.quoteSale.invoiceNumber, 'INV-1');
    const health2 = (await server.request('GET', '/data-health')).data.checks.find((c) => c.id === 'quoteApprovedNoSale');
    assert.equal(health2.count, 0);

    // An Upsell or an archived sale doesn't count.
    run("UPDATE sales SET archived = 1 WHERE invoice_number = 'INV-1'");
    const health3 = (await server.request('GET', '/data-health')).data.checks.find((c) => c.id === 'quoteApprovedNoSale');
    assert.equal(health3.count, 1);
  } finally {
    await server.close();
  }
});
