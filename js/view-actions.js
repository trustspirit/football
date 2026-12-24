// Broadcast view: what a player does beyond running. Each action is a few key moments joined by smooth curves
// (Math.track). With the ball, t = 0 is the touch, and the working foot always passes through the real ball.
//   apply(act, t, S, x, y, feet, q, hip, at, ballNow) -> 0..1
//       act { kind: 'shot'|'pass'|'trap'|'tackle'|'chest', t (s), foot (0 left, 1 right), dx, dy (the way the ball goes; for
//       a trap: towards the ball), size 0..1, px, py (where he stands at the touch) }. Bends his feet, his upper
//       body q and his hips (hip.x, y, z: offsets) towards the action. at: the ball at the touch, ballNow: now.
//   dive(out, d, t, S, x, y, hx, hy, q, keys) -> 0..1
//       d { dx, dy (the way he goes), flat (0 for a high ball .. 1 along the grass), rise (m/s), rest (s from the
//       start of the dive until he starts to get up), long (s getting up takes) }. Fills out with his body. keys: another
//       way down (Moves.fall); without `rise` his feet stay on the ground.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth, track } = isNode ? require('./view-math.js') : root.View.Math;
  const Body = isNode ? require('./view-body.js') : root.View.Body;
  const { P, THICK, NJ } = Body;

  // ---------- with the ball ----------
  // body: hips dy to the working side and dz; trunk T, side (+ over the standing leg), tw (+ working shoulder
  // forward); arm on the standing side mS eS oS, on the working side mK eK oK; head. Lengths in own units.
  const B = (t, o) => ({ t, dy: 0, dz: 0, T: 0.14, side: 0, tw: 0, mS: 0.1, eS: 0.8, oS: 0.28, mK: 0.1, eK: 0.8, oK: 0.28, head: 0.1, ...o });
  // foot: [t, x the way the ball goes, y to the working side, z ankle], from the hips; null is the touch itself.
  // turn: [t, yaw outwards, pitch]. plant: where the other foot stands, from the ball. in / out: how it is eased.
  const KIND = {
    shot: { // back swing, through it, high follow-through across the body
      foot: [[-0.36, -0.1, 0.09, 0.09], [-0.22, -0.36, 0.14, 0.3], [-0.11, -0.5, 0.17, 0.5], null, [0.06, 0.46, 0.03, 0.2], [0.14, 0.76, -0.06, 0.46], [0.24, 0.8, -0.14, 0.66], [0.37, 0.44, -0.04, 0.28], [0.52, 0.16, 0.08, 0.085]],
      turn: [[-0.36, 0, 0], [-0.2, 0.12, -0.7], [-0.1, 0.18, -1.05], [0, 0.12, -0.8], [0.13, -0.1, -0.5], [0.26, -0.15, -0.05], [0.4, 0, 0.12], [0.52, 0, 0]],
      body: track([
        B(-0.44, {}),
        B(-0.24, { dz: -0.05, dy: -0.03, T: 0.12, side: 0.12, tw: 0.24, mS: -0.45, eS: 0.5, oS: 0.85, mK: 0.45, eK: 0.9, oK: 0.25, head: 0.25 }),
        B(-0.11, { dz: -0.085, dy: -0.07, T: 0, side: 0.27, tw: 0.42, mS: -0.8, eS: 0.3, oS: 1.2, mK: 0.6, eK: 0.85, oK: 0.3, head: 0.35 }),
        B(0, { dz: -0.075, dy: -0.1, T: 0.2, side: 0.33, tw: 0.05, mS: 0.1, eS: 0.4, oS: 1.05, mK: -0.1, eK: 0.6, oK: 0.45, head: 0.45 }),
        B(0.12, { dz: -0.02, dy: -0.08, T: 0.24, side: 0.22, tw: -0.42, mS: 1, eS: 0.9, oS: 0.5, mK: -0.8, eK: 0.4, oK: 0.6, head: 0.1 }),
        B(0.25, { dz: 0.03, dy: -0.04, T: 0.12, side: 0.1, tw: -0.45, mS: 0.95, eS: 1, oS: 0.35, mK: -0.75, eK: 0.5, oK: 0.5, head: -0.15 }),
        B(0.4, { dz: -0.045, T: 0.18, tw: -0.1, mS: 0.3, mK: -0.2, head: -0.1 }),
        B(0.54, {}),
      ]),
      plant: [-0.05, 0.25], in: [-0.42, -0.26], out: [0.36, 0.54], stand: [-0.42, -0.2, 0.18, 0.4],
    },
    pass: { // the inside of the foot, opened out
      foot: [[-0.28, -0.14, 0.1, 0.1], [-0.13, -0.34, 0.14, 0.21], null, [0.09, 0.38, 0.06, 0.12], [0.2, 0.44, 0.03, 0.15], [0.36, 0.16, 0.08, 0.085]],
      turn: [[-0.28, 0.2, 0], [-0.13, 0.95, 0.05], [0, 1.25, 0.12], [0.12, 1.1, 0.1], [0.25, 0.5, 0.05], [0.36, 0.1, 0]],
      body: track([
        B(-0.34, {}),
        B(-0.13, { dz: -0.05, dy: -0.05, T: 0.15, side: 0.13, tw: 0.24, mS: -0.5, eS: 0.5, oS: 0.62, mK: 0.35, eK: 0.7, oK: 0.3, head: 0.4 }),
        B(0, { dz: -0.055, dy: -0.07, T: 0.21, side: 0.15, tw: 0.02, mS: 0.05, eS: 0.5, oS: 0.62, mK: -0.05, eK: 0.6, oK: 0.36, head: 0.4 }),
        B(0.13, { dz: -0.03, dy: -0.05, T: 0.17, side: 0.1, tw: -0.22, mS: 0.55, eS: 0.7, oS: 0.4, mK: -0.42, eK: 0.5, oK: 0.4, head: 0.05 }),
        B(0.38, {}),
      ]),
      plant: [-0.07, 0.22], in: [-0.34, -0.2], out: [0.22, 0.38], stand: [-0.34, -0.18, 0.12, 0.3],
    },
    trap: { // goes to meet the ball and gives with it
      foot: [[-0.27, 0.14, 0.09, 0.09], [-0.1, 0.47, 0.07, 0.14], null, [0.15, 0.27, 0.07, 0.09], [0.34, 0.1, 0.08, 0.085]],
      turn: [[-0.27, 0.2, 0], [-0.1, 1, 0.15], [0, 1.2, 0.12], [0.15, 1, 0.05], [0.34, 0.1, 0]],
      body: track([
        B(-0.3, { T: 0.08 }),
        B(-0.1, { dz: -0.045, dy: -0.05, T: 0, side: 0.12, tw: 0.12, mS: 0.2, eS: 0.65, oS: 0.78, mK: -0.05, eK: 0.6, oK: 0.7, head: 0.38 }),
        B(0.02, { dz: -0.09, dy: -0.06, T: 0.08, side: 0.14, tw: 0.02, mS: 0.15, eS: 0.75, oS: 0.82, mK: 0.05, eK: 0.7, oK: 0.74, head: 0.45 }),
        B(0.17, { dz: -0.085, dy: -0.03, T: 0.22, side: 0.06, mS: 0.1, eS: 0.85, oS: 0.6, mK: 0.1, eK: 0.85, oK: 0.55, head: 0.4 }),
        B(0.38, {}),
      ]),
      in: [-0.3, -0.12], out: [0.18, 0.36],
    },
    tackle: { // a long leg to the ball, low over the other one
      foot: [[-0.32, 0.12, 0.1, 0.1], [-0.13, 0.42, 0.09, 0.15], null, [0.13, 0.66, 0.03, 0.1], [0.36, 0.2, 0.08, 0.085]],
      turn: [[-0.32, 0.1, 0], [-0.12, 0.5, 0.3], [0, 0.65, 0.3], [0.16, 0.4, 0.15], [0.36, 0, 0]],
      body: track([
        B(-0.36, {}),
        B(-0.12, { dz: -0.12, dy: -0.04, T: 0.3, side: 0.12, tw: 0.22, mS: 0.55, eS: 0.5, oS: 0.85, mK: -0.35, eK: 0.55, oK: 0.75, head: 0.2 }),
        B(0.02, { dz: -0.21, dy: -0.06, T: 0.36, side: 0.16, tw: 0.3, mS: 0.7, eS: 0.35, oS: 1.05, mK: -0.5, eK: 0.4, oK: 0.95, head: 0.3 }),
        B(0.18, { dz: -0.17, dy: -0.04, T: 0.34, side: 0.08, tw: 0.12, mS: 0.4, eS: 0.5, oS: 0.85, mK: -0.2, eK: 0.55, oK: 0.7, head: 0.2 }),
        B(0.46, {}),
      ]),
      in: [-0.36, -0.15], out: [0.2, 0.44],
    },
    chest: {
      body: track([
        B(-0.34, {}),
        B(-0.12, { dz: -0.03, T: -0.12, mS: 0.35, eS: 0.7, oS: 0.95, mK: 0.35, eK: 0.7, oK: 0.95, head: -0.25 }),
        B(0, { dz: -0.08, T: -0.38, mS: 0.3, eS: 0.6, oS: 1.2, mK: 0.3, eK: 0.6, oK: 1.2, head: 0.25 }),
        B(0.14, { dz: -0.1, T: -0.08, mS: 0.2, eS: 0.7, oS: 0.95, mK: 0.2, eK: 0.7, oK: 0.95, head: 0.45 }),
        B(0.45, {}),
      ]),
      in: [-0.34, -0.14], out: [0.24, 0.46],
    },
  };
  const V = {}; const F = {}; const T = {}; // (read at once)
  const turnTo = (from, to, w) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * w;

  function apply(act, t, S, x, y, feet, q, hip, at, ballNow) {
    const K = KIND[act.kind];
    const d = t - act.t;
    if (d < K.in[0] || d > K.out[1]) return 0;
    const w = smooth(K.in[0], K.in[1], d) * (1 - smooth(K.out[0], K.out[1], d));
    if (w <= 0) return 0;
    const sg = act.foot ? 1 : -1; const k = act.size;
    const lx = -act.dy * sg; const ly = act.dx * sg; // to the working side
    K.body(d, V);
    const ks = act.foot * 3; const ss = 3 - ks;
    const mix = (i, v) => { q[i] += (v - q[i]) * w; };
    mix(P.T, V.T); mix(P.side, -sg * V.side * k); mix(P.tw, sg * V.tw * k); mix(P.head, V.head);
    mix(P.mL + ss, V.mS * lerp(0.7, 1, k)); mix(P.eL + ss, V.eS); mix(P.oL + ss, V.oS * lerp(0.75, 1, k));
    mix(P.mL + ks, V.mK * lerp(0.7, 1, k)); mix(P.eL + ks, V.eK); mix(P.oL + ks, V.oK);
    hip.x += lx * V.dy * S * w; hip.y += ly * V.dy * S * w; hip.z += V.dz * S * w;
    if (!K.foot) return w;

    if (!act.path) { // this touch's own curve: through the ball where it really is
      const rx = at[0] - act.px; const ry = at[1] - act.py;
      const back = act.kind === 'shot' ? 0.2 : 0.17; // (the ankle is behind the ball)
      const touch = [0, (rx * act.dx + ry * act.dy - back) / S, (rx * lx + ry * ly) / S, Math.max(0.085, (at[2] - 0.1) / S)];
      act.path = track(K.foot.map((key) => {
        const p = key || touch; const g = key && act.kind !== 'trap' && act.kind !== 'tackle' ? k : 1;
        return { t: p[0], x: p[1] * g, y: p[2], z: key ? 0.085 + (p[3] - 0.085) * g : p[3] };
      }));
      act.turn = track(K.turn.map(([tt, yaw, pitch]) => ({ t: tt, yaw, pitch: pitch * k })));
    }
    act.path(d, F);
    act.turn(d, T);
    let fx = x + (act.dx * F.x + lx * F.y) * S;
    let fy = y + (act.dy * F.x + ly * F.y) * S;
    if (act.kind === 'trap' && d > 0 && ballNow) { // the foot goes back with the ball
      const g = 1 - smooth(0.06, 0.2, d);
      fx = lerp(fx, ballNow[0] - act.dx * 0.2, g);
      fy = lerp(fy, ballNow[1] - act.dy * 0.2, g);
    }
    const f = feet[act.foot]; const dir = Math.atan2(act.dy, act.dx);
    f.x += (fx - f.x) * w; f.y += (fy - f.y) * w; f.z += (F.z * S - f.z) * w;
    f.yaw = turnTo(f.yaw, dir + sg * T.yaw, w);
    f.pitch += (T.pitch - f.pitch) * w;
    if (w > 0.5) f.down = 0;
    f.hold *= 1 - w;

    if (K.plant) { // the standing foot beside the ball, pointing where it goes
      const o = feet[1 - act.foot]; const g = smooth(K.stand[0], K.stand[1], d) * (1 - smooth(K.stand[2], K.stand[3], d));
      const heel = act.kind === 'shot' ? smooth(0.06, 0.2, d) * 0.09 : 0;
      const step = d < K.stand[1] ? Math.sin(Math.PI * smooth(K.stand[0], K.stand[1], d)) * 0.09 : 0;
      o.x += (at[0] + (act.dx * K.plant[0] - lx * K.plant[1]) * S - o.x) * g;
      o.y += (at[1] + (act.dy * K.plant[0] - ly * K.plant[1]) * S - o.y) * g;
      o.z += ((0.08 + heel + step) * S - o.z) * g;
      o.yaw = turnTo(o.yaw, dir - sg * 0.1, g);
      o.pitch += (-heel * 6 - o.pitch) * g;
      if (g > 0.5) o.down = 1;
      o.hold += (1 - o.hold) * g;
    }
    return w;
  }

  // ---------- the keeper goes down and gets up ----------
  // N: the side he dives to, F the other; hip a, knee k, leg out s, arm m, elbow e, arm out o, trunk T and side,
  // b: how far his whole body is tipped over, r: rolled from his side onto his front.
  const DOWN = [
    { t: -0.3, aN: 0.6, kN: 1, sN: 0.25, aF: 0.6, kF: 1, sF: 0.25, mN: 0.5, eN: 0.8, oN: 0.6, mF: 0.5, eF: 0.8, oF: 0.6, T: 0.42, side: 0, head: -0.3, b: 0, r: 0 }, // set
    { t: -0.1, aN: 0.6, kN: 1.25, sN: 0.5, aF: 0.4, kF: 1.05, sF: 0.32, mN: 0.15, eN: 0.7, oN: 0.45, mF: 0.35, eF: 0.95, oF: 0.3, T: 0.5, side: 0.2, head: -0.3, b: 0.26, r: 0 }, // weight onto the near foot
    { t: 0.06, aN: 0.12, kN: 0.4, sN: 0.12, aF: 0.95, kF: 1.35, sF: 0.1, mN: 1.9, eN: 0.55, oN: 0.35, mF: 1.5, eF: 0.8, oF: 0.12, T: 0.22, side: 0.18, head: -0.2, b: 0.76, r: 0 }, // drives off it
    { t: 0.2, aN: -0.12, kN: 0.3, sN: 0.05, aF: 0.62, kF: 1.05, sF: 0.12, mN: 2.75, eN: 0.12, oN: 0.16, mF: 2.5, eF: 0.25, oF: 0.06, T: 0.04, side: 0.06, head: -0.15, b: 1.24, r: 0 }, // in the air
    { t: 0.34, aN: -0.18, kN: 0.22, sN: 0.04, aF: 0.36, kF: 0.8, sF: 0.12, mN: 2.95, eN: 0.05, oN: 0.1, mF: 2.82, eF: 0.1, oF: 0.04, T: -0.04, side: 0, head: -0.1, b: 1.47, r: 0 }, // full stretch
    { t: 0.54, aN: 0.1, kN: 0.45, sN: 0.03, aF: 0.5, kF: 0.95, sF: 0.14, mN: 2.65, eN: 0.4, oN: 0.1, mF: 2.25, eF: 0.6, oF: 0.06, T: 0.12, side: -0.12, head: -0.1, b: 1.56, r: 0.03 }, // down along his side
    { t: 0.8, aN: 0.38, kN: 0.85, sN: 0.03, aF: 0.8, kF: 1.3, sF: 0.12, mN: 2.2, eN: 1, oN: 0.14, mF: 1.15, eF: 1.05, oF: 0.1, T: 0.26, side: -0.05, head: -0.25, b: 1.52, r: 0.12 }, // curls up
  ];
  const UP = [ // t: share of the time it takes him
    { ...DOWN[6], t: 0 },
    { t: 0.2, aN: 0.3, kN: 0.7, sN: 0.06, aF: 0.55, kF: 1, sF: 0.12, mN: 1.55, eN: 1.55, oN: 0.3, mF: 1.4, eF: 1.5, oF: 0.3, T: 0.08, side: 0, head: -0.35, b: 1.5, r: 0.78 }, // onto his front
    { t: 0.38, aN: 0.7, kN: 1.1, sN: 0.1, aF: 0.5, kF: 0.95, sF: 0.1, mN: 1.25, eN: 0.95, oN: 0.22, mF: 1.25, eF: 0.95, oF: 0.22, T: 0.05, side: 0, head: -0.5, b: 1.4, r: 1 }, // pushes up
    { t: 0.55, aN: 1.42, kN: 1.62, sN: 0.12, aF: 1.18, kF: 1.5, sF: 0.1, mN: 1.32, eN: 0.12, oN: 0.12, mF: 1.32, eF: 0.12, oF: 0.12, T: 0.06, side: 0, head: -0.45, b: 1.3, r: 1 }, // hands and knees
    { t: 0.75, aN: 1.85, kN: 1.45, sN: 0.12, aF: 0.5, kF: 1.55, sF: 0.05, mN: 1, eN: 0.45, oN: 0.1, mF: 0.7, eF: 0.4, oF: 0.2, T: 0.12, side: 0, head: -0.2, b: 0.52, r: 1 }, // one foot down
    { t: 0.9, aN: 0.95, kN: 1.02, sN: 0.1, aF: 0.2, kF: 0.78, sF: 0.06, mN: 0.75, eN: 0.55, oN: 0.14, mF: 0.25, eF: 0.35, oF: 0.18, T: 0.2, side: 0, head: 0.1, b: 0.24, r: 1 }, // rises over it
    { t: 1, aN: 0.1, kN: 0.2, sN: 0.08, aF: 0.05, kF: 0.14, sF: 0.08, mN: 0.1, eN: 0.25, oN: 0.14, mF: 0.08, eF: 0.25, oF: 0.14, T: 0.16, side: 0, head: 0.3, b: 0.02, r: 1 },
  ];
  const ways = new Map(); // by the way down: { down, up, last }
  const way = (keys) => {
    if (!ways.has(keys)) { const last = keys[keys.length - 1]; ways.set(keys, { down: track(keys), up: track([{ ...last, t: 0 }, ...UP.slice(1)]), last: last.t }); }
    return ways.get(keys);
  };
  const N = {};
  const OFF = 0.06; // s: his foot leaves the ground
  const G = 4.9; // half of gravity

  function dive(out, d, t, S, x, y, hx, hy, q, keys = DOWN) {
    const end = d.rest + d.long; const { down, up, last } = way(keys);
    if (t < d.rest) down(Math.min(t, last), N); else up(clamp((t - d.rest) / d.long, 0, 1), N);
    let b = N.b;
    if (t < d.rest && t > -0.1) b *= lerp(lerp(0.8, 1.02, d.flat), 1, smooth(0.36, 0.56, t)); // up for a high ball, along the grass for a low one
    const near = d.near !== undefined ? d.near : d.dx * -hy + d.dy * hx > 0 ? 1 : 0; const far = 1 - near;
    q.fill(0);
    q[P.aL + near * 2] = N.aN; q[P.kL + near * 2] = N.kN; q[P.sL + near] = N.sN;
    q[P.aL + far * 2] = N.aF; q[P.kL + far * 2] = N.kF; q[P.sL + far] = N.sF;
    q[P.mL + near * 3] = N.mN; q[P.eL + near * 3] = N.eN; q[P.oL + near * 3] = N.oN;
    q[P.mL + far * 3] = N.mF; q[P.eL + far * 3] = N.eF; q[P.oL + far * 3] = N.oF;
    q[P.T] = N.T; q[P.side] = N.side * (near ? 1 : -1); q[P.head] = N.head;
    // rolling over is turning from facing play to facing the way he dived: lying down, that is face down
    const a = turnTo(Math.atan2(hy, hx), Math.atan2(d.dy, d.dx), N.r);
    Body.skeleton(out, q, S, x, y, Math.cos(a), Math.sin(a), 0, { b, dx: d.dx, dy: d.dy, z: 0 });
    // he rests on whatever is lowest: the foot he drives off, his hip, his hands and knees
    let low = Infinity;
    for (let j = 0; j < NJ; j++) low = Math.min(low, out[j * 3 + 2] - THICK[j] * S);
    let z = -low;
    if (d.rise !== undefined && t > OFF && t < 0.9) { // in the air
      if (d.z0 === undefined) d.z0 = z;
      const s = t - OFF;
      z = Math.max(z, d.z0 + d.rise * s - G * s * s);
    }
    for (let j = 0; j < NJ; j++) out[j * 3 + 2] += z;
    return smooth(-0.3, -0.12, t) * (1 - smooth(end - 0.06, end + 0.12, t));
  }

  const api = { apply, dive };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Actions = api; }
})(typeof window !== 'undefined' ? window : globalThis);
