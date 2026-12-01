import { useEffect, useRef, useState } from 'react';
import { useTheme } from '../lib/theme.js';

const THEME_CHOICES = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
];

// "Your name ▾" (top right): My account (change your own password),
// Appearance (light/dark — a per-browser display preference, not CRM data)
// and Sign out. onAccount is optional (Technicians have their own My
// Account tab instead).
export default function UserMenu({ user, roleLabel, onAccount, logout }) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="user-menu" ref={ref}>
      <button className="btn btn-sm user-menu-btn" type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="user-menu">
        {user.name} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="user-menu-panel panel" role="menu">
          <div className="user-menu-who">
            <div style={{ fontWeight: 600 }}>{user.name}</div>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{roleLabel}</div>
          </div>
          {onAccount && (
            <button
              className="user-menu-item"
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onAccount();
              }}
            >
              My account / change password
            </button>
          )}
          <div className="user-menu-section">
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginBottom: 6 }}>Appearance</div>
            <div className="subtabs" style={{ marginBottom: 0, gap: 6 }} data-testid="appearance">
              {THEME_CHOICES.map(([id, label]) => (
                <button key={id} className={`subtab ${theme === id ? 'active' : ''}`} onClick={() => setTheme(id)} type="button">
                  {label}
                </button>
              ))}
            </div>
          </div>
          <button className="user-menu-item" type="button" role="menuitem" onClick={logout}>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
