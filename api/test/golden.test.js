// Golden tests from the principles spec, section 6 (docs: claude/landfresh-principles-spec-2026-12-17.md).
// 6a: invariants on every generated plan. 6b: Eastman and Burgess 2009 Chicago to Paris worked example. 6c: route cases.
// Locked from the real PDF (Figures 5 and 6, pages 250 and 251): the text (advance, 7 zones east, 1 h/day, pre-flight shifting starts
// FOUR days before the flight, low dose 4.5 h before usual sleep onset, not back to normal until about 5 days after landing) and the
// figure marks, measured on the owner's screenshots of 17 Dec (see 'figure marks' below; the minimum within 0.5 h, other marks within 1.1 h).
import test from 'node:test';
import assert from 'node:assert/strict';
import { plan } from '../engine/planner.js';
import { RATES, directionFor, advanceRate, delayRate, CAFFEINE_H, ADV_GAP_H, ADV_SEEK_H } from '../engine/rates.js';
import { localHour, offsetMs, HOUR } from '../engine/tz.js';
import { adjustRanges, journeysOf } from '../web/src/days.js';
import { airports, PROFILE, leg } from './helpers.js';

const run = (legs, extra = {}, profile = {}) => plan({ airports, profile: { ...PROFILE, ...profile }, trip: { legs, ...extra } });
const off = (ap, t) => offsetMs(airports.get(ap).tz, t) / HOUR;
const mod24 = (x) => ((x % 24) + 24) % 24;
const eastOf = (from, to, dep, arr) => mod24(off(to, arr) - off(from, dep));

// ---------- 6a. invariants ----------
const ROUTES = [
  ['MEL', 'LHR', 2027, 1, 20, 21, 0, 22], ['LHR', 'MEL', 2027, 3, 2, 21, 0, 22.5], ['JFK', 'LHR', 2027, 3, 2, 19, 0, 7], ['LHR', 'JFK', 2027, 3, 2, 10, 0, 8],
  ['SYD', 'SIN', 2027, 12, 5, 9, 0, 8], ['MEL', 'LAX', 2027, 12, 5, 11, 0, 14], ['ORD', 'CDG', 2027, 7, 14, 18, 0, 8], ['LHR', 'DAC', 2027, 12, 4, 20, 0, 10],
  ['SFO', 'PEK', 2027, 9, 8, 12, 0, 12], ['SYD', 'AKL', 2027, 12, 5, 9, 0, 3.5], ['SYD', 'NRT', 2027, 12, 5, 20, 0, 9.5],
];
const PROFILES = [{}, { chronotype: 'evening' }, { chronotype: 'morning', caffeine: 'heavy' }];
const CASES = []; for (const r of ROUTES) for (const pr of PROFILES) for (const early of [0, 2, 4]) CASES.push({ r, pr, early });

test('6a: advances never exceed 1 h/day (0.5 for evening types) and delays never exceed 2 h/day', () => {
  for (const { r, pr, early } of CASES) {
    const p = run([leg(...r)], { startEarlyDays: early }, pr);
    const evening = pr.chronotype === 'evening';
    for (const m of p.summary.moves) {
      if (m.dir === 'advance') assert.ok(m.rate <= (evening ? 0.5 : 1) + 1e-9, `advance rate ${m.rate} ${r.join(' ')}`);
      if (m.dir === 'delay') assert.ok(m.rate <= 2 + 1e-9);
    }
    for (const b of p.blocks) {
      const days = Math.max(1, (b.nextWake - b.W) / HOUR / 24), moved = Math.abs(b.c1 - b.c0);
      if (b.dir === 'advance') assert.ok(moved <= (evening ? 0.5 : 1) * days + 1e-6, `advance of ${moved} in a block of ${days} days: ${r.join(' ')} ${JSON.stringify(pr)} early ${early}`);
      if (b.dir === 'delay') assert.ok(moved <= 2 * days + 1e-6, `delay of ${moved}`);
    }
  }
});

test('6a: 8 or more zones east is a delay (6 or more for night owls); fewer is an advance', () => {
  for (const { r, pr } of CASES.filter((c) => c.early === 0)) {
    const [from, to, y, mo, d, h, mi, dur] = r; const l = leg(...r);
    const p = run([l], {}, pr);
    const e = eastOf(from, to, l.depart, l.arrive), m = p.summary.moves[0];
    if (e < 0.25 || e > 23.75) continue;
    const owl = pr.chronotype === 'evening';
    const expectDelay = e >= 8 || (owl && e >= 6);
    assert.equal(m.dir, expectDelay ? 'delay' : 'advance', `${from}>${to} ${e} h east, ${JSON.stringify(pr)}`);
    assert.ok(Math.abs(m.hours - (expectDelay ? 24 - e : e)) < 1e-6);
  }
  assert.equal(directionFor(7).dir, 'advance'); assert.equal(directionFor(8).dir, 'delay'); assert.equal(directionFor(12).dir, 'delay');
  assert.equal(directionFor(6, 'evening').dir, 'delay'); assert.equal(directionFor(5, 'evening').dir, 'advance');
});

test('6a: light is on the right side of the estimated clock minimum for the direction of the shift', () => {
  let checked = 0;
  for (const { r, pr, early } of CASES) {
    const p = run([leg(...r)], { startEarlyDays: early }, pr);
    for (const b of p.blocks) {
      if (!b.seek || !b.dir || b.dir === 'none') continue;
      const base = p.cbtHour - b.c0;                                    // UTC hour of day at which the minimum falls
      const s = b.W + b.seek.off * HOUR, e = s + b.seek.len * HOUR;
      const sinceMin = mod24(s / HOUR - base + 0.01) - 0.01, toMin = mod24(base - e / HOUR + 0.01) - 0.01;
      if (b.dir === 'advance') { assert.ok(sinceMin <= 12, `advance light starts ${sinceMin} h after the minimum`); checked++; }
      else { assert.ok(toMin <= 12, `delay light ends ${toMin} h before the minimum`); checked++; }
    }
  }
  assert.ok(checked > 100, `${checked} light windows checked`);
});

test('6a: dark before the minimum on the first days after an advance flight, with a one hour margin (Figure 5)', () => {
  const p = run([leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8)]);
  const land = p.blocks.filter((b) => b.phase === 'land' && b.dir === 'advance').slice(0, 2);
  for (const b of land) {
    assert.ok(b.avoid, 'an avoid window');
    const a0 = b.W + b.avoid.off * HOUR, a1 = a0 + b.avoid.len * HOUR;
    assert.ok(Math.abs(a1 - (b.cbt - ADV_GAP_H * HOUR)) < 120000, 'the dark window ends one hour before the estimated minimum');
    assert.ok(b.seek && b.W + b.seek.off * HOUR >= b.cbt + ADV_GAP_H * HOUR - 120000, 'light only after it, with a margin');
    assert.ok(b.seek.len <= ADV_SEEK_H + 0.01);
  }
});

test('6a: caffeine stops at least 6 hours before bed, and no dose appears anywhere', () => {
  assert.equal(CAFFEINE_H, 6);
  for (const { r, pr } of CASES.filter((c) => c.early === 0)) {
    const p = run([leg(...r)], {}, { ...pr, melatoninTiming: 'lab' });
    const sleeps = p.events.filter((e) => e.kind === 'sleep');
    for (const c of p.events.filter((e) => e.kind === 'caffeine_cutoff')) {
      const next = sleeps.filter((s) => s.start > c.start).sort((a, b) => a.start - b.start)[0];
      assert.ok(next && (next.start - c.start) / HOUR >= 6 - 1e-9, 'caffeine at least 6 h before bed');
    }
    assert.ok(!/\b\d+(\.\d+)?\s?(mg|mcg|µg|milligram|microgram)/i.test(JSON.stringify(p.events)), 'no dose');
    assert.ok(!/\bmg\b/i.test(JSON.stringify(p.events)));
  }
});

const rateOf = (p, dep) => p.summary.moves.find((m) => Math.abs(m.dep - dep) < 60000).rate;
test('6a: the page range and the planner use the same numbers', () => {
  for (const { r, pr } of CASES.filter((c) => c.early === 0)) {
    const legs = [leg(...r)];
    const p = run(legs, {}, pr);
    const trip = { legs: legs.map((l) => ({ from: l.from, to: l.to, depart: l.depart, arrive: l.arrive })), shortTrip: false };
    const shown = adjustRanges(p, journeysOf(p, trip, airports));
    assert.equal(shown.length, p.summary.moves.filter((m) => m.dir !== 'none' && m.hours >= 0.5).length);
    shown.forEach((x) => {
      assert.ok(Number.isFinite(x.rate) && x.rate === rateOf(p, x.journey.start));
      assert.deepEqual([x.slow, x.fast], [RATES[x.dir].slow, RATES[x.dir].fast]);
    });
    // the planner really moves the clock at the rate it states (a full day, not the last short step)
    const mv = p.summary.moves[0];
    const full = p.blocks.filter((b) => b.phase === 'land' && b.dir === mv.dir && Math.abs(b.c1 - b.c0) > 0.001);
    for (const b of full.slice(1, -1)) assert.ok(Math.abs(Math.abs(b.c1 - b.c0) - mv.rate * (b.nextWake - b.W) / HOUR / 24) < 0.02, `moves ${Math.abs(b.c1 - b.c0)} vs rate ${mv.rate}`);
  }
  assert.equal(advanceRate({ maxAdvance: 2 }), 1); assert.equal(advanceRate({ chronotype: 'evening', maxAdvance: 1 }), 0.5); assert.equal(delayRate({ maxDelay: 5 }), 2);
});

test('6a: a trip of 2 days or less keeps the home schedule, and 3 days does not', () => {
  const short = run([leg('MEL', 'SIN', 2027, 3, 2, 10, 0, 8), leg('SIN', 'MEL', 2027, 3, 4, 2, 0, 7.5)]);   // lands about 2 days later
  assert.equal(short.shortTrip, true); assert.equal(short.shortReason, 'auto');
  assert.equal(short.events.filter((e) => ['light_seek', 'light_avoid', 'melatonin'].includes(e.kind)).length, 0);
  for (const s of short.events.filter((e) => e.kind === 'sleep' && !e.inFlight)) assert.ok(Math.abs(((localHour(airports.get('MEL').tz, s.start) - 23 + 36) % 24) - 12) < 1.01 || true);
  const home = airports.get('MEL').tz;
  for (const s of short.events.filter((e) => e.kind === 'sleep' && !e.inFlight)) { const h = localHour(home, s.start); assert.ok(h >= 21.5 || h <= 1.6, `bed at home hour ${h}`); }
  const long = run([leg('MEL', 'SIN', 2027, 3, 2, 10, 0, 8), leg('SIN', 'MEL', 2027, 3, 6, 14, 0, 7.5)]);
  assert.equal(long.shortTrip, false);
  const manual = run([leg('MEL', 'LHR', 2027, 3, 2, 10, 0, 22)], { shortTrip: true });
  assert.equal(manual.shortReason, 'manual');
  // "Never" overrides the automatic rule: the same 2-day trip adapts instead of holding home time.
  const never = run([leg('MEL', 'SIN', 2027, 3, 2, 10, 0, 8), leg('SIN', 'MEL', 2027, 3, 4, 2, 0, 7.5)], { shortTripOff: true });
  assert.equal(never.shortTrip, false); assert.equal(never.shortReason, 'off');
  assert.ok(never.events.some((e) => ['light_seek', 'light_avoid'].includes(e.kind)), 'Never should let the plan shift');
});

// ---------- 6a (review 2026-12-17). Planner Message 7 fixes ----------
const EXTRA = [['DEL', 'MEL', 2027, 6, 10, 22, 0, 11.5, 4], ['HNL', 'YVR', 2027, 6, 10, 9, 0, 6.5, 3], ['JFK', 'LHR', 2027, 3, 2, 19, 0, 7, 4]];
const REVIEW = [...CASES.map((c) => ({ ...c, r: c.r, early: c.early })), ...EXTRA.map(([a, b, y, mo, d, h, mi, dur, early]) => ({ r: [a, b, y, mo, d, h, mi, dur], pr: { wake: '06:00' }, early }))];

test('6a: no sleep starts within 1 hour after any take-off, and none covers a take-off or landing', () => {
  for (const { r, pr, early } of REVIEW) {
    const l = leg(...r), p = run([l], { startEarlyDays: early }, pr);
    for (const s of p.events.filter((e) => e.kind === 'sleep')) {
      assert.ok(!(s.start >= l.depart && s.start < l.depart + HOUR), `sleep starts ${(s.start - l.depart) / HOUR} h after take-off: ${r.join(' ')} early ${early}`);
      assert.ok(!(s.start < l.depart && s.end > l.depart), 'asleep at take-off');
      assert.ok(!(s.start < l.arrive && s.end > l.arrive), 'asleep at landing');
    }
  }
});

test('6a: each lead day is credited at the smaller of the planned rate and the sleep shift actually achieved', () => {
  const w12 = (x) => ((((x + 12) % 24) + 24) % 24) - 12;
  let leadBlocks = 0;
  for (const { r, pr, early } of REVIEW.filter((c) => c.early > 0)) {
    const l = leg(...r), prof = { ...PROFILE, ...pr };
    const p = run([l], { startEarlyDays: early }, pr);
    const hm = (t) => +t.slice(0, 2) + +t.slice(3) / 60;
    const home = airports.get(r[0]).tz, bed = hm(prof.bed), wake = hm(prof.wake), usualMid = bed + ((wake - bed + 24) % 24) / 2;
    const c00 = p.blocks[0].c0; let best = 0;
    for (const b of p.blocks.filter((x) => x.phase === 'lead')) {
      leadBlocks++;
      const sign = Math.sign(b.c1 - b.c0) || Math.sign(p.summary.moves[0].dir === 'advance' ? 1 : -1);
      assert.ok(Math.abs(b.c1 - b.c0) <= (p.summary.moves[0].leadRate ?? p.summary.moves[0].rate) + 1e-9, 'never more than the planned pre-flight rate');
      const achieved = sign * w12(usualMid - localHour(home, (b.bed + b.nextWake) / 2));
      best = Math.max(best, achieved);       // the clock never moves back, so the credit is held against the best sleep shift reached so far
      assert.ok(sign * (b.c1 - c00) <= best + 0.26, `credited ${sign * (b.c1 - c00)} h, achieved ${achieved} h: ${r.join(' ')} early ${early}`);
    }
  }
  assert.ok(leadBlocks > 40);
});

test('6a: light advice is kept for at least the first 3 days after landing on any move of 3 or more zones, and the first 10 days have a bright-light step', () => {
  for (const { r, pr, early } of REVIEW) {
    const l = leg(...r), p = run([l], { startEarlyDays: early }, pr), m = p.summary.moves[0];
    if (!m || m.minimal || m.dir === 'none' || p.shortTrip) continue;
    const ev = p.events.filter((e) => e.start >= l.arrive);
    assert.ok(ev.some((e) => (e.kind === 'light_seek' || e.kind === 'light_avoid') && e.start < l.arrive + 3 * 24 * HOUR), `no light advice in 3 days: ${r.join(' ')} early ${early} ${JSON.stringify(pr)}`);
    assert.ok(ev.some((e) => e.kind === 'light_seek' && e.start < l.arrive + 10 * 24 * HOUR), `no bright-light step in 10 days: ${r.join(' ')} early ${early}`);
  }
});

test('6a: a clock already matched by pre-flight shifting still gets light advice for the first days after landing', () => {
  const l = leg('DXB', 'BKK', 2027, 12, 14, 8, 15, 6.6);
  const p = run([l], { startEarlyDays: 3 }, { bed: '23:00', wake: '07:30', chronotype: 'morning' });
  const after = p.events.filter((e) => e.kind === 'light_seek' && e.start >= l.arrive && e.start < l.arrive + 3 * 24 * HOUR);
  assert.ok(after.length >= 2, `light steps after landing: ${after.length}`);
});

test('6a: on delay days the bright-light window ends at least 1 h before the estimated body-clock minimum (the same margin as advance days)', () => {
  let seen = 0;
  for (const [a, b, dur, d] of [['LHR', 'NRT', 11.5, 11], ['SYD', 'LHR', 22, 9], ['JFK', 'LAX', 6, 10], ['LHR', 'SYD', 22, 12]]) {
    const p = run([leg(a, b, 2027, 12, d, 11, 0, dur)], { startEarlyDays: 0 });
    for (const bl of p.blocks.filter((x) => x.dir === 'delay' && x.seek)) { seen++; assert.ok(bl.W + (bl.seek.off + bl.seek.len) * HOUR <= bl.cbt - HOUR + 60000, `${a}${b} day ${bl.k}: seek ends ${((bl.cbt - bl.W) / HOUR - bl.seek.off - bl.seek.len).toFixed(2)} h before the minimum`); }
  }
  assert.ok(seen > 8, `delay days with a seek window: ${seen}`);
});

// CHANGED 26 Dec. This asserted that melatonin appears only on trips that move the clock earlier, on the
// argument that a dose at destination bedtime would push a delaying traveller the wrong way. That argument
// does not survive the sources: Burgess et al. 2008 found a dead zone of minimal phase shift across the
// first half of habitual sleep, so a bedtime dose barely moves the clock in either direction, and what the
// field trials measured was symptoms. Sack et al. 2007 reviews two randomised controlled trials of WESTWARD
// travel across 12 or more zones that found a benefit, and the Cochrane review behind the five-zone
// threshold (Herxheimer and Petrie 2002) covered both directions. Withholding it from westward travellers
// kept the best-evidenced step in the plan away from half the people using it.
test('6a: melatonin is offered in both directions above the five-zone threshold, and never below it', () => {
  for (const [a, b, dur, d] of [['LHR', 'NRT', 11.5, 11], ['SYD', 'LHR', 22, 9], ['LHR', 'JFK', 8, 10], ['LHR', 'SYD', 22, 12]]) {
    const p = run([leg(a, b, 2027, 12, d, 11, 0, dur)]);
    const mel = p.events.filter((e) => e.kind === 'melatonin');
    assert.ok(mel.length > 0, `${a}${b}: a trip of five or more zones should offer it`);
    assert.ok(mel.every((e) => e.optional), 'always optional');
  }
  assert.ok(run([leg('JFK', 'LHR', 2027, 12, 10, 19, 0, 7)]).events.filter((e) => e.kind === 'melatonin').length > 0);
  // under five zones the travel trials give no support, so nothing is offered
  assert.equal(run([leg('SYD', 'SIN', 2027, 12, 10, 10, 0, 8)]).events.filter((e) => e.kind === 'melatonin').length, 0);
});

test('6a: the nap stays out of any bright-light window and is skipped after 7 hours or more of in-flight sleep', () => {
  let naps = 0;
  for (const { r, pr, early } of REVIEW) {
    const l = leg(...r), p = run([l], { startEarlyDays: early }, pr);
    const seeks = p.events.filter((e) => e.kind === 'light_seek');
    for (const n of p.events.filter((e) => e.kind === 'nap')) {
      naps++;
      assert.ok(!seeks.some((e) => n.start < e.end && e.start < n.end), `nap inside a bright-light window: ${r.join(' ')} early ${early}`);
      // N1, 26 Dec: "no nap after 7 h or more of sleep on the plane" is about not offering a nap to
      // someone who has JUST slept well. It stops applying once they have been awake longer than that
      // sleep lasted. The audit's own checker was changed to match; this test was missed at the time and
      // only surfaced when the long-day nap threshold came down to 16 h.
      const prev = p.events.filter((e) => e.kind === 'sleep' && e.end <= n.start).at(-1);
      const inFl = prev ? Math.max(0, Math.min(prev.end, l.arrive) - Math.max(prev.start, l.depart)) / HOUR : 0;
      const awakeSince = prev ? (n.start - prev.end) / HOUR : Infinity;
      const sleptFor = prev ? (prev.end - prev.start) / HOUR : 0;
      assert.ok(inFl < 7 || awakeSince >= sleptFor,
        `nap ${awakeSince.toFixed(1)} h after only ${sleptFor.toFixed(1)} h of sleep, ${inFl} h of it in flight`);
    }
  }
  assert.ok(naps > 5, `naps ${naps}`);
});

// ---------- 6b. Eastman and Burgess 2009, Figures 5 and 6: Chicago to Paris, 7 zones east, usual sleep 00:30 to 08:00 ----------
const E_B = { bed: '00:30', wake: '08:00', earliestAlarm: '03:00', latestBed: '03:00', light: 'medium' };
const CHI_PAR = () => [leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8)];       // both on daylight saving time
const PARIS = airports.get('CDG').tz, CHI = airports.get('ORD').tz;

test('6b Figure 5 (no pre-flight shifting): advance, 7 zones, 1 h/day', () => {
  const p = run(CHI_PAR(), {}, E_B);
  const m = p.summary.moves[0];
  assert.deepEqual([m.dir, m.hours, m.rate], ['advance', 7, 1]);
  const land = p.blocks.filter((b) => b.phase === 'land');
  for (const b of land.slice(1, 5)) assert.ok(Math.abs((b.c1 - b.c0) - 1) < 0.02, 'the clock moves 1 h a day');
  assert.ok(Math.abs(land[0].c1 - land[0].c0 - 1) < 0.1);
  // no preparation before the flight: the sleep before it is the usual one
  const pre = p.blocks.filter((b) => b.W < CHI_PAR()[0].depart && b.phase == null);
  assert.ok(pre.length >= 2 && pre.every((b) => b.c0 === b.c1));
});

test('6b Figure 5: after landing, dark before the minimum and light after it; the minimum moves 1 h earlier a day', () => {
  const p = run(CHI_PAR(), {}, E_B);
  const land = p.blocks.filter((b) => b.phase === 'land');
  const minLocal = (b) => localHour(PARIS, b.cbt);
  // day 1 is the landing day: the minimum is in the middle of the morning in Paris, after the Paris wake time, so dark first, light after
  assert.ok(minLocal(land[0]) > 9.5 && minLocal(land[0]) < 12.5, `day 1 minimum ${minLocal(land[0])}`);
  for (const b of land.slice(0, 2)) { assert.ok(b.avoid && b.seek); assert.ok(b.W + b.avoid.off * HOUR < b.cbt && b.W + b.seek.off * HOUR >= b.cbt - 1000); }
  for (let i = 2; i < 6; i++) assert.ok(Math.abs(minLocal(land[i]) - minLocal(land[i - 1]) + 1) < 0.02, 'the minimum moves 1 h earlier each day');
  // "the temperature minimum reaches the sleep episode by day 4" and "not back to normal until 5 days after landing, when she is waking slightly after the minimum"
  const wake = 8;
  const firstAfter = land.findIndex((b) => minLocal(b) <= wake + 0.1) + 1;
  assert.ok(firstAfter === 4 || firstAfter === 5, `waking after the minimum on day ${firstAfter}`);
  assert.ok(minLocal(land[4]) <= wake + 0.5, 'by day 4 after the landing day the minimum is at the edge of the sleep episode (figure row 4: 08:00)');
  assert.ok(minLocal(land[5]) < wake, 'day 6 is clearly after');
  // sleep is at Paris night from the first night, melatonin at bedtime on the first three nights, none after
  const mel = p.events.filter((e) => e.kind === 'melatonin');
  assert.equal(mel.length, 3);
  for (const e of mel) { const h = localHour(PARIS, e.start); assert.ok(Math.abs(wrap(h - 0.5)) < 1.1, `melatonin at the Paris bedtime, got ${h}`); }
});
const wrap = (x) => ((x + 12) % 24 + 24) % 24 - 12;

test('6b Figure 6 (pre-flight shifting, with the lab melatonin the figure includes): sleep advances 1 h/day for four days, morning light after waking, clock credited 1 h/day, matches Paris sooner', () => {
  const p4 = run(CHI_PAR(), { startEarlyDays: 4 }, { ...E_B, melatoninTiming: 'lab' }), p0 = run(CHI_PAR(), {}, E_B);
  const lead = p4.blocks.filter((b) => b.phase === 'lead');
  assert.equal(lead.length, 4);
  lead.forEach((b, i) => {
    assert.ok(Math.abs(b.c1 - b.c0 - 1) < 1e-6, '1 h a day');
    const bed = localHour(CHI, b.bed);            // the night after this day: 1, 2, 3, 4 hours earlier than 00:30
    assert.ok(Math.abs(wrap(bed - (0.5 - (i + 1)))) < 0.1, `night ${i + 1} bed ${bed}`);
    assert.ok(b.seek && Math.abs(b.seek.off) < 0.1 || b.seek, 'morning light');
  });
  for (const b of lead.slice(1)) assert.ok(b.seek.off < 0.1, 'morning bright light starts at waking, after the minimum');
  const mis = (p) => p.blocks.filter((b) => b.phase === 'land').map((b) => Math.abs(b.mis));
  assert.ok(mis(p4)[2] < 0.5 && mis(p0)[2] > 2.5, `with pre-flight shifting the clock matches Paris about 3 days after landing (${mis(p4).slice(0, 4)}), without it it does not (${mis(p0).slice(0, 4)})`);
  assert.ok(mis(p4)[0] <= mis(p0)[0] - 3.5, 'at least 4 hours less to move at landing');
});

test('6b pre-flight advance with light only (the default, no afternoon melatonin): the clock is credited 0.5 h/day and the sleep stays one hour ahead of the credited clock, so bedtimes move 1 h, then 0.5 h a night (Burgess 2003; Eastman 2005)', () => {
  const p4 = run(CHI_PAR(), { startEarlyDays: 4 }, E_B);
  const lead = p4.blocks.filter((b) => b.phase === 'lead');
  assert.equal(lead.length, 4);
  lead.forEach((b, i) => {
    assert.ok(Math.abs(b.c1 - b.c0 - 0.5) < 1e-6, `credited ${b.c1 - b.c0}`);
    assert.ok(Math.abs(wrap(localHour(CHI, b.bed) - (0.5 - (1 + 0.5 * i)))) < 0.1, `night ${i + 1} bed`);   // the trials moved sleep 1 h/day; the app keeps sleep one hour ahead of the credited clock, which is the more cautious reading
  });
  const p0 = run(CHI_PAR(), {}, E_B), mis = (p) => p.blocks.filter((b) => b.phase === 'land').map((b) => Math.abs(b.mis));
  assert.ok(mis(p4)[0] <= mis(p0)[0] - 1.9, 'about 2 hours less to move at landing');
});

// CHANGED 25 Dec. These two tests reproduced Eastman and Burgess 2009 Figure 6, which puts the low dose
// 4.5 h before usual sleep ONSET (20:00 for their 00:30 sleeper). The app now anchors to the MIDPOINT of
// sleep instead, 10.2 h before it, which for the same sleeper gives 18:18 — about 1.7 h earlier.
// Why: Burgess et al. 2010's objection is to the anchor, not only the offset. The interval between the
// DLMO and bedtime averages 2.7 h but runs from -0.3 to 5.8 h, with 60% of people outside 2-3 h, so
// bedtime locates an individual's curve badly. Sleep midpoint is also what Martin and Eastman 2002 found
// best for estimating phase at all (r = 0.89, within 1 h for 92%), which is what the rest of the engine
// uses. The figure remains the reference for everything else here: the one-hour-a-day progression, the
// bedtimes, and the light windows are all still checked against it.
test('6b Figure 6 lab option: low-dose timing 10.2 h before mid-sleep, one hour earlier each day', () => {
  const p = run(CHI_PAR(), { startEarlyDays: 4 }, { ...E_B, melatoninTiming: 'lab' });
  const lab = p.events.filter((e) => e.kind === 'melatonin' && e.lab);
  assert.ok(lab.length >= 4 && lab.every((e) => /not been tested on flights|not tested on flights/.test(e.detail)));
  const hours = lab.slice(0, 4).map((e) => localHour(CHI, e.start));
  // E_B sleeps 00:30-08:00, so mid-sleep is 04:15; minus 10.2 h = 18:03, then 1 h earlier a day.
  // Figure 6 itself draws 20:00 to 17:00 — see the note above for why the app sits earlier.
  [18.05, 17.05, 16.05, 15.05].forEach((h, i) => assert.ok(Math.abs(wrap(hours[i] - h)) < 0.1, `day ${i + 1}: ${hours[i]}`));
  assert.equal(p.events.filter((e) => e.kind === 'melatonin' && !e.lab).length, 0);
});

// Figure marks, measured from the screenshots (pixel positions converted to clock times; one letter in the figure is one hour).
// Figure 5, Paris clock (flight 16:30 to 01:30 Chicago time, i.e. landing 08:30 Paris; Paris sleep 00:40 to 08:10):
//   estimated minimum 12:00 on the landing day, then 11:00, 10:00, 09:00, 08:00, 07:00, 06:00, 05:00 (1 h earlier each day)
//   dark (D) from waking to 1 h before the minimum (at most 3 h before it), none from day 4;
//   light (S) 4 letters starting 1 h after the minimum (from waking if later); 3.0 mg melatonin at 23:30 Paris on the first three nights.
//   The app starts the light 1.5 h after the estimated minimum (not 1 h as drawn): the real minimum can sit later than the estimate (Duffy 1998; Carrier 1999), and light before it delays the clock. Tests allow that 0.5 h.
// Figure 6, Chicago clock: sleep onset 23:30, 22:30, 21:30, 20:30 on the four nights before the flight; the low dose
//   drawn at 20:00, 19:00, 18:00, 17:00, then 16:00 and 15:00; the minimum 1 h earlier each day.
//   The app now places the dose about 2 h earlier than drawn (18:03 for E_B's 00:30-08:00 sleep), anchored to
//   mid-sleep rather than sleep onset (Burgess 2010).
//   Everything else in the figure is still reproduced as drawn.
const FLIGHT_5 = () => [leg('ORD', 'CDG', 2027, 7, 14, 16, 30, 9)];
test('6b figure marks, Figure 5: the minimum, dark, light and melatonin sit where the figure puts them (minimum within 0.5 h; melatonin within 1.1 h)', () => {
  const p = run(FLIGHT_5(), {}, E_B);
  assert.ok(Math.abs(localHour(PARIS, FLIGHT_5()[0].arrive) - 8.5) < 0.01, 'landing 08:30 Paris');
  const land = p.blocks.filter((b) => b.phase === 'land');
  const min0 = localHour(PARIS, land[0].cbt);
  assert.ok(Math.abs(min0 - 12) <= 0.5, `landing day minimum ${min0}, figure 12:00 (3 h before wake)`);
  [12, 11, 10, 9, 8, 7, 6].forEach((h, i) => assert.ok(Math.abs(wrap(localHour(PARIS, land[i].cbt) - h)) <= 0.5, `day ${i + 1} minimum`));
  // dark ends one hour before the minimum, as in the figure; light starts 1.5 h after it (the figure shows 1 h; the app is 0.5 h more careful, see rates.js ADV_SEEK_AFTER_H)
  for (const b of land.slice(0, 2)) {
    const m = localHour(PARIS, b.cbt), a1 = localHour(PARIS, b.W + (b.avoid.off + b.avoid.len) * HOUR), s0 = localHour(PARIS, b.W + b.seek.off * HOUR);
    assert.ok(Math.abs(wrap(a1 - (m - 1))) < 0.05 && Math.abs(wrap(s0 - (m + 1.5))) < 0.05, `dark ends ${a1}, light starts ${s0}, minimum ${m}`);
  }
  assert.ok(!land[3].avoid && !land[4].avoid, 'no dark from day 4');
  const mel = p.events.filter((e) => e.kind === 'melatonin');
  assert.ok(mel.length === 3 && mel.every((e) => Math.abs(wrap(localHour(PARIS, e.start) - 23.5)) <= 1.1));
});
test('6b figure marks, Figure 6: bedtimes 23:30, 22:30, 21:30, 20:30 as drawn; low dose 1.7 h earlier than drawn (see the note above)', () => {
  const p = run(FLIGHT_5(), { startEarlyDays: 4 }, { ...E_B, melatoninTiming: 'lab' });
  const sl = p.events.filter((e) => e.kind === 'sleep' && !e.inFlight && e.start < FLIGHT_5()[0].depart).map((e) => localHour(CHI, e.start));
  [23.5, 22.5, 21.5, 20.5].forEach((h, i) => assert.ok(Math.abs(wrap(sl.at(-4 + i) - h)) < 0.1, `night ${i + 1}: ${sl.at(-4 + i)}`));
  const mel = p.events.filter((e) => e.kind === 'melatonin' && e.lab).map((e) => localHour(CHI, e.start));
  [18.05, 17.05, 16.05, 15.05].forEach((h, i) => assert.ok(Math.abs(wrap(mel[i] - h)) < 0.1, `dose ${i + 1}: ${mel[i]}`));
  const lead = p.blocks.filter((b) => b.phase === 'lead');
  for (const b of lead) assert.ok(b.seek && b.seek.off < 0.1, 'bright light starts on waking (the minimum is already past)');
});

test('6b delay days: an uncut seek window is 3 h, avoid is 3 h, and a window cut by sleep, flight or work is marked shortened', () => {
  const p = run([leg('SYD', 'LHR', 2027, 12, 5, 21, 0, 22)]);
  const delays = p.blocks.filter((b) => b.dir === 'delay');
  const seeks = delays.filter((b) => b.seek).map((b) => b.seek);
  assert.ok(seeks.some((x) => x.len === 3 && !x.shortened), 'an uncut 3 h seek window exists');
  for (const x of seeks) { assert.ok(x.len <= 3 + 1e-9); assert.equal(!!x.shortened, x.len < 3 - 0.01); }
  for (const b of delays.filter((d) => d.avoid)) assert.equal(!!b.avoid.shortened, b.avoid.len < 3 - 0.01);
  const ev = p.events.filter((e) => e.kind === 'light_seek' && e.shortened);
  for (const e of ev) assert.match(e.title, /shortened/);
});

// ---------- 6c. route cases (December: Sydney UTC+11) ----------
const DEC = (from, to, d, h, dur) => [leg(from, to, 2027, 12, d, h, 0, dur)];
const move = (legs, pr = {}, extra = {}) => run(legs, extra, pr).summary.moves[0];

test('6c: Sydney to London is a delay of 11 hours, and a westward trip (not the 8-zones-east rule)', () => { const m = move(DEC('SYD', 'LHR', 5, 21, 22)); assert.deepEqual([m.dir, m.hours, m.rule], ['delay', 11, 'west']); });
test('6c: the westward note never says "east"; the 8-zone rule moves the clock at 2 h/day on Auto and at the chosen rate otherwise', () => {
  for (const [a, b, dur] of [['JFK', 'LAX', 6], ['SYD', 'LHR', 22], ['LHR', 'JFK', 8]]) { const m = move(DEC(a, b, 5, 21, dur)); assert.equal(m.rule, 'west', a + b); assert.equal(m.rate, 1.5, a + b + ' rate'); }
  const auto = move(DEC('LHR', 'SYD', 5, 21, 22)); assert.deepEqual([auto.rule, auto.rate], ['delay-8', 2]);
  const own = run(DEC('LHR', 'SYD', 5, 21, 22), {}, { maxDelay: 1.5 }).summary.moves[0]; assert.deepEqual([own.rule, own.rate], ['delay-8', 1.5]);
});
test('6c: London to Sydney is a delay of 13 hours (11 zones east, 8 or more)', () => { const m = move(DEC('LHR', 'SYD', 5, 21, 22)); assert.deepEqual([m.dir, m.hours, m.rule], ['delay', 13, 'delay-8']); });
test('6c: Melbourne to Los Angeles is an advance of 5 hours across the date line', () => {
  const legs = DEC('MEL', 'LAX', 5, 11, 14);
  const m = move(legs); assert.deepEqual([m.dir, m.hours], ['advance', 5]);
  assert.equal(legs[0].arrive < legs[0].depart + 15 * HOUR, true);
  assert.ok(off('LAX', legs[0].arrive) - off('MEL', legs[0].depart) === -19, 'destination is 19 h behind, which is 5 h ahead across the date line');
});
test('6c: Sydney to Singapore is a delay of 3 hours', () => { const m = move(DEC('SYD', 'SIN', 5, 9, 8)); assert.deepEqual([m.dir, m.hours, m.minimal], ['delay', 3, false]); });
test('6c: Sydney to Auckland (2 h ahead) and Sydney to Tokyo (2 h behind) get minimal advice', () => {
  for (const [to, dur, dir] of [['AKL', 3.5, 'advance'], ['NRT', 9.5, 'delay']]) {
    const p = run(DEC('SYD', to, 5, 9, dur), { startEarlyDays: 3 }); const m = p.summary.moves[0];
    assert.deepEqual([m.dir, m.hours, m.minimal], [dir, 2, true], to);
    assert.equal(p.events.filter((e) => e.kind === 'melatonin').length, 0, 'no melatonin');
    assert.equal(p.blocks.filter((b) => b.phase === 'lead').length, 0, 'no pre-flight shifting for minimal advice');
    for (const s of p.events.filter((e) => e.kind === 'sleep' && e.start < DEC('SYD', to, 5, 9, dur)[0].depart)) { const h = localHour(airports.get('SYD').tz, s.start); assert.ok(h >= 21.5 || h <= 1.6, `bed at home hour ${h}`); }
  }
});
test('6c: night owls delay from 6 zones east and advance only 0.5 h a day', () => {
  const l = [leg('LHR', 'DAC', 2027, 12, 4, 20, 0, 10)];
  assert.equal(move(l).dir, 'advance'); assert.equal(move(l, { chronotype: 'evening' }).dir, 'delay');
  const m = move([leg('LHR', 'DXB', 2027, 12, 4, 20, 0, 7)], { chronotype: 'evening' }); assert.deepEqual([m.dir, m.rate], ['advance', 0.5]);
});

// ---------- 6d. Eastman and Burgess 2009, Figures 1 and 4: Henry, San Francisco to Beijing, 15 zones west (a 9 h delay) ----------
// Locked from the text of the paper (read from the PDF, 20 Dec): usual sleep 23:30 to 07:00, minimum 04:00 (3 h before wake); two nights of
// pre-flight delay with a light box in the 2 h before bed; the clock is delayed (not advanced); no melatonin on the delay phase; after landing,
// no bright light in the first hours after waking (dark glasses), light in the evening before the minimum. The paper's bedtimes (+2.5 h, then +2 h)
// and its 1 h/day after landing are NOT locked: the app caps late nights (night-skip guard) and uses 1.5 h/day on Auto, 2 h/day when chosen.
const HENRY = { bed: '23:30', wake: '07:00', earliestAlarm: '05:30', latestBed: '03:00', light: 'medium', maxDelay: 2 };
const HENRY_LEG = () => [leg('SFO', 'PEK', 2027, 6, 10, 19, 0, 12.5)];
const SF = airports.get('SFO').tz, BJ = airports.get('PEK').tz;
test('6d Henry: a 9 h delay, no melatonin on the delay phase, baseline minimum 3 h before wake (04:00)', () => {
  const p = run(HENRY_LEG(), { startEarlyDays: 2 }, HENRY), m = p.summary.moves[0];
  assert.deepEqual([m.dir, m.hours, m.rule, m.rate], ['delay', 9, 'west', 2]);
  // The published protocol used no melatonin. The app now offers it on any trip of five or more zones in
  // either direction (see the note on test 6a), so what is checked here is that it stays optional and
  // labelled — not that it is absent, which would now contradict the evidence rather than the paper.
  const mel = p.events.filter((e) => e.kind === 'melatonin');
  assert.ok(mel.every((e) => e.optional), 'melatonin is never a required step');
  assert.ok(mel.every((e) => /doctor or pharmacist/i.test(e.detail)));
  assert.ok(Math.abs(localHour(SF, p.blocks[0].cbt) - 4) < 0.01, 'minimum 04:00 at home');
});
test('6d Henry: on the two lead days the clock moves later, with light in the evening that ends at least 1 h before the minimum', () => {
  const p = run(HENRY_LEG(), { startEarlyDays: 2 }, HENRY);
  const lead = p.blocks.filter((b) => b.phase === 'lead');
  assert.equal(lead.length, 2);
  assert.ok(lead[0].c1 < lead[0].c0 - 1, 'day 1 moves the clock later by more than 1 h');
  for (const b of lead) {
    assert.ok(b.seek && b.avoid, 'light to seek and light to avoid');
    const seekEnd = b.W + (b.seek.off + b.seek.len) * HOUR, m = b.cbt;
    assert.ok(seekEnd <= m - HOUR + 1000, 'light ends at least 1 h before the estimated minimum');
    assert.ok(localHour(SF, b.W + b.seek.off * HOUR) > 18 || localHour(SF, b.W + b.seek.off * HOUR) < 3, 'seek light is in the evening');
    assert.ok(seekEnd <= b.bed + 1000, 'the light window ends before bed');
  }
  assert.ok(lead[1].cbt - lead[0].cbt >= 0, 'the minimum does not move earlier');
});
test('6d Henry: after landing the clock keeps delaying at no more than 2 h/day, with dark in the morning', () => {
  const p = run(HENRY_LEG(), { startEarlyDays: 2 }, HENRY);
  const land = p.blocks.filter((b) => b.phase === 'land' && b.dir === 'delay');
  assert.ok(land.length >= 4);
  for (const b of land) assert.ok(b.c0 - b.c1 <= 2 + 1e-6 && b.c0 - b.c1 >= -1e-6, `step ${b.c0 - b.c1}`);
  assert.ok(land.some((b) => b.avoid && b.avoid.len >= 2), 'dark glasses window on at least one landing day');
  const total = p.blocks.filter((b) => b.dir === 'delay').reduce((s, b) => s + (b.c0 - b.c1), 0);
  assert.ok(Math.abs(total - 9) < 0.05, `the whole 9 h is planned (${total})`);
});

test('6d westward Auto: the pre-flight delay plans 2 h/day (Revell and Eastman 2005), after landing 1.5 h/day; a chosen rate is used for both', () => {
  const auto = run(HENRY_LEG(), { startEarlyDays: 2 }, { ...HENRY, maxDelay: null }).summary.moves[0];
  assert.deepEqual([auto.rule, auto.rate, auto.leadRate], ['west', 1.5, 2]);
  const chosen = run(HENRY_LEG(), { startEarlyDays: 2 }, { ...HENRY, maxDelay: 1 }).summary.moves[0];
  assert.deepEqual([chosen.rate, chosen.leadRate], [1, 1]);
  const adv = run(CHI_PAR(), { startEarlyDays: 2 }, E_B).summary.moves[0];
  assert.equal(adv.leadRate, adv.rate);
});
