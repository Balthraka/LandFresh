// The production page build against the real Worker in workerd (local only). Needs Chrome and python3 playwright.
//   node scripts/e2e-real.mjs
import { spawnSync } from 'node:child_process';
import { startLocalWorker } from './local-worker.mjs';

const PAGE_PORT = 18081, API_PORT = 18800;
const w = await startLocalWorker({ port: API_PORT, origin: `http://127.0.0.1:${PAGE_PORT}` });
let code = 1;
try {
  const page = '/tmp/landfresh-real/index.html';
  const b = spawnSync(process.execPath, ['scripts/build-web.mjs', '--api', w.base, '--client', 'local-test.apps.googleusercontent.com', '--out', page], { stdio: 'inherit' });
  if (b.status !== 0) throw new Error('page build failed');
  const t = spawnSync('python3', ['test-web/e2e-real.py'], { stdio: 'inherit', env: { ...process.env, BASE: w.base, TOKEN: w.token, PAGE: page, PAGE_PORT: String(PAGE_PORT) } });
  code = t.status ?? 1;
} finally { w.stop(); }
process.exit(code);
