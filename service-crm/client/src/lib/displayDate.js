// Australian-style display of the CRM's saved date strings — screen only.
// Saved values ("YYYY-MM-DD", "YYYY-MM-DDTHH:mm" or "YYYY-MM-DD HH:mm[:ss]")
// are already Adelaide wall-clock times (or already converted to Adelaide by
// the server), so this only rewrites the text: no timezone conversion, and
// nothing saved, filtered, sorted or exported changes. Anything that isn't a
// recognisable date is shown exactly as it was.
//   "2026-11-30"        → "30 Nov 2026"
//   "2026-11-30T13:14"  → "30 Nov 2026, 1:14 pm"

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;

function parts(value) {
  const m = String(value ?? '').trim().match(RE);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { y: m[1], mon: MONTHS[month - 1], d: Number(m[3]), h: m[4] === undefined ? null : Number(m[4]), min: m[5] };
}

function clock(h, min) {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${min} ${h < 12 ? 'am' : 'pm'}`;
}

/** "30 Nov 2026" (drops any time). Blank → fallback. */
export function fmtDate(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  const p = parts(value);
  return p ? `${p.d} ${p.mon} ${p.y}` : String(value);
}

/** "30 Nov 2026, 1:14 pm" — or just the date when there's no time. Blank → fallback. */
export function fmtDateTime(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  const p = parts(value);
  if (!p) return String(value);
  const date = `${p.d} ${p.mon} ${p.y}`;
  return p.h === null ? date : `${date}, ${clock(p.h, p.min)}`;
}
