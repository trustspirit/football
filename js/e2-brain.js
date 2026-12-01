// Engine 2 player decisions: what the man on the ball does (pass / shoot / dribble / hold / clear),
// where everyone else goes, and the keeper. Decided from real positions with pitch control
// (Shape.passSafetyXY). Pitch meters, x 0..105, y 0..68, home attacks +x.
//
// The engine sets world.tac = { home, away } ({ mentality, style, press }; Sim.TACTIC_DEFAULT when
// missing) and world.poss = 'home' | 'away' (the side in possession, kept while a pass is in flight).
// Brain.init(world) once after World.create keeps per-player state in world.brain. offBall, onBall and
// keeper never allocate: positions and candidates live in module-level scratch arrays, and the
// `out` object handed to onBall belongs to the caller. Randomness only through world.rng.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const Shape = isNode ? require('./shape.js') : root.Shape;
  const hypot = Shape.hypot; // (Math.hypot to the bit, without allocating)
  const World = isNode ? require('./e2-world.js') : root.E2.World;
  const Rules = isNode ? require('./e2-rules.js') : root.E2.Rules;

  const W = 105;
  const H = 68;
  const GOAL_Y = H / 2;
  const BOX_X = 16.5;
  const BOX_Y0 = 13.84;
  const BOX_Y1 = 54.16;
  const clamp = Sim.clamp;
  const eff = Sim.eff;
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const dirOf = (side) => (side === 'home' ? 1 : -1);
  const firstOf = (side) => (side === 'home' ? 0 : 11);

  // ---- tuning (calibrated in Task 11 against tests/e2-metrics.js; SHOOT_XG and MID_* in the final fix round) ----
  const SHOOT_XG = 0.14; // shoot above this xG (lower for good finishers and attacking sides)
  const SHOOT_MAX = 35; // m: never shoot from further out
  const DIRECTNESS = 1.5; // forward/through passes worth more, square/back passes less
  const MAX_CAND = 8; // pass candidates kept for the pitch-control check
  const SOFT = 8; // softmax sharpness on scores (divided by the vision temperature T)
  const T0 = 1.6; const T1 = 30; // vision temperature T = T0 - (pas - 60) / T1 (0.3..2.2): good passers pick the best
  // safety exponent by zone (own half, middle third, final third): how much a risky pass costs
  const CAUTION = [3.3, 2.8, 1.8];
  const AIR_MIN = 30; // m: only longer balls are considered in the air
  const GROUND_MAX = 30; // m: longer passes go in the air (a long one along the ground dies on the way)
  const AIR_K = 0.85; // a lofted ball is harder to bring down
  const AHEAD = 8; // m: the space in front of a team-mate for a ball into his path
  // a man on the move is judged by eye as if he ran at this speed (m/s): a quick one gets there with
  // time to spare, a slow one is caught by a ball into space
  const NOMINAL = 7;
  const TAKE_ON = 0.4; // taking a man on scores this share of a free run: the last resort
  const TAKE_POW = 0.3; // ...times his chance of beating the man to this power (a poor dribbler still tries now and then)
  const TRY0 = 0.45; const TRY_K = 200; // with a man close, he thinks of taking him on in TRY0 + (dri - 75) / TRY_K of looks
  const HOLD_FREE = 4; const HOLD_FADE = 4; // s on the ball before holding it loses its appeal, gone after another HOLD_FADE
  const GK_COME = 0.025; // s of extra reach per point of keeper physical over 75 when coming for a high ball
  const PRESS_DIST = { high: 2.8, mid: 5.2, low: 7 }; // stand-off of the man pressing
  const COVER = { high: 2, mid: 7, low: 7 }; // m: the second man stands this much behind the first (a high press: close behind)
  const PRESS_SPEED = { high: 0.85, mid: 0.76, low: 0.64 }; // share of top speed closing down
  // Shape moves the block by mentality and (out of possession) by the press; here the press and the
  // pass choice do much of that, so the block moves only part of the way (SHIFT_K, MSHIFT_K of it),
  // and mentality's pull on forward passing and shooting is damped by MENT_K.
  const PRESS_SHIFT = { low: -7, mid: 0, high: 6 }; // as Shape
  const MENT_SHIFT = { defensive: -4, balanced: 0, attacking: 4 }; // as Shape
  const SHIFT_K = 0.5; const MSHIFT_K = 0.5; const MENT_K = 0.5;
  const RUN_LEAD = 0.4; // s: a runner breaks this long before the passer looks up...
  const RUN_EARLY = 3; // ...a less clever one earlier: + RUN_EARLY x clamp((90 - att) / 100, 0, 0.4) s
  const RUN_ERR = 2; // his timing error: up to RUN_ERR x clamp((95 - att) / 100, 0.05, 0.4) s either way
  const RUN_STALE = 0.1; // s: after the passer's moment, a run with no pass is given up
  const RUN_V = 1; // m/s towards goal: running in behind
  const CARRY_FREE = 15; // m carried before dribbling again loses its appeal...
  const CARRY_MAX = 25; // ...and from here he looks for anything but another carry
  const SHOOT_ALT_MAX = 22; // m: shooting only because no pass beats it is for inside this
  // a strike from distance (MID_MIN..MID_MAX m, at most one man in the way): an option weighed with
  // the passes, worth MID_V x xG / 0.04, scaled by shooting from MID_SHO0 (none) to +MID_SHO_W (full)
  const MID_MIN = 16; const MID_MAX = 30;
  const MID_V = 0.6; const MID_SHO0 = 75; const MID_SHO_W = 12;
  const MID_PRESS = 1.5; // m: no room to get it off with a man closer than this
  const KEEP_Y = 3.5; // m across from the middle of the goal the keeper goes at most (his near post)
  const SUPPORT_R = 6; // m: how far a supporting player shifts to open a lane
  const DRIB = [[1, 0], [0.8, 0.6], [0.8, -0.6], [0.25, 1], [0.25, -1], [-0.5, 0.85], [-0.5, -0.85]];
  const DRIB_LEN = 6;
  // Offside: the passer sees a man sprinting in behind where he was LAG s ago (the eye lags a fast
  // runner), and in MISREAD of his decisions (less for good passers) does not see one running in
  // behind up to MISREAD_M m past the line; a man drifting back from offside he always sees.
  const LAG = 0.8;
  const MISREAD = 0.4;
  const MISREAD_M = 3;
  const JUDGE = 0.4; // safety misjudged by up to this much (pas 55; none at 95)

  // ---- scratch (shared by every call; nothing here survives a call) ----
  const OX = new Float64Array(11); const OY = new Float64Array(11); const OS = new Float64Array(11);
  const OP = new Int8Array(11);
  let nOpp = 0;
  const CX = new Float64Array(24); const CY = new Float64Array(24); const CT = new Int8Array(24);
  const CK = new Float64Array(24); // pre-filter key, then score
  const CS = new Float64Array(24); // pitch-control safety
  const CA = new Uint8Array(24); // lofted
  const CAH = new Uint8Array(24); // ball into space (not to feet)
  const PICK = new Int8Array(24);
  const SPOT = { d: 0, w: 0 };
  const XY = { x: 0, y: 0 };

  function tacOf(world, side) {
    const t = (world.tac && world.tac[side]) || (world.tactic && world.tactic[side]) || Sim.TACTIC_DEFAULT;
    return t;
  }
  // game state (set by the engine): late on, a side behind pushes on and shoots sooner
  const GS_NONE = { shoot: 1, forward: 1 };
  function gsOf(world, side) {
    return (world.gs && world.gs[side]) || GS_NONE;
  }
  function possOf(world) {
    if (world.poss) return world.poss;
    const b = world.ball;
    if (b.owner >= 0) return sideOf(b.owner);
    return b.last >= 0 ? sideOf(b.last) : 'home';
  }

  function init(world) {
    const brain = {
      nextOff: new Float64Array(22), // time of the next off-ball decision
      nextOn: new Float64Array(22), // time of the next on-ball decision
      seen: new Int16Array(22), // ball owner at the last off-ball decision (reacts to a change)
      run: new Uint8Array(22), // 1 = running in behind
      runFor: new Int16Array(22), // the passer the run is for
      runAt: new Float64Array(22), // when that passer was due to play it
      reset: new Uint8Array(22), // 1 = a run came to nothing: get back and settle before the next
      beat: new Uint8Array(22), // 1 = beaten by the current owner on this carry (e2-play)
      carryX: 0, carryY: 0, gotT: 0, // where and when the current owner got the ball
      owner: -2, // ball owner last seen by the brain
    };
    for (let p = 0; p < 22; p++) {
      // staggered: the 11 of a side are spread over the first half second
      brain.nextOff[p] = world.t + ((p * 5) % 11) * 0.045;
      brain.seen[p] = -2;
      brain.runFor[p] = -1;
    }
    world.brain = brain;
    sync(world);
    return brain;
  }

  // On a new owner: he looks before he decides (0.3..0.6 s, quicker for better players).
  const lookBase = (e) => clamp(0.6 - (eff(e, 'att') + eff(e, 'pas') - 140) / 400, 0.3, 0.6);
  function onInterval(world, p) {
    return lookBase(world.entry[p]);
  }
  function sync(world) {
    const br = world.brain || init(world);
    const o = world.ball.owner;
    if (o !== br.owner) {
      br.owner = o;
      if (o >= 0) {
        br.nextOn[o] = world.t + onInterval(world, o);
        br.carryX = world.px[o]; br.carryY = world.py[o]; br.gotT = world.t;
        br.beat.fill(0);
      }
    }
  }

  function dueOnBall(world, p) {
    sync(world);
    return world.ball.owner === p && world.t >= world.brain.nextOn[p] - 1e-9;
  }

  // Base position (Shape.shapeSpot with the real ball) in pitch meters, into out {x, y}.
  function homeSpot(world, p, out, inPoss) {
    const side = sideOf(p);
    const b = world.ball;
    const ip = inPoss == null ? possOf(world) === side : inPoss;
    const tac = tacOf(world, side);
    Shape.shapeSpot(world.entry[p].slot, tac, World.frameD(side, b.x), World.frameW(side, b.y), ip, SPOT);
    // (out of possession, Shape moves the block by the press: here the presser and the stand-off do
    // much of that, so the block moves only part of the way)
    if (!ip && world.entry[p].slot.role !== 'GK') SPOT.d -= (PRESS_SHIFT[tac.press] || 0) * (1 - SHIFT_K);
    if (world.entry[p].slot.role !== 'GK') SPOT.d -= (MENT_SHIFT[tac.mentality] || 0) * (1 - MSHIFT_K);
    out.x = clamp(World.pitchX(side, SPOT.d), 1, W - 1);
    out.y = clamp(World.pitchY(side, SPOT.w), 1, H - 1);
    return out;
  }

  // Opponents of `side` into OX/OY/OS (on the pitch only).
  function loadOpp(world, side) {
    const lo = side === 'home' ? 11 : 0;
    nOpp = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q]) continue;
      OX[nOpp] = world.px[q]; OY[nOpp] = world.py[q]; OS[nOpp] = World.topSpeed(world, q); OP[nOpp] = q;
      nOpp++;
    }
  }
  function nearestOpp(x, y) {
    let m = 99;
    for (let i = 0; i < nOpp; i++) {
      const d = hypot(OX[i] - x, OY[i] - y);
      if (d < m) m = d;
    }
    return m;
  }
  const goalX = (side) => (side === 'home' ? W : 0);

  // How much a ball to (x, y) is worth from (bx, by), before risk: 1 for keeping it, plus ground
  // gained, nearer goal and room for the receiver; tactics and DIRECTNESS on top.
  // kind: 0 ball to feet, 1 ball into space, 2 carrying it himself (no passing-length style factors)
  function valueAt(world, side, bx, by, x, y, kind) {
    const dir = dirOf(side);
    const tac = tacOf(world, side);
    const sty = Sim.STYLE[tac.style] || Sim.STYLE.balanced;
    const ment = Sim.MENTALITY[tac.mentality] || Sim.MENTALITY.balanced;
    const gx = goalX(side);
    const adv = (x - bx) * dir;
    const gain = hypot(gx - bx, GOAL_Y - by) - hypot(gx - x, GOAL_Y - y);
    const room = clamp(nearestOpp(x, y) / 8, 0, 1);
    const len = hypot(x - bx, y - by);
    let v = 1 + 0.03 * adv * (1 + (ment.forward - 1) * MENT_K) * gsOf(world, side).forward * sty.through + 0.03 * gain + 0.4 * room;
    if (adv > 3) v *= DIRECTNESS; else v /= DIRECTNESS; // square or back
    // style: possession keeps it short, direct goes long, through balls by the style's taste
    if (kind !== 2) {
      if (len < 15) v *= 1 + sty.short * 5;
      else if (len > 25) v *= Math.sqrt(sty.long);
    }
    if (kind === 1) v *= sty.through;
    return v < 0.05 ? 0.05 : v;
  }

  // Risk appetite: the exponent on safety by zone (CAUTION: own half, middle third, final third).
  function cautionAt(side, x) {
    const d = side === 'home' ? x : W - x;
    return d < W / 2 ? CAUTION[0] : d < (2 * W) / 3 ? CAUTION[1] : CAUTION[2];
  }

  function setOut(out, action, to, tx, ty, speed, loft) {
    out.action = action; out.to = to; out.tx = tx; out.ty = ty; out.speed = speed; out.loft = loft;
    out.placement = 0; out.takeOn = -1;
    return out;
  }

  function onBall(world, p, out) {
    sync(world);
    const br = world.brain;
    const rng = world.rng;
    const side = sideOf(p);
    const dir = dirOf(side);
    const e = world.entry[p];
    const b = world.ball;
    const bx = b.x; const by = b.y;
    br.nextOn[p] = world.t + onInterval(world, p);
    loadOpp(world, side);
    const press = nearestOpp(world.px[p], world.py[p]);
    const depth = side === 'home' ? bx : W - bx; // from his own goal line

    // clear: under pressure in his own box
    if (depth < BOX_X && by > BOX_Y0 && by < BOX_Y1 && press < 4) {
      const tx = clamp(World.pitchX(side, 40 + rng() * 15), 2, W - 2);
      const ty = by < GOAL_Y ? 6 + rng() * 14 : H - 6 - rng() * 14;
      return setOut(out, 'clear', -1, tx, ty, 28, 1);
    }

    // ---- pass candidates: each team-mate's feet and the space in front of him ----
    let n = 0;
    const lo = firstOf(side);
    const line = Rules.offsideLine(world, side);
    const pMiss = clamp(MISREAD - (eff(e, 'pas') - 70) / 200, 0.05, 0.9);
    const blind = rng() < pMiss ? rng() * MISREAD_M : 0; // he does not see offside by less than this
    for (let q = lo; q < lo + 11; q++) {
      if (q === p || !world.on[q]) continue;
      // (the line is never behind the ball or halfway; a man sprinting in behind he sees where he was
      // LAG s ago, and only such a man can be misjudged: one drifting back from offside is plainly off)
      const fwdV = world.vx[q] * dir;
      const off = (world.px[q] - (fwdV > RUN_V ? world.vx[q] * LAG : 0) - line) * dir - Rules.OFFSIDE_TOL;
      if (off > blind || (off > 0 && fwdV < RUN_V)) continue;
      for (let k = 0; k < 2; k++) {
        let x = world.px[q];
        let y = world.py[q];
        if (k === 0) {
          // to a man on the move: where he will be when it gets there
          const tl = clamp(0.2 + hypot(x - bx, y - by) / 15, 0, 1.2);
          // (judged by eye: as if he ran at an average pace, so a quick man gets there with time to spare)
          const ks = NOMINAL / World.topSpeed(world, q);
          x = clamp(x + world.vx[q] * tl * ks, 1, W - 1); y = clamp(y + world.vy[q] * tl * ks, 1, H - 1);
        } else if (k === 1) {
          if (e.slot.role !== 'GK' && world.entry[q].slot.role === 'GK') continue;
          x += dir * AHEAD + world.vx[q] * 0.5;
          y += world.vy[q] * 0.5;
          x = clamp(x, 2, W - 2); y = clamp(y, 2, H - 2);
          if ((x - world.px[q]) * dir < 2) continue; // no room in front of him
        }
        const len = hypot(x - bx, y - by);
        if (len < 4 || len > 50) continue;
        const adv = (x - bx) * dir;
        // pre-filter by distance and direction: forward balls of a sensible length first
        CK[n] = adv - Math.abs(len - 16) * 0.35;
        CX[n] = x; CY[n] = y; CT[n] = q; CAH[n] = k;
        n++;
      }
    }
    // keep the best MAX_CAND by the pre-filter key
    const m = n < MAX_CAND ? n : MAX_CAND;
    for (let i = 0; i < n; i++) PICK[i] = i;
    for (let i = 0; i < m; i++) {
      let best = i;
      for (let j = i + 1; j < n; j++) if (CK[PICK[j]] > CK[PICK[best]]) best = j;
      const t = PICK[i]; PICK[i] = PICK[best]; PICK[best] = t;
    }

    // ---- pitch control and value ----
    const caution = cautionAt(side, bx);
    const judge = JUDGE * clamp((95 - eff(e, 'pas')) / 40, 0, 1.2);
    let bestScore = -1;
    let bestChance = 0; // best pass, as the chance of a goal it sets up
    const ment = Sim.MENTALITY[tacOf(world, side).mentality] || Sim.MENTALITY.balanced;
    for (let i = 0; i < m; i++) {
      const c = PICK[i];
      const x = CX[c]; const y = CY[c];
      const len = hypot(x - bx, y - by);
      let s = Shape.passSafetyXY(bx, by, x, y, OX, OY, OS, nOpp, false);
      let air = 0;
      if (len > AIR_MIN) {
        const sa = Shape.passSafetyXY(bx, by, x, y, OX, OY, OS, nOpp, true) * AIR_K; // harder to control
        if (sa > s || len > GROUND_MAX) { s = sa; air = 1; } // (a long one along the ground dies on the way)
      }
      if (CAH[c]) {
        // into space: the receiver has to get there too (he is already moving, so a short reaction)
        const q = CT[c];
        const tRecv = 0.3 + hypot(x - world.px[q], y - world.py[q]) / NOMINAL; // (he judges the run by eye, not by the man's pace)
        const tBall = (air ? 0.6 : 0.15) + len / (air ? 19 : 17);
        s *= Shape.first(tRecv, tBall + 0.3);
      }
      CS[c] = s; CA[c] = air;
      // how safe he judges it: a poor passer misreads the lane (up to +-JUDGE at pas 55)
      s = clamp(s + (rng() - 0.5) * 2 * judge, 0.01, 1);
      const v = valueAt(world, side, bx, by, x, y, CAH[c]);
      const sc = v * Math.pow(s, caution);
      CK[c] = sc;
      if (sc > bestScore) bestScore = sc;
      const gx = goalX(side);
      if (hypot(gx - x, GOAL_Y - y) <= SHOOT_MAX) {
        const ch = s * Rules.xg(x, y, 0) * 0.8;
        if (ch > bestChance) bestChance = ch;
      }
    }

    // ---- shot ----
    const gx = goalX(side);
    const gdist = hypot(gx - bx, GOAL_Y - by);
    const sho = eff(e, 'sho');
    const shootK = (1 + (ment.shoot - 1) * MENT_K) * gsOf(world, side).shoot;
    let mScore = 0; // a strike from distance, weighed with the passes below
    if (gdist <= SHOOT_MAX) {
      let blockers = 0;
      for (let i = 0; i < nOpp; i++) {
        if (world.entry[OP[i]].slot.role === 'GK') continue;
        if (inShotCone(bx, by, gx, OX[i], OY[i])) blockers++;
      }
      const xg = Rules.xg(bx, by, blockers);
      const thr = (SHOOT_XG * clamp(1 - (sho - 70) / 150, 0.75, 1.3)) / shootK;
      if (xg >= thr || (gdist <= SHOOT_ALT_MAX && xg > bestChance && xg >= thr * 0.7)) return shoot(world, out, bx, by, gx, sho);
      // (in front of goal: no more than 45 degrees off the line through the middle of it)
      if (gdist >= MID_MIN && gdist <= MID_MAX && blockers <= 1 && press >= MID_PRESS && Math.abs(by - GOAL_Y) <= Math.abs(gx - bx)) {
        mScore = MID_V * (xg / 0.04) * clamp((sho - MID_SHO0) / MID_SHO_W, 0, 1.5) * shootK;
      }
    }

    // ---- dribble: the most open of seven ways on; a man within 2.5 m in front is taken on or not
    // (one he has already beaten, or who is behind him, is no longer in the way) ----
    let dScore = -1; let dX = 0; let dY = 0; let takeOn = -1;
    const dri = eff(e, 'dri');
    let closeOpp = -1;
    let closeD = 2.5;
    for (let i = 0; i < nOpp; i++) {
      if (br.beat[OP[i]] || (OX[i] - bx) * dir < -0.5) continue;
      const d = hypot(OX[i] - bx, OY[i] - by);
      if (d < closeD) { closeD = d; closeOpp = i; }
    }
    // a long solo carry gets less and less tempting (none past CARRY_MAX): look for the pass
    const carried = hypot(world.px[p] - br.carryX, world.py[p] - br.carryY);
    const tired = clamp(1 - (carried - CARRY_FREE) / (CARRY_MAX - CARRY_FREE), 0, 1);
    const tryIt = tired > 0 && (closeOpp < 0 || rng() < clamp(TRY0 + (dri - 75) / TRY_K, 0.25, 0.8));
    let bestRoom = -Infinity;
    if (tryIt) {
      for (let k = 0; k < DRIB.length; k++) {
        const x = clamp(bx + dir * DRIB[k][0] * DRIB_LEN, 3, W - 3);
        const y = clamp(by + DRIB[k][1] * DRIB_LEN, 3, H - 3);
        if (hypot(x - bx, y - by) < 2) continue; // (into the corner flag: nowhere to go)
        let room = 12;
        for (let i = 0; i < nOpp; i++) {
          if (hypot(OX[i] - bx, OY[i] - by) > 16) continue;
          const a = hypot(OX[i] - x, OY[i] - y);
          const mid = hypot(OX[i] - (bx + x) / 2, OY[i] - (by + y) / 2) + 1;
          if (a < room) room = a;
          if (mid < room) room = mid;
        }
        const sc = room * 1.3 + (x - bx) * dir * 0.55 + rng() * 1.2;
        if (sc > bestRoom) { bestRoom = sc; dX = x; dY = y; dScore = room; }
      }
    }
    if (bestRoom > -Infinity) {
      const room = dScore;
      dScore = valueAt(world, side, bx, by, dX, dY, 2) * 0.85 * tired;
      if (closeOpp >= 0) {
        // taking a man on: his chance of getting past, weighed less heavily than a pass's safety (a
        // poor dribbler still tries now and then), and a last resort
        takeOn = OP[closeOpp];
        dScore *= Math.pow(Rules.beatP(world, p, takeOn), TAKE_POW) * TAKE_ON;
      } else dScore *= Math.pow(clamp(room / 8, 0.25, 1), caution);
    }
    // hold: shield it and wait
    // (not for ever: after HOLD_FREE s on the ball he has to do something with it)
    const hScore = 0.75 * Math.pow(clamp(press / 5, 0.1, 1), caution) * clamp(1 - (world.t - br.gotT - HOLD_FREE) / HOLD_FADE, 0, 1);

    // ---- vision: softmax over scores, temperature from passing ----
    const T = clamp(T0 - (eff(e, 'pas') - 60) / T1, 0.3, 2.2);
    let top = hScore > dScore ? hScore : dScore;
    if (bestScore > top) top = bestScore;
    if (mScore > top) top = mScore;
    let sum = Math.exp((SOFT * (hScore - top)) / T);
    if (dScore > 0) sum += Math.exp((SOFT * (dScore - top)) / T);
    if (mScore > 0) sum += Math.exp((SOFT * (mScore - top)) / T);
    for (let i = 0; i < m; i++) sum += Math.exp((SOFT * (CK[PICK[i]] - top)) / T);
    let r = rng() * sum;
    if (mScore > 0) {
      r -= Math.exp((SOFT * (mScore - top)) / T);
      if (r <= 0) return shoot(world, out, bx, by, gx, sho);
    }
    for (let i = 0; i < m; i++) {
      const c = PICK[i];
      r -= Math.exp((SOFT * (CK[c] - top)) / T);
      if (r <= 0) {
        const len = hypot(CX[c] - bx, CY[c] - by);
        const loft = CA[c] ? clamp(len / 45, 0.5, 1) : 0;
        // on the ground it should still be moving at ~10 m/s when it gets there
        const speed = CA[c] ? 20 : World.passSpeed(len);
        return setOut(out, 'pass', CT[c], CX[c], CY[c], speed, loft);
      }
    }
    if (dScore > 0) {
      r -= Math.exp((SOFT * (dScore - top)) / T);
      if (r <= 0) {
        out = setOut(out, 'dribble', -1, dX, dY, World.topSpeed(world, p), 0);
        out.takeOn = takeOn;
        return out;
      }
    }
    return setOut(out, 'hold', -1, world.px[p], world.py[p], 0, 0);
  }

  // A shot from (bx, by): into the side away from the keeper, placed and struck by his shooting.
  function shoot(world, out, bx, by, gx, sho) {
    const rng = world.rng;
    const placement = clamp(0.35 + (sho - 70) / 100 + rng() * 0.4, 0, 1);
    let gkY = GOAL_Y;
    for (let i = 0; i < nOpp; i++) if (world.entry[OP[i]].slot.role === 'GK') gkY = OY[i];
    const sideY = gkY > by ? -1 : gkY < by ? 1 : rng() < 0.5 ? -1 : 1;
    out = setOut(out, 'shoot', -1, gx, GOAL_Y + sideY * 3.2 * placement, 22 + (sho - 60) / 5, 0);
    out.placement = placement;
    return out;
  }

  // Is (ox, oy) in the triangle from the ball to the posts (with half a meter either side)?
  function inShotCone(bx, by, gx, ox, oy) {
    const span = gx - bx;
    if (span === 0) return false;
    const u = (ox - bx) / span;
    if (u <= 0 || u >= 1) return false;
    const lo = by + (30.34 - 0.5 - by) * u;
    const hi = by + (37.66 + 0.5 - by) * u;
    return oy >= lo - 0.5 && oy <= hi + 0.5;
  }

  // ---- off the ball ----
  function offBall(world, p) {
    if (!world.on[p]) return;
    sync(world);
    const br = world.brain;
    const b = world.ball;
    if (b.owner === p) return;
    if (world.entry[p].slot.role === 'GK') { keeper(world, p); return; }
    // react to the ball changing hands within a moment, otherwise every 0.5..1 s
    if (br.seen[p] !== b.owner) {
      br.seen[p] = b.owner;
      const react = world.t + 0.1 + world.rng() * 0.25;
      if (react < br.nextOff[p]) br.nextOff[p] = react;
    }
    // a runner whose pass did not come turns back at once
    if (br.run[p] && b.owner === br.runFor[p] && world.t > br.runAt[p] + RUN_STALE) br.nextOff[p] = world.t;
    if (world.t < br.nextOff[p] - 1e-9) return;
    br.nextOff[p] = world.t + 0.5 + world.rng() * 0.5;
    const side = sideOf(p);
    if (possOf(world) === side) attack(world, p, side);
    else defend(world, p, side);
  }

  function attack(world, p, side) {
    const br = world.brain;
    const b = world.ball;
    const dir = dirOf(side);
    const e = world.entry[p];
    const role = e.slot.role;
    const top = World.topSpeed(world, p);
    homeSpot(world, p, XY, true);
    let tx = XY.x; let ty = XY.y;
    let want = top * 0.7;
    const line = Rules.offsideLine(world, side);
    const owner = b.owner;
    const mateOwns = owner >= 0 && sideOf(owner) === side;

    // a run in behind lasts while the passer has it or his pass is on its way; if the passer was due
    // and kept it instead (hold, dribble), the run is dead: back onside
    if (br.run[p] && (!(owner === br.runFor[p] || (owner < 0 && b.last === br.runFor[p]))
      || (owner === br.runFor[p] && world.t > br.runAt[p] + RUN_STALE))) {
      if (owner === br.runFor[p]) br.reset[p] = 1;
      br.run[p] = 0; br.runFor[p] = -1;
    }
    // after a dead run: settled once back behind the line and no longer charging on
    if (br.reset[p] && (line - world.px[p]) * dir >= 0.5 && world.vx[p] * dir < 1) br.reset[p] = 0;
    const depth = side === 'home' ? b.x : W - b.x;
    const wideBall = Math.abs(b.y - GOAL_Y) > 18;

    if (role === 'FWD') {
      // on the last line, ready to go
      if ((line - dir - tx) * dir > 0) tx = line - dir;
      // a new run only from onside, and not straight on from one that came to nothing
      if (!br.run[p] && !br.reset[p] && mateOwns && depth < W - 22 && (line - world.px[p]) * dir >= 0) {
        // break when the passer looks up (his next decision), timed by the striker's reading of it
        loadOpp(world, side);
        const looks = nearestOpp(world.px[owner], world.py[owner]) > 2.5;
        const att = eff(e, 'att');
        const err = (world.rng() - 0.5) * 2 * clamp((95 - att) / 100, 0.05, 0.4) * RUN_ERR;
        const go = br.nextOn[owner] - RUN_LEAD - RUN_EARLY * clamp((90 - att) / 100, 0, 0.4) + err;
        if (looks && world.t >= go - 1e-9) { br.run[p] = 1; br.runFor[p] = owner; br.runAt[p] = br.nextOn[owner]; }
        else if (looks && go < br.nextOff[p]) br.nextOff[p] = go; // come back to it on time
      }
    }
    if (br.run[p]) {
      tx = clamp(line + dir * 12, 6, W - 6);
      ty = clamp(ty + (GOAL_Y - ty) * 0.3, 4, H - 4);
      want = top;
    } else {
      // box runs: ball wide in the final third, the striker and one midfielder attack the box
      if (depth > (2 * W) / 3 && wideBall && (role === 'FWD' || role === 'MID') && boxRunner(world, p, side, role)) {
        const gx = goalX(side);
        if (role === 'FWD') { tx = gx - dir * 6; ty = GOAL_Y + (b.y > GOAL_Y ? 3 : -3); } // near post
        else { tx = gx - dir * 12; ty = GOAL_Y; } // penalty spot area
        want = top * 0.9;
      } else if (Math.abs(e.slot.y - 50) >= 25 && (e.slot.y - 50) * (side === 'home' ? 1 : -1) * (b.y - GOAL_Y) < 0) {
        // far side: wide for the switch
        ty = ty < GOAL_Y ? 4 : H - 4;
      } else if (mateOwns && role !== 'FWD') {
        // support: if the lane to his spot is shut, slide to the nearby spot the ball can reach
        support(world, p, side, tx, ty);
        tx = XY.x; ty = XY.y;
      }
      // nobody but a runner goes beyond the line
      if ((tx - (line - dir)) * dir > 0) tx = line - dir;
    }
    world.tx[p] = clamp(tx, 1, W - 1);
    world.ty[p] = clamp(ty, 1, H - 1);
    world.want[p] = want;
  }

  // The FWD nearest the goal, or the most advanced MID, gets the box run.
  function boxRunner(world, p, side, role) {
    const lo = firstOf(side);
    const gx = goalX(side);
    let best = -1; let bd = Infinity;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || q === world.ball.owner || world.entry[q].slot.role !== role) continue;
      const d = Math.abs(gx - world.px[q]) + Math.abs(GOAL_Y - world.py[q]) * 0.5;
      if (d < bd) { bd = d; best = q; }
    }
    return best === p;
  }

  // Into XY: from (sx, sy), the point within SUPPORT_R m the ball can reach most safely.
  function support(world, p, side, sx, sy) {
    const b = world.ball;
    loadOpp(world, side);
    XY.x = sx; XY.y = sy;
    let best = Shape.passSafetyXY(b.x, b.y, sx, sy, OX, OY, OS, nOpp, false);
    if (best > 0.6) return;
    for (let r = SUPPORT_R / 2; r <= SUPPORT_R; r += SUPPORT_R / 2) {
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        const x = clamp(sx + Math.cos(a) * r, 2, W - 2);
        const y = clamp(sy + Math.sin(a) * r, 2, H - 2);
        const s = Shape.passSafetyXY(b.x, b.y, x, y, OX, OY, OS, nOpp, false) - 0.01 * r;
        if (s > best) { best = s; XY.x = x; XY.y = y; }
      }
    }
  }

  function defend(world, p, side) {
    const b = world.ball;
    const tac = tacOf(world, side);
    const top = World.topSpeed(world, p);
    const role = world.entry[p].slot.role;
    const ownGx = side === 'home' ? 0 : W;
    const lo = firstOf(side);
    // rank by distance to the ball (outfield only)
    const dMe = hypot(world.px[p] - b.x, world.py[p] - b.y);
    let rank = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (q === p || !world.on[q] || world.entry[q].slot.role === 'GK') continue;
      const d = hypot(world.px[q] - b.x, world.py[q] - b.y);
      if (d < dMe || (d === dMe && q < p)) rank++;
    }
    // unit vector from the ball to the middle of our goal
    let gx = ownGx - b.x; let gy = GOAL_Y - b.y;
    const gl = hypot(gx, gy) || 1;
    gx /= gl; gy /= gl;
    const pk = PRESS_DIST[tac.press] != null ? tac.press : 'mid';
    if (rank === 0) {
      world.tx[p] = clamp(b.x + gx * PRESS_DIST[pk], 1, W - 1);
      world.ty[p] = clamp(b.y + gy * PRESS_DIST[pk], 1, H - 1);
      world.want[p] = top * PRESS_SPEED[pk];
      return;
    }
    if (rank === 1) {
      const c = PRESS_DIST[pk] + COVER[pk];
      world.tx[p] = clamp(b.x + gx * c, 1, W - 1);
      world.ty[p] = clamp(b.y + gy * c + (GOAL_Y - b.y) * 0.1, 1, H - 1);
      world.want[p] = top * 0.8;
      return;
    }
    homeSpot(world, p, XY, false);
    let tx = XY.x; let ty = XY.y;
    // mark the nearest opponent to his spot (not the man on the ball), goal side and ball side
    const olo = side === 'home' ? 11 : 0;
    let mk = -1; let md = 15;
    for (let q = olo; q < olo + 11; q++) {
      if (!world.on[q] || q === b.owner || world.entry[q].slot.role === 'GK') continue;
      const d = hypot(world.px[q] - tx, world.py[q] - ty);
      if (d < md) { md = d; mk = q; }
    }
    if (mk >= 0) {
      const ox = world.px[mk]; const oy = world.py[mk];
      let ux = ownGx - ox; let uy = GOAL_Y - oy;
      const ul = hypot(ux, uy) || 1;
      let vx = b.x - ox; let vy = b.y - oy;
      const vl = hypot(vx, vy) || 1;
      ux = (ux / ul) * 0.7 + (vx / vl) * 0.3; uy = (uy / ul) * 0.7 + (vy / vl) * 0.3;
      const k = (1.5 + vl / 15) / (hypot(ux, uy) || 1);
      tx = ox + ux * k; ty = oy + uy * k;
    }
    if (role === 'DEF') tx = defLine(world, side); // the back line holds one x
    world.tx[p] = clamp(tx, 1, W - 1);
    world.ty[p] = clamp(ty, 1, H - 1);
    world.want[p] = top * 0.8;
  }

  // Shared x of the back line: the mean of the defenders' base spots.
  function defLine(world, side) {
    const lo = firstOf(side);
    let s = 0; let n = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || world.entry[q].slot.role !== 'DEF') continue;
      homeSpot(world, q, XY, false);
      s += XY.x; n++;
    }
    return n ? s / n : W / 2;
  }

  // ---- keeper ----
  function keeper(world, p) {
    const side = sideOf(p);
    const b = world.ball;
    const gx = side === 'home' ? 0 : W;
    const dir = dirOf(side);
    const top = World.topSpeed(world, p);
    // a high ball dropping into his box: go and claim it if he gets there in time
    if (b.owner < 0 && (b.h > 0 || b.vh > 0)) {
      const tl = (b.vh + Math.sqrt(b.vh * b.vh + 2 * 9.8 * b.h)) / 9.8;
      const lx = b.x + b.vx * tl; const ly = b.y + b.vy * tl;
      const ld = (lx - gx) * dir;
      // (one dropping just behind his line, under the bar, he takes on the line)
      if (ld > -3 && ld < BOX_X && ly > BOX_Y0 && ly < BOX_Y1) {
        const kx = ld > 0.5 ? lx : gx + dir * 0.5;
        const reach = 0.3 + hypot(kx - world.px[p], ly - world.py[p]) / top;
        if (reach < tl + 0.4 + (eff(world.entry[p], 'phy') - 75) * GK_COME) { // a commanding keeper comes for more
          world.tx[p] = kx; world.ty[p] = ly; world.want[p] = top;
          return;
        }
      }
    }
    // on the line from the middle of the goal to the ball, 1..6 m out (further when the ball is far)
    const ux = b.x - gx; const uy = b.y - GOAL_Y;
    const ul = hypot(ux, uy) || 1;
    const out = clamp(1 + (ul - 8) * 0.12, 1, 6); // meters off the goal line
    const ax = Math.abs(ux) / ul; // x share of the unit vector
    let k = ax > 0.05 ? out / ax : out;
    if (k < 1) k = 1;
    if (k > ul * 0.8) k = ul * 0.8; // never past the ball
    // the ball out wide: he goes along the same line only as far as his near post (KEEP_Y across)
    const ay = Math.abs(uy) / ul;
    if (ay * k > KEEP_Y) k = KEEP_Y / ay;
    const tx = gx + (ux / ul) * k;
    const ty = GOAL_Y + (uy / ul) * k;
    world.tx[p] = tx;
    world.ty[p] = ty;
    // quick across when he is out of position, then settles
    const far = hypot(tx - world.px[p], ty - world.py[p]);
    world.want[p] = far > 1 ? top : top * 0.8;
  }

  const api = { SHOOT_XG, DIRECTNESS, init, onBall, dueOnBall, offBall, keeper, homeSpot };
  if (isNode) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Brain = api; }
})(typeof window !== 'undefined' ? window : globalThis);
