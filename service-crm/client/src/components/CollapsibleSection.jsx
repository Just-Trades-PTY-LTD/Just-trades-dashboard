import { useState } from 'react';

// A panel whose heading (with its arrow) collapses or opens it.
export default function CollapsibleSection({ title, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="panel" style={{ padding: 18 }}>
      <div className="section-head" style={{ marginBottom: open ? 10 : 0 }}>
        <button type="button" className="section-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className="section-arrow" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          {title}
        </button>
      </div>
      {open && children}
    </div>
  );
}
