// Phase-estimate sensitivity check.
//
// The whole plan is positioned off one estimate: the body-clock minimum sits CBT_DEFAULT_BEFORE_WAKE (3 h)
// before habitual wake, and rates.js states CBT_UNCERTAINTY_H = 1.5 h of error on it. The light windows are
// 3 to 3.5 h wide, so the error bar is roughly half a window. This script asks what that uncertainty does to
// the advice: it re-plans the same trips with the minimum placed 1.5 h earlier and 1.5 h later and reports
// what changes.
//
// It changes NO engine code. It copies engine/ into a scratch directory three times and rewrites the single
// constant in each copy, the same way audit-random-trips.mjs already supports ENGINE=/other/engine.
//
// Deliberately NOT a confidence interval. It is the illustrative check Rephase calls a baseline sensitivity
// replay: it says how fragile a plan is to the one input that cannot be measured without a wearable.
//
// usage: node scripts/phase-sensitivity.mjs [N] [seed] [delta]     (default 300 trips, seed 5, delta 1.5)
//        VERBOSE=1 lists every direction flip and every dropped light window.

import { pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync, mkdtempSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const N = +(process.argv[2] || 300);
const SEED0 = +(process.argv[3] || 5);
const DELTA = +(process.argv[4] || 1.5);
const H = 3600000;
const VERBOSE = process.env.VERBOSE === '1';

// ---- build three engine copies, differing only in where the body-clock minimum is assumed to sit ----
const SRC = new URL('../engine', import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), 'phase-sens-'));
const variants = [
  { key: 'early', label: `low ${DELTA} h EARLIER (minimum ${3 + DELTA} h before wake)`, before: 3 + DELTA },
  { key: 'base', label: 'low as built (3 h before wake)', before: 3 },
  { key: 'late', label: `low ${DELTA} h LATER (minimum ${3 - DELTA} h before wake)`, before: 3 - DELTA },
];
const engines = {};
for (const v of variants) {
  const dir = join(root, v.key);
  cpSync(SRC, dir, { recursive: true });
  const f = join(dir, 'rates.js');
  const before = readFileSync(f, 'utf8');
  const needle = /export const CBT_DEFAULT_BEFORE_WAKE = 3;/;
  if (!needle.test(before)) { console.error('could not find CBT_DEFAULT_BEFORE_WAKE = 3 in', f, '- engine changed, update this script'); process.exit(1); }
  writeFileSync(f, before.replace(needle, `export const CBT_DEFAULT_BEFORE_WAKE = ${v.before};`));
  const mod = await import(pathToFileURL(join(dir, 'planner.js')));
  const tz = await import(pathToFileURL(join(dir, 'tz.js')));
  engines[v.key] = { plan: mod.plan, airports: mod.airportIndex(JSON.parse(readFileSync(join(dir, 'airports.json')))), localHour: tz.localHour, zonedToUtc: tz.zonedToUtc };
}
const base = engines.base;

// ---- the same made-up trips audit-random-trips.mjs builds (generator copied so that script is untouched) ----
let seed = SEED0;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const codes = ['SYD','MEL','LAX','JFK','LHR','SIN','DXB','HND','AKL','SFO','CDG','JNB','GRU','DEL','HKG','YVR','DOH','FRA','BNE','PER','ORD','BKK','IST','NRT'];
const dist = (A, B) => Math.hypot((A.lat - B.lat) * 111, (A.lon - B.lon) * 111 * Math.cos((A.lat + B.lat) / 2 * Math.PI / 180));
const hhmm = (h) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}`;

function makeTrip() {
  const ap = base.airports;
  const legsN = pick([1, 1, 1, 2, 2, 3]); let at = pick(codes); const legs = [];
  const y = 2027, mo = pick([1, 3, 6, 9, 12]), d0 = 3 + Math.floor(rnd() * 20);
  const seq = [];
  if (legsN === 1) seq.push([at, pick(codes.filter((c) => c !== at))]);
  else if (legsN === 2) { const b = pick(codes.filter((c) => c !== at)); const gap = pick([0, 0, 1, 3, 5, 10]); seq.push([at, b, 0]); seq.push([b, at, gap > 0 ? gap : 5 * 24]); }
  else { const b = pick(codes.filter((c) => c !== at)); const c = pick(codes.filter((x) => x !== b)); seq.push([at, b, 0]); seq.push([b, c, pick([2, 5, 20])]); seq.push([c, at, 7 * 24]); }
  let depT = base.zonedToUtc(ap.get(seq[0][0]).tz, y, mo, d0, Math.floor(rnd() * 24), pick([0, 15, 30, 45]));
  for (const [a, b, gapH] of seq) {
    const A = ap.get(a), B = ap.get(b); const dur = Math.max(1.5, dist(A, B) / 850 + 0.8);
    if (legs.length) depT = legs.at(-1).arrive + gapH * H;
    legs.push({ from: a, to: b, depart: depT, arrive: depT + Math.round(dur * H) });
  }
  const bed = pick(['22:00', '22:30', '23:00', '23:30', '00:00']); const wake = pick(['06:00', '06:30', '07:00', '07:30', '08:00']);
  const profile = { bed, wake, light: pick(['low', 'medium', 'high']), caffeine: pick(['none', 'light']), chronotype: pick(['morning', 'neutral', 'evening']), maxAdvance: pick([0.5, 1]), maxDelay: pick([1, 1.5, 2]), melatonin: rnd() < 0.7, earliestAlarm: pick(['05:00', '05:30', '06:00']), latestBed: pick(['01:00', '01:30', '02:00']) };
  if (rnd() < 0.3) { profile.workStart = '09:00'; profile.workEnd = '17:30'; }
  const trip = { legs, startEarlyDays: pick([0, 0, 2, 3, 4]), shortTrip: rnd() < 0.1, holiday: rnd() < 0.3 };
  const tag = `${legs.map((l) => l.from + '>' + l.to).join(' ')} dep${hhmm(base.localHour(ap.get(legs[0].from).tz, legs[0].depart))} bed${bed} wake${wake} early${trip.startEarlyDays}${trip.shortTrip ? ' short' : ''}`;
  return { profile, trip, tag };
}

// ---- DIAGNOSTIC, NOT A VERDICT ----
// Read the caveat printed under this measurement before drawing anything from it. The counts come out
// roughly EQUAL at all three offsets, which means whatever they are catching is not caused by the phase
// estimate. Do not quote this as a pass or a failure of the margin without settling the semantics first.
// ---- the guarantee the partial-shift margin is supposed to buy ----
// E1 (26 Dec) holds CBT_UNCERTAINTY_H back as margin so the body-clock low lands inside the sleep period
// "even if the estimate is off". This tests that claim directly on the plan AS BUILT: take each ground
// sleep, and ask whether the low would still be inside it if the true low sat up to DELTA h either side of
// where the plan assumed. Nothing is re-planned -- this is the shipped plan judged against an unknown truth.
// Only the nights the guarantee is ABOUT: a partial-shift journey (48-120 h stay), after landing, once the
// clock has stopped moving -- the settled destination routine the margin is meant to protect. Lead-in and
// travel days are excluded: the low is deliberately outside sleep there while the shift is under way.
function lowInsideSleep(p, delta) {
  const partialJ = new Set(p.summary.moves.filter((m) => m.partial).map((m) => m.journey));
  let inside = 0, outside = 0, nights = 0;
  const per = [{ in: 0, out: 0 }, { in: 0, out: 0 }, { in: 0, out: 0 }];
  for (const b of p.blocks) {
    if (b.cbt == null || b.bed == null || b.nextWake == null) continue;
    if (b.phase !== 'land' || !partialJ.has(b.journey)) continue;
    if (Math.abs(b.c1 - b.c0) > 0.01) continue;                 // still shifting
    nights++;
    for (const [i, d] of [-delta, 0, delta].entries()) {
      const t = b.cbt + d * H;
      if (t >= b.bed && t <= b.nextWake) { inside++; per[i].in++; } else { outside++; per[i].out++; }
    }
  }
  return { inside, outside, nights, per };
}

// ---- helpers ----
const overlap = (a, b) => {           // overlap of two {off,len} windows, as a fraction of the baseline window
  if (!a || !b) return 0;
  const lo = Math.max(a.off, b.off), hi = Math.min(a.off + a.len, b.off + b.len);
  return a.len > 0 ? Math.max(0, hi - lo) / a.len : 0;
};
const q = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const fmt = (x) => (x == null ? '-' : x.toFixed(2));
const firstOf = (p, kind) => p.events.filter((e) => e.kind === kind).sort((a, b) => a.start - b.start)[0] || null;

// ---- run ----
const R = {};
for (const v of variants) if (v.key !== 'base') R[v.key] = {
  reversed: [], reversedN: 0, tone: [], toneN: 0, moveHours: 0, partialChanged: 0,
  seekDropped: 0, seekAdded: 0, avoidDropped: 0, avoidAdded: 0, seekMatched: 0, avoidMatched: 0,
  seekShift: [], avoidShift: [], seekLowOverlap: 0, bedShift: [], melShift: [], vetoChanged: 0, blockMismatch: 0, threw: 0,
};
let compared = 0, baseThrew = 0;
const G = { inside: 0, outside: 0, nights: 0, per: [{ in: 0, out: 0 }, { in: 0, out: 0 }, { in: 0, out: 0 }] };

for (let i = 0; i < N; i++) {
  const { profile, trip, tag: tag0 } = makeTrip();
  const tag = `#${i} ${tag0}`;
  if (process.env.TRIP != null && +process.env.TRIP !== i) continue;
  let p0;
  try { p0 = base.plan({ airports: base.airports, profile, trip }); } catch { baseThrew++; continue; }
  compared++;
  { const g = lowInsideSleep(p0, DELTA); G.inside += g.inside; G.outside += g.outside; G.nights += g.nights; g.per.forEach((x, i) => { G.per[i].in += x.in; G.per[i].out += x.out; }); }
  for (const v of variants) {
    if (v.key === 'base') continue;
    const r = R[v.key];
    let p1;
    try { p1 = engines[v.key].plan({ airports: engines[v.key].airports, profile, trip }); } catch { r.threw++; continue; }

    // direction, per journey
    for (const m0 of p0.summary.moves) {
      const m1 = p1.summary.moves.find((m) => m.journey === m0.journey);
      if (!m1) continue;
      if (m1.dir !== m0.dir) {
        const reversed = m0.dir !== 'none' && m1.dir !== 'none';   // advance <-> delay: the serious case
        const line = `${tag} | journey ${m0.journey} to ${m0.to}: ${m0.dir} ${m0.hours}h -> ${m1.dir} ${m1.hours}h`;
        if (reversed) { r.reversedN++; if (r.reversed.length < 40) r.reversed.push(line); }
        else { r.toneN++; if (r.tone.length < 40) r.tone.push(line); }
      }
      else if (Math.abs(m1.hours - m0.hours) > 0.01) { r.moveHours++; if (!!m1.partial !== !!m0.partial) r.partialChanged++; }
    }

    // light windows and bedtimes, block by block
    if (p0.blocks.length !== p1.blocks.length) { r.blockMismatch++; }
    else for (let k = 0; k < p0.blocks.length; k++) {
      const b0 = p0.blocks[k], b1 = p1.blocks[k];
      if (b0.seek && !b1.seek) r.seekDropped++;
      else if (!b0.seek && b1.seek) r.seekAdded++;
      else if (b0.seek && b1.seek) { r.seekMatched++; r.seekShift.push(Math.abs(b1.seek.off - b0.seek.off)); if (overlap(b0.seek, b1.seek) < 0.5) r.seekLowOverlap++; }
      if (b0.avoid && !b1.avoid) r.avoidDropped++;
      else if (!b0.avoid && b1.avoid) r.avoidAdded++;
      else if (b0.avoid && b1.avoid) { r.avoidMatched++; r.avoidShift.push(Math.abs(b1.avoid.off - b0.avoid.off)); }
      if (b0.bed != null && b1.bed != null) r.bedShift.push(Math.abs(b1.bed - b0.bed) / H);
    }

    // melatonin timing (positioned off the clock, so it should move)
    const m0 = firstOf(p0, 'melatonin'), m1 = firstOf(p1, 'melatonin');
    if (m0 && m1) r.melShift.push(Math.abs(m1.start - m0.start) / H);

    if ((p0.review?.veto?.verdict ?? null) !== (p1.review?.veto?.verdict ?? null)) r.vetoChanged++;
  }
}

// ---- report ----
if (process.env.TRIP != null) {
  const { profile, trip } = (() => { seed = SEED0; let t; for (let i = 0; i <= +process.env.TRIP; i++) t = makeTrip(); return t; })();
  console.log(`\ntrip #${process.env.TRIP}: ${JSON.stringify(trip.legs.map((l) => l.from + '>' + l.to))} stay ${(((trip.legs[1]?.depart ?? 0) - trip.legs[0].arrive) / H).toFixed(1)} h  early${trip.startEarlyDays}${trip.shortTrip ? ' shortTrip' : ''}`);
  console.log(`profile: ${JSON.stringify(profile)}`);
  console.log(`legs: ${JSON.stringify(trip.legs)}`);
  console.log(`startEarlyDays: ${trip.startEarlyDays}  shortTrip: ${!!trip.shortTrip}  holiday: ${!!trip.holiday}`);
  for (const v of variants) {
    const p = engines[v.key].plan({ airports: engines[v.key].airports, profile, trip });
    console.log(`  ${v.before} h before wake: ` + p.summary.moves.map((m) => `j${m.journey}->${m.to} ${m.dir} ${m.hours}h (full ${m.fullHours}, partial ${!!m.partial}, zones ${m.zones}, rule ${m.rule})`).join('  |  '));
  }
  console.log('');
  process.exit(0);
}

console.log(`\nPhase-estimate sensitivity: ${compared} trips compared (N=${N}, seed=${SEED0}, delta=+/-${DELTA} h)`);
console.log(`Baseline: body-clock minimum 3 h before habitual wake. rates.js states CBT_UNCERTAINTY_H = 1.5 h.`);
if (baseThrew) console.log(`baseline threw on ${baseThrew} trips (skipped)`);
const gTot = G.inside + G.outside;
console.log(`\nThe low-inside-sleep guarantee (partial-shift stays only, after the shift is complete):`);
console.log(`  ${G.nights} settled nights across ${compared} trips. With the true low up to ${DELTA} h either side of`);
console.log(`  the estimate, it falls inside the planned sleep in ${G.inside} of ${gTot} night-and-offset`);
console.log(`  combinations (${gTot ? (100 * G.inside / gTot).toFixed(1) : '-'}%), outside in ${G.outside}.`);
[`low ${DELTA} h EARLIER than assumed`, `low exactly where the plan assumed`, `low ${DELTA} h LATER than assumed`]
  .forEach((lbl, i) => console.log(`     ${lbl.padEnd(34)} inside ${String(G.per[i].in).padStart(4)}  outside ${String(G.per[i].out).padStart(4)}`));
console.log(`  CAVEAT: if the three rows are roughly equal, the misses are NOT caused by the phase estimate,`);
console.log(`  and this measurement says nothing about the margin. \`blocks[].cbt\` is instAfter(wake), i.e. the`);
console.log(`  next low at or after WAKING, so which sleep it should fall in needs confirming before the`);
console.log(`  non-phase misses mean anything. Open question, not a defect.`);

for (const v of variants) {
  if (v.key === 'base') continue;
  const r = R[v.key];
  console.log(`\n=== ${v.label} ===`);
  if (r.threw) console.log(`  threw: ${r.threw}`);
  console.log(`  DIRECTION REVERSED (advance <-> delay) on ${r.reversedN} journeys`);
  console.log(`  shift appeared or vanished entirely (x <-> none): ${r.toneN} journeys`);
  console.log(`  shift distance changed (same direction): ${r.moveHours}   partial/full changed: ${r.partialChanged}`);
  console.log(`  bright-light windows: ${r.seekDropped} dropped, ${r.seekAdded} added, ${r.seekMatched} in both`);
  console.log(`     of those in both, start moved: median ${fmt(q(r.seekShift, 0.5))} h, p90 ${fmt(q(r.seekShift, 0.9))} h, max ${fmt(q(r.seekShift, 0.999))} h`);
  console.log(`     and ${r.seekLowOverlap} of ${r.seekMatched} overlap the baseline window by less than half`);
  console.log(`  avoid-light windows: ${r.avoidDropped} dropped, ${r.avoidAdded} added, ${r.avoidMatched} in both`);
  console.log(`     of those in both, start moved: median ${fmt(q(r.avoidShift, 0.5))} h, p90 ${fmt(q(r.avoidShift, 0.9))} h, max ${fmt(q(r.avoidShift, 0.999))} h`);
  console.log(`  bedtime moved: median ${fmt(q(r.bedShift, 0.5))} h, p90 ${fmt(q(r.bedShift, 0.9))} h, max ${fmt(q(r.bedShift, 0.999))} h`);
  console.log(`  first melatonin moved: median ${fmt(q(r.melShift, 0.5))} h, p90 ${fmt(q(r.melShift, 0.9))} h, max ${fmt(q(r.melShift, 0.999))} h`);
  console.log(`  model veto verdict changed: ${r.vetoChanged}      block count differed: ${r.blockMismatch}`);
  for (const f of r.reversed) console.log(`    REVERSED ${f}`);
  if (r.toneN && (VERBOSE || r.tone.length <= 5)) for (const f of r.tone) console.log(`    NONE ${f}`);
  else if (r.toneN) console.log(`    (VERBOSE=1 to list all ${r.toneN} appeared/vanished)`);
}
console.log('');
