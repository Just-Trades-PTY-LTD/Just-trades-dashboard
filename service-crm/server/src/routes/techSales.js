import { recordItemGuard } from '../services/settingsCatalog.js';
import { Router } from 'express';
import { all, get, run, transaction } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { detailsOf } from '../services/pendingCancellation.js';
import { upsellInvoiceMode, separateInvoiceProblem } from '../services/upsell.js';
import { recordAudit, recordDeletion, getHistory, getHistoryCounts, getLastEditedInfo } from '../lib/audit.js';
import { adelaideDateStamp } from '../lib/adelaideTime.js';
import { mergeId } from '../lib/merge.js';
import { checkNewJobLead, checkNewJobLeadEdit } from '../lib/leadRules.js';
import { findEntry, pendingCancellationHasCall, PENDING_CANCELLATION_CALL_ONLY } from '../lib/archive.js';
import { saleCancellationStatus } from '../services/pendingCancellation.js';
import {
  FollowOnError,
  applyCorrection as applyFollowOnCorrection,
  chainDetails,
  chainSales,
  chainText,
  describeSources,
  followersOf,
  previewCorrection as previewFollowOnCorrection,
  saleSummary,
  validateNewFollowOn,
} from '../services/followOn.js';
import {
  findActiveFollowUpForJob,
  findConvertibleKnockback,
  findDuplicateCallBackJobNumber,
  findDuplicateInvoice,
  findDuplicateNewJobNumber,
  findDuplicateUpsell,
  findJobConvertedBySale,
  findOriginalBookingCall,
  findOriginalJob,
  findSaleForInvoice,
  isTechnicianActive,
  normKey,
} from '../services/lookup.js';
import { buildJobHistoryWorkbook } from '../lib/xlsxHistory.js';

const JOB_TRACKED_FIELDS = [
  'visit_date',
  'technician_id',
  'job_number',
  'trade_id',
  'job_type_id',
  'lead',
  'inspection_sheet',
  'option_sheet',
  'knockback',
  'knockback_reason_id',
  'work_completion',
  'install_technician_id',
  'install_date',
  'comments',
  'suburb',
];
const SALE_TRACKED_FIELDS = [
  'date_logged',
  'job_number',
  'new_job_number',
  'credited_technician_id',
  'trade_id',
  'job_type_id',
  'invoice_number',
  'invoice_date',
  'sale_value_ex_gst',
  'comments',
  'suburb',
];
const CALL_BACK_TRACKED_FIELDS = [
  'job_number',
  'new_job_number',
  'attending_technician_id',
  'credited_technician_id',
  'trade_id',
  'job_type_id',
  'reason_id',
  'comments',
];

function jobRow(id) {
  return get(
    `SELECT j.*, t.name AS technician_name, it.name AS install_technician_name,
      tr.name AS trade_name, jt.name AS job_type_name, kr.name AS knockback_reason_name,
      cu.name AS created_by_name
     FROM jobs j
     LEFT JOIN technicians t ON t.id = j.technician_id
     LEFT JOIN technicians it ON it.id = j.install_technician_id
     LEFT JOIN trades tr ON tr.id = j.trade_id
     LEFT JOIN job_types jt ON jt.id = j.job_type_id
     LEFT JOIN list_items kr ON kr.id = j.knockback_reason_id
     LEFT JOIN users cu ON cu.id = j.created_by_user_id
     WHERE j.id = ?`,
    [id]
  );
}

// "Original job's Lead Source" on a pre-CRM Upsell: blank, or one of the
// Lead Sources in Settings. Returns { id, name } or { error }.
function originalLeadSourceInput(value) {
  if (value === undefined || value === null || value === '') return { id: null, name: '' };
  const item = get("SELECT id, name FROM list_items WHERE category = 'lead_source' AND id = ?", [Number(value)]);
  if (!item) return { error: "That Original job's Lead Source isn't in Settings any more — choose another, or leave it blank." };
  return { id: item.id, name: item.name };
}
function leadSourceName(id) {
  if (!id) return '';
  return get('SELECT name FROM list_items WHERE id = ?', [id])?.name || `#${id}`;
}

function saleRow(id) {
  return get(
    `SELECT s.*, t.name AS credited_technician_name, tr.name AS trade_name, jt.name AS job_type_name,
      cu.name AS created_by_name, ols.name AS original_lead_source_name
     FROM sales s
     LEFT JOIN technicians t ON t.id = s.credited_technician_id
     LEFT JOIN trades tr ON tr.id = s.trade_id
     LEFT JOIN job_types jt ON jt.id = s.job_type_id
     LEFT JOIN users cu ON cu.id = s.created_by_user_id
     LEFT JOIN list_items ols ON ols.id = s.original_lead_source_id
     WHERE s.id = ?`,
    [id]
  );
}

function callBackRow(id) {
  return get(
    `SELECT cb.*, at.name AS attending_technician_name, ct.name AS credited_technician_name,
      tr.name AS trade_name, jt.name AS job_type_name, r.name AS reason_name,
      cu.name AS created_by_name
     FROM call_backs cb
     LEFT JOIN technicians at ON at.id = cb.attending_technician_id
     LEFT JOIN technicians ct ON ct.id = cb.credited_technician_id
     LEFT JOIN trades tr ON tr.id = cb.trade_id
     LEFT JOIN job_types jt ON jt.id = cb.job_type_id
     LEFT JOIN list_items r ON r.id = cb.reason_id
     LEFT JOIN users cu ON cu.id = cb.created_by_user_id
     WHERE cb.id = ?`,
    [id]
  );
}

// The Technician on a job is mandatory and never cleared, so it's always a
// safe, well-defined fallback for a Quote Approved Later/Call Back/Pending
// Cancellation entry's own Credited Technician whenever that field would
// otherwise end up blank — most notably when an edit clears it (mergeId()
// turns a cleared select into null, and only creation, not editing, requires
// this field to be filled in). Returns null, never guesses, when there's no
// linked job to fall back to.
function originalJobTechnicianId(jobId) {
  if (!jobId) return null;
  return get('SELECT technician_id FROM jobs WHERE id = ?', [jobId])?.technician_id || null;
}

// Call Back's own Credited (original work) Technician fallback — who
// actually completed the original work, not necessarily who's credited with
// the sale. The job itself says which: its own attending technician by
// default, or its separate Install Technician when the job's own
// "Work completion" says the work happened on a different day (falling back
// to the attending technician if no install technician was ever recorded).
// Deliberately its own function, never folded into originalJobTechnicianId()
// above — that one is relied on by Quote Approved Later/Upsell/Pending
// Cancellation for "who gets credited for the sale", which is always the
// job's own attending technician regardless of install-day nuance.
function originalWorkTechnicianId(jobId) {
  if (!jobId) return null;
  const job = get('SELECT technician_id, work_completion, install_technician_id FROM jobs WHERE id = ?', [jobId]);
  if (!job) return null;
  if (job.work_completion === 'Install scheduled — different day' && job.install_technician_id) {
    return job.install_technician_id;
  }
  return job.technician_id || null;
}

function pendingCancellationRow(id) {
  return get(
    `SELECT pc.*, t.name AS credited_technician_name, tr.name AS trade_name, r.name AS reason_name,
      cu.name AS created_by_name
     FROM pending_cancellations pc
     LEFT JOIN technicians t ON t.id = pc.credited_technician_id
     LEFT JOIN trades tr ON tr.id = pc.trade_id
     LEFT JOIN list_items r ON r.id = pc.reason_id
     LEFT JOIN users cu ON cu.id = pc.created_by_user_id
     WHERE pc.id = ?`,
    [id]
  );
}

function jobToEntry(j) {
  const sale = j.had_sale_at_visit ? get('SELECT * FROM sales WHERE job_id = ? AND source = ?', [j.id, 'sale_made_at_visit']) : null;
  return {
    kind: j.had_sale_at_visit ? 'new_job_sale_made' : 'new_job_no_sale',
    entryLabel: j.had_sale_at_visit ? 'New Job — Sale Made' : 'New Job — No Sale',
    id: j.id,
    archived: !!j.archived,
    dateShown: j.visit_date,
    visitDate: j.visit_date,
    technicianId: j.technician_id,
    technicianName: j.technician_name,
    // Who actually completed the work — the attending technician normally,
    // or the separate Install Technician when Work Completion says the job
    // was finished on a different day (never a guess: falls back to the
    // attending technician if no install technician was ever recorded).
    // Used by the "Technician who completed the work" filter.
    completingTechnicianId:
      j.work_completion === 'Install scheduled — different day' && j.install_technician_id ? j.install_technician_id : j.technician_id,
    jobNumber: j.job_number,
    tradeId: j.trade_id,
    tradeName: j.trade_name,
    jobTypeId: j.job_type_id,
    jobTypeName: j.job_type_name,
    lead: j.lead,
    inspectionSheet: j.inspection_sheet,
    optionSheet: j.option_sheet,
    knockback: !!j.knockback,
    knockbackReasonId: j.knockback_reason_id,
    knockbackReasonName: j.knockback_reason_name,
    convertedLater: !!j.converted_later,
    workCompletion: j.work_completion,
    installTechnicianId: j.install_technician_id,
    installTechnicianName: j.install_technician_name,
    installDate: j.install_date,
    invoiceNumber: sale?.invoice_number || '',
    // How a Pending Cancellation changes this job's sale in reports (null = not at all).
    cancellation: sale && !sale.archived ? saleCancellationStatus(sale) : null,
    invoiceDate: sale?.invoice_date || '',
    saleValueExGst: sale?.sale_value_ex_gst ?? '',
    comments: j.comments,
    suburb: j.suburb || '',
    createdByUserId: j.created_by_user_id,
    createdByName: j.created_by_name || '',
    createdAt: j.created_at,
    updatedAt: j.updated_at,
  };
}

function saleToEntry(s) {
  return {
    kind: s.is_upsell ? 'existing_job_upsell' : 'quote_approved_later',
    entryLabel: s.is_upsell ? 'Existing Job — Upsell' : 'Existing Job — Quote Approved Later',
    id: s.id,
    archived: !!s.archived,
    dateShown: s.date_logged,
    technicianId: s.credited_technician_id,
    technicianName: s.credited_technician_name,
    creditedTechnicianId: s.credited_technician_id,
    creditedTechnicianName: s.credited_technician_name,
    // Who gets credited for this work — always the credited technician for
    // a sale row. Used by the "Technician who completed the work" filter.
    completingTechnicianId: s.credited_technician_id,
    // The *original* visit's Job Number — used for matching/linking/
    // attribution (see /quote-approved-later and /existing-job-upsell
    // below). Distinct from newJobNumber, the separate AroFlo JN created for
    // the approved work on a true Quote Approved Later — never populated for
    // an Upsell, which has no such second JN.
    jobNumber: s.job_number,
    newJobNumber: s.new_job_number || '',
    // Only meaningful for an Upsell: null means this entry's Job Number is a
    // plain text reference to a job that predates the CRM (no matching jobs
    // row), rather than being linked to one — see POST/PATCH
    // /existing-job-upsell's own predatesCrm handling. Always set for a
    // Quote Approved Later entry (creation requires a match).
    jobId: s.job_id || null,
    // Follow-on approved quote (docs/follow-on-approved-quote-design.md):
    // the approved sale immediately before this one, the chain so far, and
    // any sales that follow on from this one. Null / [] for every other sale.
    // How a Pending Cancellation changes this sale in reports (null = not at all).
    cancellation: saleCancellationStatus(s),
    followsSaleId: s.follows_sale_id || null,
    followOnChain: !s.is_upsell && s.follows_sale_id ? chainDetails(s.id) : null,
    followedBy: s.is_upsell
      ? []
      : followersOf(s.id).map((f) => ({ saleId: f.id, newJobNumber: f.new_job_number, invoiceNumber: f.invoice_number, archived: !!f.archived })),
    // Upsell only (Stage 6): on the original job's existing invoice, or on a
    // separate invoice / AroFlo Job Number (newJobNumber, reference only).
    invoiceMode: s.is_upsell ? upsellInvoiceMode(s) : null,
    // Pre-CRM Upsell only (jobId null): the original job's/customer's Lead
    // Source, used by reports only when the Job Number has no booked Lead
    // call. Always null otherwise.
    originalLeadSourceId: s.is_upsell && !s.job_id ? s.original_lead_source_id || null : null,
    originalLeadSourceName: s.is_upsell && !s.job_id ? s.original_lead_source_name || '' : '',
    tradeId: s.trade_id,
    tradeName: s.trade_name,
    jobTypeId: s.job_type_id,
    jobTypeName: s.job_type_name,
    invoiceNumber: s.invoice_number,
    invoiceDate: s.invoice_date,
    saleValueExGst: s.sale_value_ex_gst,
    // The raw, as-stored value — independently editable, auto-filled from
    // the original job at entry time for both Quote Approved Later and
    // Upsell. listTechEntries() below overwrites this with the fully
    // resolved value (falling back to the linked job's own Suburb, then
    // '') before returning entries, so every caller of listTechEntries sees
    // the resolved value, never this raw one directly.
    suburb: s.suburb || '',
    comments: s.comments,
    createdByUserId: s.created_by_user_id,
    createdByName: s.created_by_name || '',
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    // Only ever meaningful for a Quote Approved Later entry — the exact job
    // this sale flipped from knock-back to converted (see
    // findJobConvertedBySale/listTechEntries' own batched equivalent). Always
    // null here; the single-entry create/edit routes below merge in the real
    // value, since computing it requires a DB call this pure function never
    // makes.
    originalKnockbackJobId: null,
  };
}

function callBackToEntry(cb) {
  return {
    kind: 'call_back',
    entryLabel: 'Call Back',
    id: cb.id,
    archived: !!cb.archived,
    dateShown: cb.visit_date,
    visitDate: cb.visit_date,
    technicianId: cb.attending_technician_id,
    technicianName: cb.attending_technician_name,
    creditedTechnicianId: cb.credited_technician_id,
    creditedTechnicianName: cb.credited_technician_name,
    // "Who completed the work" for a Call Back is its own Credited
    // (original work) Technician — already specifically chosen for this
    // reason (see originalWorkTechnicianId()), never the Attending
    // Technician, who is simply whoever is attending THIS callback visit.
    completingTechnicianId: cb.credited_technician_id,
    // The ORIGINAL job's Job Number — used for matching/linking (see
    // /call-backs below). Distinct from newJobNumber, the separate AroFlo JN
    // created once the callback attendance is actually booked.
    jobNumber: cb.job_number,
    newJobNumber: cb.new_job_number || '',
    // Set only when job_number actually matched an existing job at save time
    // — used purely so the UI can offer a "View original job" link; never
    // itself written to or read for any figure.
    jobId: cb.job_id || null,
    tradeId: cb.trade_id,
    tradeName: cb.trade_name,
    jobTypeId: cb.job_type_id,
    jobTypeName: cb.job_type_name,
    reasonId: cb.reason_id,
    reasonName: cb.reason_name,
    comments: cb.comments,
    createdByUserId: cb.created_by_user_id,
    createdByName: cb.created_by_name || '',
    createdAt: cb.created_at,
    updatedAt: cb.updated_at,
  };
}

function pendingCancellationToEntry(pc) {
  return {
    kind: 'pending_cancellation',
    entryLabel: 'Pending Cancellation',
    id: pc.id,
    archived: !!pc.archived,
    dateShown: pc.date_logged,
    technicianId: pc.credited_technician_id,
    technicianName: pc.credited_technician_name,
    creditedTechnicianId: pc.credited_technician_id,
    creditedTechnicianName: pc.credited_technician_name,
    completingTechnicianId: pc.credited_technician_id,
    jobNumber: pc.job_number,
    tradeId: pc.trade_id,
    tradeName: pc.trade_name,
    reasonId: pc.reason_id,
    reasonName: pc.reason_name,
    comments: pc.comments,
    // Stage 5: the affected invoice and lost value — read-only here; they're
    // recorded and edited only on the linked Calls & Contacts call.
    pendingCancellation: detailsOf(pc),
    linkedCall: (() => {
      const c = get('SELECT id, call_at FROM calls WHERE pending_cancellation_id = ? ORDER BY id LIMIT 1', [pc.id]);
      return c ? { id: c.id, callAt: c.call_at } : null;
    })(),
    createdByUserId: pc.created_by_user_id,
    createdByName: pc.created_by_name || '',
    createdAt: pc.created_at,
    updatedAt: pc.updated_at,
  };
}

const ENTITY_TYPE_BY_KIND = {
  new_job_no_sale: 'job',
  new_job_sale_made: 'job',
  quote_approved_later: 'sale',
  existing_job_upsell: 'sale',
  call_back: 'call_back',
  pending_cancellation: 'pending_cancellation',
};

// `status` ('active' | 'archived' | 'all') is the tri-state Active/archived
// filter the Advanced Filters panel uses — it takes priority over the older
// `includeArchived` boolean (kept working unchanged for existing callers).
export function listTechEntries({
  from,
  to,
  technicianId,
  tradeId,
  jobTypeId,
  entryType,
  jobNumber,
  originalJobNumber,
  newJobNumber,
  suburb,
  completingTechnicianId,
  saleMade,
  knockback,
  knockbackReasonId,
  workCompletion,
  convertedLater,
  hasCallBack,
  hasPendingCancellation,
  hasUpsell,
  createdByUserId,
  status,
  q,
  includeArchived,
} = {}) {
  const showArchived = includeArchived === 'true';

    let entries = [
      ...all(`SELECT j.*, t.name AS technician_name, it.name AS install_technician_name, tr.name AS trade_name,
                jt.name AS job_type_name, kr.name AS knockback_reason_name, cu.name AS created_by_name
              FROM jobs j
              LEFT JOIN technicians t ON t.id = j.technician_id
              LEFT JOIN technicians it ON it.id = j.install_technician_id
              LEFT JOIN trades tr ON tr.id = j.trade_id
              LEFT JOIN job_types jt ON jt.id = j.job_type_id
              LEFT JOIN list_items kr ON kr.id = j.knockback_reason_id
              LEFT JOIN users cu ON cu.id = j.created_by_user_id`).map(jobToEntry),
      ...all(`SELECT s.*, t.name AS credited_technician_name, tr.name AS trade_name, jt.name AS job_type_name,
                cu.name AS created_by_name, ols.name AS original_lead_source_name
              FROM sales s
              LEFT JOIN list_items ols ON ols.id = s.original_lead_source_id
              LEFT JOIN technicians t ON t.id = s.credited_technician_id
              LEFT JOIN trades tr ON tr.id = s.trade_id
              LEFT JOIN job_types jt ON jt.id = s.job_type_id
              LEFT JOIN users cu ON cu.id = s.created_by_user_id
              WHERE s.source = 'quote_approved_later'`).map(saleToEntry),
      ...all(`SELECT cb.*, at.name AS attending_technician_name, ct.name AS credited_technician_name,
                tr.name AS trade_name, jt.name AS job_type_name, r.name AS reason_name, cu.name AS created_by_name
              FROM call_backs cb
              LEFT JOIN technicians at ON at.id = cb.attending_technician_id
              LEFT JOIN technicians ct ON ct.id = cb.credited_technician_id
              LEFT JOIN trades tr ON tr.id = cb.trade_id
              LEFT JOIN job_types jt ON jt.id = cb.job_type_id
              LEFT JOIN list_items r ON r.id = cb.reason_id
              LEFT JOIN users cu ON cu.id = cb.created_by_user_id`).map(callBackToEntry),
      ...all(`SELECT pc.*, t.name AS credited_technician_name, tr.name AS trade_name, r.name AS reason_name,
                cu.name AS created_by_name
              FROM pending_cancellations pc
              LEFT JOIN technicians t ON t.id = pc.credited_technician_id
              LEFT JOIN trades tr ON tr.id = pc.trade_id
              LEFT JOIN list_items r ON r.id = pc.reason_id
              LEFT JOIN users cu ON cu.id = pc.created_by_user_id`).map(pendingCancellationToEntry),
    ];

    if (status === 'archived') entries = entries.filter((e) => e.archived);
    else if (status === 'all') {
      // no archived filter — every record regardless of status
    } else if (status === 'active') entries = entries.filter((e) => !e.archived);
    else if (!showArchived) entries = entries.filter((e) => !e.archived);
    if (from) entries = entries.filter((e) => (e.dateShown || '') >= from);
    if (to) entries = entries.filter((e) => (e.dateShown || '') <= to);
    if (technicianId) {
      const tid = Number(technicianId);
      entries = entries.filter((e) => e.technicianId === tid || e.creditedTechnicianId === tid);
    }
    if (tradeId) entries = entries.filter((e) => e.tradeId === Number(tradeId));
    if (jobTypeId) entries = entries.filter((e) => e.jobTypeId === Number(jobTypeId));
    if (entryType) entries = entries.filter((e) => e.kind === entryType);
    // Matches either JN on a Quote Approved Later or Call Back entry — the
    // original job number it's linked against, or its own separate New Job
    // Number — so a search for either one locates the same entry. This is
    // the combined "Job number" quick filter; originalJobNumber/newJobNumber
    // below are the Advanced Filters panel's own, more precise pair.
    if (jobNumber) {
      const key = normKey(jobNumber);
      entries = entries.filter((e) => normKey(e.jobNumber) === key || (e.newJobNumber && normKey(e.newJobNumber) === key));
    }
    if (originalJobNumber) {
      const key = normKey(originalJobNumber);
      entries = entries.filter((e) => normKey(e.jobNumber) === key);
    }
    if (newJobNumber) {
      const key = normKey(newJobNumber);
      entries = entries.filter((e) => e.newJobNumber && normKey(e.newJobNumber) === key);
    }
    // Resolves every non-job entry's Suburb the exact same way
    // reports.js's resolveSuburb does: a deliberately saved value on the
    // entry itself wins, falling back to the linked original job's own
    // Suburb when the entry has none recorded, and to '' ("Unassigned")
    // when neither is available. Mutates e.suburb in place so every
    // consumer below (this filter, the free-text search, and the entries
    // returned to the Job History table/Excel export) sees the one
    // resolved value, never the raw stored column directly.
    const isJobEntryKind = (e) => e.kind === 'new_job_no_sale' || e.kind === 'new_job_sale_made';
    const originalJobCache = new Map();
    entries.forEach((e) => {
      if (isJobEntryKind(e) || e.suburb) return;
      const key = normKey(e.jobNumber);
      if (!key) return;
      if (!originalJobCache.has(key)) originalJobCache.set(key, findOriginalJob(e.jobNumber));
      const job = originalJobCache.get(key);
      if (job?.suburb) e.suburb = job.suburb;
    });
    if (suburb) {
      const key = normKey(suburb);
      entries = entries.filter((e) => normKey(e.suburb) === key);
    }
    if (completingTechnicianId) {
      const tid = Number(completingTechnicianId);
      entries = entries.filter((e) => e.completingTechnicianId === tid);
    }
    if (createdByUserId) {
      const uid = Number(createdByUserId);
      entries = entries.filter((e) => e.createdByUserId === uid);
    }
    // Sale Made: Yes/No — whether this record carries an invoice at all,
    // regardless of entry kind (a New Job — Sale Made, a Quote Approved
    // Later, and an Upsell all carry one; a No Sale job, Call Back and
    // Pending Cancellation never do).
    if (saleMade === 'yes') entries = entries.filter((e) => !!e.invoiceNumber);
    else if (saleMade === 'no') entries = entries.filter((e) => !e.invoiceNumber);
    const isJobKind = (e) => e.kind === 'new_job_no_sale' || e.kind === 'new_job_sale_made';
    // Knockback/Converted Later/Call Back/Pending Cancellation/Upsell below
    // are all concepts that only ever apply to a New Job entry — "No" is
    // scoped to job-kind rows explicitly (never silently pulling in an
    // unrelated Call Back/Quote Approved Later/etc. row just because it
    // trivially doesn't have the flag either).
    if (knockback === 'yes') entries = entries.filter((e) => e.knockback === true);
    else if (knockback === 'no') entries = entries.filter((e) => isJobKind(e) && e.knockback === false);
    if (knockbackReasonId) entries = entries.filter((e) => Number(e.knockbackReasonId) === Number(knockbackReasonId));
    if (workCompletion) entries = entries.filter((e) => e.workCompletion === workCompletion);
    if (convertedLater === 'yes') entries = entries.filter((e) => e.convertedLater === true);
    else if (convertedLater === 'no') entries = entries.filter((e) => isJobKind(e) && e.convertedLater === false);
    // hasCallBack/hasPendingCancellation/hasUpsell are filtered further down,
    // after relatedCallBackCount/relatedPendingCancellationCount/
    // relatedUpsellCount are computed below — those need a DB lookup per
    // entry, so (like historyCount) they're only ever computed once, after
    // every other filter has already narrowed the set down.
    // Free-text keyword search — job number (either JN), suburb and
    // comments, the only free-text fields these records actually carry
    // (there is no customer name or phone number stored anywhere here).
    if (q && String(q).trim()) {
      const key = String(q).trim().toLowerCase();
      entries = entries.filter(
        (e) =>
          (e.jobNumber || '').toLowerCase().includes(key) ||
          (e.newJobNumber || '').toLowerCase().includes(key) ||
          (e.suburb || '').toLowerCase().includes(key) ||
          (e.comments || '').toLowerCase().includes(key)
      );
    }

  entries.sort((a, b) => (b.dateShown || '').localeCompare(a.dateShown || '') || b.id - a.id);

  const idsByType = {};
  entries.forEach((e) => {
    const t = ENTITY_TYPE_BY_KIND[e.kind];
    (idsByType[t] ||= []).push(e.id);
  });
  const countsByType = {};
  const lastEditedByType = {};
  Object.entries(idsByType).forEach(([t, ids]) => {
    countsByType[t] = getHistoryCounts(t, ids);
    lastEditedByType[t] = getLastEditedInfo(t, ids);
  });
  // A job row can't be deleted while a sales row still references it by
  // job_id (always true for "New Job — Sale Made", and also true for a
  // knock-back job once a later "Quote Approved Later" sale converts it) —
  // and a "Quote Approved Later" sale can't be deleted while it's the sale a
  // job's converted_by_sale_id points back to. Neither Delete button should
  // be offered in those cases; Archive is always safe regardless.
  const jobIdsWithSales = new Set(all("SELECT DISTINCT job_id AS id FROM sales WHERE job_id IS NOT NULL").map((r) => r.id));
  const saleIdsFollowedOn = new Set(all('SELECT DISTINCT follows_sale_id AS id FROM sales WHERE follows_sale_id IS NOT NULL').map((r) => r.id));
  const saleIdsConvertedFrom = new Set(all("SELECT DISTINCT converted_by_sale_id AS id FROM jobs WHERE converted_by_sale_id IS NOT NULL").map((r) => r.id));
  // The exact job each Quote Approved Later sale flipped from knock-back to
  // converted, if any (the reverse of jobs.converted_by_sale_id) — used only
  // so Job History can offer "View original knockback job" on a Converted
  // Later entry. Deliberately NOT a job_number text match (which could
  // coincidentally hit a different job sharing that same JN) — this is the
  // one hard link between a Converted Later sale and the specific job it
  // actually converted. A sale with no entry here never had an active
  // knock-back to convert at creation (e.g. an extra invoice on an
  // already-sold job) and is correctly shown as not linked.
  const originalKnockbackJobIdBySaleId = new Map(
    all("SELECT id, converted_by_sale_id FROM jobs WHERE converted_by_sale_id IS NOT NULL").map((r) => [r.converted_by_sale_id, r.id])
  );
  // Quote Follow-up trial — one batched query, never one-per-row; see
  // e.activeFollowUp below.
  // Jobs a Quote Approved Later sale was saved against (converted or not) —
  // with followUpByJobId and converted_later, what blocks a Lead change on
  // the edit form (e.leadChangeBlockedBy below; leadRules.js enforces it).
  const jobIdsWithQal = new Set(
    all("SELECT DISTINCT job_id AS id FROM sales WHERE job_id IS NOT NULL AND source = 'quote_approved_later' AND is_upsell = 0 AND archived = 0").map((r) => r.id)
  );
  const followUpByJobId = new Map(
    all("SELECT id, job_id, due_date FROM follow_ups WHERE status = 'active' AND job_id IS NOT NULL").map((r) => [
      r.job_id,
      { id: r.id, dueDate: r.due_date },
    ])
  );

  entries.forEach((e) => {
    const t = ENTITY_TYPE_BY_KIND[e.kind];
    e.historyCount = countsByType[t]?.[e.id] || 0;
    const le = lastEditedByType[t]?.[e.id];
    e.lastEditedByName = le?.by || '';
    e.lastEditedAt = le?.at || '';
    e.relatedCallsCount = e.jobNumber
      ? get('SELECT COUNT(*) AS n FROM calls WHERE archived = 0 AND lower(trim(job_number)) = ?', [normKey(e.jobNumber)]).n
      : 0;
    const isJobEntry = e.kind === 'new_job_no_sale' || e.kind === 'new_job_sale_made';
    // Only a New Job entry can have a linked Call Back/Pending Cancellation/
    // Upsell pointing back at it (by Original Job Number) — used both for
    // the "has one? Yes/No" filters below and to offer "View linked
    // callback"-style links in the UI, mirroring relatedCallsCount above.
    e.relatedCallBackCount =
      isJobEntry && e.jobNumber
        ? get('SELECT COUNT(*) AS n FROM call_backs WHERE archived = 0 AND lower(trim(job_number)) = ?', [normKey(e.jobNumber)]).n
        : 0;
    e.relatedPendingCancellationCount =
      isJobEntry && e.jobNumber
        ? get('SELECT COUNT(*) AS n FROM pending_cancellations WHERE archived = 0 AND lower(trim(job_number)) = ?', [normKey(e.jobNumber)]).n
        : 0;
    e.relatedUpsellCount =
      isJobEntry && e.jobNumber
        ? get("SELECT COUNT(*) AS n FROM sales WHERE archived = 0 AND is_upsell = 1 AND lower(trim(job_number)) = ?", [normKey(e.jobNumber)]).n
        : 0;
    // Quote Follow-up trial — purely a display flag so Job History can offer
    // "Add follow-up" or "View follow-up" on a knock-back row; a job-kind
    // entry's own id IS the jobs.id (see jobToEntry below), so this is a
    // direct lookup, never a text match. Read-only: never affects any
    // report figure, and never itself written to by anything in this file
    // except the dedicated routes/followUps.js router.
    e.activeFollowUp = isJobEntry ? followUpByJobId.get(e.id) || null : null;
    e.originalKnockbackJobId = e.kind === 'quote_approved_later' ? originalKnockbackJobIdBySaleId.get(e.id) || null : null;
    e.leadChangeBlockedBy = isJobEntry
      ? [
          e.activeFollowUp && 'an open follow-up',
          e.convertedLater ? 'a Converted Later link' : jobIdsWithQal.has(e.id) && 'a Quote Approved Later sale saved against it',
        ].filter(Boolean)
      : [];
    // ...nor while a follow-on approved quote links to it (follows_sale_id).
    if (e.kind === 'quote_approved_later') e.canDelete = !saleIdsConvertedFrom.has(e.id) && !saleIdsFollowedOn.has(e.id);
    else if (isJobEntry) e.canDelete = !jobIdsWithSales.has(e.id);
    // An Upsell never flips a knock-back to converted (see findConvertibleKnockback's
    // callers below — it's never called for this entry type), so it can
    // never be the sale a job's converted_by_sale_id points back to.
    else if (e.kind === 'existing_job_upsell') e.canDelete = true;
    else if (e.kind === 'pending_cancellation' && e.linkedCall) {
      // Controlled only through its call in Calls & Contacts.
      e.canDelete = false;
      e.managedByCall = true;
    } else e.canDelete = true;
  });

  // Deferred from the main filter block above — these three need
  // relatedCallBackCount/relatedPendingCancellationCount/relatedUpsellCount,
  // only just computed. Scoped the same way as Knockback/Converted Later
  // above: "No" only ever matches a job-kind row explicitly, never an
  // unrelated Call Back/Quote Approved Later/etc. row.
  const isJobKindEntry = (e) => e.kind === 'new_job_no_sale' || e.kind === 'new_job_sale_made';
  if (hasCallBack === 'yes') entries = entries.filter((e) => e.relatedCallBackCount > 0);
  else if (hasCallBack === 'no') entries = entries.filter((e) => isJobKindEntry(e) && e.relatedCallBackCount === 0);
  if (hasPendingCancellation === 'yes') entries = entries.filter((e) => e.relatedPendingCancellationCount > 0);
  else if (hasPendingCancellation === 'no') entries = entries.filter((e) => isJobKindEntry(e) && e.relatedPendingCancellationCount === 0);
  if (hasUpsell === 'yes') entries = entries.filter((e) => e.relatedUpsellCount > 0);
  else if (hasUpsell === 'no') entries = entries.filter((e) => isJobKindEntry(e) && e.relatedUpsellCount === 0);

  return entries;
}

export function createTechSalesRouter() {
  const router = Router();
  router.use(requireAuth);

  // ---- Unified job history feed ----
  router.get('/entries', (req, res) => {
    res.json(listTechEntries(req.query));
  });

  router.get('/entries/export.xlsx', async (req, res) => {
    const rows = listTechEntries(req.query);
    const lookups = {
      technicians: new Map(all('SELECT id, name FROM technicians').map((t) => [String(t.id), t.name])),
      trades: new Map(all('SELECT id, name FROM trades').map((t) => [String(t.id), t.name])),
      jobTypes: new Map(all('SELECT id, name FROM job_types').map((t) => [String(t.id), t.name])),
      staff: new Map(all('SELECT id, name FROM users').map((u) => [String(u.id), u.name])),
      knockbackReasons: new Map(all("SELECT id, name FROM list_items WHERE category = 'knockback_reason'").map((r) => [String(r.id), r.name])),
    };
    const wb = buildJobHistoryWorkbook(rows, req.query, lookups);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="technician-sales-history-${adelaideDateStamp()}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  });

  router.get('/entries/:kind/:id/history', (req, res) => {
    const entityType = ENTITY_TYPE_BY_KIND[req.params.kind];
    if (!entityType) return res.status(404).json({ error: 'Unknown entry kind.' });
    res.json(getHistory(entityType, req.params.id));
  });

  // ---- New Job (No Sale / Sale Made) ----
  router.post('/new-job', recordItemGuard({ table: null, commentField: 'comments' }), (req, res) => {
    const b = req.body || {};
    const isSaleMade = b.kind === 'new_job_sale_made';

    // Visit Date, Technician, Job Number, Trade, Job Type and Lead status are
    // mandatory on every brand-new "New Job" entry (No Sale or Sale Made) —
    // backend backstop for the same check the client enforces, since Total
    // Jobs/Qualified Jobs/Knock-back %/Conversion Rate/Average Sale and the
    // job-number lookups used elsewhere all depend on these being filled in.
    // Checked only here, on creation; editing an existing entry (PATCH
    // below) is never blocked by this, so an older record missing one of
    // these can still be edited without being forced to fill in a value it
    // never recorded.
    const missing = [];
    if (!b.visitDate) missing.push('Visit Date');
    if (!b.technicianId) missing.push('Technician');
    if (!b.jobNumber || !String(b.jobNumber).trim()) missing.push('Job Number');
    if (!b.tradeId) missing.push('Trade');
    if (!b.jobTypeId) missing.push('Job Type');
    if (b.lead !== 'Qualified' && b.lead !== 'Not Qualified') missing.push('Lead status (Qualified or Unqualified)');
    if (missing.length) {
      return res.status(400).json({
        error: `Please complete the following required field${missing.length > 1 ? 's' : ''} before saving: ${missing.join(', ')}.`,
      });
    }
    if (!isTechnicianActive(b.technicianId)) {
      return res.status(400).json({ error: 'This technician has been deactivated and cannot be assigned to a new job.' });
    }
    if (isSaleMade && b.installTechnicianId && !isTechnicianActive(b.installTechnicianId)) {
      return res.status(400).json({ error: 'The selected install technician has been deactivated and cannot be assigned to a new job.' });
    }

    // A brand-new job with a Job Number that's already in use by another
    // active job is almost always a follow-up visit, not a genuinely new
    // job — "Existing Job — Quote Approved Later" and "Call Back" both exist
    // for that, so this is blocked rather than silently creating a second,
    // conflicting job on the same JN.
    const existingJobForJn = findOriginalJob(b.jobNumber);
    if (existingJobForJn) {
      return res.status(400).json({
        error: `Job Number ${b.jobNumber} already exists (logged ${existingJobForJn.visit_date}${
          existingJobForJn.trade_name ? ` — ${existingJobForJn.trade_name}` : ''
        }). If this is a follow-up on that job, use "Existing Job — Quote Approved Later" or "Call Back" instead of creating a new job.`,
      });
    }

    // Sale Made is always Qualified; Not Qualified No Sale has N/A sheets and
    // no knock-back reason (see lib/leadRules.js).
    const leadCheck = checkNewJobLead({
      isSaleMade,
      lead: b.lead,
      inspectionSheet: b.inspectionSheet,
      optionSheet: b.optionSheet,
      knockbackReasonId: b.knockbackReasonId,
    });
    if (leadCheck.error) return res.status(400).json({ error: leadCheck.error });

    // A No Sale entry is only a genuine knock-back when the lead was
    // Qualified — an Unqualified lead was never a real sales opportunity, so
    // it must never be auto-flagged (or later auto-converted by a Quote
    // Approved Later sale) as one.
    const isGenuineKnockback = !isSaleMade && b.lead === 'Qualified';
    if (isGenuineKnockback) {
      if (!b.knockbackReasonId) {
        return res.status(400).json({ error: 'Please select a Reason for Knockback before saving.' });
      }
      // Whether comments are required is the reason's own "Requires
      // comments" setting (see recordItemGuard), never its name.
    }

    let notice = null;

    if (isSaleMade && b.invoiceNumber) {
      const dupe = findDuplicateInvoice(b.invoiceNumber);
      if (dupe) notice = `Heads up: invoice ${b.invoiceNumber} already exists on JN ${dupe.job_number}. If this is the same invoice, edit that entry instead — duplicate invoice numbers are only counted once in reports.`;
    }

    const result = transaction(() => {
      const jobValues = {
        technician_id: b.technicianId || null,
        job_number: b.jobNumber || '',
        trade_id: b.tradeId || null,
        job_type_id: b.jobTypeId || null,
        lead: leadCheck.values.lead,
        inspection_sheet: leadCheck.values.inspection_sheet,
        option_sheet: leadCheck.values.option_sheet,
        knockback: isGenuineKnockback ? 1 : 0,
        knockback_reason_id: isSaleMade ? null : b.knockbackReasonId || null,
        work_completion: isSaleMade ? b.workCompletion || '' : '',
        install_technician_id: isSaleMade ? b.installTechnicianId || null : null,
        install_date: isSaleMade ? b.installDate || '' : '',
        comments: b.comments || '',
        // An explicit value always wins; otherwise fall back to the earliest
        // Calls & Contacts record sharing this Job Number (the linked/
        // original booking, never a later, unrelated contact) — the same
        // backend backstop pattern already used for Trade/Job Type on
        // Quote Approved Later and Call Back, so this is never dependent on
        // the client having actually run that lookup itself.
        suburb: b.suburb || findOriginalBookingCall(b.jobNumber)?.suburb || '',
      };
      const { lastInsertRowid: jobId } = run(
        `INSERT INTO jobs (job_number, visit_date, technician_id, trade_id, job_type_id, lead, inspection_sheet,
          option_sheet, had_sale_at_visit, knockback, knockback_reason_id, work_completion, install_technician_id,
          install_date, comments, suburb, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          jobValues.job_number,
          b.visitDate,
          jobValues.technician_id,
          jobValues.trade_id,
          jobValues.job_type_id,
          jobValues.lead,
          jobValues.inspection_sheet,
          jobValues.option_sheet,
          isSaleMade ? 1 : 0,
          jobValues.knockback,
          jobValues.knockback_reason_id,
          jobValues.work_completion,
          jobValues.install_technician_id,
          jobValues.install_date,
          jobValues.comments,
          jobValues.suburb,
          req.user.id,
        ]
      );
      recordAudit({ entityType: 'job', entityId: jobId, before: null, after: jobValues, fields: JOB_TRACKED_FIELDS, userId: req.user.id });
      if (isSaleMade) {
        const saleValues = {
          job_number: b.jobNumber || '',
          credited_technician_id: b.technicianId || null,
          invoice_number: b.invoiceNumber || '',
          invoice_date: b.invoiceDate || '',
          sale_value_ex_gst: Number(b.saleValueExGst) || 0,
          comments: b.comments || '',
        };
        const { lastInsertRowid: saleId } = run(
          `INSERT INTO sales (job_id, job_number, source, date_logged, credited_technician_id, trade_id, job_type_id,
            invoice_number, invoice_date, sale_value_ex_gst, comments, created_by_user_id)
           VALUES (?, ?, 'sale_made_at_visit', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            jobId,
            saleValues.job_number,
            b.visitDate,
            saleValues.credited_technician_id,
            jobValues.trade_id,
            jobValues.job_type_id,
            saleValues.invoice_number,
            saleValues.invoice_date,
            saleValues.sale_value_ex_gst,
            saleValues.comments,
            req.user.id,
          ]
        );
        recordAudit({ entityType: 'sale', entityId: saleId, before: null, after: saleValues, fields: SALE_TRACKED_FIELDS, userId: req.user.id });
      }
      return jobId;
    });

    res.status(201).json({ entry: jobToEntry(jobRow(result)), notice });
  });

  router.patch('/new-job/:id', recordItemGuard({ table: 'jobs', commentField: 'comments' }), (req, res) => {
    const existing = jobRow(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Entry not found.' });
    const b = req.body || {};
    const isSaleMade = !!existing.had_sale_at_visit;

    const next = {
      technician_id: mergeId(b.technicianId, existing.technician_id),
      job_number: b.jobNumber ?? existing.job_number,
      trade_id: mergeId(b.tradeId, existing.trade_id),
      job_type_id: mergeId(b.jobTypeId, existing.job_type_id),
      lead: b.lead ?? existing.lead,
      inspection_sheet: b.inspectionSheet ?? existing.inspection_sheet,
      option_sheet: b.optionSheet ?? existing.option_sheet,
      knockback: existing.knockback,
      knockback_reason_id: isSaleMade ? null : mergeId(b.knockbackReasonId, existing.knockback_reason_id),
      work_completion: isSaleMade ? b.workCompletion ?? existing.work_completion : '',
      install_technician_id: isSaleMade ? mergeId(b.installTechnicianId, existing.install_technician_id) : null,
      install_date: isSaleMade ? b.installDate ?? existing.install_date : '',
      comments: b.comments ?? existing.comments,
      suburb: b.suburb ?? existing.suburb,
    };
    const visitDate = b.visitDate ?? existing.visit_date;

    // Lead Qualification rules (lib/leadRules.js). Checked before anything
    // is written: a refused edit leaves the whole record exactly as it was.
    // A Lead change is refused outright while the job has an open follow-up
    // or a Converted Later link — those are never closed, unlinked or
    // reinterpreted here.
    const leadCheck = checkNewJobLeadEdit(existing, next, {
      openFollowUp: !!get("SELECT 1 FROM follow_ups WHERE job_id = ? AND status = 'active'", [existing.id]),
      convertedLater: !!(existing.converted_later || existing.converted_by_sale_id),
      qalSale: !!get("SELECT 1 FROM sales WHERE job_id = ? AND source = 'quote_approved_later' AND is_upsell = 0 AND archived = 0", [existing.id]),
    });
    if (leadCheck.error) return res.status(leadCheck.status).json({ error: leadCheck.error });
    Object.assign(next, leadCheck.values);
    next.visit_date = visitDate;

    // A Job Number already used by another active job is refused, the same
    // as on creation — checked before anything is written, so a refused
    // edit leaves the whole record unchanged.
    const jobNumberChanged = normKey(next.job_number) !== normKey(existing.job_number);
    if (jobNumberChanged && !existing.archived) {
      const clash = get('SELECT job_number, visit_date FROM jobs WHERE archived = 0 AND id <> ? AND lower(trim(job_number)) = ?', [
        existing.id,
        normKey(next.job_number),
      ]);
      if (clash) {
        return res.status(400).json({
          error: `Job Number ${next.job_number} is already used by another active job (visit ${clash.visit_date}). Nothing was changed.`,
        });
      }
    }

    transaction(() => {
      run(
        `UPDATE jobs SET technician_id=?, job_number=?, visit_date=?, trade_id=?, job_type_id=?, lead=?,
          inspection_sheet=?, option_sheet=?, knockback=?, knockback_reason_id=?, work_completion=?, install_technician_id=?,
          install_date=?, comments=?, suburb=?, updated_at=datetime('now') WHERE id=?`,
        [
          next.technician_id,
          next.job_number,
          visitDate,
          next.trade_id,
          next.job_type_id,
          next.lead,
          next.inspection_sheet,
          next.option_sheet,
          next.knockback,
          next.knockback_reason_id,
          next.work_completion,
          next.install_technician_id,
          next.install_date,
          next.comments,
          next.suburb,
          req.params.id,
        ]
      );
      // A Sale Made job's own sale (found by job_id + source, never by a
      // shared id) follows the job: any of technician, Job Number, trade,
      // job type or visit date changed in THIS edit is copied to it. Fields
      // the edit didn't change are left exactly as the sale has them, so an
      // unrelated edit never back-fills an older difference.
      if (isSaleMade) {
        const sale = get("SELECT * FROM sales WHERE job_id = ? AND source = 'sale_made_at_visit'", [existing.id]);
        if (sale) {
          const changed = (a, c) => String(a ?? '') !== String(c ?? '');
          const saleNext = {
            ...sale,
            credited_technician_id: changed(next.technician_id, existing.technician_id) ? next.technician_id : sale.credited_technician_id,
            job_number: changed(next.job_number, existing.job_number) ? next.job_number : sale.job_number,
            trade_id: changed(next.trade_id, existing.trade_id) ? next.trade_id : sale.trade_id,
            job_type_id: changed(next.job_type_id, existing.job_type_id) ? next.job_type_id : sale.job_type_id,
            date_logged: changed(visitDate, existing.visit_date) ? visitDate : sale.date_logged,
            invoice_number: b.invoiceNumber ?? sale.invoice_number,
            invoice_date: b.invoiceDate ?? sale.invoice_date,
            sale_value_ex_gst: b.saleValueExGst !== undefined ? Number(b.saleValueExGst) || 0 : sale.sale_value_ex_gst,
          };
          run(
            `UPDATE sales SET credited_technician_id=?, job_number=?, trade_id=?, job_type_id=?, date_logged=?, invoice_number=?,
              invoice_date=?, sale_value_ex_gst=?, updated_at=datetime('now') WHERE id=?`,
            [
              saleNext.credited_technician_id,
              saleNext.job_number,
              saleNext.trade_id,
              saleNext.job_type_id,
              saleNext.date_logged,
              saleNext.invoice_number,
              saleNext.invoice_date,
              saleNext.sale_value_ex_gst,
              sale.id,
            ]
          );
          recordAudit({ entityType: 'sale', entityId: sale.id, before: sale, after: saleNext, fields: SALE_TRACKED_FIELDS, userId: req.user.id });
        }
      }
      recordAudit({ entityType: 'job', entityId: Number(req.params.id), before: existing, after: next, fields: JOB_TRACKED_FIELDS, userId: req.user.id });
    });

    res.json(jobToEntry(jobRow(req.params.id)));
  });

  // ---- Existing Job — Quote Approved Later ----
  router.post('/quote-approved-later', recordItemGuard({ table: null, commentField: 'comments' }), (req, res) => {
    const b = req.body || {};
    // Both JNs are required on every brand-new entry — Original Job Number
    // to locate/link the original visit (and drive technician/trade/job-type
    // attribution below), New Job Number as the separate AroFlo JN created
    // for the approved work. Checked only here, on creation; editing an
    // existing entry (PATCH below) is never blocked by this, so a legacy
    // record saved with only one JN can still be edited without being forced
    // to fill in a New Job Number it never recorded.
    const missing = [];
    if (!b.jobNumber || !String(b.jobNumber).trim()) missing.push('Original Job Number');
    if (!b.newJobNumber || !String(b.newJobNumber).trim()) missing.push('New Job Number');
    // Credited Technician drives every Technician & Sales report figure this
    // entry counts towards — mandatory on creation (never on edit, so a
    // legacy entry saved before this check existed can still be edited)
    // so it can never silently fall into an "Unassigned" bucket.
    if (!b.creditedTechnicianId) missing.push('Credited Technician');
    if (missing.length) {
      return res.status(400).json({
        error: `Please complete the following required field${missing.length > 1 ? 's' : ''} before saving: ${missing.join(', ')}.`,
      });
    }
    // "Existing Job — Quote Approved Later" only ever makes sense against a
    // job that's actually on record — the Original Job Number must match by
    // exact Job Number (never a partial/fuzzy match, so it can never link to
    // the wrong job), and is blocked entirely rather than saved half-linked
    // if nothing matches.
    // Follow-on approved quote: staff confirmed (by ticking the box, which
    // sends followsSaleId) that this is new work quoted during an earlier
    // approved sale's job. It links only to that sale — never to a job.
    let followSource = null;
    if (b.followsSaleId) {
      try {
        followSource = validateNewFollowOn({ followsSaleId: b.followsSaleId, jobNumber: b.jobNumber, newJobNumber: b.newJobNumber });
      } catch (err) {
        if (err instanceof FollowOnError) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    }
    const matchedJob = followSource ? null : findOriginalJob(b.jobNumber);
    if (!followSource && !matchedJob) {
      const sources = describeSources(b.jobNumber);
      return res.status(400).json({
        error: sources.length
          ? `JN ${b.jobNumber} is the New Job Number of an earlier approved quote (sale #${sources[0].saleId}, ${sources[0].chain}). Tick "record it as a follow-on approved quote" to save it as a follow-on, or check the Original Job Number.`
          : `No existing job found for Original Job Number ${b.jobNumber}, and no earlier approved sale has it as its New Job Number. If ${b.jobNumber} is the New Job Number of an earlier approved quote, first add it to that sale (Job history → Edit that sale → New Job Number → Update entry), then enter this again and tick the follow-on box. Nothing was saved.`,
      });
    }
    const origin = followSource
      ? { trade_id: followSource.trade_id, job_type_id: followSource.job_type_id, suburb: followSource.suburb }
      : matchedJob;
    // The New Job Number is AroFlo's own, freshly created for the approved
    // work — it must never be reused across more than one Quote Approved
    // Later entry, but this check is scoped to that entry type alone (see
    // findDuplicateNewJobNumber), so it can never block some other,
    // unrelated record from legitimately referencing that same JN later.
    const dupeNewJn = findDuplicateNewJobNumber(b.newJobNumber);
    if (dupeNewJn) {
      return res.status(400).json({
        error: `New Job Number ${b.newJobNumber} is already used on another Quote Approved Later entry (Original JN ${dupeNewJn.job_number}). Each New Job Number can only be used once.`,
      });
    }

    let notice = null;
    if (b.invoiceNumber) {
      const dupe = findDuplicateInvoice(b.invoiceNumber);
      if (dupe) notice = `Heads up: invoice ${b.invoiceNumber} already exists on JN ${dupe.job_number}. If this is the same invoice, edit that entry instead — duplicate invoice numbers are only counted once in reports.`;
    }

    const saleId = transaction(() => {
      // The original job's Technician, Trade and Job Type are auto-populated
      // below where possible, but stay editable — an explicit value in the
      // request always wins over the matched job's own value. New Job
      // Number is stored alongside, purely for reference/search — it never
      // touches job_id (the original job's link) and never creates or
      // affects any job row.
      const saleValues = {
        job_number: b.jobNumber || '',
        new_job_number: b.newJobNumber || '',
        credited_technician_id: b.creditedTechnicianId || null,
        trade_id: b.tradeId || origin.trade_id || null,
        job_type_id: b.jobTypeId || origin.job_type_id || null,
        invoice_number: b.invoiceNumber || '',
        invoice_date: b.invoiceDate || '',
        sale_value_ex_gst: Number(b.saleValueExGst) || 0,
        comments: b.comments || '',
        // Auto-filled from the ORIGINAL (knock-back) job — never the New Job
        // Number, which has no job row of its own to carry a Suburb — but
        // stays editable; an explicit value in the request always wins. See
        // reports.js's resolveSuburb for how this stored value is used (and
        // overridden by) the linked job's own Suburb in reporting.
        suburb: b.suburb || origin.suburb || '',
        follows_sale_id: followSource ? followSource.id : null,
        // History only: the chain as it stood when this follow-on was saved.
        follow_on_chain: followSource ? chainText(chainSales(followSource.id), b.newJobNumber || '') : null,
      };
      const { lastInsertRowid } = run(
        `INSERT INTO sales (job_id, job_number, new_job_number, source, date_logged, credited_technician_id, trade_id, job_type_id,
          invoice_number, invoice_date, sale_value_ex_gst, comments, suburb, created_by_user_id, follows_sale_id)
         VALUES (?, ?, ?, 'quote_approved_later', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          matchedJob ? matchedJob.id : null,
          saleValues.job_number,
          saleValues.new_job_number,
          b.dateLogged,
          saleValues.credited_technician_id,
          saleValues.trade_id,
          saleValues.job_type_id,
          saleValues.invoice_number,
          saleValues.invoice_date,
          saleValues.sale_value_ex_gst,
          saleValues.comments,
          saleValues.suburb,
          req.user.id,
          saleValues.follows_sale_id,
        ]
      );
      recordAudit({
        entityType: 'sale',
        entityId: lastInsertRowid,
        before: null,
        after: saleValues,
        fields: followSource ? [...SALE_TRACKED_FIELDS, 'follows_sale_id', 'follow_on_chain'] : SALE_TRACKED_FIELDS,
        userId: req.user.id,
      });

      // A follow-on never converts a knockback and never closes a follow-up
      // (it has no job link) — it only records the link on the earlier sale.
      if (followSource) {
        run('INSERT INTO audit_log (entity_type, entity_id, changes_json, changed_by_user_id) VALUES (?, ?, ?, ?)', [
          'sale',
          followSource.id,
          JSON.stringify({
            follow_on_linked: {
              from: null,
              to: lastInsertRowid,
              detail: saleSummary({ id: lastInsertRowid, ...saleValues }),
            },
          }),
          req.user.id,
        ]);
        return lastInsertRowid;
      }

      const flip = findConvertibleKnockback(b.jobNumber);
      if (flip) {
        run("UPDATE jobs SET converted_later = 1, converted_by_sale_id = ?, updated_at = datetime('now') WHERE id = ?", [lastInsertRowid, flip.id]);
        recordAudit({
          entityType: 'job',
          entityId: flip.id,
          before: { knockback: 'Yes' },
          after: { knockback: 'Converted (quote approved later)' },
          fields: ['knockback'],
          userId: req.user.id,
        });
      }

      // Quote Follow-up trial: a Quote Approved Later entry for this same
      // job automatically closes any active follow-up as Quote Approved —
      // never the reverse (saving a follow-up never creates or edits a
      // sale), and never more than this one write to the follow_ups/
      // follow_up_events tables. If this entry's own validation above
      // failed, this code is never reached, so the follow-up is simply
      // never touched. Deliberately one-directional for the trial: if this
      // sale is later edited, archived or deleted, the follow-up stays
      // closed rather than being automatically reopened — see
      // routes/followUps.js's own reopen route for the manual undo.
      const activeFollowUp = findActiveFollowUpForJob(matchedJob.id);
      if (activeFollowUp) {
        run(
          "UPDATE follow_ups SET status = 'closed', closed_outcome = 'quote_approved', closed_by_sale_id = ?, updated_at = datetime('now') WHERE id = ?",
          [lastInsertRowid, activeFollowUp.id]
        );
        run(
          `INSERT INTO follow_up_events (follow_up_id, kind, note, created_by_user_id) VALUES (?, 'closed', ?, ?)`,
          [activeFollowUp.id, 'Automatically closed — a Quote Approved Later entry was saved for this job.', req.user.id]
        );
      }
      return lastInsertRowid;
    });

    res.status(201).json({
      entry: { ...saleToEntry(saleRow(saleId)), originalKnockbackJobId: findJobConvertedBySale(saleId)?.id ?? null },
      notice,
    });
  });

  router.patch('/quote-approved-later/:id', recordItemGuard({ table: 'sales', commentField: 'comments' }), (req, res) => {
    // is_upsell = 0 so this route can never be used to edit an Upsell entry
    // (which shares the same `source` value) — see /existing-job-upsell/:id
    // below for that row's own edit route.
    const existing = get('SELECT * FROM sales WHERE id = ? AND source = ? AND is_upsell = 0', [req.params.id, 'quote_approved_later']);
    if (!existing) return res.status(404).json({ error: 'Entry not found.' });
    const b = req.body || {};
    // Editing is never blocked by the "must match" or "both required" rules
    // that only apply to creation — this is exactly how a legacy record
    // (New Job Number blank) picks one up later without disturbing its
    // existing link (job_id is never touched here, on create or edit).
    if (b.newJobNumber !== undefined && String(b.newJobNumber).trim()) {
      const dupeNewJn = findDuplicateNewJobNumber(b.newJobNumber, req.params.id);
      if (dupeNewJn) {
        return res.status(400).json({
          error: `New Job Number ${b.newJobNumber} is already used on another Quote Approved Later entry (Original JN ${dupeNewJn.job_number}). Each New Job Number can only be used once.`,
        });
      }
    }
    // Follow-on approved quotes: the Original Job Number is part of the
    // chain and only changes through "Correct follow-on link"; an earlier
    // sale's New Job Number can't change while a follow-on depends on it.
    if (existing.follows_sale_id && b.jobNumber !== undefined && normKey(b.jobNumber) !== normKey(existing.job_number)) {
      return res.status(400).json({
        error: 'The Original Job Number of a follow-on approved quote can only be changed with "Correct follow-on link". Nothing was changed.',
      });
    }
    if (b.newJobNumber !== undefined && normKey(b.newJobNumber) !== normKey(existing.new_job_number)) {
      const dependents = followersOf(existing.id);
      if (dependents.length) {
        return res.status(400).json({
          error: `Follow-on sale${dependents.length > 1 ? 's' : ''} ${dependents
            .map((d) => `#${d.id} (JN ${d.new_job_number || '—'})`)
            .join(', ')} depend${dependents.length > 1 ? '' : 's'} on New Job Number ${existing.new_job_number}. Correct ${
            dependents.length > 1 ? 'their' : 'its'
          } follow-on link first. Nothing was changed.`,
        });
      }
    }
    const next = {
      job_number: b.jobNumber ?? existing.job_number,
      new_job_number: b.newJobNumber ?? existing.new_job_number,
      // Credited Technician is only mandatory on creation — an edit that
      // clears it (e.g. a select reset to blank) would otherwise silently
      // save null, which is exactly how a "Converted Later" entry could end
      // up with no technician assigned despite that rule. Falling back to
      // the original job's own (always-present) technician — never a guess,
      // and never applied when an explicit value is given — means this can
      // no longer happen.
      credited_technician_id: mergeId(b.creditedTechnicianId, existing.credited_technician_id) || originalJobTechnicianId(existing.job_id) ||
        // A follow-on has no job: keep its own credited technician.
        (existing.follows_sale_id ? existing.credited_technician_id : null),
      trade_id: mergeId(b.tradeId, existing.trade_id),
      job_type_id: mergeId(b.jobTypeId, existing.job_type_id),
      invoice_number: b.invoiceNumber ?? existing.invoice_number,
      invoice_date: b.invoiceDate ?? existing.invoice_date,
      sale_value_ex_gst: b.saleValueExGst !== undefined ? Number(b.saleValueExGst) || 0 : existing.sale_value_ex_gst,
      comments: b.comments ?? existing.comments,
      // A deliberately saved Suburb here is authoritative for this entry in
      // reporting (see reports.js's resolveSuburb) — editable the same way
      // as every other field, and this never touches the original job's own
      // Suburb.
      suburb: b.suburb ?? existing.suburb,
    };
    const dateLogged = b.dateLogged ?? existing.date_logged;
    next.date_logged = dateLogged;

    // Changing the Original Job Number moves this sale to that job: it must
    // match an active job (the same rule as on creation), the conversion
    // this sale gave the old job is removed, and the new job is marked
    // "Converted later" only if it's an unconverted Qualified No Sale
    // knock-back. Follow-ups are never closed or reopened here — staff are
    // told about any that may need attention instead. All in one
    // transaction; a refusal changes nothing.
    const jnChanged = normKey(next.job_number) !== normKey(existing.job_number);
    const newJob = jnChanged ? findOriginalJob(next.job_number) : null;
    if (jnChanged && !newJob) {
      return res.status(400).json({
        error: `No active job found for Original Job Number ${next.job_number}. A Quote Approved Later entry must reference a Job Number already logged as a New Job entry. Nothing was changed.`,
      });
    }
    next.job_id = jnChanged ? newJob.id : existing.job_id;
    const notices = [];

    transaction(() => {
    run(
      `UPDATE sales SET job_id=?, job_number=?, new_job_number=?, date_logged=?, credited_technician_id=?, trade_id=?, job_type_id=?, invoice_number=?, invoice_date=?,
        sale_value_ex_gst=?, comments=?, suburb=?, updated_at=datetime('now') WHERE id=?`,
      [
        next.job_id,
        next.job_number,
        next.new_job_number,
        dateLogged,
        next.credited_technician_id,
        next.trade_id,
        next.job_type_id,
        next.invoice_number,
        next.invoice_date,
        next.sale_value_ex_gst,
        next.comments,
        next.suburb,
        req.params.id,
      ]
    );
    recordAudit({ entityType: 'sale', entityId: Number(req.params.id), before: existing, after: next, fields: [...SALE_TRACKED_FIELDS, 'job_id'], userId: req.user.id });

    if (jnChanged) {
      const oldConverted = get('SELECT * FROM jobs WHERE converted_by_sale_id = ?', [existing.id]);
      if (oldConverted) {
        run("UPDATE jobs SET converted_later = 0, converted_by_sale_id = NULL, updated_at = datetime('now') WHERE id = ?", [oldConverted.id]);
        recordAudit({
          entityType: 'job',
          entityId: oldConverted.id,
          before: { knockback: 'Converted (quote approved later)', converted_by_sale: existing.id },
          after: { knockback: 'Yes', converted_by_sale: null },
          fields: ['knockback', 'converted_by_sale'],
          userId: req.user.id,
        });
        notices.push(`JN ${oldConverted.job_number} is no longer marked "Converted later" by this sale.`);
      }
      const flip = existing.archived ? null : findConvertibleKnockback(next.job_number);
      if (flip) {
        run("UPDATE jobs SET converted_later = 1, converted_by_sale_id = ?, updated_at = datetime('now') WHERE id = ?", [existing.id, flip.id]);
        recordAudit({
          entityType: 'job',
          entityId: flip.id,
          before: { knockback: 'Yes', converted_by_sale: null },
          after: { knockback: 'Converted (quote approved later)', converted_by_sale: existing.id },
          fields: ['knockback', 'converted_by_sale'],
          userId: req.user.id,
        });
        notices.push(`JN ${flip.job_number} is now marked "Converted later" by this sale.`);
      }
      if (get('SELECT 1 FROM follow_ups WHERE closed_by_sale_id = ?', [existing.id])) {
        notices.push('A follow-up this sale closed on the old job stays closed — reopen it from Follow-ups if needed.');
      }
      if (findActiveFollowUpForJob(newJob.id)) notices.push(`JN ${newJob.job_number} has an open follow-up, which hasn't been changed.`);
    }
    });

    res.json({
      ...saleToEntry(saleRow(req.params.id)),
      originalKnockbackJobId: findJobConvertedBySale(req.params.id)?.id ?? null,
      notice: notices.length ? notices.join(' ') : undefined,
    });
  });

  // ---- Correct follow-on link (Admin and Staff only) ----
  // Two steps, like Archive: /preview shows the current link and the
  // proposed replacement (with the chain before and after) and a token;
  // /apply with that token, and a required reason, changes only the link and
  // the Original Job Number, in one transaction, and adds history entries to
  // all three sales. Never changes value, technician or any other field.
  //   body: { jobNumber (the correct earlier approved Job Number), reason, token }
  const officeOnly = (req, res, next) =>
    req.user && (req.user.role === 'admin' || req.user.role === 'staff')
      ? next()
      : res.status(403).json({ error: 'Only Admin and Staff accounts can correct a follow-on link.' });
  const followOnHandle = (fn) => (req, res) => {
    try {
      res.json(fn(req.body || {}, req));
    } catch (err) {
      if (err instanceof FollowOnError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  };
  router.post(
    '/quote-approved-later/:id/follow-on-link/preview',
    officeOnly,
    followOnHandle((b, req) => previewFollowOnCorrection(req.params.id, b.jobNumber))
  );
  router.post(
    '/quote-approved-later/:id/follow-on-link/apply',
    officeOnly,
    followOnHandle((b, req) => {
      const result = applyFollowOnCorrection(req.params.id, b.jobNumber, b.reason, b.token, req.user.id);
      return { ...result, entry: saleToEntry(saleRow(req.params.id)) };
    })
  );

  // ---- Existing Job — Upsell ----
  // A different technician adding extra work onto a job's EXISTING invoice —
  // never a new invoice, never a new job. Deliberately its own route rather
  // than a variant of Quote Approved Later above: it must never trigger that
  // flow's "flip a knock-back to converted" behaviour (findConvertibleKnockback
  // is never called below) and must link against an invoice ALREADY on
  // record, not a freely-entered one.
  router.post('/existing-job-upsell', recordItemGuard({ table: null, commentField: 'comments' }), (req, res) => {
    const b = req.body || {};
    // Lets an Upsell reference a job/invoice from before the CRM was in use,
    // which (by definition) has no matching jobs/sales row to find. Set
    // explicitly by the user (a checkbox on the form) rather than inferred
    // from a failed lookup, so a genuine typo on a job that SHOULD match
    // still gets the normal "not found" error instead of silently saving
    // unlinked. See the two "if (!matched... && !predatesCrm)" checks below.
    const predatesCrm = !!b.predatesCrm;
    // Stage 6: on the original job's existing invoice (default), or on a
    // separate invoice / AroFlo Job Number.
    const separate = b.invoiceMode === 'separate';
    const missing = [];
    if (!b.jobNumber || !String(b.jobNumber).trim()) missing.push('Job Number');
    if (!b.invoiceNumber || !String(b.invoiceNumber).trim()) missing.push('Invoice Number');
    // Credited Technician is who actually made the upsell — mandatory on
    // creation (never on edit, matching every other entry type here) so it
    // can never silently fall into an "Unassigned" bucket in reports.
    if (!b.creditedTechnicianId) missing.push('Credited Technician');
    if (missing.length) {
      return res.status(400).json({
        error: `Please complete the following required field${missing.length > 1 ? 's' : ''} before saving: ${missing.join(', ')}.`,
      });
    }
    // Must reference a job that's actually on record — exact Job Number
    // match only, same rule as Quote Approved Later above. Skipped only when
    // predatesCrm is set, in which case matchedJob stays null and the sale
    // below is saved with job_id = NULL — a plain text reference, never
    // linked to (or counted as) a Total/Qualified Job, same principle as
    // call_backs.job_id already being nullable for a Call Back logged before
    // its own original job is on record.
    const matchedJob = findOriginalJob(b.jobNumber);
    if (!matchedJob && !predatesCrm) {
      return res.status(400).json({
        error: `No existing job found for Job Number ${b.jobNumber}. "Existing Job — Upsell" must reference a Job Number that was already logged as a New Job entry. If this job predates the CRM, tick "This job predates the CRM" below.`,
      });
    }
    // Must reference an invoice that's actually on record for that job — an
    // Upsell adds value onto an EXISTING invoice, never a new one. Excludes
    // other Upsell rows (see findSaleForInvoice): it must link to the
    // genuine original sale, not another upsell that happens to share the
    // same invoice number. Skipped only when predatesCrm is set, for the
    // same reason as above.
    if (separate) {
      const problem = separateInvoiceProblem(b.invoiceNumber);
      if (problem) return res.status(400).json({ error: problem });
    }
    const matchedSale = separate ? null : findSaleForInvoice(b.jobNumber, b.invoiceNumber);
    if (!matchedSale && !predatesCrm && !separate) {
      return res.status(400).json({
        error: `No existing invoice ${b.invoiceNumber} found for Job Number ${b.jobNumber}. "Existing Job — Upsell" must reference an invoice that's already on record for that job. If this job predates the CRM, tick "This job predates the CRM" below.`,
      });
    }
    // With no matched job to auto-populate Trade from (see saleValues
    // below), and no matched sale to auto-populate Invoice Date from, both
    // become directly-required inputs instead — never silently saved blank.
    if (!matchedJob || separate) {
      const missing2 = [];
      if (!matchedJob && !b.tradeId) missing2.push('Trade');
      if (!b.invoiceDate) missing2.push('Invoice Date');
      if (missing2.length) {
        return res.status(400).json({
          error: `Please complete the following required field${missing2.length > 1 ? 's' : ''} before saving: ${missing2.join(', ')}.`,
        });
      }
    }
    // Duplicate protection: the exact same upsell (same job, same invoice,
    // same technician) accidentally entered twice. A different technician,
    // or the same technician on a different invoice/date for this job, is
    // never blocked by this.
    const dupeUpsell = findDuplicateUpsell(b.jobNumber, b.invoiceNumber, b.creditedTechnicianId);
    if (dupeUpsell) {
      return res.status(400).json({
        error: `${b.creditedTechnicianId == dupeUpsell.credited_technician_id ? 'This technician' : 'A technician'} already has an Upsell logged for invoice ${b.invoiceNumber} on Job Number ${b.jobNumber}.`,
      });
    }

    // Only an Upsell whose original job predates the CRM keeps an Original
    // job's Lead Source; a CRM-linked Upsell always follows its original job.
    const originalLeadSource = matchedJob ? { id: null, name: '' } : originalLeadSourceInput(b.originalLeadSourceId);
    if (originalLeadSource.error) return res.status(400).json({ error: originalLeadSource.error });

    const saleValues = {
      job_number: b.jobNumber || '',
      // Reference only (never linked, never attribution): the separate AroFlo
      // Job Number a separate-invoice Upsell was invoiced on.
      new_job_number: separate ? String(b.newJobNumber || '').trim() : '',
      credited_technician_id: b.creditedTechnicianId || null,
      // The original job's Trade, Job Type and Suburb are auto-populated
      // below where possible, but stay editable — an explicit value in the
      // request always wins over the matched job's own value, and none of
      // this ever touches the original job row itself. With no matchedJob
      // (predatesCrm), Trade is already guaranteed present by the check
      // above; Job Type/Suburb simply stay whatever the user entered (or
      // blank — neither is mandatory even for a normal, job-linked Upsell).
      trade_id: b.tradeId || matchedJob?.trade_id || null,
      job_type_id: b.jobTypeId || matchedJob?.job_type_id || null,
      invoice_number: b.invoiceNumber || '',
      // The matched invoice's own date is the sensible default for "relevant
      // invoice date" — still editable in case it needs correcting. With no
      // matchedSale (predatesCrm), Invoice Date is already guaranteed
      // present by the check above.
      invoice_date: b.invoiceDate || matchedSale?.invoice_date || '',
      // The ADDITIONAL upsell value ex GST only — never the full invoice
      // value again (the original sale's own sale_value_ex_gst is never
      // read or added here).
      sale_value_ex_gst: Number(b.saleValueExGst) || 0,
      comments: b.comments || '',
      suburb: b.suburb || matchedJob?.suburb || '',
    };
    const saleId = transaction(() => {
      const { lastInsertRowid } = run(
        `INSERT INTO sales (job_id, job_number, new_job_number, source, is_upsell, date_logged, credited_technician_id, trade_id, job_type_id,
          invoice_number, invoice_date, sale_value_ex_gst, comments, suburb, original_lead_source_id, created_by_user_id)
         VALUES (?, ?, ?, 'quote_approved_later', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          // NULL when this Upsell references a job/invoice that predates the
          // CRM — a plain text reference only (job_number/invoice_number
          // above), never linked to a jobs row, exactly like
          // call_backs.job_id when a Call Back is logged before its own
          // original job is on record.
          matchedJob ? matchedJob.id : null,
          saleValues.job_number,
          saleValues.new_job_number,
          b.dateLogged,
          saleValues.credited_technician_id,
          saleValues.trade_id,
          saleValues.job_type_id,
          saleValues.invoice_number,
          saleValues.invoice_date,
          saleValues.sale_value_ex_gst,
          saleValues.comments,
          saleValues.suburb,
          originalLeadSource.id,
          req.user.id,
        ]
      );
      recordAudit({
        entityType: 'sale',
        entityId: lastInsertRowid,
        before: null,
        after: { ...saleValues, original_lead_source: originalLeadSource.name },
        fields: [...SALE_TRACKED_FIELDS, 'original_lead_source'],
        userId: req.user.id,
      });
      // Deliberately never calls findConvertibleKnockback/flips converted_later
      // here — an Upsell must never count as Converted Later or touch the
      // original job's own knock-back/conversion state in any way.
      return lastInsertRowid;
    });

    res.status(201).json({ entry: saleToEntry(saleRow(saleId)) });
  });

  router.patch('/existing-job-upsell/:id', recordItemGuard({ table: 'sales', commentField: 'comments' }), (req, res) => {
    const existing = get('SELECT * FROM sales WHERE id = ? AND is_upsell = 1', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Entry not found.' });
    const b = req.body || {};
    // Re-checked on edit only when the job/invoice/technician combination is
    // actually changing — the same "must match an existing invoice" /
    // "no duplicate" rules as creation, exactly mirroring how Quote Approved
    // Later's own edit route re-checks its duplicate New Job Number rule
    // above only when that field is actually being changed.
    const nextJobNumber = b.jobNumber ?? existing.job_number;
    const nextInvoiceNumber = b.invoiceNumber ?? existing.invoice_number;
    const nextCreditedTechnicianId = mergeId(b.creditedTechnicianId, existing.credited_technician_id) || originalJobTechnicianId(existing.job_id);
    // Same predatesCrm escape hatch as creation — defaults to whatever this
    // entry already was (a pre-CRM reference has job_id NULL from creation;
    // PATCH never changes job_id) unless the request explicitly overrides it.
    const predatesCrm = b.predatesCrm !== undefined ? !!b.predatesCrm : existing.job_id === null;
    const mode = b.invoiceMode === 'separate' || b.invoiceMode === 'existing' ? b.invoiceMode : upsellInvoiceMode(existing);
    const separate = mode === 'separate';
    const modeChanged = mode !== upsellInvoiceMode(existing);
    if (separate && (b.invoiceNumber !== undefined || modeChanged)) {
      const problem = separateInvoiceProblem(nextInvoiceNumber);
      if (problem) return res.status(400).json({ error: problem });
    }
    if ((b.jobNumber !== undefined || b.invoiceNumber !== undefined || modeChanged) && !predatesCrm && !separate) {
      const matchedSale = findSaleForInvoice(nextJobNumber, nextInvoiceNumber);
      if (!matchedSale) {
        return res.status(400).json({
          error: `No existing invoice ${nextInvoiceNumber} found for Job Number ${nextJobNumber}. "Existing Job — Upsell" must reference an invoice that's already on record for that job.`,
        });
      }
    }
    if (b.jobNumber !== undefined || b.invoiceNumber !== undefined || b.creditedTechnicianId !== undefined) {
      const dupeUpsell = findDuplicateUpsell(nextJobNumber, nextInvoiceNumber, nextCreditedTechnicianId, req.params.id);
      if (dupeUpsell) {
        return res.status(400).json({
          error: `${nextCreditedTechnicianId == dupeUpsell.credited_technician_id ? 'This technician' : 'A technician'} already has an Upsell logged for invoice ${nextInvoiceNumber} on Job Number ${nextJobNumber}.`,
        });
      }
    }
    const next = {
      job_number: nextJobNumber,
      new_job_number: separate ? String(b.newJobNumber ?? existing.new_job_number ?? '').trim() : '',
      // Same fallback as Quote Approved Later's own edit route — an edit
      // that clears Credited Technician falls back to the original job's
      // technician, never silently saving null.
      credited_technician_id: nextCreditedTechnicianId,
      trade_id: mergeId(b.tradeId, existing.trade_id),
      job_type_id: mergeId(b.jobTypeId, existing.job_type_id),
      invoice_number: nextInvoiceNumber,
      invoice_date: b.invoiceDate ?? existing.invoice_date,
      sale_value_ex_gst: b.saleValueExGst !== undefined ? Number(b.saleValueExGst) || 0 : existing.sale_value_ex_gst,
      comments: b.comments ?? existing.comments,
      suburb: b.suburb ?? existing.suburb,
    };
    // Original job's Lead Source: only on an Upsell whose original job
    // predates the CRM (job_id NULL — PATCH never changes job_id). Always
    // cleared on a CRM-linked Upsell, which follows its original job.
    let originalLeadSource = { id: null, name: '' };
    if (existing.job_id === null) {
      originalLeadSource =
        b.originalLeadSourceId !== undefined
          ? originalLeadSourceInput(b.originalLeadSourceId)
          : { id: existing.original_lead_source_id || null, name: leadSourceName(existing.original_lead_source_id) };
      if (originalLeadSource.error) return res.status(400).json({ error: originalLeadSource.error });
    }
    next.original_lead_source_id = originalLeadSource.id;
    const dateLogged = b.dateLogged ?? existing.date_logged;
    run(
      `UPDATE sales SET job_number=?, new_job_number=?, date_logged=?, credited_technician_id=?, trade_id=?, job_type_id=?, invoice_number=?, invoice_date=?,
        sale_value_ex_gst=?, comments=?, suburb=?, original_lead_source_id=?, updated_at=datetime('now') WHERE id=?`,
      [
        next.job_number,
        next.new_job_number,
        dateLogged,
        next.credited_technician_id,
        next.trade_id,
        next.job_type_id,
        next.invoice_number,
        next.invoice_date,
        next.sale_value_ex_gst,
        next.comments,
        next.suburb,
        next.original_lead_source_id,
        req.params.id,
      ]
    );
    recordAudit({
      entityType: 'sale',
      entityId: Number(req.params.id),
      before: { ...existing, original_lead_source: leadSourceName(existing.original_lead_source_id) },
      // date_logged isn't part of `next` here, so it's added for the
      // comparison — otherwise every edit logged "Date logged → (blank)".
      after: { ...next, date_logged: dateLogged, original_lead_source: originalLeadSource.name },
      fields: [...SALE_TRACKED_FIELDS, 'original_lead_source'],
      userId: req.user.id,
    });
    res.json(saleToEntry(saleRow(req.params.id)));
  });

  // ---- Call Back ----
  router.post('/call-backs', recordItemGuard({ table: null, commentField: 'comments' }), (req, res) => {
    const b = req.body || {};
    if (!b.jobNumber || !String(b.jobNumber).trim()) {
      return res.status(400).json({ error: 'Please enter the Original Job Number before saving.' });
    }
    // Attending Technician and Credited Technician are both mandatory on
    // creation (never on edit, so a legacy entry saved before this check
    // existed can still be edited) — Credited Technician in particular is
    // what every Technician & Sales report figure counts this entry
    // towards, and leaving it blank is exactly how a call back could
    // silently fall into an "Unassigned" bucket in reports.
    const missing = [];
    if (!b.technicianId) missing.push('Attending Technician');
    if (!b.creditedTechnicianId) missing.push('Credited Technician');
    if (missing.length) {
      return res.status(400).json({
        error: `Please complete the following required field${missing.length > 1 ? 's' : ''} before saving: ${missing.join(', ')}.`,
      });
    }
    if (!isTechnicianActive(b.technicianId)) {
      return res.status(400).json({ error: 'This technician has been deactivated and cannot be assigned to a new call back.' });
    }
    // The New Callback Job Number is optional even on creation (the callback
    // may be logged before it's actually booked), but once given, each one
    // must still be its own — scoped strictly to call_backs.new_job_number
    // (see findDuplicateCallBackJobNumber), so this can never be tripped by
    // the Original Job Number it's linked against.
    if (b.newJobNumber && String(b.newJobNumber).trim()) {
      const dupe = findDuplicateCallBackJobNumber(b.newJobNumber);
      if (dupe) {
        return res.status(400).json({
          error: `New Callback Job Number ${b.newJobNumber} is already used on another Call Back (Original JN ${dupe.job_number}). Each New Callback Job Number can only be used once.`,
        });
      }
    }
    const matchedJob = findOriginalJob(b.jobNumber);
    // The original job's Trade and Job Type are auto-populated below where
    // possible, but stay editable — an explicit value in the request always
    // wins over the matched job's own value. A Call Back is never blocked
    // for lack of a match, though — unlike Quote Approved Later/Upsell, it
    // isn't required to reference an existing job: it may be logged before
    // that job is even in the system yet (left simply unlinked, job_id NULL,
    // until it is).
    const values = {
      job_number: b.jobNumber || '',
      new_job_number: b.newJobNumber || '',
      attending_technician_id: b.technicianId || null,
      credited_technician_id: b.creditedTechnicianId || null,
      trade_id: b.tradeId || matchedJob?.trade_id || null,
      job_type_id: b.jobTypeId || matchedJob?.job_type_id || null,
      reason_id: b.reasonId || null,
      comments: b.comments || '',
    };
    const { lastInsertRowid } = run(
      `INSERT INTO call_backs (job_id, job_number, new_job_number, visit_date, attending_technician_id, credited_technician_id,
        trade_id, job_type_id, reason_id, comments, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        matchedJob?.id || null,
        values.job_number,
        values.new_job_number,
        b.visitDate,
        values.attending_technician_id,
        values.credited_technician_id,
        values.trade_id,
        values.job_type_id,
        values.reason_id,
        values.comments,
        req.user.id,
      ]
    );
    recordAudit({ entityType: 'call_back', entityId: lastInsertRowid, before: null, after: values, fields: CALL_BACK_TRACKED_FIELDS, userId: req.user.id });
    res.status(201).json({ entry: callBackToEntry(callBackRow(lastInsertRowid)) });
  });

  router.patch('/call-backs/:id', recordItemGuard({ table: 'call_backs', commentField: 'comments' }), (req, res) => {
    const existing = get('SELECT * FROM call_backs WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Entry not found.' });
    const b = req.body || {};
    // Re-checked on edit only when the New Callback Job Number is actually
    // changing — never blocked re-saving a record with its own unchanged
    // value — exactly mirroring Quote Approved Later's own New Job Number
    // edit-time check.
    if (b.newJobNumber !== undefined && String(b.newJobNumber).trim()) {
      const dupe = findDuplicateCallBackJobNumber(b.newJobNumber, req.params.id);
      if (dupe) {
        return res.status(400).json({
          error: `New Callback Job Number ${b.newJobNumber} is already used on another Call Back (Original JN ${dupe.job_number}). Each New Callback Job Number can only be used once.`,
        });
      }
    }
    const attending_technician_id = mergeId(b.technicianId, existing.attending_technician_id);
    const next = {
      job_number: b.jobNumber ?? existing.job_number,
      new_job_number: b.newJobNumber ?? existing.new_job_number,
      attending_technician_id,
      // Same fallback as Quote Approved Later's own edit route — an edit
      // that clears Credited Technician falls back to whoever actually
      // completed the linked original job's work (its own attending
      // technician, or its separate Install Technician when that job says
      // the work was completed on a different day — see
      // originalWorkTechnicianId()), then this same call back's own
      // Attending Technician, which is always present. job_id can
      // legitimately be null, since a Call Back is never required to match
      // an existing job. Never applied when an explicit value is given.
      credited_technician_id:
        mergeId(b.creditedTechnicianId, existing.credited_technician_id) ||
        originalWorkTechnicianId(existing.job_id) ||
        attending_technician_id,
      trade_id: mergeId(b.tradeId, existing.trade_id),
      job_type_id: mergeId(b.jobTypeId, existing.job_type_id),
      reason_id: mergeId(b.reasonId, existing.reason_id),
      comments: b.comments ?? existing.comments,
    };
    const visitDate = b.visitDate ?? existing.visit_date;
    run(
      `UPDATE call_backs SET job_number=?, new_job_number=?, visit_date=?, attending_technician_id=?, credited_technician_id=?,
        trade_id=?, job_type_id=?, reason_id=?, comments=?, updated_at=datetime('now') WHERE id=?`,
      [
        next.job_number,
        next.new_job_number,
        visitDate,
        next.attending_technician_id,
        next.credited_technician_id,
        next.trade_id,
        next.job_type_id,
        next.reason_id,
        next.comments,
        req.params.id,
      ]
    );
    recordAudit({ entityType: 'call_back', entityId: Number(req.params.id), before: existing, after: next, fields: CALL_BACK_TRACKED_FIELDS, userId: req.user.id });
    res.json(callBackToEntry(callBackRow(req.params.id)));
  });

  // ---- Pending Cancellation ----
  // Pending Cancellations are recorded and maintained ONLY on their Calls &
  // Contacts call (Cancellation -> Pending Cancellation) — see routes/calls.js.
  // Technician & Sales shows them read-only, so the same cancellation can never
  // be changed from two forms; these routes refuse every create or edit.
  const PENDING_CANCELLATION_READ_ONLY =
    'Pending Cancellations are recorded and changed only on their Calls & Contacts call (Cancellation → Pending Cancellation). Nothing was changed.';
  router.post('/pending-cancellations', (req, res) => res.status(405).json({ error: PENDING_CANCELLATION_READ_ONLY }));
  router.patch('/pending-cancellations/:id', (req, res) => res.status(405).json({ error: PENDING_CANCELLATION_READ_ONLY }));

  // ---- Archive / delete (generic across the four underlying tables) ----
  // History kept for a permanent delete, per table.
  const DELETION_HISTORY = {
    jobs: { entityType: 'job', fields: JOB_TRACKED_FIELDS },
    sales: { entityType: 'sale', fields: SALE_TRACKED_FIELDS },
    call_backs: { entityType: 'call_back', fields: CALL_BACK_TRACKED_FIELDS },
    pending_cancellations: {
      entityType: 'pending_cancellation',
      fields: ['sale_id', 'job_number', 'date_logged', 'credited_technician_id', 'trade_id', 'reason_id', 'comments'],
    },
  };
  const TABLE_BY_KIND = {
    new_job_no_sale: 'jobs',
    new_job_sale_made: 'jobs',
    quote_approved_later: 'sales',
    existing_job_upsell: 'sales',
    call_back: 'call_backs',
    pending_cancellation: 'pending_cancellations',
  };

  // Archive / unarchive moved to /api/archive (admins only, confirmed plan,
  // linked records, one transaction) — see routes/archive.js.

  router.delete('/entries/:kind/:id', (req, res) => {
    const table = TABLE_BY_KIND[req.params.kind];
    if (!table) return res.status(404).json({ error: 'Unknown entry kind.' });
    // The id must really be this kind of entry — ids overlap between tables
    // and between Sale Made / Quote Approved Later / Upsell sales.
    if (!findEntry(req.params.kind, req.params.id)) return res.status(404).json({ error: 'Entry not found.' });
    // A Pending Cancellation with a linked call is deleted only by deleting
    // (or changing) that call in Calls & Contacts.
    if (req.params.kind === 'pending_cancellation' && pendingCancellationHasCall(req.params.id)) {
      return res.status(405).json({ error: PENDING_CANCELLATION_CALL_ONLY });
    }
    try {
      transaction(() => {
        // Recorded in history first (who, when, what it was) — undone with
        // the delete if the delete itself is refused below.
        const record = get(`SELECT * FROM ${table} WHERE id = ?`, [req.params.id]);
        const { entityType, fields } = DELETION_HISTORY[table];
        recordDeletion({ entityType, entityId: Number(req.params.id), record, fields, userId: req.user.id });
        run(`DELETE FROM ${table} WHERE id = ?`, [req.params.id]);
      });
      res.json({ ok: true });
    } catch (err) {
      // A job/sale that's still linked to another record (a job's own sale,
      // or the sale that converted a knock-back) can't be deleted without
      // also deleting or unlinking that other record — which Delete here has
      // never done, so this always failed. listTechEntries() now computes
      // canDelete so the UI never offers Delete on these; this catch is the
      // backend backstop for a direct API call bypassing that, or any entry
      // whose links changed between page load and this click — either way it
      // must never delete the linked record itself, just refuse cleanly.
      if (String(err.message).includes('FOREIGN KEY constraint failed')) {
        return res.status(409).json({ error: 'This entry has linked sales or job information and cannot be permanently deleted. Please archive it instead.' });
      }
      throw err;
    }
  });

  return router;
}
