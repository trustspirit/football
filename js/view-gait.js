// Broadcast view: feet that stay where they are put. Where a man will be is known (the match is recorded), so
// every footprint is planned before it is made: a planted foot is fixed to the grass, the other swings to its
// next print, and the knees follow (Body.standOn).
//   plan(m, frames, S, was, at)   m: { p, x(u), y(u), sp[], hx[], hy[], stride, foot, ball[]? } at 10 frames a second
//                          (ball: 0..1, he has the ball at his feet). Fills m.steps and m.phase. was: the same man in a
//                          stretch planned before, whose frame `at` is this one's first: his first GOES_ON frames are
//                          taken from there (at the edge of a stretch his speed is not quite right yet, and a step a
//                          little too early would stay so for good), then he goes on in the same step
//   foot(m, i, t, S, out)  foot i (0 left, 1 right) at t seconds: { x, y, z (ankle), yaw, pitch, down, hold (0..1:
//                          how much of him rests on it) }
//   hips(m, t, S)          how high his hips are (m): lowest over a planted foot, highest between two steps
//   swing(m, i, t)         -1..1: how far leg i is behind him or in front of him, for the arms to answer
//   contacts(m, S)         where and when each foot could push a ball on
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth, lin, track } = isNode ? require('./view-math.js') : root.View.Math;
  const { THIGH, SHIN } = isNode ? require('./view-body.js') : root.View.Body;

  const curve = (pts) => (v) => {
    if (v <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      if (v <= pts[i][0]) { const a = pts[i - 1]; const b = pts[i]; return lerp(a[1], b[1], (v - a[0]) / (b[0] - a[0])); }
    }
    return pts[pts.length - 1][1];
  };
  // By speed (m/s): the share of a stride a foot is on the ground (under a half he runs: there are moments with both
  // feet off it) and how long two steps are (own units). He jogs from 1.6 m/s on, sooner than a real man would: he is
  // drawn larger than life and shown a little faster (Broadcast PLAY), and with a real man's steps two thirds of the men
  // on screen looked as if they were out for a walk.
  const DUTY = curve([[0, 0.92], [0.6, 0.72], [1.1, 0.62], [1.6, 0.48], [2, 0.445], [3, 0.385], [4, 0.33], [5, 0.29], [6.5, 0.25], [8, 0.225]]);
  const strideOf = curve([[0, 0.9], [1, 1.2], [2, 1.7], [3, 2.2], [4, 2.68], [5.5, 3.35], [7.5, 4.1], [10, 4.9]]);
  const LIFT = curve([[0, 0.05], [1.1, 0.08], [1.6, 0.13], [3, 0.2], [6, 0.28]]); // how high the heel comes when he walks, or runs sideways or backwards
  // His hips (own units): how high, how much they rise and fall in a step, and when they are highest (share of a step).
  const HIGH = curve([[0, 0.947], [1.1, 0.945], [1.6, 0.932], [2, 0.924], [3, 0.92], [4, 0.916], [5, 0.911], [6.5, 0.904], [8, 0.899]]);
  const BOUNCE = curve([[0, 0], [1, 0.003], [1.6, 0.01], [2, 0.014], [3, 0.023], [4, 0.028], [5, 0.031], [8, 0.034]]);
  const PEAK = curve([[1.6, 0.92], [2, 0.89], [3, 0.81], [4, 0.76], [5, 0.735], [8, 0.715]]);
  // A runner's leg while its foot is in the air, as real runners' go: the thigh against the upright (+ forward) and how far
  // the knee is bent, in degrees, by the share of the swing that is over. He pushes off with the leg nearly straight
  // behind him, folds it as it comes through, the more the faster he runs, lifts the knee, lets the shin swing out, and
  // draws the foot back again before it comes down. (The first and the last say how it goes on beyond the swing.)
  const AT = [-0.06, 0, 0.06, 0.14, 0.25, 0.4, 0.55, 0.7, 0.85, 0.93, 1, 1.06];
  const RUNNER = [ // speed (m/s; he is 1.24 times as large as life, so to him that is less), thigh, knee
    [2, [-12, -15, -15, -13, -3, 16, 29, 33, 30, 26, 21, 16], [24, 27, 38, 52, 66, 72, 62, 42, 22, 15, 15, 17]],
    [3.5, [-16, -20, -21, -18, -4, 21, 39, 45, 40, 34, 26, 19], [20, 24, 38, 62, 86, 95, 81, 53, 26, 16, 16, 18]],
    [5, [-20, -24, -25, -21, -6, 25, 48, 55, 48, 39, 29, 20], [17, 21, 40, 74, 102, 111, 96, 61, 28, 17, 17, 20]],
    [6.5, [-22, -26, -27, -23, -7, 30, 57, 64, 54, 43, 30, 20], [16, 20, 42, 80, 113, 123, 105, 65, 30, 17, 18, 21]],
    [8, [-23, -28, -29, -25, -8, 34, 64, 72, 60, 47, 31, 19], [16, 20, 44, 86, 121, 131, 112, 69, 31, 17, 18, 22]],
  ];
  const FINE = 200; const VS = RUNNER.map((r) => r[0]);
  const LEGS = RUNNER.map(([, thigh, knee]) => {
    const read = track(AT.map((t, i) => ({ t, a: (thigh[i] * Math.PI) / 180, k: (knee[i] * Math.PI) / 180 }))); const o = {}; const out = new Float32Array((FINE + 1) * 2);
    for (let i = 0; i <= FINE; i++) { read(i / FINE, o); out[i * 2] = o.a; out[i * 2 + 1] = o.k; }
    return out;
  });
  const LEG = { x: 0, z: 0, shin: 0 }; // his ankle from his hip (own units, forward and up), and how his shin leans (+: the foot is in front of the knee)
  function leg(q, v) {
    let k = 0; while (k < VS.length - 2 && v > VS[k + 1]) k++;
    const w = clamp((v - VS[k]) / (VS[k + 1] - VS[k]), 0, 1); const f = clamp(q, 0, 1) * FINE; const i = Math.min(FINE - 1, Math.floor(f)); const g = f - i; const A = LEGS[k]; const B = LEGS[k + 1];
    const at = (j) => lerp(lerp(A[i * 2 + j], A[i * 2 + 2 + j], g), lerp(B[i * 2 + j], B[i * 2 + 2 + j], g), w);
    const thigh = at(0); LEG.shin = thigh - at(1);
    LEG.x = THIGH * Math.sin(thigh) + SHIN * Math.sin(LEG.shin); LEG.z = -THIGH * Math.cos(thigh) - SHIN * Math.cos(LEG.shin);
    return LEG;
  }
  const TAU = Math.PI * 2;
  const DT = 0.01; // s
  const AIR = TAU * 1.15; // a foot in the air always comes down, however slow he has become
  const GOES_ON = 35;
  const UP = 1 / (Math.pow(0.3968, 1.25) * Math.pow(0.6032, 1.9)); // (the curve of a heel through the air reaches 1, at 0.4 of the way)
  const FOOT = 0.17; const TIP = 0.065; const FLAT = 0.08; // own units: ankle to toe; how high the ankle is over the toe with the foot level; over the grass
  const OVER = curve([[1.2, 0.5], [2, 0.31], [3, 0.32], [5, 0.335], [8, 0.34]]); // when he passes over a planted foot, as a share of its time on the ground: a runner's lands just in front of him and leaves far behind
  const PUSH = curve([[0.25, 0], [1.1, 0.5], [2, 0.78], [3, 0.88], [5, 1.02], [8, 1.1]]); // how far the heel has turned up when the toe leaves the grass (radians)

  function plan(m, frames, S, was, at) {
    const secs = (frames - 1) / 10;
    const n = Math.ceil(secs / DT) + 1;
    m.phase = new Float32Array(n);
    const first = was ? Math.min(GOES_ON, frames - 1) * 10 : 0;
    for (let i = 0; i < first; i++) m.phase[i] = was.phase[at * 10 + i];
    let ph = was ? was.phase[at * 10 + first] : (m.p * 1.7) % TAU; // (no two men in step)
    const v0 = m.sp[0];
    const feet = [Math.PI, 0].map((off, i) => {
      if (was) {
        const t0 = at / 10; const now = t0 + first * DT; const k = find(was, i, now); const s = was.steps[i][k];
        const list = was.steps[i].slice(find(was, i, t0), k).map((x) => ({ ...x, ts: x.ts - t0, tl: x.tl - t0, made: true, fix: null }));
        return { off, cur: { ...s, ts: s.ts - t0, tl: s.tl <= now ? s.tl - t0 : undefined, made: true, fix: null }, list }; // (the print is made)
      }
      const into = (ph + off) % TAU;
      const cur = { ts: -into / TAU, tl: undefined, v: v0, duty: DUTY(v0), from: ph + off - into };
      if (into >= TAU * cur.duty) cur.tl = -(into - TAU * cur.duty) / TAU;
      return { off, cur, list: [] };
    });
    for (let i = first; i < n; i++) {
      const t = i * DT;
      const v = lin(m.sp, t * 10);
      m.phase[i] = ph;
      let swinging = false;
      for (const f of feet) {
        const into = ph + f.off - f.cur.from;
        if (f.cur.tl === undefined && into >= TAU * DUTY(v)) f.cur.tl = t; // (by how fast he is now: one who sets off from a walk picks his feet up at once)
        if (into >= TAU) { f.list.push(f.cur); f.cur = { ts: t, tl: undefined, v, duty: DUTY(v), from: f.cur.from + TAU }; }
        if (f.cur.tl !== undefined) swinging = true;
      }
      const withBall = m.ball ? lin(m.ball, t * 10) : 0;
      let rate = (TAU * v) / (strideOf(v) * S * m.stride * lerp(1, 0.76, withBall)); // (shorter, quicker steps with the ball)
      if (swinging) rate = Math.max(rate, AIR);
      ph += rate * DT;
    }
    m.steps = feet.map((f, i) => {
      if (f.cur.tl === undefined) f.cur.tl = secs + 0.6;
      f.list.push(f.cur);
      const sg = i ? 1 : -1;
      for (const s of f.list) {
        if (s.made) continue;
        const u = clamp(Math.min(s.ts + 0.6, lerp(s.ts, s.tl, OVER(s.v))), 0, secs) * 10; // (or soon after he has stopped)
        const hx = lin(m.hx, u); const hy = lin(m.hy, u); const l = Math.hypot(hx, hy) || 1;
        const w = lerp(0.115, 0.06, smooth(1, 6, s.v)) * S * sg; // (a runner's prints fall nearly in line)
        s.x = m.x(u) - (hy / l) * w;
        s.y = m.y(u) + (hx / l) * w;
        s.yaw = Math.atan2(hy, hx) + sg * 0.13;
        s.run = smooth(1.2, 2, s.v);
        s.lift = LIFT(s.v) * S * lerp(1, 0.6, m.ball ? lin(m.ball, u) : 0);
        s.push = PUSH(s.v);
      }
      return f.list;
    });
    m.at = [0, 0]; // (where foot() looked last)
  }

  function find(m, i, t) {
    const list = m.steps[i];
    let k = m.at[i];
    while (k > 0 && list[k].ts > t) k--;
    while (k < list.length - 1 && list[k + 1].ts <= t) k++;
    m.at[i] = k;
    return k;
  }

  // where in a step he is: 0 a foot comes down, 1 the other one does
  const stepAt = (m, t) => (2 * lin(m.phase, t * 100)) / TAU;
  function hips(m, t, S) {
    const v = lin(m.sp, t * 10);
    return S * (HIGH(v) + BOUNCE(v) * (m.bob || 1) * Math.cos(TAU * (stepAt(m, t) - PEAK(v))));
  }
  function swing(m, i, t) { // (furthest forward half-way between the two feet on the grass, a walker's as it comes down)
    const v = lin(m.sp, t * 10); const most = lerp(1, lerp(DUTY(v), 1, 0.8), smooth(1, 2.4, v));
    return Math.cos(lin(m.phase, t * 100) + (i ? 0 : Math.PI) - TAU * most);
  }

  // The swing of a runner's leg from print a to print b: his hips carry it, RUNNER moves it, and what is missing at both
  // ends is made up on the way, so that the foot leaves the one print and comes down on the other at the pace it has there
  // (none, but for the heel that is turning up). That is worked out once for each step (a.fix).
  const LOOSE = 0.25; // radians: how much his toe hangs, against the shin, half-way through
  const NEAR = 0.3; const settle = (q) => (q < NEAR ? q * (1 - q / NEAR) * (1 - q / NEAR) : 0); // sets out at pace 1, and is nothing again soon
  const POINT = { x: 0, y: 0, z: 0, shin: 0 }; const OUT = { x: 0, y: 0, z: 0, pitch: 0 };
  function carried(m, a, b, q, S) { // his ankle, if RUNNER had it all
    const t = a.tl + (b.ts - a.tl) * q; const u = t * 10; const eased = m.ball ? lerp(1, 0.72, lin(m.ball, u)) : 1; // (shorter steps with the ball, the knees lower)
    const l = leg(q, lin(m.sp, u) * eased);
    POINT.x = m.x(u) + a.cx * l.x * S; POINT.y = m.y(u) + a.cy * l.x * S; POINT.z = hips(m, t, S) + l.z * S; POINT.shin = l.shin;
    return POINT;
  }
  function fixed(m, a, b, S) {
    const T = b.ts - a.tl; const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; const h = 0.01; const fix = new Float32Array(14); // for x, y, z: missing at the start, at the end, pace missing at the start, at the end; then the shin
    a.cx = (b.x - a.x) / l; a.cy = (b.y - a.y) / l;
    const turning = (2 * a.push) / ((1 - rolls(a)) * Math.max(0.05, a.tl - a.ts)) * FOOT * S * T; const sin = Math.sin(a.push); const pace = [Math.cos(a.yaw) * sin * turning, Math.sin(a.yaw) * sin * turning, Math.cos(a.push) * turning];
    [['x', LEFT.x, LAND.x], ['y', LEFT.y, LAND.y], ['z', LEFT.z, LAND.z]].forEach(([key, left, land], j) => {
      const p0 = carried(m, a, b, 0, S)[key]; const p1 = carried(m, a, b, h, S)[key]; const p2 = carried(m, a, b, 1 - h, S)[key]; const p3 = carried(m, a, b, 1, S)[key];
      fix[j] = left - p0; fix[3 + j] = land - p3; fix[6 + j] = pace[j] - (p1 - p0) / h; fix[9 + j] = -(p3 - p2) / h;
    });
    fix[12] = carried(m, a, b, 0, S).shin; fix[13] = carried(m, a, b, 1, S).shin;
    return fix;
  }
  function through(m, a, b, q, S) {
    const f = a.fix || (a.fix = fixed(m, a, b, S)); const p = carried(m, a, b, q, S); const s = smooth(0, 1, q); const g = settle(q); const e = settle(1 - q);
    OUT.x = p.x + lerp(f[0], f[3], s) + f[6] * g - f[9] * e; OUT.y = p.y + lerp(f[1], f[4], s) + f[7] * g - f[10] * e; OUT.z = p.z + lerp(f[2], f[5], s) + f[8] * g - f[11] * e;
    OUT.pitch = p.shin - lerp(lerp(f[12] - LEFT.pitch, LOOSE, smooth(0, 0.35, q)), f[13] - LAND.pitch, smooth(0.55, 1, q));
    return OUT;
  }

  const LEFT = { x: 0, y: 0, z: 0, pitch: 0 }; const LAND = { x: 0, y: 0, z: 0, pitch: 0 }; // a foot as it leaves the grass, and as it comes down
  const heelFirst = (v) => 0.2 * smooth(0.6, 1.6, v) * lerp(1, 0.45, smooth(4, 8, v));
  const rolls = (a) => lerp(0.6, 0.42, a.run); // the share of its time on the ground after which the heel comes up
  function foot(m, i, t, S, o) {
    const list = m.steps[i];
    const k = find(m, i, t);
    const a = list[k];
    const c = Math.cos(a.yaw); const s = Math.sin(a.yaw);
    if (t <= a.tl || k === list.length - 1) { // on the grass: heel down, flat, then up over the toe
      const q = clamp((t - a.ts) / Math.max(0.05, a.tl - a.ts), 0, 1);
      const p = Math.max(0, (q - rolls(a)) / (1 - rolls(a))); const turned = a.push * p * p; const on = FOOT * (1 - Math.cos(turned));
      o.x = a.x + c * on * S;
      o.y = a.y + s * on * S;
      o.z = Math.max(FLAT, FOOT * Math.sin(turned) + TIP) * S;
      o.yaw = a.yaw;
      o.pitch = heelFirst(a.v) * (1 - smooth(0, 0.16, q)) - turned;
      o.down = 1; o.hold = smooth(0, 0.22, q) * (1 - smooth(0.7, 1, q));
      return o;
    }
    const b = list[k + 1];
    const q = clamp((t - a.tl) / Math.max(0.05, b.ts - a.tl), 0, 1);
    const on = FOOT * (1 - Math.cos(a.push));
    LEFT.x = a.x + c * on * S; LEFT.y = a.y + s * on * S; LEFT.z = Math.max(FLAT, FOOT * Math.sin(a.push) + TIP) * S; LEFT.pitch = -a.push;
    LAND.x = b.x; LAND.y = b.y; LAND.z = FLAT * S; LAND.pitch = heelFirst(b.v);
    o.yaw = a.yaw + Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw)) * q;
    o.down = 0; o.hold = 0;
    // walking, or running sideways or backwards: low over the grass from print to print
    const e = smooth(0, 1, Math.pow(q, 0.9)); const low = Math.min(LEFT.pitch, -1.2 * a.run - 0.2);
    o.x = lerp(LEFT.x, LAND.x, e);
    o.y = lerp(LEFT.y, LAND.y, e);
    o.z = LAND.z + (LEFT.z - LAND.z) * (1 - q) * (1 - q) + lerp(a.lift, b.lift, q) * UP * Math.pow(q, 1.25) * Math.pow(1 - q, 1.9);
    o.pitch = q < 0.32 ? lerp(LEFT.pitch, low, q / 0.32) : lerp(low, LAND.pitch, smooth(0.32, 0.96, q));
    // running, as far as it is the way he faces
    const dx = b.x - a.x; const dy = b.y - a.y; const l = Math.hypot(dx, dy) || 1; const u = t * 10; const hx = lin(m.hx, u); const hy = lin(m.hy, u);
    const runs = lerp(a.run, b.run, q) * smooth(0.25, 0.8, (dx * hx + dy * hy) / (l * (Math.hypot(hx, hy) || 1)));
    if (runs > 0) {
      const r = through(m, a, b, q, S);
      o.x = lerp(o.x, r.x, runs); o.y = lerp(o.y, r.y, runs); o.z = Math.max(FLAT * S, lerp(o.z, r.z, runs)); o.pitch = lerp(o.pitch, r.pitch, runs);
    }
    return o;
  }

  // Where each foot could push a ball on: late in its swing, low, just before it comes down. In order of time: { u
  // (frames), foot, x, y (the middle of the ball at his toe) }.
  const LATE = 0.84; const TOE = 0.17; const BALL = 0.13; // of the swing; own units; m
  function contacts(m, S) {
    const out = []; const o = {};
    for (let i = 0; i < 2; i++) {
      const list = m.steps[i];
      for (let k = 0; k + 1 < list.length; k++) {
        const t = lerp(list[k].tl, list[k + 1].ts, LATE); if (t < 0) continue;
        foot(m, i, t, S, o); const d = TOE * S + BALL; out.push({ u: t * 10, foot: i, x: o.x + Math.cos(o.yaw) * d, y: o.y + Math.sin(o.yaw) * d });
      }
    }
    m.at = [0, 0];
    return out.sort((x, y) => x.u - y.u);
  }

  const api = { plan, foot, hips, swing, contacts };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Gait = api; }
})(typeof window !== 'undefined' ? window : globalThis);
