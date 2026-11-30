import { Router } from 'express';
import { requireAdmin } from '../middleware/auth.js';
import {
  MissingEntryError,
  autoStartDate,
  flagCount,
  listFlags,
  listNotRequired,
  markNotRequired,
  recentChecks,
  reopenNotRequired,
  reviewHistory,
} from '../services/missingEntriesAuto.js';

// Missing entries (automatic check) — Admin accounts only. Reading the list
// never contacts AroFlo: the overnight check already saved what it found,
// and whether each Job Number is still missing is worked out from the CRM.
export function createMissingEntriesRouter() {
  const router = Router();
  router.use(requireAdmin);

  const handle = (fn) => (req, res) => {
    try {
      res.json(fn(req.body || {}, req));
    } catch (err) {
      if (err instanceof MissingEntryError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  };

  router.get(
    '/',
    handle(() => ({
      flags: listFlags(),
      notRequired: listNotRequired(),
      history: reviewHistory(),
      checks: recentChecks(),
      startDate: autoStartDate(),
    }))
  );
  router.get('/count', handle(() => ({ count: flagCount() })));
  router.post('/not-required', handle((b, req) => markNotRequired(b.jobNumber, b.note, req.user)));
  router.post('/reopen', handle((b, req) => reopenNotRequired(b.jobNumber, req.user)));
  return router;
}
