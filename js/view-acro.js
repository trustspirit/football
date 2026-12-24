// Broadcast view: balls met off his feet. Each is a way down for Actions.dive: N is the leg he strikes with, F the other
// one; b tips him over towards (dx, dy).
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp } = isNode ? require('./view-math.js') : root.View.Math;
  const Body = isNode ? require('./view-body.js') : root.View.Body;
  const Actions = isNode ? require('./view-actions.js') : root.View.Actions;
  const { TL, HD } = Body;

  const D = (t, o) => ({ t, aN: 0, kN: 0, sN: 0.05, aF: 0, kF: 0, sF: 0.05, mN: 0, eN: 0.3, oN: 0.3, mF: 0, eF: 0.3, oF: 0.3, T: 0, side: 0, head: 0, b: 0, r: 0, ...o });
  const arms = (m, e, o) => ({ mN: m, eN: e, oN: o, mF: m, eF: e, oF: o });
  const KINDS = {
    overhead: {
      lead: 0.36, rise: 3.3, rest: 1.05, long: 0.72, h: [1.95, 2.3], // s to the strike; m/s; s; s; m
      keys: [
        D(-0.16, { aN: 0.5, kN: 0.95, aF: 0.4, kF: 0.85, ...arms(-0.5, 0.5, 0.35), T: 0.24, head: -0.55 }),
        D(0.03, { aN: -0.05, kN: 0.3, aF: 1.05, kF: 1.2, ...arms(0.9, 0.7, 0.75), T: -0.08, head: -0.5, b: 0.34 }),
        D(0.19, { aN: 0.35, kN: 1.25, aF: 1.6, kF: 0.85, ...arms(0.5, 0.4, 1.2), T: 0, head: -0.1, b: 1.05 }),
        D(0.36, { aN: 1.78, kN: 0.1, aF: 0.55, kF: 1.15, ...arms(-0.25, 0.3, 1.3), T: 0.18, head: 0.45, b: 1.52 }),
        D(0.5, { aN: 2.05, kN: 0.45, aF: 0.3, kF: 1.1, ...arms(-0.8, 0.25, 1.05), T: 0.22, head: 0.45, b: 1.62 }),
        D(0.68, { aN: 1.35, kN: 1.05, aF: 0.75, kF: 1.35, ...arms(-0.7, 0.5, 1.0), T: 0.22, head: 0.4, b: 1.55 }),
        D(0.98, { aN: 0.75, kN: 1.4, aF: 0.45, kF: 1.1, ...arms(-0.3, 0.8, 0.8), T: 0.16, head: 0.35, b: 1.5, r: 0.08 }),
      ],
    },
    scissors: {
      lead: 0.32, rise: 2.0, rest: 0.92, long: 0.7, h: [0.75, 1.3],
      keys: [
        D(-0.16, { aN: 0.3, kN: 0.8, aF: 0.45, kF: 0.9, ...arms(-0.3, 0.7, 0.45), T: 0.2, head: -0.1 }),
        D(0.04, { aN: -0.45, kN: 1.0, sN: 0.25, aF: 0.75, kF: 0.8, mN: -0.4, eN: 0.6, oN: 0.9, mF: 0.6, eF: 0.5, oF: 0.9, T: 0.08, b: 0.42 }),
        D(0.18, { aN: -0.6, kN: 1.5, sN: 0.5, aF: 0.9, kF: 0.5, mN: 0.5, eN: 0.6, oN: 1.1, mF: -0.2, eF: 0.4, oF: 1.1, T: 0.05, b: 0.95 }),
        D(0.32, { aN: 0.75, kN: 0.12, sN: 0.42, aF: -0.1, kF: 0.75, mN: -0.7, eN: 0.4, oN: 1.15, mF: 0.5, eF: 0.3, oF: 1.2, T: 0.16, side: 0, head: 0.2, b: 1.2 }),
        D(0.46, { aN: 1.35, kN: 0.35, sN: 0.25, aF: -0.45, kF: 0.9, mN: -0.6, eN: 0.5, oN: 0.9, mF: 1.0, eF: 0.4, oF: 0.9, T: 0.2, b: 1.4 }),
        D(0.62, { aN: 0.9, kN: 0.8, aF: 0.1, kF: 0.9, mN: 0.3, eN: 0.9, oN: 0.5, mF: 1.5, eF: 0.9, oF: 0.35, T: 0.18, b: 1.5, r: 0.1 }),
        D(0.88, { aN: 0.6, kN: 1.1, aF: 0.3, kF: 0.8, mN: 0.7, eN: 1.2, oN: 0.3, mF: 1.5, eF: 1.2, oF: 0.25, T: 0.18, head: -0.2, b: 1.5, r: 0.3 }),
      ],
    },
    diving: {
      lead: 0.3, rise: 1.35, rest: 0.95, long: 0.7, h: [0.6, 1.15],
      keys: [
        D(-0.14, { aN: 0.6, kN: 0.9, aF: -0.25, kF: 0.5, ...arms(-0.4, 0.9, 0.3), T: 0.4, head: -0.5, r: 1 }),
        D(0.04, { aN: -0.2, kN: 0.3, aF: 0.35, kF: 0.9, ...arms(0.5, 0.8, 0.5), T: 0.42, head: -0.8, b: 0.5, r: 1 }),
        D(0.17, { aN: -0.3, kN: 0.35, aF: -0.1, kF: 0.7, ...arms(0.2, 0.6, 0.95), T: 0.2, head: -0.85, b: 1.08, r: 1 }),
        D(0.3, { aN: -0.32, kN: 0.55, aF: -0.18, kF: 0.35, ...arms(-0.15, 0.6, 1.05), T: 0.08, head: -0.7, b: 1.38, r: 1 }),
        D(0.44, { aN: -0.2, kN: 0.7, aF: -0.1, kF: 0.45, ...arms(1.3, 0.8, 0.6), T: 0, head: -0.6, b: 1.5, r: 1 }),
        D(0.58, { aN: -0.05, kN: 0.8, aF: 0, kF: 0.5, ...arms(1.6, 1.3, 0.45), T: -0.08, head: -0.5, b: 1.52, r: 1 }),
        D(0.9, { aN: 0.05, kN: 0.3, aF: 0.05, kF: 0.25, ...arms(1.55, 1.5, 0.4), T: -0.02, head: -0.35, b: 1.5, r: 1 }),
      ],
    },
  };
  const height = (tech, met) => clamp(met, KINDS[tech].h[0], KINDS[tech].h[1]);

  // (gx, gy) the way the ball goes; foot 0 left, 1 right
  function plan(tech, f0, foot, gx, gy) {
    const K = KINDS[tech]; const f = f0 - K.lead * 10; const sg = foot ? 1 : -1;
    const o = tech === 'overhead' ? { hx: -gx, hy: -gy, dx: gx, dy: gy } : tech === 'scissors' ? { hx: gx, hy: gy, dx: gy * sg, dy: -gx * sg } : { hx: gx, hy: gy, dx: gx, dy: gy };
    return { ...o, acro: tech, f, land: Math.ceil(f + 6), near: foot, foot, sx: gx, sy: gy, lead: K.lead, rise: K.rise, rest: K.rest, long: K.long, up: f + (K.rest + K.long) * 10, flat: 0.909, off: null };
  }
  const J = new Float32Array(Body.NJ * 3); const Q = new Float32Array(Body.NP);
  // where his hips have to be for his foot (or head) to be at (x, y) at the strike
  function stand(d, S, x, y) {
    pose(J, d, d.lead, S, 0, 0, Q); const j = joint(d) * 3; const back = behind(d, S);
    return [x - d.sx * back - J[j], y - d.sy * back - J[j + 1]];
  }
  const behind = (d, S) => (d.acro === 'diving' ? 0.19 + 0.12 * S : 0.11); // m from the ball's middle
  const joint = (d) => (d.acro === 'diving' ? HD : TL + d.foot);
  const pose = (out, d, t, S, x, y, q) => Actions.dive(out, d, t, S, x, y, d.hx, d.hy, q, KINDS[d.acro].keys);

  const api = { KINDS, plan, pose, stand, behind, joint, height };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Acro = api; }
})(typeof window !== 'undefined' ? window : globalThis);
