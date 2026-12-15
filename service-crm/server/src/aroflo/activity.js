import { asText } from './values.js';

// Read-only "AroFlo activity" for the live Technician & Sales form: labour
// logged on a job and its booked visits, reduced to exactly what staff see —
// technician name and position, date, start/finish and hours. Built field by
// field (a whitelist), so staff emails, mobiles, ids and labour rates that
// AroFlo includes in these responses never reach the browser. Display only:
// nothing here is saved or applied to any form field.

// Just Trades' AroFlo business unit is in South Australia.
const LOCAL_TIME_ZONE = 'Australia/Adelaide';

const localParts = new Intl.DateTimeFormat('en-AU', {
  timeZone: LOCAL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// AroFlo mixes formats: labour times come back as local time with no offset
// ("2026-10-26T13:58:00"), while /schedules returns UTC ("...T20:30:00.000Z").
// A value carrying a Z or an offset is converted to Adelaide time — reading
// the date straight off a UTC value would put any morning visit on the
// previous day. A value without one is already local and is read as-is.
export function toLocalDateTime(value) {
  if (!value || typeof value !== 'string') return { date: '', time: '' };
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    const instant = new Date(value);
    if (Number.isNaN(instant.getTime())) return { date: '', time: '' };
    const p = Object.fromEntries(localParts.formatToParts(instant).map(({ type, value: v }) => [type, v]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  }
  const m = value.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
  return m ? { date: m[1], time: m[2] || '' } : { date: '', time: '' };
}

function personName(person) {
  return [asText(person?.givenName), asText(person?.familyName)].filter(Boolean).join(' ').trim();
}

function toHours(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const byDateTime = (a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`);

export function summarizeLabour(items) {
  if (!Array.isArray(items)) return null;
  return items
    .map((item) => {
      const start = toLocalDateTime(item.startTime);
      const finish = toLocalDateTime(item.finishTime);
      return {
        technician: personName(item.user),
        position: asText(item.user?.position) || asText(item.user?.position?.name),
        date: asText(item.date).slice(0, 10) || start.date,
        start: start.time,
        finish: finish.time,
        hours: toHours(item.hours),
      };
    })
    .sort(byDateTime);
}

export function summarizeVisits(items) {
  if (!Array.isArray(items)) return null;
  return items
    .map((item) => {
      const start = toLocalDateTime(item.startTime);
      const finish = toLocalDateTime(item.endTime);
      return {
        technician: personName(item.resource),
        position: asText(item.resource?.position) || asText(item.resource?.position?.name),
        date: start.date,
        start: start.time,
        finish: finish.time,
        hours: toHours(item.hours),
      };
    })
    .sort(byDateTime);
}


// Which CRM technicians AroFlo shows on this job (time logged or a visit
// booked), for the "is this the right technician?" warning on the
// Technician & Sales form. Same name rule as the Missing entries report: a
// CRM technician's name must appear in full in the AroFlo name, and only
// one may match. null when AroFlo gave no people, or none of them matched a
// CRM technician — then there is nothing to check against and no warning.
// Display only: never saved, never applied to a form field.
export function technicianCheck(activity, techs) {
  if (!activity) return null;
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  const people = [...new Set([...(activity.labour || []), ...(activity.visits || [])].map((r) => r.technician).filter(Boolean))];
  const candidates = techs.filter((t) => norm(t.name) && norm(t.name) !== 'unassigned');
  const matched = new Map();
  for (const name of people) {
    const m = candidates.filter((t) => norm(name).includes(norm(t.name)));
    if (m.length === 1) matched.set(m[0].id, m[0].name);
  }
  if (!matched.size) return null;
  return { technicianIds: [...matched.keys()], technicianNames: [...matched.values()], arofloNames: people };
}
