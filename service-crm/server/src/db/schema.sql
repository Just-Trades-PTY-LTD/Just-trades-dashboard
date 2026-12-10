-- Just Trades Service CRM — schema
-- A technician visit is counted once (jobs), a sale is counted once (sales),
-- no matter how many calls/quotes/invoices touch that job number.
-- See HANDOVER.md §5 for the entity design this implements.

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin', 'staff')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Technician accounts: an existing login account (users) that an admin has
-- deliberately changed to Technician access, linked to exactly one technician
-- record. Additive only — the users table itself is never changed by this:
-- the account keeps its id, email, password, role column and every Created
-- By / Edited By reference. An account with an ACTIVE row here (unlinked_at
-- IS NULL) is treated as a Technician account on every request (see
-- middleware/auth.js); removing the link (setting unlinked_at) restores Staff
-- access. Rows are never deleted, so they double as the who/when record.
-- At most one active link per account and per technician (the two partial
-- unique indexes below). technician_id deliberately has no foreign key: a
-- data restore reloads the technicians table, and a link must never make a
-- restore fail — a link to a missing or inactive technician simply blocks the
-- account instead. Not part of the data backup, like the accounts it belongs
-- to, so a restore never changes anyone's access.
CREATE TABLE IF NOT EXISTS technician_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  technician_id INTEGER NOT NULL,
  linked_by_user_id INTEGER REFERENCES users(id),
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  unlinked_by_user_id INTEGER REFERENCES users(id),
  unlinked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_technician_accounts_active_user ON technician_accounts (user_id) WHERE unlinked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_technician_accounts_active_technician ON technician_accounts (technician_id) WHERE unlinked_at IS NULL;

CREATE TABLE IF NOT EXISTS technicians (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS job_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (trade_id, name)
);

-- Every other editable "pick one" list in Settings lives here, keyed by category.
-- Categories: lead_source, not_booked_reason, new_job_cancellation_reason,
-- pending_job_cancellation_reason, knockback_reason, callback_reason,
-- pending_cancellation_reason.
CREATE TABLE IF NOT EXISTS list_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS suburbs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  postcode TEXT NOT NULL DEFAULT '',
  UNIQUE (name, postcode)
);

-- A phone interaction. Optional link to a Job by Job Number.
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archived INTEGER NOT NULL DEFAULT 0,
  call_at TEXT NOT NULL,
  direction TEXT NOT NULL,
  handled_by_user_id INTEGER REFERENCES users(id),
  call_type TEXT NOT NULL,
  trade_id INTEGER REFERENCES trades(id),
  job_type_id INTEGER REFERENCES job_types(id),
  lead_source_id INTEGER REFERENCES list_items(id),
  booked TEXT NOT NULL DEFAULT '',
  not_booked_reason_id INTEGER REFERENCES list_items(id),
  cancellation_type TEXT NOT NULL DEFAULT '',
  cancellation_reason_id INTEGER REFERENCES list_items(id),
  call_back_reason_id INTEGER REFERENCES list_items(id),
  job_number TEXT NOT NULL DEFAULT '',
  job_id INTEGER REFERENCES jobs(id),
  -- Set when call_type = 'Cancellation' and cancellation_type = 'Pending
  -- Cancellation': the pending_cancellations row this call created/maintains
  -- against the existing Technician & Sales record it links to by job
  -- number. Never creates a new job or sale of its own. ON DELETE SET NULL
  -- so removing that row (the call was edited away from Pending Cancellation,
  -- or deleted) never trips over this call's own reference to it.
  pending_cancellation_id INTEGER REFERENCES pending_cancellations(id) ON DELETE SET NULL,
  suburb TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  follow_up INTEGER NOT NULL DEFAULT 0,
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per technician visit. Created by "New Job — No Sale" or
-- "New Job — Sale Made". This is what "jobs attended" counts.
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archived INTEGER NOT NULL DEFAULT 0,
  job_number TEXT NOT NULL,
  visit_date TEXT NOT NULL,
  technician_id INTEGER REFERENCES technicians(id),
  trade_id INTEGER REFERENCES trades(id),
  job_type_id INTEGER REFERENCES job_types(id),
  lead TEXT NOT NULL DEFAULT '',
  inspection_sheet TEXT NOT NULL DEFAULT '',
  option_sheet TEXT NOT NULL DEFAULT '',
  had_sale_at_visit INTEGER NOT NULL DEFAULT 0,
  knockback INTEGER NOT NULL DEFAULT 0,
  knockback_reason_id INTEGER REFERENCES list_items(id),
  converted_later INTEGER NOT NULL DEFAULT 0,
  converted_by_sale_id INTEGER REFERENCES sales(id),
  work_completion TEXT NOT NULL DEFAULT '',
  install_technician_id INTEGER REFERENCES technicians(id),
  install_date TEXT NOT NULL DEFAULT '',
  comments TEXT NOT NULL DEFAULT '',
  -- The customer's suburb — auto-populated from the earliest matching Calls
  -- & Contacts record (by Job Number) when one exists, but always editable
  -- afterwards. Blank when no matching call was found (picked manually
  -- instead) or none of it carried a suburb.
  suburb TEXT NOT NULL DEFAULT '',
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A sale: either made at the same visit as the job, or a delayed quote
-- approval / extra invoice logged later against an existing job. A Job can
-- have zero, one or several Sales. Always ex GST, always by invoice date.
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archived INTEGER NOT NULL DEFAULT 0,
  job_id INTEGER REFERENCES jobs(id),
  job_number TEXT NOT NULL,
  -- Only meaningful for source='quote_approved_later': the separate, brand
  -- new AroFlo Job Number created for the approved work, distinct from
  -- job_number (the *original* visit's JN, used for matching/linking/
  -- attribution above). Reference/search only — never linked to a job row,
  -- never counted as a Total/Qualified Job. Blank ('') for every other
  -- source and for any legacy quote_approved_later row saved before this
  -- field existed.
  new_job_number TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL CHECK (source IN ('sale_made_at_visit', 'quote_approved_later')),
  date_logged TEXT NOT NULL,
  credited_technician_id INTEGER REFERENCES technicians(id),
  trade_id INTEGER REFERENCES trades(id),
  job_type_id INTEGER REFERENCES job_types(id),
  invoice_number TEXT NOT NULL,
  invoice_date TEXT NOT NULL,
  sale_value_ex_gst REAL NOT NULL DEFAULT 0,
  comments TEXT NOT NULL DEFAULT '',
  -- Existing Job — Upsell: a different technician adding extra work onto a
  -- job's existing invoice (source stays 'quote_approved_later' — this is
  -- genuinely a later addition against an existing job, same family — this
  -- flag is the only thing that distinguishes it). Never its own Total/
  -- Qualified Job, never Converted Later, never touches Adjusted Knockbacks —
  -- see services/reports.js's quoteApprovedLaterSales(), which excludes it.
  is_upsell INTEGER NOT NULL DEFAULT 0,
  -- The original job's suburb, copied in at creation for an Upsell entry
  -- (every other source leaves this blank) so it can be displayed and
  -- corrected independently without ever touching the original job's own
  -- suburb.
  suburb TEXT NOT NULL DEFAULT '',
  -- Existing Job — Upsell whose original job predates the CRM (job_id NULL)
  -- only: the original job's/customer's Lead Source ("Original job's Lead
  -- Source"), used for Marketing Category only when the Job Number has no
  -- booked Lead call. NULL for every other sale.
  original_lead_source_id INTEGER REFERENCES list_items(id),
  -- Follow-on approved quote only: the approved sale immediately before this
  -- one in the chain (new work quoted during that sale's job and approved
  -- separately). NULL for every other sale. A follow-on has no job link
  -- (job_id NULL), reports under Repeat customer, and is never a Converted
  -- Later credit. See docs/follow-on-approved-quote-design.md.
  follows_sale_id INTEGER REFERENCES sales(id),
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A follow-up visit on a job that already exists, credited to the original
-- technician. Never a Job, never a Sale, never a Lead.
CREATE TABLE IF NOT EXISTS call_backs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archived INTEGER NOT NULL DEFAULT 0,
  job_id INTEGER REFERENCES jobs(id),
  -- The ORIGINAL job's Job Number — used to locate/link the original job and
  -- drive the auto-populated Trade/Job Type/Credited Technician below.
  -- Mandatory, but (unlike Quote Approved Later's own Original Job Number)
  -- never required to actually match an existing job: a Call Back can be
  -- logged before the original job is in the system, and is simply left
  -- unlinked (job_id NULL) until it is.
  job_number TEXT NOT NULL,
  -- The separate, brand new AroFlo Job Number created once the callback
  -- attendance is actually booked — distinct from job_number above. Optional
  -- even at creation (may not be known yet), reference/search only: never
  -- linked to a job row, never counted as a Total/Qualified Job. Blank for
  -- every record saved before this field existed. Mirrors sales.new_job_number
  -- (see that column's own comment) applied to the same two-JN design here.
  new_job_number TEXT NOT NULL DEFAULT '',
  visit_date TEXT NOT NULL,
  attending_technician_id INTEGER REFERENCES technicians(id),
  credited_technician_id INTEGER REFERENCES technicians(id),
  trade_id INTEGER REFERENCES trades(id),
  job_type_id INTEGER REFERENCES job_types(id),
  reason_id INTEGER REFERENCES list_items(id),
  comments TEXT NOT NULL DEFAULT '',
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A marker against a Sale: it's being refunded/closed out while AroFlo
-- processes the close-out. Does not itself change the Sale's figures
-- (Just Trades decision: flag-only, matching the prototype — see HANDOVER §7.1).
CREATE TABLE IF NOT EXISTS pending_cancellations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archived INTEGER NOT NULL DEFAULT 0,
  sale_id INTEGER REFERENCES sales(id),
  job_number TEXT NOT NULL,
  date_logged TEXT NOT NULL,
  credited_technician_id INTEGER REFERENCES technicians(id),
  trade_id INTEGER REFERENCES trades(id),
  reason_id INTEGER REFERENCES list_items(id),
  comments TEXT NOT NULL DEFAULT '',
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Stage 4 (db/index.js pending_cancellations_stage4_fields — keep in
  -- sync): the selected AroFlo invoice and the lost value, captured when a
  -- confirmed cancellation is recorded. All optional; blank/NULL = not
  -- recorded (never 0). Not yet used by any form, calculation or report.
  aroflo_invoice_id TEXT NOT NULL DEFAULT '',
  invoice_number TEXT NOT NULL DEFAULT '',
  invoice_date TEXT NOT NULL DEFAULT '',
  original_sale_value_ex_gst REAL,
  aroflo_invoice_value_ex_gst REAL,
  aroflo_invoice_status TEXT NOT NULL DEFAULT '',
  aroflo_captured_at TEXT NOT NULL DEFAULT '',
  lost_value_ex_gst REAL,
  lost_value_basis TEXT NOT NULL DEFAULT '' CHECK (lost_value_basis IN ('', 'whole_sale', 'part_of_work')),
  -- A later whole-invoice cancellation that supersedes this one for
  -- reporting; this record itself is kept.
  superseded_by_id INTEGER REFERENCES pending_cancellations(id) ON DELETE SET NULL CHECK (superseded_by_id IS NULL OR superseded_by_id <> id)
);

-- Field-level change history, replacing the prototype's per-record _history
-- array. Now attributable to a real logged-in user (HANDOVER §7.2/§7.3).
-- One row per edit; changes_json holds {field: {from, to}} for every field
-- that changed in that save.
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('call', 'job', 'sale', 'call_back', 'pending_cancellation')),
  entity_id INTEGER NOT NULL,
  changes_json TEXT NOT NULL,
  changed_by_user_id INTEGER REFERENCES users(id),
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Per-user layout preferences for the Reports page (each section's size and
-- collapsed state). Pure UI preference: never read by any report calculation
-- and never touches any CRM record. One row per (user, report); saving
-- upserts in place, so adding this table can't alter existing data.
CREATE TABLE IF NOT EXISTS user_report_layouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_key TEXT NOT NULL,
  layout_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, report_key)
);

-- Marks a one-time data migration (as opposed to the always-safe-to-rerun
-- additive schema migrations in db/index.js's MIGRATIONS array) as already
-- applied, so it's never re-evaluated against live data on a later boot —
-- see db/index.js's runOneTimeMigrations() for why that distinction matters
-- (a repeatable backfill could otherwise keep overwriting a value someone
-- deliberately cleared afterwards).
CREATE TABLE IF NOT EXISTS one_time_migrations (
  id TEXT PRIMARY KEY,
  ran_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A single generic key/value store for small, admin-editable company-wide
-- settings that don't warrant their own dedicated table (unlike trades,
-- technicians, lists, suburbs above) — e.g. the Quote Follow-up trial's own
-- default due-date offset. Absent key = "not yet configured"; callers fall
-- back to a sensible default rather than treating that as an error. Never
-- read by any report calculation.
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Quote Follow-up trial — an operational reminder to call a customer back
-- about a quote after a knock-back, nothing more. Deliberately NOT another
-- Job or Sale: never read by services/reports.js (grep confirms nothing
-- there references this table), so it can never affect Total/Qualified
-- Jobs, Sales, Knock-backs, Conversion, or any technician figure. job_id is
-- a hard link to the original knock-back job purely for display/lookup —
-- mirrors sales.job_id/call_backs.job_id, including being left NULL rather
-- than ever deleting a follow-up if that job row itself is ever removed
-- (the FK with no ON DELETE CASCADE blocks that delete outright, same as
-- it already does for a job with a linked sale/call back — see
-- routes/settings.js's technicianIdsWithLinkedRecords() for the equivalent
-- pattern on technicians).
CREATE TABLE IF NOT EXISTS follow_ups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER REFERENCES jobs(id),
  job_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  -- Blank while active; one of 'quote_approved' | 'quote_rejected' |
  -- 'unable_to_contact' | 'no_longer_required' | 'other' once closed.
  closed_outcome TEXT NOT NULL DEFAULT '',
  -- Set only when closed_outcome = 'quote_approved' AND it was closed
  -- automatically by a matching Quote Approved Later save (never set for a
  -- manual "Quote Approved" close) — see routes/techSales.js's
  -- quote-approved-later route. Purely informational; nothing else in this
  -- schema reads it back.
  closed_by_sale_id INTEGER REFERENCES sales(id),
  due_date TEXT NOT NULL,
  -- Everything below is copied from the original job at creation time, so
  -- this task displays correctly even if the original job is later edited —
  -- exactly the same "copy once, stays editable here, never re-derived"
  -- convention already used for e.g. sales.suburb on an Upsell.
  technician_id INTEGER REFERENCES technicians(id),
  trade_id INTEGER REFERENCES trades(id),
  job_type_id INTEGER REFERENCES job_types(id),
  suburb TEXT NOT NULL DEFAULT '',
  original_attendance_date TEXT NOT NULL,
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Append-only notes/reschedule/lifecycle history for one follow_ups row —
-- same "one row per event, who + when + what, never edited or deleted"
-- philosophy as audit_log, just shaped for this domain (a free-text note
-- and/or a due-date change) instead of audit_log's generic field-diff JSON.
CREATE TABLE IF NOT EXISTS follow_up_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  follow_up_id INTEGER NOT NULL REFERENCES follow_ups(id),
  kind TEXT NOT NULL CHECK (kind IN ('created', 'note', 'reschedule', 'closed', 'reopened')),
  note TEXT NOT NULL DEFAULT '',
  previous_due_date TEXT NOT NULL DEFAULT '',
  new_due_date TEXT NOT NULL DEFAULT '',
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_follow_ups_job_id ON follow_ups (job_id);
CREATE INDEX IF NOT EXISTS idx_follow_ups_status_due_date ON follow_ups (status, due_date);
CREATE INDEX IF NOT EXISTS idx_follow_up_events_follow_up_id ON follow_up_events (follow_up_id);

-- A published Google review. Entirely separate from Jobs/Sales/Knockbacks —
-- nothing in services/reports.js's computeTechReport()/computeMetrics() ever
-- reads this table, so a review can never affect Total Jobs, Sales,
-- Knockbacks, Converted Later, Adjusted Knockbacks or any conversion %; the
-- Technician & Sales report only ever adds a separate, additive Positive
-- Reviews figure alongside those, never folded into them.
-- `source` is deliberately unconstrained (no CHECK) even though every review
-- today is 'google' — so a future review source can be added later with a
-- plain INSERT, never a migration that touches or reinterprets this column
-- on any existing row.
-- Rating classification (Positive/Neutral/Negative) is never stored — always
-- calculated from `rating` where needed (see services/reports.js), so it can
-- never drift from the star rating it's derived from.
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_date TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  source TEXT NOT NULL DEFAULT 'google',
  review_link_sent TEXT NOT NULL DEFAULT '',
  job_number TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by_user_id INTEGER REFERENCES users(id),
  -- Who last edited this review and when — kept as plain columns (updated on
  -- every PATCH) rather than routed through the shared audit_log table,
  -- since audit_log.entity_type's CHECK constraint can't gain a new value
  -- without rebuilding that entire table. This needs no such migration and
  -- keeps Reviews a genuinely separate area, exactly as requested.
  last_edited_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One review can credit several technicians without duplicating the review
-- itself: the company total is always COUNT(*) on `reviews` (one row per
-- review, regardless of how many technicians it names); each technician's own
-- total is COUNT(*) on this join table for their technician_id. The primary
-- key prevents the same technician being credited twice on one review, which
-- would otherwise double-count them.
CREATE TABLE IF NOT EXISTS review_technicians (
  review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  technician_id INTEGER NOT NULL REFERENCES technicians(id),
  PRIMARY KEY (review_id, technician_id)
);

CREATE INDEX IF NOT EXISTS idx_reviews_review_date ON reviews (review_date);
CREATE INDEX IF NOT EXISTS idx_reviews_job_number ON reviews (job_number);
CREATE INDEX IF NOT EXISTS idx_review_technicians_technician_id ON review_technicians (technician_id);

CREATE INDEX IF NOT EXISTS idx_calls_job_number ON calls (job_number);
CREATE INDEX IF NOT EXISTS idx_jobs_job_number ON jobs (job_number);
CREATE INDEX IF NOT EXISTS idx_sales_job_number ON sales (job_number);
CREATE INDEX IF NOT EXISTS idx_sales_invoice_number ON sales (invoice_number);
CREATE INDEX IF NOT EXISTS idx_call_backs_job_number ON call_backs (job_number);
CREATE INDEX IF NOT EXISTS idx_pending_cancellations_job_number ON pending_cancellations (job_number);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log (entity_type, entity_id);

-- Settings & accounts Activity history (Lists, Trades, Job types, staff
-- accounts, CRM settings). Separate from audit_log, whose record types are
-- fixed. entity_id is a plain number (not a link) so deleting the item or
-- account it describes is never blocked; entity_label and changed_by_name
-- keep the names at the time. changed_by_user_id IS a link: an account with
-- entries here counts as linked and can only be soft-removed.
CREATE TABLE IF NOT EXISTS settings_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('list_item', 'trade', 'job_type', 'user', 'technician', 'setting')),
  entity_id INTEGER,
  entity_label TEXT NOT NULL,
  action TEXT NOT NULL,
  changes_json TEXT NOT NULL DEFAULT '{}',
  changed_by_user_id INTEGER REFERENCES users(id),
  changed_by_name TEXT NOT NULL,
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_settings_activity_changed_at ON settings_activity(changed_at);

-- Needs Attention: items an office user marked "Reviewed — leave as is"
-- (Stage 4). One row per dismissal; reopening fills reopened_* and the row
-- is kept as history. A dismissed item stays dismissed (it never returns by
-- itself, even if its record changes) until someone reopens it. Names are
-- kept as they were at the time. Nothing else in the CRM reads this table,
-- so it can never change a record or a report figure.
CREATE TABLE IF NOT EXISTS needs_attention_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key TEXT NOT NULL,
  rule TEXT NOT NULL,
  item_label TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  dismissed_by_user_id INTEGER REFERENCES users(id),
  dismissed_by_name TEXT NOT NULL,
  dismissed_at TEXT NOT NULL DEFAULT (datetime('now')),
  reopened_by_user_id INTEGER REFERENCES users(id),
  reopened_by_name TEXT,
  reopened_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_needs_attention_open_dismissal ON needs_attention_reviews(item_key) WHERE reopened_at IS NULL;
-- Missing entries check (automatic, Admin only). Each overnight run reads
-- AroFlo (GET only) for one visit day; the Job Numbers it found with labour
-- by an active CRM technician are kept here, one row per Job Number however
-- many visits it had. Whether a Job Number is still missing is worked out
-- live against the CRM, so a flag clears as soon as it's entered.
CREATE TABLE IF NOT EXISTS missing_entry_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  check_date TEXT NOT NULL,
  run_type TEXT NOT NULL DEFAULT 'automatic',
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  message TEXT NOT NULL DEFAULT '',
  job_numbers INTEGER,
  aroflo_requests INTEGER,
  incomplete INTEGER NOT NULL DEFAULT 0,
  -- Weekly / monthly sweeps: which sweep this run belongs to (e.g.
  -- 'weekly:2026-11-30', 'monthly:2026-11') and the dates it covered.
  -- Blank for the nightly one-day check.
  sweep TEXT NOT NULL DEFAULT '',
  period_from TEXT NOT NULL DEFAULT '',
  period_to TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS missing_entry_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_number TEXT NOT NULL UNIQUE,
  first_visit_date TEXT NOT NULL,
  last_visit_date TEXT NOT NULL,
  technicians TEXT NOT NULL DEFAULT '',
  aroflo_status TEXT NOT NULL DEFAULT '',
  task_type TEXT NOT NULL DEFAULT '',
  suburb TEXT NOT NULL DEFAULT '',
  found_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- "Not Required" (Admin only, optional note). Reopening keeps the row and
-- records who reopened it, so the full history stays.
CREATE TABLE IF NOT EXISTS missing_entry_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_number TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  marked_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  marked_by_name TEXT NOT NULL DEFAULT '',
  marked_at TEXT NOT NULL DEFAULT (datetime('now')),
  reopened_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reopened_by_name TEXT,
  reopened_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS missing_entry_reviews_open ON missing_entry_reviews (job_number) WHERE reopened_at IS NULL;

-- Marketing spend (Admin only, Reports → Marketing). One amount per Lead
-- Source per month (month = 'YYYY-MM'), ex GST like every sale figure, so the
-- Marketing report can show cost per lead, cost per sale and return on spend.
-- Additive only: nothing else reads or changes these rows. A Lead Source with
-- spend counts as in use, so it can be hidden but not deleted.
CREATE TABLE IF NOT EXISTS marketing_spend (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,
  lead_source_id INTEGER NOT NULL REFERENCES list_items(id),
  amount_ex_gst REAL NOT NULL DEFAULT 0,
  updated_by_user_id INTEGER REFERENCES users(id),
  updated_by_name TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (month, lead_source_id)
);

-- Every change to marketing_spend (append-only history). Keeps the names at
-- the time, with no links, so it never blocks removing anything.
CREATE TABLE IF NOT EXISTS marketing_spend_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,
  lead_source_id INTEGER,
  lead_source_name TEXT NOT NULL DEFAULT '',
  old_amount REAL,
  new_amount REAL,
  changed_by_user_id INTEGER,
  changed_by_name TEXT NOT NULL DEFAULT '',
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
