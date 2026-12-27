// Runs the real Worker in workerd (local only, nothing is deployed) at the compatibility_date in wrangler.toml, with a throwaway
// local database, and checks the main behaviours. Works on Windows too.   Usage: npm run smoke
import { startLocalWorker } from './local-worker.mjs';

const w = await startLocalWorker({ port: 8799 });
let fail = 0;
const A = { Authorization: 'Bearer ' + w.token };
const J = { ...A, 'content-type': 'application/json' };
async function check(want, what, path, init = {}) {
  const r = await fetch(w.base + path, init);
  if (r.status === want) console.log('ok   ' + what); else { console.log(`FAIL ${what} (wanted ${want}, got ${r.status})`); fail = 1; }
  return r;
}
const trip = v => JSON.stringify({ name: 'Smoke', version: v, data: { legs: [{ from: 'MEL', to: 'LHR', depart: 1800000000000, arrive: 1800000000000 + 79_200_000 }], startEarlyDays: 1, shortTrip: false, decisions: [], missed: [], done: [] } });
try {
  await check(401, 'no token', '/trips');
  await check(403, 'unlisted origin', '/trips', { headers: { Origin: 'https://evil.example' } });
  await check(204, 'preflight from the app origin', '/trips', { method: 'OPTIONS', headers: { Origin: 'https://YOUR-NAME.github.io' } });
  await check(404, 'undecodable path', '/trips/%', { headers: A });
  await check(200, 'GET /me', '/me', { headers: A });
  await check(200, 'GET /profile (empty)', '/profile', { headers: A });
  await check(200, 'PUT trip', '/trips/smoke-0001', { method: 'PUT', headers: J, body: trip(0) });
  await check(200, 'GET /trips', '/trips', { headers: A });
  await check(409, 'stale edit', '/trips/smoke-0001', { method: 'PUT', headers: J, body: trip(7) });
  await check(400, 'bad airport', '/trips/smoke-0002', { method: 'PUT', headers: J, body: trip(0).replace('LHR', 'lhr') });
  await check(200, 'GET /export', '/export', { headers: A });
  await check(404, 'no Microsoft route', '/auth/microsoft', { method: 'POST', headers: J, body: '{}' });
  await check(503, 'sign-in with no Google client id configured answers 503, not a crash', '/auth/google', { method: 'POST', headers: J, body: '{"idToken":"x"}' });
  await check(200, 'logout', '/me/logout', { method: 'POST', headers: A });
  await check(401, 'after logout', '/me', { headers: A });
} finally { w.stop(); }
process.exit(fail);
