// The traveller's own choice of direction on a MARGINAL journey, and the evidence that bounds it.
//
// Why this file exists: at the advance/delay line both directions are supported, and only the traveller
// knows which schedule fits their week. These tests pin three things a later change has to confront:
//   1. with no choice made, the plan is exactly what the published rules say (the default never moves);
//   2. a chosen advance past Gundel and Wegmann's critical band is REFUSED, not obeyed (the S4 lesson);
//   3. the day counts for both ways round are reported, because they are not always equal.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plan, planAlternatives, airportIndex } from '../engine/planner.js';
import { directionFor, CRITICAL_SHIFT_H, FORCED_ADVANCE_MAX_H, MARGINAL_BOUNDARY_H, ADVANCE_UP_TO_ZONES, breakEvenHours, RATES } from '../engine/rates.js';
import { zonedToUtc, HOUR } from '../engine/tz.js';

const airports = airportIndex(JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url))));
const leg = (from, to, y, mo, d, h, mi, durH) => {
  const depart = zonedToUtc(airports.get(from).tz, y, mo, d, h, mi);
  return { from, to, depart, arrive: depart + Math.round(durH * HOUR) };
};
const PROFILE = { bed: '23:30', wake: '07:30', light: 'medium', caffeine: 'none', chronotype: 'morning',
  maxAdvance: 0.5, maxDelay: 2, melatonin: true, earliestAlarm: '05:30', latestBed: '01:00', workStart: '09:00', workEnd: '17:30' };
// The audit's trip #388 (seed 17), copied exactly from the generator rather than rebuilt by hand:
// DEL>JFK, a 120 h stay, then JFK>DEL. Its homecoming residual lands on the 8 h line, which is why this
// is the one trip in 1,000 whose direction a 1.5 h phase error can reverse
// (scripts/phase-sensitivity.mjs, `TRIP=388 node scripts/phase-sensitivity.mjs 500 17`).
const TRIP388 = () => ([
  { from: 'DEL', to: 'JFK', depart: 1799833500000, arrive: 1799895041517 },
  { from: 'JFK', to: 'DEL', depart: 1800327041517, arrive: 1800388583034 },
]);

test('directionFor with no force is the published rule, untouched', () => {
  for (let e = 0.5; e < 24; e += 0.5) {
    const d = directionFor(e, 'neutral', null, null);
    assert.equal(d.dir, e < ADVANCE_UP_TO_ZONES + 1 ? 'advance' : 'delay', `east ${e}`);
    assert.equal(d.forced, false, `east ${e} must not be marked chosen`);
  }
  // and the boundary is still exactly the break-even of the published rates
  assert.equal(breakEvenHours(RATES.advance.slow, RATES.delay.fast), ADVANCE_UP_TO_ZONES + 1);
});

test('a chosen direction flips a marginal journey and is marked as the traveller\'s', () => {
  const base = plan({ airports, profile: PROFILE, trip: { legs: TRIP388(), startEarlyDays: 0 } });
  const home = base.summary.moves.find((m) => m.to === 'DEL');
  assert.ok(home.marginal, 'trip 388 homecoming should be marginal');
  assert.equal(home.dir, 'advance');
  assert.equal(home.chosen, false);

  const alt = plan({ airports, profile: PROFILE, trip: { legs: TRIP388(), startEarlyDays: 0, chooseDirection: { [home.journey]: 'delay' } } });
  const altHome = alt.summary.moves.find((m) => m.to === 'DEL');
  assert.equal(altHome.dir, 'delay');
  assert.equal(altHome.chosen, true);
  assert.match(altHome.rule, /-chosen$/);
  // the OUTBOUND journey is untouched: only the journey asked about changes
  assert.deepEqual(
    base.summary.moves.filter((m) => m.to === 'JFK').map((m) => [m.dir, m.hours]),
    alt.summary.moves.filter((m) => m.to === 'JFK').map((m) => [m.dir, m.hours]));
});

test('an advance past the critical band is refused, not obeyed', () => {
  // Gundel and Wegmann 1989 put critical abrupt advance shifts at +7 to +10 h; past that the delay
  // response is the norm (Takahashi, via Eastman and Burgess 2009). A choice cannot override the evidence.
  assert.deepEqual(CRITICAL_SHIFT_H, [7, 10]);
  assert.equal(FORCED_ADVANCE_MAX_H, CRITICAL_SHIFT_H[1]);
  const over = directionFor(11.5, 'neutral', null, 'advance');
  assert.equal(over.dir, 'delay', 'an 11.5 h advance must not be offered');
  assert.equal(over.refused, true);
  const ok = directionFor(9, 'neutral', null, 'advance');
  assert.equal(ok.dir, 'advance');
  assert.equal(ok.refused, false);
  assert.equal(ok.critical, true, '9 h east is inside the critical band and must say so');
});

test('planAlternatives offers the other way round with the days for both', () => {
  const { base, alternatives } = planAlternatives({ airports, profile: PROFILE, trip: { legs: TRIP388(), startEarlyDays: 0 } });
  const a = alternatives.find((x) => x.to === 'DEL');
  assert.ok(a, 'the marginal homecoming should get an alternative');
  assert.equal(a.from, 'advance');
  assert.equal(a.dir, 'delay');
  assert.ok(a.critical, 'this one sits in the 7 to 10 h band');
  assert.ok(a.days > 0 && a.baseDays > 0, 'both day counts are reported');
  assert.notEqual(a.days, a.baseDays, 'for this traveller the two ways round are NOT equal in days');
  // the alternative is a whole re-plan, not a relabelled default
  assert.notDeepEqual(base.blocks.map((b) => b.c1), a.plan.blocks.map((b) => b.c1));
  // and nothing is offered for a journey the rules do not call marginal
  for (const alt of alternatives) {
    const m = base.summary.moves.find((x) => x.journey === alt.journey);
    assert.ok(Math.abs(m.boundaryGapH) <= MARGINAL_BOUNDARY_H, 'only marginal journeys get an alternative');
  }
});

test('with no marginal journey there is nothing to choose', () => {
  // SYD to MEL: no zones to speak of, so no direction decision at all.
  const { alternatives } = planAlternatives({ airports, profile: PROFILE, trip: { legs: [leg('SYD', 'MEL', 2027, 6, 10, 9, 0, 1.5)], startEarlyDays: 0 } });
  assert.equal(alternatives.length, 0);
});

// ---- the saved shape ----
import { normaliseTrip } from '../src/validate.js';

const BODY = (extra) => ({ name: 'T', data: { legs: [{ from: 'DEL', to: 'JFK', depart: 1799833500000, arrive: 1799895041517 }],
  startEarlyDays: 0, shortTrip: false, ...extra } });

test('chooseDirection survives a save, and nothing else does', () => {
  // The choice has to persist, because the plan is rebuilt from the saved trip every time the page opens.
  assert.deepEqual(normaliseTrip(BODY({ chooseDirection: { 1: 'delay' } })).data.chooseDirection, { 1: 'delay' });
  assert.equal(normaliseTrip(BODY({})).data.chooseDirection, undefined);
  assert.equal(normaliseTrip(BODY({ chooseDirection: {} })).data.chooseDirection, undefined);
  for (const bad of [{ 1: 'sideways' }, { 1: true }, { x: 'delay' }, { 1: 'advance', 2: 'advance', 3: 'advance', 4: 'advance', 5: 'advance', 6: 'advance', 7: 'advance', 8: 'advance', 9: 'advance' }, [], 'delay', 7]) {
    assert.throws(() => normaliseTrip(BODY({ chooseDirection: bad })), (e) => e.code === 'invalid', `accepted ${JSON.stringify(bad)}`);
  }
});

test('the wrong-way warning never tells someone to start earlier when they already are', () => {
  // Checked over the audit's own wrong-way cases on 27 Dec: raising "start shifting early" cleared the
  // verdict on 3 of 5 and on a 4th only at 4 days, but the 5th was ALREADY at 4, the maximum. A warning
  // that tells that traveller to start earlier is advice they have already taken as far as the app allows.
  const legs = TRIP388();
  for (const startEarlyDays of [0, 2, 3, 4]) {
    const p = plan({ airports, profile: PROFILE, trip: { legs, startEarlyDays } });
    const w = p.warnings.find((x) => /long way round/.test(x));
    if (!w) continue;
    if (startEarlyDays === 4) {
      assert.match(w, /already starting as early as the plan allows/);
      assert.ok(!/start shifting early/.test(w), 'told a traveller at the maximum to start earlier');
    } else {
      assert.match(w, /start shifting early/);
    }
  }
});
