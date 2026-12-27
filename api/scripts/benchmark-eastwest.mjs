#!/usr/bin/env node
// Benchmark for the east/west question (planner inbox Message 3, item 10).
// Diekman and Bose 2018 report that with the canonical Forger-Jewett-Kronauer set (G 33.75, a0 0.05, I0 9500, p 0.5) and a
// 24.2 h period, eastward trips are worse than westward, at 100 lux, 6 time zones. Same test here, with no plan at all:
// a 12:12 light:dark day (100 lux on, 0 lux off), shifted abruptly by 6 h, then count days until the body clock is within 1 h.
// Usage: node scripts/benchmark-eastwest.mjs
import { DEFAULTS, integrate } from '../engine/model.js';
import { entrain } from '../engine/phase.js';
const DT = 0.25;
const wrap24 = (h) => ((h % 24) + 24) % 24, wrap12 = (h) => ((h + 12) % 24 + 24) % 24 - 12;
const inWin = (h, a, b) => (a < b ? h >= a && h < b : h >= a || h < b);
function run(label, over, lux, zones = 6, lightOn = 8, lightOff = 20) {
  const P = { ...DEFAULTS, ...over };
  const sched = (shift) => (t) => { const h = wrap24(t + shift); return inWin(h, lightOn, lightOff) ? [lux, 1] : [0, 0]; };
  const ent = entrain(P, sched(0), DT);
  const target = wrap24(ent.markerHour + P.phi_ref);
  const days = (shift) => {
    let s = ent.stateMidnight;
    for (let d = 1; d <= 60; d++) {
      s = integrate(P, s, (d - 1) * 24, 96, DT, (i, t) => sched(shift)(t)).states[96];
      const marker = d * 24 - ent.hoursSince(s) + P.phi_ref;
      if (Math.abs(wrap12(wrap24(marker + shift) - target)) <= 1) return d;
    }
    return Infinity;   // no resynchronisation within 60 days
  };
  const e = days(zones), w = days(-zones);   // east: the local clock moves ahead, the body clock must advance
  console.log(`${label.padEnd(34)} east ${e === Infinity ? '>60' : e} d   west ${w === Infinity ? '>60' : w} d   ${e > w ? 'EAST WORSE (matches paper)' : e < w ? 'west worse (opposite)' : 'equal'}`);
}
// NOTE (2026-12-17): this is NOT a fair copy of Diekman and Bose 2018. Their model has no light/(light+100) factor and no sleep-wake term
// (a separate FJK engine is needed for that), and they find only a small east-west gap at 6 zones (about 14.5 d east vs 12.5 d west at
// 100 lux; near equal at 1000 lux). These rows show how THIS engine (Hilaire07, with the sleep-wake term) behaves, nothing more.
const CANON = { G: 33.75, a0: 0.05 };   // only G and a0 changed; the rest of Hilaire07 is kept
console.log('12:12 light:dark, 6 zones, 100 lux (not the paper\'s model, see the note in the script)');
run('Hilaire07 with G, a0 changed, 24.2', { ...CANON, taux: 24.2 }, 100);
run('Hilaire07 with G, a0 changed, 24.1', { ...CANON, taux: 24.1 }, 100);
run('Hilaire07 with G, a0 changed, 24.3', { ...CANON, taux: 24.3 }, 100);
run('Hilaire07 defaults (ours), 24.2', { taux: 24.2 }, 100);
console.log('\nSame, brighter days');
for (const lux of [400, 1000]) { run(`G, a0 changed, 24.2, ${lux} lux`, { ...CANON, taux: 24.2 }, lux); run(`Hilaire07 (ours), 24.2, ${lux} lux`, { taux: 24.2 }, lux); }
