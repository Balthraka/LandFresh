import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DISCLAIMER } from '../web/src/util.js';
import { EVIDENCE } from '../engine/rates.js';

const root = new URL('../', import.meta.url);
const files = [
  ...['engine', 'web/src', 'legal', 'src'].flatMap(d => readdirSync(new URL(d + '/', root)).filter(f => /\.(js|html)$/.test(f)).map(f => d + '/' + f)),
  'web/template.html',
];

test('no melatonin dose anywhere: no milligram or microgram amounts in the planner, the page, the legal pages or the Worker', () => {
  for (const f of files) {
    const t = readFileSync(new URL(f, root), 'utf8');
    assert.ok(!/\b\d+(\.\d+)?\s?(mg|mcg|µg|ug|milligrams?|micrograms?)\b/i.test(t), f);
  }
});

test('the disclaimer on every screen says wellness guidance, population averages, and doctor or pharmacist', () => {
  for (const must of ['general wellness guidance', 'not medical advice', 'average', 'doctor or pharmacist', 'melatonin']) assert.ok(DISCLAIMER.toLowerCase().includes(must), must);
});

test('the page never claims that travelling east is harder', () => {
  for (const f of files) {
    const t = readFileSync(new URL(f, root), 'utf8');
    assert.ok(!/east\w* (is|are) (harder|worse)|harder to (fly|travel) east/i.test(t), f);
  }
});

// A step's words and its evidence grade are shown side by side, so they must not
// contradict each other. Melatonin once read "study results are mixed" while its own
// chip said Strong evidence.
test('an A-graded step is not hedged in its own wording', () => {
  const src = readFileSync(new URL('../web/src/views.js', import.meta.url), 'utf8');
  const line = src.split('\n').find((l) => l.includes("e.kind === 'melatonin'"));
  assert.ok(line, 'melatonin wording not found');
  assert.equal(EVIDENCE.melatonin.grade, 'A');
  for (const hedge of ['results are mixed', 'may help some people', 'evidence is weak', 'unproven']) {
    assert.ok(!line.toLowerCase().includes(hedge), `melatonin is graded A but its wording says "${hedge}"`);
  }
});
