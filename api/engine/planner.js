// LandFresh planner (rule-based). The rules come from published travel guidance and are listed in docs/MODEL.md:
//   1. Direction is a hard rule: advance (earlier) up to 7 zones east, delay (later) for 8 or more. Night owls may delay from 6.
//   2. The body clock is moved at a fixed hours-a-day rate (engine/rates.js), the same numbers the page shows.
//   3. Light after the estimated body-clock minimum advances the clock, light before it delays it. Avoid light on the other side.
//   4. Sleep at destination night (in flight too, where possible), then local night after landing.
//   5. Caffeine stops at least 6 h before bed. Melatonin is optional, timed at destination bedtime for the first few nights.
// The circadian model (model.js, phase.js) is no longer used by the plan: the body-clock minimum starts 3 h before habitual wake.
// It never picks a direction, a bedtime or a finish date. Sleep placement uses practical guards
// (airport, take-off, landing, awake limits, alarm and bedtime limits, work hours). Those are the builder's own, not science.
import { zonedToUtc, localHour, localParts, offsetMs, HOUR } from './tz.js';
import * as T from './track.js';
import { sunOnLocalDate } from './sun.js';
import { ADV_SEEK_AFTER_H, ADV_LEAD_LIGHT_ONLY, DEL_GAP_H, DELAY_RULE_RATE, RATES, SEEK_H, AVOID_H, ADV_SEEK_H, ADV_GAP_H, GROUND_GAP_H, SHORT_STAY_H, CAFFEINE_H, MIN_ZONES, MELATONIN_MIN_ZONES, MELATONIN_NIGHTS, MELATONIN_LAB_BEFORE_MIDSLEEP_H, NAP_MIN, SEEK_EFFECTIVE_MIN, DARK_MAX_LUX, EVIDENCE, CBT_UNCERTAINTY_H, SEEK_BEFORE_BED_H, SEEK_MIN_USEFUL_H, MID_STAY_H, partialShiftHours, CBT_BEFORE_WAKE, CBT_DEFAULT_BEFORE_WAKE, directionFor, advanceRate, delayRate, AWAKE_WARN_H, NAP_FROM_AWAKE_H, MARGINAL_BOUNDARY_H, CRITICAL_SHIFT_H, FORCED_ADVANCE_MAX_H } from './rates.js';

export { SEEK_H, AVOID_H, GROUND_GAP_H };
export const DT = 0.25;                      // step for the starting-phase estimate, hours
export const NIGHT_SKIP_W = 6;               // guard weight (builder's own)
const DAY_LUX = { low: 150, medium: 400, high: 1200 };
const EVENING_LUX = 50, EVENING_H = 2;

const hm = (v, d) => { if (v == null || v === '') return d; if (typeof v === 'number') return v; const [h, m] = String(v).split(':').map(Number); return h + (m || 0) / 60; };
const wrap12 = (x) => ((((x + 12) % 24) + 24) % 24) - 12;
const wrap24 = (x) => ((x % 24) + 24) % 24;
const inWindow = (h, a, b) => (a <= b ? h >= a && h < b : h >= a || h < b);   // circular [a, b)
const offH = (tz, t) => offsetMs(tz, t) / HOUR;

export class PlanError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

export function normalizeProfile(p = {}) {
  const bedH = hm(p.bed, 23), wakeH = hm(p.wake, 7);
  const sleepLen = wrap24(wakeH - bedH) || 8;
  if (sleepLen < 4 || sleepLen > 12) throw new PlanError('bad_sleep', 'Sleep length must be between 4 and 12 hours');
  return {
    bedH, wakeH, sleepLen,
    chronotype: ['morning', 'neutral', 'evening'].includes(p.chronotype) ? p.chronotype : 'neutral',
    light: DAY_LUX[p.light] ? p.light : 'medium',
    caffeine: ['none', 'light', 'heavy'].includes(p.caffeine) ? p.caffeine : 'light',
    earliestAlarmH: hm(p.earliestAlarm, 5.5), latestBedH: hm(p.latestBed, 1.5),
    workStartH: p.workStart ? hm(p.workStart) : null, workEndH: p.workEnd ? hm(p.workEnd) : null, workWeekdays: p.workWeekdays !== false,
    maxAdvance: Math.min(1, Math.max(0.5, Number(p.maxAdvance ?? 1))), maxDelay: p.maxDelay == null ? null : Math.min(2, Math.max(0.5, Number(p.maxDelay))),   // null = Auto: 2 h/day on trips the 8-zone rule delays, 1.5 otherwise
    melatonin: p.melatonin !== false, melatoninTiming: p.melatoninTiming === 'lab' ? 'lab' : 'destination',
    homeAirport: p.homeAirport || null, homeTz: p.homeTz || null,
  };
}

export function airportIndex(list) { const m = new Map(); for (const a of list) m.set(a[0], { code: a[0], name: a[1], city: a[2], country: a[3], lat: a[4], lon: a[5], tz: a[6] }); return m; }

function buildContext(input) {
  const prof = normalizeProfile(input.profile);
  const apx = input.airports;
  const trip = input.trip || {};
  const legs = (trip.legs || []).map((l, i) => {
    const f = apx.get(l.from), t = apx.get(l.to);
    if (!f || !t) throw new PlanError('unknown_airport', `Unknown airport in leg ${i + 1}`);
    if (!(l.arrive > l.depart)) throw new PlanError('bad_leg', `Leg ${i + 1} must arrive after it departs`);
    return { i, from: f, to: t, dep: l.depart, arr: l.arrive };
  }).sort((a, b) => a.dep - b.dep);
  if (!legs.length) throw new PlanError('no_legs', 'Add at least one flight');
  for (let i = 1; i < legs.length; i++) if (legs[i].dep < legs[i - 1].arr) throw new PlanError('overlap', `Leg ${i + 1} departs before leg ${i} lands`);
  const home = (prof.homeAirport && apx.get(prof.homeAirport)) || legs[0].from;
  const homeTz = prof.homeTz || home.tz;
  const lead = Math.min(4, Math.max(0, Math.floor(trip.startEarlyDays ?? 0)));
  // The traveller's own choice of direction, per journey index, for journeys the rules call marginal.
  // Absent (the normal case) the rules decide exactly as published. See rates.js `directionFor`.
  const forceDir = new Map();
  for (const [k, v] of Object.entries(trip.chooseDirection || {})) {
    if (v === 'advance' || v === 'delay') forceDir.set(Number(k), v);
  }
  // journeys: legs joined by a short ground time
  const journeys = [];
  for (const l of legs) {
    const j = journeys[journeys.length - 1];
    if (j && (l.dep - j.arr) / HOUR < GROUND_GAP_H) { j.legs.push(l); j.arr = l.arr; j.dest = l.to; }
    else journeys.push({ legs: [l], dep: l.dep, arr: l.arr, dest: l.to });
  }
  const journeyOfLeg = new Map();
  journeys.forEach((j, idx) => {
    j.idx = idx; j.T = offH(j.dest.tz, j.arr);
    const z = j.legs[0].from.tz, p = localParts(z, j.dep);
    j.stayH = idx + 1 < journeys.length ? (journeys[idx + 1].dep - j.arr) / HOUR : Infinity;   // how long you are at this destination
    j.leadStart = zonedToUtc(z, p.y, p.mo, p.d - lead, 0, 0);     // first day of shifting before the flight
    j.depDay = zonedToUtc(z, p.y, p.mo, p.d, 0, 0);               // the day you fly is not a shifting day
    for (const l of j.legs) journeyOfLeg.set(l, j);
  });
  // a trip that is back home and has only short stays away (about 2 days or less) stays on home time
  const atHome = (j) => offsetMs(j.dest.tz, j.arr) === offsetMs(homeTz, j.arr);
  const autoShort = journeys.length >= 2 && atHome(journeys.at(-1))
    && journeys.slice(0, -1).filter((j) => !atHome(j)).length > 0
    && journeys.slice(0, -1).every((j, i) => atHome(j) || (journeys[i + 1].dep - j.arr) / HOUR <= SHORT_STAY_H);
  // shortTrip forces home time on; shortTripOff forces adapting even on a quick turnaround. Off wins, so a
  // person who has explicitly said "Never" is not overridden by the automatic rule.
  const shortTrip = trip.shortTripOff ? false : (!!trip.shortTrip || autoShort);
  return { forceDir, prof, legs, journeys, journeyOfLeg, home, homeTz, lead, shortTrip, shortReason: trip.shortTripOff ? 'off' : (trip.shortTrip ? 'manual' : (autoShort ? 'auto' : null)), holiday: !!trip.holiday, apx, now: input.now ?? null, melatonin: prof.melatonin && input.melatonin !== false };
}

function placeAt(ctx, t) {
  const L = ctx.legs;
  if (t < L[0].dep) return { ap: ctx.home, tz: ctx.homeTz, flight: null };
  for (let i = 0; i < L.length; i++) {
    if (t >= L[i].dep && t < L[i].arr) return { ap: L[i].to, tz: L[i].to.tz, flight: L[i] };
    const nextDep = i + 1 < L.length ? L[i + 1].dep : Infinity;
    if (t >= L[i].arr && t < nextDep) return { ap: L[i].to, tz: L[i].to.tz, flight: null };
  }
  return { ap: L[L.length - 1].to, tz: L[L.length - 1].to.tz, flight: null };
}

// The clock the sleep schedule follows at instant t: where you are on the ground; in the air, the clock at the end of the journey
// (sleep when it is night at the destination). A short trip stays on home time.
function scheduleZone(ctx, t) {
  if (ctx.shortTrip) return ctx.homeTz;
  const pl = placeAt(ctx, t);
  return pl.flight ? ctx.journeyOfLeg.get(pl.flight).dest.tz : pl.tz;
}

// Work hours (a guard, not science). They count where the person works: at home always, and away only when the trip is not a holiday.
// "Away" is judged by place, not time zone: a destination can share home's clock and still be a thousand miles away.
// Optionally only Monday to Friday (by the date where the person is). Never in the air.
function workDayAt(ctx, t) {
  const { prof } = ctx;
  if (prof.workStartH == null || prof.workEndH == null) return null;
  const pl = placeAt(ctx, t);
  if (pl.flight) return null;
  if (ctx.holiday && pl.ap.code !== ctx.home.code) return null;   // away = not at the home airport, so a holiday in the home time zone still counts as away
  if (prof.workWeekdays) { const p = localParts(pl.tz, t); const dow = new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay(); if (dow === 0 || dow === 6) return null; }
  return pl;
}
const inWork = (ctx, t) => { const pl = workDayAt(ctx, t); return !!pl && inWindow(localHour(pl.tz, t), ctx.prof.workStartH, ctx.prof.workEndH); };
// waking after work has started (with 15 minutes to get ready) on a work day
const wakesLateForWork = (ctx, wake) => { const pl = workDayAt(ctx, wake); return !!pl && inWindow(localHour(pl.tz, wake), wrap24(ctx.prof.workStartH - 0.25), ctx.prof.workEndH); };
const workHoursIn = (ctx, t0, dur) => { let h = 0; for (let x = 0; x < dur; x += 0.5) if (inWork(ctx, t0 + (x + 0.25) * HOUR)) h += 0.5; return h; };

function targetTzAt(ctx, t) {
  if (ctx.shortTrip) return ctx.homeTz;
  for (const j of ctx.journeys) if (t >= j.dep - ctx.lead * 24 * HOUR && t < j.arr) return j.dest.tz;
  return placeAt(ctx, t).tz;
}

// How far the body clock is from the zone the plan is aiming at, in the direction the plan moves it:
// positive = clock behind (to be advanced), negative = clock ahead (to be delayed). Not the short way round: a 16 h delay shows as 16 h.
function misOf(ctx, dec, t, C) {
  const raw = wrap24(offH(targetTzAt(ctx, t), t) - C);
  let jr = null; for (const j of ctx.journeys) if (j.leadStart <= t) jr = j;
  const d = jr && dec.get(jr.idx);
  if (d && d.dir === 'delay') return raw >= 8 ? raw - 24 : raw;
  if (d && d.dir === 'advance') return raw <= 8 ? raw : raw >= 16 ? raw - 24 : wrap12(raw);
  return wrap12(raw);
}

// Where the person is (airport, zone, in flight or not) and which zone the plan is aiming at, at instant t.
export function locate(input, t) {
  const ctx = buildContext(input);
  const pl = placeAt(ctx, t);
  return { ap: pl.ap, tz: pl.tz, flight: pl.flight, targetTz: targetTzAt(ctx, t), homeTz: ctx.homeTz };
}

// Both ways round, for a journey where the evidence does not prefer either.
//
// At the advance/delay line the two directions take the SAME number of days by the `breakEvenHours`
// identity in rates.js -- that is what the line is. So on a marginal journey the app cannot say which
// adapts faster, and it does not pretend to. What it can say is that the two schedules are nothing alike to
// live with: one walks bedtime earlier each day, the other later. Which of those fits a traveller's work,
// family and ability to sleep in is theirs to know, not the planner's to guess.
//
// Returns the plan as the rules built it, plus one alternative per marginal journey with that journey's
// direction chosen the other way. Each alternative is a WHOLE re-plan, because changing direction on one
// journey changes the residual every later journey starts from -- a toggle on a single step would be a lie.
// Only one journey is changed per alternative, so the set stays small instead of combinatorial.
//
// An alternative is dropped when it comes back the same as the default, which happens when
// `FORCED_ADVANCE_MAX_H` refuses a chosen advance past the evidence (see rates.js).
// Days of shifting a journey needs: ground days after landing until the clock stops moving.
// Reported for BOTH ways round, because they are not always equal. The `breakEvenHours` identity makes
// them equal at the published boundary FOR THE PUBLISHED RATES (advance 1 / delay 2 gives exactly 8). A
// traveller who has set their own "later per day" has a different break-even -- 0.5 and 2 give 4.8 h -- so
// on a marginal journey one way round can genuinely finish sooner for them. The app must not claim the two
// are equal when it can measure that they are not; it reports both counts and lets the traveller choose.
// This is NOT the reverted S4: the rules still pick the default from the published boundary. The traveller's
// own rates are used only to count the days of an alternative they asked to see.
function shiftDays(p, journey) {
  const bs = p.blocks.filter((b) => b.journey === journey && b.phase === 'land');
  if (!bs.length) return null;
  const end = bs.at(-1).c1;
  const i = bs.findIndex((b) => Math.abs(b.c1 - end) < 0.01);
  return i < 0 ? bs.length : i + 1;
}

export function planAlternatives(input) {
  const base = plan(input);
  const trip = input.trip || {};
  const alternatives = [];
  for (const m of base.summary.moves) {
    if (!m.marginal || m.chosen) continue;
    const other = m.dir === 'advance' ? 'delay' : 'advance';
    let alt;
    try {
      alt = plan({ ...input, trip: { ...trip, chooseDirection: { ...(trip.chooseDirection || {}), [m.journey]: other } } });
    } catch { continue; }
    const got = alt.summary.moves.find((x) => x.journey === m.journey);
    if (!got || got.dir === m.dir || got.chosenRefused) continue;
    alternatives.push({
      journey: m.journey, to: m.to, from: m.dir, dir: got.dir,
      hours: got.hours, chooseDirection: other,
      // Gundel and Wegmann 1989: an eastward shift of +7 to +10 h is the band where the clock's response is
      // least predictable and jet lag measures worst. Their own remedy is pre-flight shifting and spreading
      // the change over days, which is what this plan does -- but the traveller should be told.
      critical: !!got.critical,
      days: shiftDays(alt, m.journey), baseDays: shiftDays(base, m.journey),
      plan: alt,
    });
  }
  return { base, alternatives };
}

export function plan(input) {
  const ctx = buildContext(input);
  const { prof } = ctx;
  const H = HOUR;
  const dayLux = DAY_LUX[prof.light];

  // Where the body-clock minimum starts: 3 h before habitual wake (Eastman and Burgess Figures 5 and 6; the middle of the CDC range of 2 to 4 h).
  // The circadian model is no longer used by the plan: it does not choose direction, rates, windows or dates.
  const cbt0 = wrap24(prof.wakeH - CBT_DEFAULT_BEFORE_WAKE);   // home-clock hour of the estimated body-temperature minimum

  // timeline anchor: home midnight of the first plan day
  const firstDep = ctx.legs[0].dep;
  const dp = localParts(ctx.homeTz, firstDep);
  const day0 = zonedToUtc(ctx.homeTz, dp.y, dp.mo, dp.d - (ctx.lead + 1), 0, 0);
  const sunCache = new Map();
  const sunFor = (ap, tz, t) => {
    const p = localParts(tz, t); const key = `${ap.code}|${p.y}-${p.mo}-${p.d}`;
    let s = sunCache.get(key); if (!s) { s = sunOnLocalDate(ap.lat, ap.lon, tz, p.y, p.mo, p.d); sunCache.set(key, s); }
    return s;
  };
  const isDay = (ap, tz, t) => { const s = sunFor(ap, tz, t); if (s.polar) return s.polar === 'day'; return s.rise != null && s.set != null && t >= s.rise && t < s.set; };

  const advR = advanceRate({ ...prof }), delR = delayRate(prof);
  // One decision per journey, taken the first time the plan starts moving the clock for it. C is the clock's position, as the UTC offset (hours) of the zone it is set to.
  const dec = new Map();
  const decide = (j, C) => {
    if (dec.has(j.idx)) return dec.get(j.idx);
    const e = ((j.T - C) % 24 + 24) % 24;
    const d = directionFor(e, prof.chronotype, { advance: advR, delay: delR, delayChosen: prof.maxDelay != null }, ctx.forceDir.get(j.idx) ?? null);
    const rate = d.dir === 'advance' ? advR : (prof.maxDelay == null && d.rule === 'delay-8' ? DELAY_RULE_RATE : delR);
    // before a westward flight the traveller controls sleep and light, so Auto uses the 2 h/day of Revell and Eastman 2005 and Eastman and Burgess 2009 (Henry); after landing the rate stays 1.5 (real travellers 1.3 to 1.5 h/day)
    const leadRate = d.dir === 'delay' && prof.maxDelay == null && d.rule === 'west' ? DELAY_RULE_RATE : rate;
    // Arendt's middle regime: on a stay of about 3 to 5 days, shift only far enough to bring the body-clock
    // low point inside the sleep period, not all the way onto destination time (see rates.js MID_STAY_H).
    const partial = j.stayH > SHORT_STAY_H && j.stayH <= MID_STAY_H && d.dir !== 'none' && d.zones >= MIN_ZONES;
    const hours = partial ? partialShiftHours(d.hours, d.dir, prof.sleepLen) : d.hours;
    // How close this journey sits to the advance/delay line. At the boundary the two are equal by the
    // break-even identity (rates.js `breakEvenHours`), so a journey within an hour of it is a genuine
    // coin-flip: both directions cost the same in days, and only the traveller knows which SCHEDULE suits
    // them. Recorded, not acted on -- the direction rule itself is unchanged (see S4).
    // `east` is the residual from the clock's current position, so for a homecoming leg this is measured
    // against where the outbound actually left the clock.
    const boundaryGapH = d.boundary != null ? +(e - d.boundary).toFixed(2) : null;
    const rec = { idx: j.idx, dep: j.dep, arr: j.arr, to: j.dest.code, T: j.T, east: +e.toFixed(2), boundary: d.boundary ?? null, boundaryGapH, marginal: boundaryGapH != null && d.dir !== 'none' && Math.abs(boundaryGapH) <= MARGINAL_BOUNDARY_H,
      chosen: !!d.forced, chosenRefused: !!d.refused, critical: !!d.critical, dir: hours > 0 ? d.dir : 'none', hours, fullHours: d.hours, partial: partial && hours < d.hours, stayH: j.stayH, zones: d.zones, rule: partial && hours < d.hours ? `${d.rule}-partial` : d.rule, rate, leadRate, minimal: d.zones < MIN_ZONES,
      start: C, tgt: d.dir === 'advance' ? C + hours : d.dir === 'delay' ? C - hours : C, sign: d.dir === 'advance' ? 1 : -1, evening: prof.chronotype === 'evening', slow: RATES[d.dir === 'delay' ? 'delay' : 'advance'].slow, fast: RATES[d.dir === 'delay' ? 'delay' : 'advance'].fast };
    dec.set(j.idx, rec); return rec;
  };
  const remaining = (d, C) => (d.dir === 'none' ? 0 : Math.max(0, (d.tgt - C) * d.sign));
  const instAfter = (t, C, hour = cbt0) => { const base = hour - C; const k = Math.ceil((t / H - base) / 24 - 1e-9); return (base + 24 * k) * H; };   // next estimated minimum at or after t (UTC ms)

  const hist = input.history || {};
  const missed = new Set(hist.missed || []);
  const actual = hist.actual || {};
  const decided = hist.decisions || [];
  const now = ctx.now;
  const lastArr = ctx.legs.at(-1).arr;
  const nominalAwake = 24 - prof.sleepLen;
  const blocks = [];
  const W0 = day0 + prof.wakeH * H;
  let W = W0, C = offH(ctx.homeTz, W0), calm = 0;
  const C0 = C, landDays = new Map();       // C0: the home clock; landDays: days counted after each landing (light advice is kept for 3)
  const MAX_BLOCKS = 64;
  const ENV_N = Math.ceil(48 / 0.25);

  for (let k = 0; k < MAX_BLOCKS; k++) {
    const travelBlock = ctx.legs.some((l) => (l.dep >= W && l.dep < W + 36 * H) || (l.arr >= W && l.arr < W + 36 * H));
    const forced = k < decided.length && now != null && W < now ? decided[k] : null;
    // shifting days before the flight: the sleep follows the clock's planned move for the day
    let lead = null;
    if (!ctx.shortTrip && ctx.lead > 0) for (const j of ctx.journeys) if (W >= j.leadStart && W < j.depDay) { lead = j; break; }
    let leadDec = null, shiftNext = 0, Cnext = C;
    if (lead) { leadDec = decide(lead, C); if (!leadDec.minimal && leadDec.dir !== 'none') { Cnext = C + leadDec.sign * Math.min(remaining(leadDec, C), leadDec.leadRate); shiftNext = Cnext - offH(placeAt(ctx, W).tz, W); } }
    const hb = wrap24(prof.bedH - shiftNext);                 // the bedtime the rules ask for, as a clock hour where you will be

    const env = new Array(ENV_N + 1);
    for (let i = 0; i <= ENV_N; i++) { const t = W + i * 0.25 * H; const pl = placeAt(ctx, t); env[i] = { t, fl: !!pl.flight, lh: localHour(pl.tz, t), pl }; }
    const makeCand = (bed, len = prof.sleepLen) => ({ s: (bed - W) / H - nominalAwake, len, bed, nextWake: bed + len * H });
    const awakeLen = (c) => (c.bed - W) / H;
    const overlap = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
    const limitCost = (bed, wake) => {
      let p = 0; limitCost.out = 0;
      for (let i = 0; i < ctx.legs.length; i++) {
        const l = ctx.legs[i], nx = ctx.legs[i + 1];
        if (overlap(bed, wake, l.dep - 3 * H, l.dep)) p += 40;                      // be up and at the airport (guard)
        if (bed < l.dep + H && wake > l.dep) p += 100;                              // never asleep at take-off, and no sleep may start within 1 h after it
        if (overlap(bed, wake, l.arr - 0.75 * H, l.arr + 1.5 * H)) p += 40;         // crew wake you before landing; time to get off the plane
        if (bed < l.arr && wake > l.arr) p += 100;                                  // never asleep at landing
        if (nx && (nx.dep - l.arr) / H < GROUND_GAP_H && overlap(bed, wake, l.arr, nx.dep)) p += 20;
      }
      if (!ctx.shortTrip) {          // the person's own limits: no pre-dawn alarms, no very late nights. Cost grows with how far outside the limit the time is, capped at 50
        const pb = placeAt(ctx, bed), pw = placeAt(ctx, wake);
        const outside = (h, from, to) => inWindow(h, from, to) ? 0 : Math.min(Math.abs(wrap12(h - from)), Math.abs(wrap12(h - to)));
        const lim = (o) => (o > 0 ? Math.min(50, 8 + 14 * o) : 0);
        const oW = !pw.flight && !ctx.legs.some((l) => l.dep > wake && l.dep - wake <= 4.5 * H) ? outside(localHour(pw.tz, wake), prof.earliestAlarmH, wrap24(prof.wakeH + 3.01 + Math.max(0, -shiftNext))) : 0;
        const oB = !pb.flight ? outside(localHour(pb.tz, bed), wrap24(prof.bedH - 3 - Math.max(0, shiftNext)), wrap24(prof.latestBedH + 0.01)) : 0;
        limitCost.out = Math.max(oW, oB);
        p += lim(oW);
        if (wakesLateForWork(ctx, wake)) p += 30;
        p += lim(oB);
      }
      return p;
    };
    const isTravelDay = (w) => ctx.legs.some((l) => (l.dep >= w && l.dep < w + 36 * H) || (l.arr >= w && l.arr < w + 36 * H));
    const memo = new Map();
    const lookahead = (wake, depth) => {      // can the days after this one still meet the limits? (looks two days ahead; memoised)
      if (depth === 0 || wake > lastArr + 3 * 24 * H) return 0;
      const key = `${Math.round(wake / 60000)}|${depth}`;
      if (memo.has(key)) return memo.get(key);
      const trav = isTravelDay(wake);
      const sh = depth === 2 ? (trav ? [-3, -2, -1, 0, 1, 2, 4, 6, 8, 10, 12] : [-2, -1, 0, 1, 2]) : (trav ? [-3, -1, 1, 3, 6, 10] : [-2, 0, 2]);
      const ln = trav ? [...new Set([prof.sleepLen, Math.max(4, prof.sleepLen - 3)])] : [prof.sleepLen];
      let best = Infinity;
      for (const s of sh) for (const len of ln) {
        const bed = wake + (nominalAwake + s) * H, w2 = bed + len * H;
        best = Math.min(best, limitCost(bed, w2) + 0.8 * (prof.sleepLen - len) + 0.5 * lookahead(w2, depth - 1));
      }
      memo.set(key, best);
      return best;
    };
    // hours of the awake stretch in the local 1 to 5 am on the ground (not forced by a flight). A guard: do not skip a whole night on the ground.
    const nightSkipH = (c) => {
      let n = 0; const back4 = 12;
      for (let i = back4; i <= ENV_N && env[i].t < c.bed; i++) {
        const e = env[i]; if (e.fl || env[i - back4].fl) continue;
        if (!inWindow(e.lh, 1, 5)) continue;
        if (ctx.legs.some((l) => l.dep > e.t && l.dep - e.t < 6 * H)) continue;
        n++;
      }
      return n * 0.25;
    };
    const devOf = (bed) => Math.abs(wrap12(localHour(scheduleZone(ctx, bed), bed) - hb));   // hours away from the rule bedtime
    const penalty = (c) => {
      let p = devOf(c.bed) + 0.8 * (prof.sleepLen - c.len);
      p += limitCost(c.bed, c.nextWake) + 0.2 * Math.max(0, lookahead(c.nextWake, 2) - 40);   // only a dead end in the next two days counts (guard)
      // awake-time guards (builder's own weights; the direction is sourced: lapses rise past about 16 h awake, Van Dongen 2003)
      if (awakeLen(c) > 18) p += 0.8 * (awakeLen(c) - 18);
      if (awakeLen(c) > 20) p += 2 * (awakeLen(c) - 20);
      if (awakeLen(c) > 22) p += 6 * (awakeLen(c) - 22);
      if (awakeLen(c) < 10 && !placeAt(ctx, c.bed).flight) p += 3 * (10 - awakeLen(c));                // no sleeping on the ground soon after waking (guard)
      p += NIGHT_SKIP_W * nightSkipH(c);
      return p;
    };
    // bedtimes to consider: around the rule bedtime. A travel day can be much longer or shorter, so the range is wider.
    const t0 = W + nominalAwake * H, z0 = scheduleZone(ctx, t0);
    const pz = localParts(z0, t0);
    let bedNom = null;
    for (const dd of [-1, 0, 1]) { const u = zonedToUtc(z0, pz.y, pz.mo, pz.d + dd, Math.floor(hb + 1e-9), Math.round((hb % 1) * 60)); if (bedNom == null || Math.abs(u - t0) < Math.abs(bedNom - t0)) bedNom = u; }
    const deltas = new Set(); for (let d = -2; d <= 2.001; d += 0.5) deltas.add(+d.toFixed(1));
    if (travelBlock) { for (let d = -14; d <= 14; d += 1) deltas.add(d); for (let d = -4; d <= 4.001; d += 0.5) deltas.add(+d.toFixed(1)); }
    const lens = travelBlock ? [...new Set([prof.sleepLen, prof.sleepLen - 2, prof.sleepLen - 3, prof.sleepLen - 4].map((x) => Math.max(4, x)))] : [prof.sleepLen];   // never under 4 hours (a shorter rest is a nap)
    const pick = () => {
      let b = null;
      for (const d of [...deltas].sort((x, y) => Math.abs(x) - Math.abs(y))) for (const l of lens) for (const a of [bedNom, bedNom - 24 * H]) {   // tonight's rule bedtime, and the one a day earlier (for a short day after a night on a plane)
        const c = makeCand(a + d * H, l);
        if (awakeLen(c) < 2 || awakeLen(c) > 40) continue;
        c.cost = penalty(c);
        if (input.debug) input.debug(k, c, { dev: devOf(c.bed), limit: limitCost(c.bed, c.nextWake), look: lookahead(c.nextWake, 2), awake: awakeLen(c) });
        if (!b || c.cost < b.cost - 1e-9) b = c;
      }
      return b;
    };
    let chosen;
    if (forced) {
      chosen = makeCand(W + (nominalAwake + forced.s) * H, forced.len ?? prof.sleepLen);
      const act = actual[`sleep-${k}`]; if (act) { chosen.bed = act.bed; chosen.nextWake = act.wake; }
      chosen.cost = 0;
    } else chosen = pick() || makeCand(bedNom);
    if (!forced) { chosen.limit = limitCost(chosen.bed, chosen.nextWake); if (limitCost.out > 0.5 || chosen.limit >= 50) chosen.warn = 'limits'; }
    const B = chosen.bed, W1 = chosen.nextWake;

    // ---- the clock and the light rules for this day ----
    let ph = lead && !leadDec.minimal ? { kind: 'lead', j: lead, d: leadDec } : null;   // minimal advice: no shifting before the flight
    if (!ph && !ctx.shortTrip) { let jl = null; for (const j of ctx.journeys) if (j.arr < W1) jl = j; if (jl) ph = { kind: 'land', j: jl, d: decide(jl, C) }; }
    // In the air, or waiting out a stopover. No journey has landed, so this window used to get no light
    // advice at all — on a long haul with a connection that is a day or more of the trip, and the
    // body-clock low passes straight through it. Bin, Postnova and Cistulli 2019, reviewing 13 real-travel
    // studies of which 9 found no effect, name scheduling darkness during the flight as the thing those
    // studies missed. A lit terminal just after the low undoes a delay plan as surely as one on the ground.
    if (!ph && !ctx.shortTrip) {
      // The block must START in transit: you woke in the air or on a stopover. The departure day does not
      // count — you wake at home that morning, and Eastman and Burgess Figure 5 shows no advice before the
      // flight when no preparation was asked for (test/golden.test.js checks exactly that).
      const jt = ctx.journeys.find((j) => W >= j.dep && W < j.arr);
      if (jt) ph = { kind: 'transit', j: jt, d: decide(jt, C) };
    }
    let step = 0, windows = { seek: null, avoid: null }, dir = 'none';
    const seekMissed = missed.has(`seek-${k}`), avoidMissed = missed.has(`avoid-${k}`);
    if (ph && ph.d.dir !== 'none' && !(ph.kind === 'lead' && ph.d.minimal)) {
      const d = ph.d, rem = remaining(d, C); dir = d.dir;
      if (rem > 0) {
        const frac = ph.kind === 'land' ? Math.min(1, Math.max(0, (W1 - Math.max(W, ph.j.arr)) / (W1 - W))) : 1;
        const labLead = prof.melatonin !== false && prof.melatoninTiming === 'lab';   // afternoon melatonin planned: about 1 h/day was measured; with light alone about 0.5
        let base = ph.kind === 'lead' ? (d.dir === 'advance' && !labLead ? Math.min(d.leadRate, ADV_LEAD_LIGHT_ONLY) : d.leadRate) : d.rate * frac * ((W1 - W) / H / 24);
        step = (seekMissed || avoidMissed) ? 0 : d.sign * Math.min(rem, base);   // a missed light step earns no clock shift for that day
        if (ph.kind === 'lead' && step !== 0) {
          // credit each lead day at the smaller of the planned rate and the sleep shift actually achieved (the midpoint of the chosen sleep against the usual one)
          const mid = (B + W1) / 2, usualMid = wrap24(prof.bedH + prof.sleepLen / 2);
          const achieved = d.sign * wrap12(usualMid - localHour(ctx.homeTz, mid));   // hours the sleep has moved in the plan's direction (negative = the wrong way)
          const curS = d.sign * (C - C0), wantS = curS + Math.abs(step);
          const newS = Math.max(curS, Math.min(wantS, achieved));
          step = d.sign * (newS - curS);
        }
        if (rem >= 0.5) windows = lightWindows(d, W, B, C, ph.kind === 'land' ? Math.max(ph.j.arr, W) : W);
        // Transit advice only: a cabin and a terminal are not controlled light environments, so the plan
        // says what to do without crediting itself with any clock shift for it. The traveller is told the
        // direction; the arithmetic assumes nothing happened.
        if (ph.kind === 'transit') {
          // Dark only. A seek window needs a normal day's bed and wake times to sit against; a transit
          // block has neither, and the first version of this placed delay light 12 h from the minimum —
          // exactly antiphase — which test/golden.test.js caught. Darkness is also what the evidence
          // actually names (Bin 2019), it is what a traveller can control with an eye mask, and it follows
          // the rule already used elsewhere here: when unsure, avoid light rather than seek it.
          windows = { seek: null, avoid: windows.avoid };
          step = 0;
        }
      }
      if (ph.kind === 'land') {          // light advice for at least the first 3 days after landing, even when the clock is already matched
        const n = landDays.get(ph.j.idx) || 0; landDays.set(ph.j.idx, n + 1);
        if (n < 3 && !d.minimal && !windows.seek && !windows.avoid) windows = lightWindows(d, W, B, C, Math.max(ph.j.arr, W));
      }
    }
    function lightWindows(d, Wk, Bk, Ck, notBefore) {
      const mNext = instAfter(Wk, Ck), mPrev = mNext - 24 * H;
      const groundSpan = (s, e) => {      // the longest stretch of [s, e] spent on the ground, at least 45 minutes
        let best = null, cur = null;
        for (let t = s; t < e - 1; t += 0.25 * H) { const e2 = Math.min(e, t + 0.25 * H); if (!placeAt(ctx, t + 1).flight && !placeAt(ctx, e2 - 1).flight) { cur = cur ? [cur[0], e2] : [t, e2]; if (!best || cur[1] - cur[0] > best[1] - best[0]) best = cur; } else cur = null; }
        return best && best[1] - best[0] >= 0.75 * H ? best : null;
      };
      const mk = (span, want) => (span ? { off: (span[0] - Wk) / H, len: (span[1] - span[0]) / H, ...((span[1] - span[0]) / H < want - 0.01 ? { shortened: true } : {}) } : null);   // shortened: cut by sleep, a flight, work or bed time
      const clip = (s, e, lo, hi) => [Math.max(s, lo), Math.min(e, hi)];
      let seek = null, avoid = null;
      if (d.dir === 'advance') {
        const wokeAfterMin = (Wk - mPrev) / H <= 10;              // light after the minimum advances the clock
        const G = ADV_GAP_H * H, L = ADV_SEEK_H * H, GS = ADV_SEEK_AFTER_H * H;   // G: the avoid window ends this long before the minimum (the figures); GS: the bright light starts this long after it (see rates.js)            // Figures 5 and 6: a one hour margin each side of the estimated minimum
        if (wokeAfterMin) { const s0 = Math.max(Wk, mPrev + GS); seek = groundSpan(...clip(s0, s0 + L, Math.max(Wk, notBefore), Bk - SEEK_BEFORE_BED_H * H)); if (mNext < Bk - 0.5 * H) { const a = clip(mNext - AVOID_H * H, mNext - G, Wk, Bk); if (a[1] - a[0] > 0.5 * H) avoid = a; } }
        else { const a = clip(mNext - AVOID_H * H, mNext - G, Wk, Bk); if (a[1] - a[0] > 0.5 * H) avoid = a; seek = groundSpan(...clip(mNext + GS, mNext + GS + L, Math.max(Wk, notBefore), Bk - SEEK_BEFORE_BED_H * H)); }
      } else {
        if ((Wk - mPrev) / H <= 10) {                              // woke after the minimum: morning light would advance, so avoid it; light in the evening before the minimum delays
          avoid = clip(Wk, Wk + AVOID_H * H, Wk, Bk);
          const end = Math.min(mNext - DEL_GAP_H * H, Bk - SEEK_BEFORE_BED_H * H); seek = groundSpan(...clip(end - SEEK_H * H, end, Math.max(Wk, notBefore), Bk - SEEK_BEFORE_BED_H * H));
        } else {                                                   // the minimum falls in the awake day: light before it delays, light after it advances
          const a = clip(mNext, mNext + AVOID_H * H, Wk, Bk); if (a[1] - a[0] > 0.5 * H) avoid = a;
          seek = groundSpan(...clip(mNext - DEL_GAP_H * H - SEEK_H * H, mNext - DEL_GAP_H * H, Math.max(Wk, notBefore), Bk - SEEK_BEFORE_BED_H * H));
        }
      }
      if (seek && avoid && seek[0] < avoid[1] && avoid[0] < seek[1]) seek = null;     // when unsure, avoid light rather than seek it
      if (seek && (seek[1] - seek[0]) / H < SEEK_MIN_USEFUL_H) seek = null;           // too short to carry one effective dose: say nothing rather than something useless
      // Keep the window on the right lobe of the response curve. Clipping it back to finish before the
      // wind-down can push it more than half a cycle from the minimum, which puts it the other side of the
      // PREVIOUS minimum and so into the opposite lobe: a delay window ending 13 h before the minimum
      // would advance the clock, not delay it. Give no light step rather than one that pulls the wrong way.
      if (seek) {
        const m24 = (x) => ((x % 24) + 24) % 24;
        const off = d.dir === 'advance' ? m24((seek[0] - mNext) / H) : m24((mNext - seek[1]) / H);
        if (off > 12) seek = null;
      }
      const wantSeek = d.dir === 'advance' ? ADV_SEEK_H : SEEK_H, wantAvoid = d.dir === 'advance' ? AVOID_H - ADV_GAP_H : AVOID_H;
      return { seek: mk(seek, wantSeek), avoid: mk(avoid, wantAvoid) };
    }
    const Cn = C + step;
    const block = { ...chosen, k, W, misStart: misOf(ctx, dec, W, C), mis: misOf(ctx, dec, W1, Cn), c0: C, c1: Cn, dir, phase: ph ? ph.kind : null, journey: ph ? ph.j.idx : null, cbt: instAfter(W, C),
      seek: windows.seek, avoid: windows.avoid, planned: lead ? { shiftNext } : null };
    blocks.push(block);
    C = Cn; W = W1;
    const lastDec = dec.get(ctx.journeys.at(-1).idx);
    const rest = ctx.shortTrip ? 0 : (lastDec ? remaining(lastDec, C) : Infinity);
    calm = rest < 0.25 ? calm + 1 : 0;
    const keepLight = !ctx.shortTrip && lastDec && lastDec.dir !== 'none' && !lastDec.minimal && (landDays.get(ctx.journeys.at(-1).idx) || 0) < 3;   // light advice runs for 3 days after the last landing even when the clock already matches
    if (W > lastArr && calm >= 2 && !keepLight) break;
    if (W > lastArr + 21 * 24 * H) break;
  }
  return finish(ctx, blocks, { cbt0, A: day0, placeAt, isDay, sunFor, dec, offH, instAfter, dayLux, wakeH: prof.wakeH, bedH: prof.bedH });
}

function finish(ctx, blocks, env) {
  const { prof } = ctx; const H = HOUR;
  const { placeAt: pAt, isDay, sunFor, dec, instAfter } = env;
  const events = []; const curve = []; const warnings = [];
  // Every event carries what it rests on, so the app can show a grade beside each step rather than
  // presenting a well-evidenced one and a thinly-evidenced one in the same voice. See EVIDENCE in rates.js.
  const add = (e) => events.push({ ...e, ap: pAt(ctx, e.start).ap.code, evidence: e.evidence || EVIDENCE[e.kind] || null });
  for (const l of ctx.legs) add({ id: `flight-${l.i}`, kind: 'flight', start: l.dep, end: l.arr, tz: l.from.tz, title: `Flight ${l.from.code} to ${l.to.code}`, detail: `${l.from.city || l.from.name} to ${l.to.city || l.to.name}`, fixed: true });
  for (const b of blocks) {
    const k = b.k, W = b.W, B = b.bed, W1 = b.nextWake;
    const pW = pAt(ctx, W), pB = pAt(ctx, B);
    if (!pW.flight) add({ id: `wake-${k}`, kind: 'wake', start: W, tz: pW.tz, title: 'Wake up', detail: ctx.legs.some((l) => l.dep > W && l.dep - W <= 4.5 * H) ? 'Early start for your flight. Plan to be at the airport about 3 hours before take-off.' : '' });
    if (b.seek) {
      const s = W + b.seek.off * H, e = s + b.seek.len * H, pl = pAt(ctx, s);
      const day = isDay(pl.ap, pl.tz, s) && isDay(pl.ap, pl.tz, e - 1);
      const sun = sunFor(pl.ap, pl.tz, s);
      add({ id: `seek-${k}`, kind: 'light_seek', start: s, end: e, tz: pl.tz, title: b.seek.shortened ? 'Get bright light (shortened)' : 'Get bright light', shortened: !!b.seek.shortened, optional: false,
        detail: (day ? `Go outside in daylight if you can, with no sunglasses. Daylight outdoors is roughly ten to fifty times brighter than a well-lit room, even under cloud. You do not need the whole window: even ${SEEK_EFFECTIVE_MIN} minutes helps, and splitting it up works about as well as one long stretch, though the longer you manage inside the window the more it shifts you. Any time in this window is better than none.` : `It will be dark or dim outside then, so a light box is the practical option — one bright enough to read by at arm's length, far brighter than a normal lamp. A lamp or a screen is much weaker, so treat this step as a rough guide. Even ${SEEK_EFFECTIVE_MIN} minutes helps, and longer shifts you more.`)
        + (b.dir === 'delay' ? ' On a trip that moves your clock later, evening light is what does the moving, so this window sits late in the day — but it always stops before your wind-down so it will not cost you that night\'s sleep.' : ''), daylight: day, sun: sun.rise ? { rise: sun.rise, set: sun.set } : null });
    }
    if (b.avoid) {
      const s = W + b.avoid.off * H, e = s + b.avoid.len * H, pl = pAt(ctx, s);
      add({ id: `avoid-${k}`, kind: 'light_avoid', start: s, end: e, tz: pl.tz, title: b.avoid.shortened ? 'Keep it dark (shortened)' : 'Keep it dark', shortened: !!b.avoid.shortened, inTransit: b.phase === 'transit', detail: b.phase === 'transit'
        ? `You are in the air or between flights, and this is the window where light would push your body clock the wrong way. An eye mask is the whole trick: a cabin with the blinds up, or a lit terminal, is far brighter than it feels. An ordinary lit room — bright enough to read a book comfortably — is already enough to cause half the shift it can. Keep screens off or at their dimmest, and keep the mask on even if you are not sleeping.`
        : `This is a step in its own right, not just something to avoid: light now pushes your body clock the wrong way, and it does not take much. An ordinary lit room — bright enough to read a book comfortably — is already enough to cause half the shift light can, so turning the lights down is not enough. You want it dark enough that reading would be a strain, or sunglasses if you are outdoors. Screens off or at their dimmest.` });
    }
    if (prof.caffeine !== 'none') {
      const t = B - CAFFEINE_H * H;
      if (t > W + 2 * H && !pAt(ctx, t).flight) add({ id: `caffeine-${k}`, kind: 'caffeine_cutoff', start: t, tz: pAt(ctx, t).tz, title: 'Last caffeine', detail: 'Stop caffeine at least 6 hours before bed. Earlier is better, especially after a large amount.' });
    }
    add({ id: `sleep-${k}`, kind: 'sleep', start: B, end: W1, tz: pB.tz, title: pB.flight ? 'Sleep on the plane' : 'Sleep', detail: pB.flight ? 'This window is night where you are going, which is why it is here — it is the stretch of the flight worth sleeping through. Eye mask, earplugs, neck pillow. Expect broken sleep: a few hours on a plane is normal and still counts.' : '', inFlight: !!pB.flight });
  }
  // curve, per block, hourly: where the body clock is against the zone the plan is aiming at
  for (const b of blocks) {
    const n = Math.max(1, Math.round((b.nextWake - b.W) / H));
    for (let i = 0; i < n; i++) {
      const t = b.W + i * H; const C = b.c0 + (b.c1 - b.c0) * (i / n);
      const pl = pAt(ctx, t); const tz = targetTzAt(ctx, t);
      const lh = localHour(tz, t), mis = misOf(ctx, dec, t, C);
      const bodyH = wrap24(lh - wrap12(offH(tz, t) - C));
      const nj = ctx.shortTrip ? null : ctx.journeys.find((j) => j.arr > t);
      const gap = nj ? (dec.has(nj.idx) ? mis : wrap12(offH(nj.dest.tz, t) - C)) : mis;
      curve.push({ t, mis: +mis.toFixed(2), gap: +gap.toFixed(2), localH: +lh.toFixed(2), bodyH: +bodyH.toFixed(2), flight: !!pl.flight });
    }
  }
  // melatonin: optional, timing only, never a dose. Default: at your bedtime where you are, for the first few nights after landing,
  // only when the journey crosses 5 or more zones (the travel trials were on such flights).
  if (ctx.melatonin && !ctx.shortTrip) {
    for (const d of dec.values()) {
      // Offered in BOTH directions since 26 Dec. It was advance-only, which withheld the single
      // best-evidenced step in this app from every westward traveller.
      // Why that was wrong: the restriction rested on a phase-shifting argument, but Burgess et al. 2008
      // found a dead zone of minimal phase shift across the first half of habitual sleep, so a dose at
      // bedtime barely moves the clock in any direction. What the field trials measured was symptoms, and
      // Sack et al. 2007 reviews two randomised controlled trials of WESTWARD travel across 12 or more
      // zones that found a benefit. The Cochrane review this zone threshold comes from (Herxheimer and
      // Petrie 2002) covered both directions too.
      if (d.zones < MELATONIN_MIN_ZONES) continue;
      if (prof.melatoninTiming === 'lab') {
        if (d.dir !== 'advance') continue;       // unchanged: the lab curve timing is published for advancing only
        for (const b of blocks) {
          if (b.journey !== d.idx || b.dir !== 'advance' || !b.phase) continue;
          const body = wrap24(prof.bedH + prof.sleepLen / 2 - MELATONIN_LAB_BEFORE_MIDSLEEP_H);   // anchored to the midpoint of sleep, not bedtime (Burgess 2010); on the body clock, so it moves earlier as the clock advances
          const t = instAfter(b.W + 1, b.c0, body);
          if (t > b.W + H && t + 0.5 * H < b.bed && !pAt(ctx, t).flight) add({ id: `melatonin-${b.k}`, kind: 'melatonin', lab: true, start: t, tz: pAt(ctx, t).tz, optional: true, title: 'Melatonin, earlier timing (optional)',
            detail: 'This earlier timing comes from lab studies of low doses, measured against the middle of your sleep rather than your bedtime. It has not been tested on flights. Ask a doctor or pharmacist first.' });
        }
      } else {
        let n = 0;
        for (const b of blocks) {
          if (n >= MELATONIN_NIGHTS) break;
          if (b.bed > d.arr && !pAt(ctx, b.bed).flight && b.bed - d.arr < 4 * 24 * H) { n++; add({ id: `melatonin-${b.k}`, kind: 'melatonin', start: b.bed, tz: pAt(ctx, b.bed).tz, optional: true, title: 'Melatonin at bedtime (optional)',
            // Westward across fewer than 12 zones is an extrapolation from the trials, so it carries its own grade.
            evidence: (String(d.rule || '').startsWith('west') && d.zones < 12) ? EVIDENCE.melatonin_west_short : EVIDENCE.melatonin,
            detail: (!String(d.rule || '').startsWith('west')
              ? 'In trials on flights across 5 or more time zones, most found melatonin taken at the new bedtime reduced jet lag, which makes it the best-evidenced step in this plan. Taken at bedtime it mainly helps you sleep rather than moving your body clock. Ask a doctor or pharmacist first.'
              : d.zones >= 12
                ? 'In trials on flights across 5 or more time zones, most found melatonin taken at the new bedtime reduced jet lag, and two of those trials were westward flights this long. Taken at bedtime it mainly helps you sleep rather than moving your body clock. Ask a doctor or pharmacist first.'
                : 'In trials on flights across 5 or more time zones, most found melatonin taken at the new bedtime reduced jet lag, but the westward trials were all on much longer flights than yours and the benefit looks smaller going west, so this step is less certain here than it would be going east. Taken at bedtime it mainly helps you sleep rather than moving your body clock. Ask a doctor or pharmacist first.') }); }
        }
      }
    }
  }
  // naps after a night spent on a plane (skipped after 7 hours or more of in-flight sleep; kept out of any bright-light window)
  const seekSpans = events.filter((e) => e.kind === 'light_seek').map((e) => [e.start, e.end]);
  const flightSleepH = (b) => ctx.legs.reduce((a, l) => a + Math.max(0, Math.min(b.nextWake, l.arr) - Math.max(b.bed, l.dep)), 0) / H;
  for (let i = 0; i < blocks.length - 1; i++) {
    const b = blocks[i], nx = blocks[i + 1];
    if ((pAt(ctx, b.bed).flight || pAt(ctx, b.nextWake - 1).flight) && flightSleepH(b) < 7) {
      const day = pAt(ctx, nx.W + 7 * H);
      if (!day.flight) {
        const ls = localParts(day.tz, nx.W); const t0 = zonedToUtc(day.tz, ls.y, ls.mo, ls.d, 13, 30);
        const NAP = NAP_MIN * H / 60, clash = (t) => seekSpans.some(([a, z]) => t < z && a < t + NAP);
        const okAt = (t) => t > nx.W + 3 * H && t < nx.bed - 6 * H && !inWork(ctx, t) && !inWork(ctx, t + 0.5 * H) && !clash(t) && !pAt(ctx, t).flight && !pAt(ctx, t + NAP).flight;
        const cands = [t0];
        for (const [a, z] of seekSpans) if (t0 < z && a < t0 + NAP) cands.push(z + 0.25 * H, a - NAP - 0.25 * H);   // after the bright light, or before it
        const t = cands.find(okAt);
        if (t != null) add({ id: `nap-${nx.k}`, kind: 'nap', start: t, end: t + NAP, tz: day.tz, optional: true, title: 'Short nap (optional)', detail: 'About 10 minutes, then get up and into some light. In a study comparing naps of 5, 10, 20 and 30 minutes, 10 minutes helped alertness most, and 30 minutes left people groggy at first. That study followed people for about three hours afterwards, so it says nothing about how you will sleep that night.' });
      }
    }
  }
  // A stretch long enough to earn the 24 h warning gets the nap that warning tells the traveller to take.
  // The pass above only fires after a night spent on a plane, and it anchors on 13:30 of the wake's own
  // date, so a traveller who wakes in the evening (IST->LAX: wakes 21:00, next sleep 23:00 the following
  // night, 26 h) got the warning and no nap at all. Same length, same placement rules as above: out of any
  // bright-light window, not in the air, not in work hours, well clear of the next bedtime.
  {
    const sleeps = events.filter((e) => e.kind === 'sleep').sort((a, b) => a.start - b.start);
    const NAP = NAP_MIN * H / 60, clash = (t) => seekSpans.some(([a, z]) => t < z && a < t + NAP);
    for (let i = 1; i < sleeps.length; i++) {
      const from = sleeps[i - 1].end, to = sleeps[i].start;
      // F1, 27 Dec (planning chat): CASA's 16 h is a DUTY period without a countermeasure, not a person's
      // normal day. Against a flat 16 h, a traveller habitually awake 17.5 h got a nap on every day of a
      // Melbourne-Sydney hop that crosses no zones at all - noise, and it weakens the real warning. The
      // line is now whichever is higher: the regulator's 16 h, or two hours more than this traveller's own
      // waking day. A nap is for an unusual day, not for Tuesday.
      const usualAwake = 24 - prof.sleepLen;
      if ((to - from) / H <= Math.max(NAP_FROM_AWAKE_H, usualAwake + 2)) continue;
      if (events.some((e) => e.kind === 'nap' && e.start >= from && e.start < to)) continue;
      // N1, 26 Dec: this collided with the older rule "no nap after 7 h or more of sleep on the plane".
      // That rule is about not offering a nap to someone who has just slept well, and on the trip that
      // collided (8 h on the plane, then 24.5 h awake) the nap fell 13.5 h after waking, by which point
      // the premise is simply false. Rather than exempt long stretches from the older rule, require the
      // traveller to have been awake LONGER THAN THEIR LAST SLEEP LASTED: sleep pressure has then rebuilt
      // past whatever that sleep relieved, whether it was 8 h on a plane or 4 h in a hotel. No new number.
      const lastSleepH = (sleeps[i - 1].end - sleeps[i - 1].start) / H;
      const earliest = from + Math.max(3, lastSleepH) * H;
      const okAt = (t) => t > earliest && t < to - 6 * H && !inWork(ctx, t) && !inWork(ctx, t + 0.5 * H)
        && !clash(t) && !pAt(ctx, t).flight && !pAt(ctx, t + NAP).flight;
      // Any daytime slot in the stretch that satisfies the guards above, earliest first. Scanning beats
      // fixed clock times here: the stretch can cross zones mid-flight, so "13:30 local" may not exist on
      // the ground at all. The 10:00-18:00 band keeps the nap away from both ends of the body's day.
      let t = null;
      for (let c = earliest; c < to - 6 * H; c += 0.5 * H) {
        const h = localHour(pAt(ctx, c).tz, c);
        if (h < 10 || h > 18) continue;
        if (okAt(c)) { t = c; break; }
      }
      if (t != null) add({ id: `nap-long-${i}`, kind: 'nap', start: t, end: t + NAP, tz: pAt(ctx, t).tz, optional: true,
        title: 'Short nap (optional)', evidence: EVIDENCE.nap_long_day,
        detail: `This plan has you awake for about ${Math.round((to - from) / H)} hours here, which a flight can force. Fatigue guidance treats more than 16 hours awake as needing a countermeasure, and a short nap is one. About 10 minutes, then get up and into some light. In a study comparing naps of 5, 10, 20 and 30 minutes, 10 minutes helped alertness most, and 30 minutes left people groggy at first. A nap this short will not take the pressure off your next night's sleep.` });
    }
  }

  // say where a step still clashes with work, so the page can show it
  for (const e of events) {
    if (e.kind === 'wake' && wakesLateForWork(ctx, e.start)) e.workClash = 'wake';
    else if ((e.kind === 'light_seek' || e.kind === 'light_avoid') && e.end && workHoursIn(ctx, e.start, (e.end - e.start) / H) > 0) e.workClash = 'light';
  }
  events.sort((a, b) => a.start - b.start);
  const arrMis = (() => { const t = ctx.legs.at(-1).arr; const c = curve.filter((p) => p.t <= t).at(-1); return c ? c.mis : 0; })();
  if (blocks.some((b) => b.warn === 'limits')) warnings.push('Some days could not fit your limits (alarm, bedtime, flights). The plan keeps your usual times on those days.');
  // Travel fatigue, which is NOT jet lag: dry pressurised air, hours sitting still, broken meals and
  // noise. It comes on during the flight, eases within a day or two, and has nothing to do with time
  // zones — a long flight that crosses none still causes it. The reviews are consistent that jet-lag
  // studies neglect it (Bin 2019; Waterhouse 2007; Janse van Rensburg 2021), and that neglecting it is
  // part of why travellers judge a trip "bad" even when their clock is handled well.
  for (const j of ctx.journeys) {
    const hours = (j.arr - j.dep) / H;
    if (hours < 6) continue;                      // short hops do not accumulate it
    add({ id: `fatigue-${j.idx}`, kind: 'fatigue', start: j.dep + 0.5 * H, end: j.arr, tz: pAt(ctx, j.dep).tz,
      optional: true, title: 'Travel fatigue: drink water and move',
      detail: `Separate from jet lag and worth treating separately. Cabin air is very dry and the cabin is pressurised to something like a mountain altitude, so drink water steadily and go easy on alcohol. Get up and walk every couple of hours. This part eases within a day or two of landing whatever your body clock is doing — a ${hours.toFixed(0)}-hour flight that crossed no time zones at all would still leave you feeling like this.` });
  }

  // warn about any stretch of more than 24 hours between sleeps (a flight can force one); 24 h is the line, since a normal overnight flight east to west already gives about 21
  { const sl = events.filter((e) => e.kind === 'sleep').sort((a, b) => a.start - b.start); let worst = 0;
    for (let i = 1; i < sl.length; i++) worst = Math.max(worst, (sl[i].start - sl[i - 1].end) / H);
    if (worst > AWAKE_WARN_H) warnings.push(`One stretch of this plan has you awake for about ${Math.round(worst)} hours, which a flight can force. Being awake 17 to 18 hours affects you about as much as a blood alcohol of 0.05, so do not drive, and sleep on the plane if you can. The plan adds a short nap where one fits.`); }
  // Events are emitted in several passes (per-day steps first, then melatonin, then travel fatigue), so
  // the array is ordered explicitly rather than by insertion. Everything downstream — the day grouping,
  // the timeline, the "what to do now" card — reads it in order.
  events.sort((a, b) => a.start - b.start || (a.end || a.start) - (b.end || b.start));

  const peak = curve.reduce((m, p) => Math.max(m, Math.abs(p.mis)), 0);

  // The model checks the plan the rules built. It can advise, and for a wrong-way shift it blocks.
  // It never wrote any of this plan: see engine/track.js for why the MODEL never searches and why a delay
  // plan on an eastward trip is never blocked. Note the scope: the model does not search, but the per-day
  // layout above DOES — `pick()` scores candidate bedtimes and sleep lengths against `penalty()` with a
  // memoised two-day lookahead, and several of those weights are the builder's own. An earlier version of
  // this comment said "there is no search" without that distinction, which is how the project came to
  // describe itself as search-free when half of it is not.
  const moves = ctx.shortTrip ? [] : [...dec.values()];
  // The stay worth judging is the one with the biggest shift, not the last. On a round trip the last
  // journey goes home, where no adaptation is needed and every plan scores perfectly.
  const main = moves.length
    ? moves.reduce((a, b) => (Math.abs(b.hours) > Math.abs(a.hours) ? b : a))
    : null;
  const mainJ = main ? ctx.journeys[main.idx] : ctx.journeys.at(-1);
  const nextJ = main ? ctx.journeys[main.idx + 1] : null;
  let review = { checked: false, reason: 'not run' };
  try {
    review = T.assess({
      blocks, anchor: env.A, landMs: mainJ.arr, untilMs: nextJ ? nextJ.dep : Infinity,
      destTz: ctx.shortTrip ? ctx.homeTz : mainJ.dest.tz, destPlace: ctx.shortTrip ? null : mainJ.dest.code,
      dayLux: env.dayLux, wakeH: env.wakeH, bedH: env.bedH,
      placeAt: (ms) => placeAt(ctx, ms),
      isDay: (pl, ms) => (pl.ap ? isDay(pl.ap, pl.tz, ms) : true),
      delaying: moves.some((d) => d.dir === 'delay'),
      shortTrip: ctx.shortTrip,
    });
  } catch (e) { review = { checked: false, reason: `model check failed: ${e.message}` }; }
  // review.divergence is a DIAGNOSTIC, deliberately not shown to the traveller. It was tried as a warning
  // and fired on six of seven routes, with the model and the capped rules disagreeing by 1.8 to 4.1 h over a
  // trip. That is not a fault in any one plan: it is the standing disagreement between a dynamical model and
  // published shift rates, the same effect Hannay et al. 2019 measured when 516 of 1704 real light schedules
  // gave DLMO predictions more than 1 h apart between two model families. A warning that fires on nearly
  // every plan teaches people to ignore warnings, so this one stays in the output for us and off the screen.
  if (review.checked && review.veto.verdict === 'wrong-way') {
    // Wording, 27 Dec: this used to end "Treat the light and sleep times below with caution", which gave
    // the traveller nothing to do. Gundel and Wegmann 1989, who named this effect, give the remedy: in the
    // band where the clock can re-entrain the long way round, pre-adapt before the flight and spread the
    // change over more than one day. The planner supports both, so the warning says so --
    //
    // BUT ONLY WHEN THERE IS ROOM. Checked on every wrong-way plan in the 1,000-trip audit (5 of them, all
    // multi-stop): raising "start shifting early" cleared the verdict on 3, and on a 4th only at 4 days.
    // The 5th (BNE>LAX>PER>BNE, seed 17 #137) was ALREADY at 4, the maximum, so telling that traveller to
    // start earlier is advice they have already taken as far as the app allows. All five reach the main
    // stay already 4.7 to 10.2 h out from the previous leg, which is the real constraint: on a multi-stop
    // itinerary each stay starts from wherever the last one left the clock, and a stay can be too short to
    // close that. Say that instead, rather than repeating a remedy that is spent.
    const leadRoom = ctx.lead < 4;
    warnings.push('The circadian model says this plan would move your body clock away from destination time rather than towards it — the clock sometimes re-adjusts the long way round on a trip this size.'
      + (leadRoom
        ? ' The usual fix is to start shifting before you fly: set "start shifting early" to ' + (ctx.lead === 0 ? '2 to 4 days' : 'more days') + ' and plan again.'
        : ' You are already starting as early as the plan allows. On a trip with several stops each stay begins from wherever the last one left your body clock, and a short stay cannot always close that gap — expect to be part of the way there on this one, and use the sleep, caffeine and nap steps.'));
  }

  return {
    version: 2,
    homeTz: ctx.homeTz, targetNote: ctx.shortTrip ? 'home time' : 'destination time',
    shortTrip: ctx.shortTrip, shortReason: ctx.shortReason,
    start: blocks[0].W, end: blocks.at(-1).nextWake,
    blocks: blocks.map((b) => ({ k: b.k, W: b.W, bed: b.bed, nextWake: b.nextWake, len: b.len, s: b.s, seek: b.seek, avoid: b.avoid, mis: +b.mis.toFixed(2), misStart: +b.misStart.toFixed(2), warn: b.warn || null, c0: +b.c0.toFixed(3), c1: +b.c1.toFixed(3), dir: b.dir, phase: b.phase, journey: b.journey, cbt: b.cbt })),
    events, curve, warnings,
    summary: { misAtArrival: arrMis, peakOffsetH: +peak.toFixed(1), home: ctx.home.code,
      moves: ctx.shortTrip ? [] : [...dec.values()].map((d) => ({ journey: d.idx, dep: d.dep, arr: d.arr, to: d.to, dir: d.dir, hours: +d.hours.toFixed(2), fullHours: +(d.fullHours ?? d.hours).toFixed(2), partial: !!d.partial, stayH: Number.isFinite(d.stayH) ? +d.stayH.toFixed(1) : null, zones: +d.zones.toFixed(2), rule: d.rule, rate: d.rate, leadRate: d.leadRate, slow: d.slow, fast: d.fast, minimal: d.minimal, evening: d.evening, east: d.east, boundary: d.boundary, boundaryGapH: d.boundaryGapH, marginal: !!d.marginal, chosen: !!d.chosen, chosenRefused: !!d.chosenRefused, critical: !!d.critical })) },
    cbtHour: env.cbt0, cbtTargetHour: env.cbt0, cbtUncertaintyH: CBT_UNCERTAINTY_H,
    review,
  };
}
