// Broadcast view: a stretch of a finished Engine 2 match made ready to be drawn. The record says where 22 men, the
// ball and the referee were ten times a second; this gives them weight, footsteps, touches of the ball, a ball with
// height, and cameras. The match is not changed: what is not in the record is only drawn.
//   prepare({ track, events, seed, men, dead }, scene, prev) -> C
//     men(t) -> [22] { id, name, no, gk, side } on the pitch at t seconds; dead: Scenes.deadBalls (worked out if missing)
//     scene: from Scenes.pick, or a piece of Scenes.film. A piece that goes on from another without a cut is given that
//     one's C as prev: it is prepared from PAD s earlier, so that everything has settled into the same place by then
//   start(source, scene, prev) -> { step(ms) -> C, or null: not ready yet }   the same, a few ms at a time
//   All times u are frames of what is prepared (10 a second, 0..C.n - 1), fractions allowed; frame 0 is C.a seconds into
//   the match. It is meant to be seen from C.u0 to C.u1.
//     C.men[23]            22 players and the referee (22): { p, id, name, no, gk, side, S, x(u), y(u), sp[], ... }
//     C.visible(m, u)      he is on the pitch
//     C.pose(m, u, now)    his joints (Body), world metres; now: seconds, only for breathing and swaying
//     C.ball(u, out)       [x, y, z]; C.ballSeen(u): false while it is being fetched
//     C.shots              [{ f0, f1, ev, p, keeper }] struck at f0, over at f1 (the line, a hand, a post, a leg)
//     C.focus[f]           the man to name
//     C.cam(u)             { tx, ty, zoom } for the main camera; C.replays [{ from, to, cam, at(u) }] for goals
//     C.attack(u)          the goal the ball is nearer to: { gx, dir, away (m from its line) }; C.front(u): how far across the
//                          pitch, towards the main stand, the ball comes about now; C.close(u): 0..1, in on one man
//     C.dead               [{ from, kick, type }] while the ball was dead before a restart
//     C.takers             [{ p, type, a, kick, b }] who takes a set piece or a throw-in: from a to b he is not where the
//                          record has him, but where one stands and runs up to take it
//     C.dribbles           [{ p, a, b, touches }] who has the ball at his feet from when to when, and where he touches it
//     C.releases           [{ p, f, kind, hand }] a keeper lets go of a ball he held, at f: 'throws', 'rolls' or 'punts' it,
//                          or 'drops' it at his feet before he leaves his box
//     C.joy                how a goal is celebrated (Joy.plan), or null
//     C.net                where a goal hit the net: { at (s after the line), side, y, z, dx, push[] (100 a second) }
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./view-math.js') : root.View.Math;
  const Body = isNode ? require('./view-body.js') : root.View.Body;
  const Gait = isNode ? require('./view-gait.js') : root.View.Gait;
  const Actions = isNode ? require('./view-actions.js') : root.View.Actions;
  const Moves = isNode ? require('./view-moves.js') : root.View.Moves;
  const Joy = isNode ? require('./view-joy.js') : root.View.Joy;
  const Acro = isNode ? require('./view-acro.js') : root.View.Acro;
  const Dribble = isNode ? require('./view-dribble.js') : root.View.Dribble;
  const Track = isNode ? require('./e2-track.js') : root.E2.Track;
  const Looks = isNode ? require('./looks.js') : root.Looks;
  const Scenes = isNode ? require('./scenes.js') : root.Scenes;
  const { clamp, lerp, smooth, lin, sampler, both, gauss, rng } = M;
  const { P, POSE, ARMS } = Body;

  const W = 105; const H = 68; const MID = 34;
  const POST0 = 30.34; const POST1 = 37.66; const BAR = 2.44;
  const BOX_X = 16.5; const BOX0 = 13.84; const BOX1 = 54.16; // the penalty area
  const SCALE = 1.24; // men are drawn a little larger than life, so they read from the stand
  const RADIUS = 0.19; // so is the ball
  const BALL = 0.15; // its centre above the recorded height
  const REF = 22;
  const STRAY = 0.5; // m a man may be drawn from where the record has him, so as not to stand in another
  const NET_BACK = 2.05; const NET_TOP = 0.95; // m behind the line, at the foot and under the bar
  const BOARDS = 4.4; const BOARD_H = 1; const STANDS = 9.5; // m behind the line
  const PAD = 5; // s before and after a seam that are prepared on both sides of it
  const gone = (v) => v === Track.OFF;

  // ---------- the record ----------
  function read(track, a0, n) {
    const at = (f) => clamp(a0 + f, 0, track.n - 1);
    const series = (get) => Float32Array.from({ length: n }, (_, f) => get(at(f)) / Track.SCALE);
    const r = { n, a0, bx: series((f) => track.ball[f * 3]), by: series((f) => track.ball[f * 3 + 1]), bh: series((f) => track.ball[f * 3 + 2]), on: [], px: [], py: [] };
    for (let p = 0; p < 22; p++) {
      const on = Uint8Array.from({ length: n }, (_, f) => (gone(track.pos[at(f) * 44 + 2 * p]) ? 0 : 1));
      const xs = series((f) => track.pos[f * 44 + 2 * p]); const ys = series((f) => track.pos[f * 44 + 2 * p + 1]);
      // (a man who is not there stays where he was last, unseen)
      let k = on.indexOf(1);
      if (k < 0) { xs.fill(W / 2); ys.fill(-20); } else {
        for (let f = 0; f < n; f++) { if (on[f]) k = f; xs[f] = xs[k]; ys[f] = ys[k]; }
      }
      r.on.push(on); r.px.push(xs); r.py.push(ys);
    }
    r.px.push(series((f) => track.ref[f * 2])); r.py.push(series((f) => track.ref[f * 2 + 1]));
    r.flag = (p, f, bits) => (track.flags[at(clamp(f, 0, n - 1)) * 22 + p] & bits) !== 0;
    r.starts = (p, f, bits) => r.flag(p, f, bits) && !r.flag(p, f - 1, bits);
    r.holder = Int8Array.from({ length: n }, (_, f) => { for (let p = 0; p < 22; p++) if (r.flag(p, f, Track.HAS_BALL)) return p; return -1; });
    return r;
  }
  const speedOf = (r, f) => Math.hypot(r.bx[f + 1] - r.bx[f], r.by[f + 1] - r.by[f]) * 10; // during frame f
  const change = (r, f) => Math.hypot(r.bx[f + 1] - 2 * r.bx[f] + r.bx[f - 1], r.by[f + 1] - 2 * r.by[f] + r.by[f - 1]) * 10; // at frame f
  const DIVE = Track.DIVE_L | Track.DIVE_R;

  // While the ball is dead the record slides it to the place of the restart by itself, at the last moment. Drawn, it
  // rolls out of play and comes to rest, and a moment later another one lies ready (from the start, if the scene begins
  // like that).
  const REST = 10; const CROWD = 20; // frames until there is another: after one that rolled out, after a shot
  const READY = { throwin: 14, goalkick: 18, corner: 16 }; // ...but this long before it is played on, so that it can be picked up or run up to
  const OUT = 3; // m it rolls on
  function fetched(r, dead, track, shots) {
    const hidden = new Uint8Array(r.n);
    const waits = []; // { from, to, kick }: dead since, another one there from, played on
    for (const d of dead) {
      const kick = Math.round(d.kick * 10) - r.a0; const from = Math.round(d.from * 10) - r.a0;
      if (kick < 1 || from >= r.n) continue;
      if (shots.some((k) => k.ev.type === 'goal' && Math.abs(k.f1 - from) < 16)) { waits.push({ from, to: Infinity, kick, type: d.type }); continue; } // (it stays in the net)
      const g = Math.round(d.kick * 10) * 3; const x = track.ball[g] / Track.SCALE; const y = track.ball[g + 1] / Track.SCALE;
      let to = 0;
      if (from > 0) {
        const shot = shots.some((k) => k.out && Math.abs(k.f1 - from) < 12);
        to = Math.min(from + (shot ? CROWD : REST), Math.max(from + (shot ? 8 : 2), kick - (READY[d.type] || 8)));
        const vx = r.bx[from] - r.bx[from - 1]; const vy = r.by[from] - r.by[from - 1]; const v = Math.hypot(vx, vy) || 1; const far = Math.min(OUT, v * 4);
        const x0 = r.bx[from]; const y0 = r.by[from]; const lies = Math.hypot(x0 - x, y0 - y) < 0.3; // (a free kick: where it stopped)
        for (let f = from; f < Math.min(to, r.n); f++) { const w = lies ? 0 : (far * (1 - Math.exp(-(f - from) / 4))) / v; r.bx[f] = x0 + vx * w; r.by[f] = y0 + vy * w; }
        if (!lies) hidden[Math.min(r.n - 1, to - 1)] = 1;
      }
      for (let f = to; f <= Math.min(kick, r.n - 1); f++) { r.bx[f] = x; r.by[f] = y; r.bh[f] = 0; }
      waits.push({ from, to, kick, type: d.type });
    }
    return { hidden, waits };
  }

  // ---------- shots ----------
  function shotsOf(r, scene, sizes) {
    let free = 1; // no shot is struck before the last one is over
    return scene.shots.map((ev) => {
      const fe = clamp(Math.round(ev.t * 10) - r.a0, 2, r.n - 1);
      const dir = ev.side === 'home' ? 1 : -1; const gx = dir > 0 ? W : 0;
      const p = (dir > 0 ? 0 : 11) + ev.from;
      // struck where he last had it, or (first time) where it last changed pace or course; its very last stretch is
      // cut short by what it met, so that one does not count
      let f0 = Math.max(1, fe - 1);
      if (fe > 2 && r.holder[fe - 1] < 0 && !r.starts(p, fe - 1, Track.JUMP) && speedOf(r, fe - 2) > 9) f0 = fe - 2;
      while (f0 > 1 && r.holder[f0] !== p && !r.starts(p, f0, Track.JUMP) && change(r, f0) < 4) f0--;
      if (ev.kind === 'header' || ev.tech) for (let f = fe - 1; f > Math.max(0, fe - 12); f--) if (r.starts(p, f, Track.JUMP)) { f0 = f; break; }
      f0 = Math.max(f0, free);
      let f1 = fe;
      let out = false;
      for (let f = f0; f < fe; f++) {
        if ((r.bx[f + 1] - gx) * dir >= 0) { f1 = f + clamp((gx - r.bx[f]) / (r.bx[f + 1] - r.bx[f] || 1), 0, 1); out = true; break; }
      }
      if (f1 - f0 < 0.4) f1 = f0 + 0.4;
      free = Math.ceil(f1);
      const headed = ev.kind === 'header'; const tech = ev.tech || null;
      const met = f0 > 2 ? 2 * r.bh[f0 - 1] - r.bh[f0 - 2] - 0.1 : 1;
      const h0 = Acro.KINDS[tech] ? Acro.height(tech, met) : tech ? clamp(met, 0.4, 0.95) : headed ? headHeight(sizes[p]) : 0.06;
      const T = (f1 - f0) / 10;
      const own = ev.kind === 'freekick' ? sampler(r.bh) : null; // (flies over the wall as recorded)
      const height = (u) => {
        const w = (u - f0) / (f1 - f0);
        return own ? Math.max(0.05, own(u) + (ev.z - own(f1)) * w * w) : lerp(h0, ev.z, w) + 4.9 * T * T * w * (1 - w);
      };
      return { ev, p, f0, f1, dir, gx, out, headed, tech, h0, height, keeper: ev.type === 'save' ? (dir > 0 ? 11 : 0) + ev.keeper : -1, vz: (ev.z - h0) / T - 4.9 * T };
    });
  }
  const headHeight = (S) => 1.655 * S + 0.42 - BALL; // of the ball he heads, in the air

  // The ball after it has crossed the goal line: into the net, or on past it to the boards and the crowd.
  function beyond(r, k, waits) {
    const goal = k.ev.type === 'goal';
    const f = Math.min(r.n - 2, Math.floor(k.f1));
    const g = Math.min(f, Math.max(k.f0, Math.ceil(k.f1) - 1));
    let x = k.gx; let y = lerp(r.by[f], r.by[f + 1], k.f1 - f); let z = k.ev.z + BALL;
    let vx = (r.bx[g + 1] - r.bx[g]) * 10; let vy = (r.by[g + 1] - r.by[g]) * 10; let vz = clamp(k.vz, -9, 8);
    if (Math.abs(vx) < 4) vx = 12 * k.dir; // (a ball that only trickles in still reaches the net)
    if (goal) y = clamp(y, POST0 + RADIUS + 0.05, POST1 - RADIUS - 0.05);
    const steps = Math.ceil((r.n - k.f1) * 10) + 2;
    const at = new Float32Array(steps * 3);
    const net = goal ? { at: -1, side: 0, y: 0, z: 0, dx: 0, push: new Float32Array(steps) } : null;
    let push = 0; let lost = Infinity;
    for (let i = 0; i < steps; i++) {
      at[i * 3] = x; at[i * 3 + 1] = y; at[i * 3 + 2] = z;
      const dt = 0.01;
      vz -= 9.81 * dt; x += vx * dt; y += vy * dt; z += vz * dt;
      const dx = (x - k.gx) * k.dir;
      if (goal) { // the net gives, and throws it down
        const back = lerp(NET_BACK, NET_TOP, clamp(z / BAR, 0, 1)) - RADIUS;
        let deep = 0; let side = 0;
        if (dx > back) {
          deep = dx - back;
          vx += (-k.dir * 330 * deep - 17 * vx) * dt; vy *= 0.86; vz *= 0.95;
        } else if (dx > 0.15 && (y < POST0 + RADIUS || y > POST1 - RADIUS)) {
          side = y < MID ? -1 : 1;
          deep = side < 0 ? POST0 + RADIUS - y : y - POST1 + RADIUS;
          vy += (-side * 330 * deep - 17 * vy) * dt; vx *= 0.95; vz *= 0.96;
        }
        if (deep > 0 && net.at < 0) Object.assign(net, { at: i / 100, side, y, z, dx });
        if (net.at >= 0 && vx * k.dir < -1.3) vx = -1.3 * k.dir;
        push = Math.max(deep, push * 0.965);
        net.push[i] = push;
      } else if (dx > BOARDS && dx < BOARDS + 0.6 && z < BOARD_H && vx * k.dir > 0) { vx *= -0.25; vy *= 0.5; x = k.gx + k.dir * BOARDS; } else if (dx > STANDS && lost === Infinity) lost = k.f1 + i / 10; // (somebody in the crowd has it)
      if (z < BALL) { z = BALL; vz = vz < -0.8 ? -vz * 0.4 : 0; vx *= 0.95; vy *= 0.95; }
    }
    const next = waits.find((w) => w.kick > k.f1 + 1); const to = goal || !next ? Infinity : Math.min(Math.max(next.to, k.f1 + 12), next.kick - 1); // until there is another ball
    return { from: k.f1, to, lost: Math.min(lost, to - 2), at, net, gx: k.gx, dir: k.dir };
  }

  // ---------- touches ----------
  // Where the ball suddenly goes much faster or another way, somebody has struck it. Not when the same man has it from
  // then on: the record puts it in front of him in one go as he gets it, and swings it round with him as he turns.
  function kicksOf(r, hidden, shots) {
    const kicks = [];
    for (let f = 1; f < r.n - 2; f++) {
      const sp = speedOf(r, f);
      if (hidden[f] || hidden[f + 1] || sp < 7.5 || change(r, f) < 5.5) continue;
      if (shots.some((k) => f > k.f0 && f < k.f1 + 1.5) || shots.some((k) => k.out && f > k.f0 && f < k.f1 + 25)) continue; // (what a shot meets does not strike it)
      let p = -1; let near = 2.4;
      for (let q = 0; q < 22; q++) { const d = Math.hypot(r.px[q][f] - r.bx[f], r.py[q][f] - r.by[f]); if (r.on[q][f] && d < near) { near = d; p = q; } }
      if (p < 0 || (r.holder[f + 1] === p && r.holder[Math.min(r.n - 1, f + 2)] === p && r.holder[Math.min(r.n - 1, f + 3)] === p)) continue;
      const k = { f, p, dx: ((r.bx[f + 1] - r.bx[f]) * 10) / sp, dy: ((r.by[f + 1] - r.by[f]) * 10) / sp, sp, power: clamp((sp - 9) / 15, 0, 1), head: r.flag(p, f, Track.JUMP) && r.holder[f] !== p };
      const last = kicks[kicks.length - 1];
      if (last && f - last.f < 3) { if (sp > last.sp) kicks[kicks.length - 1] = k; } else kicks.push(k);
    }
    for (const k of shots) { // the strikes themselves, whatever their pace
      if (k.ev.drift || kicks.some((q) => q.p === k.p && Math.abs(q.f - k.f0) < 3)) continue;
      const sp = speedOf(r, k.f0) || 1;
      kicks.push({ f: k.f0, p: k.p, dx: ((r.bx[k.f0 + 1] - r.bx[k.f0]) * 10) / sp, dy: ((r.by[k.f0 + 1] - r.by[k.f0]) * 10) / sp, sp, power: 1, head: k.headed });
    }
    return kicks.sort((a, b) => a.f - b.f);
  }

  // Who has it from when to when: at his feet, or in his hands (a keeper in his box, but not from a team-mate's foot).
  // In the match a keeper may walk out of his box with it. He puts it down before the line (`down`) and goes on with it at
  // his feet; with no time for that he has it at his feet from the start.
  const AHEAD = 0.7; // m he holds it in front of him
  const BACK = 0.6; // m he stands back to keep it inside (pose)
  const PUT = 6; // frames before that he lets it drop
  const inside = (r, p, f) => Math.min(BOX_X - (p === 0 ? r.px[p][f] : W - r.px[p][f]), r.py[p][f] - BOX0, BOX1 - r.py[p][f]); // m
  function holdsOf(r, kicks, inHands) { // inHands: he already had it so when this stretch began
    const feet = []; const hands = [];
    for (let f = 0; f < r.n; f++) {
      const p = r.holder[f];
      if (p < 0) continue;
      const own = (p === 0 || p === 11) && inside(r, p, f) > 0;
      const was = hands[hands.length - 1]; const had = feet[feet.length - 1];
      if (was && was.p === p && f - was.b <= 1) { was.b = f; continue; }
      if (had && had.p === p && f - had.b <= 1) { had.b = f; continue; }
      const by = own ? kicks.filter((k) => k.f <= f && k.f > f - 45).pop() : null;
      (own && (f > 0 || inHands !== false) && !(by && by.p !== p && !by.head && (by.p < 11) === (p < 11)) ? hands : feet).push({ p, a: f, b: f });
    }
    const kept = [];
    for (const h of hands) {
      let f = h.a; while (f <= h.b && inside(r, h.p, f) > AHEAD - BACK) f++;
      if (f > h.b) { kept.push(h); continue; }
      while (f > h.a && inside(r, h.p, f - 1) < AHEAD) f--;
      if (f - PUT - h.a < 7) { feet.push(h); continue; }
      kept.push({ ...h, b: f - PUT, down: true }); feet.push({ p: h.p, a: f - PUT + 1, b: h.b, dropped: true });
    }
    return { feet: feet.sort((x, y) => x.a - y.a), hands: kept };
  }

  // A ball out of the air: met with the head where his head is, and never dropped faster than it falls.
  function settle(r, shots, sizes) {
    const h = r.bh;
    for (let f = 2; f < r.n; f++) {
      for (let p = 0; p < 22; p++) {
        if (!r.starts(p, f, Track.JUMP) || h[f - 1] < 0.9 || Math.hypot(r.px[p][f] - r.bx[f], r.py[p][f] - r.by[f]) > 2) continue;
        let k = f - 1;
        while (k > 0 && h[k] > 0.05 && f - k < 40) k--;
        const shot = shots.find((s) => s.tech && Math.abs(s.f0 - f) < 2);
        const own = Math.max(0, 2 * h[f - 1] - h[f - 2] - 0.1); const want = shot ? shot.h0 : headHeight(sizes[p]);
        for (let i = k + 1; i <= f; i++) { const q = (i - k) / (f - k); h[i] = (i === f ? own : h[i]) + (want - own) * q * q; }
        break;
      }
    }
    for (const k of shots) { // headed, but it was on the ground: cleared or punted into him, it comes up at him
      if (!(k.headed || k.tech) || h[k.f0 - 1] > 0.9) continue;
      let from = k.f0 - 1;
      while (from > 1 && k.f0 - from < 7 && r.holder[from] < 0 && change(r, from) < 4) from--;
      from = Math.max(0, Math.min(from, k.f0 - 3));
      const want = k.tech ? k.h0 : headHeight(sizes[k.p]);
      for (let i = from + 1; i <= k.f0; i++) { const q = (i - from) / (k.f0 - from); h[i] = Math.max(h[i], want * q * (2 - q)); }
    }
    for (const k of shots) { // off a hand, a post or a leg it drops from the height it had
      if (k.out) continue;
      let z = k.ev.z; let v = k.ev.type === 'save' && !k.ev.caught ? 1.5 : 0;
      for (let f = Math.ceil(k.f1); f < Math.min(r.n, k.f1 + 9); f++) {
        h[f] = Math.max(h[f], z);
        v -= 0.981; z += v * 0.1;
        if (z < 0) { z = 0; v = -v * 0.4; }
      }
    }
    for (let f = 1; f < r.n; f++) if (h[f - 1] - h[f] > 1.25 || (h[f] === 0 && h[f - 1] > 0.9)) h[f] = Math.max(0, h[f - 1] - 0.62);
  }

  // ---------- where everyone is ----------
  // The record moves men by decisions: they run, stop and run again every other second. A body has weight and a man
  // looks ahead, so he takes the smoothest way that stays near it: within half a metre when he is near the ball, a metre
  // when he is far from it, and just where he was when he touched it. No two men stand in one place (the one on the ball
  // keeps his line).
  const ROOM = 0.98; // m between two men
  const NEARBY = 0.32; const AWAY = 1.05; const KEEPER = 0.5; // m off the record at most: near the ball, far from it; a keeper
  const HOLD = 0.06; // m a frame: how that grows from a touch of the ball on
  function tubeOf(r, p, marks) {
    const { n } = r; const tube = new Float32Array(n); const d = Float32Array.from({ length: n }, (_, f) => Math.hypot(r.px[p][f] - r.bx[f], r.py[p][f] - r.by[f]));
    for (let f = 0; f < n; f++) {
      let near = Infinity; for (let g = Math.max(0, f - 6); g <= Math.min(n - 1, f + 14); g++) near = Math.min(near, d[g]);
      tube[f] = lerp(NEARBY, p % 11 === 0 ? KEEPER : AWAY, smooth(5, 15, near));
      for (const k of marks) tube[f] = Math.min(tube[f], 0.02 + HOLD * Math.abs(f - k));
    }
    return gauss(tube, 1.5);
  }
  function* pathsOf(r, kicks, traps) {
    const { n } = r; const paths = []; const tubes = [];
    for (let p = 0; p <= REF; p++) {
      if (p === REF) { paths.push([gauss(r.px[p], 4), gauss(r.py[p], 4)]); break; }
      const marks = kicks.filter((k) => k.p === p).map((k) => k.f).concat(traps.filter((q) => q.p === p).map((q) => q.a));
      for (let f = 1; f < n; f++) if (r.starts(p, f, Track.JUMP) || r.flag(p, f, DIVE)) marks.push(f);
      tubes.push(tubeOf(r, p, marks)); paths.push(M.ease(r.px[p], r.py[p], tubes[p]).map((a) => gauss(a, 1.2)));
      if (p % 4 === 3) yield;
    }
    yield;
    const off = Array.from({ length: 22 }, () => [new Float32Array(n), new Float32Array(n)]);
    const own = (p, f) => r.holder[f] === p || kicks.some((k) => k.p === p && Math.abs(k.f - f) < 5);
    for (let f = 0; f < n; f++) {
      for (let round = 0; round < 4; round++) {
        let moved = false;
        for (let a = 0; a < 22; a++) {
          if (!r.on[a][f]) continue;
          const ax = paths[a][0][f] + off[a][0][f]; const ay = paths[a][1][f] + off[a][1][f];
          for (let b = a + 1; b < 22; b++) {
            let dx = paths[b][0][f] + off[b][0][f] - ax; let dy = paths[b][1][f] + off[b][1][f] - ay;
            if (dx > ROOM || dx < -ROOM || dy > ROOM || dy < -ROOM || !r.on[b][f]) continue;
            let d = Math.hypot(dx, dy);
            if (d >= ROOM) continue;
            const need = ROOM - d;
            if (d < 0.05) { dx = 0.3; dy = 1; d = Math.hypot(dx, dy); }
            const wa = own(a, f) ? 0 : own(b, f) ? 1 : 0.5;
            off[a][0][f] -= (dx / d) * need * wa; off[a][1][f] -= (dy / d) * need * wa;
            off[b][0][f] += (dx / d) * need * (1 - wa); off[b][1][f] += (dy / d) * need * (1 - wa);
            moved = true;
          }
        }
        if (!moved) break;
      }
      if (f % 40 === 39) yield;
    }
    for (let p = 0; p < 22; p++) {
      const ox = gauss(off[p][0], 2.6); const oy = gauss(off[p][1], 2.6);
      for (let f = 0; f < n; f++) {
        let dx = paths[p][0][f] + ox[f] - r.px[p][f]; let dy = paths[p][1][f] + oy[f] - r.py[p][f];
        const d = Math.hypot(dx, dy); const most = Math.max(STRAY, tubes[p][f]);
        if (d > most) { dx *= most / d; dy *= most / d; }
        paths[p][0][f] = r.px[p][f] + dx; paths[p][1][f] = r.py[p][f] + dy;
      }
    }
    return paths;
  }

  // The keepers' dives. Where he goes down he stays until he is on his feet again, then he goes back to where the
  // record has him; he is up in time for whatever he does next.
  function divesOf(r, p, path, shots, kicks) {
    const { n } = r; const dives = [];
    for (let f = 1; f < n; f++) {
      if (!r.starts(p, f, DIVE) || (dives.length && f - dives[dives.length - 1].f < 9)) continue;
      const s = r.flag(p, f, Track.DIVE_L) ? -1 : 1;
      const land = Math.min(n - 1, f + 5);
      let dx = path[0][land] - path[0][f]; let dy = path[1][land] - path[1][f];
      if (Math.hypot(dx, dy) < 0.5 || Math.sign(dy) !== s) { dx = p < 11 ? 0.2 : -0.2; dy = s; }
      const l = Math.hypot(dx, dy);
      const shot = shots.find((k) => f >= k.f0 - 4 && f <= k.f1 + 4);
      const beaten = !!shot && shot.ev.type === 'goal';
      const flat = 1 - smooth(0.7, 1.9, shot ? shot.height(clamp(f + 3.4, shot.f0, shot.f1)) : 0.6);
      const d = { f, land, dx: dx / l, dy: dy / l, flat, rise: lerp(2.3, 0.35, flat), rest: beaten ? 1.25 : 0.85, long: beaten ? 1.55 : 0.95 };
      let next = Infinity;
      for (let k = f + 9; k < n && next === Infinity; k++) if (r.starts(p, k, DIVE) || r.starts(p, k, Track.JUMP)) next = k;
      kicks.forEach((k) => { if (k.p === p && k.f > f + 8) next = Math.min(next, k.f - 3); });
      const spare = (next - f) / 10;
      if (spare < d.rest + d.long) { const k = Math.max(0.78, spare) / (d.rest + d.long); d.rest = Math.max(0.33, d.rest * k); d.long = Math.max(0.42, spare === Infinity ? d.long : Math.max(0.78, spare) - d.rest); }
      d.up = f + (d.rest + d.long) * 10; d.by = next;
      dives.push(d);
    }
    dives.forEach((d, i) => stayDown(path, d, i + 1 < dives.length ? dives[i + 1].f : n));
    return dives;
  }

  // Lying where he went down until he is up, then after the man of the record, at a pace he can run (or be there for `by`).
  const CHASE = 7.4; const SPURT = 0.75; // m/s; m/s a frame
  function stayDown(path, d, stop) {
    const from = [path[0].slice(), path[1].slice()]; const n = from[0].length; const sx = from[0][d.land]; const sy = from[1][d.land];
    let x = sx; let y = sy; let vx = 0; let vy = 0; let f = d.land;
    for (; f < stop && f < d.up; f++) { const slide = 0.32 * (1 - Math.exp(-(f - d.land) / 1.6)); x = sx + d.dx * slide; y = sy + d.dy * slide; path[0][f] = x; path[1][f] = y; }
    for (; f < stop; f++) {
      const g = Math.min(n - 1, f + 1); const ex = from[0][f] - x; const ey = from[1][f] - y; const far = Math.hypot(ex, ey);
      if (far < 0.12 && f > d.up + 2) break;
      let wx = (from[0][g] - from[0][f]) * 10 + ex / 0.45; let wy = (from[1][g] - from[1][f]) * 10 + ey / 0.45; const w = Math.hypot(wx, wy); const most = Math.max(CHASE, d.by > f ? (Math.hypot(from[0][Math.min(n - 1, d.by)] - x, from[1][Math.min(n - 1, d.by)] - y) / (d.by - f)) * 12 : 0);
      if (w > most) { wx *= most / w; wy *= most / w; }
      const ax = wx - vx; const ay = wy - vy; const a = Math.hypot(ax, ay); const spurt = SPURT * Math.max(1, most / CHASE); const k = a > spurt ? spurt / a : 1; vx += ax * k; vy += ay * k; x += vx / 10; y += vy / 10; path[0][f] = x; path[1][f] = y;
    }
    d.back = f;
    for (let k = 0; k < 6 && f + k < stop; k++) { const w = 1 - (k + 1) / 7; path[0][f + k] = from[0][f + k] + (x - from[0][Math.max(0, f - 1)]) * w; path[1][f + k] = from[1][f + k] + (y - from[1][Math.max(0, f - 1)]) * w; }
  }

  // A man who is fouled (DOWN) goes over the way he was running, lies there a while and gets up.
  function fallsOf(r, p, path, kicks, holds) {
    const { n } = r; const falls = [];
    for (let f = 2; f < n - 3; f++) {
      if (!r.starts(p, f, Track.DOWN) || (falls.length && f < falls[falls.length - 1].up)) continue;
      let dx = path[0][f] - path[0][f - 2]; let dy = path[1][f] - path[1][f - 2]; const l = Math.hypot(dx, dy);
      if (l < 0.12) { dx = p < 11 ? 1 : -1; dy = 0.3; }
      const k = Math.hypot(dx, dy); const d = { f, land: Math.min(n - 1, f + 3), dx: dx / k, dy: dy / k, flat: 1, rest: 1.15, long: 1.1, fall: true };
      const next = Math.min(...kicks.filter((q) => q.p === p && q.f > f + 6).map((q) => q.f - 3), ...holds.filter((q) => q.p === p && q.a > f + 6).map((q) => q.a - 2), Infinity);
      let go = f + 3; while (go < Math.min(n - 1, f + 26) && Math.hypot(path[0][go + 1] - path[0][go], path[1][go + 1] - path[1][go]) < 0.3) go++; // (the record has him running again)
      const spare = Math.max(1.2, Math.min(next - f, go - f + 4) / 10); if (spare < d.rest + d.long) { d.rest = Math.max(0.62, spare * 0.5); d.long = Math.max(0.58, spare - d.rest); }
      d.up = f + (d.rest + d.long) * 10; d.by = next;
      stayDown(path, d, n); falls.push(d);
    }
    return falls;
  }

  // ---------- set pieces ----------
  // The record has the taker stand on the ball, or arrive as it leaves. Drawn, he stands off it, runs up and strikes it
  // at the recorded moment; at a throw-in he stands outside with the ball in his hands.
  const RUNUP = { corner: [2.7, 0.62], freekick: [3, 0.6], penalty: [3.9, 0.42], goalkick: [3.4, 0.46] }; // m behind the ball, rad round to the side of the foot he stands on
  const RUN = 10; const OUTSIDE = 0.45; // frames; m
  function takersOf(r, waits, kicks, looks, paths) {
    const list = [];
    for (const w of waits) {
      if (w.kick < 2 || w.kick > r.n - 4) continue;
      const k = kicks.find((q) => Math.abs(q.f - w.kick) < 3); if (!k) continue;
      const [px, py] = paths[k.p]; const x = r.bx[k.f]; const y = r.by[k.f]; const K = k.f;
      if (w.type === 'throwin') {
        k.thrown = true; const line = y < MID ? -OUTSIDE : H + OUTSIDE; const a = Math.max(0, w.from);
        for (let f = a; f < Math.min(r.n, K + 12); f++) { const g = (w.from <= 0 ? 1 : smooth(a, K - 8, f)) * (1 - smooth(K + 3, K + 12, f)); px[f] = lerp(px[f], x, g); py[f] = lerp(py[f], line, g); }
        let ready = w.from <= 0 ? 0 : Math.max(w.to, a + 1); while (ready > 0 && ready < K - 8 && Math.hypot(px[ready] - x, py[ready] - y) > 1.1) ready++; // (picked up when he is there)
        list.push({ p: k.p, type: w.type, a, ready, kick: K, b: K + 12 });
        continue;
      }
      const up = RUNUP[w.type]; if (!up || k.head) continue;
      const sg = looks[k.p].foot ? -1 : 1; const rx = -k.dy * sg; const ry = k.dx * sg; // to the side he comes from
      const sx = x - (k.dx * Math.cos(up[1]) - rx * Math.sin(up[1])) * up[0]; const sy = y - (k.dy * Math.cos(up[1]) - ry * Math.sin(up[1])) * up[0];
      const hx = x - k.dx * 0.44 + rx * 0.24; const hy = y - k.dy * 0.44 + ry * 0.24; // where he strikes it from
      const go = K - RUN; const a = Math.max(0, w.from);
      if (w.from > 0 && (go - 2 - a < 8 || Math.hypot(px[a] - sx, py[a] - sy) / ((go - 2 - a) / 10) > 6.5)) continue; // (no time to get there: he takes it as he comes)
      const from = [px.slice(), py.slice()]; const ex = (hx - sx) / RUN; const ey = (hy - sy) / RUN;
      for (let f = a; f < Math.min(r.n, K + 14); f++) {
        if (f <= go) { const g = w.from > 0 ? smooth(a, go - 2, f) : 1; px[f] = lerp(from[0][f], sx, g); py[f] = lerp(from[1][f], sy, g); } else if (f <= K) { const t = (f - go) / RUN; const g = t * t * (1.7 - 0.7 * t); px[f] = lerp(sx, hx, g); py[f] = lerp(sy, hy, g); } else {
          const on = 3 * (1 - Math.exp(-(f - K) / 3)); const g = smooth(K + 1, K + 13, f); // (it carries him on a step)
          px[f] = lerp(hx + ex * on, from[0][f], g); py[f] = lerp(hy + ey * on, from[1][f], g);
        }
      }
      list.push({ p: k.p, type: w.type, a, kick: K, b: K + 14 });
    }
    return list;
  }

  // Out of a keeper's hands: rolled along the grass, thrown over his shoulder, or, if he has had it for a second and it
  // goes far, dropped onto his foot.
  function releasesOf(r, hands, kicks, waits, looks) {
    const list = [];
    for (const h of hands) {
      if (h.down) { list.push({ p: h.p, a: h.a, f: h.b, kind: 'drops', dx: 0, dy: 0, hand: 1, off: null, from: null, spot: null }); continue; }
      const f = h.b; const to = f + 3; if (f < 4 || to > r.n - 3 || waits.some((w) => Math.abs(w.kick - f) < 5) || hands.some((x) => x.a > f && x.a < f + 7)) continue; // (a set piece; or he has it back at once: a scramble)
      const dx = r.bx[to] - r.bx[f]; const dy = r.by[to] - r.by[f]; const d = Math.hypot(dx, dy); if (d < 1) continue; // (put down at his feet)
      let high = 0; for (let k = f; k < Math.min(r.n, f + 25) && (k < f + 3 || r.holder[k] < 0); k++) high = Math.max(high, r.bh[k]);
      const kind = f - h.a >= 9 && d > 5.8 && high > 0.8 ? 'punts' : high > 0.8 ? 'throws' : 'rolls';
      for (const k of kicks) if (k.p === h.p && Math.abs(k.f - f) < 4) k.thrown = true;
      list.push({ p: h.p, a: h.a, f, kind, dx: dx / d, dy: dy / d, hand: looks[h.p].foot, off: null, from: null, spot: null });
    }
    return list;
  }

  // ---------- a scene ----------
  function* build({ track, events, seed, men: on, dead }, scene, before) {
    const prev = before && before.a0 + before.n > Math.round(scene.a * 10) ? before : null; // (nothing goes on from a scene that ended before this one)
    const end = (track.n - 1) / 10; const film = scene.who !== undefined; // (a piece of the whole match, not a highlight)
    const wa = prev ? Math.max(prev.a, scene.a - PAD) : scene.a; const wb = scene.seam ? Math.min(end, scene.b + PAD) : scene.b;
    const a0 = Math.round(wa * 10);
    const n = Math.round((wb - wa) * 10) + 1;
    const u0 = Math.round(scene.a * 10) - a0; const u1 = Math.round(scene.b * 10) - a0;
    const since = prev ? a0 - prev.a0 : 0; // prev's frame that is this one's first
    const r = read(track, a0, n);
    yield;
    const who = on(film ? scene.who : Math.min(...scene.shots.concat(scene.cards).map((e) => e.t)));
    const looks = who.map((w) => Looks.get(w.id)).concat(Looks.referee(seed));
    const sizes = looks.map((l) => (SCALE * l.h) / 183);

    const shots = shotsOf(r, film ? { shots: events.filter((e) => (e.type === 'goal' || e.type === 'save' || e.type === 'miss') && e.t > wa + 0.15 && e.t <= wb) } : scene, sizes);
    const { hidden, waits } = fetched(r, dead || Scenes.deadBalls({ events, track }), track, shots);
    const after = shots.filter((k) => k.out).map((k) => beyond(r, k, waits));
    const goal = shots.find((k) => k.ev.type === 'goal' && k.ev.t <= scene.b + 1e-6) || null;
    const goalF = goal ? goal.f1 : Infinity;
    const net = goal && goal.out ? after[shots.filter((k) => k.out).indexOf(goal)].net : null;
    const recorded = r.bh.slice(); // (heights as they were, to tell a chest from a foot)
    settle(r, shots, sizes);
    const kicks = kicksOf(r, hidden, shots);
    const { feet: holds, hands } = holdsOf(r, kicks, prev && prev.hands.some((q) => q.p === r.holder[0] && since >= q.a && since <= q.b));
    const arrives = (q) => !q.dropped && q.a > 1 && speedOf(r, q.a - 1) > 4 && !hidden[q.a - 1];
    const traps = holds.filter((q) => arrives(q) && !r.flag(q.p, q.a, Track.JUMP));
    for (const q of traps) { // brought down with the chest: it is there when he meets it, and drops at his feet
      q.chest = recorded[q.a - 1] > 0.95; if (!q.chest) continue; const top = 1.36 * sizes[q.p]; const h0 = r.bh[Math.max(0, q.a - 4)];
      for (let i = -3; i <= 6 && q.a + i < n; i++) if (q.a + i > 0) r.bh[q.a + i] = i <= 0 ? lerp(h0, top, (i + 4) / 4) : Math.max(0, top - 0.049 * 1.1 * i * i);
    }

    yield;
    const paths = yield* pathsOf(r, kicks, traps);
    yield;
    const dives = Array.from({ length: 23 }, () => []);
    for (const p of [0, 11]) dives[p] = divesOf(r, p, paths[p], shots, kicks);
    for (let p = 0; p < 22; p++) { const falls = fallsOf(r, p, paths[p], kicks, holds); if (falls.length) dives[p] = dives[p].concat(falls).sort((x, y) => x.f - y.f); }
    for (const k of shots) {
      if (!Acro.KINDS[k.tech] || dives[k.p].some((d) => d.f < k.f0 + 14 && (d.up || d.f) > k.f0 - 8)) continue;
      const strike = kicks.find((q) => q.p === k.p && Math.abs(q.f - k.f0) < 3); const [px, py] = paths[k.p]; const own = looks[k.p].foot; let d = null; let by = null;
      for (const foot of [own, 1 - own]) { // with whichever foot he has less far to go
        const e = Acro.plan(k.tech, k.f0, foot, strike ? strike.dx : k.dir, strike ? strike.dy : 0); const [x, y] = Acro.stand(e, sizes[k.p], r.bx[k.f0], r.by[k.f0]); const go = [x - px[k.f0], y - py[k.f0]];
        if (!d || Math.hypot(...go) < Math.hypot(...by) - 0.3) { d = e; by = go; }
      }
      if (d.f < 3) continue;
      for (let f = 0; f < n; f++) { const w = smooth(k.f0 - 17, k.f0 - 3, f); px[f] += by[0] * w; py[f] += by[1] * w; }
      if (strike) strike.thrown = true; d.k = k; k.acro = d; stayDown(paths[k.p], d, n); dives[k.p].push(d); dives[k.p].sort((x, y) => x.f - y.f);
    }
    const releases = releasesOf(r, hands, kicks, waits, looks);
    const takers = takersOf(r, waits, kicks, looks, paths);
    const joy = goal && who[goal.p] ? Joy.plan(r, paths, goal, goalF, Joy.kindOf(who[goal.p].id, looks[goal.p])) : null;
    if (prev) for (let p = 0; p < 23; p++) { // what has been seen of a man before this piece began stays as it was, and then he comes over to this one's path
      const m = prev.men[p]; const to = Math.min(n - 1, u0 + 32);
      for (let f = 0; f <= to; f++) { const w = smooth(u0 + 8, u0 + 32, f); const u = Math.min(prev.n - 1, f + since); paths[p][0][f] = lerp(m.x(u), paths[p][0][f], w); paths[p][1][f] = lerp(m.y(u), paths[p][1][f], w); }
    }
    // the wall at a direct free kick: who jumps at it, and whoever stands at his shoulder
    const walls = [];
    for (const t of takers) {
      if (t.type !== 'freekick' || !events.some((e) => e.type === 'freekick' && e.direct && Math.abs(e.t * 10 - a0 - t.kick) < 2)) continue;
      const far = (q) => Math.hypot(r.px[q][t.kick] - r.bx[t.kick], r.py[q][t.kick] - r.by[t.kick]); const them = []; for (let q = t.p < 11 ? 12 : 1; q < (t.p < 11 ? 22 : 11); q++) if (r.on[q][t.kick] && far(q) > 5.5 && far(q) < 12) them.push(q);
      const jump = (q) => { for (let f = t.kick - 1; f < Math.min(n, t.kick + 11); f++) if (r.starts(q, f, Track.JUMP)) return f; return -1; };
      const up = them.filter((q) => jump(q) >= 0); const beside = (q) => up.some((o) => o !== q && Math.hypot(r.px[q][t.kick] - r.px[o][t.kick], r.py[q][t.kick] - r.py[o][t.kick]) < 1.35);
      for (const q of them) if (up.includes(q) || beside(q)) walls.push({ p: q, a: t.a, b: t.kick + 10, jump: jump(q) });
    }
    // the ball stays at the feet of the man who has it
    for (const q of holds) for (let f = q.a; f <= q.b; f++) { r.bx[f] += paths[q.p][0][f] - r.px[q.p][f]; r.by[f] += paths[q.p][1][f] - r.py[q.p][f]; }
    // Who waits for the ball meets it in front of him, on the line it comes along: at a tenth of a second a frame the
    // record often has it past him by then. (comes: from where, radians; opens: how far he turns to it, 0 on the run)
    for (const q of traps) {
      const [px, py] = paths[q.p]; const a = q.a; if (a < 5) { q.opens = 0; continue; }
      const v = Math.hypot(px[Math.min(n - 1, a + 1)] - px[a - 1], py[Math.min(n - 1, a + 1)] - py[a - 1]) * 5; q.comes = Math.atan2(r.by[a - 4] - py[a], r.bx[a - 4] - px[a]); q.opens = 0.94 * (1 - smooth(2.6, 4.6, v)); if (q.chest) continue;
      const c = Math.cos(q.comes); const s = Math.sin(q.comes); const along = (f) => (r.bx[f] - px[a]) * c + (r.by[f] - py[a]) * s; const x = r.bx[a] - px[a]; const y = r.by[a] - py[a]; const side = y * c - x * s;
      const front = Math.max(along(a), Math.min(0.4, along(a - 1) - 0.02)); const wide = clamp(side, -0.4, 0.4);
      r.bx[a] = lerp(r.bx[a], px[a] + front * c - wide * s, q.opens); r.by[a] = lerp(r.by[a], py[a] + front * s + wide * c, q.opens);
    }
    const X = sampler(r.bx); const Y = sampler(r.by); const Z = sampler(r.bh);

    // A shot that is blocked: in the record it passes the man by a metre or two. The one it names, if he is near enough,
    // or else whoever is nearest puts a leg in, and the ball is bent to it.
    for (const k of shots) {
      if (!k.ev.deflected) continue;
      const first = k.dir > 0 ? 11 : 0; const named = k.ev.by === undefined ? -1 : first + k.ev.by; let best = null;
      for (let u = k.out ? k.f0 + 0.6 : k.f1; u <= k.f1; u += 0.25) {
        const bx = lin(r.bx, u); const by = lin(r.by, u); const f = clamp(Math.round(u), 0, n - 1);
        for (let q = first; q < first + 11; q++) { if (!r.on[q][f] || q === first) continue; const dx = lin(paths[q][0], u) - bx; const dy = lin(paths[q][1], u) - by; const d = Math.hypot(dx, dy); const much = d - (q === named ? 1 : 0); if (d < 2.4 && (!best || much < best.much)) best = { p: q, f: u, dx, dy, d, much }; }
      }
      if (best) { const by = Math.max(0, best.d - 0.75) / (best.d || 1); k.block = { p: best.p, f: best.f, dx: best.dx * by, dy: best.dy * by }; }
    }

    // ---------- men ----------
    const men = [];
    for (let p = 0; p < 23; p++) { men.push(manOf(p)); yield; }
    function manOf(p) {
      const [xs, ys] = paths[p]; const rand = rng((seed ^ Math.imul(p + 1, 0x9e3779b1)) >>> 0); // (the same man all match long)
      const at = (a, f) => a[clamp(f, 0, n - 1)];
      const slope = (a) => Float32Array.from({ length: n }, (_, f) => (at(a, f + 1) - at(a, f - 1)) * (f === 0 || f === n - 1 ? 10 : 5));
      const vx = both(slope(xs), 0.7); const vy = both(slope(ys), 0.7);
      const sp = vx.map((v, f) => Math.hypot(v, vy[f]));
      // He faces the way he runs. Slow, he watches the ball; slow with the ball, he looks where he will play it, until
      // then up the pitch. Kept as angles: he turns round, at up to about 330 degrees a second, where a direction
      // smoothed as an arrow would shrink to nothing and come out on the other side at once.
      const facing = new Float32Array(n);
      const comes = joy && joy.mates[p] !== undefined ? joy.mates[p] : Infinity; const [jx, jy] = paths[goal ? goal.p : 0]; // (from then on he looks at the scorer)
      for (let f = 0; f < n; f++) {
        let dx = (f > comes ? jx[f] : r.bx[f]) - xs[f]; let dy = (f > comes ? jy[f] : r.by[f]) - ys[f]; const d = Math.hypot(dx, dy) || 1; dx /= d; dy /= d; const w = smooth(0.8, 3.6, sp[f]); const s = sp[f] || 1;
        if (r.holder[f] === p) { const k = kicks.find((q) => q.p === p && q.f >= f && q.f < f + 14); dx = k ? k.dx : p < 11 ? 1 : -1; dy = k ? k.dy : 0; }
        const a = Math.atan2(lerp(dy, vy[f] / s, w), lerp(dx, vx[f] / s, w));
        facing[f] = f ? facing[f - 1] + around(a - facing[f - 1]) : a;
      }
      const turn = gauss(facing, 2.2);
      // towards (dx, dy) from frame a to b, as strongly as w(f) says; which way round is settled once, at frame `at`
      const towards = (at, dx, dy, a, b, w) => { const to = turn[at] + around(Math.atan2(dy, dx) - turn[at]); for (let f = Math.max(0, a); f < Math.min(n, b); f++) turn[f] += (to - turn[f]) * w(f); };
      for (const k of kicks) if (k.p === p) towards(k.f, k.dx, k.dy, k.f - 8, k.f + 9, (f) => 0.6 * Math.exp(-(((f - k.f) / 2.6) ** 2)));
      for (const q of traps) { // he opens up to a ball that comes to him, half towards where he goes with it; not on the run
        if (q.p !== p || !q.opens) continue;
        const to = q.comes + clamp(around(turn[Math.min(n - 1, q.a + 8)] - q.comes), -0.95, 0.95); towards(q.a, Math.cos(to), Math.sin(to), q.a - 11, q.a + 8, (f) => q.opens * Math.exp(-(((f - q.a) / 4.4) ** 2)));
      }
      for (const l of releases) if (l.p === p && l.kind !== 'drops') towards(l.f, l.dx, l.dy, l.f - 9, l.f + 9, (f) => 0.95 * Math.exp(-(((f - l.f) / 4) ** 2)));
      if (joy && joy.p === p && joy.still && joy.kind !== 'slide') towards(Math.min(n - 1, joy.f), 0.001, joy.kind === 'siu' ? -1 : 1, joy.f - 4, n, (f) => smooth(joy.f - 4, joy.f + 1, f)); // (to the main stand; he leaps round to it)
      for (const d of dives[p]) { // on the grass as he went down, then up facing the way he dived
        const at0 = clamp(Math.round(d.f), 0, n - 1); if (d.acro) towards(at0, d.hx, d.hy, at0 - 9, at0 + 1, (f) => smooth(at0 - 9, at0 - 1, f));
        const down = turn[at0]; if (!d.acro) { d.hx = Math.cos(down); d.hy = Math.sin(down); }
        const rises = Math.ceil(d.f + d.rest * 10);
        towards(Math.min(n - 1, Math.round(d.up) + 7), d.dx, d.dy, rises, n, (f) => 1 - smooth(d.up + 1, d.up + 13, f));
        for (let f = at0; f < Math.min(n, rises); f++) turn[f] = down;
      }
      const hx = turn.map(Math.cos); const hy = turn.map(Math.sin);
      // eyes on the ball, as far as a neck turns (radians from where he faces)
      const glance = gauss(Float32Array.from({ length: n }, (_, f) => {
        const g = Math.min(n - 1, f + 1);
        return clamp(around(Math.atan2(r.by[g] - ys[f], r.bx[g] - xs[f]) - turn[f]), -1.25, 1.25) * (f > goalF + 3 ? 0.2 : 0.9);
      }), 1.6);
      const w = p === REF ? { id: null, name: '', no: 0, gk: false, side: 'ref' } : who[p];
      const mine = holds.filter((q) => q.p === p);
      const withBall = Float32Array.from({ length: n }, (_, f) => (mine.some((q) => f >= q.a + 1 && f <= q.b) ? 1 : 0));
      const m = {
        ...w, p, S: sizes[p], look: looks[p], foot: looks[p].foot, x: sampler(xs), y: sampler(ys), sp, hx, hy, glance, ax: both(slope(vx), 0.4), ay: both(slope(vy), 0.4),
        ball: mine.length ? gauss(withBall, 1.2) : null, on: p === REF ? null : r.on[p],
        stride: 0.95 + rand() * 0.1, arm: 0.8 + rand() * 0.45, lean: (rand() - 0.5) * 0.09, elbow: (rand() - 0.5) * 0.5, bob: 0.8 + rand() * 0.4, still: new Set(), wait: 0.25 + rand() * 0.6, // his own way of moving
        dives: dives[p], leaves: -1, jumps: [], acts: [], moves: [], heads: [], saves: [], pushes: [], face: [1, 0], feet: [{}, {}], J: new Float32Array(Body.NJ * 3), q: new Float32Array(Body.NP), down: 0,
      };
      if (p !== REF) for (let f = 1; f < n; f++) if (r.starts(p, f, Track.JUMP) && !shots.some((k) => k.p === p && k.tech && Math.abs(k.f0 - f) < 4)) m.jumps.push(f);
      if (p !== REF) for (let f = 0; f < n && m.leaves < 0; f++) if (r.flag(p, f, Track.LEAVING)) m.leaves = f;
      Gait.plan(m, n, m.S, prev && prev.men[p], since);
      // what he does with the ball, and with which foot: his own, unless it is clearly on the other side
      const act = (kind, f, dx, dy, size) => {
        const x = m.x(f); const y = m.y(f); const l = Math.hypot(hx[f], hy[f]) || 1;
        const lat = ((r.bx[f] - x) * -hy[f] + (r.by[f] - y) * hx[f]) / l;
        m.acts.push({ kind, f, t: f / 10, foot: lat > 0.24 ? 1 : lat < -0.24 ? 0 : m.foot, dx, dy, size, px: x, py: y });
      };
      for (const k of kicks) {
        if (k.p === p && k.head && !k.thrown) m.heads.push({ f: k.f, off: null });
        if (k.p !== p || k.head || k.thrown) continue;
        const strike = shots.some((s) => s.p === p && Math.abs(s.f0 - k.f) < 2);
        const far = strike || k.power > 0.6 || r.bh[Math.min(n - 1, k.f + 2)] > 0.7;
        act(far ? 'shot' : 'pass', k.f, k.dx, k.dy, strike ? 1 : far ? 0.82 : lerp(0.8, 1, k.power));
      }
      for (const q of traps) {
        if (q.p !== p || m.acts.some((k) => Math.abs(k.f - q.a) < 3)) continue;
        const dx = r.bx[q.a] - m.x(q.a); const dy = r.by[q.a] - m.y(q.a); const d = Math.hypot(dx, dy) || 1;
        if (!q.chest && sp[q.a] > 3.2 && dx * hx[q.a] + dy * hy[q.a] < 0.05) continue; // (on the run, from behind: he lets it by and takes it in his stride)
        act(q.chest ? 'chest' : 'trap', q.a, dx / d, dy / d, 1);
      }
      if (p !== REF) movesOf(m, act);
      return m;
    }
    // What he does besides: duels, the wall, throw-ins, how he takes a shot that did not go in.
    function movesOf(m, act) {
      const { p } = m; const free = (f, by) => !m.acts.some((k) => Math.abs(k.f - f) < by) && !m.dives.some((d) => f > d.f - 3 && f < d.up);
      const toBall = (f) => { const dx = r.bx[f] - m.x(f); const dy = r.by[f] - m.y(f); const d = Math.hypot(dx, dy) || 1; return [dx / d, dy / d, d]; };
      for (const e of events) {
        const f = Math.round(e.t * 10) - a0; if (e.type !== 'dribble' || f < 4 || f > n - 5 || p !== (e.side === 'home' ? 11 : 0) + e.by) continue;
        const [dx, dy, d] = toBall(f); if (d > 2 || !free(f, 4)) continue;
        if (!e.ok) { act('tackle', f, dx, dy, 1); m.acts[m.acts.length - 1].at = true; } else m.moves.push({ kind: 'beaten', f, side: dx * -m.hy[f] + dy * m.hx[f] > 0 ? -1 : 1 });
      }
      for (const k of shots) if (k.block && k.block.p === p) { const f = clamp(Math.round(k.block.f), 1, n - 2); const [dx, dy] = toBall(f); m.acts = m.acts.filter((q) => Math.abs(q.f - f) > 4); act('tackle', f, dx, dy, 1); const a = m.acts[m.acts.length - 1]; a.t = k.block.f / 10; a.at = true; }
      for (const t of takers) if (t.p === p && t.type === 'throwin') m.moves.push({ kind: 'throwin', f: t.kick, a: t.ready, b: t.kick + 6, side: 1 });
      for (const w of walls) if (w.p === p) { m.moves.push({ kind: 'wall', f: w.a, a: w.a, b: w.b, side: 1 }); if (w.jump >= 0) m.still.add(w.jump); }
      for (const k of shots) {
        if (k.p !== p || k.ev.type === 'goal' || shots.some((q) => q !== k && q.f0 > k.f1 && q.f0 < k.f1 + 14)) continue;
        const f = Math.max(Math.ceil(k.f1) + 3, k.acro ? Math.ceil(k.acro.up) + 2 : 0); const z = rng((seed ^ Math.imul(a0 + f, 0x2c1b3c6d) ^ p) >>> 0)(); // (the same in whichever piece it is seen)
        const kind = k.ev.woodwork || k.ev.xg > 0.2 || z < 0.35 ? 'holdsHead' : z < 0.62 ? 'spreadsArms' : z < 0.8 ? 'bendsOver' : 'claps';
        const next = Math.min(...m.acts.filter((q) => q.f > f).map((q) => q.f - 5), ...holds.filter((q) => q.p === p && q.a > f).map((q) => q.a - 5), ...m.jumps.filter((q) => q > f).map((q) => q - 6), Infinity);
        if (next - f >= 9) m.moves.push({ kind, f, b: Math.min(f + Moves.SPAN[kind][1] * 10, next), side: z * 10 % 1 < 0.5 ? 1 : -1, reaction: true });
      }
      if (m.gk) for (const k of shots) if (k.keeper === p) m.saves.push({ k, off: null });
      for (const l of releases) {
        if (l.p !== p) continue;
        if (l.kind === 'drops') { m.moves.push({ kind: 'holdsOut', f: l.f + 3.5, side: 1 }); continue; }
        if (l.kind !== 'punts') { m.moves.push({ kind: l.kind, f: l.f, side: l.hand ? 1 : -1 }); continue; }
        l.spot = [m.x(l.f) + l.dx * 0.66, m.y(l.f) + l.dy * 0.66, 0.5]; m.moves.push({ kind: 'holdsOut', f: l.f, side: 1 });
        m.acts.push({ kind: 'shot', f: l.f, t: l.f / 10, foot: m.foot, dx: l.dx, dy: l.dy, size: 1, px: m.x(l.f), py: m.y(l.f), spot: l.spot });
      }
    }

    // ---------- the ball ----------
    // At his feet it goes from touch to touch (Dribble). What has been seen of it before this piece began stays as it was.
    const dribbles = holds.map((q) => {
      const m = men[q.p]; const k = kicks.find((x) => x.p === q.p && Math.abs(x.f - q.b) < 4); const end = k ? Math.min(q.b, k.f) : q.b; if (end <= q.a) return null;
      const them = m.p < 11 ? 11 : 0; const near = (u) => { const f = clamp(Math.round(u), 0, n - 1); let d = 99; for (let o = them; o < them + 11; o++) if (r.on[o][f]) d = Math.min(d, Math.hypot(paths[o][0][f] - m.x(f), paths[o][1][f] - m.y(f))); return d; };
      const man = { x: 0, y: 0, hx: 1, hy: 0 }; let was = null;
      const seen = prev && q.a < u0 + 20 ? prev.dribbles.find((d) => d.p === q.p && d.a - since <= q.a + 1 && d.b - since > q.a) : null;
      if (seen) { was = seen.touches.map((t) => ({ ...t, u: t.u - since })).filter((t) => t.u <= u0 + 20); if (!was.length) was = null; }
      const touches = Dribble.plan({
        steps: Gait.contacts(m, m.S), a: q.a, b: end, from: [r.bx[q.a], r.by[q.a]], to: [r.bx[end], r.by[end]], first: q.chest ? 6.5 : Dribble.SOON, was, near,
        man: (u) => { man.x = m.x(u); man.y = m.y(u); man.hx = lin(m.hx, u); man.hy = lin(m.hy, u); return man; }, speed: (u) => lin(m.sp, u), rand: (u) => rng((seed ^ Math.imul(a0 + Math.round(u), 0x2545f491) ^ q.p) >>> 0)(),
      });
      m.pushes = m.pushes.concat(touches.filter((t) => t.foot >= 0));
      return { p: q.p, a: q.a, b: end, touches };
    }).filter(Boolean);
    const bent = (u, o) => {
      for (const k of shots) {
        if (!k.block || u < k.f0 || u > k.block.f + 8) continue;
        const w = u < k.block.f ? clamp((u - k.f0) / (k.block.f - k.f0 || 1), 0, 1) ** 2 : 1 - smooth(k.block.f, k.block.f + 8, u);
        o[0] += k.block.dx * w; o[1] += k.block.dy * w;
      }
      for (const q of traps) { // (onto his chest: the record has it at his feet at once)
        if (!q.chest || u < q.a - 4 || u > q.a + 5) continue;
        const m = men[q.p]; const w = smooth(q.a - 4, q.a, u) * (1 - smooth(q.a, q.a + 5, u)); const dx = X(q.a) - m.x(q.a); const dy = Y(q.a) - m.y(q.a); const d = Math.hypot(dx, dy) || 1; const by = Math.max(0, d - 0.3) / d;
        o[0] -= dx * by * w; o[1] -= dy * by * w;
      }
      return o;
    };
    function free(u, o) { // wherever it is, but in somebody's hands
      for (const b of after) {
        if (u < b.from || u >= b.to) continue;
        const i = clamp((u - b.from) * 10, 0, b.at.length / 3 - 2); const k = Math.floor(i); const t = i - k;
        for (let j = 0; j < 3; j++) o[j] = lerp(b.at[k * 3 + j], b.at[k * 3 + 3 + j], t);
        return bent(u, o);
      }
      const shot = shots.find((k) => u >= k.f0 && u < k.f1);
      o[0] = X(u); o[1] = Y(u); o[2] = (shot ? Math.max(0, shot.height(u)) : Math.max(0, Z(u))) + BALL;
      if (!shot) { const d = dribbles.find((x) => u >= x.a && u <= x.b); if (d) Dribble.at(d.touches, u, o); }
      return bent(u, o);
    }
    const HELD = new Float32Array(Body.NJ * 3);
    const between = (J, j) => (J[Body.WL * 3 + j] + J[Body.WL * 3 + 3 + j]) / 2; // his hands
    function ball(u, o) {
      free(u, o);
      for (const t of takers) { // a throw-in: in his hands, and on from there into the flight of the record
        if (t.type !== 'throwin' || u <= t.ready || u > t.kick + 5) continue;
        if (u <= t.kick) {
          pose(men[t.p], u, 0, HELD); const w = t.ready > 0 ? smooth(t.ready, t.ready + 4, u) : 1;
          for (let j = 0; j < 3; j++) o[j] = lerp(o[j], between(HELD, j), w);
        } else {
          if (!t.off) { const from = free(t.kick, [0, 0, 0]); pose(men[t.p], t.kick, 0, HELD); t.off = from.map((v, j) => between(HELD, j) - v); }
          const w = 1 - smooth(t.kick, t.kick + 5, u); for (let j = 0; j < 3; j++) o[j] += t.off[j] * w;
        }
        return o;
      }
      const l = releases.find((x) => u > x.f - 6 && u < x.f + 6);
      if (l) return letGo(l, u, o);
      const q = hands.find((h) => u >= h.a && u <= h.b);
      if (!q) return o;
      pose(men[q.p], u, 0, HELD);
      const w = smooth(q.a, q.a + 1.6, u) * (1 - smooth(q.b - 1, q.b, u));
      for (let j = 0; j < 3; j++) o[j] = lerp(o[j], between(HELD, j), w);
      o[2] = Math.max(BALL, o[2]);
      return o;
    }
    // from both his hands into one, or down onto his foot; then from there into the flight of the record
    const DROP = 3.4; // frames from his hands to his foot
    function grasp(J, l, u, o) { // where he holds it
      const w = !l || l.kind === 'punts' || l.kind === 'drops' ? 0 : smooth(l.f - 5.5, l.f - 3.6, u); const h = (Body.WL + (l ? l.hand : 0)) * 3; const e = (Body.EL + (l ? l.hand : 0)) * 3;
      for (let j = 0; j < 3; j++) o[j] = lerp(between(J, j), J[h + j] + (J[h + j] - J[e + j]) * 0.42, w); // (beyond his wrist)
      return o;
    }
    const inHand = (l, u, o) => { pose(men[l.p], u, 0, HELD); return grasp(HELD, l, u, o); };
    function letGo(l, u, o) {
      if (u > l.f) {
        if (!l.off) { const at = l.spot || inHand(l, l.f, [0, 0, 0]); l.off = free(l.f, [0, 0, 0]).map((v, j) => at[j] - v); }
        const w = 1 - smooth(l.f, l.f + 6, u); const z = o[2] + l.off[2] * w; const s = (u - l.f) / 10; const top = l.kind === 'drops' ? BALL + l.off[2] - 4.905 * s * s : z; for (let j = 0; j < 2; j++) o[j] += l.off[j] * w; o[2] = l.kind === 'drops' ? Math.max(o[2], top) : z;
      } else if (l.spot && u > l.f - DROP) {
        if (!l.from) l.from = inHand(l, l.f - DROP, [0, 0, 0]);
        const s = (u - l.f + DROP) / DROP; for (let j = 0; j < 3; j++) o[j] = lerp(l.from[j], l.spot[j], j < 2 ? s : s * s);
      } else { const w = smooth(l.a, l.a + 1.6, u); inHand(l, u, T3L); for (let j = 0; j < 3; j++) o[j] = lerp(o[j], T3L[j], w); }
      o[2] = Math.max(BALL, o[2]);
      return o;
    }
    const T3L = [0, 0, 0];
    const ballSeen = (u) => {
      if (shots.some((k) => u >= k.f0 && u < k.f1)) return true;
      const b = after.find((x) => u >= x.from && u < x.to);
      return b ? u < b.lost : !(hidden[clamp(Math.floor(u), 0, n - 1)] || hidden[clamp(Math.ceil(u), 0, n - 1)]);
    };

    // ---------- a man at a moment ----------
    const B3 = [0, 0, 0]; const AT = [0, 0, 0]; const FK = new Float32Array(Body.NJ * 3); const hip = { x: 0, y: 0, z: 0 };
    const ONE = new Float32Array(Body.NJ * 3); const T3 = [0, 0, 0];
    function meet(m, u) { // (looked at once, just before it is needed)
      for (const h of m.heads) {
        if (h.off || Math.abs(u - h.f) > 6) continue;
        h.off = [0, 0, 0]; pose(m, h.f, 0, ONE); free(h.f, T3); const j = Body.HD * 3;
        h.off = [clamp(T3[0] - m.face[0] * 0.17 - ONE[j], -0.7, 0.7), clamp(T3[1] - m.face[1] * 0.17 - ONE[j + 1], -0.7, 0.7), clamp(T3[2] - 0.24 - ONE[j + 2], -0.35, 0.3)];
      }
      for (const s of m.saves) {
        if (s.off || u < s.k.f1 - 14 || u > s.k.f1 + 40) continue;
        const d = m.dives.find((x) => !x.fall && x.f > s.k.f1 - 12 && x.f < s.k.f1 + 3); s.a = d ? Math.min(d.f, s.k.f1 - 2) : s.k.f1 - 4; s.up = d ? d.up : s.k.f1 + 3; s.b = d ? d.back : s.k.f1 + 14;
        s.off = [0, 0, 0]; pose(m, s.k.f1, 0, ONE); free(s.k.f1 - 0.001, T3); const l = Body.WL * 3; const far = (j) => Math.hypot(T3[0] - ONE[j], T3[1] - ONE[j + 1], T3[2] - ONE[j + 2]);
        s.hand = s.k.ev.caught ? 2 : far(l) < far(l + 3) ? 0 : 1; const at = (i) => (s.hand === 2 ? between(ONE, i) : ONE[l + s.hand * 3 + i]);
        s.off = [clamp(T3[0] - at(0), -1.7, 1.7), clamp(T3[1] - at(1), -1.7, 1.7), clamp(T3[2] - at(2), -0.7, 0.9)];
      }
    }
    // off his feet: his foot (or his head) is at the ball when he strikes it
    function strikes(m, d, s, x, y) {
      const { S, q } = m; const j = Acro.joint(d) * 3;
      if (!d.off) {
        Acro.pose(FK, d, d.lead, S, m.x(d.k.f0), m.y(d.k.f0), q); free(d.k.f0, T3); const back = Acro.behind(d, S);
        d.off = [T3[0] - d.sx * back - FK[j], T3[1] - d.sy * back - FK[j + 1], T3[2] - FK[j + 2]];
      }
      const w = Acro.pose(FK, d, s, S, x, y, q); const there = smooth(-0.1, d.lead, s) * (1 - smooth(d.rest, d.rest + d.long, s)); const up = d.off[2] * smooth(0.02, d.lead, s) * (1 - smooth(d.lead, d.lead + 0.24, s)); let low = 0;
      for (let i = 0; i < FK.length; i += 3) { FK[i] += d.off[0] * there; FK[i + 1] += d.off[1] * there; FK[i + 2] += up; low = Math.min(low, FK[i + 2] - Body.THICK[i / 3] * S * 0.8); }
      if (low < 0) for (let i = 2; i < FK.length; i += 3) FK[i] -= low;
      return w;
    }
    function pose(m, u, now, out = m.J) {
      if (out !== ONE && (m.heads.length || m.saves.length)) meet(m, u);
      const { S, q } = m; const t = u / 10; const sp = lin(m.sp, u);
      const since = (u - goalF) / 10; // s since the goal
      const rf = Body.running(sp); const mv = smooth(0.12, 1.1, sp);
      const x = m.x(u); const y = m.y(u);
      let hx = lin(m.hx, u); let hy = lin(m.hy, u); const hl = Math.hypot(hx, hy) || 1; hx /= hl; hy /= hl;
      const turned = lin(m.glance, u); // his head, against his body
      m.face[0] = hx * Math.cos(turned) - hy * Math.sin(turned); m.face[1] = hy * Math.cos(turned) + hx * Math.sin(turned);
      Body.runPose(q, sp);
      free(u, B3);

      // the feet first: on their prints, or on their way to the next
      const L = Gait.foot(m, 0, t, S, m.feet[0]); const R = Gait.foot(m, 1, t, S, m.feet[1]);
      const far = lerp(0.45, 1.05, rf); const fl = Gait.swing(m, 0, t) * far; const fr = Gait.swing(m, 1, t) * far;
      let hz = Gait.hips(m, t, S);

      // arms answer the opposite legs, shoulders the hips; he leans into a run, and over the ball when he has it
      const db = m.ball ? lin(m.ball, u) : 0;
      const swing = mv * lerp(0.34, 0.95, rf) * m.arm * lerp(1, 0.68, db); const bend = (1.42 + m.elbow * 0.7) * smooth(1, 2, sp);
      const back = 0.3 * smooth(1, 2, sp); // (a runner's elbows swing behind him more than in front)
      q[P.mL] = 0.02 - back + swing * fr; q[P.mR] = 0.02 - back + swing * fl;
      q[P.eL] = 0.22 + bend + 0.45 * rf * Math.max(0, fr); q[P.eR] = 0.22 + bend + 0.45 * rf * Math.max(0, fl);
      q[P.oL] = lerp(q[P.oL], 0.62, db * mv); q[P.oR] = q[P.oL];
      q[P.tw] = 0.2 * mv * (fl - fr) * lerp(0.5, 1, rf) + turned * 0.22;
      q[P.T] += m.lean * mv + 0.13 * db * mv;
      q[P.side] = 0.03 * mv * (1 - rf) * (L.down - R.down);
      let eyes = 0; // 0..1: up, between two touches of the ball; at a touch he looks at it, and his toe goes down to push it on
      if (db > 0) for (let i = 0; i < m.pushes.length; i++) {
        const k = m.pushes[i]; if (k.u < u - 16) continue; if (k.u > u + 2) break; const next = m.pushes[i + 1];
        if (u >= k.u && next && next.u > u && next.u - k.u > 5) { const s = (u - k.u) / (next.u - k.u); eyes = smooth(0.12, 0.35, s) * (1 - smooth(0.7, 0.95, s)); }
        const w = 1 - smooth(0.15, 1.3, Math.abs(u - k.u)); if (w > 0) { const f = m.feet[k.foot]; f.pitch -= 0.55 * w * mv; f.yaw += (k.foot ? 0.16 : -0.16) * w; }
      }
      q[P.head] += db * (0.34 - 0.42 * eyes);
      hz -= 0.06 * S * db * mv;
      if (sp < 1) { // standing: he breathes and shifts his weight
        const b = 1 - smooth(0.2, 1, sp); const s = Math.sin(now * 1.7 + m.p);
        q[P.T] += 0.018 * b * s; q[P.side] += 0.03 * b * Math.sin(now * 0.55 + m.p * 2); hz -= 0.012 * b * (1 + s);
        q[P.oL] += 0.05 * b; q[P.oR] += 0.05 * b;
      }

      // ready: a keeper with the ball in his half, a man near the ball
      let low = 0; let wide = 0; let calm = 1; // calm 0: he takes a set piece, and stands up straight until he does
      for (const k of takers) if (k.p === m.p) calm = Math.min(calm, 1 - (k.a <= 0 ? 1 : smooth(k.a, k.a + 8, u)) * (1 - smooth(k.b - 6, k.b, u)));
      let grip = 0; if (m.gk) for (const h of hands) if (h.p === m.p && u > h.a - 1 && u < h.b + 3) grip = Math.max(grip, smooth(h.a - 1, h.a + 1.5, u) * (1 - smooth(h.b - 0.5, h.b + 3, u))); // 0..1: the ball held to his chest
      if (grip > 0) for (const l of releases) if (l.p === m.p && u > l.f - 9) grip *= l.kind === 'punts' ? 1 - smooth(l.f - 9, l.f - 6, u) : l.kind === 'drops' ? 1 - smooth(l.f - 6, l.f - 2, u) : 1 - smooth(l.f - 5.5, l.f - 3.4, u);
      if (m.gk) {
        const own = m.side === 'home' ? 0 : W;
        const w = smooth(42, 26, Math.abs(B3[0] - own)) * (1 - smooth(2, 4.5, sp)) * (1 - smooth(0, 0.4, since)) * 0.92 * (1 - grip) * (1 - db) * calm;
        Body.blend(q, POSE.ready, w, ARMS); q[P.T] += (POSE.ready[P.T] - q[P.T]) * w; low = 0.15 * w; wide = 0.17 * w;
      } else if (m.side !== 'ref' && since < 0) {
        const w = smooth(9, 3, Math.hypot(B3[0] - x, B3[1] - y)) * (1 - smooth(2.4, 5, sp)) * calm;
        for (const i of [P.T, P.oL, P.oR]) q[i] += (POSE.ready[i] - q[i]) * w * 0.4;
        low = 0.075 * w; wide = 0.05 * w;
      }
      if (since > 0 && m.side !== 'ref') { // a goal
        if (joy && m.p === joy.p) hz -= Joy.shape(joy.kind, (u - joy.f) / 10, q, 1) * S; else if (m.p === goal.p) Body.blend(q, POSE.plane, smooth(0.1, 0.4, since), ARMS); else if (m.side === goal.ev.side) {
          Body.blend(q, m.p % 3 === 1 ? POSE.plane : POSE.cheer, smooth(m.wait, m.wait + 0.3, since), m.p % 3 === 2 ? ONE_ARM : ARMS);
          if (joy && joy.mates[m.p] !== undefined) { const him = men[joy.p]; Body.blend(q, POSE.embrace, smooth(2.7, 1.7, Math.hypot(him.x(u) - x, him.y(u) - y)), ARMS); }
        } else {
          const w = smooth(m.wait + 0.2, m.wait + 0.9, since) * (1 - smooth(1.5, 3.5, sp));
          Body.blend(q, POSE.sad, w, ARMS); q[P.T] += 0.18 * w;
        }
      }
      if (m.leaves >= 0 && u > m.leaves) { const w = m.leaves ? smooth(m.leaves, m.leaves + 9, u) : 1; Body.blend(q, POSE.sad, w, ARMS); q[P.T] += (0.24 - q[P.T]) * w; } // (sent off)
      let drop = 0;
      for (const k of m.moves) {
        const span = Moves.SPAN[k.kind]; const a = k.a === undefined ? k.f + span[0] * 10 : k.a; const b = k.b === undefined ? k.f + span[1] * 10 : k.b;
        if (u < a || u > b) continue;
        let w = (a <= 0 ? 1 : smooth(a, a + 3, u)) * (1 - smooth(b - 4, b, u));
        if (k.reaction) w *= k.kind === 'bendsOver' ? 1 - smooth(0.9, 1.8, sp) : 1 - smooth(2.4, 4.6, sp);
        drop += Moves.shape(k.kind, (u - k.f) / 10, q, w, k.side);
      }
      hz -= drop * S;
      if (wide) { L.x += hy * wide * S; L.y -= hx * wide * S; R.x -= hy * wide * S; R.y += hx * wide * S; }
      hz -= low * S;

      hip.x = 0; hip.y = 0; hip.z = 0; let busy = 0;
      for (const k of m.acts) {
        if (Math.abs(t - k.t) > 0.6) continue;
        if (k.spot) { AT[0] = k.spot[0]; AT[1] = k.spot[1]; AT[2] = k.spot[2]; } else if (k.at) free(k.t * 10, AT); else { AT[0] = r.bx[k.f]; AT[1] = r.by[k.f]; AT[2] = k.kind === 'trap' ? RADIUS : r.bh[k.f] + RADIUS; }
        AT[2] = Math.min(0.9, AT[2]);
        busy = Math.max(busy, Actions.apply(k, t, S, x, y, m.feet, q, hip, AT, B3));
      }
      hz += hip.z;
      if (grip > 0) for (const i of [0, 3]) { q[P.mL + i] += (0.55 - q[P.mL + i]) * grip; q[P.eL + i] += (1.75 - q[P.eL + i]) * grip; q[P.oL + i] += (0.12 - q[P.oL + i]) * grip; }
      // no higher than a planted leg reaches, as far as his hips give
      let pull = 0;
      for (let i = 0; i < 2; i++) {
        const f = m.feet[i]; if (f.hold <= 0) continue;
        const sg = i ? 1 : -1; const d = Math.hypot(f.x - (x - hy * sg * 0.1 * S), f.y - (y + hx * sg * 0.1 * S)); const reach = Body.LEG * S;
        pull = Math.max(pull, (hz - f.z - Math.sqrt(Math.max(0, reach * reach - d * d))) * f.hold * (1 - smooth(0.78, 0.98, d / reach))); // (a foot left far behind does not pull him down)
      }
      hz -= GIVE * S * (1 - Math.exp(-pull / (GIVE * S)));
      const party = joy && m.p === joy.p ? (u - joy.f) / 10 : -Infinity; // s into his celebration
      let up = 0; let air = 0; let met = 0; let still = false; let head = null;
      for (const f of m.jumps) { // bends, springs, lands
        const d = (u - f) / 10;
        if (d > -0.62 && d < -0.28) hz -= 0.13 * S * Math.sin(((d + 0.62) / 0.34) * Math.PI);
        if (d > 0.34 && d < 0.6) hz -= 0.1 * S * Math.sin(((d - 0.34) / 0.26) * Math.PI);
        if (d < -0.34 || d > 0.4) continue;
        up = Math.max(up, 0.46 * (1 - (d / 0.32) ** 2)); air = smooth(-0.34, -0.2, d) * (1 - smooth(0.26, 0.4, d)); met = smooth(-0.09, 0.05, d); still = m.still.has(f); head = m.heads.find((h) => Math.abs(h.f - f) < 5) || null;
      }
      // speeding up he leans into it; slowing down he sits back, hardly so with the ball at his feet
      let lx = clamp(lin(m.ax, u) * 0.036, -0.26, 0.26); let ly = clamp(lin(m.ay, u) * 0.036, -0.26, 0.26);
      const f = lx * hx + ly * hy; const less = f < 0 ? Math.max(lerp(0.62, 0.94, db), 0.94 * busy) : 0.5 * busy;
      lx -= hx * f * less; ly -= hy * f * less;
      Body.standOn(out, q, S, x + hip.x, y + hip.y, hx, hy, lx, ly, hz, m.feet);

      if (air > 0) {
        if (still) { q[P.aL] = 0.12; q[P.kL] = 0.28; q[P.aR] = 0.06; q[P.kR] = 0.3; q[P.fly] = 1; up *= 0.8; } else { Body.blend(q, POSE.headBack, 1 - met); Body.blend(q, POSE.headHit, met); } // (in a wall: straight up, hands where they are)
        const to = head && head.off ? head.off : ZERO;
        Body.skeleton(FK, q, S, x + to[0], y + to[1], hx, hy, Math.max(0, up + to[2]), null);
        for (let j = 0; j < FK.length; j++) out[j] += (FK[j] - out[j]) * air;
      }
      if (party > -0.3) {
        const w = Joy.body(joy.kind, party, FK, S, x, y, hx, hy, q); if (w > 0) for (let j = 0; j < FK.length; j++) out[j] += (FK[j] - out[j]) * w;
        Joy.hands(joy.kind, party, out, S, hx, hy, 1); const a = Joy.turned(joy.kind, party); if (a) { const [fx, fy] = m.face; m.face[0] = fx * Math.cos(a) - fy * Math.sin(a); m.face[1] = fy * Math.cos(a) + fx * Math.sin(a); }
      }
      m.down = 0;
      for (const d of m.dives) {
        const s = (u - d.f) / 10;
        if (s < -0.3 || s > d.rest + d.long + 0.12) continue;
        const w = d.acro ? strikes(m, d, s, x, y) : d.fall ? Moves.fall(FK, d, s, S, x, y, d.dx, d.dy, q) : Actions.dive(FK, d, s, S, x, y, d.hx, d.hy, q);
        for (let j = 0; j < FK.length; j++) out[j] += (FK[j] - out[j]) * w;
        m.down = Math.max(m.down, w);
      }
      for (const s of m.saves) { // all of him goes to where the ball is saved, and his hands the rest of the way
        if (!s.off || u <= s.a || u >= s.b) continue;
        const f1 = s.k.f1; const w = smooth(s.a, f1, u) * (1 - smooth(s.up, s.b, u)); const z = s.off[2] * smooth(s.a, f1, u) * (1 - smooth(f1, f1 + 5, u)); let low = 0;
        for (let j = 0; j < out.length; j += 3) { out[j] += s.off[0] * w; out[j + 1] += s.off[1] * w; out[j + 2] += z; low = Math.min(low, out[j + 2] - Body.THICK[j / 3] * S * 0.8); }
        if (low < 0) for (let j = 2; j < out.length; j += 3) out[j] -= low;
        const touch = smooth(f1 - 2.5, f1 - 0.2, u) * (1 - smooth(f1 + 0.6, f1 + 4, u));
        if (touch > 0) { free(Math.min(u, f1 - 0.001), T3); if (s.hand !== 1) Moves.reach(out, S, 0, T3[0], T3[1], T3[2], touch); if (s.hand !== 0) Moves.reach(out, S, 1, T3[0], T3[1], T3[2], touch); }
      }
      if (m.gk) for (const h of hands) { // what he has in his hands stays in his box, and in front of his line: he stands back by as much as that takes
        if (h.p !== m.p || u <= h.a - 6 || u >= h.b + 8) continue;
        const save = m.saves.find((s) => s.k.f1 > h.a - 7 && s.k.f1 <= h.a + 1); const w = (save ? smooth(save.k.f1, h.a + 3, u) : smooth(h.a - 6, h.a + 1, u)) * (1 - smooth(h.b, h.b + 8, u));
        grasp(out, releases.find((l) => l.p === h.p && l.f === h.b), Math.min(u, h.b), T3H); const near = m.p ? W - BOX_X + 0.25 : 0.3; const far = m.p ? W - 0.3 : BOX_X - 0.25;
        const dx = (clamp(T3H[0], near, far) - T3H[0]) * w; const dy = (clamp(T3H[1], BOX0 + 0.25, BOX1 - 0.25) - T3H[1]) * w;
        if (dx || dy) for (let j = 0; j < out.length; j += 3) { out[j] += dx; out[j + 1] += dy; }
      }
      return out;
    }
    const T3H = [0, 0, 0];
    const visible = (m, u) => !m.on || (m.on[clamp(Math.floor(u), 0, n - 1)] === 1 && m.on[clamp(Math.ceil(u), 0, n - 1)] === 1);

    // ---------- the man to name ----------
    const focus = new Int8Array(n); const struck = new Int8Array(n).fill(-1);
    for (const k of kicks) struck[k.f] = k.p;
    for (let f = 0; f < n; f++) {
      const shot = shots.find((k) => f >= k.f0 - 1 && f <= k.f1) || null;
      const last = shots.filter((k) => k.f1 < f).pop();
      let p = -1;
      if (shot) p = shot.p; else {
        for (let k = f; k < Math.min(n, f + 45) && p < 0; k++) p = r.holder[k] >= 0 ? r.holder[k] : struck[k]; // (the taker of a free kick never "has" the ball)
        const next = shots.find((k) => k.f0 > f && k.f0 < f + 40);
        if (p < 0 && next) p = next.p;
        if (last && f < last.f1 + 19 && (p < 0 || !next)) p = last.keeper >= 0 ? last.keeper : last.p; // (a while after a shot: who saved or missed it)
      }
      focus[f] = p;
    }
    // (a passer is named until the ball has left him)
    for (let f = 1; f < n; f++) if (focus[f] !== focus[f - 1] && !shots.some((k) => f >= k.f0 && f <= k.f1) && kicks.some((k) => k.f <= f + 1 && f - k.f < 2 && k.p === focus[f - 1])) focus[f] = focus[f - 1];

    // ---------- cameras ----------
    // It looks at the ball, a little ahead of time, and leans towards a goal as the ball nears it; while the ball is gone
    // (in the net, in the crowd) it stays with the goal it went to.
    const tx = new Float32Array(n); const ty = new Float32Array(n); const zoom = new Float32Array(n);
    const shout = goalF + (goal && goal.acro ? 7 : 0); const tight = new Float32Array(n); const lookX = new Float32Array(n); const lookY = new Float32Array(n); const ahead = new Float32Array(n);
    for (let f = 0; f < n; f++) {
      const b = after.find((x) => f >= x.from && f < x.to);
      lookX[f] = b ? b.gx - b.dir * 8 : clamp(r.bx[f], 0, W); lookY[f] = b ? MID : clamp(r.by[f], 0, H);
    }
    for (let f = 0; f < n; f++) {
      let x = 0; let y = 0;
      for (let i = -1; i <= 9; i++) { const j = clamp(f + i, 0, n - 1); x += lookX[j]; y += lookY[j]; }
      x /= 11; y /= 11; ahead[f] = x;
      const dir = x > W / 2 ? 1 : -1; const gx = dir > 0 ? W : 0; const near = smooth(44, 14, Math.abs(gx - x));
      x = lerp(x, gx - dir * 11, near * 0.55); y = lerp(y, lerp(42, 36, near), 0.5); let z = lerp(1, 1.2, near);
      let loose = false;
      if (goal && f > goalF + 1) { // wide for the goal, then in on the scorer
        const since = (f - shout) / 10; const w = smooth(1.7, 2.3, since); const m = men[goal.p];
        x = lerp(goal.gx - goal.dir * 21, m.x(f), w); y = lerp(33, m.y(f) - 1.4, w); z = lerp(lerp(0.98, 1.75, w), 2.6, smooth(1.9, 2.7, since)); loose = since > 1.5;
      }
      for (const k of shots) { // in on an overhead kick and the like
        if (!k.acro) continue; const off = k === goal ? 1 : 3; const w = smooth(k.f0 - 15, k.f0 - 5, f) * (1 - smooth(k.f1 + off, k.f1 + off + (off > 1 ? 11 : 6), f)); if (w <= 0) continue;
        z = lerp(z, 1.8, w); x = lerp(x, lerp(k.gx, paths[k.p][0][k.f0], 0.7), w); y = lerp(y, paths[k.p][1][k.f0] - 2.4, w); tight[f] = Math.max(tight[f], w);
      }
      const free = loose ? 1 : tight[f]; tx[f] = clamp(x, lerp(20, 7, free), lerp(85, 98, free)); ty[f] = clamp(y, 5, 62); zoom[f] = z;
    }
    const near = gauss(ahead, 4.5); const side = { gx: 0, dir: 1, away: 0 };
    const attack = (u) => { const x = lin(near, u); side.dir = x > W / 2 ? 1 : -1; side.gx = side.dir > 0 ? W : 0; side.away = Math.abs(side.gx - x); return side; };
    const front = gauss(lookY.map((_, f) => { let y = 0; for (let i = -13; i <= 13; i++) y = Math.max(y, lookY[clamp(f + i, 0, n - 1)]); return y; }), 7); // (a little before it gets there, and until it has left)
    const gxs = gauss(tx, 4.5); const gys = gauss(ty, 4.5); const gz = gauss(zoom, 5); const closeUp = gauss(tight, 5);
    const camOut = { tx: 0, ty: 0, zoom: 1 };
    const cam = (u) => { camOut.tx = lin(gxs, u); camOut.ty = lin(gys, u); camOut.zoom = lin(gz, u); return camOut; };

    // a goal again, from behind it, on the side the shot did not come from
    const replays = [];
    if (goal) {
      const side = r.by[goal.f0] < MID ? 1 : -1; const m = men[goal.p]; const end = Math.min(n - 1, Math.floor(goal.f1));
      const seen = (a, to, by) => gauss(Float32Array.from({ length: n }, (_, f) => lerp(f <= end ? a[f] : lerp(to, by(f), 0.35), to, 0.45)), 2.5);
      const ax = seen(r.bx, goal.gx - goal.dir * 1.5, m.x); const ay = seen(r.by, MID, m.y); const at = [0, 0];
      replays.push({ from: Math.max(0, goal.f0 - 24), to: Math.min(n - 1, goal.f1 + 13), cam: [goal.gx + goal.dir * 11.8, MID + side * 11, 3.7], at: (u) => { at[0] = lin(ax, u); at[1] = lin(ay, u); return at; } });
    }

    // how far the ball has rolled, for its turning
    const roll = new Float32Array(n); if (prev) roll[0] = prev.roll[Math.min(prev.n - 1, since)];
    for (let f = 1; f < n; f++) { const d = hidden[f] ? 0 : Math.min(1.6, Math.hypot(r.bx[f] - r.bx[f - 1], r.by[f] - r.by[f - 1]) * 1.7); roll[f] = roll[f - 1] + d * (r.bx[f] < r.bx[f - 1] ? -1 : 1); }

    return { n, a0, u0, u1, a: a0 / 10, scene, men, shots, kicks, goal, goalF, shout, net, focus, replays, roll, hands, dribbles, takers, releases, joy, dead: waits, visible, pose, ball, ballSeen, cam, attack, front: (u) => lin(front, u), close: (u) => lin(closeUp, u) };
  }
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  function start(source, scene, prev) {
    const work = build(source, scene, prev || null); let C = null;
    return {
      step(ms) {
        const t = clock();
        while (!C) { const w = work.next(); if (w.done) C = w.value; else if (clock() - t >= ms) break; }
        return C;
      },
    };
  }
  const prepare = (source, scene, prev) => start(source, scene, prev).step(Infinity);
  // The short way round. (Straight behind him, either way is as short: then always the same one.)
  const GIVE = 0.09; // own units
  const EVEN = 0.07; const around = (a) => Math.atan2(Math.sin(a + EVEN), Math.cos(a + EVEN)) - EVEN;
  const ONE_ARM = [P.mR, P.eR, P.oR, P.head]; const ZERO = [0, 0, 0];

  const api = { prepare, start, PAD, BALL, RADIUS, SCALE, W, H, MID, POST0, POST1, BAR, NET_BACK, NET_TOP, REF };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Scene = api; }
})(typeof window !== 'undefined' ? window : globalThis);
