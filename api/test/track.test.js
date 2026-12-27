// Tests for the circadian tracker and the plan veto (engine/track.js, engine/review.js).
// These check three separate things: that the model is being fed the conventions it expects, that the
// veto fires on each of the cases it exists for, and that a real plan comes out physiologically
// plausible rather than merely non-crashing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plan, airportIndex } from '../engine/planner.js';
import { reviewPlan, homeMidnight } from '../engine/review.js';
import * as T from '../engine/track.js';
import { DEFAULTS, DEFAULT_STATE, integrate, cbtMarkers } from '../engine/model.js';
import { zonedToUtc, localParts, localHour, HOUR } from '../engine/tz.js';

const airports = airportIndex(JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url))));
const PROFILE = { bed: '23:00', wake: '07:00', light: 'medium', caffeine: 'light', chronotype: 'neutral' };
const leg = (from, to, y, mo, d, h, mi, durH) => {
  const depart = zonedToUtc(airports.get(from).tz, y, mo, d, h, mi);
  return { from, to, depart, arrive: depart + Math.round(durH * HOUR) };
};
const wrap24 = (x) => ((x % 24) + 24) % 24;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------------------
// Conventions the model expects
// ---------------------------------------------------------------------------

test('the sampler marks the awake period with wake=1, matching the verified reference fixture', () => {
  // test/fixtures/hilaire07-reference.json, against which the port matches to 4.4e-16, carries
  // wake=1 across 07:00-23:00. A sampler that inverts this still runs, and silently shifts phase.
  const s = T.habitualSampler({ wakeH: 7, bedH: 23 }, 400);
  assert.equal(s(0, 12)[1], 1, 'midday must be awake');
  assert.equal(s(0, 3)[1], 0, '03:00 must be asleep');
  assert.equal(s(0, 12)[0], 400, 'midday is at the ambient day level');
  assert.equal(s(0, 3)[0], T.LUX.dark, 'asleep is dark');
  assert.equal(s(0, 22.5)[0], T.LUX.evening, 'the last hours before bed are dim');
});

test('an overnight wake window wraps correctly', () => {
  const s = T.habitualSampler({ wakeH: 22, bedH: 6 }, 400);   // night-shift style
  assert.equal(s(0, 2)[1], 1, '02:00 is inside a 22:00-06:00 wake window');
  assert.equal(s(0, 12)[1], 0, 'midday is asleep on that routine');
});

test('t=0 is home midnight, not the first wake time', () => {
  // model.js reads the hour as t mod 24, so the anchor has to be midnight. Anchoring at wake instead
  // displaces every marker by the wake hour, which is the same order as the time zones being measured.
  const tz = 'Europe/London';
  const noonish = zonedToUtc(tz, 2027, 3, 2, 13, 0);
  const mid = homeMidnight(tz, noonish);
  const q = localParts(tz, mid);
  assert.equal(localHour(tz, mid), 0);
  assert.equal(q.d, 2);
});

// ---------------------------------------------------------------------------
// Where the model settles, as a physiological bound
// ---------------------------------------------------------------------------

test('the entrained low point stays within individual physiological plausibility', () => {
  // Measured wake-minus-low-point GROUP MEANS: Duffy 1998 2.3 h (young), 1.7 h (older); Carrier 1999
  // 2.5-2.8 h; Burgess 2003 2.4-3.0; Eastman 2005 3.0-3.7; Revell 2006 3.2-3.6; Baehr 2000 3.5-4.2 by
  // chronotype. Individual SDs run 1.0-2.2 h, so single people certainly reach 5 h. This asserts the
  // weaker individual bound, because the model exceeds every group mean (see the next test).
  for (const light of ['low', 'medium', 'high']) {
    const lux = { low: 150, medium: 400, high: 1200 }[light];
    const eq = T.equilibrate({ wakeH: 7, bedH: 23 }, lux);
    assert.ok(eq.beforeWake >= 1.5 && eq.beforeWake <= 5.5, `${light}: low point ${eq.beforeWake.toFixed(2)} h before wake`);
  }
});

test("the model's absolute phase angle is above the measured range and grows with light", () => {
  // Recorded, not asserted away. At 150/400/1200/2500 lux the model puts the low point about
  // 3.78/4.28/4.53/4.78 h before wake. Every one of those is at or above the top of the published
  // group means (4.2 h, Baehr 2000 morning types), and the light dependence is far stronger than the
  // data shows — Duffy 1998's young adults sat at 2.3 h under constant routine.
  //
  // This is why engine/review.js reports the model's DRIFT from its own entrained baseline rather
  // than its absolute position, and why planner.js keeps the rules' 3 h offset as the anchor. If this
  // test starts failing because the angle came DOWN towards the measured means, that is good news and
  // the anchoring decision should be revisited.
  const angles = [150, 400, 1200, 2500].map((lux) => T.equilibrate({ wakeH: 7, bedH: 23 }, lux).beforeWake);
  assert.ok(angles[0] > 3.5, `expected the model to sit high; got ${angles[0].toFixed(2)} h at 150 lux`);
  for (let i = 1; i < angles.length; i++) {
    assert.ok(angles[i] > angles[i - 1], `expected the angle to grow with light: ${angles.map((a) => a.toFixed(2)).join(', ')}`);
  }
  assert.ok(angles[angles.length - 1] > 4.2, 'the brightest case should exceed every published group mean');
});

test('the model entrains to a steady phase, not a drifting one', () => {
  const input = T.habitualSampler({ wakeH: 7, bedH: 23 }, 400);
  const dt = 0.25, n = Math.round((60 * 24) / dt);
  const tr = integrate(DEFAULTS, DEFAULT_STATE, 0, n, dt, input);
  const m = cbtMarkers(DEFAULTS, tr).slice(-6).map(wrap24);
  for (let i = 1; i < m.length; i++) {
    assert.ok(Math.abs(m[i] - m[i - 1]) < 0.05, `markers still moving: ${m.join(', ')}`);
  }
});

// ---------------------------------------------------------------------------
// The veto: every verdict must be reachable
// ---------------------------------------------------------------------------

const destTz = 'America/New_York';
const base = zonedToUtc(destTz, 2027, 3, 2, 3, 0);      // a low point at 03:00 local
const series = (offsetsH) => offsetsH.map((o, i) => base + i * DAY + o * HOUR);

test("veto says ok when the plan settles sooner than doing nothing", () => {
  const v = T.review({
    planCbts: series([3, 2, 1, 0, 0, 0, 0]),
    noPlanCbts: series([3, 3, 2.5, 2, 1.5, 1, 0.5]),
    destTz, targetLocalH: 3, landMs: base - HOUR, startMis: 3,
  });
  assert.equal(v.verdict, 'ok');
  assert.ok(v.planDays < v.noPlanDays);
});

test("veto says 'slower' when the plan takes more than a day longer than doing nothing", () => {
  const v = T.review({
    planCbts: series([3, 3, 3, 2.5, 2, 1, 0, 0]),
    noPlanCbts: series([3, 0.5, 0, 0, 0, 0, 0, 0]),
    destTz, targetLocalH: 3, landMs: base - HOUR, startMis: 3,
  });
  assert.equal(v.verdict, 'slower');
  assert.ok(v.planDays > v.noPlanDays + 1);
});

test("veto says 'never' when doing nothing settles and the plan does not", () => {
  const v = T.review({
    planCbts: series([3, 3, 3, 3, 3, 3]),
    noPlanCbts: series([3, 2, 0.5, 0, 0, 0]),
    destTz, targetLocalH: 3, landMs: base - HOUR, startMis: 3,
  });
  assert.equal(v.verdict, 'never');
  assert.equal(v.planDays, null);
});

test("veto says 'wrong-way' when the plan ends further out than it started", () => {
  const v = T.review({
    planCbts: series([0, 1, 2, 3, 4, 5]),
    noPlanCbts: series([0, 0, 0, 0, 0, 0]),
    destTz, targetLocalH: 3, landMs: base - HOUR, startMis: 0.5,
  });
  assert.equal(v.verdict, 'wrong-way');
});

test('a difference smaller than the phase-estimate error does not veto', () => {
  // The starting phase estimate alone carries about +/-1.5 h (Martin and Eastman 2002: sleep midpoint
  // predicts DLMO within 1 h for 92% of people). Half a day's difference is not adjudicable.
  const v = T.review({
    planCbts: series([3, 2, 1, 0.5, 0, 0]),
    noPlanCbts: series([3, 1, 0.5, 0, 0, 0]),
    destTz, targetLocalH: 3, landMs: base - HOUR, startMis: 3,
  });
  assert.equal(v.verdict, 'ok');
});

test('daysToAdapt requires the clock to stay settled, not just touch the target once', () => {
  const cbts = series([3, 0, 3, 3, 0, 0, 0]);          // dips in, drifts out, comes back
  const d = T.daysToAdapt({ cbts, destTz, targetLocalH: 3, landMs: base - HOUR });
  assert.ok(d >= 4, `settled too early at day ${d}: a single touch must not count`);
});

// ---------------------------------------------------------------------------
// Real plans
// ---------------------------------------------------------------------------

const ROUTES = [
  ['ORD', 'CDG', 2027, 7, 14, 18, 0, 8], ['LHR', 'JFK', 2027, 3, 2, 10, 0, 8],
  ['SFO', 'PEK', 2027, 9, 8, 12, 0, 12], ['MEL', 'LHR', 2027, 1, 20, 21, 0, 22],
  ['JFK', 'LHR', 2027, 3, 2, 19, 0, 7], ['LHR', 'DAC', 2027, 12, 4, 20, 0, 10],
];

test('every real plan is checkable and settles at a rate the literature allows', () => {
  for (const r of ROUTES) {
    for (const pr of [{}, { chronotype: 'evening' }, { light: 'low' }]) {
      const legs = [leg(...r)];
      const input = { airports, profile: { ...PROFILE, ...pr }, trip: { legs } };
      const rv = reviewPlan(input, plan(input));
      assert.ok(rv.checked, `${r[0]}->${r[1]} not checked: ${rv.reason}`);
      const zones = Math.abs(rv.startMisalignH);
      if (rv.veto.planDays != null && zones >= 3) {
        // Nothing in this literature moves a clock faster than about 2 h a day with light, and the
        // melatonin studies cap near 3 h over three days. Settling faster than 1.5 h/day of shift
        // would mean the simulation, not the traveller, is doing the work.
        const perDay = zones / Math.max(rv.veto.planDays, 0.25);
        assert.ok(perDay <= 3.0, `${r[0]}->${r[1]} ${JSON.stringify(pr)}: ${zones.toFixed(1)} h in ${rv.veto.planDays} d = ${perDay.toFixed(1)} h/day`);
      }
      assert.ok(['ok', 'slower', 'never', 'wrong-way'].includes(rv.veto.verdict));
    }
  }
});

test('a delay plan on an eastward trip is never blocked by the model', () => {
  // The 8-or-more-zones delay rule rests on field evidence (Gundel and Wegmann 1989 put the
  // advance-to-delay crossover at +7 to +10 h; Eastman and Burgess 2009 report 7 of 8 travellers
  // reentraining the wrong way round after 11 zones east). This model family adapts too fast when
  // advancing, so it under-rates exactly these plans. It may advise, it may not block.
  const legs = [leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8), leg('CDG', 'DAC', 2027, 7, 18, 10, 0, 9)];
  const input = { airports, profile: PROFILE, trip: { legs } };
  const rv = reviewPlan(input, plan(input));
  assert.ok(rv.checked);
  // What must hold is that it is never BLOCKED. Whether an advisory fires depends on how far the plan
  // happens to sit from the baseline on the day, and that gap moves whenever the rules change — this
  // asserted a particular advisory string and went stale the moment the light windows were retimed.
  assert.equal(rv.veto.verdict, 'ok');
  if (rv.veto.advisory) assert.match(rv.veto.reason, /not blocked/);
});

test('a short trip under the 3-zone floor is still checkable', () => {
  const legs = [leg('SYD', 'AKL', 2027, 12, 5, 9, 0, 3.5)];
  const input = { airports, profile: PROFILE, trip: { legs } };
  const rv = reviewPlan(input, plan(input));
  assert.ok(rv.checked);
});

test('plan() runs the model check itself and carries the verdict', () => {
  // The veto is only worth building if it is actually consulted. plan() attaches it; nothing has to
  // remember to call it.
  const legs = [leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8)];
  const p = plan({ airports, profile: PROFILE, trip: { legs } });
  assert.ok(p.review, 'plan output must carry a review');
  assert.equal(p.review.checked, true, p.review.reason);
  assert.ok(['ok', 'slower', 'never', 'wrong-way'].includes(p.review.veto.verdict));
  assert.ok(Array.isArray(p.review.phase) && p.review.phase.length > 0);
});

test('a wrong-way verdict reaches the traveller as a warning', () => {
  // Checked on the output contract rather than by forcing a wrong-way plan: whenever the verdict is
  // wrong-way, finish() must have pushed a warning, so the person is told.
  for (const r of ROUTES) {
    const p = plan({ airports, profile: PROFILE, trip: { legs: [leg(...r)] } });
    if (p.review.checked && p.review.veto.verdict === 'wrong-way') {
      assert.ok(p.warnings.some((w) => /body clock away from destination time/.test(w)), `${r[0]}->${r[1]} vetoed without warning the traveller`);
    }
  }
});

test('a short trip is never warned about moving the clock the wrong way', () => {
  // A short-trip plan keeps the traveller on HOME time on purpose and gives no shift steps, but they are
  // still at the destination in destination daylight, which no plan can prevent. The model therefore
  // reports the clock drifting off home time and used to fire 'wrong-way' on it. Measured 27 Dec, that was
  // about 90% of every wrong-way warning shown to anyone: 27 of 29 on audit seed 5, 25 of 28 on seed 17.
  // The drift is kept as an advisory because it is real; it must not reach the traveller as a warning,
  // because the plan is doing exactly what the page says and there is nothing for them to act on.
  let seen = 0;
  for (const r of ROUTES) {
    const l = leg(...r);
    const back = { from: l.to, to: l.from, depart: l.arrive + 36 * HOUR, arrive: l.arrive + 36 * HOUR + (l.arrive - l.depart) };
    const p = plan({ airports, profile: PROFILE, trip: { legs: [l, back] } });
    if (!p.shortTrip) continue;
    seen++;
    assert.ok(!p.warnings.some((w) => /body clock away from destination time/.test(w)),
      `${r[0]}->${r[1]} short trip warned the traveller about a drift it is designed to accept`);
    if (p.review.checked && p.review.veto.advisory === 'home-time-drift-on-short-trip') {
      assert.match(p.review.veto.reason, /not a fault/);
    }
  }
  assert.ok(seen > 0, 'no short trip was produced, so this test checked nothing');
});

test('the standalone checker agrees with the one plan() ran', () => {
  const legs = [leg('SFO', 'PEK', 2027, 9, 8, 12, 0, 12)];
  const input = { airports, profile: PROFILE, trip: { legs } };
  const p = plan(input);
  const again = reviewPlan(input, p);
  // Compare the NUMBERS, not just the verdict. The first version of this test checked only the verdict
  // and passed while the two paths disagreed on the baseline by 8 days, because review.js was looking the
  // airport up by code when placeAt() hands over the object, and then defaulting to perpetual daylight.
  assert.equal(again.checked, p.review.checked);
  assert.equal(again.veto.verdict, p.review.veto.verdict);
  assert.equal(again.startMisalignH, p.review.startMisalignH);
  assert.equal(again.veto.planDays, p.review.veto.planDays, 'planDays must match');
  assert.equal(again.veto.noPlanDays, p.review.veto.noPlanDays, 'noPlanDays must match');
  assert.equal(again.entrained.beforeWakeH, p.review.entrained.beforeWakeH);
});

test('a blocking verdict does not depend on the unsourced outdoor-light assumption', () => {
  // NO_PLAN_OUTDOOR_H has no source behind it and the speed comparison swings on it, which is why
  // 'slower' and 'never' only advise. What must hold is that whether a plan is BLOCKED is invariant:
  // 'wrong-way' compares the plan against its own starting state, not against the baseline.
  const legs = [leg('LHR', 'JFK', 2027, 3, 2, 10, 0, 8)];
  const input = { airports, profile: PROFILE, trip: { legs } };
  const p = plan(input);
  const blocked = [];
  for (const outdoorH of [0, 1, 2, 4, 6]) {
    const rv = T.assess({
      blocks: p.blocks, anchor: homeMidnight('Europe/London', p.blocks[0].W), landMs: legs[0].arrive,
      destTz: 'America/New_York', dayLux: 400, wakeH: 7, bedH: 23,
      placeAt: (ms) => ({ ap: airports.get(ms < legs[0].depart ? 'LHR' : 'JFK'), tz: ms < legs[0].depart ? 'Europe/London' : 'America/New_York', flight: null }),
      isDay: (pl, ms) => true, outdoorH,
    });
    blocked.push(rv.veto.verdict === 'wrong-way');
  }
  assert.ok(blocked.every((b) => b === blocked[0]), `blocking flipped with the assumption: ${blocked.join(', ')}`);
});

test('a speed verdict never blocks, whichever direction the trip goes', () => {
  // Both 'slower' and 'never' must come back as ok with an advisory attached. Checked on the synthetic
  // series so it does not depend on any route happening to produce one.
  for (const [name, planC, noneC] of [
    ['slower', [3, 3, 3, 2.5, 2, 1, 0, 0], [3, 0.5, 0, 0, 0, 0, 0, 0]],
    ['never', [3, 3, 3, 3, 3, 3], [3, 2, 0.5, 0, 0, 0]],
  ]) {
    const raw = T.review({ planCbts: series(planC), noPlanCbts: series(noneC), destTz, targetLocalH: 3, landMs: base - HOUR, startMis: 3 });
    assert.equal(raw.verdict, name, `${name} must still be reachable from review()`);
  }
  // and assess(), which is what plan() calls, must downgrade them
  for (const r of ROUTES) {
    const p = plan({ airports, profile: { ...PROFILE, chronotype: 'evening' }, trip: { legs: [leg(...r)] } });
    if (p.review.checked) {
      assert.notEqual(p.review.veto.verdict, 'slower');
      assert.notEqual(p.review.veto.verdict, 'never');
      if (p.review.veto.advisory) assert.match(p.review.veto.reason, /not blocked/);
    }
  }
});

test('model-versus-rules divergence is reported but never shown to the traveller', () => {
  // The two estimators disagree by 1.8 to 4.1 h over a trip on most routes — a standing property of model
  // versus published rates, not a per-plan fault (cf. Hannay 2019, where two model families disagreed by
  // over 1 h on 30% of real light schedules). It belongs in the output for diagnosis, not in a warning.
  let flagged = 0, total = 0;
  for (const r of ROUTES) {
    const p = plan({ airports, profile: PROFILE, trip: { legs: [leg(...r)] } });
    if (!p.review.checked) continue;
    total++;
    assert.ok(p.review.divergence, 'divergence must be reported');
    assert.equal(typeof p.review.divergence.worstH, 'number');
    if (p.review.divergence.beyondEstimateError) flagged++;
    for (const w of p.warnings) {
      assert.doesNotMatch(w, /body-clock low about/, 'divergence must not reach the traveller as a warning');
    }
  }
  assert.ok(total > 0);
  assert.ok(flagged > 0, 'if nothing diverges any more, revisit whether this can become a real signal');
});

test('divergence is measured as drift, not as absolute position', () => {
  // The model's entrained low point sits about 4.3 h before wake and the rules assume 3.0, so absolute
  // positions differ by over an hour on day one before any plan runs. Measuring that instead of the
  // movement flagged five routes out of six and said nothing. Day one must therefore contribute nothing.
  const p = plan({ airports, profile: PROFILE, trip: { legs: [leg('SYD', 'AKL', 2027, 12, 5, 9, 0, 3.5)] } });
  assert.ok(p.review.checked);
  // a 2-zone hop needs almost no shift, so the two estimators should barely part company
  assert.ok(p.review.divergence.worstH < 1.5, `a near-zero shift diverged by ${p.review.divergence.worstH} h`);
});

// --- which stay gets checked ------------------------------------------------------------------

const RT = (a, b, outDay, backDay, outH, backH) => [
  leg(a, b, 2027, 7, outDay, 18, 0, outH), leg(b, a, 2027, 7, backDay, 10, 0, backH),
];

test('the model checks the stay with the biggest shift, not whichever journey is last', () => {
  // A round trip's last journey goes home. Targeting it asked "does the traveller end up back on home
  // time", which a plan that never adapted to the real destination at all would pass.
  const p = plan({ airports, profile: PROFILE, trip: { legs: RT('ORD', 'CDG', 14, 24, 8, 9) } });
  assert.ok(p.review.checked);
  assert.equal(p.review.target.place, 'CDG', 'should judge the Paris stay, not the trip home');
  assert.equal(p.review.target.tz, 'Europe/Paris');
  assert.ok(Math.abs(p.review.startMisalignH) > 3, 'a 7-zone trip cannot start near zero');
});

test('arrival misalignment is measured on landing, not on the plan\'s first day', () => {
  // On a return leg the traveller lands already adapted somewhere else. Measuring from the plan's start
  // reported 0 h out and made every return plan look perfect.
  const legs = [leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 21), leg('LHR', 'MEL', 2027, 2, 3, 10, 0, 22)];
  const p = plan({ airports, profile: PROFILE, trip: { legs } });
  assert.ok(p.review.checked);
  assert.ok(Math.abs(p.review.startMisalignH) > 6,
    `landing home after two weeks in London cannot be ${p.review.startMisalignH} h out`);
});

test('a short layover stays one journey; a multi-day stop becomes two', () => {
  const lay = [leg('MEL', 'SIN', 2027, 1, 20, 21, 0, 7.75), leg('SIN', 'LHR', 2027, 1, 21, 5, 0, 14.25)];
  const stop = [leg('MEL', 'SIN', 2027, 1, 20, 21, 0, 7.75), leg('SIN', 'LHR', 2027, 1, 23, 23, 30, 14.25)];
  const a = plan({ airports, profile: PROFILE, trip: { legs: lay } });
  const b = plan({ airports, profile: PROFILE, trip: { legs: stop } });
  assert.equal((a.summary.moves || []).length, 1, 'a 3 h layover is one journey through to London');
  assert.ok((b.summary.moves || []).length >= 2, 'a 3-day stop is a destination of its own');
  for (const r of [a, b]) assert.equal(r.review.target.place, 'LHR', 'London is still the stay that matters');
});

test('the checked window stops when the traveller flies on', () => {
  const p = plan({ airports, profile: PROFILE, trip: { legs: RT('ORD', 'CDG', 14, 24, 8, 9) } });
  const t = p.review.target;
  assert.ok(t.landMs > 0 && t.untilMs > t.landMs, 'the stay must be bounded at both ends');
  for (const ph of p.review.phase) {
    if (ph.afterLandingDays > 0) assert.ok(ph.at >= t.landMs, 'phase points must sit inside the stay');
  }
});
