import { useEffect, useRef, useState } from 'react';

// A row's "⋯" menu: the less-used actions (Archive, Delete, History) tucked
// behind one small button, so each row stays one line and Delete isn't
// sitting next to Edit. The menu is placed on the page itself (fixed
// position) so a scrolling table never cuts it off. Each item:
// { label, onClick, danger?, hidden?, disabled?, title? }.
export default function RowMenu({ items }) {
  const shown = items.filter((i) => !i.hidden);
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  const menu = useRef(null);

  useEffect(() => {
    if (!pos) return undefined;
    const close = () => setPos(null);
    // Opening can scroll the table a little to bring the button into view —
    // ignore scrolling for a moment so the menu doesn't close itself.
    const openedAt = Date.now();
    const onScroll = (e) => {
      if (Date.now() - openedAt < 400) return;
      if (menu.current?.contains(e.target)) return;
      close();
    };
    const onDown = (e) => {
      if (menu.current?.contains(e.target) || btn.current?.contains(e.target)) return;
      close();
    };
    const onKey = (e) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [pos]);

  if (!shown.length) return null;

  function toggle() {
    if (pos) return setPos(null);
    const r = btn.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom > 40 * shown.length + 20;
    setPos({
      right: Math.max(8, window.innerWidth - r.right),
      ...(below ? { top: r.bottom + 4 } : { bottom: window.innerHeight - r.top + 4 }),
    });
  }

  return (
    <>
      <button
        ref={btn}
        className="btn btn-sm row-menu-btn"
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={!!pos}
        title="More actions"
        onClick={toggle}
        data-testid="row-menu"
      >
        ⋯
      </button>
      {pos && (
        <div ref={menu} className="row-menu panel" role="menu" style={{ position: 'fixed', ...pos }}>
          {shown.map((i) => (
            <button
              key={i.label}
              type="button"
              role="menuitem"
              className={`row-menu-item${i.danger ? ' row-menu-danger' : ''}`}
              disabled={i.disabled}
              title={i.title}
              onClick={() => {
                setPos(null);
                i.onClick();
              }}
            >
              {i.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
