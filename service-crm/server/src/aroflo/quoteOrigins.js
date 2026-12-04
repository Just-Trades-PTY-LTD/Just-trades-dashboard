import { all } from '../db/index.js';
import { findTaskByJobNumber, getTaskDetail, listBusinessUnits, probeClientJobHistory, fetchAddressesForComparison } from './client.js';
import { compareAddresses, ADDRESS_SAME, ADDRESS_UNABLE } from './customerHistory.js';
import { asText } from './values.js';
import { toLocalDateTime } from './activity.js';

// Quote Approved Later — "which earlier job did this quote come from?"
// For the New Job Number: the same AroFlo customer's EARLIER jobs (lower job
// numbers), most recent first, each with whether it's at the same address
// (only the outcome — never the address itself) and what the CRM holds for
// it. A Qualified No Sale (knockback) not yet converted is the usual origin
// and is marked "likely"; anything else is marked so it's obvious it
// probably isn't. Nothing is chosen or filled in here — staff pick one, or
// none. Read-only: GET requests to AroFlo, SELECTs on the CRM.

const MAX_SHOWN = 8;
const norm = (v) => String(v ?? '').trim().toLowerCase();

const itemsOf = (probe) => (probe?.available && Array.isArray(probe.data?.items) ? probe.data.items : []);

/** What the CRM holds for one Job Number, in plain words. */
export function crmStatusForJobNumber(jobNumber) {
  const k = norm(jobNumber);
  const jobs = all('SELECT id, lead, knockback, converted_later, archived FROM jobs WHERE lower(trim(job_number)) = ?', [k]);
  const active = jobs.filter((j) => !j.archived);
  const saleMade = active.length
    ? all("SELECT job_id FROM sales WHERE source = 'sale_made_at_visit' AND archived = 0 AND job_id IN (" + active.map(() => '?').join(',') + ')', active.map((j) => j.id))
    : [];
  const qal = all(
    "SELECT id FROM sales WHERE archived = 0 AND source = 'quote_approved_later' AND is_upsell = 0 AND lower(trim(new_job_number)) = ?",
    [k]
  );
  const j = active[0];
  if (j && saleMade.some((s) => s.job_id === j.id)) return { kind: 'sale_made', likely: false, text: 'In the CRM as New Job — Sale Made (already a sale)' };
  if (j && j.lead === 'Not Qualified') return { kind: 'not_qualified', likely: false, text: 'In the CRM as Not Qualified (not a knockback)' };
  if (j && j.converted_later) return { kind: 'converted', likely: false, text: 'Knockback already converted by another approved quote' };
  if (j) return { kind: 'knockback', likely: true, text: 'In the CRM as a knockback (Qualified No Sale) — usual origin of an approved quote' };
  if (qal.length) return { kind: 'earlier_quote', likely: false, text: 'An earlier approved quote’s New Job Number — only if this is new work quoted during that job' };
  if (jobs.length) return { kind: 'archived', likely: false, text: 'Only an archived entry in the CRM' };
  return { kind: 'not_in_crm', likely: false, text: 'Not in the CRM' };
}

export async function quoteOriginSuggestions(newJobNumber) {
  const bu = (await listBusinessUnits())[0];
  if (!bu) return { found: false, message: 'AroFlo did not return a business unit for this account.' };
  const task = await findTaskByJobNumber(bu.id, newJobNumber);
  if (!task) return { found: false, message: `No AroFlo job found for "${newJobNumber}".` };
  const detail = await getTaskDetail(task.id);
  const clientId = detail.client?.id || null;
  if (!clientId) return { found: true, jobs: [], message: 'This AroFlo job has no customer attached, so earlier jobs can’t be listed.' };
  const siteId = detail.location?.id || detail.location?.locationId || null;
  const probes = await probeClientJobHistory(bu.id, clientId, siteId);
  const byId = new Map();
  [...itemsOf(probes?.defaultList), ...itemsOf(probes?.archivedList)].forEach((t) => byId.set(t.id, t));
  const current = Number(detail.jobNumber ?? newJobNumber);
  const earlier = [...byId.values()]
    .filter((t) => t.id !== task.id && Number.isFinite(Number(t.jobNumber)) && Number(t.jobNumber) < current)
    .sort((a, b) => Number(b.jobNumber) - Number(a.jobNumber));
  const shown = earlier.slice(0, MAX_SHOWN);
  const addr = await fetchAddressesForComparison(shown);
  const jobs = shown.map((t) => {
    const a = addr.addresses.get(t.id);
    const address = a ? compareAddresses(detail, a) : ADDRESS_UNABLE;
    const crm = crmStatusForJobNumber(t.jobNumber);
    return {
      jobNumber: asText(t.jobNumber),
      taskType: asText(t.taskType?.name),
      date: toLocalDateTime(asText(t.requestedDateTime) || asText(t.timestampCreated)).date,
      status: asText(t.status),
      sameAddress: address === ADDRESS_SAME ? true : address === ADDRESS_UNABLE ? null : false,
      crm,
      likely: crm.likely && address !== 'different address',
    };
  });
  const truncated = [probes?.defaultList, probes?.archivedList].some((p) => p?.truncated);
  return {
    found: true,
    jobs,
    more: Math.max(0, earlier.length - shown.length),
    note: truncated ? 'This customer has more jobs than were read — the list may be incomplete.' : '',
  };
}
