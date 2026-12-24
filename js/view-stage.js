// Broadcast view: the picture. One moment of a prepared scene (Scene), from the main stand or from behind the goal.
//   Stage.create({ canvas, photo(id) -> image or null, calm, figures }) -> stage   (figures: the men of View.Figure)
//     build({ home, away })          once the fonts are there; the teams' names are for the boards
//     resize()                       the canvas has another size on the page
//     warm(C)                        makes the name tags of a scene beforehand
//     draw(C, u, { replay, now })    replay: one of C.replays, or null; now: s, for the stands and the flags
//     wipe(k, side)                  sheets of paper pulled across the picture, k 0..1; all covered at Stage.CUT
//     quality                        { scale (canvas px per page px), lower() -> false when it is as low as it gets, best() }
//     dispose()
//   Stage.fromStand(w, h, C, u) -> the main camera (Math.camera) for a picture of w x h px
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth, lin, camera, cap } = isNode ? require('./view-math.js') : root.View.Math;
  const Body = isNode ? require('./view-body.js') : root.View.Body;
  const Scene = isNode ? require('./view-scene.js') : root.View.Scene;
  const Ground = isNode ? require('./view-ground.js') : root.View.Ground;
  const Man = isNode ? require('./view-man.js') : root.View.Man;
  const Figure = isNode ? require('./view-figure.js') : root.View.Figure;
  const { W, H, COL, SUN } = Ground;
  const { HD } = Body;
  const TAU = Math.PI * 2;
  const SCALES = [2, 1.6, 1.3, 1];
  const CUT = 0.484; // of a wipe: the picture is covered
  const KOREAN = '"IBM Plex Sans KR", sans-serif';

  // ---------- the ball, drawn once: 32 turns, in the light and in the shade ----------
  const TURNS = 32; const CELL = 64;
  const PANELS = (() => { // the twelve corners of an icosahedron, tilted a little
    const g = 1.618; const l = Math.hypot(1, g); const c = Math.cos(0.4) / l; const s = Math.sin(0.4) / l; const v = [];
    for (const a of [-1, 1]) for (const b of [-g, g]) v.push([0, a, b], [a, b, 0], [b, 0, a]);
    return v.map(([x, y, z]) => [x * c - y * s, x * s + y * c, z / l]);
  })();
  function drawBalls() {
    return ['#cfc8b8', '#fffdf6'].map((base) => {
      const c = Ground.blank(CELL * TURNS, CELL); const g = c.getContext('2d'); const r = 27; const y = CELL / 2;
      for (let k = 0; k < TURNS; k++) {
        const cr = Math.cos((k / TURNS) * TAU); const sr = Math.sin((k / TURNS) * TAU); const x = k * CELL + CELL / 2;
        g.fillStyle = COL.ink; g.beginPath(); g.arc(x, y, 31, 0, TAU); g.fill();
        g.save(); g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = base; g.fill(); g.clip(); g.fillStyle = '#1d1b19';
        for (const v of PANELS) {
          const px = v[0] * cr + v[2] * sr; const pz = v[2] * cr - v[0] * sr; if (pz < 0.05) continue;
          g.beginPath(); g.ellipse(x + px * r, y + v[1] * r, r * 0.33 * Math.max(0.2, pz), r * 0.33, Math.atan2(v[1], px), 0, TAU); g.fill();
        }
        g.restore();
      }
      return c;
    });
  }

  // ---------- the main camera ----------
  // High in the main stand, a long way back. The scene says what to look at (C.cam) and how far towards the stand play
  // comes (C.front); the shape of the picture decides how much of the pitch it can hold. Whatever that is, there is always
  // some grass in front of play - by the near touchline the line itself - and never much of what lies beyond the line. A
  // goal under attack is all of it in the picture, and so is play in a corner of the pitch.
  const SEAT = { back: 55, up: 32, slide: 0.62 }; // m behind the touchline, m up; how far he goes along with play
  const WIDE = 1.77; const DEEP = [2.39, 1.8]; const MOST = 3.2; // focal length: by the picture's width; by its height at least (held sideways, upright) and at most
  const ROOM = 9; const LINE = 2.4; const GRASS = 5; // m: grass in front of play; no more than so far beyond the line for it; ever
  const ASIDE = 0.36; // of the width: play is no further than that from the middle
  const beyond = (v, r) => (v <= -r ? 0 : v >= r ? v : ((v + r) * (v + r)) / (4 * r)); // how far v is over 0, setting in softly
  const greater = (a, b, r) => b + beyond(a - b, r); const lesser = (a, b, r) => b - beyond(b - a, r);
  const SOFT = 0.012; // radians
  function fromStand(w, h, C, u) {
    const c = C.cam(u); const k = C.attack(u); const live = (1 - smooth(13, 21, u - C.shout)) * (1 - C.close(u)); const front = C.front(u); // (after a goal, and at an overhead kick, it goes in on the man)
    const f = clamp(w * WIDE, h * lerp(DEEP[0], DEEP[1], 1 - smooth(0.8, 1.15, w / h)), h * MOST) * c.zoom; const half = Math.atan(h / 2 / f);
    const low = lesser(front + ROOM, H + LINE, 3);
    const from = (x) => {
      const px = W / 2 + (x - W / 2) * SEAT.slide; const py = H + SEAT.back; const l = Math.hypot(x - px, c.ty - py); const fx = (x - px) / l; const fy = (c.ty - py) / l; // which way he looks, level
      const down = (y) => Math.atan2(SEAT.up, (x - px) * fx + (y - py) * fy); // how far down he looks at the grass y m across the pitch
      const tilt = Math.atan2(SEAT.up, l); const d = SEAT.up / Math.tan(lerp(tilt, lesser(greater(tilt, down(low) - half, SOFT), down(H + GRASS) - half, SOFT), live));
      return camera(w, h, px, py, SEAT.up, px + fx * d, py + fy * d, 0, f);
    };
    let x = c.tx; let cam = from(x); if (live <= 0) return cam;
    const near = smooth(42, 18, k.away) * live;
    if (near > 0 && cam.at(k.gx + k.dir * 2.6, 34, 0)) { // px of the goal outside
      const out = beyond(k.dir > 0 ? cam.X - w * 0.965 : w * 0.035 - cam.X, 16);
      if (out > 0) { x += (k.dir * out * near) / cam.S; cam = from(x); }
    }
    cam.at(k.gx - k.dir * k.away, front, 0); const off = cam.X - w / 2; const out = beyond(Math.abs(off) - w * ASIDE, 30);
    return out > 0 ? from(x + (Math.sign(off) * out * live) / cam.S) : cam;
  }

  function fromGoal(w, h, C, u, r) { // from behind it, for a goal shown again
    const k = smooth(C.goal.f0 - 12, C.goalF + 6, u); const [x, y] = r.at(u);
    return camera(w, h, r.cam[0], r.cam[1], r.cam[2], x, y, lerp(1.7, 1.35, k), Math.max(h, w * 0.5) * 1.42 * lerp(0.94, 1.12, k));
  }

  function create({ canvas, photo, calm, figures = false }) {
    const ctx = canvas.getContext('2d', { alpha: false });
    let w = 0; let h = 0; let dpr = 1; let step = 0; let balls = null;
    const tags = new Map(); // name tags, made once each
    const plain = () => { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1; };

    function resize() {
      const r = canvas.getBoundingClientRect();
      w = Math.max(1, Math.round(r.width)); h = Math.max(1, Math.round(r.height));
      dpr = Math.min(SCALES[step], root.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      tags.clear();
    }
    const quality = {
      get scale() { return dpr; },
      lower() {
        while (step < SCALES.length - 1 && SCALES[step] >= dpr) step++;
        if (SCALES[step] >= dpr) return false;
        resize();
        return true;
      },
      best() { step = 0; resize(); },
    };

    // ---------- name tags ----------
    function tag(m, big) {
      const im = big ? photo(m.id) : null; const key = `${m.id}${big ? 'b' : 's'}${im ? 'p' : ''}`;
      let t = tags.get(key);
      if (!t) {
        const tw = big ? 190 : 110; const th = big ? 50 : 22;
        const c = Ground.blank(tw * dpr, th * dpr); const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.textBaseline = 'middle';
        if (big) bigTag(g, tw / 2, th - 11, m, im); else smallTag(g, tw / 2, m);
        t = { c, w: tw, h: th }; tags.set(key, t);
      }
      return t;
    }
    const side = (m) => (m.side === 'home' ? COL.home : COL.away);
    function smallTag(g, x, m) {
      g.font = `600 11px ${KOREAN}`; const tw = Math.min(106, g.measureText(m.name).width + 8); const x0 = Math.round(x - tw / 2);
      g.fillStyle = side(m); g.fillRect(x0, 3, tw, 16); g.fillStyle = COL.paper; g.fillText(m.name, x0 + 4, 11.5, tw - 8);
    }
    function bigTag(g, x, y, m, im) { // his face (or number), his name, and a point down at him
      const ph = 30; g.font = `600 14px ${KOREAN}`; const tw = Math.min(182, g.measureText(m.name).width + 16 + ph); const x0 = Math.round(x - tw / 2); const y0 = y - ph;
      g.fillStyle = COL.ink; g.fillRect(x0 - 2, y0 - 2, tw + 4, ph + 4); g.beginPath(); g.moveTo(x - 7, y + 1); g.lineTo(x + 7, y + 1); g.lineTo(x, y + 9); g.fill();
      g.fillStyle = side(m); g.fillRect(x0 + ph, y0, tw - ph, ph); g.fillStyle = COL.paper; g.fillText(m.name, x0 + ph + 8, y0 + ph / 2 + 1, tw - ph - 14);
      g.fillStyle = COL.paper2; g.fillRect(x0, y0, ph, ph);
      if (im) { const s = Math.min(im.width, im.height); g.drawImage(im, (im.width - s) / 2, 0, s, s, x0, y0, ph, ph); } else { g.fillStyle = COL.ink; g.font = '400 17px Anton, Impact, sans-serif'; g.textAlign = 'center'; g.fillText(String(m.no), x0 + ph / 2, y0 + ph / 2 + 1); }
    }
    function put(m, big, x, y, a) { // its foot at (x, y)
      const t = tag(m, big); ctx.globalAlpha = a;
      ctx.drawImage(t.c, Math.round((x - t.w / 2) * dpr) / dpr, Math.round((y - t.h) * dpr) / dpr, t.w, t.h);
      ctx.globalAlpha = 1;
    }
    function names(C, u, cam, b) {
      const since = u - C.goalF; const next = C.shots.find((k) => k.f1 >= u); const last = C.shots.filter((k) => k.f1 < u).pop();
      const over = (m) => cam.at(m.J[HD * 3], m.J[HD * 3 + 1], m.J[HD * 3 + 2] + 0.3);
      const used = []; const main = C.men[C.focus[clamp(Math.round(u), 0, C.n - 1)]] || null; const named = main && C.visible(main, u) && since < 12 && !C.shots.some((k) => k.acro && u > k.f0 - 5 && u < k.f0 + 9) && over(main);
      const mx = cam.X; const my = cam.Y;
      if (named) { const tall = 1.95 * main.S * cam.S; used.push([mx, my - 22, 62, 30], [mx, my + tall / 2, 0, tall / 2 + 8]); } // (his own tag and himself stay clear)
      // the men around the ball; at a strike only the man himself
      const a = since > 0 ? 0 : (next ? 1 - smooth(next.f0 - 9, next.f0 - 5, u) : 1) * (last ? smooth(last.f1 + 4, last.f1 + 9, u) : 1);
      if (a > 0.05) {
        const near = [];
        for (const m of C.men) if (m !== main && m.side !== 'ref' && C.visible(m, u)) { const d = Math.hypot(m.x(u) - b[0], m.y(u) - b[1]); if (d < 13) near.push([d, m]); }
        near.sort((p, q) => p[0] - q[0]);
        for (const [d, m] of near.slice(0, 4)) {
          const k = a * smooth(13, 9, d); if (k < 0.05 || !over(m)) continue;
          const x = cam.X; const y = cam.Y - 12; if (used.some((r) => Math.abs(r[0] - x) < r[2] + 26 && Math.abs(r[1] - y) < r[3])) continue;
          used.push([x, y, 26, 18]); put(m, false, x, y + 12, k * 0.92);
        }
      }
      if (named) put(main, true, mx, my, 1);
    }
    function warm(C) { for (const m of C.men) if (m.side !== 'ref') { tag(m, false); tag(m, true); } }

    // ---------- small map ----------
    function map(C, u, cam, b, seen) {
      const mw = clamp(w * 0.15, 104, 178); const k = mw / W; const mh = H * k; const x0 = w - mw - 14; const y0 = h - mh - 14;
      let a = 1 - smooth(0, 4, u - C.goalF);
      if (cam.at(b[0], b[1], b[2])) a *= lerp(0.16, 1, smooth(20, 130, Math.hypot(Math.max(0, x0 - cam.X), Math.max(0, y0 - cam.Y)))); // (out of the ball's way)
      if (a <= 0.01) return;
      ctx.globalAlpha = a;
      ctx.fillStyle = COL.ink; ctx.fillRect(x0 - 5, y0 - 5, mw + 10, mh + 10); ctx.fillStyle = COL.paper; ctx.fillRect(x0 - 3, y0 - 3, mw + 6, mh + 6);
      ctx.strokeStyle = '#a99f8b'; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, mw - 1, mh - 1);
      ctx.beginPath(); ctx.moveTo(x0 + mw / 2, y0); ctx.lineTo(x0 + mw / 2, y0 + mh); ctx.moveTo(x0 + mw / 2 + 9.15 * k, y0 + mh / 2); ctx.arc(x0 + mw / 2, y0 + mh / 2, 9.15 * k, 0, TAU);
      ctx.rect(x0, y0 + 13.8 * k, 16.5 * k, 40.3 * k); ctx.rect(x0 + mw - 16.5 * k, y0 + 13.8 * k, 16.5 * k, 40.3 * k); ctx.stroke();
      const dot = (x, y, r, col) => { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x0 + clamp(x, 0, W) * k, y0 + clamp(y, 0, H) * k, r, 0, TAU); ctx.fill(); };
      for (const m of C.men) if (m.side !== 'ref' && C.visible(m, u)) dot(m.x(u), m.y(u), 2.7, side(m));
      if (seen) { dot(b[0], b[1], 3, COL.ink); dot(b[0], b[1], 1.6, '#fff'); }
      ctx.globalAlpha = 1;
    }

    // ---------- ball ----------
    const A3 = [0, 0, 0]; const B3 = [0, 0, 0]; const C3 = [0, 0, 0];
    function drawBall(cam, C, u, b, shaded) {
      const r0 = Scene.RADIUS; const v = C.ball(Math.max(0, u - 0.4), A3); const speed = Math.hypot(b[0] - v[0], b[1] - v[1]) / 0.04;
      if (speed > 15 && u < C.goalF + 0.6) { // the streak of a hard ball
        let from = 0; for (const k of C.kicks) if (k.f <= u) from = k.f;
        for (let i = 7; i > 0; i--) {
          C.ball(Math.max(from, u - i * 0.17), A3); C.ball(Math.max(from, u - (i - 1) * 0.17), C3);
          if (!cam.at(A3[0], A3[1], A3[2])) continue; const x = cam.X; const y = cam.Y; const s = cam.S; if (!cam.at(C3[0], C3[1], C3[2])) continue;
          ctx.fillStyle = `rgba(247,243,233,${(0.34 * (1 - i / 8)).toFixed(3)})`; ctx.beginPath(); cap(ctx, x, y, r0 * s * (1 - i / 9), cam.X, cam.Y, r0 * cam.S * (1 - (i - 1) / 9)); ctx.fill();
        }
      }
      if (!cam.at(b[0], b[1], b[2])) return;
      const r = Math.max(2.6, r0 * cam.S); const o = r + Math.max(1, r * 0.12); const k = ((Math.round((lin(C.roll, u) / TAU) * TURNS) % TURNS) + TURNS) % TURNS;
      ctx.drawImage(balls[shaded ? 0 : 1], k * CELL, 0, CELL, CELL, cam.X - o, cam.Y - o, o * 2, o * 2);
    }

    // the big letters on the grass: as wide as the picture can hold
    const lettering = (goal) => { const k = smooth(1.05, 1.75, w / h); const wide = lerp(25, 39, k); return [goal.gx - goal.dir * lerp(15, 22.3, k) - wide / 2, 32 - wide * 0.39, wide, wide * 0.78]; };

    // ---------- the picture ----------
    const deeper = (a, b) => b.z - a.z;
    function draw(C, u, { replay = null, now = 0 }) {
      const since = (u - C.goalF) / 10; // s since the goal
      const cam = replay ? fromGoal(w, h, C, u, replay) : fromStand(w, h, C, u);
      if (!replay && !calm && since > 0.05 && since < 0.5) { const a = (0.5 - since) * 0.18; cam.px += Math.sin(now * 71) * a; cam.pz += Math.sin(now * 57) * a; }
      const b = C.ball(u, B3); const seen = C.ballSeen(u);
      const { goal } = C; const scored = goal && since > 0;
      plain(); ctx.fillStyle = COL.sky; ctx.fillRect(0, 0, w, h);

      Ground.pitch(ctx, cam);
      if (scored && !replay) Ground.type(ctx, cam, ...lettering(goal), ((u - C.shout) / 10 - 0.12) / 0.75, smooth(14, 18, u - C.shout));
      Ground.standShade(ctx, cam);
      const joy = { home: 0, away: 0 }; if (scored && !calm) joy[goal.ev.side] = smooth(0.02, 0.35, since);
      const stands = [['far', W / 2, -20], ['left', -20, H / 2], ['right', W + 20, H / 2], ['near', W / 2, H + 20]]
        .filter(([k]) => !(k === 'right' && cam.px > W) && !(k === 'left' && cam.px < 0) && !(k === 'near' && !replay))
        .map(([k, x, y]) => { cam.at(x, y, 5); return { k, z: cam.Z }; }).sort(deeper);
      for (const s of stands) Ground.stand(ctx, cam, dpr, s.k, now, joy);
      Ground.boards(ctx, cam, dpr);

      const men = C.men.filter((m) => C.visible(m, u));
      for (const m of men) C.pose(m, u, now);
      // Shadows on the grass: one path to a man, filled once, so that crossing limbs do not darken twice.
      ctx.fillStyle = 'rgba(12,36,23,0.42)';
      for (const m of men) {
        const x = m.J[0]; const y = m.J[1];
        if (!cam.at(x, y, 0) || cam.X < -300 || cam.X > w + 300) continue;
        ctx.beginPath(); if (!Ground.inShade(x, y)) Body.shadow(ctx, cam, m.J, m.S, SUN, cam.S > 44);
        cam.at(x, y, 0); const r = 0.36 * Scene.SCALE * cam.S; ctx.moveTo(cam.X + r, cam.Y); ctx.ellipse(cam.X, cam.Y, r, r * 0.36, 0, 0, TAU); ctx.fill();
      }
      const shaded = Ground.inShade(b[0], b[1]); const off = shaded ? 0 : b[2];
      if (seen && cam.at(b[0] + off * SUN.x, b[1] + off * SUN.y, 0)) { const r = Math.max(2.4, Scene.RADIUS * 1.05 * cam.S); ctx.beginPath(); ctx.ellipse(cam.X, cam.Y, r, r * 0.45, 0, 0, TAU); ctx.fill(); }

      // everything that stands up, far to near
      const modelled = figures ? Figure.get() : null; let ready = false; if (modelled) modelled.begin(cam, dpr);
      const list = []; const dark = -SUN.x * cam.rx - SUN.y * cam.ry > 0 ? -1 : 1;
      for (const m of men) {
        if (!cam.at(m.J[0], m.J[1], 0.9)) continue;
        const kit = Man.KIT[m.side === 'ref' ? 'ref' : m.side + (m.gk ? 'GK' : '')];
        const z = cam.Z; const o = { dpr, look: m.look, face: m.face, down: m.down, shade: dark, dim: Ground.inShade(m.J[0], m.J[1]), joy: scored && since > m.wait && m.side === goal.ev.side };
        const cell = modelled ? modelled.add(m.J, m.S, kit, m.no, o) : null;
        list.push({ z, fn: () => { if (cell && ready) modelled.put(ctx, cell); else Man.draw(ctx, cam, m.J, m.S, kit, m.no, { ...o, face: m.down > 0.3 ? null : m.face }); } });
      }
      if (seen && cam.at(b[0], b[1], b[2])) list.push({ z: cam.Z - 0.12, fn: () => drawBall(cam, C, u, b, shaded) });
      const hit = C.net && C.net.at >= 0 && since >= C.net.at ? { ...C.net, t: since - C.net.at, push: C.net.push[Math.min(C.net.push.length - 1, Math.round(since * 100))] } : null;
      Ground.goalParts(ctx, cam, -1, hit && goal.dir < 0 ? hit : null, list); Ground.goalParts(ctx, cam, 1, hit && goal.dir > 0 ? hit : null, list);
      Ground.flags(ctx, cam, now, list);
      if (modelled) ready = modelled.render();
      list.sort(deeper); for (const i of list) i.fn();
      if (modelled) modelled.done();

      if (replay) { Ground.backs(ctx, cam); return; }
      if (scored && !calm) Ground.paper(ctx, cam, since, goal.gx - goal.dir * 48, goal.gx + goal.dir * 8, goal.dir > 0 ? COL.home : COL.away);
      names(C, u, cam, b);
      map(C, u, cam, b, seen);
    }

    // ---------- from one scene to the next ----------
    const ease = (t) => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };
    function wipe(k, team) {
      const slant = h * 0.42; plain();
      [[0, COL.ink], [0.035, COL.paper], [0.1, team === 'away' ? COL.away : COL.home]].forEach(([late, col]) => {
        const front = lerp(-slant - 40, w + slant, ease((k - late) / 0.38)); const back = lerp(-slant * 2 - 60, w + slant, ease((k - 0.6 + late) / 0.4));
        if (front <= back) return;
        ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(back + slant, 0); ctx.lineTo(front + slant, 0); ctx.lineTo(front, h); ctx.lineTo(back, h); ctx.fill();
      });
    }

    function build(teams) { if (Ground.build(teams)) Man.forget(); if (!balls) balls = drawBalls(); tags.clear(); }
    function dispose() { tags.clear(); canvas.width = 1; canvas.height = 1; } // (iPadOS counts the memory of every canvas)
    return { build, resize, warm, draw, wipe, quality, dispose };
  }

  const api = { create, fromStand, fromGoal, CUT, SCALES };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Stage = api; }
})(typeof window !== 'undefined' ? window : globalThis);
