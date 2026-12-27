// Rules checked against the specific paper each one rests on. Distinct from golden.test.js, which
// reproduces published figures: these assert that a number in rates.js still matches its source, so a
// later change has to confront the source rather than quietly drift.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plan, airportIndex } from '../engine/planner.js';
import { NAP_MIN, SEEK_EFFECTIVE_MIN, MELATONIN_LAB_BEFORE_MIDSLEEP_H, CAFFEINE_H, partialShiftHours as PARTIAL, CBT_DEFAULT_BEFORE_WAKE as CBT_BW, MID_STAY_H, SEEK_BEFORE_BED_H, SEEK_MIN_USEFUL_H, EVIDENCE, MELATONIN_MIN_ZONES, CBT_BEFORE_WAKE, CBT_UNCERTAINTY_H, AWAKE_WARN_H, breakEvenHours, directionFor, ADVANCE_MAX, ADVANCE_EVENING, DELAY_RULE_RATE, ADVANCE_UP_TO_ZONES, EVENING_DELAY_FROM_ZONES, RATES } from '../engine/rates.js';
import { zonedToUtc, localHour, HOUR } from '../engine/tz.js';

const airports = airportIndex(JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url))));
const leg = (from, to, y, mo, d, h, mi, durH) => {
  const depart = zonedToUtc(airports.get(from).tz, y, mo, d, h, mi);
  return { from, to, depart, arrive: depart + Math.round(durH * HOUR) };
};
const wrap24 = (x) => ((x % 24) + 24) % 24;
const wrap = (x) => ((x + 12) % 24 + 24) % 24 - 12;
const build = (legs, profile = {}, trip = {}) => plan({
  airports,
  profile: { bed: '23:00', wake: '07:00', light: 'medium', caffeine: 'light', chronotype: 'neutral', ...profile },
  trip: { legs, ...trip },
});

// --- naps: Brooks and Lack 2006 ---------------------------------------------------------------

test('a planned nap is 10 minutes, the length Brooks and Lack 2006 measured as best', () => {
  // n=24, naps of exactly 5/10/20/30 min after a 5 h night. The 10-minute nap improved every outcome
  // measure; 20 and 30 min lengthened later sleep latency; 30 min produced sleep inertia.
  assert.equal(NAP_MIN, 10);
  const p = build([leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 22)]);
  const naps = p.events.filter((e) => e.kind === 'nap');
  for (const n of naps) {
    assert.equal(Math.round((n.end - n.start) / 60000), 10, 'nap length in minutes');
  }
});

test('nap advice claims only what Brooks and Lack measured', () => {
  // Corrected 26 Dec. The old wording said a 20-minute nap "made it harder to get to sleep that night".
  // Brooks and Lack tested for about 3 h after the nap and never followed that night's sleep; the longer
  // sleep latency they report is in that post-nap testing, where it means LESS sleepiness, not a worse
  // night. Sleep inertia after 30 min is reported, so that stays.
  const p = build([leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 22)]);
  const naps = p.events.filter((e) => e.kind === 'nap');
  if (!naps.length) return;
  for (const n of naps) {
    assert.match(n.detail, /10 minutes/);
    assert.match(n.detail, /groggy/, 'sleep inertia is reported and stays');
    assert.ok(!/that night/.test(n.detail) || /says nothing about how you will sleep that night/.test(n.detail),
      'must not claim an effect on that night\'s sleep, which was never measured');
  }
});

// --- light duration: Chang 2012, St Hilaire 2012, Burgess 2003, Paul 2009 ----------------------

test('a bright-light step tells the traveller they do not need the whole window', () => {
  // Chang 2012: 12 min of 10,000 lux gave 1.07 h of delay against 2.65 h for 4 hours — over five times
  // more shift per minute. St Hilaire 2012: 1 h gives 40% of the 6.7 h curve's amplitude. Burgess 2003:
  // intermittent equals continuous. A 3 h instruction that nobody follows is worth less than 20 minutes
  // that they do, which is the whole lesson of the field trials.
  assert.ok(SEEK_EFFECTIVE_MIN >= 15 && SEEK_EFFECTIVE_MIN <= 30, 'effective dose sits in the measured range');
  const p = build([leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8)]);
  const seeks = p.events.filter((e) => e.kind === 'light_seek');
  assert.ok(seeks.length > 0);
  for (const e of seeks) {
    assert.match(e.detail, new RegExp(`${SEEK_EFFECTIVE_MIN} minutes`), 'states the effective dose');
    // Corrected 26 Dec: Chang 2012 gives 12 min = about 40% of the 4-hour result and 1 h = about 58%, so a
    // short window is efficient per minute but is NOT most of the shift. Say short helps, longer helps more.
    assert.ok(!/does most of the work/.test(e.detail), 'must not claim a short window does most of the shift');
    assert.match(e.detail, /helps/, 'says a short window is still worth doing');
  }
});

test('the daylight version also says that splitting the light up is fine', () => {
  const p = build([leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8)]);
  const day = p.events.filter((e) => e.kind === 'light_seek' && e.daylight);
  assert.ok(day.length > 0, 'at least one window falls in daylight');
  for (const e of day) assert.match(e.detail, /splitting it up/);
});

// --- melatonin: Burgess 2010 ------------------------------------------------------------------

test('the lab melatonin timing is anchored to mid-sleep, for any sleep schedule', () => {
  // Burgess 2010 puts the low-dose advance peak 10.2 h before the midpoint of sleep, and recommends that
  // anchor over bedtime because the DLMO-to-bedtime interval runs from -0.3 to 5.8 h between people.
  // Checked across three different schedules: a bedtime anchor would only match on one of them.
  assert.equal(MELATONIN_LAB_BEFORE_MIDSLEEP_H, 10.2);
  const cases = [
    { bed: '23:00', wake: '07:00' },   // mid-sleep 03:00 -> 16:48
    { bed: '00:30', wake: '08:00' },   // mid-sleep 04:15 -> 18:03
    { bed: '22:00', wake: '05:00' },   // mid-sleep 01:30 -> 15:18
  ];
  for (const c of cases) {
    const p = build([leg('ORD', 'CDG', 2027, 7, 14, 16, 30, 9)], { ...c, melatoninTiming: 'lab', earliestAlarm: '03:00', latestBed: '03:00' }, { startEarlyDays: 4 });
    const lab = p.events.filter((e) => e.kind === 'melatonin' && e.lab);
    if (!lab.length) continue;
    const bedH = Number(c.bed.split(':')[0]) + Number(c.bed.split(':')[1]) / 60;
    const wakeH = Number(c.wake.split(':')[0]) + Number(c.wake.split(':')[1]) / 60;
    const expect = wrap24(bedH + wrap24(wakeH - bedH) / 2 - MELATONIN_LAB_BEFORE_MIDSLEEP_H);
    const first = localHour('America/Chicago', lab[0].start);
    assert.ok(Math.abs(wrap(first - expect)) < 0.1, `${c.bed}-${c.wake}: first dose ${first.toFixed(2)}, expected ${expect.toFixed(2)}`);
  }
});

test('lab melatonin timing is labelled as untested on flights', () => {
  // No field trial has ever tested curve-timed melatonin. The 12 trials that support melatonin at all
  // gave it at local bedtime. The traveller has to be told which of the two they are looking at.
  const p = build([leg('ORD', 'CDG', 2027, 7, 14, 16, 30, 9)], { melatoninTiming: 'lab', earliestAlarm: '03:00', latestBed: '03:00' }, { startEarlyDays: 4 });
  for (const e of p.events.filter((x) => x.kind === 'melatonin' && x.lab)) {
    assert.match(e.detail, /not been tested on flights/);
    assert.match(e.detail, /doctor or pharmacist/);
  }
});

test('the default melatonin timing stays at local bedtime, where the field trials put it', () => {
  // Morgenthaler 2007 grades timed melatonin "Standard" for jet lag on 12 double-blind placebo-controlled
  // field trials, all dosing at local bedtime. That is the better-evidenced of the two timings and stays
  // the default; the curve timing is opt-in.
  const p = build([leg('ORD', 'CDG', 2027, 7, 14, 16, 30, 9)]);
  const mel = p.events.filter((e) => e.kind === 'melatonin');
  assert.ok(mel.length > 0 && mel.every((e) => !e.lab), 'default plan uses the bedtime timing');
  const beds = new Map(p.events.filter((e) => e.kind === 'sleep').map((e) => [e.start, true]));
  for (const e of mel) assert.ok(beds.has(e.start), 'each dose sits at a sleep onset');
});

// --- caffeine: Drake 2013 ---------------------------------------------------------------------

test('the caffeine cut-off is 6 h, the shortest interval Drake 2013 still found disruptive', () => {
  // 400 mg at 0, 3 AND 6 h before bed all significantly disturbed sleep against placebo. Six hours is the
  // evidence-backed floor, not a safe margin, so it must not be shortened without a newer trial.
  assert.equal(CAFFEINE_H, 6);
  const p = build([leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8)], { caffeine: 'heavy' });
  const cut = p.events.filter((e) => e.kind === 'caffeine_cutoff');
  const sleeps = p.events.filter((e) => e.kind === 'sleep').map((e) => e.start);
  for (const c of cut) {
    const next = sleeps.find((s) => s > c.start);
    if (next) assert.ok((next - c.start) / HOUR >= CAFFEINE_H - 0.01, `only ${((next - c.start) / HOUR).toFixed(1)} h before sleep`);
  }
});

// --- trip-length regimes: Arendt 2009 ---------------------------------------------------------

const ROUND = (days) => [leg('ORD', 'CDG', 2027, 7, 14, 18, 0, 8), leg('CDG', 'ORD', 2027, 7, 15 + days, 10, 0, 9)];

test('Arendt 2009\'s three trip-length regimes each produce a different plan', () => {
  // 1-2 days: do not adapt. 3-5 days: get the nadir inside the sleep period (partial). Over 5: full.
  // The middle regime was missing before 25 Dec — a four-day trip got a full seven-hour shift and then the
  // same shift again in reverse on the way home.
  const outward = (days) => {
    const p = plan({ airports, profile: { bed: '23:00', wake: '07:00', light: 'medium', caffeine: 'light', chronotype: 'neutral' }, trip: { legs: ROUND(days) } });
    return { p, move: (p.summary.moves || []).find((m) => m.journey === 0) };
  };
  const one = outward(1);
  assert.ok(one.p.shortTrip, 'a one-day stay keeps home time');

  for (const days of [2, 4]) {
    const { move } = outward(days);
    assert.ok(move, `${days} days: expected an outward move`);
    assert.equal(move.partial, true, `${days} days should be partial`);
    assert.ok(move.hours < move.fullHours, `${days} days: ${move.hours} should be under ${move.fullHours}`);
    assert.match(move.rule, /-partial$/);
  }

  for (const days of [5, 7, 14]) {
    const { move } = outward(days);
    assert.equal(move.partial, false, `${days} days should be a full shift`);
    assert.equal(move.hours, move.fullHours);
  }
});

test('a partial shift leaves just enough to keep the body-clock low inside the sleep period', () => {
  // Fully aligned the nadir sits CBT_DEFAULT_BEFORE_WAKE hours before wake. Advancing, it stays inside the
  // sleep window while the clock is up to that many hours short; delaying, up to sleepLen minus that.
  // E1, 26 Dec: the allowance now keeps CBT_UNCERTAINTY_H back as a margin. Spending it to the last minute
  // put the nadir exactly at wake (advance) or exactly at bedtime (delay), so half of travellers -- the
  // estimate's own error bar -- would have had it fall OUTSIDE sleep, which is what the rule exists to stop.
  const { partialShiftHours, CBT_DEFAULT_BEFORE_WAKE } = require2();
  const advAllow = CBT_DEFAULT_BEFORE_WAKE - CBT_UNCERTAINTY_H;
  const delAllow = 8 - CBT_DEFAULT_BEFORE_WAKE - CBT_UNCERTAINTY_H;
  assert.equal(partialShiftHours(7, 'advance', 8), 7 - advAllow);
  assert.equal(partialShiftHours(9, 'delay', 8), 9 - delAllow);
  assert.equal(partialShiftHours(1, 'advance', 8), 0, 'never negative');
  assert.equal(partialShiftHours(5, 'none', 8), 5, 'no direction, no cap');
  // The property itself: whatever misalignment is left behind, the nadir still sits inside the sleep
  // period even if the estimate is wrong by the full published uncertainty, in either direction.
  for (const sleepLen of [6, 7, 8, 9]) {
    for (const hours of [4, 6, 8, 10, 12]) {
      const advLeft = hours - partialShiftHours(hours, 'advance', sleepLen);
      const delLeft = hours - partialShiftHours(hours, 'delay', sleepLen);
      assert.ok(advLeft + CBT_UNCERTAINTY_H <= CBT_DEFAULT_BEFORE_WAKE + 1e-9,
        `advance ${hours}h on ${sleepLen}h sleep leaves ${advLeft}h, which puts the low past wake if the estimate is early`);
      assert.ok(delLeft + CBT_UNCERTAINTY_H <= Math.max(0, sleepLen - CBT_DEFAULT_BEFORE_WAKE) + 1e-9,
        `delay ${hours}h on ${sleepLen}h sleep leaves ${delLeft}h, which puts the low before bedtime if the estimate is late`);
    }
  }
});

function require2() {
  // rates.js is ESM; this keeps the assertion above readable without a second import block at the top.
  return { partialShiftHours: PARTIAL, CBT_DEFAULT_BEFORE_WAKE: CBT_BW };
}

// --- in transit: Bin, Postnova and Cistulli 2019 ------------------------------------------------

test('a long flight or stopover gets dark advice, which it used to get nothing of', () => {
  // Reviewing 13 real-travel studies of which 9 found no effect at all, Bin 2019 names the gap directly:
  // studies that "schedule darkness as well as light, in the periods before, during, and after flight".
  // Before 26 Dec this engine gave no light or dark advice at all until the traveller had landed, so a
  // 27-hour transit with the body-clock low passing straight through it was unaddressed.
  const l1 = leg('MEL', 'SIN', 2027, 1, 20, 21, 0, 7.75);
  const l2 = { from: 'SIN', to: 'LHR', depart: l1.arrive + 5 * HOUR, arrive: l1.arrive + Math.round(19.25 * HOUR) };
  const p = plan({ airports, profile: { bed: '23:00', wake: '07:00', light: 'medium', caffeine: 'light', chronotype: 'neutral' }, trip: { legs: [l1, l2] } });
  const before = p.events.filter((e) => e.kind.startsWith('light_') && e.start < l2.arrive);
  assert.ok(before.length > 0, 'no light or dark advice before landing');
  assert.ok(before.every((e) => e.kind === 'light_avoid'),
    'transit advice must be darkness only: a seek window needs a normal day to sit against, and the first version placed delay light 12 h from the minimum');
  for (const e of before) {
    assert.equal(e.inTransit, true);
    assert.match(e.detail, /eye mask/);
    assert.doesNotMatch(e.detail, /sunglasses outdoors/, 'cabin advice must not tell people to wear sunglasses outdoors');
  }
});

test('transit advice claims no clock shift for itself', () => {
  // A cabin and a terminal are not controlled light environments. The traveller is told the direction;
  // the arithmetic assumes nothing happened, so a missed eye mask cannot put the rest of the plan out.
  const l1 = leg('MEL', 'SIN', 2027, 1, 20, 21, 0, 7.75);
  const l2 = { from: 'SIN', to: 'LHR', depart: l1.arrive + 5 * HOUR, arrive: l1.arrive + Math.round(19.25 * HOUR) };
  const p = plan({ airports, profile: { bed: '23:00', wake: '07:00', light: 'medium', caffeine: 'light', chronotype: 'neutral' }, trip: { legs: [l1, l2] } });
  for (const b of p.blocks.filter((x) => x.phase === 'transit')) {
    assert.equal(b.c0, b.c1, 'a transit block must not move the planned clock position');
  }
});

test('the departure day is still left alone when no preparation was asked for', () => {
  // Eastman and Burgess Figure 5 shows nothing before the flight when no pre-flight shifting was chosen.
  // An earlier version of the transit rule caught the departure day, because the flight starts inside it.
  const p = plan({ airports, profile: { bed: '00:30', wake: '08:00', light: 'medium', caffeine: 'light', chronotype: 'neutral' },
    trip: { legs: [leg('ORD', 'CDG', 2027, 7, 14, 16, 30, 9)] } });
  const dep = p.events.find((e) => e.kind === 'flight').start;
  const sameDay = p.blocks.filter((b) => b.W < dep && b.nextWake > dep);
  for (const b of sameDay) assert.equal(b.phase, null, 'the day you fly out is not a transit day');
});

// --- light must not be prescribed into bedtime -------------------------------------------------

test('a bright-light window always finishes before the wind-down, or is not given at all', () => {
  // For a trip that moves the clock later, evening light is what does the moving, so the response curve
  // pulls the window towards bedtime — it used to end half an hour before it. The app also promises never
  // to trade sleep for clock speed, and a step that says "get bright light, but it may cost you tonight's
  // sleep" is not advice. The window now stops before the wind-down begins, and where it cannot, no light
  // step is given for that day.
  const routes = [
    ['MEL', 'LHR', 2027, 1, 20, 21, 0, 21], ['LHR', 'JFK', 2027, 3, 2, 10, 0, 8],
    ['SFO', 'PEK', 2027, 9, 8, 12, 0, 12], ['ORD', 'CDG', 2027, 7, 14, 18, 0, 8],
    ['SYD', 'LAX', 2027, 6, 10, 11, 0, 13.5], ['JFK', 'LHR', 2027, 3, 2, 19, 0, 7],
  ];
  let seen = 0;
  for (const r of routes) {
    for (const pr of [{}, { chronotype: 'evening' }, { bed: '00:30', wake: '08:00' }]) {
      const p = build([leg(...r)], pr);
      for (const b of p.blocks) {
        if (!b.seek) continue;
        const ends = b.W + (b.seek.off + b.seek.len) * HOUR;
        const gap = (b.bed - ends) / HOUR;
        assert.ok(gap >= SEEK_BEFORE_BED_H - 0.01,
          `${r[0]}->${r[1]}: light ends ${gap.toFixed(2)} h before bed, inside the wind-down`);
        assert.ok((b.seek.len) >= SEEK_MIN_USEFUL_H - 0.01,
          `${r[0]}->${r[1]}: a ${(b.seek.len * 60).toFixed(0)} min window is below one effective dose`);
        seen++;
      }
    }
  }
  assert.ok(seen > 50, `only ${seen} windows checked`);
});

test('no light step is given once there is nothing left to shift', () => {
  const p = build([leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 21)]);
  const land = p.blocks.filter((b) => b.phase === 'land');
  const last = land[land.length - 1];
  assert.equal(Math.abs(last.mis) < 0.5, true, 'the last day should be matched');
  assert.equal(last.seek, null, 'a matched day needs no bright light');
});

// --- every step says what it rests on ----------------------------------------------------------

test('every step carries an evidence grade, and the grades match the sources', () => {
  // No competitor app shows this. Timeshifter, Entrain, Rephase, Dawnward, Clockblock and The Jetlag Fix
  // all present a well-evidenced step and a thin one in the same voice, and none has a published trial.
  const p = build([leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 21)], { melatonin: true });
  const kinds = new Set(p.events.map((e) => e.kind));
  assert.ok(kinds.size >= 5, 'expected a varied plan to check');
  for (const e of p.events) {
    assert.ok(e.evidence, `${e.kind} carries no evidence record`);
    assert.ok(['A', 'B', 'C', null].includes(e.evidence.grade), `${e.kind}: odd grade ${e.evidence.grade}`);
    assert.ok(e.evidence.basis, `${e.kind}: no basis given`);
    // a graded step is making a claim and has to justify it; an ungraded row (your flight, your wake
    // time) is not advice, so a short line is right
    if (e.evidence.grade) assert.ok(e.evidence.basis.length > 60, `${e.kind}: a graded step needs a real basis`);
  }
  // the gradings that matter most: melatonin is the only Standard-grade therapy the AASM lists for jet
  // lag, and timed light is only an Option. The app is built light-first, so this must not drift.
  assert.equal(EVIDENCE.melatonin.grade, 'A');
  assert.equal(EVIDENCE.melatonin.aasm, true);
  assert.equal(EVIDENCE.light_seek.grade, 'C');
  assert.equal(EVIDENCE.light_seek.aasm, true);
  assert.match(EVIDENCE.light_seek.basis, /only one controlled trial/i);
});

test('travel fatigue is handled as its own thing, not as jet lag', () => {
  // Bin 2019 names it directly as what jet-lag studies neglect. It comes from the flight itself — dry
  // air, pressurisation, sitting still — so it appears on a long flight that crosses no zones at all.
  const long = build([leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 21)]);
  const f = long.events.filter((e) => e.kind === 'fatigue');
  assert.equal(f.length, 1);
  assert.match(f[0].detail, /Separate from jet lag/);
  assert.ok(f[0].optional, 'never a required step');

  // a long north-south flight crosses no zones and still gets it
  const noZones = build([leg('LHR', 'JNB', 2027, 1, 20, 20, 0, 11)]);
  assert.equal(noZones.events.filter((e) => e.kind === 'fatigue').length, 1,
    'a long flight across no time zones still causes travel fatigue');

  // a short hop does not
  const hop = build([leg('SYD', 'MEL', 2027, 1, 20, 9, 0, 1.5)]);
  assert.equal(hop.events.filter((e) => e.kind === 'fatigue').length, 0);
});

test('the body-clock low is published with its uncertainty, not as a bare time', () => {
  // The app places it 3 h before habitual wake. Measured group means run 1.7 to 4.2 h, with individual
  // SDs of 1.0 to 2.2 h on top, so a bare time would claim a precision nobody has.
  const p = build([leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 21)]);
  assert.equal(typeof p.cbtUncertaintyH, 'number');
  assert.ok(p.cbtUncertaintyH >= 1 && p.cbtUncertaintyH <= 2, `${p.cbtUncertaintyH} h is outside the measured spread`);
});

test('events come out in time order whatever pass created them', () => {
  const p = build([leg('MEL', 'SIN', 2027, 1, 20, 21, 0, 7.75), leg('SIN', 'LHR', 2027, 1, 23, 23, 30, 14.25)]);
  const t = p.events.map((e) => e.start);
  assert.deepEqual(t, [...t].sort((a, b) => a - b));
});

// docs/MODEL.md is what the About page and the planner notes are written from. Every number it states
// has to be the number the engine actually uses, or the doc quietly becomes fiction.
test('MODEL.md states the numbers the engine actually uses', () => {
  const md = readFileSync(new URL('../docs/MODEL.md', import.meta.url), 'utf8');
  assert.ok(md.includes(`${MELATONIN_LAB_BEFORE_MIDSLEEP_H} h before mid-sleep`),
    'MODEL.md does not state the lab melatonin timing the engine uses');
  assert.ok(md.includes(`${MELATONIN_MIN_ZONES} or more zones`),
    'MODEL.md does not state the melatonin zone threshold the engine uses');
  assert.ok(!/lab timing, about 4\.5 h before usual bedtime/.test(md),
    'MODEL.md still gives the superseded melatonin timing as current');
  assert.ok(md.includes(`2 to ${CBT_BEFORE_WAKE[1]} h before wake`),
    'MODEL.md disagrees with CBT_BEFORE_WAKE on where the body-clock minimum sits');
  // caffeine: the 20 Dec full-read audit said 8 h and was wrong; the engine keeps 6 h
  assert.equal(CAFFEINE_H, 6, 'caffeine cut-off changed: the audit that said 8 h was wrong');
});

// --- long waking stretches: the app must not advise a nap it has not scheduled ------------------

test('a stretch long enough to earn the 24 h warning also gets the nap that warning recommends', () => {
  // Found 26 Dec. IST->LAX woke at 21:00 on the plane and had no sleep until 23:00 the following night:
  // 26 h awake, a warning saying "take a short nap if you can", and zero nap steps in the whole plan.
  // The nap pass only fired after a night on a plane and anchored on 13:30 of the wake's own date, which
  // was already past. The app now places the nap wherever the guards allow, at the same length.
  const p = build([leg('IST', 'LAX', 2027, 12, 17, 21, 0, 16.1)],
    { bed: '00:00', wake: '06:00', chronotype: 'evening', melatonin: false, earliestAlarm: '05:00', latestBed: '02:00' },
    { startEarlyDays: 0 });
  const sleeps = p.events.filter((e) => e.kind === 'sleep').sort((a, b) => a.start - b.start);
  let worst = 0, span = null;
  for (let i = 1; i < sleeps.length; i++) {
    const gap = (sleeps[i].start - sleeps[i - 1].end) / 3600000;
    if (gap > worst) { worst = gap; span = [sleeps[i - 1].end, sleeps[i].start]; }
  }
  assert.ok(worst > AWAKE_WARN_H, `this trip should still produce a long stretch, got ${worst.toFixed(1)} h`);
  const naps = p.events.filter((e) => e.kind === 'nap' && e.start >= span[0] && e.start < span[1]);
  assert.equal(naps.length, 1, 'the long stretch carries exactly one nap');
  assert.equal(naps[0].optional, true, 'and it stays optional');
  // the guards that protect the following night still hold
  assert.ok(naps[0].start > span[0] + 3 * 3600000, 'not straight after waking');
  // N1, 26 Dec: this nap must not undercut the older "no nap after a long sleep on the plane" rule. The
  // line is being awake LONGER than the last sleep lasted, by which point sleep pressure has rebuilt past
  // whatever that sleep relieved. Checked here against the sleep that actually precedes the stretch.
  const before = sleeps.filter((s) => s.end <= naps[0].start).pop();
  assert.ok((naps[0].start - before.end) / 3600000 >= (before.end - before.start) / 3600000,
    'the nap comes only after longer awake than the last sleep lasted');
  assert.ok(naps[0].end < span[1] - 6 * 3600000, 'well clear of the next bedtime, so it cannot cost that sleep');
  const seeks = p.events.filter((e) => e.kind === 'light_seek');
  for (const s of seeks) assert.ok(!(naps[0].start < s.end && s.start < naps[0].end), 'never inside a bright-light window');
  // and the warning the nap answers is still shown
  assert.ok(p.warnings.some((w) => /awake for about/.test(w)), 'the warning stays: the nap softens it, it does not cancel it');
});

// --- direction boundary: the break-even of the traveller's own rates (review4 S4) ---------------

test('the published boundaries ARE the break-even of their rate pairs', () => {
  // This is the whole justification for computing the boundary rather than hardcoding it: Eastman and
  // Burgess's 7/8 boundary and the night-owl 6 are not two separate findings, they are one formula
  // evaluated for two rate pairs. If these stop matching, the formula is not describing the sources.
  assert.equal(breakEvenHours(ADVANCE_MAX, DELAY_RULE_RATE), ADVANCE_UP_TO_ZONES + 1);
  assert.equal(breakEvenHours(ADVANCE_EVENING, RATES.delay.slow), EVENING_DELAY_FROM_ZONES);
});

test('a traveller on Auto keeps exactly the old boundary', () => {
  assert.equal(directionFor(7, 'neutral').boundary, ADVANCE_UP_TO_ZONES + 1);
  assert.equal(directionFor(7, 'evening').boundary, EVENING_DELAY_FROM_ZONES);
  // and so does one whose chosen rates happen to be the Auto pair
  assert.equal(directionFor(7, 'neutral', { advance: 1, delay: 2, delayChosen: true }).boundary, 8);
  assert.equal(directionFor(7, 'evening', { advance: 0.5, delay: 1.5, delayChosen: true }).boundary, 6);
});

test('the boundary stays as published, whatever rates the traveller picks', () => {
  // S4 was built and reverted on 27 Dec. Following the break-even either advanced a body clock further
  // than any study covers (9.6 h at advance 1 / delay 1.5) or, once capped to the published range, made
  // the seven days after arrival measurably worse (2.42 -> 2.63 and 2.64 -> 2.89 over 500 trips a seed).
  // The identity is still true and still tested above; it just does not choose direction.
  for (const advance of [0.5, 1]) for (const delay of [1, 1.5, 2]) {
    assert.equal(directionFor(7, 'neutral', { advance, delay, delayChosen: true }).boundary, ADVANCE_UP_TO_ZONES + 1);
    assert.equal(directionFor(7, 'evening', { advance, delay, delayChosen: true }).boundary, EVENING_DELAY_FROM_ZONES);
  }
  assert.equal(directionFor(9, 'neutral', { advance: 1, delay: 1.5, delayChosen: true }).dir, 'delay');
  assert.equal(directionFor(11, 'neutral', { advance: 1, delay: 1, delayChosen: true }).dir, 'delay');
});

test('a long day for this traveller, not a long day in the abstract, earns the nap', () => {
  // F1, 27 Dec. CASA's 16 h is a duty period; a person habitually awake 17.5 h is not on duty. Against a
  // flat 16 h this trip — Melbourne to Sydney, no time-zone change at all — produced ten naps.
  const hop = [leg('MEL', 'SYD', 2027, 3, 2, 10, 0, 1.5)];
  const owlish = { bed: '00:00', wake: '06:30', earliestAlarm: '06:00', latestBed: '01:00' };
  assert.equal(build(hop, owlish).events.filter((e) => e.kind === 'nap').length, 0,
    'a zone-less hop must not nap someone just because their normal day is long');
  assert.equal(build(hop, { bed: '23:00', wake: '07:00' }).events.filter((e) => e.kind === 'nap').length, 0);
  // but a real long-haul still earns one, for both kinds of sleeper
  for (const prof of [owlish, { bed: '23:00', wake: '07:00' }]) {
    const n = build([leg('MEL', 'LHR', 2027, 3, 2, 21, 0, 22)], prof).events.filter((e) => e.kind === 'nap').length;
    assert.ok(n >= 1, `a 22 h flight should still earn a nap, got ${n}`);
  }
});
