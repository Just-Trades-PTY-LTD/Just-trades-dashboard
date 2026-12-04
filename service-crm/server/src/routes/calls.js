import { recordItemGuard } from '../services/settingsCatalog.js';
import { Router } from 'express';
import { all, get, run, transaction } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { recordAudit, recordDeletion, getHistory, getHistoryCounts, getLastEditedInfo } from '../lib/audit.js';
import { mergeId } from '../lib/merge.js';
import { findLatestSaleForCancellation, findOriginalJob, isUserActive } from '../services/lookup.js';
import { buildCallHistoryWorkbook } from '../lib/xlsxHistory.js';
import { checkDetails, confirmationNeeded, applyDetails, detailsOf, checkCreditedTechnician, applyCreditedTechnician } from '../services/pendingCancellation.js';
import { adelaideDateStamp } from '../lib/adelaideTime.js';
import { quoteApprovedSaleIndex, saleForQuoteApprovedCall } from '../services/quoteApprovedSales.js';

const PENDING_CANCELLATION_TRACKED_FIELDS = ['sale_id', 'job_number', 'date_logged', 'credited_technician_id', 'trade_id', 'reason_id', 'comments'];

/**
 * Keeps a Pending Cancellation call's linked pending cancellation in step
 * with the call. Returns the pending_cancellation_id the calls row should
 * store (or null).
 *
 * - A new Pending Cancellation call (on create, or a call newly edited into
 *   one) creates its cancellation, linked to the job's original sale
 *   (never an Upsell) or, failing that, the job.
 * - Editing a call that already has its cancellation updates ONLY what this
 *   edit changed on the call (date, Job Number, trade, reason, notes);
 *   everything else on the cancellation — e.g. a credited technician
 *   corrected on the Technician & Sales page — is left as it is, and it is
 *   only re-linked to a sale when the Job Number itself changes.
 * - A call that was already a Pending Cancellation call but has no
 *   cancellation (it was deleted on the Technician & Sales page) never gets
 *   a new one from an unrelated edit.
 * - Changing the call to another type removes its cancellation, as before.
 * `previous` is the call row before this edit (null on create).
 */
function syncPendingCancellation({ previous, existingPendingCancellationId, callType, cancellationType, jobNumber, tradeId, cancellationReasonId, notes, callAt, userId, chosen = {} }) {
  const shouldHaveLink = callType === 'Cancellation' && cancellationType === 'Pending Cancellation' && !!jobNumber;

  if (!shouldHaveLink) {
    if (existingPendingCancellationId) {
      const before = get('SELECT * FROM pending_cancellations WHERE id = ?', [existingPendingCancellationId]);
      // Any earlier cancellation it superseded is released (and recorded) —
      // the earlier record itself is kept.
      for (const r of all('SELECT * FROM pending_cancellations WHERE superseded_by_id = ?', [existingPendingCancellationId])) {
        run('UPDATE pending_cancellations SET superseded_by_id = NULL WHERE id = ?', [r.id]);
        recordAudit({ entityType: 'pending_cancellation', entityId: r.id, before: r, after: { ...r, superseded_by_id: null }, fields: ['superseded_by_id'], userId });
      }
      run('DELETE FROM pending_cancellations WHERE id = ?', [existingPendingCancellationId]);
      if (before) {
        run('INSERT INTO audit_log (entity_type, entity_id, changes_json, changed_by_user_id) VALUES (?, ?, ?, ?)', [
          'pending_cancellation',
          existingPendingCancellationId,
          JSON.stringify({ deleted: { from: `JN ${before.job_number}`, to: 'Removed — its call is no longer a Pending Cancellation' } }),
          userId || null,
        ]);
      }
    }
    return null;
  }

  const wasPendingCancellationCall =
    previous && previous.call_type === 'Cancellation' && previous.cancellation_type === 'Pending Cancellation' && !!previous.job_number;
  if (!existingPendingCancellationId && wasPendingCancellationCall) {
    // Its cancellation was deleted on purpose; an edit to the call doesn't bring it back.
    return null;
  }

  const resolveLinks = () => {
    const sale = findLatestSaleForCancellation(jobNumber);
    // A job never sold has no sale to take a technician from; fall back to
    // the job's own (mandatory) Technician so it never ends up "Unassigned".
    const originalJob = sale ? null : findOriginalJob(jobNumber);
    return { sale, originalJob };
  };

  if (existingPendingCancellationId) {
    const before = get('SELECT * FROM pending_cancellations WHERE id = ?', [existingPendingCancellationId]);
    if (!before) return null;
    const changed = (a, b) => String(a ?? '') !== String(b ?? '');
    const fields = { ...before };
    if (changed(previous?.job_number, jobNumber)) {
      const { sale, originalJob } = resolveLinks();
      fields.job_number = jobNumber;
      fields.sale_id = sale?.id || null;
      fields.credited_technician_id = sale?.credited_technician_id || originalJob?.technician_id || null;
      if (!tradeId) fields.trade_id = sale?.trade_id || originalJob?.trade_id || null;
    }
    if (changed(previous?.call_at, callAt)) fields.date_logged = (callAt || '').slice(0, 10);
    if (changed(previous?.trade_id, tradeId) && tradeId) fields.trade_id = tradeId;
    if (changed(previous?.cancellation_reason_id, cancellationReasonId)) fields.reason_id = cancellationReasonId || null;
    if (changed(previous?.notes, notes)) fields.comments = notes || '';
    run(
      `UPDATE pending_cancellations SET sale_id=?, job_number=?, date_logged=?, credited_technician_id=?, trade_id=?,
        reason_id=?, comments=?, updated_at=datetime('now') WHERE id=?`,
      [fields.sale_id, fields.job_number, fields.date_logged, fields.credited_technician_id, fields.trade_id, fields.reason_id, fields.comments, existingPendingCancellationId]
    );
    recordAudit({
      entityType: 'pending_cancellation',
      entityId: existingPendingCancellationId,
      before,
      after: fields,
      fields: PENDING_CANCELLATION_TRACKED_FIELDS,
      userId,
    });
    return existingPendingCancellationId;
  }

  const { sale, originalJob } = resolveLinks();
  // A new cancellation saved with the call form's own choices (Stage 5): the
  // sale for the selected invoice and the chosen Credited technician are
  // used straight away, so its history shows only what staff chose.
  const fields = {
    sale_id: chosen.saleId || sale?.id || null,
    job_number: jobNumber,
    date_logged: (callAt || '').slice(0, 10),
    credited_technician_id: chosen.creditedTechnicianId !== undefined ? chosen.creditedTechnicianId : sale?.credited_technician_id || originalJob?.technician_id || null,
    trade_id: tradeId || sale?.trade_id || originalJob?.trade_id || null,
    reason_id: cancellationReasonId || null,
    comments: notes || '',
  };
  const { lastInsertRowid } = run(
    `INSERT INTO pending_cancellations (sale_id, job_number, date_logged, credited_technician_id, trade_id, reason_id, comments, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [fields.sale_id, fields.job_number, fields.date_logged, fields.credited_technician_id, fields.trade_id, fields.reason_id, fields.comments, userId]
  );
  recordAudit({
    entityType: 'pending_cancellation',
    entityId: lastInsertRowid,
    before: null,
    after: fields,
    fields: PENDING_CANCELLATION_TRACKED_FIELDS,
    userId,
  });
  return lastInsertRowid;
}

const TRACKED_FIELDS = [
  'direction',
  'handled_by_user_id',
  'call_type',
  'trade_id',
  'job_type_id',
  'lead_source_id',
  'booked',
  'not_booked_reason_id',
  'cancellation_type',
  'cancellation_reason_id',
  'call_back_reason_id',
  'job_number',
  'suburb',
  'notes',
];

function toRow(c) {
  return {
    id: c.id,
    archived: !!c.archived,
    callAt: c.call_at,
    direction: c.direction,
    handledByUserId: c.handled_by_user_id,
    handledByName: c.handled_by_name,
    callType: c.call_type,
    tradeId: c.trade_id,
    tradeName: c.trade_name,
    jobTypeId: c.job_type_id,
    jobTypeName: c.job_type_name,
    leadSourceId: c.lead_source_id,
    leadSourceName: c.lead_source_name,
    booked: c.booked,
    notBookedReasonId: c.not_booked_reason_id,
    notBookedReasonName: c.not_booked_reason_name,
    cancellationType: c.cancellation_type,
    cancellationReasonId: c.cancellation_reason_id,
    cancellationReasonName: c.cancellation_reason_name,
    callBackReasonId: c.call_back_reason_id,
    callBackReasonName: c.call_back_reason_name,
    jobNumber: c.job_number,
    suburb: c.suburb,
    notes: c.notes,
    followUp: !!c.follow_up,
    createdByUserId: c.created_by_user_id,
    createdByName: c.created_by_name,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    historyCount: c.historyCount || 0,
    // Stage 5: the linked Pending Cancellation's invoice and lost value
    // (edited only through this call), or null for any other call.
    pendingCancellation: c.pending_cancellation_id ? detailsOf(get('SELECT * FROM pending_cancellations WHERE id = ?', [c.pending_cancellation_id])) : null,
    // Derived separately, post-toRow(), from audit_log (see
    // getLastEditedInfo in listCalls() below) — never a direct column, since
    // there's no updated_by_user_id anywhere. Blank for a record with no
    // audit history at all (see that function's own comment).
    lastEditedByName: '',
    lastEditedAt: '',
  };
}

// Stage 5: validates the Pending Cancellation invoice / lost value sent with
// a Pending Cancellation call and works out whether staff must confirm
// first (superseding, or another cancellation already on that invoice).
// Returns { error } | { needsConfirmation } | { checked, confirm } | null.
function pendingCancellationDetailsStep(body, { callType, cancellationType, jobNumber, callAt, pc }) {
  const d = body.pendingCancellationDetails;
  if (!d || callType !== 'Cancellation' || cancellationType !== 'Pending Cancellation' || !jobNumber) return null;
  const checked = checkDetails(d, jobNumber);
  if (checked.error) return { error: checked.error };
  const confirm = confirmationNeeded(checked.values, pc?.id || null, String(callAt || '').slice(0, 10), pc || null);
  if (confirm && !d.confirmed) return { needsConfirmation: confirm };
  return { checked, confirm };
}

const SELECT_SQL = `
  SELECT c.*, u.name AS handled_by_name, cu.name AS created_by_name,
    tr.name AS trade_name, jt.name AS job_type_name, ls.name AS lead_source_name,
    nbr.name AS not_booked_reason_name, cr.name AS cancellation_reason_name, cbr.name AS call_back_reason_name
  FROM calls c
  LEFT JOIN users u ON u.id = c.handled_by_user_id
  LEFT JOIN users cu ON cu.id = c.created_by_user_id
  LEFT JOIN trades tr ON tr.id = c.trade_id
  LEFT JOIN job_types jt ON jt.id = c.job_type_id
  LEFT JOIN list_items ls ON ls.id = c.lead_source_id
  LEFT JOIN list_items nbr ON nbr.id = c.not_booked_reason_id
  LEFT JOIN list_items cr ON cr.id = c.cancellation_reason_id
  LEFT JOIN list_items cbr ON cbr.id = c.call_back_reason_id
`;

// `status` ('active' | 'archived' | 'all') is the tri-state Active/archived
// filter the Advanced Filters panel uses — it takes priority over the older
// `includeArchived` boolean (kept working unchanged for existing callers,
// e.g. reports.js's callsDrilldown(), which never pass `status` at all).
export function listCalls({
  from,
  to,
  handledByUserId,
  callType,
  jobNumber,
  suburb,
  tradeId,
  jobTypeId,
  direction,
  booked,
  createdByUserId,
  cancellationType,
  status,
  q,
  includeArchived,
} = {}) {
  const where = [];
  const params = [];
  if (status === 'archived') {
    where.push('c.archived = 1');
  } else if (status === 'all') {
    // no archived filter — every record regardless of status
  } else if (status === 'active') {
    where.push('c.archived = 0');
  } else if (!includeArchived || includeArchived === 'false') {
    where.push('c.archived = 0');
  }
  if (from) {
    where.push('c.call_at >= ?');
    params.push(from);
  }
  if (to) {
    where.push('c.call_at <= ?');
    params.push(`${to}T23:59`);
  }
  if (handledByUserId) {
    where.push('c.handled_by_user_id = ?');
    params.push(handledByUserId);
  }
  if (callType) {
    where.push('c.call_type = ?');
    params.push(callType);
  }
  if (jobNumber) {
    where.push('lower(trim(c.job_number)) = ?');
    params.push(String(jobNumber).trim().toLowerCase());
  }
  if (suburb) {
    where.push('lower(trim(c.suburb)) = ?');
    params.push(String(suburb).trim().toLowerCase());
  }
  if (tradeId) {
    where.push('c.trade_id = ?');
    params.push(tradeId);
  }
  if (jobTypeId) {
    where.push('c.job_type_id = ?');
    params.push(jobTypeId);
  }
  if (direction) {
    where.push('c.direction = ?');
    params.push(direction);
  }
  if (booked) {
    where.push('c.booked = ?');
    params.push(booked);
  }
  if (createdByUserId) {
    where.push('c.created_by_user_id = ?');
    params.push(createdByUserId);
  }
  if (cancellationType) {
    where.push('c.cancellation_type = ?');
    params.push(cancellationType);
  }
  // Free-text keyword search — job number, suburb and notes, the only
  // free-text fields this record actually carries (there is no customer
  // name or phone number stored anywhere on a call).
  if (q && String(q).trim()) {
    const key = `%${String(q).trim().toLowerCase()}%`;
    where.push('(lower(c.job_number) LIKE ? OR lower(c.suburb) LIKE ? OR lower(c.notes) LIKE ?)');
    params.push(key, key, key);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = all(`${SELECT_SQL} ${whereSql} ORDER BY c.call_at DESC`, params);
  const counts = getHistoryCounts('call', rows.map((r) => r.id));
  const lastEdited = getLastEditedInfo('call', rows.map((r) => r.id));
  // Quote approved calls: whether their Quote Approved Later sale is logged (read-only).
  const qalIndex = rows.some((r) => r.call_type === 'Quote approved') ? quoteApprovedSaleIndex() : null;
  return rows.map((r) => {
    const row = toRow(r);
    row.historyCount = counts[r.id] || 0;
    row.linkedJob = r.job_number ? !!findOriginalJob(r.job_number) : false;
    if (r.call_type === 'Quote approved') {
      const sale = saleForQuoteApprovedCall(qalIndex, r.job_number);
      row.quoteSale = sale ? { logged: true, saleId: sale.id, invoiceNumber: sale.invoiceNumber } : { logged: false };
    }
    const le = lastEdited[r.id];
    row.lastEditedByName = le?.by || '';
    row.lastEditedAt = le?.at || '';
    return row;
  });
}

export function createCallsRouter() {
  const router = Router();
  router.use(requireAuth);

  router.get('/', (req, res) => {
    res.json(listCalls(req.query));
  });

  router.get('/export.xlsx', async (req, res) => {
    const rows = listCalls(req.query);
    const lookups = {
      staff: new Map(all('SELECT id, name FROM users').map((u) => [String(u.id), u.name])),
      trades: new Map(all('SELECT id, name FROM trades').map((t) => [String(t.id), t.name])),
      jobTypes: new Map(all('SELECT id, name FROM job_types').map((t) => [String(t.id), t.name])),
    };
    const wb = buildCallHistoryWorkbook(rows, req.query, lookups);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="call-history-${adelaideDateStamp()}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  });

  router.get('/:id/history', (req, res) => {
    res.json(getHistory('call', req.params.id));
  });

  router.post('/', recordItemGuard({ table: null, commentField: 'notes' }), (req, res) => {
    const b = req.body || {};
    // Contact Method and Call Type both start blank in the UI now and must
    // be chosen before saving — this is the backend backstop for that same
    // rule. Editing an existing call is never blocked by this.
    if (!b.direction) return res.status(400).json({ error: 'Please select a Contact Method before saving.' });
    if (!b.callType) return res.status(400).json({ error: 'Please select a Call Type before saving.' });
    // Booked is required for every Lead, on every Contact Method — the
    // backend backstop for the same rule the frontend enforces. Unlike
    // Contact Method/Call Type above, this also applies when editing (below),
    // not just on create.
    if (b.callType === 'Lead' && !b.booked) {
      return res.status(400).json({ error: 'Please select whether this Lead was Booked before saving.' });
    }
    if (b.handledByUserId && !isUserActive(b.handledByUserId)) {
      return res.status(400).json({ error: 'This account has been deactivated and cannot be assigned to a new contact record.' });
    }
    const pcStep = pendingCancellationDetailsStep(b, { callType: b.callType, cancellationType: b.cancellationType, jobNumber: b.jobNumber, callAt: b.callAt, pc: null });
    if (pcStep?.error) return res.status(400).json({ error: pcStep.error });
    const pcTech = checkCreditedTechnician(b.pendingCancellationCreditedTechnicianId);
    if (pcTech.error) return res.status(400).json({ error: pcTech.error });
    if (pcStep?.needsConfirmation) return res.status(409).json({ error: pcStep.needsConfirmation.message, needsConfirmation: pcStep.needsConfirmation });
    const lastInsertRowid = transaction(() => {
      const pendingCancellationId = syncPendingCancellation({
        chosen: { saleId: pcStep?.checked?.saleId || null, creditedTechnicianId: pcTech.skip ? undefined : pcTech.id },
        existingPendingCancellationId: null,
        callType: b.callType,
        cancellationType: b.cancellationType || '',
        jobNumber: b.jobNumber || '',
        tradeId: b.tradeId || null,
        cancellationReasonId: b.cancellationReasonId || null,
        notes: b.notes || '',
        callAt: b.callAt,
        userId: req.user.id,
      });
      if (pendingCancellationId && pcStep?.checked) {
        applyDetails(pendingCancellationId, pcStep.checked, { supersedeIds: pcStep.confirm?.kind === 'supersede' ? pcStep.confirm.ids : [] }, req.user.id);
      }
      if (pendingCancellationId && !pcTech.skip) applyCreditedTechnician(pendingCancellationId, pcTech.id, req.user.id);
      const values = {
        call_at: b.callAt,
        direction: b.direction,
        handled_by_user_id: b.handledByUserId || null,
        call_type: b.callType,
        trade_id: b.tradeId || null,
        job_type_id: b.jobTypeId || null,
        lead_source_id: b.leadSourceId || null,
        booked: b.booked || '',
        not_booked_reason_id: b.notBookedReasonId || null,
        cancellation_type: b.cancellationType || '',
        cancellation_reason_id: b.cancellationReasonId || null,
        call_back_reason_id: b.callBackReasonId || null,
        job_number: b.jobNumber || '',
        suburb: b.suburb || '',
        notes: b.notes || '',
      };
      const { lastInsertRowid: id } = run(
        `INSERT INTO calls (call_at, direction, handled_by_user_id, call_type, trade_id, job_type_id, lead_source_id,
          booked, not_booked_reason_id, cancellation_type, cancellation_reason_id, call_back_reason_id, job_number,
          pending_cancellation_id, suburb, notes, follow_up, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          values.call_at,
          values.direction,
          values.handled_by_user_id,
          values.call_type,
          values.trade_id,
          values.job_type_id,
          values.lead_source_id,
          values.booked,
          values.not_booked_reason_id,
          values.cancellation_type,
          values.cancellation_reason_id,
          values.call_back_reason_id,
          values.job_number,
          pendingCancellationId,
          values.suburb,
          values.notes,
          b.followUp ? 1 : 0,
          req.user.id,
        ]
      );
      recordAudit({ entityType: 'call', entityId: id, before: null, after: values, fields: TRACKED_FIELDS, userId: req.user.id });
      return id;
    });
    res.status(201).json(toRow(get(`${SELECT_SQL} WHERE c.id = ?`, [lastInsertRowid])));
  });

  router.patch('/:id', recordItemGuard({ table: 'calls', commentField: 'notes' }), (req, res) => {
    const existing = get('SELECT * FROM calls WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Call not found.' });
    const b = req.body || {};
    const next = {
      call_at: b.callAt ?? existing.call_at,
      direction: b.direction ?? existing.direction,
      handled_by_user_id: mergeId(b.handledByUserId, existing.handled_by_user_id),
      call_type: b.callType ?? existing.call_type,
      trade_id: mergeId(b.tradeId, existing.trade_id),
      job_type_id: mergeId(b.jobTypeId, existing.job_type_id),
      lead_source_id: mergeId(b.leadSourceId, existing.lead_source_id),
      booked: b.booked ?? existing.booked,
      not_booked_reason_id: mergeId(b.notBookedReasonId, existing.not_booked_reason_id),
      cancellation_type: b.cancellationType ?? existing.cancellation_type,
      cancellation_reason_id: mergeId(b.cancellationReasonId, existing.cancellation_reason_id),
      call_back_reason_id: mergeId(b.callBackReasonId, existing.call_back_reason_id),
      job_number: b.jobNumber ?? existing.job_number,
      suburb: b.suburb ?? existing.suburb,
      notes: b.notes ?? existing.notes,
      follow_up: b.followUp !== undefined ? (b.followUp ? 1 : 0) : existing.follow_up,
    };
    // Booked is required for every Lead. An existing record saved before this
    // rule existed (or before it was a Lead) can still be viewed with Booked
    // blank, but saving it again while it's a Lead requires an answer first —
    // this checks the record's state *after* this edit, not just what was
    // sent, so it also catches a call being edited into a Lead.
    if (next.call_type === 'Lead' && !next.booked) {
      return res.status(400).json({ error: 'Please select whether this Lead was Booked before saving.' });
    }
    const existingPc = existing.pending_cancellation_id ? get('SELECT * FROM pending_cancellations WHERE id = ?', [existing.pending_cancellation_id]) : null;
    const pcStep = pendingCancellationDetailsStep(b, { callType: next.call_type, cancellationType: next.cancellation_type, jobNumber: next.job_number, callAt: next.call_at, pc: existingPc });
    if (pcStep?.error) return res.status(400).json({ error: pcStep.error });
    const pcTech = checkCreditedTechnician(b.pendingCancellationCreditedTechnicianId);
    if (pcTech.error) return res.status(400).json({ error: pcTech.error });
    if (pcStep?.needsConfirmation) return res.status(409).json({ error: pcStep.needsConfirmation.message, needsConfirmation: pcStep.needsConfirmation });
    transaction(() => {
      const pendingCancellationId = syncPendingCancellation({
        chosen: { saleId: pcStep?.checked?.saleId || null, creditedTechnicianId: pcTech.skip ? undefined : pcTech.id },
        previous: existing,
        existingPendingCancellationId: existing.pending_cancellation_id,
        callType: next.call_type,
        cancellationType: next.cancellation_type,
        jobNumber: next.job_number,
        tradeId: next.trade_id,
        cancellationReasonId: next.cancellation_reason_id,
        notes: next.notes,
        callAt: next.call_at,
        userId: req.user.id,
      });
      if (pendingCancellationId && pcStep?.checked) {
        applyDetails(pendingCancellationId, pcStep.checked, { supersedeIds: pcStep.confirm?.kind === 'supersede' ? pcStep.confirm.ids : [] }, req.user.id);
      }
      if (pendingCancellationId && !pcTech.skip) applyCreditedTechnician(pendingCancellationId, pcTech.id, req.user.id);
      run(
        `UPDATE calls SET call_at=?, direction=?, handled_by_user_id=?, call_type=?, trade_id=?, job_type_id=?,
          lead_source_id=?, booked=?, not_booked_reason_id=?, cancellation_type=?, cancellation_reason_id=?,
          call_back_reason_id=?, job_number=?, pending_cancellation_id=?, suburb=?, notes=?, follow_up=?,
          updated_at=datetime('now') WHERE id=?`,
        [
          next.call_at,
          next.direction,
          next.handled_by_user_id,
          next.call_type,
          next.trade_id,
          next.job_type_id,
          next.lead_source_id,
          next.booked,
          next.not_booked_reason_id,
          next.cancellation_type,
          next.cancellation_reason_id,
          next.call_back_reason_id,
          next.job_number,
          pendingCancellationId,
          next.suburb,
          next.notes,
          next.follow_up,
          req.params.id,
        ]
      );
    });
    recordAudit({
      entityType: 'call',
      entityId: Number(req.params.id),
      before: existing,
      after: next,
      fields: TRACKED_FIELDS,
      userId: req.user.id,
    });
    res.json(toRow(get(`${SELECT_SQL} WHERE c.id = ?`, [req.params.id])));
  });

  // Archive / unarchive moved to /api/archive (admins only, confirmed plan,
  // linked pending cancellation, one transaction) — see routes/archive.js.

  router.delete('/:id', (req, res) => {
    transaction(() => {
      const call = get('SELECT * FROM calls WHERE id = ?', [req.params.id]);
      // Recorded in history first: who deleted it, when, and what it was.
      recordDeletion({ entityType: 'call', entityId: Number(req.params.id), record: call, fields: TRACKED_FIELDS, userId: req.user.id });
      if (call?.pending_cancellation_id) {
        const pc = get('SELECT * FROM pending_cancellations WHERE id = ?', [call.pending_cancellation_id]);
        recordDeletion({ entityType: 'pending_cancellation', entityId: call.pending_cancellation_id, record: pc, fields: PENDING_CANCELLATION_TRACKED_FIELDS, userId: req.user.id });
      }
      run('DELETE FROM calls WHERE id = ?', [req.params.id]);
      if (call?.pending_cancellation_id) run('DELETE FROM pending_cancellations WHERE id = ?', [call.pending_cancellation_id]);
    });
    res.json({ ok: true });
  });

  return router;
}
