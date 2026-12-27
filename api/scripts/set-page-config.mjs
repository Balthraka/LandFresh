#!/usr/bin/env node
// Fills the three public addresses into the built page and prints its sha256. No packages needed (plain Node).
//   node scripts/set-page-config.mjs <built-page.html> <output.html> --api https://landfresh-api.<name>.workers.dev \
//        --client <id>.apps.googleusercontent.com --legal https://<name>.github.io/<legal-site>/landfresh/
// Refuses anything that is not an https address or a Google client id, and a page that is missing a placeholder
// (already configured, or not the built page).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function setPageConfig(html, { api, client, legal }) {
  const https = (u, what) => { let x; try { x = new URL(u); } catch { throw new Error(`${what} is not a web address`); }
    if (x.protocol !== 'https:' || x.username || x.password || x.search || x.hash) throw new Error(`${what} must be a plain https address`); return u; };
  const apiUrl = https(api, '--api').replace(/\/+$/, '');   // the page adds paths itself
  if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(client || '')) throw new Error('--client must look like 12345-abc.apps.googleusercontent.com');
  const legalUrl = https(legal, '--legal');
  for (const p of ['__API_BASE__', '__GOOGLE_CLIENT_ID__', '__LEGAL_URL__']) if (!html.includes(p)) throw new Error(`the page has no ${p}: is it already configured, or not the built page?`);
  const out = html.replaceAll('__API_BASE__', apiUrl).replaceAll('__GOOGLE_CLIENT_ID__', client).replaceAll('__LEGAL_URL__', legalUrl);
  return out;
}

if (process.argv[1] && process.argv[1].endsWith('set-page-config.mjs')) {
  const a = process.argv.slice(2); const get = k => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : undefined; };
  const [inFile, outFile] = a.filter((x, i) => !x.startsWith('--') && !(a[i - 1] || '').startsWith('--'));
  if (!inFile || !outFile) { console.error('usage: node scripts/set-page-config.mjs <built-page.html> <output.html> --api <url> --client <id> --legal <url>'); process.exit(2); }
  try {
    const out = setPageConfig(readFileSync(inFile, 'utf8'), { api: get('api'), client: get('client'), legal: get('legal') });
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, out);
    console.log(`${outFile}  ${out.length} bytes  sha256 ${createHash('sha256').update(out).digest('hex')}`);
  } catch (e) { console.error('NOT WRITTEN: ' + e.message); process.exit(1); }
}
