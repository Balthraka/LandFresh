import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { makeEnv, setupProviders, call, googleToken } from './helpers.js';

before(async () => { await setupProviders(); });

// scripts/invite.mjs is what the owner runs against the real database: its SQL must produce a row
// the core accepts. Nothing here touches a live database — Miniflare, a made-up address.
test('the invite script writes a user that can sign in with Google (private mode)', async () => {
  const { execFileSync } = await import('node:child_process');
  // process.execPath and an absolute path: no dependence on the current folder or on `node` being found by name (Windows)
  const script = fileURLToPath(new URL('../scripts/invite.mjs', import.meta.url));
  const sql = execFileSync(process.execPath, [script, '--email', 'Invited@Example.test', '--name', 'Inv'], { encoding: 'utf8' });
  const c = await makeEnv();
  try {
    await c.raw.prepare(sql.trim().replace(/;$/, '')).run();
    const row = await c.raw.prepare('SELECT email, name, created_at FROM users').first();
    assert.equal(row.email, 'invited@example.test', 'the address is stored lowercase');
    assert.equal(row.name, 'Inv');
    assert.ok(!Number.isNaN(Date.parse(row.created_at)) && String(row.created_at).includes('T'),
      'created_at is ISO text: ' + row.created_at);
    const r = await call(c.env, 'POST', '/auth/google', { body: { idToken: await googleToken({ email: 'invited@example.test', sub: 'inv-1' }) } });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.email, 'invited@example.test');
  } finally { c.close(); }
});

// The columns the script writes must still match the table after any future migration.
test('the invite SQL names exactly the columns LandFresh users has', async () => {
  const c = await makeEnv();
  try {
    const cols = (await c.raw.prepare('PRAGMA table_info(users)').all()).results.map((r) => r.name).sort();
    assert.deepEqual(cols, ['created_at', 'email', 'id', 'name'],
      'users table changed: scripts/invite.mjs INSERT must be updated to match');
  } finally { c.close(); }
});

// Private mode: an address nobody invited is refused, so the script is the only way in.
test('an uninvited address is refused', async () => {
  const c = await makeEnv();
  try {
    const r = await call(c.env, 'POST', '/auth/google', { body: { idToken: await googleToken({ email: 'stranger@example.test', sub: 'str-1' }) } });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'not_invited');
  } finally { c.close(); }
});
