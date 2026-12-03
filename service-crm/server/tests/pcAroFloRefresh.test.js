import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshSelectedInvoice, selectInvoice, detailsToState } from '../../client/src/lib/pendingCancellationForm.js';

// Part cancellations: refreshing from AroFlo (on save, or the Refresh button)
// only updates AroFlo's own figures for the invoice already selected. The
// lost value, basis and technician are never changed, and nothing is saved.

const list = (value, capturedAt = '2026-12-03T02:00:00.000Z') => ({
  capturedAt,
  invoices: [
    { key: '2131', invoiceNumber: '2131', invoiceDate: '2026-10-09', crm: { valueExGst: 5393 }, aroflo: { id: 'A1', valueExGst: value, status: 'Approved' }, otherCancellations: [] },
  ],
});

test('a changed AroFlo amount is reported and only AroFlo figures change', () => {
  let pc = detailsToState({ lostValueBasis: 'part_of_work', lostValueExGst: 1000, creditedTechnicianId: 4 });
  pc = selectInvoice(pc, list(5393).invoices[0], '2026-11-01T00:00:00.000Z');
  const r = refreshSelectedInvoice(pc, list(4393));
  assert.equal(r.found, true);
  assert.equal(r.changed, true);
  assert.equal(r.from, 5393);
  assert.equal(r.to, 4393);
  assert.equal(r.state.arofloInvoiceValueExGst, 4393);
  assert.equal(r.state.arofloCapturedAt, '2026-12-03T02:00:00.000Z');
  assert.equal(r.state.lostValueExGst, '1000');
  assert.equal(r.state.lostValueBasis, 'part_of_work');
  assert.equal(r.state.creditedTechnicianId, '4');
  assert.equal(r.state.invoiceNumber, '2131');
});

test('the same AroFlo amount is not a change; no selected invoice or an invoice gone from AroFlo leaves the form alone', () => {
  const pc = selectInvoice(detailsToState({}), list(5393).invoices[0], 'x');
  assert.equal(refreshSelectedInvoice(pc, list(5393)).changed, false);
  const none = detailsToState({});
  assert.deepEqual(refreshSelectedInvoice(none, list(1)), { state: none, changed: false, found: false });
  const gone = refreshSelectedInvoice(pc, { capturedAt: 'y', invoices: [] });
  assert.equal(gone.found, false);
  assert.equal(gone.state, pc);
});
