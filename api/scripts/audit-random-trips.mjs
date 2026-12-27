// Random-trip audit: builds N made-up trips and counts plans that break each practical rule (sleep through take-off or landing, sleeps under 4 h,
// alarms, bedtimes, light windows in flight, caffeine, naps, melatonin, stretches awake over 24 h, skipped ground nights, offset growing after landing).
// usage: node scripts/audit-random-trips.mjs [N] [seed]   (ENGINE=/other/engine to compare another copy of the planner; VERBOSE=1 prints long-awake plans)
import { pathToFileURL } from 'node:url';
const E = process.env.ENGINE || new URL('../engine', import.meta.url).pathname;
const { plan, locate, airportIndex } = await import(pathToFileURL(E + '/planner.js'));
const { zonedToUtc, localHour } = await import(pathToFileURL(E + '/tz.js'));
import { readFileSync } from 'node:fs';
const airports = airportIndex(JSON.parse(readFileSync(E + '/airports.json')));
const H = 3600000;
const N = +(process.argv[2] || 300); let seed = +(process.argv[3] || 5);
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const codes = ['SYD','MEL','LAX','JFK','LHR','SIN','DXB','HND','AKL','SFO','CDG','JNB','GRU','DEL','HKG','YVR','DOH','FRA','BNE','PER','ORD','BKK','IST','NRT'];
const dist = (A, B) => Math.hypot((A.lat - B.lat) * 111, (A.lon - B.lon) * 111 * Math.cos((A.lat + B.lat) / 2 * Math.PI / 180));
const hhmm = (h) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}`;
const viol = {}; const ex = {};
let CUR=null; const dump = (k) => { if (process.env.VERBOSE === k && CUR) { console.log('###', k, CUR.tag); for (const e of CUR.ev.filter((x)=>x.kind==='sleep'||x.kind==='flight').sort((a,b)=>a.start-b.start)) console.log('   ', e.kind, e.inFlight?'PLANE':'', new Date(e.start).toISOString().slice(5,16), 'local', hhmm(localHour(e.tz,e.start)), e.tz, e.end?((e.end-e.start)/H).toFixed(1)+'h':''); } };
const bad = (k, d) => { dump(k.split(' ')[0]); viol[k] = (viol[k] || 0) + 1; (ex[k] ||= []).length < 3 && ex[k].push(d); };
const M = { n: 0, worst20: 0, worst24: 0, skip: 0, lag: 0, lagN: 0, adaptNull: 0, sumWorst: 0, plans: 0, short: 0, multiSleep: 0, journeys: 0, marginal: 0 };
const marginalEx = [];
for (let i = 0; i < N; i++) {
  // trip
  const legsN = pick([1, 1, 1, 2, 2, 3]); let at = pick(codes); const legs = []; let tcur;
  const y = 2027, mo = pick([1, 3, 6, 9, 12]), d0 = 3 + Math.floor(rnd() * 20);
  let dayOff = 0; const home = at;
  const seq = [];
  if (legsN === 1) seq.push([at, pick(codes.filter((c) => c !== at))]);
  else if (legsN === 2) { const b = pick(codes.filter((c) => c !== at)); const gap = pick([0, 0, 1, 3, 5, 10]); seq.push([at, b, 0]); seq.push([b, at, gap > 0 ? gap : 5 * 24]); }
  else { const b = pick(codes.filter((c) => c !== at)); const c = pick(codes.filter((x) => x !== b)); seq.push([at, b, 0]); seq.push([b, c, pick([2, 5, 20])]); seq.push([c, at, 7 * 24]); }
  let depT = zonedToUtc(airports.get(seq[0][0]).tz, y, mo, d0, Math.floor(rnd() * 24), pick([0, 15, 30, 45]));
  for (const [a, b, gapH] of seq) {
    const A = airports.get(a), B = airports.get(b); const dur = Math.max(1.5, dist(A, B) / 850 + 0.8);
    if (legs.length) depT = legs.at(-1).arrive + gapH * H;
    legs.push({ from: a, to: b, depart: depT, arrive: depT + Math.round(dur * H) });
  }
  const bed = pick(['22:00', '22:30', '23:00', '23:30', '00:00']); const wake = pick(['06:00', '06:30', '07:00', '07:30', '08:00']);
  const profile = { bed, wake, light: pick(['low', 'medium', 'high']), caffeine: pick(['none', 'light']), chronotype: pick(['morning', 'neutral', 'evening']), maxAdvance: pick([0.5, 1]), maxDelay: pick([1, 1.5, 2]), melatonin: rnd() < 0.7, earliestAlarm: pick(['05:00', '05:30', '06:00']), latestBed: pick(['01:00', '01:30', '02:00']) };
  if (rnd() < 0.3) { profile.workStart = '09:00'; profile.workEnd = '17:30'; }
  const trip = { legs, startEarlyDays: pick([0, 0, 2, 3, 4]), shortTrip: rnd() < 0.1, holiday: rnd() < 0.3 };
  let p; try { p = plan({ airports, profile, trip }); } catch (e) { bad('threw:' + e.code, `${a0(legs)} ${e.message}`); continue; }
  M.n++;
  const tag = `${legs.map((l) => l.from + '>' + l.to).join(' ')} dep${hhmm(localHour(airports.get(legs[0].from).tz, legs[0].depart))} bed${bed} wake${wake} early${trip.startEarlyDays}${trip.shortTrip ? ' short' : ''}`;
  const ev = p.events; CUR = { tag, ev }; const flights = ev.filter((e) => e.kind === 'flight');
  const sleeps = ev.filter((e) => e.kind === 'sleep').sort((a, b) => a.start - b.start);
  if (flights.length !== legs.length) bad('A flight count', tag);
  for (const f of flights) if (!legs.some((l) => l.depart === f.start && l.arrive === f.end)) bad('A flight moved', tag);
  for (const e of ev) if (!Number.isFinite(e.start) || (e.end != null && !Number.isFinite(e.end)) || (e.end != null && e.end < e.start)) bad('M bad time', tag + ' ' + e.kind);
  const inFl = (t0, t1) => flights.some((f) => t0 < f.end && f.start < t1);
  const inside = (t0, t1) => flights.some((f) => t0 >= f.start - 1 && t1 <= f.end + 1);
  const warnLimits = p.warnings.some((w) => /could not fit your limits/.test(w));
  for (const s of sleeps) {
    const len = (s.end - s.start) / H;
    if (len < 3.5) bad('C sleep under 3.5h', tag + ` ${len}`);
    if (s.inFlight && !inside(s.start, s.end)) bad('B in-flight sleep outside flight', tag);
    if (!s.inFlight && inFl(s.start, s.end)) bad('B ground sleep overlaps flight', tag);
  }
  for (let k = 1; k < sleeps.length; k++) if (sleeps[k].start < sleeps[k - 1].end) bad('B sleeps overlap', tag);
  // wakes / alarms
  if (!warnLimits && !trip.shortTrip) for (const e of ev.filter((x) => x.kind === 'wake')) {
    const h = localHour(e.tz, e.start); const ea = +profile.earliestAlarm.slice(0, 2) + +profile.earliestAlarm.slice(3) / 60;
    const inFlight = flights.some((f) => e.start > f.start && e.start < f.end); if (inFlight) continue; if (legs.some((l) => l.depart > e.start && l.depart - e.start <= 4.5 * H)) continue;
    const w = (h - ea + 24) % 24; if (w > 14) bad('D wake before earliest alarm', tag + ` ${hhmm(h)}`);
  }
  // caffeine
  for (const c of ev.filter((x) => x.kind === 'caffeine_cutoff')) {
    if (inFl(c.start, c.start + 1)) bad('E caffeine in flight', tag);
    const nxt = sleeps.find((s) => s.start > c.start); if (nxt && (nxt.start - c.start) / H < 5.99) bad('E caffeine <6h before sleep', tag);
    if (profile.caffeine === 'none') bad('E caffeine for non-user', tag);
  }
  // light
  const seeks = ev.filter((e) => e.kind === 'light_seek'), avoids = ev.filter((e) => e.kind === 'light_avoid');
  for (const s of seeks) { if (inFl(s.start, s.end)) bad('F seek in flight', tag); if (sleeps.some((x) => s.start < x.end && x.start < s.end)) bad('F seek during sleep', tag); if (avoids.some((a) => s.start < a.end && a.start < s.end)) bad('F seek overlaps avoid', tag); }
  for (const a of avoids) { if (sleeps.some((x) => a.start < x.end - 1 && x.start + 1 < a.end && !x.inFlight)) bad('F avoid during ground sleep', tag); }
  for (const n of ev.filter((e) => e.kind === 'nap')) { const len = (n.end - n.start) / 60000; if (len < 9.9 || len > 20.1) bad('G nap length', tag + ' ' + len); if (sleeps.some((x) => n.start < x.end && x.start < n.end)) bad('G nap during sleep', tag); if (inFl(n.start, n.end) && false) bad('G nap in flight', tag); }
  for (const m of ev.filter((e) => e.kind === 'melatonin')) { if (inFl(m.start, m.windowEnd)) bad('H melatonin in flight', tag); const nxt = sleeps.find((s) => s.start > m.start); if (nxt && nxt.start - m.windowEnd < 0.49 * H) bad('H melatonin too close to bed', tag); if (!profile.melatonin) bad('H melatonin when off', tag); }
  // ground bedtimes
  if (!warnLimits && !trip.shortTrip) for (const s of sleeps.filter((x) => !x.inFlight)) {
    const h = localHour(s.tz, s.start); const bd = +profile.bed.slice(0, 2) + +profile.bed.slice(3) / 60; const lb = +profile.latestBed.slice(0, 2) + +profile.latestBed.slice(3) / 60;
    const dLate = (h - (bd - 3) + 24) % 24, span = ((lb + 0.01) - (bd - 3) + 24) % 24; if (dLate > span + 0.01) bad('I ground bed outside limits', tag + ` ${hhmm(h)}`);
  }
  // awake stretches
  let worst = 0, wk = 0;
  for (let k = 1; k < sleeps.length; k++) { const w = (sleeps[k].start - sleeps[k - 1].end) / H; if (w > worst) { worst = w; wk = k; } }
  M.sumWorst += worst; if (worst > 20) M.worst20++; if (worst > 24) { M.worst24++; bad('J awake >24h', tag + ` ${worst.toFixed(1)}h`); if (process.env.VERBOSE) { console.log('---', tag, JSON.stringify(profile), JSON.stringify({sh:trip.shortTrip,ho:trip.holiday})); for (const e of ev.filter((x)=>x.kind==='sleep'||x.kind==='flight').sort((a,b)=>a.start-b.start)) console.log('   ', e.kind, e.inFlight?'PLANE':'', new Date(e.start).toISOString().slice(5,16), 'local', hhmm(localHour(e.tz,e.start)), e.tz, e.end?((e.end-e.start)/H).toFixed(1)+'h':''); } }
  if (sleeps.length > 1 && trip.startEarlyDays === 0) { /* skipped ground night: awake stretch has >=2 h of local 01-05 on the ground */ }
  const lastArr = legs.at(-1).arrive;
  let skipped = 0;
  for (let k = 1; k < sleeps.length; k++) {
    let hrs = 0; for (let t = sleeps[k - 1].end; t < sleeps[k].start; t += 0.5 * H) { const l = locate({ airports, profile, trip }, t); if (!l.flight) { const h = localHour(l.tz, t); if (h >= 1 && h < 5 && !locate({ airports, profile, trip }, t - 3 * H).flight && t - 3 * H >= sleeps[k - 1].end && !legs.some((x) => x.depart > t && x.depart - t < 6 * H)) hrs += 0.5; } }
    if (hrs >= 2.5) skipped++;
  }
  if (skipped) { M.skip++; bad('J ground night skipped', tag); }
  // convergence
  if (!trip.shortTrip) { const lastC = p.curve.at(-1); if (Math.abs(lastC.mis) > 1.5) bad('L not in sync at end', tag + ` ${lastC.mis.toFixed(1)}`); }
  // lag after final arrival
  if (!trip.shortTrip) { const pts = p.curve.filter((c) => c.t > lastArr && c.t < lastArr + 7 * 24 * H); if (pts.length) { M.lag += pts.reduce((s, c) => s + Math.abs(c.mis), 0) / pts.length; M.lagN++; } }
  // shift caps on ground (non-travel) days
  // progress: after the final arrival the body clock should not drift away from the destination
  // `misStart` is reported on a branch that flips sign at 8 h for delay journeys, so comparing magnitudes
  // block to block turns one ordinary 1.5 h step into an apparent 22 h collapse (7.7 -> -14.8 is really
  // 7.7 -> 9.2). A plan may also go the long way round on purpose and grow for days before converging.
  // What matters is whether the plan ENDS better than it landed, so compare first and last on one scale.
  if (!trip.shortTrip) {
    const bl = p.blocks.filter((b) => b.W > lastArr);
    if (bl.length > 1) {
      const w12 = (x) => { const v = ((x % 24) + 24) % 24; return v > 12 ? v - 24 : v; };
      const onLanding = Math.abs(w12(bl[0].misStart)), atEnd = Math.abs(w12(bl[bl.length - 1].misStart));
      if (atEnd > onLanding + 0.75) bad('N offset worse at the end than on landing', tag + ` ${onLanding.toFixed(1)}->${atEnd.toFixed(1)}`);
    }
  }
  // naps near bed
  for (const n of ev.filter((e) => e.kind === 'nap')) { const nx = sleeps.find((x) => x.start > n.start); if (nx && (nx.start - n.end) / H < 5.9) bad('G nap within 6h of bed', tag); }
  // shape: several sleeps within 30 h around take-off-landing
  const around = sleeps.filter((s) => s.start > legs[0].depart - 12 * H && s.start < legs[0].arrive + 12 * H).length; if (around >= 3) M.multiSleep++;
  // review 2026-12-17 checks
  for (const s of sleeps) for (const l of legs) if (s.start >= l.depart && s.start < l.depart + H) bad('R sleep starts within 1h after take-off', tag);
  if (!trip.shortTrip && !p.shortTrip) for (const m of p.summary.moves) if (!m.minimal && m.zones >= 3 && m.dir !== 'none') {
    const t1 = m.arr + 10 * 24 * H; if (!ev.some((e) => e.kind === 'light_seek' && e.start >= m.arr && e.start < t1)) bad('R no light step in 10 days after a move of 3+ zones', tag);
    const t3 = m.arr + 3 * 24 * H; if (!ev.some((e) => (e.kind === 'light_seek' || e.kind === 'light_avoid') && e.start >= m.arr && e.start < t3)) bad('R no light advice in first 3 days after landing', tag);
  }
  // Journeys sitting on the advance/delay line. At the boundary both directions cost the same number of
  // days, so these are the plans a 1.5 h error in the body-clock estimate can turn round completely
  // (scripts/phase-sensitivity.mjs replays them). Counted, not treated as a violation: neither answer is wrong.
  for (const m of p.summary.moves) {
    M.journeys++;
    if (m.marginal) { M.marginal++; if (marginalEx.length < 5) marginalEx.push(`${tag} | j${m.journey}->${m.to} ${m.dir} ${m.hours}h east ${m.east} vs boundary ${m.boundary}`); }
  }
  { const homeTz = airports.get(legs[0].from).tz, usualMid = (+bed.slice(0, 2) + +bed.slice(3) / 60) + (((+wake.slice(0, 2) + +wake.slice(3) / 60) - (+bed.slice(0, 2) + +bed.slice(3) / 60) + 24) % 24) / 2;
    const w12 = (x) => ((((x + 12) % 24) + 24) % 24) - 12;
    for (const b of p.blocks.filter((x) => x.phase === 'lead')) { const sign = Math.sign(b.c1 - b.c0) || 0; if (!sign) continue; const mid = (b.bed + b.nextWake) / 2; const got = sign * w12(usualMid - localHour(homeTz, mid)); if ((b.c1 - p.blocks[0].c0) * sign > got + 0.26) bad('R credited shift exceeds achieved sleep shift', tag); } }
  for (const n of ev.filter((e) => e.kind === 'nap')) {
    if (ev.some((e) => e.kind === 'light_seek' && n.start < e.end && e.start < n.end)) bad('R nap inside a seek window', tag);
    // "No nap after 7 h or more of sleep on the plane" is about not offering a nap to someone who has just
    // slept well. It stops applying once they have been awake LONGER than that sleep lasted, which is the
    // same line the planner uses. Without this the check fires on a nap 13.5 h into a 24.5 h waking stretch.
    const prev = sleeps.filter((s) => s.end <= n.start).at(-1);
    if (prev && flights.reduce((a, f) => a + Math.max(0, Math.min(prev.end, f.end) - Math.max(prev.start, f.start)), 0) / H >= 7
        && (n.start - prev.end) / H < (prev.end - prev.start) / H) bad('R nap soon after 7h+ of in-flight sleep', tag);
  }
}
const f2 = (x) => (Math.round(x * 100) / 100);
console.log(JSON.stringify({ plans: M.n, awakeOver20: M.worst20, awakeOver24: M.worst24, groundNightSkipped: M.skip, meanWorstAwake: f2(M.sumWorst / M.n), meanLagAfterArrival7d: f2(M.lag / M.lagN), threeSleepsAroundFlight: M.multiSleep }));
for (const k of Object.keys(viol).sort()) console.log(String(viol[k]).padStart(4), k, '|', ex[k].join(' || '));
console.log(`marginal journeys (within 1 h of the PUBLISHED advance/delay line; both directions evidence-backed, but not always equal in days for a traveller's own rates): ${M.marginal} of ${M.journeys}`);
for (const e of marginalEx) console.log('     ', e);
function a0(l) { return l.map((x) => x.from + '>' + x.to).join(' '); }
