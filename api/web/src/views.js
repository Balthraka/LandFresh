import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import htm from 'htm';
import airportData from '../../engine/airports.json';
import { plan as runPlan, planAlternatives, airportIndex, locate } from '../../engine/planner.js';
import { whatNow } from '../../engine/now.js';
import { toIcs } from '../../engine/ics.js';
import { sunOnLocalDate } from '../../engine/sun.js';
import { localParts, localDateKey, offsetMs, localHour } from '../../engine/tz.js';
import * as R from '../../engine/rates.js';
import { estimateArrival, fmtDuration } from '../../engine/flight.js';
import { buildDays, dayLabel, adjustRanges, watchChange, longHaulNote, gapAfterLanding, journeysOf, withJourneyZones, journeyTimeline, journeyZoneAt } from './days.js';
import { HOUR, DISCLAIMER, DISCLAIMER_SHORT, fmtDay, fmtTime, dayKey, toInput, fromInput, DEFAULT_PROFILE, newId, tripRange, download, errText } from './util.js';

export const html = htm.bind(React.createElement);
export const AIRPORTS = airportIndex(airportData);
const SEARCH = airportData.map((a) => ({ a, hay: `${a[0]} ${a[2]} ${a[1]} ${a[3]}`.toLowerCase() }));
// Big international hubs rank first when a search matches several airports.
const MAJOR = new Set(('ATL LAX ORD DFW DEN JFK SFO SEA LAS MCO EWR MIA PHX IAH BOS MSP DTW PHL LGA FLL BWI DCA SAN HNL YYZ YVR YUL YYC MEX GRU EZE SCL BOG LIM LHR LGW CDG AMS FRA MUC ZRH VIE MAD BCN FCO MXP LIS DUB CPH ARN OSL HEL IST ATH WAW PRG BRU ' +
  'DXB DOH AUH CAI JNB CPT NBO ADD LOS DEL BOM BLR MAA CCU CMB SIN KUL BKK CGK MNL SGN HAN HKG PEK PVG CAN SZX TPE ICN NRT HND KIX SYD MEL BNE PER ADL AKL CHC OOL CNS ASP TLV RUH JED KHI LHE DAC').split(' '));
const label = (code) => { const a = AIRPORTS.get(code); return a ? `${a.code} · ${a.city || a.name}` : code || ''; };
const cityOf = (code) => { const a = AIRPORTS.get(code); return a ? (a.city || a.name).split(',')[0].replace(/ \(.*\)/, '') : code; };

// ---------- planning glue ----------
export const toPlanProfile = (p) => ({ ...p, workStart: p.workStart || null, workEnd: p.workEnd || null, homeAirport: p.homeAirport || null });

export function planTrip(trip, profile, now = Date.now(), fresh = false) {
  const input = { airports: AIRPORTS, profile: toPlanProfile(profile), trip: { legs: trip.legs, startEarlyDays: trip.startEarlyDays, shortTrip: trip.shortTrip, shortTripOff: !!trip.shortTripOff, holiday: !!trip.holiday, chooseDirection: trip.chooseDirection || undefined }, melatonin: profile.melatonin };
  if (!fresh && trip.decisions && trip.decisions.length) { input.now = now; input.history = { decisions: trip.decisions, missed: trip.missed || [] }; }
  return { plan: runPlan(input), input };
}
export const decisionsOf = (plan) => plan.blocks.map((b) => ({ s: b.s, len: b.len, seek: b.seek, avoid: b.avoid }));

// The other way round, for journeys sitting on the advance/delay line. Only those: about one journey in
// eight. See engine/rates.js MARGINAL_BOUNDARY_H and engine/planner.js planAlternatives.
export function alternativesFor(trip, profile) {
  try {
    const { input } = planTrip(trip, profile, Date.now(), true);
    return planAlternatives(input).alternatives;
  } catch { return []; }
}

export function validateTrip(t) {
  const errs = { legs: [] }; let ok = true;
  const L = t.legs || [];
  if (!L.length) { errs.top = 'Add at least one flight.'; ok = false; }
  if (L.length > 8) { errs.top = 'LandFresh plans up to 8 flights in one trip.'; ok = false; }
  L.forEach((l, i) => {
    const e = {};
    if (!AIRPORTS.has(l.from)) e.from = 'Choose an airport.';
    if (!AIRPORTS.has(l.to)) e.to = 'Choose an airport.';
    if (l.from && l.from === l.to) e.to = 'Pick a different airport.';
    if (!l.depart) e.depart = 'Enter the departure time.';
    if (!l.arrive) e.arrive = 'Enter the arrival time.';
    if (l.depart && l.arrive && l.arrive <= l.depart) e.arrive = 'Arrival must be after departure.';
    if (l.depart && l.arrive && (l.arrive - l.depart) / HOUR > 30) e.arrive = 'That flight is over 30 hours. Check the times and zones.';
    const prev = L[i - 1];
    if (prev && l.depart && prev.arrive && l.depart < prev.arrive) e.depart = 'Departs before the previous flight lands.';
    if (Object.keys(e).length) ok = false;
    errs.legs.push(e);
  });
  return { ok, errs };
}

// ---------- small parts ----------
export function Disclaimer({ full }) { return html`<p className="disclaimer">${full ? DISCLAIMER : DISCLAIMER_SHORT}</p>`; }

function Field({ label, hint, error, children, id }) {
  return html`<div className=${'field' + (error ? ' has-error' : '')}>
    <label htmlFor=${id}>${label}</label>${children}
    ${hint && !error ? html`<span className="hint">${hint}</span>` : null}
    ${error ? html`<span className="err" role="alert">${error}</span>` : null}
  </div>`;
}

function Segmented({ value, options, onChange, name }) {
  return html`<div className="seg" role="radiogroup" aria-label=${name}>
    ${options.map(([v, text]) => html`<button type="button" key=${String(v)} role="radio" aria-checked=${value === v} className=${value === v ? 'on' : ''} onClick=${() => onChange(v)}>${text}</button>`)}
  </div>`;
}

export function AirportInput({ id, value, onChange, error }) {
  const [q, setQ] = useState(''); const [open, setOpen] = useState(false); const [typing, setTyping] = useState(false);
  const res = useMemo(() => {
    const s = q.trim().toLowerCase(); if (s.length < 2) return [];
    const scored = [];
    for (const r of SEARCH) {
      const [code, name, city] = [r.a[0].toLowerCase(), r.a[1].toLowerCase(), r.a[2].toLowerCase()];
      let sc = code === s ? 0 : city === s ? 1 : city.startsWith(s) ? 2 : name.startsWith(s) ? 3 : r.hay.includes(s) ? 5 : -1;
      if (sc < 0) continue;
      if (MAJOR.has(r.a[0])) sc -= 0.5;
      scored.push([sc, r.a]);
    }
    return scored.sort((x, y) => x[0] - y[0]).slice(0, 8).map((x) => x[1]);
  }, [q]);
  const shown = typing ? q : (value ? label(value) : '');
  return html`<div className="ap">
    <input id=${id} type="text" autoComplete="off" autoCapitalize="characters" spellCheck="false" placeholder="City or airport code" aria-invalid=${!!error}
      value=${shown} onFocus=${(e) => { setTyping(true); setQ(''); setOpen(true); e.target.select(); }}
      onChange=${(e) => { setQ(e.target.value); setOpen(true); }}
      onBlur=${() => setTimeout(() => { setOpen(false); setTyping(false); }, 150)} />
    ${open && q.trim().length >= 2 && !res.length ? html`<p className="hint apnone">No airports match "${q.trim()}". Try the city name or the 3-letter code.</p>` : null}
    ${open && res.length ? html`<ul className="aplist" role="listbox">${res.map((a) => html`<li key=${a[0]} role="option"><button type="button" onMouseDown=${(e) => e.preventDefault()} onClick=${() => { onChange(a[0]); setOpen(false); setTyping(false); }}><b>${a[0]}</b> ${a[2] || a[1]}<span>${a[1]} · ${a[3]}</span></button></li>`)}</ul>` : null}
  </div>`;
}

// ---------- trip editor ----------
export function TripEditor({ initial, profile, onCancel, onSave, busy, error, onDraft }) {
  const [t, setT] = useState(() => initial || { name: '', legs: [{ from: profile.homeAirport || '', to: '', depart: null, arrive: null }], startEarlyDays: 0, shortTrip: false, shortTripOff: false, holiday: false });
  const [touched, setTouched] = useState(false);
  // Keep what has been typed where the parent can find it again. Switching tabs unmounts this form, and
  // before this the half-finished trip went with it. Held in memory only: travel details are not written
  // to the device. A reload still clears it.
  useEffect(() => { if (onDraft) onDraft(t); }, [t, onDraft]);
  const v = validateTrip(t);
  // The arrival box is filled from the distance until the person types their own. An arrival that still equals the
  // estimate counts as not typed, so it follows a changed departure or airport (also after a reload).
  const estimate = (l) => estimateArrival(AIRPORTS.get(l.from), AIRPORTS.get(l.to), l.depart);
  const fill = (old, patch) => {
    const l = { ...old, ...patch };
    const typed = 'arrive' in patch && !('to' in patch);
    if (!typed && ('to' in patch || old.arrive == null || old.arrive === estimate(old))) l.arrive = estimate(l);
    return l;
  };
  const setLeg = (i, patch) => setT((s) => ({ ...s, legs: s.legs.map((l, j) => (j === i ? fill(l, patch) : l)) }));
  const lastLeg = t.legs[t.legs.length - 1];
  const addLeg = () => setT((s) => ({ ...s, legs: [...s.legs, { from: lastLeg.to || '', to: '', depart: null, arrive: null }] }));
  const addReturn = () => setT((s) => ({ ...s, legs: [...s.legs, { from: s.legs[s.legs.length - 1].to, to: s.legs[0].from, depart: null, arrive: null }] }));
  const delLeg = (i) => setT((s) => ({ ...s, legs: s.legs.filter((_, j) => j !== i) }));
  // short stay hint: some stay 2 days or less and at least 3 hours of time difference
  const hint = useMemo(() => {
    if (!v.ok) return null;
    for (let i = 0; i < t.legs.length - 1; i++) {
      const a = t.legs[i], b = t.legs[i + 1]; const stay = (b.depart - a.arrive) / HOUR;
      if (stay >= 12 && stay <= 48 && AIRPORTS.get(a.to).tz !== AIRPORTS.get(a.from).tz) {
        const off = (tz, x) => { const p = localParts(tz, x); return (Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - x) / HOUR; };
        if (Math.abs(off(AIRPORTS.get(a.to).tz, a.arrive) - off(AIRPORTS.get(a.from).tz, a.depart)) >= 3) return Math.round(stay / 24 * 10) / 10;
      }
    }
    return null;
  }, [t.legs, v.ok]);
  const submit = (e) => { e.preventDefault(); setTouched(true); if (v.ok && !busy) onSave({ ...t, name: t.name.trim() || `Trip to ${cityOf(t.legs[t.legs.length > 1 ? Math.floor((t.legs.length - 1) / 2) : 0].to)}` }); };
  return html`<form className="sheet" onSubmit=${submit} noValidate>
    <h2>${initial ? 'Edit trip' : 'New trip'}</h2>
    <${Field} id="tname" label="Trip name (optional)"><input id="tname" type="text" maxLength="60" value=${t.name} placeholder="Trip to Lisbon" onChange=${(e) => setT({ ...t, name: e.target.value })} /><//>
    ${t.legs.map((l, i) => {
      const fz = AIRPORTS.get(l.from), tz = AIRPORTS.get(l.to); const er = (touched && v.errs.legs[i]) || {};
      const long = l.depart != null && l.arrive > l.depart ? fmtDuration(l.arrive - l.depart) : null;
      const arrHint = !tz ? 'Choose the To airport first' : !long ? `Local time in ${cityOf(l.to)}. Filled in for you once you set the departure.`
        : l.arrive === estimate(l) ? `Local time in ${cityOf(l.to)}. Estimated for a direct flight of ${long}. Check your ticket and change it if needed.`
          : `Local time in ${cityOf(l.to)}. Flight time ${long}.`;
      return html`<fieldset className="leg" key=${i}>
        <legend>Flight ${i + 1}</legend>
        <${Field} id=${'from' + i} label="From" error=${er.from}><${AirportInput} id=${'from' + i} value=${l.from} error=${er.from} onChange=${(c) => setLeg(i, { from: c, depart: null })} /><//>
        <${Field} id=${'to' + i} label="To" error=${er.to}><${AirportInput} id=${'to' + i} value=${l.to} error=${er.to} onChange=${(c) => setLeg(i, { to: c, arrive: null })} /><//>
        <${Field} id=${'dep' + i} label="Departs" hint=${fz ? `Local time in ${cityOf(l.from)}` : 'Choose the From airport first'} error=${er.depart}>
          <input id=${'dep' + i} type="datetime-local" disabled=${!fz} value=${fz ? toInput(fz.tz, l.depart) : ''} onChange=${(e) => setLeg(i, { depart: fromInput(fz.tz, e.target.value) })} /><//>
        <${Field} id=${'arr' + i} label="Arrives" hint=${arrHint} error=${er.arrive}>
          <input id=${'arr' + i} type="datetime-local" disabled=${!tz} value=${tz ? toInput(tz.tz, l.arrive) : ''} onChange=${(e) => setLeg(i, { arrive: fromInput(tz.tz, e.target.value) })} /><//>
        ${t.legs.length > 1 ? html`<button type="button" className="link danger" onClick=${() => delLeg(i)}>Remove this flight</button>` : null}
      </fieldset>`;
    })}
    <div className="row">
      <button type="button" className="ghost" onClick=${addLeg} disabled=${t.legs.length >= 8}>Add a flight</button>
      <button type="button" className="ghost" onClick=${addReturn} disabled=${t.legs.length >= 8 || !t.legs[0].from || !lastLeg.to}>Add return flight</button>
    </div>
    <${Field} id="early" label="Start early" hint="Each day you add is one more whole day before you fly: light steps during that day, and your bedtime moves that night. No leaves the days before your flight completely alone — usual wake, usual caffeine, usual bedtime. The day of your flight is planned around your flight either way. Your earliest alarm and latest bedtime can stop the shift early, so extra days do not always change more."><${Segmented} name="Start early" value=${t.startEarlyDays} options=${[[0, 'No'], [1, '1 day'], [2, '2 days'], [3, '3 days'], [4, '4 days']]} onChange=${(n) => setT({ ...t, startEarlyDays: n })} /><//>
    ${profile.workStart ? html`<label className="check"><input type="checkbox" checked=${!!t.holiday} onChange=${(e) => setT({ ...t, holiday: e.target.checked })} /><span><b>This trip is a holiday</b><br /><span className="hint">Work hours are ignored while you are away. They still count at home, before you leave and after you return.</span></span></label>` : null}
    <${Field} id="short" label="Short trip: stay on home time" hint="On a quick turnaround it is usually easier to stay on home time than to adapt and then un-adapt. Auto does this for you on a trip that returns home with every stay ${R.SHORT_STAY_H} hours or less. Always keeps you on home time on any trip, including stays past ${R.SHORT_STAY_H} hours. Never makes the plan adapt to your destination even on a quick turnaround, which the travel-medicine guidance advises against — use it only if you know you want it."><${Segmented} name="Short trip" value=${t.shortTripOff ? 'never' : t.shortTrip ? 'always' : 'auto'} options=${[['auto', 'Auto'], ['always', 'Always'], ['never', 'Never']]} onChange=${(m) => setT({ ...t, shortTrip: m === 'always', shortTripOff: m === 'never' })} /><//>
    ${hint && !t.shortTrip && !t.shortTripOff ? html`<p className="note">You stay about ${hint} days. Stays this short are often easier on home time. <button type="button" className="link" onClick=${() => setT({ ...t, shortTrip: true })}>Use short-trip mode</button></p>` : null}
    ${touched && v.errs.top ? html`<p className="err" role="alert">${v.errs.top}</p>` : null}
    ${error ? html`<p className="err" role="alert">${error}</p>` : null}
    <div className="row end"><button type="button" className="ghost" onClick=${onCancel}>Cancel</button><button type="submit" className="primary" disabled=${busy}>${busy ? 'Planning…' : (initial ? 'Save and re-plan' : 'Make my plan')}</button></div>
  </form>`;
}

// ---------- body clock chart ----------
export function ClockChart({ plan, now, tz }) {
  const [hover, setHover] = useState(null); const [table, setTable] = useState(false);
  const W = 640, Ht = 220, m = { l: 44, r: 16, t: 14, b: 28 };
  const c = plan.curve.map((p) => ({ ...p, mis: p.gap ?? p.mis })); const t0 = c[0].t, t1 = c[c.length - 1].t;
  const peak = Math.max(2, Math.ceil(Math.max(...c.map((p) => Math.abs(p.mis)))));
  const ymax = peak % 2 ? peak + 1 : peak;
  const x = (t) => m.l + ((t - t0) / (t1 - t0)) * (W - m.l - m.r);
  const y = (v) => m.t + ((ymax - v) / (2 * ymax)) * (Ht - m.t - m.b);
  const d = c.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.mis).toFixed(1)}`).join('');
  const flights = plan.events.filter((e) => e.kind === 'flight');
  const dayTicks = []; { let t = t0 - ((t0 - 0) % (24 * HOUR)); const step = Math.ceil((t1 - t0) / (24 * HOUR) / 6) * 24 * HOUR; for (t = t0; t <= t1; t += step) dayTicks.push(t); }
  const last = c[c.length - 1];
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W;
    const t = t0 + ((px - m.l) / (W - m.l - m.r)) * (t1 - t0);
    let best = c[0]; for (const p of c) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p; setHover(best);
  };
  const sign = (v) => (Math.abs(v) < 0.5 ? 'in step with destination time' : `${Math.abs(v).toFixed(1)} h ${v > 0 ? 'behind' : 'ahead of'} destination time`);
  return html`<section className="chart" aria-labelledby="chart-h">
    <div className="cardhead"><h3 id="chart-h">Body clock against destination time</h3><button type="button" className="link" onClick=${() => setTable(!table)}>${table ? 'Show chart' : 'Show table'}</button></div>
    <p className="hint">Hours your body clock is off from the time at your destination. The line reaches zero when you have caught up. After you land, that is local time.</p>
    ${table ? html`<div className="tablewrap full"><table><thead><tr><th>Day</th><th>Offset</th></tr></thead><tbody>
      ${c.filter((p, i) => i % 12 === 0).map((p) => html`<tr key=${p.t}><td>${fmtDay(tz, p.t)} ${fmtTime(tz, p.t)}</td><td>${sign(p.mis)}</td></tr>`)}</tbody></table></div>` : html`
    <div className="chartbox"><svg viewBox=${`0 0 ${W} ${Ht}`} role="img" aria-label=${`Body clock offset. Peak ${peak} hours, ending ${sign(last.mis)}.`} onPointerMove=${onMove} onPointerLeave=${() => setHover(null)} onPointerDown=${onMove}>
      ${flights.map((f) => html`<rect key=${f.id} className="cflight" x=${x(f.start)} y=${m.t} width=${Math.max(2, x(f.end) - x(f.start))} height=${Ht - m.t - m.b} />`)}
      ${[-ymax, -ymax / 2, 0, ymax / 2, ymax].map((v) => html`<g key=${v}><line className=${v === 0 ? 'czero' : 'cgrid'} x1=${m.l} x2=${W - m.r} y1=${y(v)} y2=${y(v)} /><text className="ctick" x=${m.l - 6} y=${y(v) + 4} textAnchor="end">${v > 0 ? '+' + v : v}</text></g>`)}
      <text className="cnote" x=${m.l + 4} y=${y(0) - 5}>In step</text>
      <text className="cnote" x=${W - m.r} y=${m.t + 10} textAnchor="end">Body clock behind destination</text>
      <text className="cnote" x=${W - m.r} y=${Ht - m.b - 6} textAnchor="end">Body clock ahead</text>
      ${dayTicks.map((t) => html`<text key=${t} className="ctick" x=${x(t)} y=${Ht - 8} textAnchor="middle">${fmtDay(tz, t).replace(/^\w+ /, '')}</text>`)}
      ${now >= t0 && now <= t1 ? html`<line className="cnowline" x1=${x(now)} x2=${x(now)} y1=${m.t} y2=${Ht - m.b} />` : null}
      <path className="cline" d=${d} />
      <circle className="cdot" cx=${x(last.t)} cy=${y(last.mis)} r="4.5" />
      ${hover ? html`<g><line className="ccross" x1=${x(hover.t)} x2=${x(hover.t)} y1=${m.t} y2=${Ht - m.b} /><circle className="cdot" cx=${x(hover.t)} cy=${y(hover.mis)} r="4.5" /></g>` : null}
    </svg>
    ${hover ? html`<div className="tip" style=${{ left: Math.min(78, Math.max(2, (x(hover.t) / W) * 100 - 10)) + '%' }}><b>${fmtDay(tz, hover.t)} ${fmtTime(tz, hover.t)}</b><br />${sign(hover.mis)}${hover.flight ? html`<br /><i>In flight</i>` : null}</div>` : null}
    </div>`}
  </section>`;
}

// ---------- trip view ----------
const ICONS = {
  awake: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  wake: 'M3 17h18M7 17a5 5 0 0 1 10 0M12 5v3M5 9l2 2M19 9l-2 2',
  light_seek: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  light_avoid: 'M2 9h20M4 9a3.5 3.5 0 0 0 7 0M13 9a3.5 3.5 0 0 0 7 0M11 10q1-1 2 0',
  caffeine_cutoff: 'M4 8h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM16 9h1a3 3 0 0 1 0 6h-1M3 21h14',
  sleep: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  nap: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  melatonin: 'M7 20a4.2 4.2 0 0 1-3-7l9-9a4.2 4.2 0 0 1 6 6l-9 9a4.2 4.2 0 0 1-3 1zM8.5 8.5l7 7',
  flight: 'M2 12l20-8-6 17-4-7zM12 14l10-10',
};
const Icon = ({ kind }) => html`<span className=${'icon i-' + kind} aria-hidden="true"><svg viewBox="0 0 24 24"><path d=${ICONS[kind]} /></svg></span>`;

// One step in words: what to do, until when, and a short "how" only where it is not obvious.
function words(e) {
  const until = '';
  if (e.kind === 'wake') return ['Wake up', ''];
  if (e.kind === 'light_seek') {
    const s = e.sun;
    const how = e.daylight ? 'Go outside, no sunglasses'
      : s && e.start >= s.rise && e.start < s.set && e.end > s.set ? `Outside until sunset (${fmtTime(e.tz, s.set)}), then a bright lamp`
        : s && e.start < s.rise && e.end > s.rise && e.end <= s.set ? `A bright lamp until sunrise (${fmtTime(e.tz, s.rise)}), then go outside`
          : 'It is dim outside: use a bright lamp';
    return ['Get bright light' + until, how];
  }
  if (e.kind === 'light_avoid') return ['Avoid bright light' + until, 'Sunglasses outside, dim lights inside'];
  if (e.kind === 'caffeine_cutoff') return ['No more caffeine from now', 'At least 6 hours before bed. Earlier is better, especially after a large amount'];
  if (e.kind === 'melatonin') return e.lab ? ['Melatonin, earlier timing, if you use it', 'Optional. Lab-based timing, not tested on flights. Ask a pharmacist first'] : ['Melatonin at bedtime, if you use it', 'Optional. Prescription-only in Australia — ask a pharmacist or doctor'];
  if (e.kind === 'nap') return ['Short nap, 10 to 20 minutes', 'Optional. Longer can leave you groggy'];
  return ['Sleep', ''];
}
const hoursText = (ms) => { const m = Math.round(ms / 300000) * 5; const h = Math.floor(m / 60), r = m % 60; return h ? `${h} h${r ? ` ${r} m` : ''}` : `${r} m`; };
function inJourney(e, ms) {
  if (e.kind === 'sleep') return [`Sleep (${hoursText(ms)})`, 'Eye mask and earplugs help'];
  if (e.kind === 'nap') return [`Short nap (${hoursText(ms)})`, 'Optional. Keep it short'];
  if (e.kind === 'light_seek') return [`Stay in bright light (${hoursText(ms)})`, 'Reading light or a bright screen'];
  if (e.kind === 'light_avoid') return [`Keep it dark (${hoursText(ms)})`, 'Eye mask or sunglasses, screens dim'];
  return words(e);
}

export function TripView({ trip, profile, onBack, onEdit, onDelete, onChangeTrip, saveState }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(i); }, []);
  const [err, setErr] = useState(null); const [asked, setAsked] = useState(false); const [earlier, setEarlier] = useState(false);
  const rootRef = useRef(null); const scrolled = useRef(false);
  useEffect(() => { if (scrolled.current || !rootRef.current) return; const el = rootRef.current.querySelector('.ev.live') || rootRef.current.querySelector('.daycard.today'); if (el && el.getBoundingClientRect().top > window.innerHeight) { scrolled.current = true; el.scrollIntoView({ block: 'center' }); } });
  const planned = useMemo(() => { try { return planTrip(trip, profile, Math.floor(now / 60000) * 60000); } catch (e) { return { error: e }; } }, [trip, profile, Math.floor(now / 300000)]);
  if (planned.error) return html`<div className="sheet"><button className="link" onClick=${onBack}>Back</button><p className="err" role="alert">This trip could not be planned: ${planned.error.message}. Edit the flights and try again.</p><button className="primary" onClick=${onEdit}>Edit trip</button></div>`;
  const short = !!planned.plan.shortTrip;   // the plan decides: your switch, or a trip of about 2 days or less
  const journeys = journeysOf(planned.plan, { ...trip, shortTrip: short }, AIRPORTS);
  const plan = withJourneyZones(planned.plan, journeys); const done = new Set(trip.done || []); const missed = new Set(trip.missed || []);
  const homeAp = trip.legs[0].from;
  const here = (() => { const j = journeys.find((x) => now >= x.start && now < x.end); if (j) return journeyZoneAt(j, now).tz; const past = journeys.filter((x) => x.end <= now).pop(); return past ? (short ? plan.homeTz : past.to.tz) : AIRPORTS.get(homeAp).tz; })();
  const card = whatNow(plan, now, { done: trip.done, zoneTz: here, label: cityOf });
  const mark = (id, kind) => {
    const d = new Set(trip.done || []), m = new Set(trip.missed || []);
    if (kind === 'done') { d.add(id); m.delete(id); } else if (kind === 'missed') { m.add(id); d.delete(id); } else { d.delete(id); m.delete(id); }
    onChangeTrip({ ...trip, done: [...d], missed: [...m] }, kind === 'missed');
  };
  const replan = () => { try { const fresh = planTrip(trip, profile, Date.now()); onChangeTrip({ ...trip, decisions: decisionsOf(fresh.plan) }, false); } catch (e) { setErr(e.message); } };
  const items = buildDays(plan, journeys, profile, now);
  const endOf = (it) => (it.type === 'flight' ? it.journey.end : Math.max(...it.rows.map((e) => e.end || e.start)));
  const old = now <= plan.end ? items.filter((it) => it.type !== 'usual' && endOf(it) < now - 36 * HOUR) : [];
  const shown = earlier ? items : items.filter((it) => !old.includes(it));
  const firstStep = items.find((it) => it.type === 'day');
  const stampOf = (tz, t) => `${fmtDay(tz, t)}, ${fmtTime(tz, t)}`;
  const sunLine = (it) => { const a = AIRPORTS.get(it.ap); if (!a) return null; const p = localParts(it.tz, it.t); const s = sunOnLocalDate(a.lat, a.lon, it.tz, p.y, p.mo, p.d); return s.rise && s.set ? `Sunrise ${fmtTime(it.tz, s.rise)}, sunset ${fmtTime(it.tz, s.set)}` : null; };
  const ics = () => download(`landfresh-${(trip.name || 'trip').replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/ +/g, '-')}.ics`, toIcs(plan, { tripId: trip.id, name: `LandFresh: ${trip.name}`, now }), 'text/calendar');

  // What a step changes: how far today's sleep and wake times moved from the night before (or from the usual routine).
  const byId = new Map(plan.events.map((e) => [e.id, e]));
  const usualMin = (s) => +s.slice(0, 2) * 60 + +s.slice(3);
  const usualText = (s) => { const h = +s.slice(0, 2), m = s.slice(3); return `${h % 12 || 12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'am' : 'pm'}`; };
  const hdiff = (h) => hoursText(Math.abs(h) * HOUR) + (h > 0 ? ' later' : ' earlier');
  // vs the night before (absolute time, so a change of zone does not count) and vs the usual routine in home time
  // Only compared with the night before when that was an ordinary night in the same zone (not a nap on a plane, not before a time change).
  const prevMove = (kind, k) => {
    const cur = byId.get(`${kind}-${k}`), prev = byId.get(`${kind}-${k - 1}`), pslp = byId.get(`sleep-${k - 1}`);
    if (!cur || !prev || prev.tz !== cur.tz || (pslp && (pslp.inFlight || pslp.tz !== cur.tz))) return null;
    return (cur.start - prev.start) / HOUR - 24;
  };
  const usualMove = (kind, k, tz) => { const cur = byId.get(`${kind}-${k}`); if (!cur) return null; const u = profile[kind === 'sleep' ? 'bed' : 'wake']; return ((((localHour(tz, cur.start) * 60 - usualMin(u) + 720) % 1440) + 1440) % 1440 - 720) / 60; };
  const moveNote = (kind, k, tz) => {
    const noun = kind === 'sleep' ? 'bedtime' : 'wake time', day = kind === 'sleep' ? 'last night' : 'yesterday', u = profile[kind === 'sleep' ? 'bed' : 'wake'];
    const ut = (x) => usualText(x) + (tz !== plan.homeTz ? ` ${cityOf(AIRPORTS.get(byId.get(`${kind}-${k}`)?.ap ? byId.get(`${kind}-${k}`).ap : homeAp) ? byId.get(`${kind}-${k}`).ap : homeAp)} time` : '');
    const pm = prevMove(kind, k), um = usualMove(kind, k, tz); const still = (h) => Math.abs(h) < 0.25;
    const bits = [];
    if (pm != null && Math.abs(pm) <= 6) bits.push(still(pm) ? `Same as ${day}` : `${hdiff(pm)} than ${day}`);
    if (um != null) bits.push(still(um) ? `your usual ${noun} (${ut(u)})` : `${hdiff(um)} than your usual ${ut(u)}`);
    if (!bits.length) return '';
    let t = bits.length === 2 && still(pm) && still(um) ? `Your usual ${noun}. No change.` : bits.join(', ') + '.';
    t = t.charAt(0).toUpperCase() + t.slice(1);
    return t;   // no claim about which way the body clock moves: wake-to-wake and bed-to-bed changes can differ, so the two notes could disagree
  };
  const workNote = (e) => (e.workClash === 'wake' ? `After your ${usualText(profile.workStart)} work start.` : e.workClash === 'light' ? 'Overlaps your work hours.' : '');
  const adjustNote = (e) => {
    const k = +e.id.slice(e.id.lastIndexOf('-') + 1); if (!Number.isFinite(k)) return '';
    const wn = workNote(e); const rest = adjustNoteBase(e, k); return [rest, wn].filter(Boolean).join(' ');
  };
  const adjustNoteBase = (e, k) => {
    if (e.kind === 'sleep' || e.kind === 'wake') return moveNote(e.kind, k, e.tz);
    return '';
  };
  const adjWords = (e) => { const [w, h] = words(e); const a = adjustNote(e); return [w, [h, a].filter(Boolean).join(h && !/[.)]$/.test(h) ? '. ' : ' ')]; };
  const dateTag = (tz, t, ref) => (dayKey(tz, t) !== dayKey(ref.tz || tz, ref.t) ? html`<span className="eday">${fmtDay(tz, t).replace(',', '').split(' ').slice(0, 2).join(' ')}</span>` : null);
  // Evidence grades are no longer tagged on each step: a bare grade on a row carried no meaning without
  // its explanation. The full table, with what each grade means, stays on the How it works page.
  // The end carries its date whenever it falls on a different day from the CARD, not merely from the row's
  // own start. A midnight bedtime starts on the next date already, so comparing end to start hid the date and
  // the row read as "12 am Sat 2 ... to 8 am", i.e. sleeping backwards into the card's own day.
  const rangeEnd = (e, ref) => (e.toLanding ? html`<span className="eto">to landing</span>` : (e.end || e.windowEnd) && (e.end || e.windowEnd) > e.start ? html`<span className="eto">to ${dayKey(e.tz, e.end || e.windowEnd) !== dayKey((ref && (ref.tz || e.tz)) || e.tz, (ref && ref.t) || e.start) ? fmtDay(e.tz, e.end || e.windowEnd).split(' ')[0].replace(',', '') + ' ' : ''}${fmtTime(e.tz, e.end || e.windowEnd)}</span>` : null);
  const row = (e, when, [what, how], zone, ref) => {
    const live = e.end ? e.start <= now && now < e.end : false;
    const canMark = !e.fixed && e.start < now && ['light_seek', 'light_avoid', 'sleep', 'nap'].includes(e.kind);
    return html`<li key=${e.id} className=${'ev ' + e.kind + (done.has(e.id) ? ' isdone' : '') + (missed.has(e.id) ? ' ismissed' : '') + (live ? ' live' : '')}>
      <span className="etime">${when}${ref ? dateTag(e.tz || ref.tz, e.start, ref) : null}${rangeEnd(e, ref)}</span><${Icon} kind=${e.kind} />
      <span className="ebody"><b>${what}</b>${zone && e.tz !== zone ? html` <span className="ehow">(${cityOf(e.ap)} time)</span>` : null}${how ? html`<span className="ehow block">${how}</span>` : null}
        ${canMark ? html`<span className="steps">${done.has(e.id) ? html`<span className="tag ok">Done</span>` : missed.has(e.id) ? html`<span className="tag miss">Missed</span>` : html`<button type="button" className="mini" onClick=${() => mark(e.id, 'done')}>Done</button><button type="button" className="mini" onClick=${() => mark(e.id, 'missed')}>I missed this</button>`}
          ${done.has(e.id) || missed.has(e.id) ? html`<button type="button" className="mini quiet" onClick=${() => mark(e.id, 'clear')}>Undo</button>` : null}</span>` : null}</span></li>`;
  };

  const dayCard = (it, i) => {
    const next = shown[i + 1];
    if (it.type === 'flight') {
      const j = it.journey; const z = j.zone; const zName = cityOf(j.zoneAp.code); const h = j.shiftHours; const fromName = cityOf(j.from.code);
      const stamp = (tz, t) => `${fmtDay(tz, t).replace(',', '')} ${fmtTime(tz, t)}`;
      const zAt = (t) => journeyZoneAt(j, t);                    // the clock to read at that moment: where you last landed
      let prev = null;
      const tag = (t) => { const tz = zAt(t).tz; const k = dayKey(tz, t); const show = k !== prev; prev = k; return show ? html`<span className="eday">${fmtDay(tz, t).replace(',', '').split(' ').slice(0, 2).join(' ')}</span>` : null; };
      const mk = (r, time, what, how) => html`<li key=${r.type + r.leg.id} className="ev mk"><span className="etime">${time}${tag(r.start)}</span><${Icon} kind="flight" /><span className="ebody"><b>${what}</b>${how ? html`<span className="ehow block">${how}</span>` : null}</span></li>`;
      const takeoffNote = (r) => (r.leg.from.tz === zAt(r.start).tz ? null : `The clocks at the airport say ${stamp(r.leg.from.tz, r.start)}.`);
      const stops = j.legs.filter((l) => l.shiftHours !== 0);
      const intoNewClock = (r) => !short && !r.ground && j.legs.some((l) => l.end === r.end && l.shiftHours !== 0);   // an in-flight row that runs to a landing where the clock changes
      return html`<article className="daycard flightcard" key=${'f' + j.start}>
        <h4>${fromName} to ${cityOf(j.to.code)}</h4>
        <p className="daymeta">${short ? html`${stamp(z, j.start)} to ${stamp(z, j.end)}, ${zName} time.` : html`Leave ${stamp(j.from.tz, j.start)} (${fromName} time). Land ${stamp(j.to.tz, j.end)} (${cityOf(j.to.code)} time).`} ${j.legs.length > 1 ? `${j.legs.length} flights, ${j.legs.length - 1} stop${j.legs.length > 2 ? 's' : ''}: ${j.legs.slice(0, -1).map((l, i) => `${cityOf(l.to.code)} ${hoursText(j.legs[i + 1].start - l.end)}`).join(', ')}. ` : ''}Flying time ${hoursText(j.legs.reduce((a, l) => a + (l.end - l.start), 0))}.</p>
        <div className="switch">
          ${short || !stops.length ? html`<b>Keep your watch on ${zName} time.</b><span>${short ? `Short trip: you stay on ${zName} time.` : 'No time change on this flight.'}</span>`
    : html`<b>Keep your watch on ${zName} time until you land.</b>${stops.map((l) => html`<span key=${l.id}>${j.legs.length > 1 ? `In ${cityOf(l.to.code)}` : `When you land in ${cityOf(l.to.code)}`}, switch to ${cityOf(l.to.code)} time (${watchChange(l.shiftHours)}).</span>`)}`}
          <span>${short ? `Times below are ${zName} time.` : 'Times below are the local time where you are at that moment. They change each time you land.'}</span>
        </div>
        <ul>${it.rows.map((r) => {
    const zr = zAt(r.start); const rz = zr.tz;
    if (r.type === 'takeoff') return mk(r, fmtTime(rz, r.start), `Take off from ${cityOf(r.leg.from.code)}${j.legs.length > 1 ? ` (flight ${j.legs.indexOf(r.leg) + 1} of ${j.legs.length})` : ''}`, takeoffNote(r));
    if (r.type === 'landing') {
      if (!short) prev = null;     // the date can change with the clock, so show it again
      return mk(r, fmtTime(rz, r.start), `Land in ${cityOf(r.leg.to.code)}`, short ? (r.leg.to.tz === z ? null : r.last ? `Switch your watch to ${cityOf(r.leg.to.code)} time now. The clocks there say ${stamp(r.leg.to.tz, r.start)}.` : `The clocks there say ${stamp(r.leg.to.tz, r.start)}. Keep your watch on ${zName} time.`) : r.leg.shiftHours === 0 ? null : `Switch your watch to ${cityOf(r.leg.to.code)} time now (${watchChange(r.leg.shiftHours)}).`);
    }
    if (r.type === 'awake') {
      const caf = (r.points || []).find((e) => e.kind === 'caffeine_cutoff'); const mel = (r.points || []).find((e) => e.kind === 'melatonin');
      const live = r.start <= now && now < r.end;
      const away = r.ground && short && r.ground.tz !== z;
      return html`<li key=${'a' + r.start} className=${'ev awake' + (live ? ' live' : '')}><span className="etime">${fmtTime(rz, r.start)}${tag(r.start)}<span className="eto">${intoNewClock(r) ? 'to landing' : `to ${fmtTime(rz, r.end)}`}</span></span><span className="icon i-awake" aria-hidden="true"><svg viewBox="0 0 24 24"><path d=${ICONS.awake} /></svg></span><span className="ebody"><b>${r.ground ? `Layover in ${cityOf(r.ground.code)}` : 'Stay awake'} (${hoursText(r.end - r.start)})</b>${r.ground ? html`<span className="ehow block">${away ? `The clocks in ${cityOf(r.ground.code)} say ${fmtTime(r.ground.tz, r.start)}. ` : ''}Walk around.${away ? ` Keep your watch on ${zName} time.` : ''}</span>` : null}${caf ? html`<span className="ehow block">No coffee or tea after ${fmtTime(rz, caf.start)}.</span>` : null}${mel ? html`<span className="ehow block">Melatonin at ${fmtTime(rz, mel.start)}, if you use it.</span>` : null}</span></li>`;
    }
    const e = r.event; const changed = dayKey(rz, r.start) !== prev; prev = dayKey(rz, r.start);
    return row({ ...e, start: r.start, end: r.end, tz: rz, toLanding: intoNewClock(r) }, fmtTime(rz, r.start), e.end ? inJourney(e, r.end - r.start) : words(e), null, { tz: rz, t: changed ? r.start - 2 * 864e5 : r.start });
  })}</ul>
      </article>`;
    }
    if (it.type === 'usual') {
      const sleep = it.rows.find((e) => e.kind === 'sleep'), caf = it.rows.find((e) => e.kind === 'caffeine_cutoff');
      return html`<article className="daycard usual" key=${'u' + it.t}>
        <h4>${it.count > 1 ? `${fmtDay(it.tz, it.t)} to ${fmtDay(it.tz, it.end)}` : fmtDay(it.tz, it.t)}</h4>
        <p><b>Normal ${it.count > 1 ? 'days' : 'day'}.</b> Sleep ${fmtTime(sleep.tz, sleep.start)} to ${fmtTime(sleep.tz, sleep.end)}${caf ? `, no coffee after ${fmtTime(caf.tz, caf.start)}` : ''} (${it.tz === plan.homeTz ? 'home' : cityOf(it.ap)} time).</p>
      </article>`;
    }
    const sun = sunLine(it);
    // On a short trip the body stays on home time, so the steps are shown in home time, with the local clock as a note.
    const homeView = short && it.tz !== plan.homeTz;
    const dv = homeView ? { ...it, tz: plan.homeTz, ap: homeAp, rows: it.rows.map((e) => ({ ...e, tz: plan.homeTz, ap: homeAp, localNote: `${fmtTime(it.tz, e.start)} in ${cityOf(it.ap)}` })) } : it;
    const today = dayKey(dv.tz, now) === dayKey(dv.tz, dv.t);
    // After a landing, say what the time before the first step is, instead of leaving a hole.
    const landed = gapAfterLanding(shown[i - 1], it);
    const gapRow = landed ? html`<li className="ev awake"><span className="etime">${fmtTime(dv.tz, landed.end)}<span className="eto">to ${dayKey(dv.tz, it.t) !== dayKey(dv.tz, landed.end) ? fmtDay(dv.tz, it.t).split(',')[0] + ' ' : ''}${fmtTime(dv.tz, it.t)}</span></span><span className="icon i-awake" aria-hidden="true"><svg viewBox="0 0 24 24"><path d=${ICONS.awake} /></svg></span><span className="ebody"><b>Just landed. Nothing scheduled.</b><span className="ehow block">Stay awake and keep to ${short ? 'home' : cityOf(landed.to.code)} time. Your next step is ${dayKey(dv.tz, it.t) !== dayKey(dv.tz, landed.end) ? fmtDay(dv.tz, it.t).split(',')[0] + ' ' : ''}at ${fmtTime(dv.tz, it.t)}.</span></span></li>` : null;
    return html`<article className=${'daycard' + (today ? ' today' : '')} key=${'d' + it.k}>
      <h4>${fmtDay(dv.tz, dv.t)}${today ? html` <span className="todaytag">Today</span>` : null}</h4>
      <p className="daymeta">${dayLabel(plan, it, cityOf)}. <b>${homeView ? 'Home time' : `${cityOf(it.ap)} time`}.</b>${homeView ? ` In ${cityOf(it.ap)} the clocks say ${hoursText(Math.abs(offsetMs(it.tz, it.t) - offsetMs(plan.homeTz, it.t)))} ${offsetMs(it.tz, it.t) > offsetMs(plan.homeTz, it.t) ? 'more' : 'less'}.` : ''}</p>
      <ul>${gapRow}${dv.rows.map((e) => row(e, fmtTime(e.tz, e.start), (([w, hw]) => [w, e.localNote ? (hw ? `${hw} ` : '') + `(${e.localNote})` : hw])(adjWords(e)), dv.tz, dv))}</ul>
      ${next && next.type === 'flight' && !it.rows.some((e) => e.kind === 'sleep') ? html`<p className="daymeta">Your next sleep is on the flight, below.</p>` : null}
      ${sun ? html`<p className="sun">${sun}</p>` : null}
    </article>`;
  };

  const flying = journeys.find((j) => now >= j.start && now < j.end);
  // in the air the headline comes from the flight timeline, so it always says something definite
  const at = flying && journeyTimeline(plan, flying).find((r) => r.end && now >= r.start && now < r.end);
  const fz = flying && at ? journeyZoneAt(flying, at.start) : null;
  const airHeadline = !at ? null : at.type === 'awake' ? (at.ground ? `Layover in ${cityOf(at.ground.code)}. Stay awake until ${fmtTime(fz.tz, at.end)} ${cityOf(fz.ap)} time.` : `Stay awake until ${fmtTime(fz.tz, at.end)}.`) : `${inJourney(at.event, at.end - at.start)[0].replace(/ \(.*\)$/, '')} until ${fmtTime(fz.tz, at.end)}.`;
  const startsIn = firstStep ? firstStep.t - now : 0;
  const startsText = (() => { const m = startsIn / 3600000; return m < 36 ? `in ${Math.max(1, Math.round(m))} h` : `in ${Math.round(m / 24)} days`; })();
  const adjusted = short ? [] : adjustRanges(planned.plan, journeys);
  // Journeys sitting on the advance/delay line, where both directions are evidence-backed. About one
  // journey in eight. The two are NOT always equal in days -- the break-even identity makes them equal only
  // for the published rates -- so the offer states both counts rather than calling it a coin flip.
  const alts = useMemo(() => (short ? [] : alternativesFor(trip, profile)), [trip, profile, short]);
  const chooseWay = (journey, dir) => {
    const next = { ...(trip.chooseDirection || {}) };
    if (dir == null) delete next[String(journey)]; else next[String(journey)] = dir;
    onChangeTrip({ ...trip, chooseDirection: Object.keys(next).length ? next : undefined, decisions: [], done: [], missed: [] }, true);
  };
  return html`<div className="tripview" ref=${rootRef}>
    <div className="row between"><button className="link" onClick=${onBack}>All trips</button><span className="savestate" aria-live="polite">${saveState === 'saving' ? 'Saving…' : saveState === 'retrying' ? 'Not saved yet. Retrying…' : saveState === 'failed' ? 'Not saved. Try again.' : ''}</span></div>
    <h2>${trip.name}</h2>
    <p className="route">${trip.legs.map((l) => l.from).concat(trip.legs.at(-1).to).join(' → ')}</p>
    <ul className="summary">
      ${journeys.map((j) => html`<li key=${'m' + j.start}>${short || j.from.tz === j.zone ? html`Leave <b>${stampOf(j.from.tz, j.start)}</b> (${cityOf(j.from.code)}), land <b>${stampOf(j.to.tz, j.end)}</b> (${cityOf(j.to.code)}).` : html`Leave <b>${stampOf(j.from.tz, j.start)}</b> (${cityOf(j.from.code)}). Land <b>${stampOf(j.to.tz, j.end)}</b> (${cityOf(j.to.code)}). Your watch follows the local time of the last place you landed.`}</li>`)}
      ${firstStep ? html`<li>Your plan starts <b>${fmtDay(firstStep.tz, firstStep.t)}</b>.</li>` : null}
      ${short ? html`<li>${planned.plan.shortReason === 'auto' ? 'This trip is about 2 days or less away, so you' : 'Short trip: you'} stay on <b>home time</b>. Expect some disruption anyway, especially going east.</li>` : null}
      ${adjusted.map((a) => { const where = a.journey.to.tz === plan.homeTz ? 'home' : cityOf(a.journey.to.code); const note = longHaulNote(a);
    if (a.noShift) return html`<li key=${a.journey.start}>${where} is about <b>${Math.round(a.zones)} hours</b> from your body clock, but your stay is short enough that your least-alert hours still fall inside your sleep. <b>The plan does not try to move your body clock on this trip</b>, so there are no light or melatonin steps — keep your home-time habits and use the sleep, caffeine and nap steps.</li>`;
    return html`<li key=${a.journey.start}>${a.minimal ? html`${where} is only about <b>${Math.round(a.zones)} hours</b> from your body clock, so the plan gives light advice only.` : html`To match ${where} time, your body clock moves about <b>${Math.round(a.hours * 10) / 10} hours ${a.later ? 'later' : 'earlier'}</b>${note ? ` (${note})` : ''}. The plan moves it about <b>${a.rate} h a day</b>. ${a.later ? `Travellers usually manage ${a.slow} to ${a.fast} h a day later, the faster end only with well-timed bright light.` : `Travellers usually manage about ${a.slow} h a day earlier, and researchers advise no more than 1.`} People vary a lot.${a.shortfall != null ? html` Your stay is too short for all of that: at this rate it covers about <b>${a.shortfall} hours</b>, so expect to be part of the way there, not fully adjusted.` : ''}`}</li>`; })}
      ${adjusted.map((a) => {
        if (!a.marginal) return null;
        const alt = alts.find((x) => x.journey === a.journeyIdx);
        const where = a.journey.to.tz === plan.homeTz ? 'home' : cityOf(a.journey.to.code);
        const nowLater = a.later;
        if (a.chosen) {
          return html`<li key=${'ch' + a.journey.start} className="choice"><b>You chose the ${nowLater ? 'later' : 'earlier'} way round</b> for ${where}. The plan follows it.${' '}
            <button type="button" className="link" onClick=${() => chooseWay(a.journeyIdx, null)}>Go back to the recommended way</button></li>`;
        }
        if (!alt) return null;
        return html`<li key=${'alt' + a.journey.start} className="choice">
          This trip sits <b>on the line</b> between shifting earlier and later, so both are supported by the research and the plan has picked ${nowLater ? 'later' : 'earlier'}.
          Going ${nowLater ? 'earlier' : 'later'} instead would move your clock <b>${Math.round(alt.hours * 10) / 10} hours ${alt.dir === 'delay' ? 'later' : 'earlier'}</b>${alt.days != null && alt.baseDays != null ? html` and take about <b>${alt.days} days</b> against <b>${alt.baseDays}</b> this way` : ''}.
          The difference you will feel is the shape of the week: going earlier walks your bedtime back day by day, going later walks it forward. Pick whichever your work, family and ability to sleep in can take.
          ${alt.critical ? html` <b>Either way, a move this size is one where the body clock sometimes re-adjusts the long way round</b>, so starting 2 to 4 days before you fly helps most here.` : ''}
          ${' '}<button type="button" className="link" onClick=${() => chooseWay(a.journeyIdx, alt.dir)}>Plan it the ${alt.dir === 'delay' ? 'later' : 'earlier'} way instead</button>
        </li>`;
      })}
    </ul>
    ${(() => { const n = plan.events.filter((e) => e.workClash === 'wake' && e.start >= now - 12 * HOUR).length; return n ? html`<p className="note">On ${n} upcoming day${n === 1 ? '' : 's'} the plan has you waking after your work start (marked "After your work start" below). A smaller shift would fix that, but takes longer to adjust.</p>` : null; })()}
    <p className="hint">This is a schedule built from published travel guidance, not a prediction. The body-clock minimum it works from is an estimate that can be off by hours, and people differ. Light windows are placed with a margin that absorbs that error. You do not have to fill one — ${R.SEEK_EFFECTIVE_MIN} minutes of bright light helps, and light broken into chunks still works. A window cut short by sleep, a flight or work is marked shortened.</p>
    <section className="card now" aria-labelledby="now-h">
      <h3 id="now-h">What to do now</h3>
      ${now < plan.start || !firstStep ? html`<p className="headline">${firstStep ? `Your plan starts ${fmtDay(firstStep.tz, firstStep.t)}, ${fmtTime(firstStep.tz, firstStep.t)} ${cityOf(firstStep.ap)} time (${startsText}).` : 'Nothing yet.'}</p>` : html`<p className="headline">${airHeadline || card.headline}</p>${!airHeadline && card.next ? html`<p className="nextstep"><span className="nextlabel">Next</span><span className="nexttitle">${card.next.title}</span><span className="nextwhen">${card.next.at} · ${card.next.in}</span></p>` : null}<p className="clocknote">${card.clockNote}</p>`}
      ${flying ? html`<p className="hint">${at && at.ground ? `You are in ${cityOf(at.ground.code)} on a layover.${short ? ` The clocks there say ${fmtTime(at.ground.tz, now)}.` : ''}` : 'You are in the air.'} Keep your watch on ${cityOf(journeyZoneAt(flying, now).ap)} time until you land.</p>` : html`<p className="hint">Times here are ${cityOf((card.ap || homeAp))} time.</p>`}
    </section>
    ${plan.warnings.map((w) => html`<p className="note" key=${w}>${w}</p>`)}
    <div className="cardhead plan-head"><h3>Day by day</h3><button type="button" className="link" onClick=${ics}>Add to calendar</button></div>
    ${old.length && !earlier ? html`<button type="button" className="link" onClick=${() => setEarlier(true)}>Show earlier days</button>` : null}
    ${shown.map(dayCard)}
    <div className="row wrap">
      <button className="ghost" onClick=${replan}>Re-plan from now</button><button className="ghost" onClick=${onEdit}>Edit flights</button>
      <button className="ghost danger" onClick=${() => setAsked(true)}>Delete trip</button>
    </div>
    ${missed.size ? html`<p className="hint">You marked ${missed.size} step${missed.size === 1 ? '' : 's'} as missed. The plan above already accounts for them.</p>` : null}
    ${err ? html`<p className="err" role="alert">${err}</p>` : null}
    ${asked ? html`<div className="confirm" role="alertdialog" aria-label="Delete trip"><p>Delete this trip and its plan? This cannot be undone.</p><div className="row"><button className="ghost" onClick=${() => setAsked(false)}>Keep it</button><button className="primary danger" onClick=${onDelete}>Delete trip</button></div></div>` : null}
    <details className="card more"><summary>Body clock graph</summary><${ClockChart} plan=${plan} now=${now} tz=${plan.homeTz} /></details>
    <${Disclaimer} />
  </div>`;
}

// ---------- lists ----------
export function TripList({ trips, onOpen, onNew, loading, loadError, onRetry }) {
  const now = Date.now();
  if (loadError) return html`<div className="empty"><p className="err" role="alert">${loadError}</p><button className="primary" onClick=${onRetry}>Try again</button></div>`;
  if (loading) return html`<p className="hint">Loading your trips…</p>`;
  const sorted = [...trips].sort((a, b) => a.startUtc - b.startUtc);
  const upcoming = sorted.filter((t) => t.endUtc >= now - 14 * 864e5), past = sorted.filter((t) => t.endUtc < now - 14 * 864e5).reverse();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const status = (t) => (t.endUtc < now ? 'Finished' : t.startUtc <= now ? 'Under way' : t.startUtc - now < 36 * HOUR ? `Leaves in ${Math.max(1, Math.round((t.startUtc - now) / HOUR))} h` : `Leaves in ${Math.round((t.startUtc - now) / 864e5)} days`);
  const card = (t) => html`<li key=${t.id}><button className="tripcard" onClick=${() => onOpen(t.id)}><b>${t.name}</b><span>${fmtDay(zone, t.startUtc)} to ${fmtDay(zone, t.endUtc)}</span><span className=${'chip' + (t.startUtc <= now && t.endUtc >= now ? ' on' : '')}>${status(t)}</span></button></li>`;
  return html`<div>
    <div className="row between"><h2>Trips</h2><button className="primary" onClick=${onNew}>New trip</button></div>
    ${!trips.length ? html`<div className="empty"><p><b>No trips yet.</b></p><p className="hint">Add your flights and LandFresh will plan your sleep, light and caffeine around them.</p></div>` : null}
    ${upcoming.length ? html`<ul className="tripcards">${upcoming.map(card)}</ul>` : null}
    ${past.length ? html`<h3>Past trips</h3><ul className="tripcards">${past.map(card)}</ul>` : null}
    <${Disclaimer} />
  </div>`;
}

// ---------- profile ----------
export function ProfileForm({ profile, isNew, onSave, saveState, error }) {
  const [p, setP] = useState(profile); const set = (k, v) => setP((s) => ({ ...s, [k]: v }));
  useEffect(() => setP(profile), [profile]);
  const bad = {};
  if (!/^\d\d:\d\d$/.test(p.bed)) bad.bed = 'Enter a time.'; if (!/^\d\d:\d\d$/.test(p.wake)) bad.wake = 'Enter a time.';
  if (p.homeAirport && !AIRPORTS.has(p.homeAirport)) bad.home = 'Choose an airport.';
  if (!bad.bed && !bad.wake) { const mins = (s) => +s.slice(0, 2) * 60 + +s.slice(3); let len = (mins(p.wake) - mins(p.bed) + 1440) % 1440; if (len < 240 || len > 720) bad.wake = 'Sleep must be between 4 and 12 hours.'; }
  if ((p.workStart && !p.workEnd) || (!p.workStart && p.workEnd)) bad.work = 'Enter both times, or clear both.';
  const ok = !Object.keys(bad).length;
  return html`<form className="sheet" onSubmit=${(e) => { e.preventDefault(); if (ok) onSave(p); }} noValidate>
    <h2>${isNew ? 'Set up your profile' : 'Your profile'}</h2>
    ${isNew ? html`<p className="note">Tell LandFresh how you normally live. Plans are built around these answers.</p>` : null}
    <div className="two"><${Field} id="bed" label="Usual bedtime" error=${bad.bed}><input id="bed" type="time" value=${p.bed} onChange=${(e) => set('bed', e.target.value)} /><//>
    <${Field} id="wake" label="Usual wake time" error=${bad.wake}><input id="wake" type="time" value=${p.wake} onChange=${(e) => set('wake', e.target.value)} /><//></div>
    <label className="check"><input type="checkbox" checked=${p.chronotype === 'evening'} onChange=${(e) => set('chronotype', e.target.checked ? 'evening' : 'neutral')} /><span><b>I am a night person</b><br /><span className="hint">Night people move their body clock earlier more slowly, half an hour a day rather than an hour, and on a trip east of up to ${R.EVENING_DELAY_FROM_ZONES} time zones the plan moves the clock later instead of earlier. Leave this off if you are a morning person or neither.</span></span></label>
    <${Field} id="light" label="Light in a normal day" hint="Mostly indoors, mixed, or lots of time outside. It sets the background light level used when the finished plan is checked afterwards. It does not move any step."><${Segmented} name="Daily light" value=${p.light} options=${[['low', 'Indoors'], ['medium', 'Mixed'], ['high', 'Outdoors']]} onChange=${(v) => set('light', v)} /><//>
    <${Field} id="caf" label="Do you drink caffeine?" hint="If you have any, the plan shows a last-caffeine time 6 hours before bed. Earlier is better, especially after a large amount."><${Segmented} name="Caffeine" value=${p.caffeine === 'none' ? 'none' : 'light'} options=${[['none', 'No'], ['light', 'Yes']]} onChange=${(v) => set('caffeine', v)} /><//>
    <h3>Your routine</h3>
    <div className="two"><${Field} id="alarm" label="Earliest alarm" hint="No alarms before this."><input id="alarm" type="time" value=${p.earliestAlarm} onChange=${(e) => set('earliestAlarm', e.target.value)} /><//>
    <${Field} id="late" label="Latest bedtime" hint="No bedtime after this."><input id="late" type="time" value=${p.latestBed} onChange=${(e) => set('latestBed', e.target.value)} /><//></div>
    <div className="two"><${Field} id="ws" label="Work starts (optional)" error=${bad.work}><input id="ws" type="time" value=${p.workStart} onChange=${(e) => set('workStart', e.target.value)} /><//>
    <${Field} id="we" label="Work ends (optional)"><input id="we" type="time" value=${p.workEnd} onChange=${(e) => set('workEnd', e.target.value)} /><//></div>
    <p className="hint workhelp">The plan tries to wake you before work starts, and keeps bright-light, avoid-light and nap steps out of work hours. When it can't, that step is marked. Work hours don't count while you are on a plane.</p>
    <label className="check"><input type="checkbox" checked=${p.workWeekdays !== false} onChange=${(e) => set('workWeekdays', e.target.checked)} /><span><b>Only count work hours Monday to Friday</b><br /><span className="hint">Turn off if you also work weekends. Uses the day of the week where you are.</span></span></label>
    <${Field} id="adv" label="Most you will go to bed earlier in a day" hint="Used when the plan moves your body clock earlier. Researchers advise at most 1 hour a day (half an hour for night people). More is too fast."><${Segmented} name="Earlier per day" value=${p.maxAdvance} options=${[[0.5, '0.5 h'], [1, '1 h']]} onChange=${(v) => set('maxAdvance', v)} /><//>
    <${Field} id="del" label="Most you will go to bed later in a day" hint="Used when the plan moves your body clock later. Auto uses 2 hours a day on trips of 8 or more time zones east, where the plan moves the clock later by rule, and 1.5 hours a day otherwise. 1.5 to 2 hours a day is the usual planning range."><${Segmented} name="Later per day" value=${p.maxDelay ?? null} options=${[[null, 'Auto'], [1, '1 h'], [1.5, '1.5 h'], [2, '2 h']]} onChange=${(v) => set('maxDelay', v)} /><//>
    <${Field} id="home" label="Home airport (optional)" hint="Used to find your home time zone." error=${bad.home}><${AirportInput} id="home" value=${p.homeAirport} onChange=${(c) => set('homeAirport', c)} /><//>
    <label className="check"><input type="checkbox" checked=${p.melatonin} onChange=${(e) => set('melatonin', e.target.checked)} /><span><b>Show melatonin timing</b><br /><span className="hint">Real flight tests: suggests melatonin at your bedtime where you are, for the first few nights after a trip across ${R.MELATONIN_MIN_ZONES} or more time zones. Melatonin is prescription-only in Australia, so ask a doctor or pharmacist whether it suits you and how much to take.</span></span></label>
    ${p.melatonin ? html`<label className="check"><input type="checkbox" checked=${p.melatoninTiming === 'lab'} onChange=${(e) => set('melatoninTiming', e.target.checked ? 'lab' : 'destination')} /><span><b>Advanced: earlier, lab-based timing</b><br /><span className="hint">Lab-based tests: suggests melatonin about ${Math.round(R.MELATONIN_LAB_BEFORE_MIDSLEEP_H)} hours before the midpoint of your sleep, moving earlier each day as your clock shifts. Melatonin is prescription-only in Australia, so ask a doctor or pharmacist whether it suits you and how much to take.</span></span></label>` : null}
    ${error ? html`<p className="err" role="alert">${error}</p>` : null}
    <div className="row end"><span className="savestate" aria-live="polite">${saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : ''}</span><button type="submit" className="primary" disabled=${!ok || saveState === 'saving'}>Save profile</button></div>
  </form>`;
}

export function AccountPanel({ onExport, onDelete, onSignOut, busy, error }) {
  const [phrase, setPhrase] = useState(''); const [open, setOpen] = useState(false);
  const can = phrase === 'DELETE ACCOUNT' && !busy;
  return html`<section className="card danger-zone" aria-labelledby="acct-h">
    <h3 id="acct-h">Your data</h3>
    <div className="row wrap"><button className="ghost" onClick=${onExport}>Download my data</button><button className="ghost" onClick=${onSignOut}>Sign out</button><button className="ghost danger" onClick=${() => setOpen(!open)}>Delete my data</button></div>
    ${open ? html`<div className="confirm"><p>This deletes your profile, trips and sign-in from LandFresh. It cannot be undone, and you would need a new invitation to come back. Type <b>DELETE ACCOUNT</b> to confirm.</p>
      <input type="text" aria-label="Type DELETE ACCOUNT to confirm" autoComplete="off" autoCapitalize="characters" value=${phrase} onChange=${(e) => setPhrase(e.target.value)} />
      ${phrase && phrase !== 'DELETE ACCOUNT' ? html`<p className="hint">Not a match yet. Type DELETE ACCOUNT in capital letters, exactly.</p>` : null}
      <button type="button" className="primary danger" disabled=${!can} onClick=${() => { if (can) onDelete(); }}>${busy ? 'Deleting…' : 'Delete everything'}</button>
      ${error ? html`<p className="err" role="alert">${error}</p>` : null}</div>` : null}
  </section>`;
}

// ---------------------------------------------------------------------------
// How it works. Every number on this page is read from the engine's own
// constants, so the page cannot drift away from what the planner actually does.
// ---------------------------------------------------------------------------
const GRADE_NOTE = {
  A: 'Good evidence it works, from trials in real travellers.',
  B: 'Reasonable evidence, but from lab or general sleep research rather than jet lag trials.',
  C: 'Based on established physiology, not on a trial of this advice.',
};
const KIND_NAME = {
  melatonin: 'Melatonin', melatonin_west_short: 'Melatonin going west, 5 to 11 zones',
  light_seek: 'Get bright light', light_avoid: 'Avoid bright light', nap_long_day: 'Nap after a long day',
  sleep: 'Sleep and wake times', caffeine_cutoff: 'Last caffeine', nap: 'Nap',
  fatigue: 'Travel fatigue', flight: 'Your flights', wake: 'Wake time',
};

function Hw({ title, children }) {
  return html`<section className="card"><div className="cardhead"><b>${title}</b></div>${children}</section>`;
}

export function HowItWorks() {
  const graded = Object.entries(R.EVIDENCE).filter(([, v]) => v && v.grade);
  return html`<div>
    <h2>How LandFresh works</h2>
    <p className="note">Your body clock does not move the moment you land. It shifts about an hour a day,
      and only if the light, dark and sleep around you push it the right way. LandFresh works out where
      your clock is, then places each step so it pushes rather than fights.</p>

    <${Hw} title="The three parts">
      <p><b>1. It tracks one number.</b> Your <b>body-clock low</b>: the few hours when your temperature
        bottoms out and you are least able to be awake. The plan puts it ${R.CBT_DEFAULT_BEFORE_WAKE} hours
        before your usual wake time and moves it by the daily rate below — plain arithmetic, not a
        simulation. A published circadian model (St Hilaire 2007, on Forger 1999) is used, but only in
        step 3: it checks the finished plan rather than building it.</p>
      <p><b>2. Published rules place the advice.</b> The low point is the landmark. Light before it pushes
        your clock later; light after it pulls it earlier. Each step is placed against that landmark at a
        rate the research supports, never faster.</p>
      <p><b>3. The model then checks its own plan.</b> It re-runs the finished plan and compares where your
        clock ends up against where it started. If the plan would move your clock the wrong way, the plan
        carries a warning saying so and what to change. Nothing is silently rebuilt behind you.</p>
      <p className="note">Direction — whether to go earlier or later — is decided by the rules, not the
        model. Tested against three sources, this family of models shifts too readily in one direction,
        so it is trusted to track your clock, not to choose the strategy.</p>
    <//>

    <${Hw} title="How each day's bedtime is chosen, and the one number nobody has published">
      <p>Everything above — direction, speed, how far, where light sits around your low point — is fixed by
        published rules. What is left is <i>which bedtime</i> on each particular day best fits those rules
        against your own life. For that the plan tries a range of bedtimes (half-hour steps either side of
        your usual, and a much wider range on a flight day), scores each one, and takes the best, looking two
        days ahead so it does not walk into a corner.</p>
      <p><b>This is the part with numbers no study sets.</b> The score adds up:</p>
      <ul className="steps">
        <li>how far the bedtime sits from where your clock should be that day, counted in hours;</li>
        <li>lost sleep, at 0.8 points an hour;</li>
        <li>breaking your own alarm or bedtime limits;</li>
        <li>being awake more than 18 hours (0.8 of a point an hour), more than 20 (2), more than 22 (6);</li>
        <li>going to bed less than 10 hours after waking, on the ground (3 an hour);</li>
        <li>skipping a night's sleep on the ground.</li>
      </ul>
      <p className="note">The <i>direction</i> of those costs is published: alertness falls away past about
        16 hours awake. <b>The exchange rate is not.</b> Nothing in this literature says what an hour of
        body-clock offset is worth against an hour of lost sleep, so somebody has to choose, and here it was
        chosen by the person who built this.
        These weights were also tested against the shape the research suggests, a straight line from 16 hours;
        that version produced <i>more</i> very long days, so these stayed.</p>
    <//>

    <${Hw} title="What your profile answers change">
      <p><b>Night person.</b> Night people move their clock earlier more slowly — half an hour a day rather
        than an hour (Eastman and Burgess 2009) — and on a trip east of up to${' '}${R.EVENING_DELAY_FROM_ZONES} zones the plan moves their clock later instead of earlier. Leaving the
        box off covers morning people and people who are neither, because <b>the plan treats those two the
        same</b>. The research says larks shift earlier more easily, but no figure in it was firm enough to
        act on, so none was invented rather than dressing a guess up as a setting. It is a rough guide
        either way.</p>
      <p><b>Light in a normal day.</b> This one does not touch your steps at all. It sets the background
        light level the circadian model assumes when it checks the finished plan in step 3 — roughly
        indoor, mixed or outdoor daylight. Where your bright-light and avoid-light windows sit is fixed by
        the rules and your body-clock low, not by this answer.</p>
      <p><b>Work hours.</b> A convenience, not science. The plan tries to wake you before work starts and
        keeps bright-light, avoid-light and nap steps out of work hours; when it cannot, the step is marked
        "After your work start" or "Overlaps your work hours" rather than moved. Work hours never move your
        flights, they do not count while you are on a plane, and on a trip you mark as a holiday they are
        ignored for the whole time you are away. Leave both times blank to ignore work entirely.</p>
      <p className="note">Your alarm and bedtime limits are the most expensive thing to break: crossing one
        costs the day score more than anything else it weighs, so the plan avoids it unless every alternative is
        worse. They are not hard walls, and on a flight day they are set aside entirely, because a plane leaves
        when it leaves.</p>
    <//>

    <${Hw} title="How certain each step is">
      <p>Every step in your plan carries a grade. The grades are not printed on the steps themselves —
        a bare letter beside an instruction said nothing useful — so the whole scale lives here.</p>
      <div className="tablewrap full"><table>
        <thead><tr><th>Step</th><th>Grade</th><th>What that means</th></tr></thead>
        <tbody>${graded.map(([k, v]) => html`<tr key=${k}>
          <td>${KIND_NAME[k] || k}</td>
          <td><span className="tag">${v.grade}</span>${v.aasm ? html` <span className="tag">AASM</span>` : null}</td>
          <td>${GRADE_NOTE[v.grade]}</td></tr>`)}</tbody>
      </table></div>
      <p className="note">Melatonin is the only treatment for jet lag the American Academy of Sleep Medicine
        grades as <b>Standard</b> — its strongest rating short of a guideline. Timed light is graded${' '}<b>Option</b>: sound in principle, thinner in trials. That is why melatonin is on by default, and
        why it is a checkbox rather than an instruction: in Australia it is prescription-only, so whether you
        take it is between you and a pharmacist or doctor.</p>
    <//>

    <${Hw} title="What the app does not know">
      <p>Your body-clock low is an <b>estimate, not a measurement</b>. Measuring it properly needs saliva
        or temperature sampling in a lab. Across the published studies the low sits roughly${' '}${R.CBT_BEFORE_WAKE[0]} to ${R.CBT_BEFORE_WAKE[1]} hours before habitual wake, and individual people
        scatter further still. LandFresh uses ${R.CBT_DEFAULT_BEFORE_WAKE} hours before your wake time and
        carries <b>±${R.CBT_UNCERTAINTY_H} hours of uncertainty</b> alongside it.</p>
      <p className="note">In practice: if a step is an hour off, that is inside the error bar. Treat the
        timings as a sensible window, not a stopwatch.</p>
    <//>

    <${Hw} title="Limits it holds itself to">
      <ul className="steps">
        <li><b>Sleep is never traded for speed.</b> A light window is pulled back if it comes within${' '}${R.SEEK_BEFORE_BED_H} hours of your bedtime, and dropped entirely if that leaves it shorter than${' '}${R.SEEK_EFFECTIVE_MIN} minutes — less than one useful dose.</li>
        <li><b>Under ${R.MIN_ZONES} time zones</b> you get light guidance only. There is not enough shift
          to justify a schedule.</li>
        <li><b>Stays of ${R.SHORT_STAY_H} hours or less</b> keep you on home time deliberately. Adapting and
          then un-adapting costs more than it returns.</li>
        <li><b>Stays up to ${R.MID_STAY_H} hours</b> get a partial shift — enough to put your worst hours
          outside your waking day, not a full realignment.</li>
        <li><b>Melatonin</b> is only offered across ${R.MELATONIN_MIN_ZONES}+ zones, because that is the
          flight distance the trials actually covered.</li>
        <li><b>Last caffeine</b> is set ${R.CAFFEINE_H} hours before bed.</li>
        <li><b>Naps</b> are kept short — ${R.NAP_MIN} to 20 minutes — so they relieve sleepiness without
          taking pressure off the night.</li>
      </ul>
    <//>

    <${Hw} title="Travel fatigue is a separate problem">
      <p>Feeling wrecked after a long flight is not all jet lag. Dehydration, cabin pressure, sitting still
        and a short night cause their own fatigue — and they happen on a long flight that crosses${' '}
        <i>no</i> time zones at all. The plan does not try to fix it: no amount of light timing
        will, and treating it as jet lag would send you chasing the wrong thing. Expect it on any flight over
        six hours, and expect it to ease within a day or two of landing whatever your body clock is doing.</p>
    <//>

    <${Hw} title="Where each rule comes from">
      <p>Every number this app uses, what it rests on, and whether it was read off a study or chosen by the
        person who built this. "Chosen" does not mean invented from nothing — it means the studies set the
        direction and somebody had to pick the figure.</p>
      <div className="tablewrap full"><table>
        <thead><tr><th>Rule</th><th>Number</th><th>Where it comes from</th><th>Status</th></tr></thead>
        <tbody>${[
          ['Go earlier or later', `under ${R.ADVANCE_UP_TO_ZONES + 1} h east, else later (${R.EVENING_DELAY_FROM_ZONES} h for night people)`, 'Eastman and Burgess 2009; Gundel and Wegmann 1989', 'Sourced'],
          ['Earlier, per day', `${R.ADVANCE_MAX} h (${R.ADVANCE_EVENING} h for night people)`, 'Eastman 2005: 2 h a day was too fast', 'Sourced'],
          ['Later, per day', `${R.RATES.delay.slow} to ${R.RATES.delay.fast} h`, 'Eastman and Burgess 2009. Real travellers managed about 92 min a day', 'Sourced'],
          ['Body-clock low', `${R.CBT_DEFAULT_BEFORE_WAKE} h before wake, give or take ${R.CBT_UNCERTAINTY_H}`, 'Eastman and Burgess figures; spread from Duffy 1998 and Carrier 1999', 'Position sourced, single value chosen'],
          ['Bright light, going earlier', `${R.ADV_SEEK_H} h, starting ${R.ADV_SEEK_AFTER_H} h after the low`, 'Measured off Eastman and Burgess Figures 5 and 6', 'Sourced, read to about half an hour'],
          ['Bright light, going later', `${R.SEEK_H} h, ending ${R.DEL_GAP_H} h before the low`, '2021 consensus for the 3 hours; the margin copies the earlier-shift figures', 'Part sourced, margin chosen'],
          ['How dark is dark', `under ${R.DARK_MAX_LUX} lux`, 'Zeitzer 2000: about half the full shift near 100 lux', 'Sourced, stretched from evening to other times of day'],
          ['Shortest useful light', `${R.SEEK_EFFECTIVE_MIN} min`, 'Chang 2012, Burgess 2003, St Hilaire 2012 dose curves', 'Chosen from those curves'],
          ['Light must end before bed', `${R.SEEK_BEFORE_BED_H} h`, 'No study sets a gap', 'Chosen'],
          ['Melatonin distance and nights', `${R.MELATONIN_MIN_ZONES}+ zones, first ${R.MELATONIN_NIGHTS} nights`, 'Cochrane review; Eastman and Burgess Figure 5', 'Sourced'],
          ['Melatonin, lab timing', `${R.MELATONIN_LAB_BEFORE_MIDSLEEP_H} h before mid-sleep`, 'Burgess 2010', 'Sourced, never tested on a flight'],
          ['Melatonin going west, 5 to 11 zones', '—', 'The westward trials were all 12 zones or more', 'Stretched beyond the trials, so graded B not A'],
          ['Last caffeine', `${R.CAFFEINE_H} h before bed`, 'Drake 2013', 'Sourced'],
          ['Nap length', `${R.NAP_MIN} min`, 'Brooks and Lack 2006, on short sleep rather than jet lag', 'Sourced'],
          ['When a long day earns a nap', `over ${R.NAP_FROM_AWAKE_H} h, or 2 h past your own usual day`, 'CASA fatigue guidance for the 16 hours', 'Threshold sourced, the 2 hours chosen'],
          ['Long-day warning', 'over 24 h awake', 'Williamson and Feyer 2000 for the 0.05 comparison', 'Comparison sourced, the 24 hours chosen'],
          ['Short trip stays on home time', `${R.SHORT_STAY_H} h`, 'CDC Yellow Book; sleep-medicine guideline', 'Sourced'],
          ['Part-shift on a 2 to 5 day stay', `up to ${R.MID_STAY_H} h`, 'Arendt 2009: aim to keep the low inside your sleep', 'Sourced, the safety margin chosen'],
          ['Travel fatigue', '6 h flights and longer', 'Bin 2019; Waterhouse 2007', 'Direction sourced, the 6 hours chosen'],
          ['Day-by-day bedtime score', 'see the section above', 'Nothing sets an exchange rate', 'Chosen outright'],
        ].map((r) => html`<tr key=${r[0]}><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td>${r[3]}</td></tr>`)}</tbody>
      </table></div>
    <//>

    <${Hw} title="What nobody can tell you">
      <p>No jet-lag app on the market — this one included — has published a trial showing its plans beat
        doing nothing. The <i>ingredients</i> are well studied. The <i>packaging of them into an app</i>${' '}
        is not. LandFresh therefore makes no claim about how you will feel, and never puts a number on
        days saved.</p>
      <p className="note">If a step conflicts with your real life — a meeting, a child, a flight that moved —
        ignore it and re-plan. The schedule is advice, not a prescription.</p>
    <//>

    <${Disclaimer} full=${true} />
  </div>`;
}
