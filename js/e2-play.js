// Engine 2 open play: the man on the ball's decision carried out (pass with its aiming error, shot,
// dribble, clearance), the loose ball (who goes for it, who gets it, interceptions, headers), tackles
// and the shot's flight to the save / woodwork / line. Works on the engine's match state M (see
// engine.js); events go out through M.emit. No allocation per tick: scratch lives at module level.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const Shape = isNode ? require('./shape.js') : root.Shape;
  const hypot = Shape.hypot; // (Math.hypot to the bit, without allocating)
  const World = isNode ? require('./e2-world.js') : root.E2.World;
  const Rules = isNode ? require('./e2-rules.js') : root.E2.Rules;
  const Brain = isNode ? require('./e2-brain.js') : root.E2.Brain;
  const Label = isNode ? require('./e2-label.js') : root.E2.Label;

  const W = 105;
  const H = 68;
  const GOAL_Y = H / 2;
  const POST_LO = 30.34;
  const POST_HI = 37.66;
  const G = 9.8;
  const DRIB_RUN = 12; // m: how far on a dribbler aims his run (he decides again well before)
  const HOLD_BACK = 0.5; // m: a jockey holds a man only from goal side of him (goalSide)
  const KICKER_OFF = 4; // ticks after his kick before the kicker may touch it again
  const REACH = 1; // m: a player gets a touch on a ball this close...
  const REACH_H = 2; // ...and no higher (a keeper in his box: GK_REACH, GK_REACH_H)
  const GK_REACH = 1.8;
  const GK_REACH_H = 2.8; // (for a keeper of phy 85; gkReachH: more for a commanding one)
  const GKH_K = 0.03; // m of keeper reach in the air per point of physical over 85
  const GK_AIR = 0.8; const GKA_K = 0.04; // a keeper holds a high ball he gets to: GK_AIR + (phy - 75) x GKA_K
  // a pass meant for someone else: a defender gets to it before the man it was for by the pace
  // between them (PACE_K a point), from AIR_CUT in the air
  const PACE_K = 0.05; const AIR_CUT = 0.85;
  const AIR_TOUCH = 1; // m: a ball higher than this is won in the air
  const TACKLE_R = 1.7; // m from the defender to the ball
  const TACKLE_GAP = 12; // ticks between two tackles by the same man
  const DUEL_R = 2; // m from the defender to the ball: a take-on is decided
  const BEATEN_T = 20; // ticks a beaten man cannot tackle
  const ENGAGE = { high: 6, mid: 4.5, low: 3.5 }; // m: the nearest man steps in to win it
  const PRESS_PICK = { high: 0.1, mid: 0, low: -0.05 }; // on the chance of cutting out a pass that reaches him
  const ENGAGE_T = 3; const ENGAGE_V = 4; // s on the ball before the reach grows by ENGAGE_V m a second
  // closing down (engage): jockeying inside JOCKEY_ZONE m, committing to a tackle within reach
  const JOCKEY_ZONE = 9;
  const JOCKEY = { high: 2, mid: 2.6, low: 3.2 }; // m off the man while jockeying
  const APPROACH = { high: 0.6, mid: 0.4, low: 0.3 }; // m/s of closing a meter still to go
  const PRESS_V = { high: 0.85, mid: 0.76, low: 0.64 }; // share of top speed at most (as the brain)
  const COMMIT = { high: 0.5, mid: 0.27, low: 0.15 }; // commitments a second within reach
  const COMMIT_VULN = 3; const COMMIT_LONG = 0.5; const COMMIT_BOX = 2.7; const COMMIT_N = 6;
  const SHUFFLE = 0.4; const SHUFFLE_R = 1.5; // jockeying within JOCKEY + SHUFFLE_R m: at most SHUFFLE of top speed
  const JOCKEY_NEAR = 1.6; const NEAR_GOAL = 30; // m off the man within NEAR_GOAL m of his own goal line
  const JOCKEY_MATCH = 0.8; // he gives ground a little slower than the man comes at him
  const JOCKEY_EASE = 0.7; // s (World ease) for the jockeying man's steps
  const TACKLE_NEAR = 1.2; // m: closer than this to the ball, a man not committed tackles too
  const TACKLE_BEHIND = 0.9; // m to the ball for a man coming from behind the one on it (he has to get round him)
  const ASSIST_T = 100; // ticks: the last pass counts as the assist within 10 s
  const NS = 16; // samples (0.2 s apart) when working out where a player meets a loose ball
  const CHASE_LOSE = 1; const CHASE_SECOND = 0.7; // s later than the other side's man: he follows it up at this share of top speed
  const CHASE_GAP = 0.4; // s: a team-mate this much quicker to a pass than the man it was for goes for it too
  const CHASE_READ_N = 4; // ticks after a pass before a team-mate reads that it is going astray
  const CHASE_EVERY = 3; // ticks between choosing who goes for a loose ball
  const REACT = 0.15; // s before a player starts moving to a new point
  // (late on, as his legs fade, a little slower to react: up to REACT_FADE s for a 10 % fade)
  const REACT_FADE = 0.05;
  const reactOf = (w, p) => REACT + (REACT_FADE * (1 - w.fade[p])) / 0.1;
  const ACC = World.ACC; // m/s^2, as World.stepPlayers
  const BRAKE = 0.8 * World.ACC; // he slows down onto his target at 80 % of it
  const MEET_MARGIN = 0.3; // s: the receiver goes to where he is there this much before the ball
  const MEET_LATE = 0.6; // s: the waiting point may be this much later than the soonest touch
  const RECV_TOL = 0.8; // m: his meeting point still lies on the ball's line
  const BLOCK_T = 2; // ticks after the kick a pass is past a man before he can react...
  const BLOCK_K = 0.35; // ...his share of the usual cut-out chance then
  const DEFL_V = 4; const DEFL_ANG = 1.1; const DEFL_K0 = 0.3; const DEFL_K1 = 0.4; // ...and it comes off him: m/s, rad off its line, share of its pace kept
  const BLAST_V = 11; const BLAST_A0 = 0.9; const BLAST_A1 = 1.3;
  const CROSSES = new Set(['cross', 'cutback', 'corner', 'fkcross']);
  const CROSS_OUT = 0.7; // a cross cut out by a defender in his box: this often turned behind
  // (a corner or a free kick into the box he is set for: turned or headed behind far less often -
  // one corner in five led straight to the next, up to four in a row)
  const SET_OUT = 0.25; const SET_HEAD_OUT = 0.15;
  const SET_BALLS = new Set(['corner', 'fkcross']);
  // a blocked shot goes behind off the blocker this often; the rest come back off him into play
  // (every block used to fly on past the post for a corner)
  const BLK_BEHIND = 0.6;
  const BACK_A0 = 0.7; const BACK_A1 = 1.1; const BACK_SNAP = 1;
  const PARRY_OUT = 0.85; // a parry wide of the middle: this often round the post
  const PARRY_V0 = 4; const PARRY_V1 = 3; // m/s behind him, round the post (2-4 died on the line half the time)
  const CROSS_BLK_R = 3; const CROSS_BLK = 0.75; // a cross blocked by a man this close in front: up to CROSS_BLK
  const BLK_V0 = 17; const BLK_V1 = 5; // m/s off the block: the cross's pace, much of it kept (it was 8-14: most died short of the line)
  const HEAD_OUT = 0.7;
  const HEAD_MIN = 0.065; // ground xG from where he meets it: a header at goal from here (0.04 gave a third of all shots in headers; 0.08 left half a match of headers under 0.05 xG from corners)
  const BLK_BODY = 1.8; const BLK_K = 0.75; // shot blocks (doShot)
  const MISS_MIN = 0.25; const MISS_POW = 1.3; const MISS_SPAN = 3.9; // m wide of the post a miss goes // a ball headed clear within 12 m of his own line: this often behind
  // first touch: below CTRL_P passing, a pass runs under the receiver's foot CTRL_K more often a
  // point (for a ball arriving at 10 m/s; a quicker one more), but he keeps CTRL_MIN of them at least
  const CTRL_P = 85; const CTRL_K = 0.006; const CTRL_MIN = 0.6;
  // closed down, he gets less on it: the error grows from nothing with a man PRESS_R m away to
  // PRESS_ERR more (x1.5) with one PRESS_RAMP m closer still (a real but moderate factor)
  const PRESS_ERR = 0.5; const PRESS_R = 3; const PRESS_RAMP = 2;
  // aiming error, per m and per point of passing under 95, and per point squared: unpressed, a 20 m
  // ball misses by ~1.2 m at pas 72 (mean miss ~1.25 sigma), ~2.3 m at pas 55; ~1.45 m in a match at pas 72
  const PASS_ERR = 0.0005;
  const PASS_ERR2 = 2.5e-5;
  // a longer ball is harder to weight: the error grows faster than its length (x(len / LEN_REF)^LEN_POW)
  const LEN_REF = 20; const LEN_POW = 0.5;
  const PASS_LIFE = 80; // ticks: a pass nobody has got to in 8 s is just a loose ball
  const DIVE_T = 0.4; // s before the ball reaches him that the keeper dives
  const DIVE_STEP = 0.7; // m per tick in a dive (7 m/s)
  const DIVE_RANGE = 2.5; // m a dive covers at most
  const HANDS = 1.2; // m: a keeper's save reach from his body
  const KEEP_LAG = 0.1; // s of a shot's flight before the keeper's first move (keeperReaches)
  const SHOOT_MAX = 35; // m: as the brain, nobody strikes it first time from further out
  const PEN_XG = 0.76; // a penalty's xG (the usual figure)
  const NONE = 0; const PASS = 1; const LOOSE = 2; // M.fl.type: nothing / a pass / a loose kick
  const clamp = Sim.clamp;
  const eff = Rules.eff; // (technique tires less than the legs: Rules.eff)
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const idxOf = (p) => (p < 11 ? p : p - 11);
  const other = (s) => (s === 'home' ? 'away' : 'home');
  const dirOf = (s) => (s === 'home' ? 1 : -1);
  const firstOf = (s) => (s === 'home' ? 0 : 11);
  const round1 = (v) => Math.round(v * 10) / 10;
  const round2 = (v) => Math.round(v * 100) / 100;
  // ground pass speed: still moving at ~10 m/s when it gets there (as the brain)
  const groundSpeed = World.passSpeed;

  // ---- scratch (shared; nothing survives a call) ----
  const OX = new Float64Array(11); const OY = new Float64Array(11); const OS = new Float64Array(11);
  // men in the way of a shot (doShot): who, how far along it, how far off its line, block chance, weight
  const BLK_Q = new Int8Array(11); const BLK_U = new Float64Array(11); const BLK_D = new Float64Array(11);
  const BLK_W = new Float64Array(11); const BLK_P = new Float64Array(11);
  const CAND = [];
  const KICK = { x0: 0, y0: 0, tx: 0, ty: 0, loft: 0, restart: null };
  const KOPT = { speed: 0, loft: 0 };
  const SHOT = { x: 0, y: 0, speed: 0, placement: 0, skill: null, kind: null, hard: false, blockers: 0, blockP: null, rush: 0 };
  const IP = { x: 0, y: 0, ok: false };
  const XY2 = { x: 0, y: 0 };
  const SEG = { x: 0, y: 0, t: 0 };
  const RCH = { kx: 0, yk: 0, yc: 0, sgn: 1, r: 0 };
  const REAIM = [0.9, 0.5, 0];
  // ball prediction: up to PRED_AIR flights (the kick, then bounces), then the roll (predSetup)
  const PRED_AIR = 4;
  const PT = new Float64Array(PRED_AIR); const PX = new Float64Array(PRED_AIR); const PY = new Float64Array(PRED_AIR);
  const PS = new Float64Array(PRED_AIR); const PH = new Float64Array(PRED_AIR); const PV = new Float64Array(PRED_AIR);
  const PR = { n: 0, ux: 0, uy: 0, rt: 0, rx: 0, ry: 0, rs: 0, stop: 0, ex: 0, ey: 0,
    kx: NaN, ky: 0, kh: 0, kvx: 0, kvy: 0, kvh: 0 }; // k*: the ball state it was set up for
  const BP = { x: 0, y: 0, h: 0 };

  // ---------- open play ----------
  function playTick(M) {
    const w = M.world; const b = w.ball;
    const o = b.owner;
    if (o >= 0 && Brain.dueOnBall(w, o) && w.hands !== o) {
      const out = Brain.onBall(w, o, M.out);
      execute(M, o, out);
    }
    if (o >= 0 && w.hands === o) handsTick(M, o);
    // (every LANE_EVERY ticks, and at once for a new man on the ball)
    if (b.owner >= 0 && (M.n % LANE_EVERY === 0 || M.laneO !== b.owner)) { M.laneO = b.owner; laneTick(M); }
    // loose ball: one man of each side goes for it (the intended receiver for the passing side)
    let chH = -1; let chA = -1; let chM = -1;
    if (b.owner < 0 && !M.sh.on) {
      // who goes for it is looked at again every CHASE_EVERY ticks (and on every new kick)
      if (M.n - M.chN >= CHASE_EVERY || M.chN <= M.kickN || M.chType !== M.fl.type) {
        const recv = M.fl.type === PASS && w.on[M.fl.to] ? M.fl.to : -1;
        M.chHT = 0; M.chAT = 0;
        M.chH = recv >= 0 && M.fl.side === 'home' ? recv : bestChaser(M, 'home');
        if (M.chH !== recv) M.chHT = M.chT;
        M.chA = recv >= 0 && M.fl.side === 'away' ? recv : bestChaser(M, 'away');
        if (M.chA !== recv) M.chAT = M.chT;
        // a pass going astray: a team-mate who gets to it CHASE_GAP s before the man it was for goes too
        M.chM = -1;
        // (once he has read it: CHASE_READ s after the kick; he runs from where he is then)
        if (recv >= 0 && M.n - M.kickN >= CHASE_READ_N) {
          // (only men who could beat that are timed: the bound prunes the rest)
          M.chM = bestChaser(M, M.fl.side, interceptPoint(w, recv, 0) - CHASE_GAP, recv);
        }
        M.chN = M.n; M.chType = M.fl.type;
      }
      chH = M.chH; chA = M.chA; chM = M.chM;
    }
    // (the man a pass in flight is for: World keeps team-mates only MATE_BALL_R off him, not MATE_R)
    w.recv = b.owner < 0 && !M.sh.on && M.fl.type === PASS && w.on[M.fl.to] ? M.fl.to : -1;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p] || p === b.owner) continue;
      if (p === chM) { interceptPoint(w, p, 0); steerTo(M, p, IP.x, IP.y, World.topSpeed(w, p)); continue; }
      if (p === chH || p === chA) {
        if (M.fl.type === PASS && p === M.fl.to) receiverTarget(M, p);
        else {
          // flat out if he can win it; a clear second to it only keeps after it
          const mine = p === chH ? M.chHT : M.chAT; const theirs = p === chH ? M.chAT : M.chHT;
          const second = mine > theirs + CHASE_LOSE;
          interceptPoint(w, p, 0); steerTo(M, p, IP.x, IP.y, World.topSpeed(w, p) * (second ? CHASE_SECOND : 1));
        }
        continue;
      }
      Brain.offBall(w, p);
    }
    if (M.sh.on && M.sh.gk >= 0 && (M.sh.save || M.sh.goal)) keeperToShot(M);
    if (M.sh.on && M.sh.deflected && w.on[M.sh.blockP] && Math.abs(b.vx) > 1) { // the man who blocks it throws himself in its way
      const q = M.sh.blockP; const t = (w.px[q] - b.x) / b.vx;
      if (t > 0) steerTo(M, q, w.px[q], b.y + b.vy * t, World.topSpeed(w, q));
    }
    if (b.owner >= 0) engage(M);
  }

  // ---------- the keeper with the ball in his hands ----------
  const OUT_SOON = 11; const OUT_MIN = 21; const OUT_LOOK = 3; const OUT_ALONE = 15; const OUT_SPARE = 0.8;
  const OUT_D = 11; const OUT_V = 2.6;
  const OUT_LANE = 2; const OUT_NEAR = 9; const OUT_FAR = 36; const OUT_ROLL = 22; const OUT_SPEED = 17; const OUT_HAND = 86;
  const OUT_WAIT = { possession: 50, balanced: 38, counter: 30, direct: 26 }; const OUT_PRESSED = 6; const OUT_MOST = 60;
  function handsTick(M, k) {
    const w = M.world; const b = w.ball; const side = sideOf(k); const dir = dirOf(side); const own = side === 'home' ? 0 : W;
    const depth = (b.x - own) * dir; const held = M.n - M.handsN;
    w.tx[k] = own + dir * Math.max(Math.min(OUT_D, depth + 4), Math.min(depth, OUT_D)); w.ty[k] = clamp(GOAL_Y + (w.py[k] - GOAL_Y) * 0.8, GOAL_Y - 12, GOAL_Y + 12); w.want[k] = held < OUT_SOON ? OUT_V * 0.3 : OUT_V; w.ease[k] = 0.4;
    if (held < OUT_SOON || held % OUT_LOOK) return;
    const n = loadOpp(w, side); const lo = firstOf(side);
    let best = -1; let bs = -Infinity; let bx = 0; let by = 0; let alone = false;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === k || w.entry[q].slot.role === 'GK') continue;
      const lead = hypot(w.px[q] - b.x, w.py[q] - b.y) / OUT_SPEED + 0.2;
      const x = clamp(w.px[q] + w.vx[q] * lead, 2, W - 2); const y = clamp(w.py[q] + w.vy[q] * lead, 2, H - 2); const len = hypot(x - b.x, y - b.y);
      if (len < OUT_NEAR || len > OUT_FAR || (x - b.x) * dir < 0.5) continue;
      const roll = len <= OUT_ROLL; const there = 0.25 + len / (roll ? groundSpeed(len) * 0.8 : OUT_SPEED);
      const ux = (x - b.x) / len; const uy = (y - b.y) / len; let room = 20; let ok = true;
      for (let i = 0; i < n && ok; i++) {
        const d = hypot(OX[i] - x, OY[i] - y); if (d < room) room = d;
        if (0.35 + Math.max(0, d - 1.2) / OS[i] < there + OUT_SPARE) ok = false;
        const a = (OX[i] - b.x) * ux + (OY[i] - b.y) * uy;
        if (a > 0 && a < (roll ? len : 6) && Math.abs((OX[i] - b.x) * uy - (OY[i] - b.y) * ux) < OUT_LANE) ok = false;
      }
      if (!ok) continue;
      const sc = Math.min(room, 14) * 0.5 + (x - b.x) * dir * 0.12;
      if (sc > bs) { bs = sc; best = q; bx = x; by = y; alone = room > OUT_ALONE; }
    }
    if (best >= 0 && (alone || held >= OUT_MIN)) {
      const len = hypot(bx - b.x, by - b.y); const roll = len <= OUT_ROLL;
      doPass(M, k, best, bx, by, roll ? groundSpeed(len) * 0.85 : OUT_SPEED, roll ? 0 : 0.2 + len / 90, null, Math.max(OUT_HAND, eff(w.entry[k], 'pas')));
      return;
    }
    const tac = w.tac[side] || {}; const otac = w.tac[other(side)] || {};
    if (held >= (OUT_WAIT[tac.style] || OUT_WAIT.balanced) - (otac.press === 'high' ? OUT_PRESSED : 0)) longKick(M, k, LONG_HAND, held < OUT_MOST);
  }

  // A long kick (goal kick, or a keeper with nothing on): lofted LONG_MIN..LONG_MAX m upfield to the
  // forward or wide man in the middle third who best wins it - strength in the air (phy) and room
  // around him - to be contested where it lands: second balls.
  const LONG_MIN = 50; const LONG_MAX = 60; const LONG_HAND = 38; const LONG_IN = 12;
  const LONG_LEAD = 1.5; const LONG_SHORT = 7; // s, m
  // choosy: false (and no kick) while nobody has got up there
  function longKick(M, p, least = LONG_MIN, choosy = false) {
    const w = M.world; const side = sideOf(p); const lo = firstOf(side); const olo = firstOf(other(side)); const dir = dirOf(side);
    const b = w.ball;
    let best = -1; let bs = -Infinity; let btx = 0; let bty = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === p) continue;
      const sl = w.entry[q].slot;
      if (sl.role !== 'FWD' && !(sl.role === 'MID' && Math.abs(sl.y - 50) >= 25)) continue;
      const up = (w.px[q] + w.vx[q] * LONG_LEAD - b.x) * dir; const beyond = Math.max(0, least - up);
      if (choosy && beyond > LONG_SHORT) continue;
      const tx = clamp(b.x + clamp(up, least, LONG_MAX) * dir, 2, W - 2); const ty = clamp(w.py[q] + w.vy[q] * LONG_LEAD, LONG_IN, H - LONG_IN);
      let nd = 12;
      for (let o = olo; o < olo + 11; o++) if (w.on[o]) nd = Math.min(nd, hypot(w.px[o] - tx, w.py[o] - ty));
      const sc = eff(w.entry[q], 'phy') / 10 + nd - Math.abs(ty - GOAL_Y) * 0.05 - beyond * 0.5;
      if (sc > bs) { bs = sc; best = q; btx = tx; bty = ty; }
    }
    if (best < 0) { if (choosy) return false; punt(M, p); return true; }
    doPass(M, p, best, btx, bty, 24, 1, null, null, true);
    return true;
  }

  function punt(M, p) {
    const w = M.world; const side = sideOf(p); const lo = firstOf(side); const dir = dirOf(side);
    let best = -1; let bx = -Infinity;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === p) continue;
      const x = w.px[q] * dir;
      if (x > bx) { bx = x; best = q; }
    }
    doPass(M, p, best, w.px[best], w.py[best], 20, 1, null, null, true);
  }

  // The intended receiver goes to a point on the ball's line he reaches MEET_MARGIN s before it,
  // and waits there; the point is kept while it is still on the line and ahead of the ball.
  function receiverTarget(M, p) {
    const w = M.world; const b = w.ball;
    let ok = M.rcvP === p;
    if (ok) {
      const sp = hypot(b.vx, b.vy);
      if (sp < 0.5) ok = false;
      else {
        const ux = b.vx / sp; const uy = b.vy / sp;
        const ax = M.rcvX - b.x; const ay = M.rcvY - b.y;
        const along = ax * ux + ay * uy;
        // still on its line, ahead of it, and he still gets there first
        ok = along > -0.3 && Math.abs(ax * uy - ay * ux) < RECV_TOL
          && (along < REACH || moveTime(w, p, M.rcvX, M.rcvY) <= along / sp)
          && (b.h > 0 || (sp * sp) / (2 * World.ROLL_DEC) > along - REACH); // it gets that far
      }
    }
    if (!ok) {
      // with time to spare if that is not much later than the soonest he can touch it
      const tSoon = interceptPoint(w, p, 0);
      const sx = IP.x; const sy = IP.y;
      const tMeet = interceptPoint(w, p, MEET_MARGIN);
      if (!IP.ok || tMeet > tSoon + MEET_LATE) { IP.x = sx; IP.y = sy; }
      M.rcvP = p; M.rcvX = IP.x; M.rcvY = IP.y;
    }
    steerTo(M, p, M.rcvX, M.rcvY, World.topSpeed(w, p));
  }

  function execute(M, o, out) {
    const w = M.world;
    switch (out.action) {
      case 'pass': doPass(M, o, out.to, out.tx, out.ty, out.speed, out.loft, null); break;
      case 'corner':
      case 'clear': kickLoose(M, o, out.tx, out.ty, out.speed, out.loft); break;
      case 'touch': kickLoose(M, o, out.tx, out.ty, out.speed, out.loft); break; // (into touch, on purpose)
      case 'shoot': doShot(M, o, out.ty, out.speed, out.placement, null, undefined, out.rush); break;
      case 'dribble':
        {
          // he runs on through the point he chose (he looks again before he gets there), not braking onto it
          const dx = out.tx - w.px[o]; const dy = out.ty - w.py[o]; const d = hypot(dx, dy);
          // (not a turn back towards his own goal: that stays the few metres he chose)
          const k = d > 0.5 && d < DRIB_RUN && dx * dirOf(sideOf(o)) >= 0 ? DRIB_RUN / d : 1;
          w.tx[o] = clamp(w.px[o] + dx * k, 1, W - 1); w.ty[o] = clamp(w.py[o] + dy * k, 1, H - 1);
        }
        w.want[o] = out.speed; w.ease[o] = 0;
        if (out.takeOn >= 0) { M.toAtt = o; M.toDef = out.takeOn; M.toN = M.n; }
        break;
      default: w.tx[o] = w.px[o]; w.ty[o] = w.py[o]; break;
    }
  }

  // Offside is judged whenever a player of the side plays the ball (pass, shot, clearance): every
  // team-mate in an offside position then is marked (M.OFF, where he stood in OFFX / OFFY). The flag
  // goes up when one of them is the next to get the ball (gain) — the intended receiver, anyone
  // else, or the man on a rebound off the keeper or the woodwork; anyone else getting to it first
  // ends it. Not from a throw-in, corner or goal kick (exempt).
  function markOffside(M, p, kind, exempt) {
    const w = M.world; const side = sideOf(p);
    if (M.offN) { M.OFF.fill(0); M.offN = 0; }
    if (exempt) return;
    const dir = dirOf(side); const lo = firstOf(side);
    const line = Rules.offsideLine(w, side);
    for (let q = lo; q < lo + 11; q++) {
      if (q === p || !w.on[q] || (w.px[q] - line) * dir <= Rules.OFFSIDE_TOL) continue;
      M.OFF[q] = 1; M.OFFX[q] = w.px[q]; M.OFFY[q] = w.py[q]; M.offN++;
    }
    M.offFrom = p; M.offKind = kind;
  }

  // A pass to `to` aimed at (tx, ty); the kick goes astray by the passer's skill and the length.
  // Offside is judged now, where everyone stands as the ball is played (markOffside).
  const isRestart = (kind) => kind === 'throw' || kind === 'corner' || kind === 'fkcross';

  function doPass(M, p, to, tx, ty, speed, loft, restart, skill, noOffside) {
    const w = M.world; const b = w.ball; const side = sideOf(p);
    KICK.x0 = b.x; KICK.y0 = b.y; KICK.tx = tx; KICK.ty = ty; KICK.loft = loft; KICK.restart = restart;
    const kind = Label.pass(w, p, to, KICK);
    markOffside(M, p, kind, noOffside || restart === 'throw' || restart === 'corner');
    const len = hypot(tx - b.x, ty - b.y);
    const sk = skill != null ? skill : eff(w.entry[p], 'pas');
    const dk = Math.max(0, 95 - sk);
    // closed down, he gets less on it (not at a restart)
    let near = 9;
    if (!restart) {
      const olo = firstOf(other(side));
      for (let q = olo; q < olo + 11; q++) {
        if (!w.on[q]) continue;
        const d = hypot(w.px[q] - w.px[p], w.py[q] - w.py[p]);
        if (d < near) near = d;
      }
    }
    // a cross into a man closing him down (CROSS_BLK_R m, in front of the ball): blocked, often
    // behind for a corner
    if (kind === 'cross' && !restart && near < CROSS_BLK_R) {
      // (the nearest man in front of the ball)
      const olo = firstOf(other(side));
      let q = -1; let bd = CROSS_BLK_R;
      for (let r = olo; r < olo + 11; r++) {
        if (!w.on[r] || w.entry[r].slot.role === 'GK') continue;
        const rx = w.px[r] - b.x; const ry = w.py[r] - b.y;
        const rd = hypot(rx, ry);
        if (rd < bd && (rx * (tx - b.x) + ry * (ty - b.y)) > 0) { bd = rd; q = r; }
      }
      if (q >= 0) {
        const qd = bd;
        if (w.rng() < CROSS_BLK * (1 - qd / CROSS_BLK_R)) {
          M.emit({ type: 'intercept', kind, side, from: idxOf(p), to: idxOf(to), by: idxOf(q), blocked: true });
          const dir = dirOf(side); const gx = side === 'home' ? W : 0;
          b.owner = -1; b.last = q;
          kickLoose(M, q, gx + dir * 3, clamp(b.y + (b.y < GOAL_Y ? -3 : 3) * w.rng(), 0.5, H - 0.5), BLK_V0 + w.rng() * BLK_V1, w.rng() < 0.5 ? 0.6 : 0);
          return;
        }
      }
    }
    const sig = (len * Math.pow(len / LEN_REF, LEN_POW) * (0.02 + dk * PASS_ERR + dk * dk * PASS_ERR2) + (loft > 0 ? 0.5 : 0.15)) * (1 + PRESS_ERR * clamp((PRESS_R - near) / PRESS_RAMP, 0, 1));
    const u = w.rng() || 1e-9; const v = w.rng();
    const r = Math.min(2.5, Math.sqrt(-2 * Math.log(u))) * sig;
    KOPT.speed = speed; KOPT.loft = loft;
    World.kick(w, p, tx + r * Math.cos(2 * Math.PI * v), ty + r * Math.sin(2 * Math.PI * v), KOPT);
    const fl = M.fl;
    fl.type = PASS; fl.from = p; fl.to = to; fl.side = side; fl.kind = kind; fl.fk = false;
    M.kickN = M.n; M.toAtt = -1; M.roll.fill(0); M.rcvP = -1; M.fumble = false;
    M.stats[side].passes++;
    M.passY = KICK.y0; M.passFrom = w.px[p]; M.swS = restart ? 0 : Label.crowd(w, side, KICK.y0);
    w.poss = side;
    w.brain.nextOff[p] = w.t; // the passer moves on
  }

  function kickLoose(M, p, tx, ty, speed, loft) {
    const w = M.world;
    KOPT.speed = speed; KOPT.loft = loft;
    World.kick(w, p, tx, ty, KOPT);
    M.fl.type = LOOSE; M.fl.side = sideOf(p); M.fl.from = p;
    M.kickN = M.n; M.toAtt = -1; M.roll.fill(0);
    markOffside(M, p, 'long', false);
    w.brain.nextOff[p] = w.t;
  }

  // Shot at goal: the outcome is drawn now (Rules.shotOutcome), the ball is then sent where that
  // outcome needs it (inside the posts, wide, over, at the woodwork) and the event comes when it
  // gets there. aimY: where the brain aims across the goal; kind: null = by distance, or 'header',
  // 'freekick', 'penalty'; skill: replaces his sho in the draw (set-piece takers mix in fk). tech: 'volley', 'scissors',
  // 'overhead', 'diving' (a header) or null.
  function doShot(M, p, aimY, speed, placement, kind, skill, rush, tech = null) {
    const w = M.world; const b = w.ball; const rng = w.rng;
    const side = sideOf(p); const dir = dirOf(side);
    const gx = side === 'home' ? W : 0;
    const opp = other(side);
    const gk = keeperOf(w, opp);
    const bx = b.x; const by = b.y;
    const olo = firstOf(opp);
    // the men in the way: each covers the share of the shooting cone his body (and a lunge, BLK_BODY
    // m) spans where he stands, and throws himself in front of it BLK_K of the time
    // (each is kept, in order along the shot, with the weight he gets if it is blocked: his chance of
    // getting to it, past the men before him, and how near the line of the shot he stands)
    let blockers = 0; let open = 1; let wsum = 0;
    const lx = gx - bx; const ly = aimY - by; const ll = hypot(lx, ly) || 1;
    for (let q = olo; q < olo + 11; q++) {
      if (!w.on[q] || w.entry[q].slot.role === 'GK' || !inShotCone(bx, by, gx, w.px[q], w.py[q])) continue;
      const u = (w.px[q] - bx) / (gx - bx);
      const cov = clamp(BLK_BODY / ((POST_HI - POST_LO + 1) * u + 1), 0, 1);
      BLK_Q[blockers] = q; BLK_U[blockers] = u; BLK_W[blockers] = BLK_K * cov;
      BLK_D[blockers] = ((w.px[q] - bx) * ly - (w.py[q] - by) * lx) / ll; // (signed: which side of the line)
      blockers++;
      open *= 1 - BLK_K * cov;
    }
    for (let i = 0; i < blockers; i++) {
      let before = 1;
      for (let j = 0; j < blockers; j++) if (BLK_U[j] < BLK_U[i]) before *= 1 - BLK_W[j];
      BLK_P[i] = BLK_W[i] * before / (1 + Math.abs(BLK_D[i]));
      wsum += BLK_P[i];
    }
    const xg = kind === 'penalty' ? PEN_XG : Rules.xg(bx, by, blockers, kind === 'header' || tech === 'overhead');
    SHOT.x = bx; SHOT.y = by; SHOT.speed = speed; SHOT.placement = placement; SHOT.rush = rush || 0;
    SHOT.skill = skill != null ? skill : null; SHOT.kind = kind || null; SHOT.hard = tech === 'overhead';
    SHOT.blockers = kind === 'penalty' ? 0 : blockers;
    SHOT.blockP = kind === 'penalty' || kind === 'freekick' ? null : 1 - open;
    const res = Rules.shotOutcome(w, p, gk, SHOT);
    const S = M.sh;
    const saved = res.save || res.caught; // (a catch is a save too)
    S.goal = res.goal || (saved && gk < 0); S.save = saved && gk >= 0; S.caught = res.caught;
    S.woodwork = res.woodwork; S.deflected = false; S.over = false; S.bar = false; S.back = false;
    let y = aimY;
    let defl = -1;
    if (S.goal || S.save) y = clamp(y, POST_LO + 0.45, POST_HI - 0.45);
    else if (S.woodwork) {
      S.bar = rng() < 0.35;
      y = S.bar ? clamp(y, POST_LO + 1, POST_HI - 1) : y < GOAL_Y ? POST_LO : POST_HI;
    } else {
      // blocked: by one of the men in the cone, drawn by his weight; off him, away from his side of the line
      let off = 0;
      if (res.deflected && wsum > 0) {
        let r = rng() * wsum;
        for (let i = 0; i < blockers && defl < 0; i++) {
          r -= BLK_P[i];
          if (r <= 0 || i === blockers - 1) { defl = BLK_Q[i]; off = BLK_D[i]; }
        }
      }
      if (defl >= 0) {
        S.deflected = true; S.blockBy = idxOf(defl);
        S.blockP = defl; S.back = rng() >= BLK_BEHIND; // (back: it comes back off him, shotTick)
        // (a man on the higher-y side of the line sends it to the lower post, and the other way round)
        const toLo = off === 0 ? rng() < 0.5 : (off > 0) !== (dir > 0);
        y = toLo ? POST_LO - 1 - rng() * 6 : POST_HI + 1 + rng() * 6;
        // (coming back off him: struck along the line through where he stands, so it is seen to hit him)
        if (S.back && (w.px[defl] - bx) * dir > 0.5) y = by + ((w.py[defl] - by) * (gx - bx)) / (w.px[defl] - bx);
      }
      else if (rng() < 0.35) { S.over = true; y = POST_LO + 1 + rng() * 5.3; }
      else { const off = MISS_MIN + Math.pow(rng(), MISS_POW) * MISS_SPAN; y = rng() < 0.5 ? POST_LO - off : POST_HI + off; } // (most misses are narrow)
    }
    // Can the keeper get across to it at all? The draw (Rules.shotOutcome) knows nothing of where
    // he stands, so the pitch has the last word. A save drawn for a shot aimed beyond his reach is
    // first aimed (inside the posts) where he can still get to it: as far from him as he reaches,
    // nearer him, or straight at him. If there is no such place (he is out of position), he is
    // beaten but it does not go in: off the post (40 %) or just wide of it. Goals scored so follow
    // the draw. (A goal the pitch does add — a save misjudged in flight, see shotTick — is owed
    // back: the next goal drawn against the same keeper that he can reach is saved instead.)
    // (y is where the shot crosses the goal line)
    S.reach = true; S.dive = false;
    if (gk >= 0 && (S.goal || S.save)) {
      S.reach = keeperReaches(w, gk, bx, by, gx, y, speed, gx, dir);
      for (let k = 0; k < 3 && S.save && !S.reach; k++) {
        const yc = RCH.yk + RCH.sgn * RCH.r * REAIM[k]; // where it should cross his line
        const ny = clamp(by + ((yc - by) * (gx - bx)) / (RCH.kx - bx), POST_LO + 0.45, POST_HI - 0.45);
        if (keeperReaches(w, gk, bx, by, gx, ny, speed, gx, dir)) { y = ny; S.reach = true; }
      }
      if (S.save && !S.reach) {
        S.save = false; S.caught = false; S.reach = true;
        const post = y < GOAL_Y ? POST_LO : POST_HI;
        if (rng() < 0.2) { S.woodwork = true; y = post; } else y = post + (y < GOAL_Y ? -1 : 1) * (0.3 + rng() * 0.6);
      }
      const oi = opp === 'home' ? 0 : 1;
      // (not from a penalty: the spot kick is its own draw, PEN_GOAL)
      if (S.goal && S.reach && kind !== 'penalty' && M.owed[oi] > 0) { S.goal = false; S.save = true; S.caught = rng() < 0.45; M.owed[oi]--; }
    }
    // struck at a point 1.5 m beyond the line on its way through (gx, y), so an angled shot crosses
    // the line where the outcome needs it; tl: time until it gets to the line
    const span = Math.abs(gx - bx) > 0.3 ? gx - bx : 0.3 * dir;
    KOPT.speed = speed; KOPT.loft = 0;
    World.kick(w, p, gx + dir * 1.5, by + ((y - by) * (span + dir * 1.5)) / span, KOPT);
    const tl = hypot(span, y - by) / speed;
    if (S.over || S.bar) {
      // rising so that it is over (or on) the bar when it reaches the line
      const hl = S.bar ? 2.35 : 2.9 + rng() * 1.5;
      b.h = 1e-6; b.vh = (hl + 0.5 * G * tl * tl) / Math.max(tl, 0.05);
    } else if (kind === 'freekick' && defl < 0) {
      // up over the wall and dipping under the bar (1.5..2.2 m at the line)
      const hl = 1.5 + rng() * 0.7;
      b.h = 1e-6; b.vh = (hl + 0.5 * G * tl * tl) / Math.max(tl, 0.05);
    }
    if (defl >= 0) b.last = defl; // off a defender: a corner if it goes out
    const dist = hypot(gx - bx, GOAL_Y - by);
    S.on = true; S.shooter = p; S.side = side; S.kind = kind || (dist > 20 ? 'long' : 'shot'); S.tech = tech;
    S.x = Math.round(World.frameD(side, bx));
    const yt = side === 'home' ? y : H - y;
    S.aimY = round1(50 + ((yt - GOAL_Y) * 12) / 3.66);
    S.xg = round2(clamp(xg, 0.01, 0.95));
    const lp = M.lp;
    S.assist = lp.to === p && lp.side === side && M.n - lp.n <= ASSIST_T ? idxOf(lp.from) : null;
    S.gk = gk; S.n0 = M.n;
    S.rebound = Label.rebound(M.n, M.rbN, M.rbSide, side);
    M.fl.type = NONE; M.kickN = M.n; M.toAtt = -1; M.roll.fill(0);
    markOffside(M, p, S.kind, false); // (a rebound to a man offside when it was struck is offside)
    w.poss = side;
  }

  // Whether keeper k gets a hand to a shot from (bx, by) towards (tx, ty) at `speed`: across his
  // line he moves on at his current speed for the reaction, then speeds up (or turns round) at
  // World's acceleration towards where it crosses, and dives the last DIVE_T s (DIVE_RANGE at most).
  // RCH keeps the workings: his x and y, where it crosses, which way and how far he gets.
  function keeperReaches(w, k, bx, by, tx, ty, speed, gx, dir) {
    let kx = w.px[k];
    if ((kx - bx) * dir < 0.5) kx = gx - dir * 0.5;
    const ycross = by + ((ty - by) * (kx - bx)) / (tx - bx);
    // where the shot passes nearest him (from a narrow angle that is not where it crosses his x: the
    // ball comes across him), and when: the same geometry shotTick and keeperToShot use
    const vx = tx - bx; const vy = ty - by;
    const l2 = vx * vx + vy * vy || 1e-9;
    const u = clamp(((w.px[k] - bx) * vx + (w.py[k] - by) * vy) / l2, 0, 1);
    const cx = bx + vx * u; const cy = by + vy * u;
    const dx = cx - w.px[k]; const dy = cy - w.py[k];
    const dk = hypot(dx, dy);
    // (he moves from the tick after the strike, in whole ticks: KEEP_LAG s of it is lost)
    const tb = Math.max(0, (Math.sqrt(l2) * u) / speed - KEEP_LAG);
    const v0 = dk > 1e-6 ? (w.vx[k] * dx + w.vy[k] * dy) / dk : 0; // his speed towards it (negative: going the wrong way)
    const run = Math.max(0, tb - DIVE_T);
    const dive = Math.min(DIVE_RANGE, (DIVE_STEP / 0.1) * Math.min(tb, DIVE_T));
    const r = HANDS + dive + runDist(World.topSpeed(w, k), v0, run, World.ACC * w.accK[k]); // (accK: set by topSpeed)
    // (for re-aiming a save: along his line, as far as he reaches)
    RCH.kx = kx; RCH.yk = w.py[k]; RCH.yc = ycross; RCH.sgn = ycross >= w.py[k] ? 1 : -1; RCH.r = r;
    return dk <= r;
  }

  // m covered in t s starting at v0 (towards the point; negative = away): v0 through the reaction,
  // then accelerating at his own ACC (World.ACC x accK) up to top
  function runDist(top, v0, t, ACC) {
    const tr = Math.min(t, REACT);
    let d = v0 * tr;
    let rest = t - tr;
    let v = v0;
    if (v < 0) { // stop first
      const ts = Math.min(rest, -v / ACC);
      d += v * ts + 0.5 * ACC * ts * ts;
      rest -= ts; v += ACC * ts;
    }
    if (rest <= 0) return d;
    const ta = Math.max(0, Math.min(rest, (top - v) / ACC));
    d += v * ta + 0.5 * ACC * ta * ta;
    return d + top * (rest - ta);
  }

  function inShotCone(bx, by, gx, ox, oy) {
    const span = gx - bx;
    if (span === 0) return false;
    const u = (ox - bx) / span;
    if (u <= 0 || u >= 1) return false;
    const lo = by + (POST_LO - 0.5 - by) * u;
    const hi = by + (POST_HI + 0.5 - by) * u;
    return oy >= lo - 0.5 && oy <= hi + 0.5;
  }

  function shotEvent(M, type) {
    const S = M.sh;
    const ev = { type, side: S.side, from: idxOf(S.shooter), kind: S.kind, x: S.x, aimY: S.aimY, xg: S.xg, assist: S.assist };
    if (S.rebound) ev.rebound = true;
    if (S.tech) ev.tech = S.tech;
    // z: how high the ball was there (only drawn, Rules.shotHeight). A direct free kick has a flight of its own.
    const n = M.shotN++;
    const flown = S.kind === 'freekick' ? Math.max(M.world.ball.h, M.pbh) : 0;
    if (type !== 'miss' && flown > 0) ev.z = round2(clamp(flown, 0.3, 2.3));
    else ev.z = Rules.shotHeight(M.seed, n, type !== 'miss' ? type : S.woodwork ? (S.bar ? 'bar' : 'post') : S.deflected ? 'block' : 'wide');
    return ev;
  }

  // The keeper goes across to where the shot will pass him, and dives for it in the last DIVE_T s
  // (a shot that beats him: he dives and comes up short). The dive itself is moved in diveStep.
  function keeperToShot(M) {
    const w = M.world; const b = w.ball; const S = M.sh; const k = S.gk;
    // where the ball passes nearest him on its way, and when (from a narrow angle it comes across
    // him rather than through his x)
    let x = w.px[k]; let y = w.py[k];
    let tt = Infinity;
    const v2 = b.vx * b.vx + b.vy * b.vy;
    if (v2 > 0.01) {
      tt = ((w.px[k] - b.x) * b.vx + (w.py[k] - b.y) * b.vy) / v2;
      if (tt > 0) { x = b.x + b.vx * tt; y = b.y + b.vy * tt; }
    }
    const gx = S.side === 'home' ? W : 0; const dir = dirOf(S.side);
    if ((gx - x) * dir < 0.3) x = gx - dir * 0.3; // (not behind his line)
    if (!(tt > 0)) y = clamp(y, POST_LO - 1, POST_HI + 1); // (not a man come for it: he goes where it passes)
    if (!S.dive && tt > 0 && tt <= DIVE_T) {
      S.dive = true;
      let dx = x - w.px[k]; let dy = y - w.py[k];
      let l = hypot(dx, dy);
      if (l < 1e-6) { dx = 0; dy = 1; l = 1; }
      let reach = l;
      if (S.goal && l < HANDS + 0.6) { reach = 0.6; dx = -dx; dy = -dy; } // wrong way: beaten
      else if (S.goal) reach = l - (HANDS + 0.4); // short of it
      reach = clamp(reach, 0, DIVE_RANGE);
      M.dtx = clamp(w.px[k] + (dx / l) * reach, 0.3, W - 0.3); M.dty = clamp(w.py[k] + (dy / l) * reach, 0.5, H - 0.5);
      M.diveL[k] = dy < 0 ? 1 : 0;
    }
    if (S.dive) {
      M.diveN[k] = 8;
      M.dkx = w.px[k]; M.dky = w.py[k];
      steerTo(M, k, M.dtx, M.dty, World.topSpeed(w, k));
    } else steerTo(M, k, x, y, World.topSpeed(w, k));
  }

  // After the step: a diving keeper travels DIVE_STEP a tick from where he took off this tick.
  function diveStep(M) {
    const w = M.world; const k = M.sh.gk;
    const dx = M.dtx - M.dkx; const dy = M.dty - M.dky;
    const d = hypot(dx, dy);
    const s = d > DIVE_STEP ? DIVE_STEP / d : 1;
    w.px[k] = M.dkx + dx * s; w.py[k] = M.dky + dy * s;
    w.vx[k] = 0; w.vy[k] = 0;
  }

  // While a shot is on its way: the keeper's save, the woodwork, or (out of play) goal / miss.
  function shotTick(M) {
    const w = M.world; const b = w.ball; const S = M.sh; const rng = w.rng;
    const dir = dirOf(S.side);
    const gx = S.side === 'home' ? W : 0;
    const toLine = (gx - b.x) * dir;
    if (S.gk >= 0 && S.dive && w.on[S.gk]) diveStep(M);
    if (S.save) {
      const k = S.gk;
      // closest the ball came to him on this step (it moves up to 3 m a tick)
      const dk = segDist(M.pbx, M.pby, b.x, b.y, w.px[k], w.py[k]);
      // (decided once the ball is past him along its flight, not when it reaches his depth: from an
      // angle it reaches his depth before it passes nearest him)
      const past = (w.px[k] - b.x) * b.vx + (w.py[k] - b.y) * b.vy <= 0;
      if (dk <= HANDS || past || toLine <= 0.3) {
        if (dk > HANDS + 0.3) { // he misjudged it: in it goes (and is owed back, as above)
          S.save = false; S.goal = true; M.owed[sideOf(k) === 'home' ? 0 : 1]++;
          return;
        }
        // the ball stops where he got his hands to it (on his side of the line)
        b.x = SEG.x; b.y = SEG.y;
        if ((gx - b.x) * dir < 0.3) b.x = gx - dir * 0.3;
        S.on = false;
        const ev = shotEvent(M, 'save');
        ev.keeper = idxOf(k); ev.caught = S.caught;
        M.emit(ev);
        if (S.caught) {
          gain(M, k, false);
          w.fx[k] = -dir; w.fy[k] = 0;
          M.emit({ type: 'gkball', side: sideOf(k), holder: idxOf(k) });
        } else {
          // parried: back out, or round the post for a corner
          const out = Math.abs(b.y - GOAL_Y) > 1.1 && rng() < PARRY_OUT;
          const sy = b.y < GOAL_Y ? -1 : 1;
          // (it drops off his hands: back into the six-yard area or the edge of the box, not far beyond)
          if (out) { b.vx = dir * (PARRY_V0 + rng() * PARRY_V1); b.vy = sy * (5 + rng() * 4); }
          else { b.vx = -dir * (3 + rng() * 3); b.vy = sy * (2 + rng() * 4); }
          b.h = Math.max(b.h, 0.3); b.vh = 2 + rng() * 2;
          b.last = k; b.owner = -1;
          M.fl.type = LOOSE; M.fl.side = sideOf(k); M.fl.from = k; M.kickN = M.n; M.roll.fill(0);
          M.rbN = M.n; M.rbSide = S.side;
        }
        return;
      }
    } else if (S.deflected && S.back && (!w.on[S.blockP] || (b.x - w.px[S.blockP]) * dir >= 0)) {
      // blocked: it has reached the man who threw himself in front of it and comes back off him,
      // a loose ball in the box (some of its pace kept)
      S.on = false;
      const ev = shotEvent(M, 'miss');
      ev.deflected = true; ev.by = S.blockBy;
      M.emit(ev);
      const q = S.blockP;
      const sp = hypot(b.vx, b.vy);
      // (it moves up to 3 m a tick and he has moved since it was struck: the bounce is put at his feet)
      // back along its line to his depth, then no more than BACK_SNAP m across to him: the ball is
      // never moved further than it travels in a tick
      if (w.on[q] && Math.abs(b.vx) > 1e-6) {
        const tb = (b.x - (w.px[q] - dir * 0.3)) / b.vx; // (s since it passed that depth)
        if (tb > 0 && tb < 0.2) { b.x -= b.vx * tb; b.y -= b.vy * tb; }
        b.y += clamp(w.py[q] - b.y, -BACK_SNAP, BACK_SNAP);
      }
      // (off his shins to one side or the other, BACK_A0..BACK_A0 + BACK_A1 rad off straight back:
      // straight back it was at the shooter's feet again, three shots in two seconds)
      const a = Math.atan2(-b.vy, -b.vx) + (rng() < 0.5 ? -1 : 1) * (BACK_A0 + rng() * BACK_A1);
      const v = DEFL_V + sp * (DEFL_K0 + DEFL_K1 * rng()) * 0.5;
      b.vx = Math.cos(a) * v; b.vy = Math.sin(a) * v;
      b.h = Math.max(b.h, 0.3); b.vh = 1 + rng() * 3;
      b.last = q; b.owner = -1;
      M.fl.type = LOOSE; M.fl.side = sideOf(q); M.fl.from = q; M.kickN = M.n; M.roll.fill(0);
      M.rbN = M.n; M.rbSide = S.side;
      return;
    } else if (S.woodwork && toLine <= 0.15) {
      S.on = false;
      const ev = shotEvent(M, 'miss');
      ev.woodwork = S.bar ? 'bar' : 'post';
      M.emit(ev);
      b.vx = -b.vx * 0.5; b.vy = b.vy * 0.5 + (rng() - 0.5) * 6;
      if (S.bar) b.vh = -Math.abs(b.vh) * 0.3;
      b.x = gx - dir * 0.2;
      M.fl.type = LOOSE; M.fl.side = S.side; M.fl.from = S.shooter; M.kickN = M.n - KICKER_OFF; M.roll.fill(0);
      M.rbN = M.n; M.rbSide = S.side;
      return;
    }
    if (M.n - S.n0 > 40) { // never got there (should not happen): it's a miss, ball loose
      S.on = false;
      M.emit(shotEvent(M, 'miss'));
      M.fl.type = LOOSE;
    }
  }

  // ---------- after the ball moved ----------
  // After the ball moved: shot, pick-up or tackle. Returns Rules.outOfPlay's result when the ball
  // went out (the engine handles the restart), else null.
  function resolve(M) {
    const w = M.world; const b = w.ball;
    if (M.sh.on) shotTick(M);
    if (M.fl.type === PASS && (M.n - M.kickN > PASS_LIFE || (M.n - M.kickN > 25 && hypot(b.vx, b.vy) < 0.2))) {
      M.fl.type = LOOSE; M.roll.fill(0); // nobody got to it: a loose ball, not a pass any more
    }
    if (b.owner < 0) {
      const r = Rules.outOfPlay(w);
      if (r) return r;
      if (!M.sh.on) pickup(M);
    } else tackleTick(M);
    return null;
  }

  // Players within reach of a loose ball try to take it; several at once contest it.
  function pickup(M) {
    const w = M.world; const b = w.ball; const fl = M.fl; const rng = w.rng;
    const speed = hypot(b.vx, b.vy);
    let air = true; // won in the air: everyone who gets to it touches it above AIR_TOUCH
    CAND.length = 0;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      if (p === b.last && M.n - M.kickN < KICKER_OFF) continue;
      const gkBox = w.entry[p].slot.role === 'GK' && inOwnBox(w, p);
      // swept: the closest the ball came to him on its way this tick, and how high it was there
      if (segDist(M.pbx, M.pby, b.x, b.y, w.px[p], w.py[p]) > (gkBox ? GK_REACH : REACH)) continue;
      const hc = M.pbh + (b.h - M.pbh) * SEG.t;
      if (hc > (gkBox ? gkReachH(w, p) : REACH_H)) continue;
      const pAir = hc > AIR_TOUCH;
      if (M.roll[p] === 2 && speed > 3) continue; // already missed this ball (a ball dying at his feet he tries again)
      if (M.roll[p] === 1) { if (!pAir) air = false; CAND.push(p); continue; }
      let pr = 1;
      // a keeper coming for a high ball: a commanding one holds it, a poor one flaps at it
      if (pAir && gkBox) pr = clamp(GK_AIR + (eff(w.entry[p], 'phy') - 75) * GKA_K, 0.2, 1);
      // a ball over the top: a defender racing the man it was meant for gets to it by pace
      else if (pAir && fl.type === PASS && sideOf(p) !== fl.side && w.on[fl.to]) pr = clamp(AIR_CUT + (eff(w.entry[p], 'pac') - eff(w.entry[fl.to], 'pac')) * PACE_K, 0.1, 1);
      if (!pAir) {
        if (fl.type === PASS && p !== fl.to) {
          if (sideOf(p) !== fl.side) {
            // (a pressing side jumps on passes, a deep one waits: PRESS_PICK)
            pr = gkBox ? 1 : clamp(0.55 + (eff(w.entry[p], 'def') - 70) / 100 - Math.max(0, speed - 8) * 0.04 + (PRESS_PICK[w.tac[sideOf(p)].press] || 0), 0.15, 0.95);
            // (a keeper gathers a ball along the ground in his box: one he lets through rolls into his net)
            // the man it was meant for is coming for it too: a quicker defender gets there first
            if (!gkBox && w.on[fl.to]) pr = clamp(pr + (eff(w.entry[p], 'pac') - eff(w.entry[fl.to], 'pac')) * PACE_K, 0.05, 0.95);
            // a ball played past him from close by: no time to react, only a lucky block
            if (!gkBox && M.n - M.kickN <= BLOCK_T) pr *= BLOCK_K;
          } else pr = 0.8;
        } else if (fl.type === PASS && p === fl.to && sideOf(p) === fl.side) {
          // the man it was meant for: a poor first touch lets a quick ball run under his foot
          pr = clamp(1 - Math.max(0, CTRL_P - eff(w.entry[p], 'pas')) * CTRL_K * (speed / 10), CTRL_MIN, 1);
        } else if (fl.type !== PASS && speed > 12) pr = 0.7;
      }
      // one try per ball and player: a man who missed it does not get another go next tick
      if (pr < 1 && rng() >= pr) { M.roll[p] = 2; if (fl.type === PASS && p === fl.to) M.fumble = true; continue; }
      M.roll[p] = 1;
      if (!pAir) air = false;
      CAND.push(p);
    }
    if (!CAND.length) return;
    const win = CAND.length === 1 ? CAND[0] : Rules.contest(w, CAND, air ? 'air' : 'ground');
    if (air) for (let i = 0; i < CAND.length; i++) M.jumpN[CAND[i]] = 6;
    // struck into a man right in front: off him, loose (a pass counts as intercepted only if his side then gets it: M.df*)
    if (!air && sideOf(win) !== fl.side && M.n - M.kickN <= BLOCK_T && speed > (fl.type === PASS ? DEFL_V : BLAST_V) && w.entry[win].slot.role !== 'GK') {
      segDist(M.pbx, M.pby, b.x, b.y, w.px[win], w.py[win]);
      let a = Math.atan2(b.vy, b.vx) + (rng() - 0.5) * 2 * DEFL_ANG; let sp = speed * (DEFL_K0 + DEFL_K1 * rng());
      if (fl.type === PASS) {
        M.emit({ type: 'deflect', kind: fl.kind, side: fl.side, from: idxOf(fl.from), to: idxOf(fl.to), by: idxOf(win) });
        M.dfSide = fl.side; M.dfFrom = fl.from; M.dfTo = fl.to; M.dfKind = fl.kind; M.dfMis = M.fumble;
        M.dfOt = !isRestart(fl.kind) && Label.oneTwo(w, M.lp, fl.from, fl.to, M.n);
      } else {
        a = Math.atan2(b.vy, b.vx) + (rng() < 0.5 ? -1 : 1) * (BLAST_A0 + rng() * BLAST_A1); sp = 5 + rng() * 5;
      }
      const pass = fl.type === PASS;
      b.x = SEG.x; b.y = SEG.y; b.owner = -1; b.last = win;
      kickLoose(M, win, b.x + Math.cos(a) * sp, b.y + Math.sin(a) * sp, sp, 0);
      if (pass) M.dfN = M.kickN;
      return;
    }
    // he takes it where it reached him on its way
    segDist(M.pbx, M.pby, b.x, b.y, w.px[win], w.py[win]);
    M.metH = M.pbh + (b.h - M.pbh) * SEG.t;
    b.x = SEG.x; b.y = SEG.y;
    gain(M, win, air);
  }

  // p has the ball: the pass / interception event, then a header at goal or clear if it came in the air.
  function gain(M, p, air) {
    const w = M.world; const b = w.ball; const fl = M.fl;
    const side = sideOf(p);
    if (M.offN) {
      if (M.OFF[p]) { M.onOffside(p); return; } // he was offside when it was played: flag up
      M.OFF.fill(0); M.offN = 0;
    }
    const ot = M.oneTime; // a worked free kick: struck first time by the man it was laid off to
    M.oneTime = -1;
    const crossIn = fl.type === PASS && side !== fl.side && CROSSES.has(fl.kind); // a ball into the box cut out
    const setIn = crossIn && SET_BALLS.has(fl.kind); // (from a corner or a free kick)
    const friendly = fl.type === PASS && side === fl.side;
    const inV = hypot(b.vx, b.vy); const inX = inV > 0.1 ? (b.vx * dirOf(side)) / inV : 0; // + : towards the goal he attacks
    // (for a first-time strike from the edge: a lay-off - a short ball back to him from a team-mate
    // nearer goal - or a second ball - one the other side cleared, won by him)
    const dirA = dirOf(side);
    const layOff = fl.type === PASS && side === fl.side && fl.kind === 'short' && fl.from !== p && (w.px[fl.from] - b.x) * dirA > LAY_BACK;
    const second = fl.type === LOOSE && fl.side !== side;
    if (fl.type === LOOSE && M.dfN === M.kickN) {
      // the loose ball off a deflected pass (pickup): won by the other side, the pass was intercepted
      M.dfN = -1;
      if (side !== M.dfSide) {
        const ev = { type: 'intercept', kind: M.dfKind, side: M.dfSide, from: idxOf(M.dfFrom), to: idxOf(M.dfTo), by: idxOf(p), deflected: true };
        if (M.dfOt) ev.onetwo = true;
        if (M.dfMis) ev.miscontrol = true;
        M.emit(ev);
      }
    }
    if (fl.type === PASS) {
      if (side === fl.side) {
        // `to` is the player who actually took it (nearly always the intended one): the ratings' key
        // pass and assist follow the real receiver. An interception names the intended one in `to`.
        const ev = { type: 'pass', kind: fl.kind, side, from: idxOf(fl.from), to: idxOf(p) };
        if (fl.fk) ev.fk = true;
        const lp = M.lp;
        if (!isRestart(fl.kind)) {
          if (M.swS !== 0 && p === fl.to && Label.switchPlay(M.swS, M.passY, w.py[p])) ev.switchPlay = true;
          if (Label.oneTwo(w, lp, fl.from, p, M.n)) ev.onetwo = true;
        }
        M.emit(ev);
        lp.side = side; lp.from = fl.from; lp.to = p; lp.n = M.n; lp.ax = M.passFrom; lp.ot = ev.onetwo === true;
      } else {
        const ev = { type: 'intercept', kind: fl.kind, side: fl.side, from: idxOf(fl.from), to: idxOf(fl.to), by: idxOf(p) };
        if (!isRestart(fl.kind) && Label.oneTwo(w, M.lp, fl.from, fl.to, M.n)) ev.onetwo = true; // the return was cut out
        if (M.fumble) ev.miscontrol = true; // (it ran under the foot of the man it was for)
        M.emit(ev);
      }
    }
    w.hands = w.entry[p].slot.role === 'GK' && inOwnBox(w, p) && !(fl.type === PASS && side === fl.side) ? p : -1; M.handsN = M.n;
    fl.type = NONE; M.rcvP = -1;
    b.owner = p; b.last = p; b.h = 0; b.vh = 0;
    const dx = b.x - w.px[p]; const dy = b.y - w.py[p];
    const d = hypot(dx, dy);
    if (d > 0.05) { w.fx[p] = dx / d; w.fy[p] = dy / d; }
    // it stays where he touched it (no more than 1.3 m off him: the track's 0.1 m rounding stays
    // inside 1.5); the next step brings it to his feet
    const k = d > 1.3 ? 1.3 : d;
    b.x = w.px[p] + w.fx[p] * k; b.y = w.py[p] + w.fy[p] * k;
    b.vx = w.vx[p]; b.vy = w.vy[p];
    w.tx[p] = w.px[p]; w.ty[p] = w.py[p];
    w.poss = side;
    M.toAtt = -1;
    // (only from where a shot is on: a free kick laid back out of range he just plays on)
    if (ot === p && !air && hypot((side === 'home' ? W : 0) - b.x, GOAL_Y - b.y) <= SHOOT_MAX - 1) { firstTime(M, p); return; }
    if ((layOff || second) && w.entry[p].slot.role !== 'GK' && edgeStrike(M, p, layOff ? LAY_P : VOLLEY_P)) { firstTime(M, p); return; }
    if (crossIn && w.entry[p].slot.role !== 'GK' && inOwnBox(w, p) && w.rng() < (setIn ? SET_OUT : CROSS_OUT) * byLine(w, p)) {
      // stretching to cut out a ball across his box, by his own line: he turns it behind
      behind(M, p, 13);
      return;
    }
    if (!air || w.entry[p].slot.role === 'GK') return;
    const dir = dirOf(side);
    const depth = side === 'home' ? b.x : W - b.x;
    if (friendly && depth < W / 2 && nearestTo(w, other(side), b.x, b.y) > HEAD_ROOM) return;
    const inBox = depth > W - 16.5 && b.y > 13.84 && b.y < 54.16;
    const trick = depth > W - ACRO_D && airborne(M, p, inX);
    if (trick) {
      const e = w.entry[p]; const skill = eff(e, 'sho') * 0.6 + eff(e, 'dri') * 0.4 - (trick === 'overhead' ? 8 : 4);
      const placement = clamp(0.35 + (skill - 70) / 110 + w.rng() * 0.35, 0, 1);
      doShot(M, p, GOAL_Y + (w.rng() < 0.5 ? -1 : 1) * 3.2 * placement, 21 + w.rng() * 5, placement, null, skill, 0, trick);
    } else if (inBox && Rules.xg(b.x, b.y, 0) >= HEAD_MIN) {
      // met first time: a header at goal (from a poor angle or far out he brings it down instead)
      // (heading is mostly strength in the air: a centre-back who cannot finish with his feet can
      // still head one in)
      const e = w.entry[p];
      const head = headSkill(e);
      const placement = clamp(0.3 + (head - 70) / 120 + w.rng() * 0.4, 0, 1);
      const aim = GOAL_Y + (w.rng() < 0.5 ? -1 : 1) * 3.2 * placement;
      const dives = M.metH < DIVING_H && w.vx[p] * dir > DIVING_V && w.rng() < DIVING_P;
      doShot(M, p, aim, 13 + eff(e, 'phy') / 12, placement, 'header', head, 0, dives ? 'diving' : null);
    } else if (depth < 35) {
      // a defender heads it away; close to his own line it may go behind
      const gx = side === 'home' ? 0 : W;
      if (w.rng() < (setIn ? SET_HEAD_OUT : HEAD_OUT) * byLine(w, p, 3) && nearestTo(w, other(side), b.x, b.y) < 4.5) behind(M, p, 9);
      else if (crossIn) {
        // a cross headed out under pressure: a second ball, 10-20 m out, around the edge of the box
        kickLoose(M, p, b.x + dir * (10 + w.rng() * 10), clamp(b.y + (w.rng() - 0.5) * 24, 6, 62), 13, 0.9);
      } else {
        // headed away towards a team-mate's area (a second ball to fight for, not into empty grass)
        Brain.clearTo(w, side, b.x + dir * 22, b.y + (w.rng() - 0.5) * 20, XY2);
        kickLoose(M, p, XY2.x, XY2.y, 16, 0.9);
      }
    }
  }

  const LINE_D0 = 5; const LINE_D1 = 10;
  const byLine = (w, p, more = 0) => clamp((LINE_D1 + more - (p < 11 ? w.ball.x : W - w.ball.x)) / (LINE_D1 - LINE_D0), 0, 1);
  function behind(M, p, speed) {
    const b = M.world.ball; const gx = p < 11 ? 0 : W; const wide = b.y < GOAL_Y ? Math.min(b.y - 4, POST_LO - 3) : Math.max(b.y + 4, POST_HI + 3);
    kickLoose(M, p, gx - dirOf(sideOf(p)) * 3, wide, speed, 0);
  }

  const HEAD_ROOM = 3;
  // How he strikes a ball that is still in the air: 'overhead', 'scissors', 'volley', or null (heads it, or brings it down).
  const ACRO_D = 18.5; const ACRO_ANG = 1.25; const VOLLEY_H = 1.75; const VOLLEY_D0 = 9.5; const VOLLEY_HIT = { FWD: 0.45, MID: 0.9, DEF: 0.45 }; const SCISSORS = 0.8;
  const OVER_H0 = 1; const OVER_D = 14.5; const OVER_P = 0.32; const OVER_IN = -0.15; const OVER_ROOM = 0.8;
  function airborne(M, p, inX) {
    const w = M.world; const b = w.ball; const e = w.entry[p]; const side = sideOf(p); const gx = side === 'home' ? W : 0;
    const dx = Math.abs(gx - b.x); const off = Math.abs(b.y - GOAL_Y); if (e.slot.role === 'GK' || off > ACRO_ANG * dx) return null;
    const gd = hypot(dx, off); const touch = (eff(e, 'sho') + eff(e, 'dri')) / 2; const r = w.rng(); const h = M.metH; const room = nearestTo(w, other(side), b.x, b.y);
    if (h >= OVER_H0 && gd <= OVER_D && gd > 4 && inX > OVER_IN && room > OVER_ROOM && r < OVER_P * clamp((touch - 62) / 22, 0, 1.4)) return 'overhead';
    if (h > VOLLEY_H || gd < VOLLEY_D0 || r > (VOLLEY_HIT[e.slot.role] || 0.45) * clamp((eff(e, 'sho') - 45) / 35, 0.15, 1.2)) return null;
    return Math.abs(inX) < 0.75 && room > OVER_ROOM && w.rng() < SCISSORS * clamp((touch - 55) / 25, 0, 1.3) ? 'scissors' : 'volley';
  }
  const DIVING_H = 1.5; const DIVING_V = 1.6; const DIVING_P = 0.7;

  const HEAD_PHY = 0.7; const HEAD_BASE = 17; // heading: HEAD_PHY of physique, the rest finishing, + HEAD_BASE
  const headSkill = (e) => HEAD_PHY * eff(e, 'phy') + (1 - HEAD_PHY) * eff(e, 'sho') + HEAD_BASE;

  // At the edge of the box (EDGE_MIN..EDGE_MAX m from goal, no wider than EDGE_ANG), with nobody on
  // him (EDGE_PRESS m) and at most one man in the way: he hits it first time, in pk of such balls
  // scaled by his shooting (EDGE_SHO0 none .. +EDGE_SHO_W full).
  const EDGE_MIN = 17; const EDGE_MAX = 27; const EDGE_ANG = 1.2; const EDGE_PRESS = 2;
  const EDGE_SHO0 = 60; const EDGE_SHO_W = 25;
  const LAY_BACK = 1; const LAY_P = 0.3; const VOLLEY_P = 0.25; // m the lay-off comes back; chances
  function edgeStrike(M, p, pk) {
    const w = M.world; const b = w.ball; const side = sideOf(p);
    const gx = side === 'home' ? W : 0;
    const gd = hypot(gx - b.x, GOAL_Y - b.y);
    if (gd < EDGE_MIN || gd > EDGE_MAX || Math.abs(b.y - GOAL_Y) > EDGE_ANG * Math.abs(gx - b.x)) return false;
    const olo = firstOf(other(side)); let inWay = 0;
    for (let q = olo; q < olo + 11; q++) {
      if (!w.on[q]) continue;
      if (hypot(w.px[q] - w.px[p], w.py[q] - w.py[p]) < EDGE_PRESS) return false;
      if (w.entry[q].slot.role !== 'GK' && inShotCone(b.x, b.y, gx, w.px[q], w.py[q])) inWay++;
    }
    if (inWay > 1) return false;
    return w.rng() < pk * clamp((eff(w.entry[p], 'sho') - EDGE_SHO0) / EDGE_SHO_W, 0, 1.4);
  }

  // Struck first time, away from the keeper (a free kick laid off to him).
  function firstTime(M, p) {
    const w = M.world; const rng = w.rng;
    const gk = keeperOf(w, other(sideOf(p)));
    const placement = clamp(0.35 + (eff(w.entry[p], 'sho') - 70) / 120 + rng() * 0.35, 0, 1);
    const sgn = gk >= 0 ? (w.py[gk] < GOAL_Y ? 1 : -1) : rng() < 0.5 ? -1 : 1;
    doShot(M, p, GOAL_Y + sgn * 3.2 * placement, 24 + rng() * 4, placement, null);
  }

  // The man on the ball against a defender who gets to it.
  function tackleTick(M) {
    const w = M.world; const b = w.ball; const o = b.owner;
    const side = sideOf(o); const dir = dirOf(side);
    if (w.entry[o].slot.role === 'GK' && inOwnBox(w, o)) return; // in his hands
    // A take-on: one duel with the man he runs at, once he is close enough to go for it (none if he
    // never gets there). Each defender is beaten at most once a carry (w.brain.beat).
    if (M.toAtt === o) {
      const d = M.toDef;
      if (!w.on[d] || M.n - M.toN > 30 || w.brain.beat[d]) M.toAtt = -1;
      else if (hypot(w.px[d] - b.x, w.py[d] - b.y) < DUEL_R) {
        M.toAtt = -1;
        M.nextTk[d] = M.n + TACKLE_GAP;
        const r = Rules.duel(w, d, o);
        if (r.foul && M.onFoul(d, o)) return;
        if (r.won) {
          M.emit({ type: 'dribble', side, from: idxOf(o), by: idxOf(d), ok: false, takeOn: true });
          M.nextTk[o] = M.n + 8;
          gain(M, d, false);
          return;
        }
        beaten(M, o, d, side);
      } else if ((w.px[d] - w.px[o]) * dir < -0.5) M.toAtt = -1; // past him without a duel: no take-on
    }
    const olo = firstOf(other(side));
    let best = -1; let bd = TACKLE_R;
    for (let q = olo; q < olo + 11; q++) {
      if (!w.on[q] || M.n < M.nextTk[q]) continue;
      if (w.entry[q].slot.role === 'GK' && !inOwnBox(w, q)) continue;
      const d = hypot(w.px[q] - b.x, w.py[q] - b.y);
      // (one jockeying him stays off unless the ball comes to him)
      if (d >= TACKLE_NEAR && !(M.cmQ === q && M.cmO === o && M.n < M.cmN)) continue;
      if (d >= TACKLE_BEHIND && fromBehind(w, q, o)) continue;
      if (d < bd) { bd = d; best = q; }
    }
    if (best < 0) return;
    M.nextTk[best] = M.n + TACKLE_GAP;
    const r = Rules.tackle(w, best, o);
    const won = r.won; const foul = r.foul;
    if (foul && M.onFoul(best, o)) return; // given: play stops (e2-referee)
    if (!won) return; // he rode it
    // (a tackle while he is taking a man on ends the take-on too)
    const ev = { type: 'dribble', side, from: idxOf(o), by: idxOf(best), ok: false };
    if (M.toAtt === o) { ev.takeOn = true; M.toAtt = -1; }
    M.emit(ev);
    M.nextTk[o] = M.n + 8;
    gain(M, best, false);
  }

  // q is behind the man on the ball o (as Rules.resolve judges the angle)
  function fromBehind(w, q, o) {
    const rx = w.px[q] - w.px[o]; const ry = w.py[q] - w.py[o];
    const rl = hypot(rx, ry) || 1;
    return (rx * w.fx[o] + ry * w.fy[o]) / rl < -0.3;
  }

  // o got past d: credited once, and d is wrong-footed (no tackle for BEATEN_T, and he has to turn).
  function beaten(M, o, d, side) {
    const w = M.world;
    w.brain.beat[d] = 1;
    M.nextTk[d] = M.n + BEATEN_T;
    w.vx[d] *= 0.3; w.vy[d] *= 0.3;
    const ev = { type: 'dribble', side, from: idxOf(o), by: idxOf(d), ok: true, takeOn: true };
    if (Label.wing(w, o)) ev.wing = true;
    M.emit(ev);
  }

  // The nearest opponent closes the man on the ball down. Far off, the brain has him close at speed;
  // within JOCKEY_ZONE m he slows and jockeys: goal side, JOCKEY m off the man, matching his pace and
  // closing only by APPROACH m/s a meter still to go. Within reach (closer the higher his side
  // presses) he commits and steps in to win it: at COMMIT a second, COMMIT_VULN times that when the
  // man has just taken it or has his back to goal, COMMIT_LONG more a second he has been on it past
  // ENGAGE_T, COMMIT_BOX times in the box (a chance on), at once when he is taking him on or
  // has been left on it for long; a commitment lasts COMMIT_N ticks.
  function engage(M) {
    const w = M.world; const b = w.ball; const o = b.owner;
    if (w.hands === o) return;
    const opp = other(sideOf(o)); const olo = firstOf(opp);
    const press = w.tac[opp].press;
    const pk = ENGAGE[press] != null ? press : 'mid';
    let reach = ENGAGE[pk];
    // near his own goal even a deep-lying side closes the man down
    if ((opp === 'home' ? b.x : W - b.x) < W / 3) reach = Math.max(reach, ENGAGE.mid);
    // and nobody is left alone on it for long: after ENGAGE_T s someone goes, from further and further
    const held = w.t - w.brain.gotT;
    if (w.brain.owner === o && held > ENGAGE_T) reach = Math.max(reach, (held - ENGAGE_T) * ENGAGE_V);
    // the block's presser (Brain.block); the keeper in his box if he is nearer; the man taken on
    let best = w.brain.presser[Brain.block(w, opp)];
    let bd = best >= 0 ? hypot(w.px[best] - b.x, w.py[best] - b.y) : Infinity;
    for (let q = olo; q < olo + 11; q++) {
      if (!w.on[q] || w.entry[q].slot.role !== 'GK' || !inOwnBox(w, q)) continue;
      const d = hypot(w.px[q] - b.x, w.py[q] - b.y);
      if (d < bd && d < reach) { best = q; bd = d; }
    }
    if (M.toAtt === o && w.on[M.toDef]) { best = M.toDef; bd = hypot(w.px[best] - b.x, w.py[best] - b.y); }
    if (best < 0) return;
    const top = World.topSpeed(w, best);
    const gk = w.entry[best].slot.role === 'GK';
    let commit = M.cmQ === best && M.cmO === o && M.n < M.cmN;
    if (!commit && (bd < reach || q0(M, o, best))) {
      const att = dirOf(sideOf(o));
      const vuln = w.t - w.brain.gotT < 0.4 || w.fx[o] * att < -0.3;
      const long = w.brain.owner === o && held > ENGAGE_T ? held - ENGAGE_T : 0;
      // (left on it for long: the man from further off goes straight in, the one on him more and more likely)
      const now = gk || q0(M, o, best) || (long > 0 && bd > JOCKEY_ZONE)
        || w.rng() < COMMIT[pk] * (vuln ? COMMIT_VULN : 1) * (1 + long * COMMIT_LONG) * (danger(w, o) ? COMMIT_BOX : 1) * 0.1;
      if (now) { M.cmQ = best; M.cmO = o; M.cmN = M.n + COMMIT_N; commit = true; }
    }
    if (commit) { steerTo(M, best, b.x + w.vx[o] * 0.3, b.y + w.vy[o] * 0.3, top * 0.95); return; }
    // (further off, the brain has him closing down)
    const dc = hypot(w.px[best] - w.px[o], w.py[best] - w.py[o]);
    if (dc > JOCKEY_ZONE) return;
    // goal side of the man, JOCKEY m off, where he is about to be
    const ownGx = opp === 'home' ? 0 : W;
    const lx = w.px[o] + w.vx[o] * 0.3; const ly = w.py[o] + w.vy[o] * 0.3;
    let ux = ownGx - lx; let uy = GOAL_Y - ly;
    const ul = hypot(ux, uy) || 1; ux /= ul; uy /= ul;
    const vo = hypot(w.vx[o], w.vy[o]);
    // (near his own goal he stands tighter)
    const jd = (opp === 'home' ? lx : W - lx) < NEAR_GOAL ? JOCKEY_NEAR : JOCKEY[pk];
    const close = dc - jd;
    // (on him, he gives ground no quicker than SHUFFLE of his top speed: a man who runs at him has to beat him)
    const cap = dc < jd + SHUFFLE_R ? top * SHUFFLE : top * PRESS_V[pk];
    const want = clamp(vo * JOCKEY_MATCH + (close > 0 ? close * APPROACH[pk] : 0), 0, cap);
    steerTo(M, best, lx + ux * jd, ly + uy * jd, want);
    w.ease[best] = JOCKEY_EASE; // (shuffling with him, not lunging at each step he takes)
    // a man jockeyed close is held up: he probes (Brain.heldSpeed), unless he is taking him on - and
    // only by a man goal side of him (goalSide); one he
    // has left behind is chasing him, not holding him
    if (dc < Brain.CONTROL_R && !q0(M, o, best) && goalSide(w, o, best)) {
      const ctl = Brain.heldSpeed(w, o);
      if (w.want[o] > ctl) w.want[o] = ctl;
    }
  }
  // For each defender: the soonest he gets LANE_GS m goal side of where the carrier will be, along his
  // path at his present velocity, looked at every LANE_DT s up to LANE_N steps (the carrier decides again
  // well inside that) - at his own reaction, acceleration and pace (runTime). Infinity when he cannot:
  // beaten (left behind) or too far off to get across. Brain.block presses only with men in time.
  const LANE_DT = 0.5; const LANE_N = 6; const LANE_GS = 1; const LANE_EVERY = 2;
  const laneX = new Float64Array(LANE_N + 1); const laneY = new Float64Array(LANE_N + 1);
  function laneTick(M) {
    const w = M.world; const o = w.ball.owner; const lt = w.brain.laneT;
    const olo = firstOf(other(sideOf(o)));
    const gx = o < 11 ? W : 0;
    const cx = w.px[o]; const cy = w.py[o]; const vx = w.vx[o]; const vy = w.vy[o];
    for (let k = 0; k <= LANE_N; k++) {
      const t = k * LANE_DT;
      const lx = clamp(cx + vx * t, 0, W); const ly = clamp(cy + vy * t, 0, H);
      const ux = gx - lx; const uy = GOAL_Y - ly; const ul = hypot(ux, uy);
      laneX[k] = ul > LANE_GS ? lx + (ux / ul) * LANE_GS : gx; laneY[k] = ul > LANE_GS ? ly + (uy / ul) * LANE_GS : GOAL_Y;
    }
    // (every lane point is within v t + LANE_GS of the carrier - the clamp to the pitch only brings it
    // nearer him: a man farther from him than that, plus his own run at full pace, over the whole look
    // cannot be in time at any point - runBound would turn each one down)
    const T = LANE_N * LANE_DT; const reach = LANE_GS + T * hypot(vx, vy) + 0.01;
    for (let q = olo; q < olo + 11; q++) {
      lt[q] = Infinity;
      if (!w.on[q] || w.entry[q].slot.role === 'GK') continue;
      const top = World.topSpeed(w, q);
      if (hypot(w.px[q] - cx, w.py[q] - cy) > reach + (T * top) / LB) continue;
      for (let k = 0; k <= LANE_N; k++) {
        const t = k * LANE_DT;
        if (runBound(w.px[q], w.py[q], laneX[k], laneY[k], top) > t) continue;
        if (runTime(w, q, laneX[k], laneY[k]) <= t) { lt[q] = t; break; }
      }
    }
  }
  // d is goal side of the man on the ball o: no more than HOLD_BACK m behind him along the pitch. (Not
  // an angle to the goal's centre: a full-back showing a winger down the line is beside that line, and
  // he holds him all the same - with that angle the winger ran free and his full-back never got past.)
  function goalSide(w, o, d) {
    return (w.px[d] - w.px[o]) * dirOf(sideOf(o)) >= -HOLD_BACK;
  }
  // the man on the ball is in the penalty area he attacks: a chance on, the defender has to go in
  function danger(w, o) {
    const x = o < 11 ? W - w.px[o] : w.px[o];
    return x < 16.5 && w.py[o] > 13.84 && w.py[o] < 54.16;
  }
  // a take-on: the man he runs at goes to meet him
  const q0 = (M, o, d) => M.toAtt === o && M.toDef === d;

  // ---------- helpers ----------
  // How high a keeper takes a ball in his box: his physique (jump, presence) decides.
  function gkReachH(w, p) {
    return GK_REACH_H + (eff(w.entry[p], 'phy') - 85) * GKH_K;
  }

  function steerTo(M, p, x, y, want) {
    const w = M.world;
    w.tx[p] = clamp(x, 0.5, W - 0.5);
    w.ty[p] = clamp(y, 0.5, H - 0.5);
    w.want[p] = want; w.ease[p] = 0;
    M.OV[p] = 1;
  }

  function inOwnBox(w, p) {
    const x = p < 11 ? w.px[p] : W - w.px[p];
    return x < 16.5 && w.py[p] > 13.84 && w.py[p] < 54.16;
  }

  function keeperOf(w, side) {
    const lo = firstOf(side);
    for (let p = lo; p < lo + 11; p++) if (w.on[p] && w.entry[p].slot.role === 'GK') return p;
    return -1;
  }

  function nearestTo(w, side, x, y) {
    let d = Infinity; const lo = firstOf(side);
    for (let q = lo; q < lo + 11; q++) if (w.on[q]) { const e = hypot(w.px[q] - x, w.py[q] - y); if (e < d) d = e; }
    return d;
  }

  function nearestOf(w, side, x, y, gk) {
    const lo = firstOf(side);
    let best = -1; let bd = Infinity;
    for (let p = lo; p < lo + 11; p++) {
      if (!w.on[p] || (!gk && w.entry[p].slot.role === 'GK')) continue;
      const d = hypot(w.px[p] - x, w.py[p] - y);
      if (d < bd) { bd = d; best = p; }
    }
    return best >= 0 ? best : keeperOf(w, side);
  }

  function bestFk(w, side) {
    const lo = firstOf(side);
    let best = -1; let bv = -Infinity;
    for (let p = lo; p < lo + 11; p++) {
      if (!w.on[p] || w.entry[p].slot.role === 'GK') continue;
      const v = w.entry[p].player.fk ?? 60;
      if (v > bv) { bv = v; best = p; }
    }
    return best >= 0 ? best : keeperOf(w, side);
  }

  function loadOpp(w, side) {
    const lo = side === 'home' ? 11 : 0;
    let n = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q]) continue;
      OX[n] = w.px[q]; OY[n] = w.py[q]; OS[n] = World.topSpeed(w, q);
      n++;
    }
    return n;
  }

  // Time for p to get to (x, y) and stop there: reaction, then accelerate (from his speed towards
  // it) and brake as World.stepPlayers does (trapezoid profile, capped at top speed).
  function moveTime(w, p, x, y) {
    const dx = x - w.px[p]; const dy = y - w.py[p];
    let d = hypot(dx, dy);
    if (d < 0.05) return 0;
    const top = World.topSpeed(w, p);
    const REACT = reactOf(w, p);
    const ACC = World.ACC * w.accK[p]; const BRAKE = 0.8 * ACC; // (his own, set by topSpeed)
    let v0 = (w.vx[p] * dx + w.vy[p] * dy) / d;
    // moving away from it: he drifts on through the reaction and while he stops, then starts from 0
    let turn = 0;
    if (v0 < 0) {
      const away = v0 > -top ? -v0 : top;
      turn = away / ACC;
      d += away * REACT + (away * away) / (2 * ACC);
      v0 = 0;
    } else if (v0 > top) v0 = top;
    if (turn > 0) return turn + moveRest(d, v0, top, REACT, ACC);
    const stop0 = (v0 * v0) / (2 * BRAKE);
    if (stop0 >= d) return REACT + (2 * d) / Math.max(v0, 0.1);
    let vp = Math.sqrt((2 * ACC * BRAKE * d + BRAKE * v0 * v0) / (ACC + BRAKE));
    if (vp > top) vp = top;
    const dAcc = (vp * vp - v0 * v0) / (2 * ACC);
    const dBrk = (vp * vp) / (2 * BRAKE);
    return REACT + (vp - v0) / ACC + vp / BRAKE + Math.max(0, d - dAcc - dBrk) / vp;
  }
  // Time for p to get to (x, y) running through it (no braking): for the soonest touch on a ball.
  function runTime(w, p, x, y) {
    const dx = x - w.px[p]; const dy = y - w.py[p];
    let d = hypot(dx, dy);
    if (d < 0.05) return 0;
    const top = World.topSpeed(w, p);
    const REACT = reactOf(w, p);
    const ACC = World.ACC * w.accK[p]; // (his own, set by topSpeed)
    let v0 = (w.vx[p] * dx + w.vy[p] * dy) / d;
    let t = REACT;
    if (v0 < 0) {
      const away = v0 > -top ? -v0 : top;
      t += away / ACC;
      d += away * REACT + (away * away) / (2 * ACC);
      v0 = 0;
    } else {
      if (v0 > top) v0 = top;
      d -= v0 * REACT;
      if (d <= 0) return REACT + d / Math.max(v0, 0.1);
    }
    const dAcc = (top * top - v0 * v0) / (2 * ACC);
    if (dAcc >= d) return t + (Math.sqrt(v0 * v0 + 2 * ACC * d) - v0) / ACC;
    return t + (top - v0) / ACC + (d - dAcc) / top;
  }
  // A lower bound on runTime from (px, py) to (x, y): the distance at top speed (0 within 0.06 m,
  // where runTime may return 0).
  const LB = 1 - 1e-9;
  function runBound(px, py, x, y, top) {
    const dx = x - px; const dy = y - py;
    const d = Math.sqrt(dx * dx + dy * dy);
    return d < 0.06 ? 0 : (d * LB) / top - 1e-9;
  }
  // from a standstill after the turn: accelerate and brake over d (no second reaction)
  function moveRest(d, v0, top, REACT, ACC) {
    const BRAKE = 0.8 * ACC;
    let vp = Math.sqrt((2 * ACC * BRAKE * d) / (ACC + BRAKE));
    if (vp > top) vp = top;
    const dAcc = (vp * vp) / (2 * ACC);
    const dBrk = (vp * vp) / (2 * BRAKE);
    return REACT + vp / ACC + vp / BRAKE + Math.max(0, d - dAcc - dBrk) / vp;
  }

  // Distance from (x, y) to the segment (ax, ay)-(bx, by); the closest point goes into SEG.
  function segDist(ax, ay, bx, by, x, y) {
    const sx = bx - ax; const sy = by - ay;
    const l2 = sx * sx + sy * sy;
    let t = l2 > 1e-9 ? ((x - ax) * sx + (y - ay) * sy) / l2 : 1;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    SEG.x = ax + sx * t; SEG.y = ay + sy * t; SEG.t = t;
    return hypot(x - SEG.x, y - SEG.y);
  }

  // The ball's path as World.stepBall flies, bounces (LAND_KEEP of its pace, BOUNCE of its drop
  // each time) and rolls it. Set up once per ball state; predAt(t) then fills BP.
  function predSetup(b) {
    if (PR.kx === b.x && PR.ky === b.y && PR.kh === b.h && PR.kvx === b.vx && PR.kvy === b.vy && PR.kvh === b.vh) return;
    PR.kx = b.x; PR.ky = b.y; PR.kh = b.h; PR.kvx = b.vx; PR.kvy = b.vy; PR.kvh = b.vh;
    let s = hypot(b.vx, b.vy);
    PR.ux = s > 0 ? b.vx / s : 0; PR.uy = s > 0 ? b.vy / s : 0;
    let t = 0; let x = b.x; let y = b.y; let h = b.h; let vh = b.vh;
    let n = 0;
    while ((h > 0 || vh > 0) && n < PRED_AIR) {
      PT[n] = t; PX[n] = x; PY[n] = y; PS[n] = s; PH[n] = h; PV[n] = vh; n++;
      const vl = Math.sqrt(vh * vh + 2 * G * h); // speed it comes down at
      const T = (vh + vl) / G;
      t += T; x += PR.ux * s * T; y += PR.uy * s * T;
      h = 0;
      if (vl > 1.5) { s *= World.LAND_KEEP; vh = vl * World.BOUNCE; } else vh = 0;
    }
    PR.n = n; PR.rt = t; PR.rx = x; PR.ry = y; PR.rs = s;
    PR.stop = t + s / World.ROLL_DEC;
    const roll = (s * s) / (2 * World.ROLL_DEC);
    PR.ex = x + PR.ux * roll; PR.ey = y + PR.uy * roll;
  }

  function predAt(t) {
    if (t >= PR.rt) {
      const tr = t - PR.rt; const s = PR.rs;
      const d = t < PR.stop ? s * tr - 0.5 * World.ROLL_DEC * tr * tr : (s * s) / (2 * World.ROLL_DEC);
      BP.x = PR.rx + PR.ux * d; BP.y = PR.ry + PR.uy * d; BP.h = 0;
      return;
    }
    let i = PR.n - 1;
    while (i > 0 && t < PT[i]) i--;
    const ta = t - PT[i];
    BP.x = PX[i] + PR.ux * PS[i] * ta; BP.y = PY[i] + PR.uy * PS[i] * ta;
    const h = PH[i] + PV[i] * ta - 0.5 * G * ta * ta;
    BP.h = h > 0 ? h : 0;
  }

  // Where p meets the moving ball (into IP); returns when. The first point he can be at `margin` s
  // before the ball (0: the soonest he can touch it, within reach). Ball as predSetup.
  function interceptPoint(w, p, margin) {
    const b = w.ball;
    const gk = w.entry[p].slot.role === 'GK';
    const reach = gk ? GK_REACH : REACH;
    const hmax = gk ? gkReachH(w, p) : REACH_H;
    predSetup(b);
    const px = w.px[p]; const py = w.py[p];
    // runTime never beats a straight run at top speed: a point that bound puts out of time is not
    // timed exactly (the bound is shaded by LB and TIE so rounding cannot make it wrong)
    const top = World.topSpeed(w, p);
    let lx = b.x; let ly = b.y; let lh = b.h; // previous sample
    for (let k = 0; k <= NS; k++) {
      const tb = k * 0.2;
      predAt(tb);
      const bx = BP.x; const by = BP.y; const bh = BP.h;
      const plx = lx; const ply = ly; const plh = lh;
      lx = bx; ly = by; lh = bh;
      if (bh > hmax && k < NS) continue;
      const last = k === NS || tb >= PR.stop;
      let tp;
      if (margin > 0) tp = moveTime(w, p, bx, by) + margin;
      else if (k > 0 && plh <= hmax) {
        // the ball moves metres between samples: the closest it comes to him on the way there
        const dc = segDist(plx, ply, bx, by, px, py);
        const seg = hypot(bx - plx, by - ply);
        const tc = tb - 0.2 + (seg > 1e-6 ? (0.2 * hypot(SEG.x - plx, SEG.y - ply)) / seg : 0.2);
        const f = dc > reach ? (dc - reach) / dc : 0;
        const cx = px + (SEG.x - px) * f; const cy = py + (SEG.y - py) * f;
        if (!(runBound(px, py, cx, cy, top) > tc) && runTime(w, p, cx, cy) <= tc) { IP.x = SEG.x; IP.y = SEG.y; IP.ok = true; return tc; }
        const dd = hypot(bx - px, by - py);
        const g = dd > reach ? (dd - reach) / dd : 0;
        const gx = px + (bx - px) * g; const gy = py + (by - py) * g;
        if (!last && runBound(px, py, gx, gy, top) > tb) continue;
        tp = runTime(w, p, gx, gy);
      } else {
        // to within reach of it: the point `reach` short of the ball on his line
        const dd = hypot(bx - px, by - py);
        const f = dd > reach ? (dd - reach) / dd : 0;
        const gx = px + (bx - px) * f; const gy = py + (by - py) * f;
        if (!last && runBound(px, py, gx, gy, top) > tb) continue;
        tp = runTime(w, p, gx, gy);
      }
      if (tp <= tb || last) {
        IP.x = bx; IP.y = by; IP.ok = tp <= tb;
        return tp > tb ? tp : tb;
      }
    }
    IP.x = b.x; IP.y = b.y; IP.ok = false;
    return Infinity;
  }

  // The man of `side` who gets to the loose ball first (not one who already missed this pass).
  // (limit: only a man there sooner than that; skip: a man not to count)
  function bestChaser(M, side, limit = Infinity, skip = -1) {
    const w = M.world;
    const lo = firstOf(side);
    const b = w.ball;
    // where the ball ends up (flight, bounces, roll): a man far from that whole line cannot win
    predSetup(b);
    const ex = PR.ex; const ey = PR.ey;
    let best = -1; let bt = limit;
    for (let p = lo; p < lo + 11; p++) {
      if (!w.on[p] || p === skip) continue;
      if (M.fl.type === PASS && M.roll[p] === 2) continue;
      // lower bound: straight there at top speed, no turning or speeding up
      const lb = REACT + Math.max(0, segDist(b.x, b.y, ex, ey, w.px[p], w.py[p]) - GK_REACH) / World.topSpeed(w, p);
      if (lb >= bt) continue;
      const t = interceptPoint(w, p, 0);
      if (w.entry[p].slot.role === 'GK') {
        const x = side === 'home' ? IP.x : W - IP.x;
        if (!(x < 16.5 && IP.y > 13.84 && IP.y < 54.16)) continue;
      }
      if (t < bt) { bt = t; best = p; }
    }
    M.chT = bt;
    return best;
  }

  // Team-mate for a restart pass: the safest within range (nearest if nobody is).
  function pickMate(M, p, minL, maxL) {
    const w = M.world; const b = w.ball; const side = sideOf(p); const lo = firstOf(side);
    const n = loadOpp(w, side);
    let best = -1; let bs = -Infinity; let near = -1; let nd = Infinity;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === p || w.entry[q].slot.role === 'GK') continue;
      const len = hypot(w.px[q] - b.x, w.py[q] - b.y);
      if (len < nd) { nd = len; near = q; }
      if (len < minL || len > maxL) continue;
      const s = Shape.passSafetyXY(b.x, b.y, w.px[q], w.py[q], OX, OY, OS, n, false) + 0.15 * w.rng();
      if (s > bs) { bs = s; best = q; }
    }
    return best >= 0 ? best : near;
  }

  const api = {
    NONE, PASS, LOOSE, ASSIST_T,
    tick: playTick, resolve, doPass, doShot, longKick, kickLoose, shotEvent, steerTo, keeperOf, nearestOf, bestFk, pickMate, groundSpeed, inOwnBox,
  };
  if (isNode) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Play = api; }
})(typeof window !== 'undefined' ? window : globalThis);
