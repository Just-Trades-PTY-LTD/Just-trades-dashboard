import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

// A review can be logged without a technician (unknown) only with a note
// saying why; it counts in the Reviews report as "No technician (unknown)",
// and a technician can be added later by editing it.
test('review with no technician: needs a note, counts in the report, can be assigned later', async () => {
  const server = await startTestServer();
  try {
    await server.login();
    const tech = (await server.request('POST', '/settings/technicians', { name: 'Tylor' })).data;
    const base = { reviewDate: '2026-12-05', rating: 5, technicianIds: [] };

    const noNote = await server.request('POST', '/reviews', base);
    assert.equal(noNote.status, 400);
    assert.match(noNote.data.error, /don't know which technician/);

    const r = await server.request('POST', '/reviews', { ...base, notes: 'Google name only — not matched to a job' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(r.data.technicians, []);

    const rep = (await server.request('GET', '/reports/reviews?from=2026-12-01&to=2026-12-31')).data;
    assert.equal(rep.kpis.total, 1);
    assert.deepEqual(rep.byTechnician, [{ name: 'No technician (unknown)', total: 1, positive: 1 }]);
    const dd = (await server.request('GET', `/reports/reviews/drilldown?from=2026-12-01&to=2026-12-31&metric=total&scopeTechnician=${encodeURIComponent('No technician (unknown)')}`)).data;
    assert.equal(dd.count, 1);

    // Clearing the note while it still has no technician is refused.
    assert.equal((await server.request('PATCH', `/reviews/${r.data.id}`, { notes: '' })).status, 400);
    // Adding the technician later works (the note can then be cleared).
    const upd = await server.request('PATCH', `/reviews/${r.data.id}`, { technicianIds: [tech.id], notes: '' });
    assert.equal(upd.status, 200, JSON.stringify(upd.data));
    assert.deepEqual(upd.data.technicians.map((t) => t.name), ['Tylor']);
    const rep2 = (await server.request('GET', '/reports/reviews?from=2026-12-01&to=2026-12-31')).data;
    assert.deepEqual(rep2.byTechnician.map((t) => t.name), ['Tylor']);
  } finally {
    server.close();
  }
});
