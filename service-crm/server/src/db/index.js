import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const schemaPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'schema.sql');
const schemaSql = fs.readFileSync(schemaPath, 'utf8');

let db;

// schema.sql only ever CREATEs tables that don't exist yet, so it can't add
// a column to a table that's already live on a deployed database. Each
// migration here is an idempotent, additive check that runs after schema.sql
// on every boot — safe to run against a brand-new DB (schema.sql already has
// the column, so these no-op) or an existing one (adds just what's missing).
// Never rewrite or remove an existing migration once it has shipped; add a
// new one instead, so a redeploy never loses data.
// Stage 4 Pending Cancellation columns — kept identical to schema.sql.
export const PENDING_CANCELLATION_STAGE4_COLUMNS = [
  ['aroflo_invoice_id', "TEXT NOT NULL DEFAULT ''"],
  ['invoice_number', "TEXT NOT NULL DEFAULT ''"],
  ['invoice_date', "TEXT NOT NULL DEFAULT ''"],
  ['original_sale_value_ex_gst', 'REAL'],
  ['aroflo_invoice_value_ex_gst', 'REAL'],
  ['aroflo_invoice_status', "TEXT NOT NULL DEFAULT ''"],
  ['aroflo_captured_at', "TEXT NOT NULL DEFAULT ''"],
  ['lost_value_ex_gst', 'REAL'],
  ['lost_value_basis', "TEXT NOT NULL DEFAULT '' CHECK (lost_value_basis IN ('', 'whole_sale', 'part_of_work'))"],
  ['superseded_by_id', 'INTEGER REFERENCES pending_cancellations(id) ON DELETE SET NULL CHECK (superseded_by_id IS NULL OR superseded_by_id <> id)'],
];

export function addPendingCancellationStage4Columns(database) {
  const have = new Set(database.prepare('PRAGMA table_info(pending_cancellations)').all().map((c) => c.name));
  for (const [name, definition] of PENDING_CANCELLATION_STAGE4_COLUMNS) {
    if (!have.has(name)) database.exec(`ALTER TABLE pending_cancellations ADD COLUMN ${name} ${definition}`);
  }
}

const MIGRATIONS = [
  {
    id: 'calls_pending_cancellation_id',
    run(database) {
      const hasColumn = database
        .prepare('PRAGMA table_info(calls)')
        .all()
        .some((c) => c.name === 'pending_cancellation_id');
      if (!hasColumn) {
        database.exec(
          'ALTER TABLE calls ADD COLUMN pending_cancellation_id INTEGER REFERENCES pending_cancellations(id) ON DELETE SET NULL'
        );
      }
    },
  },
  {
    // "New job cancellation" kept its meaning, just its exact label changed
    // — rename existing rows so they still match the current dropdown.
    // "Pending job cancellation" is NOT renamed here: it described a
    // different scenario (pre-visit) than the new "Pending Cancellation"
    // (post-sale), so remapping it would misclassify real historical data.
    id: 'rename_new_job_cancellation_label',
    run(database) {
      database
        .prepare("UPDATE calls SET cancellation_type = 'New Job Cancellation' WHERE cancellation_type = 'New job cancellation'")
        .run();
    },
  },
  {
    // Purely additive: a brand-new nullable-in-spirit column (TEXT NOT NULL
    // DEFAULT ''), so SQLite backfills '' onto every existing row the moment
    // this runs — no existing sale's job_number, job_id, source or any other
    // column is read or written by this migration. An existing Quote
    // Approved Later sale simply ends up with new_job_number = '' ("no New
    // Job Number recorded"), exactly as intended for a legacy record.
    id: 'sales_new_job_number',
    run(database) {
      const hasColumn = database.prepare('PRAGMA table_info(sales)').all().some((c) => c.name === 'new_job_number');
      if (!hasColumn) {
        database.exec("ALTER TABLE sales ADD COLUMN new_job_number TEXT NOT NULL DEFAULT ''");
      }
    },
  },
  {
    // Purely additive: a brand-new nullable-in-spirit column (TEXT NOT NULL
    // DEFAULT ''). No existing job's technician, job_number, visit_date or
    // any other column is read or written here — every existing job simply
    // ends up with suburb = '' ("none recorded"), same as any legacy record.
    id: 'jobs_suburb',
    run(database) {
      const hasColumn = database.prepare('PRAGMA table_info(jobs)').all().some((c) => c.name === 'suburb');
      if (!hasColumn) {
        database.exec("ALTER TABLE jobs ADD COLUMN suburb TEXT NOT NULL DEFAULT ''");
      }
    },
  },
  {
    // Purely additive: a brand-new boolean-in-spirit column (INTEGER NOT NULL
    // DEFAULT 0). Every existing sale row — whatever its source — simply ends
    // up with is_upsell = 0 ("not an upsell"), which is already exactly what
    // every one of them is; no existing sale's source, value, technician or
    // any other column is read or written by this migration.
    id: 'sales_is_upsell',
    run(database) {
      const hasColumn = database.prepare('PRAGMA table_info(sales)').all().some((c) => c.name === 'is_upsell');
      if (!hasColumn) {
        database.exec('ALTER TABLE sales ADD COLUMN is_upsell INTEGER NOT NULL DEFAULT 0');
      }
    },
  },
  {
    // Purely additive: a brand-new nullable-in-spirit column (TEXT NOT NULL
    // DEFAULT ''), mirroring jobs_suburb above. Every existing sale simply
    // ends up with suburb = '' ("none recorded") — no existing sale's other
    // columns are touched, and this field is only ever populated going
    // forward by a brand-new Existing Job — Upsell entry.
    id: 'sales_suburb',
    run(database) {
      const hasColumn = database.prepare('PRAGMA table_info(sales)').all().some((c) => c.name === 'suburb');
      if (!hasColumn) {
        database.exec("ALTER TABLE sales ADD COLUMN suburb TEXT NOT NULL DEFAULT ''");
      }
    },
  },
  {
    // Purely additive: a brand-new nullable-in-spirit column (TEXT NOT NULL
    // DEFAULT ''), mirroring sales_new_job_number above. Every existing call
    // back simply ends up with new_job_number = '' ("not booked yet" / "none
    // recorded") — no existing call back's job_number, job_id, technician or
    // any other column is read or written by this migration.
    id: 'call_backs_new_job_number',
    run(database) {
      const hasColumn = database.prepare('PRAGMA table_info(call_backs)').all().some((c) => c.name === 'new_job_number');
      if (!hasColumn) {
        database.exec("ALTER TABLE call_backs ADD COLUMN new_job_number TEXT NOT NULL DEFAULT ''");
      }
    },
  },
  {
    // Purely additive: one new nullable column. Only ever set on an Existing
    // Job — Upsell whose original job predates the CRM (job_id NULL): the
    // original job's/customer's Lead Source, used by reports only when that
    // Job Number has no booked Lead call. Every existing sale and Upsell
    // simply ends up with NULL ("not recorded") — no other column is read or
    // written, so every report figure is unchanged until staff save a value.
    id: 'sales_original_lead_source_id',
    run(database) {
      const hasColumn = database.prepare('PRAGMA table_info(sales)').all().some((c) => c.name === 'original_lead_source_id');
      if (!hasColumn) {
        database.exec('ALTER TABLE sales ADD COLUMN original_lead_source_id INTEGER REFERENCES list_items(id)');
      }
    },
  },
  {
    // Stage 4 — purely additive Pending Cancellation fields (no form, report
    // or calculation uses them yet). Every column is optional and starts
    // blank ('') or NULL — never 0 — so existing Pending Cancellations read
    // as "not recorded". Money follows the CRM's existing ex-GST format
    // (REAL, like sales.sale_value_ex_gst) but nullable. No existing row's
    // other columns are read or written; each column is added only if
    // missing, so this is safe to run on every boot.
    // superseded_by_id: only ever another Pending Cancellation (foreign key,
    // never itself); cleared — never blocking — if that later record is
    // deleted. Superseding only sets this link; the earlier record is kept.
    id: 'pending_cancellations_stage4_fields',
    run: addPendingCancellationStage4Columns,
  },
  {
    // Lists, Trades, Job types and accounts: hide instead of remove, a
    // per-reason "Requires comments" setting, and soft-removed accounts.
    // Purely additive — every column starts empty (NULL = visible / not
    // removed) or 0 (no reason requires comments), so no existing row's
    // meaning changes. Each column is added only if missing.
    id: 'settings_hide_remove_comments',
    run(database) {
      const add = (table, column, definition) => {
        const have = database.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
        if (!have) database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      };
      add('list_items', 'hidden_at', 'TEXT');
      add('list_items', 'requires_comment', 'INTEGER NOT NULL DEFAULT 0');
      add('trades', 'hidden_at', 'TEXT');
      add('job_types', 'hidden_at', 'TEXT');
      add('users', 'removed_at', 'TEXT');
    },
  },
  {
    // Follow-on approved quotes (docs/follow-on-approved-quote-design.md).
    // Purely additive: one nullable column, NULL on every existing sale
    // ("not a follow-on"), so no existing record or report changes. Only set
    // when staff confirm a follow-on approved quote; it points at the
    // approved sale immediately before it in the chain.
    id: 'sales_follows_sale_id',
    run(database) {
      const hasColumn = database.prepare('PRAGMA table_info(sales)').all().some((c) => c.name === 'follows_sale_id');
      if (!hasColumn) database.exec('ALTER TABLE sales ADD COLUMN follows_sale_id INTEGER REFERENCES sales(id)');
    },
  },

  {
    // Missing entries weekly / monthly sweeps: three columns on the check log
    // (added only if missing; every existing row gets '' = a nightly check).
    id: 'missing_entry_checks_sweeps',
    run(database) {
      const have = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'missing_entry_checks'").get();
      if (!have) return;
      const cols = database.prepare('PRAGMA table_info(missing_entry_checks)').all().map((c) => c.name);
      for (const c of ['sweep', 'period_from', 'period_to']) {
        if (!cols.includes(c)) database.exec(`ALTER TABLE missing_entry_checks ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
      }
    },
  },];

// One-time data backfills — unlike MIGRATIONS above (safe to re-run forever;
// each is either a column-existence check or a self-limiting WHERE clause),
// a backfill like this one is only ever meant to run once: guarded by
// one_time_migrations so it can never re-fire on a later boot and overwrite
// a suburb someone deliberately corrected (including clearing it back to
// blank) after this first ran. Never rewrite or remove an entry once it has
// shipped, for the same reason as MIGRATIONS above.
const ONE_TIME_MIGRATIONS = [
  {
    // Missing entries check: automatic checking starts from the day this is
    // first deployed (decided 30 Nov 2026 — no back-check). Writes one
    // app_settings row; never a record.
    id: 'missing_entries_auto_start_date',
    run(database) {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Adelaide' });
      database.prepare("INSERT INTO app_settings (key, value) VALUES ('missing_entries_auto_start', ?) ON CONFLICT(key) DO NOTHING").run(today);
    },
  },
  {
    // Adds the 8 newer Knockback reasons ONCE, to a database that had only
    // the original 5. It used to run on every boot and re-added any of the 8
    // that staff had since removed in Settings (it happened on 15–17 Nov), so
    // it is now a one-time migration that also does nothing when ANY of the
    // 8 already exists (or ever existed and is still present) — i.e. it was
    // already applied. A brand-new database (no reasons yet) gets the full
    // list from seed.js instead. Never touches, renames or removes a row.
    id: 'add_knockback_reason_options',
    run(database) {
      const NEW_REASONS = [
        'Customer getting other quotes',
        'Customer not ready to proceed',
        'Customer declined',
        'Unable to contact/customer unavailable',
        'Finance/payment issue',
        'Work not required',
        'Competitor selected',
        'Unknown/not provided',
      ];
      const existingNames = new Set(
        database.prepare("SELECT name FROM list_items WHERE category = 'knockback_reason'").all().map((r) => r.name)
      );
      if (existingNames.size === 0) return;
      if (NEW_REASONS.some((name) => existingNames.has(name))) return;
      const { m: maxOrder } = database
        .prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM list_items WHERE category = 'knockback_reason'")
        .get();
      let nextOrder = maxOrder + 1;
      const insert = database.prepare("INSERT INTO list_items (category, name, sort_order) VALUES ('knockback_reason', ?, ?)");
      for (const name of NEW_REASONS) insert.run(name, nextOrder++);
    },
  },
  {
    // Remember the "Repeat customer" Lead Source by its id, so it can be
    // renamed without breaking callback / repeat-customer attribution. Saved
    // only when exactly one Lead Source is named "Repeat customer"; otherwise
    // nothing is saved and the CRM keeps finding it by name until an Admin
    // chooses one in Settings. Writes one app_settings row — never a record.
    id: 'repeat_customer_lead_source_setting',
    run(database) {
      const rows = database.prepare("SELECT id FROM list_items WHERE category = 'lead_source' AND lower(trim(name)) = 'repeat customer'").all();
      if (rows.length !== 1) return;
      database
        .prepare("INSERT INTO app_settings (key, value) VALUES ('repeat_customer_lead_source_id', ?) ON CONFLICT(key) DO NOTHING")
        .run(String(rows[0].id));
    },
  },
  {
    // Populates jobs.suburb from Calls & Contacts for jobs that already
    // existed when this feature shipped — see lookup.js's
    // findOriginalBookingSuburb() for the exact "earliest matching call"
    // rule this mirrors (kept in sync manually since this is one-off SQL,
    // not a reusable function). Only ever touches a job whose suburb is
    // still blank, and only when the single earliest active call sharing its
    // Job Number (case/whitespace-insensitive) itself has a non-blank
    // suburb — every other job (no matching call at all, or the earliest
    // matching call has no suburb recorded either) is left exactly as
    // blank as it already was, never guessed at.
    id: 'backfill_job_suburb_from_calls',
    run(database) {
      database.exec(`
        UPDATE jobs
        SET suburb = (
          SELECT c.suburb FROM calls c
          WHERE c.archived = 0 AND lower(trim(c.job_number)) = lower(trim(jobs.job_number))
          ORDER BY c.call_at ASC, c.id ASC
          LIMIT 1
        )
        WHERE jobs.suburb = ''
          AND trim(jobs.job_number) != ''
          AND COALESCE((
            SELECT c.suburb FROM calls c
            WHERE c.archived = 0 AND lower(trim(c.job_number)) = lower(trim(jobs.job_number))
            ORDER BY c.call_at ASC, c.id ASC
            LIMIT 1
          ), '') != ''
      `);
    },
  },
];

function runMigrations(database) {
  for (const migration of MIGRATIONS) migration.run(database);
  for (const migration of ONE_TIME_MIGRATIONS) {
    const already = database.prepare('SELECT 1 FROM one_time_migrations WHERE id = ?').get(migration.id);
    if (already) continue;
    migration.run(database);
    database.prepare('INSERT INTO one_time_migrations (id) VALUES (?)').run(migration.id);
  }
}

/** Thrown when no database file exists at the configured path and creating a
 * fresh one hasn't been explicitly allowed — see openDb() below. */
export class DatabaseMissingError extends Error {}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const MOUNT_WAIT_TIMEOUT_MS = 10_000;
const MOUNT_WAIT_POLL_MS = 200;

/** Some hosts start the app before a mounted volume has actually finished
 * attaching (observed on Railway: its own "mounting volume" log line lands
 * right as the container starts, with nothing confirming it's done before
 * the app's entrypoint runs) — so the very first look at a path that's about
 * to exist can race and see nothing there yet. Give the parent directory a
 * bounded chance to show up before treating it as genuinely missing. Blocks
 * the process for at most MOUNT_WAIT_TIMEOUT_MS, and only when the directory
 * isn't already there — the normal case (mount already present) never waits
 * at all. */
export function waitForParentDirectory(dir) {
  const deadline = Date.now() + MOUNT_WAIT_TIMEOUT_MS;
  while (!fs.existsSync(dir) && Date.now() < deadline) {
    sleepSync(MOUNT_WAIT_POLL_MS);
  }
  return fs.existsSync(dir);
}

/** (Re)opens the database at the given path, applying the schema.
 *
 * By default this REFUSES to create a brand-new database when none exists at
 * `dbPath` — pass `allowFreshInit: true` only for a genuine first-ever setup
 * (tests do this for every run, since each gets its own throwaway file). This
 * is deliberate: silently creating an empty database is exactly what turned a
 * storage/volume problem into total data loss before. Missing file + not
 * allowed => throw, so the caller can stop and warn instead of proceeding. */
export function openDb(dbPath, { allowFreshInit = false } = {}) {
  let foundExistingFile = fs.existsSync(dbPath);
  if (!foundExistingFile) {
    waitForParentDirectory(path.dirname(dbPath));
    foundExistingFile = fs.existsSync(dbPath);
  }
  if (!foundExistingFile && !allowFreshInit) {
    // Deliberately don't touch the existing `db` handle (if any) here — this
    // is a refusal to proceed, not a switch to a new database, so whatever
    // was already open should stay open and usable.
    //
    // Also report what the *parent* directory looks like — this is the
    // difference between "the mount point doesn't exist at all" (nothing is
    // being mounted there) and "it exists but is empty" (something mounted a
    // blank volume in its place), which matters a great deal when this turns
    // into a hosting-provider support ticket.
    const parentDir = path.dirname(dbPath);
    let parentDetail;
    try {
      const parentExists = fs.existsSync(parentDir);
      parentDetail = parentExists
        ? `${parentDir} exists and contains: ${JSON.stringify(fs.readdirSync(parentDir))}`
        : `${parentDir} does not exist at all.`;
    } catch (err) {
      parentDetail = `could not inspect ${parentDir}: ${err.message}`;
    }
    throw new DatabaseMissingError(
      `No database file found at ${dbPath}, and creating a new one automatically is disabled. ` +
        `${parentDetail} ` +
        `If this is a genuine first-time setup, set ALLOW_FRESH_DB_INIT=true once, redeploy, then unset it. ` +
        `If this location previously held real data, this means the storage it lives on isn't being found — ` +
        `do not proceed without checking that first.`
    );
  }
  if (db) db.close();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  // Prints on every boot so a deploy's logs show, unambiguously, whether the
  // database path actually resolved onto persistent storage: a fresh install
  // says "creating new file" once; any other boot claiming that is a red
  // flag that the volume isn't being reached (wrong path, wrong environment,
  // or a quoted/malformed DB_PATH value swallowing the leading '/').
  // eslint-disable-next-line no-console
  console.log(`[db] opening ${dbPath} (${foundExistingFile ? 'existing file found' : 'no existing file — creating new database'})`);
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schemaSql);
  runMigrations(db);
  return db;
}

export function run(sql, params = []) {
  return db.prepare(sql).run(...params);
}

export function get(sql, params = []) {
  return db.prepare(sql).get(...params);
}

export function all(sql, params = []) {
  return db.prepare(sql).all(...params);
}

export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function prepare(sql) {
  return db.prepare(sql);
}
