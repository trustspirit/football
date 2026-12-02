// Engine 2 set pieces: free kicks (direct / worked / crossed / taken short, with a wall), penalties
// and the box roles of a corner or a crossed free kick. Works on the engine's match state M
// (engine.js): setup() when the restart is given, place() for each player during the set-up,
// ready() to take it, take() to take it. Randomness only through world.rng.
//
// Free-kick plans (as the old engine, sim.js playSetPiece):
//  - in shooting range (taking side's depth >= 66 of 100, central): direct shot weighted
//    clamp(1 + (fk - 72) / 12, 0.25, 3) x 1.3 when close (depth >= 72), worked ("routine") 0.8,
//    crossed 0.6; a wall of 4 (3 for a worked one);
//  - wide in the attacking half (depth >= 55): crossed 78 %, short 22 %;
//  - anywhere else, and every indirect free kick (offside): taken short and quick by the nearest man.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const Rules = isNode ? require('./e2-rules.js') : root.E2.Rules;
  const World = isNode ? require('./e2-world.js') : root.E2.World;
  const Brain = isNode ? require('./e2-brain.js') : root.E2.Brain;
  const Play = isNode ? require('./e2-play.js') : root.E2.Play;
  const Shape = isNode ? require('./shape.js') : root.Shape;
  const hypot = Shape.hypot; // (Math.hypot to the bit, without allocating)

  const W = 105;
  const H = 68;
  const GOAL_Y = H / 2;
  const BOX_X = 16.5;
  const BOX_Y0 = 13.84;
  const BOX_Y1 = 54.16;
  const WALL_D = 9.15; // m from the ball
  const WALL_GAP = 0.65; // m between the men in the wall
  const PREP_QUICK = 10; // ticks of set-up: a free kick taken quickly
  const PREP_SET = 30; // ...one worked, crossed or struck at goal
  const PREP_PEN = 40; // ...a penalty
  const WAIT = 100; // ticks: the wall / box roles are given this long to get in place
  const PEN_WAIT = 150; // ticks: everyone out of the box for the penalty, at most
  const PEN_CLEAR = WALL_D + 0.5; // m from the spot the others stand at least
  const RANGE_M = 33; // m from the middle of the goal: no further out for a shot at goal
  const FK_SPEED = 21; // m/s a free kick is struck at (up and over the wall)
  const FK_SHOT = 0.3; // the weight of a shot at goal among a free kick in range's plans (against 0.8 worked, 0.6 crossed)
  const MARK_D = 2; // m a marker stands goal side of his man's box spot (no shoving when both are set)
  const ROLE_WALL = 1; const ROLE_MATE = 2;
  // box spots of the five best in the air, each with a marker: corner, crossed free kick (m from the
  // goal line, across; a fifth so that nobody is left loose by the six-yard box)
  const CORNER_D = [6, 7, 11, 14, 9]; const CORNER_W = [3, -3.5, 0, -8, 6.5];
  const CROSS_D = [10.5, 11.5, 12, 14, 13.5]; const CROSS_W = [3, -2, -6.5, 7, 1.5];
  const clamp = Sim.clamp;
  const eff = Rules.eff; // (technique tires less than the legs: Rules.eff)
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const idxOf = (p) => (p < 11 ? p : p - 11);
  const other = (s) => (s === 'home' ? 'away' : 'home');
  const dirOf = (s) => (s === 'home' ? 1 : -1);
  const firstOf = (s) => (s === 'home' ? 0 : 11);

  function state() {
    return {
      plan: 'short', range: false, indirect: false, prep: PREP_QUICK, d: 0, w: 0,
      nWall: 0, WP: new Int8Array(4), WX: new Float64Array(4), WY: new Float64Array(4),
      mate: -1, mx: 0, my: 0, ROLE: new Uint8Array(22), late: false,
    };
  }

  // The restart R (M.rs) is a free kick or a penalty for `side` at (x, y): spot, taker, plan, roles.
  function setup(M, type, side, x, y) {
    const w = M.world; const R = M.rs; const F = M.fk; const rng = w.rng;
    const dir = dirOf(side); const gx = side === 'home' ? W : 0;
    F.ROLE.fill(0); F.nWall = 0; F.mate = -1; F.late = false;
    if (type === 'penalty') {
      R.x = gx - dir * 11; R.y = GOAL_Y;
      R.taker = penTaker(w, side);
      R.sx = R.x - dir * 0.8; R.sy = GOAL_Y; // (he strikes it from there: no run-up in the sim)
      F.plan = 'penalty'; F.range = false; F.prep = PREP_PEN;
      return;
    }
    R.x = x; R.y = y;
    F.d = World.frameD(side, x); F.w = World.frameW(side, y);
    F.range = !F.indirect && F.d >= 66 && Math.abs(F.w - 50) < 28 && hypot(gx - x, GOAL_Y - y) <= RANGE_M;
    const set = F.range || (!F.indirect && F.d >= 55);
    R.taker = set ? Play.bestFk(w, side) : Play.nearestOf(w, side, x, y, false);
    if (F.range) {
      const fk = eff(w.entry[R.taker], 'fk');
      const wShot = clamp(1 + (fk - 72) / 12, 0.25, 3) * (F.d >= 72 ? 1.3 : 1) * FK_SHOT; // (FK_SHOT: most are worked or crossed, not struck)
      const r = rng() * (wShot + 0.8 + 0.6);
      F.plan = r < wShot ? 'direct' : r < wShot + 0.8 ? 'routine' : 'cross';
    } else if (set) F.plan = rng() < 0.78 ? 'cross' : 'short';
    else F.plan = 'short';
    F.prep = set ? PREP_SET : PREP_QUICK;
    // (close behind it: with the quick set-up back, he may arrive on the run, 0.8 m off his spot)
    R.sx = clamp(x - dir * (set ? 0.8 : 0.5), 0.5, W - 0.5); R.sy = y;
    if (F.range) wall(M, side, F.plan === 'routine' ? 3 : 4);
    if (F.plan === 'routine') layOff(M, side);
    if (F.plan === 'cross') boxRoles(M, side, CROSS_D, CROSS_W);
  }

  // Penalty taker: the best 0.6 shooting + 0.4 kicking outfield player on the pitch.
  function penTaker(w, side) {
    const lo = firstOf(side);
    let best = -1; let bv = -Infinity;
    for (let p = lo; p < lo + 11; p++) {
      if (!w.on[p] || w.entry[p].slot.role === 'GK') continue;
      const v = 0.6 * eff(w.entry[p], 'sho') + 0.4 * eff(w.entry[p], 'fk');
      if (v > bv) { bv = v; best = p; }
    }
    return best >= 0 ? best : Play.keeperOf(w, side);
  }

  // n defenders stand 9.15 m from the ball on its line to the middle of the goal.
  function wall(M, side, n) {
    const w = M.world; const R = M.rs; const F = M.fk;
    const gx = side === 'home' ? W : 0;
    const ux0 = gx - R.x; const uy0 = GOAL_Y - R.y;
    const ul = hypot(ux0, uy0) || 1;
    const ux = ux0 / ul; const uy = uy0 / ul;
    const cx = R.x + ux * WALL_D; const cy = R.y + uy * WALL_D;
    const olo = firstOf(other(side));
    for (let k = 0; k < n; k++) {
      const off = (k - (n - 1) / 2) * WALL_GAP;
      const tx = cx - uy * off; const ty = cy + ux * off;
      let best = -1; let bd = Infinity;
      for (let q = olo; q < olo + 11; q++) {
        if (!w.on[q] || F.ROLE[q] || w.entry[q].slot.role === 'GK') continue;
        const d = hypot(w.px[q] - tx, w.py[q] - ty);
        if (d < bd) { bd = d; best = q; }
      }
      if (best < 0) break;
      F.ROLE[best] = ROLE_WALL; w.group[best] = 1; F.WP[k] = best; F.WX[k] = tx; F.WY[k] = ty; F.nWall = k + 1;
    }
  }

  // Worked free kick: the best striker of a ball near by stands 5 m to the side, towards the middle.
  function layOff(M, side) {
    const w = M.world; const R = M.rs; const F = M.fk; const lo = firstOf(side);
    let sum = 0;
    for (let p = lo; p < lo + 11; p++) if (mateOk(w, p, R.taker)) sum += mateWeight(w, p);
    let r = w.rng() * sum;
    for (let p = lo; p < lo + 11 && F.mate < 0; p++) {
      if (!mateOk(w, p, R.taker)) continue;
      r -= mateWeight(w, p);
      if (r <= 0) F.mate = p;
    }
    if (F.mate < 0) return;
    F.ROLE[F.mate] = ROLE_MATE;
    F.mx = clamp(R.x - dirOf(side) * 1.5, 1, W - 1);
    F.my = clamp(R.y + (R.y < GOAL_Y ? 5 : -5), 1, H - 1);
  }
  const mateOk = (w, p, taker) => w.on[p] && p !== taker && w.entry[p].slot.role !== 'GK';
  const mateWeight = (w, p) => Math.pow(eff(w.entry[p], 'sho') / 75, 3) * (w.entry[p].slot.role === 'DEF' ? 0.3 : 1);

  // Corner / crossed free kick: the five best in the air go to box spots (dist m from the goal line,
  // off m across, mirrored to the side the ball is on); the nearest defenders mark them goal side.
  function boxRoles(M, side, dist, off) {
    const w = M.world; const R = M.rs; const F = M.fk; const lo = firstOf(side);
    const dir = dirOf(side); const gx = side === 'home' ? W : 0;
    const near = R.y < GOAL_Y ? -1 : 1;
    for (let k = 0; k < dist.length; k++) {
      let best = -1; let bs = -Infinity;
      for (let p = lo; p < lo + 11; p++) {
        if (!w.on[p] || p === R.taker || M.BOX[p] >= 0) continue;
        const e = w.entry[p];
        if (e.slot.role === 'GK') continue;
        // (the centre-backs go up: a big man at the back is the corner's first target)
        const sc = eff(e, 'phy') + (e.slot.role === 'DEF' ? (centreBack(e) ? 16 : 2) : e.slot.role === 'FWD' ? 6 : 0);
        if (sc > bs) { bs = sc; best = p; }
      }
      if (best < 0) break;
      M.BOX[best] = k; M.BX[k] = gx - dir * dist[k]; M.BY[k] = GOAL_Y + off[k] * near;
      const olo = firstOf(other(side));
      let mk = -1; let md = Infinity;
      for (let q = olo; q < olo + 11; q++) {
        if (!w.on[q] || M.MARK[q] >= 0 || F.ROLE[q] || w.entry[q].slot.role === 'GK') continue;
        const d = hypot(w.px[q] - M.BX[k], w.py[q] - M.BY[k]);
        if (d < md) { md = d; mk = q; }
      }
      if (mk >= 0) M.MARK[mk] = best;
    }
  }
  const cornerRoles = (M, side) => boxRoles(M, side, CORNER_D, CORNER_W);

  // The delivery: one of the men in the box, the strongest in the air most often.
  function boxTarget(M) {
    const w = M.world;
    let sum = 0;
    for (let p = 0; p < 22; p++) if (M.BOX[p] >= 0) sum += boxWeight(w, p);
    let r = w.rng() * sum;
    let last = -1;
    for (let p = 0; p < 22; p++) {
      if (M.BOX[p] < 0) continue;
      last = p;
      r -= boxWeight(w, p);
      if (r <= 0) return p;
    }
    return last >= 0 ? last : Play.pickMate(M, M.rs.taker, 3, 40);
  }
  // (full-backs and wing-backs stand 36 off the middle of the slot grid; a back three's outer men 25)
  const centreBack = (e) => e.slot.role === 'DEF' && Math.abs(e.slot.y - 50) < 30;
  const CB_AIM = 8; // a centre-back is the delivery's first target this many times as often as another as good in the air
  const boxWeight = (w, p) => Math.pow(eff(w.entry[p], 'phy') / 70, 3) * (centreBack(w.entry[p]) ? CB_AIM : 1);

  // During the set-up: true when the set piece places p (the engine handles the taker and the box
  // roles; the brain everyone else, kept 9.15 m from the ball by keepAway).
  function place(M, p) {
    const w = M.world; const R = M.rs; const F = M.fk;
    if (R.type === 'penalty') {
      const dir = dirOf(R.side); const gx = R.side === 'home' ? W : 0;
      if (w.entry[p].slot.role === 'GK') {
        if (sideOf(p) === R.side) return false; // the other keeper stays in his goal
        Play.steerTo(M, p, gx - dir * 0.3, GOAL_Y, World.topSpeed(w, p));
        return true;
      }
      // everyone else outside the box, spread along its edge, and outside the arc (pushed out
      // from the spot to PEN_CLEAR)
      let tx = gx - dir * (BOX_X + 2 + (p % 4) * 1.2); let ty = GOAL_Y - 15 + ((p * 7) % 30);
      const dx = tx - R.x; const dy = ty - R.y; const d = hypot(dx, dy);
      if (d < PEN_CLEAR) { tx = R.x + (dx / d) * PEN_CLEAR; ty = R.y + (dy / d) * PEN_CLEAR; }
      Play.steerTo(M, p, tx, ty, World.topSpeed(w, p) * 0.8);
      return true;
    }
    const role = F.ROLE[p];
    if (role === ROLE_WALL) {
      for (let k = 0; k < F.nWall; k++) if (F.WP[k] === p) Play.steerTo(M, p, F.WX[k], F.WY[k], World.topSpeed(w, p));
      return true;
    }
    if (role === ROLE_MATE) { Play.steerTo(M, p, F.mx, F.my, World.topSpeed(w, p)); return true; }
    return false;
  }

  // An opponent of a free kick (not in the wall) keeps 9.15 m from the ball.
  function keepAway(M, p) {
    const w = M.world; const R = M.rs;
    if (sideOf(p) === R.side || M.fk.ROLE[p]) return;
    const dx = w.tx[p] - R.x; const dy = w.ty[p] - R.y;
    const d = hypot(dx, dy);
    if (d >= WALL_D + 0.3) return;
    const back = R.side === 'home' ? 1 : -1; // towards the goal he defends
    const ux = d > 0.1 ? dx / d : back; const uy = d > 0.1 ? dy / d : 0;
    Play.steerTo(M, p, R.x + ux * (WALL_D + 0.5), R.y + uy * (WALL_D + 0.5), World.topSpeed(w, p));
  }

  // Everyone in place (or given long enough)?
  function ready(M) {
    const w = M.world; const R = M.rs; const F = M.fk;
    const n = M.n - R.n0;
    if (n < F.prep) return false;
    if (R.type === 'penalty') {
      if (n >= PEN_WAIT) return true;
      for (let p = 0; p < 22; p++) {
        if (!w.on[p] || p === R.taker || w.entry[p].slot.role === 'GK') continue;
        const d = R.side === 'home' ? W - w.px[p] : w.px[p];
        if ((d < BOX_X + 0.5 && w.py[p] > BOX_Y0 - 0.5 && w.py[p] < BOX_Y1 + 0.5) || hypot(w.px[p] - R.x, w.py[p] - R.y) < WALL_D + 0.2) return false; // (a margin: he may still drift in on the kick)
      }
      return true;
    }
    if (n >= WAIT) return true;
    for (let k = 0; k < F.nWall; k++) {
      const q = F.WP[k];
      if (w.on[q] && hypot(w.px[q] - F.WX[k], w.py[q] - F.WY[k]) > 1) return false;
    }
    if (F.mate >= 0 && hypot(w.px[F.mate] - F.mx, w.py[F.mate] - F.my) > 1) return false;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      if (M.BOX[p] >= 0 && hypot(w.px[p] - M.BX[M.BOX[p]], w.py[p] - M.BY[M.BOX[p]]) > 1.5) return false;
      if (M.MARK[p] >= 0) {
        const k = M.BOX[M.MARK[p]];
        if (hypot(w.px[p] - M.BX[k] - dirOf(R.side) * MARK_D, w.py[p] - M.BY[k]) > 1.5) return false;
      }
    }
    return true;
  }

  function take(M) {
    const w = M.world; const R = M.rs; const F = M.fk; const t = R.taker; const rng = w.rng;
    const side = R.side; const dir = dirOf(side);
    const e = w.entry[t];
    // the ball is struck: the wall breaks up (they push apart again; World caps the shove)
    for (let k = 0; k < F.nWall; k++) w.group[F.WP[k]] = 0;
    if (R.type === 'penalty') {
      M.emit({ type: 'penalty', side, holder: idxOf(t) });
      const skill = 0.6 * eff(e, 'sho') + 0.4 * eff(e, 'fk');
      const placement = clamp(0.5 + (skill - 75) / 100 + (rng() - 0.5) * 0.4, 0.1, 1);
      const aim = GOAL_Y + (rng() < 0.5 ? -1 : 1) * (1 + 2.3 * placement);
      Play.doShot(M, t, aim, 24 + rng() * 4, placement, 'penalty', skill);
      return;
    }
    M.emit({
      type: 'freekick', side, holder: idxOf(t), x: Math.round(F.d), y: Math.round(F.w),
      direct: F.plan === 'direct', routine: F.plan === 'routine', range: F.range,
    });
    switch (F.plan) {
      case 'direct': {
        const fk = eff(e, 'fk');
        const placement = clamp(0.4 + (fk - 70) / 80 + rng() * 0.3, 0, 1);
        const aim = GOAL_Y + (rng() < 0.5 ? -1 : 1) * (1.5 + 1.9 * placement);
        Play.doShot(M, t, aim, FK_SPEED, placement, 'freekick', 0.15 * eff(e, 'sho') + 0.85 * fk);
        for (let k = 0; k < F.nWall; k++) M.jumpN[F.WP[k]] = 6; // the wall jumps
        break;
      }
      case 'routine': {
        const q = F.mate >= 0 ? F.mate : Play.pickMate(M, t, 3, 20);
        Play.doPass(M, t, q, w.px[q], w.py[q], 8, 0, null);
        M.fl.fk = true;
        if (F.range && rng() < 0.7) M.oneTime = q;
        break;
      }
      case 'cross': {
        const q = boxTarget(M);
        Brain.setPieceUp(w, M.BOX);
        Play.doPass(M, t, q, w.px[q] + dir * 2.5, w.py[q], 20, 1, 'fkcross', eff(e, 'fk'));
        break;
      }
      default: { // short: the taker's choice of pass
        w.ball.owner = t;
        const out = Brain.onBall(w, t, M.out);
        if (out.action === 'pass') Play.doPass(M, t, out.to, out.tx, out.ty, out.speed, out.loft, null);
        else if (out.action === 'clear') Play.kickLoose(M, t, out.tx, out.ty, out.speed, out.loft);
        else {
          const q = Play.pickMate(M, t, 4, 30);
          const len = hypot(w.px[q] - w.ball.x, w.py[q] - w.ball.y);
          Play.doPass(M, t, q, w.px[q], w.py[q], Play.groundSpeed(len), 0, null);
        }
        break;
      }
    }
  }

  const api = { MARK_D, state, setup, place, keepAway, ready, take, cornerRoles, boxTarget };
  if (isNode) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Setpiece = api; }
})(typeof window !== 'undefined' ? window : globalThis);
