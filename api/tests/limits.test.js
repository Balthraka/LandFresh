// Free-tier safety: query plans, queries per request, bound parameters, rows read/written. Rows are counted from D1's own
// `meta` on every statement, on a made-up dataset much bigger than LandFresh will really hold. Results go to docs/USAGE.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { makeEnv, setupProviders, call, inviteAndLogin, makeProfile, makeTripBody, putTrip, tripId } from './helpers.js';

let ctx, big, others;
const table = [];
before(async () => {
  await setupProviders(); ctx = await makeEnv();
  others = [];
  for (let i = 0; i < 4; i++) others.push(await inviteAndLogin(ctx, `other${i}@example.test`));
  big = await inviteAndLogin(ctx, 'big@example.test');
  // Four other users with 30 trips each (the cap) and the user under test with 30 trips of 8 legs and a full plan.
  for (const u of [...others, big]) {
    await call(ctx.env, 'PUT', '/profile', { token: u.token, body: { profile: makeProfile(), version: 0 } });
    for (let i = 0; i < 30; i++) {
      const legs = Array.from({ length: u === big ? 8 : 2 }, (_, k) => ({ from: 'MEL', to: 'LHR', depart: 1.8e12 + i * 1e9 + k * 1e8, arrive: 1.8e12 + i * 1e9 + k * 1e8 + 7.9e7 }));
      const decisions = Array.from({ length: u === big ? 48 : 12 }, () => ({ s: -1, len: 8, seek: { off: 3 }, avoid: { off: 1 } }));
      const missed = Array.from({ length: u === big ? 100 : 2 }, (_, k) => 'seek-' + (k % 99));
      const r = await putTrip(ctx, u.token, tripId(i), makeTripBody({}, { legs, decisions, missed }));
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
  }
});
after(() => {
  const md = ['# LandFresh usage (local D1, made-up data)', '',
    'Measured from D1 `meta.rows_read` / `meta.rows_written` per request. Dataset: 4 users with 30 trips each, and the measured user has 30 trips of 8 flights each with a full 48-day plan stored (the cap is 30 trips; a real user will have a handful).', '',
    'Free limits: 5,000,000 rows read and 100,000 rows written per day; 50 queries per request; 100 bound parameters per query; 100,000 Worker requests a day.', '',
    '| Route | Queries | Max params | Rows read | Rows written |', '|---|---|---|---|---|',
    ...table.map(r => `| ${r.name} | ${r.queries} | ${r.params} | ${r.read} | ${r.written} |`), ''].join('\n');
  writeFileSync(new URL('../docs/USAGE.md', import.meta.url), md);
  ctx.close();
});

async function measure(name, method, path, opts) {
  ctx.inst.log.queries = 0; ctx.inst.log.rowsRead = 0; ctx.inst.log.rowsWritten = 0; ctx.inst.log.maxParams = 0;
  const res = await call(ctx.env, method, path, opts);
  const l = ctx.inst.log;
  table.push({ name, queries: l.queries, params: l.maxParams, read: l.rowsRead, written: l.rowsWritten });
  assert.ok(res.status < 300, `${name}: ${res.status} ${JSON.stringify(res.body)}`);
  assert.ok(l.queries <= 50, `${name}: ${l.queries} queries`);
  assert.ok(l.maxParams <= 100, `${name}: ${l.maxParams} bound params`);
  return { res, ...l };
}

test('every statement the Worker runs uses an index (no table scans)', async () => {
  const T = big.token;
  await call(ctx.env, 'GET', '/profile', { token: T });
  await call(ctx.env, 'PUT', '/profile', { token: T, body: { profile: makeProfile({ bed: '22:00' }), version: 1 } });
  await call(ctx.env, 'GET', '/trips', { token: T });
  await call(ctx.env, 'GET', '/trips/' + tripId(1), { token: T });
  await putTrip(ctx, T, tripId(500), makeTripBody({ version: 0 }));          // refused (cap) but still runs its SQL
  await putTrip(ctx, T, tripId(1), makeTripBody({ version: 1 }));
  await call(ctx.env, 'DELETE', '/trips/' + tripId(1) + '?version=2', { token: T });
  await call(ctx.env, 'DELETE', '/trips/' + tripId(2), { token: T });
  await call(ctx.env, 'GET', '/export', { token: T });
  await call(ctx.env, 'GET', '/me', { token: T });
  const P = await inviteAndLogin(ctx, 'plan@example.test');
  await call(ctx.env, 'PUT', '/profile', { token: P.token, body: { profile: makeProfile(), version: 0 } });
  await putTrip(ctx, P.token, tripId(1), makeTripBody());
  await call(ctx.env, 'POST', '/me/logout', { token: P.token });
  const Q = await inviteAndLogin(ctx, 'plan2@example.test');
  await call(ctx.env, 'DELETE', '/me', { token: Q.token });

  const own = /\b(trips|profiles|users|sessions|identities)\b/;
  // Statements that legitimately read or change every row of one user (the trip list, export, the 30-trip cap count,
  // deleting the account). Anything else on trips with only `user_id=?` as its key is a range scan and fails the test.
  const wholeUser = [
    /^SELECT id, name, start_utc, end_utc, version FROM trips WHERE user_id = \?1 ORDER BY/,
    /^SELECT id, name, data, version, start_utc, end_utc, created_at, updated_at FROM trips WHERE user_id = \?1 ORDER BY/,
    /^INSERT INTO trips .*SELECT count\(\*\) FROM trips WHERE user_id = \?1/s,
    /^DELETE FROM trips WHERE user_id = \?1$/,
    /^DELETE FROM users WHERE id = \?1$/,
  ];
  let checked = 0; const scans = [];
  for (const [sql, binds] of ctx.inst.log.sql) {
    if (/^\s*(INSERT INTO (_guard|sessions|identities|users)|PRAGMA)/i.test(sql) && !/SELECT/i.test(sql)) continue;
    const plan = await ctx.raw.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...binds).all();
    checked++;
    for (const row of plan.results) {
      const m = /^SCAN (\w+)/.exec(row.detail);
      if (m && own.test(m[1])) scans.push(`${row.detail}  <=  ${sql.replace(/\s+/g, ' ').slice(0, 90)}`);
      const partial = /^SEARCH (trips) USING (?:COVERING )?(?:INDEX \w+|PRIMARY KEY) \(user_id=\?\)$/.exec(row.detail);
      if (partial && !wholeUser.some(re => re.test(sql.trim()))) scans.push(`range scan of a whole user: ${row.detail}  <=  ${sql.replace(/\s+/g, ' ').slice(0, 110)}`);
    }
  }
  assert.ok(checked >= 12, `only ${checked} statements checked`);
  assert.deepEqual(scans, []);
});

test('opening the app and the trip list read only this user\'s rows, however big the database is', async () => {
  const list = await measure('GET /trips (30 trips)', 'GET', '/trips', { token: big.token });
  assert.ok(list.res.body.length >= 25 && list.res.body.length <= 30, "trips " + list.res.body.length);
  assert.ok(list.rowsRead < 150, `read ${list.rowsRead}`);
  await measure('GET /profile', 'GET', '/profile', { token: big.token });
  const one = await measure('GET /trips/:id (8 flights, 48-day plan stored)', 'GET', '/trips/' + tripId(3), { token: big.token });
  assert.ok(one.rowsRead < 10, `read ${one.rowsRead}`);
  const small = await measure('GET /trips (4 users x 30 trips in the database, this user has 30)', 'GET', '/trips', { token: others[0].token });
  assert.ok(small.rowsRead < 150, `read ${small.rowsRead}`);
});

test('saves read and write a handful of rows', async () => {
  const a = await measure('PUT /trips/:id (edit)', 'PUT', '/trips/' + tripId(4), { token: big.token, body: makeTripBody({ version: 1 }) });
  assert.ok(a.rowsWritten <= 3 && a.rowsRead < 20, `${a.rowsRead}/${a.rowsWritten}`);
  await call(ctx.env, 'DELETE', '/trips/' + tripId(5), { token: big.token });
  const b = await measure('PUT /trips/:id (new trip, 30 trips already held less one)', 'PUT', '/trips/' + tripId(5), { token: big.token, body: makeTripBody({ version: 0 }) });
  assert.ok(b.rowsWritten <= 4, `written ${b.rowsWritten}`);
  await measure('PUT /profile', 'PUT', '/profile', { token: big.token, body: { profile: makeProfile({ bed: '22:15' }), version: 2 } });
  await measure('DELETE /trips/:id', 'DELETE', '/trips/' + tripId(6), { token: big.token });
  await measure('GET /export (30 trips)', 'GET', '/export', { token: big.token });
  await measure('POST /me/logout', 'POST', '/me/logout', { token: big.token });
});

test('sign-in and deleting an account stay small', async () => {
  const { googleToken } = await import('./helpers.js');
  await measure('POST /auth/google (existing user)', 'POST', '/auth/google', { body: { idToken: await googleToken({ email: 'other1@example.test', sub: 'sub-other1@example.test' }) } });
  const d = await measure('DELETE /me (30 trips)', 'DELETE', '/me', { token: others[2].token });
  assert.ok(d.queries <= 6, `queries ${d.queries}`);
  assert.equal((await ctx.raw.prepare('SELECT count(*) AS n FROM trips WHERE user_id = ?1').bind(others[2].id).first()).n, 0);
});
