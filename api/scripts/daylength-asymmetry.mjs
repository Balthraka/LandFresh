// Does the SHIPPED model reproduce the published east/west asymmetry, and does the answer turn on daylength?
//
// Why this exists: H8 in `claude/research-source-log-2026-12-23.md` left one item open. On 25 Dec, H7
// withdrew the project's Forger99 finding ("this model family cannot reproduce the published direction")
// after discovering the sweep behind it held daylength FIXED at 16 h awake -- the one setting where a 24.2 h
// period flips. H8 then flagged that the St Hilaire 2007 version of the same check, the one quoted in
// `decisions-and-rules.md` and used as the stated reason for the eastward-delay carve-out in `track.js`,
// held daylength fixed too and had never been rerun. This reruns it, against `engine/model.js` as shipped.
//
// Method, following H7: square-wave light (L lux awake, dark asleep), 50 days to entrain, abrupt shift of
// the whole schedule, 40 days of follow-up, adapted = the body-clock low within TOL of its new steady state
// and staying there.
//
// TWO DEFINITIONS, AND THEY DISAGREE. This is the main result of the script, so read it before the tables.
// "Adapted" can mean either of two things, and the model answers them differently:
//   [A] the low point reaches its OLD phase, shifted by the trip  (old_phase - shift)
//   [B] the low point reaches the phase this NEW schedule settles at, found by entraining to it separately
// They differ because the model settles at a slightly different phase angle under a shifted schedule: the
// sleep term keys off absolute clock hour, so moving the schedule round the clock moves the steady state.
// Under [A] a westward 6-zone case often never settles at all -- the clock converges to about 1 h off and
// sits there for ever, which reads as "never adapts" but is not.
//
// On H7's own fixture the two give OPPOSITE answers: at 12 h awake, period 24.2 and 100 lux, ten zones is
// east 19.7 / west 16.5 under [A] (east worse, matching H7's reported 21 against 18) and east 12.7 /
// west 16.5 under [B] (west worse). H7 therefore used something close to [A].
//
// SETTLED 27 Dec: [B] is the project's definition for any claim about how fast a MODEL re-entrains.
// Reason: such a claim answers "how long until the clock is back in its normal relationship with the
// schedule", and that is what [B] measures. [A] conflates re-entrainment with a change in phase angle, and
// reports "never adapts" for a clock that has in fact converged and then sat still. Both tables are still
// printed, because [A] is what H7 used and its numbers are quoted in the docs.
//
// This does NOT change the engine. `track.js`'s `targetLocalH` is a CLINICAL target -- where the low should
// sit relative to the traveller's own wake time, in local hours -- not a model-convergence target, and it
// is the right one for placing advice. The definition settled here governs measurement scripts and any
// east-versus-west statement in the docs.

import { DEFAULTS, DEFAULT_STATE, integrate, cbtMarkers } from '../engine/model.js';

const DT = 0.25, WAKE = 7, EQ_D = 50, FOLLOW_D = 40, TOL = 0.5;
const wrap24 = (x) => ((x % 24) + 24) % 24;
const wrap12 = (x) => ((x + 12) % 24 + 24) % 24 - 12;

// Square-wave schedule: awake `dayH` hours from `wakeH`, lit at `lux`; dark and asleep otherwise.
const sampler = (wakeH, dayH, lux) => (_i, t) => {
  const h = wrap24(t - wakeH);
  return h < dayH ? [lux, 1] : [0, 0];
};

function entrain(P, wakeH, dayH, lux) {
  const n = Math.round((EQ_D * 24) / DT);
  const tr = integrate(P, DEFAULT_STATE, 0, n, DT, sampler(wakeH, dayH, lux));
  const marks = cbtMarkers(P, tr);
  if (!marks.length) return null;
  return { state: tr.states[n], t0: EQ_D * 24, cbtHour: wrap24(marks.at(-1)) };
}

// Days until the low point settles within TOL of the new schedule's own steady state and stays there.
function daysToAdapt(P, start, wakeH, dayH, lux, shiftH) {
  const newWake = wrap24(wakeH - shiftH);
  const settled = entrain(P, newWake, dayH, lux);          // definition [B]'s target
  const n = Math.round((FOLLOW_D * 24) / DT);
  const tr = integrate(P, start.state, start.t0, n, DT, sampler(newWake, dayH, lux));
  const marks = cbtMarkers(P, tr).filter((h) => h >= start.t0);
  const reach = (target) => {
    if (target == null) return null;
    for (let i = 0; i < marks.length; i++) {
      if (marks.slice(i).every((m) => Math.abs(wrap12(wrap24(m) - target)) <= TOL)) {
        return +((marks[i] - start.t0) / 24).toFixed(1);
      }
    }
    return null;                                   // never settled inside the window
  };
  return { a: reach(wrap24(start.cbtHour - shiftH)), b: reach(settled ? settled.cbtHour : null) };
}


const LUXES = process.argv.slice(2).map(Number).filter((x) => x > 0);
const luxes = LUXES.length ? LUXES : [100, 500, 1000];
const DAYS = [8, 10, 12, 14, 16];
const TAUS = [24.0, 24.2, 24.5];
const ZONES = [6, 10];
const fmt = (d) => (d == null ? ' none' : String(d).padStart(5));

function row(taux, dayH, lux) {
  const P = { ...DEFAULTS, taux };
  const st = entrain(P, WAKE, dayH, lux);
  if (!st) return null;
  const out = {};
  for (const z of ZONES) {
    out[z] = { east: daysToAdapt(P, st, WAKE, dayH, lux, z), west: daysToAdapt(P, st, WAKE, dayH, lux, -z) };
  }
  return out;
}

const worse = (e, w) => (e == null || w == null ? (e == null && w == null ? '  both none' : e == null ? ' EAST never' : ' west never')
  : Math.abs(e - w) < 0.05 ? '       equal' : e > w ? '  EAST (pub)' : '        west');

// ---- H7's fixture, first ----
const fx = row(24.2, 12, 100);
for (const def of ['a', 'b']) {
  const o6 = fx?.[6], o10 = fx?.[10];
  console.log(`\nH7 fixture, definition [${def.toUpperCase()}] (12 h awake, period 24.2, 100 lux):` +
    ` 6 zones east ${fmt(o6?.east[def])} west ${fmt(o6?.west[def])}${worse(o6?.east[def], o6?.west[def])}` +
    ` | 10 zones east ${fmt(o10?.east[def])} west ${fmt(o10?.west[def])}${worse(o10?.east[def], o10?.west[def])}`);
}
console.log('  H7 reported 21 against 18 at ten zones, east worse. Definition [A] matches it; [B] reverses it.');

for (const lux of luxes) {
  for (const def of ['a', 'b']) {
    console.log(`\n=== ${lux} lux awake -- definition [${def.toUpperCase()}] ${def === 'a' ? '(old phase, shifted)' : '(new schedule steady state)'} ===`);
    console.log('  period  awake |  6 zones: east  west   worse       |  10 zones: east  west   worse');
    for (const taux of TAUS) {
      for (const dayH of DAYS) {
        const r = row(taux, dayH, lux);
        if (!r) { console.log(`  ${taux.toFixed(1)}    ${String(dayH).padStart(2)} h  | did not entrain`); continue; }
        console.log(`  ${taux.toFixed(1)}    ${String(dayH).padStart(2)} h  |${fmt(r[6].east[def])} ${fmt(r[6].west[def])} ${worse(r[6].east[def], r[6].west[def])}  |${fmt(r[10].east[def])} ${fmt(r[10].west[def])} ${worse(r[10].east[def], r[10].west[def])}`);
      }
    }
  }
}
console.log('');
