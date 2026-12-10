import { useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api.js';
import { money } from '../../lib/dates.js';
import { fmtDateTime } from '../../lib/displayDate.js';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, PIE_COLORS } from '../../components/Charts.jsx';

// The deeper Marketing report sections: value and cost by source, month by
// month, by trade / job type, and the monthly spend entry. Figures come from
// GET /reports/marketing (read-only); spend is saved with PUT
// /reports/marketing/spend/:month, which only writes the spend tables.

const dash = (v, fmt = money) => (v === null || v === undefined ? '—' : fmt(v));
const perDollar = (v) => (v === null || v === undefined ? '—' : `$${v.toFixed(2)}`);
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthLabel = (m) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

function Cell({ children, onClick, title }) {
  if (!onClick) return <td>{children}</td>;
  return (
    <td className="clickable-stat" onClick={onClick} title={title}>
      {children}
    </td>
  );
}

// Value by source: spend, leads, booking, sales, value per lead, cost per
// lead/sale and sales per $1 spent, one row per Marketing Category.
export function ValueBySourceTable({ data, spend, openCalls, openTech }) {
  const [open, setOpen] = useState({});
  // Combined rows (e.g. Google, Online Enquiry & Webchat) come first-class in
  // `grouped`; their sources can be shown underneath with the ▸ toggle.
  const rows = [];
  (data.grouped || data.rows).forEach((r) => {
    rows.push(r);
    if (r.parts && open[r.category]) r.parts.forEach((part) => rows.push({ ...part, _part: true }));
  });
  rows.push(data.totals);
  const showCost = spend.applies;
  return (
    <table className="data-table report-table">
      <thead>
        <tr>
          <th>Marketing Category</th>
          {showCost && <th>Spend (ex GST)</th>}
          <th>Leads</th>
          <th>Booked</th>
          <th>Booking rate</th>
          <th>Sales (invoices)</th>
          <th>Sale value (ex GST)</th>
          <th>Average sale</th>
          <th>Value per lead</th>
          {showCost && <th>Cost per lead</th>}
          {showCost && <th>Cost per sale</th>}
          {showCost && <th>Sales per $1 spent</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const isTotal = r === data.totals;
          const scope = isTotal ? {} : { category: r.category };
          const name = isTotal ? 'Total' : r.category;
          const style = isTotal ? { fontWeight: 600 } : r._part ? { color: 'var(--ink-muted)', fontSize: '0.95em' } : undefined;
          return (
            <tr key={isTotal ? '__total' : `${r._part ? 'part:' : ''}${r.category}`} style={style}>
              <td>
                {r.parts ? (
                  <button
                    type="button"
                    className="link-button"
                    style={{ background: 'none', border: 0, padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' }}
                    onClick={() => setOpen((o) => ({ ...o, [r.category]: !o[r.category] }))}
                    aria-expanded={!!open[r.category]}
                    title={open[r.category] ? 'Hide each source' : `Show ${r.parts.map((x) => x.category).join(', ')} separately`}
                  >
                    {open[r.category] ? '▾' : '▸'} {name}
                  </button>
                ) : r._part ? (
                  <span style={{ paddingLeft: 18 }}>– {name}</span>
                ) : (
                  name
                )}
              </td>
              {showCost && <td>{dash(r.spend)}</td>}
              <Cell onClick={() => openCalls('leadsByCategory', { ...scope, field: 'leads' })} title={`View ${name} leads`}>
                {r.leads}
              </Cell>
              <Cell onClick={() => openCalls('leadsByCategory', { ...scope, field: 'booked' })} title={`View ${name} booked leads`}>
                {r.booked}
              </Cell>
              <td>{r.leads ? `${r.bookingRate}%` : '—'}</td>
              <Cell onClick={() => openTech('salesByMarketingCategory', { ...scope, field: 'sales' })} title={`View ${name} sales`}>
                {r.sales}
              </Cell>
              <Cell onClick={() => openTech('salesByMarketingCategory', { ...scope, field: 'totalSalesValue' })} title={`View ${name} sale value`}>
                {money(r.saleValue)}
              </Cell>
              <td>{dash(r.averageSale)}</td>
              <td>
                <strong>{dash(r.valuePerLead)}</strong>
              </td>
              {showCost && <td>{dash(r.costPerLead)}</td>}
              {showCost && <td>{dash(r.costPerSale)}</td>}
              {showCost && <td>{perDollar(r.returnPerDollar)}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// Month by month: one line per source (the top sources by value; the rest
// grouped as "Other sources"), switchable between leads and sale value.
export function MonthlyTrend({ monthly, height }) {
  const [measure, setMeasure] = useState('value');
  const chartData = monthly.rows.map((r) => ({ name: monthLabel(r.month), ...(measure === 'value' ? r.value : r.leads) }));
  if (!monthly.rows.length || !monthly.series.length) return <div className="empty-state">Nothing in this range.</div>;
  return (
    <div>
      <div className="seg-toggle" role="group" aria-label="Show" style={{ marginBottom: 8, display: 'flex', gap: 6 }}>
        {[
          ['value', 'Sale value'],
          ['leads', 'Leads'],
        ].map(([id, label]) => (
          <button key={id} type="button" className={`btn btn-sm${measure === id ? ' btn-primary' : ''}`} onClick={() => setMeasure(id)}>
            {label}
          </button>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={chartData}>
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis dataKey="name" stroke="var(--ink-muted)" fontSize={12} />
          <YAxis
            stroke="var(--ink-muted)"
            fontSize={12}
            allowDecimals={measure === 'value'}
            tickFormatter={measure === 'value' ? (v) => `$${Math.round(v / 1000)}k` : undefined}
            width={measure === 'value' ? 56 : 40}
          />
          <Tooltip formatter={(v) => (measure === 'value' ? money(v) : v)} />
          <Legend />
          {monthly.series.map((s, i) => (
            <Line key={s} type="monotone" dataKey={s} stroke={PIE_COLORS[i % PIE_COLORS.length]} strokeWidth={2} dot={{ r: 3 }} />
          ))}
        </LineChart>
      </ResponsiveContainer>
      <div className="table-scroll" style={{ marginTop: 8 }}>
        <table className="data-table report-table">
          <thead>
            <tr>
              <th>Month</th>
              <th>Leads</th>
              <th>Sale value (ex GST)</th>
              {monthly.rows[0]?.spend !== null && <th>Spend (ex GST)</th>}
              {monthly.rows[0]?.spend !== null && <th>Sales per $1 spent</th>}
            </tr>
          </thead>
          <tbody>
            {monthly.rows.map((r) => (
              <tr key={r.month}>
                <td>{monthLabel(r.month)}</td>
                <td>{r.totalLeads}</td>
                <td>{money(r.totalValue)}</td>
                {r.spend !== null && <td>{r.spend ? money(r.spend) : '—'}</td>}
                {r.spend !== null && <td>{r.spend ? perDollar(r.paidValue / r.spend) : '—'}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Source by trade: each source's leads and sale value per trade.
export function SourceByTradeTable({ byTrade, openCalls, openTech }) {
  const { trades, rows } = byTrade;
  const used = trades.filter((t) => rows.some((r) => r.cells[t.id].leads || r.cells[t.id].saleValue));
  if (!rows.length || !used.length) return <div className="empty-state">Nothing in this range.</div>;
  return (
    <table className="data-table report-table">
      <thead>
        <tr>
          <th rowSpan={2}>Marketing Category</th>
          {used.map((t) => (
            <th key={t.id} colSpan={2} style={{ textAlign: 'center' }}>
              {t.name}
            </th>
          ))}
        </tr>
        <tr>
          {used.map((t) => [<th key={`${t.id}l`}>Leads</th>, <th key={`${t.id}v`}>Sale value</th>])}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.category}>
            <td>{r.category}</td>
            {used.map((t) => {
              const c = r.cells[t.id];
              return [
                <Cell
                  key={`${t.id}l`}
                  onClick={c.leads ? () => openCalls('leadsByCategory', { category: r.category, field: 'leads', tradeId: String(t.id), jobTypeId: '' }) : null}
                  title={`View ${r.category} ${t.name} leads`}
                >
                  {c.leads || '—'}
                </Cell>,
                <Cell
                  key={`${t.id}v`}
                  onClick={c.saleValue ? () => openTech('salesByMarketingCategory', { category: r.category, field: 'totalSalesValue', tradeId: String(t.id), jobTypeId: '' }) : null}
                  title={`View ${r.category} ${t.name} sales`}
                >
                  {c.saleValue ? money(c.saleValue) : '—'}
                </Cell>,
              ];
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Job types by source, biggest sale value first, with a source picker.
export function JobTypesBySource({ byJobType, openCalls, openTech }) {
  const [source, setSource] = useState('');
  const sources = useMemo(() => [...new Set(byJobType.map((r) => r.category))].sort(), [byJobType]);
  const rows = byJobType.filter((r) => !source || r.category === source);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? rows : rows.slice(0, 20);
  if (!byJobType.length) return <div className="empty-state">Nothing in this range.</div>;
  const scope = (r) => ({ category: r.category, tradeId: r.tradeId ? String(r.tradeId) : '', jobTypeId: r.jobTypeId ? String(r.jobTypeId) : '' });
  const canOpen = (r) => r.tradeId && r.jobTypeId;
  return (
    <div>
      <label className="field" style={{ maxWidth: 260, marginBottom: 8 }}>
        <span>Source</span>
        <select value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">All sources</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <table className="data-table report-table">
        <thead>
          <tr>
            <th>Marketing Category</th>
            <th>Trade</th>
            <th>Job type</th>
            <th>Leads</th>
            <th>Sales (invoices)</th>
            <th>Sale value (ex GST)</th>
            <th>Average sale</th>
            <th>Value per lead</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={`${r.category}|${r.tradeId}|${r.jobTypeId}`}>
              <td>{r.category}</td>
              <td>{r.trade}</td>
              <td>{r.jobType}</td>
              <Cell onClick={canOpen(r) && r.leads ? () => openCalls('leadsByCategory', { ...scope(r), field: 'leads' }) : null} title="View these leads">
                {r.leads}
              </Cell>
              <Cell onClick={canOpen(r) && r.sales ? () => openTech('salesByMarketingCategory', { ...scope(r), field: 'sales' }) : null} title="View these sales">
                {r.sales}
              </Cell>
              <Cell
                onClick={canOpen(r) && r.saleValue ? () => openTech('salesByMarketingCategory', { ...scope(r), field: 'totalSalesValue' }) : null}
                title="View these sales"
              >
                {money(r.saleValue)}
              </Cell>
              <td>{dash(r.averageSale)}</td>
              <td>{dash(r.valuePerLead)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 20 && (
        <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show top 20' : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// Marketing spend entry: one amount (ex GST) per Lead Source for a month.
export function SpendEditor({ onSaved }) {
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return undefined;
    let alive = true;
    setData(null);
    setMessage(null);
    api.reports
      .marketingSpend(month)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setDraft(Object.fromEntries(d.rows.map((r) => [r.leadSourceId, r.amount === null ? '' : String(r.amount)])));
      })
      .catch((err) => alive && setMessage({ error: true, text: err.message }));
    return () => {
      alive = false;
    };
  }, [month]);

  const changed = data
    ? data.rows.filter((r) => (draft[r.leadSourceId] ?? '').trim() !== (r.amount === null ? '' : String(r.amount)))
    : [];

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const amounts = Object.fromEntries(changed.map((r) => [r.leadSourceId, draft[r.leadSourceId]]));
      const d = await api.reports.saveMarketingSpend(month, amounts);
      setData(d);
      setDraft(Object.fromEntries(d.rows.map((r) => [r.leadSourceId, r.amount === null ? '' : String(r.amount)])));
      setMessage({ text: d.changed ? `Saved ${d.changed} ${d.changed === 1 ? 'amount' : 'amounts'} for ${monthLabel(month)}.` : 'Nothing changed.' });
      onSaved?.();
    } catch (err) {
      setMessage({ error: true, text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="marketing-spend">
      <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 8 }}>
        What you spent on each source in a month, ex GST (the same as sale values). Leave a source blank if you spent nothing. Spend only
        changes the cost figures in this report; it never changes a call, job or sale.
      </div>
      <label className="field" style={{ maxWidth: 200, marginBottom: 8 }}>
        <span>Month</span>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
      </label>
      {!data ? (
        <div className="empty-state">{message?.error ? message.text : 'Loading…'}</div>
      ) : (
        <>
          <table className="data-table report-table" style={{ maxWidth: 520 }}>
            <thead>
              <tr>
                <th>Lead Source</th>
                <th>Spend (ex GST)</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.leadSourceId}>
                  <td>
                    {r.leadSource}
                    {r.hidden && <span style={{ color: 'var(--ink-muted)' }}> (hidden)</span>}
                  </td>
                  <td>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={`${r.leadSource} spend`}
                      placeholder="$0"
                      value={draft[r.leadSourceId] ?? ''}
                      onChange={(e) => setDraft((d) => ({ ...d, [r.leadSourceId]: e.target.value }))}
                      style={{ width: 130 }}
                    />
                  </td>
                </tr>
              ))}
              <tr style={{ fontWeight: 600 }}>
                <td>Total saved for {monthLabel(month)}</td>
                <td>{money(data.total)}</td>
              </tr>
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy || !changed.length}>
              {busy ? 'Saving…' : 'Save spend'}
            </button>
            {message && <span className={message.error ? 'notice error' : 'notice'}>{message.text}</span>}
          </div>
          {data.history.length > 0 && (
            <details style={{ marginTop: 10 }}>
              <summary>Changes for {monthLabel(month)}</summary>
              <ul style={{ fontSize: 12, margin: '6px 0 0', paddingLeft: 18 }}>
                {data.history.map((h, i) => (
                  <li key={i}>
                    {fmtDateTime(h.changedAt)}: {h.changedBy || 'Someone'} set {h.leadSource} from {dash(h.oldAmount)} to {dash(h.newAmount)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}
