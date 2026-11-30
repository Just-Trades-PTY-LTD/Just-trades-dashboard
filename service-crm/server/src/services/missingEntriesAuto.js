import { all, get, run, transaction } from '../db/index.js';
import { config } from '../config.js';
import { ArofloNotConfiguredError, ArofloRequestError, listBusinessUnits } from '../aroflo/client.js';
import { collectLabourJobs, crmAccountedJobNumbers } from '../aroflo/missingEntries.js';
import { addDays, adelaideDateStamp, utcToAdelaideDisplay } from '../lib/adelaideTime.js';

// Missing entries check — AUTOMATIC (decided 30 Nov 2026).
// - Once a night after 5:00 am Adelaide time, the CRM reads AroFlo (GET only)
//   for the previous day's technician labour and keeps the Job Numbers it
//   finds (one row per Job Number, however many visits).
// - A Job Number is flagged straight away if it isn't in the CRM (New Job
//   entry, Call Back, or an approved quote's New Job Number). Whether it's
//   missing is worked out live, so a flag clears as soon as it's entered —
//   no further AroFlo check needed.
// - Starts from the day this was first deployed (no back-check); a missed
//   night is caught up on the next run (up to 7 days back).
// - Admin only. "Not Required" (optional note) closes a flag; it can be
//   reopened; both are kept as history.
// Nothing here writes to AroFlo or changes any CRM job, sale or call.

const RUN_HOUR = 5;
const MAX_CATCH_UP_DAYS = 7;
const RETRY_AFTER_ERROR_MINUTES = 60;
const CHECK_EVERY_MS = 10 * 60 * 1000;

const norm = (v) => String(v ?? '').trim().toLowerCase();

function adelaideHour(now) {
  return Number(now.toLocaleString('en-AU', { timeZone: 'Australia/Adelaide', hour: '2-digit', hourCycle: 'h23' }));
}

export function autoStartDate() {
  return get("SELECT value FROM app_settings WHERE key = 'missing_entries_auto_start'")?.value || null;
}

/** Visit days the automatic check still needs to run for, oldest first. */
export function daysDue(now = new Date()) {
  const start = autoStartDate();
  if (!start) return [];
  const today = adelaideDateStamp(now);
  const latest = addDays(today, adelaideHour(now) >= RUN_HOUR ? -1 : -2);
  let from = addDays(latest, -(MAX_CATCH_UP_DAYS - 1));
  if (from < start) from = start;
  const days = [];
  for (let d = from; d <= latest; d = addDays(d, 1)) {
    const done = get("SELECT 1 FROM missing_entry_checks WHERE check_date = ? AND status = 'ok' LIMIT 1", [d]);
    if (done) continue;
    const recentError = get(
      `SELECT 1 FROM missing_entry_checks WHERE check_date = ? AND status IN ('error', 'running')
         AND started_at >= datetime('now', ?) LIMIT 1`,
      [d, `-${RETRY_AFTER_ERROR_MINUTES} minutes`]
    );
    if (!recentError) days.push(d);
  }
  return days;
}

function saveJobs(jobs) {
  for (const j of jobs) {
    const existing = get('SELECT * FROM missing_entry_jobs WHERE job_number = ?', [j.jobNumber]);
    const first = j.dates[0];
    const last = j.dates[j.dates.length - 1];
    if (existing) {
      const techs = [...new Set([...existing.technicians.split(', ').filter(Boolean), ...j.technicians])].sort().join(', ');
      run(
        `UPDATE missing_entry_jobs SET first_visit_date = ?, last_visit_date = ?, technicians = ?, aroflo_status = ?, task_type = ?, suburb = ?,
           updated_at = datetime('now') WHERE id = ?`,
        [
          first < existing.first_visit_date ? first : existing.first_visit_date,
          last > existing.last_visit_date ? last : existing.last_visit_date,
          techs,
          j.status || existing.aroflo_status,
          j.taskType || existing.task_type,
          j.suburb || existing.suburb,
          existing.id,
        ]
      );
    } else {
      run(
        `INSERT INTO missing_entry_jobs (job_number, first_visit_date, last_visit_date, technicians, aroflo_status, task_type, suburb)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [j.jobNumber, first, last, j.technicians.join(', '), j.status || '', j.taskType || '', j.suburb || '']
      );
    }
  }
}

/** Reads AroFlo for one visit day and saves what it found. */
export async function runCheckForDay(day, runType = 'automatic') {
  const { lastInsertRowid: id } = run('INSERT INTO missing_entry_checks (check_date, run_type) VALUES (?, ?)', [day, runType]);
  try {
    const bu = (await listBusinessUnits())[0];
    if (!bu) throw new ArofloRequestError('AroFlo returned no business unit.', 0);
    const collected = await collectLabourJobs(bu.id, day, day);
    transaction(() => {
      saveJobs(collected.jobs);
      run(
        `UPDATE missing_entry_checks SET status = 'ok', finished_at = datetime('now'), job_numbers = ?, aroflo_requests = ?, incomplete = ?,
           message = ? WHERE id = ?`,
        [
          collected.jobs.length,
          collected.requests + 1,
          collected.incomplete ? 1 : 0,
          collected.incomplete ? 'Stopped early at the safety limit or some jobs could not be read — run a manual check for this day.' : '',
          id,
        ]
      );
    });
    return { ok: true, day, jobNumbers: collected.jobs.length };
  } catch (err) {
    const known = err instanceof ArofloNotConfiguredError || err instanceof ArofloRequestError;
    run("UPDATE missing_entry_checks SET status = 'error', finished_at = datetime('now'), message = ? WHERE id = ?", [
      known ? err.message : 'The check failed unexpectedly.',
      id,
    ]);
    if (!known) console.error('[missing-entries] check failed:', err.message); // eslint-disable-line no-console
    return { ok: false, day };
  }
}

let running = false;
export async function runDueChecks(now = new Date()) {
  if (running || !config.aroflo.apiToken) return [];
  running = true;
  const results = [];
  try {
    for (const day of daysDue(now)) {
      // eslint-disable-next-line no-await-in-loop
      results.push(await runCheckForDay(day, 'automatic'));
    }
  } finally {
    running = false;
  }
  return results;
}

/** Started by index.js (the real server only, never in tests). */
export function startMissingEntriesScheduler() {
  if (!config.aroflo.apiToken) return;
  const tick = () => runDueChecks().catch((err) => console.error('[missing-entries]', err.message)); // eslint-disable-line no-console
  setTimeout(tick, 60 * 1000).unref();
  setInterval(tick, CHECK_EVERY_MS).unref();
}

// ---- Flags ------------------------------------------------------------------

function openReviews() {
  return new Map(all('SELECT * FROM missing_entry_reviews WHERE reopened_at IS NULL').map((r) => [norm(r.job_number), r]));
}

const jobView = (j) => ({
  jobNumber: j.job_number,
  firstVisitDate: j.first_visit_date,
  lastVisitDate: j.last_visit_date,
  technicians: j.technicians,
  arofloStatus: j.aroflo_status,
  taskType: j.task_type,
  suburb: j.suburb,
});

/** Job Numbers found in AroFlo that aren't in the CRM and aren't marked Not Required. */
export function listFlags() {
  const accounted = crmAccountedJobNumbers();
  const reviewed = openReviews();
  return all('SELECT * FROM missing_entry_jobs ORDER BY last_visit_date DESC, job_number')
    .filter((j) => !accounted.has(norm(j.job_number)) && !reviewed.has(norm(j.job_number)))
    .map(jobView);
}

export function flagCount() {
  return listFlags().length;
}

export function listNotRequired() {
  const jobs = new Map(all('SELECT * FROM missing_entry_jobs').map((j) => [norm(j.job_number), j]));
  return all('SELECT * FROM missing_entry_reviews WHERE reopened_at IS NULL ORDER BY marked_at DESC').map((r) => ({
    ...(jobs.get(norm(r.job_number)) ? jobView(jobs.get(norm(r.job_number))) : { jobNumber: r.job_number }),
    note: r.note,
    markedBy: r.marked_by_name,
    markedAt: utcToAdelaideDisplay(r.marked_at),
  }));
}

export function reviewHistory(limit = 100) {
  return all('SELECT * FROM missing_entry_reviews ORDER BY id DESC LIMIT ?', [limit]).map((r) => ({
    jobNumber: r.job_number,
    note: r.note,
    markedBy: r.marked_by_name,
    markedAt: utcToAdelaideDisplay(r.marked_at),
    reopenedBy: r.reopened_by_name || null,
    reopenedAt: r.reopened_at ? utcToAdelaideDisplay(r.reopened_at) : null,
  }));
}

export function recentChecks(limit = 10) {
  return all('SELECT * FROM missing_entry_checks ORDER BY id DESC LIMIT ?', [limit]).map((c) => ({
    checkDate: c.check_date,
    runType: c.run_type,
    startedAt: utcToAdelaideDisplay(c.started_at),
    status: c.status,
    message: c.message,
    jobNumbers: c.job_numbers,
    arofloRequests: c.aroflo_requests,
    incomplete: !!c.incomplete,
  }));
}

export class MissingEntryError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function markNotRequired(jobNumber, note, user) {
  const jn = String(jobNumber ?? '').trim();
  const job = get('SELECT * FROM missing_entry_jobs WHERE lower(trim(job_number)) = ?', [norm(jn)]);
  if (!job) throw new MissingEntryError('That Job Number is not in the missing entries list.', 404);
  if (openReviews().has(norm(jn))) throw new MissingEntryError(`JN ${job.job_number} is already marked Not Required.`, 409);
  const text = String(note ?? '').trim();
  if (text.length > 500) throw new MissingEntryError('The note must be 500 characters or fewer.');
  run('INSERT INTO missing_entry_reviews (job_number, note, marked_by_user_id, marked_by_name) VALUES (?, ?, ?, ?)', [
    job.job_number,
    text,
    user.id,
    user.name || '',
  ]);
  return { ok: true };
}

export function reopenNotRequired(jobNumber, user) {
  const review = openReviews().get(norm(jobNumber));
  if (!review) throw new MissingEntryError('That Job Number is not marked Not Required.', 404);
  run("UPDATE missing_entry_reviews SET reopened_by_user_id = ?, reopened_by_name = ?, reopened_at = datetime('now') WHERE id = ?", [
    user.id,
    user.name || '',
    review.id,
  ]);
  return { ok: true };
}
