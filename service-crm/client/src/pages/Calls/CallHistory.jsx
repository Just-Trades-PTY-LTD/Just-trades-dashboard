import { Fragment, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api.js';
import { useSettings } from '../../lib/SettingsContext.jsx';
import { usePersistentFilters } from '../../lib/usePersistentFilters.js';
import { DateField, FilterSelect, TextField, Checkbox, SelectField, AdvancedFiltersToggle } from '../../components/Fields.jsx';
import { formatHistoryEntry } from '../../lib/audit.js';
import { contactMethodLabel, CONTACT_METHOD_OPTIONS } from '../../lib/contactMethods.js';
import { withInactiveLabel } from '../../lib/activeOptions.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import ArchiveDialog from '../../components/ArchiveDialog.jsx';
import { fmtDateTime } from '../../lib/displayDate.js';
import PhoneFilters, { countActive } from '../../components/PhoneFilters.jsx';
import { usePaged, Pager } from '../../components/Pager.jsx';
import RowMenu from '../../components/RowMenu.jsx';

const CALL_TYPES = ['Lead', 'Not lead', 'Quote approved', 'Call back', 'Cancellation'];
const CANCELLATION_TYPES = ['New Job Cancellation', 'Pending Cancellation'];
const NOTES_PREVIEW_LENGTH = 60;

// Every Advanced Filters field, blank by default. Kept separate from the
// always-visible quick filters below purely so "how many are active" can be
// counted and so Clear All only ever touches these, never the quick ones.
const EMPTY_ADVANCED = {
  suburb: '',
  tradeId: '',
  jobTypeId: '',
  direction: '',
  booked: '',
  createdByUserId: '',
  cancellationType: '',
  status: '',
};

function notesPreview(notes) {
  if (!notes) return null;
  const trimmed = notes.trim();
  return trimmed.length > NOTES_PREVIEW_LENGTH ? `${trimmed.slice(0, NOTES_PREVIEW_LENGTH)}…` : trimmed;
}

function emptyFilters() {
  return { from: '', to: '', handledByUserId: '', callType: '', jobNumber: '', includeArchived: false, q: '', ...EMPTY_ADVANCED };
}

export default function CallHistory({ rows, loading, onEdit, onChanged, jumpToJN, initialJobNumber, setNotice, embedded, logQuoteSaleFor }) {
  const settings = useSettings();
  const [filters, setFilters] = usePersistentFilters('crm.calls.historyFilters', emptyFilters, embedded);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Advanced Filters fields are "draft until applied" — typing here never
  // changes what's shown until "Apply Filters" is clicked, unlike the quick
  // filters above (and the keyword search), which stay live/instant exactly
  // as they always have.
  const [draft, setDraft] = useState(EMPTY_ADVANCED);
  const [expandedId, setExpandedId] = useState(null);
  const [history, setHistory] = useState([]);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  // Archive/unarchive is admins only (the server enforces it too) and always
  // goes through ArchiveDialog's preview + confirmation.
  const isAdmin = useAuth().user?.role === 'admin';
  const [archiveRequest, setArchiveRequest] = useState(null);

  useEffect(() => {
    if (initialJobNumber) setFilters((f) => ({ ...f, jobNumber: initialJobNumber }));
  }, [initialJobNumber]);

  // Clear the selection whenever the filters change, so a selection never
  // silently carries over onto a different set of rows than what was picked.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [filters]);

  function patch(p) {
    setFilters((f) => ({ ...f, ...p }));
  }

  function toggleAdvanced() {
    if (!advancedOpen) {
      // Opening the panel seeds the draft from whatever's currently applied,
      // so re-opening it never silently discards an already-applied value.
      setDraft({ ...EMPTY_ADVANCED, ...Object.fromEntries(Object.keys(EMPTY_ADVANCED).map((k) => [k, filters[k]])) });
    }
    setAdvancedOpen((o) => !o);
  }

  function applyAdvanced() {
    patch(draft);
  }

  function clearAdvanced() {
    setDraft(EMPTY_ADVANCED);
    patch(EMPTY_ADVANCED);
  }

  const advancedActiveCount = Object.keys(EMPTY_ADVANCED).filter((k) => filters[k] && filters[k] !== '').length;

  // Suburb options for the Advanced Filters dropdown — drawn from this
  // page's own already-loaded records (never a separate/duplicate settings
  // list), so it only ever lists suburbs that actually appear in Call
  // History, never an unrelated one from the Settings suburbs master list.
  const suburbOptions = useMemo(() => {
    const set = new Set(rows.map((c) => (c.suburb || '').trim()).filter(Boolean));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const filtered = rows.filter((c) => {
    if (filters.status === 'archived') {
      if (!c.archived) return false;
    } else if (filters.status === 'all') {
      // no status filter — every record regardless of archived state
    } else if (filters.status === 'active') {
      if (c.archived) return false;
    } else if (!filters.includeArchived && c.archived) {
      return false;
    }
    if (filters.from && (c.callAt || '') < filters.from) return false;
    if (filters.to && (c.callAt || '') > `${filters.to}T23:59`) return false;
    if (filters.handledByUserId && String(c.handledByUserId) !== String(filters.handledByUserId)) return false;
    if (filters.callType && c.callType !== filters.callType) return false;
    if (filters.jobNumber && c.jobNumber.trim().toLowerCase() !== filters.jobNumber.trim().toLowerCase()) return false;
    if (filters.suburb && (c.suburb || '').trim().toLowerCase() !== filters.suburb.trim().toLowerCase()) return false;
    if (filters.tradeId && String(c.tradeId) !== String(filters.tradeId)) return false;
    if (filters.jobTypeId && String(c.jobTypeId) !== String(filters.jobTypeId)) return false;
    if (filters.direction && c.direction !== filters.direction) return false;
    if (filters.booked && c.booked !== filters.booked) return false;
    if (filters.createdByUserId && String(c.createdByUserId) !== String(filters.createdByUserId)) return false;
    if (filters.cancellationType && c.cancellationType !== filters.cancellationType) return false;
    if (filters.q && filters.q.trim()) {
      const key = filters.q.trim().toLowerCase();
      const haystack = `${c.jobNumber || ''} ${c.suburb || ''} ${c.notes || ''}`.toLowerCase();
      if (!haystack.includes(key)) return false;
    }
    return true;
  });

  // Only currently-visible, not-yet-archived rows can be selected — Select
  // All only ever selects what's on screen (this page, under the active
  // filters), and
  // there's nothing useful to "archive" on a row that's already archived.
  // 50 at a time (see components/Pager.jsx); back to page 1 when filters change.
  const paged = usePaged(filtered, JSON.stringify(filters));
  const selectableRows = paged.rows.filter((c) => !c.archived);
  const allSelected = selectableRows.length > 0 && selectableRows.every((c) => selectedIds.has(c.id));

  function toggleSelectAll() {
    setSelectedIds(allSelected ? new Set() : new Set(selectableRows.map((c) => c.id)));
  }

  function toggleSelected(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function archiveSelected() {
    const items = [...selectedIds].map((id) => ({ kind: 'call', id }));
    if (items.length) setArchiveRequest({ items, archived: true });
  }

  function toggleArchive(id, archived) {
    setArchiveRequest({ items: [{ kind: 'call', id }], archived });
  }

  function archiveDone(res) {
    const n = res.entries;
    setArchiveRequest(null);
    setSelectedIds(new Set());
    setNotice(`${n} call${n === 1 ? '' : 's'} ${archiveRequest.archived ? 'archived' : 'unarchived'}${res.linkedChanges.length ? `, plus ${res.linkedChanges.length} linked change${res.linkedChanges.length === 1 ? '' : 's'}` : ''}.`);
    onChanged();
  }

  async function remove(id) {
    if (!window.confirm('Delete this call permanently?')) return;
    await api.calls.remove(id);
    onChanged();
  }

  async function toggleHistory(call) {
    if (expandedId === call.id) {
      setExpandedId(null);
      return;
    }
    const h = await api.calls.history(call.id);
    setHistory(h);
    setExpandedId(call.id);
  }

  return (
    <div>
      {embedded ? (
        // This log is already a fixed set of records (a report drill-down) —
        // no filter bar, and no Export link, since that would export
        // everything matching these blank filters instead of just this set.
        isAdmin && selectedIds.size > 0 && (
          <div className="panel" style={{ padding: 16, marginBottom: 16, display: 'flex', gap: 12, alignItems: 'center' }}>
            <button className="btn btn-primary" type="button" onClick={archiveSelected}>
              Archive selected ({selectedIds.size})
            </button>
          </div>
        )
      ) : (
        <>
          <PhoneFilters activeCount={countActive(filters, emptyFilters())} summary={`${filtered.length} calls`}>
            <div className="panel" style={{ padding: 16, marginBottom: 12, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }} data-unsaved-ignore>
              <DateField label="From" value={filters.from} onChange={(v) => patch({ from: v })} />
              <DateField label="To" value={filters.to} onChange={(v) => patch({ to: v })} />
              <FilterSelect
                label="Staff"
                value={filters.handledByUserId}
                onChange={(v) => patch({ handledByUserId: v })}
                options={withInactiveLabel(settings.staffAll)}
              />
              <FilterSelect label="Call type" value={filters.callType} onChange={(v) => patch({ callType: v })} options={CALL_TYPES} />
              <TextField label="Job number" value={filters.jobNumber} onChange={(v) => patch({ jobNumber: v })} mono maxWidth={160} />
              <TextField
                label="Keyword search"
                placeholder="Job #, suburb, notes…"
                value={filters.q}
                onChange={(v) => patch({ q: v })}
                maxWidth={200}
              />
              <div style={{ paddingBottom: 8 }}>
                <Checkbox label="Include archived" checked={filters.includeArchived} onChange={(v) => patch({ includeArchived: v })} />
              </div>
              <button className="btn" type="button" onClick={() => setFilters(emptyFilters())}>
                Clear filters
              </button>
              <AdvancedFiltersToggle open={advancedOpen} onToggle={toggleAdvanced} activeCount={advancedActiveCount} />
              {isAdmin && selectedIds.size > 0 && (
                <button className="btn btn-primary" type="button" onClick={archiveSelected}>
                  Archive selected ({selectedIds.size})
                </button>
              )}
              <a className="btn btn-primary" style={{ marginLeft: 'auto' }} href={api.calls.exportXlsxUrl(filters)}>
                Export to Excel
              </a>
              <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>{filtered.length} calls</div>
            </div>
          </PhoneFilters>

          {advancedOpen && (
            <div className="panel" style={{ padding: 16, marginBottom: 16 }} data-unsaved-ignore>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Advanced Filters</div>
              <div className="grid-form">
                <FilterSelect label="Suburb" value={draft.suburb} onChange={(v) => setDraft((d) => ({ ...d, suburb: v }))} options={suburbOptions} />
                <FilterSelect
                  label="Trade"
                  value={draft.tradeId}
                  onChange={(v) => setDraft((d) => ({ ...d, tradeId: v, jobTypeId: '' }))}
                  options={settings.trades}
                />
                <FilterSelect
                  label="Job type"
                  value={draft.jobTypeId}
                  onChange={(v) => setDraft((d) => ({ ...d, jobTypeId: v }))}
                  options={draft.tradeId ? settings.jobTypesFor(draft.tradeId) : []}
                />
                <FilterSelect
                  label="Contact Method"
                  value={draft.direction}
                  onChange={(v) => setDraft((d) => ({ ...d, direction: v }))}
                  options={CONTACT_METHOD_OPTIONS}
                />
                <FilterSelect label="Booked" value={draft.booked} onChange={(v) => setDraft((d) => ({ ...d, booked: v }))} options={['Yes', 'No']} />
                <FilterSelect
                  label="Created By"
                  value={draft.createdByUserId}
                  onChange={(v) => setDraft((d) => ({ ...d, createdByUserId: v }))}
                  options={withInactiveLabel(settings.staffAll)}
                />
                <FilterSelect
                  label="Cancellation type"
                  value={draft.cancellationType}
                  onChange={(v) => setDraft((d) => ({ ...d, cancellationType: v }))}
                  options={CANCELLATION_TYPES}
                />
                <SelectField
                  label="Status"
                  value={draft.status}
                  onChange={(v) => setDraft((d) => ({ ...d, status: v }))}
                  options={[
                    { id: 'active', name: 'Active only' },
                    { id: 'archived', name: 'Archived only' },
                    { id: 'all', name: 'All (active + archived)' },
                  ]}
                  placeholder="Same as Include archived above"
                />
              </div>
              <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
                <button className="btn btn-primary" type="button" onClick={applyAdvanced}>
                  Apply Filters
                </button>
                <button className="btn" type="button" onClick={clearAdvanced}>
                  Clear All
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <div className="panel table-scroll">
        {loading ? (
          <div className="empty-state">Loading…</div>
        ) : filtered.length === 0 ? (
          <div className="empty-state">No calls match these filters yet.</div>
        ) : (
          <table className="data-table list-cards calls-cards">
            <thead>
              <tr>
                <th>
                  {isAdmin && (
                    <input
                      data-unsaved-ignore
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleSelectAll}
                      disabled={selectableRows.length === 0}
                      title="Select all"
                    />
                  )}
                </th>
                <th>Date / time</th>
                <th>Contact Method</th>
                <th>Staff</th>
                <th>Call type</th>
                <th>Trade / job type</th>
                <th>Suburb</th>
                <th>Outcome</th>
                <th>JN</th>
                <th>Comments</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.map((c) => (
                <Fragment key={c.id}>
                  <tr style={c.archived ? { opacity: 0.55 } : undefined}>
                    <td>
                      {isAdmin && !c.archived && (
                        <input type="checkbox" data-unsaved-ignore checked={selectedIds.has(c.id)} onChange={() => toggleSelected(c.id)} />
                      )}
                    </td>
                    <td className="nowrap">{fmtDateTime(c.callAt)}</td>
                    <td>{contactMethodLabel(c.direction)}</td>
                    <td>{c.handledByName || '—'}</td>
                    <td>
                      {c.callType}
                      {c.archived ? ' (archived)' : ''}
                    </td>
                    <td>
                      {c.tradeName}
                      {c.jobTypeName ? ` — ${c.jobTypeName}` : ''}
                    </td>
                    <td>{c.suburb}</td>
                    <td>
                      {c.callType === 'Cancellation' && (
                        <span className="badge badge-alert">
                          {c.cancellationType || 'Cancelled'}
                          {c.cancellationReasonName ? `: ${c.cancellationReasonName}` : ''}
                        </span>
                      )}
                      {c.callType === 'Lead' && c.booked === 'Yes' && <span className="badge badge-success">Booked</span>}
                      {c.callType === 'Lead' && c.booked === 'No' && (
                        <span className="badge badge-warn">Not booked{c.notBookedReasonName ? `: ${c.notBookedReasonName}` : ''}</span>
                      )}
                      {c.callType === 'Quote approved' && <span className="badge badge-info">Quote approved</span>}
                      {/* Whether its Quote Approved Later sale has been logged (matched on Job Number). */}
                      {c.callType === 'Quote approved' && c.quoteSale && (
                        <div style={{ marginTop: 4, fontSize: 12 }} data-testid="quote-sale-status">
                          {c.quoteSale.logged ? (
                            embedded ? (
                              <span style={{ color: 'var(--success)' }}>Sale logged ✓</span>
                            ) : (
                              <button className="link-btn" type="button" style={{ fontSize: 12, color: 'var(--success)' }} onClick={() => jumpToJN('tech', c.jobNumber)}>
                                Sale logged ✓{c.quoteSale.invoiceNumber ? ` (inv ${c.quoteSale.invoiceNumber})` : ''} →
                              </button>
                            )
                          ) : (
                            <>
                              <span style={{ color: 'var(--warn)' }} title="Log it under Jobs & Sales → Existing Job — Quote Approved Later with this Job Number">
                                No sale logged yet
                              </span>
                              {logQuoteSaleFor && c.jobNumber && (
                                <div>
                                  <button className="link-btn" type="button" style={{ fontSize: 12 }} onClick={() => logQuoteSaleFor(c.jobNumber.trim())} data-testid="log-quote-sale">
                                    Log the sale →
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                      {c.callType === 'Call back' && <span className="badge badge-info">{c.callBackReasonName || 'Call back'}</span>}
                    </td>
                    <td className="mono">
                      {c.jobNumber}
                      {c.jobNumber && c.linkedJob && (
                        <div>
                          <button className="link-btn" style={{ fontSize: 11 }} onClick={() => jumpToJN('tech', c.jobNumber)}>
                            View job →
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="cell-clip" style={{ color: 'var(--ink-muted)', fontSize: 12.5 }} title={c.notes || undefined}>
                      {notesPreview(c.notes) || '—'}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button className="btn btn-sm" onClick={() => onEdit(c)} type="button">
                          Edit
                        </button>
                        <RowMenu
                          items={[
                            { label: expandedId === c.id ? 'Hide history' : `History (${c.historyCount})`, onClick: () => toggleHistory(c), hidden: !(c.historyCount > 0) },
                            { label: 'Archive…', onClick: () => toggleArchive(c.id, true), hidden: !isAdmin || c.archived },
                            { label: 'Unarchive…', onClick: () => toggleArchive(c.id, false), hidden: !isAdmin || !c.archived },
                            { label: 'Delete…', onClick: () => remove(c.id), danger: true },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                  {expandedId === c.id && (
                    <tr>
                      <td colSpan={11} style={{ background: 'var(--surface-2)', fontSize: 12 }}>
                        {history.map((h) => (
                          <div key={h.id} style={{ padding: '6px 4px' }}>
                            <strong>{fmtDateTime(h.at)}</strong> — {h.by}: {formatHistoryEntry(h)}
                          </div>
                        ))}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Pager paged={paged} noun="calls" />
      {archiveRequest && <ArchiveDialog request={archiveRequest} onCancel={() => setArchiveRequest(null)} onDone={archiveDone} />}
    </div>
  );
}
