import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from '../config.js';

// AroFlo list items, keeping only real entries (a blank/null entry in a
// list is skipped instead of breaking the lookup).
function itemsOf(body) {
  return Array.isArray(body?.items) ? body.items.filter((x) => x && typeof x === 'object') : [];
}

// Stage 1 test-only client: GET requests exclusively. There is deliberately
// no function here that issues a POST/PUT/PATCH/DELETE to AroFlo — the
// read-only guarantee comes from this file simply never containing a write
// call, not from a runtime check that could be bypassed.

const REQUEST_TIMEOUT_MS = 10_000;

// Pacing: AroFlo limits how fast requests can be made (it answers 429 "too
// many requests" when exceeded). Bulk work run inside paced() — the Missing
// entries checks — waits its turn, one request at a time, at least
// MIN_GAP_MS apart (about 150 a minute at most), so it never floods AroFlo
// and never holds up a staff member's own "Look up in AroFlo", which isn't
// paced. Real AroFlo only; the tests' fake AroFlo isn't paced. A 429 is waited out and
// retried (Retry-After when AroFlo gives one, otherwise 5, 10 then 20 seconds)
// before giving up. GET requests only, as everywhere in this file.
const MIN_GAP_MS =
  process.env.AROFLO_MIN_GAP_MS !== undefined ? Number(process.env.AROFLO_MIN_GAP_MS) || 0 : /(^|\.)aroflo\.com$/i.test(safeHost(config.aroflo.baseUrl)) ? 400 : 0;
const RETRY_WAITS_MS = [5_000, 10_000, 20_000];
const MAX_RETRY_AFTER_MS = 30_000;
let nextSlot = 0;
let queue = Promise.resolve();
const pacedStore = new AsyncLocalStorage();

/** Runs bulk AroFlo work (many requests) paced — see above. */
export function paced(fn) {
  return pacedStore.run(true, fn);
}

function safeHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until this request's turn (one at a time, MIN_GAP_MS apart). */
function takeTurn() {
  const turn = queue.then(async () => {
    const delay = nextSlot - Date.now();
    if (delay > 0) await wait(delay);
    nextSlot = Date.now() + MIN_GAP_MS;
  });
  queue = turn.catch(() => {});
  return turn;
}

function retryAfterMs(res) {
  const v = res.headers?.get?.('retry-after');
  const secs = Number(v);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
  return null;
}

export class ArofloNotConfiguredError extends Error {}
export class ArofloRequestError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    // AroFlo's own error response body, if any and if it parsed as JSON —
    // e.g. a validation message explaining exactly what a 400 wants. Only
    // ever AroFlo's own text, but still redacted below as a hard guarantee
    // our own token can never appear in it (e.g. if AroFlo ever echoed back
    // part of the request in a diagnostic message).
    this.body = body ?? null;
  }
}

// Defence in depth: strips the literal token value out of anything before it
// can reach a log, a thrown error, or this test page — even AroFlo's own
// response body, on the off chance it ever echoed part of the request back
// in a diagnostic message.
function redactToken(value) {
  if (value === null || value === undefined) return value;
  const token = config.aroflo.apiToken;
  if (!token) return value;
  const serialized = JSON.stringify(value);
  if (!serialized.includes(token)) return value;
  const redacted = serialized.split(token).join('[REDACTED]');
  try {
    return JSON.parse(redacted);
  } catch {
    return redacted;
  }
}

// Counts the AroFlo requests made inside one investigation (so the test page
// can report exactly what a lookup would cost against the daily limit).
// Nothing outside countArofloCalls() is affected.
const callCounter = new AsyncLocalStorage();
export async function countArofloCalls(fn) {
  // Nested counts add up: an inner count also counts towards the outer one.
  const store = { calls: 0, parent: callCounter.getStore() || null };
  const result = await callCounter.run(store, fn);
  return { result, calls: store.calls };
}

async function arofloGet(path, params = {}) {
  for (let c = callCounter.getStore(); c; c = c.parent) c.calls += 1;
  if (!config.aroflo.apiToken) {
    throw new ArofloNotConfiguredError('AroFlo is not configured on this server (AROFLO_PAT is not set).');
  }
  const url = new URL(`${config.aroflo.baseUrl}${path}`);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
  });

  let res;
  for (let attempt = 0; ; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    if (pacedStore.getStore()) await takeTurn();
    else if (nextSlot > Date.now()) await wait(Math.min(nextSlot - Date.now(), MAX_RETRY_AFTER_MS)); // AroFlo asked everyone to wait
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${config.aroflo.apiToken}`, Accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (err) {
      // Never log/include the raw error (could echo request details) — only a
      // clean, constructed message makes it into logs or the thrown error.
      const reason = err.name === 'AbortError' ? 'timed out' : 'could not be reached';
      throw new ArofloRequestError(`AroFlo ${reason}.`, 0);
    } finally {
      clearTimeout(timeout);
    }
    // Too many requests: wait and try again (a few times) before giving up.
    if (res.status === 429 && attempt < RETRY_WAITS_MS.length) {
      const pause = retryAfterMs(res) ?? RETRY_WAITS_MS[attempt];
      nextSlot = Math.max(nextSlot, Date.now() + pause);
      continue;
    }
    break;
  }

  let body = null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      body = await res.json();
    } catch {
      body = null;
    }
  }

  if (!res.ok) {
    throw new ArofloRequestError(`AroFlo returned an error (${res.status}).`, res.status, redactToken(body));
  }
  return body;
}

// ---- Business Unit Management ----
// There is only ever one business unit on this account ("Just Trades PTY
// LTD" at the time this was built) — this resolves its id by name rather
// than hardcoding it, so it keeps working even if that ever changes.
export async function listBusinessUnits() {
  const body = await arofloGet('/businessunits', { limit: 100 });
  return itemsOf(body);
}

// ---- Task Management ----
// There is no job-number filter on the list endpoint, so this pages through
// every task (no status filter applied, so archived/older jobs are never
// excluded up front) and scans client-side for an exact jobNumber match.
// AroFlo's documented `sortBy=jobnumber` with `ascending=false` puts the
// newest jobs first, so a recent JN is normally found on page 1 instead of
// near the end — this matters because the account is capped at 5,000
// requests a day. Once a page that really is in descending order ends
// below the target, the target can't appear on any later page, so paging
// stops there. That early stop is only taken when the page's own order
// proves the sort was applied, so if AroFlo ever ignored sortBy this falls
// back to the original full scan rather than missing a job.
const MAX_LIST_PAGES = 25;
const LIST_PAGE_SIZE = 100;

function isDescendingByJobNumber(items) {
  for (let i = 1; i < items.length; i += 1) {
    if (Number(items[i].jobNumber) > Number(items[i - 1].jobNumber)) return false;
  }
  return true;
}

export async function findTaskByJobNumber(businessUnitId, jobNumber) {
  const target = Number(jobNumber);
  for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
    const body = await arofloGet('/tasks', {
      businessUnitId,
      sortBy: 'jobnumber',
      ascending: 'false',
      page,
      limit: LIST_PAGE_SIZE,
    });
    const items = itemsOf(body);
    const match = items.find((item) => Number(item.jobNumber) === target);
    if (match) return match;
    if (items.length < LIST_PAGE_SIZE) break; // last page
    const lowest = Number(items[items.length - 1].jobNumber);
    if (lowest < target && isDescendingByJobNumber(items)) break; // already past it
  }
  return null;
}

export async function getTaskDetail(taskId) {
  return arofloGet(`/tasks/${encodeURIComponent(taskId)}`);
}

// ---- Invoicing ----
export async function getInvoicesForTask(businessUnitId, taskId) {
  const invoices = [];
  for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
    const body = await arofloGet('/invoices', { businessUnitId, taskId, allStatus: 1, page, limit: 100 });
    const items = itemsOf(body);
    invoices.push(...items);
    if (items.length < 100) break;
  }
  return invoices;
}

// ---- Stage 1 investigation probes ----
// Unlike arofloGet() above, these never throw on a 404/error — an
// unconfirmed endpoint name is an expected, informative outcome here (it
// tells us the guess was wrong), not a failure that should break the rest
// of the lookup. Still GET-only, still never logs/exposes the token or the
// raw underlying error — same sanitization as arofloGet(), just returned
// instead of thrown so the caller can show "not available on this account"
// next to whatever did work.
// `label` is purely for display when more than one probe shares the same
// `path` but with different params (e.g. several scheduleZone guesses
// against /schedules) — the actual request always uses `path`+`params`.
async function arofloProbe(path, params = {}, label = path) {
  try {
    const body = await arofloGet(path, params);
    return { tried: label, available: true, data: body };
  } catch (err) {
    if (err instanceof ArofloNotConfiguredError) throw err; // not a probe-specific failure
    const status = err instanceof ArofloRequestError ? err.status : 0;
    // A 404 means the endpoint name itself doesn't exist here — nothing more
    // to learn. Any other status (e.g. a 400) means AroFlo recognised the
    // path but rejected this request shape, so AroFlo's own response body
    // (already redacted of the token in arofloGet) is worth surfacing
    // verbatim — it's often a validation message naming the actual
    // parameter this guess got wrong.
    const detail = err instanceof ArofloRequestError ? err.body : null;
    return {
      tried: label,
      available: false,
      status,
      note: status === 404 ? 'endpoint not found on this account' : 'request failed',
      detail,
    };
  }
}

// Who worked on / is booked for a task — the three read-only endpoints
// AroFlo's own APIv2 reference documents for this (docs.api.aroflo.com),
// replacing the earlier guesses (/timesheets, /tasks/{id}/history, etc.)
// that only ever 404'd. GET /tasks/{id} itself can't answer this for a
// completed job: per the same docs, its `schedule` is only ever the NEXT
// upcoming visit, so it's empty once the work is done.
// - labours: the time actually logged on the job (who, which day, hours).
// - schedules: every booked visit; scheduleZone=TASK wants the task's own
//   id as zoneId (the earlier probe sent the business unit's id instead).
// - resources: who's assigned, each with AroFlo's own user id.
// Labour entries carry pay/charge rates the CRM never needs — they're
// stripped before anything is returned (see withoutRates below).
export async function probeTaskHistory(businessUnitId, taskId) {
  const id = encodeURIComponent(taskId);
  const candidates = [
    ['/tasks/' + id + '/labours', { limit: 100 }, '/tasks/{taskId}/labours'],
    ['/schedules', { scheduleZone: 'TASK', zoneId: taskId, businessUnitId }, "/schedules (scheduleZone='TASK', zoneId={taskId})"],
    ['/tasks/' + id + '/resources', {}, '/tasks/{taskId}/resources'],
  ];
  const results = [];
  for (const [path, params, label] of candidates) {
    // Sequential, not parallel — a small, deliberate, low-volume
    // investigation tool that should never burst requests at AroFlo.
    // eslint-disable-next-line no-await-in-loop
    const result = await arofloProbe(path, params, label);
    results.push(result.available ? { ...result, data: withoutRates(result.data) } : result);
  }
  return results;
}

// Removes every costRate/sellRate/quoteRate field, at any depth, from a
// probe's data. Labour entries (and the work type / overhead nested inside
// them) carry these whenever the token's AroFlo user is allowed to see
// them; the CRM has no use for pay or charge rates, so they never reach the
// test page.
const RATE_KEYS = new Set(['costRate', 'sellRate', 'quoteRate']);
export function withoutRates(value) {
  if (Array.isArray(value)) return value.map(withoutRates);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !RATE_KEYS.has(key))
      .map(([key, v]) => [key, withoutRates(v)]),
  );
}

export async function probeLocationDetail(locationId) {
  if (!locationId) return null;
  return arofloProbe('/locations/' + encodeURIComponent(locationId), {});
}

// A task's `client` reference (the customer record) only ever showed up in
// the full task detail once — a genuinely new lead, not a blind guess: a
// property like "Lead Source" is often tracked once per customer in a
// field-service system, not per job, so it's worth checking whether AroFlo
// exposes custom fields there instead of on the task itself.
export async function probeClientDetail(clientId) {
  if (!clientId) return null;
  return arofloProbe('/clients/' + encodeURIComponent(clientId), {});
}

// Custom fields (e.g. "Lead Source", "Occupant") have shown up in AroFlo's
// own task UI but never once in GET /tasks/{id}'s own response, and five
// earlier query-param guesses here all either 404'd or were silently
// ignored. AroFlo's own API documentation ("List custom fields for a zone
// and entity") confirms the real shape is path-based, not query-param
// based: GET /customfields/:zone/:id, where zone is one of a fixed enum
// (TASKS, CLIENTS, LOCATIONS, etc.) and id is that entity's own id. Tried
// here for the TASKS zone (the task itself) and, when a client id is known,
// the CLIENTS zone too — Lead Source may be tracked per-customer rather
// than per-job.
export async function probeCustomFields(taskId, clientId, locationId = null) {
  const results = [];
  results.push(
    await arofloProbe('/customfields/TASKS/' + encodeURIComponent(taskId), {}, '/customfields/TASKS/{taskId}'),
  );
  if (clientId) {
    results.push(
      await arofloProbe('/customfields/CLIENTS/' + encodeURIComponent(clientId), {}, '/customfields/CLIENTS/{clientId}'),
    );
  }
  // The job's site, when it has one (the LOCATIONS zone).
  if (locationId) {
    results.push(
      await arofloProbe('/customfields/LOCATIONS/' + encodeURIComponent(locationId), {}, '/customfields/LOCATIONS/{siteId}'),
    );
  }
  return results;
}

// ---- Production custom-field value lookup ----
// Unlike probeCustomFields() above (which reports every zone's raw result
// for admin investigation), this is for the real, non-admin lookup routes:
// it returns one named field's value directly, or null whenever the zone,
// the entity, or that particular field isn't available — never throws, same
// "a lookup problem never blocks manual entry" contract as arofloProbe().
// A real account's response nests each field directly under `items` (e.g.
// `items[0].customField.name`); this also checks a nested `items[].fields[]`
// in case another zone ever shapes it like AroFlo's own documentation shows
// instead, so either response shape is read correctly.
// Every non-blank value among the named fields, as [{ field, value }] in the
// order the names are given — one request. e.g. a customer can carry both
// "Lead Source" and the older "Lead/Referral Source". [] whenever AroFlo
// can't answer — never throws (a lookup problem never blocks manual entry).
export async function getCustomFieldValues(zone, id, fieldNames) {
  if (!id) return [];
  let body;
  try {
    body = await arofloGet(`/customfields/${zone}/${encodeURIComponent(id)}`);
  } catch {
    return [];
  }
  const names = Array.isArray(fieldNames) ? fieldNames : [fieldNames];
  const found = new Map();
  for (const item of itemsOf(body)) {
    const entries = Array.isArray(item.fields) ? item.fields : [item];
    for (const entry of entries) {
      const name = String(entry.customField?.name || '').trim();
      const target = names.find((n) => n.toLowerCase() === name.toLowerCase());
      const value = entry.customField?.value;
      if (target && value !== undefined && value !== null && String(value).trim() !== '' && !found.has(target)) found.set(target, String(value).trim());
    }
  }
  return names.filter((n) => found.has(n)).map((n) => ({ field: n, value: found.get(n) }));
}

// The first non-blank value among the named fields (in list order), or null.
export async function getCustomFieldValue(zone, id, fieldName) {
  const values = await getCustomFieldValues(zone, id, fieldName);
  return values[0]?.value ?? null;
}

// ---- Production attendance lookup ----
// Labour logged on a task and its booked visits, for the live form's
// read-only "AroFlo activity" table. Same contract as getCustomFieldValue():
// null whenever AroFlo can't answer (permissions, an error, unreachable) —
// never throws, so a problem here never blocks the rest of the lookup.
// Proven on the real account (Stage 3 test page): labour on every job
// tested, booked visits on a pending job. Callers must whitelist what they
// pass on — both responses include staff contact details and labour rates.
export async function listTaskLabours(taskId) {
  try {
    const body = await arofloGet(`/tasks/${encodeURIComponent(taskId)}/labours`, { limit: 100 });
    return itemsOf(body);
  } catch {
    return null;
  }
}

export async function listTaskSchedules(businessUnitId, taskId) {
  try {
    const body = await arofloGet('/schedules', { scheduleZone: 'TASK', zoneId: taskId, businessUnitId });
    return itemsOf(body);
  } catch {
    return null;
  }
}

// ---- Business-unit-wide reference listings (for future Trade/Job Type and
// Suburb mapping tables — never auto-applied, just surfaced for review) ----
export async function listTaskTypes(businessUnitId) {
  return arofloProbe('/types/tasks', { businessUnitId, limit: 100 });
}

// Active and archived task types, each read in full (AroFlo returns active
// ones only unless `archived` is passed) — for preparing the Task Type ->
// Trade / Job type mapping. Read-only.
async function listAllTaskTypes(businessUnitId, archived) {
  const label = archived ? '/types/tasks?archived=true' : '/types/tasks (active)';
  const items = [];
  for (let page = 1; page <= 10; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await arofloProbe('/types/tasks', { businessUnitId, archived: archived ? 'true' : undefined, page, limit: 100 }, label);
    if (!res.available) return res;
    const pageItems = itemsOf(res.data);
    items.push(...pageItems);
    if (pageItems.length < 100) break;
  }
  return { tried: label, available: true, data: { count: items.length, items } };
}

export async function listTaskTypesActiveAndArchived(businessUnitId) {
  const active = await listAllTaskTypes(businessUnitId, false);
  const archived = await listAllTaskTypes(businessUnitId, true);
  return { active, archived };
}

export async function listLocations(businessUnitId) {
  return arofloProbe('/locations', { businessUnitId, limit: 100 });
}

export async function listAroFloUsers(businessUnitId) {
  return arofloProbe('/users', { businessUnitId, limit: 100 });
}

// ---- Customer history investigation (admin AroFlo Test page only) ----
// Read-only probes for whether AroFlo can tell us a customer's other jobs.
// GET /tasks filtered by the documented `clientId` parameter (no status
// filter, to see what AroFlo returns by default), the same with status=4
// (ARCHIVED) on its own (to see whether archived jobs are left out by
// default), and — when the job has a linked site — GET /tasks filtered by
// `locationId`. Each list is read 100 at a time, oldest job number first, up
// to HISTORY_MAX_PAGES pages; the result says when there were still more.
// Only the fields the analysis needs are requested (`_fields`), so site
// contacts and phone numbers are never even fetched. Nothing is stored.
const HISTORY_FIELDS = 'id,jobNumber,status,substatus,client,location,taskType,requestedDateTime,timestampCreated,completionDate';
export const HISTORY_MAX_PAGES = 5;

async function probeAllPages(params, label) {
  const items = [];
  let reported = null;
  let pagesFetched = 0;
  for (let page = 1; page <= HISTORY_MAX_PAGES; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await arofloProbe('/tasks', { ...params, page, limit: 100 }, label);
    if (!res.available) return { ...res, pagesFetched };
    pagesFetched += 1;
    const pageItems = itemsOf(res.data);
    items.push(...pageItems);
    const n = Number(res.data?.count);
    if (Number.isFinite(n)) reported = n;
    if (pageItems.length < 100) break;
  }
  const truncated = (reported !== null && reported > items.length) || (pagesFetched === HISTORY_MAX_PAGES && items.length >= HISTORY_MAX_PAGES * 100);
  return { tried: label, available: true, data: { count: reported, items }, pagesFetched, truncated };
}

export async function probeClientJobHistory(businessUnitId, clientId, locationId = null) {
  if (!clientId) return null;
  const base = { businessUnitId, sortBy: 'jobnumber', ascending: 'true', _fields: HISTORY_FIELDS };
  const defaultList = await probeAllPages({ ...base, clientId }, '/tasks?clientId={clientId} (no status filter)');
  const archivedList = await probeAllPages({ ...base, clientId, status: 4 }, '/tasks?clientId={clientId}&status=4 (archived only)');
  const siteList = locationId ? await probeAllPages({ ...base, locationId }, '/tasks?locationId={siteId} (this site)') : null;
  const locations = await arofloProbe('/locations', { clientId, page: 1, limit: 100, _fields: 'id' }, '/locations?clientId={clientId}');
  return { defaultList, archivedList, siteList, locations };
}

// Other AroFlo customers with exactly the same name — a possible duplicate
// customer record. AroFlo documents both `name.equals` and `name` for an
// exact match; `name.equals` is tried first, then `name`. No `_fields` is
// sent (an unknown field name can make AroFlo refuse the whole request); only
// the ids of the matches are ever passed on. A refusal is reported with a
// clean status and AroFlo's own short message.
export function cleanArofloError(detail) {
  const raw = typeof detail === 'string' ? detail : detail?.message || detail?.error || detail?.errors?.[0]?.message || detail?.title || '';
  return String(raw || '')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email hidden]')
    .replace(/(?:\+?61|0)[\s-]?\d(?:[\s-]?\d){7,9}/g, '[phone hidden]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}
export async function probeSameNameClients(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return null;
  let last = null;
  for (const [param, label] of [['name.equals', '/clients?name.equals={same name}'], ['name', '/clients?name={same name}']]) {
    // eslint-disable-next-line no-await-in-loop
    const res = await arofloProbe('/clients', { [param]: trimmed, limit: 100 }, label);
    if (res.available) {
      return { tried: label, available: true, data: { items: (itemsOf(res.data)).map((c) => ({ id: c.id, archived: c.archived ?? c.isArchived ?? null })) } };
    }
    last = { tried: label, available: false, status: res.status, errorText: cleanArofloError(res.detail) };
  }
  return last;
}

// Earlier jobs' addresses, only for comparison with the current job's (the
// address itself is never passed on). Uses what the history list already
// returned when it has a usable address; otherwise one address-only request
// per job, at most `cap` requests.
export const ADDRESS_LOOKUP_CAP = 10;
export async function fetchAddressesForComparison(tasks, cap = ADDRESS_LOOKUP_CAP) {
  const out = new Map();
  let requests = 0;
  for (const t of tasks) {
    const l = t.location;
    if (l && (l.address1 || l.suburb) && l.postCode) {
      out.set(t.id, { location: l });
      continue;
    }
    if (requests >= cap) {
      out.set(t.id, null);
      continue;
    }
    requests += 1;
    // eslint-disable-next-line no-await-in-loop
    const res = await arofloProbe(`/tasks/${encodeURIComponent(t.id)}`, { _fields: 'id,location,locationText' }, '/tasks/{taskId} (address only)');
    out.set(t.id, res.available ? { location: res.data?.location || null, locationText: res.data?.locationText || null } : null);
  }
  return { addresses: out, requests, capped: tasks.length > requests && [...out.values()].some((v) => v === null) };
}

// The selectable options of the customer's Lead Source field, read from a
// few recent jobs' customers (AroFlo returns a dropdown field's `options`
// with each customer's custom fields). Only the field names and option lists
// are passed on — never which customer had which value, or any customer
// detail. Read-only.
export async function sampleLeadSourceOptions(businessUnitId, fieldNames, sampleSize = 10) {
  const list = await arofloProbe('/tasks', { businessUnitId, sortBy: 'jobnumber', ascending: 'false', page: 1, limit: 40, _fields: 'id,client' }, '/tasks (newest first)');
  if (!list.available) return { available: false, status: list.status, errorText: cleanArofloError(list.detail) };
  const clientIds = [...new Set((itemsOf(list.data)).map((t) => t.client?.id).filter(Boolean))].slice(0, sampleSize);
  const wanted = fieldNames.map((n) => n.toLowerCase());
  const fields = new Map();
  let customersRead = 0;
  for (const id of clientIds) {
    // eslint-disable-next-line no-await-in-loop
    const res = await arofloProbe(`/customfields/CLIENTS/${encodeURIComponent(id)}`, {}, '/customfields/CLIENTS/{clientId}');
    if (!res.available) continue;
    customersRead += 1;
    for (const item of itemsOf(res.data)) {
      for (const e of Array.isArray(item.fields) ? item.fields : [item]) {
        const name = String(e.customField?.name || '').trim();
        if (!wanted.includes(name.toLowerCase())) continue;
        const f = fields.get(name) || { name, type: e.customField?.type ?? null, options: new Set(), seenOn: 0, optionsListed: false };
        f.seenOn += 1;
        const opts = e.customField?.options;
        if (Array.isArray(opts) && opts.length) {
          f.optionsListed = true;
          opts.forEach((o) => {
            const v = typeof o === 'string' ? o : o?.value ?? o?.name ?? o?.label;
            if (v !== undefined && v !== null && String(v).trim()) f.options.add(String(v).trim());
          });
        }
        fields.set(name, f);
      }
    }
  }
  return {
    available: true,
    customersSampled: clientIds.length,
    customersRead,
    fields: [...fields.values()].map((f) => ({ name: f.name, type: f.type, seenOn: f.seenOn, optionsListed: f.optionsListed, options: [...f.options].sort((a, b) => a.localeCompare(b)) })),
  };
}

// ---- Real-address suburb check (admin AroFlo Test page only) ----
// The most recent tasks (newest job number first), then each task's own
// address — only the address fields are requested. Read-only.
export async function listRecentTasks(businessUnitId, count) {
  return arofloProbe('/tasks', { businessUnitId, sortBy: 'jobnumber', ascending: 'false', page: 1, limit: count, _fields: 'id,jobNumber,location' }, '/tasks (newest first)');
}

export async function getTaskAddress(taskId) {
  return arofloProbe(`/tasks/${encodeURIComponent(taskId)}`, { _fields: 'id,jobNumber,location,locationText' }, '/tasks/{taskId} (address only)');
}

// ---- Missing entries check (admin-only read-only test, Reports) ----
// Same GET-only probe as above, exported so the test can try candidate
// date filters on list endpoints and report what AroFlo accepts.
export async function probeListing(path, params, label) {
  return arofloProbe(path, params, label);
}

// One page of tasks, newest Job Number first, only the fields the check
// needs (no client, contact or address details beyond the suburb).
export async function listTasksPage(businessUnitId, page, fields) {
  const body = await arofloGet('/tasks', { businessUnitId, sortBy: 'jobnumber', ascending: 'false', page, limit: LIST_PAGE_SIZE, _fields: fields });
  return itemsOf(body);
}
