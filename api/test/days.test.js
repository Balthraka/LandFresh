import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plan, airportIndex } from '../engine/planner.js';
import { zonedToUtc, fmtClock12 } from '../engine/tz.js';
import { buildDays, dayLabel, adjustRanges, watchChange, longHaulNote, gapAfterLanding, journeysOf, withJourneyZones } from '../web/src/days.js';

const airports = airportIndex(JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url))));
const profile = { bed: '23:00', wake: '07:00', chronotype: 'neutral', light: 'medium', caffeine: 'light', earliestAlarm: '05:30', latestBed: '01:30', maxAdvance: 1, maxDelay: 1.5, melatonin: true };
const at = (ap, d, h) => zonedToUtc(airports.get(ap).tz, 2027, 1, d, h, 0);
const trip = { startEarlyDays: 2, shortTrip: false, legs: [
  { from: 'MEL', to: 'LHR', depart: at('MEL', 20, 21), arrive: at('LHR', 21, 17) },
  { from: 'LHR', to: 'MEL', depart: at('LHR', 30, 21), arrive: new Date(Date.UTC(2027, 1, 1, 8)).getTime() }] };
const raw = plan({ airports, profile, melatonin: true, trip });
const journeys = journeysOf(raw, trip, airports);
const p = withJourneyZones(raw, journeys);
const items = buildDays(p, journeys, profile);

test('each journey is one entry, in order, and stays in its departure zone until it lands', () => {
  const f = items.filter((i) => i.type === 'flight');
  assert.deepEqual(f.map((i) => i.journey.zone), ['Australia/Melbourne', 'Europe/London']);
  assert.equal(f[0].journey.shiftHours, -11);
  for (let i = 1; i < items.length; i++) assert.ok(items[i].t >= items[i - 1].t);
});

test('a flight is covered from take-off to landing with no unexplained gap, connections included', () => {
  const via = { startEarlyDays: 0, shortTrip: false, legs: [
    { from: 'MEL', to: 'SIN', depart: at('MEL', 20, 9), arrive: at('SIN', 20, 15) },
    { from: 'SIN', to: 'LHR', depart: at('SIN', 20, 18), arrive: at('LHR', 21, 1) }] };
  for (const t of [trip, via]) {
    const r = plan({ airports, profile, melatonin: true, trip: t }); const js = journeysOf(r, t, airports);
    for (const it of buildDays(withJourneyZones(r, js), js, profile).filter((i) => i.type === 'flight')) {
      let at_ = it.journey.start;
      for (const row of it.rows) { if (!row.end) continue; assert.ok(row.start - at_ < 0.25 * 3600000 + 1, 'gap'); at_ = Math.max(at_, row.end); }
      assert.ok(it.journey.end - at_ < 0.25 * 3600000 + 1, 'gap before landing');
      assert.equal(it.rows.filter((x) => x.type === 'takeoff').length, it.journey.legs.length);
    }
    if (t === via) { assert.equal(js.length, 1); assert.equal(js[0].zone, 'Australia/Melbourne'); }
  }
});

test('a bedtime after midnight stays with the day it ends', () => {
  for (const d of items.filter((i) => i.type === 'day')) {
    const sleep = d.rows.find((e) => e.kind === 'sleep');
    if (sleep) assert.ok(sleep.start - d.t < 24 * 3600000 && sleep.start >= d.t);
  }
});

test('ordinary days are folded and the list is much shorter than the events', () => {
  assert.ok(items.some((i) => i.type === 'usual' && i.count >= 2));
  assert.ok(items.length < 40, `${items.length} entries`);
});

test('labels and adjustment dates read sensibly', () => {
  const city = (c) => airports.get(c).city;
  const labels = items.filter((i) => i.type === 'day').map((i) => dayLabel(p, i, city));
  assert.ok(labels.includes('Day before you fly') && labels.includes('Day you fly') && labels.some((l) => /^Day \d+ in London$/.test(l)), labels.join(', '));
});

test('adjustment ranges come from the plan: hours and hours a day, never a day count', () => {
  const r = adjustRanges(p, journeys);
  assert.ok(r.length >= 1);
  for (const x of r) { assert.ok(x.rate >= x.slow - 1e-9 || x.evening || x.rate >= 0.5); assert.ok(x.hours > 0); assert.equal(x.fastDays, undefined); assert.equal(x.slowDays, undefined); }
});

test('12-hour times', () => {
  assert.equal(fmtClock12('UTC', Date.UTC(2027, 0, 1, 0, 0)), '12 am');
  assert.equal(fmtClock12('UTC', Date.UTC(2027, 0, 1, 22, 30)), '10:30 pm');
});

test('watch change: short trips just move the clock; past 12 hours the date line moves the date', () => {
  assert.equal(watchChange(-11), 'turn your watch back 11 h');
  assert.equal(watchChange(5.5), 'turn your watch forward 5 h 30 m');
  assert.equal(watchChange(23), 'turn your watch back 1 h and move the date forward a day, because you cross the date line');
  assert.equal(watchChange(-19), 'turn your watch forward 5 h and move the date back a day, because you cross the date line');
});

test('the long-haul note says why the clock moves later, only for the delay rules', () => {
  assert.match(longHaulNote({ dir: 'delay', rule: 'delay-8' }), /8 or more zones east/);
  assert.equal(longHaulNote({ dir: 'advance', rule: 'advance' }), null);
});

test('every quiet stretch after a landing gets a row, up to 30 hours', () => {
  const fl = { type: 'flight', journey: { end: 1000 * 3600000 } };
  const day = (hAfter) => ({ type: 'day', t: 1000 * 3600000 + hAfter * 3600000 });
  assert.equal(gapAfterLanding(fl, day(0.1)), null);
  for (const h of [1, 9, 15, 17, 29]) assert.equal(gapAfterLanding(fl, day(h)), fl.journey, `${h} h`);
  assert.equal(gapAfterLanding(fl, day(31)), null);
  assert.equal(gapAfterLanding({ type: 'day' }, day(5)), null);
  // in real plans, no day card that follows a landing is more than 30 h after it
  const afterFlight = items.map((it, k) => [items[k - 1], it]).filter(([a]) => a && a.type === 'flight');
  for (const [a, b] of afterFlight) if (b.type === 'day') assert.ok(b.t - a.journey.end < 30 * 3600000);
});

test('after each landing the clock is that airport\'s local time; on a short trip it stays home time', async () => {
  const { journeyZoneAt } = await import('../web/src/days.js');
  const via = { startEarlyDays: 0, shortTrip: false, legs: [
    { from: 'MEL', to: 'BKK', depart: at('MEL', 20, 13), arrive: at('BKK', 20, 20) },
    { from: 'BKK', to: 'IST', depart: at('BKK', 21, 0), arrive: at('IST', 21, 6) }] };
  const r = plan({ airports, profile, melatonin: true, trip: via }); const js = journeysOf(r, via, airports); const j = js[0];
  assert.equal(js.length, 1);
  assert.equal(journeyZoneAt(j, j.start).tz, 'Australia/Melbourne');
  assert.equal(journeyZoneAt(j, j.legs[0].end - 1).tz, 'Australia/Melbourne');
  assert.equal(journeyZoneAt(j, j.legs[0].end).tz, airports.get('BKK').tz);
  assert.equal(journeyZoneAt(j, j.legs[1].start).tz, airports.get('BKK').tz);
  assert.equal(journeyZoneAt(j, j.legs[1].end).tz, airports.get('IST').tz);
  assert.equal(j.legs[0].shiftHours + j.legs[1].shiftHours, j.shiftHours, 'landing changes add up to the whole change');
  for (const e of withJourneyZones(r, js).events.filter((x) => x.kind !== 'flight' && x.start >= j.start && x.start < j.end)) assert.equal(e.tz, journeyZoneAt(j, e.start).tz);
  const sj = journeysOf(r, { ...via, shortTrip: true }, airports);
  assert.equal(journeyZoneAt(sj[0], sj[0].end).tz, 'Australia/Melbourne');
});

// --- what the summary line promises (review4 N2 and S3) ----------------------------------------

const roundTrip = (from, to, flightH, daysThere) => {
  const dep = zonedToUtc(airports.get(from).tz, 2027, 3, 2, 10, 0);
  const back = dep + Math.round(flightH * 3600000) + daysThere * 24 * 3600000;
  return { startEarlyDays: 0, legs: [
    { from, to, depart: dep, arrive: dep + Math.round(flightH * 3600000) },
    { from: to, to: from, depart: back, arrive: back + Math.round(flightH * 3600000) }] };
};
const rangesFor = (t) => {
  const p = plan({ airports, profile, trip: t });
  return adjustRanges(p, journeysOf(p, t, airports));
};

// N2: a 3-zone stay of 3 to 5 days asks for no shift at all, because the low point is already inside
// sleep. The line used to be dropped entirely (hours < 0.5), so the page said nothing and the traveller
// had no idea why their plan had no light or melatonin steps.
test('a stay too short to be worth shifting says so instead of saying nothing', () => {
  const r = rangesFor(roundTrip('SYD', 'SIN', 8, 3));
  assert.ok(r.length >= 1, 'the outbound journey still gets a line');
  assert.equal(r[0].noShift, true, 'and it is marked as the no-shift case');
  assert.ok(r[0].zones >= 3, 'this is not the under-3-zones case, which is handled separately');
});

test('the same trip over a longer stay goes back to an ordinary shift', () => {
  const r = rangesFor(roundTrip('SYD', 'SIN', 8, 6));
  assert.ok(r.length >= 1);
  assert.ok(!r[0].noShift, 'past 120 h the plan shifts normally');
  assert.ok(r[0].hours >= 0.5);
});

// S3: on a short stay far away the target can exceed what the clock can cover at its daily rate. The
// plan runs at full rate and still falls short, so the page must not print the target as if reachable.
test('a target the stay cannot deliver is flagged as a shortfall', () => {
  const r = rangesFor(roundTrip('SYD', 'JFK', 21, 4));
  assert.ok(r.length >= 1);
  assert.ok(r[0].shortfall != null, 'asking far more than the daily rate covers must be flagged');
  assert.ok(r[0].shortfall < r[0].hours, 'and what is reachable is less than what is asked');
  assert.ok(Math.abs(r[0].shortfall - r[0].rate * (r[0].stayH / 24)) < 0.11, 'the figure is rate times days there');
});

test('a target the stay can deliver carries no shortfall', () => {
  const r = rangesFor(roundTrip('LHR', 'JFK', 8, 4));
  assert.ok(r.length >= 1);
  assert.equal(r[0].shortfall, null, '1.5 h at 1.5 h a day over 4 days is comfortably reachable');
  // the homecoming leg has no stay after it, so it can never carry a shortfall figure
  for (const x of r.slice(1)) assert.equal(x.shortfall, null, 'no stay, no shortfall claim');
});
