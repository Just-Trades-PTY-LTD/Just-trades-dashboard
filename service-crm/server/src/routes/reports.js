import { Router } from 'express';
import { all, run } from '../db/index.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import {
  computeCallsReport,
  computeKnockbackReasonsReport,
  computeTechReport,
  computeReviewsReport,
  computeMarketingInsights,
  drilldownCalls,
  drilldownTech,
  drilldownReviews,
} from '../services/reports.js';
import { buildCallsWorkbook, buildTechWorkbook, buildReviewsWorkbook, buildMarketingWorkbook } from '../lib/xlsxReports.js';
import { listCalls } from './calls.js';
import { spendForMonth, saveSpendForMonth, SpendError } from '../services/marketingSpend.js';
import { listTechEntries } from './techSales.js';

function idNameMap(rows) {
  return new Map(rows.map((r) => [String(r.id), r.name]));
}

async function sendWorkbook(res, workbook, filenamePrefix) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filenamePrefix}-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
}

// A user's saved Reports page layout (each section's size/collapsed state)
// is a pure display preference — scoped to req.user.id so one user's choices
// can never affect another's, and stored separately from every CRM record.
const REPORT_KEYS = ['calls', 'tech', 'reviews', 'marketing'];

export function createReportsRouter() {
  const router = Router();
  router.use(requireAuth);

  router.get('/calls', (req, res) => {
    res.json(computeCallsReport(req.query));
  });

  router.get('/tech', (req, res) => {
    res.json(computeTechReport(req.query));
  });

  // Knockback Reasons tracker — its own report box with entirely independent
  // filters from the Technician & Sales report above (from/to/technicianId/
  // tradeId/reasonId all optional; omitted = whole company, no date limit).
  router.get('/tech/knockback-reasons', (req, res) => {
    res.json(computeKnockbackReasonsReport(req.query));
  });

  // Drill-down: resolve one clickable figure/chart section on a report to
  // the exact records it represents. `metric` selects which figure; the rest
  // of the query string carries the report's own current filters (from/to/
  // handledByUserId, or from/to/technicianId/tradeId) plus whichever extra
  // selector that figure needs (category/segment/staffName, or category/
  // series/scopeTrade/scopeTechnician) — see services/reports.js for the
  // full list. Never creates, edits or reclassifies anything; read-only.
  router.get('/calls/drilldown', (req, res) => {
    const { metric } = req.query;
    if (!metric) return res.status(400).json({ error: 'A metric is required.' });
    const result = drilldownCalls(req.query);
    if (!result) return res.status(400).json({ error: `This figure can't be linked to specific records: "${metric}".` });
    const idSet = new Set(result.rows.map((r) => r.id));
    const rows = listCalls({ includeArchived: 'true' }).filter((r) => idSet.has(r.id));
    res.json({ label: result.label, count: rows.length, outcomes: result.outcomes || null, kind: 'calls', rows });
  });

  router.get('/tech/drilldown', (req, res) => {
    const { metric } = req.query;
    if (!metric) return res.status(400).json({ error: 'A metric is required.' });
    const result = drilldownTech(req.query);
    if (!result) return res.status(400).json({ error: `This figure can't be linked to specific records: "${metric}".` });
    const keySet = new Set(result.rows.map((r) => `${r.kind}:${r.id}`));
    const rows = listTechEntries({ includeArchived: 'true' }).filter((e) => keySet.has(`${e.kind}:${e.id}`));
    res.json({ label: result.label, count: rows.length, outcomes: result.outcomes || null, offsets: result.offsets || null, kind: 'tech', rows });
  });

  router.get('/reviews', (req, res) => {
    res.json(computeReviewsReport(req.query));
  });

  // Unlike /calls/drilldown and /tech/drilldown above, drilldownReviews()
  // already returns fully display-ready review rows directly (reviews have
  // no separate "kinds" to re-expand through a listX() lookup the way job
  // entries do), so this route returns its result as-is.
  router.get('/reviews/drilldown', (req, res) => {
    const { metric } = req.query;
    if (!metric) return res.status(400).json({ error: 'A metric is required.' });
    const result = drilldownReviews(req.query);
    if (!result) return res.status(400).json({ error: `This figure can't be linked to specific records: "${metric}".` });
    res.json({ label: result.label, count: result.rows.length, kind: 'reviews', rows: result.rows });
  });

  router.get('/layouts', (req, res) => {
    const rows = all('SELECT report_key, layout_json FROM user_report_layouts WHERE user_id = ?', [req.user.id]);
    const out = {};
    rows.forEach((r) => {
      try {
        out[r.report_key] = JSON.parse(r.layout_json);
      } catch {
        out[r.report_key] = {};
      }
    });
    res.json(out);
  });

  router.put('/layouts/:reportKey', (req, res) => {
    if (!REPORT_KEYS.includes(req.params.reportKey)) return res.status(404).json({ error: 'Unknown report.' });
    const layout = req.body?.layout && typeof req.body.layout === 'object' ? req.body.layout : {};
    run(
      `INSERT INTO user_report_layouts (user_id, report_key, layout_json, updated_at) VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, report_key) DO UPDATE SET layout_json = excluded.layout_json, updated_at = excluded.updated_at`,
      [req.user.id, req.params.reportKey, JSON.stringify(layout)]
    );
    res.json({ ok: true });
  });

  router.get('/calls.xlsx', async (req, res) => {
    const data = computeCallsReport(req.query);
    const lookups = {
      staff: idNameMap(all('SELECT id, name FROM users')),
      trades: idNameMap(all('SELECT id, name FROM trades')),
      jobTypes: idNameMap(all('SELECT id, name FROM job_types')),
      leadSources: idNameMap(all("SELECT id, name FROM list_items WHERE category = 'lead_source'")),
      newJobCancellationReasons: idNameMap(all("SELECT id, name FROM list_items WHERE category = 'new_job_cancellation_reason'")),
      callBackReasons: idNameMap(all("SELECT id, name FROM list_items WHERE category = 'callback_reason'")),
    };
    const wb = buildCallsWorkbook(data, req.query, lookups);
    await sendWorkbook(res, wb, 'calls-report');
  });

  router.get('/tech.xlsx', async (req, res) => {
    const data = computeTechReport(req.query);
    const lookups = {
      technicians: idNameMap(all('SELECT id, name FROM technicians')),
      trades: idNameMap(all('SELECT id, name FROM trades')),
      jobTypes: idNameMap(all('SELECT id, name FROM job_types')),
      knockbackReasons: idNameMap(all("SELECT id, name FROM list_items WHERE category = 'knockback_reason'")),
      leadSources: idNameMap(all("SELECT id, name FROM list_items WHERE category = 'lead_source'")),
      staff: idNameMap(all('SELECT id, name FROM users')),
    };
    // Knockback Reasons tracker — kbr-prefixed query params, exactly
    // matching whatever the tracker box currently has applied, so this
    // export's totals always match what's on screen there. This route
    // itself places no constraint on what the caller sends as kbrFrom/
    // kbrTo/kbrTechnicianId — the client (TechReport.jsx) is what
    // guarantees they're always this same report's own applied from/to/
    // technicianId, never independent, so Knockback Reasons can never show
    // a different reporting period or technician from the rest of this
    // workbook. Only kbrTradeId/kbrReasonId remain that box's own, separate
    // filters. See computeKnockbackReasonsReport() — same population
    // (genuine Actual Knockback jobs only, never a Quote Approved Later/
    // Converted Later record) that already backs that box.
    const knockbackReasonsFilters = {
      from: req.query.kbrFrom,
      to: req.query.kbrTo,
      technicianId: req.query.kbrTechnicianId,
      tradeId: req.query.kbrTradeId,
      reasonId: req.query.kbrReasonId,
    };
    const knockbackReasonsData = computeKnockbackReasonsReport(knockbackReasonsFilters);
    const wb = buildTechWorkbook(data, req.query, lookups, knockbackReasonsData, knockbackReasonsFilters);
    await sendWorkbook(res, wb, 'technician-sales-report');
  });

  // Marketing report (Admin only): the same Calls and Jobs & Sales figures
  // for the same filters, so every number matches those two reports.
  router.get('/marketing.xlsx', requireAdmin, async (req, res) => {
    const calls = computeCallsReport(req.query);
    const tech = computeTechReport(req.query);
    const lookups = {
      trades: idNameMap(all('SELECT id, name FROM trades')),
      jobTypes: idNameMap(all('SELECT id, name FROM job_types')),
      leadSources: idNameMap(all("SELECT id, name FROM list_items WHERE category = 'lead_source'")),
    };
    const insights = computeMarketingInsights(req.query);
    const wb = buildMarketingWorkbook({ calls, tech, insights }, req.query, lookups);
    await sendWorkbook(res, wb, 'marketing-report');
  });

  // Marketing insights: value, cost and return by source, month by month,
  // and by trade / job type (Admin only, read-only).
  router.get('/marketing', requireAdmin, (req, res) => {
    res.json(computeMarketingInsights(req.query));
  });

  // Marketing spend per Lead Source per month (Admin only). Writes only the
  // marketing_spend tables — never a call, job or sale.
  router.get('/marketing/spend/:month', requireAdmin, (req, res) => {
    try {
      res.json(spendForMonth(req.params.month));
    } catch (err) {
      if (err instanceof SpendError) return res.status(400).json({ error: err.message });
      throw err;
    }
  });
  router.put('/marketing/spend/:month', requireAdmin, (req, res) => {
    try {
      const changed = saveSpendForMonth(req.params.month, req.body?.amounts, req.user);
      res.json({ changed, ...spendForMonth(req.params.month) });
    } catch (err) {
      if (err instanceof SpendError) return res.status(400).json({ error: err.message });
      throw err;
    }
  });

  router.get('/reviews.xlsx', async (req, res) => {
    const data = computeReviewsReport(req.query);
    // The exact filtered review records (not scoped to any one figure) —
    // same population the "Total Reviews" KPI itself counts, via the same
    // drilldownReviews() every other click-through on this report uses, so
    // the export's own Records sheet can never drift from what's on screen.
    const records = drilldownReviews({ ...req.query, metric: 'total' }).rows;
    const lookups = { technicians: idNameMap(all('SELECT id, name FROM technicians')) };
    const wb = buildReviewsWorkbook(data, records, req.query, lookups);
    await sendWorkbook(res, wb, 'reviews-report');
  });

  return router;
}
