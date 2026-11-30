// Engine 2 open play: the man on the ball's decision carried out (pass with its aiming error, shot,
// dribble, clearance), the loose ball (who goes for it, who gets it, interceptions, headers), tackles
// and the shot's flight to the save / woodwork / line. Works on the engine's match state M (see
// engine.js); events go out through M.emit. No allocation per tick: scratch lives at module level.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const Shape = isNode ? require('./shape.js') : root.Shape;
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
  const KICKER_OFF = 4; // ticks after his kick before the kicker may touch it again
  const REACH = 1; // m: a player gets a touch on a ball this close...
  const REACH_H = 2; // ...and no higher (a keeper in his box: GK_REACH, GK_REACH_H)
  const GK_REACH = 1.8;
  const GK_REACH_H = 2.8;
  const AIR_TOUCH = 1; // m: a ball higher than this is won in the air
  const TACKLE_R = 1.7; // m from the defender to the ball
  const TACKLE_GAP = 12; // ticks between two tackles by the same man
  const ENGAGE = { high: 6, mid: 4.5, low: 3.5 }; // m: the nearest man steps in to win it
  const ASSIST_T = 100; // ticks: the last pass counts as the assist within 10 s
  const NS = 16; // samples (0.2 s apart) when working out where a player meets a loose ball
  const CHASE_EVERY = 3; // ticks between choosing who goes for a loose ball
  const REACT = 0.15; // s before a player starts moving to a new point
  const ACC = World.ACC; // m/s^2, as World.stepPlayers
  const BRAKE = 0.8 * World.ACC; // he slows down onto his target at 80 % of it
  const MEET_MARGIN = 0.3; // s: the receiver goes to where he is there this much before the ball
  const RECV_TOL = 0.8; // m: his meeting point still lies on the ball's line
  const PASS_LIFE = 80; // ticks: a pass nobody has got to in 8 s is just a loose ball
  const DIVE_T = 0.4; // s before the ball reaches him that the keeper dives
  const DIVE_STEP = 0.7; // m per tick in a dive (7 m/s)
  const DIVE_RANGE = 2.5; // m a dive covers at most
  const HANDS = 1.2; // m: a keeper's save reach from his body
  const NONE = 0; const PASS = 1; const LOOSE = 2; // M.fl.type: nothing / a pass / a loose kick
  const clamp = Sim.clamp;
  const eff = Sim.eff;
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const idxOf = (p) => (p < 11 ? p : p - 11);
  const other = (s) => (s === 'home' ? 'away' : 'home');
  const dirOf = (s) => (s === 'home' ? 1 : -1);
  const firstOf = (s) => (s === 'home' ? 0 : 11);
  const round1 = (v) => Math.round(v * 10) / 10;
  const round2 = (v) => Math.round(v * 100) / 100;
  // ground pass speed: still moving at ~10 m/s when it gets there (as the brain)
  const groundSpeed = (len) => clamp(Math.sqrt(2 * World.ROLL_DEC * len + 100), 11, 24);

  // ---- scratch (shared; nothing survives a call) ----
  const OX = new Float64Array(11); const OY = new Float64Array(11); const OS = new Float64Array(11);
  const CAND = [];
  const KICK = { x0: 0, y0: 0, tx: 0, ty: 0, loft: 0, restart: null };
  const KOPT = { speed: 0, loft: 0 };
  const SHOT = { x: 0, y: 0, speed: 0, placement: 0 };
  const IP = { x: 0, y: 0, ok: false };
  const SEG = { x: 0, y: 0 };

  // ---------- open play ----------
  function playTick(M) {
    const w = M.world; const b = w.ball;
    const o = b.owner;
    if (o >= 0 && Brain.dueOnBall(w, o)) {
      const out = Brain.onBall(w, o, M.out);
      execute(M, o, out);
    }
    // loose ball: one man of each side goes for it (the intended receiver for the passing side)
    let chH = -1; let chA = -1;
    if (b.owner < 0 && !M.sh.on) {
      // who goes for it is looked at again every CHASE_EVERY ticks (and on every new kick)
      if (M.n - M.chN >= CHASE_EVERY || M.chN <= M.kickN || M.chType !== M.fl.type) {
        const recv = M.fl.type === PASS && w.on[M.fl.to] ? M.fl.to : -1;
        M.chH = recv >= 0 && M.fl.side === 'home' ? recv : bestChaser(w, 'home');
        M.chA = recv >= 0 && M.fl.side === 'away' ? recv : bestChaser(w, 'away');
        M.chN = M.n; M.chType = M.fl.type;
      }
      chH = M.chH; chA = M.chA;
    }
    for (let p = 0; p < 22; p++) {
      if (!w.on[p] || p === b.owner) continue;
      if (p === chH || p === chA) {
        if (M.fl.type === PASS && p === M.fl.to) receiverTarget(M, p);
        else { interceptPoint(w, p, 0); steerTo(M, p, IP.x, IP.y, World.topSpeed(w, p)); }
        continue;
      }
      Brain.offBall(w, p);
    }
    if (M.sh.on && M.sh.gk >= 0 && (M.sh.save || M.sh.goal)) keeperToShot(M);
    if (b.owner >= 0) engage(M);
  }

  // The intended receiver goes to a point on the ball's line he reaches MEET_MARGIN s before it,
  // and waits there; the point is kept while it is still on the line and ahead of the ball.
  function receiverTarget(M, p) {
    const w = M.world; const b = w.ball;
    let ok = M.rcvP === p;
    if (ok) {
      const sp = Math.hypot(b.vx, b.vy);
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
      if (!IP.ok || tMeet > tSoon + 0.6) { IP.x = sx; IP.y = sy; }
      M.rcvP = p; M.rcvX = IP.x; M.rcvY = IP.y;
    }
    steerTo(M, p, M.rcvX, M.rcvY, World.topSpeed(w, p));
  }

  function execute(M, o, out) {
    const w = M.world;
    switch (out.action) {
      case 'pass': doPass(M, o, out.to, out.tx, out.ty, out.speed, out.loft, null); break;
      case 'clear': kickLoose(M, o, out.tx, out.ty, out.speed, out.loft); break;
      case 'shoot': doShot(M, o, out.ty, out.speed, out.placement, null); break;
      case 'dribble':
        w.tx[o] = out.tx; w.ty[o] = out.ty; w.want[o] = World.topSpeed(w, o);
        if (out.takeOn >= 0) { M.toAtt = o; M.toDef = out.takeOn; M.toN = M.n; }
        break;
      default: w.tx[o] = w.px[o]; w.ty[o] = w.py[o]; break;
    }
  }

  // A pass to `to` aimed at (tx, ty); the kick goes astray by the passer's skill and the length.
  function doPass(M, p, to, tx, ty, speed, loft, restart, skill) {
    const w = M.world; const b = w.ball; const side = sideOf(p);
    KICK.x0 = b.x; KICK.y0 = b.y; KICK.tx = tx; KICK.ty = ty; KICK.loft = loft; KICK.restart = restart;
    const kind = Label.pass(w, p, to, KICK);
    // HOOK(Task 7): offside is judged here, at the moment of the pass (Rules.isOffside)
    const len = Math.hypot(tx - b.x, ty - b.y);
    const sk = skill != null ? skill : eff(w.entry[p], 'pas');
    const sig = len * (0.02 + Math.max(0, 95 - sk) * 0.0011) + (loft > 0 ? 0.5 : 0.15);
    const u = w.rng() || 1e-9; const v = w.rng();
    const r = Math.min(2.5, Math.sqrt(-2 * Math.log(u))) * sig;
    KOPT.speed = speed; KOPT.loft = loft;
    World.kick(w, p, tx + r * Math.cos(2 * Math.PI * v), ty + r * Math.sin(2 * Math.PI * v), KOPT);
    const fl = M.fl;
    fl.type = PASS; fl.from = p; fl.to = to; fl.side = side; fl.kind = kind;
    M.kickN = M.n; M.toAtt = -1; M.roll.fill(0); M.rcvP = -1;
    M.stats[side].passes++;
    w.poss = side;
    w.brain.nextOff[p] = w.t; // the passer moves on
  }

  function kickLoose(M, p, tx, ty, speed, loft) {
    const w = M.world;
    KOPT.speed = speed; KOPT.loft = loft;
    World.kick(w, p, tx, ty, KOPT);
    M.fl.type = LOOSE; M.fl.side = sideOf(p); M.fl.from = p;
    M.kickN = M.n; M.toAtt = -1; M.roll.fill(0);
    w.brain.nextOff[p] = w.t;
  }

  // Shot at goal: the outcome is drawn now (Rules.shotOutcome), the ball is then sent where that
  // outcome needs it (inside the posts, wide, over, at the woodwork) and the event comes when it
  // gets there. aimY: where the brain aims across the goal; kind: null = by distance.
  function doShot(M, p, aimY, speed, placement, kind) {
    const w = M.world; const b = w.ball; const rng = w.rng;
    const side = sideOf(p); const dir = dirOf(side);
    const gx = side === 'home' ? W : 0;
    const opp = other(side);
    const gk = keeperOf(w, opp);
    const bx = b.x; const by = b.y;
    const olo = firstOf(opp);
    let blockers = 0;
    for (let q = olo; q < olo + 11; q++) {
      if (w.on[q] && w.entry[q].slot.role !== 'GK' && inShotCone(bx, by, gx, w.px[q], w.py[q])) blockers++;
    }
    const xg = Rules.xg(bx, by, blockers);
    SHOT.x = bx; SHOT.y = by; SHOT.speed = speed; SHOT.placement = placement;
    const res = Rules.shotOutcome(w, p, gk, SHOT);
    const S = M.sh;
    S.goal = res.goal || (res.save && gk < 0); S.save = res.save && gk >= 0; S.caught = res.caught;
    S.woodwork = res.woodwork; S.deflected = false; S.over = false; S.bar = false;
    let y = aimY;
    let defl = -1;
    if (S.goal || S.save) y = clamp(y, POST_LO + 0.45, POST_HI - 0.45);
    else if (S.woodwork) {
      S.bar = rng() < 0.35;
      y = S.bar ? clamp(y, POST_LO + 1, POST_HI - 1) : y < GOAL_Y ? POST_LO : POST_HI;
    } else {
      if (res.deflected) {
        let dd = 12;
        for (let q = olo; q < olo + 11; q++) {
          if (!w.on[q] || w.entry[q].slot.role === 'GK') continue;
          const d = Math.hypot(w.px[q] - bx, w.py[q] - by);
          if (d < dd) { dd = d; defl = q; }
        }
      }
      if (defl >= 0) { S.deflected = true; y = rng() < 0.5 ? POST_LO - 1 - rng() * 6 : POST_HI + 1 + rng() * 6; }
      else if (rng() < 0.35) { S.over = true; y = POST_LO + 1 + rng() * 5.3; }
      else y = rng() < 0.5 ? POST_LO - 0.6 - rng() * 3.5 : POST_HI + 0.6 + rng() * 3.5;
    }
    KOPT.speed = speed; KOPT.loft = 0;
    World.kick(w, p, gx + dir * 1.5, y, KOPT);
    if (S.over || S.bar) {
      // rising so that it is over (or on) the bar when it reaches the line
      const tl = Math.abs(gx - bx) / speed;
      const hl = S.bar ? 2.35 : 2.9 + rng() * 1.5;
      b.h = 1e-6; b.vh = (hl + 0.5 * G * tl * tl) / Math.max(tl, 0.05);
    }
    if (defl >= 0) b.last = defl; // off a defender: a corner if it goes out
    // can the keeper get across to it at all? If not, the "save" goes in
    S.reach = true; S.dive = false;
    if (gk >= 0 && (S.goal || S.save)) {
      const tgx = gx + dir * 1.5;
      let kx = w.px[gk];
      if ((kx - bx) * dir < 0.5) kx = gx - dir * 0.5;
      const ycross = by + ((y - by) * (kx - bx)) / (tgx - bx);
      const tb = Math.abs(kx - bx) / speed;
      const run = Math.max(0, tb - DIVE_T - REACT);
      const gTop = World.topSpeed(w, gk);
      const reach = HANDS + Math.min(DIVE_RANGE, (DIVE_STEP / 0.1) * Math.min(tb, DIVE_T)) + runDist(gTop, run);
      S.reach = Math.abs(ycross - w.py[gk]) <= reach;
      if (S.save && !S.reach) { S.save = false; S.goal = true; }
    }
    const dist = Math.hypot(gx - bx, GOAL_Y - by);
    S.on = true; S.shooter = p; S.side = side; S.kind = kind || (dist > 20 ? 'long' : 'shot');
    S.x = Math.round(World.frameD(side, bx));
    const yt = side === 'home' ? y : H - y;
    S.aimY = round1(50 + ((yt - GOAL_Y) * 12) / 3.66);
    S.xg = round2(clamp(xg, 0.01, 0.95));
    const lp = M.lp;
    S.assist = lp.to === p && lp.side === side && M.n - lp.n <= ASSIST_T ? idxOf(lp.from) : null;
    S.gk = gk; S.n0 = M.n;
    M.fl.type = NONE; M.kickN = M.n; M.toAtt = -1; M.roll.fill(0);
    w.poss = side;
  }

  // m covered from standing in t s (reaction already taken off), accelerating to top
  function runDist(top, t) {
    const ta = top / ACC;
    return t < ta ? 0.5 * ACC * t * t : 0.5 * ACC * ta * ta + top * (t - ta);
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
    return ev;
  }

  // The keeper goes across to where the shot will pass him, and dives for it in the last DIVE_T s
  // (a shot that beats him: he dives and comes up short). The dive itself is moved in diveStep.
  function keeperToShot(M) {
    const w = M.world; const b = w.ball; const S = M.sh; const k = S.gk;
    let y = w.py[k];
    let tt = Infinity;
    if (Math.abs(b.vx) > 0.1) {
      tt = (w.px[k] - b.x) / b.vx;
      if (tt > 0) y = b.y + b.vy * tt;
    }
    y = clamp(y, POST_LO - 1, POST_HI + 1);
    if (!S.dive && tt > 0 && tt <= DIVE_T) {
      S.dive = true;
      let dy = y - w.py[k];
      if (S.goal && Math.abs(dy) < HANDS + 0.6) dy = dy >= 0 ? -0.6 : 0.6; // wrong way: beaten
      else if (S.goal) dy -= Math.sign(dy) * (HANDS + 0.4); // short of it
      dy = clamp(dy, -DIVE_RANGE, DIVE_RANGE);
      M.dtx = w.px[k]; M.dty = clamp(w.py[k] + dy, 0.5, H - 0.5);
      M.diveL[k] = dy < 0 ? 1 : 0;
    }
    if (S.dive) {
      M.diveN[k] = 8;
      M.dkx = w.px[k]; M.dky = w.py[k];
      steerTo(M, k, M.dtx, M.dty, World.topSpeed(w, k));
    } else steerTo(M, k, w.px[k], y, World.topSpeed(w, k));
  }

  // After the step: a diving keeper travels DIVE_STEP a tick from where he took off this tick.
  function diveStep(M) {
    const w = M.world; const k = M.sh.gk;
    const dx = M.dtx - M.dkx; const dy = M.dty - M.dky;
    const d = Math.hypot(dx, dy);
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
      const kd = (gx - w.px[k]) * dir;
      // closest the ball came to him on this step (it moves up to 3 m a tick)
      const dk = segDist(M.pbx, M.pby, b.x, b.y, w.px[k], w.py[k]);
      if (dk <= HANDS || toLine <= kd + 0.3) {
        if (dk > HANDS + 0.3) { S.save = false; S.goal = true; return; } // he misjudged it: in it goes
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
          const out = Math.abs(b.y - GOAL_Y) > 1.5 && rng() < 0.35;
          const sy = b.y < GOAL_Y ? -1 : 1;
          if (out) { b.vx = dir * (2 + rng() * 2); b.vy = sy * (5 + rng() * 4); }
          else { b.vx = -dir * (3 + rng() * 5); b.vy = sy * (3 + rng() * 7); }
          b.h = Math.max(b.h, 0.3); b.vh = 2 + rng() * 2;
          b.last = k; b.owner = -1;
          M.fl.type = LOOSE; M.fl.side = sideOf(k); M.fl.from = k; M.kickN = M.n; M.roll.fill(0);
        }
        return;
      }
    } else if (S.woodwork && toLine <= 0.15) {
      S.on = false;
      const ev = shotEvent(M, 'miss');
      ev.woodwork = S.bar ? 'bar' : 'post';
      M.emit(ev);
      b.vx = -b.vx * 0.5; b.vy = b.vy * 0.5 + (rng() - 0.5) * 6;
      if (S.bar) b.vh = -Math.abs(b.vh) * 0.3;
      b.x = gx - dir * 0.2;
      M.fl.type = LOOSE; M.fl.side = S.side; M.fl.from = S.shooter; M.kickN = M.n - KICKER_OFF; M.roll.fill(0);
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
    if (M.fl.type === PASS && (M.n - M.kickN > PASS_LIFE || (M.n - M.kickN > 25 && Math.hypot(b.vx, b.vy) < 0.2))) {
      M.fl.type = LOOSE; // nobody got to it: a loose ball, not a pass any more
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
    const lowH = b.h < M.pbh ? b.h : M.pbh; // lowest it was on this step
    const air = lowH > AIR_TOUCH;
    const speed = Math.hypot(b.vx, b.vy);
    CAND.length = 0;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      if (p === b.last && M.n - M.kickN < KICKER_OFF) continue;
      const gkBox = w.entry[p].slot.role === 'GK' && inOwnBox(w, p);
      if (lowH > (gkBox ? GK_REACH_H : REACH_H)) continue;
      // swept: the closest the ball came to him on its way this tick
      if (segDist(M.pbx, M.pby, b.x, b.y, w.px[p], w.py[p]) > (gkBox ? GK_REACH : REACH)) continue;
      if (M.roll[p] === 2) continue; // already missed this ball
      if (M.roll[p] === 1) { CAND.push(p); continue; }
      let pr = 1;
      if (!air) {
        if (fl.type === PASS && p !== fl.to) {
          if (sideOf(p) !== fl.side) {
            pr = gkBox ? 0.95 : clamp(0.55 + (eff(w.entry[p], 'def') - 70) / 100 - Math.max(0, speed - 8) * 0.04, 0.15, 0.9);
          } else pr = 0.8;
        } else if (fl.type !== PASS && speed > 12) pr = 0.7;
      }
      // one try per ball and player: a man who missed it does not get another go next tick
      if (pr < 1 && rng() >= pr) { M.roll[p] = 2; continue; }
      M.roll[p] = 1;
      CAND.push(p);
    }
    if (!CAND.length) return;
    const win = CAND.length === 1 ? CAND[0] : Rules.contest(w, CAND, air ? 'air' : 'ground');
    if (air) for (let i = 0; i < CAND.length; i++) M.jumpN[CAND[i]] = 6;
    // he takes it where it reached him on its way
    segDist(M.pbx, M.pby, b.x, b.y, w.px[win], w.py[win]);
    b.x = SEG.x; b.y = SEG.y;
    gain(M, win, air);
  }

  // p has the ball: the pass / interception event, then a header at goal or clear if it came in the air.
  function gain(M, p, air) {
    const w = M.world; const b = w.ball; const fl = M.fl;
    const side = sideOf(p);
    if (fl.type === PASS) {
      if (side === fl.side) {
        // `to` is the player who actually took it (nearly always the intended one): the ratings' key
        // pass and assist follow the real receiver. An interception names the intended one in `to`.
        M.emit({ type: 'pass', kind: fl.kind, side, from: idxOf(fl.from), to: idxOf(p) });
        M.lp.side = side; M.lp.from = fl.from; M.lp.to = p; M.lp.n = M.n;
      } else {
        M.emit({ type: 'intercept', kind: fl.kind, side: fl.side, from: idxOf(fl.from), to: idxOf(fl.to), by: idxOf(p) });
      }
    }
    fl.type = NONE; M.rcvP = -1;
    b.owner = p; b.last = p; b.h = 0; b.vh = 0;
    const dx = b.x - w.px[p]; const dy = b.y - w.py[p];
    const d = Math.hypot(dx, dy);
    if (d > 0.05) { w.fx[p] = dx / d; w.fy[p] = dy / d; }
    // it stays where he touched it (no more than 1.4 m off him); the next step brings it to his feet
    const k = d > 1.4 ? 1.4 : d;
    b.x = w.px[p] + w.fx[p] * k; b.y = w.py[p] + w.fy[p] * k;
    b.vx = w.vx[p]; b.vy = w.vy[p];
    w.tx[p] = w.px[p]; w.ty[p] = w.py[p];
    w.poss = side;
    M.toAtt = -1;
    if (!air || w.entry[p].slot.role === 'GK') return;
    const dir = dirOf(side);
    const depth = side === 'home' ? b.x : W - b.x;
    const inBox = depth > W - 16.5 && b.y > 13.84 && b.y < 54.16;
    if (inBox && Rules.xg(b.x, b.y, 0) >= 0.04) {
      // met first time: a header at goal
      const e = w.entry[p];
      const placement = clamp(0.3 + (eff(e, 'sho') - 70) / 120 + w.rng() * 0.4, 0, 1);
      const aim = GOAL_Y + (w.rng() < 0.5 ? -1 : 1) * 3.2 * placement;
      doShot(M, p, aim, 13 + eff(e, 'phy') / 12, placement, 'header');
    } else if (depth < 35) {
      // a defender heads it away; close to his own line it may go behind
      const gx = side === 'home' ? 0 : W;
      if (depth < 10 && w.rng() < 0.2) kickLoose(M, p, gx - dir * 3, b.y < GOAL_Y ? b.y - 8 : b.y + 8, 9, 0);
      else kickLoose(M, p, b.x + dir * 22, b.y + (w.rng() - 0.5) * 20, 16, 0.6);
    }
  }

  // The man on the ball against a defender who gets to it.
  function tackleTick(M) {
    const w = M.world; const b = w.ball; const o = b.owner;
    const side = sideOf(o); const dir = dirOf(side);
    if (w.entry[o].slot.role === 'GK' && inOwnBox(w, o)) return; // in his hands
    if (M.toAtt === o) {
      const d = M.toDef;
      if (!w.on[d] || M.n - M.toN > 30) M.toAtt = -1;
      else if ((w.px[d] - w.px[o]) * dir < -0.5) {
        M.emit({ type: 'dribble', side, from: idxOf(o), by: idxOf(d), ok: true });
        M.toAtt = -1;
      }
    }
    const olo = firstOf(other(side));
    let best = -1; let bd = TACKLE_R;
    for (let q = olo; q < olo + 11; q++) {
      if (!w.on[q] || M.n < M.nextTk[q]) continue;
      if (w.entry[q].slot.role === 'GK' && !inOwnBox(w, q)) continue;
      const d = Math.hypot(w.px[q] - b.x, w.py[q] - b.y);
      if (d < bd) { bd = d; best = q; }
    }
    if (best < 0) return;
    M.nextTk[best] = M.n + TACKLE_GAP;
    const r = Rules.tackle(w, best, o);
    const won = r.won; const foul = r.foul;
    if (foul && onFoul(M, best, o)) return;
    if (!won) return; // he rode it (a take-on is credited once he is past)
    M.emit({ type: 'dribble', side, from: idxOf(o), by: idxOf(best), ok: false });
    M.nextTk[o] = M.n + 8;
    gain(M, best, false);
  }

  // HOOK(Task 7): fouls, cards, free kicks and penalties. Until then a foul is waved on: the man on
  // the ball keeps it. Returns true when the foul was given (play stops).
  function onFoul() { return false; }

  // The nearest opponent steps in to win the ball (closer the higher his side presses).
  function engage(M) {
    const w = M.world; const b = w.ball; const o = b.owner;
    const opp = other(sideOf(o)); const olo = firstOf(opp);
    const press = w.tac[opp].press;
    const reach = ENGAGE[press] != null ? ENGAGE[press] : ENGAGE.mid;
    let best = -1; let bd = reach;
    for (let q = olo; q < olo + 11; q++) {
      if (!w.on[q]) continue;
      if (w.entry[q].slot.role === 'GK' && !inOwnBox(w, q)) continue;
      const d = Math.hypot(w.px[q] - b.x, w.py[q] - b.y);
      if (d < bd || (q === M.toDef && M.toAtt === o)) { if (d < bd) bd = d; best = q; }
    }
    if (best < 0) return;
    steerTo(M, best, b.x + w.vx[o] * 0.3, b.y + w.vy[o] * 0.3, World.topSpeed(w, best) * 0.95);
  }

  // ---------- helpers ----------
  function steerTo(M, p, x, y, want) {
    const w = M.world;
    w.tx[p] = clamp(x, 0.5, W - 0.5);
    w.ty[p] = clamp(y, 0.5, H - 0.5);
    w.want[p] = want;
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

  function nearestOf(w, side, x, y, gk) {
    const lo = firstOf(side);
    let best = -1; let bd = Infinity;
    for (let p = lo; p < lo + 11; p++) {
      if (!w.on[p] || (!gk && w.entry[p].slot.role === 'GK')) continue;
      const d = Math.hypot(w.px[p] - x, w.py[p] - y);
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
    const d = Math.hypot(dx, dy);
    if (d < 0.05) return 0;
    const top = World.topSpeed(w, p);
    let v0 = (w.vx[p] * dx + w.vy[p] * dy) / d;
    if (v0 < 0) v0 = 0; else if (v0 > top) v0 = top;
    const stop0 = (v0 * v0) / (2 * BRAKE);
    if (stop0 >= d) return REACT + (2 * d) / Math.max(v0, 0.1);
    let vp = Math.sqrt((2 * ACC * BRAKE * d + BRAKE * v0 * v0) / (ACC + BRAKE));
    if (vp > top) vp = top;
    const dAcc = (vp * vp - v0 * v0) / (2 * ACC);
    const dBrk = (vp * vp) / (2 * BRAKE);
    return REACT + (vp - v0) / ACC + vp / BRAKE + Math.max(0, d - dAcc - dBrk) / vp;
  }

  // Distance from (x, y) to the segment (ax, ay)-(bx, by); the closest point goes into SEG.
  function segDist(ax, ay, bx, by, x, y) {
    const sx = bx - ax; const sy = by - ay;
    const l2 = sx * sx + sy * sy;
    let t = l2 > 1e-9 ? ((x - ax) * sx + (y - ay) * sy) / l2 : 1;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    SEG.x = ax + sx * t; SEG.y = ay + sy * t;
    return Math.hypot(x - SEG.x, y - SEG.y);
  }

  // Where p meets the moving ball (into IP); returns when. The first point he can be at `margin` s
  // before the ball (0: the soonest he can touch it, within reach). Ball flight and roll as in
  // World.stepBall (bounces ignored).
  function interceptPoint(w, p, margin) {
    const b = w.ball;
    const gk = w.entry[p].slot.role === 'GK';
    const reach = gk ? GK_REACH : REACH;
    const hmax = gk ? GK_REACH_H : REACH_H;
    let tl = 0;
    if (b.h > 0 || b.vh > 0) tl = (b.vh + Math.sqrt(b.vh * b.vh + 2 * G * b.h)) / G;
    const sp0 = Math.hypot(b.vx, b.vy);
    const ux = sp0 > 0 ? b.vx / sp0 : 0; const uy = sp0 > 0 ? b.vy / sp0 : 0;
    const sp = tl > 0 ? sp0 * World.LAND_KEEP : sp0; // it rolls on slower after it lands
    const stopT = sp / World.ROLL_DEC;
    const px = w.px[p]; const py = w.py[p];
    let lx = b.x; let ly = b.y; let lh = b.h; // previous sample
    for (let k = 0; k <= NS; k++) {
      const tb = k * 0.2;
      let bx; let by; let bh = 0;
      if (tb <= tl) {
        bx = b.x + b.vx * tb; by = b.y + b.vy * tb;
        bh = b.h + b.vh * tb - 0.5 * G * tb * tb;
      } else {
        const tr = tb - tl;
        const s = tr < stopT ? sp * tr - 0.5 * World.ROLL_DEC * tr * tr : (sp * sp) / (2 * World.ROLL_DEC);
        bx = b.x + b.vx * tl + ux * s; by = b.y + b.vy * tl + uy * s;
      }
      const plx = lx; const ply = ly; const plh = lh;
      lx = bx; ly = by; lh = bh;
      if (bh > hmax && k < NS) continue;
      const last = k === NS || (tb > tl && tb >= stopT);
      let tp;
      if (margin > 0) tp = moveTime(w, p, bx, by) + margin;
      else if (k > 0 && plh <= hmax) {
        // the ball moves metres between samples: the closest it comes to him on the way there
        const dc = segDist(plx, ply, bx, by, px, py);
        const seg = Math.hypot(bx - plx, by - ply);
        const tc = tb - 0.2 + (seg > 1e-6 ? (0.2 * Math.hypot(SEG.x - plx, SEG.y - ply)) / seg : 0.2);
        const f = dc > reach ? (dc - reach) / dc : 0;
        const tcm = moveTime(w, p, px + (SEG.x - px) * f, py + (SEG.y - py) * f);
        if (tcm <= tc) { IP.x = SEG.x; IP.y = SEG.y; IP.ok = true; return tc; }
        const dd = Math.hypot(bx - px, by - py);
        const g = dd > reach ? (dd - reach) / dd : 0;
        tp = moveTime(w, p, px + (bx - px) * g, py + (by - py) * g);
      } else {
        // to within reach of it: the point `reach` short of the ball on his line
        const dd = Math.hypot(bx - px, by - py);
        const f = dd > reach ? (dd - reach) / dd : 0;
        tp = moveTime(w, p, px + (bx - px) * f, py + (by - py) * f);
      }
      if (tp <= tb || last) {
        IP.x = bx; IP.y = by; IP.ok = tp <= tb;
        return tp > tb ? tp : tb;
      }
    }
    IP.x = b.x; IP.y = b.y; IP.ok = false;
    return Infinity;
  }

  function bestChaser(w, side) {
    const lo = firstOf(side);
    const b = w.ball;
    // where the ball ends up (lands, then rolls out): a man far from that whole line cannot win
    let tl = 0;
    if (b.h > 0 || b.vh > 0) tl = (b.vh + Math.sqrt(b.vh * b.vh + 2 * G * b.h)) / G;
    const sp0 = Math.hypot(b.vx, b.vy);
    const sp = tl > 0 ? sp0 * World.LAND_KEEP : sp0;
    const roll = (sp * sp) / (2 * World.ROLL_DEC);
    const ex = b.x + b.vx * tl + (sp0 > 0 ? (b.vx / sp0) * roll : 0);
    const ey = b.y + b.vy * tl + (sp0 > 0 ? (b.vy / sp0) * roll : 0);
    let best = -1; let bt = Infinity;
    for (let p = lo; p < lo + 11; p++) {
      if (!w.on[p]) continue;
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
    return best;
  }

  // Team-mate for a restart pass: the safest within range (nearest if nobody is).
  function pickMate(M, p, minL, maxL) {
    const w = M.world; const b = w.ball; const side = sideOf(p); const lo = firstOf(side);
    const n = loadOpp(w, side);
    let best = -1; let bs = -Infinity; let near = -1; let nd = Infinity;
    for (let q = lo; q < lo + 11; q++) {
      if (!w.on[q] || q === p || w.entry[q].slot.role === 'GK') continue;
      const len = Math.hypot(w.px[q] - b.x, w.py[q] - b.y);
      if (len < nd) { nd = len; near = q; }
      if (len < minL || len > maxL) continue;
      const s = Shape.passSafetyXY(b.x, b.y, w.px[q], w.py[q], OX, OY, OS, n, false) + 0.15 * w.rng();
      if (s > bs) { bs = s; best = q; }
    }
    return best >= 0 ? best : near;
  }

  const api = {
    NONE, PASS, LOOSE, ASSIST_T,
    tick: playTick, resolve, doPass, kickLoose, shotEvent, steerTo, keeperOf, nearestOf, bestFk, pickMate, groundSpeed, inOwnBox,
  };
  if (isNode) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Play = api; }
})(typeof window !== 'undefined' ? window : globalThis);
