import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import MissingEntriesTest from './MissingEntriesTest.jsx';
import { fmtDateTime } from '../../lib/displayDate.js';

// Missing entries (Admin only). The overnight check (5:00 am Adelaide, the
// previous day) saves the AroFlo Job Numbers technicians worked on; any not
// in the CRM are flagged here. A flag clears by itself once the Job Number
// is entered. "Not Required" (optional note) closes one; it can be reopened.
// The manual check below still runs for any dates and saves nothing.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (d) => {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : '—';
};
const visits = (j) => (j.firstVisitDate === j.lastVisitDate ? short(j.lastVisitDate) : `${short(j.firstVisitDate)} – ${short(j.lastVisitDate)}`);

function NotRequiredForm({ jobNumber, onDone, onCancel }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setBusy(true);
    setError('');
    try {
      await api.missingEntries.notRequired(jobNumber, note);
      onDone();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <div style={{ flexBasis: '100%', marginTop: 6 }} data-testid="me-not-required-form">
      <label style={{ fontSize: 12, fontWeight: 600 }}>Note (optional)</label>
      <textarea
        rows={2}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        style={{ width: '100%', marginTop: 4, padding: 6, border: '1px solid var(--border)', borderRadius: 5, font: 'inherit' }}
        placeholder="e.g. Warranty visit — no entry needed"
      />
      {error && <div className="notice error">{error}</div>}
      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <button className="btn btn-sm btn-primary" type="button" onClick={save} disabled={busy}>
          {busy ? 'Saving…' : 'Mark Not Required'}
        </button>
        <button className="btn btn-sm" type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export default function MissingEntries({ logEntryFor, onCountChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [marking, setMarking] = useState(null);
  const [showClosed, setShowClosed] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(() => {
    api.missingEntries
      .list()
      .then(setData)
      .catch((err) => setError(err.message));
  }, []);
  useEffect(load, [load]);
  // After Not Required / Reopen: reload, and refresh the Missing entries badges.
  const changed = () => {
    load();
    onCountChange?.();
  };

  async function reopen(jn) {
    if (!window.confirm(`Reopen JN ${jn}? It goes back on the list if it still isn't in the CRM.`)) return;
    try {
      await api.missingEntries.reopen(jn);
      changed();
    } catch (err) {
      setError(err.message);
    }
  }

  const last = data?.checks?.[0];
  return (
    <div data-testid="missing-entries">
      {error && <div className="notice error">{error}</div>}
      {!data ? (
        !error && <div className="empty-state">Loading…</div>
      ) : (
        <>
          <div className="panel" style={{ padding: 14, marginBottom: 12 }}>
            <div style={{ fontWeight: 600 }}>Missing entries — checked automatically every morning (Admin only)</div>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', margin: '4px 0 0' }}>
              At 5:00 am the CRM checks AroFlo for the previous day's technician jobs — labour entered or a booked visit, so jobs attended but
              not yet completed are included too (read-only) — and lists any Job Number not in the CRM — once
              per Job Number, however many visits. Every Monday (5:30 am) it re-checks the whole previous week, and on the 1st (6:00 am) the whole
              previous month, to catch labour entered in AroFlo late. A Job Number disappears from this list as soon as it's entered.
              {data.startDate ? ` Checking from ${short(data.startDate)} onwards.` : ''}
            </div>
            <div style={{ fontSize: 12, marginTop: 6 }} data-testid="me-last-check">
              {last
                ? `Last check: ${fmtDateTime(last.startedAt)} — ${last.label || short(last.checkDate)}: ${
                    last.status === 'ok'
                      ? `${last.jobNumbers} Job Number${last.jobNumbers === 1 ? '' : 's'} found${last.incomplete ? ' (incomplete — run a manual check for that day)' : ''}`
                      : last.status === 'error'
                        ? `couldn't complete — ${last.message} It will try again.`
                        : 'running…'
                  }`
                : 'The first automatic check runs at 5:00 am tomorrow.'}
            </div>
          </div>

          <div className="panel" style={{ padding: 14, marginBottom: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Not in the CRM ({data.flags.length})</div>
            {data.flags.length === 0 ? (
              <div className="empty-state">Nothing missing.</div>
            ) : (
              data.flags.map((j) => (
                <div key={j.jobNumber} className="list-row" style={{ flexWrap: 'wrap', alignItems: 'center', gap: 8 }} data-testid="me-flag">
                  <div style={{ flex: 1, minWidth: 260 }}>
                    <div style={{ fontSize: 13.5 }}>
                      <strong className="mono">JN {j.jobNumber}</strong> · {visits(j)} · {j.technicians || '—'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      AroFlo: {[j.arofloStatus, j.taskType, j.suburb].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </div>
                  <button className="btn btn-sm btn-primary" type="button" onClick={() => logEntryFor(j.jobNumber, j.firstVisitDate)}>
                    Log entry
                  </button>
                  <button className="btn btn-sm" type="button" onClick={() => setMarking(marking === j.jobNumber ? null : j.jobNumber)}>
                    Not Required…
                  </button>
                  {marking === j.jobNumber && (
                    <NotRequiredForm
                      jobNumber={j.jobNumber}
                      onCancel={() => setMarking(null)}
                      onDone={() => {
                        setMarking(null);
                        changed();
                      }}
                    />
                  )}
                </div>
              ))
            )}
          </div>

          <div className="panel" style={{ padding: 14, marginBottom: 12 }}>
            <button className="link-btn" type="button" onClick={() => setShowClosed((v) => !v)}>
              {showClosed ? 'Hide' : 'Show'} Not Required ({data.notRequired.length})
            </button>
            {showClosed &&
              (data.notRequired.length === 0 ? (
                <div className="empty-state">None.</div>
              ) : (
                data.notRequired.map((r) => (
                  <div key={r.jobNumber} className="list-row" style={{ flexWrap: 'wrap', gap: 8 }} data-testid="me-closed">
                    <div style={{ flex: 1, minWidth: 260, fontSize: 13 }}>
                      <strong className="mono">JN {r.jobNumber}</strong>
                      {r.lastVisitDate ? ` · ${visits(r)}` : ''}
                      <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                        Not Required — {r.markedBy} · {fmtDateTime(r.markedAt)}
                        {r.note ? ` · ${r.note}` : ''}
                      </div>
                    </div>
                    <button className="btn btn-sm" type="button" onClick={() => reopen(r.jobNumber)}>
                      Reopen…
                    </button>
                  </div>
                ))
              ))}
            <div style={{ marginTop: 8 }}>
              <button className="link-btn" type="button" onClick={() => setShowHistory((v) => !v)}>
                {showHistory ? 'Hide' : 'Show'} Not Required history
              </button>
              {showHistory && (
                <div style={{ fontSize: 12, marginTop: 6 }}>
                  {data.history.length === 0
                    ? 'No history yet.'
                    : data.history.map((h, i) => (
                        <div key={i} style={{ padding: '3px 0' }}>
                          JN {h.jobNumber}: marked Not Required by {h.markedBy} · {fmtDateTime(h.markedAt)}
                          {h.note ? ` (“${h.note}”)` : ''}
                          {h.reopenedAt ? ` — reopened by ${h.reopenedBy} · ${fmtDateTime(h.reopenedAt)}` : ''}
                        </div>
                      ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      <div style={{ fontWeight: 600, margin: '18px 0 8px' }}>Run check now (any dates — nothing is saved)</div>
      <MissingEntriesTest />
    </div>
  );
}
