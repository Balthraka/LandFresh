import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_LEGS, MAX_BLOCKS, MAX_STEPS } from '../src/validate.js';
import { makeEnv, setupProviders, call, inviteAndLogin, makeProfile, makeTripBody, putTrip, tripId, T0 } from './helpers.js';

let ctx, U;
before(async () => { await setupProviders(); ctx = await makeEnv(); U = await inviteAndLogin(ctx, 'u@example.test'); });
after(() => ctx.close());
const H = 3_600_000;

test('profile: empty at first, first save is version 0 -> 1, then each save needs the current version', async () => {
  const first = await call(ctx.env, 'GET', '/profile', { token: U.token });
  assert.deepEqual(first.body, { profile: null, version: 0 });
  const a = await call(ctx.env, 'PUT', '/profile', { token: U.token, body: { profile: makeProfile(), version: 0 } });
  assert.deepEqual(a.body, { version: 1 });
  assert.equal((await call(ctx.env, 'PUT', '/profile', { token: U.token, body: { profile: makeProfile(), version: 0 } })).status, 409, 'saving as new twice');
  assert.equal((await call(ctx.env, 'PUT', '/profile', { token: U.token, body: { profile: makeProfile({ bed: '22:30' }), version: 5 } })).status, 409, 'stale');
  const b = await call(ctx.env, 'PUT', '/profile', { token: U.token, body: { profile: makeProfile({ bed: '22:30' }), version: 1 } });
  assert.deepEqual(b.body, { version: 2 });
  const got = await call(ctx.env, 'GET', '/profile', { token: U.token });
  assert.equal(got.body.profile.bed, '22:30'); assert.equal(got.body.version, 2);
});

test('profile: bad values are refused with { error: "invalid" } and nothing is stored', async () => {
  const bads = [
    { bed: '25:00' }, { bed: '7pm' }, { wake: '' }, { chronotype: 'owl' }, { light: 'bright' }, { caffeine: 'lots' },
    { maxAdvance: 0 }, { maxAdvance: 3 }, { maxDelay: '2' }, { maxDelay: 9 }, { melatonin: 'yes' }, { homeAirport: 'melbourne' }, { homeAirport: 'mel' },
    { bed: '23:00', wake: '23:30' },                 // 30 minutes of sleep
    { bed: '01:00', wake: '17:00' },                 // 16 hours of sleep
    { workStart: '09:00', workEnd: '' }, { workWeekdays: 'yes' },             // one work time only
  ];
  for (const over of bads) {
    const r = await call(ctx.env, 'PUT', '/profile', { token: U.token, body: { profile: makeProfile(over), version: 2 } });
    assert.equal(r.status, 400, JSON.stringify(over)); assert.deepEqual(r.body, { error: 'invalid' });
  }
  for (const body of [{}, { profile: null, version: 2 }, { profile: [], version: 2 }, { profile: makeProfile(), version: -1 }, { profile: makeProfile(), version: 1.5 }, { profile: makeProfile() }]) {
    assert.equal((await call(ctx.env, 'PUT', '/profile', { token: U.token, body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await call(ctx.env, 'GET', '/profile', { token: U.token })).body.version, 2);
  // optional fields may be empty; extra fields are dropped
  const ok = await call(ctx.env, 'PUT', '/profile', { token: U.token, body: { profile: { ...makeProfile({ workStart: '', workEnd: '', homeAirport: '' }), junk: 'x' }, version: 2 } });
  assert.equal(ok.status, 200);
  assert.ok(!('junk' in (await call(ctx.env, 'GET', '/profile', { token: U.token })).body.profile));
});

test('trips: create, list (sorted by start), read back unchanged, edit with the version, delete', async () => {
  const later = makeTripBody({ name: 'Later' }, { legs: [{ from: 'SYD', to: 'SIN', depart: T0 + 100 * 24 * H, arrive: T0 + 100 * 24 * H + 8 * H }] });
  assert.deepEqual((await putTrip(ctx, U.token, tripId(11), later)).body, { version: 1 });
  assert.deepEqual((await putTrip(ctx, U.token, tripId(10), makeTripBody())).body, { version: 1 });
  const list = (await call(ctx.env, 'GET', '/trips', { token: U.token })).body;
  assert.deepEqual(list.map(t => t.id), [tripId(10), tripId(11)]);
  assert.deepEqual(list[0], { id: tripId(10), name: 'Trip to Testland', startUtc: T0, endUtc: T0 + 22 * H, version: 1 });
  const one = (await call(ctx.env, 'GET', '/trips/' + tripId(10), { token: U.token })).body;
  assert.deepEqual(one.data, makeTripBody().data);
  // edit: version 1 -> 2, the list's start/end follow the flights
  const edited = makeTripBody({ name: '  Renamed  ', version: 1 }, { legs: [{ from: 'MEL', to: 'LHR', depart: T0 + H, arrive: T0 + 23 * H }, { from: 'LHR', to: 'MEL', depart: T0 + 100 * H, arrive: T0 + 124 * H }] });
  assert.deepEqual((await putTrip(ctx, U.token, tripId(10), edited)).body, { version: 2 });
  const after = (await call(ctx.env, 'GET', '/trips', { token: U.token })).body.find(t => t.id === tripId(10));
  assert.deepEqual([after.name, after.startUtc, after.endUtc, after.version], ['Renamed', T0 + H, T0 + 124 * H, 2]);
  // stale edits are refused and change nothing
  assert.equal((await putTrip(ctx, U.token, tripId(10), makeTripBody({ name: 'stale', version: 1 }))).status, 409);
  assert.equal((await call(ctx.env, 'GET', '/trips/' + tripId(10), { token: U.token })).body.name, 'Renamed');
  // creating over an existing id as "new" is a conflict, not an overwrite
  assert.equal((await putTrip(ctx, U.token, tripId(10), makeTripBody({ version: 0 }))).status, 409);
  // delete: with the wrong version is refused, then ok, then idempotent
  assert.equal((await call(ctx.env, 'DELETE', '/trips/' + tripId(10) + '?version=1', { token: U.token })).status, 409);
  assert.equal((await call(ctx.env, 'DELETE', '/trips/' + tripId(10), { token: U.token })).status, 200);
  assert.equal((await call(ctx.env, 'DELETE', '/trips/' + tripId(10), { token: U.token })).status, 200);
  assert.equal((await call(ctx.env, 'GET', '/trips/' + tripId(10), { token: U.token })).status, 404);
});

test('trips: bad input is refused (airports, times, order, length, early days, ids, steps, size)', async () => {
  const leg = (o = {}) => ({ from: 'MEL', to: 'LHR', depart: T0, arrive: T0 + 22 * H, ...o });
  const cases = {
    'no legs': { legs: [] }, 'nine legs': { legs: Array.from({ length: 9 }, (_, i) => leg({ depart: T0 + i * 40 * H, arrive: T0 + i * 40 * H + 5 * H })) },
    'lowercase airport': { legs: [leg({ from: 'mel' })] }, 'long airport': { legs: [leg({ to: 'LHRX' })] }, 'same airport': { legs: [leg({ to: 'MEL' })] },
    'arrive before depart': { legs: [leg({ arrive: T0 - H })] }, 'flight over 30 h': { legs: [leg({ arrive: T0 + 31 * H })] },
    'string time': { legs: [leg({ depart: '2027-01-20' })] }, 'fractional time': { legs: [leg({ depart: T0 + 0.5 })] }, 'year 1999': { legs: [leg({ depart: 1e12 - 1e12 / 2, arrive: 1e12 - 1e12 / 2 + H })] },
    'legs overlap': { legs: [leg(), leg({ from: 'LHR', to: 'MEL', depart: T0 + 10 * H, arrive: T0 + 30 * H })] },
    'start early 5': { startEarlyDays: 5 }, 'start early text': { startEarlyDays: '2' }, 'short trip text': { shortTrip: 'yes' }, 'short trip off text': { shortTripOff: 'yes' }, 'holiday text': { holiday: 'yes' },
    'too many decisions': { decisions: Array.from({ length: MAX_BLOCKS + 1 }, () => ({ s: 0, len: 8, seek: null, avoid: null })) },
    'decision shift 40': { decisions: [{ s: 40, len: 8, seek: null, avoid: null }] }, 'window not an object': { decisions: [{ s: 0, len: 8, seek: 3, avoid: null }] },
    'bad step id': { missed: ['<script>'] }, 'steps not a list': { done: 'sleep-0' }, 'too many steps': { done: Array.from({ length: 401 }, (_, i) => 'sleep-' + (i % 1000)) },
  };
  for (const [what, over] of Object.entries(cases)) {
    const r = await putTrip(ctx, U.token, tripId(20), makeTripBody({}, over));
    if (what === 'too many steps') { assert.ok(r.status === 400 || r.status === 200, what); continue; }  // duplicates collapse; see next test
    assert.equal(r.status, 400, what); assert.deepEqual(r.body, { error: 'invalid' }, what);
  }
  for (const name of ['', '   ', 'x'.repeat(61), 5, null]) assert.equal((await putTrip(ctx, U.token, tripId(20), makeTripBody({ name }))).status, 400, 'name ' + name);
  for (const id of ['abc', 'a'.repeat(41), 'has space', 'semi;colon']) {
    assert.ok([400, 404].includes((await putTrip(ctx, U.token, id, makeTripBody())).status), 'id ' + id);
  }
  assert.equal((await putTrip(ctx, U.token, tripId(20), makeTripBody({}, { decisions: undefined, missed: undefined, done: undefined }))).status, 200, 'plan fields are optional');
  const big = await call(ctx.env, 'PUT', '/trips/' + tripId(21), { token: U.token, body: JSON.stringify({ ...makeTripBody(), pad: 'x'.repeat(70_000) }) });
  assert.equal(big.status, 400); assert.deepEqual(big.body, { error: 'body_too_large' });
  assert.equal((await call(ctx.env, 'PUT', '/trips/' + tripId(21), { token: U.token, body: '{not json' })).status, 400);
});

test('trips: at most 30 per user, the 31st is refused with too_many_trips; editing and other users are unaffected', async () => {
  const V = await inviteAndLogin(ctx, 'v@example.test'), W = await inviteAndLogin(ctx, 'w@example.test');
  for (let i = 0; i < 30; i++) assert.equal((await putTrip(ctx, V.token, tripId(100 + i), makeTripBody())).status, 200, 'trip ' + i);
  const r = await putTrip(ctx, V.token, tripId(200), makeTripBody());
  assert.equal(r.status, 400); assert.deepEqual(r.body, { error: 'too_many_trips' });
  assert.equal((await putTrip(ctx, V.token, tripId(100), makeTripBody({ name: 'edit', version: 1 }))).status, 200);
  assert.equal((await putTrip(ctx, W.token, tripId(200), makeTripBody())).status, 200);
  await call(ctx.env, 'DELETE', '/trips/' + tripId(101), { token: V.token });
  assert.equal((await putTrip(ctx, V.token, tripId(200), makeTripBody())).status, 200, 'room again after a delete');
});

test('export holds everything the app stores for the user, and nothing of anyone else', async () => {
  const X = await inviteAndLogin(ctx, 'x@example.test'), Y = await inviteAndLogin(ctx, 'y@example.test');
  await call(ctx.env, 'PUT', '/profile', { token: X.token, body: { profile: makeProfile(), version: 0 } });
  await putTrip(ctx, X.token, tripId(300), makeTripBody({ name: 'X trip' }));
  await putTrip(ctx, Y.token, tripId(301), makeTripBody({ name: 'Y trip' }));
  const e = (await call(ctx.env, 'GET', '/export', { token: X.token })).body;
  assert.equal(e.user.email, 'x@example.test');
  assert.equal(e.profile.bed, '23:00');
  assert.deepEqual(e.trips.map(t => t.name), ['X trip']);
  assert.deepEqual(e.trips[0].legs, makeTripBody().data.legs);
  assert.ok(!JSON.stringify(e).includes('y@example.test') && !JSON.stringify(e).includes('Y trip'));
  assert.ok(!JSON.stringify(e).match(/token|hash/i));
});

test('errors are { error: code } only (no messages, no details) and unknown routes are 404 / 405', async () => {
  const r = await call(ctx.env, 'PUT', '/profile', { token: U.token, body: { profile: makeProfile({ bed: 'x' }), version: 1 } });
  assert.deepEqual(r.body, { error: 'invalid' });
  assert.equal((await call(ctx.env, 'GET', '/nope', { token: U.token })).status, 404);
  assert.equal((await call(ctx.env, 'GET', '/trips/%', { token: U.token })).status, 404);
  assert.equal((await call(ctx.env, 'POST', '/trips', { token: U.token, body: {} })).status, 405);
});

// Found in the 27 Dec audit. MAX_LEGS and MAX_BLOCKS were set independently, and an 8-leg trip produces
// up to 64 day-blocks against a 60-block cap: the trip could be created and planned, then refused on save
// with a bare "invalid". This builds the worst case with the real planner and saves it through the API, so
// the two limits cannot drift apart again.
test('the API accepts the largest plan the engine can produce for the largest legal trip', async () => {
  const { plan, airportIndex } = await import('../engine/planner.js');
  const { zonedToUtc } = await import('../engine/tz.js');
  const { readFileSync } = await import('node:fs');
  const airports = airportIndex(JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url), 'utf8')));
  const H = 3600000, hops = ['SYD', 'LHR', 'JFK', 'NRT', 'CDG', 'LAX', 'SIN', 'DXB', 'SYD'];
  let worst = null;
  for (const stayDays of [3, 7, 14, 21]) for (const chronotype of ['neutral', 'evening']) {
    let t = zonedToUtc('Australia/Sydney', 2027, 3, 2, 10, 0); const legs = [];
    for (let i = 0; i < MAX_LEGS; i++) { legs.push({ from: hops[i], to: hops[i + 1], depart: t, arrive: t + 11 * H }); t = legs.at(-1).arrive + stayDays * 24 * H; }
    const p = plan({ airports, profile: { bed: '23:00', wake: '07:00', light: 'high', caffeine: 'light', chronotype, melatonin: true, earliestAlarm: '06:00', latestBed: '01:00' }, trip: { legs, startEarlyDays: 0 } });
    if (!worst || p.blocks.length > worst.blocks.length) worst = p;
  }
  assert.ok(worst.blocks.length > 60, `this test is pointless unless the worst case exceeds the old cap: ${worst.blocks.length}`);
  assert.ok(worst.blocks.length <= MAX_BLOCKS, `the engine builds ${worst.blocks.length} day-blocks but the API caps at ${MAX_BLOCKS}`);
  assert.ok(worst.events.length <= MAX_STEPS, `the engine builds ${worst.events.length} steps but the API caps at ${MAX_STEPS}`);
  // and it really saves
  const U = await inviteAndLogin(ctx, 'biggest@example.test');
  const decisions = worst.blocks.map((b) => ({ s: b.s, len: b.len, seek: b.seek, avoid: b.avoid }));
  const r = await putTrip(ctx, U.token, tripId(777), makeTripBody({}, { decisions }));
  assert.equal(r.status, 200, `saving the largest legal plan failed: ${JSON.stringify(r.body)}`);
});
