import { useEffect, useState } from 'react';
import { useIsPhone } from './PhoneFilters.jsx';

// The main tab row. On a phone, every tab can't fit across the screen, so
// it becomes one "☰ <current tab>" button that opens the full list — nothing
// is hidden off the edge. `badgeFor(id)` adds a count badge to a tab.
export default function MainTabs({ tabs, active, onSelect, badgeFor }) {
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [active, phone]);

  if (!phone) {
    return (
      <div className="app-tabs">
        {tabs.map(([id, label]) => (
          <button key={id} className={`tab ${active === id ? 'active' : ''}`} onClick={() => onSelect(id)} type="button">
            {label}
            {badgeFor?.(id)}
          </button>
        ))}
      </div>
    );
  }

  const current = tabs.find(([id]) => id === active);
  return (
    <div className="phone-nav">
      <button className="phone-nav-btn" type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="phone-menu">
        <span aria-hidden="true">☰</span>
        <span className="phone-nav-current">{current ? current[1] : 'Menu'}</span>
        <span className="phone-nav-hint">{open ? 'Close' : 'Menu'}</span>
      </button>
      {open && (
        <div className="phone-nav-list" role="menu">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              className={`phone-nav-item ${active === id ? 'active' : ''}`}
              onClick={() => {
                setOpen(false);
                onSelect(id);
              }}
            >
              {label}
              {badgeFor?.(id)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
