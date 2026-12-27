import { readFileSync } from 'node:fs';
import { airportIndex } from '../engine/planner.js';
import { zonedToUtc, localHour } from '../engine/tz.js';
export const airports = airportIndex(JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url))));
export const PROFILE = { bed: '23:00', wake: '07:00', light: 'medium', caffeine: 'light', chronotype: 'neutral' };
export const H = 3600000;
// leg helper: local departure wall time in the origin zone, duration in hours
export function leg(from, to, y, mo, d, h, mi, durH) {
  const depart = zonedToUtc(airports.get(from).tz, y, mo, d, h, mi);
  return { from, to, depart, arrive: depart + Math.round(durH * H) };
}
export const lh = (code, t) => localHour(airports.get(code).tz, t);
