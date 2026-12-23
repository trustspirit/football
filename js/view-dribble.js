// Broadcast view: a man runs with the ball. In the record it sticks to him; drawn, it is a ball: a foot pushes it on, it
// rolls straight and slows down on the grass, and he catches up with it. So it changes its way only where a foot is.
//   plan({ steps, a, b, from, to, first, man(u), near(u), speed(u), rand(u), was }) -> touches [{ u, foot, x, y }]
//       steps    Gait.contacts: where each foot could push it, and when (frames)
//       a, b     he has it from frame a to b; from, to: where it is then ([x, y]); first: frames before the first touch
//       man(u)   -> { x, y, hx, hy } (read at once); near(u): m to the nearest opponent; speed(u): m/s; rand(u): 0..1
//       was      touches settled before (the stretch of the match on screen until now): it goes on from the last of them
//       The first and the last one (foot -1) are where it comes to him and where it leaves him. bow: m by which it goes
//       round his feet on the way to the first touch
//   at(touches, u, o) -> o    where it is at u ([x, y], the rest of o is left alone)
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { lerp, smooth } = isNode ? require('./view-math.js') : root.View.Math;

  const SLOWS = 3.6; // m/s2, on the grass
  const SOON = 2.6; // frames from one touch to the next at least
  const O = [0, 0]; const pair = [null, null];
  function at(list, u, o) {
    let i = 0; while (i < list.length - 2 && list[i + 1].u <= u) i++;
    const a = list[i]; const b = list[i + 1]; const T = (b.u - a.u) / 10; const t = Math.min(T, Math.max(0, (u - a.u) / 10)); const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 1e-6 || T <= 0) { o[0] = b.x; o[1] = b.y; return o; }
    let s; // m from a
    if (SLOWS * T * T >= 2 * L) { const v = Math.sqrt(2 * SLOWS * L); const k = Math.min(t, v / SLOWS); s = v * k - (SLOWS * k * k) / 2; } else s = (L / T + (SLOWS * T) / 2) * t - (SLOWS * t * t) / 2; // (it gets there by itself and lies there, or he meets it on its way)
    const k = s / L; const out = a.bow ? (a.bow * 4 * k * (1 - k)) / L : 0;
    o[0] = a.x + (b.x - a.x) * k - (b.y - a.y) * out; o[1] = a.y + (b.y - a.y) * k + (b.x - a.x) * out;
    return o;
  }

  // From where it came to him to the first foot: past him, not through his legs.
  const LEGS = 0.36; // m from the middle of him
  function goRound(a, b, man) {
    const L = Math.hypot(b.x - a.x, b.y - a.y); if (L < 0.2) return;
    const nx = -(b.y - a.y) / L; const ny = (b.x - a.x) / L; let near = Infinity; let side = 0; let share = 0.5; pair[0] = a; pair[1] = b;
    for (let k = 0.08; k < 0.95; k += 0.06) {
      const u = lerp(a.u, b.u, k); at(pair, u, O); const m = man(u); const x = O[0] - m.x; const y = O[1] - m.y; const d = Math.hypot(x, y);
      if (d < near) { near = d; side = x * nx + y * ny; share = Math.hypot(O[0] - a.x, O[1] - a.y) / L; }
    }
    if (near >= LEGS || share < 0.04 || share > 0.96) return;
    const s = Math.abs(side) > 0.02 ? Math.sign(side) : b.foot ? 1 : -1; const need = Math.sqrt(LEGS * LEGS - Math.max(0, near * near - side * side)) - Math.abs(side);
    a.bow = s * Math.min(0.75, need / (4 * share * (1 - share)));
  }

  // Is it where he can use it all the way from a to b: in front of him, not far to the side, not through his legs?
  function fits(a, b, man) {
    pair[0] = a; pair[1] = b;
    for (const k of [0.25, 0.5, 0.75]) {
      const u = lerp(a.u, b.u, k); at(pair, u, O); const m = man(u); const x = O[0] - m.x; const y = O[1] - m.y; const l = Math.hypot(m.hx, m.hy) || 1;
      const ahead = (x * m.hx + y * m.hy) / l; const side = Math.abs(x * m.hy - y * m.hx) / l;
      if (ahead < 0.35 || ahead > 2.1 || side > 0.55) return false;
    }
    return true;
  }

  // The next touch is as late as the ball stays with him; with a man near him sooner: at every step then, at every second
  // or third one in the open.
  function plan({ steps, a, b, from, to, first = SOON, man, near, speed, rand, was = null }) {
    const list = was && was.length ? was : [{ u: a, foot: -1, x: from[0], y: from[1] }];
    if (list[list.length - 1].u >= b - 1e-6) return list;
    for (;;) {
      const last = list[list.length - 1]; const free = smooth(2.2, 7.5, near(last.u)); const v = speed(last.u);
      const most = lerp(4.6, lerp(6, 13, smooth(2.5, 6, v)), free) * lerp(0.82, 1.15, rand(last.u)); const soon = last.foot < 0 && list.length === 1 ? first : SOON;
      let next = null;
      for (const s of steps) {
        if (s.u < last.u + soon) continue;
        if (s.u > b - SOON || (next && (s.u > last.u + most || !fits(last, s, man)))) break;
        next = s;
      }
      if (!next) break;
      list.push({ u: next.u, foot: next.foot, x: next.x, y: next.y }); if (list.length === 2) goRound(list[0], list[1], man);
    }
    list.push({ u: b, foot: -1, x: to[0], y: to[1] });
    return list;
  }

  const api = { plan, at, SLOWS, SOON };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Dribble = api; }
})(typeof window !== 'undefined' ? window : globalThis);
