// "What should I do now": turns a plan and the current instant into one short card.
import { fmtClock12 } from './tz.js';
const HOUR = 3600000;

const ACTION = new Set(['sleep', 'light_seek', 'light_avoid', 'nap']);
const hh = (h) => { const m = Math.round(h * 60) % 1440; const H = Math.floor(m / 60), M = m % 60; return `${H % 12 || 12}${M ? ':' + String(M).padStart(2, '0') : ''}\u00a0${H < 12 ? 'am' : 'pm'}`; };

const inText = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); if (m < 90) return `in ${m} min`;
  if (m >= 36 * 60) return `in ${Math.round(m / 1440)} days`;
  let h = Math.floor(m / 60), r = Math.round((m % 60) / 5) * 5; if (r === 60) { h++; r = 0; }
  return `in ${h} h${r ? ` ${r} m` : ''}`; };

export function whatNow(plan, now, opts = {}) {
  const done = new Set(opts.done || []);
  // a time is followed by its zone's name when it is not the zone the person is in now
  const fmtClock = (tz, t, ap) => (opts.zoneTz && tz !== opts.zoneTz && opts.label && ap ? `${fmtClock12(tz, t)} ${opts.label(ap)} time` : fmtClock12(tz, t));
  const ev = plan.events.filter((e) => e.kind !== 'wake' || e.start >= now - 30 * 60000);
  const active = ev.filter((e) => e.end && e.start <= now && now < e.end && e.kind !== 'flight');
  const inFlight = plan.events.find((e) => e.kind === 'flight' && e.start <= now && now < e.end);
  const upcoming = ev.filter((e) => e.start > now && e.start <= now + 12 * HOUR && e.kind !== 'flight' && !done.has(e.id));
  const point = ev.filter((e) => !e.end && Math.abs(e.start - now) <= 20 * 60000 && !done.has(e.id));
  const cur = plan.curve.reduce((b, c) => (Math.abs(c.t - now) < Math.abs(b.t - now) ? c : b), plan.curve[0]);
  const before = now < plan.start, after = now > plan.end;
  let headline;
  const a = active.find((e) => ACTION.has(e.kind));
  if (before) headline = 'Your plan starts soon.';
  else if (after) headline = 'This plan has finished. You should be back in step.';
  else if (a && a.kind === 'sleep') headline = `Sleep now. Wake at ${fmtClock(a.tz, a.end, a.ap)}.`;
  else if (a && a.kind === 'light_seek') headline = `Get bright light until ${fmtClock(a.tz, a.end, a.ap)}.`;
  else if (a && a.kind === 'light_avoid') headline = `Keep light low until ${fmtClock(a.tz, a.end, a.ap)}.`;
  else if (a && a.kind === 'nap') headline = `Optional nap until ${fmtClock(a.tz, a.end, a.ap)}.`;
  else if (point[0]) headline = `${point[0].title} (${fmtClock(point[0].tz, point[0].start, point[0].ap)}).`;
  else if (inFlight) headline = 'You are in the air. Follow the sleep and light steps below.';
  else if (upcoming[0]) headline = 'Nothing to do for now.';
  else headline = 'Nothing to do right now.';
  const off = Math.abs(cur.mis);
  const zoneName = opts.label && (active[0] || upcoming[0] || {}).ap ? `${opts.label((active[0] || upcoming[0]).ap)} time` : 'local time';
  const zoneAp = (active[0] || upcoming[0] || {}).ap;
  const clockNote = off < 1 ? 'Your body clock is in step with local time.'
    : `Your body clock is estimated to be about ${Math.round(off)} hour${Math.round(off) === 1 ? '' : 's'} ${cur.mis > 0 ? 'behind' : 'ahead of'} ${zoneName} (a rough estimate that can be off by hours). It feels like about ${hh(Math.round(cur.bodyH * 2) / 2)} to your body when the clock says ${hh(Math.round(cur.localH * 2) / 2)}.`;
  const next = upcoming[0] ? { title: upcoming[0].title, at: fmtClock(upcoming[0].tz, upcoming[0].start, upcoming[0].ap), in: inText(upcoming[0].start - now) } : null;
  return { headline, next, active, upcoming: upcoming.slice(0, 4), inFlight: !!inFlight, clockNote, mis: cur.mis, localH: cur.localH, bodyH: cur.bodyH, tz: active[0]?.tz || upcoming[0]?.tz || plan.homeTz, ap: zoneAp };
}
