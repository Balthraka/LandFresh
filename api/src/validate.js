// Everything that comes from the browser is checked here and rebuilt field by field: unknown fields are dropped,
// so what is stored is always exactly the shape the page and the planner expect.
import { bad } from './util.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const AIRPORT = /^[A-Z]{3}$/;
const TRIP_ID = /^[A-Za-z0-9_-]{6,40}$/;
const STEP_ID = /^[a-z]+-\d{1,3}$/;
const MIN_MS = Date.UTC(2000, 0, 1), MAX_MS = Date.UTC(2100, 0, 1);
const HOUR = 3_600_000;

// MAX_BLOCKS must cover the longest plan the engine can build for the longest trip this file allows.
// It was 60 while an 8-leg trip (MAX_LEGS) produces up to 64 day-blocks, so a traveller could create an
// 8-leg trip, see it planned, and then have the save rejected with a bare "invalid". 72 leaves margin.
// The test 'the API accepts the largest plan the engine can produce' pins the two together.
export const MAX_TRIPS = 30, MAX_LEGS = 8, MAX_BLOCKS = 72, MAX_STEPS = 400;

export const isTripId = s => typeof s === 'string' && TRIP_ID.test(s);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, lo, hi, what) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw bad('invalid', what); return v; };
const oneOf = (v, list, what) => { if (!list.includes(v)) throw bad('invalid', what); return v; };
const time = (v, what) => { if (typeof v !== 'string' || !HHMM.test(v)) throw bad('invalid', what); return v; };
const optTime = (v, what) => (v === '' || v == null ? '' : time(v, what));
const mins = t => +t.slice(0, 2) * 60 + +t.slice(3);

export function normaliseVersion(v) {
  if (!Number.isInteger(v) || v < 0 || v > 1_000_000) throw bad('invalid', 'version');
  return v;
}

export function normaliseName(v) {
  if (typeof v !== 'string') throw bad('invalid', 'name');
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 60) throw bad('invalid', 'name');
  return s;
}

export function normaliseProfile(p) {
  if (!isObj(p)) throw bad('invalid', 'profile');
  const out = {
    bed: time(p.bed, 'bed'), wake: time(p.wake, 'wake'),
    chronotype: oneOf(p.chronotype, ['morning', 'neutral', 'evening'], 'chronotype'),
    light: oneOf(p.light, ['low', 'medium', 'high'], 'light'),
    caffeine: oneOf(p.caffeine, ['none', 'light', 'heavy'], 'caffeine'),
    earliestAlarm: time(p.earliestAlarm, 'earliestAlarm'), latestBed: time(p.latestBed, 'latestBed'),
    workStart: optTime(p.workStart, 'workStart'), workEnd: optTime(p.workEnd, 'workEnd'),
    workWeekdays: p.workWeekdays == null ? true : (typeof p.workWeekdays === 'boolean' ? p.workWeekdays : (() => { throw bad('invalid', 'workWeekdays'); })()),
    maxAdvance: p.maxAdvance == null ? 1 : num(p.maxAdvance, 0.5, 1, 'maxAdvance'),
    maxDelay: p.maxDelay == null ? null : num(p.maxDelay, 0.5, 2, 'maxDelay'),   // null = Auto
    melatonin: typeof p.melatonin === 'boolean' ? p.melatonin : (() => { throw bad('invalid', 'melatonin'); })(),
    melatoninTiming: p.melatoninTiming == null ? 'destination' : oneOf(p.melatoninTiming, ['destination', 'lab'], 'melatoninTiming'),
    homeAirport: p.homeAirport == null || p.homeAirport === '' ? '' : (AIRPORT.test(p.homeAirport) ? p.homeAirport : (() => { throw bad('invalid', 'homeAirport'); })()),
  };
  const sleep = (mins(out.wake) - mins(out.bed) + 1440) % 1440;
  if (sleep < 240 || sleep > 720) throw bad('invalid', 'sleep length');
  if (!!out.workStart !== !!out.workEnd) throw bad('invalid', 'work hours');
  return out;
}

const normaliseLegs = legs => {
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > MAX_LEGS) throw bad('invalid', 'legs');
  let prevArr = -Infinity;
  return legs.map(l => {
    if (!isObj(l)) throw bad('invalid', 'leg');
    if (!AIRPORT.test(l.from) || !AIRPORT.test(l.to) || l.from === l.to) throw bad('invalid', 'airport');
    const depart = num(l.depart, MIN_MS, MAX_MS, 'depart'), arrive = num(l.arrive, MIN_MS, MAX_MS, 'arrive');
    if (!Number.isInteger(depart) || !Number.isInteger(arrive)) throw bad('invalid', 'time');
    if (arrive <= depart || arrive - depart > 30 * HOUR) throw bad('invalid', 'flight length');
    if (depart < prevArr) throw bad('invalid', 'order');
    prevArr = arrive;
    return { from: l.from, to: l.to, depart, arrive };
  });
};

// A plan "decision" is one 24-hour block of the plan: shift, sleep length, and optional bright / low light windows.
const normaliseDecisions = list => {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_BLOCKS) throw bad('invalid', 'decisions');
  const win = w => (w == null ? null : isObj(w) ? { off: num(w.off, 0, 48, 'window') } : (() => { throw bad('invalid', 'window'); })());
  return list.map(d => {
    if (!isObj(d)) throw bad('invalid', 'decision');
    return { s: num(d.s, -24, 24, 's'), len: num(d.len, 2, 14, 'len'), seek: win(d.seek), avoid: win(d.avoid) };
  });
};

const normaliseSteps = list => {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_STEPS) throw bad('invalid', 'steps');
  const set = new Set();
  for (const s of list) { if (typeof s !== 'string' || !STEP_ID.test(s)) throw bad('invalid', 'step'); set.add(s); }
  return [...set];
};

export function normaliseTrip(body) {
  if (!isObj(body)) throw bad('invalid', 'body');
  const d = body.data;
  if (!isObj(d)) throw bad('invalid', 'data');
  const legs = normaliseLegs(d.legs);
  const data = {
    legs,
    startEarlyDays: oneOf(d.startEarlyDays, [0, 1, 2, 3, 4], 'startEarlyDays'),
    shortTrip: typeof d.shortTrip === 'boolean' ? d.shortTrip : (() => { throw bad('invalid', 'shortTrip'); })(),
    shortTripOff: d.shortTripOff == null ? false : (typeof d.shortTripOff === 'boolean' ? d.shortTripOff : (() => { throw bad('invalid', 'shortTripOff'); })()),
    holiday: d.holiday == null ? false : (typeof d.holiday === 'boolean' ? d.holiday : (() => { throw bad('invalid', 'holiday'); })()),
    // The traveller's own choice of direction on a journey the rules call marginal: { "<journey index>":
    // "advance" | "delay" }. Bounded by MAX_LEGS, since there is at most one journey per leg, and the
    // values are a closed set, so this cannot grow or carry anything but the two words.
    chooseDirection: (() => {
      const c = d.chooseDirection;
      if (c == null) return undefined;
      if (typeof c !== 'object' || Array.isArray(c)) throw bad('invalid', 'chooseDirection');
      const keys = Object.keys(c);
      if (keys.length > MAX_LEGS) throw bad('invalid', 'chooseDirection');
      const out = {};
      for (const k of keys) {
        if (!/^[0-9]{1,2}$/.test(k)) throw bad('invalid', 'chooseDirection');
        if (c[k] !== 'advance' && c[k] !== 'delay') throw bad('invalid', 'chooseDirection');
        out[k] = c[k];
      }
      return keys.length ? out : undefined;
    })(),
    decisions: normaliseDecisions(d.decisions), missed: normaliseSteps(d.missed), done: normaliseSteps(d.done),
  };
  return {
    name: normaliseName(body.name), data,
    startUtc: Math.min(...legs.map(l => l.depart)), endUtc: Math.max(...legs.map(l => l.arrive)),
  };
}
