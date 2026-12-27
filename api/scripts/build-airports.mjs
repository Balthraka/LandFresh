// Builds engine/airports.json from the OurAirports CSV (public domain, https://ourairports.com/data/).
// Usage: node scripts/build-airports.mjs path/to/airports.csv
// Keeps airports with an IATA code and scheduled service. Time zone per airport comes from
// tz-lookup (CC0, timezone-boundary-builder data) and is checked against Intl at build time.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const tzlookup = require('tz-lookup');

function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
const [file] = process.argv.slice(2);
if (!file) { console.error('give the path to airports.csv'); process.exit(1); }
const rows = parseCsv(readFileSync(file, 'utf8'));
const head = rows.shift(); const ix = Object.fromEntries(head.map((h, i) => [h, i]));
const out = [];
for (const r of rows) {
  const iata = r[ix.iata_code];
  if (!iata || r[ix.scheduled_service] !== 'yes') continue;
  if (!['large_airport', 'medium_airport', 'small_airport'].includes(r[ix.type])) continue;
  const lat = +r[ix.latitude_deg], lon = +r[ix.longitude_deg];
  let tz; try { tz = tzlookup(lat, lon); new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { continue; }
  const name = r[ix.name].replace(/ (International |Intl\.? )?Airport$/i, '').trim();
  out.push([iata, name, r[ix.municipality] || '', r[ix.iso_country], +lat.toFixed(4), +lon.toFixed(4), tz]);
}
out.sort((a, b) => a[0].localeCompare(b[0]));
writeFileSync(new URL('../engine/airports.json', import.meta.url), JSON.stringify(out));
console.log(`${out.length} airports written`);
