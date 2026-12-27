// Circadian pacemaker: St Hilaire et al. 2007 version of the Kronauer/Forger
// model (three states: x, xc, n; light and wake inputs). Port of the equations
// as implemented in the MIT-licensed Arcascope `circadian` package
// (Hilaire07), checked against it by test/model.test.js.
// Time t is in hours on one continuous timeline; the sleep term uses t mod 24,
// so t = 0 must be midnight on the home clock (the planner guarantees this).

export const DEFAULTS = Object.freeze({
  taux: 24.2, G: 37.0, k: 0.55, mu: 0.13, beta: 0.007, q: 1 / 3, rho: 0.032,
  I0: 9500.0, p: 0.5, a0: 0.1, phi_xcx: -2.98, phi_ref: 0.97, cbt_to_dlmo: 7.0,
});

// Reference start state (Hilaire07 default); real starts come from equilibrate().
export const DEFAULT_STATE = Object.freeze([-0.0480751, -1.22504441, 0.51854818]);

const mod = (a, n) => ((a % n) + n) % n;

export function deriv(P, t, s, light, wake) {
  const x = s[0], xc = s[1], n = s[2];
  const alpha = P.a0 * Math.pow(light / P.I0, P.p) * (light / (light + 100.0));
  const Bhat = P.G * (1 - n) * alpha * (1 - 0.4 * x) * (1 - 0.4 * xc);
  const sigma = wake < 0.5 ? 1.0 : 0.0;
  const cbtLocal = ((P.phi_xcx + P.phi_ref) * 24.0) / (2 * Math.PI);
  const psi = mod(mod(t, 24) - cbtLocal, 24);
  let Nsh = P.rho * (1.0 / 3.0 - sigma);
  if (psi > 16.5 && psi < 21.0) Nsh = P.rho * (1.0 / 3.0);
  const Ns = Nsh * (1 - Math.tanh(10.0 * x));
  const muTerm = P.mu * (x / 3.0 + (4.0 / 3.0) * x ** 3 - (256.0 / 105.0) * x ** 7);
  const tauTerm = (24.0 / (0.99729 * P.taux)) ** 2 + P.k * Bhat;
  const f = Math.PI / 12.0;
  return [
    f * (xc + muTerm + Bhat + Ns),
    f * (P.q * Bhat * xc - x * tauTerm),
    60.0 * (alpha * (1 - n) - P.beta * n),
  ];
}

// One RK4 step ending at time t (input held constant over the step, as in the reference).
export function step(P, t, s, dt, light, wake) {
  const k1 = deriv(P, t, s, light, wake);
  const k2 = deriv(P, t, [s[0] + (k1[0] * dt) / 2, s[1] + (k1[1] * dt) / 2, s[2] + (k1[2] * dt) / 2], light, wake);
  const k3 = deriv(P, t, [s[0] + (k2[0] * dt) / 2, s[1] + (k2[1] * dt) / 2, s[2] + (k2[2] * dt) / 2], light, wake);
  const k4 = deriv(P, t, [s[0] + k3[0] * dt, s[1] + k3[1] * dt, s[2] + k3[2] * dt], light, wake);
  return [
    s[0] + (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]),
    s[1] + (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]),
    s[2] + (dt / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]),
  ];
}

// Integrate over a uniform grid t0, t0+dt, ... Input at index i drives the step ending at t_i.
// input(i, t) -> [lux, wake]. Returns {time[], states[]} including the start state.
export function integrate(P, state0, t0, steps, dt, input) {
  const time = new Float64Array(steps + 1);
  const states = new Array(steps + 1);
  time[0] = t0; states[0] = state0;
  let s = state0;
  for (let i = 1; i <= steps; i++) {
    const t = t0 + i * dt;
    const [lux, wake] = input(i, t);
    s = step(P, t, s, dt, lux, wake);
    time[i] = t; states[i] = s;
  }
  return { time, states };
}

// CBTmin markers: troughs of x at least minGap hours apart, plus phi_ref (as the reference does).
export function cbtMarkers(P, traj, minGap = 13.0) {
  const { time, states } = traj;
  const dt = time[1] - time[0];
  const need = Math.ceil(minGap / dt);
  const peaks = [];
  for (let i = 1; i < states.length - 1; i++) {
    const a = states[i - 1][0], b = states[i][0], c = states[i + 1][0];
    if (b < a && b <= c) peaks.push(i);   // local minimum of x
  }
  // keep the deepest trough within each minGap window (greedy by depth, like scipy find_peaks distance)
  const order = peaks.slice().sort((p, q) => states[p][0] - states[q][0]);
  const kept = [];
  for (const p of order) if (kept.every((q) => Math.abs(q - p) >= need)) kept.push(p);
  kept.sort((a, b) => a - b);
  return kept.map((i) => time[i] + P.phi_ref);
}

export const dlmoFromCbt = (P, cbt) => cbt - P.cbt_to_dlmo;
