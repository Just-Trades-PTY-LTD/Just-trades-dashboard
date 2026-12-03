import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import ArchiveDialog from '../../components/ArchiveDialog.jsx';
import { fmtDate, fmtDateTime } from '../../lib/displayDate.js';
import RecordsModal from '../../components/RecordsModal.jsx';

// Which entries a row opens: its Job Number(s) / invoice in Jobs & Sales,
// and the call(s) for call-based checks.
const CALL_CHECKS = new Set(['bookedLeadNoJobNumber', 'quoteApprovedNoSale', 'conflictingLeadSources', 'pendingCancellationNotRecorded', 'pendingCancellationOnUpsell']);
function recordsFor(c, r) {
  const jobNumbers = [...new Set([r.jobNumber, r.saleJobNumber, r.linkedJobNumber, r.newJobNumber].map((v) => String(v ?? '').trim()).filter(Boolean))];
  return {
    title: `${c.title}${jobNumbers.length ? ` — JN ${jobNumbers.join(' / ')}` : r.invoiceNumber ? ` — invoice ${r.invoiceNumber}` : ''}`,
    jobNumbers,
    invoiceNumber: c.id === 'duplicateInvoices' ? r.invoiceNumber : '',
    callIds: r.callId ? [r.callId] : [],
    showCalls: CALL_CHECKS.has(c.id),
    showEntries: c.id !== 'bookedLeadNoJobNumber',
  };
}

// Settings -> Data health. Read-only: lists existing records affected by
// each known data issue (see server/src/services/dataHealth.js), so any fix
// can be judged against real data before it's built. Running the checks
// never changes anything. The one exception on this page is a deliberate,
// per-record admin action ("Correct knock-back flag" on check 8), which only
// changes anything after its own preview is confirmed (see ArchiveDialog).
// Settings is admins-only, so these actions are too (the server enforces it).

const LABELS = {
  jobNumber: 'Job Number',
  saleJobNumber: 'Sale Job Number',
  linkedJobNumber: 'Linked job',
  newJobNumber: 'New Job Number',
  previousSale: 'Previous approved sale',
  visitDate: 'Visit date',
  saleDateLogged: 'Sale date logged',
  technician: 'Technician',
  jobTechnician: 'Job technician',
  saleCreditedTechnician: 'Sale credited to',
  creditedTechnician: 'Credited technician',
  invoiceNumber: 'Invoice',
  invoiceDate: 'Invoice date',
  saleValue: 'Value ex GST',
  upsellValue: 'Upsell value',
  saleStatus: 'Converting sale',
  lead: 'Lead',
  saleMade: 'Sale made',
  storedKnockback: 'Stored knockback',
  expectedKnockback: 'Should be',
  tradeDiffers: 'Trade differs',
  jobTypeDiffers: 'Job type differs',
  dateLogged: 'Date logged',
  activeJobs: 'Active jobs',
  visits: 'Visits',
  inspectionSheet: 'Inspection sheet',
  optionSheet: 'Option sheet',
  sales: 'Sales',
  entries: 'Entries',
  callDate: 'Call date',
  leadSource: 'Lead source',
  handledBy: 'Handled by',
  suburb: 'Suburb',
  bookedLeadCalls: 'Booked Lead calls',
  calls: 'Calls',
  conflict: 'Needs separate review',
};

function cell(key, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'callDate') return fmtDateTime(value);
  if (/Date(Logged)?$/.test(key) || key === 'dateLogged' || key === 'visitDate') return fmtDate(value);
  if (key === 'saleValue' || key === 'upsellValue') return `$${Number(value).toLocaleString('en-AU', { maximumFractionDigits: 2 })}`;
  return String(value);
}

function Check({ c, onAction, onOpen }) {
  const [open, setOpen] = useState(false);
  const clean = c.count === 0;
  return (
    <div className="panel" style={{ padding: 16, marginBottom: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <span className={`badge ${clean ? 'badge-success' : 'badge-warn'}`}>{clean ? 'None found' : `${c.count} found`}</span>
        <div style={{ fontSize: 14, fontWeight: 600, flex: '1 1 300px' }}>{c.title}</div>
        <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
          {c.finding === 'Lead rules' ? 'From the Lead Qualification change' : typeof c.finding === 'number' ? `Bug test finding ${c.finding}` : c.finding}
        </span>
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 6 }}>{c.explanation}</div>
      {!clean && (
        <>
          {c.effect && <div style={{ fontSize: 12.5, marginTop: 6 }}>{c.effect}</div>}
          {open && <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 6 }}>Click a row to open that entry and fix it.</div>}
          <button className="btn btn-sm" type="button" style={{ marginTop: 8 }} onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide records' : `Show ${c.count} record${c.count === 1 ? '' : 's'}`}
          </button>
          {open && (
            <div style={{ overflowX: 'auto', marginTop: 8 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    {c.columns.map((k) => (
                      <th key={k}>{LABELS[k] || k}</th>
                    ))}
                    {c.action && <th></th>}
                  </tr>
                </thead>
                <tbody>
                  {c.rows.map((r, i) => (
                    <tr key={i} className="clickable-row" onClick={() => onOpen(recordsFor(c, r))} title="Open this entry to fix it">
                      {c.columns.map((k) => (
                        <td key={k}>{cell(k, r[k])}</td>
                      ))}
                      {c.action === 'correctKnockbackFlag' && (
                        <td>
                          {r.conflict ? (
                            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>Not available — review the conflict first</span>
                          ) : (
                            <button
                              className="btn btn-sm"
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onAction({ knockbackFlagJobId: r.jobId });
                              }}
                            >
                              Correct knockback flag…
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function DataHealth({ jumpToJN }) {
  const [state, setState] = useState({ loading: true });
  const [actionRequest, setActionRequest] = useState(null);
  const [notice, setNotice] = useState('');
  const [records, setRecords] = useState(null);

  function run() {
    setState({ loading: true });
    api.dataHealth
      .run()
      .then((data) => setState({ data }))
      .catch((err) => setState({ error: err.message || 'The checks could not be run.' }));
  }
  useEffect(run, []);

  const found = state.data?.checks.filter((c) => c.count > 0).length ?? 0;
  return (
    <div>
      <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 14 }}>
        Lists existing records affected by each known data issue, so any fix can be checked against real data before it's built.
        Running these checks never changes, links or recalculates anything; the only change this page can make is an action you choose
        on a specific record and confirm.
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14 }}>
        <button className="btn" type="button" onClick={run} disabled={state.loading}>
          {state.loading ? 'Checking…' : 'Run checks again'}
        </button>
        {state.data && (
          <span style={{ fontSize: 12.5 }}>
            {found === 0 ? 'No issues found.' : `${found} of ${state.data.checks.length} checks found records.`} Checked{' '}
            {new Date(state.data.generatedAt).toLocaleString('en-AU', { timeZone: 'Australia/Adelaide' })}.
          </span>
        )}
      </div>
      {state.error && <div className="notice error panel">{state.error}</div>}
      {notice && <div className="notice panel" style={{ marginBottom: 12 }}>{notice}</div>}
      {state.data?.checks.map((c) => (
        <Check key={c.id} c={c} onAction={setActionRequest} onOpen={setRecords} />
      ))}
      {records && (
        <RecordsModal
          {...records}
          jumpToJN={jumpToJN}
          onClose={(changed) => {
            setRecords(null);
            if (changed) run();
          }}
        />
      )}
      {actionRequest && (
        <ArchiveDialog
          request={actionRequest}
          onCancel={() => setActionRequest(null)}
          onDone={(res) => {
            setActionRequest(null);
            setNotice(`Done: ${res.changes.join('; ')}. Recorded in Activity history.`);
            run();
          }}
        />
      )}
    </div>
  );
}
