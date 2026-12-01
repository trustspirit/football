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
  const PERSONAL = 2; // players closer than this push each other apart
  const PUSH = 8; // shove speed (m/s) per meter of overlap; moves position only, not momentum
  const SHOVE_MAX = 5; // m/s: a player is shoved no faster than this however crowded it is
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
      sx: new Float64Array(22), sy: new Float64Array(22), // shove this tick (scratch)
      fx: new Float64Array(22), fy: new Float64Array(22), // facing (unit vector)
      on: new Uint8Array(22),
      group: new Uint8Array(22), // players of one group (> 0, e.g. a free-kick wall) do not push each other
      entry: new Array(22),
      tactic: { home: opts.home.tactic || Sim.TACTIC_DEFAULT, away: opts.away.tactic || Sim.TACTIC_DEFAULT },
      bench: { home: opts.home.bench || [], away: opts.away.bench || [] },
      stamina: !!opts.stamina,
      form, formOf,
      sideOf, idxOf, pid,
      ball: { x: W / 2, y: H / 2, h: 0, vx: 0, vy: 0, vh: 0, owner: -1, last: -1, live: true },
      t: 0,
      rng,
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
    if (c.entry[p] === entry && c.en[p] === en && c.has[p] === has) return c.v[p];
    const v = speedOf(world, p, entry);
    c.entry[p] = entry; c.en[p] = en; c.has[p] = has; c.v[p] = v;
    return v;
  }
  function speedOf(world, p, entry) {
    let v = Shape.topSpeed(Sim.eff(entry, 'pac'));
    if (world.ball.owner === p) {
      const dri = (entry.player.dri ?? 60) * Sim.fatigueOf(entry);
      v *= clamp(0.68 + (dri - 70) / 250, 0.64, 0.8);
    }
    return v;
  }

  function stepPlayers(world, dt) {
    const { px, py, vx, vy, tx, ty, want, ease, on, fx, fy, sx, sy, group } = world;
    const owner = world.ball.owner;
    for (let p = 0; p < 22; p++) {
      if (!on[p]) continue;
      const dx = tx[p] - px[p];
      const dy = ty[p] - py[p];
      const d = Math.sqrt(dx * dx + dy * dy);
      const top = topSpeed(world, p);
      const cap = want[p] < top ? want[p] : top;
      const acc = p === owner ? ACC_BALL : ACC;
      // braking-aware: never faster than he can still stop from (80 % of his acceleration)
      let sp = Math.sqrt(2 * BRAKE * acc * d);
      if (sp > cap) sp = cap;
      if (ease[p] > 0 && sp > d / ease[p]) sp = d / ease[p];
      if (sp > d / dt) sp = d / dt;
      if (d < 0.05) sp = 0;
      let dvx = (d > 0 ? (dx / d) * sp : 0) - vx[p];
      let dvy = (d > 0 ? (dy / d) * sp : 0) - vy[p];
      const dv = Math.sqrt(dvx * dvx + dvy * dvy);
      const maxDv = acc * dt;
      if (dv > maxDv) { const k = maxDv / dv; dvx *= k; dvy *= k; }
      vx[p] += dvx;
      vy[p] += dvy;
    }
    sx.fill(0); sy.fill(0);
    for (let a = 0; a < 22; a++) {
      if (!on[a]) continue;
      const ax = px[a]; const ay = py[a]; const ga = group[a];
      for (let b = a + 1; b < 22; b++) {
        if (!on[b] || (ga && ga === group[b])) continue;
        let dx = px[b] - ax;
        let dy = py[b] - ay;
        const d2 = dx * dx + dy * dy;
        if (d2 >= PERSONAL * PERSONAL) continue; // (sqrt is monotonic: d >= PERSONAL, no push)
        let d = Math.sqrt(d2);
        let len = d;
        if (d < 1e-6) { dx = 1; dy = 0; d = 0; len = 1; } // stacked: lower pid goes -x, higher +x
        if (d < PERSONAL) {
          const push = ((PERSONAL - d) * PUSH) / len;
          sx[a] -= dx * push; sy[a] -= dy * push;
          sx[b] += dx * push; sy[b] += dy * push;
        }
      }
    }
    for (let p = 0; p < 22; p++) {
      if (!on[p]) continue;
      const sh = Math.sqrt(sx[p] * sx[p] + sy[p] * sy[p]);
      if (sh > SHOVE_MAX) { sx[p] *= SHOVE_MAX / sh; sy[p] *= SHOVE_MAX / sh; }
      px[p] = clamp(px[p] + (vx[p] + sx[p]) * dt, 0.5, W - 0.5);
      py[p] = clamp(py[p] + (vy[p] + sy[p]) * dt, 0.5, H - 0.5);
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
    b.owner = -1;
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

  const api = { passSpeed, W, H, ACC, ACC_BALL, ROLL_DEC, LAND_KEEP, BOUNCE, create, topSpeed, stepPlayers, stepBall, kick, place, pitchX, pitchY, frameD, frameW };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.World = api; }
})(typeof window !== 'undefined' ? window : globalThis);
