// Shared by the match engine (sim.js) and the playback (match.js):
//  - where a player stands, given his formation slot, his team's tactics and where the ball is;
//  - pitch control: who gets to a spot first (after W. Spearman, "Beyond Expected Goals", 2018,
//    simplified to arrival times), used to judge how safe a pass is before it is played.
// All coordinates here are in a team's own frame: d 0..100 from its own goal line to the
// opponent's, w 0..100 across the pitch. Distances for pitch control are in meters.
(function (root) {
  const W = 105;
  const H = 68;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // Math.hypot(x, y) to the bit (V8's algorithm: scale by the larger, sum the squares, sqrt), but
  // inlined: V8's Math.hypot takes boxed arguments and allocates on every call, which in Engine 2's
  // hot loops was most of a match's garbage (about 200 MB) and a fifth of its time.
  function hypot(x, y) {
    const a = Math.abs(x); const b = Math.abs(y);
    if (a === Infinity || b === Infinity) return Infinity;
    if (a !== a || b !== b) return NaN;
    const m = a > b ? a : b;
    if (m === 0) return 0;
    const p = a / m; const q = b / m;
    return Math.sqrt(p * p + q * q) * m;
  }
  const MENT_SHIFT = { defensive: -4, balanced: 0, attacking: 4 };
  const PRESS_SHIFT = { low: -7, mid: 0, high: 6 };

  // Where a player takes up position (before his own small drift and any pressing).
  // bD, bW: the ball, in this team's frame. `out` (optional) is filled and returned instead of a
  // new object, for callers in a hot loop.
  function shapeSpot(slot, tac, bD, bW, inPoss, out) {
    let d;
    let w;
    if (slot.role === 'GK') {
      d = 2.5 + clamp((bD - 25) * 0.07, 0, 6) + (tac.press === 'high' ? 2 : 0);
      w = 50 + (bW - 50) * 0.3;
    } else {
      // the block follows the ball up the pitch (midfield most), and in the attacking third the
      // side in possession pushes on: forwards into the box, midfield to its edge, full-backs overlap
      const follow = bD < 50 ? 0.4 : { DEF: 0.55, MID: 0.65, FWD: 0.6 }[slot.role] || 0.55;
      d = 8 + slot.x * 0.6 + (bD - 50) * follow + (inPoss ? 8 : -2);
      if (inPoss) {
        const a = clamp((bD - 55) / 25, 0, 1);
        const fullback = slot.role === 'DEF' && Math.abs(slot.y - 50) >= 25;
        d += a * (slot.role === 'FWD' ? 10 : slot.role === 'MID' ? 8 : fullback ? 14 : 4);
      }
      d += MENT_SHIFT[tac.mentality] || 0;
      if (!inPoss) d += PRESS_SHIFT[tac.press] || 0;
      if (!inPoss && slot.role === 'DEF') d = Math.min(d, Math.max(bD - 6, 8)); // hold a line behind the ball
      w = 50 + (slot.y - 50) * (inPoss ? 1 : 0.78) + (bW - 50) * (inPoss ? 0.2 : 0.35);
    }
    if (out) { out.d = d; out.w = w; return out; }
    return { d, w };
  }

  // Top speed from pace (m/s): 50 -> 5.8, 97 -> ~8.4. The playback runs players at the same speeds.
  const topSpeed = (pac) => 5.8 + (((pac ?? 75) - 50) / 50) * 2.8;

  // Seconds for a player at `p` to get to `q` (a short reaction, then flat out).
  const arrival = (p, q, speed, react = 0.6) => react + hypot(q.x - p.x, q.y - p.y) / speed;

  // Probability that the side whose time is tA gets there before the side whose time is tB
  // (logistic in the time difference; sigma 0.45 s as in Spearman's model).
  const K = Math.PI / Math.sqrt(3) / 0.45;
  const first = (tA, tB) => 1 / (1 + Math.exp(-K * (tB - tA)));

  // How safe a pass from `from` to `to` (meters, same frame) is against `defs` [{ p, speed }]:
  // the receiver must still have the ball when it gets to him, and on the ground nobody may
  // get across the line of the pass first. Returns 0..1, plus the defender most likely to win it.
  function passSafety(from, spot, defs, air) {
    // the receiver comes towards the ball to take it (in front of his marker): a couple of meters
    const L0 = hypot(spot.x - from.x, spot.y - from.y) || 1;
    const show = air ? 0 : Math.min(2.5, L0 * 0.15);
    const to = { x: spot.x - ((spot.x - from.x) / L0) * show, y: spot.y - ((spot.y - from.y) / L0) * show };
    const len = hypot(to.x - from.x, to.y - from.y);
    const v = air ? 19 : 17; // m/s: a driven pass along the ground, a lofted ball
    const tBall = (air ? 0.6 : 0.15) + len / v;
    let safe = 1;
    let threat = null;
    let worst = 0;
    // at the receiver: a defender who gets to the ball before it reaches him (in the air, the one
    // who gets under it first); one arriving just after can only press him
    const ux = (to.x - from.x) / (len || 1);
    const uy = (to.y - from.y) / (len || 1);
    defs.forEach((o) => {
      // a marker standing behind the receiver (further from the ball) has to come round him first:
      // the ball to feet is held up, not cut out
      const behind = (o.p.x - to.x) * ux + (o.p.y - to.y) * uy > 0 ? 0.7 : 0;
      const risk = 0.85 * first(arrival(o.p, to, o.speed, 0.5) + 0.25 + behind, tBall);
      if (risk > worst) { worst = risk; threat = o; }
    });
    safe *= 1 - worst;
    if (!air && len > 6) {
      // along the way: the ball passes through points a third, half and four fifths of the way;
      // the most dangerous one decides (one defender cannot be at all of them)
      let lane = 0;
      [0.3, 0.55, 0.8].forEach((u) => {
        const q = { x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u };
        const tq = 0.15 + (len * u) / v;
        let m = 0;
        defs.forEach((o) => {
          // he only has to get a foot to it: the last meter is a lunge, not a run
          const reach = Math.max(0, hypot(q.x - o.p.x, q.y - o.p.y) - 1.2);
          const risk = first(0.35 + reach / o.speed, tq);
          if (risk > m) m = risk;
          if (risk > worst) { worst = risk; threat = o; }
        });
        lane = Math.max(lane, m);
      });
      safe *= 1 - lane;
    }
    return { safe, threat };
  }

  const TA = new Float64Array(32); // passSafetyXY scratch: each defender's time
  const LB = 1 - 1e-12; // sqrt(x * x + y * y) * LB never exceeds hypot(x, y)
  const TIE = 1e-9; // s: times this close are both put through exp

  // Same as passSafety, but on plain coordinates and typed arrays so it can run in a hot loop
  // without allocating. The defender most likely to win the ball is left in Shape.lastThreat
  // (an index into the arrays, -1 if none).
  function passSafetyXY(fx, fy, tx, ty, defX, defY, defSpd, nDef, air) {
    const L0 = hypot(tx - fx, ty - fy) || 1;
    const show = air ? 0 : Math.min(2.5, L0 * 0.15);
    const bx = tx - ((tx - fx) / L0) * show;
    const by = ty - ((ty - fy) / L0) * show;
    const len = hypot(bx - fx, by - fy);
    const v = air ? 19 : 17;
    const tBall = (air ? 0.6 : 0.15) + len / v;
    const ux = (bx - fx) / (len || 1);
    const uy = (by - fy) / (len || 1);
    let safe = 1;
    let threat = -1;
    let worst = 0;
    // first() falls as the defender's time rises, so the most dangerous defender is the one who
    // gets there soonest: only his time (and any within TIE of it, so the pick is exactly the
    // per-defender maximum, first index on a tie) goes through exp. A defender whose time cannot
    // beat the best so far (a lower bound from the plain square root) is not timed exactly.
    let tMin = Infinity;
    for (let i = 0; i < nDef; i++) {
      const dx = bx - defX[i]; const dy = by - defY[i];
      const behind = (defX[i] - bx) * ux + (defY[i] - by) * uy > 0 ? 0.7 : 0;
      if (0.5 + (Math.sqrt(dx * dx + dy * dy) * LB) / defSpd[i] + 0.25 + behind > tMin + TIE) { TA[i] = Infinity; continue; }
      const tA = 0.5 + hypot(dx, dy) / defSpd[i] + 0.25 + behind;
      TA[i] = tA;
      if (tA < tMin) { tMin = tA; threat = i; }
    }
    for (let i = 0; i < nDef; i++) {
      if (!(TA[i] - tMin <= TIE)) continue;
      const risk = 0.85 * first(TA[i], tBall);
      if (risk > worst) { worst = risk; threat = i; }
    }
    if (!(worst > 0)) threat = -1;
    safe *= 1 - worst;
    if (!air && len > 6) {
      let lane = 0;
      for (let k = 0; k < 3; k++) {
        const u = k === 0 ? 0.3 : k === 1 ? 0.55 : 0.8;
        const qx = fx + (bx - fx) * u;
        const qy = fy + (by - fy) * u;
        const tq = 0.15 + (len * u) / v;
        let tm = Infinity;
        for (let i = 0; i < nDef; i++) {
          const dx = qx - defX[i]; const dy = qy - defY[i];
          if (0.35 + Math.max(0, Math.sqrt(dx * dx + dy * dy) * LB - 1.2) / defSpd[i] > tm + TIE) { TA[i] = Infinity; continue; }
          const tA = 0.35 + Math.max(0, hypot(dx, dy) - 1.2) / defSpd[i];
          TA[i] = tA;
          if (tA < tm) tm = tA;
        }
        let m = 0;
        for (let i = 0; i < nDef; i++) {
          if (!(TA[i] - tm <= TIE)) continue;
          const risk = first(TA[i], tq);
          if (risk > m) m = risk;
          if (risk > worst) { worst = risk; threat = i; }
        }
        lane = Math.max(lane, m);
      }
      safe *= 1 - lane;
    }
    api.lastThreat = threat;
    return safe;
  }

  const api = { W, H, hypot, MENT_SHIFT, PRESS_SHIFT, shapeSpot, topSpeed, arrival, first, passSafety, passSafetyXY, lastThreat: -1 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Shape = api;
})(typeof window !== 'undefined' ? window : globalThis);
