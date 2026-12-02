import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { currentAdelaideWeek, money } from '../lib/dates.js';
import { fmtDate } from '../lib/displayDate.js';

// Home — "Today": what needs doing now (only shown when there's something),
// this week's key numbers (the same figures as Reports for the current
// Monday–Sunday week), and quick links to log something. Read-only: it only
// reads counts, it never changes a record.
export default function Home({ isAdmin, goTo, needsCount, openMissingEntries }) {
  const [followUps, setFollowUps] = useState(null);
  const [missing, setMissing] = useState(null);
  const [health, setHealth] = useState(null);
  const [week, setWeek] = useState(null);
  const range = currentAdelaideWeek();

  useEffect(() => {
    let alive = true;
    const set = (fn) => (v) => alive && fn(v);
    api.followUps
      .list({ status: 'active' })
      .then((r) => {
        const entries = r.entries || [];
        return {
          overdue: entries.filter((e) => e.bucket === 'overdue').length,
          dueToday: entries.filter((e) => e.bucket === 'due_today').length,
        };
      })
      .then(set(setFollowUps))
      .catch(() => {});
    Promise.all([api.reports.calls(range), api.reports.tech(range)])
      .then(([calls, tech]) => ({ calls: calls.kpis, tech: tech.company }))
      .then(set(setWeek))
      .catch(() => alive && setWeek({ error: true }));
    if (isAdmin) {
      api.missingEntries
        .count()
        .then((r) => r.count)
        .then(set(setMissing))
        .catch(() => {});
      api.dataHealth
        .run()
        .then((r) => (r.checks || []).reduce((n, c) => n + (c.count || 0), 0))
        .then(set(setHealth))
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  const todo = [
    needsCount > 0 && {
      key: 'needs',
      tone: 'warn',
      count: needsCount,
      text: `item${needsCount === 1 ? '' : 's'} in Needs Attention`,
      onClick: () => goTo('needs'),
    },
    followUps?.overdue > 0 && {
      key: 'overdue',
      tone: 'alert',
      count: followUps.overdue,
      text: `overdue follow-up${followUps.overdue === 1 ? '' : 's'}`,
      onClick: () => goTo('followups'),
    },
    followUps?.dueToday > 0 && {
      key: 'today',
      tone: 'warn',
      count: followUps.dueToday,
      text: `follow-up${followUps.dueToday === 1 ? '' : 's'} due today`,
      onClick: () => goTo('followups'),
    },
    isAdmin &&
      missing > 0 && {
        key: 'missing',
        tone: 'alert',
        count: missing,
        text: `missing entr${missing === 1 ? 'y' : 'ies'} (AroFlo jobs not in the CRM)`,
        onClick: openMissingEntries,
        testId: 'home-missing-entries',
      },
    isAdmin &&
      health > 0 && {
        key: 'health',
        tone: 'warn',
        count: health,
        text: `Data Health item${health === 1 ? '' : 's'} to review`,
        onClick: () => goTo('settings', 'data-health'),
      },
  ].filter(Boolean);
  const loadingTodo = followUps === null || (isAdmin && (missing === null || health === null));

  const c = week?.calls;
  const t = week?.tech;
  const figures = week && !week.error && c && t
    ? [
        { label: 'Leads', value: c.leadsCount, report: 'calls' },
        { label: 'Booked', value: `${c.bookedCount}`, sub: `${c.bookingRate}% booking rate`, report: 'calls' },
        { label: 'Qualified jobs', value: t.qualifiedJobs, sub: `${t.jobsAttended} total jobs`, report: 'tech' },
        { label: 'Sales', value: t.sales, sub: `${money(t.totalSaleExGst)} ex GST`, report: 'tech' },
        { label: 'Conversion %', value: `${(t.bonusConversionRate ?? 0).toFixed(2)}%`, report: 'tech' },
      ]
    : [];

  return (
    <div className="home" data-testid="home-today">
      <section className="home-section">
        <h2 className="home-heading">To do now</h2>
        {loadingTodo && todo.length === 0 ? (
          <div className="home-quiet">Checking…</div>
        ) : todo.length === 0 ? (
          <div className="home-quiet" data-testid="home-all-clear">
            ✓ Nothing needs attention right now.
          </div>
        ) : (
          <div className="home-todo">
            {todo.map((i) => (
              <button key={i.key} type="button" className={`home-todo-item tone-${i.tone}`} onClick={i.onClick} data-testid={i.testId}>
                <span className="home-todo-count">{i.count}</span>
                <span className="home-todo-text">{i.text}</span>
                <span aria-hidden="true" className="home-todo-go">
                  →
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="home-section">
        <h2 className="home-heading">
          This week <span className="home-heading-sub">{`${fmtDate(range.from)} – ${fmtDate(range.to)}`}</span>
        </h2>
        {!week ? (
          <div className="home-quiet">Loading…</div>
        ) : week.error ? (
          <div className="home-quiet">This week's figures couldn't load — open Reports to see them.</div>
        ) : (
          <div className="home-figures">
            {figures.map((f) => (
              <button key={f.label} type="button" className="home-figure" onClick={() => goTo('reports', f.report)} title="Open the report">
                <span className="home-figure-val">{f.value}</span>
                <span className="home-figure-label">{f.label}</span>
                {f.sub && <span className="home-figure-sub">{f.sub}</span>}
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="home-section">
        <h2 className="home-heading">Log something</h2>
        <div className="home-links">
          <button className="btn" type="button" onClick={() => goTo('calls', 'log')}>
            Log a contact
          </button>
          <button className="btn" type="button" onClick={() => goTo('tech', 'log')}>
            Log a job entry
          </button>
          <button className="btn" type="button" onClick={() => goTo('reviews', 'log')}>
            Log a review
          </button>
        </div>
      </section>
    </div>
  );
}
