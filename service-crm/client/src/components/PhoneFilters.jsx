import { useEffect, useState } from 'react';

const PHONE_QUERY = '(max-width: 640px)';

export function useIsPhone() {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(PHONE_QUERY).matches;
  const [phone, setPhone] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(PHONE_QUERY);
    const on = () => setPhone(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return phone;
}

// On a phone, a list's filter bar folds behind one "Filters" button so the
// records show straight away. On a larger screen the filters show as before.
// `summary` is shown next to the button (e.g. "1,124 calls").
export default function PhoneFilters({ activeCount = 0, summary, children }) {
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  if (!phone) return children;
  return (
    <>
      <div className="phone-filters-bar" data-unsaved-ignore>
        <button className="btn" type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="phone-filters">
          {open ? 'Hide filters' : 'Filters'}
          {activeCount > 0 && (
            <span className="badge badge-info" style={{ marginLeft: 8 }}>
              {activeCount}
            </span>
          )}
        </button>
        {summary && <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>{summary}</span>}
      </div>
      {open && children}
    </>
  );
}

/** How many filters differ from their blank/default values. */
export function countActive(filters, defaults) {
  return Object.keys(defaults).filter((k) => {
    const a = filters[k];
    const b = defaults[k];
    return JSON.stringify(a ?? '') !== JSON.stringify(b ?? '');
  }).length;
}
