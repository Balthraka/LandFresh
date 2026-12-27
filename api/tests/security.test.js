import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { routes } from '../src/routes.js';
import { createApp, userGuard, sha256Hex } from '../core/index.js';
import { makeEnv, setupProviders, call, inviteAndLogin, makeProfile, makeTripBody, putTrip, tripId, ORIGIN } from './helpers.js';

let ctx, A, B;
before(async () => {
  await setupProviders();
  ctx = await makeEnv();
  A = await inviteAndLogin(ctx, 'a@example.test');
  B = await inviteAndLogin(ctx, 'b@example.test');
});
after(() => ctx.close());

test('route table: only /auth/* routes are public, everything else uses the sign-in guard', () => {
  for (const r of routes) {
    if (r.guard === 'public') assert.ok(r.path.startsWith('/auth/'), `${r.method} ${r.path} is public but not under /auth/`);
    else assert.equal(r.guard, 'user', `${r.method} ${r.path} must use the 'user' guard`);
    if (r.path.startsWith('/auth/')) assert.equal(r.guard, 'public', r.path);
  }
  assert.ok(routes.some(r => r.guard === 'user'), 'there are protected routes');
  assert.ok(!routes.some(r => r.path === '/auth/microsoft'), 'LandFresh is Google sign-in only');
});

test('createApp refuses a route whose guard name does not exist', () => {
  assert.throws(() => createApp({ routes: [{ method: 'GET', path: '/x', guard: 'nope', handler: async () => new Response('') }], guards: { user: userGuard } }), /guards table/);
});

test('every protected route returns 401 with no token, a junk token, or an expired session', async () => {
  const expired = 'expiredtoken'.padEnd(43, 'x');
  await ctx.raw.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, \'2000-01-01T00:00:00.000000Z\', \'2000-01-02T00:00:00.000000Z\')')
    .bind(await sha256Hex(expired), A.id).run();
  for (const r of routes.filter(r => r.guard !== 'public')) {
    const path = r.path.replace(':id', 'trip-0001');
    for (const token of [undefined, 'junk', 'a'.repeat(43), expired]) {
      const res = await call(ctx.env, r.method, path, { token, body: r.method === 'GET' || r.method === 'DELETE' ? undefined : {} });
      assert.equal(res.status, 401, `${r.method} ${path} with token ${token}`);
    }
  }
});

test('user B cannot read, change or delete user A\'s profile or trips', async () => {
  assert.equal((await call(ctx.env, 'PUT', '/profile', { token: A.token, body: { profile: makeProfile(), version: 0 } })).status, 200);
  assert.equal((await putTrip(ctx, A.token, tripId(1), makeTripBody())).status, 200);

  assert.deepEqual((await call(ctx.env, 'GET', '/trips', { token: B.token })).body, []);
  assert.equal((await call(ctx.env, 'GET', '/profile', { token: B.token })).body.profile, null);
  assert.equal((await call(ctx.env, 'GET', '/trips/' + tripId(1), { token: B.token })).status, 404);
  // B writing A's trip id with A's version is stale for B: B has no such row
  assert.equal((await putTrip(ctx, B.token, tripId(1), makeTripBody({ name: 'hijack', version: 1 }))).status, 409);
  // B deleting A's trip id (with or without the version) deletes nothing of A's
  await call(ctx.env, 'DELETE', '/trips/' + tripId(1), { token: B.token });
  assert.equal((await call(ctx.env, 'DELETE', '/trips/' + tripId(1) + '?version=1', { token: B.token })).status, 409);
  assert.equal((await call(ctx.env, 'PUT', '/profile', { token: B.token, body: { profile: makeProfile({ bed: '22:00' }), version: 1 } })).status, 409);

  const a = await call(ctx.env, 'GET', '/trips/' + tripId(1), { token: A.token });
  assert.equal(a.status, 200); assert.equal(a.body.name, 'Trip to Testland'); assert.equal(a.body.version, 1);
  assert.equal((await call(ctx.env, 'GET', '/profile', { token: A.token })).body.profile.bed, '23:00');
  // the same id can exist for both users independently
  assert.equal((await putTrip(ctx, B.token, tripId(1), makeTripBody({ name: 'B own' }))).status, 200);
  assert.equal((await call(ctx.env, 'GET', '/trips/' + tripId(1), { token: A.token })).body.name, 'Trip to Testland');
});

test('a user id in a request body is ignored: data is always filed under the session user', async () => {
  const res = await putTrip(ctx, B.token, tripId(2), { ...makeTripBody(), user_id: A.id, data: { ...makeTripBody().data, user_id: A.id } });
  assert.equal(res.status, 200);
  const rows = await ctx.raw.prepare('SELECT user_id FROM trips WHERE id = ?1').bind(tripId(2)).all();
  assert.deepEqual(rows.results.map(r => r.user_id), [B.id]);
  const stored = await ctx.raw.prepare('SELECT data FROM trips WHERE id = ?1').bind(tripId(2)).first();
  assert.ok(!stored.data.includes('user_id'), 'unknown fields are dropped before storing');
});

test('delete my data removes only this user\'s rows in this app, and the user can no longer sign in', async () => {
  const C = await inviteAndLogin(ctx, 'c@example.test');
  await call(ctx.env, 'PUT', '/profile', { token: C.token, body: { profile: makeProfile(), version: 0 } });
  await putTrip(ctx, C.token, tripId(3), makeTripBody());
  const before = await call(ctx.env, 'GET', '/export', { token: A.token });
  const del = await call(ctx.env, 'DELETE', '/me', { token: C.token });
  assert.equal(del.status, 200);
  for (const t of ['users', 'trips', 'profiles', 'sessions', 'identities']) {
    const col = t === 'users' ? 'id' : 'user_id';
    const n = await ctx.raw.prepare(`SELECT count(*) AS n FROM ${t} WHERE ${col} = ?1`).bind(C.id).first();
    assert.equal(n.n, 0, t);
  }
  assert.equal((await call(ctx.env, 'GET', '/me', { token: C.token })).status, 401);
  const after = await call(ctx.env, 'GET', '/export', { token: A.token });
  assert.deepEqual({ ...after.body, exportedAt: 0 }, { ...before.body, exportedAt: 0 });
});

test('CORS allows only the app origin, never *', async () => {
  const ok = await call(ctx.env, 'GET', '/me', { token: A.token, origin: ORIGIN });
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const evil = await call(ctx.env, 'GET', '/me', { token: A.token, origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get('Access-Control-Allow-Origin'), null);
  const pre = await call(ctx.env, 'OPTIONS', '/trips', { origin: ORIGIN });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal((await call(ctx.env, 'OPTIONS', '/trips', { origin: 'https://evil.example' })).status, 403);
});

test('session tokens are stored hashed', async () => {
  const rows = await ctx.raw.prepare('SELECT token_hash FROM sessions').all();
  for (const r of rows.results) {
    assert.match(r.token_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(r.token_hash, A.token);
  }
});

test('sign-in reply shape is { token, user: { id, email, name } } and an uninvited email is refused', async () => {
  const { googleToken } = await import('./helpers.js');
  const ok = await call(ctx.env, 'POST', '/auth/google', { body: { idToken: await googleToken({ email: 'a@example.test', sub: 'sub-a@example.test' }) } });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body).sort(), ['token', 'user']);
  assert.deepEqual(Object.keys(ok.body.user).sort(), ['email', 'id', 'name']);
  const no = await call(ctx.env, 'POST', '/auth/google', { body: { idToken: await googleToken({ email: 'stranger@example.test', sub: 'x-sub' }) } });
  assert.equal(no.status, 403); assert.deepEqual(no.body, { error: 'not_invited' });
  assert.equal((await call(ctx.env, 'POST', '/auth/microsoft', { body: { idToken: 'x' } })).status, 404);
});
