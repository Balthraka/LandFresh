// Bundles web/src (React, htm, the engine and the airport list) into one web/index.html.
// Usage: node scripts/build-web.mjs [--mock] [--api URL] [--client ID] [--legal URL] [--out file]
// Without --api/--client/--legal the three placeholders stay in the page; scripts/set-page-config.mjs fills them later.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const mock = flag('--mock');
const out = val('--out', fileURLToPath(new URL('../web/index.html', import.meta.url)));
const res = await build({
  entryPoints: [fileURLToPath(new URL('../web/src/main.js', import.meta.url))],
  bundle: true, minify: true, write: false, format: 'iife', target: ['es2020'], legalComments: 'none',
  define: { __MOCK__: String(mock), 'process.env.NODE_ENV': '"production"' },
  loader: { '.json': 'json' }, splitting: false,
});
let js = res.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
if (!mock) {
  js = js.replaceAll('__API_BASE__', val('--api', '__API_BASE__')).replaceAll('__GOOGLE_CLIENT_ID__', val('--client', '__GOOGLE_CLIENT_ID__')).replaceAll('__LEGAL_URL__', val('--legal', '__LEGAL_URL__'));
}
const css = readFileSync(new URL('../web/src/style.css', import.meta.url), 'utf8');
const tpl = readFileSync(new URL('../web/template.html', import.meta.url), 'utf8');
const page = tpl.replace('/*CSS*/', () => css).replace('/*JS*/', () => js);
writeFileSync(out, page);
console.log(`${out}  ${page.length} bytes  sha256 ${createHash('sha256').update(page).digest('hex').slice(0, 16)}`);
