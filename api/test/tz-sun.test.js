import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { offsetMs, zonedToUtc, localParts, localMidnightUtc, HOUR } from '../engine/tz.js';
import { sunOnLocalDate } from '../engine/sun.js';
const SunCalc = createRequire(import.meta.url)('suncalc');
const airports = JSON.parse(readFileSync(new URL('../engine/airports.json', import.meta.url)));
const ap = (c) => airports.find((a) => a[0] === c);

test('time zone offsets and round trips', () => {
  assert.equal(offsetMs('Australia/Melbourne', Date.UTC(2026, 11, 16)) / HOUR, 11);
  assert.equal(offsetMs('Europe/London', Date.UTC(2026, 11, 16)) / HOUR, 0);
  assert.equal(offsetMs('Europe/London', Date.UTC(2026, 6, 16)) / HOUR, 1);
  assert.equal(offsetMs('Asia/Kolkata', Date.UTC(2026, 6, 16)) / HOUR, 5.5);
  assert.equal(offsetMs('Pacific/Honolulu', Date.UTC(2026, 6, 16)) / HOUR, -10);
  for (const [tz, y, mo, d, h, mi] of [['Australia/Melbourne', 2026, 12, 16, 19, 22], ['America/New_York', 2026, 3, 8, 12, 0], ['Europe/Paris', 2026, 10, 25, 1, 30]]) {
    const u = zonedToUtc(tz, y, mo, d, h, mi);
    const p = localParts(tz, u);
    assert.deepEqual([p.y, p.mo, p.d, p.h, p.mi], [y, mo, d, h, mi]);
  }
});

test('DST days: local midnight to midnight is 23 or 25 hours', () => {
  // Melbourne spring forward Sunday 4 Oct 2026, fall back Sunday 4 Apr 2027 (as of tzdata)
  const a = zonedToUtc('Australia/Melbourne', 2026, 10, 4, 0, 0), b = zonedToUtc('Australia/Melbourne', 2026, 10, 5, 0, 0);
  assert.equal((b - a) / HOUR, 23);
  const c = zonedToUtc('Europe/London', 2026, 10, 25, 0, 0), d = zonedToUtc('Europe/London', 2026, 10, 26, 0, 0);
  assert.equal((d - c) / HOUR, 25);
  assert.equal(localMidnightUtc('Australia/Melbourne', zonedToUtc('Australia/Melbourne', 2026, 12, 16, 19, 22)), zonedToUtc('Australia/Melbourne', 2026, 12, 16, 0, 0));
});

test('sunrise and sunset agree with suncalc within 3 minutes (many places and seasons)', () => {
  const cases = [['MEL', 2026, 12, 16], ['MEL', 2026, 6, 21], ['SYD', 2026, 12, 21], ['LHR', 2026, 12, 21], ['LHR', 2026, 6, 21],
    ['JFK', 2026, 3, 20], ['HNL', 2026, 7, 4], ['AKL', 2026, 1, 15], ['NRT', 2026, 9, 23], ['SIN', 2026, 5, 5], ['LAX', 2026, 11, 2],
    ['DXB', 2026, 8, 1], ['GRU', 2026, 12, 21], ['CPT', 2026, 6, 21], ['ANC', 2026, 12, 21], ['SVO', 2026, 4, 10]];
  for (const [code, y, mo, d] of cases) {
    const a = ap(code); assert.ok(a, code);
    const [, , , , lat, lon, tz] = a;
    const mine = sunOnLocalDate(lat, lon, tz, y, mo, d);
    const noon = zonedToUtc(tz, y, mo, d, 12, 0);
    const ref = SunCalc.getTimes(new Date(noon), lat, lon);
    assert.ok(mine.rise && mine.set, `${code} has sun events`);
    assert.ok(Math.abs(mine.rise - ref.sunrise.getTime()) < 3 * 60000, `${code} sunrise off by ${(mine.rise - ref.sunrise.getTime()) / 60000} min`);
    assert.ok(Math.abs(mine.set - ref.sunset.getTime()) < 3 * 60000, `${code} sunset off by ${(mine.set - ref.sunset.getTime()) / 60000} min`);
  }
});

test('polar day and night', () => {
  const tromso = [69.68, 18.92, 'Europe/Oslo'];
  assert.equal(sunOnLocalDate(...tromso, 2026, 6, 21).polar, 'day');
  assert.equal(sunOnLocalDate(...tromso, 2026, 12, 21).polar, 'night');
});

test('airport list sanity', () => {
  assert.ok(airports.length > 3500);
  assert.equal(new Set(airports.map((a) => a[0])).size, airports.length);
  for (const a of airports) assert.match(a[0], /^[A-Z0-9]{3}$/);
  assert.equal(ap('MEL')[6], 'Australia/Melbourne');
  assert.equal(ap('NRT')[6], 'Asia/Tokyo');
});
