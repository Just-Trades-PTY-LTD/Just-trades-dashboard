import { repeatCustomerLeadSource } from './settingsCatalog.js';
import { all } from '../db/index.js';
import { mondayOf, utcToAdelaideDisplay } from '../lib/adelaideTime.js';
import { classifyRating } from '../lib/reviewRating.js';
import { normKey, findOriginalJob } from './lookup.js';
import { getLastEditedInfo } from '../lib/audit.js';
import { cancellationAdjustments } from './pendingCancellation.js';
import { spendInRange } from './marketingSpend.js';

export function pct(a, b) {
  return b ? Math.round((a / b) * 100) : 0;
}

// Inspection Sheet / Option Sheet completion rate: Yes ÷ (Yes + No), with
// "N/A" (the item genuinely didn't apply to that job) and any blank/legacy
// value (the question was never answered at all — every record saved
// before this field existed) excluded from BOTH sides, never counted as a
// silent "No". Neither should ever drag the rate down just for being
// recorded. Returns null — never 0 — when there are no Yes/No records to
// measure at all (all N/A, all blank, or no jobs), so the caller can show
// "—" instead of a misleading 0%.
function yesNoRate(yesCount, noCount) {
  const total = yesCount + noCount;
  return total ? Math.round((yesCount / total) * 100) : null;
}

export function num(v) {
  const n = parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
}

function countBy(list, keyFn) {
  const map = {};
  list.forEach((item) => {
    const k = keyFn(item) || 'Not specified';
    map[k] = (map[k] || 0) + 1;
  });
  return Object.entries(map)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);
}

function inRange(dateStr, from, to) {
  if (!from && !to) return true;
  if (!dateStr) return false;
  const d = dateStr.slice(0, 10);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

// Stored dates are already Adelaide wall-clock calendar dates (see
// lib/adelaideTime.js) — "week" bucketing finds the Monday of that same
// calendar week via pure Y/M/D arithmetic, never a local-time Date getter,
// so it's correct no matter which timezone the server process itself runs
// in (this one runs in UTC).
function bucketKey(dateStr, granularity) {
  const d10 = dateStr.slice(0, 10);
  if (granularity === 'day') return d10;
  if (granularity === 'month') return dateStr.slice(0, 7);
  return mondayOf(d10);
}

// "8:00am – 8:59am" for hour 8, "12:00pm – 12:59pm" for hour 12 (noon),
// "12:00am – 12:59am" for hour 0 (midnight).
function formatHourRange(h) {
  const displayHour = h % 12 === 0 ? 12 : h % 12;
  const ampm = h < 12 ? 'am' : 'pm';
  return `${displayHour}:00${ampm} – ${displayHour}:59${ampm}`;
}

// Groups a calls array into hourly buckets by the hour embedded in call_at
// ("YYYY-MM-DDTHH:mm", already Adelaide wall-clock time — see
// lib/adelaideTime.js — so this is a direct read, not a timezone
// conversion). Only hours that actually have a record are included, sorted
// by hour, so an overnight/weekend chart doesn't imply a fixed business-hours
// window that isn't really there.
function countByHour(list) {
  const map = {};
  list.forEach((c) => {
    const hh = (c.call_at || '').slice(11, 13);
    if (hh.length !== 2) return;
    const h = Number(hh);
    if (Number.isNaN(h)) return;
    map[h] = (map[h] || 0) + 1;
  });
  return Object.keys(map)
    .map(Number)
    .sort((a, b) => a - b)
    .map((h) => ({ hour: h, name: formatHourRange(h), value: map[h] }));
}

// A category value that's blank/null is grouped and displayed as "Not
// specified" everywhere in this file (KPI/chart breakdowns and drill-down
// alike) — this normalizes a raw field to that same label so a drill-down
// request for "Not specified" matches exactly what the chart/table showed.
function catLabel(v) {
  return v || 'Not specified';
}

// A blank value never filters; 'unassigned' means "this field is blank on
// the record" (never excluded, as a real, selectable state); anything else
// is matched by exact (numeric id) equality. Shared by every id-or-blank
// filter below (Lead Source, Cancellation reason, Call-back reason, …) so
// "Unassigned" behaves identically everywhere it's offered.
function matchesIdOrUnassigned(value, selected) {
  if (!selected) return true;
  if (selected === 'unassigned') return !value;
  return Number(value) === Number(selected);
}

function matchesYesNo(value, selected) {
  if (!selected) return true;
  return selected === 'Yes' ? !!value : !value;
}

// ---------------------------------------------------------------------------
// Calls report — one raw fetch, shared by the report's own KPIs/breakdowns
// and by drilldownCalls() below, so a figure and its drill-down can never
// drift apart from each other.
// ---------------------------------------------------------------------------
function fetchCallsRaw({
  from,
  to,
  handledByUserId,
  tradeId,
  jobTypeId,
  leadSourceId,
  jobNumber,
  suburb,
  direction,
  callType,
  booked,
  cancellationType,
  cancellationReasonId,
  callBackReasonId,
  followUpRequired,
  createdByUserId,
  lastEditedByUserId,
  notes,
} = {}) {
  const rows = all(
    `SELECT c.*, u.name AS handled_by_name, tr.name AS trade_name, jt.name AS job_type_name, ls.name AS lead_source_name,
      nbr.name AS not_booked_reason_name, cr.name AS cancellation_reason_name, cbr.name AS call_back_reason_name
     FROM calls c
     LEFT JOIN users u ON u.id = c.handled_by_user_id
     LEFT JOIN trades tr ON tr.id = c.trade_id
     LEFT JOIN job_types jt ON jt.id = c.job_type_id
     LEFT JOIN list_items ls ON ls.id = c.lead_source_id
     LEFT JOIN list_items nbr ON nbr.id = c.not_booked_reason_id
     LEFT JOIN list_items cr ON cr.id = c.cancellation_reason_id
     LEFT JOIN list_items cbr ON cbr.id = c.call_back_reason_id
     WHERE c.archived = 0`
  );
  let filtered = rows.filter(
    (c) =>
      inRange(c.call_at, from, to) &&
      (!handledByUserId || c.handled_by_user_id === Number(handledByUserId)) &&
      (!tradeId || c.trade_id === Number(tradeId)) &&
      (!jobTypeId || c.job_type_id === Number(jobTypeId)) &&
      matchesIdOrUnassigned(c.lead_source_id, leadSourceId) &&
      (!jobNumber || normKey(c.job_number) === normKey(jobNumber)) &&
      (!suburb || normKey(c.suburb) === normKey(suburb)) &&
      (!direction || c.direction === direction) &&
      (!callType || c.call_type === callType) &&
      (!booked || c.booked === booked) &&
      (!cancellationType || c.cancellation_type === cancellationType) &&
      matchesIdOrUnassigned(c.cancellation_reason_id, cancellationReasonId) &&
      matchesIdOrUnassigned(c.call_back_reason_id, callBackReasonId) &&
      matchesYesNo(c.follow_up, followUpRequired) &&
      (!createdByUserId || c.created_by_user_id === Number(createdByUserId)) &&
      (!notes || (c.notes || '').toLowerCase().includes(String(notes).trim().toLowerCase()))
  );
  if (lastEditedByUserId) {
    const lastEdited = getLastEditedInfo(
      'call',
      filtered.map((c) => c.id)
    );
    filtered = filtered.filter((c) => lastEdited[c.id]?.userId === Number(lastEditedByUserId));
  }
  return filtered;
}

export function computeCallsReport(filters = {}) {
  const reportCalls = fetchCallsRaw(filters);

  const leads = reportCalls.filter((c) => c.call_type === 'Lead');
  const booked = leads.filter((c) => c.booked === 'Yes');

  // `direction` (the Contact Method) is NOT NULL at the DB level, and every
  // new call now requires picking one of the five options below before it
  // can be saved — so every call row should already carry one of these five
  // exact values. Rather than assume that, each method is counted by exact
  // match and total is left as reportCalls.length regardless of direction —
  // if a call ever had none of these five values (e.g. a pre-existing
  // record saved before Contact Method existed, or a future value this
  // report doesn't know about yet), the five counts would come up short of
  // total instead of quietly matching it, which is the visible signal that
  // something needs investigating rather than a silent miscount.
  const inboundCalls = reportCalls.filter((c) => c.direction === 'Inbound');
  const outboundCalls = reportCalls.filter((c) => c.direction === 'Outbound');
  const textMessages = reportCalls.filter((c) => c.direction === 'Text Message');
  const emails = reportCalls.filter((c) => c.direction === 'Email');
  const otherContacts = reportCalls.filter((c) => c.direction === 'Other / N/A');
  const quotesApproved = reportCalls.filter((c) => c.call_type === 'Quote approved');
  const callBackRequests = reportCalls.filter((c) => c.call_type === 'Call back');
  const newJobCancellations = reportCalls.filter((c) => c.call_type === 'Cancellation' && c.cancellation_type === 'New Job Cancellation');
  const pendingCancellations = reportCalls.filter((c) => c.call_type === 'Cancellation' && c.cancellation_type === 'Pending Cancellation');

  const kpis = {
    total: reportCalls.length,
    inboundCount: inboundCalls.length,
    outboundCount: outboundCalls.length,
    textMessageCount: textMessages.length,
    emailCount: emails.length,
    otherContactCount: otherContacts.length,
    leadsCount: leads.length,
    bookedCount: booked.length,
    bookingRate: pct(booked.length, leads.length),
    quotesApproved: quotesApproved.length,
    callBackRequests: callBackRequests.length,
    newJobCancellations: newJobCancellations.length,
    // Cancellation rate: New Job Cancellations ÷ Booked leads, both counted by
    // call date in the report's range (the same way as Booking rate).
    cancellationRate: pct(newJobCancellations.length, booked.length),
    pendingCancellations: pendingCancellations.length,
  };

  const byTrade = countBy(reportCalls.filter((c) => c.trade_name), (c) => c.trade_name);
  // Same breakdown, scoped to genuine leads only (call_type === 'Lead', the
  // same population the Leads/Booking rate KPIs already use) — the "Calls by
  // Trade" box's own toggle between "Calls" and "Leads" switches between
  // these two, never a third, separately-defined notion of a lead.
  const leadsByTrade = countBy(leads.filter((c) => c.trade_name), (c) => c.trade_name);
  const bySourcePie = countBy(leads.filter((c) => c.lead_source_name), (c) => c.lead_source_name);

  const stackMap = {};
  leads.filter((c) => c.lead_source_name).forEach((c) => {
    if (!stackMap[c.lead_source_name]) stackMap[c.lead_source_name] = { name: c.lead_source_name, Booked: 0, 'Not booked': 0 };
    if (c.booked === 'Yes') stackMap[c.lead_source_name].Booked += 1;
    else stackMap[c.lead_source_name]['Not booked'] += 1;
  });
  const bySourceStack = Object.values(stackMap);

  const notBookedReasons = countBy(leads.filter((c) => c.booked === 'No'), (c) => c.not_booked_reason_name);
  const newCancelReasons = countBy(newJobCancellations, (c) => c.cancellation_reason_name);
  const pendingCancelReasons = countBy(pendingCancellations, (c) => c.cancellation_reason_name);

  const trendMap = {};
  reportCalls.forEach((c) => {
    const d = (c.call_at || '').slice(0, 10);
    if (d) trendMap[d] = (trendMap[d] || 0) + 1;
  });
  const trend = Object.entries(trendMap)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, count]) => ({ date, count }));

  // Separate from the by-date trend above — this shows volume by hour of
  // day (across the whole selected range), to spot the busiest calling
  // periods, not volume over the date range itself.
  const inboundByHour = countByHour(inboundCalls);

  const staffMap = {};
  reportCalls.forEach((c) => {
    const k = c.handled_by_name || 'Unassigned';
    if (!staffMap[k]) {
      staffMap[k] = { name: k, total: 0, inbound: 0, outbound: 0, textMessage: 0, email: 0, otherContact: 0, leads: 0, booked: 0 };
    }
    staffMap[k].total += 1;
    if (c.direction === 'Inbound') staffMap[k].inbound += 1;
    else if (c.direction === 'Outbound') staffMap[k].outbound += 1;
    else if (c.direction === 'Text Message') staffMap[k].textMessage += 1;
    else if (c.direction === 'Email') staffMap[k].email += 1;
    else if (c.direction === 'Other / N/A') staffMap[k].otherContact += 1;
    if (c.call_type === 'Lead') {
      staffMap[k].leads += 1;
      if (c.booked === 'Yes') staffMap[k].booked += 1;
    }
  });
  const staffPerf = Object.values(staffMap).map((s) => ({ ...s, rate: pct(s.booked, s.leads) }));

  return {
    kpis,
    byTrade,
    leadsByTrade,
    bySourcePie,
    bySourceStack,
    notBookedReasons,
    newCancelReasons,
    pendingCancelReasons,
    trend,
    inboundByHour,
    staffPerf,
    leadsByCategory: computeLeadsByMarketingCategory(leads),
  };
}

// Selects the subset of an (already date/staff-scoped) calls array for one
// named figure — shared between the top-level KPI cards and the "By staff"
// table's per-staff cells, which are the same figures further scoped to one
// staff member. Returns null for an unrecognised field so the caller can
// reject the request instead of silently returning nothing.
function pickCallsSubset(base, field) {
  const leads = base.filter((c) => c.call_type === 'Lead');
  const booked = leads.filter((c) => c.booked === 'Yes');
  switch (field) {
    case 'total':
      return { rows: base, label: 'Total Contacts' };
    case 'inbound':
      return { rows: base.filter((c) => c.direction === 'Inbound'), label: 'Inbound Calls' };
    case 'outbound':
      return { rows: base.filter((c) => c.direction === 'Outbound'), label: 'Outbound Calls' };
    case 'textMessage':
      return { rows: base.filter((c) => c.direction === 'Text Message'), label: 'Text Messages' };
    case 'email':
      return { rows: base.filter((c) => c.direction === 'Email'), label: 'Emails' };
    case 'otherContact':
      return { rows: base.filter((c) => c.direction === 'Other / N/A'), label: 'Other / N/A' };
    case 'leads':
      return { rows: leads, label: 'Leads' };
    case 'nonLeads':
      return { rows: base.filter((c) => c.call_type !== 'Lead'), label: 'Contacts that weren’t leads' };
    case 'booked':
      return { rows: booked, label: 'Booked leads' };
    case 'bookingRate':
      return {
        rows: leads,
        label: 'Booking rate — Leads',
        outcomes: [
          { label: 'Booked', count: booked.length },
          { label: 'Not booked', count: leads.length - booked.length },
        ],
      };
    case 'quotesApproved':
      return { rows: base.filter((c) => c.call_type === 'Quote approved'), label: 'Quotes approved' };
    case 'callBackRequests':
      return { rows: base.filter((c) => c.call_type === 'Call back'), label: 'Call back requests' };
    case 'cancellationRate': {
      const cancelled = base.filter((c) => c.call_type === 'Cancellation' && c.cancellation_type === 'New Job Cancellation');
      return {
        rows: cancelled,
        label: 'Cancellation rate — New Job Cancellations',
        outcomes: [
          { label: 'New Job Cancellations', count: cancelled.length },
          { label: 'Booked leads', count: booked.length },
        ],
      };
    }
    case 'newJobCancellations':
      return {
        rows: base.filter((c) => c.call_type === 'Cancellation' && c.cancellation_type === 'New Job Cancellation'),
        label: 'New Job Cancellations',
      };
    case 'pendingCancellations':
      return {
        rows: base.filter((c) => c.call_type === 'Cancellation' && c.cancellation_type === 'Pending Cancellation'),
        label: 'Pending Cancellations',
      };
    default:
      return null;
  }
}

// Every clickable figure/chart section on the Calls & Contacts report,
// resolved against the exact same filtered rows the report itself computed
// its numbers from. Returns null for a metric this report has no accurate
// record-level answer for.
export function drilldownCalls({ metric, category, segment, staffName, field, ...filters }) {
  const reportCalls = fetchCallsRaw(filters);
  const leads = reportCalls.filter((c) => c.call_type === 'Lead');

  if (metric === 'staff') {
    const base = reportCalls.filter((c) => (c.handled_by_name || 'Unassigned') === staffName);
    const picked = pickCallsSubset(base, field);
    if (!picked) return null;
    return { ...picked, label: `${staffName} — ${picked.label}` };
  }

  if (metric === 'byTrade') {
    return { rows: reportCalls.filter((c) => catLabel(c.trade_name) === category), label: `Calls by trade — ${category}` };
  }
  if (metric === 'leadsByTrade') {
    return { rows: leads.filter((c) => catLabel(c.trade_name) === category), label: `Leads by trade — ${category}` };
  }
  if (metric === 'bySource') {
    return { rows: leads.filter((c) => catLabel(c.lead_source_name) === category), label: `Leads by referral source — ${category}` };
  }
  if (metric === 'bySourceStack') {
    const wantBooked = segment === 'Booked';
    return {
      rows: leads.filter((c) => catLabel(c.lead_source_name) === category && (c.booked === 'Yes') === wantBooked),
      label: `${category} — ${segment}`,
    };
  }
  if (metric === 'notBookedReason') {
    return {
      rows: leads.filter((c) => c.booked === 'No' && catLabel(c.not_booked_reason_name) === category),
      label: `Why leads aren't booking — ${category}`,
    };
  }
  if (metric === 'newCancelReason') {
    return {
      rows: reportCalls.filter(
        (c) => c.call_type === 'Cancellation' && c.cancellation_type === 'New Job Cancellation' && catLabel(c.cancellation_reason_name) === category
      ),
      label: `New Job Cancellation reasons — ${category}`,
    };
  }
  if (metric === 'pendingCancelReason') {
    return {
      rows: reportCalls.filter(
        (c) => c.call_type === 'Cancellation' && c.cancellation_type === 'Pending Cancellation' && catLabel(c.cancellation_reason_name) === category
      ),
      label: `Pending Cancellation reasons — ${category}`,
    };
  }
  if (metric === 'leadsByCategory') {
    return pickLeadsByCategorySubset(leads, category, field);
  }
  if (metric === 'inboundByHour') {
    const hh = String(category).padStart(2, '0');
    const inboundCalls = reportCalls.filter((c) => c.direction === 'Inbound');
    return {
      rows: inboundCalls.filter((c) => (c.call_at || '').slice(11, 13) === hh),
      label: `Inbound Calls by Time of Day — ${formatHourRange(Number(category))}`,
    };
  }

  return pickCallsSubset(reportCalls, metric);
}

// ---------------------------------------------------------------------------
// Leads by Marketing Category (Calls Report) — enquiry and booking
// performance only. Built from this report's own already-filtered Lead calls
// (never a second fetch), each counted under its OWN Lead Source. Never uses
// jobs, attendance, knockbacks, sales or revenue: a booked lead is a
// successful booking whether or not its appointment has happened yet.
// Total Leads / Booked Leads / Lead-to-Booking % reconcile exactly with this
// report's own Leads / Booked / Booking rate cards (same population, same
// booked = 'Yes' rule).
// ---------------------------------------------------------------------------

// Blank/null is shown as "Unassigned" in the marketing breakdowns — distinct
// from catLabel()'s "Not specified" used by the other breakdowns here.
function marketingCategoryLabel(v) {
  return v || 'Unassigned';
}

function leadsCategoryFigures(category, list) {
  const booked = list.filter((c) => c.booked === 'Yes').length;
  return {
    category,
    leads: list.length,
    booked,
    notBooked: list.length - booked,
    leadToBookingPct: pct(booked, list.length),
  };
}

function computeLeadsByMarketingCategory(leads) {
  const groups = new Map();
  leads.forEach((c) => {
    const key = marketingCategoryLabel(c.lead_source_name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  });
  const rows = Array.from(groups.entries())
    .map(([category, list]) => leadsCategoryFigures(category, list))
    .sort((a, b) => b.leads - a.leads || a.category.localeCompare(b.category));
  return { rows, totals: leadsCategoryFigures('Total', leads) };
}

// The exact calls behind one Leads by Marketing Category figure. No
// `category` means the Total row (every category combined).
// Marketing Categories shown as one combined row in the Marketing report's
// "value by source" table (their parts can still be expanded underneath).
// Matched by Lead Source name. A drill-down for the group's name covers all
// of its members.
export const SOURCE_GROUPS = [{ name: 'Google, Online Enquiry & Webchat', members: ['Google', 'Online Enquiry', 'Webchat'] }];
function categoryMatches(category) {
  const group = SOURCE_GROUPS.find((g) => g.name === category);
  return group ? (c) => group.members.includes(c) : (c) => c === category;
}

function pickLeadsByCategorySubset(leads, category, field) {
  const inCat = categoryMatches(category);
  const list = category ? leads.filter((c) => inCat(marketingCategoryLabel(c.lead_source_name))) : leads;
  const label = category || 'All categories';
  const booked = list.filter((c) => c.booked === 'Yes');
  const notBooked = list.filter((c) => c.booked !== 'Yes');
  switch (field) {
    case 'leads':
      return { rows: list, label: `${label} — Total Leads` };
    case 'booked':
      return { rows: booked, label: `${label} — Booked Leads` };
    case 'notBooked':
      return { rows: notBooked, label: `${label} — Leads Not Booked` };
    case 'leadToBookingPct':
      return {
        rows: list,
        label: `${label} — Lead-to-Booking %`,
        outcomes: [
          { label: 'Booked', count: booked.length },
          { label: 'Not booked', count: notBooked.length },
        ],
      };
    default:
      return null;
  }
}

// Groups this report's own (already date/staff/trade/job-type scoped) Lead
// calls by normalized Job Number, for the subset that have one at all (only
// a Booked lead ever carries one). This is the single place "which call is
// THE lead for this Job Number" gets decided, so the report's own figures
// and its drill-down can never attribute a Job Number to two different
// Marketing Categories between them, and a Job Number with several related
// calls is never counted as more than one Booked/Converted lead.
//
// Rule: the earliest active Lead call with that Job Number is authoritative
// — the same precedent already used elsewhere in this CRM for deciding which
// call "owns" a Job Number (see services/lookup.js's findOriginalBookingCall,
// used to auto-fill a job's Suburb). Every other call sharing that Job
// Number still counts toward this report's raw "Leads" total above, but
// never creates a second Booked/Converted entry for the same Job Number.
function groupBookedLeadsByJobNumber(leads) {
  const booked = leads.filter((c) => c.booked === 'Yes' && normKey(c.job_number));
  const groups = new Map();
  booked.forEach((c) => {
    const key = normKey(c.job_number);
    const existing = groups.get(key);
    if (!existing || c.call_at < existing.call_at || (c.call_at === existing.call_at && c.id < existing.id)) {
      groups.set(key, c);
    }
  });
  return groups;
}

// ---------------------------------------------------------------------------
// Technician & sales report
// ---------------------------------------------------------------------------
function matchesTextOrUnassigned(value, selected) {
  if (!selected) return true;
  if (selected === 'unassigned') return !value;
  return value === selected;
}

// Lead calls are read regardless of this report's own date range: whether a
// Job Number traces back to a Lead Source doesn't depend on the period.
// This report's Lead Source filter follows the same final Marketing Category
// attribution as Sales by Marketing Category and Marketing Conversion by
// Category (see marketingAttribution below): a proven callback job/sale is
// Repeat customer, otherwise the earliest booked Lead call's Lead Source,
// otherwise "Unassigned". Built once per report/drill-down call. The Calls
// Report's own Lead Source filter is separate and reads each call's own
// Lead Source.
function matchesLeadSource(row, selected, attribution) {
  if (!selected) return true;
  return matchesIdOrUnassigned(attribution.resolve(row).leadSourceId, selected);
}

// Resolves a sale/upsell/call-back/pending-cancellation row back to the one
// original job its own Job Number points to — reliable because every one of
// these rows already carries that exact Job Number by design (see
// schema.sql's own comments on sales.job_number/call_backs.job_number/
// pending_cancellations.job_number). Memoized per Job Number within one
// report/drill-down call, so a Job Number shared by several rows is only
// ever looked up once.
function makeOriginalJobResolver() {
  const cache = new Map();
  return function resolveOriginalJob(jobNumber) {
    const key = normKey(jobNumber);
    if (!key) return null;
    if (!cache.has(key)) cache.set(key, findOriginalJob(jobNumber));
    return cache.get(key);
  };
}

// Lead Qualification/Sale Made/Knockback status/Converted Later only ever
// describe a JOB — never a sale, upsell, call back or pending cancellation
// in their own right. So a sale/upsell/call-back/pending-cancellation row is
// only included once one of these filters is active by checking its
// ORIGINAL job (never guessed, never left unfiltered just because the row
// itself has no such column) — exactly the propagation the figures/
// percentages built from these arrays depend on to stay meaningful together.
function matchesJobLevelFilters(job, { leadQualification, saleMade, knockback, convertedLater }) {
  if (!leadQualification && !saleMade && !knockback && !convertedLater) return true;
  if (!job) return false;
  return (
    matchesTextOrUnassigned(job.lead, leadQualification) &&
    matchesYesNo(job.had_sale_at_visit, saleMade) &&
    matchesYesNo(job.knockback, knockback) &&
    matchesYesNo(job.converted_later, convertedLater)
  );
}

// Suburb has no column of its own on call_backs/pending_cancellations at
// all; on a sale (Quote Approved Later or Upsell) it's an independently-
// editable copy, auto-filled from the original job at entry time but never
// re-derived afterwards — a deliberately saved value on the row always wins
// (it's the one the staff member actually confirmed), falling back to the
// linked original job's own Suburb only when the row has none recorded, and
// to '' ("Unassigned") when neither is available. A job resolves its own
// Suburb directly; nothing to look up.
function resolveSuburb(row, isJob, resolveOriginalJob) {
  if (isJob) return row.suburb;
  if (row.suburb) return row.suburb;
  const job = resolveOriginalJob(row.job_number);
  return job ? job.suburb : '';
}

function fetchJobsAll({
  from,
  to,
  technicianId,
  tradeId,
  jobTypeId,
  leadQualification,
  leadSourceId,
  saleMade,
  knockback,
  convertedLater,
  suburb,
  jobNumber,
  createdByUserId,
  lastEditedByUserId,
} = {}) {
  const rows = all(
    `SELECT j.*, t.name AS technician_name, tr.name AS trade_name, kr.name AS knockback_reason_name
     FROM jobs j
     LEFT JOIN technicians t ON t.id = j.technician_id
     LEFT JOIN trades tr ON tr.id = j.trade_id
     LEFT JOIN list_items kr ON kr.id = j.knockback_reason_id
     WHERE j.archived = 0`
  );
  const leadSourceAttribution = leadSourceId ? marketingAttribution() : null;
  let filtered = rows.filter(
    (j) =>
      inRange(j.visit_date, from, to) &&
      (!technicianId || j.technician_id === Number(technicianId)) &&
      (!tradeId || j.trade_id === Number(tradeId)) &&
      (!jobTypeId || j.job_type_id === Number(jobTypeId)) &&
      matchesTextOrUnassigned(j.lead, leadQualification) &&
      (!leadSourceAttribution || matchesLeadSource(j, leadSourceId, leadSourceAttribution)) &&
      matchesYesNo(j.had_sale_at_visit, saleMade) &&
      matchesYesNo(j.knockback, knockback) &&
      matchesYesNo(j.converted_later, convertedLater) &&
      (!suburb || normKey(j.suburb) === normKey(suburb)) &&
      (!jobNumber || normKey(j.job_number) === normKey(jobNumber)) &&
      (!createdByUserId || j.created_by_user_id === Number(createdByUserId))
  );
  if (lastEditedByUserId) {
    const lastEdited = getLastEditedInfo(
      'job',
      filtered.map((j) => j.id)
    );
    filtered = filtered.filter((j) => lastEdited[j.id]?.userId === Number(lastEditedByUserId));
  }
  return filtered;
}

// Never includes an Existing Job — Upsell row (is_upsell=1) — an upsell
// deliberately shares its invoice number with the genuine original sale it
// adds to, and this function's own de-dup-by-invoice-number step below would
// otherwise treat the two as duplicates of each other and silently drop one
// (almost always the original sale, since the upsell is logged later and
// this keeps "the most recently logged one"). See fetchUpsellsAll() for the
// entirely separate population Upsells are counted from instead.
// Shared by fetchSalesAll/fetchUpsellsAll/fetchCallBacksAll/
// fetchPendingCancelsAll below — the four job-level filters, Lead Source,
// Suburb and Last Edited By all apply the exact same way to every one of
// these four row types, resolved via the one original job/Job Number each
// row already carries. `isJob` is always false here (jobs apply these
// directly against their own columns in fetchJobsAll instead).
function applyLinkedJobFilters(rows, entityType, { leadQualification, leadSourceId, saleMade, knockback, convertedLater, suburb, lastEditedByUserId }, resolveOriginalJob, leadSourceAttribution) {
  let filtered = rows.filter((r) => {
    if (leadQualification || saleMade || knockback || convertedLater) {
      if (!matchesJobLevelFilters(resolveOriginalJob(r.job_number), { leadQualification, saleMade, knockback, convertedLater })) return false;
    }
    if (leadSourceAttribution && !matchesLeadSource(r, leadSourceId, leadSourceAttribution)) return false;
    if (suburb && normKey(resolveSuburb(r, false, resolveOriginalJob)) !== normKey(suburb)) return false;
    return true;
  });
  if (lastEditedByUserId) {
    const lastEdited = getLastEditedInfo(
      entityType,
      filtered.map((r) => r.id)
    );
    filtered = filtered.filter((r) => lastEdited[r.id]?.userId === Number(lastEditedByUserId));
  }
  return filtered;
}

function fetchSalesAll({
  from,
  to,
  technicianId,
  tradeId,
  jobTypeId,
  leadQualification,
  leadSourceId,
  saleMade,
  knockback,
  convertedLater,
  suburb,
  jobNumber,
  createdByUserId,
  lastEditedByUserId,
} = {}, { includeCancelled = false, adjustments = null } = {}) {
  const rows = all(
    `SELECT s.*, t.name AS credited_technician_name, tr.name AS trade_name
     FROM sales s
     LEFT JOIN technicians t ON t.id = s.credited_technician_id
     LEFT JOIN trades tr ON tr.id = s.trade_id
     WHERE s.archived = 0 AND s.invoice_number != '' AND s.is_upsell = 0
     ORDER BY s.id DESC`
  );
  const filtered = rows.filter(
    (s) =>
      inRange(s.invoice_date, from, to) &&
      (!technicianId || s.credited_technician_id === Number(technicianId)) &&
      (!tradeId || s.trade_id === Number(tradeId)) &&
      (!jobTypeId || s.job_type_id === Number(jobTypeId)) &&
      (!jobNumber || normKey(s.job_number) === normKey(jobNumber)) &&
      (!createdByUserId || s.created_by_user_id === Number(createdByUserId))
  );
  // De-duplicate by invoice number — a duplicate is only ever counted once in
  // reports (HANDOVER §5.3), keeping the most recently logged one.
  const seen = new Set();
  const deduped = [];
  filtered.forEach((s) => {
    const key = (s.invoice_number || '').trim().toLowerCase();
    if (!key || !seen.has(key)) {
      if (key) seen.add(key);
      deduped.push(s);
    }
  });
  // Pending Cancellations (see pendingCancellation.js cancellationAdjustments):
  // an entire-invoice cancellation removes the sale; a part cancellation
  // counts it at its reduced amount. `includeCancelled` keeps the sales as
  // recorded — used only for Converted Later credits, which a cancellation
  // never takes away. Each row keeps its recorded value in recorded_value_ex_gst.
  const adj = includeCancelled ? null : adjustments || cancellationAdjustments();
  const adjusted = adj
    ? deduped
        .filter((s) => !adj.full.has(s.id))
        .map((s) => {
          const p = adj.partial.get(s.id);
          return p ? { ...s, recorded_value_ex_gst: s.sale_value_ex_gst, sale_value_ex_gst: p.reportedValue, part_cancelled: 1 } : s;
        })
    : deduped;
  const resolveOriginalJob = makeOriginalJobResolver();
  const leadSourceAttribution = leadSourceId ? marketingAttribution() : null;
  return applyLinkedJobFilters(
    adjusted,
    'sale',
    { leadQualification, leadSourceId, saleMade, knockback, convertedLater, suburb, lastEditedByUserId },
    resolveOriginalJob,
    leadSourceAttribution
  );
}

// Existing Job — Upsell rows only. Deliberately never de-duplicated by
// invoice number the way fetchSalesAll() is above: an upsell legitimately
// shares its invoice with the original sale (that's the whole point), and
// two different technicians — or the same technician twice, on different
// occasions — can each add a distinct, genuine upsell onto that same
// invoice, so every row here counts, however many happen to share an
// invoice number.
function fetchUpsellsAll({
  from,
  to,
  technicianId,
  tradeId,
  jobTypeId,
  leadQualification,
  leadSourceId,
  saleMade,
  knockback,
  convertedLater,
  suburb,
  jobNumber,
  createdByUserId,
  lastEditedByUserId,
} = {}, { includeCancelled = false, adjustments = null } = {}) {
  const rows = all(
    `SELECT s.*, t.name AS credited_technician_name, tr.name AS trade_name
     FROM sales s
     LEFT JOIN technicians t ON t.id = s.credited_technician_id
     LEFT JOIN trades tr ON tr.id = s.trade_id
     WHERE s.archived = 0 AND s.is_upsell = 1`
  );
  // An Upsell on an invoice that was cancelled in full stops counting too.
  const adj = includeCancelled ? null : adjustments || cancellationAdjustments();
  const filtered = rows.filter(
    (s) =>
      (!adj || !adj.upsellRemoved(s)) &&
      inRange(s.invoice_date, from, to) &&
      (!technicianId || s.credited_technician_id === Number(technicianId)) &&
      (!tradeId || s.trade_id === Number(tradeId)) &&
      (!jobTypeId || s.job_type_id === Number(jobTypeId)) &&
      (!jobNumber || normKey(s.job_number) === normKey(jobNumber)) &&
      (!createdByUserId || s.created_by_user_id === Number(createdByUserId))
  );
  const resolveOriginalJob = makeOriginalJobResolver();
  const leadSourceAttribution = leadSourceId ? marketingAttribution() : null;
  return applyLinkedJobFilters(
    filtered,
    'sale',
    { leadQualification, leadSourceId, saleMade, knockback, convertedLater, suburb, lastEditedByUserId },
    resolveOriginalJob,
    leadSourceAttribution
  );
}

function fetchCallBacksAll({
  from,
  to,
  technicianId,
  tradeId,
  jobTypeId,
  leadQualification,
  leadSourceId,
  saleMade,
  knockback,
  convertedLater,
  suburb,
  jobNumber,
  createdByUserId,
  lastEditedByUserId,
} = {}) {
  const rows = all(
    `SELECT cb.*, ct.name AS credited_technician_name, tr.name AS trade_name
     FROM call_backs cb
     LEFT JOIN technicians ct ON ct.id = cb.credited_technician_id
     LEFT JOIN trades tr ON tr.id = cb.trade_id
     WHERE cb.archived = 0`
  );
  const filtered = rows.filter(
    (c) =>
      inRange(c.visit_date, from, to) &&
      (!technicianId || c.credited_technician_id === Number(technicianId)) &&
      (!tradeId || c.trade_id === Number(tradeId)) &&
      (!jobTypeId || c.job_type_id === Number(jobTypeId)) &&
      (!jobNumber || normKey(c.job_number) === normKey(jobNumber)) &&
      (!createdByUserId || c.created_by_user_id === Number(createdByUserId))
  );
  const resolveOriginalJob = makeOriginalJobResolver();
  const leadSourceAttribution = leadSourceId ? marketingAttribution() : null;
  return applyLinkedJobFilters(
    filtered,
    'call_back',
    { leadQualification, leadSourceId, saleMade, knockback, convertedLater, suburb, lastEditedByUserId },
    resolveOriginalJob,
    leadSourceAttribution
  );
}

// pending_cancellations has no job_type_id column of its own (only
// trade_id) — so when a specific Job Type is selected, `p.job_type_id` is
// simply undefined and never equals Number(jobTypeId), correctly excluding
// every pending cancellation rather than guessing which job type it
// belongs to. With no Job Type filter applied (jobTypeId falsy), every
// pending cancellation is included exactly as before.
function fetchPendingCancelsAll({
  from,
  to,
  technicianId,
  tradeId,
  jobTypeId,
  leadQualification,
  leadSourceId,
  saleMade,
  knockback,
  convertedLater,
  suburb,
  jobNumber,
  createdByUserId,
  lastEditedByUserId,
} = {}) {
  const rows = all(
    `SELECT pc.*, t.name AS credited_technician_name, tr.name AS trade_name
     FROM pending_cancellations pc
     LEFT JOIN technicians t ON t.id = pc.credited_technician_id
     LEFT JOIN trades tr ON tr.id = pc.trade_id
     WHERE pc.archived = 0`
  );
  const filtered = rows.filter(
    (p) =>
      inRange(p.date_logged, from, to) &&
      (!technicianId || p.credited_technician_id === Number(technicianId)) &&
      (!tradeId || p.trade_id === Number(tradeId)) &&
      (!jobTypeId || p.job_type_id === Number(jobTypeId)) &&
      (!jobNumber || normKey(p.job_number) === normKey(jobNumber)) &&
      (!createdByUserId || p.created_by_user_id === Number(createdByUserId))
  );
  const resolveOriginalJob = makeOriginalJobResolver();
  const leadSourceAttribution = leadSourceId ? marketingAttribution() : null;
  return applyLinkedJobFilters(
    filtered,
    'pending_cancellation',
    { leadQualification, leadSourceId, saleMade, knockback, convertedLater, suburb, lastEditedByUserId },
    resolveOriginalJob,
    leadSourceAttribution
  );
}

// Entry Type restricts the whole report to just one record type — every
// other population becomes genuinely empty (not a misleading zero computed
// from an unrelated figure) so the caller can mark those sections "Not
// applicable to this filter" rather than show an unchanged-looking KPI.
const ENTRY_TYPE_POPULATIONS = {
  new_job_no_sale: 'jobsAll',
  new_job_sale_made: 'jobsAll',
  quote_approved_later: 'salesAll',
  existing_job_upsell: 'upsellsAll',
  call_back: 'callBacksAll',
  pending_cancellation: 'pendingCancelsAll',
};

// What Pending Cancellations took off this report's sales figures: sales
// (and their invoice's Upsells) cancelled in full, and the reduction on part
// cancellations. For the report's "Cancelled" line and its drill-down.
function cancellationSummary(salesAll, creditSalesAll, upsellsAll, recordedUpsellsAll) {
  const shown = new Set(salesAll.map((s) => s.id));
  const shownUpsells = new Set(upsellsAll.map((u) => u.id));
  const removed = creditSalesAll.filter((s) => !shown.has(s.id));
  const removedUpsells = recordedUpsellsAll.filter((u) => !shownUpsells.has(u.id));
  const partial = salesAll.filter((s) => s.part_cancelled);
  const sum = (rows, f) => Math.round(rows.reduce((t, r) => t + f(r), 0) * 100) / 100;
  return {
    fullCount: removed.length,
    fullValueExGst: sum(removed, (s) => num(s.sale_value_ex_gst)) + sum(removedUpsells, (u) => num(u.sale_value_ex_gst)),
    partCount: partial.length,
    partReductionExGst: sum(partial, (s) => num(s.recorded_value_ex_gst) - num(s.sale_value_ex_gst)),
  };
}

function fetchTechRaw(filters) {
  const { entryType } = filters;
  const adjustments = cancellationAdjustments();
  const raw = {
    jobsAll: fetchJobsAll(filters),
    salesAll: fetchSalesAll(filters, { adjustments }),
    upsellsAll: fetchUpsellsAll(filters, { adjustments }),
    callBacksAll: fetchCallBacksAll(filters),
    pendingCancelsAll: fetchPendingCancelsAll(filters),
    // Sales as recorded (no cancellation applied): Converted Later credits
    // only — a cancelled approved quote keeps its credit.
    creditSalesAll: fetchSalesAll(filters, { includeCancelled: true }),
    recordedUpsellsAll: fetchUpsellsAll(filters, { includeCancelled: true }),
  };
  if (entryType) {
    const keep = ENTRY_TYPE_POPULATIONS[entryType];
    Object.keys(raw).forEach((key) => {
      if (key !== keep && !(keep === 'salesAll' && key === 'creditSalesAll') && !(keep === 'upsellsAll' && key === 'recordedUpsellsAll')) raw[key] = [];
    });
    if (keep === 'jobsAll') {
      raw.jobsAll = raw.jobsAll.filter((j) => (entryType === 'new_job_sale_made') === !!j.had_sale_at_visit);
    }
  }
  return {
    ...raw,
    cancellationAdjustments: adjustments,
    // null means "every population is in play" (no Entry Type filter active);
    // otherwise the one array key (jobsAll/salesAll/upsellsAll/callBacksAll/
    // pendingCancelsAll) that this report's figures actually reflect — every
    // other key is genuinely empty above, not a filtered-down zero.
    includedPopulations: entryType ? [ENTRY_TYPE_POPULATIONS[entryType]] : null,
  };
}

// Splits an (already scoped) jobs array into the buckets every job-based
// figure and drill-down is built from — a job with neither Qualified nor Not
// Qualified recorded (a legacy record only, since Lead is now required on
// every new "New Job" entry) is deliberately left out of both buckets rather
// than guessed into one.
function splitJobs(jobs) {
  const qualifiedJobs = jobs.filter((j) => j.lead === 'Qualified');
  const unqualifiedJobs = jobs.filter((j) => j.lead === 'Not Qualified');
  // Knock-back/converted-later/conversion are all scoped to qualified jobs
  // only — an unqualified job is never a knock-back and never counted as
  // "converted later", since it was never a genuine sales opportunity.
  const noSale = qualifiedJobs.filter((j) => !j.had_sale_at_visit);
  const saleMade = qualifiedJobs.filter((j) => j.had_sale_at_visit);
  const knockbacks = noSale.filter((j) => !j.converted_later);
  const convertedLater = noSale.filter((j) => j.converted_later);
  return { qualifiedJobs, unqualifiedJobs, noSale, saleMade, knockbacks, convertedLater };
}

// ---------------------------------------------------------------------------
// Converted Later bonus adjustment — report logic only.
//
// This is entirely separate from, and never reads or writes, the permanent
// job-level converted_later/converted_by_sale_id flip used elsewhere in this
// file (that flip is JN-based, has no week boundary and no per-technician
// cap, and permanently changes which bucket a job counts in for every
// report from then on). This adjustment instead computes a week-scoped,
// per-technician "bonus view" fresh from the raw jobs/sales on every report
// run — nothing it computes is stored, and removing it later is just
// deleting this code; no saved record is ever touched.
//
// Rule: each Converted Later sale (an 'quote_approved_later' sale, counted
// by its own invoice/approval date — never the original job's visit date)
// provides one credit against one genuine qualified-no-sale job (an "Actual
// Knockback", counted by its own visit date) for the same technician within
// the same Monday–Sunday week. Unused credits/unoffset knockbacks never
// cross a technician or week boundary in either direction.
function pctPrecise(a, b) {
  if (!b) return 0;
  const raw = (a / b) * 100;
  return Math.min(100, Math.max(0, Math.round(raw * 100) / 100));
}

// A genuine "Actual Knockback": a qualified job that didn't sell at the
// visit — regardless of whether it was ever later flipped by the separate,
// permanent converted_later mechanism, which this adjustment ignores
// entirely.
function genuineKnockbackJobs(jobs) {
  return jobs.filter((j) => j.lead === 'Qualified' && !j.had_sale_at_visit);
}

// Excludes Upsell rows defensively even though fetchSalesAll() already keeps
// them out of whatever `sales` array is normally passed in here — an Upsell
// is never Converted Later and must never contribute a credit, regardless of
// which array this is called with.
// A follow-on approved quote (follows_sale_id set — new work quoted during an
// earlier approved sale's job) is a normal sale under Repeat customer and is
// never a Converted Later credit either (docs/follow-on-approved-quote-design.md).
function quoteApprovedLaterSales(sales) {
  return sales.filter((s) => s.source === 'quote_approved_later' && !s.is_upsell && !s.follows_sale_id);
}

// Buckets genuine qualified-no-sale jobs and quote-approved-later sales by
// (technician name, Monday-of-week) — the only two axes a credit is ever
// allowed to move across. `jobs`/`sales` should already carry any
// technician/trade/date filters the caller wants respected (this never
// re-fetches or re-filters on its own).
function bucketConvertedLaterCredits(jobs, sales) {
  const noSaleQualified = genuineKnockbackJobs(jobs);
  const quoteApprovedLater = quoteApprovedLaterSales(sales);

  const buckets = new Map();
  function bucket(techName, week) {
    const key = `${techName}\u0000${week}`;
    if (!buckets.has(key)) buckets.set(key, { techName, week, knockbackJobs: [], creditSales: [] });
    return buckets.get(key);
  }
  noSaleQualified.forEach((j) => {
    if (!j.visit_date) return;
    bucket(j.technician_name || 'Unassigned', mondayOf(j.visit_date)).knockbackJobs.push(j);
  });
  quoteApprovedLater.forEach((s) => {
    if (!s.invoice_date) return;
    bucket(s.credited_technician_name || 'Unassigned', mondayOf(s.invoice_date)).creditSales.push(s);
  });
  return buckets;
}

// One bucket's outcome: how many of its credits were actually consumed
// (deterministically, oldest invoice first, purely for a stable, explainable
// drill-down — the count is the same regardless of which specific credit is
// picked as "used"), and the resulting adjusted knockback count, floored at
// zero.
function bucketOutcome(b) {
  const actual = b.knockbackJobs.length;
  const credits = b.creditSales.length;
  const used = Math.min(actual, credits);
  const adjusted = Math.max(0, actual - credits);
  const sortedCredits = [...b.creditSales].sort((x, y) => (x.invoice_date || '').localeCompare(y.invoice_date || '') || x.id - y.id);
  return { actual, credits, used, adjusted, usedCredits: sortedCredits.slice(0, used), unusedCredits: sortedCredits.slice(used) };
}

// The four new, additive report figures — see the file-level comment above.
// `jobs`/`sales` are whatever set the caller wants this scoped to (the whole
// company, one technician, one trade, or a specific drill-down's already-
// filtered rows); the per-technician/per-week credit matching happens
// internally regardless of how broad or narrow that scope is.
//
// "Converted Later" is the count of credits actually APPLIED against an
// Actual Knockback (bucketOutcome's `used`) — never the raw count of
// Quote Approved Later sales in scope. A Quote Approved Later entry is also
// legitimately used to add an extra invoice to a job that already had a
// sale (see LogEntry.jsx) — that sale still counts fully in Sales/Value,
// but since there's no Actual Knockback left for it to offset that week, it
// must not inflate "Converted Later" or get subtracted a second time out of
// Adjusted Knockbacks. Using `used` here keeps the displayed "Converted
// Later" figure always consistent with Adjusted Knockbacks = Actual
// Knockbacks − Converted Later (never a mismatch where more credits show as
// "Converted Later" than were actually available to subtract).
function computeConvertedLaterAdjustment(jobs, sales) {
  const buckets = bucketConvertedLaterCredits(jobs, sales);
  let actualKnockbacks = 0;
  let convertedLaterCredits = 0;
  let adjustedKnockbacks = 0;
  buckets.forEach((b) => {
    const o = bucketOutcome(b);
    actualKnockbacks += o.actual;
    convertedLaterCredits += o.used;
    adjustedKnockbacks += o.adjusted;
  });
  const qualifiedCount = jobs.filter((j) => j.lead === 'Qualified').length;
  return {
    actualKnockbacks,
    convertedLaterCredits,
    adjustedKnockbacks,
    bonusConversionRate: pctPrecise(qualifiedCount - adjustedKnockbacks, qualifiedCount),
  };
}

// `upsells` defaults to [] so every existing caller (there were none before
// Upsell existed) keeps working unchanged; every figure below is exactly what
// it always was whenever there are no upsells in scope.
function computeMetrics(jobs, sales, callbacks, pendingCancels, upsells = []) {
  const { qualifiedJobs, unqualifiedJobs, saleMade, knockbacks, convertedLater } = splitJobs(jobs);
  const conversionCount = saleMade.length + convertedLater.length;
  // Original (non-upsell) sales only — this is what Sales (invoices) and
  // Average Sale are both still built from, so neither figure moves just
  // because a different technician upsold onto one of these invoices.
  const originalSaleExGst = sales.reduce((s, x) => s + num(x.sale_value_ex_gst), 0);
  const upsellValueExGst = upsells.reduce((s, x) => s + num(x.sale_value_ex_gst), 0);
  return {
    jobsAttended: jobs.length,
    qualifiedJobs: qualifiedJobs.length,
    unqualifiedJobs: unqualifiedJobs.length,
    knockbacks: knockbacks.length,
    knockbackRate: pct(knockbacks.length, qualifiedJobs.length),
    convertedLaterCount: convertedLater.length,
    conversionRate: pct(conversionCount, qualifiedJobs.length),
    // Sales (invoices) — unaffected by Upsells: an upsell is additional value
    // on an *existing* invoice, never a new one, so it's never counted here.
    sales: sales.length,
    // Value (ex GST) — the technician/trade's total credited revenue,
    // DELIBERATELY including Upsell value: real credited revenue, even
    // though it came from work on a job/invoice that isn't "theirs". See
    // avgSaleExGst below, which excludes it for exactly the opposite reason.
    totalSaleExGst: originalSaleExGst + upsellValueExGst,
    // Average Sale — original (non-upsell) sale value only, divided by
    // qualified jobs only (not total jobs, and not just the jobs that
    // resulted in a sale): a per-technician/per-trade productivity figure
    // scoped to genuine sales opportunities THIS technician/trade actually
    // had. Upsell value is deliberately excluded from the numerator here —
    // including it would inflate this average using revenue earned on a job
    // that was never one of these qualified jobs to begin with.
    avgSaleExGst: qualifiedJobs.length ? originalSaleExGst / qualifiedJobs.length : 0,
    // Upsells — shown as their own figures (see TechReport.jsx), never
    // folded into Sales (invoices) or Average Sale, and never treated as an
    // attended job or a qualified lead.
    upsellsCount: upsells.length,
    upsellValueExGst,
    callBacks: callbacks.length,
    pendingCancellations: pendingCancels.length,
    inspectionRate: yesNoRate(
      jobs.filter((j) => j.inspection_sheet === 'Yes').length,
      jobs.filter((j) => j.inspection_sheet === 'No').length
    ),
    optionRate: yesNoRate(
      jobs.filter((j) => j.option_sheet === 'Yes').length,
      jobs.filter((j) => j.option_sheet === 'No').length
    ),
  };
}

function suburbLabel(v) {
  return v || 'Unassigned';
}

// Groups this report's own (already fully filtered) sales/upsells by the
// suburb of each one's original job — the exact same resolution already
// used by the Suburb filter (see resolveSuburb/makeOriginalJobResolver
// above), so the result can never drift from what that filter would find.
// `totalSalesValueExGst` includes Upsell value (matching company.
// totalSaleExGst exactly, so the sum across every suburb here reconciles
// with that KPI); `salesCount`/`averageSaleValue` are original (non-upsell)
// sales only, matching company.sales/avgSaleExGst's own population — the
// same asymmetry the main report's own Value/Sales figures already have.
function computeRevenueBySuburb(salesAll, upsellsAll) {
  const resolveOriginalJob = makeOriginalJobResolver();
  const byCategory = new Map();
  function bucket(suburb) {
    if (!byCategory.has(suburb)) byCategory.set(suburb, { suburb, totalSalesValueExGst: 0, salesCount: 0 });
    return byCategory.get(suburb);
  }
  salesAll.forEach((s) => {
    const b = bucket(suburbLabel(resolveSuburb(s, false, resolveOriginalJob)));
    b.totalSalesValueExGst += num(s.sale_value_ex_gst);
    b.salesCount += 1;
  });
  upsellsAll.forEach((u) => {
    bucket(suburbLabel(resolveSuburb(u, false, resolveOriginalJob))).totalSalesValueExGst += num(u.sale_value_ex_gst);
  });
  return Array.from(byCategory.values())
    .map((r) => ({ ...r, averageSaleValue: r.salesCount ? r.totalSalesValueExGst / r.salesCount : 0 }))
    .sort((a, b) => b.totalSalesValueExGst - a.totalSalesValueExGst || a.suburb.localeCompare(b.suburb));
}

// ---------------------------------------------------------------------------
// Sales by Marketing Category (Technician & Sales report) — where the sales
// INVOICED in the report's period came from.
//
// - Population: exactly the report's own salesAll (original Sale Made /
//   Quote Approved Later invoices dated in the period, each invoice once —
//   fetchSalesAll()'s de-duplication) and upsellsAll (Upsells dated in the
//   period), with every report filter already applied. So the Total row's
//   Sales (invoices) always equals the Sales (invoices) card and its Total
//   Sales Value always equals the Total sale value (ex GST) card (which
//   includes Upsell value), under every filter.
// - Marketing Category: each sale's Job Number (a Quote Approved Later or
//   Upsell carries the ORIGINAL job's number) -> the earliest booked Lead
//   call with that number (groupBookedLeadsByJobNumber — the same rule as
//   this report's Lead Source filter) -> its Lead Source. No such call:
//   "Unassigned (no booked Lead call)"; a booked call with no Lead Source:
//   "Unassigned".
// - Callback sales: new work sold at a technician callback is attributed to
//   Repeat customer (the customer's original source didn't generate it), but
//   only when the link is proven — see callbackSaleCheck(). The original
//   job and sale keep their own category.
// - Average Invoice Value: original invoice value (no Upsells) ÷ Sales
//   (invoices) — null (shown as a dash) when there are no invoices.
// - Invoice-date only: attended-job outcomes, knockbacks and conversion
//   stay in the visit-date sections of this report and are not mixed in.
// Read-only: nothing here is stored or changes any record.
// ---------------------------------------------------------------------------
export const NO_BOOKED_LEAD_CALL = 'Unassigned (no booked Lead call)';

// The "Repeat customer" Lead Source as it's set up in Settings (falls back to
// the plain label, with no id, if it was ever renamed/removed).
// Found by its id (Settings), so renaming it never splits callbacks from it.
function repeatCustomerItem() {
  const item = repeatCustomerLeadSource();
  return { id: item.id, name: item.name };
}

// The one final Marketing Category attribution, shared by Sales by Marketing
// Category, Marketing Conversion by Category and this report's Lead Source
// filter, so the filter, both tables, their drill-downs and Excel can never
// disagree about where a record came from. In order:
// 1. a Call Back entry's NEW callback Job Number -> Repeat customer;
// 2. the earliest booked Lead call with the Job Number -> its Lead Source
//    ("Unassigned" when that call has no Lead Source);
// 3. a proven callback-call Job Number (see callbackSaleCheck) -> Repeat
//    customer;
// 4. otherwise "Unassigned (no booked Lead call)".
// An Upsell follows its original job instead — see resolveUpsell() below.
// `resolve(row)` returns { category, leadSourceId } — leadSourceId is what
// the Lead Source filter compares (null = "Unassigned"). Works for a job,
// sale, upsell, call back or pending cancellation row. Read-only.
export function marketingAttribution() {
  const leadCalls = groupBookedLeadsByJobNumber(
    all(
      `SELECT c.*, ls.name AS lead_source_name FROM calls c
       LEFT JOIN list_items ls ON ls.id = c.lead_source_id
       WHERE c.archived = 0 AND c.call_type = 'Lead'`
    )
  );
  const callback = callbackSaleCheck();
  const repeat = repeatCustomerItem();
  const repeatResult = { category: repeat.name, leadSourceId: repeat.id };
  const jobsById = new Map(all('SELECT id, job_number, visit_date FROM jobs').map((j) => [j.id, j]));
  const leadSourceNames = new Map(all("SELECT id, name FROM list_items WHERE category = 'lead_source'").map((l) => [l.id, l.name]));
  const bookedLeadCall = (key) => {
    const call = leadCalls.get(key);
    return { category: marketingCategoryLabel(call.lead_source_name), leadSourceId: call.lead_source_id || null };
  };
  // Pending Cancellations linked to a follow-on approved quote follow it.
  const followOnSaleIds = new Set(all('SELECT id FROM sales WHERE follows_sale_id IS NOT NULL').map((r) => r.id));
  function resolveRecord(row) {
    // Follow-on approved quote: always Repeat customer, whatever its Job
    // Number — and so is a Pending Cancellation linked to one.
    if (row.follows_sale_id || (row.sale_id && followOnSaleIds.has(row.sale_id))) return repeatResult;
    const key = normKey(row.job_number);
    if (key && callback.byNewCallbackJn(key)) return repeatResult;
    if (key && leadCalls.has(key)) return bookedLeadCall(key);
    if (key && callback.byCallbackCall(key, row)) return repeatResult;
    return { category: NO_BOOKED_LEAD_CALL, leadSourceId: null };
  }
  // An Upsell never has a Marketing Category of its own — it always follows
  // its original job/customer. Its own invoice (and any separate reference
  // Job Number) only identify and value it; neither is ever read here.
  // 1. linked to a CRM job -> exactly that original job's category;
  // 2. original job predates the CRM -> the original Job Number's booked
  //    Lead call; otherwise its "Original job's Lead Source"; otherwise
  //    Unassigned.
  function resolveUpsell(row) {
    const job = row.job_id ? jobsById.get(row.job_id) : null;
    if (job) return resolveRecord(job);
    const key = normKey(row.job_number);
    if (key && leadCalls.has(key)) return bookedLeadCall(key);
    if (!row.job_id && row.original_lead_source_id && leadSourceNames.has(row.original_lead_source_id)) {
      return { category: marketingCategoryLabel(leadSourceNames.get(row.original_lead_source_id)), leadSourceId: row.original_lead_source_id };
    }
    return { category: NO_BOOKED_LEAD_CALL, leadSourceId: null };
  }
  function resolve(row) {
    return row.is_upsell ? resolveUpsell(row) : resolveRecord(row);
  }
  return { resolve, categoryOf: (row) => resolve(row).category };
}

// Whether a sale was new work sold at a technician callback — proven only
// from what's on record, never guessed:
// 1. its Job Number is a Technician & Sales Call Back entry's NEW callback
//    Job Number (the separate AroFlo job booked for the callback visit,
//    different from that Call Back's original Job Number); or
// 2. its Job Number is on a Calls & Contacts "Call back" call, AND that Job
//    Number has no booked Lead call, AND it isn't any Call Back entry's
//    ORIGINAL Job Number, AND the sale's job was visited (or, without a job,
//    the sale invoiced) on or after that call.
// Anything else — an Upsell or Quote Approved Later on the original Job
// Number, a "Call back" call that recorded the original Job Number, a sale
// with no Job Number — is left to the normal attribution.
function callbackSaleCheck() {
  const callBacks = all('SELECT job_number, new_job_number FROM call_backs WHERE archived = 0');
  const newCallbackJns = new Set(
    callBacks.filter((cb) => normKey(cb.new_job_number) && normKey(cb.new_job_number) !== normKey(cb.job_number)).map((cb) => normKey(cb.new_job_number))
  );
  const originalCallbackJns = new Set(callBacks.map((cb) => normKey(cb.job_number)).filter(Boolean));
  const firstCallbackCall = new Map();
  all("SELECT job_number, call_at FROM calls WHERE archived = 0 AND call_type = 'Call back'").forEach((c) => {
    const key = normKey(c.job_number);
    const day = String(c.call_at || '').slice(0, 10);
    if (key && day && (!firstCallbackCall.has(key) || day < firstCallbackCall.get(key))) firstCallbackCall.set(key, day);
  });
  const visitDateByJobId = new Map(all('SELECT id, visit_date FROM jobs').map((j) => [j.id, j.visit_date]));
  return {
    byNewCallbackJn: (key) => newCallbackJns.has(key),
    // The day the record happened: a sale/upsell's job visit (or, without a
    // job, its invoice date); a job's or call back's visit date; a pending
    // cancellation's logged date.
    byCallbackCall: (key, row) => {
      if (!firstCallbackCall.has(key) || originalCallbackJns.has(key)) return false;
      const day =
        row.invoice_date !== undefined
          ? (row.job_id && visitDateByJobId.get(row.job_id)) || row.invoice_date || ''
          : row.visit_date || row.date_logged || '';
      return !!day && day >= firstCallbackCall.get(key);
    },
  };
}

// Each sale/upsell of the report, tagged with its Marketing Category — the
// single source for the section, its drill-downs and its Excel sheet.
function salesWithMarketingCategory(salesAll, upsellsAll, attribution = marketingAttribution()) {
  const { categoryOf } = attribution;
  return {
    sales: salesAll.map((s) => ({ row: s, category: categoryOf(s) })),
    upsells: upsellsAll.map((u) => ({ row: u, category: categoryOf(u) })),
  };
}

function salesCategoryFigures(category, sales, upsells) {
  const invoiceValue = sales.reduce((sum, x) => sum + num(x.row.sale_value_ex_gst), 0);
  const upsellValue = upsells.reduce((sum, x) => sum + num(x.row.sale_value_ex_gst), 0);
  return {
    category,
    sales: sales.length,
    totalSalesValueExGst: invoiceValue + upsellValue,
    averageInvoiceValue: sales.length ? invoiceValue / sales.length : null,
  };
}

function computeSalesByMarketingCategory(salesAll, upsellsAll) {
  const { sales, upsells } = salesWithMarketingCategory(salesAll, upsellsAll);
  const categories = [...new Set([...sales, ...upsells].map((x) => x.category))];
  const rows = categories
    .map((c) => salesCategoryFigures(c, sales.filter((x) => x.category === c), upsells.filter((x) => x.category === c)))
    .sort((a, b) => b.totalSalesValueExGst - a.totalSalesValueExGst || a.category.localeCompare(b.category));
  return { rows, totals: salesCategoryFigures('Total', sales, upsells) };
}

// The exact records behind one Sales by Marketing Category figure. No
// `category` means the Total row.
//
// ---------------------------------------------------------------------------
// Marketing Conversion by Category (Technician & Sales report) — how the
// jobs ATTENDED in the period converted, by Marketing Category. A separate
// population from Sales by Marketing Category (invoice date): the two are
// never combined.
//
// - Population: exactly the report's own jobsAll (visit date in the period,
//   every report filter applied), so Total Jobs/Qualified Jobs equal the
//   Summary's Jobs Attended/Qualified Jobs.
// - Marketing Category: marketingAttribution() on each job.
// - Sold Jobs = Qualified jobs with Sale Made + Actual Knockbacks offset by
//   an applied Converted Later credit. Adjusted Knockbacks = the remaining
//   Actual Knockbacks. Conversion % = Sold Jobs ÷ Qualified Jobs. So per
//   category Sold + Adjusted Knockbacks = Qualified, and the Total row equals
//   the Summary's Converted Later / Adjusted Knockbacks / Conversion %.
// - Credits: the Summary's own technician/week buckets and the exact
//   credits it applies (bucketConvertedLaterCredits/bucketOutcome — the
//   count per bucket never changes here). Which knockback each applied
//   credit offsets, in order:
//   1. its own linked original job (sales.job_id, or the job it converted),
//      when that job is an Actual Knockback in the same technician/week;
//   2. otherwise the oldest Actual Knockback in that technician/week in the
//      invoice's own Marketing Category;
//   3. otherwise the technician's oldest Actual Knockback that week, in
//      another category — labelled as cross-category, with the real linked
//      job and its category, in the drill-down, the note and Excel.
// Read-only: nothing here is stored or changes any record.
// ---------------------------------------------------------------------------
const OFFSET_STEPS = {
  linked: 'Linked job',
  sameCategory: 'Same category',
  otherCategory: 'Another category',
};

function marketingConversionDetail(jobsAll, salesAll) {
  const attribution = marketingAttribution();
  const categoryOf = (row) => attribution.categoryOf(row);
  const jobsById = new Map(
    all(`SELECT j.*, t.name AS technician_name FROM jobs j LEFT JOIN technicians t ON t.id = j.technician_id`).map((j) => [j.id, j])
  );
  const jobConvertedBySale = new Map();
  jobsById.forEach((j) => {
    if (j.converted_by_sale_id && !jobConvertedBySale.has(j.converted_by_sale_id)) jobConvertedBySale.set(j.converted_by_sale_id, j);
  });
  const linkedJobOf = (sale) => (sale.job_id && jobsById.get(sale.job_id)) || jobConvertedBySale.get(sale.id) || null;
  const jobSummary = (j) => (j ? { id: j.id, jobNumber: String(j.job_number || '').trim(), visitDate: j.visit_date, technician: j.technician_name || '', category: categoryOf(j) } : null);
  const byOldestVisit = (x, y) => (x.visit_date || '').localeCompare(y.visit_date || '') || x.id - y.id;

  const offsets = [];
  bucketConvertedLaterCredits(jobsAll, salesAll).forEach((b) => {
    const { usedCredits } = bucketOutcome(b);
    if (!usedCredits.length) return;
    const pool = [...b.knockbackJobs].sort(byOldestVisit);
    const take = (i) => pool.splice(i, 1)[0];
    const assigned = new Map();
    usedCredits.forEach((s) => {
      const linked = linkedJobOf(s);
      const i = linked ? pool.findIndex((j) => j.id === linked.id) : -1;
      if (i >= 0) assigned.set(s.id, { job: take(i), step: 'linked' });
    });
    usedCredits.forEach((s) => {
      if (assigned.has(s.id)) return;
      const i = pool.findIndex((j) => categoryOf(j) === categoryOf(s));
      if (i >= 0) assigned.set(s.id, { job: take(i), step: 'sameCategory' });
    });
    usedCredits.forEach((s) => {
      if (!assigned.has(s.id) && pool.length) assigned.set(s.id, { job: take(0), step: 'otherCategory' });
    });
    usedCredits.forEach((s) => {
      const a = assigned.get(s.id);
      const linked = linkedJobOf(s);
      const offsetJob = jobSummary(a.job);
      const linkedJob = jobSummary(linked);
      const linkedText = linkedJob ? `linked job JN ${linkedJob.jobNumber} (${linkedJob.category}, visited ${linkedJob.visitDate})` : 'no linked original job';
      const explanation =
        a.step === 'linked'
          ? `Offsets its own linked job JN ${offsetJob.jobNumber} (${offsetJob.category}).`
          : a.step === 'sameCategory'
          ? `${linkedJob ? `The ${linkedText} wasn't eligible that week` : 'No linked original job'} — offsets JN ${offsetJob.jobNumber} in the same category (${offsetJob.category}).`
          : `Cross-category: the ${linkedText} wasn't eligible that week — offsets JN ${offsetJob.jobNumber} (${offsetJob.category}), the technician's oldest eligible knockback that week.`;
      offsets.push({
        saleId: s.id,
        invoiceNumber: s.invoice_number,
        invoiceDate: s.invoice_date,
        jobNumber: s.job_number,
        technician: b.techName,
        week: b.week,
        invoiceCategory: categoryOf(s),
        linkedJob,
        offsetJob,
        step: a.step,
        stepLabel: OFFSET_STEPS[a.step],
        explanation,
      });
    });
  });
  offsets.sort((x, y) => (x.invoiceDate || '').localeCompare(y.invoiceDate || '') || x.saleId - y.saleId);

  const offsetByJobId = new Map(offsets.map((o) => [o.offsetJob.id, o]));
  const taggedJobs = jobsAll.map((j) => {
    const qualified = j.lead === 'Qualified';
    const sold = qualified && (!!j.had_sale_at_visit || offsetByJobId.has(j.id));
    return { job: j, category: categoryOf(j), qualified, sold, adjustedKnockback: qualified && !sold };
  });
  return { taggedJobs, offsets };
}

function conversionCategoryFigures(category, tagged) {
  const qualifiedJobs = tagged.filter((x) => x.qualified).length;
  const soldJobs = tagged.filter((x) => x.sold).length;
  return {
    category,
    totalJobs: tagged.length,
    qualifiedJobs,
    soldJobs,
    adjustedKnockbacks: tagged.filter((x) => x.adjustedKnockback).length,
    conversionRate: pctPrecise(soldJobs, qualifiedJobs),
  };
}

function crossCategoryNote(offsets) {
  const cross = offsets.filter((o) => o.step === 'otherCategory');
  if (!offsets.length) return 'No Converted Later credits were applied in this period.';
  if (!cross.length) {
    return offsets.length === 1
      ? 'The 1 Converted Later credit offset a knockback in its own category — none crossed categories.'
      : `All ${offsets.length} Converted Later credits offset knockbacks in their own category — none crossed categories.`;
  }
  const noLink = cross.filter((o) => !o.linkedJob).length;
  return (
    `${cross.length} of ${offsets.length} Converted Later credit${offsets.length === 1 ? '' : 's'} offset a knockback in another category because ` +
    `${cross.length === 1 ? 'its' : 'their'} linked job wasn't eligible that week.` +
    (noLink ? ` (${noLink} of these had no linked original job.)` : '')
  );
}

function computeMarketingConversionByCategory(jobsAll, salesAll) {
  const { taggedJobs, offsets } = marketingConversionDetail(jobsAll, salesAll);
  const categories = [...new Set(taggedJobs.map((x) => x.category))];
  const rows = categories
    .map((c) => conversionCategoryFigures(c, taggedJobs.filter((x) => x.category === c)))
    .sort((a, b) => b.totalJobs - a.totalJobs || a.category.localeCompare(b.category));
  return {
    rows,
    totals: conversionCategoryFigures('Total', taggedJobs),
    offsets,
    crossCategoryCredits: offsets.filter((o) => o.step === 'otherCategory').length,
    appliedCredits: offsets.length,
    note: crossCategoryNote(offsets),
  };
}

// The exact jobs behind one Marketing Conversion figure (no `category` = the
// Total row). Sold Jobs also returns how each offset knockback was offset.
function pickMarketingConversionSubset(jobsAll, salesAll, category, field) {
  const { taggedJobs, offsets } = marketingConversionDetail(jobsAll, salesAll);
  const inScope = category ? taggedJobs.filter((x) => x.category === category) : taggedJobs;
  const jobKind = (j) => (j.had_sale_at_visit ? 'new_job_sale_made' : 'new_job_no_sale');
  const tag = (list) => list.map((x) => ({ kind: jobKind(x.job), id: x.job.id }));
  const label = category || 'All categories';
  switch (field) {
    case 'totalJobs':
      return { rows: tag(inScope), label: `${label} — Total Jobs` };
    case 'qualifiedJobs':
      return { rows: tag(inScope.filter((x) => x.qualified)), label: `${label} — Qualified Jobs` };
    case 'conversionRate':
      return { rows: tag(inScope.filter((x) => x.qualified)), label: `${label} — Conversion % (of these Qualified Jobs)` };
    case 'soldJobs': {
      const sold = inScope.filter((x) => x.sold);
      const ids = new Set(sold.map((x) => x.job.id));
      const scopedOffsets = offsets.filter((o) => ids.has(o.offsetJob.id));
      return {
        rows: tag(sold),
        label: `${label} — Sold Jobs`,
        outcomes: [
          { label: 'Sale Made at visit', count: sold.length - scopedOffsets.length },
          { label: 'Knockbacks offset by Converted Later', count: scopedOffsets.length },
        ],
        offsets: scopedOffsets,
      };
    }
    case 'adjustedKnockbacks':
      return { rows: tag(inScope.filter((x) => x.adjustedKnockback)), label: `${label} — Adjusted Knockbacks` };
    default:
      return null;
  }
}

function pickSalesByCategorySubset(salesAll, upsellsAll, category, field) {
  const tagged = salesWithMarketingCategory(salesAll, upsellsAll);
  const inCat = categoryMatches(category);
  const inCategory = (list) => (category ? list.filter((x) => inCat(x.category)) : list).map((x) => x.row);
  const sales = inCategory(tagged.sales);
  const upsells = inCategory(tagged.upsells);
  const label = category || 'All categories';
  switch (field) {
    case 'sales':
      return { rows: tagSales(sales), label: `${label} — Sales (invoices)` };
    case 'totalSalesValue':
      return { rows: [...tagSales(sales), ...tagUpsells(upsells)], label: `${label} — Total Sales Value ex GST` };
    case 'averageInvoiceValue':
      return { rows: tagSales(sales), label: `${label} — Average Invoice Value (ex GST)` };
    default:
      return null;
  }
}

export function computeTechReport({ from, to, technicianId, tradeId, jobTypeId, granularity = 'week', ...restFilters } = {}) {
  const filters = { from, to, technicianId, tradeId, jobTypeId, ...restFilters };
  const { jobsAll, salesAll, upsellsAll, callBacksAll, pendingCancelsAll, creditSalesAll, recordedUpsellsAll, includedPopulations } = fetchTechRaw(filters);

  const trades = all('SELECT * FROM trades ORDER BY sort_order');

  const company = {
    ...computeMetrics(jobsAll, salesAll, callBacksAll, pendingCancelsAll, upsellsAll),
    ...computeConvertedLaterAdjustment(jobsAll, creditSalesAll),
    cancellations: cancellationSummary(salesAll, creditSalesAll, upsellsAll, recordedUpsellsAll),
  };

  const byTrade = trades.map((trade) => ({
    trade: trade.name,
    ...computeMetrics(
      jobsAll.filter((j) => j.trade_id === trade.id),
      salesAll.filter((s) => s.trade_id === trade.id),
      callBacksAll.filter((c) => c.trade_id === trade.id),
      pendingCancelsAll.filter((p) => p.trade_id === trade.id),
      upsellsAll.filter((u) => u.trade_id === trade.id)
    ),
  }));

  // The Technician (or Credited Technician) field is mandatory on every entry
  // type, so in ordinary use nothing should ever fall into this bucket — but
  // a record saved before that was enforced can still have a blank one. Such
  // a record must never be silently folded into a normal-looking "Unassigned"
  // row in the By Technician table (which would misleadingly read like a
  // real technician); instead it's counted here and surfaced separately (see
  // missingTechnicianCount / the 'missingTechnician' drill-down) so it can be
  // found and corrected at the source.
  const missingTechnicianCount =
    jobsAll.filter((j) => !j.technician_name).length +
    salesAll.filter((s) => !s.credited_technician_name).length +
    upsellsAll.filter((u) => !u.credited_technician_name).length +
    callBacksAll.filter((c) => !c.credited_technician_name).length +
    pendingCancelsAll.filter((p) => !p.credited_technician_name).length;

  const techNameSet = new Set();
  jobsAll.forEach((j) => j.technician_name && techNameSet.add(j.technician_name));
  salesAll.forEach((s) => s.credited_technician_name && techNameSet.add(s.credited_technician_name));
  // A technician whose only activity in range is an Upsell on someone else's
  // job (no job/sale/call back/pending cancellation of their own) must still
  // appear as their own row in By Technician, so their Upsells/Upsell Value
  // is visible rather than silently absent.
  upsellsAll.forEach((u) => u.credited_technician_name && techNameSet.add(u.credited_technician_name));
  callBacksAll.forEach((c) => c.credited_technician_name && techNameSet.add(c.credited_technician_name));
  pendingCancelsAll.forEach((p) => p.credited_technician_name && techNameSet.add(p.credited_technician_name));

  // Positive Reviews — a genuinely separate, additive figure (see
  // positiveReviewsByTechnicianName's own comment): computed from its own
  // from/to/technicianId filters only, never folded into any job/sale/
  // knockback/conversion figure above, and merged in by name only onto a
  // technician row that already exists here from their job/sale/call-back/
  // upsell activity — a technician with reviews but no such activity in this
  // range simply has no row to attach to and so isn't added as a new one,
  // keeping this table's own row membership exactly as it was before.
  const positiveReviewCounts = positiveReviewsByTechnicianName({ from, to, technicianId });

  const byTechnician = Array.from(techNameSet).map((name) => {
    const techJobs = jobsAll.filter((j) => (j.technician_name || 'Unassigned') === name);
    // A Converted Later sale is scoped to whichever technician it's
    // credited to, not the job's own attending technician — usually the
    // same person, but an explicit override on that sale is respected here
    // exactly as it is everywhere else (see quote-approved-later's
    // creditedTechnicianId). An Upsell works the same way — scoped to
    // whichever technician actually made the upsell, never the original
    // job's own attending technician.
    const techSales = salesAll.filter((s) => (s.credited_technician_name || 'Unassigned') === name);
    const techUpsells = upsellsAll.filter((u) => (u.credited_technician_name || 'Unassigned') === name);
    return {
      name,
      ...computeMetrics(
        techJobs,
        techSales,
        callBacksAll.filter((c) => (c.credited_technician_name || 'Unassigned') === name),
        pendingCancelsAll.filter((p) => (p.credited_technician_name || 'Unassigned') === name),
        techUpsells
      ),
      ...computeConvertedLaterAdjustment(
        techJobs,
        creditSalesAll.filter((s) => (s.credited_technician_name || 'Unassigned') === name)
      ),
      positiveReviewsCount: positiveReviewCounts[name] || 0,
    };
  });

  // Upsell value is folded into each trade's total the same way it is into
  // each technician's own Value (ex GST) above — see computeMetrics().
  const salesByTradePie = trades
    .map((trade) => ({
      name: trade.name,
      value:
        salesAll.filter((s) => s.trade_id === trade.id).reduce((sum, s) => sum + num(s.sale_value_ex_gst), 0) +
        upsellsAll.filter((u) => u.trade_id === trade.id).reduce((sum, u) => sum + num(u.sale_value_ex_gst), 0),
    }))
    .filter((d) => d.value > 0);

  const jobsOppSalesByTrade = trades.map((trade) => ({
    name: trade.name,
    Jobs: jobsAll.filter((j) => j.trade_id === trade.id).length,
    'Qualified leads': jobsAll.filter((j) => j.trade_id === trade.id && j.lead === 'Qualified').length,
    Sales: salesAll.filter((s) => s.trade_id === trade.id).length,
  }));

  const trendMap = {};
  salesAll.forEach((s) => {
    if (!s.invoice_date) return;
    const k = bucketKey(s.invoice_date, granularity);
    if (!trendMap[k]) trendMap[k] = { period: k, value: 0, count: 0 };
    trendMap[k].value += num(s.sale_value_ex_gst);
    trendMap[k].count += 1;
  });
  // Upsell value is added into the same period's value (consistent with
  // Value (ex GST) including it everywhere else), but never into `count` —
  // an upsell is never a new sale/invoice.
  upsellsAll.forEach((u) => {
    if (!u.invoice_date) return;
    const k = bucketKey(u.invoice_date, granularity);
    if (!trendMap[k]) trendMap[k] = { period: k, value: 0, count: 0 };
    trendMap[k].value += num(u.sale_value_ex_gst);
  });
  const trend = Object.values(trendMap).sort((a, b) => a.period.localeCompare(b.period));

  const revenueBySuburb = computeRevenueBySuburb(salesAll, upsellsAll);

  const salesByMarketingCategory = computeSalesByMarketingCategory(salesAll, upsellsAll);
  const marketingConversionByCategory = computeMarketingConversionByCategory(jobsAll, creditSalesAll);

  return {
    company,
    byTrade,
    byTechnician,
    salesByTradePie,
    jobsOppSalesByTrade,
    trend,
    missingTechnicianCount,
    includedPopulations,
    revenueBySuburb,
    salesByMarketingCategory,
    marketingConversionByCategory,
  };
}

// A legacy job saved before Reason for Knockback was ever required — shown
// as this, never guessed at or left to silently vanish from the totals.
const NOT_RECORDED_REASON = 'Not recorded';

// ---------------------------------------------------------------------------
// Knockback Reasons tracker — its own report box, entirely independent of
// the Technician & Sales report's own filters (it carries its own from/to/
// technicianId/tradeId/reasonId, defaulting to the whole company with no
// date restriction). Scoped to the exact same "genuine Actual Knockback"
// population as the bonus-adjustment figures above (genuineKnockbackJobs) —
// a qualified job with no sale at the visit, regardless of whether it was
// ever later flipped by the separate, permanent converted_later mechanism
// (see that function's own comment). This is deliberate: the user asked that
// "the original knockback reason" stay attached to the original job "for
// historical reporting" even once its quote is approved later — the
// separate Converted Later sale is never itself a job and so can never
// appear here.
// jobTypeId is optional — only the technician's own My Knockback Reasons
// passes it (the admin tracker never does, so its figures are unchanged).
export function computeKnockbackReasonsReport({ from, to, technicianId, tradeId, jobTypeId, reasonId } = {}) {
  const { jobsAll } = fetchTechRaw({ from, to, technicianId, tradeId, jobTypeId });
  let knockbacks = genuineKnockbackJobs(jobsAll);
  if (reasonId) knockbacks = knockbacks.filter((j) => String(j.knockback_reason_id || '') === String(reasonId));

  const total = knockbacks.length;
  const counts = new Map();
  knockbacks.forEach((j) => {
    const name = j.knockback_reason_name || NOT_RECORDED_REASON;
    counts.set(name, (counts.get(name) || 0) + 1);
  });
  const byReason = Array.from(counts.entries())
    .map(([name, count]) => ({ name, count, percent: pct(count, total) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // The exact original knock-back job records behind the figures above —
  // same population, same filters, so a consumer (e.g. the Excel export)
  // can never drift from what's displayed. Never a Quote Approved Later/
  // Converted Later row: genuineKnockbackJobs() only ever returns jobs.
  const records = knockbacks
    .map((j) => ({
      jobNumber: j.job_number,
      visitDate: j.visit_date,
      technicianName: j.technician_name || '',
      tradeName: j.trade_name || '',
      // "Not recorded" applies only to the knock-back reason itself (an
      // older job saved before it was required) — never guessed at here.
      reasonName: j.knockback_reason_name || NOT_RECORDED_REASON,
    }))
    .sort((a, b) => a.visitDate.localeCompare(b.visitDate) || a.jobNumber.localeCompare(b.jobNumber));

  return { total, byReason, records };
}

function tagRows(list, kind) {
  return list.map((r) => ({ kind, id: r.id }));
}

// A "sale" is one row in the sales table, but it surfaces as two different
// kinds of entry in the Job History log depending on how it was made: a sale
// made at the original visit is folded into that visit's own Job entry
// (kind 'new_job_sale_made', identified by the JOB's id, not the sale row's
// own id) rather than listed separately, while a later "Quote Approved
// Later" sale is its own entry (kind 'quote_approved_later', by its own id).
function tagSales(list) {
  return list.map((s) => (s.source === 'sale_made_at_visit' ? { kind: 'new_job_sale_made', id: s.job_id } : { kind: 'quote_approved_later', id: s.id }));
}

// Existing Job — Upsell rows are always their own entry kind (never folded
// into a job's own entry the way a sale-at-visit is) — see
// routes/techSales.js's saleToEntry().
function tagUpsells(list) {
  return list.map((u) => ({ kind: 'existing_job_upsell', id: u.id }));
}

// Selects the subset of (already date/technician/trade/scope-restricted)
// job/sale/callback/pending-cancellation arrays for one named figure —
// shared between the top-level KPI cards and the "By trade"/"By technician"
// table cells, which are the same figures further scoped to one row.
// Returns { rows: [{kind,id}], label, outcomes? } tagged by source table
// (jobs span two kinds depending on whether a sale was made at the visit),
// or null for an unrecognised field.
function pickTechSubset({ jobs, sales, callbacks, pendingCancels, upsells = [], creditSales = sales }, field) {
  const { qualifiedJobs, unqualifiedJobs, saleMade, knockbacks, convertedLater } = splitJobs(jobs);
  const jobKind = (j) => (j.had_sale_at_visit ? 'new_job_sale_made' : 'new_job_no_sale');
  const tagJobs = (list) => list.map((j) => ({ kind: jobKind(j), id: j.id }));

  switch (field) {
    case 'jobsAttended':
      return { rows: tagJobs(jobs), label: 'Total Jobs' };
    case 'qualifiedJobs':
      return { rows: tagJobs(qualifiedJobs), label: 'Qualified Jobs' };
    case 'unqualifiedJobs':
      return { rows: tagJobs(unqualifiedJobs), label: 'Unqualified Jobs' };
    case 'knockbacks':
      return { rows: tagJobs(knockbacks), label: 'Knockbacks' };
    case 'convertedLaterCount':
      return { rows: tagJobs(convertedLater), label: 'Converted later' };
    case 'sales':
      return { rows: tagSales(sales), label: 'Sales (invoices)' };
    // Value (ex GST) includes Upsell value (see computeMetrics()), so its
    // drill-down shows both the original sales and the upsells that make it
    // up. Average Sale deliberately excludes Upsell value from its own
    // calculation, so its drill-down shows only the original sales it's
    // actually averaging.
    case 'totalSaleExGst':
      return { rows: [...tagSales(sales), ...tagUpsells(upsells)], label: 'Total sale value (ex GST)' };
    case 'avgSaleExGst':
      return { rows: tagSales(sales), label: 'Average sale (ex GST)' };
    case 'upsellsCount':
      return { rows: tagUpsells(upsells), label: 'Upsells' };
    case 'upsellValueExGst':
      return { rows: tagUpsells(upsells), label: 'Upsell value (ex GST)' };
    case 'conversionRate':
      return {
        rows: tagJobs(qualifiedJobs),
        label: 'Conversion rate — Qualified Jobs',
        outcomes: [
          { label: 'Sale made', count: saleMade.length },
          { label: 'Converted later', count: convertedLater.length },
          { label: 'Knockback', count: knockbacks.length },
        ],
      };
    // --- Converted Later bonus adjustment — see the file-level
    // comment above computeConvertedLaterAdjustment(). Derived from the
    // exact same jobs/sales arrays already scoped by this drill-down's own
    // technician/trade filters, so these always match the displayed figure.
    //
    // Both figures below are built by bucketing jobs/sales the same way
    // computeConvertedLaterAdjustment() itself does (bucketConvertedLaterCredits),
    // rather than re-deriving the population a second, slightly different
    // way (e.g. genuineKnockbackJobs(jobs) directly) — a job missing a visit
    // date is silently skipped by the bucketer, so re-deriving independently
    // could show one more/fewer record than the figure it's meant to explain.
    // Bucketing first guarantees this drill-down's row count always equals
    // the displayed number, with no possibility of drift.
    case 'actualKnockbacks': {
      const buckets = bucketConvertedLaterCredits(jobs, creditSales);
      const knockbackJobs = [];
      buckets.forEach((b) => knockbackJobs.push(...b.knockbackJobs));
      return { rows: tagJobs(knockbackJobs), label: 'Actual Knockbacks' };
    }
    case 'convertedLaterCredits': {
      // Only the credits actually applied against an Actual Knockback — see
      // computeConvertedLaterAdjustment(). A Quote Approved Later sale that
      // had no knockback left to offset that week (e.g. a plain extra
      // invoice on an already-sold job) still counts in Sales/Value, but is
      // not "Converted Later" and so is excluded here too, keeping this
      // drill-down's total equal to the displayed figure.
      const buckets = bucketConvertedLaterCredits(jobs, creditSales);
      const usedCreditSales = [];
      buckets.forEach((b) => usedCreditSales.push(...bucketOutcome(b).usedCredits));
      return { rows: tagSales(usedCreditSales), label: 'Converted Later' };
    }
    // Adjusted Knockbacks (Actual Knockbacks − Converted Later) and
    // Conversion % (derived from Adjusted Knockbacks) are purely calculated
    // figures — neither represents its own distinct group of records, so
    // neither has a drill-down. Combining the Actual Knockback jobs and the
    // Converted Later sales into one list here previously produced a row
    // count equal to Actual + Converted Later (never Adjusted, their
    // difference), which was confusing and is why these two are excluded
    // instead of "fixed": there is no single accurate record set behind a
    // subtraction. Falls through to the default (no drill-down) below.
    case 'callBacks':
      return { rows: tagRows(callbacks, 'call_back'), label: 'Call backs' };
    case 'pendingCancellations':
      return { rows: tagRows(pendingCancels, 'pending_cancellation'), label: 'Pending cancellations' };
    // Records saved with no Technician/Credited Technician at all — the
    // Technician field is mandatory everywhere, so this should normally be
    // empty; it exists to surface a pre-existing legacy record for
    // correction rather than let it disappear into a misleading
    // "Unassigned" row in the By Technician table (see computeTechReport's
    // missingTechnicianCount).
    case 'missingTechnician':
      return {
        rows: [
          ...tagJobs(jobs.filter((j) => !j.technician_name)),
          ...tagSales(sales.filter((s) => !s.credited_technician_name)),
          ...tagUpsells(upsells.filter((u) => !u.credited_technician_name)),
          ...tagRows(callbacks.filter((c) => !c.credited_technician_name), 'call_back'),
          ...tagRows(pendingCancels.filter((p) => !p.credited_technician_name), 'pending_cancellation'),
        ],
        label: 'Records with no Technician assigned',
      };
    // N/A (and any blank/legacy "never answered") rows are excluded from the
    // rate itself (see yesNoRate() above), so they must also be excluded
    // here — the drill-down must only ever show the exact Yes/No records the
    // percentage was calculated from, never an N/A row sitting behind it
    // looking like a negative result it was never counted as.
    case 'inspectionRate': {
      const yesJobs = jobs.filter((j) => j.inspection_sheet === 'Yes');
      const noJobs = jobs.filter((j) => j.inspection_sheet === 'No');
      return {
        rows: tagJobs([...yesJobs, ...noJobs]),
        label: 'Inspection sheet completion',
        outcomes: [
          { label: 'Yes', count: yesJobs.length },
          { label: 'No', count: noJobs.length },
        ],
      };
    }
    case 'optionRate': {
      const yesJobs = jobs.filter((j) => j.option_sheet === 'Yes');
      const noJobs = jobs.filter((j) => j.option_sheet === 'No');
      return {
        rows: tagJobs([...yesJobs, ...noJobs]),
        label: 'Option sheet completion',
        outcomes: [
          { label: 'Yes', count: yesJobs.length },
          { label: 'No', count: noJobs.length },
        ],
      };
    }
    default:
      return null;
  }
}

// Every clickable figure/chart section on the Technician & Sales report,
// resolved against the exact same filtered rows the report itself computed
// its numbers from. `scopeTrade`/`scopeTechnician` narrow to one "By trade"/
// "By technician" table row, matching how that row's own figures are
// computed in computeTechReport() above. Returns null for a metric this
// report has no accurate record-level answer for.
export function drilldownTech({ metric, category, series, scopeTrade, scopeTechnician, field, ...filters }) {
  const { jobsAll, salesAll, upsellsAll, callBacksAll, pendingCancelsAll, creditSalesAll, recordedUpsellsAll } = fetchTechRaw(filters);

  if (metric === 'cancelledSales') {
    const shown = new Set(salesAll.map((s) => s.id));
    const shownUpsells = new Set(upsellsAll.map((u) => u.id));
    return {
      rows: [
        ...tagSales(creditSalesAll.filter((s) => !shown.has(s.id))),
        ...tagSales(salesAll.filter((s) => s.part_cancelled)),
        ...tagUpsells(recordedUpsellsAll.filter((u) => !shownUpsells.has(u.id))),
      ],
      label: 'Cancelled sales (Pending Cancellations)',
    };
  }

  if (metric === 'revenueBySuburb') {
    const resolveOriginalJob = makeOriginalJobResolver();
    const matchesCategory = (row) => suburbLabel(resolveSuburb(row, false, resolveOriginalJob)) === category;
    const matchingSales = salesAll.filter(matchesCategory);
    const matchingUpsells = upsellsAll.filter(matchesCategory);
    // Number of Sales / Average Sale Value are built from original (non-
    // Upsell) sales only — same population as Sales (invoices)/Average Sale
    // on the main report — so their drill-down shows only those records.
    // Total Sales Value (ex GST) includes Upsell value, so its drill-down
    // shows both, exactly matching what was summed.
    if (field === 'salesCount' || field === 'averageSaleValue') {
      const labels = { salesCount: 'Number of Sales', averageSaleValue: 'Average Sale Value' };
      return { rows: tagSales(matchingSales), label: `${category} — ${labels[field]}` };
    }
    return {
      rows: [...tagSales(matchingSales), ...tagUpsells(matchingUpsells)],
      label: `${category} — Total Sales Value (ex GST)`,
    };
  }
  if (metric === 'salesByMarketingCategory') {
    return pickSalesByCategorySubset(salesAll, upsellsAll, category, field);
  }
  if (metric === 'marketingConversionByCategory') {
    return pickMarketingConversionSubset(jobsAll, creditSalesAll, category, field);
  }
  if (metric === 'salesByTradePie') {
    // This pie's own dollar value includes Upsell value for this trade (see
    // computeTechReport's salesByTradePie) — its drill-down shows both.
    return {
      rows: [...tagSales(salesAll.filter((s) => s.trade_name === category)), ...tagUpsells(upsellsAll.filter((u) => u.trade_name === category))],
      label: `Sale value by trade — ${category}`,
    };
  }
  if (metric === 'jobsOppSalesByTrade') {
    const jobKind = (j) => (j.had_sale_at_visit ? 'new_job_sale_made' : 'new_job_no_sale');
    if (series === 'Jobs') {
      const list = jobsAll.filter((j) => j.trade_name === category);
      return { rows: list.map((j) => ({ kind: jobKind(j), id: j.id })), label: `${category} — Jobs` };
    }
    if (series === 'Qualified leads') {
      const list = jobsAll.filter((j) => j.trade_name === category && j.lead === 'Qualified');
      return { rows: list.map((j) => ({ kind: jobKind(j), id: j.id })), label: `${category} — Qualified leads` };
    }
    return { rows: tagSales(salesAll.filter((s) => s.trade_name === category)), label: `${category} — Sales` };
  }
  // The Knockback Reasons tracker's own drill-down — note this reads
  // technicianId/tradeId directly from the box's own filters above (already
  // applied by fetchTechRaw), never the Technician & Sales report's, since
  // the two sets of filters are entirely independent. `category` is the
  // clicked reason's exact display name, including "Not recorded".
  if (metric === 'knockbackByReason') {
    const knockbacks = genuineKnockbackJobs(jobsAll).filter((j) => (j.knockback_reason_name || NOT_RECORDED_REASON) === category);
    return { rows: knockbacks.map((j) => ({ kind: 'new_job_no_sale', id: j.id })), label: `Knockback reasons — ${category}` };
  }

  let jobs = jobsAll;
  let sales = salesAll;
  let creditSales = creditSalesAll;
  let upsells = upsellsAll;
  let callbacks = callBacksAll;
  let pendingCancels = pendingCancelsAll;
  let scopeLabel = '';
  if (scopeTrade) {
    jobs = jobs.filter((j) => j.trade_name === scopeTrade);
    sales = sales.filter((s) => s.trade_name === scopeTrade);
    creditSales = creditSales.filter((s) => s.trade_name === scopeTrade);
    upsells = upsells.filter((u) => u.trade_name === scopeTrade);
    callbacks = callbacks.filter((c) => c.trade_name === scopeTrade);
    pendingCancels = pendingCancels.filter((p) => p.trade_name === scopeTrade);
    scopeLabel = `${scopeTrade} — `;
  } else if (scopeTechnician) {
    jobs = jobs.filter((j) => (j.technician_name || 'Unassigned') === scopeTechnician);
    sales = sales.filter((s) => (s.credited_technician_name || 'Unassigned') === scopeTechnician);
    creditSales = creditSales.filter((s) => (s.credited_technician_name || 'Unassigned') === scopeTechnician);
    upsells = upsells.filter((u) => (u.credited_technician_name || 'Unassigned') === scopeTechnician);
    callbacks = callbacks.filter((c) => (c.credited_technician_name || 'Unassigned') === scopeTechnician);
    pendingCancels = pendingCancels.filter((p) => (p.credited_technician_name || 'Unassigned') === scopeTechnician);
    scopeLabel = `${scopeTechnician} — `;
  }

  const picked = pickTechSubset({ jobs, sales, callbacks, pendingCancels, upsells, creditSales }, metric);
  if (!picked) return null;
  return { ...picked, label: `${scopeLabel}${picked.label}` };
}

// ---------------------------------------------------------------------------
// Reviews — a published review (Google, so far) credited to one or more
// technicians without duplicating the review itself: the company total is
// always reviews.length (one entry per review row, however many
// technicians it names); each technician's own total counts how many of
// those reviews name them. Entirely separate from Jobs/Sales/Knockbacks —
// nothing above this point in the file reads the reviews/review_technicians
// tables, and this section never reads calls/jobs/sales — see schema.sql's
// comment on the reviews table. One raw fetch, shared by the Review
// Report's own figures, drilldownReviews() below, and the Technician &
// Sales report's own additive Positive Reviews figure (see
// positiveReviewsByTechnicianName), so none of them can ever drift apart
// from each other.
function fetchReviewsRaw({ from, to, technicianId, rating, ratingClass, reviewLinkSent } = {}) {
  const rows = all(
    `SELECT r.*, cu.name AS created_by_name, lu.name AS last_edited_by_name
     FROM reviews r
     LEFT JOIN users cu ON cu.id = r.created_by_user_id
     LEFT JOIN users lu ON lu.id = r.last_edited_by_user_id`
  );
  const reviewIds = rows.map((r) => r.id);
  const techRows = reviewIds.length
    ? all(
        `SELECT rt.review_id, t.id AS technician_id, t.name AS technician_name
         FROM review_technicians rt JOIN technicians t ON t.id = rt.technician_id
         WHERE rt.review_id IN (${reviewIds.map(() => '?').join(',')})`,
        reviewIds
      )
    : [];
  const techniciansByReview = {};
  techRows.forEach((t) => {
    (techniciansByReview[t.review_id] ||= []).push({ id: t.technician_id, name: t.technician_name });
  });

  return rows
    .map((r) => ({ ...r, classification: classifyRating(r.rating), technicians: techniciansByReview[r.id] || [] }))
    .filter((r) => inRange(r.review_date, from, to))
    .filter((r) => !rating || r.rating === Number(rating))
    .filter((r) => !ratingClass || r.classification === ratingClass)
    .filter((r) => !reviewLinkSent || r.review_link_sent === reviewLinkSent)
    .filter((r) => !technicianId || r.technicians.some((t) => String(t.id) === String(technicianId)));
}

function reviewToDrilldownRow(r) {
  return {
    id: r.id,
    reviewDate: r.review_date,
    rating: r.rating,
    classification: r.classification,
    reviewLinkSent: r.review_link_sent,
    jobNumber: r.job_number,
    notes: r.notes,
    technicians: r.technicians,
    createdByName: r.created_by_name || '',
    lastEditedByName: r.last_edited_by_name || '',
    updatedAt: utcToAdelaideDisplay(r.updated_at),
  };
}

export const NO_TECHNICIAN = 'No technician (unknown)';

export function computeReviewsReport({ from, to, technicianId, rating, ratingClass, reviewLinkSent } = {}) {
  const reviews = fetchReviewsRaw({ from, to, technicianId, rating, ratingClass, reviewLinkSent });

  const total = reviews.length;
  const positive = reviews.filter((r) => r.classification === 'Positive').length;
  const neutral = reviews.filter((r) => r.classification === 'Neutral').length;
  const negative = reviews.filter((r) => r.classification === 'Negative').length;
  const avgRating = total ? Math.round((reviews.reduce((sum, r) => sum + r.rating, 0) / total) * 100) / 100 : 0;
  const linkSentYes = reviews.filter((r) => r.review_link_sent === 'Yes').length;
  const linkSentNo = reviews.filter((r) => r.review_link_sent === 'No').length;

  const byTechnicianMap = {};
  reviews.forEach((r) => {
    r.technicians.forEach((t) => {
      const bucket = (byTechnicianMap[t.name] ||= { name: t.name, total: 0, positive: 0 });
      bucket.total += 1;
      if (r.classification === 'Positive') bucket.positive += 1;
    });
  });
  const byTechnician = Object.values(byTechnicianMap).sort((a, b) => b.total - a.total);
  // Reviews logged without a technician (unknown) still count in the totals,
  // and get their own row so the table adds up.
  const noTech = reviews.filter((r) => !r.technicians.length);
  if (noTech.length) {
    byTechnician.push({ name: NO_TECHNICIAN, total: noTech.length, positive: noTech.filter((r) => r.classification === 'Positive').length });
  }

  return {
    kpis: { total, positive, neutral, negative, avgRating, linkSentYes, linkSentNo },
    byTechnician,
  };
}

export function drilldownReviews({ from, to, technicianId, rating, ratingClass, reviewLinkSent, metric, scopeTechnician }) {
  let reviews = fetchReviewsRaw({ from, to, technicianId, rating, ratingClass, reviewLinkSent });
  if (scopeTechnician === NO_TECHNICIAN) reviews = reviews.filter((r) => !r.technicians.length);
  else if (scopeTechnician) reviews = reviews.filter((r) => r.technicians.some((t) => t.name === scopeTechnician));

  const scopeLabel = scopeTechnician ? `${scopeTechnician} — ` : '';
  switch (metric) {
    case 'total':
      return { rows: reviews.map(reviewToDrilldownRow), label: `${scopeLabel}Total Reviews` };
    // The Technician & Sales report's own Positive Reviews column (see
    // positiveReviewsByTechnicianName) drills down through this same case,
    // always with scopeTechnician set, so it can never show a different
    // population from the figure it explains.
    case 'positive':
    case 'positiveReviewsByTechnician':
      return { rows: reviews.filter((r) => r.classification === 'Positive').map(reviewToDrilldownRow), label: `${scopeLabel}Positive Reviews` };
    case 'neutral':
      return { rows: reviews.filter((r) => r.classification === 'Neutral').map(reviewToDrilldownRow), label: `${scopeLabel}Neutral Reviews` };
    case 'negative':
      return { rows: reviews.filter((r) => r.classification === 'Negative').map(reviewToDrilldownRow), label: `${scopeLabel}Negative Reviews` };
    case 'avgRating':
      return { rows: reviews.map(reviewToDrilldownRow), label: `${scopeLabel}Average Star Rating` };
    case 'reviewsByTechnician':
      return { rows: reviews.map(reviewToDrilldownRow), label: `${scopeLabel}Reviews by Technician` };
    case 'linkSentYes':
      return { rows: reviews.filter((r) => r.review_link_sent === 'Yes').map(reviewToDrilldownRow), label: `${scopeLabel}Review Link Sent — Yes` };
    case 'linkSentNo':
      return { rows: reviews.filter((r) => r.review_link_sent === 'No').map(reviewToDrilldownRow), label: `${scopeLabel}Review Link Sent — No` };
    default:
      return null;
  }
}

// Merged into the Technician & Sales report's own byTechnician rows as a
// genuinely separate, additive figure (see computeTechReport below) — never
// folded into jobsAttended/sales/knockbacks/conversion. Computed from its
// own from/to/technicianId filters only; reviews carry no trade/job type,
// so a Trade/Job Type filter on that report has no effect on this figure,
// exactly as specified.
export function positiveReviewsByTechnicianName({ from, to, technicianId } = {}) {
  const reviews = fetchReviewsRaw({ from, to, technicianId, ratingClass: 'Positive' });
  const counts = {};
  reviews.forEach((r) => {
    r.technicians.forEach((t) => {
      counts[t.name] = (counts[t.name] || 0) + 1;
    });
  });
  return counts;
}

// ---------------------------------------------------------------------------
// Marketing insights (Reports → Marketing, Admin only) — where the money comes
// from, by Marketing Category (Lead Source). Read-only. Built only from this
// file's own populations so every figure matches the other reports:
// - Leads / Booked: the Calls report's Lead calls (call date, same filters).
// - Sales / Sale value: the Jobs & Sales report's sales and upsells (invoice
//   date, same filters), each credited by marketingAttribution() exactly as
//   Sales by Marketing Category is.
// - Spend: marketing_spend, each month shared evenly over its days so a part
//   month counts its part. Spend isn't recorded per trade or job type, so
//   cost figures are left out while a Trade or Job type filter is on.
// Leads and sales are counted in the same period, not followed lead by lead:
// a lead in one month can become a sale the next.
// ---------------------------------------------------------------------------
const OTHER_SOURCES = 'Other sources';
const TREND_SERIES_LIMIT = 7;

function monthsBetween(first, last) {
  const out = [];
  if (!first || !last || first > last) return out;
  let [y, m] = first.split('-').map(Number);
  const [ly, lm] = last.split('-').map(Number);
  while (y < ly || (y === ly && m <= lm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (out.length > 120) break;
  }
  return out;
}

function sourceFigures(category, { leads = [], sales = [], upsells = [], spend = null }) {
  const booked = leads.filter((c) => c.booked === 'Yes').length;
  const invoiceValue = sales.reduce((sum, x) => sum + num(x.sale_value_ex_gst), 0);
  const saleValue = invoiceValue + upsells.reduce((sum, x) => sum + num(x.sale_value_ex_gst), 0);
  const hasSpend = spend !== null && spend !== undefined;
  return {
    category,
    leads: leads.length,
    booked,
    bookingRate: pct(booked, leads.length),
    sales: sales.length,
    saleValue,
    averageSale: sales.length ? invoiceValue / sales.length : null,
    valuePerLead: leads.length ? saleValue / leads.length : null,
    spend: hasSpend ? spend : null,
    costPerLead: hasSpend && leads.length ? spend / leads.length : null,
    costPerSale: hasSpend && sales.length ? spend / sales.length : null,
    returnPerDollar: hasSpend && spend > 0 ? saleValue / spend : null,
  };
}

export function computeMarketingInsights(filters = {}) {
  const { from, to, tradeId, jobTypeId, leadSourceId } = filters;
  const leads = fetchCallsRaw(filters).filter((c) => c.call_type === 'Lead');
  const { salesAll, upsellsAll } = fetchTechRaw(filters);
  const attribution = marketingAttribution();
  const tagged = salesWithMarketingCategory(salesAll, upsellsAll, attribution);
  const leadCategory = (c) => marketingCategoryLabel(c.lead_source_name);

  // Spend, by Lead Source name (= its Marketing Category).
  const spendApplies = !tradeId && !jobTypeId;
  const sourceNames = new Map(all("SELECT id, name FROM list_items WHERE category = 'lead_source'").map((r) => [r.id, r.name]));
  const spendWanted = (id) => !leadSourceId || (leadSourceId !== 'unassigned' && Number(leadSourceId) === id);
  const spendRange = spendInRange(from, to);
  const spendByCategory = new Map();
  if (spendApplies) {
    spendRange.byLeadSourceId.forEach((amount, id) => {
      if (!spendWanted(id) || !sourceNames.has(id)) return;
      const name = sourceNames.get(id);
      spendByCategory.set(name, (spendByCategory.get(name) || 0) + amount);
    });
  }
  const totalSpend = spendApplies ? [...spendByCategory.values()].reduce((a, b) => a + b, 0) : null;
  const anySpendRecorded = spendRange.months.length > 0;

  // 1. Value by source.
  const categories = new Set([
    ...leads.map(leadCategory),
    ...tagged.sales.map((x) => x.category),
    ...tagged.upsells.map((x) => x.category),
    ...spendByCategory.keys(),
  ]);
  const bySource = [...categories]
    .map((cat) =>
      sourceFigures(cat, {
        leads: leads.filter((c) => leadCategory(c) === cat),
        sales: tagged.sales.filter((x) => x.category === cat).map((x) => x.row),
        upsells: tagged.upsells.filter((x) => x.category === cat).map((x) => x.row),
        spend: spendApplies ? spendByCategory.get(cat) ?? null : null,
      })
    )
    .sort((a, b) => b.saleValue - a.saleValue || b.leads - a.leads || a.category.localeCompare(b.category));
  // Combined rows (SOURCE_GROUPS): one row for the group, its sources kept as
  // `parts`. Only when at least two of its sources have figures here.
  const groupedRows = [];
  const usedInGroup = new Set();
  SOURCE_GROUPS.forEach((g) => {
    const parts = bySource.filter((r) => g.members.includes(r.category));
    if (parts.length < 2) return;
    const inGroup = (cat) => g.members.includes(cat);
    const spends = parts.map((r) => r.spend).filter((v) => v !== null);
    const row = sourceFigures(g.name, {
      leads: leads.filter((c) => inGroup(leadCategory(c))),
      sales: tagged.sales.filter((x) => inGroup(x.category)).map((x) => x.row),
      upsells: tagged.upsells.filter((x) => inGroup(x.category)).map((x) => x.row),
      spend: spends.length ? spends.reduce((a, b) => a + b, 0) : null,
    });
    row.parts = parts;
    row.group = true;
    parts.forEach((r) => usedInGroup.add(r.category));
    groupedRows.push(row);
  });
  const bySourceGrouped = [...groupedRows, ...bySource.filter((r) => !usedInGroup.has(r.category))].sort(
    (a, b) => b.saleValue - a.saleValue || b.leads - a.leads || a.category.localeCompare(b.category)
  );
  const bySourceTotals = sourceFigures('Total', { leads, sales: salesAll, upsells: upsellsAll });
  // The Total row's cost figures cover only the sources with spend entered,
  // so free sources (Repeat customer, Word of Mouth…) never make the return
  // look better than it is.
  const paid = bySource.filter((r) => r.spend !== null);
  if (spendApplies && paid.length) {
    const paidLeads = paid.reduce((a, r) => a + r.leads, 0);
    const paidSales = paid.reduce((a, r) => a + r.sales, 0);
    const paidValue = paid.reduce((a, r) => a + r.saleValue, 0);
    Object.assign(bySourceTotals, {
      spend: totalSpend,
      paidSaleValue: paidValue,
      costPerLead: paidLeads ? totalSpend / paidLeads : null,
      costPerSale: paidSales ? totalSpend / paidSales : null,
      returnPerDollar: totalSpend > 0 ? paidValue / totalSpend : null,
    });
  }

  // 2. Month by month.
  const leadMonth = (c) => String(c.call_at || '').slice(0, 7);
  const saleMonth = (r) => String(r.invoice_date || '').slice(0, 7);
  const dataMonths = [...leads.map(leadMonth), ...salesAll.map(saleMonth), ...upsellsAll.map(saleMonth)].filter(Boolean).sort();
  const firstMonth = from ? from.slice(0, 7) : dataMonths[0];
  const lastMonth = to ? to.slice(0, 7) : dataMonths[dataMonths.length - 1];
  const months = monthsBetween(firstMonth, lastMonth);
  const ranked = bySource.filter((r) => r.leads || r.saleValue).map((r) => r.category);
  const named = ranked.slice(0, TREND_SERIES_LIMIT);
  const seriesOf = (cat) => (named.includes(cat) ? cat : OTHER_SOURCES);
  const series = ranked.length > TREND_SERIES_LIMIT ? [...named, OTHER_SOURCES] : named;
  const monthRows = new Map(
    months.map((m) => [m, { month: m, leads: Object.fromEntries(series.map((s) => [s, 0])), value: Object.fromEntries(series.map((s) => [s, 0])), totalLeads: 0, totalValue: 0, spend: spendApplies ? 0 : null }])
  );
  leads.forEach((c) => {
    const row = monthRows.get(leadMonth(c));
    if (!row) return;
    row.leads[seriesOf(leadCategory(c))] += 1;
    row.totalLeads += 1;
  });
  const valueByMonthCategory = new Map();
  [...tagged.sales, ...tagged.upsells].forEach((x) => {
    const row = monthRows.get(saleMonth(x.row));
    if (!row) return;
    const v = num(x.row.sale_value_ex_gst);
    row.value[seriesOf(x.category)] += v;
    row.totalValue += v;
    const k = `${row.month}\u0000${x.category}`;
    valueByMonthCategory.set(k, (valueByMonthCategory.get(k) || 0) + v);
  });
  // Each month's spend, and the sale value of just the sources with spend
  // that month (so sales per $1 spent leaves free sources out).
  if (spendApplies) {
    const paidCats = new Map();
    spendRange.months.forEach((sm) => {
      const row = monthRows.get(sm.month);
      if (!row || !spendWanted(sm.leadSourceId) || !sourceNames.has(sm.leadSourceId)) return;
      row.spend += sm.amount;
      if (!paidCats.has(sm.month)) paidCats.set(sm.month, new Set());
      paidCats.get(sm.month).add(sourceNames.get(sm.leadSourceId));
    });
    monthRows.forEach((row) => {
      const cats = paidCats.get(row.month);
      row.paidValue = cats ? [...cats].reduce((a, c) => a + (valueByMonthCategory.get(`${row.month}\u0000${c}`) || 0), 0) : 0;
    });
  }
  const monthly = { series, rows: [...monthRows.values()] };

  // 3. By trade and job type.
  const trades = all('SELECT id, name FROM trades ORDER BY sort_order, name');
  const jobTypeNames = new Map(all('SELECT id, name FROM job_types').map((r) => [r.id, r.name]));
  const tradeNames = new Map(trades.map((t) => [t.id, t.name]));
  const comboKey = (cat, tId, jtId) => `${cat}\u0000${tId || ''}\u0000${jtId || ''}`;
  const combos = new Map();
  const combo = (cat, tId, jtId) => {
    const k = comboKey(cat, tId, jtId);
    if (!combos.has(k)) combos.set(k, { category: cat, tradeId: tId || null, jobTypeId: jtId || null, leads: [], sales: [], upsells: [] });
    return combos.get(k);
  };
  leads.forEach((c) => combo(leadCategory(c), c.trade_id, c.job_type_id).leads.push(c));
  tagged.sales.forEach((x) => combo(x.category, x.row.trade_id, x.row.job_type_id).sales.push(x.row));
  tagged.upsells.forEach((x) => combo(x.category, x.row.trade_id, x.row.job_type_id).upsells.push(x.row));
  const byJobType = [...combos.values()]
    .map((g) => {
      const f = sourceFigures(g.category, g);
      return {
        category: f.category,
        tradeId: g.tradeId,
        trade: g.tradeId ? tradeNames.get(g.tradeId) || 'Unknown trade' : 'Not specified',
        jobTypeId: g.jobTypeId,
        jobType: g.jobTypeId ? jobTypeNames.get(g.jobTypeId) || 'Unknown job type' : 'Not specified',
        leads: f.leads,
        booked: f.booked,
        sales: f.sales,
        saleValue: f.saleValue,
        averageSale: f.averageSale,
        valuePerLead: f.valuePerLead,
      };
    })
    .sort((a, b) => b.saleValue - a.saleValue || b.leads - a.leads);
  const byTrade = bySource.map((r) => {
    const cells = {};
    trades.forEach((t) => {
      const rows = byJobType.filter((x) => x.category === r.category && x.tradeId === t.id);
      cells[t.id] = { leads: rows.reduce((s, x) => s + x.leads, 0), sales: rows.reduce((s, x) => s + x.sales, 0), saleValue: rows.reduce((s, x) => s + x.saleValue, 0) };
    });
    return { category: r.category, cells };
  });

  // 4. Leads with no Lead Source (they can't be credited to any marketing).
  const noSourceLeads = leads.filter((c) => !c.lead_source_id).length;

  return {
    bySource: { rows: bySource, grouped: bySourceGrouped, totals: bySourceTotals },
    monthly,
    byTrade: { trades: trades.map((t) => ({ id: t.id, name: t.name })), rows: byTrade },
    byJobType,
    noSourceLeads,
    spend: { applies: spendApplies, total: totalSpend, anyRecorded: anySpendRecorded },
  };
}
