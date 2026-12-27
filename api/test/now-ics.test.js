import test from 'node:test';
import assert from 'node:assert/strict';
import { plan } from '../engine/planner.js';
import { whatNow } from '../engine/now.js';
import { toIcs } from '../engine/ics.js';
import { airports, PROFILE, H, leg } from './helpers.js';

const legs = [leg('LHR', 'JFK', 2027, 3, 2, 10, 0, 8)];
const p = plan({ airports, profile: PROFILE, trip: { legs } });

test('what-now card: sleeping, light, in flight, before and after the plan', () => {
  const sleep = p.events.find((e) => e.kind === 'sleep' && !e.inFlight);
  const a = whatNow(p, sleep.start + H);
  assert.match(a.headline, /^Sleep now\. Wake at \d{1,2}(:\d\d)?\s(am|pm)\./);
  const seek = p.events.find((e) => e.kind === 'light_seek');
  assert.match(whatNow(p, seek.start + 10 * 60000).headline, /^Get bright light until \d{1,2}(:\d\d)?\s(am|pm)\./);
  assert.match(whatNow(p, legs[0].depart + 20 * 60000).clockNote, /body clock/);
  assert.match(whatNow(p, p.start - H).headline, /starts soon/);
  assert.match(whatNow(p, p.end + H).headline, /finished/);
  const mid = whatNow(p, seek.start - 3 * H);
  assert.ok(mid.headline.length > 5);
});

test('.ics export is valid enough: CRLF, folded lines, escaped text, alarms, no past events', () => {
  const ics = toIcs(p, { tripId: 't1', now: p.start });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  const n = (re) => (ics.match(re) || []).length;
  assert.equal(n(/BEGIN:VEVENT/g), n(/END:VEVENT/g));
  assert.equal(n(/BEGIN:VALARM/g), n(/BEGIN:VEVENT/g));
  assert.ok(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75));
  assert.match(ics, /not medical advice/);
  assert.equal(n(/SUMMARY:Flight/g), 0);
  const late = toIcs(p, { tripId: 't1', now: p.end + 10 * H });
  assert.equal((late.match(/BEGIN:VEVENT/g) || []).length, 0);
});
