#!/usr/bin/env node
// How fast does the model re-entrain with NO plan at all (normal indoor/outdoor light, sleeping on local time)?
// Compare with published rough rates. Usage: node scripts/entrainment-check.mjs [dayLux]
import { DEFAULTS, integrate } from '../engine/model.js';
import { entrain } from '../engine/phase.js';
const DT = 0.25, dayLux = +(process.argv[2] || 400), bedH = 23, wakeH = 7;
const P = { ...DEFAULTS, taux: 24.2 };
const wrap24 = (h) => ((h % 24) + 24) % 24, wrap12 = (h) => ((h + 12) % 24 + 24) % 24 - 12;
const inWin = (h, a, b) => (a < b ? h >= a && h < b : h >= a || h < b);
const sched = (shift) => (t) => { const h = wrap24(t + shift); return inWin(h, bedH, wakeH) ? [0, 0] : [inWin(h, 21, 23) ? 50 : dayLux, 1]; };
const ent = entrain(P, sched(0), DT);
const target = wrap24(ent.markerHour + P.phi_ref);
function daysToAdjust(shift, tol = 1) {
  let s = ent.stateMidnight; const log = [];
  for (let d = 1; d <= 40; d++) {
    const tr = integrate(P, s, (d - 1) * 24, 96, DT, (i, t) => sched(shift)(t));
    s = tr.states[96];
    const marker = d * 24 - ent.hoursSince(s) + P.phi_ref;
    const mis = wrap12(wrap24(marker + shift) - target);
    log.push(mis);
    if (Math.abs(mis) <= tol) return { days: d, mis };
  }
  return { days: null };
}
console.log(`day light ${dayLux} lux, sleep ${bedH}:00-${wakeH}:00 local, no plan`);
for (const k of [3, 6, 9]) {
  const east = daysToAdjust(k), west = daysToAdjust(-k);   // east: local clock is k hours ahead (needs an advance)
  console.log(`${k} h shift  east(advance) ${east.days} days (${(k / east.days).toFixed(2)} h/day)   west(delay) ${west.days} days (${(k / west.days).toFixed(2)} h/day)`);
}
