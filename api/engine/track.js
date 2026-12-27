// Carries the circadian model (model.js) forward over the light and dark a finished plan actually
// creates, so the plan can be checked against where the body clock really ends up.
//
// The model does NOT choose direction, rate, windows or dates. rates.js and planner.js do that, from
// published guidance, capped at published rates. The model has exactly two jobs here:
//   1. report where the body-clock low point lands under the plan, so advice can be placed against a
//      tracked phase instead of a fixed offset from habitual wake, and
//   2. feed the veto: a plan that moves the clock the wrong way, or is slower than doing nothing,
//      does not ship.
//
// Why the model never picks direction. Three independent findings say this model family adapts faster
// when advancing, against everything the travel literature reports: Clockblock says so in its own
// Known Limitations, our St Hilaire 2007 test found it on 17 Dec, and our Forger99 test found it on
// 23 Dec (the published direction appeared only at a 24.5 h period with dim daytime light).
//
// CORRECTION, 25 Dec, recorded in claude/research-source-log-2026-12-23.md section H7, and not carried
// into this comment until 27 Dec: the Forger99 finding was WRONG. That sweep varied period and light level
// but held daylength fixed at 16 h awake -- the one setting where a 24.2 h period flips. Rerun with
// daylength varied, the model reproduces the published direction (east worse) at realistic settings, and
// the 24.5 h result is what Lu et al. 2016 reports, not the consensus. H8 withdraws the argument that "a
// search optimises confidently against an objective that is wrong about direction". Hannay et al. 2019,
// read 27 Dec, agrees: it finds the east-west asymmetry at a measured period of about 24.2 h.
//
// RERUN, 27 Dec, `scripts/daylength-asymmetry.mjs`, closing H8's open item. H7 concerned Forger99 at
// 100 lux; this model is St Hilaire 2007, and the two do not behave the same. Daylength, period, light
// level, trip length and the definition of "adapted" were all varied against engine/model.js AS SHIPPED:
//
//   - At 1000 lux awake and 12 to 16 h awake -- the conditions this app actually assumes -- EAST adapts
//     FASTER than west at 6 and 10 zones, at every period from 24.0 to 24.5, under BOTH definitions of
//     adapted. For example 24.2 h, 16 h awake, 6 zones: 3.9 days east against 5.4 west. That is the
//     opposite of what the travel literature reports (Eastman and Burgess 2009: re-entrainment takes
//     longer after eastward than westward flight).
//   - At 100 lux the answer is mixed and turns on daylength, period and trip length, exactly as H7 found
//     for Forger99. It is also non-monotonic in trip length.
//
// So the directional-bias claim is NARROWER than it was stated, not withdrawn: a blanket "this model family
// cannot reproduce the published direction" is wrong, but THIS model at THIS app's light levels does adapt
// too fast when advancing. The eastward-delay carve-out below rests on that, and it stands.
//
// The other reason stands too, and does not depend on the model at all (H8): nothing in this field has
// traveller validation, so the design should fail cheaply, and a rate measured in real travellers is safer
// to follow than a simulation nobody has checked against a traveller.
//
// One caveat on every number above: "adapted" has two defensible definitions -- reaching the old phase
// shifted by the trip, or reaching the phase the new schedule settles at -- and on H7's own fixture they
// give OPPOSITE answers. The script prints both. At 1000 lux and realistic daylengths they agree, which is
// why the conclusion there is safe to rely on; at 100 lux they do not.
//
// Why there is no search at all: same reason. This module simulates, compares and reports. It never
// proposes a schedule.

import { DEFAULTS, DEFAULT_STATE, integrate, cbtMarkers } from './model.js';
import { HOUR, localHour } from './tz.js';

export const DT = 0.25;                 // integration step, hours
const EQ_DAYS = 40;                     // days to settle the model on the habitual routine before a trip
const WAKE_AWAKE = 1, WAKE_ASLEEP = 0;  // model.js convention, fixed by test/fixtures/hilaire07-reference.json

// Light levels, lux. Ambient awake levels come from the planner's own DAY_LUX; the rest are here.
export const LUX = Object.freeze({
  dark: 0,          // asleep, lights out
  avoid: 10,        // sunglasses outdoors, dimmed indoors. Not zero: Zeitzer 2000 shows even dim light shifts the clock
  cabin: 50,        // aircraft cabin, awake
  evening: 50,      // the planner's own wind-down level for the last hours before bed
  box: 2500,        // light box, when the seek window falls outside daylight
  outdoor: 10000,   // outdoors in daylight
});
const EVENING_H = 2;

const wrap24 = (x) => ((x % 24) + 24) % 24;

// ---------------------------------------------------------------------------
// Samplers: (i, t) -> [lux, wake], where t is hours since the timeline anchor day0.
// ---------------------------------------------------------------------------

// The habitual routine at home, used to settle the model before the trip starts.
export function habitualSampler(prof, dayLux) {
  const { wakeH, bedH } = prof;
  return (_i, t) => {
    const h = wrap24(t);
    const awake = bedH > wakeH ? h >= wakeH && h < bedH : h >= wakeH || h < bedH;
    if (!awake) return [LUX.dark, WAKE_ASLEEP];
    const toBed = wrap24(bedH - h);
    return [toBed <= EVENING_H ? LUX.evening : dayLux, WAKE_AWAKE];
  };
}

// The light and dark a finished plan creates. `blocks` are the planner's own, times in ms.
// `after` is the sampler used once the plan's last block ends — the traveller goes back to ordinary
// local life. Without it the model would be fed an awake, lit state for ever and never settle, which
// is an artefact of the simulation window, not of the plan.
export function planSampler({ blocks, day0, dayLux, placeAt, isDay, after = null }) {
  const planEnd = blocks.length ? blocks[blocks.length - 1].nextWake : -Infinity;
  const sleeps = blocks.map((b) => [b.bed, b.nextWake]);
  const naps = blocks.flatMap((b) => (b.nap ? [[b.nap.start, b.nap.end]] : []));
  const seeks = blocks.flatMap((b) => (b.seek ? [[b.W + b.seek.off * HOUR, b.W + (b.seek.off + b.seek.len) * HOUR]] : []));
  const avoids = blocks.flatMap((b) => (b.avoid ? [[b.W + b.avoid.off * HOUR, b.W + (b.avoid.off + b.avoid.len) * HOUR]] : []));
  const inAny = (spans, ms) => spans.some(([a, b]) => ms >= a && ms < b);
  const bedtimes = blocks.map((b) => b.bed);
  return (i, t) => {
    const ms = day0 + t * HOUR;
    if (after && ms >= planEnd) return after(i, t);
    if (inAny(sleeps, ms) || inAny(naps, ms)) return [LUX.dark, WAKE_ASLEEP];
    const pl = placeAt(ms);
    if (inAny(avoids, ms)) return [LUX.avoid, WAKE_AWAKE];
    if (inAny(seeks, ms)) return [isDay(pl, ms) ? LUX.outdoor : LUX.box, WAKE_AWAKE];
    if (pl.flight) return [LUX.cabin, WAKE_AWAKE];
    const nextBed = bedtimes.find((b) => b > ms);
    if (nextBed != null && nextBed - ms <= EVENING_H * HOUR) return [LUX.evening, WAKE_AWAKE];
    return [isDay(pl, ms) ? dayLux : LUX.evening, WAKE_AWAKE];
  };
}

// Doing nothing: the traveller flies, then sleeps at ordinary local hours wherever they are, with no
// light discipline. This is the counterfactual the veto measures the plan against — not "stay home".
// `outdoorH` is a MODELLING ASSUMPTION with no source behind it: how many hours a day an untrained
// traveller spends in outdoor-strength light. None of the 30 papers read gives a figure for it.
//
// It was tried at 2 h and the result settles the question of how much weight the speed comparison can
// bear: a 2 h block of outdoor light in the middle of the waking day stopped the baseline entraining at
// all on one route, because the middle of the day sits in the delay region of the light curve, so a
// strong daily pulse there fights entrainment. Moving the block or dimming it changes the verdicts again.
//
// The default is therefore 0: the baseline uses exactly the ambient level the user declared for
// themselves, which asserts nothing that is not already in their profile. The parameter stays so the
// sensitivity can be re-checked, and test/track.test.js asserts that the verdicts which BLOCK do not
// depend on it.
export const NO_PLAN_OUTDOOR_H = 0;

export function noPlanSampler({ day0, dayLux, placeAt, isDay, wakeH = 7, bedH = 23, outdoorH = NO_PLAN_OUTDOOR_H }) {
  const mid = wrap24(wakeH + wrap24(bedH - wakeH) / 2);   // middle of the waking day, local
  return (_i, t) => {
    const ms = day0 + t * HOUR;
    const pl = placeAt(ms);
    const h = localHour(pl.tz, ms);
    const awake = bedH > wakeH ? h >= wakeH && h < bedH : h >= wakeH || h < bedH;
    if (!awake) return [LUX.dark, WAKE_ASLEEP];
    if (pl.flight) return [LUX.cabin, WAKE_AWAKE];
    const toBed = wrap24(bedH - h);
    if (toBed <= EVENING_H) return [LUX.evening, WAKE_AWAKE];
    if (!isDay(pl, ms)) return [LUX.evening, WAKE_AWAKE];
    const fromMid = Math.abs(((h - mid + 12) % 24 + 24) % 24 - 12);
    if (outdoorH > 0 && fromMid <= outdoorH / 2) return [LUX.outdoor, WAKE_AWAKE];
    return [dayLux, WAKE_AWAKE];
  };
}

// ---------------------------------------------------------------------------
// Running the model
// ---------------------------------------------------------------------------

// Settle the model on the habitual routine. Returns the state at the anchor (home midnight of day0)
// and the entrained body-clock low point as a home-clock hour.
export function equilibrate(prof, dayLux, P = DEFAULTS, dt = DT) {
  const input = habitualSampler(prof, dayLux);
  const n = Math.round((EQ_DAYS * 24) / dt);
  const tr = integrate(P, DEFAULT_STATE, 0, n, dt, input);
  const marks = cbtMarkers(P, tr);
  const last = marks.length ? wrap24(marks[marks.length - 1]) : wrap24(prof.wakeH - 3);
  return { state: tr.states[n], cbtHour: last, beforeWake: wrap24(prof.wakeH - last) };
}

// Run a sampler forward from a settled state. Returns the body-clock low points, in ms.
export function run(state0, sampler, hours, day0, P = DEFAULTS, dt = DT) {
  const n = Math.max(1, Math.round(hours / dt));
  const tr = integrate(P, state0, 0, n, dt, sampler);
  return { traj: tr, cbts: cbtMarkers(P, tr).map((h) => day0 + h * HOUR) };
}

// ---------------------------------------------------------------------------
// The veto
// ---------------------------------------------------------------------------

// Signed hours between where a body-clock low point fell and where it should sit in the destination
// zone, wrapped to [-12, 12). `targetLocalH` is a local clock hour at the destination.
export const misalignAt = (cbtMs, destTz, targetLocalH) => {
  const h = localHour(destTz, cbtMs) - targetLocalH;
  return ((h + 12) % 24 + 24) % 24 - 12;
};

// How many days after landing until the body clock sits within `tol` of where it should be, and
// stays there. null if it never does inside the window simulated.
// This is the measure that matters: both a plan and doing nothing end up entrained eventually — the
// literature's unaided rate is roughly a day per zone — so comparing the end states says almost
// nothing. What a plan is for is getting there sooner.
export function daysToAdapt({ cbts, destTz, targetLocalH, landMs, tol = ADAPTED_TOL_H }) {
  const after = cbts.filter((t) => t >= landMs);
  for (let i = 0; i < after.length; i++) {
    if (after.slice(i).every((t) => Math.abs(misalignAt(t, destTz, targetLocalH)) <= tol)) {
      return (after[i] - landMs) / HOUR / 24;
    }
  }
  return null;
}

export const ADAPTED_TOL_H = 1.0;   // "adapted" once the low point sits within an hour of where it should
// The model is not precise enough to adjudicate small differences. The starting phase estimate alone
// carries about +/-1.5 h (Martin and Eastman 2002: sleep midpoint predicts DLMO within 1 h for 92% of
// people; the DLMO-to-low-point step adds more), and that error propagates forward. So the veto only
// fires on a difference bigger than this.
export const PHASE_ESTIMATE_ERROR_H = 1.5;   // Martin and Eastman 2002 plus the DLMO-to-low-point conversion
export const VETO_SLACK_D = 1.0;    // days
// The day counts are differences of timestamps, so a comparison sitting exactly on the slack boundary
// decides on floating-point dust: the first version of this fired a veto on a margin of 4.4e-16.
const EPS_D = 1e-6;

// Compare the plan against doing nothing. Returns a verdict the planner can act on.
//   ok        - nothing to say
//   wrong-way - the plan moves the clock away from where it should be
//   slower    - the plan takes more than `slack` days longer than doing nothing
//   never     - doing nothing adapts inside the window and the plan does not
// WHAT THE PLANNER ACTUALLY DOES WITH THESE (checked 27 Dec against planner.js and test/track.test.js):
// nothing is ever rejected or rebuilt. 'wrong-way' adds a warning to the plan and the plan still ships;
// 'slower' and 'never' are downgraded to an advisory below and reach the traveller not at all. The test
// 'a wrong-way verdict reaches the traveller as a warning' pins that, so a warning is the INTENDED
// behaviour, not an omission. Earlier comments here said wrong-way means "do not ship" and "always
// blocks", and the 27 Dec handoff said "rejected and rebuilt"; none of that was ever implemented.
// Over 500 made-up trips a seed, 'wrong-way' fires on 29 (seed 5) and 28 (seed 17) -- about 6%, roughly
// one trip in 18 -- so this was not a theoretical gap. FIXED 27 Dec: 27 of 29 and 25 of 28 of those were
// SHORT TRIPS, where a home-time plan cannot help the clock drifting; see the short-trip guard below. After
// that fix it fires on 2 of 500 and 3 of 500. Whether it should ever BLOCK rather than warn stays open and
// is the owner's call: blocking means letting the model influence direction, which is the one thing the
// architecture forbids.
// Run the whole check over a finished plan. Callers inject `placeAt(ms)` and `isDay(place, ms)` so
// this module never has to import the planner.
//
// `anchor` must be home midnight: model.js reads the hour as t mod 24, and anchoring at the first
// wake time instead displaces every marker by the wake hour, which is the same size as the time zones
// being measured. planner.js's own day0 is already home midnight.
export const SETTLE_DAYS = 14;

// `landMs` and `untilMs` bound the stay being judged. On a round trip the last journey's destination is
// home, so targeting it asked "does the traveller end up back on home time" — which a plan that never
// adapted to the real destination at all would pass. The caller picks the journey with the largest shift
// and passes its arrival and the next departure, so the check is made over the stay that matters.
export function assess({ blocks, anchor, landMs, untilMs = Infinity, destTz, destPlace = null, dayLux, wakeH, bedH, placeAt, isDay, delaying = false, shortTrip = false, settleDays = SETTLE_DAYS, outdoorH = NO_PLAN_OUTDOOR_H }) {
  if (!blocks || !blocks.length) return { checked: false, reason: 'no blocks' };
  const endMs = Math.max(blocks[blocks.length - 1].nextWake, Math.min(untilMs, landMs + settleDays * 24 * HOUR));
  const hours = (endMs - anchor) / HOUR;
  if (!(hours > 0) || hours > 24 * 200) return { checked: false, reason: 'window out of range' };

  const eq = equilibrate({ wakeH, bedH }, dayLux);
  const noPlan = noPlanSampler({ day0: anchor, dayLux, placeAt, isDay, wakeH, bedH, outdoorH });
  const withPlan = planSampler({ blocks, day0: anchor, dayLux, placeAt, isDay, after: noPlan });
  const rPlan = run(eq.state, withPlan, hours, anchor);
  const rNone = run(eq.state, noPlan, hours, anchor);

  const targetLocalH = wrap24(wakeH - eq.beforeWake);
  // Measured where the body clock actually sat on ARRIVAL for this stay, not at the plan's first day.
  // On the return leg of a round trip the traveller lands already adapted to somewhere else, so measuring
  // from the plan's start reported 0 h out and made every return plan look perfect.
  const onArrival = rPlan.cbts.filter((t) => t <= landMs).pop();
  const startMis = misalignAt(onArrival != null ? onArrival : anchor + eq.cbtHour * HOUR, destTz, targetLocalH);
  const inStay = (a) => a.filter((t) => t >= landMs && t < untilMs);
  let veto = review({ planCbts: inStay(rPlan.cbts), noPlanCbts: inStay(rNone.cbts), destTz, targetLocalH, landMs, startMis });

  // SHORT TRIPS: a home-time plan cannot fail a test it never sat.
  //
  // On a stay of about 48 h or less the plan deliberately keeps the traveller on HOME time and gives no
  // shift steps at all, because adapting and un-adapting costs more than it returns. But the traveller is
  // still physically at the destination getting destination daylight, which the plan does not pretend to
  // prevent -- you cannot schedule darkness over a working day in another city. So the model duly reports
  // the clock drifting away from home time, and 'wrong-way' fires on a plan that is doing exactly what it
  // says on the page.
  //
  // Measured 27 Dec over 500 made-up trips a seed: 27 of 29 wrong-way verdicts (seed 5) and 25 of 28
  // (seed 17) were short trips -- about 90% of every warning the traveller was shown. The warning told them
  // to treat their light and sleep times with caution when there were no shift steps to treat with caution.
  //
  // The verdict is kept in the output as an advisory, because the drift is real and worth our seeing. It no
  // longer warns, because there is nothing the traveller can do and nothing wrong with the plan.
  if (shortTrip && veto.verdict === 'wrong-way') {
    veto = { ...veto, verdict: 'ok', blocked: false, advisory: 'home-time-drift-on-short-trip',
      reason: `${veto.reason} — not a fault: a short-trip plan keeps you on home time on purpose and does not try to stop destination daylight moving your clock` };
  }

  // Scope the veto to what the model is reliable about.
  //
  // This model family adapts faster when advancing than the travel literature reports. Three
  // independent findings: Clockblock's own Known Limitations, our St Hilaire 2007 test (17 Dec), and
  // our Forger99 test (23 Dec, where the published direction appeared only at a 24.2-24.5 h period
  // with dim daytime light). For an EASTWARD trip the "do nothing" baseline is itself an advance and
  // collects that bonus, while a plan that delays does not — so the comparison is biased twice over
  // against exactly the plans the 8-or-more-zones rule exists to produce.
  //
  // The field evidence runs the other way, and it is field evidence: Gundel and Wegmann 1989 put the
  // advance-to-delay crossover at +7 to +10 h, and Eastman and Burgess 2009 report 7 of 8 real
  // travellers reentraining the wrong way round after 11 zones east. A simulation does not overrule
  // that. So 'slower' on an eastward delay plan advises. 'wrong-way' is the one verdict the speed bias
  // cannot explain away -- it is a sign test, and the bias does not flip a sign -- but note that it only
  // warns; see the legend above for what the planner does with each verdict.
  // 'slower' and 'never' both rest on the do-nothing baseline, and that baseline is not determined by the
  // evidence: it depends on how much outdoor light an untrained traveller is assumed to get, which no paper
  // in this set gives, and the verdict swings on it (see NO_PLAN_OUTDOOR_H). So neither blocks. They are
  // reported, because a large gap is worth a human looking at, but they do not stop a plan shipping.
  //
  // 'wrong-way' is not downgraded here. It compares the plan's end state against its own start state, not
  // against the baseline, so it is a sign test: the speed bias and the outdoor-light assumption do not flip
  // a sign. It still only produces a warning in the planner, not a rejection.
  if (veto.verdict === 'slower' || veto.verdict === 'never') {
    const eastDelay = startMis > 0 && delaying;
    veto = { ...veto, verdict: 'ok', blocked: false,
      advisory: veto.verdict === 'never' ? 'never-settles-untrusted' : 'slower-but-untrusted',
      reason: `${veto.reason} — not blocked: the do-nothing baseline depends on an unsourced assumption about ordinary outdoor light exposure${eastDelay ? ', and the model also adapts too fast when advancing, which under-rates a delay plan on an eastward trip' : ''}` };
  }

  // Divergence between the model's tracked phase and the rules' arithmetic estimate.
  //
  // The rules move the clock at a capped published rate and assume the plan delivers it. The model
  // computes what the plan's actual light and dark would do. Where they disagree badly, something in the
  // plan is not doing its job — a dark window cut by a flight, a light window lost to work hours.
  //
  // This REPORTS the gap; it does not move any window. Placing advice against the model's number would
  // import the model's own biases: its entrained phase angle sits above every published group mean and
  // grows with light (see test/track.test.js), and its shift rate runs fast when advancing, which is the
  // same bias that stops the speed comparison being trustworthy. The rules' rates were measured in people.
  // The threshold is the phase-estimate error itself: sleep midpoint predicts the DLMO within about 1 h for
  // 92% of people (Martin and Eastman 2002) and the conversion to a low point adds more, so a gap under
  // about 1.5 h is not distinguishable from the starting uncertainty.
  // Compared as DRIFT, not as absolute position. The model's entrained low point sits about 4.3 h before
  // wake and the rules assume 3.0, so the absolute positions differ by over an hour on day one, before any
  // plan runs — comparing those flagged five routes out of six and said nothing useful. What matters is
  // whether the plan moved the clock as far as it assumed, so both sides are measured from their own day-one
  // position and only the difference in movement is reported.
  const divergence = (() => {
    const nearest = (t) => rPlan.cbts.reduce((best, c) => (best == null || Math.abs(c - t) < Math.abs(best - t) ? c : best), null);
    const withCbt = blocks.filter((b) => b.cbt != null);
    if (withCbt.length < 2) return { worstH: 0, at: null, beyondEstimateError: false, days: 0 };
    const rules0 = withCbt[0].cbt, model0 = nearest(withCbt[0].cbt);
    if (model0 == null) return { worstH: 0, at: null, beyondEstimateError: false, days: 0 };
    let worst = 0, atMs = null;
    for (const b of withCbt.slice(1)) {
      const m = nearest(b.cbt);
      if (m == null) continue;
      const rulesDrift = (b.cbt - rules0) / HOUR;
      const modelDrift = (m - model0) / HOUR;
      const gap = Math.abs(modelDrift - rulesDrift);
      if (gap > worst) { worst = gap; atMs = b.cbt; }
    }
    return { worstH: +worst.toFixed(2), at: atMs, beyondEstimateError: worst > PHASE_ESTIMATE_ERROR_H, days: withCbt.length };
  })();

  return {
    checked: true,
    divergence,
    entrained: { cbtHomeHour: +eq.cbtHour.toFixed(2), beforeWakeH: +eq.beforeWake.toFixed(2) },
    target: { tz: destTz, localHour: +targetLocalH.toFixed(2), place: destPlace || null, landMs, untilMs: Number.isFinite(untilMs) ? untilMs : null },
    startMisalignH: +startMis.toFixed(2),
    veto,
    phase: rPlan.cbts.map((ms) => ({
      at: ms,
      localH: +localHour(destTz, ms).toFixed(2),
      misalign: +misalignAt(ms, destTz, targetLocalH).toFixed(2),
      afterLandingDays: +((ms - landMs) / HOUR / 24).toFixed(2),
    })),
  };
}

export function review({ planCbts, noPlanCbts, destTz, targetLocalH, landMs, startMis, slack = VETO_SLACK_D, tol = ADAPTED_TOL_H }) {
  const planAfter = planCbts.filter((t) => t >= landMs);
  if (!planAfter.length) return { verdict: 'ok', reason: 'nothing after landing to check', checked: false };
  const endMis = Math.abs(misalignAt(planAfter[planAfter.length - 1], destTz, targetLocalH));
  const planD = daysToAdapt({ cbts: planCbts, destTz, targetLocalH, landMs, tol });
  const noneD = daysToAdapt({ cbts: noPlanCbts, destTz, targetLocalH, landMs, tol });
  const out = { checked: true, planDays: planD == null ? null : +planD.toFixed(1), noPlanDays: noneD == null ? null : +noneD.toFixed(1), startMis: +Math.abs(startMis).toFixed(2), endMis: +endMis.toFixed(2) };
  if (endMis > Math.abs(startMis) + 1.5) return { ...out, verdict: 'wrong-way', reason: `the plan leaves the body clock ${endMis.toFixed(1)} h out, worse than the ${Math.abs(startMis).toFixed(1)} h it started at` };
  if (planD == null && noneD != null) return { ...out, verdict: 'never', reason: `doing nothing settles in ${noneD.toFixed(1)} days and the plan does not settle at all` };
  if (planD != null && noneD != null && planD > noneD + slack + EPS_D) return { ...out, verdict: 'slower', reason: `the plan takes ${planD.toFixed(1)} days against ${noneD.toFixed(1)} for doing nothing` };
  return { ...out, verdict: 'ok', reason: '' };
}
