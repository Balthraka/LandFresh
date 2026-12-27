import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULTS, integrate, cbtMarkers } from '../engine/model.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/hilaire07-reference.json', import.meta.url)));

test('JS model matches the reference Hilaire07 implementation (5 days, shifting schedule)', () => {
  const steps = fx.lux.length - 1;
  const traj = integrate(DEFAULTS, fx.state0, fx.t0, steps, fx.dt, (i) => [fx.lux[i], fx.wake[i]]);
  let worst = 0;
  for (let i = 0; i <= steps; i++) for (let j = 0; j < 3; j++) {
    worst = Math.max(worst, Math.abs(traj.states[i][j] - fx.states[i][j]));
  }
  assert.ok(worst < 1e-9, `largest state difference ${worst}`);
  const cbt = cbtMarkers(DEFAULTS, traj);
  assert.equal(cbt.length, fx.cbt.length);
  cbt.forEach((c, i) => assert.ok(Math.abs(c - fx.cbt[i]) < 1e-6, `cbt ${i}: ${c} vs ${fx.cbt[i]}`));
});
