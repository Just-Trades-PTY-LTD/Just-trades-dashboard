export function TextField({ label, value, onChange, placeholder, mono, style, maxWidth }) {
  return (
    <div className="field" style={{ maxWidth, ...style }}>
      {label && <label>{label}</label>}
      <input
        className={mono ? 'mono' : undefined}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function NumberField({ label, value, onChange, style, maxWidth }) {
  return (
    <div className="field" style={{ maxWidth, ...style }}>
      {label && <label>{label}</label>}
      <input type="number" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function DateField({ label, value, onChange, style, maxWidth = 170, invalid }) {
  return (
    <div className={`field${invalid ? ' invalid' : ''}`} style={{ maxWidth, ...style }}>
      {label && <label>{label}</label>}
      <input type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function DateTimeField({ label, value, onChange, style }) {
  return (
    <div className="field" style={style}>
      {label && <label>{label}</label>}
      <input type="datetime-local" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function TextAreaField({ label, value, onChange, rows = 3, placeholder, invalid }) {
  return (
    <div className={`field${invalid ? ' invalid' : ''}`}>
      {label && <label>{label}</label>}
      <textarea rows={rows} value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

// options: array of {id,name} OR array of plain strings.
// An item hidden in Settings is never offered for new entries; a record that
// already has it still shows it (marked "(hidden)") so it can be kept.
const hiddenLabel = (o) => (o.hidden ? `${o.name} (hidden)` : o.name);
export function SelectField({ label, value, onChange, options: allOptions, placeholder = '—', disabled, style, maxWidth, invalid }) {
  const isObjectOptions = allOptions.length > 0 && typeof allOptions[0] === 'object';
  const options = isObjectOptions ? allOptions.filter((o) => !o.hidden || String(o.id) === String(value ?? '')) : allOptions;
  return (
    <div className={`field${invalid ? ' invalid' : ''}`} style={{ maxWidth, ...style }}>
      {label && <label>{label}</label>}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">{disabled ? placeholder : placeholder}</option>
        {options.map((o) =>
          isObjectOptions ? (
            <option key={o.id} value={o.id}>
              {hiddenLabel(o)}
            </option>
          ) : (
            <option key={o} value={o}>
              {o}
            </option>
          )
        )}
      </select>
    </div>
  );
}

export function FilterSelect({ label, value, onChange, options }) {
  const isObjectOptions = options.length > 0 && typeof options[0] === 'object';
  return (
    <div className="field" style={{ maxWidth: 180 }}>
      <label>{label}</label>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        {options.map((o) =>
          isObjectOptions ? (
            <option key={o.id} value={o.id}>
              {hiddenLabel(o)}
            </option>
          ) : (
            <option key={o} value={o}>
              {o}
            </option>
          )
        )}
      </select>
    </div>
  );
}

export function YesNoField({ label, value, onChange, disabled }) {
  return <SelectField label={label} value={value} onChange={onChange} options={['Yes', 'No', 'N/A']} disabled={disabled} />;
}

export function Checkbox({ label, checked, onChange }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5 }}>
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 'auto' }} />
      {label}
    </label>
  );
}

// The "Advanced Filters" toggle button shared by Call History/Job History —
// a badge shows how many advanced filters are currently applied (even while
// the panel itself is collapsed), so that's always visible at a glance
// without needing to open the panel back up.
export function AdvancedFiltersToggle({ open, onToggle, activeCount }) {
  return (
    <button className="btn" type="button" onClick={onToggle}>
      {open ? 'Hide Advanced Filters' : 'Advanced Filters'}
      {activeCount > 0 && (
        <span className="badge badge-info" style={{ marginLeft: 8 }}>
          {activeCount}
        </span>
      )}
    </button>
  );
}

// Reports' quick date-range picker (Current Week/Last Week/Current Month/
// Last Month/Custom Range) — see lib/dates.js's DATE_RANGE_PRESETS and
// matchDateRangePreset(). Deliberately has no blank/placeholder option
// (unlike SelectField/FilterSelect above): exactly one of these five is
// always the right description of whatever's currently in the From/To
// fields, so there's never a "nothing selected" state to show.
export function DateRangePresetSelect({ value, onChange, options, style }) {
  return (
    <div className="field" style={{ maxWidth: 160, ...style }}>
      <label>Quick range</label>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </div>
  );
}

// options: array of {id, name}. `value` is an array of ids. Checkboxes
// rather than a native multi-select <select> — much easier to use correctly
// on both desktop and touch, and every selection is visible at a glance
// rather than hidden behind a ctrl/cmd-click convention few people know.
// Several-choice picker shown as tap buttons ("chips") in one wrapping row —
// tap to select, tap again to unselect. Selected chips are filled and ticked.
export function MultiSelectField({ label, value, onChange, options }) {
  const selected = new Set((value || []).map(String));
  function toggle(id) {
    const idStr = String(id);
    const next = new Set(selected);
    if (next.has(idStr)) next.delete(idStr);
    else next.add(idStr);
    onChange(options.filter((o) => next.has(String(o.id))).map((o) => o.id));
  }
  return (
    <div className="field">
      {label && <label>{label}</label>}
      <div className="chip-row" role="group" aria-label={label}>
        {options.length === 0 ? (
          <span style={{ fontSize: 13, color: 'var(--ink-muted)' }}>No technicians available.</span>
        ) : (
          options.map((o) => {
            const on = selected.has(String(o.id));
            return (
              <button
                key={o.id}
                type="button"
                className={`chip${on ? ' chip-on' : ''}`}
                aria-pressed={on}
                onClick={() => toggle(o.id)}
              >
                {on ? '✓ ' : ''}
                {o.name}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

// 1-5 star picker — clicking a star sets the rating to that star's position
// (never a half-star / hover-preview interaction, since the rating itself is
// always a whole number 1-5). Filled stars use --warn (the same amber token
// badges already use elsewhere), empty stars the ordinary border color.
export function StarRatingField({ label, value, onChange }) {
  return (
    <div className="field">
      {label && <label>{label}</label>}
      <div style={{ display: 'flex', gap: 2 }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            aria-label={`${n} star${n > 1 ? 's' : ''}`}
            aria-pressed={value === n}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              fontSize: 26,
              lineHeight: 1,
              minWidth: 44,
              minHeight: 44,
              color: value >= n ? 'var(--warn)' : 'var(--border)',
            }}
          >
            ★
          </button>
        ))}
      </div>
    </div>
  );
}

export function SubTabs({ value, onChange, tabs }) {
  return (
    <div className="subtabs">
      {tabs.map(([id, label]) => (
        <button key={id} className={`subtab ${value === id ? 'active' : ''}`} onClick={() => onChange(id)} type="button">
          {label}
        </button>
      ))}
    </div>
  );
}
