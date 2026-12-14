import ExcelJS from 'exceljs';
import { HEADER_FILL, HEADER_FONT, CURRENCY_FORMAT, money, addTitleBlock, addSectionHeading, addDataTable, filterSummaryLines } from './xlsxHelpers.js';

// Rows are [label, value] for a plain figure, or [label, value, numFmt] when
// the value cell needs a display format (e.g. CURRENCY_FORMAT) — these KPI
// rows mix counts, percentages and money in the same two generic columns,
// so the format has to travel with the row rather than the column.
// Inspection/Option Sheet completion can be null (no Yes/No records at all —
// every job in scope was N/A or never answered) — shown as "—", never a
// misleading "0%". See services/reports.js's yesNoRate().
function rateLabel(v) {
  return v == null ? '—' : `${v}%`;
}

// Resolves one filter's current value to the exact text shown in the
// workbook's "Filters:" summary line — 'All' when the filter isn't applied,
// the special "Unassigned" state when that's what was selected, or the
// looked-up name/raw value otherwise. Shared by every filter-summary line
// below so the export's own caption can never drift from what the data was
// actually filtered by.
const ENTRY_TYPE_LABELS = {
  new_job_no_sale: 'New Job — No Sale',
  new_job_sale_made: 'New Job — Sale Made',
  quote_approved_later: 'Existing Job — Quote Approved Later',
  existing_job_upsell: 'Existing Job — Upsell',
  call_back: 'Call Back',
  pending_cancellation: 'Pending Cancellation',
};

function filterLabel(value, lookup) {
  if (value === undefined || value === null || value === '') return 'All';
  if (value === 'unassigned') return 'Unassigned';
  if (lookup) return lookup.get(String(value)) || `#${value}`;
  return String(value);
}

function addKpiTable(sheet, rows) {
  const header = sheet.addRow(['Figure', 'Value']);
  header.eachCell((c) => {
    c.fill = HEADER_FILL;
    c.font = HEADER_FONT;
  });
  rows.forEach(([label, value, numFmt]) => {
    const row = sheet.addRow([label, value]);
    if (numFmt) row.getCell(2).numFmt = numFmt;
  });
  sheet.getColumn(1).width = 34;
  sheet.getColumn(2).width = 20;
  sheet.addRow([]);
}

// ---------------------------------------------------------------------------
// Calls report workbook
// ---------------------------------------------------------------------------
export function buildCallsWorkbook(data, filters, lookups) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Just Trades CRM';
  wb.created = new Date();

  // Every active global and box-specific filter the on-screen report and
  // this export both read from the same `filters` (req.query) — so this
  // caption can never say something different from what the data actually
  // reflects. 'All' means that filter wasn't applied; every other filter not
  // mentioned here simply has no effect on this report at all.
  const extra = [
    `Staff: ${filterLabel(filters.handledByUserId, lookups?.staff)}`,
    `Trade: ${filterLabel(filters.tradeId, lookups?.trades)}`,
    `Job Type: ${filterLabel(filters.jobTypeId, lookups?.jobTypes)}`,
    `Lead Source: ${filterLabel(filters.leadSourceId, lookups?.leadSources)}`,
    `Job Number: ${filters.jobNumber || 'All'}`,
    `Suburb: ${filters.suburb || 'All'}`,
    `Contact Method: ${filters.direction || 'All'}`,
    `Call Type: ${filters.callType || 'All'}`,
    `Booked: ${filters.booked || 'All'}`,
    `Cancellation Type: ${filters.cancellationType || 'All'}`,
    `Cancellation Reason: ${filterLabel(filters.cancellationReasonId, lookups?.newJobCancellationReasons)}`,
    `Call-back Reason: ${filterLabel(filters.callBackReasonId, lookups?.callBackReasons)}`,
    `Call Follow-up Required: ${filters.followUpRequired || 'All'}`,
    `Created By: ${filterLabel(filters.createdByUserId, lookups?.staff)}`,
    `Last Edited By: ${filterLabel(filters.lastEditedByUserId, lookups?.staff)}`,
    `Notes search: ${filters.notes || 'All'}`,
  ];

  const summary = wb.addWorksheet('Summary');
  addTitleBlock(summary, 'Calls Report — Summary', filterSummaryLines({ from: filters.from, to: filters.to, extra }));
  addKpiTable(summary, [
    ['Total Contacts', data.kpis.total],
    ['Contacts that weren’t leads', data.kpis.total - data.kpis.leadsCount],
    ['Inbound Calls', data.kpis.inboundCount],
    ['Outbound Calls', data.kpis.outboundCount],
    ['Text Messages', data.kpis.textMessageCount],
    ['Emails', data.kpis.emailCount],
    ['Other / N/A', data.kpis.otherContactCount],
    ['Leads', data.kpis.leadsCount],
    ['Booked leads', data.kpis.bookedCount],
    ['Booking rate', `${data.kpis.bookingRate}%`],
    ['Quotes approved', data.kpis.quotesApproved],
    ['Call back requests', data.kpis.callBackRequests],
    ['New Job Cancellations', data.kpis.newJobCancellations],
    ['Pending Cancellations', data.kpis.pendingCancellations],
  ]);

  const byStaff = wb.addWorksheet('By staff');
  addTitleBlock(byStaff, 'Calls Report — By Staff', filterSummaryLines({ from: filters.from, to: filters.to, extra }));
  addDataTable(
    byStaff,
    [
      { key: 'name', label: 'Staff', width: 24 },
      { key: 'total', label: 'Total Contacts' },
      { key: 'inbound', label: 'Inbound Calls' },
      { key: 'outbound', label: 'Outbound Calls' },
      { key: 'textMessage', label: 'Text Messages' },
      { key: 'email', label: 'Emails' },
      { key: 'otherContact', label: 'Other / N/A' },
      { key: 'leads', label: 'Leads' },
      { key: 'booked', label: 'Booked' },
      { key: 'rate', label: 'Booking rate', value: (r) => `${r.rate}%` },
    ],
    data.staffPerf
  );

  const breakdowns = wb.addWorksheet('Breakdowns');
  addTitleBlock(breakdowns, 'Calls Report — Breakdowns', filterSummaryLines({ from: filters.from, to: filters.to, extra }));

  addSectionHeading(breakdowns, 'Calls by trade');
  addDataTable(breakdowns, [
    { key: 'name', label: 'Trade', width: 24 },
    { key: 'value', label: 'Calls' },
  ], data.byTrade);
  breakdowns.addRow([]);

  addSectionHeading(breakdowns, 'Leads by referral source');
  addDataTable(breakdowns, [
    { key: 'name', label: 'Referral source', width: 24 },
    { key: 'value', label: 'Leads' },
  ], data.bySourcePie);
  breakdowns.addRow([]);

  addSectionHeading(breakdowns, 'Leads by source — booked vs not');
  addDataTable(breakdowns, [
    { key: 'name', label: 'Referral source', width: 24 },
    { key: 'Booked', label: 'Booked' },
    { key: 'Not booked', label: 'Not booked' },
  ], data.bySourceStack);
  breakdowns.addRow([]);

  addSectionHeading(breakdowns, "Why leads aren't booking");
  addDataTable(breakdowns, [
    { key: 'name', label: 'Reason', width: 28 },
    { key: 'value', label: 'Count' },
  ], data.notBookedReasons);
  breakdowns.addRow([]);

  addSectionHeading(breakdowns, 'New Job Cancellation reasons');
  addDataTable(breakdowns, [
    { key: 'name', label: 'Reason', width: 28 },
    { key: 'value', label: 'Count' },
  ], data.newCancelReasons);
  breakdowns.addRow([]);

  addSectionHeading(breakdowns, 'Pending Cancellation reasons');
  addDataTable(breakdowns, [
    { key: 'name', label: 'Reason', width: 28 },
    { key: 'value', label: 'Count' },
  ], data.pendingCancelReasons);
  breakdowns.addRow([]);

  addSectionHeading(breakdowns, 'Calls over time');
  addDataTable(breakdowns, [
    { key: 'date', label: 'Date', width: 14 },
    { key: 'count', label: 'Calls' },
  ], data.trend);
  breakdowns.addRow([]);

  addSectionHeading(breakdowns, 'Inbound Calls by Time of Day');
  addDataTable(breakdowns, [
    { key: 'name', label: 'Hour', width: 20 },
    { key: 'value', label: 'Inbound Calls' },
  ], data.inboundByHour);

  // Leads by Marketing Category — the exact rows/totals the on-screen
  // section shows (services/reports.js's computeLeadsByMarketingCategory),
  // built from this same filtered report, so the Total row always equals the
  // Summary sheet's Leads / Booked / Booking rate.
  const leadsByCategory = wb.addWorksheet('Leads by Category');
  addTitleBlock(leadsByCategory, 'Calls Report — Leads by Marketing Category', filterSummaryLines({ from: filters.from, to: filters.to, extra }));
  addDataTable(
    leadsByCategory,
    [
      { key: 'category', label: 'Marketing Category', width: 26 },
      { key: 'leads', label: 'Total Leads' },
      { key: 'booked', label: 'Booked Leads' },
      { key: 'notBooked', label: 'Leads Not Booked' },
      { key: 'leadToBookingPct', label: 'Lead-to-Booking %', value: (r) => (r.leadToBookingPct === null ? '' : `${r.leadToBookingPct}%`) },
    ],
    [
      ...data.leadsByCategory.rows,
      data.leadsByCategory.totals,
      { category: 'Contacts that weren’t leads', leads: data.kpis.total - data.kpis.leadsCount, booked: '', notBooked: '', leadToBookingPct: null },
      { category: 'Total contacts', leads: data.kpis.total, booked: '', notBooked: '', leadToBookingPct: null },
    ]
  );

  return wb;
}

// ---------------------------------------------------------------------------
// Technician & sales report workbook
// ---------------------------------------------------------------------------
// By trade keeps its existing column layout (unaffected by the
// qualified/unqualified reordering, which only applies to the Summary and
// By technician sheets, matching the on-screen report).
const TECH_TABLE_COLUMNS = (nameLabel) => [
  { key: 'label', label: nameLabel, width: 22 },
  { key: 'jobsAttended', label: 'Jobs' },
  { key: 'totalSaleExGst', label: 'Value (ex GST)', value: (r) => money(r.totalSaleExGst), numFmt: CURRENCY_FORMAT, width: 16 },
  { key: 'avgSaleExGst', label: 'Avg sale', value: (r) => money(r.avgSaleExGst), numFmt: CURRENCY_FORMAT, width: 14 },
  { key: 'knockbacks', label: 'Knock backs' },
  { key: 'convertedLaterCount', label: 'Converted later' },
  { key: 'conversionRate', label: 'Conversion %', value: (r) => (r.qualifiedJobs ? `${r.conversionRate}%` : '—') },
  { key: 'qualifiedJobs', label: 'Qual. leads' },
  { key: 'sales', label: 'Sales' },
  // Reported separately from Sales/Value above — never folded into either
  // figure's own count, never treated as an attended job (see
  // services/reports.js's computeMetrics()).
  { key: 'upsellsCount', label: 'Upsells' },
  { key: 'upsellValueExGst', label: 'Upsell Value (ex GST)', value: (r) => money(r.upsellValueExGst), numFmt: CURRENCY_FORMAT, width: 18 },
  { key: 'callBacks', label: 'Call backs' },
  { key: 'pendingCancellations', label: 'Pending cancel.' },
  { key: 'inspectionRate', label: 'Inspection Sheet %', value: (r) => rateLabel(r.inspectionRate) },
  { key: 'optionRate', label: 'Option Sheet %', value: (r) => rateLabel(r.optionRate) },
];

// By technician: Total Jobs and Qualified Jobs lead, immediately adjacent.
// Sales / Converted Later / Actual Knockbacks / Adjusted Knockbacks /
// Conversion % are one cluster of "main performance figures", each
// appearing exactly once — matching the on-screen "By technician" table's
// column order. Actual Knockbacks and Conversion % are the same (renamed)
// figures as the old Knock backs / Conversion rate columns used to be — see
// services/reports.js for the calculation, unchanged by this file.
const TECH_BY_TECHNICIAN_COLUMNS = [
  { key: 'label', label: 'Technician', width: 22 },
  { key: 'jobsAttended', label: 'Total Jobs' },
  { key: 'qualifiedJobs', label: 'Qualified Jobs' },
  { key: 'sales', label: 'Sales' },
  { key: 'convertedLaterCredits', label: 'Converted Later' },
  { key: 'actualKnockbacks', label: 'Actual Knockbacks' },
  { key: 'adjustedKnockbacks', label: 'Adjusted Knockbacks' },
  { key: 'bonusConversionRate', label: 'Conversion %', value: (r) => `${(r.bonusConversionRate ?? 0).toFixed(2)}%` },
  { key: 'totalSaleExGst', label: 'Value (ex GST)', value: (r) => money(r.totalSaleExGst), numFmt: CURRENCY_FORMAT, width: 16 },
  { key: 'avgSaleExGst', label: 'Average Sale', value: (r) => money(r.avgSaleExGst), numFmt: CURRENCY_FORMAT, width: 14 },
  // Reported separately — see services/reports.js's computeMetrics(): Value
  // (ex GST) above already includes Upsell Value, Average Sale deliberately
  // never does.
  { key: 'upsellsCount', label: 'Upsells' },
  { key: 'upsellValueExGst', label: 'Upsell Value (ex GST)', value: (r) => money(r.upsellValueExGst), numFmt: CURRENCY_FORMAT, width: 18 },
  { key: 'unqualifiedJobs', label: 'Unqualified Jobs' },
  { key: 'callBacks', label: 'Call Backs' },
  { key: 'pendingCancellations', label: 'Pending Cancellations' },
  // Genuinely separate from every figure above (see services/reports.js's
  // positiveReviewsByTechnicianName) — included here only, never on the "By
  // trade" sheet, matching the on-screen report's own "By technician" table.
  { key: 'positiveReviewsCount', label: 'Positive Reviews' },
];

export function buildTechWorkbook(data, filters, lookups, knockbackReasonsData, knockbackReasonsFilters) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Just Trades CRM';
  wb.created = new Date();

  const extra = [
    `Technician: ${filterLabel(filters.technicianId, lookups?.technicians)}`,
    `Trade: ${filterLabel(filters.tradeId, lookups?.trades)}`,
    `Job Type: ${filterLabel(filters.jobTypeId, lookups?.jobTypes)}`,
    `Lead Qualification: ${filterLabel(filters.leadQualification)}`,
    `Lead Source: ${filterLabel(filters.leadSourceId, lookups?.leadSources)}`,
    `Sale Made: ${filters.saleMade || 'All'}`,
    `Knockback status: ${filters.knockback || 'All'}`,
    `Converted Later: ${filters.convertedLater || 'All'}`,
    `Entry Type: ${ENTRY_TYPE_LABELS[filters.entryType] || 'All'}`,
    `Suburb: ${filters.suburb || 'All'}`,
    `Job Number: ${filters.jobNumber || 'All'}`,
    `Created By: ${filterLabel(filters.createdByUserId, lookups?.staff)}`,
    `Last Edited By: ${filterLabel(filters.lastEditedByUserId, lookups?.staff)}`,
  ];

  const summary = wb.addWorksheet('Summary');
  addTitleBlock(summary, 'Technician & Sales Report — Summary', filterSummaryLines({ from: filters.from, to: filters.to, extra }));
  const c = data.company;
  addKpiTable(summary, [
    ['Total Jobs', c.jobsAttended],
    ['Qualified Jobs', c.qualifiedJobs],
    ['Sales (invoices)', c.sales],
    // Report logic only, no saved record is ever changed: Actual
    // Knockbacks and Conversion % are the same figures the old Knock backs /
    // Conversion rate rows used to show, renamed in place — see
    // services/reports.js for the calculation. Adjusted Knockbacks is the
    // only genuinely new figure.
    ['Converted Later', c.convertedLaterCredits],
    ['Actual Knockbacks', c.actualKnockbacks],
    ['Adjusted Knockbacks', c.adjustedKnockbacks],
    ['Conversion %', `${(c.bonusConversionRate ?? 0).toFixed(2)}%`],
    ['Total sale value (ex GST)', money(c.totalSaleExGst), CURRENCY_FORMAT],
    ['Average sale (ex GST)', money(c.avgSaleExGst), CURRENCY_FORMAT],
    // Reported separately — see services/reports.js's computeMetrics(): Total
    // sale value above already includes Upsell value, Average sale
    // deliberately never does.
    ['Upsells', c.upsellsCount],
    ['Upsell value (ex GST)', money(c.upsellValueExGst), CURRENCY_FORMAT],
    ['Unqualified Jobs', c.unqualifiedJobs],
    ['Call backs', c.callBacks],
    ['Pending cancellations', c.pendingCancellations],
    ['Inspection sheet completion', rateLabel(c.inspectionRate)],
    ['Option sheet completion', rateLabel(c.optionRate)],
  ]);

  const byTrade = wb.addWorksheet('By trade');
  addTitleBlock(byTrade, 'Technician & Sales Report — By Trade', filterSummaryLines({ from: filters.from, to: filters.to, extra }));
  addDataTable(
    byTrade,
    TECH_TABLE_COLUMNS('Trade').map((col) => (col.key === 'label' ? { ...col } : col)),
    data.byTrade.map((r) => ({ ...r, label: r.trade }))
  );

  const byTechnician = wb.addWorksheet('By technician');
  addTitleBlock(byTechnician, 'Technician & Sales Report — By Technician', filterSummaryLines({ from: filters.from, to: filters.to, extra }));
  const techCols = [
    ...TECH_BY_TECHNICIAN_COLUMNS,
    { key: 'inspectionRate', label: 'Inspection Sheet %', value: (r) => rateLabel(r.inspectionRate) },
    { key: 'optionRate', label: 'Option Sheet %', value: (r) => rateLabel(r.optionRate) },
  ];
  addDataTable(
    byTechnician,
    techCols,
    data.byTechnician.map((r) => ({ ...r, label: r.name }))
  );

  const charts = wb.addWorksheet('Charts data');
  addTitleBlock(charts, 'Technician & Sales Report — Charts Data', filterSummaryLines({ from: filters.from, to: filters.to, extra }));

  addSectionHeading(charts, 'Sale value by trade (ex GST)');
  addDataTable(charts, [
    { key: 'name', label: 'Trade', width: 22 },
    { key: 'value', label: 'Value (ex GST)', value: (r) => money(r.value), numFmt: CURRENCY_FORMAT },
  ], data.salesByTradePie);
  charts.addRow([]);

  addSectionHeading(charts, 'Jobs, qualified leads & sales by trade');
  addDataTable(charts, [
    { key: 'name', label: 'Trade', width: 22 },
    { key: 'Jobs', label: 'Jobs' },
    { key: 'Qualified leads', label: 'Qualified leads' },
    { key: 'Sales', label: 'Sales' },
  ], data.jobsOppSalesByTrade);
  charts.addRow([]);

  addSectionHeading(charts, 'Sales over time (ex GST)');
  addDataTable(charts, [
    { key: 'period', label: 'Period', width: 14 },
    { key: 'value', label: 'Value (ex GST)', value: (r) => money(r.value), numFmt: CURRENCY_FORMAT },
    { key: 'count', label: 'Sales count' },
  ], data.trend);

  // Revenue by Suburb — same figures, same suburb-of-the-original-job
  // attribution as the on-screen section (see services/reports.js's
  // computeRevenueBySuburb), so the Total row here always sums to exactly
  // this workbook's own Total sale value (ex GST) above.
  const revenueBySuburb = wb.addWorksheet('Revenue by Suburb');
  addTitleBlock(revenueBySuburb, 'Technician & Sales Report — Revenue by Suburb', filterSummaryLines({ from: filters.from, to: filters.to, extra }));
  const suburbTotal = data.revenueBySuburb.reduce(
    (acc, r) => ({
      suburb: 'Total',
      totalSalesValueExGst: acc.totalSalesValueExGst + r.totalSalesValueExGst,
      salesCount: acc.salesCount + r.salesCount,
    }),
    { suburb: 'Total', totalSalesValueExGst: 0, salesCount: 0 }
  );
  suburbTotal.averageSaleValue = suburbTotal.salesCount ? suburbTotal.totalSalesValueExGst / suburbTotal.salesCount : 0;
  addDataTable(
    revenueBySuburb,
    [
      { key: 'suburb', label: 'Suburb', width: 26 },
      { key: 'totalSalesValueExGst', label: 'Total Sales Value (ex GST)', value: (r) => money(r.totalSalesValueExGst), numFmt: CURRENCY_FORMAT, width: 20 },
      { key: 'salesCount', label: 'Number of Sales' },
      { key: 'averageSaleValue', label: 'Average Sale Value', value: (r) => money(r.averageSaleValue), numFmt: CURRENCY_FORMAT, width: 16 },
    ],
    [...data.revenueBySuburb, suburbTotal]
  );

  // Sales by Marketing Category — the exact rows/totals the on-screen section
  // shows (services/reports.js's computeSalesByMarketingCategory): the sales
  // invoiced in this period, by the Marketing Category of each sale's
  // original Job Number. The Total row equals the Summary sheet's Sales
  // (invoices) and Total sale value (ex GST).
  const salesByCategory = wb.addWorksheet('Sales by Category');
  addTitleBlock(salesByCategory, 'Technician & Sales Report — Sales by Marketing Category', [
    ...filterSummaryLines({ from: filters.from, to: filters.to, extra }),
    'Grouped by invoice date: the same invoices and Upsells as the Summary sheet\'s Sales (invoices) and Total sale value (ex GST).',
    'Average Invoice Value = original invoice value (no Upsells) ÷ Sales (invoices).',
  ]);
  addDataTable(
    salesByCategory,
    [
      { key: 'category', label: 'Marketing Category', width: 30 },
      { key: 'sales', label: 'Sales (invoices)' },
      { key: 'totalSalesValueExGst', label: 'Total Sales Value (ex GST)', value: (r) => money(r.totalSalesValueExGst), numFmt: CURRENCY_FORMAT, width: 20 },
      {
        key: 'averageInvoiceValue',
        label: 'Average Invoice Value (ex GST)',
        value: (r) => (r.averageInvoiceValue === null ? '—' : money(r.averageInvoiceValue)),
        numFmt: CURRENCY_FORMAT,
        width: 20,
      },
    ],
    [...data.salesByMarketingCategory.rows, data.salesByMarketingCategory.totals]
  );

  // Marketing Conversion by Category — the exact rows/totals/note the
  // on-screen section shows (services/reports.js's
  // computeMarketingConversionByCategory), then every applied Converted
  // Later credit and the knockback it offset, with cross-category offsets
  // labelled and the real linked job and its category shown.
  const conversion = data.marketingConversionByCategory;
  if (conversion) {
    const conversionSheet = wb.addWorksheet('Conversion by Category');
    addTitleBlock(conversionSheet, 'Technician & Sales Report — Marketing Conversion by Category', [
      ...filterSummaryLines({ from: filters.from, to: filters.to, extra }),
      "Grouped by visit date: the same jobs as the Summary sheet's Jobs Attended. Not combined with Sales by Category (invoice date).",
      'Sold Jobs = Qualified jobs with Sale Made + knockbacks offset by Converted Later. Conversion % = Sold Jobs ÷ Qualified Jobs.',
      conversion.note,
    ]);
    addDataTable(
      conversionSheet,
      [
        { key: 'category', label: 'Marketing Category', width: 30 },
        { key: 'totalJobs', label: 'Total Jobs' },
        { key: 'qualifiedJobs', label: 'Qualified Jobs' },
        { key: 'soldJobs', label: 'Sold Jobs' },
        { key: 'adjustedKnockbacks', label: 'Adjusted Knockbacks', width: 20 },
        { key: 'conversionRate', label: 'Conversion %', value: (r) => `${r.conversionRate}%` },
      ],
      [...conversion.rows, conversion.totals]
    );
    conversionSheet.addRow([]);
    addSectionHeading(conversionSheet, 'Converted Later credits applied (how each offset was assigned)');
    addDataTable(
      conversionSheet,
      [
        { key: 'invoiceNumber', label: 'Invoice', width: 12 },
        { key: 'invoiceDate', label: 'Invoice Date', width: 13 },
        { key: 'technician', label: 'Technician', width: 16 },
        { key: 'week', label: 'Week (Mon)', width: 13 },
        { key: 'invoiceCategory', label: 'Invoice Category', width: 30 },
        { key: 'linkedJob', label: 'Linked Original Job', value: (o) => (o.linkedJob ? `JN ${o.linkedJob.jobNumber} (visited ${o.linkedJob.visitDate})` : 'None'), width: 30 },
        { key: 'linkedCategory', label: 'Linked Job Category', value: (o) => (o.linkedJob ? o.linkedJob.category : '—'), width: 30 },
        { key: 'offsetJob', label: 'Offset Knockback', value: (o) => `JN ${o.offsetJob.jobNumber} (visited ${o.offsetJob.visitDate})`, width: 30 },
        { key: 'offsetCategory', label: 'Offset Category', value: (o) => o.offsetJob.category, width: 30 },
        { key: 'stepLabel', label: 'Assigned By', width: 18 },
        { key: 'explanation', label: 'Explanation', width: 90 },
      ],
      conversion.offsets
    );
  }

  // Knockback Reasons tracker — its own two sheets, built from
  // knockbackReasonsFilters/knockbackReasonsData. Only Trade/Reason
  // (kf.tradeId/kf.reasonId) are this box's own filters; its date range AND
  // technician (kf.from/kf.to/kf.technicianId) are always the caller's —
  // see routes/reports.js's /tech.xlsx, which always passes this same
  // report's own applied from/to/technicianId as kbrFrom/kbrTo/
  // kbrTechnicianId, never independent, so this sheet can never show a
  // different reporting period or technician from the rest of the
  // workbook. Both sheets are built from the exact same
  // computeKnockbackReasonsReport() result, so their totals can never
  // drift apart from each other or from what the tracker itself currently
  // shows on screen.
  if (knockbackReasonsData) {
    const kf = knockbackReasonsFilters || {};
    const kbrExtra = [
      `Technician: ${kf.technicianId ? lookups?.technicians?.get(String(kf.technicianId)) || `#${kf.technicianId}` : 'All'}`,
      `Trade: ${kf.tradeId ? lookups?.trades?.get(String(kf.tradeId)) || `#${kf.tradeId}` : 'All'}`,
      `Reason: ${kf.reasonId ? lookups?.knockbackReasons?.get(String(kf.reasonId)) || `#${kf.reasonId}` : 'All'}`,
    ];
    const kbrFilterLines = filterSummaryLines({ from: kf.from, to: kf.to, extra: kbrExtra });

    const kbrSummary = wb.addWorksheet('Knockback Reasons Summary');
    addTitleBlock(kbrSummary, 'Knockback Reasons — Summary', kbrFilterLines);
    addDataTable(
      kbrSummary,
      [
        { key: 'name', label: 'Reason', width: 36 },
        { key: 'count', label: 'Count' },
        { key: 'percent', label: '% of knock-backs', value: (r) => `${r.percent}%` },
      ],
      knockbackReasonsData.byReason
    );
    kbrSummary.addRow([]);
    kbrSummary.addRow(['Total', knockbackReasonsData.total]);

    const kbrRecords = wb.addWorksheet('Knockback Records');
    addTitleBlock(kbrRecords, 'Knockback Reasons — Records', kbrFilterLines);
    addDataTable(
      kbrRecords,
      [
        { key: 'jobNumber', label: 'Job number', width: 18 },
        { key: 'visitDate', label: 'Date', width: 14 },
        { key: 'technicianName', label: 'Technician', width: 22 },
        { key: 'tradeName', label: 'Trade', width: 18 },
        { key: 'reasonName', label: 'Knockback reason', width: 32 },
      ],
      knockbackReasonsData.records
    );
  }

  return wb;
}

// ---------------------------------------------------------------------------
// Reviews report workbook
// ---------------------------------------------------------------------------
export function buildReviewsWorkbook(data, records, filters, lookups) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Just Trades CRM';
  wb.created = new Date();

  const techName = filters.technicianId ? lookups?.technicians?.get(String(filters.technicianId)) || `#${filters.technicianId}` : 'All';
  const ratingLabel = filters.rating ? `${filters.rating} stars` : filters.ratingClass || 'All';
  const linkSentLabel = filters.reviewLinkSent || 'All';
  const extra = [`Technician: ${techName}`, `Rating: ${ratingLabel}`, `Review Link Sent: ${linkSentLabel}`];
  const filterLines = filterSummaryLines({ from: filters.from, to: filters.to, extra });

  const summary = wb.addWorksheet('Summary');
  addTitleBlock(summary, 'Reviews Report — Summary', filterLines);
  addKpiTable(summary, [
    ['Total Reviews', data.kpis.total],
    ['Positive Reviews', data.kpis.positive],
    ['Neutral Reviews', data.kpis.neutral],
    ['Negative Reviews', data.kpis.negative],
    ['Average Star Rating', data.kpis.avgRating],
    ['Review Link Sent — Yes', data.kpis.linkSentYes],
    ['Review Link Sent — No', data.kpis.linkSentNo],
  ]);

  const byTechnician = wb.addWorksheet('By technician');
  addTitleBlock(byTechnician, 'Reviews Report — By Technician', filterLines);
  addDataTable(
    byTechnician,
    [
      { key: 'name', label: 'Technician', width: 24 },
      { key: 'total', label: 'Reviews' },
      { key: 'positive', label: 'Positive Reviews' },
    ],
    data.byTechnician
  );

  // The exact filtered review records behind this export — same population
  // as the on-screen report's own "Total Reviews" figure (see
  // routes/reports.js's /reviews.xlsx), so this sheet can never drift from
  // what the Summary/By technician sheets above are counting.
  const recordsSheet = wb.addWorksheet('Records');
  addTitleBlock(recordsSheet, 'Reviews Report — Records', filterLines);
  addDataTable(
    recordsSheet,
    [
      { key: 'reviewDate', label: 'Review Date', width: 14 },
      { key: 'rating', label: 'Rating' },
      { key: 'classification', label: 'Classification', width: 14 },
      { key: 'technicians', label: 'Technician(s)', width: 30, value: (r) => r.technicians.map((t) => t.name).join(', ') },
      { key: 'reviewLinkSent', label: 'Review Link Sent' },
      { key: 'jobNumber', label: 'Job Number', width: 16 },
      { key: 'notes', label: 'Notes / Review Reference', width: 40 },
      { key: 'createdByName', label: 'Entered By', width: 18 },
    ],
    records
  );

  return wb;
}

// Marketing report workbook (Admin only): leads by marketing category and
// referral source (from the Calls report) and sales / conversion by
// marketing category (from the Jobs & Sales report), for the same filters —
// every figure is the same as in those two reports.
export function buildMarketingWorkbook({ calls, tech, insights }, filters, lookups) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Just Trades CRM';
  wb.created = new Date();
  const extra = [
    `Trade: ${filterLabel(filters.tradeId, lookups.trades)}`,
    `Job type: ${filterLabel(filters.jobTypeId, lookups.jobTypes)}`,
    `Lead Source: ${filterLabel(filters.leadSourceId, lookups.leadSources)}`,
  ];
  const lines = filterSummaryLines({ from: filters.from, to: filters.to, extra });

  const summary = wb.addWorksheet('Summary');
  addTitleBlock(summary, 'Marketing Report — Summary', lines);
  const c = calls.kpis;
  const t = tech.company;
  addKpiTable(summary, [
    ['Leads', c.leadsCount],
    ['Booked leads', c.bookedCount],
    ['Booking rate', `${c.bookingRate}%`],
    ['Sales (invoices)', t.sales],
    ['Total sale value (ex GST)', money(t.totalSaleExGst), CURRENCY_FORMAT],
    ['Conversion %', `${(t.bonusConversionRate ?? 0).toFixed(2)}%`],
  ]);

  const leads = wb.addWorksheet('Leads by Category');
  addTitleBlock(leads, 'Marketing Report — Leads by Marketing Category', lines);
  addDataTable(
    leads,
    [
      { key: 'category', label: 'Marketing Category', width: 26 },
      { key: 'leads', label: 'Total Leads' },
      { key: 'booked', label: 'Booked Leads' },
      { key: 'notBooked', label: 'Leads Not Booked' },
      { key: 'leadToBookingPct', label: 'Lead-to-Booking %', value: (r) => `${r.leadToBookingPct}%` },
    ],
    [...calls.leadsByCategory.rows, calls.leadsByCategory.totals]
  );

  const sales = wb.addWorksheet('Sales by Category');
  addTitleBlock(sales, 'Marketing Report — Sales by Marketing Category', [...lines, 'Sales are dated by invoice date.']);
  addDataTable(
    sales,
    [
      { key: 'category', label: 'Marketing Category', width: 30 },
      { key: 'sales', label: 'Sales (invoices)' },
      { key: 'totalSalesValueExGst', label: 'Total Sales Value (ex GST)', value: (r) => money(r.totalSalesValueExGst), numFmt: CURRENCY_FORMAT, width: 20 },
      {
        key: 'averageInvoiceValue',
        label: 'Average Invoice Value (ex GST)',
        value: (r) => (r.averageInvoiceValue === null ? '—' : money(r.averageInvoiceValue)),
        numFmt: CURRENCY_FORMAT,
        width: 20,
      },
    ],
    [...tech.salesByMarketingCategory.rows, tech.salesByMarketingCategory.totals]
  );

  const conversion = tech.marketingConversionByCategory;
  if (conversion) {
    const sheet = wb.addWorksheet('Conversion by Category');
    addTitleBlock(sheet, 'Marketing Report — Marketing Conversion by Category', [
      ...lines,
      'Grouped by visit date. Conversion % = Sold Jobs ÷ Qualified Jobs.',
      conversion.note,
    ]);
    addDataTable(
      sheet,
      [
        { key: 'category', label: 'Marketing Category', width: 30 },
        { key: 'totalJobs', label: 'Total Jobs' },
        { key: 'qualifiedJobs', label: 'Qualified Jobs' },
        { key: 'soldJobs', label: 'Sold Jobs' },
        { key: 'adjustedKnockbacks', label: 'Adjusted Knockbacks', width: 20 },
        { key: 'conversionRate', label: 'Conversion %', value: (r) => `${r.conversionRate}%` },
      ],
      [...conversion.rows, conversion.totals]
    );
  }

  if (insights) addMarketingInsightSheets(wb, insights, lines);
  return wb;
}

const moneyOrDash = (v) => (v === null || v === undefined ? '—' : money(v));

function addMarketingInsightSheets(wb, insights, lines) {
  const spendNote = insights.spend.applies
    ? 'Spend is each month’s entered amount (ex GST), shared evenly over its days for a part month.'
    : 'Spend isn’t recorded per trade or job type, so cost figures are left out while a Trade or Job type filter is on.';
  const value = wb.addWorksheet('Value by Source');
  addTitleBlock(value, 'Marketing Report — Value by Source', [
    ...lines,
    'Leads by call date; sales by invoice date (counted in the same period, not followed lead by lead).',
    spendNote,
  ]);
  addDataTable(
    value,
    [
      { key: 'category', label: 'Marketing Category', width: 30 },
      { key: 'spend', label: 'Spend (ex GST)', value: (r) => moneyOrDash(r.spend), numFmt: CURRENCY_FORMAT, width: 16 },
      { key: 'leads', label: 'Leads' },
      { key: 'booked', label: 'Booked' },
      { key: 'bookingRate', label: 'Booking rate', value: (r) => `${r.bookingRate}%` },
      { key: 'sales', label: 'Sales (invoices)' },
      { key: 'saleValue', label: 'Sale value (ex GST)', value: (r) => money(r.saleValue), numFmt: CURRENCY_FORMAT, width: 18 },
      { key: 'averageSale', label: 'Average sale', value: (r) => moneyOrDash(r.averageSale), numFmt: CURRENCY_FORMAT, width: 16 },
      { key: 'valuePerLead', label: 'Value per lead', value: (r) => moneyOrDash(r.valuePerLead), numFmt: CURRENCY_FORMAT, width: 16 },
      { key: 'costPerLead', label: 'Cost per lead', value: (r) => moneyOrDash(r.costPerLead), numFmt: CURRENCY_FORMAT, width: 16 },
      { key: 'costPerSale', label: 'Cost per sale', value: (r) => moneyOrDash(r.costPerSale), numFmt: CURRENCY_FORMAT, width: 16 },
      {
        key: 'returnPerDollar',
        label: 'Sales per $1 spent',
        value: (r) => (r.returnPerDollar === null ? '—' : Math.round(r.returnPerDollar * 100) / 100),
        numFmt: CURRENCY_FORMAT,
        width: 18,
      },
    ],
    [
      ...(insights.bySource.grouped || insights.bySource.rows).flatMap((r) =>
        r.parts ? [r, ...r.parts.map((part) => ({ ...part, category: `   – ${part.category}` }))] : [r]
      ),
      insights.bySource.totals,
    ]
  );

  const monthly = wb.addWorksheet('Month by Month');
  addTitleBlock(monthly, 'Marketing Report — Month by Month', [...lines, 'Leads by call date; sale value by invoice date.']);
  const series = insights.monthly.series;
  addDataTable(
    monthly,
    [
      { key: 'month', label: 'Month', width: 12 },
      { key: 'totalLeads', label: 'Leads' },
      { key: 'totalValue', label: 'Sale value (ex GST)', value: (r) => money(r.totalValue), numFmt: CURRENCY_FORMAT, width: 18 },
      ...(insights.spend.applies ? [{ key: 'spend', label: 'Spend (ex GST)', value: (r) => money(r.spend || 0), numFmt: CURRENCY_FORMAT, width: 16 }] : []),
      ...series.map((name) => ({ key: `l:${name}`, label: `${name} — leads`, value: (r) => r.leads[name] || 0, width: 14 })),
      ...series.map((name) => ({ key: `v:${name}`, label: `${name} — value`, value: (r) => money(r.value[name] || 0), numFmt: CURRENCY_FORMAT, width: 16 })),
    ],
    insights.monthly.rows
  );

  const jobTypes = wb.addWorksheet('By Trade and Job Type');
  addTitleBlock(jobTypes, 'Marketing Report — Source by Trade and Job Type', [
    ...lines,
    'Leads use the trade and job type on the Lead call; sales use the trade and job type on the sale.',
  ]);
  addDataTable(
    jobTypes,
    [
      { key: 'category', label: 'Marketing Category', width: 30 },
      { key: 'trade', label: 'Trade', width: 16 },
      { key: 'jobType', label: 'Job type', width: 24 },
      { key: 'leads', label: 'Leads' },
      { key: 'booked', label: 'Booked' },
      { key: 'sales', label: 'Sales (invoices)' },
      { key: 'saleValue', label: 'Sale value (ex GST)', value: (r) => money(r.saleValue), numFmt: CURRENCY_FORMAT, width: 18 },
      { key: 'averageSale', label: 'Average sale', value: (r) => moneyOrDash(r.averageSale), numFmt: CURRENCY_FORMAT, width: 16 },
      { key: 'valuePerLead', label: 'Value per lead', value: (r) => moneyOrDash(r.valuePerLead), numFmt: CURRENCY_FORMAT, width: 16 },
    ],
    insights.byJobType
  );
}
