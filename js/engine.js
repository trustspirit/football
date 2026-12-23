// Engine 2 match flow: a whole match from the spatial world (e2-world), the rules (e2-rules) and the
// players' decisions (e2-brain), ticked at DT = 0.1 s. Emits the old engine's result shape
// ({ events, score, stats, ... } of Sim.simulate) plus a position track (e2-track).
//
//   Engine.create(home, away, seed, tactics, opts) -> match
//   match.advance(untilT) -> events emitted up to sim time untilT (s); Infinity = to the end
//   match.done, match.t, match.events, match.track, match.minuteAt(t), match.result()
//   Engine.simulate(...) = create(...).advance(Infinity) then result()
//
// Every state change happens inside a whole tick, so advancing in any chunks gives the same match.
// Phases: SETUP (dead ball: players walk to their places, the ball is fetched to the spot, then the
// restart is taken), PLAY (open play), CELEB (3 s after a goal, then a kick-off). The clock runs
// HALF_T / 10 s of sim time per half (600 s, 13.3 s a clock minute). Event player references are lineup indices 0..10.
// Open-play mechanics (kicks, shots, pick-ups, tackles) live in e2-play.js; fouls, cards, offside
// and sending-offs in e2-referee.js; free kicks, penalties and box roles in e2-setpiece.js; stamina
// and substitutions in e2-squad.js.
//
// opts: { stamina, bench: { home: [player], away: [player] } } as Sim.simulate, plus a test hook
// forceRed: { pid, t } (sim seconds): from t, pid fouls the next opponent on the ball and is sent
// off (only for tests; the UI never passes it).
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const Shape = isNode ? require('./shape.js') : root.Shape;
  const hypot = Shape.hypot; // (Math.hypot to the bit, without allocating)
  const World = isNode ? require('./e2-world.js') : root.E2.World;
  const Track = isNode ? require('./e2-track.js') : root.E2.Track;
  const Brain = isNode ? require('./e2-brain.js') : root.E2.Brain;
  const Label = isNode ? require('./e2-label.js') : root.E2.Label;
  const Play = isNode ? require('./e2-play.js') : root.E2.Play;
  const Referee = isNode ? require('./e2-referee.js') : root.E2.Referee;
  const Setpiece = isNode ? require('./e2-setpiece.js') : root.E2.Setpiece;
  const Squad = isNode ? require('./e2-squad.js') : root.E2.Squad;

  const W = 105;
  const H = 68;
  const GOAL_Y = H / 2;
  const DT = 0.1;
  const HALF_T = 6000; // ticks per half (600 s of sim time: 10 minutes, 45 on the clock)
  const PLAY_ON_T = Math.round((1.5 * HALF_T) / 45); // ticks: at most 1.5 clock minutes past the added time
  // (or past a corner / attacking free kick taken after it)
  const LATE_MAX_T = 4 * PLAY_ON_T; // ticks past the added time: a guard, nothing more is waited for after it
  const PREP = { throwin: 15, goalkick: 20, corner: 25 }; // ticks of set-up before the restart is taken
  const WASTE_T = 60; // ticks more a side sitting on a late lead may take (gameState)
  const SETUP_MAX = 300; // ticks: a restart taker still not at the ball is put there (setupTick)
  const CELEB_T = 30; // ticks of celebration after a goal
  const PLACE_R = 1; // m: the most a man is put on his kick-off spot by the set-up guard
  const KO_GUARD = 140; const KO_LAST = 300; // ticks: the set-up guard, and its last resort
  const SET_T = 5; // ticks the sides stand lined up before the kick-off whistle
  const MIN_PER_TICK = 45 / HALF_T; // game minutes a tick (stamina)
  const FETCH = 2.5; // m per tick the ball is brought back to a dead-ball spot
  const HAND_R = 6; // m: a ball out of play is put on the spot once the taker is this close to it
  const SETUP_V = 0.7; const SETUP_FAR = 25; const TAKER_V = 0.8; // shares of top speed taking up positions for a kick-off, the taker going to the ball
  const MIND_D = 2.5; // m to the side of the ball the man standing over a free kick waits
  const SETUP = 0; const PLAY = 1; const CELEB = 2;
  const clamp = Sim.clamp;
  const eff = (e, stat) => (stat === 'fk' ? World.effTech(e, stat) : Sim.eff(e, stat)); // (dead-ball technique tires as Rules.eff)
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const idxOf = (p) => (p < 11 ? p : p - 11);
  const other = (s) => (s === 'home' ? 'away' : 'home');
  const dirOf = (s) => (s === 'home' ? 1 : -1);
  const firstOf = (s) => (s === 'home' ? 0 : 11);
  const round1 = (v) => Math.round(v * 10) / 10;
  const SPOT = { d: 0, w: 0 };

  function create(home, away, seed, tactics, opts) {
    opts = opts || {};
    const s = seed >>> 0;
    const tac = {
      home: { ...Sim.TACTIC_DEFAULT, ...(tactics && tactics.home) },
      away: { ...Sim.TACTIC_DEFAULT, ...(tactics && tactics.away) },
    };
    const stamina = !!opts.stamina;
    // the bench is copied (substitutions must not touch the caller's list) and only used with stamina
    const benchOf = (side) => (stamina && opts.bench && opts.bench[side] ? opts.bench[side].filter(Boolean) : []);
    const world = World.create({
      seed: s, stamina,
      home: { lineup: home, tactic: tac.home, bench: benchOf('home') },
      away: { lineup: away, tactic: tac.away, bench: benchOf('away') },
    });
    world.tac = tac;
    world.gs = { home: { shoot: 1, forward: 1, shift: 0, waste: 0 }, away: { shoot: 1, forward: 1, shift: 0, waste: 0 } };
    world.referee = Sim.pickReferee(s);
    world.poss = 'home';
    Brain.init(world);
    const M = {
      world, seed, track: Track.create(), flags: new Uint8Array(22), events: [],
      stats: { home: Sim.newStats(), away: Sim.newStats() }, score: { home: 0, away: 0 },
      n: 0, phase: SETUP, half: 1, done: false,
      k1N: -1, h1N: -1, k2N: -1, kN: -1, // kick-off / half-time ticks; kN = this half's kick-off
      added: false, limitN: -1, lateN: -1, lastAttack: null, blowPending: false, halfSet: 0, halfGoals: 0, halfWaste: 0,
      rs: { type: '', side: 'home', taker: -1, partner: -1, x: 0, y: 0, sx: 0, sy: 0, top: false, n0: 0, setN: -1, target: -1, forced: false },
      fl: { type: Play.NONE, from: -1, to: -1, side: 'home', kind: 'short', fk: false },
      sh: { on: false, shooter: -1, side: 'home', kind: 'shot', x: 0, aimY: 50, xg: 0, assist: null, gk: -1, n0: 0,
        rebound: false, goal: false, save: false, caught: false, woodwork: false, deflected: false, blockBy: -1, over: false, bar: false, reach: true, dive: false },
      shotN: 0, // shots so far
      owed: new Int16Array(2), // goals the pitch added over the draw, owed back per keeper (home, away)
      roll: new Uint8Array(22), // this ball: 0 not tried yet, 1 gets a touch, 2 missed it
      pbx: W / 2, pby: H / 2, pbh: 0, // ball before this tick's step
      rcvP: -1, rcvX: 0, rcvY: 0, // the receiver's meeting point
      laneO: -1, chH: -1, chA: -1, chM: -1, chN: -1, chType: 0, chHT: 0, chAT: 0, chT: 0, // who goes for the loose ball, chosen at tick chN
      dkx: 0, dky: 0, dtx: 0, dty: 0, // keeper's dive: take-off this tick, target
      lp: { side: '', from: -1, to: -1, n: -1, ax: 0, ot: false }, // last completed pass (ax: where the passer stood)
      passY: 0, passFrom: 0, swS: 0, // the pass in flight: where it was played from, the flank it was drawn to
      rbN: -1, rbSide: '', // the last save / woodwork: tick, side that shot
      cel: { side: 'home', scorer: -1, n0: 0 },
      kickN: -1, toAtt: -1, toDef: -1, toN: 0, // take-on in progress
      cmQ: -1, cmO: -1, cmN: 0, // the man committed to winning it (e2-play engage), on whom, until when
      out: { action: 'hold', to: -1, tx: 0, ty: 0, speed: 0, loft: 0, placement: 0, takeOn: -1 },
      OV: new Uint8Array(22), OVP: new Uint8Array(22), // engine steers this player (this tick / last tick)
      KX: new Float64Array(22), KY: new Float64Array(22), // kick-off spots
      BOX: new Int8Array(22), MARK: new Int8Array(22), // corner: box spot of an attacker / man marked
      BX: new Float64Array(5), BY: new Float64Array(5),
      UP: new Int8Array(22), // a long throw: the men in the box it is thrown to (Brain.setPieceUp)
      nextTk: new Int32Array(22), diveN: new Uint8Array(22), diveL: new Uint8Array(22),
      jumpN: new Uint8Array(22), throwN: new Uint8Array(22),
      refX: W / 2, refY: H / 2 + 10, refVX: 0, refVY: 0,
      fk: Setpiece.state(), // the free kick / penalty being set up
      // offside positions when the ball was last played (e2-play markOffside)
      OFF: new Uint8Array(22), OFFX: new Float64Array(22), OFFY: new Float64Array(22), offN: 0, offFrom: -1, offKind: 'short',
      oneTime: -1, // he strikes a worked free kick first time
      fumble: false, // the man the pass was for let it run under his foot (e2-play)
      // a pass deflected off a man (e2-play): the loose ball's kick, the pass's side, passer, receiver, kind, flags
      dfN: -1, dfSide: 'home', dfFrom: -1, dfTo: -1, dfKind: 'short', dfOt: false, dfMis: false,
      penLate: false, // a penalty taken after time was up: blow once it is over
      booked: new Uint8Array(22), downN: new Uint8Array(22),
      ghost: new Uint8Array(22), ghostY: new Float64Array(22), // sent off, walking to the touchline
      sentOff: { home: [], away: [] },
      bench: world.bench, subs: { home: 0, away: 0 },
      subP: new Int8Array([-1, -1]), subIn: [null, null], subN: new Int32Array(2), // a change being made
      forceRed: opts.forceRed ? { pid: opts.forceRed.pid, t: opts.forceRed.t } : null,
      startIds: {
        home: home.map((e) => e.player.id), away: away.map((e) => e.player.id),
        gk: {
          home: Math.max(0, home.findIndex((e) => e.slot.role === 'GK')),
          away: Math.max(0, away.findIndex((e) => e.slot.role === 'GK')),
        },
      },
      res: null,
      emit: null,
    };
    M.emit = (ev) => emit(M, ev);
    M.restart = (type, side, x, y) => startRestart(M, type, side, x, y, false);
    M.onFoul = (f, v) => Referee.foul(M, f, v, false);
    M.onOffside = (q) => Referee.offside(M, q);
    M.busy = (p) => busy(M, p);
    startRestart(M, 'kickoff', 'home', W / 2, GOAL_Y, false);
    for (let p = 0; p < 22; p++) World.place(world, p, M.KX[p], M.KY[p]); // they walk out lined up
    record(M);
    const match = {
      get done() { return M.done; },
      get t() { return M.n / 10; },
      get world() { return M.world; }, // read-only, for tests and debugging
      get restart() { return M.phase === SETUP ? M.rs : null; }, // the dead ball being set up (read-only, tests)
      events: M.events,
      track: M.track,
      advance(untilT) {
        const from = M.events.length;
        const last = untilT === Infinity ? Infinity : Math.floor(untilT * 10 + 1e-6);
        while (!M.done && M.n + 1 <= last) tick(M);
        return M.events.slice(from);
      },
      minuteAt(t) { return minuteAt(M, t); },
      result() { return M.done ? result(M) : null; },
    };
    return match;
  }

  function simulate(home, away, seed, tactics, opts) {
    const m = create(home, away, seed, tactics, opts);
    m.advance(Infinity);
    return m.result();
  }

  function result(M) {
    if (M.res) return M.res;
    const w = M.world;
    M.res = {
      events: M.events, score: M.score, stats: M.stats, seed: M.seed,
      ratings: Sim.rateMatch(M.events, M.startIds, M.score),
      referee: w.referee, form: { ...w.form }, // starters and substitutes
      subs: { ...M.subs }, sentOff: { home: [...M.sentOff.home], away: [...M.sentOff.away] },
      track: M.track,
    };
    return M.res;
  }

  // ---------- clock ----------
  function minuteAt(M, t) {
    const n = Math.round(t * 10);
    let base; let k;
    if (M.k2N >= 0 && n >= M.k2N) { base = 45; k = M.k2N; }
    else if (M.h1N >= 0 && n >= M.h1N) return { minute: 45, plus: 0 };
    else if (M.k1N >= 0) { base = 0; k = M.k1N; }
    else return { minute: 0, plus: 0 };
    let m = base + Math.floor((Math.max(0, n - k) * 45) / HALF_T);
    let plus = 0;
    if (m > base + 45) { plus = m - base - 45; m = base + 45; }
    return { minute: m, plus };
  }

  function emit(M, ev) {
    ev.t = M.n / 10;
    if (ev.minute == null) {
      const c = minuteAt(M, ev.t);
      ev.minute = c.minute;
      if (c.plus) ev.plus = c.plus;
    }
    M.events.push(ev);
    Label.tally(M.stats, ev);
    return ev;
  }

  // Game state, as the old engine: from the 55th minute a side behind pushes on (passes forward
  // and shoots sooner), a side ahead sits on its lead; full effect at 90' and two goals.
  // From the 70th (full effect at 88') it shows in the shape too: the side behind pushes up GS_PUSH m
  // and goes for it harder, the side ahead drops GS_DROP m deeper and takes its time over restarts
  // (waste, 0..1: Engine restarts, Brain on the ball).
  const GS_PUSH = 20; const GS_DROP = 9; const GS_LEVEL = 8;
  function gameState(M) {
    const w = M.world;
    const min = 45 + ((M.n - M.kN) * 45) / HALF_T;
    const end = clamp((min - 70) / 18, 0, 1);
    for (let k = 0; k < 2; k++) {
      const side = k ? 'away' : 'home';
      const diff = M.score[side] - M.score[k ? 'home' : 'away'];
      const goals = Math.min(2, Math.abs(diff));
      const late = clamp((min - 55) / 35, 0, 1) * goals;
      const g = w.gs[side];
      if (diff < 0) {
        g.shoot = 1 + 0.15 * late + 0.15 * end; g.forward = 1 + 0.5 * late + 1.2 * end;
        g.shift = GS_PUSH * end; g.waste = 0;
      } else if (diff > 0) {
        g.shoot = 1 - 0.1 * late; g.forward = 1 - 0.15 * late; // (still breaking on a side committed forward)
        g.shift = -GS_DROP * end * (goals > 1 ? 0.6 : 1); g.waste = end; // (two up, less need to sit deep)
      } else { // (level: both go for the winner in the last minutes)
        const win = clamp((min - 75) / 13, 0, 1);
        g.shoot = 1 + 0.15 * win; g.forward = 1 + 0.4 * win; g.shift = GS_LEVEL * win; g.waste = 0;
      }
    }
  }

  function clock(M) {
    if (M.kN < 0 || M.done) return;
    if (M.half === 2 && M.n % 10 === 0) gameState(M);
    if (!M.added && M.n - M.kN >= HALF_T) {
      // stoppage: a minute, plus more for a stop-start half (restarts and goals) and the clock
      // minutes really wasted at restarts (halfWaste ticks); at most 4 in the first half, 5 in the second
      const wasted = (M.halfWaste * 45) / HALF_T;
      const extra = clamp(1 + Math.floor(M.halfSet / 12 + M.halfGoals * 0.5 + wasted), 1, M.half === 1 ? 4 : 5);
      M.added = true;
      M.limitN = M.kN + HALF_T + Math.ceil((extra * HALF_T) / 45); // the board's minutes in full
      emit(M, { type: 'added', minute: M.half === 1 ? 45 : 90, extra });
    }
    if (M.limitN >= 0 && M.n >= M.limitN) whistle(M);
  }

  // Time is up: blow now, or let the attack in progress in the opposition half finish.
  // A penalty awarded is always taken first, and the whistle goes once the kick is over. A corner or a
  // free kick in the attacking half is taken too, and the attack from it plays out (takeRestart).
  function whistle(M) {
    if (M.done) return;
    if (M.phase === SETUP) { if (M.rs.type !== 'penalty' && !(attackingRestart(M) && M.n < M.limitN + LATE_MAX_T)) blow(M); return; }
    if (M.phase === CELEB) { M.blowPending = true; return; }
    if (M.penLate) { if (!M.sh.on) blow(M); return; }
    const w = M.world; const b = w.ball;
    if (M.n >= Math.max(M.limitN, M.lateN) + PLAY_ON_T) { blow(M); return; }
    if (M.sh.on) return; // a shot on its way
    if (M.lastAttack == null) {
      const att = w.poss === 'home' ? b.x > W / 2 : b.x < W / 2;
      if (!att) { blow(M); return; }
      M.lastAttack = w.poss;
      return;
    }
    const side = M.lastAttack;
    const lost = w.poss !== side || (b.owner >= 0 && sideOf(b.owner) !== side);
    const back = side === 'home' ? b.x <= W / 2 : b.x >= W / 2;
    if (lost || back) blow(M);
  }

  // The restart being set up is a corner, or a free kick in the opposition half.
  function attackingRestart(M) {
    const R = M.rs;
    return R.type === 'corner' || (R.type === 'freekick' && M.fk.d >= 50);
  }

  function blow(M) {
    if (M.half === 1) {
      emit(M, { type: 'half', minute: 45 });
      M.half = 2; M.h1N = M.n; M.kN = -1;
      M.added = false; M.limitN = -1; M.lateN = -1; M.lastAttack = null; M.blowPending = false; M.halfSet = 0; M.halfGoals = 0; M.halfWaste = 0;
      M.penLate = false;
      Squad.halfTime(M);
      startRestart(M, 'kickoff', 'away', W / 2, GOAL_Y, false);
      return;
    }
    emit(M, { type: 'end', score: { ...M.score } });
    M.done = true;
  }

  // ---------- the tick ----------
  function tick(M) {
    const w = M.world;
    M.OV.fill(0);
    if (M.forceRed && M.phase === PLAY) Referee.forceRedTick(M);
    if (M.phase === SETUP) setupTick(M);
    else if (M.phase === CELEB) celebTick(M);
    else Play.tick(M);
    // a player the engine let go of decides again at once
    for (let p = 0; p < 22; p++) {
      if (M.OVP[p] && !M.OV[p]) w.brain.nextOff[p] = w.t;
      M.OVP[p] = M.OV[p];
    }
    World.stepPlayers(w, DT);
    Referee.ghostTick(M);
    if (M.kN >= 0) Squad.tire(M, MIN_PER_TICK, DT);
    M.n++;
    w.t = M.n / 10;
    if (M.phase === PLAY) {
      M.pbx = w.ball.x; M.pby = w.ball.y; M.pbh = w.ball.h; // where the ball starts this step (swept pick-up)
      World.stepBall(w, DT);
      const out = Play.resolve(M);
      if (out) handleOut(M, out);
    } else deadBall(M);
    clock(M);
    record(M);
  }

  function record(M) {
    const w = M.world; const f = M.flags; const b = w.ball;
    f.fill(0);
    if (b.owner >= 0) f[b.owner] |= Track.HAS_BALL;
    for (let p = 0; p < 22; p++) {
      if (M.diveN[p]) { f[p] |= M.diveL[p] ? Track.DIVE_L : Track.DIVE_R; M.diveN[p]--; }
      if (M.jumpN[p]) { f[p] |= Track.JUMP; M.jumpN[p]--; }
      if (M.throwN[p]) { f[p] |= Track.THROW; M.throwN[p]--; }
      if (M.downN[p]) { f[p] |= Track.DOWN; M.downN[p]--; }
      if (M.ghost[p]) f[p] |= Track.LEAVING;
    }
    if (M.phase === CELEB) {
      const s = M.cel.scorer; const lo = firstOf(M.cel.side);
      for (let p = lo; p < lo + 11; p++) {
        if (w.on[p] && hypot(w.px[p] - w.px[s], w.py[p] - w.py[s]) < 6) f[p] |= Track.CELEBRATE;
      }
    }
    refTick(M);
    Track.push(M.track, w, f, M.refX, M.refY);
  }

  // ---------- the referee (cosmetic: he never touches the ball) ----------
  // The diagonal system: he runs the left-wing diagonal, from the corner of the home box at (16.5, 62)
  // to the away box's at (88.5, 6), and stands REF_TRAIL m behind the ball (towards the goal of the
  // side on it) and to the side, REF_D0..REF_D1 m from it, off the lanes from the man on the ball to
  // his REF_LANES nearest team-mates; a ball coming at him (on the ground or below head height,
  // passing within REF_DODGE m in the next second) he steps away from, across its path. He runs at
  // most REF_V m/s, with REF_ACC m/s2 of acceleration (REF_ACC2 to get out of the way).
  const REF_TRAIL = 6; const REF_D0 = 11; const REF_D1 = 16; const REF_LANES = 3; const REF_LANE_W = 3;
  const REF_DODGE = 3; const REF_LOOK = 1.5; const REF_V = 6.5; const REF_ACC = 3; const REF_ACC2 = 8;
  const BOX_D = 16.5; const BOX_HW = 20.16;
  function refTick(M) {
    const w = M.world; const b = w.ball;
    const att = w.poss === 'away' ? -1 : 1;
    // on the diagonal, level with REF_TRAIL m behind the ball
    let tx = clamp(b.x - att * REF_TRAIL, 8, W - 8);
    const yd = 62 - ((tx - 16.5) / (88.5 - 16.5)) * 56;
    let ty = clamp(b.y + clamp(yd - b.y, -REF_D1, REF_D1), 3, H - 3);
    // REF_D0..REF_D1 m from the ball
    let dx = tx - b.x; let dy = ty - b.y; let d = hypot(dx, dy);
    if (d < 1e-6) { dx = -att; dy = 0; d = 1; }
    const want = clamp(d, REF_D0, REF_D1);
    tx = clamp(b.x + (dx / d) * want, 2, W - 2); ty = clamp(b.y + (dy / d) * want, 2, H - 2);
    // out of the penalty boxes, where the crosses and clearances fly: to the nearer edge
    if (Math.abs(ty - GOAL_Y) < BOX_HW + 1 && (tx < BOX_D + 1 || tx > W - BOX_D - 1)) {
      const ex = tx < W / 2 ? BOX_D + 1 - tx : tx - (W - BOX_D - 1); const ey = BOX_HW + 1 - Math.abs(ty - GOAL_Y);
      if (ex < ey) tx = tx < W / 2 ? BOX_D + 1 : W - BOX_D - 1; else ty = GOAL_Y + (ty < GOAL_Y ? -1 : 1) * (BOX_HW + 1);
    }
    // out of the lanes from the man on the ball to his nearest team-mates
    const o = b.owner;
    if (o >= 0) {
      const lo = o < 11 ? 0 : 11; let q1 = -1; let q2 = -1; let q3 = -1; let d1 = Infinity; let d2 = Infinity; let d3 = Infinity;
      for (let q = lo; q < lo + 11; q++) {
        if (q === o || !w.on[q]) continue;
        const dq = hypot(w.px[q] - w.px[o], w.py[q] - w.py[o]);
        if (dq < d1) { d3 = d2; q3 = q2; d2 = d1; q2 = q1; d1 = dq; q1 = q; } else if (dq < d2) { d3 = d2; q3 = q2; d2 = dq; q2 = q; } else if (dq < d3) { d3 = dq; q3 = q; }
      }
      for (let k = 0; k < REF_LANES; k++) {
        const q = k === 0 ? q1 : k === 1 ? q2 : q3;
        if (q < 0) continue;
        const ax = w.px[o]; const ay = w.py[o]; const lx = w.px[q] - ax; const ly = w.py[q] - ay; const ll = lx * lx + ly * ly || 1e-9;
        const u = clamp(((tx - ax) * lx + (ty - ay) * ly) / ll, 0, 1);
        const cx = ax + u * lx; const cy = ay + u * ly; const cd = hypot(tx - cx, ty - cy);
        if (cd < REF_LANE_W) {
          // step off it, to the side he is on (or away from the middle)
          let nx = -ly; let ny = lx; const nl = Math.sqrt(ll);
          nx /= nl; ny /= nl;
          if ((tx - cx) * nx + (ty - cy) * ny < 0) { nx = -nx; ny = -ny; }
          tx = clamp(tx + nx * (REF_LANE_W - cd), 2, W - 2); ty = clamp(ty + ny * (REF_LANE_W - cd), 2, H - 2);
        }
      }
    }
    // a ball coming at him: out of its way, across its path
    let acc = REF_ACC;
    const bvx = b.owner >= 0 ? w.vx[b.owner] : b.vx; const bvy = b.owner >= 0 ? w.vy[b.owner] : b.vy;
    if (hypot(bvx, bvy) > 1 && b.h < 2.5) {
      const ex = b.x + bvx * REF_LOOK; const ey = b.y + bvy * REF_LOOK;
      const lx = ex - b.x; const ly = ey - b.y; const ll = lx * lx + ly * ly;
      const u = clamp(((M.refX - b.x) * lx + (M.refY - b.y) * ly) / ll, 0, 1);
      const cx = b.x + u * lx; const cy = b.y + u * ly; const cd = hypot(M.refX - cx, M.refY - cy);
      if (cd < REF_DODGE) {
        let nx = -ly / Math.sqrt(ll); let ny = lx / Math.sqrt(ll);
        if ((M.refX - cx) * nx + (M.refY - cy) * ny < 0) { nx = -nx; ny = -ny; }
        tx = clamp(M.refX + nx * (REF_DODGE + 1.5), 1, W - 1); ty = clamp(M.refY + ny * (REF_DODGE + 1.5), 1, H - 1);
        if (ty <= 1 || ty >= H - 1) { tx = clamp(M.refX - nx * (REF_DODGE + 1.5), 1, W - 1); ty = clamp(M.refY - ny * (REF_DODGE + 1.5), 1, H - 1); }
        acc = REF_ACC2;
      }
    }
    // run there: easing in, REF_V at most, acceleration-limited
    const gx = tx - M.refX; const gy = ty - M.refY; const gd = hypot(gx, gy);
    const v = Math.min(REF_V, gd * 1.2);
    let vx = gd > 1e-6 ? (gx / gd) * v : 0; let vy = gd > 1e-6 ? (gy / gd) * v : 0;
    let ax = vx - M.refVX; let ay = vy - M.refVY; const al = hypot(ax, ay); const amax = acc * DT;
    if (al > amax) { ax *= amax / al; ay *= amax / al; }
    vx = M.refVX + ax; vy = M.refVY + ay;
    const vl = hypot(vx, vy);
    if (vl > REF_V) { vx *= REF_V / vl; vy *= REF_V / vl; }
    M.refVX = vx; M.refVY = vy;
    M.refX = clamp(M.refX + vx * DT, 0.5, W - 0.5); M.refY = clamp(M.refY + vy * DT, 0.5, H - 0.5);
  }

  // ---------- dead ball ----------
  function startRestart(M, type, side, x, y, top) {
    const w = M.world; const b = w.ball; const R = M.rs;
    R.type = type; R.side = side; R.top = top; R.n0 = M.n; R.setN = -1; R.target = -1; R.forced = false;
    M.phase = SETUP;
    b.owner = -1; b.live = false;
    M.fl.type = Play.NONE; M.sh.on = false; M.toAtt = -1; M.oneTime = -1;
    Brain.deadBall(w); // (no run, reset or third man lives through a dead ball)
    if (M.offN) { M.OFF.fill(0); M.offN = 0; }
    w.poss = side;
    M.BOX.fill(-1); M.MARK.fill(-1);
    M.fk.ROLE.fill(0); M.fk.nWall = 0; M.fk.mate = -1;
    w.group.fill(0); // (a free-kick wall stands shoulder to shoulder until the kick)
    const dir = dirOf(side);
    if (type === 'kickoff') {
      R.x = W / 2; R.y = GOAL_Y;
      kickoffTakers(M, side);
      R.sx = W / 2 - dir * 0.4; R.sy = GOAL_Y;
      kickoffSpots(M, side);
      return;
    }
    M.halfSet++;
    if (type === 'throwin') {
      R.x = clamp(x, 1, W - 1); R.y = y < GOAL_Y ? 0 : H;
      R.taker = Play.nearestOf(w, side, R.x, R.y, false);
      R.sx = R.x; R.sy = y < GOAL_Y ? 0.5 : H - 0.5;
    } else if (type === 'goalkick') {
      R.x = x; R.y = GOAL_Y;
      R.taker = Play.keeperOf(w, side);
      if (R.taker < 0) R.taker = Play.nearestOf(w, side, R.x, R.y, false);
      R.sx = x - dir * 0.6; R.sy = GOAL_Y;
    } else if (type === 'corner') {
      R.x = x > W / 2 ? W - 0.3 : 0.3; R.y = y < GOAL_Y ? 0.3 : H - 0.3;
      R.taker = Play.bestFk(w, side);
      R.sx = x > W / 2 ? W - 0.5 : 0.5; R.sy = y < GOAL_Y ? 0.5 : H - 0.5;
      Setpiece.cornerRoles(M, side);
    } else Setpiece.setup(M, type, side, x, y); // free kick, penalty
    w.lead = R.taker;
    // a change may be made now (stamina option), not of anyone with a part in this restart
    if (type !== 'penalty' && M.half === 2) Squad.trySubs(M, minuteAt(M, M.n / 10).minute, M.busy);
  }

  // In side's own penalty area?
  function inBox(side, x, y) {
    return Math.abs(y - GOAL_Y) < BOX_HW && (side === 'home' ? x < BOX_D : x > W - BOX_D);
  }
  // No opponent of the side taking the goal kick left in its box (or GK_WAIT ticks gone: a man who
  // could not get out in time is no offence)
  const GK_WAIT = 80;
  function boxClear(M) {
    const w = M.world; const R = M.rs; const olo = firstOf(other(R.side));
    for (let q = olo; q < olo + 11; q++) if (w.on[q] && inBox(R.side, w.px[q], w.py[q])) return false;
    return true;
  }

  // The offside line a side holds: its second-last man's x (halfway at the furthest).
  function lineOf(M, side) {
    const w = M.world; const lo = firstOf(side); const dir = dirOf(side); // (side defends the goal behind -dir)
    let a = Infinity; let b2 = Infinity;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q]) continue;
      const d = w.px[q] * dir;
      if (d < a) { b2 = a; a = d; } else if (d < b2) b2 = d;
    }
    return dir * Math.min(b2, dir * W / 2);
  }

  function busy(M, p) {
    return p === M.rs.taker || M.BOX[p] >= 0 || M.MARK[p] >= 0 || M.fk.ROLE[p] !== 0;
  }

  // The kick-off is taken by the most advanced central player; the next one stands by him.
  function kickoffTakers(M, side) {
    const w = M.world; const R = M.rs; const lo = firstOf(side);
    let a = -1; let bp = -1; let sa = -Infinity; let sb = -Infinity;
    for (let p = lo; p < lo + 11; p++) {
      if (!w.on[p] || w.entry[p].slot.role === 'GK') continue;
      const sl = w.entry[p].slot;
      const sc = sl.x - Math.abs(sl.y - 50) * 0.6;
      if (sc > sa) { sb = sa; bp = a; sa = sc; a = p; } else if (sc > sb) { sb = sc; bp = p; }
    }
    R.taker = a >= 0 ? a : lo;
    R.partner = bp >= 0 ? bp : R.taker;
    w.lead = R.taker;
  }

  // Each side in its own half on its shape; the side not kicking off outside the centre circle.
  function kickoffSpots(M, kickSide) {
    const w = M.world; const R = M.rs;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      const side = sideOf(p); const dir = dirOf(side);
      let x; let y;
      if (p === R.taker) { x = R.sx; y = R.sy; }
      else if (p === R.partner) { x = W / 2 - dir * 1.5; y = GOAL_Y + 4; }
      else {
        Shape.shapeSpot(w.entry[p].slot, w.tac[side], 50, 50, side === kickSide, SPOT);
        x = World.pitchX(side, SPOT.d); y = World.pitchY(side, SPOT.w);
        x = side === 'home' ? Math.min(x, W / 2 - 1) : Math.max(x, W / 2 + 1);
        if (side !== kickSide) {
          const dx = x - W / 2; const dy = y - GOAL_Y;
          const d = hypot(dx, dy);
          if (d < 10.5) { x = W / 2 + (dx / d) * 10.5; y = GOAL_Y + (dy / d) * 10.5; }
        }
      }
      M.KX[p] = x; M.KY[p] = y;
    }
    // two spots on top of each other (a striker pushed out of the circle onto a midfielder's spot):
    // the later one stands 3 m to the side, still outside the circle
    for (let pass = 0; pass < 2; pass++) {
      for (let p = 0; p < 22; p++) {
        if (!w.on[p] || p === R.taker) continue;
        for (let q = 0; q < p; q++) {
          if (!w.on[q] || hypot(M.KX[p] - M.KX[q], M.KY[p] - M.KY[q]) >= 2.6) continue;
          M.KY[p] = clamp(M.KY[p] + (M.KY[p] >= M.KY[q] ? 3 : -3), 2, H - 2);
          if (sideOf(p) !== kickSide) {
            const dx = M.KX[p] - W / 2; const dy = M.KY[p] - GOAL_Y;
            const d = hypot(dx, dy);
            if (d < 10.5) { M.KX[p] = W / 2 + (dx / d) * 10.5; M.KY[p] = GOAL_Y + (dy / d) * 10.5; }
          }
        }
      }
    }
  }

  // The Laws for a kick-off: everyone in his own half, the opposition outside the centre circle.
  function lawful(M) {
    const w = M.world; const R = M.rs;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      if (p < 11 ? w.px[p] > W / 2 : w.px[p] < W / 2) return false;
      if (sideOf(p) !== R.side && hypot(w.px[p] - W / 2, w.py[p] - GOAL_Y) < 9.25) return false;
    }
    return true;
  }

  function linedUp(M) {
    const w = M.world; const R = M.rs;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      const home = p < 11;
      if (home ? w.px[p] > W / 2 : w.px[p] < W / 2) return false;
      if (sideOf(p) !== R.side && hypot(w.px[p] - W / 2, w.py[p] - GOAL_Y) < 9.25) return false;
      const d = hypot(w.px[p] - M.KX[p], w.py[p] - M.KY[p]);
      if (d > (p === R.taker ? 0.5 : 8)) return false; // roughly in shape will do
    }
    return true;
  }

  function setupTick(M) {
    const w = M.world; const R = M.rs; const b = w.ball;
    if (R.type === 'kickoff') {
      for (let p = 0; p < 22; p++) {
        if (!w.on[p]) continue;
        // walking into an opponent head on: step round him (home to one side, away to the other)
        let side = 0;
        const olo = p < 11 ? 11 : 0;
        for (let q = olo; q < olo + 11; q++) {
          if (w.on[q] && Math.abs(w.px[q] - w.px[p]) < 2.2 && Math.abs(w.py[q] - w.py[p]) < 2.2) { side = p < 11 ? 3 : -3; break; }
        }
        // (strolling back after a goal; from far off, at half time, he hurries)
        const far = hypot(M.KX[p] - w.px[p], M.KY[p] - w.py[p]) > SETUP_FAR;
        Play.steerTo(M, p, M.KX[p], M.KY[p] + side, World.topSpeed(w, p) * (far ? 1 : SETUP_V));
      }
      const set = hypot(b.x - R.x, b.y - R.y) < 0.05 && linedUp(M);
      if (set) { if (R.setN < 0) R.setN = M.n; } else if (!R.forced) R.setN = -1;
      // guard: nobody can get stuck out of place for ever (in practice they are set in a few seconds).
      // After KO_GUARD ticks (14 s: with SET_T, the whistle by 15 s) the kick-off goes once the Laws
      // are met - everyone in his own half, the opposition outside the centre circle - with a man within a stride (PLACE_R m) of his spot put on it and
      // one further off (a centre-back walking back from the far box after the corner that was scored)
      // left to finish his walk in play: no jumps. Only after KO_LAST ticks (a last resort, not seen
      // in testing) is everyone put on his spot whatever the distance.
      if (R.setN < 0 && M.n - R.n0 > KO_GUARD && hypot(b.x - R.x, b.y - R.y) < 0.05) {
        const last = M.n - R.n0 > KO_LAST;
        if (last || lawful(M)) {
          for (let p = 0; p < 22; p++) if (w.on[p] && (last || hypot(w.px[p] - M.KX[p], w.py[p] - M.KY[p]) <= PLACE_R)) World.place(w, p, M.KX[p], M.KY[p]);
          R.setN = M.n; R.forced = true;
        }
      }
      if (R.setN >= 0 && M.n - R.setN >= SET_T) takeRestart(M);
      return;
    }
    const dir = dirOf(R.side);
    const sp = R.type === 'freekick' || R.type === 'penalty';
    const offL = R.type === 'goalkick' ? lineOf(M, other(R.side)) : 0;
    // a free kick whose taker is still on his way: the nearest team-mate stands over the ball
    let minder = -1;
    if (R.type === 'freekick' && hypot(w.px[R.taker] - R.x, w.py[R.taker] - R.y) > HAND_R) {
      let md = Infinity; const lo = firstOf(R.side);
      for (let q = lo; q < lo + 11; q++) {
        if (!w.on[q] || q === R.taker || M.downN[q] || busy(M, q) || w.entry[q].slot.role === 'GK' || Squad.leaving(M, q)) continue;
        const d = hypot(w.px[q] - R.x, w.py[q] - R.y);
        if (d < md) { md = d; minder = q; }
      }
    }
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      if (Squad.leaving(M, p)) { Squad.walkOff(M, p); continue; }
      if (p === minder) { Play.steerTo(M, p, R.x, R.y + (R.y < GOAL_Y ? MIND_D : -MIND_D), World.topSpeed(w, p) * 0.7); continue; }
      if (M.downN[p]) { Play.steerTo(M, p, w.px[p], w.py[p], 0); continue; } // fouled: down for a moment
      if (p === R.taker) { Play.steerTo(M, p, R.sx, R.sy, World.topSpeed(w, p) * TAKER_V); continue; }
      // corner / crossed free kick: the men in the box and their markers (goal side)
      if (M.BOX[p] >= 0) { Play.steerTo(M, p, M.BX[M.BOX[p]], M.BY[M.BOX[p]], World.topSpeed(w, p) * 0.85); continue; }
      // (a marker takes up his man's box spot goal side: following the man himself, he would shove
      // him back out of the box)
      const a = M.MARK[p];
      if (a >= 0) { const k = M.BOX[a]; Play.steerTo(M, p, M.BX[k] + dir * Setpiece.MARK_D, M.BY[k], World.topSpeed(w, p) * 0.85); continue; }
      if (sp && Setpiece.place(M, p)) continue;
      Brain.offBall(w, p);
      if (R.type === 'freekick') Setpiece.keepAway(M, p);
      else if (R.type === 'goalkick' && sideOf(p) !== R.side && inBox(R.side, w.tx[p], w.ty[p])) {
        // (the Laws: the opposition out of the penalty area until the goal kick is taken)
        Play.steerTo(M, p, R.side === 'home' ? BOX_D + 1.5 : W - BOX_D - 1.5, w.ty[p], World.topSpeed(w, p));
      } else if (R.type === 'goalkick' && sideOf(p) === R.side && (w.tx[p] - offL) * dir > -1) {
        // (nobody is offside from the kick itself, but a long one is flicked on: the forwards wait onside)
        Play.steerTo(M, p, offL - dir * 1.5, w.ty[p], World.topSpeed(w, p) * 0.8);
      }
    }
    // (a side sitting on a lead late on takes its time: up to WASTE_T ticks more)
    const waste = R.type !== 'penalty' && w.gs ? Math.round(w.gs[R.side].waste * WASTE_T) : 0;
    const set = hypot(b.x - R.x, b.y - R.y) < 0.05 && hypot(w.px[R.taker] - R.sx, w.py[R.taker] - R.sy) < 0.8
      && !Squad.pending(M) && (!sp || Setpiece.ready(M)) && (R.type !== 'goalkick' || boxClear(M) || M.n - R.n0 > GK_WAIT);
    const held = M.n - R.n0 - (sp ? M.fk.prep : PREP[R.type]); // ticks past the set-up time
    if (set && held >= waste) { takeRestart(M); return; }
    if (set && held >= 0) M.halfWaste++; // (all set, only the time-wasting holds it: that is time the referee adds on)
    // guard: a taker who cannot get to the ball (hemmed in on the line) is put there after SETUP_MAX
    // ticks (in practice he is there in a few seconds)
    if (M.n - R.n0 > SETUP_MAX && hypot(w.px[R.taker] - R.sx, w.py[R.taker] - R.sy) >= 0.8) World.place(w, R.taker, R.sx, R.sy);
  }

  // A long throw near the corner flag (within LT_D m of the goal line), LT_P of the time by a thrower
  // with the arms for it (phy LT_PHY and over): to one of his side in the box, the best in the air
  // most often, no more than LT_MAX m off. Returns him, or -1 for an ordinary throw.
  const LT_D = 25; const LT_P = 0.6; const LT_PHY = 68; const LT_MAX = 30; const LT_SPEED = 17;
  function longThrowTo(M, t) {
    const w = M.world; const side = sideOf(t); const lo = side === 'home' ? 0 : 11;
    if (eff(w.entry[t], 'phy') < LT_PHY || w.rng() >= LT_P) return -1;
    let sum = 0;
    for (let q = lo; q < lo + 11; q++) {
      M.UP[q] = -1;
      if (!w.on[q] || q === t || w.entry[q].slot.role === 'GK') continue;
      const d = side === 'home' ? W - w.px[q] : w.px[q];
      if (d > 16.5 || Math.abs(w.py[q] - GOAL_Y) > 20.16 || hypot(w.px[q] - w.ball.x, w.py[q] - w.ball.y) > LT_MAX) continue;
      M.UP[q] = 0; sum += Math.pow(eff(w.entry[q], 'phy') / 70, 3);
    }
    for (let q = 11 - lo; q < 11 - lo + 11; q++) M.UP[q] = -1;
    if (sum <= 0) return -1;
    let r = w.rng() * sum;
    for (let q = lo; q < lo + 11; q++) {
      if (M.UP[q] < 0) continue;
      r -= Math.pow(eff(w.entry[q], 'phy') / 70, 3);
      if (r <= 0) return q;
    }
    for (let q = lo + 10; q >= lo; q--) if (M.UP[q] >= 0) return q;
    return -1;
  }

  function takeRestart(M) {
    const w = M.world; const R = M.rs; const b = w.ball; const t = R.taker;
    M.phase = PLAY;
    b.live = true;
    w.poss = R.side;
    w.lead = -1;
    // taken after time was up: the attack from it plays out, then the whistle (whistle())
    if (M.limitN >= 0 && M.n >= M.limitN && attackingRestart(M)) { M.lateN = M.n; M.lastAttack = R.side; }
    switch (R.type) {
      case 'kickoff': {
        if (M.kN < 0) {
          M.kN = M.n;
          if (M.half === 1) M.k1N = M.n; else M.k2N = M.n;
        }
        emit(M, { type: 'kickoff', side: R.side, holder: idxOf(t) });
        const q = R.partner !== t ? R.partner : Play.pickMate(M, t, 3, 30);
        const len = hypot(w.px[q] - b.x, w.py[q] - b.y);
        Play.doPass(M, t, q, w.px[q], w.py[q], Play.groundSpeed(len), 0, null);
        break;
      }
      case 'throwin': {
        emit(M, { type: 'throwin', side: R.side, holder: idxOf(t), x: Math.round(World.frameD(R.side, R.x)), y: Math.round(World.frameW(R.side, R.y)) });
        M.throwN[t] = 5;
        // near the corner flag a long throw goes into the box, to the best in the air there
        const lt = R.x * dirOf(R.side) + (R.side === 'home' ? 0 : W) > W - LT_D ? longThrowTo(M, t) : -1;
        if (lt >= 0) {
          Brain.setPieceUp(w, M.UP);
          Play.doPass(M, t, lt, w.px[lt], w.py[lt], LT_SPEED, 1, 'throw');
          break;
        }
        const q = Play.pickMate(M, t, 4, 25);
        const len = hypot(w.px[q] - b.x, w.py[q] - b.y);
        Play.doPass(M, t, q, w.px[q], w.py[q], clamp(Math.sqrt(2 * World.ROLL_DEC * len + 49), 8, 16), 0.3, 'throw');
        break;
      }
      case 'goalkick': { // (nobody is offside from a goal kick)
        emit(M, { type: 'goalkick', side: R.side, holder: idxOf(t) });
        b.owner = t;
        const q = goalKickShort(M, t);
        if (q >= 0) {
          const len = hypot(w.px[q] - b.x, w.py[q] - b.y);
          Play.doPass(M, t, q, w.px[q], w.py[q], World.passSpeed(len), 0, null, null, true);
        } else longKick(M, t);
        break;
      }
      case 'corner': {
        emit(M, { type: 'corner', side: R.side, holder: idxOf(t), top: R.top });
        const q = Setpiece.boxTarget(M);
        Brain.setPieceUp(w, M.BOX);
        const dir = dirOf(R.side);
        Play.doPass(M, t, q, w.px[q] + dir * 0.5, w.py[q], 20, 1, 'corner', eff(w.entry[t], 'fk'));
        break;
      }
      default: // free kick, penalty
        if (R.type === 'penalty' && M.limitN >= 0 && M.n >= M.limitN) M.penLate = true;
        Setpiece.take(M);
        break;
    }
  }

  // Keeper's long ball up to the most advanced team-mate.
  // A goal kick: played short only when it is on - a centre-back or full-back with room (no opponent
  // within GK_ROOM m) and fewer than GK_PRESS_N opponents within GK_PRESS_R m of the edge of the box -
  // and then in GK_SHORT of such kicks, more for a possession side (GK_STYLE) and a keeper who passes
  // well; a high press is let through less often (GK_HIGH). Otherwise long (longKick).
  const GK_ROOM = 6; const GK_PRESS_R = 15; const GK_PRESS_N = 7; const GK_SHORT = 0.35; const GK_HIGH = 0.5; const GK_REACH = 35;
  const GK_STYLE = { possession: 0.2, balanced: 0, direct: -0.35, counter: -0.15 };
  function goalKickShort(M, t) {
    const w = M.world; const side = sideOf(t); const dir = dirOf(side); const lo = firstOf(side); const olo = firstOf(other(side));
    const ex = (side === 'home' ? 0 : W) + dir * 16.5; // the edge of the box
    let press = 0;
    for (let q = olo; q < olo + 11; q++) if (w.on[q] && hypot(w.px[q] - ex, w.py[q] - GOAL_Y) < GK_PRESS_R) press++;
    let best = -1; let bn = GK_ROOM;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === t || w.entry[q].slot.role !== 'DEF' || hypot(w.px[q] - w.ball.x, w.py[q] - w.ball.y) > GK_REACH) continue;
      let nd = Infinity;
      for (let o = olo; o < olo + 11; o++) if (w.on[o]) nd = Math.min(nd, hypot(w.px[o] - w.px[q], w.py[o] - w.py[q]));
      if (nd > bn) { bn = nd; best = q; }
    }
    if (best < 0) return -1;
    const tac = w.tac[side] || {}; const otac = w.tac[other(side)] || {};
    if (press >= GK_PRESS_N) return -1;
    const p = GK_SHORT + (GK_STYLE[tac.style] || 0) + (eff(w.entry[t], 'pas') - 60) / 100;
    return w.rng() < clamp(p, 0.05, 0.95) * (otac.press === 'high' ? GK_HIGH : 1) ? best : -1;
  }

  // A long kick (goal kick, or a keeper with nothing on): lofted LONG_MIN..LONG_MAX m upfield to the
  // forward or wide man in the middle third who best wins it - strength in the air (phy) and room
  // around him - to be contested where it lands: second balls.
  const LONG_MIN = 50; const LONG_MAX = 60;
  function longKick(M, p) {
    const w = M.world; const side = sideOf(p); const lo = firstOf(side); const olo = firstOf(other(side)); const dir = dirOf(side);
    const b = w.ball;
    let best = -1; let bs = -Infinity; let btx = 0; let bty = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === p) continue;
      const sl = w.entry[q].slot;
      if (sl.role !== 'FWD' && !(sl.role === 'MID' && Math.abs(sl.y - 50) >= 25)) continue;
      const tx = clamp(b.x + clamp((w.px[q] - b.x) * dir, LONG_MIN, LONG_MAX) * dir, 2, W - 2); const ty = clamp(w.py[q], 4, H - 4);
      let nd = 12;
      for (let o = olo; o < olo + 11; o++) if (w.on[o]) nd = Math.min(nd, hypot(w.px[o] - tx, w.py[o] - ty));
      const sc = eff(w.entry[q], 'phy') / 10 + nd - Math.abs(ty - GOAL_Y) * 0.05;
      if (sc > bs) { bs = sc; best = q; btx = tx; bty = ty; }
    }
    if (best < 0) { punt(M, p); return; }
    Play.doPass(M, p, best, btx, bty, 24, 1, null, null, true);
  }

  function punt(M, p) {
    const w = M.world; const side = sideOf(p); const lo = firstOf(side); const dir = dirOf(side);
    let best = -1; let bx = -Infinity;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === p) continue;
      const x = w.px[q] * dir;
      if (x > bx) { bx = x; best = q; }
    }
    Play.doPass(M, p, best, w.px[best], w.py[best], 20, 1, null, null, true);
  }

  function celebTick(M) {
    const w = M.world; const C = M.cel; const s = C.scorer;
    const dir = dirOf(C.side);
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      if (p === s) {
        // off to the corner flag
        Play.steerTo(M, p, (C.side === 'home' ? W : 0) - dir * 4, w.py[s] < GOAL_Y ? 4 : H - 4, World.topSpeed(w, p) * 0.8);
      } else if (sideOf(p) === C.side && w.entry[p].slot.role !== 'GK') {
        Play.steerTo(M, p, w.px[s], w.py[s], World.topSpeed(w, p) * 0.9);
      } else if (p === M.rs.taker) Play.steerTo(M, p, M.rs.sx, M.rs.sy, World.topSpeed(w, p)); // (straight to the ball)
      else Play.steerTo(M, p, M.KX[p], M.KY[p], World.topSpeed(w, p) * 0.7);
    }
    if (M.n - C.n0 >= CELEB_T) {
      if (M.blowPending) { M.phase = SETUP; blow(M); return; }
      startRestart(M, 'kickoff', other(C.side), W / 2, GOAL_Y, false);
    }
  }

  // The ball is fetched to the restart spot (in the net for a second after a goal).
  function deadBall(M) {
    const b = M.world.ball;
    let tx; let ty;
    if (M.phase === CELEB) {
      if (M.n - M.cel.n0 < 10) return;
      tx = W / 2; ty = GOAL_Y;
    } else if (M.rs.type === 'kickoff' && M.rs.taker >= 0 && M.world.on[M.rs.taker]
      && hypot(M.world.px[M.rs.taker] - M.rs.x, M.world.py[M.rs.taker] - M.rs.y) > HAND_R) {
      // the man kicking off brings it to the spot with him
      const tk = M.rs.taker; const w = M.world;
      tx = w.px[tk] + w.fx[tk] * 0.6; ty = w.py[tk] + w.fy[tk] * 0.6;
    } else {
      tx = M.rs.x; ty = M.rs.y;
      // a ball gone out stays with the ball boy until the taker is nearly there (it is not left
      // lying on the pitch with nobody near it)
      const tk = M.rs.taker;
      const out = b.x < 0 || b.x > W || b.y < 0 || b.y > H;
      if (out && M.rs.type !== 'kickoff' && tk >= 0 && M.world.on[tk] && hypot(M.world.px[tk] - tx, M.world.py[tk] - ty) > HAND_R) return;
    }
    const dx = tx - b.x; const dy = ty - b.y;
    const d = hypot(dx, dy);
    if (d <= FETCH) { b.x = tx; b.y = ty; } else { b.x += (dx / d) * FETCH; b.y += (dy / d) * FETCH; }
    b.h = Math.max(0, b.h - 0.5);
    b.vx = 0; b.vy = 0; b.vh = 0;
  }

  function handleOut(M, r) {
    const w = M.world; const b = w.ball; const S = M.sh;
    b.vx = 0; b.vy = 0; b.vh = 0; b.h = 0;
    let type = r.type; let side = r.side;
    if (S.on) {
      S.on = false;
      if (type === 'goal' && side === S.side) { goal(M, Play.shotEvent(M, 'goal')); return; }
      const ev = Play.shotEvent(M, 'miss');
      if (S.over) { ev.over = true; ev.z = Math.max(2.75, Math.round(M.pbh * 100) / 100); } // (as it flew: it rises over the bar)
      if (S.deflected) { ev.deflected = true; ev.by = S.blockBy; } // (by: the man who blocked it)
      emit(M, ev);
    } else if (type === 'goal') {
      // in without a shot: a ball from the scoring side that drifts in counts for its last toucher;
      // off a defender it is turned round the post for a corner (no own goals yet)
      if (b.last >= 0 && sideOf(b.last) === side) {
        const p = b.last;
        S.shooter = p; S.side = side; S.kind = 'shot'; S.rebound = false; S.x = Math.round(World.frameD(side, w.px[p]));
        const yt = side === 'home' ? b.y : H - b.y;
        S.aimY = round1(50 + ((yt - GOAL_Y) * 12) / 3.66); S.xg = 0.05;
        const lp = M.lp;
        S.assist = lp.to === p && lp.side === side && M.n - lp.n <= Play.ASSIST_T ? idxOf(lp.from) : null;
        const ev = Play.shotEvent(M, 'goal');
        ev.drift = true; // (nobody struck it: not a shot from where he stood)
        goal(M, ev);
        return;
      }
      type = 'corner';
    }
    M.fl.type = Play.NONE;
    startRestart(M, type, side, r.x, type === 'corner' ? (b.y < GOAL_Y ? 0 : H) : r.y, b.y < GOAL_Y);
  }

  function goal(M, ev) {
    const w = M.world; const b = w.ball; const side = ev.side;
    M.score[side]++;
    ev.score = { ...M.score };
    emit(M, ev);
    M.halfGoals++;
    M.phase = CELEB;
    M.cel.side = side; M.cel.scorer = M.sh.shooter; M.cel.n0 = M.n;
    b.owner = -1; b.live = false;
    M.fl.type = Play.NONE; M.sh.on = false; M.toAtt = -1;
    M.rs.type = 'kickoff'; M.rs.side = other(side);
    kickoffTakers(M, other(side));
    M.rs.sx = W / 2 - dirOf(other(side)) * 0.4; M.rs.sy = GOAL_Y;
    kickoffSpots(M, other(side));
  }

  const api = { DT, HALF_T, create, simulate };
  if (isNode) module.exports = api;
  else root.Engine = api;
})(typeof window !== 'undefined' ? window : globalThis);
