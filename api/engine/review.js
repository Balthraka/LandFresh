// Standalone entry point for running the model check over an already-built plan.
//
// plan() now runs this itself and attaches the result as `p.review`, so production code does not need
// this module. It exists so a plan can be re-checked from outside — tests, scripts, a future endpoint
// that re-validates a stored plan after a flight change — without rebuilding it.
//
// All the logic lives in track.js's assess(); this only adapts an (input, plan) pair to its arguments.

import { locate } from './planner.js';
import { sunOnLocalDate } from './sun.js';
import { zonedToUtc, localParts, HOUR } from './tz.js';
import * as T from './track.js';

const DAY_LUX = { low: 150, medium: 400, high: 1200 };
const hm = (v, d) => { if (v == null || v === '') return d; if (typeof v === 'number') return v; const [h, m] = String(v).split(':').map(Number); return h + (m || 0) / 60; };

// Home midnight on the day a timestamp falls in. model.js reads the hour as t mod 24, so the anchor
// has to be midnight; anchoring at the first wake time displaces every marker by the wake hour.
export function homeMidnight(homeTz, ms) {
  const q = localParts(homeTz, ms);
  return zonedToUtc(homeTz, q.y, q.mo, q.d, 0, 0);
}

function dayligher(airports) {
  const cache = new Map();
  return (pl, ms) => {
    // planner.js's placeAt() puts the airport OBJECT in pl.ap, not its code. Looking it up by code
    // returned undefined here, and the `if (!ap) return true` below then simulated perpetual daylight,
    // which made the do-nothing baseline entrain far too fast. Accept either shape.
    const ap = (pl.ap && pl.ap.lat != null) ? pl.ap : airports.get(pl.ap);
    if (!ap || ap.lat == null) return true;     // genuinely unknown: the sampler handles cabin light
    const q = localParts(pl.tz, ms);
    const key = `${ap.code || pl.ap}|${q.y}-${q.mo}-${q.d}`;
    let s = cache.get(key);
    if (!s) { s = sunOnLocalDate(ap.lat, ap.lon, pl.tz, q.y, q.mo, q.d); cache.set(key, s); }
    if (s.polar) return s.polar === 'day';
    return s.rise != null && ms >= s.rise && ms < s.set;
  };
}

export function reviewPlan(input, p) {
  const blocks = p && p.blocks;
  if (!blocks || !blocks.length) return { checked: false, reason: 'no blocks' };
  const legs = input.trip.legs;
  const airports = input.airports;
  const homeTz = airports.get(legs[0].from).tz;
  return T.assess({
    blocks,
    anchor: homeMidnight(homeTz, blocks[0].W),
    landMs: legs[legs.length - 1].arrive,
    destTz: p.shortTrip ? homeTz : airports.get(legs[legs.length - 1].to).tz,
    dayLux: DAY_LUX[input.profile.light] ?? DAY_LUX.medium,
    wakeH: hm(input.profile.wake, 7),
    bedH: hm(input.profile.bed, 23),
    placeAt: (ms) => locate(input, ms),
    isDay: dayligher(airports),
    delaying: (p.summary?.moves || []).some((m) => m.dir === 'delay'),
  });
}
