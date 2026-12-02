import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useSettings } from '../../lib/SettingsContext.jsx';
import { useReportLayout } from '../../lib/reportLayout.js';
import { useReportAccess, OWN_RECORD_FIELDS } from '../../lib/reportAccess.js';
import { useReportFilters } from '../../lib/useReportFilters.js';
import { money, currentAdelaideWeek, DATE_RANGE_PRESETS, matchDateRangePreset } from '../../lib/dates.js';
import { DateField, FilterSelect, DateRangePresetSelect, TextField, AdvancedFiltersToggle } from '../../components/Fields.jsx';
import { PieCardBody, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, tradeColor } from '../../components/Charts.jsx';
import AdjustableSection from '../../components/AdjustableSection.jsx';
import DrilldownModal from '../../components/DrilldownModal.jsx';
import KnockbackReasonsTracker, { defaultKnockbackReasonsFilters } from './KnockbackReasonsTracker.jsx';
import { useSessionState } from '../../lib/useSessionState.js';
import { withInactiveLabel } from '../../lib/activeOptions.js';
import { useAuth } from '../../auth/AuthContext.jsx';

// Summary figures, grouped. 'KB' stands for the Knockbacks card, whose label
// depends on the view (Adjusted Knockbacks, or Knockbacks for technicians).
const KPI_GROUPS = [
  { id: 'jobs', title: 'Jobs', labels: ['Total Jobs', 'Qualified Jobs', 'Unqualified Jobs', 'Call backs'] },
  {
    id: 'sales',
    title: 'Sales (ex GST)',
    labels: ['Sales (invoices)', 'Total sale value', 'Average sale', 'Upsells', 'Upsell value', 'Pending cancellations'],
  },
  { id: 'conversion', title: 'Knockbacks & conversion', labels: ['Conversion %', 'Actual Knockbacks', 'Converted Later', 'KB'] },
  { id: 'sheets', title: 'Sheets', labels: ['Inspection sheet completion', 'Option sheet completion'] },
];
// Qualified Jobs (not Total Jobs) is the jobs figure the reports are based on.
const KEY_FIGURES = new Set(['Qualified Jobs', 'Sales (invoices)', 'Total sale value', 'Conversion %']);

const YES_NO = ['Yes', 'No'];
const ENTRY_TYPES = [
  { id: 'new_job_no_sale', name: 'New Job — No Sale' },
  { id: 'new_job_sale_made', name: 'New Job — Sale Made' },
  { id: 'quote_approved_later', name: 'Existing Job — Quote Approved Later' },
  { id: 'existing_job_upsell', name: 'Existing Job — Upsell' },
  { id: 'call_back', name: 'Call Back' },
  { id: 'pending_cancellation', name: 'Pending Cancellation' },
];
// "Unassigned" is a real, selectable state wherever the underlying field can
// genuinely be blank — a legacy job saved before Lead was required, never
// silently folded into "All". See services/reports.js's matchesTextOrUnassigned().
const LEAD_QUALIFICATION_OPTIONS = [
  { id: 'unassigned', name: 'Unassigned' },
  { id: 'Qualified', name: 'Qualified' },
  { id: 'Not Qualified', name: 'Not Qualified' },
];
function withUnassigned(list) {
  return [{ id: 'unassigned', name: 'Unassigned' }, ...list];
}

// Every Advanced Filters field, blank by default. Knockback Reason stays
// inside the already-independent Knockback Reasons tracker box rather than
// becoming a new filter here — see that component's own reasonId filter.
// Inspection Sheet, Option Sheet and Work Completion are deliberately not
// offered as filters at all: none of them can be reliably propagated to
// Sales/Upsells/Call Backs/Pending Cancellations (a sale has no Inspection
// Sheet status of its own), so filtering Jobs by one of these while leaving
// those other figures untouched would make Total Sales Value/Conversion %
// misleading — narrowed Jobs sitting alongside an unfiltered Sales total.
// The Inspection/Option Sheet completion-rate figures themselves are
// unaffected by this and still work exactly as before.
const EMPTY_ADVANCED = {
  saleMade: '',
  knockback: '',
  convertedLater: '',
  entryType: '',
  suburb: '',
  jobNumber: '',
  createdByUserId: '',
  lastEditedByUserId: '',
};

function defaultFilters() {
  return {
    ...currentAdelaideWeek(),
    technicianId: '',
    tradeId: '',
    jobTypeId: '',
    leadQualification: '',
    leadSourceId: '',
    ...EMPTY_ADVANCED,
  };
}

// Inspection/Option Sheet completion can be null (no Yes/No records at all —
// every job in scope was N/A or never answered) — shown as "—", never a
// misleading 0%. See the server's services/reports.js's yesNoRate().
function rateLabel(v) {
  return v == null ? '—' : `${v}%`;
}

export default function TechReport({ jumpToJN, jumpToJobId, drilldown, setDrilldown }) {
  const settings = useSettings();
  // A Technician account sees this same team report, read-only, from the
  // statistics-only API (see lib/reportAccess.js and routes/me.js).
  const access = useReportAccess();
  // Technician view — DISPLAY ONLY. Technician accounts always get it; an
  // Admin can switch it on temporarily (toolbox meetings, screen sharing).
  // It hides Actual Knockbacks, Converted Later and Unqualified Jobs from the
  // Summary figures and the By technician table, and labels
  // Adjusted Knockbacks simply "Knockbacks". Never stored (resets on reload,
  // close or sign-out) and never changes filters, figures, calculations,
  // drill-downs, exports or saved layouts.
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [technicianViewOn, setTechnicianViewOn] = useState(false);
  const simplified = access.technician || (isAdmin && technicianViewOn);
  const KB = simplified ? 'Knockbacks' : 'Adjusted Knockbacks';
  const KB_TIP = simplified
    ? 'Knockbacks after Converted Later credits: a Converted Later sale offsets one knockback for the same technician in the same Monday–Sunday week.'
    : 'Calculated as Actual Knockbacks minus Converted Later.';
  const CONV_TIP = `Calculated as (Qualified Jobs − ${KB}) ÷ Qualified Jobs.`;
  const HIDDEN_IN_TECHNICIAN_VIEW = new Set(['actualKnockbacks', 'convertedLaterCredits', 'unqualifiedJobs']);
  const { draft, applied, patch, error, refresh, reset } = useReportFilters(defaultFilters, 'crm.reports.tech.filters');
  const [granularity, setGranularity] = useState('week');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const layout = useReportLayout('tech');
  // Owned here (not inside KnockbackReasonsTracker) purely so the "Export to
  // Excel" link below can carry this box's own current filters alongside the
  // report's own — see techXlsxUrl() just below and buildTechWorkbook() on
  // the server, which reads them back out of the same kbr-prefixed params.
  const [knockbackReasonsFilters, setKnockbackReasonsFilters] = useSessionState(
    'crm.reports.tech.knockbackReasons.filters',
    defaultKnockbackReasonsFilters
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedActiveCount = Object.keys(EMPTY_ADVANCED).filter((k) => applied[k] && applied[k] !== '').length;
  // Display-only (never persisted, never affects the Excel export, which
  // always includes every suburb regardless of this) — keeps the section
  // compact by default as more suburbs accumulate over time.
  const [showAllSuburbs, setShowAllSuburbs] = useState(false);
  const REVENUE_BY_SUBURB_PREVIEW_COUNT = 10;

  useEffect(() => {
    setLoading(true);
    (access.technician ? api.me.teamReport : api.reports.tech)({ ...applied, granularity }).then((d) => {
      setData(d);
      setLoading(false);
    });
  }, [applied, granularity]);

  // Every clickable figure/chart section opens the same modal against the
  // /reports/tech/drilldown endpoint, carrying this report's own currently
  // *applied* filters (from/to/technician/trade) plus whichever selector
  // that figure needs — see services/reports.js's drilldownTech().
  function openDrilldown(metric, extra) {
    if (access.technician) {
      // Only the signed-in technician's own By technician figures open
      // records (their own); every team or other-technician figure is
      // statistics only.
      if (extra?.scopeTechnician === access.ownTechnicianName && OWN_RECORD_FIELDS.has(metric)) access.openOwnRecords(metric, applied);
      return;
    }
    setDrilldown({ ...applied, metric, ...extra });
  }
  const opensRecords = (metric, technicianName) =>
    !access.technician || (technicianName === access.ownTechnicianName && OWN_RECORD_FIELDS.has(metric));

  // Positive Reviews is a genuinely separate figure from everything else on
  // this report (see services/reports.js's positiveReviewsByTechnicianName)
  // — its drill-down opens the Reviews kind of modal (review records, not
  // job-entry records), carrying only this report's own from/to/technicianId
  // (reviews have no trade/job type), never the Trade/Job Type filters.
  function openReviewsDrilldown(technicianName) {
    if (access.technician) return; // reviews are in My Reviews
    setDrilldown({
      from: applied.from,
      to: applied.to,
      technicianId: applied.technicianId,
      metric: 'positiveReviewsByTechnician',
      scopeTechnician: technicianName,
      kind: 'reviews',
    });
  }

  if (!data || !layout.loaded) return <div className="empty-state">Loading…</div>;
  const { company, byTrade, byTechnician, salesByTradePie, jobsOppSalesByTrade, trend, missingTechnicianCount, revenueBySuburb, salesByMarketingCategory, marketingConversionByCategory } = data;

  // Sales by Marketing Category — the sales invoiced in this period, by the
  // Marketing Category of each sale's original Job Number. Same invoices and
  // Upsells as the Sales (invoices) / Total sale value cards. See
  // services/reports.js's computeSalesByMarketingCategory.
  const SALES_BY_CATEGORY_COLUMNS = [
    ['sales', 'Sales (invoices)', (r) => r.sales],
    ['totalSalesValue', 'Total Sales Value (ex GST)', (r) => money(r.totalSalesValueExGst)],
    ['averageInvoiceValue', 'Average Invoice Value (ex GST)', (r) => (r.averageInvoiceValue === null ? '—' : money(r.averageInvoiceValue))],
  ];

  // Marketing Conversion by Category — the jobs attended (visit date) in this
  // period, by Marketing Category, using the Summary's own Sold Jobs /
  // Adjusted Knockbacks / Conversion % rules. A separate population from
  // Sales by Marketing Category above. See services/reports.js's
  // computeMarketingConversionByCategory.
  const CONVERSION_BY_CATEGORY_COLUMNS = [
    ['totalJobs', 'Total Jobs', (r) => r.totalJobs],
    ['qualifiedJobs', 'Qualified Jobs', (r) => r.qualifiedJobs],
    ['soldJobs', 'Sold Jobs', (r) => r.soldJobs],
    ['adjustedKnockbacks', 'Adjusted Knockbacks', (r) => r.adjustedKnockbacks],
    ['conversionRate', 'Conversion %', (r) => (r.qualifiedJobs ? `${r.conversionRate}%` : '—')],
  ];

  const REVENUE_BY_SUBURB_COLUMNS = [
    ['totalSalesValue', 'Total Sales Value (ex GST)', (r) => `${money(r.totalSalesValueExGst)}`],
    ['salesCount', 'Number of Sales', (r) => r.salesCount],
    ['averageSaleValue', 'Average Sale Value', (r) => `${money(r.averageSaleValue)}`],
  ];

  // Converted Later bonus adjustment — computed fresh on every
  // report run from the underlying jobs/sales (see services/reports.js).
  // These figures replace the old Knock backs / Converted later / Conversion
  // rate cards in place (renamed, same single card each) rather than adding
  // a second, duplicate set — only Adjusted Knockbacks is genuinely new.
  const knockbackAdjustmentByTechnician = byTechnician
    .filter((r) => r.actualKnockbacks > 0 || r.convertedLaterCredits > 0)
    .map((r) => ({
      name: r.name,
      'Actual Knockbacks': r.actualKnockbacks,
      'Converted Later': r.convertedLaterCredits,
      'Adjusted Knockbacks': r.adjustedKnockbacks,
    }));

  // Adjusted Knockbacks and Conversion % are purely calculated (Actual
  // Knockbacks − Converted Later, and the conversion rate derived from that)
  // — neither represents its own distinct group of records, so neither is
  // clickable. A `tooltip` in place of a metric name means "show this
  // explanation instead of opening a drill-down".
  const kpiRows = [
    // Total Jobs and Qualified Jobs lead the row, immediately next to each
    // other; Unqualified Jobs appears later with the remaining figures.
    // Sales / Converted Later / Actual Knockbacks / Adjusted Knockbacks /
    // Conversion % are grouped together as one cluster of "main performance
    // figures" — each appears exactly once. Actual Knockbacks and Conversion
    // % replace the old, differently-scoped Knock backs / Conversion rate
    // cards in place; Adjusted Knockbacks is the only genuinely new figure.
    ['Total Jobs', company.jobsAttended, 'jobsAttended'],
    ['Qualified Jobs', company.qualifiedJobs, 'qualifiedJobs'],
    ['Sales (invoices)', company.sales, 'sales'],
    ['Converted Later', company.convertedLaterCredits, 'convertedLaterCredits'],
    ['Actual Knockbacks', company.actualKnockbacks, 'actualKnockbacks'],
    [KB, company.adjustedKnockbacks, null, KB_TIP],
    ['Conversion %', `${(company.bonusConversionRate ?? 0).toFixed(2)}%`, null, CONV_TIP],
    ['Total sale value', money(company.totalSaleExGst), 'totalSaleExGst'],
    ['Average sale', money(company.avgSaleExGst), 'avgSaleExGst'],
    // Reported separately from Sales/Value above — never folded into either
    // figure's own count, never treated as an attended job or a qualified
    // lead (see services/reports.js's computeMetrics()). Total sale value
    // above already includes Upsell value; Average sale deliberately never
    // does.
    ['Upsells', company.upsellsCount, 'upsellsCount'],
    ['Upsell value', money(company.upsellValueExGst), 'upsellValueExGst'],
    ['Unqualified Jobs', company.unqualifiedJobs, 'unqualifiedJobs'],
    ['Call backs', company.callBacks, 'callBacks'],
    ['Pending cancellations', company.pendingCancellations, 'pendingCancellations'],
    ['Inspection sheet completion', rateLabel(company.inspectionRate), 'inspectionRate'],
    ['Option sheet completion', rateLabel(company.optionRate), 'optionRate'],
  ].filter(([, , metric]) => !(simplified && HIDDEN_IN_TECHNICIAN_VIEW.has(metric)));
  // Shown as four labelled rows, with the four key figures larger. Same
  // figures as before — only grouped.
  const kpiGroups = KPI_GROUPS.map((g) => ({ ...g, cards: kpiRows.filter(([label]) => g.labels.includes(label === KB ? 'KB' : label)) })).filter(
    (g) => g.cards.length
  );

  return (
    <div className={access.technician ? 'report-readonly' : undefined}>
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
          label="Technician"
          value={draft.technicianId}
          onChange={(v) => patch({ technicianId: v })}
          options={withInactiveLabel(settings.technicians)}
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
          label="Lead Qualification"
          value={draft.leadQualification}
          onChange={(v) => patch({ leadQualification: v })}
          options={LEAD_QUALIFICATION_OPTIONS}
        />
        {!access.technician && (
          <FilterSelect
            label="Lead Source"
            value={draft.leadSourceId}
            onChange={(v) => patch({ leadSourceId: v })}
            options={withUnassigned(settings.lists.lead_source)}
          />
        )}
        {/* One tidy action row: Refresh first, then Reset and Advanced
            Filters; Technician view and Export to Excel together on the right. */}
        <div className="filter-actions">
          <div className="filter-actions-group">
            <button className="btn btn-primary" type="button" onClick={refresh} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh Report'}
            </button>
            <button className="btn" type="button" onClick={reset}>
              Reset Filters
            </button>
            {!access.technician && (
              <AdvancedFiltersToggle open={advancedOpen} onToggle={() => setAdvancedOpen((o) => !o)} activeCount={advancedActiveCount} />
            )}
          </div>
          <div className="filter-actions-group filter-actions-right">
            {isAdmin && !access.technician && (
              <button
                className={`btn${technicianViewOn ? ' btn-primary' : ''}`}
                type="button"
                aria-pressed={technicianViewOn}
                data-testid="technician-view-toggle"
                onClick={() => setTechnicianViewOn((v) => !v)}
                title="Show the simplified figures Technician accounts see (display only, until you switch it off or reload)"
              >
                {technicianViewOn ? 'Technician view: on' : 'Technician view'}
              </button>
            )}
            {!access.technician && (
              <a
                className="btn"
                href={api.reports.techXlsxUrl({
                  ...applied,
                  // The Knockback Reasons tracker's own Trade/Reason filters
                  // (kbr-prefixed so they can never collide with or override the
                  // report's own above) — see routes/reports.js's /tech.xlsx. Its
                  // date range AND technician are deliberately NOT independent:
                  // kbrFrom/kbrTo/kbrTechnicianId are always this report's own
                  // currently applied from/to/technicianId, exactly like every
                  // other section of this export, so the Knockback Reasons sheets
                  // can never show a different reporting period or technician
                  // from the rest of the workbook.
                  kbrFrom: applied.from,
                  kbrTo: applied.to,
                  kbrTechnicianId: applied.technicianId,
                  kbrTradeId: knockbackReasonsFilters.tradeId,
                  kbrReasonId: knockbackReasonsFilters.reasonId,
                })}
              >
                Export to Excel
              </a>
            )}
          </div>
        </div>
      </div>

      {!access.technician && advancedOpen && (
        <div className="panel" style={{ padding: 16, marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>Advanced Filters</div>
          <div className="grid-form">
            <FilterSelect label="Sale Made" value={draft.saleMade} onChange={(v) => patch({ saleMade: v })} options={YES_NO} />
            <FilterSelect label="Knockback status" value={draft.knockback} onChange={(v) => patch({ knockback: v })} options={YES_NO} />
            <FilterSelect label="Converted Later" value={draft.convertedLater} onChange={(v) => patch({ convertedLater: v })} options={YES_NO} />
            <FilterSelect label="Entry Type" value={draft.entryType} onChange={(v) => patch({ entryType: v })} options={ENTRY_TYPES} />
            {/* Not offered to Technician accounts (and ignored by their API):
                each can narrow the figures to one identifiable job or person. */}
            {!access.technician && (
              <>
                <TextField label="Suburb" value={draft.suburb} onChange={(v) => patch({ suburb: v })} />
                <TextField label="Job Number" value={draft.jobNumber} onChange={(v) => patch({ jobNumber: v })} />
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
              </>
            )}
          </div>
          {draft.entryType && (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 10 }}>
              With Entry Type set, every figure below reflects only that record type — sections that don't apply to it show
              "Not applicable to this filter" rather than an unchanged-looking zero.
            </div>
          )}
        </div>
      )}

      {isAdmin && !access.technician && technicianViewOn && (
        <div
          className="notice panel"
          role="status"
          data-testid="technician-view-banner"
          style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderColor: 'var(--info)' }}
        >
          <strong>Technician view is on</strong>
          <span style={{ fontSize: 12.5 }}>
            Showing the simplified figures Technician accounts see. Display only — filters, figures and exports are unchanged.
          </span>
          <button className="btn btn-sm btn-primary" type="button" style={{ marginLeft: 'auto' }} onClick={() => setTechnicianViewOn(false)}>
            Exit Technician view
          </button>
        </div>
      )}

      {error && (
        <div className="notice panel error" style={{ marginBottom: 16 }}>
          {error}
        </div>
      )}

      {!access.technician && (data?.company?.cancellations?.fullCount > 0 || data?.company?.cancellations?.partCount > 0) && (
        <div
          className="notice panel clickable-stat"
          style={{ marginBottom: 16, cursor: 'pointer' }}
          onClick={() => openDrilldown('cancelledSales')}
          title="View the cancelled sales"
          data-testid="cancelled-sales-note"
        >
          Pending Cancellations in this range:{' '}
          {data.company.cancellations.fullCount > 0 &&
            `${data.company.cancellations.fullCount} sale${data.company.cancellations.fullCount > 1 ? 's' : ''} cancelled in full (${money(data.company.cancellations.fullValueExGst)} ex GST) not counted`}
          {data.company.cancellations.fullCount > 0 && data.company.cancellations.partCount > 0 && '; '}
          {data.company.cancellations.partCount > 0 &&
            `${data.company.cancellations.partCount} part cancelled (${money(data.company.cancellations.partReductionExGst)} ex GST taken off)`}
          . The figures below already reflect this — click to view.
        </div>
      )}

      {!access.technician && missingTechnicianCount > 0 && (
        <div
          className="notice panel error clickable-stat"
          style={{ marginBottom: 16, cursor: 'pointer' }}
          onClick={() => openDrilldown('missingTechnician')}
          title="View the records with no Technician assigned"
        >
          {missingTechnicianCount} record{missingTechnicianCount > 1 ? 's' : ''} in this range {missingTechnicianCount > 1 ? 'have' : 'has'} no Technician
          assigned and {missingTechnicianCount > 1 ? "aren't" : "isn't"} included in the By Technician table below — click to view and correct{' '}
          {missingTechnicianCount > 1 ? 'them' : 'it'}. The Technician field is mandatory going forward; this can only affect older records.
        </div>
      )}

      {/* The method notes stay one click away instead of above the figures on every visit. */}
      <details className="how-figures" data-testid="how-figures">
        <summary>How these figures are worked out</summary>
        Jobs, leads, knockbacks and call backs are dated by visit date. Sales are dated by invoice creation date.
        <br />
        {simplified ? (
          <>
            <strong>Note:</strong> Knockbacks are qualified visits without a sale, after Converted Later credits — a Converted Later
            sale offsets one knockback for the same technician within the same Monday–Sunday week. Conversion % is (Qualified Jobs −
            Knockbacks) ÷ Qualified Jobs. The Knockback Reasons section lists every qualified visit without a sale, before those
            credits, so its total can be higher than Knockbacks.
          </>
        ) : (
          <>
            <strong>Note:</strong> Actual Knockbacks and Converted Later are each counted by their own date (visit date / invoice
            date), calculated by report logic only — no saved record is ever changed. Adjusted Knockbacks credits one Converted
            Later sale against one Actual Knockback for the same technician within the same Monday–Sunday week — unused credits
            expire at the end of that week. Conversion % is (Qualified Jobs − Adjusted Knockbacks) ÷ Qualified Jobs.
          </>
        )}
      </details>

      <div style={{ marginBottom: 20 }}>
        <AdjustableSection id="kpis" title="Summary figures" defaultSize="md" layout={layout}>
          {(cfg) => (
            <div className="kpi-groups">
              {kpiGroups.map((g) => (
                <div key={g.id} className="kpi-group" data-testid={`kpi-group-${g.id}`}>
                  <div className="kpi-group-title">{g.title}</div>
                  <div className="grid-cards kpi-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cfg.kpiMinCardWidth}px, 1fr))` }}>
                    {g.cards.map(([label, val, metric, tooltip]) => (
                      <div
                        key={label}
                        className={`panel${metric ? ' clickable-stat' : ''}${KEY_FIGURES.has(label) ? ' kpi-key' : ''}`}
                        style={{ padding: '14px 16px' }}
                        onClick={metric ? () => openDrilldown(metric) : undefined}
                        title={metric ? `View the records behind ${label}` : tooltip}
                      >
                        <div className="kpi-val" style={{ fontSize: KEY_FIGURES.has(label) ? 26 : 21 }}>
                          {val}
                        </div>
                        <div className="kpi-label">{label}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </AdjustableSection>
      </div>

      <div className="grid-charts">
        <AdjustableSection id="salesByTradePie" title="Sale value by trade (ex GST)" defaultSize="md" layout={layout}>
          {(cfg) => (
            <PieCardBody
              data={salesByTradePie}
              formatValue={money}
              height={cfg.chartHeight}
              colorFor={tradeColor}
              onSliceClick={(name) => openDrilldown('salesByTradePie', { category: name })}
            />
          )}
        </AdjustableSection>

        {!access.technician && (
          <AdjustableSection id="jobsOppSalesByTrade" title="Jobs, qualified leads & sales by trade" defaultSize="md" layout={layout}>
            {(cfg) => (
              <ResponsiveContainer width="100%" height={cfg.chartHeight}>
                <BarChart data={jobsOppSalesByTrade}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="name" stroke="var(--ink-muted)" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="var(--ink-muted)" fontSize={12} />
                  <Tooltip cursor={{ fill: 'var(--surface-2)' }} />
                  <Legend />
                  <Bar
                    dataKey="Jobs"
                    fill="var(--chart-teal)"
                    style={{ cursor: 'pointer' }}
                    onClick={(entry) => openDrilldown('jobsOppSalesByTrade', { category: entry.name, series: 'Jobs' })}
                  />
                  <Bar
                    dataKey="Qualified leads"
                    fill="var(--chart-orange)"
                    style={{ cursor: 'pointer' }}
                    onClick={(entry) => openDrilldown('jobsOppSalesByTrade', { category: entry.name, series: 'Qualified leads' })}
                  />
                  <Bar
                    dataKey="Sales"
                    fill="var(--chart-violet)"
                    style={{ cursor: 'pointer' }}
                    onClick={(entry) => openDrilldown('jobsOppSalesByTrade', { category: entry.name, series: 'Sales' })}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </AdjustableSection>
        )}

        {!access.technician && (
          <AdjustableSection id="knockbackAdjustmentByTechnician" title="Knockbacks: Actual vs Adjusted by Technician" defaultSize="md" layout={layout}>
            {(cfg) =>
              knockbackAdjustmentByTechnician.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--ink-muted)', padding: '30px 0', textAlign: 'center' }}>
                  No Knockbacks or Converted Later credits in this range yet.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={cfg.chartHeight}>
                  <BarChart data={knockbackAdjustmentByTechnician}>
                    <CartesianGrid stroke="var(--border)" vertical={false} />
                    <XAxis dataKey="name" stroke="var(--ink-muted)" fontSize={11} interval={0} angle={-20} textAnchor="end" height={60} />
                    <YAxis allowDecimals={false} stroke="var(--ink-muted)" fontSize={12} />
                    <Tooltip cursor={{ fill: 'var(--surface-2)' }} />
                    <Legend />
                    <Bar
                      dataKey="Actual Knockbacks"
                      fill="var(--chart-teal)"
                      style={{ cursor: 'pointer' }}
                      onClick={(entry) => openDrilldown('actualKnockbacks', { scopeTechnician: entry.name })}
                    />
                    <Bar
                      dataKey="Converted Later"
                      fill="var(--chart-orange)"
                      style={{ cursor: 'pointer' }}
                      onClick={(entry) => openDrilldown('convertedLaterCredits', { scopeTechnician: entry.name })}
                    />
                    {/* Adjusted Knockbacks is purely calculated (Actual Knockbacks
                        − Converted Later) — it isn't its own group of records,
                        so this bar isn't clickable, unlike the two beside it. */}
                    <Bar dataKey="Adjusted Knockbacks" fill="var(--chart-violet)" />
                  </BarChart>
                </ResponsiveContainer>
              )
            }
          </AdjustableSection>
        )}

        {!access.technician && (
          <AdjustableSection
            id="trend"
            title="Sales over time (ex GST)"
            defaultSize="lg"
            layout={layout}
            headerRight={
              <select className="btn" style={{ padding: '4px 10px' }} value={granularity} onChange={(e) => setGranularity(e.target.value)}>
                <option value="day">Daily</option>
                <option value="week">Weekly</option>
                <option value="month">Monthly</option>
              </select>
            }
          >
            {(cfg) => (
              <ResponsiveContainer width="100%" height={cfg.chartHeight}>
                <LineChart data={trend}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="period" stroke="var(--ink-muted)" fontSize={11} />
                  <YAxis allowDecimals={false} stroke="var(--ink-muted)" fontSize={12} tickFormatter={(v) => `$${v}`} />
                  <Tooltip formatter={(v) => money(v)} />
                  <Line type="monotone" dataKey="value" stroke="var(--chart-teal)" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </AdjustableSection>
        )}

        <AdjustableSection id="byTrade" title="By trade (values ex GST)" defaultSize="lg" layout={layout}>
          {(cfg) => (
            <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
              <table className="data-table report-table">
                <thead>
                  <tr>
                    <th>Trade</th>
                    <th>Total Jobs</th>
                    <th>Sale value</th>
                    <th>Average sale</th>
                    <th>Knockbacks</th>
                    <th>Converted later</th>
                    <th>Conversion %</th>
                    <th>Qualified Jobs</th>
                    <th>Sales</th>
                    <th>Upsells</th>
                    <th>Upsell value</th>
                    <th>Call backs</th>
                    <th>Pending cancellations</th>
                    <th>Inspection Sheet %</th>
                    <th>Option Sheet %</th>
                  </tr>
                </thead>
                <tbody>
                  {byTrade.map((r) => (
                    <tr key={r.trade}>
                      <td>
                        <span className="trade-label">
                          <span className="trade-swatch" style={{ background: tradeColor(r.trade) }} />
                          {r.trade}
                        </span>
                      </td>
                      {[
                        ['jobsAttended', r.jobsAttended],
                        ['totalSaleExGst', money(r.totalSaleExGst)],
                        ['avgSaleExGst', money(r.avgSaleExGst)],
                        ['knockbacks', r.knockbacks],
                        ['convertedLaterCount', r.convertedLaterCount],
                        ['conversionRate', `${r.conversionRate}%`],
                        ['qualifiedJobs', r.qualifiedJobs],
                        ['sales', r.sales],
                        ['upsellsCount', r.upsellsCount],
                        ['upsellValueExGst', money(r.upsellValueExGst)],
                        ['callBacks', r.callBacks],
                        ['pendingCancellations', r.pendingCancellations],
                        ['inspectionRate', rateLabel(r.inspectionRate)],
                        ['optionRate', rateLabel(r.optionRate)],
                      ].map(([field, val]) => (
                        <td
                          key={field}
                          className="clickable-stat"
                          onClick={() => openDrilldown(field, { scopeTrade: r.trade })}
                          title={`View ${r.trade}'s records behind this figure`}
                        >
                          {val}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdjustableSection>

        <AdjustableSection id="byTechnician" title="By technician (values ex GST)" defaultSize="lg" layout={layout}>
          {(cfg) => (
            <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
              <table className="data-table report-table">
                <thead>
                  <tr>
                    <th>Technician</th>
                    <th>Total Jobs</th>
                    <th>Qualified Jobs</th>
                    <th>Sales</th>
                    {!simplified && <th title="Report logic only — see the note above">Converted Later</th>}
                    {!simplified && <th title="Report logic only — see the note above">Actual Knockbacks</th>}
                    <th title={`Report logic only — see the note above. ${KB_TIP}`}>{KB}</th>
                    <th title={`Report logic only — see the note above. ${CONV_TIP}`}>Conversion %</th>
                    <th>Sale value</th>
                    <th>Average sale</th>
                    <th>Upsells</th>
                    <th>Upsell value</th>
                    {!simplified && <th>Unqualified Jobs</th>}
                    <th>Call backs</th>
                    <th>Pending cancellations</th>
                    <th>Inspection Sheet %</th>
                    <th>Option Sheet %</th>
                    <th title="Separate from every other figure on this report — see the Reviews area">Positive Reviews</th>
                  </tr>
                </thead>
                <tbody>
                  {byTechnician.map((r) => (
                    <tr key={r.name}>
                      <td>{r.name}</td>
                      {[
                        ['jobsAttended', r.jobsAttended],
                        ['qualifiedJobs', r.qualifiedJobs],
                        ['sales', r.sales],
                        ['convertedLaterCredits', r.convertedLaterCredits],
                        ['actualKnockbacks', r.actualKnockbacks],
                        // Adjusted Knockbacks and Conversion % are purely
                        // calculated (see the column header tooltips above) —
                        // neither is its own group of records, so neither cell
                        // opens a drill-down.
                        ['adjustedKnockbacks', r.adjustedKnockbacks, KB_TIP],
                        ['bonusConversionRate', `${(r.bonusConversionRate ?? 0).toFixed(2)}%`, CONV_TIP],
                        ['totalSaleExGst', money(r.totalSaleExGst)],
                        ['avgSaleExGst', money(r.avgSaleExGst)],
                        ['upsellsCount', r.upsellsCount],
                        ['upsellValueExGst', money(r.upsellValueExGst)],
                        ['unqualifiedJobs', r.unqualifiedJobs],
                        ['callBacks', r.callBacks],
                        ['pendingCancellations', r.pendingCancellations],
                        ['inspectionRate', rateLabel(r.inspectionRate)],
                        ['optionRate', rateLabel(r.optionRate)],
                      ]
                        .filter(([field]) => !(simplified && HIDDEN_IN_TECHNICIAN_VIEW.has(field)))
                        .map(([field, val, tooltip]) => (
                        <td
                          key={field}
                          className={tooltip ? undefined : `clickable-stat${access.technician && opensRecords(field, r.name) ? ' clickable-own' : ''}`}
                          onClick={tooltip ? undefined : () => openDrilldown(field, { scopeTechnician: r.name })}
                          title={tooltip || (opensRecords(field, r.name) ? `View ${r.name}'s records behind this figure` : undefined)}
                        >
                          {val}
                        </td>
                      ))}
                      <td
                        className="clickable-stat"
                        onClick={() => openReviewsDrilldown(r.name)}
                        title={`View ${r.name}'s positive review records`}
                      >
                        {r.positiveReviewsCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdjustableSection>

        {!access.technician && (
          <AdjustableSection id="salesByMarketingCategory" title="Sales by Marketing Category" defaultSize="lg" layout={layout}>
            {(cfg) =>
              salesByMarketingCategory.rows.length === 0 ? (
                <div className="empty-state">No sales invoiced in this range.</div>
              ) : (
                <div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                    Where the sales invoiced in this period came from: the same invoices and Upsells as the Sales (invoices) and
                  Total sale value card above, so the Total row always matches them. Each sale is grouped by the
                  Marketing Category of the booked Lead call for its original Job Number (a Quote Approved Later or Upsell follows
                  the original job). Average Invoice Value = original invoice value (no Upsells) ÷ Sales (invoices).
                </div>
                  <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                    <table className="data-table report-table">
                      <thead>
                        <tr>
                          <th>Marketing Category</th>
                          {SALES_BY_CATEGORY_COLUMNS.map(([key, label]) => (
                            <th key={key}>{label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {[...salesByMarketingCategory.rows, salesByMarketingCategory.totals].map((r) => {
                          const isTotal = r === salesByMarketingCategory.totals;
                          return (
                            <tr key={isTotal ? '__total' : r.category} style={isTotal ? { fontWeight: 600 } : undefined}>
                              <td>{r.category}</td>
                              {SALES_BY_CATEGORY_COLUMNS.map(([key, label, render]) => (
                                <td
                                  key={key}
                                  className="clickable-stat"
                                  onClick={() =>
                                    openDrilldown('salesByMarketingCategory', isTotal ? { field: key } : { category: r.category, field: key })
                                  }
                                  title={`View the records behind ${r.category} — ${label}`}
                                >
                                  {render(r)}
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )
            }
          </AdjustableSection>
        )}

        {!access.technician && marketingConversionByCategory && (
          <AdjustableSection id="marketingConversionByCategory" title="Marketing Conversion by Category" defaultSize="lg" layout={layout}>
            {(cfg) =>
              marketingConversionByCategory.rows.length === 0 ? (
                <div className="empty-state">No jobs attended in this range.</div>
              ) : (
                <div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                    How the jobs attended in this period converted: grouped by visit date, the same jobs as the Jobs Attended and
                    Qualified Jobs cards (not the invoice-date sales above). Sold Jobs = Qualified jobs with Sale Made + knockbacks
                    offset by Converted Later, using the Summary&apos;s technician/week rule, so the Total row always matches the
                    Converted Later, Adjusted Knockbacks and Conversion % cards. Conversion % = Sold Jobs ÷ Qualified Jobs.
                  </div>
                  <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                    <table className="data-table report-table">
                      <thead>
                        <tr>
                          <th>Marketing Category</th>
                          {CONVERSION_BY_CATEGORY_COLUMNS.map(([key, label]) => (
                            <th key={key}>{label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {[...marketingConversionByCategory.rows, marketingConversionByCategory.totals].map((r) => {
                          const isTotal = r === marketingConversionByCategory.totals;
                          return (
                            <tr key={isTotal ? '__total' : r.category} style={isTotal ? { fontWeight: 600 } : undefined}>
                              <td>{r.category}</td>
                              {CONVERSION_BY_CATEGORY_COLUMNS.map(([key, label, render]) => (
                                <td
                                  key={key}
                                  className="clickable-stat"
                                  onClick={() =>
                                    openDrilldown('marketingConversionByCategory', isTotal ? { field: key } : { category: r.category, field: key })
                                  }
                                  title={`View the records behind ${r.category} — ${label}`}
                                >
                                  {render(r)}
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="conversion-credit-note" style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 8 }}>
                    {marketingConversionByCategory.note}
                  </div>
                </div>
              )
            }
          </AdjustableSection>
        )}

        <KnockbackReasonsTracker
          readOnly={access.technician}
          // Technician accounts: a reason opens records only when this box
          // is filtered to the signed-in technician — and then only theirs.
          onOwnReason={
            access.technician && String(applied.technicianId) === String(access.ownTechnicianId)
              ? (reason, tradeId) => access.openOwnRecords('knockbackByReason', { from: applied.from, to: applied.to, tradeId, category: reason })
              : undefined
          }
          layout={layout}
          setDrilldown={setDrilldown}
          filters={knockbackReasonsFilters}
          setFilters={setKnockbackReasonsFilters}
          from={applied.from}
          to={applied.to}
          technicianId={applied.technicianId}
          technicianName={withInactiveLabel(settings.technicians).find((t) => String(t.id) === String(applied.technicianId))?.name}
        />

        {!access.technician && (
          <>
            {/* Kept last on the page, and compact by default (top 10 only) —
                this list only grows as more suburbs are recorded over time, so
                it must never be the thing that makes the report page excessively
                long. The Excel export always includes every suburb regardless of
                showAllSuburbs — see xlsxReports.js's buildTechWorkbook, which
                reads data.revenueBySuburb directly, never this component's
                display-only slice. */}
            <AdjustableSection id="revenueBySuburb" title="Revenue by Suburb" defaultSize="lg" layout={layout}>
              {(cfg) => {
                if (revenueBySuburb.length === 0) return <div className="empty-state">No sales in this range yet.</div>;
                const isTruncated = !showAllSuburbs && revenueBySuburb.length > REVENUE_BY_SUBURB_PREVIEW_COUNT;
                const displayedSuburbs = isTruncated ? revenueBySuburb.slice(0, REVENUE_BY_SUBURB_PREVIEW_COUNT) : revenueBySuburb;
                return (
                  <div>
                    {revenueBySuburb.length > REVENUE_BY_SUBURB_PREVIEW_COUNT && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                          {isTruncated
                            ? `Showing top ${REVENUE_BY_SUBURB_PREVIEW_COUNT} of ${revenueBySuburb.length} suburbs by total sales value`
                            : `Showing all ${revenueBySuburb.length} suburbs`}
                        </span>
                        <button className="btn btn-sm" type="button" onClick={() => setShowAllSuburbs((v) => !v)}>
                          {isTruncated ? 'Show All' : `Show Top ${REVENUE_BY_SUBURB_PREVIEW_COUNT}`}
                        </button>
                      </div>
                    )}
                    <div
                      className="table-scroll"
                      style={!isTruncated && cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}
                    >
                      <table className="data-table report-table">
                        <thead>
                          <tr>
                            <th>Suburb</th>
                            {REVENUE_BY_SUBURB_COLUMNS.map(([key, label]) => (
                              <th key={key}>{label}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {displayedSuburbs.map((r) => (
                            <tr key={r.suburb}>
                              <td
                                className="clickable-stat"
                                onClick={() => openDrilldown('revenueBySuburb', { category: r.suburb, field: 'totalSalesValue' })}
                                title={`View the records behind ${r.suburb}`}
                              >
                                {r.suburb}
                              </td>
                              {REVENUE_BY_SUBURB_COLUMNS.map(([key, label, render]) => (
                                <td
                                  key={key}
                                  className="clickable-stat"
                                  onClick={() => openDrilldown('revenueBySuburb', { category: r.suburb, field: key })}
                                  title={`View the records behind ${r.suburb} — ${label}`}
                                >
                                  {render(r)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              }}
            </AdjustableSection>
          </>
        )}
      </div>

      {drilldown && (
        <DrilldownModal
          kind={drilldown.kind || 'tech'}
          params={drilldown}
          jumpToJN={jumpToJN}
          jumpToJobId={jumpToJobId}
          onClose={() => window.history.back()}
        />
      )}
    </div>
  );
}
