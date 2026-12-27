import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = f => readFileSync(new URL('../legal/' + f, import.meta.url), 'utf8');
const privacy = read('privacy.html'), about = read('index.html');

test('the privacy page says what is stored, where, for how long, and how to download and delete', () => {
  for (const must of ['usual bedtime and wake time', 'caffeine', 'airports and times of your flights', 'day-by-day plan', 'expires after 7 days', 'Cloudflare', 'GitHub Pages',
    'Download my data', 'Delete my data', 'does not sell', 'does not use analytics', 'does not send you email', 'does not use your location', 'Google', 'not medical advice', 'where you will be and when']) {
    assert.ok(privacy.includes(must), must);
  }
});

test('the about page carries the wellness framing, the population-average caveat and the melatonin wording', () => {
  for (const must of ['general wellness guidance, not medical advice', 'average people', 'doctor or pharmacist', 'prescription-only in Australia', 'never a dose', 'invite-only']) assert.ok(about.includes(must), must);
});

test('the pages carry no email address, no placeholder and no owner name: the contact is the person who invited you', () => {
  for (const t of [privacy, about]) assert.ok(!/[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9-]+\.[a-z]{2,}/i.test(t), 'an address appears on a public page');
  assert.equal((privacy.match(/CONTACT-EMAIL-HERE/g) || []).length, 0, 'the placeholder is still there');
  assert.ok(privacy.includes('ask the person who invited you'), 'the invite-only contact line is missing');
  // The owner stays anonymous on pages anyone can read. Neither word is written literally here, so the
  // public copy of this repo carries no owner name either: the handle is read from wrangler.toml, and
  // the first name is built at run time.
  const handle = (readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').match(/https:\/\/([a-z0-9-]+)\.github\.io/i) || [])[1];
  const names = [handle, String.fromCharCode(84, 105, 109)].filter(Boolean);
  for (const t of [privacy, about]) for (const word of names) {
    assert.ok(!new RegExp('\\b' + word + '\\b', 'i').test(t), 'a public page names the owner');
  }
});

test('the pages load no outside scripts, fonts or trackers', () => {
  for (const t of [privacy, about, read('style.css')]) assert.ok(!/<script|https?:\/\/(?!www\.w3\.org)/i.test(t.replace(/href="privacy\.html"/g, '')), 'outside reference');
});

// The privacy page must account for every outside host the page can contact. PRIVACY-HOSTS.md is the
// list test-web/e2e-real.py enforces at runtime; this keeps the public page in step with it.
test('the privacy page names every outside host, and says backups exist', () => {
  for (const host of ['accounts.google.com', 'workers.dev', 'GitHub Pages']) {
    assert.ok(privacy.includes(host), `the privacy page does not name ${host}`);
  }
  assert.match(privacy, /backup/i, 'the privacy page does not mention backups');
  assert.ok(!/email the address below/i.test(privacy), 'the page still points at an address it no longer has');
});

// README.md of the PUBLIC copy (docs/PUBLIC-README.md). Anyone can read it, so it says the app is
// invite-only, never mentions a private repo, and names nobody.
test('the public README says invite-only, names no private repo and no owner', () => {
  // In this repo it is docs/PUBLIC-README.md; in the public copy that file IS README.md.
  const src = new URL('../docs/PUBLIC-README.md', import.meta.url);
  const pub = readFileSync(existsSync(src) ? src : new URL('../README.md', import.meta.url), 'utf8');
  assert.match(pub, /invite-only/i, 'the public README does not say it is invite-only');
  assert.ok(!/private repo/i.test(pub), 'the public README mentions a private repo');
  const handle = (readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').match(/https:\/\/([a-z0-9-]+)\.github\.io/i) || [])[1];
  for (const word of [handle, String.fromCharCode(84, 105, 109)].filter(Boolean)) {
    assert.ok(!new RegExp('\\b' + word + '\\b', 'i').test(pub), 'the public README names the owner');
  }
  assert.ok(pub.split('\n').length <= 30, 'the public README is meant to be short');
});
