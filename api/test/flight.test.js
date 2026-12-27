import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { airportIndex } from '../engine/planner.js';
import { estimateFlightMs, estimateArrival, fmtDuration } from '../engine/flight.js';

const ap = airportIndex(JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url))));
const hours = (a, b) => estimateFlightMs(ap.get(a), ap.get(b)) / 3600000;

test('estimates are within an hour of usual scheduled times', () => {
  // [from, to, typical scheduled hours]
  for (const [a, b, real] of [['MEL', 'SIN', 8], ['SIN', 'LHR', 14], ['LHR', 'SIN', 13], ['SYD', 'MEL', 1.5], ['MEL', 'LAX', 14.5], ['LAX', 'MEL', 16], ['JFK', 'LHR', 7]]) {
    assert.ok(Math.abs(hours(a, b) - real) <= 1, `${a}-${b}: ${hours(a, b).toFixed(2)} h, expected about ${real}`);
  }
});

test('arrival is departure plus the estimate, and nothing without both ends', () => {
  const d = Date.UTC(2027, 0, 20, 10);
  assert.equal(estimateArrival(ap.get('MEL'), ap.get('SIN'), d), d + estimateFlightMs(ap.get('MEL'), ap.get('SIN')));
  assert.equal(estimateArrival(ap.get('MEL'), undefined, d), null);
  assert.equal(estimateArrival(ap.get('MEL'), ap.get('MEL'), d), null);
  assert.equal(estimateArrival(ap.get('MEL'), ap.get('SIN'), null), null);
  assert.equal(fmtDuration(8 * 3600000 + 5 * 60000), '8 h 05 m');
});
