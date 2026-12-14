import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useSettings } from '../../lib/SettingsContext.jsx';
import { useReportLayout } from '../../lib/reportLayout.js';
import { useReportFilters } from '../../lib/useReportFilters.js';
import { currentAdelaideWeek, DATE_RANGE_PRESETS, matchDateRangePreset, money } from '../../lib/dates.js';
import { DateField, FilterSelect, DateRangePresetSelect, TextField, AdvancedFiltersToggle } from '../../components/Fields.jsx';
import { PieCardBody, BarCardBody, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, tradeColor } from '../../components/Charts.jsx';
import AdjustableSection from '../../components/AdjustableSection.jsx';
import DrilldownModal from '../../components/DrilldownModal.jsx';
import { withInactiveLabel } from '../../lib/activeOptions.js';
import { CONTACT_METHOD_OPTIONS } from '../../lib/contactMethods.js';

// Summary figures in labelled groups (same figures as before), the key ones larger.
const CALL_KPI_GROUPS = [
  { id: 'contacts', title: 'Contacts', metrics: ['total', 'nonLeads', 'inbound', 'outbound', 'textMessage', 'email', 'otherContact'] },
  { id: 'leads', title: 'Leads & booking', metrics: ['leads', 'booked', 'bookingRate'] },
  { id: 'cancellations', title: 'Cancellations', metrics: ['newJobCancellations', 'cancellationRate', 'pendingCancellations'] },
  { id: 'other', title: 'Other', metrics: ['quotesApproved', 'callBackRequests'] },
];
const CALL_KEY_FIGURES = new Set(['leads', 'booked', 'bookingRate', 'cancellationRate']);

const CALL_TYPES = ['Lead', 'Not lead', 'Quote approved', 'Call back', 'Cancellation'];
const CANCELLATION_TYPES = ['New Job Cancellation', 'Pending Cancellation'];
const YES_NO = ['Yes', 'No'];

// A filter whose value can also legitimately be blank on the record itself
// ("Unassigned") offers that as a real, selectable option — never silently
// folded into "All" — so a missing Lead Source/Cancellation Reason/Call-back
// Reason can be found rather than excluded. See services/reports.js's
// matchesIdOrUnassigned().
function withUnassigned(list) {
  return [{ id: 'unassigned', name: 'Unassigned' }, ...list];
}

// Every Advanced Filters field, blank by default — kept separate from the
// always-visible quick filters above purely so "how many are active" can be
// counted and Clear All only ever needs to touch these (Reset Filters already
// clears the whole filter bar, quick and advanced alike).
const EMPTY_ADVANCED = {
  jobNumber: '',
  suburb: '',
  direction: '',
  callType: '',
  booked: '',
  cancellationType: '',
  cancellationReasonId: '',
  callBackReasonId: '',
  followUpRequired: '',
  createdByUserId: '',
  lastEditedByUserId: '',
  notes: '',
};

function defaultFilters() {
  return { ...currentAdelaideWeek(), handledByUserId: '', tradeId: '', jobTypeId: '', leadSourceId: '', ...EMPTY_ADVANCED };
}

export default function CallsReport({ jumpToJN, drilldown, setDrilldown }) {
  const settings = useSettings();
  const { draft, applied, patch, error, refresh, reset } = useReportFilters(defaultFilters, 'crm.reports.calls.filters');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const layout = useReportLayout('calls');
  // "Calls by Trade" box's own Calls/Leads toggle — a display choice only,
  // never persisted as a report filter; switches both which dataset the
  // chart shows and which drill-down metric a slice click opens.
  const [tradeChartMode, setTradeChartMode] = useState('calls');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedActiveCount = Object.keys(EMPTY_ADVANCED).filter((k) => applied[k] && applied[k] !== '').length;

  useEffect(() => {
    setLoading(true);
    api.reports.calls(applied).then((d) => {
      setData(d);
      setLoading(false);
    });
  }, [applied]);

  // Every clickable figure/chart section opens the same modal against the
  // /reports/calls/drilldown endpoint, carrying this report's own currently
  // *applied* filters (from/to/staff) plus whichever selector that figure
  // needs — see services/reports.js's drilldownCalls() for the full list.
  function openDrilldown(metric, extra) {
    setDrilldown({ ...applied, metric, ...extra });
  }

  if (!data || !layout.loaded) return <div className="empty-state">Loading…</div>;
  const {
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
    leadsByCategory,
  } = data;

  // Leads by Marketing Category — enquiry and booking only (see
  // services/reports.js's computeLeadsByMarketingCategory). A booked lead is a
  // successful booking whether or not its appointment has happened yet.
  const LEADS_BY_CATEGORY_COLUMNS = [
    ['leads', 'Total Leads', (r) => r.leads],
    ['booked', 'Booked Leads', (r) => r.booked],
    ['notBooked', 'Leads Not Booked', (r) => r.notBooked],
    ['leadToBookingPct', 'Lead-to-Booking %', (r) => `${r.leadToBookingPct}%`],
  ];

  const kpiRows = [
    ['Total Contacts', kpis.total, 'total', 'Every contact in this range: leads and contacts that weren’t leads'],
    ['Contacts that weren’t leads', kpis.total - kpis.leadsCount, 'nonLeads', 'Not lead, Cancellation, Call back and Quote approved contacts. Booking rate still uses leads only'],
    ['Inbound Calls', kpis.inboundCount, 'inbound'],
    ['Outbound Calls', kpis.outboundCount, 'outbound'],
    ['Text Messages', kpis.textMessageCount, 'textMessage'],
    ['Emails', kpis.emailCount, 'email'],
    ['Other / N/A', kpis.otherContactCount, 'otherContact'],
    ['Leads', kpis.leadsCount, 'leads'],
    ['Booked leads', kpis.bookedCount, 'booked'],
    ['Booking rate', `${kpis.bookingRate}%`, 'bookingRate'],
    ['Quotes approved', kpis.quotesApproved, 'quotesApproved'],
    ['Call back requests', kpis.callBackRequests, 'callBackRequests'],
    ['New Job Cancellations', kpis.newJobCancellations, 'newJobCancellations'],
    // New Job Cancellations ÷ Booked leads (both by call date in this range).
    ['Cancellation rate', `${kpis.cancellationRate ?? 0}%`, 'cancellationRate', 'New Job Cancellations ÷ Booked leads, both counted by call date in this date range'],
    ['Pending Cancellations', kpis.pendingCancellations, 'pendingCancellations'],
  ];

  return (
    <div>
      <div className="panel" style={{ padding: 16, marginBottom: 16, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <DateField label="From" value={draft.from} onChange={(v) => patch({ from: v })} invalid={!!error} />
        <DateField label="To" value={draft.to} onChange={(v) => patch({ to: v })} invalid={!!error} />
        <DateRangePresetSelect
          value={matchDateRangePreset(draft.from, draft.to)}
          onChange={(id) => {
            const preset = DATE_RANGE_PRESETS.find((p) => p.id === id);
            if (preset?.range) patch(preset.range());
          }}
          options={DATE_RANGE_PRESETS}
        />
        <FilterSelect
          label="Staff"
          value={draft.handledByUserId}
          onChange={(v) => patch({ handledByUserId: v })}
          options={withInactiveLabel(settings.staffAll)}
        />
        <FilterSelect
          label="Trade"
          value={draft.tradeId}
          // Changing Trade always resets Job Type back to "All Job Types" —
          // an unrelated job type from a previously-selected trade must
          // never be silently retained.
          onChange={(v) => patch({ tradeId: v, jobTypeId: '' })}
          options={settings.trades}
        />
        <FilterSelect
          label="Job type"
          value={draft.jobTypeId}
          onChange={(v) => patch({ jobTypeId: v })}
          options={draft.tradeId ? settings.jobTypesFor(draft.tradeId) : []}
        />
        <FilterSelect
          label="Lead Source"
          value={draft.leadSourceId}
          onChange={(v) => patch({ leadSourceId: v })}
          options={withUnassigned(settings.lists.lead_source)}
        />
        <div className="filter-actions">
          <div className="filter-actions-group">
            <button className="btn btn-primary" type="button" onClick={refresh} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh Report'}
            </button>
            <button className="btn" type="button" onClick={reset}>
              Reset Filters
            </button>
            <AdvancedFiltersToggle open={advancedOpen} onToggle={() => setAdvancedOpen((o) => !o)} activeCount={advancedActiveCount} />
          </div>
          <div className="filter-actions-group filter-actions-right">
            <a className="btn" href={api.reports.callsXlsxUrl(applied)}>
              Export to Excel
            </a>
          </div>
        </div>
      </div>

      {advancedOpen && (
        <div className="panel" style={{ padding: 16, marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Advanced Filters</div>
          <div className="grid-form">
            <TextField label="Job Number" value={draft.jobNumber} onChange={(v) => patch({ jobNumber: v })} />
            <TextField label="Suburb" value={draft.suburb} onChange={(v) => patch({ suburb: v })} />
            <FilterSelect label="Contact Method" value={draft.direction} onChange={(v) => patch({ direction: v })} options={CONTACT_METHOD_OPTIONS} />
            <FilterSelect label="Call Type" value={draft.callType} onChange={(v) => patch({ callType: v })} options={CALL_TYPES} />
            <FilterSelect label="Booked" value={draft.booked} onChange={(v) => patch({ booked: v })} options={YES_NO} />
            <FilterSelect
              label="Cancellation Type"
              value={draft.cancellationType}
              onChange={(v) => patch({ cancellationType: v })}
              options={CANCELLATION_TYPES}
            />
            <FilterSelect
              label="Cancellation Reason"
              value={draft.cancellationReasonId}
              onChange={(v) => patch({ cancellationReasonId: v })}
              options={withUnassigned(settings.lists.new_job_cancellation_reason)}
            />
            <FilterSelect
              label="Call-back Reason"
              value={draft.callBackReasonId}
              onChange={(v) => patch({ callBackReasonId: v })}
              options={withUnassigned(settings.lists.callback_reason)}
            />
            <FilterSelect
              label="Call Follow-up Required"
              value={draft.followUpRequired}
              onChange={(v) => patch({ followUpRequired: v })}
              options={YES_NO}
            />
            <FilterSelect
              label="Created By"
              value={draft.createdByUserId}
              onChange={(v) => patch({ createdByUserId: v })}
              options={withInactiveLabel(settings.staffAll)}
            />
            <FilterSelect
              label="Last Edited By"
              value={draft.lastEditedByUserId}
              onChange={(v) => patch({ lastEditedByUserId: v })}
              options={withInactiveLabel(settings.staffAll)}
            />
            <TextField label="Notes/comments search" value={draft.notes} onChange={(v) => patch({ notes: v })} />
          </div>
        </div>
      )}

      {error && (
        <div className="notice panel error" style={{ marginBottom: 16 }}>
          {error}
        </div>
      )}

      <div style={{ marginBottom: 20 }}>
        <AdjustableSection id="kpis" title="Summary figures" defaultSize="md" layout={layout}>
          {(cfg) => (
            <div className="kpi-groups">
              {CALL_KPI_GROUPS.map((g) => {
                const cards = kpiRows.filter(([, , metric]) => g.metrics.includes(metric));
                if (!cards.length) return null;
                return (
                  <div key={g.id} className="kpi-group" data-testid={`kpi-group-${g.id}`}>
                    <div className="kpi-group-title">{g.title}</div>
                    <div className="grid-cards kpi-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cfg.kpiMinCardWidth}px, 1fr))` }}>
                      {cards.map(([label, val, metric, tip]) => (
                        <div
                          key={label}
                          className={`panel clickable-stat${CALL_KEY_FIGURES.has(metric) ? ' kpi-key' : ''}`}
                          style={{ padding: '16px 18px' }}
                          onClick={() => openDrilldown(metric)}
                          title={tip ? `${tip} — click to see them` : `View the records behind ${label}`}
                        >
                          <div className="kpi-val" style={CALL_KEY_FIGURES.has(metric) ? { fontSize: 26 } : undefined}>
                            {val}
                          </div>
                          <div className="kpi-label">{label}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </AdjustableSection>
      </div>

      {kpis.total === 0 ? (
        <div className="panel empty-state">No calls logged in this range yet.</div>
      ) : (
        <div className="grid-charts">
          <AdjustableSection
            id="byTrade"
            title={tradeChartMode === 'leads' ? 'Leads by trade' : 'Calls by trade'}
            defaultSize="md"
            layout={layout}
            headerRight={
              <select className="btn" style={{ padding: '4px 10px' }} value={tradeChartMode} onChange={(e) => setTradeChartMode(e.target.value)}>
                <option value="calls">Calls</option>
                <option value="leads">Leads</option>
              </select>
            }
          >
            {(cfg) =>
              tradeChartMode === 'leads' ? (
                <PieCardBody
                  data={leadsByTrade}
                  height={cfg.chartHeight}
                  colorFor={tradeColor}
                  onSliceClick={(name) => openDrilldown('leadsByTrade', { category: name })}
                />
              ) : (
                <PieCardBody
                  data={byTrade}
                  height={cfg.chartHeight}
                  colorFor={tradeColor}
                  onSliceClick={(name) => openDrilldown('byTrade', { category: name })}
                />
              )
            }
          </AdjustableSection>

          <AdjustableSection id="bySourcePie" title="Leads by referral source" defaultSize="md" layout={layout}>
            {(cfg) => (
              <PieCardBody data={bySourcePie} height={cfg.chartHeight} onSliceClick={(name) => openDrilldown('bySource', { category: name })} />
            )}
          </AdjustableSection>

          <AdjustableSection id="bySourceStack" title="Leads by source — booked vs not" defaultSize="md" layout={layout}>
            {(cfg) => (
              <ResponsiveContainer width="100%" height={cfg.chartHeight}>
                <BarChart data={bySourceStack}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="name" stroke="var(--ink-muted)" fontSize={11} interval={0} angle={-20} textAnchor="end" height={60} />
                  <YAxis allowDecimals={false} stroke="var(--ink-muted)" fontSize={12} />
                  <Tooltip cursor={{ fill: 'var(--surface-2)' }} />
                  <Legend />
                  <Bar
                    dataKey="Booked"
                    stackId="a"
                    fill="var(--chart-green)"
                    style={{ cursor: 'pointer' }}
                    onClick={(entry) => openDrilldown('bySourceStack', { category: entry.name, segment: 'Booked' })}
                  />
                  <Bar
                    dataKey="Not booked"
                    stackId="a"
                    fill="var(--chart-orange)"
                    style={{ cursor: 'pointer' }}
                    onClick={(entry) => openDrilldown('bySourceStack', { category: entry.name, segment: 'Not booked' })}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </AdjustableSection>

          <AdjustableSection id="notBookedReasons" title="Why leads aren't booking" defaultSize="md" layout={layout}>
            {(cfg) => (
              <BarCardBody
                data={notBookedReasons}
                color="var(--chart-orange)"
                height={cfg.chartHeight}
                onBarClick={(name) => openDrilldown('notBookedReason', { category: name })}
              />
            )}
          </AdjustableSection>

          <AdjustableSection id="newCancelReasons" title="New Job Cancellation reasons" defaultSize="md" layout={layout}>
            {(cfg) => (
              <BarCardBody
                data={newCancelReasons}
                color="var(--chart-magenta)"
                height={cfg.chartHeight}
                onBarClick={(name) => openDrilldown('newCancelReason', { category: name })}
              />
            )}
          </AdjustableSection>

          <AdjustableSection id="pendingCancelReasons" title="Pending Cancellation reasons" defaultSize="md" layout={layout}>
            {(cfg) => (
              <BarCardBody
                data={pendingCancelReasons}
                color="var(--chart-violet)"
                height={cfg.chartHeight}
                onBarClick={(name) => openDrilldown('pendingCancelReason', { category: name })}
              />
            )}
          </AdjustableSection>

          <AdjustableSection id="trend" title="Calls over time" defaultSize="lg" layout={layout}>
            {(cfg) => (
              <ResponsiveContainer width="100%" height={cfg.chartHeight}>
                <LineChart data={trend}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="date" stroke="var(--ink-muted)" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="var(--ink-muted)" fontSize={12} />
                  <Tooltip />
                  <Line type="monotone" dataKey="count" stroke="var(--chart-teal)" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </AdjustableSection>

          <AdjustableSection id="inboundByHour" title="Inbound Calls by Time of Day" defaultSize="lg" layout={layout}>
            {(cfg) =>
              inboundByHour.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--ink-muted)', padding: '30px 0', textAlign: 'center' }}>
                  No Inbound Calls in this range yet.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={cfg.chartHeight}>
                  <BarChart data={inboundByHour}>
                    <CartesianGrid stroke="var(--border)" vertical={false} />
                    <XAxis dataKey="name" stroke="var(--ink-muted)" fontSize={11} interval={0} angle={-35} textAnchor="end" height={70} />
                    <YAxis allowDecimals={false} stroke="var(--ink-muted)" fontSize={12} />
                    <Tooltip cursor={{ fill: 'var(--surface-2)' }} />
                    <Bar
                      dataKey="value"
                      name="Inbound Calls"
                      fill="var(--chart-teal)"
                      radius={[3, 3, 0, 0]}
                      style={{ cursor: 'pointer' }}
                      onClick={(entry) => openDrilldown('inboundByHour', { category: entry.hour })}
                    />
                  </BarChart>
                </ResponsiveContainer>
              )
            }
          </AdjustableSection>

          <AdjustableSection id="byStaff" title="By staff" defaultSize="lg" layout={layout}>
            {(cfg) => (
              <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                <table className="data-table report-table">
                  <thead>
                    <tr>
                      <th>Staff</th>
                      <th>Total Contacts</th>
                      <th>Inbound Calls</th>
                      <th>Outbound Calls</th>
                      <th>Text Messages</th>
                      <th>Emails</th>
                      <th>Other / N/A</th>
                      <th>Leads</th>
                      <th>Booked</th>
                      <th>Booking rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {staffPerf.map((s) => (
                      <tr key={s.name}>
                        <td>{s.name}</td>
                        {[
                          ['total', s.total],
                          ['inbound', s.inbound],
                          ['outbound', s.outbound],
                          ['textMessage', s.textMessage],
                          ['email', s.email],
                          ['otherContact', s.otherContact],
                          ['leads', s.leads],
                          ['booked', s.booked],
                        ].map(([field, val]) => (
                          <td
                            key={field}
                            className="clickable-stat"
                            onClick={() => openDrilldown('staff', { staffName: s.name, field })}
                            title={`View ${s.name}'s records behind this figure`}
                          >
                            {val}
                          </td>
                        ))}
                        <td
                          className="clickable-stat"
                          onClick={() => openDrilldown('staff', { staffName: s.name, field: 'bookingRate' })}
                          title={`View ${s.name}'s records behind this figure`}
                        >
                          {s.rate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AdjustableSection>
          <AdjustableSection id="leadsByCategory" title="Leads by Marketing Category" defaultSize="lg" layout={layout}>
            {(cfg) => (
              <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                <table className="data-table report-table">
                  <thead>
                    <tr>
                      <th>Marketing Category</th>
                      {LEADS_BY_CATEGORY_COLUMNS.map(([key, label]) => (
                        <th key={key}>{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {leadsByCategory.rows.map((r) => (
                      <tr key={r.category}>
                        <td>{r.category}</td>
                        {LEADS_BY_CATEGORY_COLUMNS.map(([key, label, render]) => (
                          <td
                            key={key}
                            className="clickable-stat"
                            onClick={() => openDrilldown('leadsByCategory', { category: r.category, field: key })}
                            title={`View the records behind ${r.category} — ${label}`}
                          >
                            {render(r)}
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr style={{ fontWeight: 600 }}>
                      <td>Total</td>
                      {LEADS_BY_CATEGORY_COLUMNS.map(([key, label, render]) => (
                        <td
                          key={key}
                          className="clickable-stat"
                          onClick={() => openDrilldown('leadsByCategory', { field: key })}
                          title={`View the records behind Total — ${label}`}
                        >
                          {render(leadsByCategory.totals)}
                        </td>
                      ))}
                    </tr>
                    <tr style={{ color: 'var(--ink-muted)' }}>
                      <td>Contacts that weren’t leads</td>
                      <td className="clickable-stat" onClick={() => openDrilldown('nonLeads')} title="View the contacts that weren’t leads">
                        {kpis.total - kpis.leadsCount}
                      </td>
                      <td colSpan={LEADS_BY_CATEGORY_COLUMNS.length - 1} style={{ fontSize: 12 }}>
                        Not lead, Cancellation, Call back and Quote approved. No Lead Source, so not split by category.
                      </td>
                    </tr>
                    <tr style={{ fontWeight: 600 }}>
                      <td>Total contacts</td>
                      <td className="clickable-stat" onClick={() => openDrilldown('total')} title="View every contact">
                        {kpis.total}
                      </td>
                      <td colSpan={LEADS_BY_CATEGORY_COLUMNS.length - 1} style={{ fontSize: 12 }}>
                        Leads + contacts that weren’t leads. Lead-to-Booking % uses leads only.
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </AdjustableSection>
        </div>
      )}

      {drilldown && (
        <DrilldownModal
          kind={drilldown._kind || 'calls'}
          params={drilldown}
          jumpToJN={jumpToJN}
          onClose={() => window.history.back()}
        />
      )}
    </div>
  );
}
