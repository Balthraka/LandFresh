import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeEnv, ORIGIN } from './helpers.js';
import { handle } from '../src/index.js';

const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
const val = k => new RegExp('^' + k + '\\s*=\\s*"([^"]*)"', 'm').exec(toml)?.[1];

test('wrangler.toml: private, 7-day sessions, logs on, no preview URLs, no localhost, no wildcard, no Microsoft', () => {
  assert.equal(val('name'), 'landfresh-api');
  assert.equal(val('SESSION_DAYS'), '7');
  assert.equal(val('ALLOW_SIGNUPS'), 'false');
  assert.equal(val('MS_CLIENT_ID'), '');
  assert.match(toml, /\[observability\]\s*\nenabled = true/);
  assert.match(toml, /preview_urls = false/);
  assert.equal(val('compatibility_date'), '2026-11-01');
  assert.equal(val('ALLOWED_ORIGINS'), 'https://YOUR-NAME.github.io');
  assert.ok(!/localhost|127\.0\.0\.1/.test(val('ALLOWED_ORIGINS')));
  assert.ok(!val('ALLOWED_ORIGINS').includes('*'));
  assert.equal(val('database_name'), 'landfresh');
});

test('wrangler.toml holds no secret: only a public client id and a database id', () => {
  assert.ok(!/secret|password|private_key|BEGIN /i.test(toml.replace(/^#.*$/gm, '')));
});

test('every reply (success, error, preflight, forbidden origin) carries nosniff and Referrer-Policy', async () => {
  const c = await makeEnv({});
  try {
    const cases = [
      new Request('https://w.test/me'),                                                        // 401
      new Request('https://w.test/nope', { headers: { origin: ORIGIN } }),                     // 404
      new Request('https://w.test/me', { method: 'OPTIONS', headers: { origin: ORIGIN } }),    // preflight
      new Request('https://w.test/me', { headers: { origin: 'https://evil.example' } }),       // 403
    ];
    for (const req of cases) {
      const res = await handle(req, c.env);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', req.url + ' ' + res.status);
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(res.headers.get('cache-control') ?? 'no-store', 'no-store');
    }
  } finally { await c.close(); }
});

test('core/ is the shared copy: no test-only settings and no edits (hash check is scripts/check-core.mjs)', () => {
  for (const f of ['app.js', 'auth.js', 'jwt.js', 'util.js']) {
    const t = readFileSync(new URL('../core/' + f, import.meta.url), 'utf8');
    assert.ok(!/process\.env|TEST_MODE|SKIP_AUTH/.test(t), f);
  }
});
