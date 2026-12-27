import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setPageConfig } from '../scripts/set-page-config.mjs';

const dir = mkdtempSync(join(tmpdir(), 'lf-page-'));
const built = join(dir, 'built.html');
execFileSync(process.execPath, ['scripts/build-web.mjs', '--out', built], { cwd: fileURLToPath(new URL('..', import.meta.url)) });
const html = readFileSync(built, 'utf8');
const good = { api: 'https://landfresh-api.YOUR-SUBDOMAIN.workers.dev/', client: '12345-abc.apps.googleusercontent.com', legal: 'https://example.github.io/legal/landfresh/' };

test('the production build keeps the three placeholders and holds no test code, no mock, no secret', () => {
  for (const p of ['__API_BASE__', '__GOOGLE_CLIENT_ID__', '__LEGAL_URL__']) assert.ok(html.includes(p), p);
  assert.ok(!html.includes('mock-token') && !html.includes('__mock'), 'mock API must not be in the production page');
  assert.ok(!/<script[^>]+src=/i.test(html), 'no external script tags (Google sign-in is added by the page itself)');
  assert.ok(!/BEGIN (RSA |EC )?PRIVATE KEY|client_secret|GOCSPX-/.test(html));
  assert.ok(html.includes('accounts.google.com/gsi/client'), 'the one outside script it loads');
});

test('set-page-config fills every placeholder, trims a trailing slash, and the result has none left', () => {
  const out = setPageConfig(html, good);
  assert.ok(out.includes('https://landfresh-api.YOUR-SUBDOMAIN.workers.dev') && !out.includes('workers.dev/'));
  assert.ok(out.includes(good.client) && out.includes(good.legal));
  for (const p of ['__API_BASE__', '__GOOGLE_CLIENT_ID__', '__LEGAL_URL__']) assert.ok(!out.includes(p), p);
});

test('set-page-config refuses http, junk, a wrong client id, extra URL parts, and an already-configured page', () => {
  assert.throws(() => setPageConfig(html, { ...good, api: 'http://landfresh-api.example.workers.dev' }), /plain https/);
  assert.throws(() => setPageConfig(html, { ...good, api: 'landfresh-api' }), /web address/);
  assert.throws(() => setPageConfig(html, { ...good, api: 'https://x.example/?a=1' }), /plain https/);
  assert.throws(() => setPageConfig(html, { ...good, api: 'https://user' + ':pw' + '@' + 'x.example' }), /plain https/);
  assert.throws(() => setPageConfig(html, { ...good, client: 'my-client' }), /client/);
  assert.throws(() => setPageConfig(html, { ...good, client: '123-abc.apps.googleusercontent.com.evil.example' }), /client/);
  assert.throws(() => setPageConfig(html, { ...good, legal: '' }), /web address/);
  assert.throws(() => setPageConfig(setPageConfig(html, good), good), /already configured/);
});

test('the command line writes the file and prints a sha256 that matches it', () => {
  const out = join(dir, 'out.html');
  const res = execFileSync(process.execPath, ['scripts/set-page-config.mjs', built, out, '--api', good.api, '--client', good.client, '--legal', good.legal], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' });
  assert.ok(res.includes(createHash('sha256').update(readFileSync(out)).digest('hex')));
  assert.ok(!readFileSync(out, 'utf8').includes('__API_BASE__'));
});
