import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useSettings } from '../../lib/SettingsContext.jsx';
import { useReportLayout } from '../../lib/reportLayout.js';
import { useReportFilters } from '../../lib/useReportFilters.js';
import { currentAdelaideWeek, DATE_RANGE_PRESETS, matchDateRangePreset, money } from '../../lib/dates.js';
import { DateField, FilterSelect, DateRangePresetSelect } from '../../components/Fields.jsx';
import AdjustableSection from '../../components/AdjustableSection.jsx';
import DrilldownModal from '../../components/DrilldownModal.jsx';
import { ValueBySourceTable, MonthlyTrend, SourceByTradeTable, JobTypesBySource, SpendEditor } from './MarketingInsights.jsx';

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

function CategoryTable({ data, columns, onCell, firstLabel = 'Marketing Category', extraRows = [] }) {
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
        {extraRows.map((x) => (
          <tr key={x.label} style={x.bold ? { fontWeight: 600 } : { color: 'var(--ink-muted)' }}>
            <td>{x.label}</td>
            <td className="clickable-stat" onClick={x.onClick} title={x.title}>
              {x.value}
            </td>
            <td colSpan={columns.length - 1} style={{ fontSize: 12 }}>
              {x.note}
            </td>
          </tr>
        ))}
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
  const [reloadKey, setReloadKey] = useState(0);
  const layout = useReportLayout('marketing');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed('');
    Promise.all([api.reports.calls(applied), api.reports.tech(applied), api.reports.marketing(applied)])
      .then(([calls, tech, insights]) => alive && setData({ calls, tech, insights }))
      .catch((err) => alive && setFailed(err.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [applied, reloadKey]);

  // Calls figures open the Calls drill-down; sales/conversion figures open
  // the Jobs & Sales drill-down — the same records those reports show.
  const openCalls = (metric, extra) => setDrilldown({ ...applied, metric, ...extra, _kind: 'calls' });
  const openTech = (metric, extra) => setDrilldown({ ...applied, metric, ...extra, _kind: 'tech' });

  if (failed) return <div className="notice error panel">{failed}</div>;
  if (!data || !layout.loaded) return <div className="empty-state">Loading…</div>;
  const c = data.calls.kpis;
  const t = data.tech.company;
  const ins = data.insights;
  const valuePerLead = ins.bySource.totals.valuePerLead;
  const cards = [
    ['Total contacts', c.total, () => openCalls('total'), false],
    ['Contacts that weren’t leads', c.total - c.leadsCount, () => openCalls('nonLeads'), false],
    ['Leads', c.leadsCount, () => openCalls('leads'), true],
    ['Booked leads', c.bookedCount, () => openCalls('booked')],
    ['Booking rate', `${c.bookingRate}%`, () => openCalls('bookingRate'), true],
    ['Sales (invoices)', t.sales, () => openTech('sales')],
    ['Total sale value (ex GST)', money(t.totalSaleExGst), () => openTech('totalSaleExGst'), true],
    ['Conversion %', `${(t.bonusConversionRate ?? 0).toFixed(2)}%`, null, true],
    ['Value per lead', valuePerLead === null ? '—' : money(valuePerLead), null],
    ...(ins.spend.applies
      ? [
          ['Marketing spend (ex GST)', ins.spend.total ? money(ins.spend.total) : '—', null],
          ['Sales per $1 spent', ins.bySource.totals.returnPerDollar === null ? '—' : `$${ins.bySource.totals.returnPerDollar.toFixed(2)}`, null, true],
        ]
      : []),
    ['Leads with no source', ins.noSourceLeads, ins.noSourceLeads ? () => openCalls('leadsByCategory', { category: 'Unassigned', field: 'leads' }) : null, false, ins.noSourceLeads > 0],
  ];
  const cardTitle = (label, open) => {
    if (label === 'Leads with no source') return open ? 'Leads with no Lead Source can’t be credited to any marketing. Click to see them and fix each one.' : 'Every lead has a Lead Source.';
    if (label === 'Conversion %') return 'Qualified Jobs that became sales ÷ Qualified Jobs (see How these figures are worked out)';
    if (label === 'Total contacts') return 'Every call, text, email and other contact in this period (leads and non-leads), the same as the Calls report. Click to see them.';
    if (label === 'Contacts that weren’t leads') return 'Not lead, Cancellation, Call back and Quote approved contacts. Booking rate and conversion are based on leads only. Click to see them.';
    if (label === 'Value per lead') return 'Sale value ÷ leads in this period';
    if (label === 'Sales per $1 spent') return 'Sale value from the sources you entered spend for ÷ that spend (free sources like Repeat customer are left out)';
    if (label.startsWith('Marketing spend')) return 'Spend entered under Marketing spend for this period (part months counted by their days)';
    return `View the records behind ${label}`;
  };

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
        <br />
        <br />
        Value per lead = sale value ÷ leads in the same period. Leads and sales are counted in the same period rather than followed lead by
        lead, so a lead late in one month can show as a sale the next. Spend is what you enter under Marketing spend (ex GST); a month&apos;s
        amount is shared evenly over its days, so a range covering half a month counts half. Cost per lead = spend ÷ leads, cost per sale =
        spend ÷ sales, and sales per $1 spent = sale value ÷ spend. In the Total row these use only the sources with spend entered, so free sources such as Repeat customer and Word of Mouth don&apos;t inflate them. Spend isn&apos;t recorded per trade or job type, so the cost figures are
        hidden while a Trade or Job type filter is on.
      </details>

      <div style={{ marginBottom: 20 }}>
        <AdjustableSection id="kpis" title="Summary figures" defaultSize="md" layout={layout}>
          {(cfg) => (
            <div className="grid-cards kpi-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cfg.kpiMinCardWidth}px, 1fr))` }}>
              {cards.map(([label, val, open, key, warn]) => (
                <div
                  key={label}
                  className={`panel${open ? ' clickable-stat' : ''}${key ? ' kpi-key' : ''}`}
                  style={{ padding: '14px 16px', ...(warn ? { background: 'var(--warn-tint)', borderColor: 'var(--warn)' } : null) }}
                  onClick={open || undefined}
                  title={cardTitle(label, open)}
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
        <AdjustableSection id="valueBySource" title="Where the money comes from — value by source" defaultSize="lg" layout={layout}>
          {(cfg) => (
            <div>
              {!ins.spend.applies && (
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                  Cost figures are hidden while a Trade or Job type filter is on, because spend isn&apos;t recorded per trade or job type.
                </div>
              )}
              {ins.spend.applies && !ins.spend.anyRecorded && (
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                  Enter your monthly spend under Marketing spend (at the bottom) to see cost per lead, cost per sale and sales per $1 spent.
                </div>
              )}
              <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                <ValueBySourceTable data={ins.bySource} spend={ins.spend} openCalls={openCalls} openTech={openTech} />
              </div>
            </div>
          )}
        </AdjustableSection>

        <AdjustableSection id="monthlyTrend" title="Month by month by source" defaultSize="lg" layout={layout}>
          {(cfg) => <MonthlyTrend monthly={ins.monthly} height={cfg.chartHeight} />}
        </AdjustableSection>

        <AdjustableSection id="sourceByTrade" title="Source by trade" defaultSize="lg" layout={layout}>
          {(cfg) => (
            <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
              <SourceByTradeTable byTrade={ins.byTrade} openCalls={openCalls} openTech={openTech} />
            </div>
          )}
        </AdjustableSection>

        <AdjustableSection id="jobTypesBySource" title="Best job types by source" defaultSize="lg" layout={layout}>
          {(cfg) => (
            <div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
                Leads use the trade and job type on the Lead call; sales use the trade and job type on the sale. Biggest sale value first.
              </div>
              <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
                <JobTypesBySource byJobType={ins.byJobType} openCalls={openCalls} openTech={openTech} />
              </div>
            </div>
          )}
        </AdjustableSection>

        <AdjustableSection id="leadsByCategory" title="Leads by Marketing Category" defaultSize="lg" layout={layout}>
          {(cfg) => (
            <div className="table-scroll" style={cfg.tableMaxHeight ? { maxHeight: cfg.tableMaxHeight, overflowY: 'auto' } : undefined}>
              <CategoryTable
                data={data.calls.leadsByCategory}
                columns={LEADS_BY_CATEGORY_COLUMNS}
                onCell={(x) => openCalls('leadsByCategory', x)}
                extraRows={[
                  {
                    label: 'Contacts that weren’t leads',
                    value: c.total - c.leadsCount,
                    onClick: () => openCalls('nonLeads'),
                    title: 'View the contacts that weren’t leads',
                    note: 'Not lead, Cancellation, Call back and Quote approved. No Lead Source, so not split by category.',
                  },
                  {
                    label: 'Total contacts',
                    value: c.total,
                    onClick: () => openCalls('total'),
                    title: 'View every contact',
                    note: 'Leads + contacts that weren’t leads. Booking % uses leads only.',
                    bold: true,
                  },
                ]}
              />
            </div>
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

      <div style={{ marginTop: 20 }}>
        <AdjustableSection id="marketingSpend" title="Marketing spend" defaultSize="lg" layout={layout}>
          {() => <SpendEditor onSaved={() => setReloadKey((k) => k + 1)} />}
        </AdjustableSection>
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
