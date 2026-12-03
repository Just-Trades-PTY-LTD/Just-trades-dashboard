import { all } from '../db/index.js';

// "Quote approved" calls and their Quote Approved Later sale — read-only.
// A call counts as having its sale logged when an active (not archived)
// Existing Job — Quote Approved Later sale (not an Upsell) carries the call's
// Job Number, as either its original Job Number or its New Job Number
// (spaces and capitals ignored). Nothing here changes or links any record;
// older quotes approved now are simply logged as a sale as usual.

const norm = (v) => String(v ?? '').trim().toLowerCase();

/** Map of normalised Job Number -> the first matching sale { id, invoiceNumber }. */
export function quoteApprovedSaleIndex() {
  const index = new Map();
  all(
    `SELECT id, job_number, new_job_number, invoice_number FROM sales
     WHERE archived = 0 AND source = 'quote_approved_later' AND is_upsell = 0
     ORDER BY id`
  ).forEach((s) => {
    for (const jn of [s.job_number, s.new_job_number]) {
      const k = norm(jn);
      if (k && !index.has(k)) index.set(k, { id: s.id, invoiceNumber: s.invoice_number || '' });
    }
  });
  return index;
}

/** The sale logged for one call's Job Number, or null. */
export function saleForQuoteApprovedCall(index, jobNumber) {
  const k = norm(jobNumber);
  return k ? index.get(k) || null : null;
}

/** Active Quote approved calls with no sale logged yet (oldest first). */
export function quoteApprovedCallsWithoutSale() {
  const index = quoteApprovedSaleIndex();
  return all(
    `SELECT c.id, c.call_at, c.job_number, c.suburb, u.name AS handled_by
     FROM calls c
     LEFT JOIN users u ON u.id = c.handled_by_user_id
     WHERE c.archived = 0 AND c.call_type = 'Quote approved'
     ORDER BY c.call_at`
  ).filter((c) => !saleForQuoteApprovedCall(index, c.job_number));
}
