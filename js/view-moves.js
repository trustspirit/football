// Broadcast view: what a player does with his whole body and without the ball at his feet: he throws it in, falls over
// a leg, stands in a wall, holds his head after a miss. Like Actions: a few key moments joined by smooth curves.
//   shape(kind, t, q, w, side)   bends the pose q (and returns how far his hips drop, own units) towards `kind` at t
//       seconds of it, by w 0..1; side -1 / +1 mirrors it. SPAN[kind] = [from, to]: when it does anything
//   fall(out, d, t, S, x, y, hx, hy, q) -> 0..1   he goes down over (d.dx, d.dy) and gets up again; d as for
//       Actions.dive { dx, dy, rest, long }
//   reach(J, S, i, x, y, z, w)   his left (0) or right (1) hand goes to a point as far as the arm allows
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth, track } = isNode ? require('./view-math.js') : root.View.Math;
  const Body = isNode ? require('./view-body.js') : root.View.Body;
  const Actions = isNode ? require('./view-actions.js') : root.View.Actions;
  const { P, SL, EL, WL } = Body;

  // ---------- standing up ----------
  // T trunk forward, side over his right, tw turned, drop of the hips; the arm on `side` (a) and the other one (b):
  // m forward/up, e elbow, o out; head. Only what is given is touched.
  const K = (t, o) => ({ t, T: 0, side: 0, tw: 0, drop: 0, ma: 0.05, ea: 0.25, oa: 0.16, mb: 0.05, eb: 0.25, ob: 0.16, head: 0, ...o });
  const both = (m, e, o) => ({ ma: m, ea: e, oa: o, mb: m, eb: e, ob: o });
  const MOVES = {
    // t = 0: the ball leaves his hands
    throwin: [
      K(-1.5, { ...both(0.95, 1.5, 0.02), T: 0.05, head: 0.25 }), // the ball in front of him
      K(-0.8, { ...both(1.3, 1.6, 0.03), T: 0, head: 0 }),
      K(-0.42, { ...both(2.75, 1.5, 0.12), T: -0.12, drop: 0.03, head: 0.1 }), // up and behind his head
      K(-0.16, { ...both(3.05, 1.75, 0.14), T: -0.34, drop: 0.06, head: 0.3 }), // bent back like a bow
      K(0, { ...both(2.45, 0.35, 0.08), T: 0.12, drop: 0.03, head: 0 }),
      K(0.16, { ...both(1.45, 0.2, 0.1), T: 0.42, drop: 0.05, head: -0.2 }),
      K(0.6, {}),
    ],
    wall: [K(-9, { ...both(0.42, 0.62, -0.16), T: 0.1, head: 0.1 }), K(9, { ...both(0.42, 0.62, -0.16), T: 0.1, head: 0.1 })], // hands in front of him
    // after a shot that did not go in; t = 0: it is over
    holdsHead: [
      K(0, {}), K(0.45, { ...both(2.05, 2.25, 0.62), T: -0.1, head: -0.35 }), K(1.0, { ...both(2.1, 2.3, 0.6), T: 0.02, head: 0.1 }), K(1.6, { ...both(2.0, 2.25, 0.62), T: 0.16, head: 0.45 }), K(2.2, {}),
    ],
    bendsOver: [
      K(0, {}), K(0.5, { ...both(0.5, 0.15, 0.2), T: 0.72, drop: 0.08, head: 0.2 }), K(1.5, { ...both(0.6, 0.1, 0.2), T: 0.85, drop: 0.1, head: 0.25 }), K(2.2, {}),
    ],
    spreadsArms: [
      K(0, {}), K(0.35, { ...both(0.55, 0.7, 0.85), T: -0.06, head: -0.3 }), K(0.9, { ...both(0.5, 0.75, 0.8), T: 0.06, head: 0 }), K(1.25, { ...both(0.25, 0.4, 0.35), T: 0.1, head: 0.35 }), K(1.9, {}),
    ],
    claps: [ // apart, together, three times
      K(0, {}), K(0.3, { ...both(0.9, 1.05, 0.24), head: 0.05 }), K(0.42, both(0.98, 1.05, -0.24)), K(0.58, both(0.9, 1.05, 0.22)), K(0.7, both(0.98, 1.05, -0.24)), K(0.88, both(0.9, 1.05, 0.22)), K(1.0, both(0.98, 1.05, -0.24)), K(1.5, {}),
    ],
    // a keeper lets go of the ball; t = 0: it leaves his hand
    throws: [ // over his shoulder, like a javelin
      K(-0.55, {}), K(-0.3, { ma: -0.45, ea: 0.8, oa: 1.0, mb: 1.35, eb: 0.25, ob: 0.25, T: -0.12, tw: -0.5, drop: 0.06, head: -0.1 }), K(-0.12, { ma: 1.5, ea: 1.5, oa: 0.95, mb: 0.9, eb: 0.5, ob: 0.45, T: -0.04, tw: -0.2, drop: 0.07 }), K(0, { ma: 2.35, ea: 0.35, oa: 0.4, mb: 0.2, eb: 0.8, ob: 0.5, T: 0.2, tw: 0.3, drop: 0.05 }), K(0.16, { ma: 1.0, ea: 0.3, oa: 0.02, mb: -0.4, eb: 0.9, ob: 0.4, T: 0.42, tw: 0.5, drop: 0.07 }), K(0.55, {}),
    ],
    rolls: [ // along the grass, down on one knee nearly
      K(-0.55, {}), K(-0.28, { ma: -0.75, ea: 0.12, oa: 0.25, mb: 0.6, eb: 0.5, ob: 0.5, T: 0.5, tw: -0.35, drop: 0.16, head: -0.3 }), K(0, { ma: 0.42, ea: 0.06, oa: 0.06, mb: -0.2, eb: 0.5, ob: 0.7, T: 0.98, tw: 0.25, drop: 0.29, head: -0.6 }), K(0.16, { ma: 1.35, ea: 0.12, oa: 0.02, mb: -0.4, eb: 0.5, ob: 0.6, T: 0.7, tw: 0.4, drop: 0.2, head: -0.5 }), K(0.6, {}),
    ],
    holdsOut: [K(-0.95, {}), K(-0.62, { ...both(0.95, 0.6, 0.0), T: 0.12, head: 0.3 }), K(-0.36, { ...both(0.95, 0.4, 0.06), T: 0.14, head: 0.35 }), K(-0.2, { ...both(0.7, 0.5, 0.5), T: 0.12, head: 0.3 }), K(0.2, {})], // in front of him, and lets it drop onto his foot
    // wrong-footed: he goes one way, the ball the other; t = 0: he is beaten
    beaten: [
      K(-0.25, {}), K(0, { ma: 0.5, ea: 0.6, oa: 1.05, mb: -0.35, eb: 0.5, ob: 0.7, T: 0.2, side: 0.24, tw: 0.3, drop: 0.13 }), K(0.22, { ma: -0.2, ea: 0.7, oa: 0.85, mb: 0.7, eb: 0.7, ob: 1.0, T: 0.32, side: -0.16, tw: -0.35, drop: 0.16 }), K(0.65, {}),
    ],
  };
  const SPAN = {}; const CURVE = {};
  for (const k of Object.keys(MOVES)) { SPAN[k] = [MOVES[k][0].t, MOVES[k][MOVES[k].length - 1].t]; CURVE[k] = track(MOVES[k]); }
  const V = {};
  function shape(kind, t, q, w, side = 1) {
    if (w <= 0) return 0;
    CURVE[kind](clamp(t, SPAN[kind][0], SPAN[kind][1]), V);
    const mix = (i, v) => { q[i] += (v - q[i]) * w; };
    const a = side > 0 ? 3 : 0; const b = 3 - a;
    mix(P.mL + a, V.ma); mix(P.eL + a, V.ea); mix(P.oL + a, V.oa); mix(P.mL + b, V.mb); mix(P.eL + b, V.eb); mix(P.oL + b, V.ob);
    mix(P.T, V.T); mix(P.head, V.head); if (V.side || V.tw) { mix(P.side, V.side * side); mix(P.tw, V.tw * side); }
    return V.drop * w;
  }

  // ---------- down and up again ----------
  // As the keeper's dive, but forward over his own feet: tripped, arms out in front, down on his chest and side.
  const D = (t, o) => ({ t, aN: 0, kN: 0, sN: 0.04, aF: 0, kF: 0, sF: 0.04, mN: 0, eN: 0.3, oN: 0.2, mF: 0, eF: 0.3, oF: 0.2, T: 0, side: 0, head: 0, b: 0, r: 1, ...o });
  const FALL = [
    D(-0.12, { aN: 0.5, kN: 0.8, aF: -0.35, kF: 0.5, mN: -0.4, eN: 1.2, mF: 0.5, eF: 1.2, T: 0.2 }),
    D(0.05, { aN: 0.1, kN: 1.0, aF: -0.45, kF: 0.9, mN: 0.9, eN: 0.8, oN: 0.5, mF: 1.1, eF: 0.7, oF: 0.5, T: 0.34, head: -0.2, b: 0.24 }), // the leg is caught
    D(0.2, { aN: 0.15, kN: 0.95, aF: -0.15, kF: 0.75, mN: 1.75, eN: 0.35, oN: 0.35, mF: 1.65, eF: 0.4, oF: 0.35, T: 0.26, head: -0.4, b: 0.78 }), // hands out
    D(0.36, { aN: 0.2, kN: 0.55, aF: 0.0, kF: 0.5, mN: 1.9, eN: 0.8, oN: 0.4, mF: 1.75, eF: 0.95, oF: 0.4, T: 0.1, head: -0.45, b: 1.3 }),
    D(0.52, { aN: 0.12, kN: 0.35, aF: 0.02, kF: 0.6, mN: 1.75, eN: 1.35, oN: 0.45, mF: 1.65, eF: 1.4, oF: 0.45, T: 0.04, head: -0.3, b: 1.5 }), // down
    D(0.9, { aN: 0.45, kN: 1.0, aF: 0.1, kF: 0.45, mN: 1.5, eN: 1.6, oN: 0.35, mF: 0.7, eF: 1.7, oF: 0.2, T: 0.16, head: 0.1, b: 1.5, r: 0.72 }), // rolls onto his side, a hand to his leg
  ];
  const fall = (out, d, t, S, x, y, hx, hy, q) => Actions.dive(out, d, t, S, x, y, hx, hy, q, FALL);

  // ---------- a hand to a point ----------
  const UPPER = 0.29; const FORE = 0.27;
  function reach(J, S, i, x, y, z, w) {
    if (w <= 0) return;
    const s = (SL + i) * 3; const e = (EL + i) * 3; const h = (WL + i) * 3; const a = UPPER * S; const b = FORE * S; const far = (a + b) * 0.985;
    let dx = x - J[s]; let dy = y - J[s + 1]; let dz = z - J[s + 2]; let d = Math.hypot(dx, dy, dz) || 1e-6; const k = Math.min(1, far / d);
    dx *= k; dy *= k; dz *= k; d *= k; const ux = dx / d; const uy = dy / d; const uz = dz / d;
    const along = clamp((a * a - b * b + d * d) / (2 * d), -a, a); const off = Math.sqrt(Math.max(0, a * a - along * along));
    // the elbow stays on the side it is on now, and hangs a little
    let px = J[e] - J[s]; let py = J[e + 1] - J[s + 1]; let pz = J[e + 2] - J[s + 2] - 0.12 * S; const dot = px * ux + py * uy + pz * uz; px -= dot * ux; py -= dot * uy; pz -= dot * uz; const pl = Math.hypot(px, py, pz) || 1;
    const ex = J[s] + ux * along + (px / pl) * off; const ey = J[s + 1] + uy * along + (py / pl) * off; const ez = J[s + 2] + uz * along + (pz / pl) * off;
    J[e] = lerp(J[e], ex, w); J[e + 1] = lerp(J[e + 1], ey, w); J[e + 2] = lerp(J[e + 2], ez, w);
    J[h] = lerp(J[h], J[s] + dx, w); J[h + 1] = lerp(J[h + 1], J[s + 1] + dy, w); J[h + 2] = lerp(J[h + 2], J[s + 2] + dz, w);
  }

  const api = { shape, SPAN, fall, reach, smooth };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Moves = api; }
})(typeof window !== 'undefined' ? window : globalThis);
