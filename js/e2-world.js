// Engine 2 world: player and ball state in typed arrays, player movement and ball physics.
// Coordinates are meters, x 0..105, y 0..68; home attacks +x. Player ids (pid): 0..10 are the home
// lineup, 11..21 the away lineup. The step functions never allocate.
(function (root) {
  const Sim = typeof module !== 'undefined' && module.exports ? require('./sim.js') : root.Sim;
  const Shape = typeof module !== 'undefined' && module.exports ? require('./shape.js') : root.Shape;

  const W = 105;
  const H = 68;
  const ACC = 6; // m/s^2
  const ACC_BALL = 5; // m/s^2 with the ball at his feet
  const BRAKE = 0.8; // share of the acceleration used for braking onto the target
  // Personal space is part of steering (so it goes through the same acceleration limit as any other
  // change of pace): closer than MATE_R m to a team-mate or OPP_R m to an opponent (duels, jockeying
  // and tackles need closeness; the man on the ball is kept CARRIER_R off), he stops closing in on him and eases away at AVOID m/s per meter
  // inside, at most AVOID_MAX. Only a true overlap (under OVERLAP m) is still nudged apart directly,
  // at no more than NUDGE m/s. In open play two team-mates off the ball keep MATE_R m apart (they do
  // not run in a pair along one line); MATE_BALL_R when one of them is on the ball (a lay-off, the
  // full-back going round him) or the man a pass is for (going to meet it), when both are in a
  // penalty area (crowded at every cross) and while the ball is dead (lined up for the restart).
  const MATE_R = 3.0; const MATE_BALL_R = 2.0; const OPP_R = 0.9; const CARRIER_R = 1.6;
  const AVOID = 4; const AVOID_MAX = 3;
  const RMAX2 = Math.max(MATE_R, OPP_R, CARRIER_R) ** 2; const ROPP2 = Math.max(OPP_R, CARRIER_R) ** 2;
  const OVERLAP = 0.4; const NUDGE = 1;
  // (in a penalty area men stand close: the box is crowded at every cross and every scramble)
  const inBox = (x, y) => (x < 16.5 || x > W - 16.5) && y > 13.84 && y < H - 13.84;
  const ROLL_DEC = 2.2; // m/s^2 friction of a rolling ball
  const GRAVITY = 9.8;
  const BOUNCE = 0.35;
  const LAND_KEEP = 0.65; // share of its pace a dropping ball keeps on each bounce (grass, spin)
  const MIN_KICK = 0.1;
  const BALL_FRONT = 0.6; // m in front of the owner
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const pid = (side, idx) => (side === 'home' ? idx : 11 + idx);
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const idxOf = (p) => (p < 11 ? p : p - 11);

  // Team frame (Shape: d 0..100 own goal line -> opponent's, w 0..100 across) <-> pitch meters.
  // The away side's frame is mirrored in both axes. Each map is its own inverse up to scale.
  const pitchX = (side, d) => (side === 'home' ? (d / 100) * W : W - (d / 100) * W);
  const pitchY = (side, w) => (side === 'home' ? (w / 100) * H : H - (w / 100) * H);
  const frameD = (side, x) => (side === 'home' ? (x / W) * 100 : ((W - x) / W) * 100);
  const frameW = (side, y) => (side === 'home' ? (y / H) * 100 : ((H - y) / H) * 100);

  function create(opts) {
    const rng = Sim.mulberry32(opts.seed >>> 0);
    const form = {}; // form on the day by player id (substitutes are drawn from the same stream)
    const formOf = Sim.makeForm(opts.seed >>> 0, form);
    const world = {
      px: new Float64Array(22), py: new Float64Array(22),
      vx: new Float64Array(22), vy: new Float64Array(22),
      tx: new Float64Array(22), ty: new Float64Array(22),
      want: new Float64Array(22),
      // pacing (s): > 0 = no hurry, he aims to get there in about this long (speed <= distance / ease),
      // so he eases into his spot at a walk; 0 = as fast as want allows (a run with a purpose)
      ease: new Float64Array(22),
      sx: new Float64Array(22), sy: new Float64Array(22), // wanted velocity this tick (scratch)
      ax: new Float64Array(22), ay: new Float64Array(22), // easing away from men too close this tick (scratch)
      nx: new Float64Array(22), ny: new Float64Array(22), // overlap nudge this tick (scratch)
      fx: new Float64Array(22), fy: new Float64Array(22), // facing (unit vector)
      on: new Uint8Array(22),
      recv: -1, // the man a pass in flight is for (Play sets it each tick), or -1
      hands: -1, // the keeper with the ball in his hands, or -1
      group: new Uint8Array(22), // players of one group (> 0, e.g. a free-kick wall) do not push each other
      lead: -1, // the man going to take a restart: everyone makes way for him, he does not for them
      entry: new Array(22),
      tactic: { home: opts.home.tactic || Sim.TACTIC_DEFAULT, away: opts.away.tactic || Sim.TACTIC_DEFAULT },
      bench: { home: opts.home.bench || [], away: opts.away.bench || [] },
      stamina: !!opts.stamina,
      form, formOf,
      sideOf, idxOf, pid,
      ball: { x: W / 2, y: H / 2, h: 0, vx: 0, vy: 0, vh: 0, owner: -1, last: -1, live: true },
      t: 0,
      rng,
      // late-match fade without the stamina option (Squad.tire): speed factor, game minutes played,
      // m run at high intensity
      accK: new Float64Array(22).fill(1), // his acceleration over ACC: quicker men get going quicker (speedOf)
      fade: new Float64Array(22).fill(1), mins: new Float64Array(22), work: new Float64Array(22),
      tsC: { entry: new Array(22).fill(null), en: new Float64Array(22), has: new Uint8Array(22), v: new Float64Array(22) }, // topSpeed memo
    };
    for (const side of ['home', 'away']) {
      const lu = opts[side].lineup;
      const dir = side === 'home' ? 1 : -1;
      for (let i = 0; i < lu.length; i++) {
        const p = pid(side, i);
        const e = lu[i];
        world.entry[p] = { player: e.player, slot: e.slot, form: formOf(e.player.id), energy: world.stamina ? 100 : null };
        const spot = Shape.shapeSpot(e.slot, world.tactic[side], 50, 50, false);
        world.on[p] = 1;
        world.fx[p] = dir;
        place(world, p, pitchX(side, spot.d), pitchY(side, spot.w));
      }
    }
    for (let p = 0; p < 22; p++) world.want[p] = topSpeed(world, p);
    return world;
  }

  function place(world, p, x, y) {
    world.px[p] = x; world.py[p] = y;
    world.tx[p] = x; world.ty[p] = y; world.ease[p] = 0;
    world.vx[p] = 0; world.vy[p] = 0;
    if (world.ball.owner === p) syncBall(world);
  }

  // m/s: pace, form on the day and tiredness; with the ball the dribbling stat sets a cap.
  // Remembered per player until his entry (a substitution), his energy or his having the ball changes.
  function topSpeed(world, p) {
    const entry = world.entry[p];
    const has = world.ball.owner === p ? 1 : 0;
    const en = entry.energy == null ? -1 : entry.energy;
    const c = world.tsC;
    if (c.entry[p] === entry && c.en[p] === en && c.has[p] === has) return c.v[p] * world.fade[p];
    const v = speedOf(world, p, entry);
    c.entry[p] = entry; c.en[p] = en; c.has[p] = has; c.v[p] = v;
    return v * world.fade[p];
  }
  // Technique, tired (shooting, passing, dribbling, dead balls - and a keeper's handling): only
  // TIRED_TECH of the tiredness Sim.eff takes off shows (a tired man loses a yard of pace well before
  // his touch). Rules.eff routes those stats here; the legs, physique and defending fade in full.
  const TIRED_TECH = 0.35;
  function effTech(entry, stat) {
    const f = Sim.fatigueOf(entry);
    return f >= 1 ? Sim.eff(entry, stat) : (Sim.eff(entry, stat) / f) * (1 - TIRED_TECH * (1 - f));
  }

  // a point of pace off ACC_REF is ACC_PAC of acceleration: quicker men get away, turn and recover
  // quicker - the first yards are where a quick man gets in behind and a slow one is caught. ACC_REF is
  // the outfield pool's mean pace (79.8), so the spread widens without the average man speeding up.
  // (Until the pace follow-up 0.01 off 75, clamped 0.8..1.2: pace 93 against 55 made 1.58-1.67 of the
  // through balls on fresh seeds, against the bar of 1.59.) A keeper keeps that older, narrower scale:
  // his reach off his line is calibrated on it.
  const ACC_PAC = 0.0175; const ACC_REF = 80; const ACC_LO = 0.65; const ACC_HI = 1.35;
  function speedOf(world, p, entry) {
    const pac = Sim.eff(entry, 'pac');
    world.accK[p] = entry.slot.role === 'GK' ? clamp(1 + (pac - 75) * 0.01, 0.8, 1.2) : clamp(1 + (pac - ACC_REF) * ACC_PAC, ACC_LO, ACC_HI);
    let v = Shape.topSpeed(pac);
    if (world.ball.owner === p) {
      const dri = effTech(entry, 'dri'); // (as the brain judges his carry: Rules.eff)
      // (a fine dribbler in space runs with it at 85-92 % of his sprint; touches slow a poor one more)
      v *= clamp(0.80 + (dri - 70) / 250, 0.76, 0.92);
    }
    return v;
  }

  function stepPlayers(world, dt) {
    const { px, py, vx, vy, tx, ty, want, ease, on, fx, fy, sx, sy, group } = world;
    const owner = world.ball.owner;
    // the pace he wants towards his target (into sx, sy)
    for (let p = 0; p < 22; p++) {
      sx[p] = 0; sy[p] = 0;
      if (!on[p]) continue;
      const dx = tx[p] - px[p];
      const dy = ty[p] - py[p];
      const d = Math.sqrt(dx * dx + dy * dy);
      const top = topSpeed(world, p);
      const cap = want[p] < top ? want[p] : top;
      const acc = (p === owner ? ACC_BALL : ACC) * world.accK[p];
      // braking-aware: never faster than he can still stop from (80 % of his acceleration)
      let sp = Math.sqrt(2 * BRAKE * acc * d);
      if (sp > cap) sp = cap;
      if (ease[p] > 0 && sp > d / ease[p]) sp = d / ease[p];
      if (sp > d / dt) sp = d / dt;
      if (d < 0.05) sp = 0;
      if (d > 0) { sx[p] = (dx / d) * sp; sy[p] = (dy / d) * sp; }
    }
    // personal space: what he wants towards a man too close is dropped, and he eases away (ax, ay)
    const ax = world.ax; const ay = world.ay; const lead = world.lead;
    const nx = world.nx; const ny = world.ny; // (a true overlap, found in the same pass: below)
    const live = world.ball.live; // (a dead ball: men line up for it as close as the restart needs)
    const recv = world.recv;
    ax.fill(0); ay.fill(0); nx.fill(0); ny.fill(0);
    for (let a = 0; a < 22; a++) {
      if (!on[a]) continue;
      const pa = px[a]; const qa = py[a]; const ga = group[a];
      for (let b = a + 1; b < 22; b++) {
        if (!on[b] || (ga && ga === group[b])) continue;
        let dx = px[b] - pa; let dy = py[b] - qa; // from a to b
        const d2 = dx * dx + dy * dy;
        if (d2 >= RMAX2) continue;
        if (d2 < OVERLAP * OVERLAP) {
          // a true overlap (dropped on one spot): a small nudge apart, outside momentum
          const d = Math.sqrt(d2);
          let ux = dx; let uy = dy;
          if (d < 1e-6) { ux = 1; uy = 0; } else { ux /= d; uy /= d; }
          nx[a] -= ux * NUDGE; ny[a] -= uy * NUDGE;
          nx[b] += ux * NUDGE; ny[b] += uy * NUDGE;
        }
        const mate = (a < 11) === (b < 11);
        if (!mate && d2 >= ROPP2) continue;
        // (off the man on the ball, CARRIER_R: his tackler comes in from in front of him)
        const mr = mate && (!live || a === owner || b === owner || a === recv || b === recv || (inBox(pa, qa) && inBox(px[b], py[b]))) ? MATE_BALL_R : MATE_R;
        const ra = mate ? mr : b === owner ? CARRIER_R : OPP_R; // a's space from b
        const rb = mate ? mr : a === owner ? CARRIER_R : OPP_R;
        if (d2 >= ra * ra && d2 >= rb * rb) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-6) { dx = 1; dy = 0; d = 0; } else { dx /= d; dy /= d; } // stacked: lower pid goes -x
        if (d < ra && a !== lead) {
          const inward = sx[a] * dx + sy[a] * dy; // (towards b)
          if (inward > 0) { sx[a] -= inward * dx; sy[a] -= inward * dy; }
          ax[a] -= dx * AVOID * (ra - d); ay[a] -= dy * AVOID * (ra - d);
        }
        if (d < rb && b !== lead) {
          const inward = sx[b] * dx + sy[b] * dy; // (away from a is +)
          if (inward < 0) { sx[b] -= inward * dx; sy[b] -= inward * dy; }
          ax[b] += dx * AVOID * (rb - d); ay[b] += dy * AVOID * (rb - d);
        }
      }
    }
    // then the acceleration limit
    for (let p = 0; p < 22; p++) {
      if (!on[p]) continue;
      let gx = ax[p]; let gy = ay[p];
      const al = Math.sqrt(gx * gx + gy * gy);
      if (al > AVOID_MAX) { gx *= AVOID_MAX / al; gy *= AVOID_MAX / al; }
      const acc = (p === owner ? ACC_BALL : ACC) * world.accK[p];
      let dvx = sx[p] + gx - vx[p];
      let dvy = sy[p] + gy - vy[p];
      const dv = Math.sqrt(dvx * dvx + dvy * dvy);
      const maxDv = acc * dt;
      if (dv > maxDv) { const k = maxDv / dv; dvx *= k; dvy *= k; }
      vx[p] += dvx;
      vy[p] += dvy;
    }
    for (let p = 0; p < 22; p++) {
      if (!on[p]) continue;
      let gx = nx[p]; let gy = ny[p];
      const sh = Math.sqrt(gx * gx + gy * gy);
      if (sh > NUDGE) { gx *= NUDGE / sh; gy *= NUDGE / sh; }
      const qx = px[p] + (vx[p] + gx) * dt; const qy = py[p] + (vy[p] + gy) * dt;
      // (at the edge of the area he can stand on, his pace into it is gone too)
      if (qx < 0.5 || qx > W - 0.5) { px[p] = clamp(qx, 0.5, W - 0.5); vx[p] = 0; } else px[p] = qx;
      if (qy < 0.5 || qy > H - 0.5) { py[p] = clamp(qy, 0.5, H - 0.5); vy[p] = 0; } else py[p] = qy;
      const s = Math.sqrt(vx[p] * vx[p] + vy[p] * vy[p]);
      if (s > 0.3) { fx[p] = vx[p] / s; fy[p] = vy[p] / s; }
    }
    world.t += dt;
  }

  function syncBall(world) {
    const b = world.ball;
    const o = b.owner;
    b.x = world.px[o] + world.fx[o] * BALL_FRONT;
    b.y = world.py[o] + world.fy[o] * BALL_FRONT;
    b.h = 0; b.vh = 0;
    b.vx = world.vx[o]; b.vy = world.vy[o];
  }

  function stepBall(world, dt) {
    const b = world.ball;
    if (b.owner >= 0) { syncBall(world); return; }
    if (b.h > 0 || b.vh > 0) {
      // in the air: gravity, no drag; bounces and rolls on
      const h = b.h + b.vh * dt - 0.5 * GRAVITY * dt * dt;
      b.vh -= GRAVITY * dt;
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (h <= 0) {
        b.h = 0;
        if (b.vh < -1.5) { b.vx *= LAND_KEEP; b.vy *= LAND_KEEP; } // the turf takes the pace off it
        b.vh = b.vh < -1.5 ? -b.vh * BOUNCE : 0;
      } else b.h = h;
    } else {
      const s = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (s > 0) {
        const s2 = Math.max(0, s - ROLL_DEC * dt);
        // distance covered this step with constant deceleration
        const dist = s2 > 0 ? (s + s2) * 0.5 * dt : (s * s) / (2 * ROLL_DEC);
        const k = s2 / s;
        b.x += (b.vx / s) * dist; b.y += (b.vy / s) * dist;
        b.vx *= k; b.vy *= k;
      }
    }
  }

  // Release the ball towards (tx, ty). Returns the time (s) until it gets there (lofted: until
  // it lands; on the ground: until it arrives, or comes to a stop short of the target).
  function kick(world, p, tx, ty, opts) {
    const b = world.ball;
    // speed <= 0 (or NaN) would never arrive: treated as a nudge of MIN_KICK m/s
    const speed = opts.speed > MIN_KICK ? opts.speed : MIN_KICK;
    const loft = opts.loft || 0;
    const dx = tx - b.x;
    const dy = ty - b.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
    b.owner = -1; world.hands = -1;
    b.last = p;
    if (loft > 0) {
      const T = Math.max((2 * 9 * loft) / GRAVITY, d / speed);
      b.vh = (GRAVITY * T) / 2;
      b.h = 1e-6;
      const s = d / T;
      b.vx = (dx / d) * s; b.vy = (dy / d) * s;
      return T;
    }
    b.vx = (dx / d) * speed; b.vy = (dy / d) * speed;
    b.vh = 0; b.h = 0;
    const disc = speed * speed - 2 * ROLL_DEC * d;
    return disc > 0 ? (speed - Math.sqrt(disc)) / ROLL_DEC : speed / ROLL_DEC;
  }

  // Ground pass speed for a pass of len m: still moving at ARRIVE m/s when it gets there.
  const ARRIVE = 10;
  const passSpeed = (len) => clamp(Math.sqrt(2 * ROLL_DEC * len + ARRIVE * ARRIVE), 11, 26);

  // x a man's skills, by his side's mentality (entry.focus, for Rules.eff)
  const FOCUS = { defensive: { def: 1.1, dri: 0.955, pas: 0.98 }, attacking: { def: 0.91, dri: 1, pas: 1 } };

  const api = { FOCUS, effTech, passSpeed, W, H, ACC, ACC_BALL, ROLL_DEC, LAND_KEEP, BOUNCE, create, topSpeed, stepPlayers, stepBall, kick, place, pitchX, pitchY, frameD, frameW };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.World = api; }
})(typeof window !== 'undefined' ? window : globalThis);
