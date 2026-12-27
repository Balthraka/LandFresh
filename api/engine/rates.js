// The numbers the planner and the page share. One place, so the page never shows a figure the planner does not use.
// Sources: see docs/MODEL.md and the project's principles spec (evidence grades T, G, L, C).

// How fast the body clock moves, in hours a day. "advance" = earlier (usually flying east), "delay" = later.
// slow: what real travellers manage (Aschoff 1975 as quoted by Eastman and Burgess 2009; CDC Yellow Book: about 1 h/day east, 1.5 h/day west). Grade T, old and small.
// fast: Eastman and Burgess planning rates with well-timed bright light. Grade L.
export const RATES = { advance: { slow: 1, fast: 1.5 }, delay: { slow: 1.5, fast: 2 } };

export const ADVANCE_EVENING = 0.5;        // evening types advance slower (Eastman and Burgess 2009). Eastman and Burgess 2009: night owls may need 0.5 h/day for advances.
export const ADVANCE_MAX = 1;              // never plan an advance faster than this (Eastman 2005: 2 h/day was too fast)
export const DELAY_MAX = 2;
export const DELAY_RULE_RATE = 2;          // trips of 8 to 12 zones east are delayed because of Eastman and Burgess's break-even, which assumes 2 h/day; used only when the person has left "later per day" on Auto

export const ADVANCE_UP_TO_ZONES = 7;      // advance for up to 7 zones east, delay for 8 or more (Eastman and Burgess 2009). Grade G.
export const EVENING_DELAY_FROM_ZONES = 6; // night owls may delay from 6 zones east (same source)
export const MIN_ZONES = 3;                // under 3 zones: light guidance only (Waterhouse 2007 summary; CDC)
export const SHORT_STAY_H = 48;            // a stay of about 2 days or less: keep home time (CDC Yellow Book)
// Trips of about 3 to 5 days sit between the two regimes the app already had. Arendt 2009 (Sleep Medicine
// Reviews, "Managing jet lag: Some of the problems and possible new solutions") sets out three:
//   1 to 2 days  - do not adapt at all; use naps, caffeine and short-acting hypnotics. Already handled by
//                  SHORT_STAY_H above.
//   3 to 5 days  - aim to get the circadian nadir INSIDE the sleep period, which she calls "desirable but
//                  difficult to achieve". Partial adaptation, not full.
//   over 4 to 5 days - timed light exposure and avoidance for full adaptation. Already handled.
// The middle regime was missing. A full shift on a four-day trip spends the whole trip shifting and then
// hands the traveller the same shift again in reverse on the way home.
// Grade: this is a review's clinical advice, not a trial result, so it caps the target rather than
// changing any rate, and the plan still moves at published rates towards the smaller target.
export const MID_STAY_H = 120;

// How much misalignment can be left in place and still keep the nadir inside the sleep period. With the
// nadir sitting `cbtBeforeWake` hours before wake when fully aligned, it stays between bedtime and wake
// while the clock is up to `cbtBeforeWake` hours short of an advance, or up to `sleepLen - cbtBeforeWake`
// hours short of a delay.
//
// E1, 26 Dec: those allowances are spent to the last minute, so the nadir lands EXACTLY at wake time
// (advance) or EXACTLY at bedtime (delay). But `CBT_DEFAULT_BEFORE_WAKE` is an estimate carrying
// `CBT_UNCERTAINTY_H` of error, so for roughly half of travellers the nadir would fall just outside the
// sleep period -- the one thing this whole rule exists to prevent (Arendt 2009). The allowance now keeps
// the uncertainty back as a margin: 1.5 h for an advance, `sleepLen - 4.5` for a delay. That asks a larger
// shift of someone on a 3 to 5 day trip, which is the real cost, and the target stays "desirable but
// difficult to achieve" either way; aiming at a target you miss half the time is worse.
export function partialShiftHours(hours, dir, sleepLen, cbtBeforeWake = CBT_DEFAULT_BEFORE_WAKE) {
  if (dir === 'none') return hours;
  const margin = CBT_UNCERTAINTY_H;
  const allow = dir === 'advance'
    ? Math.max(0, cbtBeforeWake - margin)
    : Math.max(0, sleepLen - cbtBeforeWake - margin);
  return Math.max(0, hours - allow);
}

export const CAFFEINE_H = 6;               // last caffeine at least 6 h before bed (CDC; consensus statement)
export const MELATONIN_MIN_ZONES = 5;      // the travel trials were on flights across 5 or more zones (Cochrane, Herxheimer and Petrie 2002)
export const MELATONIN_NIGHTS = 3;         // "the first few nights" at destination bedtime (Eastman and Burgess Figure 5: days 1 to 3)
// Lab timing for a low dose, anchored to the MIDPOINT of sleep, not to bedtime.
// Burgess et al. 2010 (melatonin phase-response curve at a low and a higher dose, n=34) put the peak
// advance for the low dose at 3.3 h before the DLMO, which is 10.2 h before the midpoint of sleep. They
// recommend the sleep-midpoint anchor explicitly when the DLMO is unknown, because the DLMO-to-bedtime
// interval averages 2.7 h but ranges from -0.3 to 5.8 h, with 60% of people falling outside the 2-3 h
// band. Anchoring to bedtime therefore mistimes it for most people.
// The earlier 4.5 h-before-sleep-onset figure (Eastman and Burgess 2009 p246 and p251, and their Figure 6)
// was this app's rule until 25 Dec. For a 23:00-07:00 sleep it gives 18:30; the sleep-midpoint rule gives
// 16:48, about 1.7 h earlier, and matches the measured curve. Changed because Burgess 2010 is a measured
// phase-response curve in the same population and contradicts the specific working estimate the old number
// rested on. Lab-based only: no flight trial has ever tested curve-timed melatonin.
export const MELATONIN_LAB_BEFORE_MIDSLEEP_H = 10.2;   // IN USE since 25 Dec.
// SUPERSEDED 25 Dec, kept for the record: the low-dose lab timing measured off usual sleep ONSET
// (Eastman and Burgess 2009 p246 and p251; their Figure 6 gives 20:00 for a 00:30 sleeper).
// Replaced because Burgess 2010's objection is to the ANCHOR, not just the offset: the interval between
// the DLMO and bedtime averages 2.7 h but runs from -0.3 to 5.8 h, so bedtime locates an individual's
// curve badly. Sleep midpoint is also the anchor Martin and Eastman 2002 found best for estimating phase
// at all (r = 0.89 against the DLMO, within 1 h for 92% of people), which is what the rest of this engine
// already uses. Revell et al. 2006 dosing about 5 h before baseline bedtime worked on a GROUP mean; it
// does not make bedtime a sound anchor for one person.
export const MELATONIN_LAB_BEFORE_BED_H_SUPERSEDED = 4.5;
export const CBT_DEFAULT_BEFORE_WAKE = 3;   // default start of the body-temperature minimum: 3 h before habitual wake (Eastman and Burgess Figures 5 and 6)
export const CBT_BEFORE_WAKE = [2, 4];     // body-temperature minimum about 2 to 4 h before habitual wake (CDC)
// Dark windows are a scheduled step, not a mitigation. Two reasons, both measured:
//   Zeitzer et al. 2000 (n=23, single 6.5 h evening exposure from 3 to 9,100 lux): about 100 lux already
//     produces HALF the maximal phase shift, with the inflection between 80 and 160 lux. A normally lit
//     room is therefore not neutral — "dim the lights" leaves most of the unwanted shift in place. Only
//     genuine darkness, or sunglasses outdoors, removes it.
//   Bin, Postnova and Cistulli 2019, reviewing 13 real-travel studies of which 9 found no effect at all,
//     name the fix directly: studies that "schedule darkness as well as light" in the periods before,
//     during and after the flight. Every app, this one included, has scheduled light and treated the rest
//     of the day as neutral.
// The number below is the level above which a dark window is compromised, for wording that tells the
// traveller what "dark" has to mean.
export const DARK_MAX_LUX = 100;

// How much light is actually needed inside a seek window. The window POSITION is the studied part and is
// unchanged; this is about duration, where the dose-response is strongly non-linear:
//   Chang et al. 2012 (10,000 lux, four durations): 12 minutes produced a 1.07 h delay, 4 hours produced
//     2.65 h. Per minute of exposure the 12-minute pulse was over five times more effective.
//   St Hilaire et al. 2012: a 1 h exposure gives a phase-response curve with 2.20 h peak-to-trough, about
//     40% of the 6.7 h curve's 5.02 h (Khalsa et al. 2003) from 15% of the exposure time.
//   Burgess et al. 2003: intermittent bright light (half an hour on, half off, across 3.5 h) shifted the
//     clock as much as continuous light, and both beat dim light.
//   Paul et al. 2009: 1 h exposures produced significant advances at 06:00-07:00 and 07:00-08:00.
// So a short window is far more efficient per minute, but it is not most of the shift: Chang's 12 minutes
// gave about 40% of the 4-hour result and a full hour about 58%. Longer is better; short still helps, and
// breaking it up costs little. That matters because
// adherence, not precision, is where the field trials fail: the AASM's own note on the pre-flight protocol
// is that it "requires significant diligence on the part of the patient", and Bin et al. 2019 found 9 of 13
// real-travel studies showed no effect at all. A 20-minute instruction gets followed; a 3-hour one does not.
// How long a bright-light window must finish before bedtime.
//
// For a trip that moves the clock later, evening light is exactly what does the moving, and the published
// advice is to take it before bed (Revell and Eastman 2005: "bright light before bed each night" for
// westward travel). Left to the phase-response curve alone the window ran to within half an hour of
// bedtime, which is a direct attack on getting to sleep that night.
//
// Rather than print the step and then warn against it — advice that tells you to do something and not do
// it is no advice at all — the window now has to end before the wind-down period begins. That matches the
// app's own definition of wind-down (EVENING_H in planner.js) rather than inventing a figure, and it
// follows the standing rule that sleep is never traded for clock speed. The cost is real but small: the
// window sits further from the peak of the curve, and Chang et al. 2012 and Burgess et al. 2003 both show
// the dose-response is flat enough that position matters more than proximity to the peak.
//
// If the window cannot fit before that cut-off, no light step is given for that day at all.
export const SEEK_BEFORE_BED_H = 2;

export const SEEK_EFFECTIVE_MIN = 20;
export const SEEK_MIN_USEFUL_H = SEEK_EFFECTIVE_MIN / 60;   // a window below one effective dose is not worth giving

// Nap length. Brooks and Lack 2006 (Flinders University, n=24, naps of exactly 5, 10, 20 and 30 minutes
// after a night restricted to 5 h) found the 10-minute nap improved every outcome measure — alertness,
// fatigue, vigour and cognitive performance — with benefits still present 155 min later. The 20-minute nap
// gave fewer benefits than the 10, the 30-minute nap produced measurable sleep inertia immediately after,
// and the 20- and 30-minute naps showed longer sleep latency in the testing that followed, which means
// LESS sleepiness after the nap, not a harder night. The study measured 3 h after the nap and did not
// follow that night's sleep at all; an earlier version of this comment and of the page said it did.
// Changed from 20 min on 25 Dec: the old figure had no source attached and sat past the measured optimum.
export const NAP_MIN = 10;

// The line at which a waking stretch stops being an ordinary long day. A normal overnight flight east to
// west already gives about 21 h awake, so 24 h is the line. The plan both WARNS at this length and places
// a recovery nap at it: the same constant drives both, so the app cannot advise a nap it has not scheduled.
export const AWAKE_WARN_H = 24;

// When a waking stretch earns a countermeasure, as opposed to a warning. CASA's fatigue guidance (CAAP
// 48-01) says a duty period resulting in more than 16 h awake without sleep should not be permitted
// without countermeasures, and names naps of 15 to 20 minutes as one; the Australian Regulation Impact
// Statement puts 17 to 18 h awake at roughly a blood alcohol of 0.05 (ICAO 2011, ATSB 2010); Van Dongen
// 2003 has lapses rising about linearly past 15.8 h. These are regulators and a lab study, not a jet-lag
// trial, so they set WHEN to offer a nap, not how long: that stays Brooks and Lack's 10 minutes.
export const NAP_FROM_AWAKE_H = 16;

export const SEEK_H = 3, AVOID_H = 3;         // delay days: 3 h periods of light and avoidance (2021 consensus, Janse van Rensburg et al.; Eastman studies used about 3.5 h)
// Advance days, from Eastman and Burgess 2009 Figures 5 and 6 (measured on the screenshots of pages 250 and 251):
// dark (D) ends 1 h before the estimated body-clock minimum and starts at most 3 h before it; bright light (S) starts 1 h after the
// minimum (or on waking, if later) and lasts 3 to 4 h in the figures (studies used about 3.5 h).
export const ADV_SEEK_H = 3.5, ADV_GAP_H = 1;
// Added 20 Dec after Duffy et al. 1998 (interval wake minus fitted minimum 2.3 h young, 1.7 h older, SD about 1.1 to 1.7 h) and Carrier et al. 1999 (2.5 to 2.8 h, SD 1.1 to 2.2 h):
// the real minimum can sit later than the 3 h estimate, and light before it delays the clock. So on advance days the bright light starts 1.5 h after the estimated minimum (about one SD of that spread), not 1 h. The avoid window still ends 1 h before it, as in the figures.
export const ADV_SEEK_AFTER_H = 1.5;
// Before an eastward flight, clock advance credited per day when the plan has no afternoon melatonin (the default): sleep 1 h/day earlier plus morning light moved the melatonin rhythm about 0.2 to 0.7 h/day with light alone
// (Burgess et al. 2003: 0.6, 1.5 and 2.1 h over 3 days for dim, intermittent and continuous bright light) and 0.5 to 0.6 h/day (Eastman et al. 2005); about 1 h/day when afternoon melatonin was added (Revell et al. 2006). 0.5 is the middle of the light-only range.
export const ADV_LEAD_LIGHT_ONLY = 0.5;
export const DEL_GAP_H = 1;                // delay days: the bright-light window ends 1 h before the estimated minimum, the same margin as on advance days (the minimum is only an estimate: the research puts it 2 to 4.5 h before wake)
export const GROUND_GAP_H = 12;            // legs closer than this are one journey

const mod24 = (x) => ((x % 24) + 24) % 24;

// Hours the body clock must move, and which way, for a trip that is `east` hours east of where the clock is now (0 to 24).
// Where advancing stops being worth it: advancing `h` hours takes h/adv days, delaying the rest takes
// (24-h)/del, and they are equal at 24*adv/(adv+del). This is not a new rule — it is the identity the
// published constants already encode. Advance 1 with delay 2 gives EXACTLY 8, which is Eastman and
// Burgess's 7/8 boundary; advance 0.5 with delay 1.5 gives EXACTLY 6, which is the night-owl constant.
export const breakEvenHours = (adv, del) => 24 * adv / (adv + del);

// S4, 27 Dec. `east` is already the distance from the traveller's CURRENT clock, so the residual was
// never the problem. The problem was the boundary: it was fixed at 8 (or 6 for owls) whatever rates the
// traveller was actually using. Someone who sets "later per day" to 1.5 has a break-even at 9.6 h, so
// 8 to 9.6 h was delayed when advancing would have been faster — on the way out as well as the way home.
// A traveller on Auto is unaffected, because the constants already ARE the break-even of the Auto rates.
// The CRITICAL SHIFT band, from the paper that named it: Gundel and Wegmann 1989, "Transition Between
// Advance and Delay Responses to Eastbound Transmeridian Flights" (read in full 27 Dec). A "critical" shift
// is the eastward shift at which the body clock's response flips from advancing to delaying the long way
// round (antidromic re-entrainment). From a real 9-zone flight (8 subjects) plus van der Pol simulations
// they put the range of critical ABRUPT advance shifts at +7 to +10 h, individual critical shifts above 8 h
// and below 12 h at a 24.0 h period, and +7 to +9 h at 24.5 h.
//
// Two things in that paper bear directly on this app:
//  1. Jet lag is WORST near the critical shift, not at the largest shift. Their 9-zone eastbound flight gave
//     amplitude reductions of 68% (body temperature), 53% (psychomotor) and 53% (digit summation), against
//     only 35% after an 8-h advance (Klein et al.). Resynchronisation times are longest there too.
//  2. The range holds only "on the basis that the rest-activity cycle and other effective zeitgebers are
//     immediately shifted". Their own recommendation for the +7 to +10 band is to pre-adapt before the
//     flight and/or to distribute the shift over more than one day -- which is what this planner does.
//     They also find a weak zeitgeber facilitates an antidromic response, so strong light matters most here.
// Grade V: read against the paper.
export const CRITICAL_SHIFT_H = [7, 10];

// Hard ceiling on an advance the traveller may CHOOSE (see `directionFor`'s `force`). Past the top of the
// critical band the delay response is not a risk but the norm: Takahashi et al. 2001 had 7 of 8 subjects
// re-entrain by delaying after flying 11 zones east, and Takahashi et al. 1999 had only 4 of 6 advance
// after 8 zones, with one delaying and one not shifting at all (both via Eastman and Burgess 2009, read in
// full 27 Dec). Offering a longer advance would be arithmetic past the evidence -- the S4 fault exactly.
export const FORCED_ADVANCE_MAX_H = 10;

// `force` lets the TRAVELLER pick the other way round on a journey the rules call marginal. It is never set
// by the planner and never changes the default: with force null this function is byte-for-byte the rule as
// published. Forcing is refused above FORCED_ADVANCE_MAX_H.
export function directionFor(east, chronotype = 'neutral', rates = null, force = null) {
  const e = mod24(east);
  if (e < 0.25 || e > 23.75) return { dir: 'none', hours: 0, zones: 0, rule: 'none' };
  const owl = chronotype === 'evening';
  const fixed = owl ? EVENING_DELAY_FROM_ZONES : ADVANCE_UP_TO_ZONES + 1;
  // S4, built 27 Dec and REVERTED the same day. `breakEvenHours` below is a true identity and explains
  // where these two constants come from, but driving the boundary from it was wrong twice over:
  //   - uncapped it says 9.6 h at advance 1 / delay 1.5, which would advance a body clock more than nine
  //     hours. Eastman 2005 advises at most 1 h a day for advances and no source covers an advance that
  //     long, so that is arithmetic past the evidence — the same fault W1 marked down in westward melatonin.
  //   - capped to the published range it is measurably WORSE for the traveller: mean misalignment over the
  //     seven days after arrival went 2.42 -> 2.63 (seed 5) and 2.64 -> 2.89 (seed 17) on 500 trips each,
  //     because the only live part is an owl with a fast delay rate delaying sooner, which wins on total
  //     days and loses over the week people actually travel in.
  // So the boundary stays as published. The identity is kept, and a test pins the constants to it, because
  // it would catch someone changing one rate without the other — but it does not choose direction.
  const boundary = fixed;
  const natural = e < boundary;
  const wanted = force === 'advance' ? true : force === 'delay' ? false : natural;
  // Refuse a chosen advance past the evidence; fall back to what the rules say.
  const advance = (wanted && !natural && e > FORCED_ADVANCE_MAX_H) ? natural : wanted;
  const forced = advance !== natural;
  const zones = Math.min(e, 24 - e);
  const refused = wanted !== advance;
  // Is this shift inside the band where the response is least predictable and jet lag is worst?
  const critical = e >= CRITICAL_SHIFT_H[0] && e <= CRITICAL_SHIFT_H[1];
  const baseRule = advance ? 'advance' : (e > 12 ? 'west' : (owl && e < ADVANCE_UP_TO_ZONES + 1 ? 'delay-owl' : 'delay-8'));   // 'west' = the destination is nearer going west (more than 12 zones east)
  return { dir: advance ? 'advance' : 'delay', hours: advance ? e : 24 - e, zones, boundary, forced, refused, critical,
    rule: baseRule + (forced ? '-chosen' : '') };
}

// Hours a day the plan moves the body clock, for this person.
export function advanceRate(p = {}) {
  if (p.chronotype === 'evening') return ADVANCE_EVENING;
  return Math.min(ADVANCE_MAX, Math.max(ADVANCE_EVENING, Number(p.maxAdvance ?? 1)));
}
export function delayRate(p = {}) { return Math.min(DELAY_MAX, Math.max(0.5, Number(p.maxDelay ?? 1.5))); }
export const rateFor = (dir, p) => (dir === 'advance' ? advanceRate(p) : delayRate(p));

// ---------------------------------------------------------------------------------------------------
// What each step rests on. Every rule in this engine carries its own grade so the app can show it, which
// is the one thing none of the competitor apps do: Timeshifter, Entrain, Rephase, Dawnward, Clockblock
// and The Jetlag Fix all present their output without saying how well evidenced any single step is, and
// not one of them has a published trial.
//
// A / B / C follow the American Academy of Sleep Medicine's own grading where it covers the step
// (Morgenthaler et al. 2007 practice parameters for circadian rhythm sleep disorders):
//   A  Standard   - high degree of clinical certainty
//   B  Guideline  - moderate clinical certainty
//   C  Option     - uncertain clinical use; evidence inconclusive, conflicting, or expert opinion
// Where the AASM does not grade a step for jet lag, the grade is this app's own reading of the strength
// of what the step rests on, and `basis` says so plainly.
export const EVIDENCE = Object.freeze({
  melatonin: { grade: 'A', aasm: true, basis: 'Graded Standard for jet lag by the AASM on 12 double-blind placebo-controlled trials on real flights. The best-evidenced step in this plan.' },
  light_seek: { grade: 'C', aasm: true, basis: 'Graded Option by the AASM: inconclusive or conflicting evidence. Only one controlled trial of light treatment on an actual flight has been published, and it shifted the clock without improving sleep, symptoms, mood or performance. The timing itself comes from laboratory curves, which are solid.' },
  light_avoid: { grade: 'C', aasm: false, basis: 'No trial has tested scheduled darkness on a flight. It is here because the systematic review of 13 real-travel studies, of which 9 found no effect, names the absence of scheduled darkness as a likely reason they failed (Bin, Postnova and Cistulli 2019), and because the dose-response for light is measured and steep (Zeitzer et al. 2000).' },
  sleep: { grade: 'C', aasm: true, basis: 'Graded Option by the AASM. The pre-flight version rests on a single laboratory simulation, and the AASM notes it "requires significant diligence on the part of the patient".' },
  caffeine_cutoff: { grade: 'B', aasm: false, basis: 'A placebo-controlled trial found that roughly four cups of coffee disturbed sleep even 6 hours before bed (Drake et al. 2013). Strong evidence, but measured in ordinary sleepers rather than travellers.' },
  // Westward flights of 5 to 11 zones: the AASM's westward evidence is two randomised trials that both
  // crossed 12 or more zones, and Cochrane notes the benefit is likely smaller westward. Offering it from
  // 5 zones westward is an extrapolation and is graded as one, rather than carried on the eastward A.
  melatonin_west_short: { grade: 'B', aasm: true, basis: 'Graded Standard by the AASM for jet lag overall, but its westward evidence is two randomised controlled trials that both crossed 12 or more time zones, and the Cochrane review notes the benefit is likely smaller going west. On a westward flight of 5 to 11 zones this is an extrapolation from those trials, not a result measured at this distance.' },
  // The nap's LENGTH is Brooks and Lack. WHEN it is offered comes from fatigue regulation, which is a
  // different kind of source and is labelled as such rather than folded into the B.
  nap_long_day: { grade: 'B', aasm: false, basis: 'Ten minutes is Brooks and Lack 2006, who compared 5, 10, 20 and 30 minute naps after a short night and found 10 best on every alertness measure. The point at which a long day earns a nap is fatigue-management guidance, not a jet-lag trial: CASA CAAP 48-01 says more than 16 hours awake without sleep needs countermeasures and names short naps as one, and Van Dongen 2003 found lapses rising about linearly past 15.8 hours awake.' },
  nap: { grade: 'B', aasm: false, basis: 'A controlled comparison of 5, 10, 20 and 30 minute naps after a short night found 10 minutes best on every measure (Brooks and Lack 2006). Strong evidence, but for sleep restriction rather than jet lag.' },
  flight: { grade: null, aasm: false, basis: 'Your itinerary, not advice.' },
  wake: { grade: null, aasm: false, basis: 'Follows from the sleep schedule.' },
  fatigue: { grade: 'C', aasm: false, basis: 'Travel fatigue is a separate problem from jet lag, with its own causes — dry cabin air, low cabin pressure, hours sitting still, disrupted meals. The reviews name it as something jet-lag studies neglect (Bin 2019; Waterhouse et al. 2007; Janse van Rensburg et al. 2021). The remedies are sensible and low-risk rather than trial-proven.' },
});

// How near the advance/delay line counts as a coin-flip.
// At the boundary the two directions take the same number of days by the `breakEvenHours` identity above,
// so a residual within this much of it could go either way on equal evidence. The figure is the BUILDER'S
// OWN: it is chosen to be smaller than CBT_UNCERTAINTY_H, so that a journey can only be called marginal
// when the ambiguity is narrower than the error on the phase estimate that produced it.
// Used only to LABEL a journey. It does not change direction, rate, windows or dates.
export const MARGINAL_BOUNDARY_H = 1;

// Honest width on the starting estimate of the body-clock low.
// The app places it 3 h before habitual wake. Measured wake-minus-low intervals across every group found:
// Duffy 1998, 2.3 h young and 1.7 h older (constant routine); Carrier 1999, 2.5-2.8 h; Burgess 2003,
// 2.4-3.0; Eastman 2005, 3.0-3.7; Revell 2006, 3.2-3.6; Baehr 2000 via Martin and Eastman 2002, 3.5 h for
// evening types and 4.2 h for morning types. Individual standard deviations run 1.0 to 2.2 h on top.
// So the point estimate is a middle, and roughly an hour and a half either side is ordinary.
export const CBT_UNCERTAINTY_H = 1.5;
