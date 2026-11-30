import test from 'node:test';
import assert from 'node:assert/strict';

// Missing entries check — automatic (overnight), Admin only.
process.env.AROFLO_PAT = 'test-token-should-never-appear-anywhere';
process.env.AROFLO_BASE_URL = 'http://mock.test/v2';
const { startTestServer } = await import('./helpers.js');
const { all: dbAll, run: dbRun } = await import('../src/db/index.js');
const { daysDue, runDueChecks } = await import('../src/services/missingEntriesAuto.js');

const ok = (res) => {
  assert.ok(res.status === 200 || res.status === 201, JSON.stringify(res.data));
  return res.data;
};
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => body });
const RECORDS = ['calls', 'jobs', 'sales', 'call_backs', 'pending_cancellations', 'follow_ups', 'technicians', 'list_items'];
const dump = () => JSON.stringify(RECORDS.map((t) => dbAll(`SELECT * FROM ${t} ORDER BY rowid`)));

const tylor = { givenName: 'Tylor', familyName: 'Smith' };
const TASKS = [
  { id: 'T3', jobNumber: 7003, status: 'PENDING', taskType: { name: 'Fault' }, timestampCreated: '2026-11-20T09:00:00', location: { suburb: 'Norwood', street: '9 Hidden Rd' } },
  { id: 'T2', jobNumber: 7002, status: 'IN PROGRESS', timestampCreated: '2026-11-20T09:00:00' },
  { id: 'T1', jobNumber: 7001, status: 'COMPLETED', timestampCreated: '2026-11-20T09:00:00' },
];
const LABOURS = {
  T1: [{ user: tylor, date: '2026-11-24' }, { user: tylor, date: '2026-11-25' }],
  T2: [{ user: tylor, date: '2026-11-25' }, { user: { givenName: 'Office', familyName: 'Admin' }, date: '2026-11-25' }],
  T3: [{ user: tylor, date: '2026-11-24' }],
};

function fakeAroflo() {
  const original = global.fetch;
  const methods = [];
  global.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.origin !== 'http://mock.test') return original(url, init);
    methods.push(init?.method || 'GET');
    if (u.pathname === '/v2/businessunits') return json(200, { items: [{ id: 'BU' }] });
    if (u.pathname === '/v2/tasks') return json(200, { items: u.searchParams.get('page') === '1' ? TASKS : [] });
    const m = u.pathname.match(/^\/v2\/tasks\/(T\d)\/labours$/);
    if (m) return json(200, { items: LABOURS[m[1]] || [] });
    return json(404, null);
  };
  return { methods, restore: () => (global.fetch = original) };
}

// 06:30 Adelaide on 26 Nov 2026.
const NOW = new Date('2026-11-25T20:00:00Z');

test('automatic check: from the start date, previous day after 5 am, catches up, one row per Job Number, flags clear when entered', async () => {
  const server = await startTestServer();
  const fake = fakeAroflo();
  try {
    await server.login();
    const b = ok(await server.request('GET', '/settings/bundle'));
    const pl = b.trades.find((t) => t.name === 'Plumbing');
    const tech = ok(await server.request('POST', '/settings/technicians', { name: 'Tylor' }));
    dbRun("UPDATE app_settings SET value = '2026-11-24' WHERE key = 'missing_entries_auto_start'");
    assert.deepEqual(daysDue(NOW), ['2026-11-24', '2026-11-25'], 'catches up from the start date to yesterday');
    assert.deepEqual(daysDue(new Date('2026-11-25T17:00:00Z')), ['2026-11-24'], 'before 5 am Adelaide, yesterday is not checked yet');
    dbRun("UPDATE app_settings SET value = '2026-11-25' WHERE key = 'missing_entries_auto_start'");
    assert.deepEqual(daysDue(NOW), ['2026-11-25'], 'never before the start date');
    dbRun("UPDATE app_settings SET value = '2026-11-24' WHERE key = 'missing_entries_auto_start'");

    ok(await server.request('POST', '/tech/new-job', { kind: 'new_job_no_sale', visitDate: '2026-11-24', technicianId: tech.id, jobNumber: '7001', tradeId: pl.id, jobTypeId: pl.jobTypes[0].id, lead: 'Not Qualified', inspectionSheet: 'N/A', optionSheet: 'N/A' }));
    const before = dump();
    const results = await runDueChecks(NOW);
    assert.deepEqual(results.map((r) => [r.day, r.ok]), [['2026-11-24', true], ['2026-11-25', true]]);
    assert.deepEqual(await runDueChecks(NOW), [], 'each day is only checked once');
    assert.equal(dump(), before, 'no CRM record written');
    assert.ok(fake.methods.every((m) => m === 'GET'), 'AroFlo: GET only');

    const stored = dbAll('SELECT job_number, first_visit_date, last_visit_date, technicians FROM missing_entry_jobs ORDER BY job_number').map((r) => ({ ...r }));
    assert.deepEqual(stored, [
      { job_number: '7001', first_visit_date: '2026-11-24', last_visit_date: '2026-11-25', technicians: 'Tylor' },
      { job_number: '7002', first_visit_date: '2026-11-25', last_visit_date: '2026-11-25', technicians: 'Tylor' },
      { job_number: '7003', first_visit_date: '2026-11-24', last_visit_date: '2026-11-24', technicians: 'Tylor' },
    ], 'one row per Job Number across visits');
    assert.ok(!JSON.stringify(dbAll('SELECT * FROM missing_entry_jobs')).includes('Hidden Rd'), 'no street address stored');

    let data = ok(await server.request('GET', '/missing-entries'));
    assert.deepEqual(data.flags.map((f) => f.jobNumber), ['7002', '7003'], '7001 is already in the CRM');
    assert.equal(ok(await server.request('GET', '/missing-entries/count')).count, 2);
    assert.equal(data.checks.length, 2);

    // Entered -> the flag clears with no AroFlo request.
    const calls = fake.methods.length;
    ok(await server.request('POST', '/tech/new-job', { kind: 'new_job_no_sale', visitDate: '2026-11-25', technicianId: tech.id, jobNumber: '7002', tradeId: pl.id, jobTypeId: pl.jobTypes[0].id, lead: 'Not Qualified', inspectionSheet: 'N/A', optionSheet: 'N/A' }));
    data = ok(await server.request('GET', '/missing-entries'));
    assert.deepEqual(data.flags.map((f) => f.jobNumber), ['7003']);
    assert.equal(fake.methods.length, calls, 'reading the list never contacts AroFlo');

    // Not Required (optional note) and Reopen, with history.
    ok(await server.request('POST', '/missing-entries/not-required', { jobNumber: '7003' }));
    assert.equal((await server.request('POST', '/missing-entries/not-required', { jobNumber: '7003' })).status, 409);
    data = ok(await server.request('GET', '/missing-entries'));
    assert.deepEqual(data.flags, []);
    assert.equal(data.notRequired[0].jobNumber, '7003');
    assert.equal(data.notRequired[0].note, '');
    ok(await server.request('POST', '/missing-entries/reopen', { jobNumber: '7003' }));
    ok(await server.request('POST', '/missing-entries/not-required', { jobNumber: '7003', note: 'Warranty visit' }));
    data = ok(await server.request('GET', '/missing-entries'));
    assert.equal(data.history.length, 2);
    assert.equal(data.history[0].note, 'Warranty visit');
    assert.ok(data.history[1].reopenedAt, 'the reopened entry keeps who/when');
    assert.equal((await server.request('POST', '/missing-entries/not-required', { jobNumber: '9999' })).status, 404);

    // Admin only.
    ok(await server.request('POST', '/users', { name: 'Staff', email: 'staff-mea@test.local', password: 'password123', role: 'staff' }));
    await server.login('staff-mea@test.local', 'password123');
    assert.equal((await server.request('GET', '/missing-entries')).status, 403);
    assert.equal((await server.request('POST', '/missing-entries/not-required', { jobNumber: '7003' })).status, 403);
  } finally {
    fake.restore();
    server.close();
  }
});

test('automatic check: an AroFlo failure is recorded and retried later, never crashes', async () => {
  const server = await startTestServer();
  const original = global.fetch;
  global.fetch = async (url, init) => (new URL(url).origin === 'http://mock.test' ? json(500, null) : original(url, init));
  try {
    dbRun("UPDATE app_settings SET value = '2026-11-25' WHERE key = 'missing_entries_auto_start'");
    const r = await runDueChecks(NOW);
    assert.deepEqual(r.map((x) => [x.day, x.ok]), [['2026-11-25', false]]);
    const c = dbAll('SELECT status, message FROM missing_entry_checks');
    assert.equal(c[0].status, 'error');
    assert.match(c[0].message, /AroFlo returned an error/);
    assert.deepEqual(daysDue(NOW), [], 'not retried straight away');
  } finally {
    global.fetch = original;
    server.close();
  }
});

test('sweeps: weekly every Monday from 5:30 am, monthly on the 1st from 6:00 am a week at a time; 1 Dec sweeps all of November', async () => {
  const server = await startTestServer();
  const fake = fakeAroflo();
  try {
    const { sweepChunksDue, recentChecks } = await import('../src/services/missingEntriesAuto.js');
    await server.login();
    ok(await server.request('POST', '/settings/technicians', { name: 'Tylor' }));
    dbRun("UPDATE app_settings SET value = '2026-11-30' WHERE key = 'missing_entries_auto_start'");
    const at = (iso) => sweepChunksDue(new Date(iso)).map((c) => `${c.sweep} ${c.from}..${c.to}`);
    // Tue 1 Dec 2026, 05:59 and 06:30 Adelaide.
    assert.deepEqual(at('2026-11-30T19:29:00Z'), [], 'before 6:00 am on the 1st: no monthly sweep yet');
    assert.deepEqual(at('2026-11-30T20:00:00Z'), [
      'monthly:2026-11 2026-11-01..2026-11-07',
      'monthly:2026-11 2026-11-08..2026-11-14',
      'monthly:2026-11 2026-11-15..2026-11-21',
      'monthly:2026-11 2026-11-22..2026-11-28',
      'monthly:2026-11 2026-11-29..2026-11-30',
    ], 'November, a week at a time (the week of 23–29 Nov ended before the start date, so no weekly sweep)');
    // Mon 7 Dec 2026, 05:00 and 05:35 Adelaide.
    assert.ok(!at('2026-12-06T18:30:00Z').some((x) => x.startsWith('weekly:')), 'before 5:30 am Monday: no weekly sweep yet');
    assert.ok(at('2026-12-06T19:05:00Z').includes('weekly:2026-11-30 2026-11-30..2026-12-06'));

    const results = await runDueChecks(new Date('2026-11-30T20:00:00Z'));
    assert.deepEqual(results.map((r) => r.sweep || 'nightly'), ['nightly', 'monthly:2026-11', 'monthly:2026-11', 'monthly:2026-11', 'monthly:2026-11', 'monthly:2026-11']);
    assert.ok(results.every((r) => r.ok));
    assert.deepEqual(await runDueChecks(new Date('2026-11-30T20:10:00Z')), [], 'each sweep runs once');
    const stored = dbAll('SELECT job_number FROM missing_entry_jobs ORDER BY job_number').map((r) => r.job_number);
    assert.deepEqual(stored, ['7001', '7002', '7003'], 'the November sweep found the jobs from 24–25 Nov, once each');
    assert.ok(fake.methods.every((m) => m === 'GET'));
    assert.equal(recentChecks(1)[0].label, 'Monthly sweep November (29 Nov–30 Nov)');
  } finally {
    fake.restore();
    server.close();
  }
});
