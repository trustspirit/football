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
  const eff = Rules.eff; // (technique tires less than the legs: Rules.eff)
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const dirOf = (side) => (side === 'home' ? 1 : -1);
  const firstOf = (side) => (side === 'home' ? 0 : 11);

  // ---- tuning (calibrated in Task 11 against tests/e2-metrics.js; SHOOT_XG and MID_* in the final fix round) ----
  const SHOOT_XG = 0.2; // shoot above this xG (lower for good finishers and attacking sides)
  const SHOOT_MAX = 35; // m: never shoot from further out
  const OPEN_D = 16.5; const OPEN_R = 1.2; const OPEN_ANG = 1.3; const OPEN_PASS = 1.5; const OPEN_ONE = 11; const OPEN_P1 = 0.35; const OPEN_P = { FWD: 0.95, MID: 0.9, DEF: 0.75 };
  // (a midfielder or defender who has got into a shooting position takes it on himself more readily
  // than a forward, who is the one meant to get closer: x the bar)
  const SHOOT_ROLE = { FWD: 1, MID: 0.4, DEF: 0.6 };
  const DIRECTNESS = 1.42; // forward/through passes worth more, square/back passes less
  // Resets and the re-attack. A ball played back more than BACK_D m is a reset. Closed down (RESET_R m),
  // a short one (RESET_LEN m) gives up ground at only BACK_V of its worth and is not marked down for
  // going back (/ DIRECTNESS); the man it goes to has RESET_T s in which he looks forward again - PAT_R
  // less caution, forward balls x FWD_R - and a third man (TM) goes on a run between the lines for
  // him: a ball to him x TM_K.
  const BACK_D = 4; const RESET_R = 6; const RESET_T = 3;
  const PAT_R = 2.5; const FWD_R = 2;
  const TM_K = 1.5; const TM_T = 3; const TM_AHEAD = 16; const TM_LINE = 3;
  let pressedNow = false;
  const BACK_V = 0.08; const RESET_LEN = 20; const RESET_END = 20;
  // a flat return: to the man who passed to him within RET_T s and is no more than RET_FWD m further on
  // than where he played it from, worth RET_K
  const RET_T = 4; const RET_FWD = 3; const RET_K = 0.6;
  // into touch (onBall): closed down within PUT_R m, within PUT_Y m of the touchline, in his own PUT_D m
  const PUT_R = 2.5; const PUT_Y = 8; const PUT_D = 45; const PUT_V = 0.9; const PUT_FWD = 8; const PUT_OVER = 4; const PUT_SPEED = 14;
  const MAX_CAND = 8; // pass candidates kept for the pitch-control check
  const SOFT = 8; // softmax sharpness on scores (divided by the vision temperature T)
  const CHOICE_REF = 1; // ...on score differences, or on differences over the best score below this
  const T0 = 1.6; const T1 = 30; // vision temperature T = T0 - (pas - 60) / T1 (0.3..2.2): good passers pick the best
  // safety exponent by zone (own half, middle third, final third): how much a risky pass costs
  const CAUTION = [3.3, 2.8, 1.6];
  const AIR_MIN = 30; // m: only longer balls are considered in the air
  const GROUND_MAX = 30; // m: longer passes go in the air (a long one along the ground dies on the way)
  const AIR_K = 0.85; // a lofted ball is harder to bring down
  const AIR_CROSS = 0.88; const CROSS_MIN = 14; const CROSS_FROM = 82; const CROSS_WIDE = 13;
  const AHEAD = 8; // m: the space in front of a team-mate for a ball into his path
  // a man on the move is judged by eye as if he ran at this speed (m/s): a quick one gets there with
  // time to spare, a slow one is caught by a ball into space
  const NOMINAL = 7;
  const RECV_START = 0.4; const RECV_RUN = 4; // (a ball into space for a man who is not yet running there)
  const TAKE_ON = 0.4; // taking a man on scores this share of a free run: the last resort
  const TAKE_POW = 0.15; // ...times his chance of beating the man to this power (a poor dribbler still tries now and then)
  // in the 1v1 zone (final third, or wide past halfway: ZONE_WIDE m off centre) a man with dribbling
  // over TAKE_DRI0 (full at + TAKE_DRI_W) tries it TRY_ZONE more often and rates it 1 + TAKE_ZONE x higher
  const ZONE_WIDE = 18; const TAKE_DRI0 = 30; const TAKE_DRI_W = 45; const TRY_ZONE = 0.3; const TAKE_ZONE = 2.0;
  const ALONE_D = 70; const ALONE_R = 12; const ALONE_R2 = ALONE_R * ALONE_R; const ALONE_K = 0.03; const ALONE_MIN = 0.7;
  const ALONE_TIGHT = 8; const ALONE_SW = 25; // (a pass into isolation: closed down there; a switch is not one) // (a carry into isolation)
  const BEAT_ON = 8; const BEAT_SHOOT = 1.2; const DRIVE_GOAL = 0.3; // past his man: carries on BEAT_ON m more, shoots sooner
  const TRY0 = 0.45; const TRY_K = 200; // with a man close, he thinks of taking him on in TRY0 + (dri - 75) / TRY_K of looks
  const HOLD_FREE = 4; const HOLD_FADE = 4; // s on the ball before holding it loses its appeal, gone after another HOLD_FADE
  const GK_COME = 0.025; // s of extra reach per point of keeper physical over 75 when coming for a high ball
  const GK_SLACK = 0.8; // s he may be late to a dropping ball and still come for it
  const PRESS_DIST = { high: 2.8, mid: 5.2, low: 7 }; // stand-off of the man pressing
  const COVER = { high: 4, mid: 9, low: 9 }; // m: the second man stands this much behind the first (a high press: close behind)
  const COVER_FAR = 8;
  // Out of possession the rest hold a zonal block: midfield and attack close up on the back line to
  // COMPACT of their distance from it, the block slides BLOCK_Y of the way across to the ball, a man
  // steps at most ZONE_PULL m out of his zone towards an opponent within ZONE_R m of it, and runs
  // back into it from more than ZONE_RUN m off (otherwise he shuffles, easing in over ZONE_EASE s).
  // A defender presses or covers only with the ball within DEF_STEP m in front of the line. The
  // block is at most BLOCK_LEN m long: the line steps up behind a high front.
  const COMPACT = 0.8; const BLOCK_Y = 0.1; const ZONE_PULL = 4; const ZONE_R = 10; const MARK_KEEP = 1.5;
  const ZONE_RUN = 8; const ZONE_EASE = 0.25; const DEF_STEP = 4; const ZONE_CLEAR = 16; const DANGER = 35;
  const BLOCK_LEN = 40; const LINE_BALL = 6; const LINE_MEET = 99; const PRESS_SWAP = 1;
  const LINE_HOLD = 10; const LINE_GAP = 10;
  const LINE_SEP = 7; const FWD_SEP = 14; // m: midfield / the front men at least this far in front of the back line
  const BACK_RUN = 6; // m: further than this in front of his zone, he runs back into the block
  const LINE_RUN = 3; // m: a defender further than this from his place in the line runs to it
  const LANE_RANK = 100; const LANE_LAST = 10; const LANE_KEEP = 0.75; // (m per s of laneT: time first, distance between equals; LANE_LAST: the man on him who has lost the lane)
  const PRESS_SPEED = { high: 0.85, mid: 0.76, low: 0.64 }; // share of top speed closing down
  // Shape moves the block by mentality and (out of possession) by the press; here the press and the
  // pass choice do much of that, so the block moves only part of the way (SHIFT_K, MSHIFT_K of it),
  // and mentality's pull on forward passing and shooting is damped by MENT_K.
  const PRESS_SHIFT = { low: -7, mid: 0, high: 6 }; // as Shape
  const MENT_SHIFT = { defensive: -4, balanced: 0, attacking: 4 }; // as Shape
  const SHIFT_K = 0.5; const MSHIFT_K = 0.5; const MENT_K = 0.9;
  // ...and how far (m) and how many go forward, and how tight the block is without the ball
  const BOLD = {
    defensive: { edge: 62, gap: 14, late: 0, run: 0.35, drop: 12, close: 0.78, narrow: 0.84, fb: 42, cb: 40, stand: 0.7 },
    balanced: { edge: 80, gap: 3, late: 2, run: 1, drop: 0, close: 1, narrow: 1, fb: 74, cb: 53, stand: 1 },
    attacking: { edge: 88, gap: -2, late: 3, run: 1, drop: -6, close: 1.12, narrow: 1.05, fb: 84, cb: 62, stand: 1 },
  };
  const boldOf = (world, side) => BOLD[tacOf(world, side).mentality] || BOLD.balanced;
  const RUN_LEAD = 0.4; // s: a runner breaks this long before the passer looks up...
  const RUN_EARLY = 3; // ...a less clever one earlier: + RUN_EARLY x clamp((90 - att) / 100, 0, 0.4) s
  const RUN_ERR = 2; // his timing error: up to RUN_ERR x clamp((95 - att) / 100, 0.05, 0.4) s either way
  // s: a forward who has just played the ball within TURN_D m of his own goal (to just inside the final
  // third: 60 until quicker acceleration made his wall passes too sure) stands TURN_T s while he turns,
  // then looks again (nearer goal he spins at once)
  const TURN_T = 0.4; const TURN_D = 75;
  const RUN_STALE = 0.1; // s: after the passer's moment, a run with no pass is given up
  const RUN_V = 1; // m/s towards goal: running in behind
  const CARRY_FREE = 14; // m carried before dribbling again loses its appeal...
  const CARRY_MAX = 24; // ...and from here he looks for anything but another carry
  const SHOOT_ALT_MAX = 22; // m: shooting only because no pass beats it is for inside this
  // a strike from the edge of the box or the cut-back zone (MID_MIN..MID_MAX m, at most MID_BLOCK men
  // in the way, nobody tight on him): taken in STRIKE_K x xG / MID_XG of his looks (at most
  // STRIKE_MAX), scaled by shooting from MID_SHO0 (none) to +MID_SHO_W (full) and by his role
  // (midfielders arrive to shoot; a forward is meant to get closer)
  const MID_MIN = 11; const MID_MAX = 30;
  const AIM_GAP = 0.35; const AIM_NEAR = 0.75; // m the keeper must leave the near post's gap bigger by half for a shot from the side to go there
  const MID_ANGLE = 2.6; // tan of the widest angle (about 70 degrees) for such a strike
  const MID_XG = 0.05; const MID_SHO0 = 65; const MID_SHO_W = 15;
  const STRIKE_K = 0.14; const STRIKE_CLEAR = 1.4; const STRIKE_MAX = 0.5; const STRIKE_ROLE = { FWD: 0.2, MID: 3.6, DEF: 1.4 };
  const MID_BLOCK = 1; // men in the way at most from outside the box, one more inside it (each cuts its xG and may block it)
  const WIDE_Y = 9.16; const WIDE_MAX = 20; const WIDE_MIN = 0.03; const WIDE_PASS = 0.5; const WIDE_K = 0.3; // a shot from the side of the box
  const MID_PRESS = 1.5; // m: no room to get it off with a man closer than this
  const KEEP_Y = 3.5; // m across from the middle of the goal the keeper goes at most (his near post)
  const SUPPORT_R = 6; // m: how far a supporting player shifts to open a lane
  const DRIB = [[1, 0], [0.8, 0.6], [0.8, -0.6], [0.25, 1], [0.25, -1], [-0.5, 0.85], [-0.5, -0.85]];
  const DRIB_LEN = 6;
  // in front of goal (the ball within GOAL_ZONE m of its middle) he does not carry it away from
  // goal: a way on that ends AWAY_MAX m further from it is not looked at (he ran it to the corner
  // flag - the open grass, and 'forward' - twice a match)
  const GOAL_ZONE = 22; const AWAY_MAX = 1.5;
  // Offside: the passer sees a man sprinting in behind where he was LAG s ago (the eye lags a fast
  // runner), and in MISREAD of his decisions (less for good passers) does not see one running in
  // behind up to MISREAD_M m past the line; a man drifting back from offside he always sees.
  const BLK_L = 3.5; const BLK_W = 1.4; const BLK_RISK = 0.9; const BLK_NEAR = 2.6; const BLK_FULL = 0.9; // (onBall: a pass into the man on him; with him right in the way it is not on)
  const LAG = 0.5;
  const TRACK_M = 0.5; const TRACK_T = 0.5; const RUN_OFF = 0.3; // (offBall: the line read every TRACK_T s)
  const MISREAD = 0.5;
  const MISREAD_M = 3;
  const JUDGE = 0.4; // safety misjudged by up to this much (pas 55; none at 95)
  // Movement intensity: off the ball a man walks or jogs into his spot (JOG of his top speed, easing
  // in over EASE s: speed <= distance / EASE) and runs only with a purpose: a run in behind, a box
  // run, a counter (COUNTER_T s after his side won it, RUN of top speed to a spot COUNTER_D m or more
  // ahead), getting up with the play (PUSH_RUN m or more behind his spot), a recovery when the ball
  // is behind him in his own third (RECOVER of top speed; a defender caught upfield of the ball goes
  // flat out), or when he is FAR m or more out of position (RUN).
  const JOG = 0.5; const JOG_MAX = 3.8; const RUN = 0.66; const RUN_FAST = 0.8; const RECOVER = 0.85; const EASE = 0.25;
  const FAR = 20; const COUNTER_T = 4; const COUNTER_D = 12;
  const jogOf = (top) => (top * JOG < JOG_MAX ? top * JOG : JOG_MAX); // m/s
  // on the ball with a man within CONTROL_R m (and not taking him on): close control at CONTROL of
  // his top speed, CONTROL_FINAL in the final third (he drives at the box)
  const CONTROL_R = 5; const CONTROL = 0.4; const CONTROL_FINAL = 0.5;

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
  const CV = new Float64Array(24); // value (valueAt), for the probes
  const DBG = { m: 0, CX, CY, CT, CK, CS, CV, CA, CAH, PICK, h: 0, d: 0 }; // the last decision's candidates (probes)
  const SPOT = { d: 0, w: 0 };
  const XY = { x: 0, y: 0 };

  function tacOf(world, side) {
    const t = (world.tac && world.tac[side]) || (world.tactic && world.tactic[side]) || Sim.TACTIC_DEFAULT;
    return t;
  }
  // game state (set by the engine): late on, a side behind pushes on and shoots sooner
  const GS_NONE = { shoot: 1, forward: 1, shift: 0, waste: 0 };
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
      onT: new Float64Array(22).fill(-1e9), // when he last decided on the ball (a forward who just played it turns before he runs)
      reset: new Uint8Array(22), // 1 = a run came to nothing: get back and settle before the next
      nearT: new Float64Array(22), // when the man on the ball last made him look again (offBall)
      beat: new Uint8Array(22), // 1 = beaten by the current owner on this carry (e2-play)
      laneT: new Float64Array(22), // s: soonest he gets goal side of the carrier's path (e2-play laneTick, each tick on the ball; Infinity = he cannot; 0 until worked out)
      up: new Uint8Array(22), upT: -1e9, // the men who went up for the last corner / crossed free kick, and when it was struck (setPieceUp)
      carryX: 0, carryY: 0, gotT: 0, // where and when the current owner got the ball
      possSide: '', possT: 0, // the side last seen in possession and since when
      ctrT: -1e9, // when that side won it back in a counter position (counterOn)
      // the defending block of each side (0 home, 1 away), worked out once a tick (block()):
      // its back line (m from its own goal line), the presser and the cover man
      blkT: new Float64Array([-1, -1]), lineD: new Float64Array(2), presser: new Int8Array([-1, -1]), cover: new Int8Array([-1, -1]),
      // who marks whom (defend), kept from one decision to the next: by opponent the man on him and
      // by defender his man (-1 none), one man each; markT: when a side last chose (tests)
      markT: new Float64Array([-1, -1]), markBy: new Int8Array(22).fill(-1), markOf: new Int8Array(22).fill(-1),
      owner: -2, // ball owner last seen by the brain
      // support for an isolated man on the ball (supportFor): per side, when last worked out, the two
      // team-mates who come to show for it (-1 none)
      supT: new Float64Array([-1, -1]), supA: new Int8Array([-1, -1]), supB: new Int8Array([-1, -1]), supC: new Int8Array([-1, -1]), supO: new Int8Array([-1, -1]), supOn: new Float64Array([-9, -9]),
      // a reset (a ball played back): when, to whom, and the third man who goes on the run for it
      rsT: new Float64Array([-1e9, -1e9]), rsTo: new Int8Array([-1, -1]), rsFrom: new Int8Array([-1, -1]), tm: new Int8Array([-1, -1]), tmT: new Float64Array([-1e9, -1e9]),
      // the last pass each side chose in open play: by whom, when, from where (onBall: a flat return)
      gave: new Int8Array([-1, -1]), gaveTo: new Int8Array([-1, -1]), gaveT: new Float64Array([-1e9, -1e9]), gaveX: new Float64Array(2),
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
    if (o >= 0 && sideOf(o) !== br.possSide) {
      // (the side that has won it is no longer marking anyone)
      const lo = firstOf(sideOf(o));
      for (let q = lo; q < lo + 11; q++) unmark(br, q);
      // (a counter needs the ball won from the other side: not the first touch of the match)
      br.ctrT = br.possSide && world.ball.live && counterChance(world, o) ? world.t : -1e9;
      // (whatever either side had going - a reset, its third man, the forwards' drop, the runs of the
      // side that has lost it - is over)
      if (br.possSide) clearRuns(br, br.possSide);
      br.possSide = sideOf(o); br.possT = world.t;
    }
    if (o !== br.owner) {
      br.owner = o;
      if (o >= 0) {
        br.nextOn[o] = world.t + onInterval(world, o);
        br.carryX = world.px[o]; br.carryY = world.py[o]; br.gotT = world.t;
        br.beat.fill(0);
      }
    }
  }

  // The run state that belongs to a passage of play: both sides' reset (its window, its third man, the
  // forwards' drop) and the runs of the side `side` ('home', 'away' or 'all').
  function clearRuns(br, side) {
    br.rsT[0] = br.rsT[1] = br.tmT[0] = br.tmT[1] = -1e9;
    br.rsTo[0] = br.rsTo[1] = br.rsFrom[0] = br.rsFrom[1] = br.tm[0] = br.tm[1] = -1;
    const lo = side === 'away' ? 11 : 0; const hi = side === 'home' ? 11 : 22;
    for (let p = lo; p < hi; p++) { br.run[p] = 0; br.runFor[p] = -1; br.reset[p] = 0; }
  }
  // The ball is dead (a restart is being set up, a kick-off, half time): it is all over, both sides.
  function deadBall(world) {
    if (world.brain) clearRuns(world.brain, 'all');
  }

  // A counter: won back in open play in his own CTR_D m, with no more than CTR_BEHIND outfield
  // opponents goal side of the ball. For CTR_T s the side then plays forward fast (onBall, attack).
  const CTR_D = 60; const CTR_BEHIND = 8; const CTR_T = 12;
  const CTR_FWD = 2.5; const CTR_SHOOT = 1.3; const CTR_CAUTION = 0.8; const CTR_DRIVE = 1.4; const CTR_RUN = 16; const CTR_PAC = 75;
  function counterChance(world, o) {
    const side = sideOf(o); const dir = dirOf(side);
    const bx = world.ball.x;
    if ((side === 'home' ? bx : W - bx) > CTR_D) return false;
    const lo = side === 'home' ? 11 : 0;
    let n = 0;
    for (let q = lo; q < lo + 11; q++) if (world.on[q] && world.entry[q].slot.role !== 'GK' && (world.px[q] - bx) * dir > 0) n++;
    return n <= CTR_BEHIND;
  }
  function counterOn(world, side) {
    const br = world.brain;
    return br.possSide === side && world.t - br.ctrT < CTR_T;
  }

  // He gives up his man (and the man is free for another to take).
  function unmark(br, p) {
    const q = br.markOf[p];
    if (q < 0) return;
    if (br.markBy[q] === p) br.markBy[q] = -1;
    br.markOf[p] = -1;
  }

  function dueOnBall(world, p) {
    sync(world);
    return world.ball.owner === p && world.t >= world.brain.nextOn[p] - 1e-9;
  }

  // Base position (Shape.shapeSpot with the ball LEAD s on) in pitch meters, into out {x, y}.
  const LEAD = 0.8;
  const ADJUST_AT = 1.5; const ADJUST = 1; // m
  const HOLD_R = 2; // m: a new spot this near the old one is not taken up (hysteresis)
  const OFF_T0 = 0.5; const OFF_T1 = 0.5;
  const NEAR_T = 0.3; const ZONE_NEAR = 11; // s, m // s between off-ball decisions: OFF_T0 + up to OFF_T1
  function homeSpot(world, p, out, inPoss) {
    const side = sideOf(p);
    const b = world.ball;
    const ip = inPoss == null ? possOf(world) === side : inPoss;
    const tac = tacOf(world, side);
    // (where the ball is going: the shape shifts as a pass is played, not after it arrives)
    const bx = clamp(b.x + b.vx * LEAD, 0, W); const by = clamp(b.y + b.vy * LEAD, 0, H);
    Shape.shapeSpot(world.entry[p].slot, tac, World.frameD(side, bx), World.frameW(side, by), ip, SPOT);
    // (out of possession, Shape moves the block by the press: here the presser and the stand-off do
    // much of that, so the block moves only part of the way)
    if (!ip && world.entry[p].slot.role !== 'GK') SPOT.d -= (PRESS_SHIFT[tac.press] || 0) * (1 - SHIFT_K);
    if (world.entry[p].slot.role !== 'GK') SPOT.d -= (MENT_SHIFT[tac.mentality] || 0) * (1 - MSHIFT_K) - gsOf(world, side).shift; // (late on: game state)
    const { slot } = world.entry[p];
    if (!ip && slot.role !== 'GK' && slot.role !== 'DEF') SPOT.d -= boldOf(world, side).drop * (slot.role === 'MID' ? 0.3 : Math.abs(slot.y - 50) >= 25 ? 1 : 0.5);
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

  const CROSS_LEAD = 0.25;
  const inTheirBox = (side, x, y) => (side === 'home' ? W - x : x) < BOX_X && y > BOX_Y0 && y < BOX_Y1;

  // How much a ball to (x, y) is worth from (bx, by), before risk: 1 for keeping it, plus ground
  // gained, nearer goal and room for the receiver; tactics and DIRECTNESS on top.
  // kind: 0 ball to feet, 1 ball into space, 2 carrying it himself (no passing-length style factors)
  function valueAt(world, side, bx, by, x, y, kind) {
    const dir = dirOf(side);
    const tac = tacOf(world, side);
    const sty = Sim.STYLE[tac.style] || Sim.STYLE.balanced;
    const ment = Sim.MENTALITY[tac.mentality] || Sim.MENTALITY.balanced;
    const gx = goalX(side);
    const len = hypot(x - bx, y - by);
    // (closed down, ground given up going back counts BACK_V: the reset keeps the ball)
    // (a short one, to the outlet: not 40 m back to the centre-backs; and not in the last RESET_END m,
    // where closed down he crosses, cuts it back or shoots rather than give the ground up)
    const bk = pressedNow && kind !== 2 && len <= RESET_LEN && (side === 'home' ? bx : W - bx) < W - RESET_END ? BACK_V : 1;
    const adv0 = (x - bx) * dir; const adv = adv0 < 0 ? adv0 * bk : adv0;
    const gain0 = hypot(gx - bx, GOAL_Y - by) - hypot(gx - x, GOAL_Y - y); const gain = gain0 < 0 ? gain0 * bk : gain0;
    const room = clamp(nearestOpp(x, y) / 8, 0, 1);
    const ctr = kind !== 1 && world.brain && counterOn(world, side) ? CTR_FWD : 1; // (on the counter: forward, fast, to feet or on the run)
    let v = 1 + 0.03 * adv * (1 + (ment.forward - 1) * MENT_K) * gsOf(world, side).forward * sty.through * ctr + 0.03 * gain + 0.4 * room;
    if (adv > 3) v *= DIRECTNESS; else if (!(adv0 < -BACK_D && bk < 1)) v /= DIRECTNESS; // square or back (a reset, closed down: not)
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
    out.placement = 0; out.rush = 0; out.takeOn = -1;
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
    br.nextOn[p] = world.t + onInterval(world, p); br.onT[p] = world.t;
    loadOpp(world, side);
    const press = nearestOpp(world.px[p], world.py[p]);
    const depth = side === 'home' ? bx : W - bx; // from his own goal line
    pressedNow = press < RESET_R;
    const kS = side === 'home' ? 0 : 1;
    const reset = br.rsTo[kS] === p && world.t - br.rsT[kS] < RESET_T && e.slot.role !== 'FWD'; // (the outlet: a midfielder or defender, facing play)
    const rsFrom = reset ? br.rsFrom[kS] : -1; // (who played it back: closed down, not the one to look for)
    if (br.rsTo[kS] === p) br.rsTo[kS] = -1;
    const tmQ = reset && world.t - br.tmT[kS] < TM_T ? br.tm[kS] : -1;

    // clear: under pressure in his own box
    if (depth < BOX_X && by > BOX_Y0 && by < BOX_Y1 && press < 4) {
      const chased = depth < CHASED_D && press < CHASED_R && world.fx[p] * dir < -0.25 && rng() < CHASED_P;
      if (clearWay(world, side, bx, by, XY, chased)) return setOut(out, 'clear', -1, XY.x, XY.y, 28, CLEAR_LOFT);
      return setOut(out, 'corner', -1, XY.x, XY.y, 16, 0);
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
    const counter = counterOn(world, side);
    let beaten = false; // he has taken a man on and beaten him on this carry
    for (let q = 0; q < 22 && !beaten; q++) if (br.beat[q]) beaten = true;
    const caution = Math.max(1, cautionAt(side, bx) - (counter ? CTR_CAUTION : 0) - (reset ? PAT_R : 0));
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
      const swung = len > CROSS_MIN && depth > CROSS_FROM && Math.abs(by - GOAL_Y) > CROSS_WIDE && inTheirBox(side, x, y);
      if (len > AIR_MIN || swung) {
        const sa = Shape.passSafetyXY(bx, by, x, y, OX, OY, OS, nOpp, true) * (swung ? AIR_CROSS : AIR_K); // harder to control
        if (sa > s || len > GROUND_MAX) { s = sa; air = 1; } // (a long one along the ground dies on the way)
      }
      {
        // a man closing him down stands across the first BLK_L m of it: the ball may hit him (the
        // lane model gives him no time to react; at the kick he does not need any). A lofted ball
        // too: it leaves his foot below the man's knees and rises only after (the engine deflects
        // it the same, below AIR_TOUCH), so chipping it does not take it over him
        const L = Math.min(BLK_L, len); const ux = (x - bx) / len; const uy = (y - by) / len;
        for (let k = 0; k < nOpp; k++) {
          const t = (OX[k] - bx) * ux + (OY[k] - by) * uy;
          if (t <= 0 || t > L + BLK_W) continue;
          const d = Math.abs((OX[k] - bx) * uy - (OY[k] - by) * ux);
          if (d < BLK_W) s *= t < BLK_NEAR && d < BLK_FULL ? 0.02 : 1 - BLK_RISK * (1 - d / BLK_W);
        }
      }
      if (CAH[c]) {
        // into space: the receiver has to get there too (he is already moving, so a short reaction)
        // (a man standing, or going another way, first has to turn and set off: up to RECV_START s
        // more, none for one already running that way at RECV_RUN m/s)
        const q = CT[c];
        const rx = x - world.px[q]; const ry = y - world.py[q]; const rd = hypot(rx, ry);
        const along = rd > 0.1 ? (world.vx[q] * rx + world.vy[q] * ry) / rd : RECV_RUN;
        const tRecv = 0.3 + RECV_START * (1 - clamp(along / RECV_RUN, 0, 1)) + rd / NOMINAL; // (he judges the run by eye, not by the man's pace)
        const tBall = (air ? 0.6 : 0.15) + len / (air ? 19 : 17);
        s *= Shape.first(tRecv, tBall + 0.3);
      }
      CS[c] = s; CA[c] = air;
      // how safe he judges it: a poor passer misreads the lane (up to +-JUDGE at pas 55)
      s = clamp(s + (rng() - 0.5) * 2 * judge, 0.01, 1);
      let v = valueAt(world, side, bx, by, x, y, CAH[c]);
      if (reset) {
        const ax = (x - bx) * dir;
        if (CT[c] === tmQ) v *= TM_K;
        else if (ax > 3 && CT[c] !== rsFrom) v *= FWD_R;
      }
      // straight back to the man who has just given it him, when he has not moved on since (no
      // one-two, no reset): two men knocking it to and fro going nowhere
      // (only for the man that pass was to, so not after a loose ball or a turnover; and not a
      // forward's lay-off, back to goal: received coming towards the ball, not going on)
      if (CT[c] === br.gave[kS] && br.gaveTo[kS] === p && world.t - br.gaveT[kS] < RET_T && (x - br.gaveX[kS]) * dir < RET_FWD
        && !(e.slot.role === 'FWD' && world.vx[p] * dir <= 0)) v *= RET_K;
      // (as a carry: short of the final third and not on the counter, a ball to where he will have
      // nobody to give it to - no other team-mate within ALONE_R m, the passer counted - is worth less,
      // when he will be closed down there too (a man within ALONE_TIGHT m of it). Not a switch,
      // ALONE_SW m or more across: the man held wide for it is alone on purpose, with room)
      if (!counter && (side === 'home' ? x : W - x) < ALONE_D && Math.abs(y - by) < ALONE_SW) {
        let n2 = (bx - x) * (bx - x) + (by - y) * (by - y);
        for (let q = lo; q < lo + 11 && n2 > ALONE_R2; q++) {
          if (q === p || q === CT[c] || !world.on[q] || world.entry[q].slot.role === 'GK') continue;
          const ux = world.px[q] - x; const uy = world.py[q] - y; const d2 = ux * ux + uy * uy;
          if (d2 < n2) n2 = d2;
        }
        if (n2 > ALONE_R2 && nearestOpp(x, y) < ALONE_TIGHT) v *= Math.max(ALONE_MIN, 1 - (Math.sqrt(n2) - ALONE_R) * ALONE_K);
      }
      CV[c] = v;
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
    // (a counter is there to be finished, and so is a man beaten in the final third)
    const shootK = (1 + (ment.shoot - 1) * MENT_K) * gsOf(world, side).shoot * (counter ? CTR_SHOOT : 1) * (beaten && depth > (2 * W) / 3 ? BEAT_SHOOT : 1);
    if (gdist <= SHOOT_MAX) {
      let blockers = 0;
      for (let i = 0; i < nOpp; i++) {
        if (world.entry[OP[i]].slot.role === 'GK') continue;
        if (inShotCone(bx, by, gx, OX[i], OY[i])) blockers++;
      }
      const xg = Rules.xg(bx, by, blockers);
      const thr = (SHOOT_XG * clamp(1 - (sho - 70) / 150, 0.75, 1.3) * (gdist <= BOX_X + 2 ? SHOOT_ROLE[e.slot.role] || 1 : 1)) / shootK;
      if (xg >= thr || (gdist <= SHOOT_ALT_MAX && xg > bestChance && xg >= thr * 0.7)) return shoot(world, out, bx, by, gx, sho);
      if (gdist <= OPEN_D && press >= OPEN_R && blockers <= 1 && Math.abs(by - GOAL_Y) <= OPEN_ANG * Math.abs(gx - bx) && bestChance < xg * OPEN_PASS
        && rng() < (blockers ? (gdist <= OPEN_ONE ? OPEN_P1 : 0) : OPEN_P[e.slot.role] || 1)) return shoot(world, out, bx, by, gx, sho);
      // (no more than MID_ANGLE off the line through the middle of goal: from the side of the box too)
      if (gdist >= MID_MIN && gdist <= MID_MAX && blockers <= (gdist < BOX_X ? MID_BLOCK + 1 : MID_BLOCK) && press >= MID_PRESS && Math.abs(by - GOAL_Y) <= MID_ANGLE * Math.abs(gx - bx)) {
        // (arriving at the edge with a clear sight of goal - nobody in the way - he is likelier to go: STRIKE_CLEAR)
        const pk = STRIKE_K * (xg / MID_XG) * clamp((sho - MID_SHO0) / MID_SHO_W, 0, 1.5) * shootK * (STRIKE_ROLE[e.slot.role] || 1) * (blockers === 0 && gdist >= BOX_X ? STRIKE_CLEAR : 1);
        if (rng() < Math.min(STRIKE_MAX, pk)) return shoot(world, out, bx, by, gx, sho);
      }
      // a wide man at the side of the box (more than WIDE_Y m off the middle, WIDE_MAX m out at most):
      // with the cut-back or the cross no better (bestChance), he has a go himself, across the keeper
      if (Math.abs(e.slot.y - 50) >= 25 && gdist <= WIDE_MAX && Math.abs(by - GOAL_Y) > WIDE_Y && blockers <= 1 && press >= MID_PRESS && xg >= WIDE_MIN && xg >= bestChance * WIDE_PASS) {
        const pk = WIDE_K * (xg / MID_XG) * clamp((sho - MID_SHO0) / MID_SHO_W, 0.2, 1.5) * shootK;
        if (rng() < Math.min(STRIKE_MAX, pk)) return shoot(world, out, bx, by, gx, sho);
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
    // (past his man, he keeps going for longer: BEAT_ON m)
    const tired = clamp(1 - (carried - CARRY_FREE - (beaten ? BEAT_ON : 0)) / (CARRY_MAX - CARRY_FREE), 0, 1);
    // (in the final third, or wide in the other half, a good dribbler goes at his man: 1v1 zone)
    const oneVone = depth > W * 0.55 && (depth > (2 * W) / 3 || Math.abs(by - GOAL_Y) > ZONE_WIDE);
    const flair = oneVone ? clamp((dri - TAKE_DRI0) / TAKE_DRI_W, 0, 1.4) : 0;
    const tryIt = tired > 0 && (closeOpp < 0 || rng() < clamp(TRY0 + (dri - 75) / TRY_K + TRY_ZONE * flair, 0.25, 0.9));
    let bestRoom = -Infinity;
    const gNow = hypot(goalX(side) - bx, GOAL_Y - by);
    if (tryIt) {
      for (let k = 0; k < DRIB.length; k++) {
        const x = clamp(bx + dir * DRIB[k][0] * DRIB_LEN, 3, W - 3);
        const y = clamp(by + DRIB[k][1] * DRIB_LEN, 3, H - 3);
        if (hypot(x - bx, y - by) < 2) continue; // (into the corner flag: nowhere to go)
        if (gNow < GOAL_ZONE && hypot(goalX(side) - x, GOAL_Y - y) > gNow + AWAY_MAX) continue;
        let room = 12;
        for (let i = 0; i < nOpp; i++) {
          if (hypot(OX[i] - bx, OY[i] - by) > 16) continue;
          const a = hypot(OX[i] - x, OY[i] - y);
          const mid = hypot(OX[i] - (bx + x) / 2, OY[i] - (by + y) / 2) + 1;
          if (a < room) room = a;
          if (mid < room) room = mid;
        }
        // (in the 1v1 zone, going past his man, he drives at goal, not just up the pitch)
        const sc = room * 1.3 + (x - bx) * dir * 0.55 + rng() * 1.2
          + (oneVone && closeOpp >= 0 ? DRIVE_GOAL * (hypot(goalX(side) - bx, GOAL_Y - by) - hypot(goalX(side) - x, GOAL_Y - y)) : 0);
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
        dScore *= Math.pow(Rules.beatP(world, p, takeOn), TAKE_POW) * TAKE_ON * (1 + TAKE_ZONE * flair);
      } else {
        dScore *= Math.pow(clamp(room / 8, 0.25, 1), caution) * (counter && (dX - bx) * dir > 3 ? CTR_DRIVE : 1); // (driving into space on the counter)
        // (ending short of the final third and not on the counter, a carry that ends with nobody to
        // give it to - no team-mate within ALONE_R m of where it takes him - is worth less: he runs
        // himself out of options)
        if (!counter && (side === 'home' ? dX : W - dX) < ALONE_D) { // (where it ends, as for a pass)
          let near = 99;
          for (let q = lo; q < lo + 11; q++) {
            if (q === p || !world.on[q] || world.entry[q].slot.role === 'GK') continue;
            const dq = hypot(world.px[q] - dX, world.py[q] - dY);
            if (dq < near) near = dq;
          }
          if (near > ALONE_R) dScore *= Math.max(ALONE_MIN, 1 - (near - ALONE_R) * ALONE_K);
        }
      }
    }
    // hold: shield it and wait
    // (not for ever: after HOLD_FREE s on the ball he has to do something with it)
    const hScore = 0.75 * Math.pow(clamp(press / 5, 0.1, 1), caution) * clamp(1 - (world.t - br.gotT - HOLD_FREE) / HOLD_FADE, 0, 1);

    // into touch: closed down near the touchline in his own half, he can put it out for a throw
    // (safety first, worth PUT_V: taken when the pass, the carry and the hold are all worse)
    const lineD = by < GOAL_Y ? by : H - by;
    const tScore = press < PUT_R && lineD < PUT_Y && depth < PUT_D && e.slot.role !== 'GK' ? PUT_V : -1;
    DBG.m = m; DBG.h = hScore; DBG.d = dScore;
    // ---- vision: softmax over scores, temperature from passing ----
    const T = clamp(T0 - (eff(e, 'pas') - 60) / T1, 0.3, 2.2);
    let top = hScore > dScore ? hScore : dScore;
    if (bestScore > top) top = bestScore;
    if (tScore > top) top = tScore;
    // (on differences relative to the best when every option is poor - closed down in his own half,
    // all of them worth little - so that there too the clearly worse choice stays rare, not a coin toss)
    const K = SOFT / (T * (top < CHOICE_REF ? Math.max(top, 1e-3) / CHOICE_REF : 1));
    let sum = Math.exp(K * (hScore - top));
    if (dScore > 0) sum += Math.exp(K * (dScore - top));
    if (tScore > 0) sum += Math.exp(K * (tScore - top));
    for (let i = 0; i < m; i++) sum += Math.exp(K * (CK[PICK[i]] - top));
    let r = rng() * sum;
    for (let i = 0; i < m; i++) {
      const c = PICK[i];
      r -= Math.exp(K * (CK[c] - top));
      if (r <= 0) {
        const len = hypot(CX[c] - bx, CY[c] - by);
        if (CA[c] && inTheirBox(side, CX[c], CY[c]) && !inTheirBox(side, bx, by)) { CX[c] += (gx - CX[c]) * CROSS_LEAD; CY[c] += (GOAL_Y - CY[c]) * 0.1; }
        const loft = CA[c] ? clamp(len / 45, 0.5, 1) : 0;
        // on the ground it should still be moving at ~10 m/s when it gets there
        const speed = CA[c] ? 20 : World.passSpeed(len);
        if ((CX[c] - bx) * dir < -BACK_D) resetTo(world, side, p, CT[c], CX[c], CY[c]);
        br.gave[kS] = p; br.gaveTo[kS] = CT[c]; br.gaveT[kS] = world.t; br.gaveX[kS] = bx;
        return setOut(out, 'pass', CT[c], CX[c], CY[c], speed, loft);
      }
    }
    if (tScore > 0) {
      r -= Math.exp(K * (tScore - top));
      // (struck over the touchline a little up the pitch: their throw, away from his goal)
      if (r <= 0) return setOut(out, 'touch', -1, clamp(bx + dir * PUT_FWD, 2, W - 2), by < GOAL_Y ? -PUT_OVER : H + PUT_OVER, PUT_SPEED, 0);
    }
    if (dScore > 0) {
      r -= Math.exp(K * (dScore - top));
      if (r <= 0) {
        // (pressed and not taking the man on: close control, the ball kept near; in space: at pace)
        const ds = takeOn < 0 && press < CONTROL_R ? controlSpeed(world, p) : World.topSpeed(world, p);
        out = setOut(out, 'dribble', -1, dX, dY, ds, 0);
        out.takeOn = takeOn;
        return out;
      }
    }
    return setOut(out, 'hold', -1, world.px[p], world.py[p], 0, 0);
  }

  // A ball played back from p to q (to land at x, y): q has his moment to go forward again, and the
  // third man - of the midfielders and forwards ahead of where it lands, not p, the one nearest
  // TM_AHEAD m on from it - goes on a run between the lines for him.
  function resetTo(world, side, p, q, x, y) {
    const br = world.brain; const k = side === 'home' ? 0 : 1; const dir = dirOf(side);
    br.rsT[k] = world.t; br.rsTo[k] = q; br.rsFrom[k] = p; br.tm[k] = -1;
    // (the forwards see it go back and get onside: they look again now)
    for (let f = firstOf(side), e = f + 11; f < e; f++) if (world.on[f] && world.entry[f].slot.role === 'FWD') br.nextOff[f] = Math.min(br.nextOff[f], world.t);
    const lo = firstOf(side); const sx = x + dir * TM_AHEAD;
    let best = -1; let bd = Infinity;
    for (let c = lo; c < lo + 11; c++) {
      if (c === p || c === q || !world.on[c] || br.run[c] || br.up[c]) continue;
      const rl = world.entry[c].slot.role;
      if (rl !== 'MID' && rl !== 'FWD') continue;
      if ((world.px[c] - x) * dir < 2) continue;
      const d = hypot(world.px[c] - sx, world.py[c] - y);
      if (d < bd) { bd = d; best = c; }
    }
    if (best >= 0) { br.tm[k] = best; br.tmT[k] = world.t; br.nextOff[best] = Math.min(br.nextOff[best], world.t); }
  }

  // The most open way to clear it, into out {x, y}; false: put it behind for a corner.
  const WAY_L = 5; const WAY_W = 1.3; const WAY_OWN = 6; const WAY_N = 11; const WAY_MATE = 14; const WAY_LEN = 38;
  const CHASED_D = 11; const CHASED_R = 2.2; const CHASED_P = 0.6;
  function clearWay(world, side, bx, by, out, chased = false) {
    const rng = world.rng; const dir = dirOf(side); const lo = firstOf(side); const wing = by < GOAL_Y ? -1 : 1; const own = side === 'home' ? bx : W - bx;
    let best = -Infinity; let shut = true; out.x = bx + dir * 30; out.y = by;
    for (let i = 0; i < WAY_N; i++) {
      const a = (i / (WAY_N - 1)) * 2.6 - 1.1;
      const ux = Math.cos(a) * dir; const uy = Math.sin(a) * wing; const len = WAY_LEN + (rng() - 0.5) * 10;
      let x = bx + ux * len; let y = by + uy * len; let clear = 1;
      for (let k = 0; k < nOpp; k++) {
        const along = (OX[k] - bx) * ux + (OY[k] - by) * uy; if (along < -0.3 || along > WAY_L) continue;
        const off = Math.abs((OX[k] - bx) * uy - (OY[k] - by) * ux) / WAY_W; if (off < clear) clear = off;
      }
      if (clear > 0.6) shut = false;
      if (y < 1 || y > H - 1) { const t = y < 1 ? (1 - by) / uy : (H - 1 - by) / uy; x = bx + ux * t; y = by + uy * t; }
      let near = WAY_MATE; let mx = x; let my = y;
      for (let q = lo; q < lo + 11; q++) {
        if (!world.on[q] || world.entry[q].slot.role === 'GK' || q === world.ball.last) continue;
        const d = hypot(world.px[q] - x, world.py[q] - y); if (d < near) { near = d; mx = world.px[q]; my = world.py[q]; }
      }
      const sc = clear * 3 + (1 - near / WAY_MATE) * 0.8 - Math.abs(a - 0.45) * 0.5 + rng() * 0.4;
      if (sc > best) { best = sc; const g = near < WAY_MATE && clear >= 1 ? 0.6 : 0; out.x = clamp(x + (mx - x) * g, 2, W - 2); out.y = clamp(y + (my - y) * g, -2, H + 2); }
    }
    if (!chased && (!shut || own > WAY_OWN)) return true;
    out.x = side === 'home' ? -3 : W + 3; out.y = by < GOAL_Y ? clamp(by - 4 - rng() * 6, 1, 29) : clamp(by + 4 + rng() * 6, 39, H - 1);
    return false;
  }

  // A clearance or headed clearance meant for (tx, ty) goes towards the team-mate nearest that spot
  // (within CLEAR_R m of it, outfield), up to CLEAR_ERR m off him: a second ball, not empty grass.
  // Into out {x, y}.
  const CLEAR_R = 40; const CLEAR_ERR = 4;
  const CLEAR_LOFT = 1.4; // high, so it comes down near him rather than skidding on
  function clearTo(world, side, tx, ty, out) {
    const lo = firstOf(side);
    let best = -1; let bd = CLEAR_R;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || world.entry[q].slot.role === 'GK' || q === world.ball.last) continue;
      const d = hypot(world.px[q] - tx, world.py[q] - ty);
      if (d < bd) { bd = d; best = q; }
    }
    const rng = world.rng;
    if (best >= 0) { tx = world.px[best] + (rng() - 0.5) * 2 * CLEAR_ERR; ty = world.py[best] + (rng() - 0.5) * 2 * CLEAR_ERR; }
    out.x = clamp(tx, 2, W - 2); out.y = clamp(ty, 2, H - 2);
    return out;
  }

  // m/s: the man on the ball closely pressed keeps it near him
  function controlSpeed(world, p) {
    const depth = p < 11 ? world.ball.x : W - world.ball.x;
    return World.topSpeed(world, p) * (depth > (2 * W) / 3 ? CONTROL_FINAL : CONTROL);
  }
  // m/s: the man on the ball with the defender jockeying him (e2-play engage: within CONTROL_R m and
  // goal side of him, e2-play goalSide) cannot run through him, only probe at this share of his pace
  // until he beats him (a take-on) or passes. Held to the pace it was before the carry itself got
  // quicker - 0.4 / 0.5 of the old 0.68 cap, exactly so at dri 70 (within 2.3 % from dri 60 to 100):
  // the jockey sets it, not the dribbler's legs; the nearest defender still backs off at <= 2.5 m/s.
  const HELD = 0.34; const HELD_FINAL = 0.425;
  function heldSpeed(world, p) {
    const depth = p < 11 ? world.ball.x : W - world.ball.x;
    return World.topSpeed(world, p) * (depth > (2 * W) / 3 ? HELD_FINAL : HELD);
  }

  // A shot from (bx, by): into the side away from the keeper, placed and struck by his shooting.
  // (with an outfield man on him, RUSH_D m or nearer, the shot is snatched: 0 .. 1 as he closes, and
  // Rules.shotOutcome sends it off target more often. Not the keeper: he is the target, not in the way,
  // as for the blockers)
  const RUSH_D = 1.5;
  function shoot(world, out, bx, by, gx, sho) {
    const rng = world.rng;
    const placement = clamp(0.35 + (sho - 70) / 100 + rng() * 0.4, 0, 1);
    let near = 99;
    for (let i = 0; i < nOpp; i++) {
      if (world.entry[OP[i]].slot.role === 'GK') continue;
      const d = hypot(OX[i] - bx, OY[i] - by);
      if (d < near) near = d;
    }
    const rush = clamp((RUSH_D - near) / RUSH_D, 0, 1);
    let gkY = GOAL_Y; let gkX = gx;
    for (let i = 0; i < nOpp; i++) if (world.entry[OP[i]].slot.role === 'GK') { gkX = OX[i]; gkY = OY[i]; }
    // where he stands as seen from the ball, projected onto the goal line: aim at the bigger gap
    const kx = gkX - bx;
    const yk = Math.abs(kx) > 0.3 && (gx - bx) / kx > 0 ? by + ((gkY - by) * (gx - bx)) / kx : gkY;
    let sideY = yk > GOAL_Y ? -1 : yk < GOAL_Y ? 1 : rng() < 0.5 ? -1 : 1;
    // from the side, mostly across him to the far post unless he leaves the near post clearly the
    // bigger gap (AIM_GAP of the time just the bigger gap, as he sees it)
    if (Math.abs(by - GOAL_Y) > 3.66 && rng() >= AIM_GAP) {
      const far = by > GOAL_Y ? -1 : 1;
      sideY = (yk - GOAL_Y) * far > AIM_NEAR ? -far : far;
    }
    out = setOut(out, 'shoot', -1, gx, GOAL_Y + sideY * 3.2 * placement, 22 + (sho - 60) / 5, 0);
    out.placement = placement; out.rush = rush;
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
    // react to the ball changing hands within a moment, otherwise every OFF_T0..OFF_T0 + OFF_T1 s
    if (br.seen[p] !== b.owner) {
      br.seen[p] = b.owner;
      const react = world.t + 0.1 + world.rng() * 0.25;
      if (react < br.nextOff[p]) br.nextOff[p] = react;
    }
    // a runner whose pass did not come turns back at once
    if (br.run[p] && b.owner === br.runFor[p] && world.t > br.runAt[p] + RUN_STALE) br.nextOff[p] = world.t;
    // a defender the man on the ball comes near looks again at once (no more than every NEAR_T s)
    if (world.t < br.nextOff[p] - 1e-9 && b.owner >= 0 && sideOf(b.owner) !== sideOf(p) && world.t - br.nearT[p] >= NEAR_T
      && hypot(world.px[p] - b.x, world.py[p] - b.y) < ZONE_NEAR) { br.nearT[p] = world.t; br.nextOff[p] = world.t; }
    // a forward of the side on the ball reads their line all the time, not only at his decisions: the
    // moment it comes up to within TRACK_M m of him he looks again (drops back level, or re-spins);
    // a run whose passer still has it, overtaken by the line stepping up (beyond it by RUN_OFF m), is
    // bent back along it and started again from onside
    if (world.entry[p].slot.role === 'FWD' && b.owner >= 0 && sideOf(b.owner) === sideOf(p)) {
      const sd = sideOf(p); const ln = Rules.offsideLine(world, sd); const ov = (world.px[p] - ln) * dirOf(sd);
      if (br.run[p] && b.owner === br.runFor[p] && ov > RUN_OFF) { br.run[p] = 0; br.runFor[p] = -1; br.reset[p] = 1; br.nextOff[p] = world.t; }
      else if (!br.run[p] && ov > -TRACK_M && world.t < br.nextOff[p] - 1e-9 && world.t - br.nearT[p] >= TRACK_T) { br.nearT[p] = world.t; br.nextOff[p] = world.t; }
    }
    if (world.t < br.nextOff[p] - 1e-9) return;
    br.nextOff[p] = world.t + OFF_T0 + world.rng() * OFF_T1;
    const side = sideOf(p);
    const ip = possOf(world) === side;
    const ox = world.tx[p]; const oy = world.ty[p]; const wasPos = world.ease[p] > 0;
    if (ip) attack(world, p, side);
    else defend(world, p, side);
    if (!b.live || world.ease[p] <= 0) return;
    const line = !ip && world.entry[p].slot.role === 'DEF';
    // taking up a position: a spot that has barely moved (HOLD_R m) is not a new one - he keeps the
    // one he is going to or standing on, instead of chasing every small shift (a defender in the line
    // keeps only his place across it: the line's depth is the line's)
    // (not a marker with the ball near his goal: he stays goal side of his man, every step)
    const nearGoal = !ip && world.brain.markOf[p] >= 0 && (side === 'home' ? b.x : W - b.x) < DANGER;
    if (wasPos && !nearGoal && hypot(world.tx[p] - ox, world.ty[p] - oy) < HOLD_R) {
      if (!line) world.tx[p] = ox;
      world.ty[p] = oy;
      // (the line may have stepped up since: the spot he keeps is onside too)
      if (ip) { const ln = Rules.offsideLine(world, side); const d = dirOf(side); if ((world.tx[p] - (ln - d)) * d > 0) world.tx[p] = ln - d; }
      return;
    }
    // a new spot, and already in it with the ball in play: a small step (ADJUST m at most) across or
    // up and down, so the shape is not frozen; a defender in the line only across, and with the
    // ball never upfield (a man on the offside line would step past it)
    if (hypot(world.tx[p] - world.px[p], world.ty[p] - world.py[p]) < ADJUST_AT) {
      const a = world.rng() * 2 * Math.PI; const r = ADJUST * world.rng();
      let sx = Math.cos(a) * r;
      if (ip && sx * dirOf(side) > 0) sx = -sx;
      if (!line) world.tx[p] = clamp(world.tx[p] + sx, 1, W - 1);
      world.ty[p] = clamp(world.ty[p] + Math.sin(a) * r, 1, H - 1);
    }
  }

  // In possession the block advances with the ball (by mentality, BOLD): the centre-backs and the
  // holding midfielder stay as rest defence (REST_GAP, HOLD_GAP m behind the ball), full-backs push
  // on to FB_GAP behind it, midfielders arrive at
  // the edge of the box. Moves XY (his base spot) forward only; ballD = the ball's depth (m from
  // his own goal line).
  const REST_GAP = 26; const FB_GAP = 5; const HOLD_GAP = 18;
  const PUSH_RUN = 14; // m: a man this far behind his advancing spot runs up to it
  function pushUp(world, p, side, ballD) {
    const e = world.entry[p];
    const role = e.slot.role;
    if (role !== 'DEF' && role !== 'MID') return;
    const ownGx = side === 'home' ? 0 : W;
    const dir = dirOf(side);
    const bold = boldOf(world, side);
    let d = (XY.x - ownGx) * dir;
    let lim;
    if (role === 'DEF') {
      if (Math.abs(e.slot.y - 50) >= 25) lim = Math.min(ballD - FB_GAP, bold.fb);
      else lim = Math.min(ballD - REST_GAP, bold.cb); // (the centre-backs as a pair)
    } else lim = holder(world, side) === p ? Math.min(ballD - HOLD_GAP, bold.cb + 7) : Math.min(ballD - bold.gap, bold.edge);
    if (lim > d) d = lim;
    XY.x = clamp(ownGx + dir * d, 1, W - 1);
  }
  // the holding midfielder: the deepest midfield slot, the most central of those
  function holder(world, side) {
    const lo = firstOf(side);
    let best = -1; let bk = Infinity;
    for (let q = lo; q < lo + 11; q++) {
      const sl = world.entry[q].slot;
      if (!world.on[q] || sl.role !== 'MID') continue;
      const key = sl.x * 100 + Math.abs(sl.y - 50);
      if (key < bk) { bk = key; best = q; }
    }
    return best;
  }

  const OPEN_CB = 15; const OPEN_FB = 31; const OPEN_MID = 36; const OPEN_W = 2.6;
  function attack(world, p, side) {
    const br = world.brain;
    const b = world.ball;
    const dir = dirOf(side);
    const e = world.entry[p];
    const role = e.slot.role;
    const top = World.topSpeed(world, p);
    homeSpot(world, p, XY, true);
    pushUp(world, p, side, side === 'home' ? b.x : W - b.x);
    if (inHands(world) && role !== 'FWD') {
      const own = side === 'home' ? 0 : W; const wide = Math.abs(e.slot.y - 50) >= 25;
      const least = role === 'DEF' ? (wide ? OPEN_FB : OPEN_CB) : OPEN_MID;
      if ((XY.x - own) * dir < least) XY.x = own + dir * least;
      if (role === 'DEF') XY.y = clamp(GOAL_Y + (XY.y - GOAL_Y) * (wide ? 1.1 : OPEN_W), 4, H - 4);
    }
    let tx = XY.x; let ty = XY.y;
    // (a man who went up for a set piece stays up while it is half cleared and comes back in: in the
    // box for UP_T s, as long as the ball is in the final third)
    const ballDp = side === 'home' ? b.x : W - b.x;
    if (br.up[p] && world.t - br.upT < UP_T && ballDp > UP_D && p !== b.owner) {
      const gx = goalX(side);
      if ((gx - world.px[p]) * dir > UP_X) {
        // (coming back in to UP_X m out: not all onto the one line, each MATE_SEP m off the others' spots)
        // (the band given to spread: pushed out of it he goes the other way, not back onto the same spot)
        spread(world, p, gx - dir * UP_X, clamp(world.py[p], GOAL_Y - UP_Y, GOAL_Y + UP_Y), false, b.owner, MATE_SEP, GOAL_Y - UP_Y, GOAL_Y + UP_Y);
        tx = XY.x; ty = XY.y;
      }
      else {
        // (in already: where he is, MATE_SEP m off the other men's spots)
        spread(world, p, world.px[p], clamp(world.py[p], GOAL_Y - UP_Y, GOAL_Y + UP_Y), false, b.owner, MATE_SEP, GOAL_Y - UP_Y, GOAL_Y + UP_Y);
        tx = XY.x; ty = XY.y;
      }
      world.tx[p] = tx; world.ty[p] = ty; world.want[p] = jogOf(top); world.ease[p] = EASE;
      return;
    }
    let want = jogOf(top); let ease = EASE;
    const line = Rules.offsideLine(world, side);
    const owner = b.owner;
    const mateOwns = owner >= 0 && sideOf(owner) === side;

    // a run in behind lasts while the passer has it or his pass is on its way; if the passer was due
    // and kept it instead (hold, dribble), the run is dead: back onside
    // (a ball from him going back is not the pass for the run either)
    if (br.run[p] && (!(owner === br.runFor[p] || (owner < 0 && b.last === br.runFor[p] && b.vx * dir >= 0))
      || (owner === br.runFor[p] && world.t > br.runAt[p] + RUN_STALE))) {
      if (owner === br.runFor[p]) br.reset[p] = 1;
      br.run[p] = 0; br.runFor[p] = -1;
    }
    // after a dead run: settled once back behind the line and no longer charging on
    if (br.reset[p] && (line - world.px[p]) * dir >= 0.5 && world.vx[p] * dir < 1) br.reset[p] = 0;
    const depth = side === 'home' ? b.x : W - b.x;
    const wideBall = Math.abs(b.y - GOAL_Y) > 18;
    // the third man: on his run between the lines, TM_AHEAD m on from the reset, TM_LINE m short of their line
    const kA = side === 'home' ? 0 : 1;
    if (br.tm[kA] === p && world.t - br.tmT[kA] < TM_T && (mateOwns || owner < 0)) {
      const q = br.rsTo[kA] >= 0 ? br.rsTo[kA] : (owner >= 0 ? owner : -1);
      const rx = q >= 0 ? world.px[q] : b.x; const ry = q >= 0 ? world.py[q] : b.y;
      let mx = rx + dir * TM_AHEAD; if ((mx - (line - dir * TM_LINE)) * dir > 0) mx = line - dir * TM_LINE;
      world.tx[p] = clamp(mx, 1, W - 1); world.ty[p] = clamp(ry + (GOAL_Y - ry) * 0.5, 2, H - 2);
      world.want[p] = top * RUN; world.ease[p] = 0; // (at RUN, not flat out: he is to be found there, not to get in behind)
      br.nextOff[p] = Math.min(br.nextOff[p], world.t + 0.3);
      return;
    }
    // the man on the ball has fewer than SUP_MIN open team-mates: the two best placed come to show
    if (mateOwns && !br.run[p] && supportFor(world, side, owner, p)) {
      supportSpot(world, p, side, owner, line);
      spread(world, p, XY.x, XY.y, false, owner, MATE_SEP);
      if ((XY.x - (line - dir)) * dir > 0) XY.x = line - dir; // (spread may have pushed him past the line: onside)
      world.tx[p] = XY.x; world.ty[p] = XY.y;
      world.want[p] = top * (nearestOpp(world.px[owner], world.py[owner]) < SUP_PRESS ? Math.max(RUN, SUP_V) : SUP_V); world.ease[p] = 0;
      return;
    }

    if (role === 'FWD') {
      // on the last line, ready to go (the moment he has laid it off himself short of the final third,
      // he turns first: TURN_T s where he is, no new run, then he looks again)
      const turning = depth < TURN_D && world.t >= br.onT[p] && world.t - br.onT[p] < TURN_T;
      if (turning) {
        tx = (world.px[p] - tx) * dir < 0 ? world.px[p] : tx;
        if (br.nextOff[p] > br.onT[p] + TURN_T) br.nextOff[p] = br.onT[p] + TURN_T; // (and looks again once turned)
      }
      else {
        // (with the ball just gone back their line steps up: he drops off it further, FWD_DROP m)
        const hold = world.t - br.rsT[side === 'home' ? 0 : 1] < FWD_DROP_T ? FWD_DROP : FWD_HOLD;
        if ((line - hold * dir - tx) * dir > 0) tx = line - hold * dir;
      } // (a stride onside, FWD_HOLD m: with a man between the lines the ball in behind comes more often)
      // a new run only from onside, and not straight on from one that came to nothing
      // (and not the moment he has laid it off himself: he turns first, TURN_T s)
      if (!br.run[p] && !br.reset[p] && mateOwns && depth < W - 22 && (line - world.px[p]) * dir >= 0 && !turning) {
        // break when the passer looks up (his next decision), timed by the striker's reading of it
        loadOpp(world, side);
        const looks = nearestOpp(world.px[owner], world.py[owner]) > 2.5;
        const att = eff(e, 'att');
        const err = (world.rng() - 0.5) * 2 * clamp((95 - att) / 100, 0.05, 0.4) * RUN_ERR;
        const go = br.nextOn[owner] - RUN_LEAD - RUN_EARLY * clamp((90 - att) / 100, 0, 0.4) + err;
        const { run } = boldOf(world, side);
        if (looks && world.t >= go - 1e-9 && (run >= 1 || world.rng() < run)) { br.run[p] = 1; br.runFor[p] = owner; br.runAt[p] = br.nextOn[owner]; }
        else if (looks && go < br.nextOff[p]) br.nextOff[p] = go; // come back to it on time
      }
    }
    // the wide outlet: a full-back goes past (overlap) or inside (underlap) his winger when the winger
    // has it in the other half with a man on him: a 2v1 on the flank
    const flank = (e.slot.y - 50) * (side === 'home' ? 1 : -1); // (> 0: his wing is at pitch y > 34)
    if (!br.run[p] && role === 'DEF' && Math.abs(e.slot.y - 50) >= 30 && mateOwns && tacOf(world, side).mentality !== 'defensive') {
      const oe = world.entry[owner].slot;
      const ox = world.px[owner]; const oy = world.py[owner]; const od = side === 'home' ? ox : W - ox;
      if (wideMan(oe) && (oe.y - 50) * (side === 'home' ? 1 : -1) * flank > 0 && od > OVL_D0 && od < OVL_D1 && (oy - GOAL_Y) * flank > 0) {
        loadOpp(world, side);
        if (nearestOpp(ox, oy) < OVL_ENGAGE) {
          const s = oy > GOAL_Y ? 1 : -1;
          tx = ox + dir * OVL_AHEAD;
          ty = Math.abs(oy - GOAL_Y) < OVL_LINE ? GOAL_Y + s * (H / 2 - OVL_OUT) : GOAL_Y + s * OVL_IN; // (outside him, or inside when he hugs the line)
          if ((tx - (line - dir)) * dir > 0) tx = line - dir;
          world.tx[p] = clamp(tx, 1, W - 1); world.ty[p] = clamp(ty, 1, H - 1); world.want[p] = top * RUN_FAST; world.ease[p] = 0;
          return;
        }
      }
    }
    if (br.run[p]) {
      tx = clamp(line + dir * 12, 6, W - 6);
      ty = clamp(ty + (GOAL_Y - ty) * 0.3, 4, H - 4);
      want = top; ease = 0;
    } else {
      const late = role === 'MID' && mateOwns && depth > LATE_D ? lateMid(world, p, side) : -1;
      // box runs: ball wide in the final third, the striker attacks the near post
      if (depth > (2 * W) / 3 && wideBall && role === 'FWD' && boxRunner(world, p, side, role)) {
        tx = goalX(side) - dir * 6; ty = GOAL_Y + (b.y > GOAL_Y ? 3 : -3); // near post
        want = top * 0.9; ease = 0;
      } else if (late >= 0) {
        // midfielders arrive late: the first into the cut-back zone with the ball wide (to the edge
        // of the box with it central, off the ball's line), the second to the edge of the box
        const gx = goalX(side);
        const away = b.y > GOAL_Y ? -1 : 1;
        if (late === 0 && wideBall) { tx = gx - dir * LATE_CUT; ty = GOAL_Y - away * 2; }
        else if (late === 0 && depth > LATE_IN_D) { tx = gx - dir * LATE_IN; ty = GOAL_Y + away * LATE_OFF; } // (in round the forward)
        else if (late === 0) { tx = gx - dir * LATE_EDGE; ty = GOAL_Y + away * LATE_OFF; }
        else if (late === 2) { tx = gx - dir * (LATE_EDGE - 2); ty = GOAL_Y + away * LATE_WIDE; }
        else if (wideBall && depth > CROSS_D) { tx = gx - dir * LATE_FAR; ty = GOAL_Y + away * 4; } // (into the box for the cross)
        else { tx = gx - dir * (LATE_EDGE + 2); ty = wideBall ? GOAL_Y + away * 3 : GOAL_Y - away * LATE_OFF; }
        want = top * LATE_V; ease = 0;
      } else if (depth > CROSS_D && wideBall && role === 'FWD' && p !== b.owner && farPost(world, p, side)) {
        // the forward furthest from the ball attacks the far post
        tx = goalX(side) - dir * 7; ty = GOAL_Y + (b.y > GOAL_Y ? -5 : 5);
        want = top * RUN; ease = 0;
      } else if (role === 'DEF' && depth > CROSS_D && wideBall && Math.abs(e.slot.y - 50) >= 30 && tacOf(world, side).mentality !== 'defensive'
        && (e.slot.y - 50) * (side === 'home' ? 1 : -1) * (b.y - GOAL_Y) < 0) {
        // the far full-back overlaps on into the box for the cross: beyond the far post
        tx = goalX(side) - dir * FB_FAR; ty = GOAL_Y + (b.y > GOAL_Y ? -FB_FAR_OFF : FB_FAR_OFF);
        want = top * RUN; ease = 0;
      } else if (role === 'FWD' && Math.abs(e.slot.y - 50) >= 25 && depth > W_IN_D && p !== owner) {
        // a wide forward with the ball in the final third: in off his wing, onto the last line in
        // the inside channel (on his side of goal), not out by the touchline
        tx = line - dir; ty = GOAL_Y + ((e.slot.y - 50) * (side === 'home' ? 1 : -1) > 0 ? W_IN : -W_IN);
      } else if (Math.abs(e.slot.y - 50) >= 25 && (e.slot.y - 50) * (side === 'home' ? 1 : -1) * (b.y - GOAL_Y) < 0) {
        // far side: wide for the switch
        ty = ty < GOAL_Y ? 4 : H - 4;
      } else if (mateOwns && wideMan(e.slot) && p !== owner && depth > W / 2 && depth <= W_IN_D) {
        // the winger holds the width on his own flank in the other half: the outlet, out by the touchline
        ty = flank > 0 ? GOAL_Y + (H / 2 - WIDE_HOLD) : GOAL_Y - (H / 2 - WIDE_HOLD);
      } else if (mateOwns && role === 'MID' && depth < STAG_D && p === staggerMan(world, side, owner, 1)) {
        // the staggered shape: one midfielder between the lines, STAG_AHEAD m ahead of the ball and in
        // off its line...
        tx = b.x + dir * STAG_AHEAD; ty = b.y + (GOAL_Y - b.y) * STAG_IN;
        if ((tx - (line - dir * STAG_LINE)) * dir > 0) tx = line - dir * STAG_LINE; // (in front of their back line, not on it)
        support(world, p, side, tx, ty);
        tx = XY.x; ty = XY.y;
      } else if (mateOwns && depth < STAG_D2 && p === staggerMan(world, side, owner, 0)) {
        // ...and an outlet behind it, STAG_BACK m back on the inside diagonal: the reset
        tx = b.x - dir * STAG_BACK; ty = b.y + (GOAL_Y - b.y) * STAG_IN;
        support(world, p, side, tx, ty);
        tx = XY.x; ty = XY.y;
      } else if (mateOwns && role !== 'FWD') {
        // support: if the lane to his spot is shut, slide to the nearby spot the ball can reach
        support(world, p, side, tx, ty);
        tx = XY.x; ty = XY.y;
      }
      // nobody but a runner goes beyond the line
      if ((tx - (line - dir)) * dir > 0) tx = line - dir;
      // on the counter the quick forwards and midfielders (not the holder) break past the ball
      if (role !== 'DEF' && mateOwns && counterOn(world, side) && p !== holder(world, side) && eff(world.entry[p], 'pac') >= CTR_PAC) {
        const bx = b.x + dir * CTR_RUN;
        if ((bx - tx) * dir > 0) tx = (bx - (line - dir)) * dir > 0 ? line - dir : bx; // (onside: the run in behind is the forward's own)
        want = top * RUN_FAST; ease = 0;
      }
      // (taking up a position, not where a team-mate is going: the man on the ball aside, every
      // team-mate's target is kept MATE_SEP m off, still onside. A run into the box goes where it goes)
      if (ease > 0) {
        spread(world, p, tx, ty, false, owner, MATE_SEP);
        tx = XY.x; ty = XY.y;
        if ((tx - (line - dir)) * dir > 0) tx = line - dir;
        // a counter: just won it and his spot is well ahead, he gets up the pitch; far out of
        // position, he runs; otherwise he jogs into it
        const ahead = (tx - world.px[p]) * dir;
        if (world.t - br.possT < COUNTER_T && ahead > COUNTER_D) { want = top * RUN; ease = 0; }
        else if (ahead > PUSH_RUN) { want = top * RUN; ease = 0; } // getting up with the play
        else if (hypot(tx - world.px[p], ty - world.py[p]) > FAR) { want = top * RUN; ease = 0; }
      }
    }
    world.tx[p] = clamp(tx, 1, W - 1);
    world.ty[p] = clamp(ty, 1, H - 1);
    world.want[p] = inHands(world) && want > top * HANDS_V ? top * HANDS_V : want; world.ease[p] = ease;
  }

  // The staggered shape round the man on the ball (owner): kind 0 the outlet behind - the holding
  // midfielder, or with him on the ball the nearer centre-back; kind 1 the man between the lines - of
  // the other midfielders the one nearest the spot. Not the owner, a runner or a man up for a set piece.
  const STAG_D = 70; const STAG_D2 = 88; const STAG_AHEAD = 14; const STAG_BACK = 11; const STAG_IN = 0.35; const STAG_LINE = 6; const FWD_HOLD = 2; const FWD_DROP = 5; const FWD_DROP_T = 4;
  function staggerMan(world, side, owner, kind) {
    const br = world.brain; const lo = firstOf(side); const b = world.ball; const dir = dirOf(side);
    if (kind === 0) {
      const h = holder(world, side);
      if (h >= 0 && h !== owner && !br.run[h] && !br.up[h]) return h;
      let best = -1; let bd = Infinity;
      for (let q = lo; q < lo + 11; q++) {
        if (q === owner || !world.on[q] || br.run[q] || br.up[q]) continue;
        const sl = world.entry[q].slot;
        if (sl.role !== 'DEF' || Math.abs(sl.y - 50) >= 25) continue;
        const d = hypot(world.px[q] - b.x, world.py[q] - b.y);
        if (d < bd) { bd = d; best = q; }
      }
      return best;
    }
    const h = holder(world, side);
    const sx = b.x + dir * STAG_AHEAD; const sy = b.y + (GOAL_Y - b.y) * STAG_IN;
    let best = -1; let bd = Infinity;
    for (let q = lo; q < lo + 11; q++) {
      if (q === owner || q === h || !world.on[q] || br.run[q] || br.up[q] || world.entry[q].slot.role !== 'MID') continue;
      const d = hypot(world.px[q] - sx, world.py[q] - sy);
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  }

  // Support. A man on the ball with fewer than SUP_MIN team-mates within SUP_OPEN m to whom the lane
  // is open (no opponent within SUP_LANE m of it) is short of options: the two nearest team-mates (not
  // the keeper, not a man running in behind, not a forward or a centre-back with the ball in the other half) come
  // to show for it. Worked out once a tick per side (supT); the two are woken at once.
  const SUP_MIN = 2; const SUP_OPEN = 18; const SUP_LANE = 1.5; const SUP_TIGHT = 3; const SUP_D = 70; const SUP_D2 = 88;
  const SUP_EDGE0 = 18; const SUP_EDGE1 = 28; const SUP_EDGE = 0.25; // m from goal, and the score a spot there gets
  const SUP_LAST = 10; const SUP_R0 = 8; const SUP_R1 = 18; // m from the man on the ball: where they show
  const SUP_V = 0.76; const SUP_PRESS = 5; // share of top speed to get there (at least RUN with a man on him)
  const SUP_GAVE = 3; // s: a man who had the ball this recently is not called back to show for it
  const SUP_HOLD = 1.5; // s: once called, the same men keep showing for the same carrier
  const SUP_NEAR = 12; // m: with no team-mate nearer than this he is alone, whatever the lanes
  function laneOpen(world, side, ax, ay, x, y) {
    const lo = side === 'home' ? 11 : 0;
    const dx = x - ax; const dy = y - ay; const L = dx * dx + dy * dy || 1e-9;
    for (let o = lo; o < lo + 11; o++) {
      if (!world.on[o]) continue;
      let t = ((world.px[o] - ax) * dx + (world.py[o] - ay) * dy) / L;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      if (hypot(ax + t * dx - world.px[o], ay + t * dy - world.py[o]) < SUP_LANE) return false;
    }
    return true;
  }
  // Is p one of the two who show for `owner` (side's man on the ball)?
  function supportFor(world, side, owner, p) {
    const br = world.brain; const k = side === 'home' ? 0 : 1;
    if (br.supT[k] !== world.t) {
      const wa = br.supA[k]; const wb = br.supB[k]; const wc = br.supC[k]; // (last tick's: already on their way)
      br.supT[k] = world.t;
      // (hysteresis: once called, the same two keep showing for the same man for SUP_HOLD s)
      if (wa >= 0 && br.supO[k] === owner && world.t - br.supOn[k] < SUP_HOLD) return p === wa || p === wb || p === wc;
      br.supA[k] = -1; br.supB[k] = -1; br.supC[k] = -1;
      const lo = firstOf(side); const ox = world.px[owner]; const oy = world.py[owner];
      // (short of the final third, SUP_D m: in it the late runs, box runs and cut-back zone are the support)
      // (in the final third, up to SUP_D2 m, only a man with nobody near him, and only midfielders and
      // full-backs come: the forwards and centre-backs keep their runs and their posts)
      const od = side === 'home' ? ox : W - ox; const fin = od >= SUP_D;
      if (world.entry[owner].slot.role !== 'GK' && world.ball.live && od < SUP_D2) {
        let open = 0; let near = 99;
        for (let q = lo; q < lo + 11; q++) {
          if (q === owner || !world.on[q]) continue;
          const dq = hypot(world.px[q] - ox, world.py[q] - oy);
          if (world.entry[q].slot.role !== 'GK' && dq < near) near = dq;
          if (dq <= SUP_OPEN && laneOpen(world, side, ox, oy, world.px[q], world.py[q])) open++;
        }
        if (fin ? near > SUP_NEAR : open < SUP_MIN || near > SUP_NEAR) {
          br.supO[k] = owner; br.supOn[k] = world.t;
          const half = (side === 'home' ? ox : W - ox) > W / 2;
          // (the furthest forward up holds the last line wherever the ball is)
          let top = -1; let td = -Infinity;
          for (let q = lo; q < lo + 11; q++) {
            if (!world.on[q] || world.entry[q].slot.role !== 'FWD') continue;
            const d = side === 'home' ? world.px[q] : W - world.px[q];
            if (d > td) { td = d; top = q; }
          }
          let d1 = Infinity; let d2 = Infinity; let d3 = Infinity;
          for (let q = lo; q < lo + 11; q++) {
            if (q === owner || !world.on[q] || br.run[q] || br.up[q]) continue;
            const sl = world.entry[q].slot;
            // (in the other half the forwards keep the last line, and the centre-backs stay as rest defence)
            if (q === top || sl.role === 'GK' || (half && (sl.role === 'FWD' || (sl.role === 'DEF' && Math.abs(sl.y - 50) < 25)))) continue;
            if (sl.role === 'FWD' && (Rules.offsideLine(world, side) - world.px[q]) * dirOf(side) < SUP_LAST) continue; // (nor one on it, SUP_LAST m)
            if (fin && !(sl.role === 'MID' || (sl.role === 'DEF' && Math.abs(sl.y - 50) >= 25))) continue;
            if (fin && hypot(goalX(side) - world.px[q], GOAL_Y - world.py[q]) <= MID_MAX) continue; // (a man at the edge of the box stays there for the lay-off)
            if (world.t >= br.onT[q] && world.t - br.onT[q] < SUP_GAVE) continue; // (the man who just gave it him goes on with his own move)
            const d = hypot(world.px[q] - ox, world.py[q] - oy);
            if (d < d1) { d3 = d2; br.supC[k] = br.supB[k]; d2 = d1; br.supB[k] = br.supA[k]; d1 = d; br.supA[k] = q; }
            else if (d < d2) { d3 = d2; br.supC[k] = br.supB[k]; d2 = d; br.supB[k] = q; } else if (d < d3) { d3 = d; br.supC[k] = q; }
          }
          // (a third with a man right on the ball: SUP_TIGHT m)
          let pd = 99;
          for (let o = lo === 0 ? 11 : 0, e = o + 11; o < e; o++) if (world.on[o]) pd = Math.min(pd, hypot(world.px[o] - ox, world.py[o] - oy));
          if (pd >= SUP_TIGHT) br.supC[k] = -1;
          else if (br.supC[k] >= 0 && br.supC[k] !== p && br.supC[k] !== wa && br.supC[k] !== wb && br.supC[k] !== wc) br.nextOff[br.supC[k]] = Math.min(br.nextOff[br.supC[k]], world.t);
          // (they look now, not at their next decision)
          for (let j = 0; j < 2; j++) {
            const q = j === 0 ? br.supA[k] : br.supB[k];
            if (q >= 0 && q !== p && q !== wa && q !== wb && q !== wc) br.nextOff[q] = Math.min(br.nextOff[q], world.t);
          }
        }
      }
    }
    return p === br.supA[k] || p === br.supB[k] || p === br.supC[k];
  }
  // Into XY: where p shows for the man on the ball: SUP_R0..SUP_R1 m from him, off his line to goal,
  // onside, with the lane open (pitch control: passSafetyXY), not where the other supporter goes, and
  // not far from where p is.
  const SUP_ANG = 10; const SUP_LEAD = 1.5; const SUP_SIDE = 4;
  function supportSpot(world, p, side, owner, line) {
    const br = world.brain; const k = side === 'home' ? 0 : 1; const dir = dirOf(side);
    // (where he will be by the time the supporter gets there, SUP_LEAD s on: a man running with it
    // leaves a spot round where he was behind him)
    const ox = clamp(world.px[owner] + world.vx[owner] * SUP_LEAD, 2, W - 2); const oy = clamp(world.py[owner] + world.vy[owner] * SUP_LEAD, 2, H - 2);
    const other = br.supA[k] === p ? br.supB[k] : br.supA[k]; const third = br.supC[k] === p ? br.supB[k] : br.supC[k];
    loadOpp(world, side);
    let best = -Infinity; XY.x = world.px[p]; XY.y = world.py[p];
    const mid = world.entry[p].slot.role === 'MID';
    for (let r = SUP_R0; r <= SUP_R1 + 0.01; r += (SUP_R1 - SUP_R0) / 2) {
      for (let a = 0; a < SUP_ANG; a++) {
        const ang = (a * 2 * Math.PI) / SUP_ANG + 0.3;
        // (SUP_SIDE m in from the touchline at most: the wide outlet, not a man stood on the line)
        const x = clamp(ox + Math.cos(ang) * r * dir, 2, W - 2); const y = clamp(oy + Math.sin(ang) * r, SUP_SIDE, H - SUP_SIDE);
        if ((x - (line - dir)) * dir > 0) continue; // (onside)
        const fwd = 0.004 * (x - ox) * dir; // (a ball forward rather than back, all else equal)
        const far = 0.006 * hypot(x - world.px[p], y - world.py[p]);
        // (a midfielder in the final third shows at the edge of the box: the lay-off he can hit first time)
        let edge = 0;
        if (mid) { const gd = hypot(goalX(side) - x, GOAL_Y - y); if (gd >= SUP_EDGE0 && gd <= SUP_EDGE1) edge = SUP_EDGE; }
        const o1 = other >= 0 && hypot(x - world.tx[other], y - world.ty[other]) < 8;
        const o3 = third >= 0 && third !== other && hypot(x - world.tx[third], y - world.ty[third]) < 8;
        // (the lane's safety is at most 1: a spot that cannot beat the best even so is not timed)
        if (1 + fwd - far + edge - (o1 ? 0.3 : 0) - (o3 ? 0.3 : 0) + 1e-9 <= best) continue;
        let s = Shape.passSafetyXY(ox, oy, x, y, OX, OY, OS, nOpp, false);
        s += fwd;
        s -= far;
        s += edge;
        if (o1) s -= 0.3;
        if (o3) s -= 0.3;
        if (s > best) { best = s; XY.x = x; XY.y = y; }
      }
    }
  }

  // A winger: a forward 25 or more off the middle of the formation, or a wide midfielder (30 or more).
  const wideMan = (sl) => (sl.role === 'FWD' && Math.abs(sl.y - 50) >= 25) || (sl.role === 'MID' && Math.abs(sl.y - 50) >= 30);
  const WIDE_HOLD = 5; // m in from the touchline: where a winger holds the width
  // overlaps: the winger on the ball OVL_D0..OVL_D1 m up with a man within OVL_ENGAGE m (coming to him:
  // the full-back sets off as the duel starts, so that he is there by the time it is on): the full-back
  // goes OVL_AHEAD m past him, OVL_OUT m in from the line, or OVL_IN m off the middle if the winger
  // hugs the line (more than OVL_LINE m off the middle)
  const OVL_D0 = 50; const OVL_D1 = 92; const OVL_ENGAGE = 6.5; const OVL_AHEAD = 9; const OVL_OUT = 4; const OVL_IN = 15; const OVL_LINE = 26;

  // The far-post man: of the forwards not on the ball, the one furthest across from it.
  const CROSS_D = 82; // m from his own goal line: the ball wide and this far up, crossing position
  function farPost(world, p, side) {
    const lo = firstOf(side);
    let best = -1; let bd = -1;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || q === world.ball.owner || world.entry[q].slot.role !== 'FWD') continue;
      const d = Math.abs(world.py[q] - world.ball.y);
      if (d > bd) { bd = d; best = q; }
    }
    return best === p;
  }

  // Late runs: with the ball LATE_D m or more up, the two midfielders nearest goal (not the holding
  // one, nor the man on the ball) arrive: to LATE_CUT m out (cut-back zone) or to the edge, LATE_EDGE
  // m out and LATE_OFF m across. Returns his rank (0, 1) or -1.
  const LATE_D = 62; const LATE_V = 0.9; const LATE_CUT = 11; const LATE_EDGE = 19; const LATE_OFF = 7; const LATE_FAR = 9; const LATE_WIDE = 13;
  const W_IN_D = 72; const W_IN = 12; // the ball this far up: a wide forward off the ball comes in to W_IN m off centre
  const UP_T = 12; const UP_D = 70; const UP_X = 13; const UP_Y = 12; // (setPieceUp: s, ball m up, box m out and across)
  const LATE_IN_D = 80; const LATE_IN = 13; // the ball central and this far up: the first of them goes into the box, LATE_IN m out
  const FB_FAR = 8; const FB_FAR_OFF = 8; // a cross from the other wing: the far full-back arrives here (m out, m across)
  function lateMid(world, p, side) {
    const lo = firstOf(side);
    const gx = goalX(side);
    const hold = holder(world, side);
    const me = Math.abs(gx - world.px[p]);
    if (p === hold) return -1;
    let rank = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (q === p || q === hold || !world.on[q] || q === world.ball.owner || world.entry[q].slot.role !== 'MID') continue;
      const d = Math.abs(gx - world.px[q]);
      if (d < me || (d === me && q < p)) rank++;
    }
    return rank < boldOf(world, side).late ? rank : -1;
  }

  // The FWD nearest the goal gets the box run.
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

  // The defending block of `side` (worked out once a tick, kept in world.brain): the back line (the
  // defenders' base spots, stepping up together so the block is no longer than BLOCK_LEN behind its
  // furthest man up, never closer than LINE_BALL m behind the ball), and the two men who go to the
  // ball: the presser and the cover, the nearest to it. Midfield and attack do that; a defender only
  // with the ball within DEF_STEP m in front of his line. The presser keeps the job unless another
  // is PRESS_SWAP m nearer. Returns the side's index into the brain's block arrays.
  function block(world, side) {
    const br = world.brain;
    const k = side === 'home' ? 0 : 1;
    if (br.blkT[k] === world.t) return k;
    br.blkT[k] = world.t;
    const b = world.ball;
    const lo = firstOf(side);
    const ownGx = side === 'home' ? 0 : W;
    const dir = dirOf(side);
    let lineD = (defLine(world, side) - ownGx) * dir;
    let front = 0; let dSum = 0; let dN = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || world.entry[q].slot.role === 'GK') continue;
      const d = (world.px[q] - ownGx) * dir;
      if (d > front) front = d;
      if (world.entry[q].slot.role === 'DEF') { dSum += d; dN++; }
    }
    const ballD = (b.x - ownGx) * dir;
    // (and the line forms where the defenders are, LINE_MEET m behind their mean, then drops together)
    const meet = dN ? dSum / dN - LINE_MEET : 0;
    const squeeze = Math.min(Math.max(front - BLOCK_LEN, meet), ballD - LINE_BALL);
    if (squeeze > lineD) lineD = squeeze;
    // (in front of its box the line holds: no deeper than LINE_HOLD m out until the ball is within
    // LINE_GAP m of it, rather than backing off onto its keeper with a forward on its shoulder)
    const hold = Math.min(LINE_HOLD, ballD - LINE_GAP);
    if (hold > lineD) lineD = hold;
    br.lineD[k] = lineD;
    const defIn = ballD < lineD + DEF_STEP || ballD < DANGER; // (near our goal a defender goes too)
    let p1 = -1; let d1 = Infinity; let p2 = -1; let d2 = Infinity;
    const old = br.presser[k];
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || inHands(world)) continue;
      const rq = world.entry[q].slot.role;
      if (rq === 'GK' || (rq === 'DEF' && !defIn)) continue;
      // (on the ball: only a man who can still get goal side of the carrier's path before him goes to
      // him - one he has gone past, or one too far off to get across, holds his place and recovers)
      // (the man already going to him stays on him while he is goal side of him: the look along the
      // path swings with each touch, his place in front of the man does not)
      const onHim = q === old && (world.px[q] - ownGx) * dir <= ballD + 0.5;
      if (b.owner >= 0 && !(br.laneT[q] < Infinity) && !onHim) continue;
      let d = hypot(world.px[q] - b.x, world.py[q] - b.y);
      if (q === old) d -= PRESS_SWAP;
      // (on the ball the man who gets goal side of him soonest goes, the nearer of two as soon)
      // (and the man going already keeps it unless another gets there a whole look-step sooner)
      if (b.owner >= 0) d += LANE_RANK * ((br.laneT[q] < Infinity ? br.laneT[q] : LANE_LAST) - (q === old ? LANE_KEEP : 0));
      if (d < d1) { p2 = p1; d2 = d1; p1 = q; d1 = d; } else if (d < d2) { p2 = q; d2 = d; }
    }
    br.presser[k] = p1; br.cover[k] = p2;
    if (p1 >= 0) unmark(br, p1); // (the men going to the ball leave their marks)
    if (p2 >= 0) unmark(br, p2);
    return k;
  }

  // m/s: the top pace that covers d in t s, speeding up from v0 at acc and then holding it (Infinity if
  // even flat out does not): t = (v - v0) / acc + (d - (v^2 - v0^2) / (2 acc)) / v, for v
  function arriveSpeed(d, v0, acc, t) {
    if (d <= v0 * t) return v0 > 0 ? d / t : 0; // (no need to speed up)
    const k = v0 + acc * t;
    const disc = k * k - v0 * v0 - 2 * acc * d;
    return disc < 0 ? Infinity : k - Math.sqrt(disc);
  }

  const HANDS_OFF = 21; const HANDS_V = 0.6;
  const inHands = (world) => world.hands >= 0 && world.hands === world.ball.owner;
  function defend(world, p, side) {
    const b = world.ball;
    const tac = tacOf(world, side);
    const top = World.topSpeed(world, p);
    const role = world.entry[p].slot.role;
    const ownGx = side === 'home' ? 0 : W;
    const dir = dirOf(side);
    const br = world.brain;
    const k = block(world, side);
    const lineD = br.lineD[k];
    const depthOf = (x) => (x - ownGx) * dir; // m from our goal line
    const line = ownGx + dir * lineD; // pitch x of the back line
    const rank = p === br.presser[k] ? 0 : p === br.cover[k] ? 1 : 99;
    // unit vector from the ball to the middle of our goal
    let gx = ownGx - b.x; let gy = GOAL_Y - b.y;
    const gl = hypot(gx, gy) || 1;
    gx /= gl; gy /= gl;
    const pk = PRESS_DIST[tac.press] != null ? tac.press : 'mid';
    if (rank === 0) {
      const off = PRESS_DIST[pk] * (depthOf(b.x) < DANGER ? boldOf(world, side).stand : 1);
      world.tx[p] = clamp(b.x + gx * off, 1, W - 1);
      world.ty[p] = clamp(b.y + gy * off, 1, H - 1);
      // (on the ball, a man who gets there in time anyway runs at the pace that has him there when he
      // is due - laneT, speeding up from his pace now at his acceleration - not at PRESS_SPEED; one
      // with no time to spare goes at PRESS_SPEED. Close to the man, e2-play jockeys him)
      let want = top * PRESS_SPEED[pk];
      const due = br.laneT[p];
      if (b.owner >= 0 && due > 0 && due < Infinity) {
        const v = arriveSpeed(hypot(world.tx[p] - world.px[p], world.ty[p] - world.py[p]), hypot(world.vx[p], world.vy[p]), World.ACC * world.accK[p], due);
        if (v < want) want = Math.max(v, jogOf(top));
      }
      world.want[p] = want; world.ease[p] = 0;
      return;
    }
    if (rank === 1) {
      // the second man covers behind the first, at a jog unless he is well out of place
      const c = PRESS_DIST[pk] + COVER[pk];
      spread(world, p, b.x + gx * c, b.y + gy * c + (GOAL_Y - b.y) * 0.1, false, -1, depthOf(b.x) < DANGER ? MATE_SEP_DEEP : MATE_SEP);
      const cx = XY.x; const cy = XY.y;
      world.tx[p] = cx; world.ty[p] = cy;
      const far = hypot(cx - world.px[p], cy - world.py[p]) > COVER_FAR;
      world.want[p] = far ? top * RUN : jogOf(top); world.ease[p] = far ? 0 : EASE;
      return;
    }
    // ---- everyone else holds his zone in the block ----
    homeSpot(world, p, XY, false);
    let tx = XY.x; let ty = XY.y;
    if (inHands(world)) {
      const most = W - HANDS_OFF; if (role === 'DEF') tx = line; if (depthOf(tx) > most) tx = ownGx + dir * most;
      spread(world, p, tx, ty, role === 'DEF', -1, MATE_SEP);
      world.tx[p] = XY.x; world.ty[p] = XY.y;
      const near = depthOf(world.px[p]) > most; const away = hypot(XY.x - world.px[p], XY.y - world.py[p]);
      world.want[p] = role === 'DEF' && away > ZONE_RUN ? top * RECOVER : near ? top * RUN : away > ZONE_RUN ? top * HANDS_V : jogOf(top); world.ease[p] = near || role === 'DEF' ? 0 : EASE;
      return;
    }
    // the lines close up on the back line (COMPACT of the distance), the block slides across to the
    // ball side and narrows (BLOCK_Y of the way to the ball)
    if (role === 'DEF') tx = line;
    else {
      tx = line + (tx - line) * COMPACT * boldOf(world, side).close;
      // (a bank in front of the back four, never on it: LINE_SEP m at least - FWD_SEP for the front
      // men - however far the line has stepped up or the block has dropped)
      const sep = role === 'FWD' ? FWD_SEP : LINE_SEP;
      if (depthOf(tx) < lineD + sep) tx = ownGx + dir * (lineD + sep);
    }
    ty += (b.y - ty) * BLOCK_Y; ty = b.y + (ty - b.y) * boldOf(world, side).narrow;
    const zx = tx; const zy = ty;
    // with the ball within DANGER m of our goal everyone marks tight and nobody stands off it
    const danger = depthOf(b.x) < DANGER;
    // an opponent in his zone (ZONE_R m of it): goal side of him, but no more than ZONE_PULL m out
    // of the zone; a defender keeps the line's x unless the man is through (beyond the line)
    // (one man on each opponent: he keeps his man until the man leaves his zone, MARK_KEEP x ZONE_R
    // m from it, or gets the ball; a man another has taken is left to him)
    const olo = side === 'home' ? 11 : 0;
    br.markT[k] = world.t;
    let mk = br.markOf[p];
    if (mk >= 0 && (!world.on[mk] || mk === b.owner || hypot(world.px[mk] - zx, world.py[mk] - zy) > ZONE_R * MARK_KEEP)) { unmark(br, p); mk = -1; }
    if (mk < 0) {
      let md = ZONE_R;
      for (let q = olo; q < olo + 11; q++) {
        if (!world.on[q] || q === b.owner || world.entry[q].slot.role === 'GK') continue;
        const by = br.markBy[q];
        if (by >= 0 && by !== p && world.on[by] && br.markOf[by] === q) continue;
        const d = hypot(world.px[q] - zx, world.py[q] - zy);
        if (d < md) { md = d; mk = q; }
      }
      if (mk >= 0) { br.markOf[p] = mk; br.markBy[mk] = p; }
    }
    if (mk >= 0) {
      const ox = world.px[mk]; const oy = world.py[mk];
      let ux = ownGx - ox; let uy = GOAL_Y - oy;
      const ul = hypot(ux, uy) || 1;
      let vx = b.x - ox; let vy = b.y - oy;
      const vl = hypot(vx, vy) || 1;
      ux = (ux / ul) * 0.7 + (vx / vl) * 0.3; uy = (uy / ul) * 0.7 + (vy / vl) * 0.3;
      const k = (1.5 + vl / 15) / (hypot(ux, uy) || 1);
      const mx = ox + ux * k; const my = oy + uy * k;
      const through = role === 'DEF' && depthOf(ox) < lineD - 1;
      if (through || (danger && role !== 'DEF')) { tx = mx; ty = my; } // tracking a runner in behind; marking near goal
      else {
        let ddx = role === 'DEF' ? 0 : mx - zx; let ddy = my - zy;
        const dl = hypot(ddx, ddy);
        if (dl > ZONE_PULL && !danger) { ddx *= ZONE_PULL / dl; ddy *= ZONE_PULL / dl; }
        tx = zx + ddx; ty = zy + ddy;
      }
    }
    // (the ball is the presser's and the cover's: the rest of midfield and attack keep ZONE_CLEAR m
    // off it; the back line holds)
    if (!danger && role !== 'DEF') {
      const ex = tx - b.x; const ey = ty - b.y;
      const el = hypot(ex, ey);
      if (el < ZONE_CLEAR) {
        if (el > 1e-6) { tx = b.x + (ex / el) * ZONE_CLEAR; ty = b.y + (ey / el) * ZONE_CLEAR; }
        else tx = b.x - dir * ZONE_CLEAR;
      }
    }
    // (not where a team-mate is going: a man in the line keeps its depth and moves along it, MATE_SEP
    // m off the next man, MATE_SEP_DEEP near goal. A man on his man keeps him, in the line or not:
    // only MARK_SEP m off a team-mate's spot, World's own radius between team-mates, so that two on
    // men stood side by side are not on one spot and none is pushed far off his man)
    const inLine = role === 'DEF' && !(mk >= 0 && depthOf(world.px[mk]) < lineD - 1);
    spread(world, p, tx, ty, inLine, -1, mk >= 0 ? MARK_SEP : danger ? MATE_SEP_DEEP : MATE_SEP);
    world.tx[p] = clamp(XY.x, 1, W - 1);
    world.ty[p] = clamp(XY.y, 1, H - 1);
    // recovery: the ball behind him (nearer his goal) in his own third, he sprints back; out of his
    // zone by more than ZONE_RUN m he runs; otherwise he shuffles across with the play
    const behind = (world.px[p] - b.x) * dir > 3 && depthOf(b.x) < W / 3;
    const away = hypot(world.tx[p] - world.px[p], world.ty[p] - world.py[p]);
    // (getting back goal side into the block, or a defender rejoining the line, is urgent)
    const back = depthOf(world.tx[p]) < depthOf(world.px[p]) - 4;
    if (role === 'DEF' && away > LINE_RUN && (world.px[p] - b.x) * dir > 0) { world.want[p] = top; world.ease[p] = 0; } // caught upfield: flat out
    // (and against a counter anyone caught upfield of the ball gets back at once; the back line drops
    // or steps up at RECOVER of his pace, but slides across with the ball at a run - with the carry quicker a
    // flat-out shuffle at every step it takes was most of the time spent above 5.5 m/s)
    else if ((behind && away > 4) || (role === 'DEF' && away > LINE_RUN && Math.abs(depthOf(world.tx[p]) - depthOf(world.px[p])) > LINE_RUN)
      || (away > 4 && (world.px[p] - b.x) * dir > 0 && counterOn(world, side === 'home' ? 'away' : 'home'))) { world.want[p] = top * RECOVER; world.ease[p] = 0; }
    else if (away > (role === 'DEF' ? LINE_RUN : back ? BACK_RUN : ZONE_RUN)
      || (!danger && role !== 'DEF' && away > 1 && hypot(world.px[p] - b.x, world.py[p] - b.y) < ZONE_CLEAR)) { world.want[p] = top * RUN; world.ease[p] = 0; } // (out of the presser's way at once)
    else { world.want[p] = jogOf(top); world.ease[p] = ZONE_EASE; }
  }

  // Into XY: (x, y) moved off any team-mate's target - where he is going, not where he is - to
  // `sep` m from it (two passes): MATE_SEP, or MATE_SEP_DEEP defending near his own goal, where the
  // block is tight. lineOnly: a man in the back line keeps its depth and slides along it. Team-mates
  // converge only on the ball (the presser, the chasers), never on one patch of grass.
  const MATE_SEP = 5; const MARK_SEP = 3; const MATE_SEP_DEEP = 3;
  function spread(world, p, x, y, lineOnly, skip, sep, ylo = 1, yhi = H - 1) {
    const lo = p < 11 ? 0 : 11; const S2 = sep * sep;
    const tx = world.tx; const ty = world.ty;
    for (let it = 0; it < 2; it++) {
      let moved = false;
      for (let q = lo; q < lo + 11; q++) {
        if (q === p || q === skip || !world.on[q]) continue;
        const rx = tx[q]; const ry = ty[q];
        const dx = x - rx; const dy = y - ry;
        const d2 = dx * dx + dy * dy;
        if (d2 >= S2) continue;
        moved = true;
        if (lineOnly) {
          const need = Math.sqrt(S2 - dx * dx);
          const s = dy > 1e-6 ? 1 : dy < -1e-6 ? -1 : world.py[p] >= world.py[q] ? 1 : -1;
          // (into the pitch: off the touchline, the other way)
          let ny = ry + s * need;
          if (ny < ylo || ny > yhi) ny = ry - s * need;
          y = ny;
          continue;
        }
        let ux; let uy;
        if (d2 > 1e-12) { const d = Math.sqrt(d2); ux = dx / d; uy = dy / d; } else {
          // (on the same spot: the way he is from the team-mate, else across the pitch)
          ux = world.px[p] - world.px[q]; uy = world.py[p] - world.py[q];
          const l = Math.sqrt(ux * ux + uy * uy);
          if (l > 1e-6) { ux /= l; uy /= l; } else { ux = 0; uy = p < q ? -1 : 1; }
        }
        x = rx + ux * sep; y = ry + uy * sep;
        if (x < 1 || x > W - 1 || y < ylo || y > yhi) { x = rx - ux * sep; y = ry - uy * sep; } // (not off the pitch, nor out of his band)
      }
      if (!moved) break;
    }
    XY.x = clamp(x, 1, W - 1); XY.y = clamp(y, ylo, yhi);
    return XY;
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
  const CLAIM_D = 8.5; const CLAIM_K = 0.12;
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
      if (ld > -3 && ld < CLAIM_D + (eff(world.entry[p], 'phy') - 75) * CLAIM_K && ly > BOX_Y0 && ly < BOX_Y1) {
        const kx = ld > 0.5 ? lx : gx + dir * 0.5;
        const reach = 0.3 + hypot(kx - world.px[p], ly - world.py[p]) / top;
        if (reach < tl + GK_SLACK + (eff(world.entry[p], 'phy') - 75) * GK_COME) { // a commanding keeper comes for more
          world.tx[p] = kx; world.ty[p] = ly; world.want[p] = top; world.ease[p] = 0;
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
    world.want[p] = far > 1 ? top : top * 0.8; world.ease[p] = 0;
  }

  // A corner or crossed free kick is struck: the men in the box (box[p] >= 0) stay up for it.
  function setPieceUp(world, box) {
    const br = world.brain;
    for (let p = 0; p < 22; p++) br.up[p] = box[p] >= 0 ? 1 : 0;
    br.upT = world.t;
  }

  const api = { DBG, setPieceUp, deadBall, SHOOT_XG, DIRECTNESS, CONTROL_R, controlSpeed, heldSpeed, block, clearTo, clearWay, init, onBall, dueOnBall, offBall, keeper, homeSpot };
  if (isNode) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Brain = api; }
})(typeof window !== 'undefined' ? window : globalThis);
