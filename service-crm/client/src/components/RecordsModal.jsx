import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import CallHistory from '../pages/Calls/CallHistory.jsx';
import LogCall from '../pages/Calls/LogCall.jsx';
import JobHistory from '../pages/TechSales/JobHistory.jsx';
import LogEntry from '../pages/TechSales/LogEntry.jsx';

// Data Health → click a row: this pop-up shows the CRM entries behind it
// (matched by Job Number, invoice number or call) so it can be opened and
// fixed in place with the usual edit form — the same forms, rules and
// confirmations as everywhere else. Opening it changes nothing.
const norm = (v) => String(v ?? '').trim().toLowerCase();

export default function RecordsModal({ title, jobNumbers = [], invoiceNumber = '', callIds = [], showCalls, showEntries, jumpToJN, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // { kind: 'call' | 'entry', record }
  const [notice, setNoticeState] = useState(null);
  const [changed, setChanged] = useState(false);

  function setNotice(message, isError) {
    setNoticeState({ message, isError });
    setTimeout(() => setNoticeState(null), 5000);
  }

  const jns = jobNumbers.map(norm).filter(Boolean);
  const inv = norm(invoiceNumber);
  const ids = new Set(callIds.filter(Boolean).map(Number));

  async function load() {
    setError('');
    try {
      const [entries, calls] = await Promise.all([
        showEntries ? api.tech.entries({ includeArchived: true }) : Promise.resolve([]),
        showCalls ? api.calls.list({ includeArchived: true }) : Promise.resolve([]),
      ]);
      setData({
        entries: entries.filter((e) => jns.includes(norm(e.jobNumber)) || jns.includes(norm(e.newJobNumber)) || (inv && norm(e.invoiceNumber) === inv)),
        calls: calls.filter((c) => ids.has(Number(c.id)) || (!ids.size && jns.includes(norm(c.jobNumber)))),
      });
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => e.key === 'Escape' && !editing && close();
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  });

  function close() {
    onClose(changed);
  }

  async function saved() {
    setEditing(null);
    setChanged(true);
    await load();
  }

  const jump = (target, jn) => {
    onClose(changed);
    jumpToJN?.(target, jn);
  };

  return (
    <div
      className="drilldown-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !editing) close();
      }}
    >
      <div className="panel drilldown-panel" data-testid="records-modal">
        <div className="drilldown-header">
          <div>
            <div style={{ fontSize: 15, fontWeight: 600 }}>{title}</div>
            <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 2 }}>
              {editing ? 'Save to fix it — Data Health re-checks when you close this.' : 'Click Edit (or View) on an entry to open it.'}
            </div>
          </div>
          <button className="btn btn-sm" type="button" onClick={editing ? () => setEditing(null) : close}>
            {editing ? '← Back' : 'Close ✕'}
          </button>
        </div>
        {notice && <div className={`notice panel ${notice.isError ? 'error' : ''}`} style={{ margin: '0 20px 14px' }}>{notice.message}</div>}
        <div className="drilldown-body">
          {error ? (
            <div className="empty-state">{error}</div>
          ) : !data ? (
            <div className="empty-state">Loading…</div>
          ) : editing ? (
            editing.kind === 'call' ? (
              <LogCall editing={editing.record} onSaved={saved} onCancelEdit={() => setEditing(null)} setNotice={setNotice} />
            ) : (
              <LogEntry editing={editing.record} onSaved={saved} onCancelEdit={() => setEditing(null)} setNotice={setNotice} jumpToJN={jump} />
            )
          ) : (
            <>
              {showEntries && (
                <div style={{ marginBottom: 18 }}>
                  <div className="kpi-group-title">Jobs &amp; Sales entries</div>
                  {data.entries.length ? (
                    <JobHistory
                      rows={data.entries}
                      loading={false}
                      onEdit={(record) => setEditing({ kind: 'entry', record })}
                      onChanged={saved}
                      jumpToJN={jump}
                      setNotice={setNotice}
                      embedded
                    />
                  ) : (
                    <div className="home-quiet">No Jobs &amp; Sales entry found for this.</div>
                  )}
                </div>
              )}
              {showCalls && (
                <div>
                  <div className="kpi-group-title">Calls</div>
                  {data.calls.length ? (
                    <CallHistory
                      rows={data.calls}
                      loading={false}
                      onEdit={(record) => setEditing({ kind: 'call', record })}
                      onChanged={saved}
                      jumpToJN={jump}
                      setNotice={setNotice}
                      embedded
                    />
                  ) : (
                    <div className="home-quiet">No call found for this.</div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
