// Calendar export (.ics) for the plan: one event per step, with an alert 10 minutes before.
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stamp = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function fold(line) {
  const out = []; let cur = '';
  for (const ch of line) { if (Buffer_len(cur + ch) > 73) { out.push(cur); cur = ' ' + ch; } else cur += ch; }
  out.push(cur); return out.join('\r\n');
}
const Buffer_len = (s) => new TextEncoder().encode(s).length;

export function toIcs(plan, { tripId = 'trip', name = 'LandFresh', kinds, now = Date.now() } = {}) {
  const want = new Set(kinds || ['sleep', 'light_seek', 'light_avoid', 'caffeine_cutoff', 'melatonin', 'nap', 'wake']);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LandFresh//Jet lag plan//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${esc(name)}`];
  for (const e of plan.events) {
    if (!want.has(e.kind) || e.start < now - 3600000) continue;
    const end = e.end || e.windowEnd || e.start + 15 * 60000;
    lines.push('BEGIN:VEVENT', `UID:${esc(`${tripId}-${e.id}`)}@landfresh`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(e.start)}`, `DTEND:${stamp(end)}`,
      `SUMMARY:${esc(e.title)}`, `DESCRIPTION:${esc((e.detail ? e.detail + ' ' : '') + 'General wellness guidance, not medical advice.')}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, 'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
