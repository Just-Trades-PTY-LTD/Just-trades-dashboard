import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useSettings } from '../../lib/SettingsContext.jsx';
import { useReportLayout } from '../../lib/reportLayout.js';
import { useReportFilters } from '../../lib/useReportFilters.js';
import { currentAdelaideWeek, DATE_RANGE_PRESETS, matchDateRangePreset, money } from '../../lib/dates.js';
import { DateField, FilterSelect, DateRangePresetSelect } from '../../components/Fields.jsx';
import { PieCardBody, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from '../../components/Charts.jsx';
import AdjustableSection from '../../components/AdjustableSection.jsx';
import DrilldownModal from '../../components/DrilldownModal.jsx';

// Marketing report (Admin only). Where leads come from and how they turn into
// sales, by Marketing Category and referral source. Every figure comes from
// the existing Calls report (leads, booking) or Jobs & Sales report (sales,
// conversion) for the same filters, so the numbers always match those
// reports. Read-only. Built around Lead Source / Marketing Category, so when
// call tracking is added later its calls can feed straight into this report.

function withUnassigned(list) {
  return [{ id: 'unassigned', name: 'Unassigned' }, ...list];
}
function defaultFilters() {
  return { ...currentAdelaideWeek(), tradeId: '', jobTypeId: '', leadSourceId: '' };
}

const LEADS_BY_CATEGORY_COLUMNS = [
  ['leads', 'Total Leads', (r) => r.leads],
  ['booked', 'Booked Leads', (r) => r.booked],
  ['notBooked', 'Leads Not Booked', (r) => r.notBooked],
  ['leadToBookingPct', 'Lead-to-Booking %', (r) => `${r.leadToBookingPct}%`],
];
const SALES_BY_CATEGORY_COLUMNS = [
  ['sales', 'Sales (invoices)', (r) => r.sales],
  ['totalSalesValue', 'Total Sales Value (ex GST)', (r) => money(r.totalSalesValueExGst)],
  ['averageInvoiceValue', 'Average Invoice Value (ex GST)', (r) => (r.averageInvoiceValue === null ? '—' : money(r.averageInvoiceValue))],
];
const CONVERSION_BY_CATEGORY_COLUMNS = [
  ['totalJobs', 'Total Jobs', (r) => r.totalJobs],
  ['qualifiedJobs', 'Qualified Jobs', (r) => r.qualifiedJobs],
  ['soldJobs', 'Sold Jobs', (r) => r.soldJobs],
  ['adjustedKnockbacks', 'Adjusted Knockbacks', (r) => r.adjustedKnockbacks],
  ['conversionRate', 'Conversion %', (r) => (r.qualifiedJobs ? `${r.conversionRate}%` : '—')],
];

function CategoryTable({ data, columns, onCell, firstLabel = 'Marketing Category' }) {
  const rows = [...data.rows, data.totals];
  return (
    <table className="data-table report-table">
      <thead>
        <tr>
          <th>{firstLabel}</th>
          {columns.map(([key, label]) => (
            <th key={key}>{label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const isTotal = r === data.totals;
          return (
            <tr key={isTotal ? '__total' : r.category} style={isTotal ? { fontWeight: 600 } : undefined}>
              <td>{isTotal ? 'Total' : r.category}</td>
              {columns.map(([key, label, render]) => (
                <td
                  key={key}
                  className="clickable-stat"
                  onClick={() => onCell(isTotal ? { field: key } : { category: r.category, field: key })}
                  title={`View the records behind ${isTotal ? 'Total' : r.category} — ${label}`}
                >
                  {render(r)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function MarketingReport({ jumpToJN, jumpToJobId }) {
  const settings = useSettings();
  const { draft, applied, patch, error, refresh, reset } = useReportFilters(defaultFilters, 'crm.reports.marketing.filters');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState('');
  const [drilldown, setDrilldown] = useState(null);
  const layout = useReportLayout('marketing');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed('');
    Promise.all([api.reports.calls(applied), api.reports.tech(applied)])
      .then(([calls, tech]) => alive && setData({ calls, tech }))
      .catch((err) => alive && setFailed(err.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [applied]);

  // Calls figures open the Calls drill-down; sales/conversion figures open
  // the Jobs & Sales drill-down — the same records those reports show.
  const openCalls = (metric, extra) => setDrilldown({ ...applied, metric, ...extra, _kind: 'calls' });
  const openTech = (metric, extra) => setDrilldown({ ...applied, metric, ...extra, _kind: 'tech' });

  if (failed) return <div className="notice error panel">{failed}</div>;
  if (!data || !layout.loaded) return <div className="empty-state">Loading…</div>;
  const c = data.calls.kpis;
  const t = data.tech.company;
  const cards = [
    ['Leads', c.leadsCount, () => openCalls('leads'), true],
    ['Booked leads', c.bookedCount, () => openCalls('booked')],
    ['Booking rate', `${c.bookingRate}%`, () => openCalls('bookingRate'), true],
    ['Sales (invoices)', t.sales, () => openTech('sales')],
    ['Total sale value (ex GST)', money(t.totalSaleExGst), () => openTech('totalSaleExGst'), true],
    ['Conversion %', `${(t.bonusConversionRate ?? 0).toFixed(2)}%`, null, true],
  ];

  return (
    <div data-testid="marketing-report">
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
        <FilterSelect label="Trade" value={draft.tradeId} onChange={(v) => patch({ tradeId: v, jobTypeId: '' })} options={settings.trades} />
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
          </div>
          <div className="filter-actions-group filter-actions-right">
            <a className="btn" href={api.reports.marketingXlsxUrl(applied)}>
              Export to Excel
            </a>
          </div>
        </div>
      </div>
      {error && <div className="notice error panel">{error}</div>}

      <details className="how-figures">
        <summary>How these figures are worked out</summary>
        Leads and bookings come from booked Lead calls (by call date), the same as the Calls report. Sales come from invoices (by invoice
        date) and conversion from jobs attended (by visit date), the same as the Jobs &amp; Sales report. Each sale and job is grouped by the
        Marketing Category of the booked Lead call for its original Job Number.
      </details>

      <div style={{ marginBottom: 20 }}>
        <AdjustableSection id="kpis" title="Summary figures" defaultSize="md" layout={layout}>
          {(cfg) => (
            <div className="grid-cards kpi-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cfg.kpiMinCardWidth}px, 1fr))` }}>
              {cards.map(([label, val, open, key]) => (
                <div
                  key={label}
                  className={`panel${open ? ' clickable-stat' : ''}${key ? ' kpi-key' : ''}`}
                  style={{ padding: '14px 16px' }}
                  onClick={open || undefined}
                  title={open ? `View the records behind ${label}` : 'Qualified Jobs that became sales ÷ Qualified Jobs (see How these figures are worked out)'}
                >
                  <div className="kpi-val" style={key ? { fontSize: 26 } : undefined}>
                    {val}
                  </div>
                  <div className="kpi-label">{label}</div>
                </div>
              ))}
            </div>
          )}
        </AdjustableSection>
      </div>

      <div className="grid-charts">
        <AdjustableSection id="leadsByCategory" title="Leads by Marketing Category" defaultSize="lg" layout={layout}>
          {(cfg) => (
            <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
              <CategoryTable data={data.calls.leadsByCategory} columns={LEADS_BY_CATEGORY_COLUMNS} onCell={(x) => openCalls('leadsByCategory', x)} />
            </div>
          )}
        </AdjustableSection>

        <AdjustableSection id="bySourcePie" title="Leads by referral source" defaultSize="md" layout={layout}>
          {(cfg) => <PieCardBody data={data.calls.bySourcePie} height={cfg.chartHeight} onSliceClick={(name) => openCalls('bySource', { category: name })} />}
        </AdjustableSection>

        <AdjustableSection id="bySourceStack" title="Leads by source — booked vs not" defaultSize="md" layout={layout}>
          {(cfg) => (
            <ResponsiveContainer width="100%" height={cfg.chartHeight}>
              <BarChart data={data.calls.bySourceStack}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="name" stroke="var(--ink-muted)" fontSize={11} interval={0} angle={-20} textAnchor="end" height={60} />
                <YAxis allowDecimals={false} stroke="var(--ink-muted)" fontSize={12} />
                <Tooltip cursor={{ fill: 'var(--surface-2)' }} />
                <Legend />
                <Bar dataKey="Booked" stackId="a" fill="var(--chart-green)" style={{ cursor: 'pointer' }} onClick={(e) => openCalls('bySourceStack', { category: e.name, segment: 'Booked' })} />
                <Bar dataKey="Not booked" stackId="a" fill="var(--chart-orange)" style={{ cursor: 'pointer' }} onClick={(e) => openCalls('bySourceStack', { category: e.name, segment: 'Not booked' })} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </AdjustableSection>

        <AdjustableSection id="salesByMarketingCategory" title="Sales by Marketing Category (ex GST)" defaultSize="lg" layout={layout}>
          {(cfg) =>
            data.tech.salesByMarketingCategory.rows.length === 0 ? (
              <div className="empty-state">No sales invoiced in this range.</div>
            ) : (
              <div>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                  Sales invoiced in this period (invoice date), the same as the Jobs &amp; Sales report&apos;s Sales and Total sale value. Average
                  Invoice Value = original invoice value (no Upsells) ÷ Sales (invoices).
                </div>
                <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                  <CategoryTable data={data.tech.salesByMarketingCategory} columns={SALES_BY_CATEGORY_COLUMNS} onCell={(x) => openTech('salesByMarketingCategory', x)} />
                </div>
              </div>
            )
          }
        </AdjustableSection>

        {data.tech.marketingConversionByCategory && (
          <AdjustableSection id="marketingConversionByCategory" title="Marketing Conversion by Category" defaultSize="lg" layout={layout}>
            {(cfg) =>
              data.tech.marketingConversionByCategory.rows.length === 0 ? (
                <div className="empty-state">No jobs attended in this range.</div>
              ) : (
                <div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                    Jobs attended in this period (visit date), the same as the Jobs &amp; Sales report&apos;s Qualified Jobs and Conversion %. Conversion
                    % = Sold Jobs ÷ Qualified Jobs.
                  </div>
                  <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                    <CategoryTable
                      data={data.tech.marketingConversionByCategory}
                      columns={CONVERSION_BY_CATEGORY_COLUMNS}
                      onCell={(x) => openTech('marketingConversionByCategory', x)}
                    />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 8 }}>{data.tech.marketingConversionByCategory.note}</div>
                </div>
              )
            }
          </AdjustableSection>
        )}
      </div>

      {drilldown && (
        <DrilldownModal
          kind={drilldown._kind}
          params={drilldown}
          jumpToJN={jumpToJN}
          jumpToJobId={jumpToJobId}
          onClose={() => setDrilldown(null)}
        />
      )}
    </div>
  );
}
