// Entrain the model to a habitual 24 h schedule and build a lookup that turns any model state
// into "hours since the body-clock low point (CBTmin marker)". Works for states that are off the
// entrained cycle by using the state's angle in the (x, -xc) plane, as the reference package does.
import { integrate, step } from './model.js';

const TWO_PI = 2 * Math.PI;
const wrap2pi = (a) => ((a % TWO_PI) + TWO_PI) % TWO_PI;

// input24(h) -> [lux, wake] for model hour h in [0, 24). Returns entrained state at h = 0 plus the table.
export function entrain(P, input24, dt, loops = 25) {
  const n = Math.round(24 / dt);
  let s = [-0.0480751, -1.22504441, 0.51854818];
  let prev = null;
  for (let l = 0; l < loops; l++) {
    const tr = integrate(P, s, 0, n, dt, (i, t) => input24(t % 24));
    s = tr.states[n];
    if (prev && Math.abs(prev[0] - s[0]) + Math.abs(prev[1] - s[1]) < 1e-9) break;
    prev = s;
  }
  // one more cycle, recorded
  const tr = integrate(P, s, 0, n, dt, (i, t) => input24(t % 24));
  const xs = tr.states.map((v) => v[0]);
  // deepest trough of x with a parabolic refinement
  let mi = 1;
  for (let i = 1; i < n; i++) if (xs[i] < xs[mi]) mi = i;
  const a = xs[mi - 1], b = xs[mi], c = xs[mi + 1];
  const denom = a - 2 * b + c;
  const tMin = tr.time[mi] + (denom !== 0 ? (dt * (a - c)) / (2 * denom) : 0); // marker time (model hours)
  const ang = (v) => Math.atan2(-v[1], v[0]);
  const phiMin = ang(tr.states[mi]);
  // angle swept from the marker, in the direction of motion
  const dirRaw = wrap2pi(ang(tr.states[(mi + 1) % n]) - ang(tr.states[mi]));
  const dir = dirRaw < Math.PI ? 1 : -1;
  const theta = (v) => wrap2pi(dir * (ang(v) - phiMin));
  const table = [];
  for (let j = 0; j < n; j++) {
    const idx = (mi + j) % n;
    let h = tr.time[idx] - tMin; if (h < 0) h += 24;
    table.push([theta(tr.states[idx]), h]);
  }
  table.sort((p, q) => p[0] - q[0]);
  const hoursSince = (state) => {
    const th = theta(state);
    let lo = 0, hi = table.length - 1;
    if (th <= table[0][0]) { lo = table.length - 1; hi = 0; }
    else if (th >= table[hi][0]) { lo = hi; hi = 0; }
    else { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (table[m][0] <= th) lo = m; else hi = m; } }
    const [t0, h0] = table[lo], [t1, h1] = table[hi];
    let dTheta = t1 - t0; if (dTheta <= 0) dTheta += TWO_PI;
    let frac = th - t0; if (frac < 0) frac += TWO_PI;
    let dH = h1 - h0; if (dH <= 0) dH += 24;
    return (h0 + (dH * frac) / dTheta) % 24;
  };
  return { stateMidnight: tr.states[0], markerHour: tMin % 24, hoursSince, dir };
}
