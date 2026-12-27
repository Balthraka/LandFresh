// Time-zone helpers built on Intl (IANA names). All instants are UTC milliseconds.
const cache = new Map();
function fmt(tz) {
  let f = cache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    cache.set(tz, f);
  }
  return f;
}

export function localParts(tz, utcMs) {
  const o = {};
  for (const p of fmt(tz).formatToParts(new Date(Math.floor(utcMs / 1000) * 1000))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
}

// Offset of the zone from UTC at that instant, in ms (east positive).
export function offsetMs(tz, utcMs) {
  const p = localParts(tz, utcMs);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(utcMs / 1000) * 1000;
}

// Local wall-clock time to UTC. In a skipped hour the result is the instant just after the gap.
export function zonedToUtc(tz, y, mo, d, h = 0, mi = 0) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, 0);
  let guess = wall - offsetMs(tz, wall);
  guess = wall - offsetMs(tz, guess);
  return guess;
}

export const localHour = (tz, utcMs) => { const p = localParts(tz, utcMs); return p.h + p.mi / 60 + p.s / 3600; };
export const localDateKey = (tz, utcMs) => { const p = localParts(tz, utcMs); return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; };
export const localMidnightUtc = (tz, utcMs) => { const p = localParts(tz, utcMs); return zonedToUtc(tz, p.y, p.mo, p.d, 0, 0); };
export const HOUR = 3600000;

export function fmtClock(tz, utcMs) {
  const p = localParts(tz, utcMs);
  return `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`;
}

// "7 am", "10:30 pm": the form used wherever a person reads a time.
export function fmtClock12(tz, utcMs) {
  const p = localParts(tz, utcMs);
  return `${p.h % 12 || 12}${p.mi ? ':' + String(p.mi).padStart(2, '0') : ''} ${p.h < 12 ? 'am' : 'pm'}`;
}
