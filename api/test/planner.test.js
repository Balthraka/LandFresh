import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, PlanError, normalizeProfile } from '../engine/planner.js';
import { localHour, localParts } from '../engine/tz.js';
import { airports, PROFILE, H, leg } from './helpers.js';
import { zonedToUtc } from '../engine/tz.js';

const run = (legs, extra = {}, profile = {}) => plan({ airports, profile: { ...PROFILE, ...profile }, trip: { legs, ...extra } });
const MEL_LHR = () => [leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 22)];
const JFK_LHR = () => [leg('JFK', 'LHR', 2027, 3, 2, 19, 0, 7)];
const LHR_JFK = () => [leg('LHR', 'JFK', 2027, 3, 2, 10, 0, 8)];

test('westbound (delay) trip adapts and ends in sync', () => {
  const p = run(MEL_LHR());
  assert.ok(Math.abs(p.curve.at(-1).mis) < 1, `final offset ${p.curve.at(-1).mis}`);
  assert.ok(p.summary.peakOffsetH >= 9);
  assert.equal(p.warnings.filter((w) => !/awake for about/.test(w)).length, 0);   // a long-awake notice is allowed: a plane can force one
});

test('every route ends with the body clock in step with the destination', () => {
  for (const legs of [MEL_LHR(), JFK_LHR(), LHR_JFK(), [leg('LHR', 'SYD', 2027, 3, 2, 21, 0, 22)]]) {
    const p = run(legs);
    assert.ok(Math.abs(p.curve.at(-1).mis) < 0.5, `end offset ${p.curve.at(-1).mis}`);
  }
});

test('limits: no alarms before the earliest time, bedtimes not past the latest, daily cap on ground days', () => {
  for (const legs of [MEL_LHR(), JFK_LHR(), LHR_JFK(), [leg('LHR', 'SYD', 2027, 3, 2, 21, 0, 22)]]) {
    const p = run(legs, {}, { earliestAlarm: '06:00', latestBed: '01:00', maxAdvance: 1.5, maxDelay: 1.5 });
    const L = legs.at(-1);
    for (const e of p.events) {
      if (e.kind === 'wake') assert.ok(localHour(e.tz, e.start) >= 6 && localHour(e.tz, e.start) < 10.1, `wake at ${localHour(e.tz, e.start)}`);
      if (e.kind === 'sleep' && !e.inFlight) {
        const h = localHour(e.tz, e.start);
        assert.ok(h >= 20 || h <= 1.01, `bed at ${h}`);
      }
    }
    // ground days (not travel days) respect the cap
    const dep = legs[0].depart, arr = L.arrive;
    for (const b of p.blocks) if (b.W > arr + 24 * H || b.W < dep - 40 * H) assert.ok(Math.abs(b.s) <= 1.5 + 1e-9, `shift ${b.s}`);
    assert.equal(p.warnings.filter((w) => !/awake for about/.test(w)).length, 0);   // a long-awake notice is allowed: a plane can force one
  }
});

test('never asleep at the airport, at landing or through a short connection', () => {
  const legs = [leg('MEL', 'SIN', 2027, 3, 2, 9, 0, 8), leg('SIN', 'LHR', 2027, 3, 2, 23, 30, 14)];
  const p = run(legs);
  const sleeps = p.events.filter((e) => e.kind === 'sleep');
  for (const l of legs.map((x, i) => ({ ...x, i }))) {
    for (const s of sleeps) {
      assert.ok(!(s.start < l.depart && s.end > l.depart - 3 * H), `asleep at the airport for leg ${l.i}`);
      assert.ok(!(s.start < l.arrive + 1.5 * H && s.end > l.arrive - 0.75 * H && s.start > l.depart), `asleep at landing of leg ${l.i}`);
    }
  }
});

test('starting early reduces the body clock offset at landing', () => {
  const off = (n) => Math.abs(run(JFK_LHR(), { startEarlyDays: n }).summary.misAtArrival);
  assert.ok(off(2) < off(0) - 0.5, `${off(0)} vs ${off(2)}`);
  assert.ok(off(3) <= off(2) + 0.2);
});

test('short-trip mode stays on home time: no shifting, no light schedule, offset measured against home', () => {
  const p = run([leg('MEL', 'SIN', 2027, 3, 2, 10, 0, 8), leg('SIN', 'MEL', 2027, 3, 4, 14, 0, 7.5)], { shortTrip: true });
  assert.ok(p.blocks.every((b) => !b.seek && !b.avoid));
  assert.equal(p.events.filter((e) => e.kind === 'light_seek' || e.kind === 'light_avoid' || e.kind === 'melatonin').length, 0);
  assert.equal(p.targetNote, 'home time');
  assert.ok(Math.abs(p.curve.at(-1).mis) < 0.8);
});

test('melatonin switch only adds or removes the optional timing events', () => {
  const JFK_LHR = () => [leg('JFK', 'LHR', 2027, 3, 2, 19, 0, 7)];
  const on = run(JFK_LHR(), {}, { melatonin: true }), off = run(JFK_LHR(), {}, { melatonin: false });
  assert.deepEqual(on.blocks.map((b) => [b.s, b.seek, b.avoid]), off.blocks.map((b) => [b.s, b.seek, b.avoid]));
  assert.equal(on.events.filter((e) => e.kind === 'melatonin').length, 3, 'the first three nights at bedtime');
  assert.equal(off.events.filter((e) => e.kind === 'melatonin').length, 0);
  const east = run(JFK_LHR(), {}, { melatonin: true });
  // Delay trips get it too, as of 26 Dec: a bedtime dose sits in the dead zone of the melatonin phase-response
  // curve (Burgess 2008), so it barely moves the clock either way, and Sack 2007 reviews two randomised
  // controlled trials of westward travel across 12 or more zones that found a benefit.
  for (const legs of [LHR_JFK(), [leg('LHR', 'NRT', 2027, 3, 2, 11, 0, 11.5)]]) {
    const mel = run(legs, {}, { melatonin: true }).events.filter((e) => e.kind === 'melatonin');
    assert.ok(mel.length > 0, 'delay trips of five or more zones offer melatonin');
    assert.ok(mel.every((e) => /mainly helps you sleep rather than moving your body clock/.test(e.detail)),
      'and say plainly that at bedtime it helps sleep rather than moving the clock');
  }
  assert.equal(run([leg('SYD', 'SIN', 2027, 3, 2, 10, 0, 8)], {}, { melatonin: true }).events.filter((e) => e.kind === 'melatonin').length, 0, 'under 5 zones: no melatonin step');
  const mel = east.events.filter((e) => e.kind === 'melatonin');
  assert.ok(mel.length > 0 && mel.every((e) => e.optional && !/\b\d+\s?(mg|mcg|µg)\b/i.test(e.detail)), 'timing only, no dose');
  assert.ok(mel.every((e) => /doctor or pharmacist/i.test(e.detail)));
});

test('caffeine events: none for non-users, at least 6 hours before bed for everyone else', () => {
  assert.equal(run(JFK_LHR(), {}, { caffeine: 'none' }).events.filter((e) => e.kind === 'caffeine_cutoff').length, 0);
  for (const caffeine of ['light', 'heavy']) {
    const p = run(JFK_LHR(), {}, { caffeine });
    const e = p.events.find((x) => x.kind === 'caffeine_cutoff'); const b = p.blocks[0];
    assert.equal((b.bed - e.start) / H, 6);
    assert.ok(/6 hours/.test(e.detail) && !/\bmg\b/i.test(e.detail) && !/8 hours|4 hours/.test(e.detail));
  }
});

test('date line and DST: arrival before departure on the clock, and a DST change at the destination', () => {
  const p = run([leg('SYD', 'LAX', 2027, 3, 2, 11, 0, 13.5)]);
  assert.ok(p.events.every((e) => Number.isFinite(e.start)));
  const times = p.events.map((e) => e.start); assert.deepEqual(times, [...times].sort((a, b) => a - b));
  const q = run([leg('LHR', 'JFK', 2027, 3, 12, 10, 0, 8)]);       // US clocks change on 14 March 2027
  assert.ok(Math.abs(q.curve.at(-1).mis) < 1.2);
  assert.equal(q.warnings.length, 0);
});

test('stopover and return trip: target follows each journey, plan ends in sync at home', () => {
  const legs = [leg('MEL', 'SIN', 2027, 3, 2, 10, 0, 8), leg('SIN', 'LHR', 2027, 3, 3, 23, 0, 14), leg('LHR', 'MEL', 2027, 3, 9, 21, 0, 22.5)];
  const p = run(legs, { startEarlyDays: 1 });
  assert.equal(p.warnings.length, 0);
  assert.ok(Math.abs(p.curve.at(-1).mis) < 1.5, `end offset ${p.curve.at(-1).mis}`);
  assert.equal(p.events.filter((e) => e.kind === 'flight').length, 3);
});

test('re-plan: a missed light step leaves the body clock further behind, then the new plan catches up', () => {
  const legs = LHR_JFK();
  const base = plan({ airports, profile: PROFILE, trip: { legs } });
  const now = base.blocks[3].W + 1 * H;
  const decisions = base.blocks.map((b) => ({ s: b.s, seek: b.seek, avoid: b.avoid, len: b.len }));
  const missed = base.events.filter((e) => e.kind === 'light_seek' && e.start < now).map((e) => e.id);
  assert.ok(missed.length > 0);
  const re = plan({ airports, profile: PROFILE, trip: { legs }, now, history: { decisions, missed } });
  const offAt = (p, t) => p.curve.filter((c) => c.t <= t).at(-1).mis;
  assert.ok(Math.abs(offAt(re, now)) >= Math.abs(offAt(base, now)) - 0.01);
  assert.ok(Math.abs(re.curve.at(-1).mis) < 1.2);
  // unchanged history gives the same plan
  const same = plan({ airports, profile: PROFILE, trip: { legs }, now, history: { decisions, missed: [] } });
  assert.deepEqual(same.blocks.map((b) => b.s), base.blocks.map((b) => b.s));
});

test('re-plan after a flight change keeps the past and re-plans the rest', () => {
  const legs = LHR_JFK();
  const base = plan({ airports, profile: PROFILE, trip: { legs } });
  const now = base.blocks[1].W + 2 * H;
  const decisions = base.blocks.map((b) => ({ s: b.s, seek: b.seek, avoid: b.avoid }));
  const delayed = [{ ...legs[0], depart: legs[0].depart + 5 * H, arrive: legs[0].arrive + 5 * H }];
  const re = plan({ airports, profile: PROFILE, trip: { legs: delayed }, now, history: { decisions, missed: [] } });
  assert.equal(re.warnings.length, 0);
  assert.ok(re.events.find((e) => e.kind === 'flight').start === delayed[0].depart);
});

test('inputs are validated with clear codes', () => {
  assert.throws(() => run([]), (e) => e instanceof PlanError && e.code === 'no_legs');
  assert.throws(() => run([{ from: 'XXX', to: 'LHR', depart: 1, arrive: 2 }]), (e) => e.code === 'unknown_airport');
  assert.throws(() => run([{ from: 'MEL', to: 'LHR', depart: 5, arrive: 4 }]), (e) => e.code === 'bad_leg');
  const l = MEL_LHR()[0];
  assert.throws(() => run([l, { ...leg('LHR', 'JFK', 2027, 1, 21, 3, 0, 8) }]), (e) => e.code === 'overlap');
  assert.throws(() => normalizeProfile({ bed: '23:00', wake: '23:30' }), (e) => e.code === 'bad_sleep');
});

test('a three-week multi-leg plan is fast enough for a phone', () => {
  const legs = [leg('MEL', 'SIN', 2027, 3, 2, 10, 0, 8), leg('SIN', 'LHR', 2027, 3, 2, 23, 0, 14), leg('LHR', 'JFK', 2027, 3, 12, 10, 0, 8), leg('JFK', 'MEL', 2027, 3, 20, 22, 0, 21)];
  const t0 = Date.now(); const p = run(legs, { startEarlyDays: 2 }); const ms = Date.now() - t0;
  assert.ok(ms < 3000, `${ms} ms`);
  assert.ok(p.blocks.length > 15);
});

// ---- work hours ----
const dayOfWeek = (tz, t) => { const p = localParts(tz, t); return new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay(); };
const WORK = { workStart: '09:00', workEnd: '17:00' };

test('work hours: a wake-up after work has started is always marked, and never on a weekend', () => {
  for (const legs of [MEL_LHR(), JFK_LHR(), LHR_JFK()]) {
    const p = run(legs, { startEarlyDays: 2 }, WORK);
    for (const e of p.events.filter((x) => x.kind === 'wake')) {
      const h = localHour(e.tz, e.start), dow = dayOfWeek(e.tz, e.start), weekday = dow >= 1 && dow <= 5;
      if (e.workClash === 'wake') assert.ok(weekday && h >= 8.75 && h < 17, `flagged wake ${h} on day ${dow}`);
      else if (weekday) assert.ok(h < 8.75 || h >= 17, `unflagged late wake ${h}`);
    }
  }
});

test('work hours: weekends are ignored unless the setting is turned off', () => {
  const all = { ...WORK, workStart: '00:00', workEnd: '23:59' };
  const onWeekend = (p) => p.events.filter((e) => e.workClash && [0, 6].includes(dayOfWeek(e.tz, e.start)) && [0, 6].includes(dayOfWeek(e.tz, (e.end || e.start + 1) - 1))).length   // a late window that runs past midnight into Monday is allowed to clash there;
  let weekendsOn = 0;
  for (let d = 18; d < 25; d++) {   // a week of start dates, so the steps land on every day of the week
    const legs = () => [leg('MEL', 'LHR', 2027, 1, d, 21, 0, 22), leg('LHR', 'MEL', 2027, 2, d - 14 + 14, 21, 0, 22)];
    assert.equal(onWeekend(run(legs(), { startEarlyDays: 3 }, all)), 0, 'work should not count on a weekend');
    weekendsOn += onWeekend(run(legs(), { startEarlyDays: 3 }, { ...all, workWeekdays: false }));
  }
  assert.ok(weekendsOn > 0, 'with weekends on, some steps clash on a weekend');
});

test('work hours: a holiday trip ignores work hours away from home but not at home', () => {
  const legs = () => [leg('MEL', 'LHR', 2027, 1, 20, 21, 0, 22), leg('LHR', 'MEL', 2027, 2, 3, 21, 0, 22)];
  const work = run(legs(), { startEarlyDays: 2, holiday: false }, WORK);
  const hol = run(legs(), { startEarlyDays: 2, holiday: true }, WORK);
  const away = (p) => p.events.filter((e) => e.tz === 'Europe/London' && e.workClash).length;
  assert.ok(away(work) > 0, 'a work trip has clashes in London');
  assert.equal(away(hol), 0, 'no work clashes in London on a holiday');
  assert.ok(hol.events.some((e) => e.workClash && e.tz === 'Australia/Melbourne'), 'work still counts at home');
});

// A holiday is judged by PLACE, not by time zone. India, China, Japan and Mexico each put places
// hundreds of miles apart on one clock, so "same time zone" does not mean "at home". Both trips below
// are same-zone domestic holidays that gain a nap once work hours stop applying away from home; under
// the old time-zone test the nap could not be placed at all. Found by a 1,200-trip differential, where
// these were the only two routes of 600 that moved, and both moved additively.
test('a holiday inside the home time zone still ignores work hours away from home', () => {
  const WD = { workStart: '09:00', workEnd: '17:00', earliestAlarm: '05:30', latestBed: '01:30' };
  const cases = [
    { from: 'TSJ', to: 'SDS', y: 2027, mo: 2, d: 4, hh: 14, flH: 12, stayH: 299, weekdays: false, early: 2 },
    { from: 'VER', to: 'PAZ', y: 2027, mo: 4, d: 21, hh: 13, flH: 14, stayH: 346, weekdays: true, early: 0 },
  ];
  for (const c of cases) {
    const dep = zonedToUtc(airports.get(c.from).tz, c.y, c.mo, c.d, c.hh, 0);
    const back = dep + (c.flH + c.stayH) * H;
    const legs = [{ from: c.from, to: c.to, depart: dep, arrive: dep + c.flH * H },
                  { from: c.to, to: c.from, depart: back, arrive: back + c.flH * H }];
    const profile = { ...WD, workWeekdays: c.weekdays };
    const go = (holiday) => run(legs, { startEarlyDays: c.early, holiday }, profile);
    const naps = (p) => p.events.filter((e) => e.kind === 'nap').length;
    assert.equal(airports.get(c.from).tz, airports.get(c.to).tz, `${c.from} and ${c.to} should share a time zone`);
    assert.ok(naps(go(true)) > naps(go(false)),
      `${c.from}-${c.to}: a same-zone holiday should free a nap that work hours blocked`);
  }
});

test('work hours: no nap lands inside work hours', () => {
  for (const legs of [MEL_LHR(), JFK_LHR(), LHR_JFK()]) {
    const p = run(legs, {}, WORK);
    for (const n of p.events.filter((x) => x.kind === 'nap')) {
      const h = localHour(n.tz, n.start), dow = dayOfWeek(n.tz, n.start);
      assert.ok(!(dow >= 1 && dow <= 5 && h >= 9 && h < 17), `nap at ${h}`);
    }
  }
});

test('work hours never move flights or count in the air', () => {
  const a = run(MEL_LHR(), {}, WORK), b = run(MEL_LHR(), {}, {});
  assert.deepEqual(a.events.filter((e) => e.kind === 'flight').map((e) => e.start), b.events.filter((e) => e.kind === 'flight').map((e) => e.start));
  assert.ok(!a.events.some((e) => e.workClash && e.start >= a.events.find((x) => x.kind === 'flight').start && e.end <= a.events.find((x) => x.kind === 'flight').end));
});

test('a stretch of more than 24 hours awake is warned about, and an ordinary plan is not', () => {
  const awakeMax = (p) => { const sl = p.events.filter((e) => e.kind === 'sleep').sort((a, b) => a.start - b.start); let w = 0; for (let i = 1; i < sl.length; i++) w = Math.max(w, (sl[i].start - sl[i - 1].end) / H); return w; };
  for (const early of [0, 2, 3, 4]) {
    const p = run(MEL_LHR(), { startEarlyDays: early });
    assert.equal(p.warnings.some((w) => /awake for about/.test(w)), awakeMax(p) > 24, `start early ${early}: longest ${awakeMax(p)}`);
  }
});

// ---- 2026-12-17: sleep around flights (the owner's questions: sleep before a morning landing, no skipped nights) ----
const sleepsOf = (p) => p.events.filter((e) => e.kind === 'sleep').sort((a, b) => a.start - b.start);
const longestAwake = (p) => { const s = sleepsOf(p); let w = 0; for (let i = 1; i < s.length; i++) w = Math.max(w, (s[i].start - s[i - 1].end) / H); return w; };

test('landing at about 6 am: the plan sleeps on the plane and wakes before landing', () => {
  const legs = [leg('SIN', 'LHR', 2027, 3, 2, 23, 30, 14)]; const L = legs[0];
  const p = run(legs); const plane = sleepsOf(p).filter((s) => s.inFlight);
  assert.ok(plane.length >= 1, 'sleeps in flight');
  assert.ok(plane.every((s) => s.end <= L.arrive - 0.7 * H), 'wakes before landing');
  assert.ok(plane.some((s) => (s.end - s.start) / H >= 4), 'at least 4 hours');
});

test('a 15 hour daytime flight does not skip the first night on the ground', () => {
  const legs = [leg('MEL', 'DXB', 2027, 3, 10, 11, 0, 15)];
  const p = run(legs); const L = legs[0];
  assert.ok(longestAwake(p) <= 24, `awake ${longestAwake(p).toFixed(1)} h`);
  const ground = sleepsOf(p).find((s) => !s.inFlight && s.start > L.arrive);
  const h = localHour('Asia/Dubai', ground.start);
  assert.ok(h >= 21 || h <= 3, `first ground sleep at ${h}`);
  assert.ok(ground.start - L.arrive < 12 * H, 'sleeps within 12 hours of landing');
});

test('an early flight after a short alarm window still gets a sleep the night before', () => {
  const legs = [leg('DXB', 'ORD', 2027, 12, 13, 7, 45, 14)];
  const p = run(legs, {}, { earliestAlarm: '06:00', bed: '00:00', wake: '06:30' });
  assert.ok(longestAwake(p) < 24, `awake ${longestAwake(p).toFixed(1)} h`);
  const wake = p.events.filter((e) => e.kind === 'wake' && legs[0].depart - e.start > 0 && legs[0].depart - e.start <= 4.5 * H);
  assert.ok(wake.length === 1 && /Early start for your flight/.test(wake[0].detail), 'early start named');
});

test('nobody is asleep at take-off or landing and no sleep is under 4 hours (random trips)', () => {
  const codes = ['SYD', 'LAX', 'JFK', 'LHR', 'SIN', 'DXB', 'HND', 'GRU', 'DEL', 'FRA', 'AKL', 'JNB'];
  let seed = 99; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (let i = 0; i < 25; i++) {
    const a = codes[Math.floor(rnd() * 12)], b = codes[Math.floor(rnd() * 12)]; if (a === b) continue;
    const legs = [leg(a, b, 2027, 3, 4 + Math.floor(rnd() * 10), Math.floor(rnd() * 24), 0, 6 + Math.floor(rnd() * 14))];
    const p = run(legs); const L = legs[0];
    for (const s of sleepsOf(p)) {
      assert.ok(!(s.start < L.depart && s.end > L.depart), `${a}-${b} asleep at take-off`);
      assert.ok(!(s.start < L.arrive && s.end > L.arrive), `${a}-${b} asleep at landing`);
      assert.ok((s.end - s.start) / H >= 3.99, `${a}-${b} sleep of ${(s.end - s.start) / H} h`);
    }
  }
});
