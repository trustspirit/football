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
//   contacts(m, S)         where and when each foot could push a ball on
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth, lin } = isNode ? require('./view-math.js') : root.View.Math;

  const curve = (pts) => (v) => {
    if (v <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      if (v <= pts[i][0]) { const a = pts[i - 1]; const b = pts[i]; return lerp(a[1], b[1], (v - a[0]) / (b[0] - a[0])); }
    }
    return pts[pts.length - 1][1];
  };
  // By speed (m/s): the share of a stride a foot is on the ground (under a half he runs: there are moments with both
  // feet off it), how high the heel comes through and how long two steps are (own units). He jogs from 1.6 m/s on, sooner
  // than a real man would: he is drawn larger than life and shown a little faster (Broadcast PLAY), and with a real
  // man's steps two thirds of the men on screen looked as if they were out for a walk.
  const DUTY = curve([[0, 0.92], [0.6, 0.72], [1.1, 0.62], [1.6, 0.44], [2.6, 0.35], [4, 0.3], [5.5, 0.26], [8, 0.21]]);
  const LIFT = curve([[0, 0.05], [1.1, 0.08], [1.6, 0.2], [2.6, 0.35], [4, 0.45], [5.5, 0.53], [8, 0.59]]);
  const strideOf = curve([[0, 0.9], [1, 1.2], [2, 1.7], [3, 2.2], [4, 2.68], [5.5, 3.35], [7.5, 4.1], [10, 4.9]]);
  const TAU = Math.PI * 2;
  const DT = 0.01; // s
  const AIR = TAU * 1.15; // a foot in the air always comes down, however slow he has become
  const GOES_ON = 35;
  const UP = 1 / (Math.pow(0.3968, 1.25) * Math.pow(0.6032, 1.9)); // (the curve of a heel through the air reaches 1, at 0.4 of the way)
  const HEEL_UP = 0.12; const HEEL_ON = 0.09; // the heel lifts and rolls forward before the foot leaves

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
        const list = was.steps[i].slice(find(was, i, t0), k).map((x) => ({ ...x, ts: x.ts - t0, tl: x.tl - t0, made: true }));
        return { off, cur: { ...s, ts: s.ts - t0, tl: s.tl <= now ? s.tl - t0 : undefined, made: true }, list }; // (the print is made)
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
        // he passes over the print a little before the middle of its time on the ground, or soon after he has stopped
        const u = clamp(Math.min(s.ts + 0.6, lerp(s.ts, s.tl, lerp(0.5, 0.42, smooth(1.5, 4, s.v)))), 0, secs) * 10;
        const hx = lin(m.hx, u); const hy = lin(m.hy, u); const l = Math.hypot(hx, hy) || 1;
        const w = lerp(0.115, 0.06, smooth(1, 6, s.v)) * S * sg; // (a runner's prints fall nearly in line)
        s.x = m.x(u) - (hy / l) * w;
        s.y = m.y(u) + (hx / l) * w;
        s.yaw = Math.atan2(hy, hx) + sg * 0.13;
        s.run = smooth(1, 2.2, s.v);
        s.lift = LIFT(s.v) * S * lerp(1, 0.6, m.ball ? lin(m.ball, u) : 0);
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

  function foot(m, i, t, S, o) {
    const list = m.steps[i];
    const k = find(m, i, t);
    const a = list[k];
    const c = Math.cos(a.yaw); const s = Math.sin(a.yaw);
    const push = lerp(0.6, 1, a.run) * smooth(0.25, 1.1, a.v);
    if (t <= a.tl || k === list.length - 1) { // on the grass: heel down, flat, heel up
      const q = clamp((t - a.ts) / Math.max(0.05, a.tl - a.ts), 0, 1);
      const heel = smooth(0.6, 1, q) * push;
      o.x = a.x + c * heel * HEEL_ON * S;
      o.y = a.y + s * heel * HEEL_ON * S;
      o.z = (0.08 + heel * HEEL_UP) * S;
      o.yaw = a.yaw;
      o.pitch = 0.22 * (1 - smooth(0, 0.16, q)) * smooth(0.6, 1.6, a.v) - heel * 0.85;
      o.down = 1; o.hold = smooth(0, 0.22, q) * (1 - smooth(0.7, 1, q));
      return o;
    }
    const b = list[k + 1];
    const q = clamp((t - a.tl) / Math.max(0.05, b.ts - a.tl), 0, 1);
    const e = smooth(0, 1, Math.pow(q, 0.9));
    const turn = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
    const low = -1.2 * a.run - 0.2;
    o.x = lerp(a.x + c * push * HEEL_ON * S, b.x, e);
    o.y = lerp(a.y + s * push * HEEL_ON * S, b.y, e);
    o.z = (0.08 + push * HEEL_UP * (1 - q) * (1 - q)) * S + lerp(a.lift, b.lift, q) * UP * Math.pow(q, 1.25) * Math.pow(1 - q, 1.9);
    o.yaw = a.yaw + turn * q;
    o.pitch = q < 0.32 ? lerp(-0.85 * push, low, q / 0.32) : lerp(low, 0.22, smooth(0.32, 0.96, q));
    o.down = 0; o.hold = 0;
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

  const api = { plan, foot, contacts };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Gait = api; }
})(typeof window !== 'undefined' ? window : globalThis);
