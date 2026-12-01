import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

// Count of Missing entries flags (Admin only) shown on the Jobs & Sales tab and its Missing entries sub-tab.
// Refreshes every 5 minutes and whenever the Missing entries page changes.
export default function MissingEntriesBadge({ refreshKey }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api.missingEntries
        .count()
        .then((r) => alive && setCount(r.count))
        .catch(() => {});
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [refreshKey]);
  if (!count) return null;
  return (
    <span className="badge badge-warn" style={{ marginLeft: 6, fontSize: 11 }} data-testid="missing-entries-badge" title="Missing entries to review">
      {count}
    </span>
  );
}
