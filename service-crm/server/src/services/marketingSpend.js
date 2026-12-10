import { all, get, run, transaction } from '../db/index.js';
import { utcToAdelaideDisplay } from '../lib/adelaideTime.js';

// Marketing spend: one amount (ex GST) per Lead Source per month, entered by
// an Admin on Reports → Marketing. Only marketing_spend / marketing_spend_log
// are ever written here; no CRM record is read for writing or changed.

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_AMOUNT = 10_000_000;

export class SpendError extends Error {}

function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The month's spend for every Lead Source (hidden ones only when they have spend). */
export function spendForMonth(month) {
  if (!MONTH_RE.test(month || '')) throw new SpendError('Choose a month.');
  const rows = all(
    `SELECT li.id AS leadSourceId, li.name AS leadSource, li.hidden_at AS hiddenAt,
            ms.amount_ex_gst AS amount, ms.updated_by_name AS updatedBy, ms.updated_at AS updatedAt
     FROM list_items li
     LEFT JOIN marketing_spend ms ON ms.lead_source_id = li.id AND ms.month = ?
     WHERE li.category = 'lead_source' AND (li.hidden_at IS NULL OR ms.id IS NOT NULL)
     ORDER BY li.sort_order, li.name`,
    [month]
  );
  const recent = all(
    `SELECT month, lead_source_name AS leadSource, old_amount AS oldAmount, new_amount AS newAmount,
            changed_by_name AS changedBy, changed_at AS changedAt
     FROM marketing_spend_log WHERE month = ? ORDER BY changed_at DESC, id DESC LIMIT 20`,
    [month]
  );
  return {
    month,
    rows: rows.map((r) => ({ ...r, amount: r.amount ?? null, hidden: !!r.hiddenAt, updatedAt: utcToAdelaideDisplay(r.updatedAt) })),
    total: rows.reduce((s, r) => s + (r.amount || 0), 0),
    history: recent.map((h) => ({ ...h, changedAt: utcToAdelaideDisplay(h.changedAt) })),
  };
}

function parseAmount(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) throw new SpendError('Each amount must be a dollar figure from 0 to 10,000,000.');
  return Math.round(n * 100) / 100;
}

/** Saves a month's amounts: { leadSourceId: amount | '' }. A blank amount removes that month's entry. Returns the number changed. */
export function saveSpendForMonth(month, amounts, user) {
  if (!MONTH_RE.test(month || '')) throw new SpendError('Choose a month.');
  if (!amounts || typeof amounts !== 'object') throw new SpendError('Nothing to save.');
  const sources = new Map(all("SELECT id, name FROM list_items WHERE category = 'lead_source'").map((r) => [r.id, r.name]));
  const parsed = Object.entries(amounts).map(([id, v]) => {
    const leadSourceId = Number(id);
    if (!sources.has(leadSourceId)) throw new SpendError('One of those Lead Sources no longer exists. Refresh and try again.');
    return { leadSourceId, amount: parseAmount(v) };
  });
  return transaction(() => {
    let changed = 0;
    for (const { leadSourceId, amount } of parsed) {
      const existing = get('SELECT id, amount_ex_gst FROM marketing_spend WHERE month = ? AND lead_source_id = ?', [month, leadSourceId]);
      const before = existing ? existing.amount_ex_gst : null;
      if (before === amount) continue;
      if (amount === null) {
        run('DELETE FROM marketing_spend WHERE id = ?', [existing.id]);
      } else if (existing) {
        run(
          "UPDATE marketing_spend SET amount_ex_gst = ?, updated_by_user_id = ?, updated_by_name = ?, updated_at = datetime('now') WHERE id = ?",
          [amount, user?.id ?? null, String(user?.name ?? ''), existing.id]
        );
      } else {
        run('INSERT INTO marketing_spend (month, lead_source_id, amount_ex_gst, updated_by_user_id, updated_by_name) VALUES (?, ?, ?, ?, ?)', [
          month,
          leadSourceId,
          amount,
          user?.id ?? null,
          String(user?.name ?? ''),
        ]);
      }
      run(
        'INSERT INTO marketing_spend_log (month, lead_source_id, lead_source_name, old_amount, new_amount, changed_by_user_id, changed_by_name) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [month, leadSourceId, sources.get(leadSourceId), before, amount, user?.id ?? null, String(user?.name ?? '')]
      );
      changed += 1;
    }
    return changed;
  });
}

/**
 * Spend falling in a date range, per Lead Source id: each month's amount is
 * shared evenly over its days, so a range covering part of a month counts
 * that part (e.g. 1–15 of a 30-day month = half). No range = all spend.
 * Returns { byLeadSourceId: Map, months: [{ month, leadSourceId, amount, share }] }.
 */
export function spendInRange(from, to) {
  const rows = all('SELECT month, lead_source_id AS leadSourceId, amount_ex_gst AS amount FROM marketing_spend');
  const byLeadSourceId = new Map();
  const months = [];
  for (const r of rows) {
    const days = daysInMonth(r.month);
    const first = `${r.month}-01`;
    const last = `${r.month}-${String(days).padStart(2, '0')}`;
    const start = from && from > first ? from : first;
    const end = to && to < last ? to : last;
    if (start > end) continue;
    const covered = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
    const share = covered / days;
    const amount = r.amount * share;
    byLeadSourceId.set(r.leadSourceId, (byLeadSourceId.get(r.leadSourceId) || 0) + amount);
    months.push({ month: r.month, leadSourceId: r.leadSourceId, amount, share });
  }
  return { byLeadSourceId, months };
}
