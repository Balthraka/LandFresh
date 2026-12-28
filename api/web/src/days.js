// Turns a plan's flat event list into what a person reads: one entry per waking day, one per flight, and ordinary
// days (usual sleep, no light steps) folded together. Pure functions, no React.
import { localDateKey, localHour, offsetMs } from '../../engine/tz.js';
import { GROUND_GAP_H } from '../../engine/planner.js';
import { RATES } from '../../engine/rates.js';
const HOUR = 3600000, DAY = 86400000;

const minutes = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3);
const near = (tz, t, hhmm) => { const d = Math.abs(localHour(tz, t) * 60 - minutes(hhmm)) % 1440; return Math.min(d, 1440 - d) <= 30; };
export const dayNumber = (tz, t) => Math.round(Date.parse(localDateKey(tz, t)) / DAY);

// Legs joined by a short ground time are one journey. Times are shown in the local time of the last airport you
// landed at (where the journey starts until the first landing), so the watch is switched at every landing.
// On a short trip everything stays in home time.
export function journeysOf(plan, trip, airports) {
  const out = [];
  for (const f of plan.events.filter((e) => e.kind === 'flight').sort((a, b) => a.start - b.start)) {
    const l = trip.legs[+f.id.split('-')[1]];
    const leg = { id: f.id, start: f.start, end: f.end, from: airports.get(l.from), to: airports.get(l.to) };
    const j = out[out.length - 1];
    if (j && (leg.start - j.end) / HOUR < GROUND_GAP_H) { j.legs.push(leg); j.end = leg.end; j.to = leg.to; }
    else out.push({ start: leg.start, end: leg.end, from: leg.from, to: leg.to, legs: [leg] });
  }
  for (const j of out) {
    j.zoneAp = trip.shortTrip ? airports.get(trip.legs[0].from) : j.from;
    j.zone = j.zoneAp.tz;
    j.shiftHours = (offsetMs(j.to.tz, j.end) - offsetMs(j.zone, j.end)) / HOUR;   // how far the whole journey moves the watch
    j.short = !!trip.shortTrip;
    j.legs.forEach((l, i) => { const from = i ? j.legs[i - 1].to.tz : j.zone; l.shiftHours = (offsetMs(l.to.tz, l.end) - offsetMs(from, l.end)) / HOUR; });   // the watch change at each landing
  }
  return out;
}

// The clock a person should be reading at time t during a journey: where they last landed, or where they started.
export function journeyZoneAt(j, t) {
  let z = { tz: j.zone, ap: j.zoneAp.code };
  if (j.short) return z;
  for (const l of j.legs) if (t >= l.end) z = { tz: l.to.tz, ap: l.to.code };
  return z;
}

export function withJourneyZones(plan, journeys) {
  return { ...plan, events: plan.events.map((e) => { const j = e.kind !== 'flight' && journeys.find((x) => e.start >= x.start && e.start < x.end); if (!j) return e; const z = journeyZoneAt(j, e.start); return { ...e, tz: z.tz, ap: z.ap }; }) };
}

// The whole journey from take-off to landing with no unexplained gaps: what was planned, and "awake" in between.
// Travel fatigue is deliberately NOT a span here. It runs from take-off to landing, so fill() below would
// clip it into one row per leg and per layover - three identical rows on a two-leg trip - and, worse, it
// would advance past the sleep and light steps underneath it and drop them from the journey entirely.
// It is a property of the whole journey, so the journey card shows it once.
export function journeyTimeline(plan, j) {
  const spans = plan.events.filter((e) => e.kind !== 'flight' && e.kind !== 'fatigue' && e.end && e.end > j.start && e.start < j.end).sort((a, b) => a.start - b.start);
  const points = plan.events.filter((e) => e.kind !== 'flight' && !e.end && e.start >= j.start && e.start < j.end);
  const rows = [];
  const fill = (a, b, ground) => {
    let at = a;
    const awake = (to) => { if (to - at >= 0.25 * HOUR) rows.push({ type: 'awake', start: at, end: to, ground }); };
    for (const e of spans) {
      const from = Math.max(e.start, at), to = Math.min(e.end, b);
      if (to - from < 0.25 * HOUR) continue;
      awake(from); rows.push({ type: 'step', start: from, end: to, event: e }); at = to;
    }
    awake(b);
  };
  j.legs.forEach((leg, i) => {
    rows.push({ type: 'takeoff', start: leg.start, leg });
    fill(leg.start, leg.end, null);
    rows.push({ type: 'landing', start: leg.end, leg, last: i === j.legs.length - 1 });
    if (i < j.legs.length - 1) fill(leg.end, j.legs[i + 1].start, leg.to);
  });
  for (const e of points) {
    const host = rows.find((r) => r.type === 'awake' && e.start >= r.start && e.start < r.end);
    if (host) (host.points ||= []).push(e); else rows.push({ type: 'step', start: e.start, event: e });
  }
  return rows.sort((a, b) => a.start - b.start || (a.type === 'landing' ? -1 : 0));
}

export function buildDays(plan, journeys, profile, now = 0) {
  const flights = journeys.map((j) => ({ type: 'flight', t: j.start, journey: j, rows: journeyTimeline(plan, j) }));
  const blocks = new Map();
  for (const e of plan.events) {
    if (e.kind === 'flight') continue;
    const inJ = journeys.find((j) => e.start >= j.start && e.start < j.end);
    if (inJ) {
      // a window that starts in the air and runs on after landing: show the part after landing on the landing day
      if (e.end && e.end - inJ.end >= 0.25 * HOUR) { const z = journeyZoneAt(inJ, inJ.end); const c = { ...e, start: inJ.end, continued: true, tz: z.tz, ap: z.ap }; const kk = e.id.slice(e.id.lastIndexOf('-') + 1); if (!blocks.has(kk)) blocks.set(kk, []); blocks.get(kk).push(c); }
      continue;
    }
    const k = e.id.slice(e.id.lastIndexOf('-') + 1);
    if (!blocks.has(k)) blocks.set(k, []);
    blocks.get(k).push(e);
  }
  const days = [];
  for (const [k, all] of blocks.entries()) {
    all.sort((a, b) => a.start - b.start);
    // steps that fall after a landing belong after the flight card, not above it
    const parts = []; let cur = [];
    for (const e of all) {
      const split = cur.length && journeys.some((j) => cur[cur.length - 1].start < j.start && e.start >= j.end);
      if (split) { parts.push(cur); cur = []; }
      cur.push(e);
    }
    parts.push(cur);
    parts.forEach((rows, n) => {
      const first = rows.find((e) => e.kind === 'wake') || rows[0];
      days.push({ type: 'day', k: n ? `${k}b` : k, t: first.start, tz: first.tz, ap: first.ap, rows, afterLanding: n > 0 });
    });
  }
  const usual = (d) => {
    const sleep = d.rows.find((e) => e.kind === 'sleep');
    if (!sleep || !d.rows.every((e) => ['wake', 'caffeine_cutoff', 'sleep'].includes(e.kind))) return false;
    if (sleep.start <= now && now - sleep.start < 36 * HOUR) return false;   // keep recent days open for Done / Missed
    if (d.t <= now && now < sleep.end) return false;                        // and today
    const wake = d.rows.find((e) => e.kind === 'wake');
    return near(sleep.tz, sleep.start, profile.bed) && near(sleep.tz, sleep.end, profile.wake) && (!wake || near(wake.tz, wake.start, profile.wake));
  };
  const out = [];
  for (const item of [...days, ...flights].sort((a, b) => a.t - b.t)) {
    if (item.type === 'day' && usual(item)) {
      const last = out[out.length - 1];
      if (last && last.type === 'usual' && last.tz === item.tz) { last.end = item.t; last.count++; continue; }
      out.push({ type: 'usual', t: item.t, end: item.t, count: 1, tz: item.tz, ap: item.ap, rows: item.rows });
    } else out.push(item);
  }
  return out;
}

// Where the person stands, in words, for a day: "2 days before you fly", "Day 3 in London", "Day 2 back home".
export function dayLabel(plan, item, cityOf) {
  const flights = plan.events.filter((e) => e.kind === 'flight');
  const before = flights.filter((f) => f.end <= item.t).pop();
  const next = flights.find((f) => f.start > item.t);
  if (next && dayNumber(item.tz, next.start) === dayNumber(item.tz, item.t)) return 'Day you fly';
  if (!before) { const n = dayNumber(item.tz, flights[0].start) - dayNumber(item.tz, item.t); return n === 1 ? 'Day before you fly' : `${n} days before you fly`; }
  const n = dayNumber(item.tz, item.t) - dayNumber(item.tz, before.end) + 1;
  if (n <= 1) return 'Landing day';
  return item.tz === plan.homeTz ? `Day ${n} back home` : `Day ${n} in ${cityOf(item.ap)}`;
}

// How far and how fast the plan moves the body clock, per journey. Every number comes from the plan (engine/rates.js),
// so the page never shows a figure the planner does not use. Never a day count: people vary too much.
export { RATES };
export function adjustRanges(plan, journeys) {
  return (plan.summary.moves || []).map((m) => {
    const journey = journeys.find((j) => Math.abs(j.start - m.dep) < 60000);
    if (!journey) return null;
    // N2: a stay of 3 to 5 days close to home can ask for NO shift at all, because the low point already
    // falls inside sleep. The planner then reports dir 'none', which used to drop the whole line, so the
    // page said nothing and the traveller had no idea why their plan carried no light or melatonin steps.
    // It is its own case now, told apart from a journey that genuinely moves nothing by `fullHours`: there
    // IS a real move here, the plan has simply decided not to chase it.
    if (m.partial && m.hours < 0.5 && m.fullHours >= 0.5) return { ...m, journeyIdx: m.journey, journey, noShift: true };
    if (m.dir === 'none' || m.hours < 0.5) return null;
    // S3: on a short stay the target can exceed what the clock can cover at its daily rate, so the plan
    // runs at full rate and still falls short. Say so rather than printing a number that cannot happen.
    const daysThere = m.stayH ? m.stayH / 24 : null;
    const reachable = daysThere != null ? m.rate * daysThere : null;
    // `journey` below replaces the engine's journey INDEX with the page's journey object, so keep the
    // index too: anything that has to talk back to the engine (choosing a direction) needs it.
    return { ...m, journeyIdx: m.journey, journey, later: m.dir === 'delay',
      shortfall: reachable != null && m.hours > reachable + 0.5 ? Math.round(reachable * 10) / 10 : null };
  }).filter(Boolean);
}

// What to do to the watch on landing. Past 12 hours the short way round is a smaller clock change plus a change of date (the date line).
export function watchChange(h) {
  const hrs = (x) => { const m = Math.round(Math.abs(x) * 2) * 30; const hh = Math.floor(m / 60), r = m % 60; return `${hh} h${r ? ` ${r} m` : ''}`; };
  if (Math.abs(h) <= 12) return `turn your watch ${h > 0 ? 'forward' : 'back'} ${hrs(h)}`;
  const s = h > 0 ? h - 24 : h + 24;
  return `turn your watch ${s > 0 ? 'forward' : 'back'} ${hrs(s)} and move the date ${h > 0 ? 'forward' : 'back'} a day, because you cross the date line`;
}

// For 8 or more zones east the rule is to move the clock later instead (Eastman and Burgess 2009). Say so, from the plan's own move.
export function longHaulNote(move) {
  if (!move || move.rule === 'advance' || move.dir === 'none') return null;
  if (move.rule === 'west') return 'later, because the destination clock is behind yours';
  return move.rule === 'delay-8' ? 'later, because for 8 or more zones east the usual advice is to delay rather than advance' : 'later, because night owls may delay from 6 zones east';
}

// The quiet time between a landing and the first step on the next day card. Returns the journey it follows, or null.
export function gapAfterLanding(prevItem, item) {
  if (!prevItem || prevItem.type !== 'flight' || !item || item.type !== 'day') return null;
  const g = item.t - prevItem.journey.end;
  return g > 20 * 60000 && g < 30 * 3600000 ? prevItem.journey : null;
}
