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
//     C.attack(u)          the goal the ball is nearer to: { gx, dir, away (m from its line) }; C.ballY(u): how far across
//     C.dead               [{ from, kick }] while the ball was dead before a restart
//     C.net                where a goal hit the net: { at (s after the line), side, y, z, dx, push[] (100 a second) }
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const M = isNode ? require('./view-math.js') : root.View.Math;
  const Body = isNode ? require('./view-body.js') : root.View.Body;
  const Gait = isNode ? require('./view-gait.js') : root.View.Gait;
  const Actions = isNode ? require('./view-actions.js') : root.View.Actions;
  const Track = isNode ? require('./e2-track.js') : root.E2.Track;
  const Looks = isNode ? require('./looks.js') : root.Looks;
  const Scenes = isNode ? require('./scenes.js') : root.Scenes;
  const { clamp, lerp, smooth, lin, sampler, both, gauss, rng } = M;
  const { P, POSE, ARMS } = Body;

  const W = 105; const H = 68; const MID = 34;
  const POST0 = 30.34; const POST1 = 37.66; const BAR = 2.44;
  const SCALE = 1.24; // men are drawn a little larger than life, so they read from the stand
  const RADIUS = 0.19; // so is the ball
  const BALL = 0.15; // its centre above the recorded height
  const REF = 22;
  const STRAY = 0.5; // m a man may be drawn from where the record has him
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
  const OUT = 3; // m it rolls on
  function fetched(r, dead, track, shots) {
    const hidden = new Uint8Array(r.n);
    const waits = []; // { from, to, kick }: dead since, another one there from, played on
    for (const d of dead) {
      const kick = Math.round(d.kick * 10) - r.a0; const from = Math.round(d.from * 10) - r.a0;
      if (kick < 1 || from >= r.n) continue;
      if (shots.some((k) => k.ev.type === 'goal' && Math.abs(k.f1 - from) < 16)) { waits.push({ from, to: Infinity, kick }); continue; } // (it stays in the net)
      const g = Math.round(d.kick * 10) * 3; const x = track.ball[g] / Track.SCALE; const y = track.ball[g + 1] / Track.SCALE;
      let to = 0;
      if (from > 0) {
        const shot = shots.some((k) => k.out && Math.abs(k.f1 - from) < 12);
        to = Math.min(from + (shot ? CROWD : REST), Math.max(from + 1, kick - 6));
        const vx = r.bx[from] - r.bx[from - 1]; const vy = r.by[from] - r.by[from - 1]; const v = Math.hypot(vx, vy) || 1; const far = Math.min(OUT, v * 4);
        const x0 = r.bx[from]; const y0 = r.by[from]; const lies = Math.hypot(x0 - x, y0 - y) < 0.3; // (a free kick: where it stopped)
        for (let f = from; f < Math.min(to, r.n); f++) { const w = lies ? 0 : (far * (1 - Math.exp(-(f - from) / 4))) / v; r.bx[f] = x0 + vx * w; r.by[f] = y0 + vy * w; }
        if (!lies) hidden[Math.min(r.n - 1, to - 1)] = 1;
      }
      for (let f = to; f <= Math.min(kick, r.n - 1); f++) { r.bx[f] = x; r.by[f] = y; r.bh[f] = 0; }
      waits.push({ from, to, kick });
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
      if (ev.kind === 'header') for (let f = fe - 1; f > Math.max(0, fe - 12); f--) if (r.starts(p, f, Track.JUMP)) { f0 = f; break; }
      f0 = Math.max(f0, free);
      let f1 = fe;
      let out = false;
      for (let f = f0; f < fe; f++) {
        if ((r.bx[f + 1] - gx) * dir >= 0) { f1 = f + clamp((gx - r.bx[f]) / (r.bx[f + 1] - r.bx[f] || 1), 0, 1); out = true; break; }
      }
      if (f1 - f0 < 0.4) f1 = f0 + 0.4;
      free = Math.ceil(f1);
      const headed = ev.kind === 'header';
      const h0 = headed ? headHeight(sizes[p]) : 0.06;
      const T = (f1 - f0) / 10;
      const own = ev.kind === 'freekick' ? sampler(r.bh) : null; // (flies over the wall as recorded)
      const height = (u) => {
        const w = (u - f0) / (f1 - f0);
        return own ? Math.max(0.05, own(u) + (ev.z - own(f1)) * w * w) : lerp(h0, ev.z, w) + 4.9 * T * T * w * (1 - w);
      };
      return { ev, p, f0, f1, dir, gx, out, headed, height, keeper: ev.type === 'save' ? (dir > 0 ? 11 : 0) + ev.keeper : -1, vz: (ev.z - h0) / T - 4.9 * T };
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
  // Where the ball suddenly goes much faster or another way, somebody has struck it.
  function kicksOf(r, hidden, shots) {
    const kicks = [];
    for (let f = 1; f < r.n - 2; f++) {
      const sp = speedOf(r, f);
      if (hidden[f] || hidden[f + 1] || sp < 7.5 || change(r, f) < 5.5) continue;
      if (shots.some((k) => f > k.f0 && f < k.f1 + 1.5) || shots.some((k) => k.out && f > k.f0 && f < k.f1 + 25)) continue; // (what a shot meets does not strike it)
      let p = -1; let near = 2.4;
      for (let q = 0; q < 22; q++) { const d = Math.hypot(r.px[q][f] - r.bx[f], r.py[q][f] - r.by[f]); if (r.on[q][f] && d < near) { near = d; p = q; } }
      if (p < 0) continue;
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
  function holdsOf(r, kicks, inHands) { // inHands: he already had it so when this stretch began
    const feet = []; const hands = [];
    for (let f = 0; f < r.n; f++) {
      const p = r.holder[f];
      if (p < 0) continue;
      const own = p === 0 ? r.px[p][f] < 16.5 : p === 11 && r.px[p][f] > W - 16.5;
      const was = hands[hands.length - 1]; const had = feet[feet.length - 1];
      if (was && was.p === p && f - was.b <= 1) { was.b = f; continue; }
      if (had && had.p === p && f - had.b <= 1) { had.b = f; continue; }
      const by = own ? kicks.filter((k) => k.f <= f && k.f > f - 45).pop() : null;
      (own && (f > 0 || inHands !== false) && !(by && by.p !== p && !by.head && (by.p < 11) === (p < 11)) ? hands : feet).push({ p, a: f, b: f });
    }
    return { feet, hands };
  }

  // A ball out of the air: met with the head where his head is, and never dropped faster than it falls.
  function settle(r, shots, sizes) {
    const h = r.bh;
    for (let f = 2; f < r.n; f++) {
      for (let p = 0; p < 22; p++) {
        if (!r.starts(p, f, Track.JUMP) || h[f - 1] < 0.9 || Math.hypot(r.px[p][f] - r.bx[f], r.py[p][f] - r.by[f]) > 2) continue;
        let k = f - 1;
        while (k > 0 && h[k] > 0.05 && f - k < 40) k--;
        const own = Math.max(0, 2 * h[f - 1] - h[f - 2] - 0.1); const want = headHeight(sizes[p]);
        for (let i = k + 1; i <= f; i++) { const q = (i - k) / (f - k); h[i] = (i === f ? own : h[i]) + (want - own) * q * q; }
        break;
      }
    }
    for (const k of shots) { // headed, but it was on the ground: cleared or punted into him, it comes up at him
      if (!k.headed || h[k.f0 - 1] > 0.9) continue;
      let from = k.f0 - 1;
      while (from > 1 && k.f0 - from < 7 && r.holder[from] < 0 && change(r, from) < 4) from--;
      from = Math.max(0, Math.min(from, k.f0 - 3));
      const want = headHeight(sizes[k.p]);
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
  // The record moves men by decisions, so they surge. A body has weight: his pace is evened out, but he is where he
  // was when he touched the ball; and no two men stand in one place (the one on the ball keeps his line).
  const ROOM = 0.98; // m between two men
  function* pathsOf(r, kicks, traps) {
    const { n } = r;
    const paths = r.px.map((xs, p) => {
      if (p === REF) return [gauss(xs, 4), gauss(r.py[p], 4)];
      const marks = kicks.filter((k) => k.p === p).map((k) => k.f).concat(traps.filter((q) => q.p === p).map((q) => q.a));
      for (let f = 1; f < n; f++) if (r.starts(p, f, Track.JUMP) || r.flag(p, f, DIVE)) marks.push(f);
      const keep = new Float32Array(n);
      marks.forEach((k) => { for (let f = Math.max(0, k - 8); f < Math.min(n, k + 9); f++) keep[f] = Math.max(keep[f], Math.exp(-(((f - k) / 2.6) ** 2))); });
      return [xs, r.py[p]].map((a) => { const g = gauss(a, 3.4); for (let f = 0; f < n; f++) g[f] = lerp(g[f], a[f], keep[f]); return gauss(g, 1); });
    });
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
        const d = Math.hypot(dx, dy);
        if (d > STRAY) { dx *= STRAY / d; dy *= STRAY / d; }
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
      d.up = f + (d.rest + d.long) * 10;
      dives.push(d);
    }
    dives.forEach((d, i) => {
      const stop = i + 1 < dives.length ? dives[i + 1].f : n;
      const sx = path[0][d.land]; const sy = path[1][d.land];
      const from = [path[0].slice(), path[1].slice()];
      d.back = Math.min(stop, Math.ceil(d.up) + 16);
      for (let f = d.land; f < stop; f++) {
        const slide = 0.32 * (1 - Math.exp(-(f - d.land) / 1.6)); const w = smooth(d.up, d.back, f);
        path[0][f] = lerp(sx + d.dx * slide, from[0][f], w);
        path[1][f] = lerp(sy + d.dy * slide, from[1][f], w);
      }
    });
    return dives;
  }

  // ---------- a scene ----------
  function* build({ track, events, seed, men: on, dead }, scene, prev) {
    const end = (track.n - 1) / 10; const film = scene.who !== undefined; // (a piece of the whole match, not a highlight)
    const wa = prev ? Math.max(prev.a, scene.a - PAD) : scene.a; const wb = scene.seam ? Math.min(end, scene.b + PAD) : scene.b;
    const a0 = Math.round(wa * 10);
    const n = Math.round((wb - wa) * 10) + 1;
    const u0 = Math.round(scene.a * 10) - a0; const u1 = Math.round(scene.b * 10) - a0;
    const since = prev ? a0 - prev.a0 : 0; // prev's frame that is this one's first
    const r = read(track, a0, n);
    yield;
    const who = on(film ? scene.who : Math.min(...scene.shots.concat(scene.cards).map((e) => e.t)));
    const looks = who.map((w) => Looks.get(w.id)).concat(Looks.REFEREE);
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
    const arrives = (q) => q.a > 1 && speedOf(r, q.a - 1) > 4 && !hidden[q.a - 1];
    const traps = holds.filter((q) => arrives(q) && !r.flag(q.p, q.a, Track.JUMP));

    yield;
    const paths = yield* pathsOf(r, kicks, traps);
    yield;
    const dives = Array.from({ length: 23 }, () => []);
    for (const p of [0, 11]) dives[p] = divesOf(r, p, paths[p], shots, kicks);
    // the ball stays at the feet of the man who has it
    for (const q of holds) for (let f = q.a; f <= q.b; f++) { r.bx[f] += paths[q.p][0][f] - r.px[q.p][f]; r.by[f] += paths[q.p][1][f] - r.py[q.p][f]; }
    const X = sampler(r.bx); const Y = sampler(r.by); const Z = sampler(r.bh);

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
      for (let f = 0; f < n; f++) {
        let dx = r.bx[f] - xs[f]; let dy = r.by[f] - ys[f]; const d = Math.hypot(dx, dy) || 1; dx /= d; dy /= d; const w = smooth(0.8, 3.6, sp[f]); const s = sp[f] || 1;
        if (r.holder[f] === p) { const k = kicks.find((q) => q.p === p && q.f >= f && q.f < f + 14); dx = k ? k.dx : p < 11 ? 1 : -1; dy = k ? k.dy : 0; }
        const a = Math.atan2(lerp(dy, vy[f] / s, w), lerp(dx, vx[f] / s, w));
        facing[f] = f ? facing[f - 1] + around(a - facing[f - 1]) : a;
      }
      const turn = gauss(facing, 2.2);
      // towards (dx, dy) from frame a to b, as strongly as w(f) says; which way round is settled once, at frame `at`
      const towards = (at, dx, dy, a, b, w) => { const to = turn[at] + around(Math.atan2(dy, dx) - turn[at]); for (let f = Math.max(0, a); f < Math.min(n, b); f++) turn[f] += (to - turn[f]) * w(f); };
      for (const k of kicks) if (k.p === p) towards(k.f, k.dx, k.dy, k.f - 8, k.f + 9, (f) => 0.6 * Math.exp(-(((f - k.f) / 2.6) ** 2)));
      for (const d of dives[p]) { // on the grass as he went down, then up facing the way he dived
        const down = turn[d.f]; d.hx = Math.cos(down); d.hy = Math.sin(down);
        const rises = Math.ceil(d.f + d.rest * 10);
        towards(Math.min(n - 1, Math.round(d.up) + 7), d.dx, d.dy, rises, n, (f) => 1 - smooth(d.up + 1, d.up + 13, f));
        for (let f = d.f; f < Math.min(n, rises); f++) turn[f] = down;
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
        stride: 0.95 + rand() * 0.1, arm: 0.8 + rand() * 0.45, lean: (rand() - 0.5) * 0.09, elbow: (rand() - 0.5) * 0.5, bob: 0.8 + rand() * 0.4, wait: 0.25 + rand() * 0.6, // his own way of moving
        dives: dives[p], jumps: [], acts: [], touch: [], face: [1, 0], feet: [{}, {}], J: new Float32Array(Body.NJ * 3), q: new Float32Array(Body.NP), down: 0,
      };
      if (p !== REF) for (let f = 1; f < n; f++) if (r.starts(p, f, Track.JUMP)) m.jumps.push(f);
      Gait.plan(m, n, m.S, prev && prev.men[p], since);
      if (mine.length) m.touch = Gait.touches(m, n, m.S).filter((t) => mine.some((q) => t * 10 >= q.a && t * 10 <= q.b - 1));
      // what he does with the ball, and with which foot: his own, unless it is clearly on the other side
      const act = (kind, f, dx, dy, size) => {
        const x = m.x(f); const y = m.y(f); const l = Math.hypot(hx[f], hy[f]) || 1;
        const lat = ((r.bx[f] - x) * -hy[f] + (r.by[f] - y) * hx[f]) / l;
        m.acts.push({ kind, f, t: f / 10, foot: lat > 0.24 ? 1 : lat < -0.24 ? 0 : m.foot, dx, dy, size, px: x, py: y });
      };
      for (const k of kicks) {
        if (k.p !== p || k.head) continue;
        const strike = shots.some((s) => s.p === p && Math.abs(s.f0 - k.f) < 2);
        const far = strike || k.power > 0.6 || r.bh[Math.min(n - 1, k.f + 2)] > 0.7;
        act(far ? 'shot' : 'pass', k.f, k.dx, k.dy, strike ? 1 : far ? 0.82 : lerp(0.8, 1, k.power));
      }
      for (const q of traps) {
        if (q.p !== p || m.acts.some((k) => Math.abs(k.f - q.a) < 3)) continue;
        const dx = r.bx[q.a] - m.x(q.a); const dy = r.by[q.a] - m.y(q.a); const d = Math.hypot(dx, dy) || 1;
        act(recorded[q.a - 1] > 0.95 ? 'chest' : 'trap', q.a, dx / d, dy / d, 1);
      }
      return m;
    }

    // ---------- the ball ----------
    // On the run it is knocked on and caught up with, a touch every stride of his working foot.
    function dribbled(u, o) {
      for (const q of holds) {
        if (u < q.a || u > q.b) continue;
        const m = men[q.p]; const v = lin(m.sp, u);
        const w = smooth(1.4, 3, v) * smooth(q.a, q.a + 2.5, u) * (1 - smooth(q.b - 3, q.b, u));
        if (w <= 0) return;
        const t = u / 10; let t0 = q.a / 10; let t1 = q.b / 10;
        for (const s of m.touch) { if (s <= t) t0 = Math.max(t0, s); else { t1 = Math.min(t1, s); break; } }
        const s = clamp((t - t0) / Math.max(0.08, t1 - t0), 0, 1);
        const d = lerp(0.22, 0.95, smooth(1.2, 6, v)) * smooth(0.12, 0.42, t1 - t0) * 4 * s * (1 - s) * w;
        const side = (m.foot ? 0.09 : -0.09) * w;
        const hx = lin(m.hx, u); const hy = lin(m.hy, u); const l = Math.hypot(hx, hy) || 1;
        o[0] += (hx * d - hy * side) / l; o[1] += (hy * d + hx * side) / l;
        return;
      }
    }
    function free(u, o) { // wherever it is, but in a keeper's hands
      for (const b of after) {
        if (u < b.from || u >= b.to) continue;
        const i = clamp((u - b.from) * 10, 0, b.at.length / 3 - 2); const k = Math.floor(i); const t = i - k;
        for (let j = 0; j < 3; j++) o[j] = lerp(b.at[k * 3 + j], b.at[k * 3 + 3 + j], t);
        return o;
      }
      const shot = shots.find((k) => u >= k.f0 && u < k.f1);
      o[0] = X(u); o[1] = Y(u); o[2] = (shot ? Math.max(0, shot.height(u)) : Math.max(0, Z(u))) + BALL;
      if (!shot) dribbled(u, o);
      return o;
    }
    const HELD = new Float32Array(Body.NJ * 3);
    function ball(u, o) {
      free(u, o);
      const q = hands.find((h) => u >= h.a && u <= h.b);
      if (!q) return o;
      pose(men[q.p], u, 0, HELD);
      const w = smooth(q.a, q.a + 1.6, u) * (1 - smooth(q.b - 1, q.b, u));
      const a = Body.WL * 3; const b = a + 3;
      for (let j = 0; j < 3; j++) o[j] = lerp(o[j], (HELD[a + j] + HELD[b + j]) / 2, w);
      o[2] = Math.max(BALL, o[2]);
      return o;
    }
    const ballSeen = (u) => {
      if (shots.some((k) => u >= k.f0 && u < k.f1)) return true;
      const b = after.find((x) => u >= x.from && u < x.to);
      return b ? u < b.lost : !(hidden[clamp(Math.floor(u), 0, n - 1)] || hidden[clamp(Math.ceil(u), 0, n - 1)]);
    };

    // ---------- a man at a moment ----------
    const B3 = [0, 0, 0]; const AT = [0, 0, 0]; const FK = new Float32Array(Body.NJ * 3); const hip = { x: 0, y: 0, z: 0 };
    function pose(m, u, now, out = m.J) {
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
      const ahead = (f) => clamp(((f.x - x) * hx + (f.y - y) * hy) / (0.55 * S), -1.3, 1.3);
      const fl = ahead(L); const fr = ahead(R);
      const stride = lin(m.phase, t * 100);
      let hz = S * (Body.ANKLE + 0.88 * lerp(0.985, 0.91, smooth(1.2, 3.6, sp))) + 0.036 * S * rf * m.bob * Math.cos(2 * stride + Math.PI * 0.38);

      // arms answer the opposite legs, shoulders the hips; he leans into a run, and over the ball when he has it
      const db = m.ball ? lin(m.ball, u) : 0;
      const swing = mv * lerp(0.34, 0.95, rf) * m.arm * lerp(1, 0.68, db); const bend = (1.42 + m.elbow * 0.7) * smooth(1.2, 2.5, sp);
      const back = 0.3 * smooth(1.2, 2.4, sp); // (a runner's elbows swing behind him more than in front)
      q[P.mL] = 0.02 - back + swing * fr; q[P.mR] = 0.02 - back + swing * fl;
      q[P.eL] = 0.22 + bend + 0.45 * rf * Math.max(0, fr); q[P.eR] = 0.22 + bend + 0.45 * rf * Math.max(0, fl);
      q[P.oL] = lerp(q[P.oL], 0.62, db * mv); q[P.oR] = q[P.oL];
      q[P.tw] = 0.2 * mv * (fl - fr) * lerp(0.5, 1, rf) + turned * 0.22;
      q[P.T] += m.lean * mv + 0.13 * db * mv;
      q[P.side] = 0.03 * mv * (1 - rf) * (L.down - R.down);
      q[P.head] += db * (0.32 - 0.42 * smooth(0.55, 0.85, Math.sin((a0 / 10 + t) * 3.7 + m.p))); // (looks at the ball, and up now and then)
      hz -= 0.06 * S * db * mv;
      if (sp < 1) { // standing: he breathes and shifts his weight
        const b = 1 - smooth(0.2, 1, sp); const s = Math.sin(now * 1.7 + m.p);
        q[P.T] += 0.018 * b * s; q[P.side] += 0.03 * b * Math.sin(now * 0.55 + m.p * 2); hz -= 0.012 * b * (1 + s);
        q[P.oL] += 0.05 * b; q[P.oR] += 0.05 * b;
      }

      // ready: a keeper with the ball in his half, a man near the ball
      let low = 0; let wide = 0;
      let grip = 0; if (m.gk) for (const h of hands) if (h.p === m.p && u > h.a - 1 && u < h.b + 3) grip = Math.max(grip, smooth(h.a - 1, h.a + 1.5, u) * (1 - smooth(h.b - 0.5, h.b + 3, u))); // 0..1: the ball held to his chest
      if (m.gk) {
        const own = m.side === 'home' ? 0 : W;
        const w = smooth(42, 26, Math.abs(B3[0] - own)) * (1 - smooth(2, 4.5, sp)) * (1 - smooth(0, 0.4, since)) * 0.92 * (1 - grip);
        Body.blend(q, POSE.ready, w, ARMS); q[P.T] += (POSE.ready[P.T] - q[P.T]) * w; low = 0.15 * w; wide = 0.17 * w;
      } else if (m.side !== 'ref' && since < 0) {
        const w = smooth(9, 3, Math.hypot(B3[0] - x, B3[1] - y)) * (1 - smooth(2.4, 5, sp));
        for (const i of [P.T, P.oL, P.oR]) q[i] += (POSE.ready[i] - q[i]) * w * 0.4;
        low = 0.075 * w; wide = 0.05 * w;
      }
      if (since > 0 && m.side !== 'ref') { // a goal
        if (m.p === goal.p) { Body.blend(q, POSE.plane, smooth(0.1, 0.4, since) * (1 - smooth(1.7, 2.1, since)), ARMS); Body.blend(q, POSE.cheer, smooth(1.7, 2.1, since), ARMS); } else if (m.side === goal.ev.side) Body.blend(q, m.p % 3 === 1 ? POSE.plane : POSE.cheer, smooth(m.wait, m.wait + 0.3, since), m.p % 3 === 2 ? ONE_ARM : ARMS); else {
          const w = smooth(m.wait + 0.2, m.wait + 0.9, since) * (1 - smooth(1.5, 3.5, sp));
          Body.blend(q, POSE.sad, w, ARMS); q[P.T] += 0.18 * w;
        }
      }
      if (wide) { L.x += hy * wide * S; L.y -= hx * wide * S; R.x -= hy * wide * S; R.y += hx * wide * S; }
      hz -= low * S;

      hip.x = 0; hip.y = 0; hip.z = 0; let busy = 0;
      for (const k of m.acts) {
        if (Math.abs(t - k.t) > 0.6) continue;
        AT[0] = r.bx[k.f]; AT[1] = r.by[k.f]; AT[2] = Math.min(0.9, k.kind === 'trap' ? RADIUS : r.bh[k.f] + RADIUS);
        busy = Math.max(busy, Actions.apply(k, t, S, x, y, m.feet, q, hip, AT, B3));
      }
      hz += hip.z;
      if (grip > 0) for (const i of [0, 3]) { q[P.mL + i] += (0.55 - q[P.mL + i]) * grip; q[P.eL + i] += (1.75 - q[P.eL + i]) * grip; q[P.oL + i] += (0.12 - q[P.oL + i]) * grip; }
      // never higher than a planted leg reaches
      for (let i = 0; i < 2; i++) {
        const f = m.feet[i]; if (f.hold <= 0) continue;
        const sg = i ? 1 : -1; const d = Math.hypot(f.x - (x - hy * sg * 0.1 * S), f.y - (y + hx * sg * 0.1 * S)); const reach = Body.LEG * S;
        hz -= Math.max(0, hz - f.z - Math.sqrt(Math.max(0, reach * reach - d * d))) * f.hold * (1 - smooth(0.78, 0.98, d / reach)); // (a foot left far behind does not pull him down)
      }
      let up = 0; let air = 0; let met = 0;
      for (const f of m.jumps) { // bends, springs, lands
        const d = (u - f) / 10;
        if (d > -0.62 && d < -0.28) hz -= 0.13 * S * Math.sin(((d + 0.62) / 0.34) * Math.PI);
        if (d > 0.34 && d < 0.6) hz -= 0.1 * S * Math.sin(((d - 0.34) / 0.26) * Math.PI);
        if (d < -0.34 || d > 0.4) continue;
        up = Math.max(up, 0.46 * (1 - (d / 0.32) ** 2)); air = smooth(-0.34, -0.2, d) * (1 - smooth(0.26, 0.4, d)); met = smooth(-0.09, 0.05, d);
      }
      // speeding up he leans into it; slowing down he sits back, hardly so with the ball at his feet
      let lx = clamp(lin(m.ax, u) * 0.036, -0.26, 0.26); let ly = clamp(lin(m.ay, u) * 0.036, -0.26, 0.26);
      const f = lx * hx + ly * hy; const less = f < 0 ? Math.max(lerp(0.62, 0.94, db), 0.94 * busy) : 0.5 * busy;
      lx -= hx * f * less; ly -= hy * f * less;
      Body.standOn(out, q, S, x + hip.x, y + hip.y, hx, hy, lx, ly, hz, m.feet);

      if (air > 0) {
        Body.blend(q, POSE.headBack, 1 - met); Body.blend(q, POSE.headHit, met);
        Body.skeleton(FK, q, S, x, y, hx, hy, Math.max(0, up), null);
        for (let j = 0; j < FK.length; j++) out[j] += (FK[j] - out[j]) * air;
      }
      m.down = 0;
      for (const d of m.dives) {
        const s = (u - d.f) / 10;
        if (s < -0.3 || s > d.rest + d.long + 0.12) continue;
        const w = Actions.dive(FK, d, s, S, x, y, d.hx, d.hy, q);
        for (let j = 0; j < FK.length; j++) out[j] += (FK[j] - out[j]) * w;
        m.down = Math.max(m.down, w);
      }
      return out;
    }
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
    const lookX = new Float32Array(n); const lookY = new Float32Array(n); const ahead = new Float32Array(n);
    for (let f = 0; f < n; f++) {
      const b = after.find((x) => f >= x.from && f < x.to);
      lookX[f] = b ? b.gx - b.dir * 8 : clamp(r.bx[f], 0, W); lookY[f] = b ? MID : clamp(r.by[f], 0, H);
    }
    for (let f = 0; f < n; f++) {
      let x = 0; let y = 0;
      for (let i = -1; i <= 9; i++) { const j = clamp(f + i, 0, n - 1); x += lookX[j]; y += lookY[j]; }
      x /= 11; y /= 11; ahead[f] = x;
      const dir = x > W / 2 ? 1 : -1; const gx = dir > 0 ? W : 0; const near = smooth(44, 14, Math.abs(gx - x));
      x = lerp(x, gx - dir * 11, near * 0.55); y = lerp(y, MID, 0.35 + near * 0.15); let z = lerp(1, 1.2, near);
      let loose = false;
      if (goal && f > goalF + 1) { // wide for the goal, then in on the scorer
        const w = smooth(1, 1.7, (f - goalF) / 10); const m = men[goal.p];
        x = lerp(goal.gx - goal.dir * 21, m.x(f), w); y = lerp(33, m.y(f) + 1.5, w); z = lerp(0.98, 1.75, w); loose = f > goalF + 8;
      }
      tx[f] = clamp(x, loose ? 7 : 20, loose ? 98 : 85); ty[f] = clamp(y, loose ? 5 : 13, loose ? 62 : 43); zoom[f] = z;
    }
    const near = gauss(ahead, 4.5); const side = { gx: 0, dir: 1, away: 0 };
    const attack = (u) => { const x = lin(near, u); side.dir = x > W / 2 ? 1 : -1; side.gx = side.dir > 0 ? W : 0; side.away = Math.abs(side.gx - x); return side; };
    const ys8 = gauss(r.by.map((v) => clamp(v, 0, H)), 8);
    const gxs = gauss(tx, 4.5); const gys = gauss(ty, 4.5); const gz = gauss(zoom, 5);
    const camOut = { tx: 0, ty: 0, zoom: 1 };
    const cam = (u) => { camOut.tx = lin(gxs, u); camOut.ty = lin(gys, u); camOut.zoom = lin(gz, u); return camOut; };

    // a goal again, from behind it, on the side the shot did not come from
    const replays = [];
    if (goal) {
      const side = r.by[goal.f0] < MID ? 1 : -1; const m = men[goal.p]; const end = Math.min(n - 1, Math.floor(goal.f1));
      const seen = (a, to, by) => gauss(Float32Array.from({ length: n }, (_, f) => lerp(f <= end ? a[f] : lerp(to, by(f), 0.35), to, 0.45)), 2.5);
      const ax = seen(r.bx, goal.gx - goal.dir * 1.5, m.x); const ay = seen(r.by, MID, m.y); const at = [0, 0];
      replays.push({ from: Math.max(0, goal.f0 - 24), to: Math.min(n - 1, goal.f1 + 13), cam: [goal.gx + goal.dir * 11.8, MID + side * 11, 3.45], at: (u) => { at[0] = lin(ax, u); at[1] = lin(ay, u); return at; } });
    }

    // how far the ball has rolled, for its turning
    const roll = new Float32Array(n); if (prev) roll[0] = prev.roll[Math.min(prev.n - 1, since)];
    for (let f = 1; f < n; f++) { const d = hidden[f] ? 0 : Math.min(1.6, Math.hypot(r.bx[f] - r.bx[f - 1], r.by[f] - r.by[f - 1]) * 1.7); roll[f] = roll[f - 1] + d * (r.bx[f] < r.bx[f - 1] ? -1 : 1); }

    return { n, a0, u0, u1, a: a0 / 10, scene, men, shots, kicks, goal, goalF, net, focus, replays, roll, hands, dead: waits, visible, pose, ball, ballSeen, cam, attack, ballY: (u) => lin(ys8, u) };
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
  const EVEN = 0.07; const around = (a) => Math.atan2(Math.sin(a + EVEN), Math.cos(a + EVEN)) - EVEN;
  const ONE_ARM = [P.mR, P.eR, P.oR, P.head];

  const api = { prepare, start, PAD, BALL, RADIUS, SCALE, W, H, MID, POST0, POST1, BAR, NET_BACK, NET_TOP, REF };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Scene = api; }
})(typeof window !== 'undefined' ? window : globalThis);
