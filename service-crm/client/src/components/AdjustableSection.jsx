// Visual configuration for each size level. `full` spans the section across
// both grid-charts columns (same mechanism as the existing .span-2 class);
// chartHeight/tableMaxHeight are handed to the section's own content via the
// render-prop `children(cfg)` so each chart/table can size itself.
export const SIZE_CONFIG = {
  sm: { full: false, chartHeight: 150, tableMaxHeight: 220, kpiMinCardWidth: 120 },
  md: { full: false, chartHeight: 220, tableMaxHeight: 380, kpiMinCardWidth: 160 },
  lg: { full: true, chartHeight: 300, tableMaxHeight: null, kpiMinCardWidth: 200 },
};

// A report section: click its heading (or the arrow) to collapse or open it.
// The CRM remembers which sections are closed, and any size chosen earlier.
export default function AdjustableSection({ id, title, defaultSize = 'md', layout, headerRight, children }) {
  const { size, collapsed } = layout.get(id, defaultSize);
  const cfg = SIZE_CONFIG[size];

  return (
    <div className={`panel ${cfg.full ? 'span-2' : ''}`} style={{ padding: 16 }}>
      <div className="section-head" style={{ marginBottom: collapsed ? 0 : 10 }}>
        <button
          type="button"
          className="section-toggle"
          aria-expanded={!collapsed}
          title={collapsed ? 'Show this section' : 'Hide this section'}
          onClick={() => layout.setCollapsed(id, !collapsed)}
        >
          <span className="section-arrow" aria-hidden="true">
            {collapsed ? '▸' : '▾'}
          </span>
          {title}
        </button>
        {!collapsed && headerRight && <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{headerRight}</div>}
      </div>
      {!collapsed && children(cfg)}
    </div>
  );
}
