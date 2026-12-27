// Sunrise and sunset (NOAA general solar position method, accurate to about a minute
// away from the poles). Needs only latitude, longitude and the local date.
import { localDateKey, HOUR } from './tz.js';

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

function julianDay(y, m, d) {
  if (m <= 2) { y -= 1; m += 12; }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
}

// Returns minutes (UTC, may fall outside 0..1440) of sunrise and sunset for the UTC date y-m-d,
// or {polar:'day'|'night'}.
function sunMinutes(lat, lon, y, m, d) {
  const T = (julianDay(y, m, d) + 0.5 - 2451545.0) / 36525.0; // at 12:00 UTC
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(rad(M)) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + Math.sin(rad(2 * M)) * (0.019993 - 0.000101 * T) + Math.sin(rad(3 * M)) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(rad(omega));
  const decl = Math.asin(Math.sin(rad(eps)) * Math.sin(rad(lambda)));
  const yv = Math.tan(rad(eps / 2)) ** 2;
  const eq = 4 * deg(yv * Math.sin(2 * rad(L0)) - 2 * e * Math.sin(rad(M))
    + 4 * e * yv * Math.sin(rad(M)) * Math.cos(2 * rad(L0))
    - 0.5 * yv * yv * Math.sin(4 * rad(L0)) - 1.25 * e * e * Math.sin(2 * rad(M)));
  const arg = Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(decl)) - Math.tan(rad(lat)) * Math.tan(decl);
  if (arg > 1) return { polar: 'night' };
  if (arg < -1) return { polar: 'day' };
  const ha = deg(Math.acos(arg));
  const noon = 720 - 4 * lon - eq;
  return { rise: noon - 4 * ha, set: noon + 4 * ha };
}

// Sunrise and sunset instants (UTC ms) that fall on the given local calendar date in zone tz.
// Returns {rise, set} or {polar:'day'|'night'}.
export function sunOnLocalDate(lat, lon, tz, y, mo, d) {
  const want = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  let rise = null, set = null, polar = null;
  for (const delta of [-1, 0, 1]) {
    const base = Date.UTC(y, mo - 1, d + delta);
    const dt = new Date(base);
    const r = sunMinutes(lat, lon, dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    if (r.polar) { polar = r.polar; continue; }
    const ri = base + r.rise * 60000, se = base + r.set * 60000;
    if (localDateKey(tz, ri) === want) rise = ri;
    if (localDateKey(tz, se) === want) set = se;
  }
  if (rise != null && set != null) return { rise, set };
  if (polar) return { polar };
  // one of the two falls on a neighbouring local date (high latitudes): report what exists
  return { rise, set };
}

export const daylightHours = (s) => (s.rise != null && s.set != null ? (s.set - s.rise) / HOUR : s.polar === 'day' ? 24 : 0);
