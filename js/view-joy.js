// Broadcast view: after a goal. The match has the scorer run on until the restart. Drawn, he runs, stops and
// celebrates in a way of his own (Looks: joy), and those near him come to him. Nobody plays, so they may be drawn away
// from where the record has them.
//   kindOf(id, look) -> one of KINDS   his own, always the same; a card without a famous one is given one
//   plan(r, paths, goal, goalF, kind) -> { p, kind, f, still, mates: { q: frame he sets off } } or null (no time for it)
//       moves the paths. f: the frame at which it begins; still: he has stopped for it (and faces the main stand)
//   shape(kind, t, q, w) -> drop       bends his pose towards it, t seconds into it (as Moves.shape)
//   body(kind, t, out, S, x, y, hx, hy, q) -> 0..1   the kinds that leave their feet: a leap, a slide on the knees
//   turned(kind, t) -> how far he has turned round in the air (radians)
//   hands(kind, t, J, S, hx, hy, w)    the kinds whose hands go to a place: folded arms, a frame, a mask
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, smooth, lin, track } = isNode ? require('./view-math.js') : root.View.Math;
  const Body = isNode ? require('./view-body.js') : root.View.Body;
  const Moves = isNode ? require('./view-moves.js') : root.View.Moves;
  const { P, CH, HD, THICK, NJ } = Body;

  const KINDS = ['plane', 'oneArm', 'stroll', 'slide', 'fists', 'spread', 'sky', 'dances', 'siu', 'punch', 'folded', 'camera', 'cold', 'mask', 'temple'];
  const ON = new Set(['plane', 'oneArm', 'stroll']); // on the run all the time
  const COMMON = ['plane', 'slide', 'fists', 'spread', 'sky', 'punch', 'oneArm', 'dances'];
  function kindOf(id, look) {
    if (look && look.joy) return look.joy;
    let h = 7; for (const c of String(id)) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
    return COMMON[(h >>> 3) % COMMON.length];
  }

  // ---------- where they go ----------
  const RUNS = 13; // frames after the goal until he stops
  const TOP = 6.3; const PICK_UP = 0.55; const STEP = 0.3; // m/s; m/s a frame; m a frame aside
  const COME = 4; const RING = 1.45; const CLOSE = 1.05; // of his side come to him; m round him; m at least
  const ROOM = 1.25; // m more than that while he does what is his own
  function plan(r, paths, goal, goalF, wish) {
    const { n } = r; const { p } = goal; const [px, py] = paths[p]; const g = Math.ceil(goalF); const f0 = g + RUNS;
    if (f0 > n - 8) return null;
    const v = Math.hypot(px[f0 + 1] - px[f0 - 1], py[f0 + 1] - py[f0 - 1]) * 5; const kind = wish === 'slide' && v < 3.4 ? 'fists' : wish; const still = !ON.has(kind);
    const xs = px.slice(); const ys = py.slice(); let at = g + 3; // he goes the way the record has him go, but not as far
    for (let f = g + 4; f < n; f++) {
      at += kind === 'stroll' ? 0.5 : still ? 1 - smooth(f0 - 4, f0 + (kind === 'slide' ? 11 : 3), f) : 1;
      px[f] = lin(xs, at); py[f] = lin(ys, at);
    }
    // the nearest of his side run to him, each to a place of his own in a ring round him that leaves the side of the main stand open
    const first = p < 11 ? 0 : 11; const near = [];
    for (let q = first + 1; q < first + 11; q++) if (q !== p && r.on[q][n - 1] && r.on[q][g]) near.push({ q, d: Math.hypot(paths[q][0][g] - px[f0], paths[q][1][g] - py[f0]) });
    near.sort((a, b) => a.d - b.d); const mates = {}; const taken = [];
    near.slice(0, COME).forEach(({ q }, i) => {
      const [mx, my] = paths[q]; let a = Math.atan2(my[g] - py[f0], mx[g] - px[f0]); const free = (b) => Math.sin(b) < 0.4 && taken.every((c) => Math.abs(Math.atan2(Math.sin(b - c), Math.cos(b - c))) > 0.95);
      for (let k = 1; k < 40 && !free(a); k++) a += (k % 2 ? 1 : -1) * k * 0.16;
      taken.push(a); const from = g + 2 + i * 2; let x = mx[from]; let y = my[from]; let vx = (mx[from] - mx[from - 1]) * 10; let vy = (my[from] - my[from - 1]) * 10;
      for (let f = from + 1; f < n; f++) { // after him: as fast as he can, and slower as he gets there
        const room = still ? ROOM * (1 - smooth(f0 + 10, f0 + 17, f)) : 0; const ring = RING + room; const tx = px[f] + Math.cos(a) * ring - x; const ty = py[f] + Math.sin(a) * ring - y; const d = Math.hypot(tx, ty) || 1; const want = Math.min(TOP, d / 0.42);
        const ax = (tx / d) * want - vx; const ay = (ty / d) * want - vy; const l = Math.hypot(ax, ay); const k = l > PICK_UP ? PICK_UP / l : 1;
        vx += ax * k; vy += ay * k; x += vx / 10; y += vy / 10;
        const bx = x - px[f]; const by = y - py[f]; const b = Math.hypot(bx, by) || 1e-3; if (b < CLOSE + room) { const out = Math.max(CLOSE - b, Math.min(STEP, CLOSE + room - b)); x += (bx / b) * out; y += (by / b) * out; } // (round him, not through him)
        mx[f] = x; my[f] = y;
      }
      mates[q] = from;
    });
    return { p, kind, f: f0, still, mates };
  }

  // ---------- upright ----------
  const K = (t, o) => ({ t, T: 0, side: 0, tw: 0, drop: 0, mL: 0.05, eL: 0.25, oL: 0.16, mR: 0.05, eR: 0.25, oR: 0.16, head: 0, ...o });
  const both = (m, e, o) => ({ mL: m, eL: e, oL: o, mR: m, eR: e, oR: o });
  const low = both(0.5, 1.75, 0.55); const high = both(1.15, 1.9, 0.5);
  const step = (s) => (s > 0 ? { mR: 1.35, eR: 1.3, oR: 0.55, mL: 0.1, eL: 1.5, oL: 0.6 } : { mL: 1.35, eL: 1.3, oL: 0.55, mR: 0.1, eR: 1.5, oR: 0.6 });
  const UPRIGHT = {
    plane: [K(-1.2, {}), K(-0.8, { ...both(0.15, 0.1, 1.42), T: 0.12, head: -0.3 }), K(0.7, { ...both(0.15, 0.1, 1.42), T: 0.12, head: -0.3 }), K(1.1, { ...both(2.7, 0.25, 0.35), head: -0.25 })],
    oneArm: [K(-1.2, {}), K(-0.8, { mR: 2.9, eR: 0.1, oR: 0.12, head: -0.2 })],
    stroll: [K(-1, {}), K(-0.6, { ...both(0.1, 0.5, 0.2), head: -0.12 })],
    slide: [K(-1.2, {}), K(-0.8, { ...both(0.2, 0.3, 1.15), T: 0.1 })],
    fists: [K(-1.2, {}), K(-0.8, { ...both(2.6, 0.4, 0.4), head: -0.2 }), K(-0.2, { ...both(2.4, 0.6, 0.4) }), K(0.1, { ...high, T: -0.08, head: -0.25 }), K(0.32, { ...low, T: 0.24, drop: 0.07, head: -0.1 }), K(0.6, { ...high, T: -0.06, head: -0.25 }), K(0.82, { ...low, T: 0.24, drop: 0.07, head: -0.1 }), K(1.1, { ...high, T: -0.06, head: -0.25 }), K(1.32, { ...low, T: 0.26, drop: 0.08, head: -0.1 }), K(1.8, { ...both(2.6, 0.35, 0.4), T: -0.06, head: -0.3 })],
    spread: [K(-1.2, {}), K(-0.8, { ...both(0.3, 0.3, 1.0), T: 0.08 }), K(0.25, { ...both(0.3, 0.12, 1.36), T: -0.1, head: -0.22 })],
    sky: [K(-1.2, {}), K(-0.7, { mR: 2.6, eR: 0.3, oR: 0.2 }), K(0.3, { ...both(2.85, 0.1, 0.2), T: -0.1, head: -0.6 })],
    dances: [K(-1.2, {}), K(-0.7, { ...both(2.5, 0.5, 0.4) }), ...[0.1, 0.4, 0.7, 1.0, 1.3, 1.6, 1.9, 2.2, 2.5].map((t, i) => K(t, { ...step(i % 2 ? -1 : 1), side: i % 2 ? -0.13 : 0.13, tw: i % 2 ? -0.24 : 0.24, drop: 0.055, T: 0.08, head: -0.08 }))],
    siu: [K(-1.2, {}), K(-0.7, { mR: 2.7, eR: 0.2, oR: 0.2 }), K(-0.1, { ...both(0.3, 0.9, 0.4), T: 0.15 })],
    punch: [K(-1.2, {}), K(-0.7, { ...both(2.5, 0.4, 0.4) }), K(-0.1, { ...both(0.2, 1.3, 0.4), T: 0.2, drop: 0.05 }), K(0.7, { mR: 2.7, eR: 0.3, oR: 0.2, mL: 0.4, eL: 1.6, oL: 0.4 }), K(1.2, { ...both(2.7, 0.25, 0.35), head: -0.25 })],
    folded: [K(-1.2, {}), K(-0.7, { mR: 2.7, eR: 0.2, oR: 0.2 }), K(0.2, { ...both(0.3, 1.35, 0.12), T: -0.07, head: -0.14 })],
    camera: [K(-1.2, {}), K(-0.7, { ...both(0.15, 0.2, 1.3) }), K(0.25, { ...both(1.35, 1.35, 0.25), T: 0.02, head: 0.02 })],
    cold: [K(-1.2, {}), K(-0.7, { mR: 2.7, eR: 0.2, oR: 0.2 }), K(0.25, { ...both(0.45, 1.5, 0.1), T: 0.08, head: 0.06 })],
    mask: [K(-1.2, {}), K(-0.7, { ...both(0.15, 0.2, 1.3) }), K(0.25, { ...both(1.25, 1.6, 0.3), T: 0, head: -0.05 })],
    temple: [K(-1.2, {}), K(-0.7, { mR: 2.7, eR: 0.2, oR: 0.2 }), K(0.25, { mR: 1.5, eR: 2.1, oR: 0.6, mL: 0.05, eL: 0.35, oL: 0.2, head: 0.05 })],
  };
  const CURVE = {}; const SPAN = {}; for (const k of KINDS) { CURVE[k] = track(UPRIGHT[k]); SPAN[k] = [UPRIGHT[k][0].t, UPRIGHT[k][UPRIGHT[k].length - 1].t]; }
  const V = {}; const ARM = ['mL', 'eL', 'oL', 'mR', 'eR', 'oR'];
  function shape(kind, t, q, w) {
    if (w <= 0 || t < SPAN[kind][0]) return 0;
    w *= smooth(SPAN[kind][0], SPAN[kind][0] + 0.3, t); CURVE[kind](Math.min(t, SPAN[kind][1]), V);
    for (const k of ARM) if (kind !== 'oneArm' || k[1] === 'R') q[P[k]] += (V[k] - q[P[k]]) * w;
    q[P.T] += (V.T - q[P.T]) * w * 0.8; q[P.head] += (V.head - q[P.head]) * w; q[P.side] += (V.side - q[P.side]) * w; if (V.tw) q[P.tw] += (V.tw - q[P.tw]) * w;
    return V.drop * w;
  }

  // ---------- hands to a place ----------
  // From the chest or the head, own units: forward, to his right, up. The left hand, then the right one.
  const PLACE = { folded: [CH, [0.17, 0.12, -0.26], [0.215, -0.12, -0.23]], camera: [HD, [0.21, -0.17, 0.01], [0.21, 0.17, 0.05]], cold: [CH, [0.17, 0.2, -0.13], [0.21, -0.2, -0.11]], mask: [HD, [0.155, -0.045, -0.05], [0.155, 0.045, -0.05]], temple: [HD, null, [0.09, 0.15, 0.05]] };
  function hands(kind, t, J, S, hx, hy, w) {
    const at = PLACE[kind]; if (!at) return; const g = w * smooth(-0.1, 0.3, t); if (g <= 0) return;
    const c = at[0] * 3; const rub = kind === 'cold' ? 0.05 * Math.sin(t * 17) : 0;
    for (let i = 0; i < 2; i++) { const o = at[1 + i]; if (o) Moves.reach(J, S, i, J[c] + (o[0] * hx - o[1] * hy) * S, J[c + 1] + (o[0] * hy + o[1] * hx) * S, J[c + 2] + (o[2] + (i ? rub : -rub)) * S, g); }
  }

  // ---------- off his feet ----------
  const F = (t, o) => ({ t, aL: 0, kL: 0.1, aR: 0, kR: 0.1, s: 0.08, mL: 0.05, eL: 0.25, oL: 0.16, mR: 0.05, eR: 0.25, oR: 0.16, T: 0, head: 0, up: 0, turn: 0, tilt: 0, ...o });
  const OFF = {
    // he leaps, turns round in the air and lands with his legs apart and his arms flung down
    siu: [F(-0.05, { aL: 0.5, kL: 0.95, aR: 0.5, kR: 0.95, ...both(-0.4, 0.5, 0.4), T: 0.3, turn: 0 }), F(0.14, { aL: 0.15, kL: 0.3, aR: 0.15, kR: 0.3, ...both(1.4, 0.7, 0.6), T: 0.02, up: 0.12, turn: 0.25 }), F(0.36, { aL: 0.1, kL: 0.85, aR: -0.1, kR: 0.85, s: 0.14, ...both(1.7, 0.9, 0.8), T: -0.05, up: 0.5, turn: 0.72 }), F(0.58, { aL: 0.2, kL: 0.35, aR: 0.2, kR: 0.35, s: 0.3, ...both(0.6, 0.4, 0.95), up: 0.12, turn: 1 }), F(0.7, { aL: 0.42, kL: 0.75, aR: 0.42, kR: 0.75, s: 0.36, ...both(-0.45, 0.08, 0.62), T: 0.16, head: -0.2, turn: 1 }), F(0.95, { aL: 0.12, kL: 0.24, aR: 0.12, kR: 0.24, s: 0.36, ...both(-0.5, 0.05, 0.6), T: -0.1, head: -0.28, turn: 1 })],
    // he leaps and punches the air
    punch: [F(-0.05, { aL: 0.45, kL: 0.9, aR: 0.45, kR: 0.9, ...both(-0.3, 0.9, 0.35), T: 0.3 }), F(0.14, { aL: 0.3, kL: 0.5, aR: -0.1, kR: 0.4, mR: 1.4, eR: 1.6, oR: 0.3, mL: 0.7, eL: 1.2, oL: 0.4, T: 0.02, up: 0.14 }), F(0.34, { aL: 0.75, kL: 1.35, aR: -0.2, kR: 1.05, mR: 2.95, eR: 0.15, oR: 0.1, mL: 0.3, eL: 1.7, oL: 0.45, T: -0.12, head: -0.4, up: 0.52 }), F(0.56, { aL: 0.2, kL: 0.35, aR: 0.1, kR: 0.35, mR: 2.5, eR: 0.6, oR: 0.2, mL: 0.4, eL: 1.6, oL: 0.4, up: 0.12 }), F(0.7, { aL: 0.38, kL: 0.7, aR: 0.3, kR: 0.7, s: 0.14, mR: 1.6, eR: 1.6, oR: 0.35, mL: 0.4, eL: 1.6, oL: 0.4, T: 0.14 }), F(0.9, { aL: 0.02, kL: 0.06, s: 0.12, aR: 0.02, kR: 0.06, mR: 2.7, eR: 0.3, oR: 0.2, mL: 0.4, eL: 1.6, oL: 0.4 })],
    // down on his knees, leaning back, and on across the grass
    slide: [F(-0.12, { aL: 0.5, kL: 0.9, aR: -0.1, kR: 0.8, ...both(0.3, 0.4, 0.9), T: 0.22 }), F(0.1, { aL: 0.35, kL: 1.7, aR: 0.2, kR: 1.75, s: 0.16, ...both(0.5, 0.3, 1.1), T: 0.02, tilt: 0.1 }), F(0.3, { aL: 0.12, kL: 2.0, aR: 0.1, kR: 2.0, s: 0.2, ...both(0.4, 0.2, 1.32), T: -0.14, head: -0.3, tilt: 0.3 }), F(1.1, { aL: 0.1, kL: 1.95, aR: 0.08, kR: 1.95, s: 0.2, ...both(0.5, 0.25, 1.25), T: -0.12, head: -0.35, tilt: 0.24 }), F(1.6, { aL: 0.05, kL: 1.8, aR: 0.05, kR: 1.8, s: 0.2, ...both(1.1, 1.8, 0.5), T: -0.02, head: -0.2, tilt: 0.08 }), F(2.1, { aL: 0.05, kL: 1.8, aR: 0.05, kR: 1.8, s: 0.2, ...both(2.6, 0.3, 0.4), T: -0.06, head: -0.3, tilt: 0.1 })],
  };
  const FLOWN = {}; for (const k of Object.keys(OFF)) FLOWN[k] = track(OFF[k]);
  const LEG = ['aL', 'kL', 'aR', 'kR']; const N = {};
  function body(kind, t, out, S, x, y, hx, hy, q) {
    const keys = OFF[kind]; if (!keys || t < keys[0].t - 0.1) return 0;
    FLOWN[kind](clamp(t, keys[0].t, keys[keys.length - 1].t), N); q.fill(0);
    for (const k of LEG) q[P[k]] = N[k]; for (const k of ARM) q[P[k]] = N[k]; q[P.sL] = N.s; q[P.sR] = N.s; q[P.T] = N.T; q[P.head] = N.head;
    const a = Math.atan2(hy, hx) + Math.PI * N.turn; const cx = Math.cos(a); const cy = Math.sin(a);
    Body.skeleton(out, q, S, x, y, cx, cy, 0, { b: N.tilt, dx: -cx, dy: -cy, z: 0 });
    let least = Infinity; for (let j = 0; j < NJ; j++) least = Math.min(least, out[j * 3 + 2] - THICK[j] * S); // (on whatever is lowest: his feet, or his knees)
    for (let j = 0; j < NJ; j++) out[j * 3 + 2] += N.up * S * 0.9 - least;
    return smooth(keys[0].t - 0.1, keys[0].t + 0.08, t) * (kind === 'punch' ? 1 - smooth(0.72, 0.95, t) : 1);
  }

  function turned(kind, t) { if (kind !== 'siu') return 0; FLOWN.siu(clamp(t, -0.05, 0.95), N); return Math.PI * N.turn; }

  const api = { KINDS, kindOf, plan, shape, hands, body, turned, RUNS, RING };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Joy = api; }
})(typeof window !== 'undefined' ? window : globalThis);
