// Match screen: replays the event list produced by Sim.simulate on a pitch.
//
// Everything moves in pitch meters (105 x 68) on a requestAnimationFrame loop:
//  - Players are steering agents whose top speed comes from their pace, with acceleration,
//    separation, a team shape that follows the ball and reflects tactics, pressing and runs.
//  - The ball is held (dribbled), in flight (ground pass with friction, or lofted with a
//    height arc + shadow, then bounces and rolls), or dead. Fast balls leave a short trail.
//  - Set pieces (free kicks with a wall, penalties, corners), fouls and cards are staged.
(function () {
  const $ = (s) => document.querySelector(s);
  const W = 105;
  const H = 68;
  const TIME_SCALE = 2.5;         // simulated seconds per real second at 1x
  const other = (s) => (s === 'home' ? 'away' : 'home');
  const key = (side, i) => `${side}-${i}`;
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dirOf = (side) => (side === 'home' ? 1 : -1);
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const lerpP = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const inPitch = (p, m = 1.5) => ({ x: clamp(p.x, m, W - m), y: clamp(p.y, m, H - m) });

  const PASS = {
    short: { air: false, arrive: 5 },
    cutback: { air: false, arrive: 6 },
    through: { air: false, arrive: 7, lead: 9 },
    long: { air: true, peak: 0.11 },
    switch: { air: true, peak: 0.09 },
    cross: { air: true, peak: 0.08 },
    punt: { air: true, peak: 0.17 },
    corner: { air: true, peak: 0.13 },
    fkcross: { air: true, peak: 0.1 },
    throw: { air: true, peak: 0.06 },
  };
  const SHOT_KO = { shot: '슛', long: '중거리 슛', header: '헤딩', freekick: '프리킥', penalty: '페널티킥' };
  const TECH_KO = { volley: '발리슛', scissors: '시저스킥', overhead: '오버헤드킥', diving: '다이빙 헤딩' };
  const shotKo = (ev) => TECH_KO[ev.tech] || SHOT_KO[ev.kind];
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  // A few ways of saying each thing, so the log does not read like a machine.
  // {p} shooter, {k} keeper, {s} kind of shot (슛 / 헤딩 / …)
  const SAY = {
    wide: ['{p}의 {s}이 빗나감', '{p}의 {s}, 골문을 살짝 벗어남', '{p}, 골대 옆으로 흘러나가는 {s}', '{p}의 {s} — 아쉽게 빗나감'],
    over: ['{p}의 {s}이 크로스바 위로', '{p}, 하늘로 날려버린 {s}', '{p}의 {s}이 높게 뜸'],
    deflected: ['{p}의 {s}이 수비 맞고 굴절', '{p}의 {s}, 몸을 던진 수비에 막힘'],
    caught: ['{p}의 {s} — {k} 캐치', '{k}, {p}의 {s}을 안정적으로 잡아냄', '{p}의 {s}, {k} 정면'],
    parried: ['{p}의 {s} — {k} 선방!', '{k}, {p}의 {s}을 쳐냄!', '{k}의 다이빙 세이브! {p}의 {s}'],
    post: ['{p}의 {s}이 골대를 맞음!', '골대! {p}의 {s}이 포스트를 때림', '{p}, 골대 불운!'],
    bar: ['{p}의 {s}이 크로스바를 강타!', '크로스바! {p}의 {s}', '{p}의 {s}, 크로스바 맞고 튕겨나옴'],
    rebound: ['세컨드볼을 {p}가 다시 슛', '흘러나온 공 — {p}'],
  };
  const say = (kind, v) => pick(SAY[kind]).replace('{p}', v.p || '').replace('{k}', v.k || '').replace('{s}', v.s || '슛');
  // Whoever plays the ball next in the engine's story (to send them onto a loose ball).
  const nextTaker = (next) => {
    if (!next || !next.side) return null;
    if (next.from !== undefined && ['pass', 'intercept', 'dribble', 'onetwo', 'offside', 'goal', 'save', 'miss', 'nogoal'].includes(next.type)) return key(next.side, next.from);
    if (next.holder !== undefined && ['gkball', 'goalkick'].includes(next.type)) return key(next.side, next.holder);
    return null;
  };

  let teams = null;
  let result = null;
  let runId = 0;
  let speed = 2; // default playback speed (matches the highlighted 2× button)
  let skipping = false;
  let quiet = false; // what is announced now happened between two scenes of the broadcast view: log and score only
  let backCb = () => {};
  const live = { possession: 'home', kickoff: false, celebrate: null, setPiece: null, score: { home: 0, away: 0 }, cards: null };

  const agents = {};
  const ball = { p: { x: W / 2, y: H / 2 }, h: 0, mode: 'dead', holder: null, fl: null, spin: 0, touch: 0, alpha: 1, dest: null, speed: 0 };
  const trail = [];
  // The referee trails play diagonally and runs in to show cards.
  const ref = { p: { x: W / 2, y: H / 2 + 8 }, v: { x: 0, y: 0 }, goal: null, ov: null, el: null };
  // Looked up once: these are touched on every animation frame.
  const ballEl = $('#ball');
  const shadowEl = $('#ball-shadow');
  const trailEl = $('#ball-trail');
  const logEl = $('#log');
  const clockEl = $('#clock');
  // Only write a style when it actually changes (most tokens stand still most of the time).
  const setTf = (el, v) => { if (el.tfNow !== v) { el.tfNow = v; el.style.transform = v; } };
  const setOp = (el, v) => { if (el.opNow !== v) { el.opNow = v; el.style.opacity = v; } };
  let simT = 0;
  let last = 0;
  let rafGen = 0;
  let pxPerM = 11;
  let timers = [];

  // ---------- time ----------
  // Sim-time wait. A wait requested by a match that has since been stopped never resolves,
  // so an old playback chain quietly ends instead of touching the new match.
  function simWait(sec) {
    const run = runId;
    if (skipping) return run === runId ? Promise.resolve() : new Promise(() => {});
    return new Promise((resolve) => timers.push({ at: simT + sec, resolve, run }));
  }

  // ---------- team shape ----------
  function shapeTarget(o) {
    const side = o.side;
    const inPoss = live.possession === side;
    const tac = teams[side].tactic || {};
    const bx = (ball.p.x / W) * 100;
    const by = (ball.p.y / H) * 100;
    const bD = side === 'home' ? bx : 100 - bx;
    const bW = side === 'home' ? by : 100 - by;
    // the same shape the engine reasons with (js/shape.js), plus each player's own small drift
    let { d, w } = Shape.shapeSpot(o.slot, tac, bD, bW, inPoss);
    if (o.slot.role !== 'GK') {
      d += o.offs.dx * (inPoss ? 1 : 0.4);
      w += o.offs.dy;
    }
    // kick-off: everyone in his own half, the other side outside the centre circle
    if (live.kickoff) d = Math.min(d, side === live.possession ? 48 : 40);
    d = clamp(d, 1.5, 96);
    w = clamp(w, 4, 96);
    const xp = side === 'home' ? d : 100 - d;
    const yp = side === 'home' ? w : 100 - w;
    return { x: (xp / 100) * W, y: (yp / 100) * H };
  }

  // Players still on the pitch. Rebuilt only when someone leaves it (not on every physics step).
  let activeList = [];
  const refreshActive = () => { activeList = Object.values(agents).filter((o) => !o.gone); };
  const activeAgents = () => activeList;

  // Top speed from pace: 50 -> 5.8 m/s, 97 -> ~8.4 m/s; jogging is ~62 % of that.
  function setPace(o, player) {
    o.sprint = Shape.topSpeed(player.pac);
    o.jog = o.sprint * 0.62;
    o.phy = player.phy ?? 70;
    // with the ball at his feet nobody runs flat out: a good dribbler keeps more of his pace
    o.ballSpd = o.sprint * clamp(0.68 + ((player.dri ?? 70) - 70) / 250, 0.64, 0.8);
  }
  // Stamina option: legs get heavier with minutes played (up to -14 %, less for strong players).
  function tiredness(o) {
    if (!live.stamina || o.role === 'GK') return 1;
    const played = Math.max(0, (live.minute || 0) - (o.since || 0));
    const resist = clamp(1 - (o.phy - 60) / 70, 0.35, 1);
    return 1 - 0.14 * Math.min(1, played / 95) * resist;
  }

  function plan() {
    const list = activeAgents();
    list.forEach((o) => {
      o.goal = shapeTarget(o);
      o.max = o.role === 'GK' ? o.jog * 0.85 : o.jog;
      if (live.kickoff && ball.mode === 'dead') o.max *= 1.4; // trotting back for the kick-off
      o.acc = 8;
    });

    // sent-off players walk to the touchline
    list.filter((o) => o.off).forEach((o) => {
      o.goal = { x: o.p.x, y: o.p.y < H / 2 ? -3 : H + 3 };
      o.max = 2.5;
    });

    if (live.celebrate) {
      const { side, scorer, corner } = live.celebrate;
      const sc = agents[scorer];
      list.forEach((o) => {
        if (o.off) return;
        if (o.key === scorer) { o.goal = corner; o.max = o.jog * 1.3; }
        else if (o.side === side && o.role !== 'GK') {
          const a = (o.i / 11) * Math.PI * 2;
          o.goal = inPitch({ x: sc.p.x + Math.cos(a) * 2.2, y: sc.p.y + Math.sin(a) * 2.2 });
          o.max = o.jog * 1.2;
        } else o.max = 2.5;
      });
      return;
    }

    if (live.setPiece) {
      list.forEach((o) => { if (o.spot && !o.off) { o.goal = o.spot; o.max = o.jog; } });
    } else {
      // Pressing: nearest opponents close down the ball carrier / landing spot.
      const focus = ball.mode === 'held' && ball.holder ? ball.p : ball.dest;
      const attSide = ball.mode === 'held' && ball.holder ? agents[ball.holder].side : live.possession;
      if (focus && !live.kickoff) {
        const defTac = teams[other(attSide)].tactic || {};
        // How hard the nearest man closes the ball down, and how much room he leaves: only a high
        // press hunts at a sprint; otherwise he jockeys a few meters off, so the carrier gets time to look up.
        const pressSpd = defTac.press === 'high' ? 0.95 : defTac.press === 'low' ? 0.64 : 0.76;
        const standOff = defTac.press === 'high' ? 2.6 : defTac.press === 'low' ? 7 : 5.2;
        // ...and nobody reacts the instant the ball arrives: the receiver has a moment before he is closed down
        const react = defTac.press === 'high' ? 0.35 : defTac.press === 'low' ? 1.1 : 0.75;
        const settled = ball.mode !== 'held' || simT - (ball.since || 0) >= react;
        let p1 = null; let p2 = null; let d1 = Infinity; let d2 = Infinity;
        for (let n = 0; n < list.length; n++) {
          const o = list[n];
          if (o.side === attSide || o.role === 'GK' || o.ov || o.off) continue;
          const dd = dist(o.p, focus);
          if (dd < d1) { p2 = p1; d2 = d1; p1 = o; d1 = dd; } else if (dd < d2) { p2 = o; d2 = dd; }
        }
        if (p1 && settled) {
          p1.goal = inPitch({ x: focus.x + dirOf(attSide) * standOff, y: focus.y });
          p1.max = p1.sprint * pressSpd;
        }
        if (p2 && settled) {
          p2.goal = lerpP(p2.goal, focus, defTac.press === 'high' ? 0.4 : 0.2);
          p2.max = p2.jog * 1.1;
        }
      }
      if (ball.mode === 'held' && ball.holder) {
        const c = agents[ball.holder];
        if (c.run) { c.goal = c.run; c.max = c.role === 'GK' ? 2.5 : c.jog * 1.1; }
      }
    }

    list.forEach((o) => {
      if (o.ov && !o.off) {
        o.goal = o.ov.t;
        o.max = o.ov.spd === 'sprint' ? o.sprint : o.ov.spd;
        o.acc = o.ov.acc || 14;
      }
      // ...and he picks it up over a few strides, not in one
      if (ball.mode === 'held' && ball.holder === o.key) { o.max = Math.min(o.max, o.ballSpd); o.acc = Math.min(o.acc, 6); }
      if (!o.off) o.max *= tiredness(o);
    });
  }

  // ---------- physics ----------
  function stepAgents(dt) {
    const list = activeAgents();
    list.forEach((o) => {
      const dx = o.goal.x - o.p.x;
      const dy = o.goal.y - o.p.y;
      const d = Math.hypot(dx, dy);
      const want = d < 0.05 ? 0 : o.max * Math.min(1, d / 3.5);
      let dvx = (d ? (dx / d) * want : 0) - o.v.x;
      let dvy = (d ? (dy / d) * want : 0) - o.v.y;
      const dv = Math.hypot(dvx, dvy);
      const maxDv = o.acc * dt;
      if (dv > maxDv && dv > 0) { dvx *= maxDv / dv; dvy *= maxDv / dv; }
      o.v.x += dvx;
      o.v.y += dvy;
    });
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const A = list[a];
        const B = list[b];
        const dx = B.p.x - A.p.x;
        const dy = B.p.y - A.p.y;
        const d = Math.hypot(dx, dy) || 0.01;
        if (d < 2) {
          const push = ((2 - d) * 4 * dt) / d;
          A.v.x -= dx * push; A.v.y -= dy * push;
          B.v.x += dx * push; B.v.y += dy * push;
        }
      }
    }
    list.forEach((o) => {
      o.p.x = clamp(o.p.x + o.v.x * dt, 0.5, W - 0.5);
      o.p.y = clamp(o.p.y + o.v.y * dt, o.off ? -4 : 0.5, o.off ? H + 4 : H - 0.5);
      o.stride += Math.hypot(o.v.x, o.v.y) * dt * 2.4;
      if (o.off && (o.p.y < -2 || o.p.y > H + 2)) { o.gone = true; o.el.hidden = true; refreshActive(); }
      if (simT > o.nextOff) {
        const att = live.possession === o.side && (o.role === 'FWD' || o.role === 'MID');
        o.offs = { dx: rand(-3, 3) + (att ? rand(0, 6) : 0), dy: rand(-4, 4) };
        o.nextOff = simT + rand(1.5, 4);
      }
    });
  }

  function stepRef(dt) {
    const side = ball.p.y < H / 2 ? 1 : -1; // stay on the far side of the ball
    const goal = ref.ov || inPitch({ x: ball.p.x - dirOf(live.possession) * 9, y: ball.p.y + side * 10 }, 3);
    const max = ref.ov ? 8 : 6;
    const dx = goal.x - ref.p.x;
    const dy = goal.y - ref.p.y;
    const d = Math.hypot(dx, dy);
    const want = d < 0.05 ? 0 : max * Math.min(1, d / 4);
    const k = 1 - Math.exp(-dt * 3);
    ref.v.x += ((d ? (dx / d) * want : 0) - ref.v.x) * k;
    ref.v.y += ((d ? (dy / d) * want : 0) - ref.v.y) * k;
    ref.p.x += ref.v.x * dt;
    ref.p.y += ref.v.y * dt;
  }

  function stepBall(dt) {
    const before = { ...ball.p };
    if (ball.mode === 'flight') {
      const f = ball.fl;
      f.t = Math.min(f.T, f.t + dt);
      const u = f.t / f.T;
      const s = f.air ? f.D * u : f.v0 * f.t - (f.dec * f.t * f.t) / 2;
      ball.p = { x: f.from.x + f.ux * s, y: f.from.y + f.uy * s };
      ball.h = f.h0 * (1 - u) + f.h1 * u + 4 * f.peak * u * (1 - u);
      if (f.t >= f.T) finishFlight();
    } else if (ball.mode === 'held' && ball.holder) {
      const o = agents[ball.holder];
      const sp = Math.hypot(o.v.x, o.v.y);
      const hd = sp > 0.8 ? { x: o.v.x / sp, y: o.v.y / sp } : { x: dirOf(o.side), y: 0 };
      // small touches ahead of him: the ball stays within a stride, it does not shoot out and back
      ball.touch += sp * dt * 0.6;
      const lead = 0.6 + (sp > 0.8 ? 0.4 * Math.abs(Math.sin(ball.touch)) : 0);
      const want = { x: o.p.x + hd.x * lead, y: o.p.y + hd.y * lead + 0.4 };
      const k = 1 - Math.exp(-dt * 9);
      ball.p = lerpP(ball.p, want, k);
      ball.h += (0 - ball.h) * k;
    } else if (ball.mode === 'hover' && ball.holder) {
      const o = agents[ball.holder];
      ball.p = lerpP(ball.p, { x: o.p.x, y: o.p.y }, 1 - Math.exp(-dt * 10));
    }
    const moved = dist(before, ball.p);
    ball.speed = dt > 0 ? moved / dt : 0;
    ball.spin = (ball.spin + moved * 55) % 360;
  }

  function finishFlight() {
    const f = ball.fl;
    ball.fl = null;
    ball.dest = null;
    ball.p = { ...f.to };
    ball.h = f.h1;
    ball.mode = f.then.mode;
    ball.holder = f.then.holder || null;
    f.resolve();
  }

  function flightTime(D, o) {
    if (o.T) return o.T;
    if (o.air) return 0.55 + D / 21;
    const v1 = o.arrive ?? 5;
    const dec = o.dec ?? 5;
    return (Math.sqrt(v1 * v1 + 2 * dec * D) - v1) / dec;
  }

  function kick(to, o) {
    const from = { ...ball.p };
    const D = Math.max(0.01, dist(from, to));
    const T = Math.max(0.12, flightTime(D, o));
    const dec = o.dec ?? 5;
    const v1 = o.arrive ?? 5;
    const f = {
      from, to: { ...to }, D, T, t: 0, air: !!o.air,
      ux: (to.x - from.x) / D, uy: (to.y - from.y) / D,
      v0: o.air ? 0 : Math.sqrt(v1 * v1 + 2 * dec * D), dec,
      h0: o.h0 ?? ball.h, h1: o.h1 ?? 0, peak: o.air ? (o.peakAbs ?? D * (o.peak ?? 0.1)) : (o.peakAbs ?? 0),
      then: o.then || { mode: 'dead' },
    };
    ball.mode = 'flight';
    ball.holder = null;
    ball.dest = { ...to };
    // boot on ball: a proper strike, not bounces/rolls (those start at ground level with low peaks)
    if (!skipping && !o.silent) Sound.kick(clamp(D / T / 30, 0.15, 1));
    return new Promise((resolve) => {
      f.resolve = resolve;
      ball.fl = f;
      if (skipping) finishFlight();
    });
  }

  // A lofted ball lands, bounces twice (lower each time) and rolls to the receiver.
  async function bounceAndRoll(landing, dir, toK) {
    if (skipping) { if (toK) { ball.mode = 'held'; ball.holder = toK; } return; }
    const ux = dir.x;
    const uy = dir.y;
    const b1 = inPitch({ x: landing.x + ux * 2.4, y: landing.y + uy * 2.4 });
    await kick(b1, { air: true, T: 0.42, peakAbs: 0.7, h0: 0, h1: 0, then: { mode: 'dead' }, silent: true });
    const b2 = inPitch({ x: b1.x + ux * 1.3, y: b1.y + uy * 1.3 });
    await kick(b2, { air: true, T: 0.24, peakAbs: 0.22, h0: 0, h1: 0, then: { mode: 'dead' }, silent: true });
    // he runs onto it (and it only rolls to him if he cannot get there)
    if (toK) await collect(toK, 1.5);
  }

  const footOf = (k) => {
    const o = agents[k];
    return { x: o.p.x + dirOf(o.side) * 0.6, y: o.p.y + 0.4 };
  };

  // ---------- rendering ----------
  // Everything is positioned with translate3d in px (pitch meters * pxPerM): moving
  // `left/top` would trigger layout for ~25 elements every frame, which tablets feel.
  const px = (m) => (m * pxPerM).toFixed(1);
  function draw() {
    activeAgents().forEach((o) => {
      const sp = Math.hypot(o.v.x, o.v.y);
      const bob = Math.sin(o.stride) * Math.min(1, sp / 6) * 1.6;
      setTf(o.el, `translate3d(${px(o.p.x)}px, ${(o.p.y * pxPerM + bob).toFixed(1)}px, 0) translate(-50%, -50%)`);
      const has = ball.holder === o.key && ball.mode === 'held';
      if (o.hasBall !== has) { o.hasBall = has; o.el.classList.toggle('has-ball', has); }
    });
    if (ref.el) setTf(ref.el, `translate3d(${px(ref.p.x)}px, ${px(ref.p.y)}px, 0) translate(-50%, -50%)`);
    const b = ballEl;
    const s = shadowEl;
    const lift = ball.h * pxPerM * 1.1;
    const bx = px(ball.p.x);
    const by = px(ball.p.y);
    setOp(b, String(ball.alpha));
    setTf(b, `translate3d(${bx}px, ${(ball.p.y * pxPerM - lift).toFixed(1)}px, 0) translate(-50%, -50%) scale(${(1 + ball.h * 0.09).toFixed(3)}) rotate(${ball.spin.toFixed(0)}deg)`);
    setOp(s, (ball.alpha * Math.max(0.12, 0.55 - ball.h * 0.07)).toFixed(2));
    setTf(s, `translate3d(${bx}px, ${by}px, 0) translate(-50%, -50%) scale(${(1 + ball.h * 0.14).toFixed(3)})`);

    // motion trail for fast balls
    // ring of 6 reused entries: no garbage per frame
    const tr = trail.length < 6 ? {} : trail.pop();
    tr.x = ball.p.x; tr.y = ball.p.y; tr.lift = lift; tr.fast = ball.speed > 14 && ball.mode === 'flight';
    trail.unshift(tr);
    const dots = trailEl.children;
    for (let i = 0; i < dots.length; i++) {
      const t = trail[i + 1];
      const d = dots[i];
      if (!t || !t.fast || skipping) { setOp(d, '0'); continue; }
      setTf(d, `translate3d(${px(t.x)}px, ${(t.y * pxPerM - t.lift).toFixed(1)}px, 0) translate(-50%, -50%) scale(${1 - i * 0.15})`);
      setOp(d, String(0.35 - i * 0.07));
    }
  }

  // Sim-time waits (simWait) that are due.
  function fireTimers() {
    if (!timers.length) return;
    const due = [];
    const keep = [];
    for (let k = 0; k < timers.length; k++) {
      const t = timers[k];
      if (t.at > simT) keep.push(t); else if (t.run === runId) due.push(t);
    }
    timers = keep;
    due.forEach((t) => t.resolve());
  }

  let lastTension = 0;
  // the crowd gets louder as an attack nears the box
  function crowdTension(now) {
    if (now - lastTension > 400) {
      lastTension = now;
      const S = live.possession;
      if (S && ball.alpha) {
        const depth = Math.abs(ball.p.x - goalLineX(other(S)) ) / W; // 0 own goal .. 1 opponent goal
        Sound.tension(clamp((depth - 0.55) / 0.35, 0, 1));
      }
    }
  }

  function frame(now, gen) {
    if (gen !== rafGen) return;
    // rAF timestamps can be slightly earlier than performance.now() taken in start(): never go back in time
    // A slow frame (down to 10 fps) is caught up with extra physics steps instead of slowing the match down.
    const real = clamp((now - last) / 1000, 0, 0.1);
    last = now;
    const total = real * speed * TIME_SCALE;
    const n = Math.ceil(total / 0.04) || 1;
    const dt = total / n;
    plan(); // decisions once per frame; only the cheap integration is sub-stepped
    for (let k = 0; k < n; k++) {
      simT += dt;
      stepAgents(dt);
      stepRef(dt);
      stepBall(dt);
    }
    fireTimers();
    draw();
    crowdTension(now);
    requestAnimationFrame((t) => frame(t, gen));
  }

  // ---------- helpers ----------
  const playerOf = (side, i) => teams[side].lineup[i].player;
  const gkKey = (side) => {
    const i = teams[side].lineup.findIndex((e, n) => e.slot.role === 'GK' && !agents[key(side, n)].off);
    return key(side, Math.max(0, i));
  };
  const holdBy = (k) => {
    if (ball.holder !== k || ball.mode !== 'held') ball.since = simT; // a new man on the ball: defenders need a moment to react
    ball.mode = 'held'; ball.holder = k; ball.alpha = 1;
  };
  const goalLineX = (side) => (side === 'home' ? W : 0);
  const goalY = (side, aimY) => {
    const y = 34 + (aimY - 50) * (3.66 / 12);
    return side === 'home' ? y : H - y;
  };
  // Sim coords (attacking team's depth/width 0..100) -> pitch meters for set-piece spots.
  const simToPitch = (side, x, y) => {
    const d = clamp(10 + x * 0.95, 15, 80);
    const xp = side === 'home' ? d : 100 - d;
    const yp = side === 'home' ? y : 100 - y;
    return { x: (xp / 100) * W, y: clamp((yp / 100) * H, 4, H - 4) };
  };

  let bannerTimer = 0;
  function banner(text, side) {
    if (skipping || quiet || tv) return; // (the broadcast view shows it: no words across the picture)
    const el = $('#banner');
    el.textContent = text;
    el.className = 'banner is-on' + (side ? ' banner--' + side : '');
    // one timer: an older banner's timeout must not wipe a newer banner early
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { el.className = 'banner'; }, 1300 / speed);
  }

  // Referee holds the card up; the booked player's token flashes in the card colour.
  function showCard(kind, k) {
    if (skipping || quiet) return Promise.resolve();
    const o = agents[k];
    const card = ref.card; // lives inside the referee element, so it moves with him
    card.className = 'ref-card';
    void card.offsetWidth; // restart the animation
    card.className = 'ref-card is-on ref-card--' + kind;
    ref.el.classList.add('is-showing');
    o.el.classList.add('is-booked', 'is-booked--' + kind);
    // big centre overlay: the card itself + the call + the player's name
    const show = $('#card-show');
    show.className = 'card-show';
    void show.offsetWidth;
    show.className = 'card-show is-on card-show--' + kind;
    show.querySelector('b').textContent = kind === 'yellow' ? 'YELLOW CARD' : 'RED CARD';
    show.querySelector('small').textContent = `${o.side === 'home' ? teams.home.name : teams.away.name} · ${playerOf(o.side, o.i).ko}`;
    const run = runId;
    return new Promise((resolve) => setTimeout(() => {
      if (run !== runId) return;
      show.className = 'card-show';
      card.className = 'ref-card';
      ref.el.classList.remove('is-showing');
      o.el.classList.remove('is-booked', 'is-booked--yellow', 'is-booked--red');
      resolve();
    }, Math.max(1100, 1500 / speed)));
  }

  // Event minute as shown on the clock: 45+2, 90+4 in stoppage time.
  const mm = (ev) => (ev.plus ? `${ev.minute}+${ev.plus}` : String(ev.minute));

  function log(minute, text, side, strong) {
    const li = document.createElement('li');
    li.className = (side ? 'log--' + side : '') + (strong ? ' is-strong' : '');
    const m = document.createElement('time');
    m.textContent = minute + "'";
    const t = document.createElement('span');
    t.textContent = text;
    li.append(m, t);
    logEl.prepend(li);
  }

  function setScore() {
    $('#sb-home').textContent = live.score.home;
    $('#sb-away').textContent = live.score.away;
    ['home', 'away'].forEach((side) => {
      const c = live.cards[side];
      const el = $(`#sb-${side}-cards`);
      el.innerHTML = '';
      for (let i = 0; i < c.yellow; i++) el.append(Object.assign(document.createElement('i'), { className: 'card-y' }));
      for (let i = 0; i < c.red; i++) el.append(Object.assign(document.createElement('i'), { className: 'card-r' }));
    });
  }

  function clearOverrides() {
    Object.values(agents).forEach((o) => {
      o.ov = null; o.run = null; o.spot = null;
      o.el.classList.remove('is-dive-l', 'is-dive-r', 'is-down', 'is-throw');
    });
  }

  function meetingPoint(r, prof, side) {
    let T = flightTime(dist(ball.p, r.p), prof);
    let A = { x: r.p.x + r.v.x * T * 0.7, y: r.p.y + r.v.y * T * 0.7 };
    if (prof.lead) A.x += dirOf(side) * prof.lead;
    A = inPitch(A, 2);
    T = flightTime(dist(ball.p, A), prof);
    return { A, T };
  }

  // Taking possession never teleports the ball. A loose ball is run onto; if the player
  // cannot get there in time (or someone else has it) the ball is rolled to his feet.
  async function collect(k, maxSec = 2.5) {
    const o = agents[k];
    if (ball.mode === 'held' && ball.holder === k) return;
    if (skipping || o.off || ball.alpha === 0) {
      if (ball.alpha === 0) ball.p = footOf(k); // it was out of sight (out of play): put back at his feet
      holdBy(k);
      return;
    }
    const near = 1.3;
    if (ball.mode !== 'held') {
      const before = o.ov;
      for (let t = 0; t < maxSec && dist(o.p, ball.p) > near && !skipping; t += 0.1) {
        o.ov = { t: { x: ball.p.x, y: ball.p.y }, spd: 'sprint', acc: 16 };
        await simWait(0.1);
      }
      o.ov = before;
    }
    if (!skipping && dist(o.p, ball.p) > near + 0.6) {
      const before = o.ov;
      o.ov = { t: { x: o.p.x, y: o.p.y }, spd: 'sprint' }; // waits for it instead of drifting back into shape
      await kick(footOf(k), { air: false, arrive: 3, dec: 4, h1: 0, then: { mode: 'dead' }, silent: ball.mode !== 'held' });
      o.ov = before;
    }
    holdBy(k);
  }

  // Where `o` can really be when a ball takes T seconds to get to A: A itself if he makes it,
  // otherwise the point on his run that he reaches (agents need time to accelerate and to settle).
  function reachSpot(o, A, T) {
    const d = dist(o.p, A);
    const can = o.sprint * 0.7 * T + 0.8;
    return d <= can ? A : lerpP(o.p, A, can / d);
  }
  // The passer waits (a moment) for a team-mate's run before playing a ball into a fixed area.
  async function waitForRun(r, A, prof, maxSec = 2.4) {
    for (let w = 0; w < maxSec && !skipping; w += 0.15) {
      if (dist(r.p, A) <= r.sprint * 0.7 * flightTime(dist(ball.p, A), prof) + 1.5) return;
      await simWait(0.15);
    }
  }

  // Offside line for the side attacking: the second-last opponent, the ball or the halfway line,
  // whichever is furthest up the pitch (as a distance along the attacking direction).
  function offsideLine(S) {
    const dir = dirOf(S);
    let last = -Infinity; let second = -Infinity;
    activeAgents().forEach((o) => {
      if (o.side === S || o.off) return;
      const x = o.p.x * dir;
      if (x > last) { second = last; last = x; } else if (x > second) second = x;
    });
    return Math.max(second, ball.p.x * dir, (W / 2) * dir);
  }
  // Meters by which a player is beyond that line (> 0: in an offside position).
  const offMargin = (r, S) => r.p.x * dirOf(S) - offsideLine(S);

  // How close the nearest opponent stands to the path of a pass (its middle part), in meters.
  function laneGap(from, to, side) {
    const sx = to.x - from.x;
    const sy = to.y - from.y;
    const L2 = sx * sx + sy * sy || 1;
    let gap = Infinity;
    activeAgents().forEach((o) => {
      if (o.side === side || o.off) return;
      const u = clamp(((o.p.x - from.x) * sx + (o.p.y - from.y) * sy) / L2, 0.05, 0.9);
      gap = Math.min(gap, Math.hypot(from.x + sx * u - o.p.x, from.y + sy * u - o.p.y));
    });
    return gap;
  }
  // How the ball is actually struck depends on the real distance, not only on the engine's label:
  // too far to roll -> driven through the air, too close to loft -> along the ground,
  // an opponent standing in the way -> clipped over him.
  function strike(prof, from, to, side, fixed) {
    const len = dist(from, to);
    if (!prof.air && len > 30) return { air: true, peak: 0.06 };
    if (prof.air && !fixed && len < 14) return PASS.short;
    if (!prof.air && len > 8 && laneGap(from, to, side) < 0.9) return { air: true, peak: 0.06 };
    return prof;
  }
  // A pass is not played into a defender who is standing in the way. The receiver shows for the
  // ball to one side of him (out of his cover), and if the man is right in front of the passer,
  // the passer first takes a touch to the side to open the angle.
  // Room around a spot: distance to the nearest opponent (capped).
  function roomAt(P, S) {
    let m = 8;
    activeAgents().forEach((o) => { if (o.side !== S && !o.off) m = Math.min(m, dist(o.p, P)); });
    return m;
  }
  // The pass is played when there is a line to the receiver and he has a yard of space. Until then
  // the two of them work for it: the receiver moves off his marker into the clearest pocket
  // (sideways, or checking towards the ball), the passer steps out of the way of a man in front of him.
  // Not for ever — after a moment the ball goes anyway (and is clipped if someone is still in the way).
  async function openLane(c, r, A, S, prof) {
    // pitch control on the real positions (js/shape.js): would he still have it when it gets there?
    const defs = activeAgents().filter((o) => o.side !== S && !o.off).map((o) => ({ p: o.p, speed: o.sprint }));
    const safety = (P) => Shape.passSafety(ball.p, P, defs, false).safe;
    const ok = (P) => safety(P) >= 0.65 && laneGap(ball.p, P, S) >= 1.8;
    if (skipping || ok(A)) return A;
    const dir = dirOf(S);
    for (let t = 0; t < 1.5 && !skipping; t += 0.3) {
      const ux = A.x - ball.p.x;
      const uy = A.y - ball.p.y;
      const L = Math.hypot(ux, uy) || 1;
      const px = -uy / L;
      const py = ux / L;
      // a defender a few meters away, right on the line of the pass: the passer shifts the ball past him
      let blocker = null;
      activeAgents().forEach((o) => {
        if (o.side === S || o.off || dist(o.p, ball.p) > 4.5) return;
        const along = ((o.p.x - ball.p.x) * ux + (o.p.y - ball.p.y) * uy) / L;
        const across = (o.p.x - ball.p.x) * px + (o.p.y - ball.p.y) * py;
        if (along > 0 && Math.abs(across) < 1.6 && (!blocker || along < blocker.along)) blocker = { along, across };
      });
      if (blocker) {
        const sgn = blocker.across > 0 ? -1 : 1;
        c.ov = { t: inPitch({ x: c.p.x + px * sgn * 3, y: c.p.y + py * sgn * 3 }, 2), spd: c.jog * 1.2, acc: 14 };
      }
      // the receiver's options: either side of his marker, or a few steps towards the ball
      let best = r.p;
      let bestScore = -Infinity;
      [[0, 0], [-4, 0], [4, 0], [-7, 0], [7, 0], [0, -4], [-4, -3], [4, -3]].forEach(([k, back]) => {
        let B = { x: r.p.x + px * k + (ux / L) * back, y: r.p.y + py * k + (uy / L) * back };
        if ((B.x * dir) > offsideLine(S) - 1) B.x = (offsideLine(S) - 1) * dir; // never into an offside position
        B = inPitch(B, 2);
        const score = 4 * safety(B) + 0.5 * Math.min(laneGap(ball.p, B, S), 4) + 0.3 * Math.min(roomAt(B, S), 6) - 0.07 * dist(B, r.p);
        if (score > bestScore) { bestScore = score; best = B; }
      });
      r.ov = { t: best, spd: 'sprint' };
      await simWait(0.3);
      A = meetingPoint(r, prof, S).A;
      if (ok(A)) break;
    }
    c.ov = null;
    return A;
  }

  // Nobody throws a ball 40 m: the receiver comes towards the thrower first.
  async function comeShort(r, thrower, maxLen = 20, maxSec = 3) {
    for (let w = 0; w < maxSec && dist(r.p, thrower.p) > maxLen && !skipping; w += 0.15) {
      r.ov = { t: lerpP(thrower.p, r.p, (maxLen - 4) / dist(r.p, thrower.p)), spd: 'sprint' };
      await simWait(0.15);
    }
  }

  // Where the man on the ball takes it: forward if there is room, otherwise away from the
  // defenders around him — never straight into the man closing him down.
  function openGround(c, side, reach) {
    const dir = dirOf(side);
    const opp = activeAgents().filter((o) => o.side !== side && !o.off && dist(o.p, c.p) < 16);
    const len = rand(reach * 0.45, reach);
    let best = null;
    let bestScore = -Infinity;
    // straight on, diagonals, square either way, and a turn back out of trouble
    [[1, 0], [0.8, 0.6], [0.8, -0.6], [0.25, 1], [0.25, -1], [-0.5, 0.85], [-0.5, -0.85]].forEach(([fx, fy]) => {
      const t = inPitch({ x: c.p.x + dir * fx * len, y: c.p.y + fy * len }, 3);
      let room = 12;
      opp.forEach((o) => {
        // a defender anywhere along the way counts, not only at the end of the run
        room = Math.min(room, dist(o.p, t), dist(o.p, lerpP(c.p, t, 0.5)) + 1);
      });
      const score = room * 1.3 + (t.x - c.p.x) * dir * 0.55 + rand(0, 1.2);
      if (score > bestScore) { bestScore = score; best = t; }
    });
    return best;
  }

  async function carry(k, side, sec, reach = 6) {
    const c = agents[k];
    await collect(k);
    c.run = openGround(c, side, reach);
    await simWait(sec);
    c.run = null;
  }

  // Dead balls stay put: the taker must walk/run to the ball, however far away he was.
  // Waits (in sim time) until he is there; `minSec` keeps a short pause for set-up.
  async function arrive(o, spot, minSec, maxSec = 12, snap = true) {
    let t = 0;
    while (t < maxSec && (t < minSec || dist(o.p, spot) > 0.9)) {
      if (skipping) break;
      // boxed in by other players a step away from the spot: that is close enough
      if (t >= minSec && dist(o.p, spot) < 2.2 && Math.hypot(o.v.x, o.v.y) < 0.4) break;
      await simWait(0.2);
      t += 0.2;
    }
    if ((snap || skipping) && dist(o.p, spot) > 0.9) { o.p = { ...spot }; o.v = { x: 0, y: 0 }; } // skip mode / safety
  }
  // Short run-up, then the dead ball is struck from where it lies (never pulled to the feet).
  async function runUp(o, side) {
    const behind = { x: ball.p.x - dirOf(side) * 0.6, y: ball.p.y };
    o.ov = { t: behind, spd: 3 };
    await simWait(0.35);
  }

  // Put everyone in position for a dead ball. `crowd` sends players into the box.
  function setupSetPiece(sp) {
    live.setPiece = sp;
    const goalX = goalLineX(sp.side);
    const dir = dirOf(sp.side);
    const list = activeAgents().filter((o) => !o.off);
    list.forEach((o) => { o.spot = null; });
    if (sp.type === 'penalty') {
      list.forEach((o, n) => {
        if (o.role === 'GK') return;
        o.spot = { x: goalX - dir * (19 + (n % 3) * 2.5), y: 14 + ((n * 7) % 40) };
      });
      return;
    }
    if (sp.crowd) {
      const att = list.filter((o) => o.side === sp.side && o.role !== 'GK');
      const def = list.filter((o) => o.side !== sp.side && o.role !== 'GK');
      // two deepest attackers stay back
      const stay = att.slice().sort((a, b) => (a.p.x - b.p.x) * dir).slice(0, 2);
      att.forEach((o) => {
        if (stay.includes(o)) return;
        o.spot = { x: goalX - dir * rand(5, 14), y: 34 + rand(-11, 11) };
      });
      def.forEach((o, n) => {
        if (n === 0 && def.length > 6) return; // one stays up for the counter
        o.spot = { x: goalX - dir * rand(3, 12), y: 34 + rand(-10, 10) };
      });
    }
  }

  // The ball was not struck at goal: the wall breaks and everyone plays on.
  function releaseWall() {
    (live.wall || []).forEach((o) => { o.ov = null; });
    live.wall = null;
  }

  function buildWall(spot, side, n) {
    const goal = { x: goalLineX(side), y: 34 };
    const dx = goal.x - spot.x;
    const dy = goal.y - spot.y;
    const d = Math.hypot(dx, dy) || 1;
    const ux = dx / d;
    const uy = dy / d;
    const c = { x: spot.x + ux * 9.15, y: spot.y + uy * 9.15 };
    const def = activeAgents()
      .filter((o) => o.side !== side && o.role !== 'GK' && !o.off)
      .sort((a, b) => dist(a.p, c) - dist(b.p, c))
      .slice(0, n);
    def.forEach((o, i) => {
      const off = (i - (n - 1) / 2) * 0.9;
      o.ov = { t: { x: c.x - uy * off, y: c.y + ux * off }, spd: 'sprint' };
    });
    return def;
  }

  // ---------- event playback ----------
  async function doPass(ev) {
    const S = ev.side;
    const fromK = key(S, ev.from);
    const toK = key(S, ev.to);
    const r = agents[toK];
    const prof = PASS[ev.kind] || PASS.short;
    live.possession = S;
    const setPiece = ev.kind === 'corner' || ev.kind === 'fkcross';
    const isGK = agents[fromK].role === 'GK';
    if (ev.kind === 'throw') {
      await comeShort(r, agents[fromK]);
      ball.h = 2.1; agents[fromK].el.classList.remove('is-throw'); agents[fromK].ov = null;
    } else if (!setPiece && !ev.fk) await carry(fromK, S, isGK ? rand(0.7, 1.3) : rand(0.5, 1.3), isGK ? 2 : 6);
    else await runUp(agents[fromK], S);
    if (ev.fk) log(mm(ev), `${playerOf(S, ev.from).short}, 프리킥을 옆으로 살짝 내줌 → ${playerOf(S, ev.to).short}`, S);
    live.kickoff = false;
    // the pass stands, so the receiver cannot be offside when it is played: he holds his run
    // (no offside from a throw-in or a corner)
    if (ev.kind !== 'throw' && ev.kind !== 'corner') {
      for (let t = 0; t < 1.5 && offMargin(r, S) > 0 && !skipping; t += 0.15) {
        r.ov = { t: inPitch({ x: (offsideLine(S) - 1.5) * dirOf(S), y: r.p.y }), spd: 'sprint' };
        await simWait(0.15);
      }
    }
    const header = (ev.kind === 'cross' || setPiece) && ev.nextHeader;
    const flank = ev.kind === 'cross' || ev.kind === 'cutback';
    // a cross comes from the final third: a wide player who is still deep takes it down the line first
    if (flank && !skipping) {
      const c = agents[fromK];
      const spot = inPitch({ x: goalLineX(S) - dirOf(S) * (ev.kind === 'cutback' ? 9 : 20), y: c.p.y }, 2);
      if ((spot.x - c.p.x) * dirOf(S) > 4) {
        c.ov = { t: spot, spd: 'sprint' };
        for (let t = 0; t < 3.5 && (spot.x - c.p.x) * dirOf(S) > 3 && !skipping; t += 0.15) await simWait(0.15);
        c.ov = null;
      }
    }

    // crosses are swung into the six-yard / penalty-spot area, cut-backs pulled back to the spot
    let A = setPiece ? inPitch({ x: goalLineX(S) - dirOf(S) * rand(6, 11), y: 34 + rand(-7, 7) })
      : ev.kind === 'cross' ? inPitch({ x: goalLineX(S) - dirOf(S) * rand(5, 12), y: 34 + rand(-8, 8) })
        : ev.kind === 'cutback' ? inPitch({ x: goalLineX(S) - dirOf(S) * rand(10, 15), y: 34 + rand(-6, 6) })
          : meetingPoint(r, prof, S).A;
    r.ov = { t: A, spd: 'sprint' };
    // a ball into the box is only delivered once the runner can get on the end of it
    // (a little longer if it is to be headed: nobody heads a cross from 30 m out)
    if (setPiece || flank) await waitForRun(r, A, prof, header ? 3.4 : 2.4);
    // a pass into a shooting chance: the receiver runs into the area he will shoot from (staying
    // onside until the ball is played) and the ball is played into his path, so he does not have to carry it there
    const intoRun = ev.nextShot && !setPiece && !flank && ev.kind !== 'throw' && !ev.fk && !skipping;
    if (intoRun) {
      const dir = dirOf(S);
      let spot = shotSpot(r, S, ev.nextShot);
      if (ev.shotBack) {
        const own = (spot.x - goalLineX(other(S))) * dir; // never behind where he already is
        const back = Math.min(ev.shotBack, Math.max(0, own - (r.p.x - goalLineX(other(S))) * dir));
        spot = inPitch({ x: spot.x - dir * back, y: spot.y }, 3);
      }
      if (dist(r.p, spot) > 4) {
        const onside = () => (spot.x * dir > offsideLine(S) - 1 ? { x: (offsideLine(S) - 1) * dir, y: spot.y } : spot);
        for (let t = 0; t < 2 && !skipping; t += 0.15) {
          r.ov = { t: onside(), spd: 'sprint' };
          if (dist(r.p, spot) <= r.sprint * 0.7 * flightTime(dist(ball.p, spot), prof) + 1 || dist(r.p, onside()) < 1.5) break;
          await simWait(0.15);
        }
        A = spot;
        r.ov = { t: A, spd: 'sprint' };
      }
    }
    // a pass along the ground looks for a clear line first
    if (!intoRun && !setPiece && !flank && !prof.air && ev.kind !== 'throw' && !ev.fk) {
      A = await openLane(agents[fromK], r, A, S, prof);
      r.ov = { t: A, spd: 'sprint' };
    }
    // nobody hits a 70 m cross: from very deep it is a long ball towards the box instead
    const far = dist(ball.p, A);
    if ((setPiece || flank) && far > 46) A = lerpP(ball.p, A, 46 / far);
    A = reachSpot(r, A, flightTime(dist(ball.p, A), prof));
    r.ov = { t: A, spd: 'sprint' };
    const fly = strike(prof, ball.p, A, S, setPiece || flank || ev.kind === 'throw');
    if (ev.switchPlay && Math.random() < 0.7) {
      log(mm(ev), `${playerOf(S, ev.from).short}, 수비가 몰린 반대편으로 ${ev.kind === 'switch' ? '롱패스 전환' : '방향 전환'} → ${playerOf(S, ev.to).short}`, S);
    }
    if (flank && Math.random() < 0.6) log(mm(ev), `${playerOf(S, ev.from).short} ${ev.kind === 'cross' ? '크로스' : '컷백'} → ${playerOf(S, ev.to).short}`, S);
    await kick(A, { ...fly, h1: header ? 1.9 : 0, then: header ? { mode: 'hover', holder: toK } : { mode: 'dead' } });
    if (setPiece || ev.fk) { live.setPiece = null; agents[fromK].ov = null; Object.values(agents).forEach((o) => { o.spot = null; }); releaseWall(); }
    if (fly.air && !header) {
      const d = dist(ball.p, agents[fromK].p) || 1;
      const dir = { x: (A.x - agents[fromK].p.x) / d, y: (A.y - agents[fromK].p.y) / d };
      await bounceAndRoll(A, dir, toK);
    } else if (!header) await collect(toK, 2);
    r.ov = null;
  }

  async function doIntercept(ev, next) {
    const S = ev.side;
    const D = other(S);
    const fromK = key(S, ev.from);
    const toK = key(S, ev.to);
    const byK = key(D, ev.by);
    const prof = PASS[ev.kind] || PASS.short;
    const setPiece = ev.kind === 'corner' || ev.kind === 'fkcross';
    live.possession = S;
    const r = agents[toK];
    const d = agents[byK];
    if (ev.kind === 'throw') {
      await comeShort(r, agents[fromK]);
      ball.h = 2.1; agents[fromK].el.classList.remove('is-throw'); agents[fromK].ov = null;
    } else if (!setPiece) {
      d.ov = { t: lerpP(agents[fromK].p, r.p, 0.6), spd: 'sprint' }; // he reads the pass and steps into the lane
      await carry(fromK, S, rand(0.3, 0.9));
    } else await runUp(agents[fromK], S);
    live.kickoff = false;

    const struck = { ...prof, arrive: 8 };
    let A; let P0; let seg; let u; let C;
    // where on the passing lane the defender cuts the ball out
    const lane = () => {
      A = setPiece ? A || inPitch({ x: goalLineX(S) - dirOf(S) * rand(5, 10), y: 34 + rand(-6, 6) }) : meetingPoint(r, prof, S).A;
      P0 = { ...ball.p };
      seg = { x: A.x - P0.x, y: A.y - P0.y };
      const L2 = seg.x * seg.x + seg.y * seg.y || 1;
      u = clamp(((d.p.x - P0.x) * seg.x + (d.p.y - P0.y) * seg.y) / L2, 0.35, 0.92);
      C = setPiece ? A : { x: P0.x + seg.x * u, y: P0.y + seg.y * u };
    };
    lane();
    // the pass is only played once he is close enough to the lane to get there...
    for (let w = 0; w < 1.3 && !setPiece && !skipping; w += 0.15) {
      if (dist(d.p, C) <= d.sprint * 0.7 * flightTime(dist(P0, C), struck) + 0.8) break;
      d.ov = { t: C, spd: 'sprint', acc: 16 };
      await simWait(0.15);
      lane();
    }
    // ...and if he still is not, it is simply misplaced towards him: he has to be where the ball is when he wins it
    C = reachSpot(d, C, flightTime(dist(P0, C), struck));
    r.ov = { t: A, spd: 'sprint' };
    d.ov = { t: C, spd: 'sprint', acc: 16 };
    const aerial = prof.air;
    const keeper = d.role === 'GK';
    await kick(C, { ...prof, arrive: 8, h1: aerial ? (keeper ? 2.2 : 1.8) : 0, then: { mode: 'dead' } });
    if (setPiece) { live.setPiece = null; agents[fromK].ov = null; Object.values(agents).forEach((o) => { o.spot = null; }); releaseWall(); }
    live.possession = D;
    if (ev.out) {
      // touched out over the sideline
      const out = { x: clamp(C.x + rand(-5, 5), 2, W - 2), y: C.y < H / 2 ? -1.2 : H + 1.2 };
      d.ov = null;
      await kick(out, aerial ? { air: true, T: Math.max(0.6, dist(ball.p, out) / 20), peakAbs: 1.5, h0: ball.h, h1: 0 } : { air: false, arrive: 4, dec: 4 });
      live.lastOut = { ...out };
      ball.alpha = 0;
      r.ov = null;
      return;
    }
    if (!keeper && next && next.type === 'corner' && next.side === S) {
      // cleared behind the byline: the engine gives a corner, so the ball really goes out
      const out = { x: goalLineX(S) + dirOf(S) * 1.5, y: next.top ? rand(6, 22) : H - rand(6, 22) };
      d.ov = null;
      await kick(out, aerial ? { air: true, T: Math.max(0.55, dist(ball.p, out) / 20), peakAbs: 2.4, h0: ball.h, h1: 0.4 } : { air: false, arrive: 6, dec: 3 });
      live.byline = out.y;
      ball.alpha = 0;
      if (Math.random() < 0.5) log(mm(ev), `${playerOf(D, ev.by).short} ${aerial ? '헤딩' : '태클'}으로 걷어냄 — 코너킥`, D);
      r.ov = null;
      return;
    }
    if (aerial && !keeper && !skipping) {
      // headed clear, bounces, then controlled
      const away = inPitch({ x: C.x - dirOf(S) * rand(8, 16), y: C.y + rand(-6, 6) });
      d.ov = { t: away, spd: 'sprint' };
      await kick(away, { air: true, T: 0.7, peakAbs: 2.2, h0: 1.8, h1: 0, then: { mode: 'dead' } });
      const dd = dist(away, C) || 1;
      await bounceAndRoll(away, { x: (away.x - C.x) / dd, y: (away.y - C.y) / dd }, byK);
    } else {
      d.ov = null;
      await collect(byK, 2);
    }
    r.ov = null;
    d.ov = null;
    if (Math.random() < 0.25 || setPiece) {
      const what = keeper ? '공중볼 캐치' : aerial ? '헤딩 클리어' : '가로채기';
      log(mm(ev), `${playerOf(D, ev.by).short} ${what}`, D);
    }
  }

  // Engine depth (0..100, x >= 70 = in the box) -> distance up the pitch, as a fraction of W.
  // Outside the box: x 54..58 are long-range efforts (~27-30 m out), 58..70 the edge of the box (27 -> 18 m).
  const shotDepth = (x) => (x >= 70 ? Math.min(0.95, 0.83 + (x - 70) * 0.006) : 0.68 + (x - 50) * 0.0075);
  // Where the shot is taken from: the engine's depth, never further from goal than he already is,
  // and inside from a hopeless angle near the byline or out wide.
  function shotSpot(c, S, ev) {
    const own = S === 'home' ? c.p.x : W - c.p.x;
    const fx = Math.min(Math.max(shotDepth(ev.x) * W, own), 0.93 * W);
    const wide = ev.x >= 70 ? 13 : ev.kind === 'long' ? 11 : 18;
    return inPitch({ x: S === 'home' ? fx : W - fx, y: clamp(c.p.y, H / 2 - wide, H / 2 + wide) }, 3);
  }
  // Carries the ball up to where the engine took the shot from, if the shooter is short of it
  // (usually he is not: he made his run into that area before the pass, see doPass).
  async function toShotSpot(k, S, ev) {
    if (ev.x == null || skipping) return;
    const c = agents[k];
    await collect(k);
    const want = shotSpot(c, S, ev);
    if (dist(c.p, want) < 2) return;
    c.ov = { t: want, spd: 'sprint' };
    // a second ball is hit at once; otherwise a few touches into range. Only from out of range
    // (after a take-on or a break, where nobody passed him into the area) is it a longer run with the ball.
    const goal = { x: goalLineX(S), y: H / 2 };
    // having just beaten his man (take-on, one-two) he can drive at goal for longer: the rare solo run
    const afterTakeOn = live.prevType === 'dribble' || live.prevType === 'onetwo';
    const maxSec = ev.rebound ? 1.5 : afterTakeOn ? 7.5 : 4.5;
    for (let t = 0; t < maxSec && dist(c.p, want) > 2 && !skipping; t += 0.15) {
      if (t >= 2.2 && dist(c.p, goal) <= 28) break;
      await simWait(0.15);
    }
    c.ov = null;
  }

  async function doShot(ev, next) {
    const S = ev.side;
    const shK = key(S, ev.from);
    const gkK = ev.keeper !== undefined ? key(other(S), ev.keeper) : gkKey(other(S));
    const gk = agents[gkK];
    live.possession = S;
    // a ball that dropped to him far from goal is not headed at goal from there:
    // he brings it down, drives into range and shoots
    let kind = ev.kind;
    if (kind === 'header' && !skipping && dist(agents[shK].p, { x: goalLineX(S), y: H / 2 }) > 20) kind = 'shot';

    if (kind === 'header') {
      ball.mode = 'hover'; ball.holder = shK; ball.h = 1.9;
      await simWait(0.15);
    } else if (kind === 'penalty' || kind === 'freekick') {
      // struck from the spot after a run-up; the wall jumps as the ball goes
      await runUp(agents[shK], S);
      agents[shK].ov = null;
      const wall = live.wall || [];
      live.wall = null;
      const endJump = () => wall.forEach((o) => { o.el.classList.remove('is-jump'); o.ov = null; });
      if (skipping) endJump();
      else {
        wall.forEach((o) => o.el.classList.add('is-jump'));
        setTimeout(endJump, 700 / speed);
      }
    } else {
      await toShotSpot(shK, S, ev);
      await carry(shK, S, kind === 'long' ? rand(0.4, 0.8) : rand(0.2, 0.5), 3);
    }

    const lineX = goalLineX(S);
    const gy = goalY(S, ev.aimY);
    const target = { x: lineX, y: gy };
    const D = dist(ball.p, target);
    let opts;
    if (kind === 'header') opts = { air: true, T: D / 14, h0: 1.9, h1: rand(0.2, 1.2), peakAbs: 0.2 };
    else if (kind === 'long') opts = { air: true, T: D / 27, h0: 0, h1: rand(0.5, 2.2), peakAbs: rand(1.2, 3) };
    else if (kind === 'freekick') opts = { air: true, T: D / 22, h0: 0, h1: rand(0.6, 2.1), peakAbs: rand(2.6, 3.4) }; // up and over the wall
    else if (kind === 'penalty') opts = { air: true, T: D / 25, h0: 0, h1: rand(0, 1.8), peakAbs: rand(0, 0.4) };
    else opts = { air: true, T: D / 24, h0: 0, h1: rand(0, 1.6), peakAbs: rand(0, 0.8) };
    if (ev.type === 'miss' && ev.over) opts.h1 = rand(2.7, 4.2);
    if (ball.holder) ball.holder = null;

    const reach = ev.type === 'save' ? 1 : ev.type === 'goal' || ev.type === 'nogoal' ? rand(0.4, 0.75) : 0.3;
    const diveY = gk.p.y + (gy - gk.p.y) * reach;
    const run = runId;
    if (!skipping) {
      setTimeout(() => {
        if (run !== runId || skipping) return;
        gk.ov = { t: { x: lineX - dirOf(S) * 1.2, y: diveY }, spd: 10, acc: 40 };
        if (Math.abs(gy - gk.p.y) > 1.2 && ev.type !== 'miss') gk.el.classList.add(gy > gk.p.y ? 'is-dive-r' : 'is-dive-l');
      }, 120 / speed);
    }

    if (ev.type === 'save') {
      const hands = { x: lineX - dirOf(S) * 1.2, y: diveY };
      await kick(hands, { ...opts, h1: rand(0.3, 1.6), then: { mode: 'dead' } });
      if (!ev.caught && !skipping) {
        // parried: either out for a corner, or loose and gathered
        const toCorner = !!(next && next.type === 'corner');
        const loose = toCorner
          ? { x: lineX + dirOf(S) * 2, y: hands.y < H / 2 ? rand(18, 26) : rand(42, 50) }
          : inPitch({ x: lineX - dirOf(S) * rand(4, 8), y: hands.y + (Math.random() < 0.5 ? -1 : 1) * rand(4, 9) }, 2);
        await kick(loose, { air: true, T: 0.5, peakAbs: 1.2, h1: 0, then: { mode: 'dead' } });
        gk.el.classList.remove('is-dive-l', 'is-dive-r');
        if (!toCorner) {
          // loose ball: the keeper scrambles, but whoever the engine says gets there first, does
          const taker = nextTaker(next) || gkK;
          if (taker !== gkK) gk.ov = { t: loose, spd: 'sprint' };
          await collect(taker, 3);
          gk.ov = null;
        } else { live.byline = loose.y; ball.alpha = 0; }
      } else await collect(gkK, 0.6);
    } else if (ev.woodwork) {
      // off the frame and back into the box, to whoever wins the second ball
      const post = ev.woodwork === 'post'
        ? { x: lineX, y: H / 2 + (gy < H / 2 ? -3.66 : 3.66) }
        : { x: lineX, y: clamp(gy, H / 2 - 3.2, H / 2 + 3.2) };
      await kick(post, { ...opts, h1: ev.woodwork === 'bar' ? 2.44 : rand(0.3, 1.8), then: { mode: 'dead' } });
      Sound.post();
      const back = inPitch({ x: lineX - dirOf(S) * rand(6, 13), y: H / 2 + rand(-9, 9) });
      await kick(back, { air: true, T: 0.6, h0: ball.h, h1: 0, peakAbs: ev.woodwork === 'bar' ? 2.5 : 0.8, then: { mode: 'dead' }, silent: true });
      const taker = nextTaker(next);
      const tk = taker && agents[taker];
      if (tk) await collect(taker, 3);
    } else if (ev.type === 'goal' || ev.type === 'nogoal') {
      await kick(target, { ...opts, then: { mode: 'dead' } });
      const net = { x: lineX + dirOf(S) * 1.5, y: gy + rand(-0.6, 0.6) };
      await kick(net, { air: true, T: 0.16, h0: ball.h, h1: Math.max(0.2, ball.h * 0.5), peakAbs: 0, then: { mode: 'dead' }, silent: true });
    } else {
      // wide, over, or deflected behind
      const out = ev.deflected
        ? { x: lineX + dirOf(S) * 2, y: gy < 34 ? rand(12, 24) : rand(44, 56) }
        : { x: lineX + dirOf(S) * 3, y: gy };
      await kick(out, { ...opts, T: opts.T * 1.15, then: { mode: 'dead' } });
      if (ev.deflected) live.byline = out.y; // (wide or over is a goal kick)
      ball.alpha = 0;
    }
    gk.ov = null;
    gk.el.classList.remove('is-dive-l', 'is-dive-r');
    live.setPiece = null;
    Object.values(agents).forEach((o) => { o.spot = null; });
  }

  // Where the foul happens on the pitch. It has to agree with what the engine awards next:
  // a penalty must be inside the box, a direct free kick in shooting range, an ordinary
  // free kick outside the box. The free kick / penalty is then taken from this exact spot.
  function foulSpot(attSide, p, next) {
    const goalX = goalLineX(attSide);
    const dir = dirOf(attSide);
    const dx = Math.abs(goalX - p.x);
    const inBox = dx < 16.5 && Math.abs(p.y - 34) < 20;
    if (next && next.type === 'penalty') return { x: goalX - dir * clamp(dx, 5, 15), y: clamp(p.y, 17, 51) };
    if (next && next.type === 'freekick' && (next.direct || next.range)) return { x: goalX - dir * clamp(dx, 18, 30), y: clamp(p.y, 21, 47) };
    if (inBox) return { x: goalX - dir * 17.5, y: p.y };
    return inPitch(p, 2);
  }

  async function doFoul(ev, next) {
    const foulK = key(ev.side, ev.by);
    const vicK = key(ev.victimSide, ev.on);
    const f = agents[foulK];
    const v = agents[vicK];
    const A = ev.victimSide;
    const dirA = dirOf(A);
    if (!skipping) {
      // The foul happens on the move: the victim keeps running with the ball (towards the place
      // the decision needs, e.g. into the box for a penalty) while the fouler comes across and
      // catches him. Nobody stands still waiting to be fouled.
      await collect(vicK);
      const need = foulSpot(A, v.p, next);
      const must = dist(v.p, need) > 2.5; // the decision needs him somewhere else first
      const runTo = must ? need : foulSpot(A, inPitch({ x: v.p.x + dirA * 7, y: v.p.y }, 3), next);
      v.ov = { t: runTo, spd: must ? 'sprint' : v.jog * 1.15 };
      for (let t = 0; t < 3.6 && !skipping; t += 0.1) {
        const there = !must || dist(v.p, need) < 2.5;
        if (there && dist(f.p, v.p) < 1.7) break;
        if (there && t > 2.2) break;
        // he goes for where the runner will be, not where he was
        f.ov = { t: { x: v.p.x + v.v.x * 0.25, y: v.p.y + v.v.y * 0.25 }, spd: 'sprint', acc: 12 };
        await simWait(0.1);
      }
    }
    // the free kick is taken from where he actually went down
    const spot = skipping ? foulSpot(A, v.p, next) : foulSpot(A, { x: v.p.x, y: v.p.y }, next);
    live.foulSpot = spot;
    if (skipping) v.p = { ...spot };
    v.el.classList.add('is-down');
    v.ov = { t: { ...v.p }, spd: 0.5 };
    f.ov = { t: { x: f.p.x - dirOf(ev.victimSide) * 1, y: f.p.y }, spd: 2 };
    ball.mode = 'dead';
    ball.holder = null;
    banner('FOUL');
    Sound.whistle('short');
    const sp = playerOf(ev.side, ev.by).short;
    if (ev.card) {
      // referee runs in, stops beside the player, card goes up
      ref.ov = inPitch({ x: f.p.x - dirOf(ev.side) * 2.2, y: f.p.y + (f.p.y < H / 2 ? 2.2 : -2.2) }, 1);
      await simWait(1.4);
      const red = ev.card === 'red' || ev.card === 'second-yellow';
      const c = live.cards[ev.side];
      if (ev.card !== 'red') {
        c.yellow++;
        setScore();
        await showCard('yellow', foulK);
      }
      if (red) {
        c.red++;
        setScore();
        await showCard('red', foulK);
      }
      ref.ov = null;
      const label = ev.card === 'yellow' ? '🟨 경고' : ev.card === 'second-yellow' ? '🟨🟥 경고 누적 퇴장' : '🟥 퇴장';
      log(mm(ev), `${sp} ${label} (반칙 — ${playerOf(ev.victimSide, ev.on).short})`, ev.side, red);
      if (red) {
        f.off = true;
        f.ov = null;
        f.el.classList.add('is-off-pitch');
      }
    } else if (Math.random() < 0.35) {
      log(mm(ev), `${sp} 반칙`, ev.side);
    }
    await simWait(0.9);
    v.el.classList.remove('is-down');
    v.ov = null;
    if (!f.off) f.ov = null;
  }

  async function doFreekick(ev, next) {
    const k = key(ev.side, ev.holder);
    // taken where the foul was (doFoul), not from the engine's rough zone
    const spot = live.foulSpot ? { ...live.foulSpot } : simToPitch(ev.side, ev.x, ev.y);
    live.foulSpot = null;
    Object.assign(ball, { p: { ...spot }, h: 0, mode: 'dead', holder: null, alpha: 1, dest: null });
    const t = agents[k];
    t.ov = { t: { x: spot.x - dirOf(ev.side) * 1.2, y: spot.y }, spd: 'sprint' };
    setupSetPiece({ type: 'freekick', side: ev.side, crowd: ev.direct || ev.x >= 55 });
    let wall = [];
    if (ev.direct || ev.range) wall = buildWall(spot, ev.side, ev.direct ? 4 : 3);
    // a worked free kick: the team-mate who will strike it stands a few meters to the side of the ball
    const mate = ev.routine && next && next.type === 'pass' && next.fk ? agents[key(ev.side, next.to)] : null;
    if (mate) {
      const sgn = spot.y < H / 2 ? 1 : -1; // towards the middle of the pitch
      mate.spot = inPitch({ x: spot.x - dirOf(ev.side) * 1.5, y: spot.y + sgn * 5 }, 2);
    }
    const gk = agents[gkKey(other(ev.side))];
    gk.ov = { t: { x: goalLineX(ev.side) - dirOf(ev.side) * 1.2, y: 34 + (spot.y < 34 ? 1.5 : -1.5) }, spd: 4 };
    const dangerous = ev.direct || ev.x >= 55;
    if (dangerous) log(mm(ev), `${teams[ev.side].name} ${ev.direct ? '직접 프리킥' : ev.routine ? '프리킥 (약속된 플레이)' : '프리킥'} — ${playerOf(ev.side, ev.holder).short}`, ev.side);
    await arrive(t, t.ov.t, dangerous ? 2.2 : 0.8);
    if (mate) await arrive(mate, mate.spot, 0, 6, false);
    gk.ov = null;
    if (!ev.direct && ev.x < 55) {
      // taken short: play on from the taker's feet
      t.ov = null;
      await collect(k);
      live.setPiece = null;
      Object.values(agents).forEach((o) => { o.spot = null; });
    }
    live.wall = wall; // jumps when the shot is struck (doShot)
  }

  async function doPenalty(ev) {
    const k = key(ev.side, ev.holder);
    const spot = { x: goalLineX(ev.side) - dirOf(ev.side) * 11, y: 34 };
    live.foulSpot = null;
    Object.assign(ball, { p: { ...spot }, h: 0, mode: 'dead', holder: null, alpha: 1, dest: null });
    setupSetPiece({ type: 'penalty', side: ev.side });
    const t = agents[k];
    t.ov = { t: { x: spot.x - dirOf(ev.side) * 2.5, y: 34.5 }, spd: 'sprint' };
    const gk = agents[gkKey(other(ev.side))];
    gk.ov = { t: { x: goalLineX(ev.side) - dirOf(ev.side) * 0.6, y: 34 }, spd: 4 };
    banner('PENALTY!', ev.side);
    Sound.whistle('short');
    log(mm(ev), `페널티킥 선언 — 키커 ${playerOf(ev.side, ev.holder).short}`, ev.side, true);
    await arrive(t, t.ov.t, 2.6);
    gk.ov = null;
    // taker stays behind the ball; doShot does the run-up
    live.setPiece = null;
    Object.values(agents).forEach((o) => { o.spot = null; });
  }

  async function doCorner(ev) {
    const k = key(ev.side, ev.holder);
    const lineX = goalLineX(ev.side);
    // taken from the side the ball went out on (the engine's coin toss only when nobody saw it go out)
    const top = live.byline != null ? live.byline < H / 2 : ev.top;
    live.byline = null;
    const spot = { x: lineX - dirOf(ev.side) * 0.5, y: top ? 0.6 : H - 0.6 };
    Object.assign(ball, { p: { ...spot }, h: 0, mode: 'dead', holder: null, alpha: 1, dest: null });
    setupSetPiece({ type: 'corner', side: ev.side, crowd: true });
    const t = agents[k];
    t.ov = { t: { x: spot.x - dirOf(ev.side) * 0.8, y: spot.y + (top ? 0.8 : -0.8) }, spd: 'sprint' };
    const gk = agents[gkKey(other(ev.side))];
    gk.ov = { t: { x: lineX - dirOf(ev.side) * 1.5, y: 34 + (top ? -1.5 : 1.5) }, spd: 4 };
    log(mm(ev), `${teams[ev.side].name} 코너킥 — ${playerOf(ev.side, ev.holder).short}`, ev.side);
    await arrive(t, t.ov.t, 2.4);
    gk.ov = null;
    // the taker keeps his override: he stays at the flag until the ball is delivered
  }

  // Ball went out over the touchline: the taker fetches it and holds it overhead.
  async function doThrowin(ev) {
    const k = key(ev.side, ev.holder);
    const t = agents[k];
    const top = live.lastOut ? live.lastOut.y < H / 2 : (ev.side === 'home' ? ev.y < 50 : ev.y >= 50);
    const x = live.lastOut ? clamp(live.lastOut.x, 3, W - 3) : simToPitch(ev.side, ev.x, 50).x;
    const spot = { x, y: top ? 0.2 : H - 0.2 };
    live.lastOut = null;
    live.possession = ev.side;
    // the ball waits on the touchline (in sight) while the taker comes over to pick it up
    Object.assign(ball, { p: { ...spot }, h: 0, mode: 'dead', holder: null, alpha: 1, dest: null });
    t.ov = { t: { x, y: top ? 0.6 : H - 0.6 }, spd: 'sprint' };
    if (Math.random() < 0.4) log(mm(ev), `${teams[ev.side].name} 스로인 — ${playerOf(ev.side, ev.holder).short}`, ev.side);
    await arrive(t, t.ov.t, 1.2);
    ball.alpha = 1;
    ball.mode = 'hover';
    ball.holder = k;
    ball.h = 2.1;
    t.el.classList.add('is-throw');
    await simWait(0.7);
    // stays on the line until the throw is taken (doPass / doIntercept release him)
  }

  // Dribble: the carrier runs at a defender with the ball. Won: a sidestep past him
  // (the defender is left on the floor). Lost: the defender pokes it away.
  async function doDribble(ev) {
    const S = ev.side;
    const D = other(S);
    const ck = key(S, ev.from);
    const dk = key(D, ev.by);
    const c = agents[ck];
    const d = agents[dk];
    live.possession = S;
    live.kickoff = false;
    await collect(ck);
    const dir = dirOf(S);
    // a take-on needs someone to take on: the carrier brings the ball forward while the defender closes him down
    c.ov = { t: inPitch({ x: c.p.x + dir * 8, y: c.p.y }, 3), spd: c.jog };
    for (let t = 0; t < 2.6 && dist(c.p, d.p) > 5 && !skipping; t += 0.15) {
      d.ov = { t: inPitch({ x: c.p.x + dir * 2.5, y: c.p.y }, 1), spd: 'sprint', acc: 11 };
      await simWait(0.15);
    }
    const engaged = dist(c.p, d.p) <= 7; // otherwise he simply runs into the space
    const meet = inPitch({ x: c.p.x + dir * 5, y: c.p.y + rand(-1, 1) }, 3);
    // (with the ball he runs at his dribbling pace: see plan())
    c.ov = { t: meet, spd: c.jog * 1.15, acc: 7 };
    d.ov = { t: lerpP(d.p, meet, 0.85), spd: 'sprint', acc: 11 };
    await simWait(0.65);
    if (ev.ok && ev.wing) {
      // knocks it past the full-back and races down the touchline
      // down his own flank (from the formation), wherever play has dragged him
      const top = (S === 'home' ? c.slot.y : 100 - c.slot.y) < 50;
      const line = top ? rand(3, 6) : H - rand(3, 6);
      const past = inPitch({ x: c.p.x + dir * rand(13, 19), y: line }, 2);
      c.ov = { t: past, spd: 'sprint', acc: 9 };
      d.ov = { t: lerpP(d.p, past, 0.5), spd: 'sprint', acc: 9 };
      if (Math.random() < 0.6) log(mm(ev), `${playerOf(S, ev.from).short} 측면 돌파 — ${playerOf(D, ev.by).short} 따돌림`, S);
      await simWait(1.3);
      d.ov = null;
      c.ov = null;
    } else if (ev.ok) {
      const swerve = (c.p.y < H / 2 ? 1 : -1) * rand(2.5, 4.5);
      const past = inPitch({ x: c.p.x + dir * rand(7, 11), y: c.p.y + swerve }, 3);
      c.ov = { t: past, spd: 'sprint', acc: 9 };
      // only a defender who was actually beaten is left on the floor
      if (engaged) {
        d.ov = { t: { x: d.p.x, y: d.p.y - swerve * 0.3 }, spd: 2 };
        d.el.classList.add('is-down');
      } else d.ov = { t: past, spd: 'sprint', acc: 9 };
      if (Math.random() < 0.45 || playerOf(S, ev.from).dri >= 88) log(mm(ev), `${playerOf(S, ev.from).short} 드리블 돌파 — ${playerOf(D, ev.by).short} 제침`, S);
      await simWait(1.0);
      d.el.classList.remove('is-down');
      d.ov = null;
      c.ov = null;
    } else {
      // the tackler has to reach the carrier before he can take the ball off him
      for (let t = 0; t < 1.8 && (t < 0.25 || dist(d.p, c.p) > 1.7) && !skipping; t += 0.1) {
        d.ov = { t: { ...c.p }, spd: 'sprint', acc: 12 };
        await simWait(0.1);
      }
      c.ov = null;
      d.ov = null;
      await collect(dk, 1);
      live.possession = D;
      if (Math.random() < 0.4) log(mm(ev), `${playerOf(D, ev.by).short} 태클로 공 탈취`, D);
      await simWait(0.3);
    }
  }

  // One-two (give-and-go): the carrier draws the defender, lays the ball off to a team-mate who has
  // come alongside, sprints past his man on the other side and gets it straight back in his stride.
  // Lost: the defender reads the return pass and steps in front of it.
  async function doOneTwo(ev) {
    const S = ev.side;
    const D = other(S);
    const aK = key(S, ev.from);
    const dK = key(D, ev.by);
    const a = agents[aK];
    const b = agents[key(S, ev.via)];
    const d = agents[dK];
    const dir = dirOf(S);
    live.possession = S;
    live.kickoff = false;
    await collect(aK);
    // set-up: the defender closes the carrier down, the wall player shows for the ball on the other side of him
    const away = d.p.y >= a.p.y ? -1 : 1;
    const wallSpot = () => inPitch({ x: a.p.x + dir * 6, y: a.p.y + away * 8 }, 2);
    a.ov = { t: inPitch({ x: a.p.x + dir * 7, y: a.p.y }, 3), spd: a.jog };
    for (let t = 0; t < 2.6 && !skipping; t += 0.15) {
      if (dist(a.p, d.p) < 6 && dist(b.p, wallSpot()) < 3.5) break;
      d.ov = { t: inPitch({ x: a.p.x + dir * 2.5, y: a.p.y }, 1), spd: 'sprint', acc: 11 };
      b.ov = { t: wallSpot(), spd: 'sprint' };
      await simWait(0.15);
    }
    // the give: into the wall player's feet, and he is off past the defender
    b.ov = { t: { x: b.p.x, y: b.p.y }, spd: 2 };
    const run = inPitch({ x: a.p.x + dir * 14, y: a.p.y - away * 2.5 }, 3);
    await kick(footOf(key(S, ev.via)), { air: false, arrive: 7, then: { mode: 'dead' } });
    a.ov = { t: run, spd: 'sprint', acc: 10 };
    d.ov = { t: lerpP(d.p, b.p, 0.35), spd: d.jog }; // he is drawn towards the ball
    await simWait(0.25);
    if (ev.ok) {
      // the return: first time, into the space behind the defender
      const lead = inPitch({ x: a.p.x + a.v.x * 0.6 + dir * 5, y: a.p.y + a.v.y * 0.6 }, 2);
      const to = reachSpot(a, lead, flightTime(dist(ball.p, lead), PASS.through));
      a.ov = { t: to, spd: 'sprint', acc: 10 };
      await kick(to, { ...strike(PASS.through, ball.p, to, S, false), then: { mode: 'dead' } });
      await collect(aK, 2);
      if (Math.random() < 0.6) log(mm(ev), `${playerOf(S, ev.from).short} ↔ ${playerOf(S, ev.via).short} 원투 패스로 ${playerOf(D, ev.by).short} 돌파`, S);
    } else {
      // read: he steps into the return pass
      const lead = inPitch({ x: a.p.x + dir * 5, y: a.p.y }, 2);
      const mid = lerpP(ball.p, lead, 0.55);
      const cut = reachSpot(d, mid, flightTime(dist(ball.p, mid), { arrive: 8 }));
      d.ov = { t: cut, spd: 'sprint', acc: 12 };
      await kick(cut, { air: false, arrive: 8, then: { mode: 'dead' } });
      live.possession = D;
      d.ov = null;
      await collect(dK, 2);
      if (Math.random() < 0.5) log(mm(ev), `${playerOf(D, ev.by).short}, ${playerOf(S, ev.from).short}의 원투 패스 차단`, D);
    }
    a.ov = null;
    b.ov = null;
    d.ov = null;
  }

  // Substitution: the tired player jogs off, the token turns into the new player.
  async function doSub(ev) {
    const o = agents[key(ev.side, ev.i)];
    const outP = PLAYER_BY_ID[ev.out];
    const inP = PLAYER_BY_ID[ev.in];
    teams[ev.side].lineup[ev.i] = { ...teams[ev.side].lineup[ev.i], player: inP };
    log(mm(ev), `🔁 교체 ${inP.short} IN · ${outP.short} OUT`, ev.side);
    if (!skipping) {
      banner(`SUB · ${inP.short}`, ev.side);
      o.el.classList.add('is-sub');
      await simWait(0.9);
    }
    o.el.querySelector('.photo').outerHTML = Photos.html(inP);
    o.el.querySelector('em').textContent = inP.short;
    setPace(o, inP);
    o.since = live.minute;
    o.el.classList.remove('is-sub');
    if (!skipping) await simWait(0.6);
  }

  // Kick-off line-up: everyone at (or very near) his place in his own half.
  function linedUp() {
    return activeAgents().every((o) => {
      if (o.off || !o.goal || o.ov) return true;
      const ownHalf = (o.p.x - W / 2) * dirOf(o.side) <= 0.5;
      const outOfCircle = o.side === live.possession || dist(o.p, { x: W / 2, y: H / 2 }) >= 9.15;
      return ownHalf && outOfCircle && dist(o.p, o.goal) < 3;
    });
  }

  async function step(ev, next, after) {
    if (ev.minute !== undefined) {
      const label = mm(ev) + "'";
      if (clockEl.textContent !== label) clockEl.textContent = label;
      live.minute = ev.minute + (ev.plus || 0);
    }
    const name = (side, i) => playerOf(side, i).short;

    switch (ev.type) {
      case 'kickoff': {
        clearOverrides();
        live.celebrate = null;
        live.setPiece = null;
        live.kickoff = true;
        live.possession = ev.side;
        Object.assign(ball, { p: { x: W / 2, y: H / 2 }, h: 0, mode: 'dead', holder: null, fl: null, alpha: 1, dest: null });
        const k = key(ev.side, ev.holder);
        agents[k].ov = { t: { x: W / 2 - dirOf(ev.side) * 0.7, y: H / 2 }, spd: 7 };
        if (ev.minute === 0 && result.referee) log(0, `주심 ${result.referee.name} — ${refStyle(result.referee.strict)}`, null);
        if (ev.minute === 0 || ev.minute === 45) log(mm(ev), `${teams[ev.side].name} 킥오프`, ev.side);
        // not before the taker is on the centre spot (he may have been celebrating in the corner)
        // and both teams are back in shape in their own halves
        await arrive(agents[k], agents[k].ov.t, ev.minute === 0 ? 1.2 : 2, 10, false);
        for (let t = 0; t < 9 && !skipping && !linedUp(); t += 0.2) await simWait(0.2);
        if (dist(agents[k].p, agents[k].ov.t) > 0.9) { agents[k].p = { ...agents[k].ov.t }; agents[k].v = { x: 0, y: 0 }; }
        // the referee looks round, then whistles: only now is the ball played
        await simWait(0.5);
        Sound.whistle('short');
        await simWait(0.35);
        agents[k].ov = null;
        await collect(k);
        return simWait(0.3);
      }
      case 'goalkick': {
        const k = key(ev.side, ev.holder);
        const g = agents[k];
        live.possession = ev.side;
        live.setPiece = null;
        const spot = { x: ev.side === 'home' ? 5.5 : W - 5.5, y: H / 2 + rand(-6, 6) };
        g.ov = { t: spot, spd: 4 };
        if (Math.random() < 0.5) log(mm(ev), `${teams[ev.side].name} 골킥 — ${playerOf(ev.side, ev.holder).short}`, ev.side);
        Object.assign(ball, { p: { ...spot }, h: 0, mode: 'dead', holder: null, alpha: 0 });
        await simWait(0.7);
        ball.alpha = 1; // placed on the six-yard line; the keeper walks over to take it
        await arrive(g, spot, 0.5, 6);
        g.ov = null;
        await collect(k);
        return simWait(0.6);
      }
      case 'gkball':
        live.possession = ev.side;
        await collect(key(ev.side, ev.holder), 3);
        return simWait(0.9);
      case 'pass': {
        const shotBy = (e, i) => e && ['goal', 'save', 'miss', 'nogoal'].includes(e.type) && e.side === ev.side && e.from === i
          && (e.kind === 'shot' || e.kind === 'long') && !e.rebound && e.x != null;
        // he beats his man first (take-on, one-two) and then shoots
        const takeOn = next && (next.type === 'dribble' || next.type === 'onetwo') && next.ok && next.side === ev.side && next.from === ev.to;
        return doPass({
          ...ev,
          nextHeader: next && next.kind === 'header' && next.side === ev.side,
          // the receiver shoots next (not a rebound): he makes his run into the shooting area for the pass;
          // if he takes a man on first, his run stops short of it by about what the take-on gains
          nextShot: shotBy(next, ev.to) ? next : takeOn && shotBy(after, ev.to) ? after : null,
          shotBack: takeOn && shotBy(after, ev.to) ? 14 : 0,
        });
      }
      case 'intercept':
        return doIntercept(ev, next);
      case 'foul':
        return doFoul(ev, next);
      case 'freekick':
        return doFreekick(ev, next);
      case 'penalty':
        return doPenalty(ev);
      case 'corner':
        return doCorner(ev);
      case 'throwin':
        return doThrowin(ev);
      case 'added': {
        // fourth official's board
        const el = $('#added');
        el.textContent = `+${ev.extra}`;
        el.hidden = false;
        log(mm(ev), `추가 시간 ${ev.extra}분`, null);
        banner(`+${ev.extra}'`);
        return simWait(1.2);
      }
      case 'sub':
        return doSub(ev);
      case 'dribble':
        return doDribble(ev);
      case 'onetwo':
        return doOneTwo(ev);
      case 'goal': {
        await doShot(ev);
        live.score = { ...ev.score };
        setScore();
        const how = [ev.kind === 'shot' && !ev.tech ? '' : shotKo(ev), ev.rebound ? '세컨드볼' : ''].filter(Boolean).join(' · ');
        const assist = ev.assist !== null && ev.assist !== undefined ? `도움 ${name(ev.side, ev.assist)}` : '';
        const extra = [how, assist].filter(Boolean).join(', ');
        log(mm(ev), `⚽ 골! ${playerOf(ev.side, ev.from).ko}${extra ? ` (${extra})` : ''}`, ev.side, true);
        const head = { header: 'HEADER! ', long: 'WHAT A STRIKE! ', freekick: 'FREE KICK! ', penalty: 'PENALTY GOAL — ' }[ev.kind] || 'GOAL — ';
        banner(head + name(ev.side, ev.from), ev.side);
        Sound.roar();
        const pitch = $('#pitch');
        pitch.classList.add('is-goal', ev.side === 'home' ? 'net-r' : 'net-l');
        const gy = goalY(ev.side, ev.aimY);
        live.setPiece = null;
        live.celebrate = {
          side: ev.side,
          scorer: key(ev.side, ev.from),
          corner: { x: ev.side === 'home' ? W - 3 : 3, y: gy < H / 2 ? 3 : H - 3 },
        };
        await simWait(3.5);
        pitch.classList.remove('is-goal', 'net-r', 'net-l');
        return undefined;
      }
      case 'save': {
        await doShot(ev, next);
        const v = { p: name(ev.side, ev.from), k: name(other(ev.side), ev.keeper), s: shotKo(ev) };
        log(mm(ev), (ev.rebound ? '(세컨드볼) ' : '') + say(ev.caught ? 'caught' : 'parried', v), ev.side);
        banner('SAVE!');
        Sound.ooh();
        return simWait(0.6);
      }
      case 'miss': {
        await doShot(ev, next);
        const v = { p: name(ev.side, ev.from), s: shotKo(ev) };
        if (ev.woodwork) {
          banner(ev.woodwork === 'bar' ? 'CROSSBAR!' : 'OFF THE POST!', ev.side);
          Sound.ooh();
          log(mm(ev), say(ev.woodwork, v), ev.side, true);
          return simWait(0.2);
        }
        if (!ev.deflected) Sound.ooh();
        log(mm(ev), (ev.rebound ? '(세컨드볼) ' : '') + say(ev.deflected ? 'deflected' : ev.over ? 'over' : 'wide', v), ev.side);
        return simWait(0.6);
      }
      case 'nogoal': {
        // in the net... but the flag is up
        await doShot(ev, next);
        const pitch = $('#pitch');
        pitch.classList.add(ev.side === 'home' ? 'net-r' : 'net-l');
        Sound.roar();
        await simWait(1.1);
        Sound.whistle('short');
        Sound.groan();
        banner('NO GOAL — OFFSIDE');
        log(mm(ev), `🚩 ${playerOf(ev.side, ev.from).ko}의 골 취소 — 오프사이드`, ev.side, true);
        pitch.classList.remove('net-r', 'net-l');
        const sp = agents[key(ev.side, ev.from)].p;
        live.foulSpot = inPitch({ x: goalLineX(ev.side) - dirOf(ev.side) * clamp(Math.abs(goalLineX(ev.side) - sp.x), 6, 16), y: sp.y }, 2);
        return simWait(1.2);
      }
      case 'offside': {
        // the ball is played in behind, the runner goes, the flag goes up
        const S = ev.side;
        const fromK = key(S, ev.from);
        const toK = key(S, ev.to);
        live.possession = S;
        live.kickoff = false;
        await carry(fromK, S, rand(0.3, 0.8), 6);
        const r = agents[toK];
        const prof = PASS[ev.kind] || PASS.short;
        // he goes too early: already beyond the last defender when the ball is played
        for (let t = 0; t < 6 && offMargin(r, S) < 1.2 && !skipping; t += 0.15) {
          r.ov = { t: inPitch({ x: (offsideLine(S) + 3) * dirOf(S), y: r.p.y }), spd: 'sprint', acc: 16 };
          await simWait(0.15);
        }
        live.offside = { n: (live.offside ? live.offside.n : 0) + 1, margin: offMargin(r, S) };
        const { A } = meetingPoint(r, prof, S);
        r.ov = { t: A, spd: 'sprint' };
        await kick(A, { ...prof, then: { mode: 'dead' } });
        Sound.whistle('short');
        banner('OFFSIDE');
        if (Math.random() < 0.7) log(mm(ev), `🚩 ${playerOf(S, ev.to).short} 오프사이드`, S);
        live.foulSpot = inPitch({ ...r.p }, 2);
        await simWait(0.7);
        r.ov = null;
        return undefined;
      }
      case 'half':
        clearOverrides();
        live.setPiece = null;
        live.kickoff = true;
        ball.mode = 'dead'; ball.holder = null;
        $('#added').hidden = true;
        Sound.whistle('half');
        log(45, `하프타임 ${live.score.home} : ${live.score.away}`, null, true);
        banner('HALF TIME');
        return simWait(2.5);
      case 'end':
        clearOverrides();
        ball.mode = 'dead'; ball.holder = null;
        $('#added').hidden = true;
        Sound.whistle('end');
        Sound.crowdStop();
        log(mm(ev), `경기 종료 ${ev.score.home} : ${ev.score.away}`, null, true);
        return simWait(1);
      default:
        return undefined;
    }
  }

  async function play(id) {
    const evs = result.events;
    for (let n = 0; n < evs.length; n++) {
      if (id !== runId) return;
      try {
        // the next piece of play (the fourth official's board is not one: it can sit in between)
        let nx = n + 1;
        while (evs[nx] && evs[nx].type === 'added') nx++;
        let nx2 = nx + 1;
        while (evs[nx2] && evs[nx2].type === 'added') nx2++;
        await step(evs[n], evs[nx], evs[nx2]);
        live.prevType = evs[n].type === 'added' ? live.prevType : evs[n].type;
      } catch (err) {
        // never leave the user stuck mid-match: jump to the final whistle
        console.error('playback error at event', n, evs[n], err);
        skipping = true;
      }
    }
    if (id === runId) showResult();
  }

  // ---------- Engine 2 playback ----------
  // An Engine 2 match (js/engine.js) is not re-enacted from its events: the engine moves all 22
  // players and the ball itself and records where they were every 0.1 s. js/e2-player.js computes
  // it a few seconds ahead of the screen; here the recorded positions are drawn (interpolated) with
  // the same tokens, ball, shadow, trail and referee as above, and each event is announced (log,
  // banner, sound, score board, cards, added-time board) when the play position reaches its time t.
  let engineName = 'sim';
  let e2 = null; // the E2.Player while an Engine 2 match is on screen
  const e2Agents = []; // pid (0..10 home, 11..21 away lineup index) -> agent
  const e2Flags = new Uint8Array(22); // flags last drawn per pid (classes change only when they do)
  const e2Last = { t: -1, speed: 0, n: -1 };
  // track flag -> token class (the celebration is the scorer's run and the team mobbing him, from the track)
  const E2_CLASS = [[2, 'is-down'], [4, 'is-jump'], [8, 'is-dive-l'], [16, 'is-dive-r'], [64, 'is-throw'], [128, 'is-off-pitch']];

  function startE2(home, away, seed, tactics, opts, gen) {
    e2 = E2.Player.create({
      Engine, Track: E2.Track, home: home.lineup, away: away.lineup, seed, tactics, opts,
      now: () => performance.now(),
    });
    e2Agents.length = 0;
    for (let p = 0; p < 22; p++) e2Agents.push(agents[key(p < 11 ? 'home' : 'away', p % 11)]);
    e2Flags.fill(0);
    e2Last.t = -1; e2Last.speed = 0; e2Last.n = -1;
    simT = 0;
    renderE2(0); // everyone where the engine lines them up: nothing waits for computation
    if (Options.get('broadcast')) openTv();
    requestAnimationFrame((t) => frameE2(t, gen));
  }

  function frameE2(now, gen) {
    if (gen !== rafGen || !e2) return;
    if (skipping) { if (tv) restTv(); skipFrameE2(gen); return; }
    if (tv) {
      frameTv(now);
      if (e2 && gen === rafGen) requestAnimationFrame((t) => frameE2(t, gen));
      return;
    }
    const real = clamp((now - last) / 1000, 0, 0.1);
    last = now;
    const dt = real * speed * TIME_SCALE;
    e2.pump();
    const before = e2.t;
    e2.play(dt);
    // simWait (banners, net, the final whistle's pause) runs on the time actually played: if computation
    // falls behind, playback holds and so do they. After the final whistle nothing is left to compute.
    simT += e2.match.done && e2.t >= e2.match.t ? dt : e2.t - before;
    fireTimers();
    e2.due(announceSafe);
    if (!e2 || gen !== rafGen) return; // the match ended inside an announcement
    renderE2(e2.t);
    crowdTension(now);
    requestAnimationFrame((t) => frameE2(t, gen));
  }

  // The recorded positions at sim time t -> the same state the old path draws from, then draw() (unless the
  // broadcast view draws the picture).
  function renderE2(t) {
    const s = e2.sample(t);
    const dts = e2Last.t >= 0 ? t - e2Last.t : 0;
    const OFF = E2.Track.OFF;
    let holder = -1;
    let changed = false;
    for (let p = 0; p < 22; p++) {
      const o = e2Agents[p];
      const x = s.pos[2 * p];
      const y = s.pos[2 * p + 1];
      if (x === OFF) {
        if (!o.gone) { o.gone = true; o.el.hidden = true; changed = true; }
        continue;
      }
      if (o.gone) { o.gone = false; o.el.hidden = false; changed = true; o.v.x = 0; o.v.y = 0; } else if (dts > 0) {
        o.v.x = (x - o.p.x) / dts;
        o.v.y = (y - o.p.y) / dts;
        o.stride += Math.hypot(o.v.x, o.v.y) * dts * 2.4;
      }
      o.p.x = x;
      o.p.y = y;
      const f = s.flags[p];
      if (f & 1) holder = p;
      const was = e2Flags[p];
      if (f !== was) {
        e2Flags[p] = f;
        for (let k = 0; k < E2_CLASS.length; k++) {
          const bit = E2_CLASS[k][0];
          if ((f & bit) !== (was & bit)) o.el.classList.toggle(E2_CLASS[k][1], (f & bit) !== 0);
        }
      }
    }
    if (changed) refreshActive();
    const bx = s.ball[0];
    const by = s.ball[1];
    if (dts > 0) {
      const moved = Math.hypot(bx - ball.p.x, by - ball.p.y);
      ball.speed = moved / dts;
      ball.spin = (ball.spin + moved * 55) % 360;
    }
    ball.p.x = bx;
    ball.p.y = by;
    ball.h = s.ball[2];
    ball.alpha = 1;
    if (holder >= 0) {
      ball.mode = 'held';
      ball.holder = e2Agents[holder].key;
      live.possession = e2Agents[holder].side;
    } else {
      ball.mode = 'flight';
      ball.holder = null;
    }
    // boot on ball: the ball suddenly going much faster
    if (!skipping && dts > 0 && ball.speed > 12 && ball.speed > e2Last.speed + 8) Sound.kick(clamp(ball.speed / 30, 0.15, 1));
    if (dts > 0) e2Last.speed = ball.speed;
    ref.p.x = s.ref[0];
    ref.p.y = s.ref[1];
    e2Last.t = t;
    // the clock runs with play (the engine's own minute for this moment), looked up once per track frame
    const n = Math.round(t * 10); // (the tick minuteAt reads)
    if (n !== e2Last.n) {
      e2Last.n = n;
      const c = e2.match.minuteAt(t);
      const label = mm(c) + "'";
      if (clockEl.textContent !== label) clockEl.textContent = label;
      live.minute = c.minute + (c.plus || 0);
    }
    if (!tv) draw();
  }

  function announceSafe(ev) {
    try {
      announce(ev);
    } catch (err) {
      // never leave the user stuck mid-match: jump to the final whistle
      console.error('playback error at event', ev, err);
      if (!skipping) skipE2();
    }
  }

  // An Engine 2 event, at its time: the same words, banners and sounds as step() above, without the moves.
  function announce(ev) {
    const name = (side, i) => playerOf(side, i).short;
    const loud = !skipping && !quiet;
    switch (ev.type) {
      case 'kickoff':
        live.celebrate = null;
        live.possession = ev.side;
        if (ev.minute === 0 && e2.match.world.referee) {
          const r = e2.match.world.referee;
          log(0, `주심 ${r.name} — ${refStyle(r.strict)}`, null);
        }
        if (ev.minute === 0 || ev.minute === 45) log(mm(ev), `${teams[ev.side].name} 킥오프`, ev.side);
        if (loud) Sound.whistle('short');
        return;
      case 'goalkick':
        if (Math.random() < 0.5) log(mm(ev), `${teams[ev.side].name} 골킥 — ${name(ev.side, ev.holder)}`, ev.side);
        return;
      case 'gkball':
        return;
      case 'pass': {
        const S = ev.side;
        if (ev.fk) log(mm(ev), `${name(S, ev.from)}, 프리킥을 옆으로 살짝 내줌 → ${name(S, ev.to)}`, S);
        if (ev.onetwo) {
          // the return ball of a one-two: `from` gives it back to `to`, who played the first pass
          if (Math.random() < 0.6) log(mm(ev), `${name(S, ev.to)} ↔ ${name(S, ev.from)} 원투 패스로 돌파`, S);
        } else if (ev.switchPlay && Math.random() < 0.7) {
          log(mm(ev), `${name(S, ev.from)}, 수비가 몰린 반대편으로 ${ev.kind === 'switch' ? '롱패스 전환' : '방향 전환'} → ${name(S, ev.to)}`, S);
        } else if ((ev.kind === 'cross' || ev.kind === 'cutback') && Math.random() < 0.6) {
          log(mm(ev), `${name(S, ev.from)} ${ev.kind === 'cross' ? '크로스' : '컷백'} → ${name(S, ev.to)}`, S);
        }
        return;
      }
      case 'intercept': {
        const D = other(ev.side);
        if (ev.onetwo) {
          if (Math.random() < 0.5) log(mm(ev), `${name(D, ev.by)}, ${name(ev.side, ev.to)}의 원투 패스 차단`, D);
          return;
        }
        const setPiece = ev.kind === 'corner' || ev.kind === 'fkcross';
        if (Math.random() < 0.25 || setPiece) {
          const keeper = agents[key(D, ev.by)].role === 'GK';
          const aerial = (PASS[ev.kind] || PASS.short).air;
          log(mm(ev), `${name(D, ev.by)} ${keeper ? '공중볼 캐치' : aerial ? '헤딩 클리어' : '가로채기'}`, D);
        }
        return;
      }
      case 'dribble': {
        const S = ev.side;
        const D = other(S);
        if (ev.ok && ev.wing) {
          if (Math.random() < 0.6) log(mm(ev), `${name(S, ev.from)} 측면 돌파 — ${name(D, ev.by)} 따돌림`, S);
        } else if (ev.ok) {
          if (Math.random() < 0.45 || playerOf(S, ev.from).dri >= 88) log(mm(ev), `${name(S, ev.from)} 드리블 돌파 — ${name(D, ev.by)} 제침`, S);
        } else if (Math.random() < 0.4) log(mm(ev), `${name(D, ev.by)} 태클로 공 탈취`, D);
        return;
      }
      case 'foul': {
        const fk = key(ev.side, ev.by);
        const sp = name(ev.side, ev.by);
        if (loud) Sound.whistle('short');
        banner('FOUL');
        if (!ev.card) {
          if (Math.random() < 0.35) log(mm(ev), `${sp} 반칙`, ev.side);
          return;
        }
        const red = ev.card === 'red' || ev.card === 'second-yellow';
        const c = live.cards[ev.side];
        if (ev.card !== 'red') c.yellow++;
        if (red) c.red++;
        setScore();
        if (ev.card === 'second-yellow') {
          const run = runId;
          showCard('yellow', fk).then(() => { if (run === runId) showCard('red', fk); });
        } else showCard(red ? 'red' : 'yellow', fk);
        const label = ev.card === 'yellow' ? '🟨 경고' : ev.card === 'second-yellow' ? '🟨🟥 경고 누적 퇴장' : '🟥 퇴장';
        log(mm(ev), `${sp} ${label} (반칙 — ${name(ev.victimSide, ev.on)})`, ev.side, red);
        if (red) agents[fk].off = true; // (he walks off on the track: LEAVING)
        return;
      }
      case 'freekick':
        if (ev.direct || ev.x >= 55) log(mm(ev), `${teams[ev.side].name} ${ev.direct ? '직접 프리킥' : ev.routine ? '프리킥 (약속된 플레이)' : '프리킥'} — ${name(ev.side, ev.holder)}`, ev.side);
        return;
      case 'penalty':
        banner('PENALTY!', ev.side);
        if (loud) Sound.whistle('short');
        // (Engine 2 sends this as the kick is taken: the award was the foul just before)
        log(mm(ev), `페널티킥 — ${name(ev.side, ev.holder)}`, ev.side, true);
        return;
      case 'corner':
        log(mm(ev), `${teams[ev.side].name} 코너킥 — ${name(ev.side, ev.holder)}`, ev.side);
        return;
      case 'throwin':
        if (Math.random() < 0.4) log(mm(ev), `${teams[ev.side].name} 스로인 — ${name(ev.side, ev.holder)}`, ev.side);
        return;
      case 'added': {
        const el = $('#added');
        el.textContent = `+${ev.extra}`;
        el.hidden = false;
        log(mm(ev), `추가 시간 ${ev.extra}분`, null);
        banner(`+${ev.extra}'`);
        return;
      }
      case 'sub': {
        const o = agents[key(ev.side, ev.i)];
        const outP = PLAYER_BY_ID[ev.out];
        const inP = PLAYER_BY_ID[ev.in];
        teams[ev.side].lineup[ev.i] = { ...teams[ev.side].lineup[ev.i], player: inP };
        log(mm(ev), `🔁 교체 ${inP.short} IN · ${outP.short} OUT`, ev.side);
        banner(`SUB · ${inP.short}`, ev.side);
        o.el.querySelector('.photo').outerHTML = Photos.html(inP);
        o.el.querySelector('em').textContent = inP.short;
        setPace(o, inP);
        o.since = ev.minute + (ev.plus || 0);
        o.off = false;
        if (loud) {
          o.el.classList.add('is-sub');
          simWait(0.9).then(() => o.el.classList.remove('is-sub'));
        }
        return;
      }
      case 'goal': {
        live.score = { ...ev.score };
        setScore();
        const how = [ev.kind === 'shot' && !ev.tech ? '' : shotKo(ev), ev.rebound ? '세컨드볼' : ''].filter(Boolean).join(' · ');
        const assist = ev.assist !== null && ev.assist !== undefined ? `도움 ${name(ev.side, ev.assist)}` : '';
        const extra = [how, assist].filter(Boolean).join(', ');
        log(mm(ev), `⚽ 골! ${playerOf(ev.side, ev.from).ko}${extra ? ` (${extra})` : ''}`, ev.side, true);
        const head = { header: 'HEADER! ', long: 'WHAT A STRIKE! ', freekick: 'FREE KICK! ', penalty: 'PENALTY GOAL — ' }[ev.kind] || 'GOAL — ';
        banner(head + name(ev.side, ev.from), ev.side);
        if (!loud) return;
        Sound.roar();
        if (tv) return;
        const pitch = $('#pitch');
        const net = ev.side === 'home' ? 'net-r' : 'net-l';
        pitch.classList.add('is-goal', net);
        simWait(3.5).then(() => pitch.classList.remove('is-goal', net));
        return;
      }
      case 'save': {
        const v = { p: name(ev.side, ev.from), k: name(other(ev.side), ev.keeper), s: shotKo(ev) };
        log(mm(ev), (ev.rebound ? '(세컨드볼) ' : '') + say(ev.caught ? 'caught' : 'parried', v), ev.side);
        banner('SAVE!');
        if (loud) Sound.ooh();
        return;
      }
      case 'miss': {
        const v = { p: name(ev.side, ev.from), s: shotKo(ev) };
        if (ev.woodwork) {
          banner(ev.woodwork === 'bar' ? 'CROSSBAR!' : 'OFF THE POST!', ev.side);
          if (loud) { Sound.post(); Sound.ooh(); }
          log(mm(ev), say(ev.woodwork, v), ev.side, true);
          return;
        }
        if (loud && !ev.deflected) Sound.ooh();
        log(mm(ev), (ev.rebound ? '(세컨드볼) ' : '') + say(ev.deflected ? 'deflected' : ev.over ? 'over' : 'wide', v), ev.side);
        return;
      }
      case 'offside':
        // (the offside player may have been the one shooting: kind is then a shot kind)
        if (loud) Sound.whistle('short');
        banner('OFFSIDE');
        if (Math.random() < 0.7) log(mm(ev), `🚩 ${name(ev.side, ev.to)} 오프사이드`, ev.side);
        live.offside = { n: (live.offside ? live.offside.n : 0) + 1 };
        return;
      case 'half':
        $('#added').hidden = true;
        if (loud) Sound.whistle('half');
        log(45, `하프타임 ${live.score.home} : ${live.score.away}`, null, true);
        banner('HALF TIME');
        if (tv) tv.half = 'due';
        return;
      case 'end': {
        $('#added').hidden = true;
        if (loud || (tv && !skipping)) Sound.whistle('end');
        Sound.crowdStop();
        log(mm(ev), `경기 종료 ${ev.score.home} : ${ev.score.away}`, null, true);
        // a moment on the final whistle, then the result
        const run = runId;
        if (loud && !tv) simWait(1).then(() => { if (run === runId) finishE2(); });
        return;
      }
      default:
        return undefined;
    }
  }

  // Skip: the rest of the match is computed a frame's budget at a time (E2.Player SKIP_MS) while the
  // button says so, its events written to the log as they come, then the result in a frame of its own.
  // frameE2 runs it; leaving or replaying stops it like any other frame (rafGen, disposeE2).
  function skipE2() {
    if (!e2) return;
    skipping = true;
    const b = $('#skip');
    b.disabled = true;
    b.textContent = '계산 중…';
  }

  function skipFrameE2(gen) {
    if (e2.over) { finishE2(); return; }
    e2.skip();
    e2.due(announceSafe);
    if (!e2 || gen !== rafGen) return;
    renderE2(e2.t);
    requestAnimationFrame((t) => frameE2(t, gen));
  }

  function finishE2() {
    if (!e2) return;
    const res = e2.result();
    if (!res) return;
    if (tv) restTv();
    sumUp();
    aftermath = res.events.some((e) => e.type === 'goal') ? recordOf(e2.match, e2.track) : null;
    // the result screen keeps the events and the stats, not the position track
    result = { ...res, track: null };
    disposeE2();
    showResult();
  }

  // ---------- the broadcast view (js/view*.js; a setting) ----------
  // The whole match is computed first, behind a sheet of paper, then shown from the main stand: from the kick-off to
  // the final whistle, or (another setting) its shots and red cards only; a goal once more from behind it
  // (js/scenes.js, js/view.js). The clock, the score, the log and the sounds stay here: they follow the time the
  // picture reaches. If it ever fails, the match goes on in the drawing above from the same moment.
  let tv = null; // { stage, run (Broadcast.run, once the match is computed), watch, fonts, patience }
  const lessMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FONTS_MS = 1500; // the longest the paper waits for the lettering's fonts
  let tvSpeed = [1, 2, 4].includes(Options.get('tvSpeed')) ? Options.get('tvSpeed') : 1; // chosen for this view; the drawing above has its own
  const showSpeed = (v) => document.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('is-on', +b.dataset.speed === v));

  function openTv() {
    try {
      $('#match').classList.add('is-tv'); // (first: the canvas is measured on the page)
      $('#pitch').classList.add('is-tv');
      openLog(false);
      $('#tv-tag').hidden = true;
      $('#tv-card').classList.remove('is-on');
      $('#tv-half').classList.remove('is-on');
      $('#tv-meter').hidden = !Options.get('meter');
      $('#tv-meter').textContent = '';
      $('#tv-next').hidden = false;
      $('#tv-log').hidden = false;
      const mine = { run: null, watch: null, fonts: !(document.fonts && document.fonts.load), patience: performance.now() + FONTS_MS };
      mine.stage = View.Stage.create({ canvas: $('#tv-canvas'), photo: (id) => Photos.face(PLAYER_BY_ID[id]), calm: lessMotion(), figures: Options.get('figures') });
      tv = mine;
      showSpeed(tvSpeed);
      tv.stage.resize();
      if (!mine.fonts) {
        Promise.all([document.fonts.load('400 60px Anton', 'GOAL'), document.fonts.load('600 14px "IBM Plex Sans KR"', '손흥민')])
          .catch(() => {}).then(() => { mine.fonts = true; });
      }
    } catch (err) { failTv(err); }
  }

  function closeTv() {
    const was = tv;
    tv = null;
    $('#match').classList.remove('is-tv');
    $('#pitch').classList.remove('is-tv');
    openLog(false);
    $('#tv-next').hidden = true;
    $('#tv-log').hidden = true;
    if (!was) return;
    showSpeed(speed);
    if (was.run) was.run.stop();
    try { if (was.stage) was.stage.dispose(); } catch (_) { /* it failed before */ }
  }
  // The result is next: no more moving pictures; the last one stays (there is none yet while the match is computed).
  function restTv() { if (tv.run) tv.run.stop(); else closeTv(); $('#tv-next').hidden = true; }
  function failTv(err) {
    console.error('the broadcast view failed', err);
    quiet = false;
    closeTv();
  }

  function frameTv(now) {
    const gap = now - last;
    last = now;
    if (!tv.run) { // the match is computed, a frame's budget at a time
      try {
        tv.stage.wipe(View.Stage.CUT, 'home');
        if (e2.compute(E2.Player.SKIP_MS) && (tv.fonts || now > tv.patience)) startShow();
      } catch (err) { failTv(err); }
      return;
    }
    const from = performance.now();
    tv.run.frame(gap / 1000, now / 1000);
    if (!tv || tv.run.over) return;
    tv.watch(gap, performance.now() - from);
    const { C, u, replaying, wiping } = tv.run;
    if (!wiping) tv.hurried = false;
    if (C && C !== tv.C) { tv.C = C; if (C.goal) nameScorer(C); }
    $('#tv-card').classList.toggle('is-on', !!C && !!C.goal && !replaying && !wiping && u > C.goalF + 11.5);
    if (!replaying && e2) crowdTension(now);
  }

  // what the picture is made from
  function recordOf(match, track) {
    // who is on the pitch at t: the line-ups with the substitutions made by then
    const first = ['home', 'away'].flatMap((side) => original[side].lineup.map((entry, i) => ({ id: entry.player.id, name: entry.player.short, no: i + 1, gk: entry.slot.role === 'GK', side })));
    const subs = match.events.filter((e) => e.type === 'sub');
    const men = (t) => {
      const on = first.slice(); const used = { home: 11, away: 11 };
      for (const e of subs) { const p = (e.side === 'home' ? 0 : 11) + e.i; const no = ++used[e.side]; if (e.t <= t) on[p] = { ...on[p], id: e.in, name: PLAYER_BY_ID[e.in].short, no }; }
      return on;
    };
    return { track, events: match.events, seed: match.seed, men, dead: Scenes.deadBalls({ events: match.events, track }), end: (track.n - 1) / 10 };
  }
  function onAir(source, order, o) {
    tv.men = source.men;
    tv.stage.build({ home: teams.home.name, away: teams.away.name });
    tv.tally = Broadcast.tally();
    tv.watch = Broadcast.watch(tv.stage.quality, (r) => {
      const { C, u, replaying } = tv.run;
      tv.tally.add(replaying ? 'again' : C && u > C.goalF ? 'goal' : 'play', r);
      if (!$('#tv-meter').hidden) $('#tv-meter').textContent = `초당 ${r.fps}장, 느린 순간 ${r.low}장, 그리기 ${r.draw.toFixed(1)}ms, 해상도 ${r.scale.toFixed(1)}배`;
    });
    tv.run = Broadcast.run({
      stage: tv.stage, end: source.end, order,
      start: (piece, from) => View.Scene.start(source, piece, from),
      speed: () => tvSpeed,
      onReplay: (on) => { $('#tv-tag').hidden = !on; },
      ...o,
    });
  }
  function startShow() {
    const source = recordOf(e2.match, e2.track); const scenes = Scenes.pick(source);
    onAir(source, Options.get('highlights') ? Broadcast.highlights(scenes) : Broadcast.whole(Scenes.film(source), scenes), { onTime: reachTv, held: halfTime, onEnd: finishE2, onError: failTv });
  }

  // ---------- the goals once more, from the result ----------
  let aftermath = null; // what they are shown from, until the next match
  let reel = null; // { score, clock } to go back to, while they are shown
  function showGoals() {
    if (!aftermath || reel) return;
    const goals = aftermath.events.filter((e) => e.type === 'goal'); let told = 0;
    reel = { score: live.score, clock: $('#clock').textContent };
    $('#result').hidden = true;
    closeTv(); openTv();
    if (!tv) { endGoals(); return; }
    const reach = (t, hush) => {
      const n = goals.filter((g) => g.t <= t + 1e-6).length;
      if (n > told && !hush) Sound.roar();
      told = Math.max(told, n); live.score = { home: 0, away: 0 }; goals.slice(0, n).forEach((g) => { live.score[g.side]++; });
      setScore(); $('#clock').textContent = `${mm(goals[Math.max(0, n - 1)])}'`;
    };
    setScoreTo(0, 0);
    onAir(aftermath, Broadcast.highlights(Scenes.pick(aftermath).filter((s) => s.shots.some((e) => e.type === 'goal'))), { onTime: reach, onEnd: endGoals, onError: (err) => { console.error('the goals cannot be shown', err); endGoals(); } });
    $('#tv-next').textContent = '다음 골 ▸▸';
    $('#tv-log').hidden = true;
    skipButton('결과로 ▸▸');
    Awake.hold(); Sound.crowdStart();
    const gen = ++rafGen; last = performance.now();
    const frame = (now) => { if (gen !== rafGen || !reel) return; frameTv(now); if (reel) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  }
  function endGoals() {
    if (!reel) return;
    const was = reel; reel = null; rafGen++;
    if (tv) restTv();
    live.score = was.score; setScore(); $('#clock').textContent = was.clock;
    $('#tv-tag').hidden = true; $('#tv-card').classList.remove('is-on'); $('#tv-next').textContent = '다음 슛 ▸▸';
    skipButton('결과 보기 ▸▸');
    Awake.letGo(); Sound.crowdStop();
    $('#result').hidden = false;
  }
  const setScoreTo = (home, away) => { live.score = { home, away }; setScore(); };
  const skipButton = (text) => { $('#skip').disabled = false; $('#skip').textContent = text; };

  // The numbers of the whole match, on the result screen (with 성능 표시 on).
  function sumUp() {
    const el = $('#res-meter');
    const { play, goal, again, scale } = tv && tv.tally && Options.get('meter') ? tv.tally.sum() : {};
    el.hidden = !play;
    if (!play) return;
    const kind = (name, k, slow = '') => (k ? `, ${name} ${k.fps}장 (${slow}${k.low}장)` : '');
    el.textContent = `성능: ${kind('평소', play, '느린 순간 ').slice(2)}${kind('골', goal)}${kind('다시 보기', again)}, 그리기 ${Math.max(...[play, goal, again].filter(Boolean).map((k) => k.draw)).toFixed(1)}ms, 해상도 ${scale.toFixed(1)}배`;
  }

  // The picture has reached t: what has happened by then is announced, the clock and the ball's sounds follow.
  function reachTv(t, hush) {
    const before = e2.t;
    e2.seek(t);
    simT += e2.t - before;
    fireTimers();
    quiet = hush;
    e2.due(announceSafe);
    quiet = false;
    renderE2(e2.t);
  }

  // (by the scene's own men: a substitution just before it has not been announced yet)
  function nameScorer(C) {
    const { ev, p } = C.goal;
    const scorer = PLAYER_BY_ID[C.men[p].id];
    const how = (ev.kind === 'shot' && !ev.tech) || !shotKo(ev) ? '' : ` ${shotKo(ev)}`;
    const assist = ev.assist === null || ev.assist === undefined ? '' : `, 도움 ${C.men[(ev.side === 'home' ? 0 : 11) + ev.assist].name}`;
    $('#tv-card').dataset.side = ev.side;
    $('#tv-photo').innerHTML = Photos.html(scorer);
    $('#tv-name').textContent = scorer.ko;
    $('#tv-how').textContent = `${mm(ev)}분${how}${assist}`;
  }
  // Half-time: the score and a few numbers stand on the paper for a while, or until 후반 시작. Not on the way to a shot.
  const HALF_MS = 6000;
  function halfTime() {
    if (tv.half === 'due') { tv.half = tv.hurried ? 0 : performance.now() + Math.max(2000, HALF_MS / tvSpeed); if (tv.half) fillHalf(); }
    const on = !!tv.half && performance.now() < tv.half;
    if (!on) tv.half = 0;
    $('#tv-half').classList.toggle('is-on', on);
    return on;
  }
  function fillHalf() {
    const h = Sim.newStats(); const a = Sim.newStats(); const goals = [];
    for (const e of e2.match.events) { if (e.type === 'half') break; E2.Label.tally({ home: h, away: a }, e); if (e.type === 'goal') goals.push(e); }
    scoreLine($('#half-score'), live.score);
    scorerLines($('#half-scorers'), goals, (g) => tv.men(g.t)[(g.side === 'home' ? 0 : 11) + g.from].name);
    const share = Math.round((h.completed / (h.completed + a.completed || 1)) * 100);
    statRows($('#half-stats'), [
      ['점유율', `${share}%`, `${100 - share}%`],
      ['슈팅 (유효)', `${h.shots} (${h.onTarget})`, `${a.shots} (${a.onTarget})`],
      ['기대 득점 (xG)', h.xg.toFixed(2), a.xg.toFixed(2)],
      ['코너킥', h.corners, a.corners],
      ['파울 (경고)', `${h.fouls} (${h.yellows})`, `${a.fouls} (${a.yellows})`],
    ]);
  }
  $('#half-on').addEventListener('click', () => { if (tv) tv.half = 0; });
  // The log: its last line under the picture, all of it as a sheet over it.
  function openLog(on) {
    $('.feed').classList.toggle('is-open', on);
    $('#tv-log').setAttribute('aria-expanded', String(on));
    if (on) $('#log').scrollTop = 0;
  }
  $('#tv-log').addEventListener('click', () => openLog($('#tv-log').getAttribute('aria-expanded') !== 'true'));
  $('#tv-next').addEventListener('click', () => { if (tv && tv.run) { tv.hurried = true; tv.half = 0; tv.run.next(); } });

  // Let go of the Engine 2 match and its track (end, skip, replay, leaving).
  function disposeE2() {
    if (!e2) return;
    e2.dispose();
    e2 = null;
    e2Agents.length = 0;
  }

  // ---------- result ----------
  const mk = (tg, cls, text) => { const el = document.createElement(tg); el.className = cls; el.textContent = text; return el; };
  const pct = (a, b) => Math.round((a / (b || 1)) * 100) + '%';
  const refill = (el, children) => { el.innerHTML = ''; el.append(...children); };
  const scoreLine = (el, score) => refill(el, [mk('span', 'rs__name rs__name--home', teams.home.name), mk('b', 'rs__num', `${score.home} : ${score.away}`), mk('span', 'rs__name rs__name--away', teams.away.name)]);
  function scorerLines(el, goals, nameOf) {
    const tag = { header: ' (헤딩)', long: ' (중거리)', freekick: ' (프리킥)', penalty: ' (PK)' };
    const of = (side) => goals.filter((g) => g.side === side).map((g) => `${nameOf(g)} ${mm(g)}'${tag[g.kind] || ''}`).join(', ') || '—';
    refill(el, [mk('p', 'log--home', of('home')), mk('p', 'log--away', of('away'))]);
    el.hidden = goals.length === 0;
  }
  const statRows = (table, rows) => refill(table, rows.map(([label, h, a]) => { const tr = document.createElement('tr'); tr.append(mk('td', 'h', String(h)), mk('th', '', label), mk('td', 'a', String(a))); return tr; }));

  function showResult() {
    // settle the pitch behind the overlay and stop the animation loop (saves battery on tablets)
    clearOverrides();
    live.celebrate = null;
    Object.assign(ball, { mode: 'dead', holder: null, fl: null, alpha: 1, h: 0 });
    draw();
    rafGen++;
    const { stats, events } = result;
    const totalPasses = stats.home.passes + stats.away.passes || 1;
    scoreLine($('#res-score'), result.score);
    scorerLines($('#res-scorers'), events.filter((e) => e.type === 'goal'), (g) => PLAYER_BY_ID[g.pid].short);
    const h = stats.home;
    const a = stats.away;
    const rows = [
      ['점유율', pct(h.passes, totalPasses), pct(a.passes, totalPasses)],
      ['슈팅 (유효)', `${h.shots} (${h.onTarget})`, `${a.shots} (${a.onTarget})`],
      ['기대 득점 (xG)', (h.xg || 0).toFixed(2), (a.xg || 0).toFixed(2)],
      ['패스 성공률', pct(h.completed, h.passes), pct(a.completed, a.passes)],
      ['드리블 (성공)', `${h.dribbles} (${h.dribblesWon})`, `${a.dribbles} (${a.dribblesWon})`],
      ['반대 전환 패스', h.switches || 0, a.switches || 0],
      ['원투 패스 (성공)', `${h.oneTwos || 0} (${h.oneTwosWon || 0})`, `${a.oneTwos || 0} (${a.oneTwosWon || 0})`],
      ['코너킥', h.corners, a.corners],
      ['프리킥 / PK', `${h.freekicks} / ${h.penalties}`, `${a.freekicks} / ${a.penalties}`],
      ['오프사이드', h.offsides || 0, a.offsides || 0],
      ['골대 강타', h.woodwork || 0, a.woodwork || 0],
      ['파울', h.fouls, a.fouls],
      ['경고 / 퇴장', `${h.yellows} / ${h.reds}`, `${a.yellows} / ${a.reds}`],
    ];
    if (result.referee) rows.push(['주심', result.referee.name, refStyle(result.referee.strict)]);
    statRows($('#res-stats'), rows);
    renderFlow();
    renderRatings(mk);
    showTab('stats');
    $('#res-goals').hidden = !aftermath;
    skipButton('결과 보기 ▸▸');
    $('#result').hidden = false;
    Awake.letGo();
    $('#rematch').focus({ preventScroll: true });
  }

  // Momentum: per 5 minutes, how much danger each side made (xG of its shots plus a little
  // for corners, dangerous free kicks and offside runs). Home bars up, away bars down, ⚽ at goals.
  function renderFlow() {
    const el = $('#res-flow');
    const BIN = 5;
    const end = Math.max(90, ...result.events.map((e) => e.minute || 0));
    const nb = Math.ceil((end + 1) / BIN);
    const bins = Array.from({ length: nb }, () => ({ home: 0, away: 0 }));
    const goals = [];
    let half2 = false;
    result.events.forEach((e) => {
      if (e.type === 'half') { half2 = true; return; }
      if (!e.side) return;
      // first-half stoppage time is shown at 45'
      const m = half2 ? e.minute : Math.min(e.minute, 45);
      const b = bins[Math.min(nb - 1, Math.floor(m / BIN))];
      if (e.xg) b[e.side] += e.xg;
      else if (e.type === 'corner') b[e.side] += 0.04;
      else if (e.type === 'freekick' && e.direct) b[e.side] += 0.05;
      else if (e.type === 'penalty') b[e.side] += 0.05;
      else if (e.type === 'offside') b[e.side] += 0.03;
      if (e.type === 'goal') goals.push({ side: e.side, m });
    });
    const max = Math.max(0.4, ...bins.map((b) => Math.max(b.home, b.away)));
    const Wd = 300; const Hh = 92; const mid = Hh / 2; const amp = mid - 12;
    const bw = Wd / nb;
    const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    let svg = `<svg viewBox="0 -4 ${Wd} ${Hh + 14}" role="img" aria-label="경기 흐름: 5분 단위 기대 득점">`;
    svg += `<line class="flow-grid" x1="${(45 / BIN) * bw}" x2="${(45 / BIN) * bw}" y1="0" y2="${Hh}"/>`;
    bins.forEach((b, i) => {
      const x = i * bw + 1;
      const w = Math.max(1, bw - 2); // 2px gap between bars
      const tip = `${i * BIN}–${i * BIN + BIN}'  ${teams.home.name} ${b.home.toFixed(2)} · ${teams.away.name} ${b.away.toFixed(2)}`;
      const hh = (b.home / max) * amp;
      const ah = (b.away / max) * amp;
      if (hh > 0.3) svg += `<rect class="flow-bar flow-bar--home" x="${x}" y="${mid - hh}" width="${w}" height="${hh}" rx="1.5"><title>${esc(tip)}</title></rect>`;
      if (ah > 0.3) svg += `<rect class="flow-bar flow-bar--away" x="${x}" y="${mid}" width="${w}" height="${ah}" rx="1.5"><title>${esc(tip)}</title></rect>`;
      if (hh <= 0.3 && ah <= 0.3) svg += `<rect x="${x}" y="${mid - amp}" width="${w}" height="${amp * 2}" fill="transparent"><title>${esc(tip)}</title></rect>`;
    });
    svg += `<line class="flow-axis" x1="0" x2="${Wd}" y1="${mid}" y2="${mid}"/>`;
    goals.forEach((g) => {
      const x = (g.m / (nb * BIN)) * Wd;
      const y = g.side === 'home' ? 6 : Hh - 1;
      svg += `<text class="flow-goal" x="${x}" y="${y}" text-anchor="middle">⚽</text>`;
    });
    [0, 45, 90].forEach((m) => { svg += `<text class="flow-lbl" x="${Math.min(Wd - 8, (m / (nb * BIN)) * Wd)}" y="${Hh + 9}" text-anchor="middle">${m}'</text>`; });
    svg += '</svg>';
    const key = `<span class="flow-key"><i class="flow-sw flow-sw--home"></i>${esc(teams.home.name)} ▲ <i class="flow-sw flow-sw--away"></i>${esc(teams.away.name)} ▼</span>`;
    el.innerHTML = `<figcaption><span>경기 흐름 · 5분 단위 위협(xG)</span>${key}</figcaption>${svg}`;
  }

  // How card-happy the referee is (engine strictness 0.55 .. 1.5).
  function refStyle(st) {
    if (st >= 1.2) return '엄격한 판정 (카드 많음)';
    if (st <= 0.8) return '관대한 판정 (카드 적음)';
    return '보통 판정';
  }

  // Man of the match + per-player ratings (home | away), starters first, subs after.
  function renderRatings(mk) {
    const { players, mom } = result.ratings;
    const m = players.find((p) => p.id === mom);
    const momEl = $('#res-mom');
    momEl.innerHTML = '';
    if (m) {
      const pl = PLAYER_BY_ID[m.id];
      const facts = [m.goals && `${m.goals}골`, m.assists && `${m.assists}도움`, m.saves && `${m.saves}선방`].filter(Boolean).join(' · ');
      momEl.className = `result__mom result__mom--${m.side}`;
      momEl.innerHTML = Photos.html(pl, 'mom__photo');
      const body = mk('span', 'mom__body', '');
      body.append(mk('small', '', 'MAN OF THE MATCH'), mk('b', '', pl.ko), mk('i', '', `${teams[m.side].name}${facts ? ' · ' + facts : ''}`));
      momEl.append(body, mk('strong', 'mom__rating', m.r.toFixed(1)));
    }
    const wrap = $('#res-ratings');
    wrap.innerHTML = '';
    ['home', 'away'].forEach((side) => {
      const col = mk('div', `rt rt--${side}`, '');
      col.append(mk('h3', '', teams[side].name));
      const list = players.filter((p) => p.side === side)
        .sort((a, b) => (a.subIn != null) - (b.subIn != null) || b.r - a.r);
      list.forEach((p) => {
        const pl = PLAYER_BY_ID[p.id];
        const row = mk('div', 'rt__row' + (p.id === mom ? ' is-mom' : ''), '');
        const tags = [
          p.goals ? '⚽'.repeat(p.goals) : '',
          p.assists ? '🅰'.repeat(p.assists) : '',
          p.cards.includes('R') ? '🟥' : p.cards.includes('Y') ? '🟨' : '',
          p.subIn != null ? `↑${p.subIn}'` : '',
          p.subOut != null ? `↓${p.subOut}'` : '',
        ].join('');
        const r = mk('b', 'rt__r', p.r.toFixed(1));
        r.dataset.band = p.r >= 8 ? 'hi' : p.r >= 7 ? 'good' : p.r < 6 ? 'low' : 'mid';
        row.append(mk('span', 'rt__pos', pl.pos), mk('span', 'rt__name', pl.short), mk('span', 'rt__tags', tags), r);
        col.append(row);
      });
      wrap.append(col);
    });
  }
  function showTab(name) {
    document.querySelectorAll('[data-tab]').forEach((b) => {
      b.classList.toggle('is-on', b.dataset.tab === name);
      b.setAttribute('aria-selected', String(b.dataset.tab === name));
    });
    $('#res-stats').hidden = name !== 'stats';
    $('#res-ratings').hidden = name !== 'ratings';
  }
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // ---------- setup ----------
  function buildAgents() {
    const wrap = $('#tokens');
    wrap.innerHTML = '';
    Object.keys(agents).forEach((k) => delete agents[k]);
    ['home', 'away'].forEach((side) => {
      teams[side].lineup.forEach((entry, i) => {
        const el = document.createElement('div');
        el.className = `token token--${side}`;
        el.innerHTML = Photos.html(entry.player);
        const label = document.createElement('em');
        label.textContent = entry.player.short;
        el.append(label);
        wrap.append(el);
        const o = {
          key: key(side, i), el, side, i, slot: entry.slot, role: entry.slot.role,
          p: { x: 0, y: 0 }, v: { x: 0, y: 0 }, offs: { dx: 0, dy: 0 }, nextOff: rand(0.5, 3),
          goal: { x: 0, y: 0 }, max: 5, acc: 8, ov: null, run: null, spot: null, stride: rand(0, 6),
          off: false, gone: false, since: 0, hasBall: false,
        };
        setPace(o, entry.player);
        agents[o.key] = o;
      });
    });
    live.kickoff = true;
    refreshActive();
    Object.values(agents).forEach((o) => { o.p = shapeTarget(o); o.goal = { ...o.p }; });
  }

  let original = null;
  let played = null; // { seed, stamina } of the match on screen (for a flag)
  function start(home, away) {
    aftermath = null; reel = null;
    disposeE2(); // a replay mid-match: the old Engine 2 match is dropped before the new one starts
    closeTv();
    original = { home, away };
    // private copies: substitutions rewrite lineup entries during playback
    const copy = (t) => ({ ...t, lineup: t.lineup.map((e) => ({ ...e })) });
    teams = { home: copy(home), away: copy(away) };
    runId++;
    skipping = false;
    skipButton('결과 보기 ▸▸');
    timers = [];
    const stamina = Options.get('stamina');
    const seed = (Math.random() * 2 ** 32) >>> 0;
    const tactics = { home: home.tactic, away: away.tactic };
    const opts = { stamina, bench: { home: home.bench || [], away: away.bench || [] } };
    engineName = Options.get('engine2') ? 'e2' : 'sim';
    played = { seed, stamina };
    // Engine 2 is computed during playback (startE2); the old engine plays a finished event list
    result = engineName === 'e2' ? null : Sim.simulate(home.lineup, away.lineup, seed, tactics, opts);
    live.stamina = stamina;
    live.minute = 0;
    Sound.setEnabled(Options.get('sound'));
    syncMute();
    Sound.crowdStart();
    Awake.hold();
    $('#added').hidden = true;
    Object.assign(live, {
      score: { home: 0, away: 0 }, possession: 'home', celebrate: null, kickoff: true, setPiece: null, lastOut: null, byline: null,
      cards: { home: { yellow: 0, red: 0 }, away: { yellow: 0, red: 0 } }, offside: null,
    });
    Object.assign(ball, { p: { x: W / 2, y: H / 2 }, h: 0, mode: 'dead', holder: null, fl: null, alpha: 1, dest: null });

    resetStage();
    document.body.classList.add('is-playing');
    $('#draft').hidden = true;
    $('#match').hidden = false;
    $('#result').hidden = true;
    $('#log').innerHTML = '';
    $('#sb-home-name').textContent = home.name;
    $('#sb-away-name').textContent = away.name;
    $('#clock').textContent = "0'";
    const tr = $('#ball-trail');
    tr.innerHTML = '';
    for (let i = 0; i < 4; i++) tr.append(Object.assign(document.createElement('i'), { className: 'trail-dot' }));
    setScore();
    buildAgents();
    const refEl = document.createElement('div');
    refEl.className = 'referee';
    refEl.innerHTML = '<span></span><em>주심</em><i class="ref-card"></i>';
    $('#tokens').append(refEl);
    Object.assign(ref, { el: refEl, card: refEl.querySelector('.ref-card'), p: { x: W / 2 - 6, y: H / 2 + 10 }, v: { x: 0, y: 0 }, ov: null });
    window.scrollTo({ top: 0 });
    requestAnimationFrame(() => { pxPerM = ($('#pitch').clientWidth || 1155) / W; });

    const gen = ++rafGen;
    last = performance.now();
    if (engineName === 'e2') { startE2(home, away, seed, tactics, opts, gen); return; }
    requestAnimationFrame((t) => frame(t, gen));
    play(runId);
  }

  // Effects of a match that was left or replayed half-way (banner, card, bulging net) must not linger.
  function resetStage() {
    clearTimeout(bannerTimer);
    $('#banner').className = 'banner';
    $('#card-show').className = 'card-show';
    $('#pitch').classList.remove('is-goal', 'net-r', 'net-l');
    trail.length = 0;
  }

  function stop() {
    runId++;
    rafGen++;
    timers = [];
    ball.fl = null;
    disposeE2();
    closeTv();
    resetStage();
  }

  function leave() {
    aftermath = null; reel = null;
    stop();
    Sound.crowdStop();
    Awake.letGo();
    document.body.classList.remove('is-playing');
    $('#match').hidden = true;
    $('#draft').hidden = false;
    backCb();
  }

  window.addEventListener('resize', () => { pxPerM = ($('#pitch').clientWidth || 1155) / W; });
  document.querySelectorAll('[data-speed]').forEach((b) => {
    b.addEventListener('click', () => {
      const v = +b.dataset.speed;
      if (tv) { tvSpeed = v; Options.set('tvSpeed', v); } else speed = v;
      showSpeed(v);
    });
  });
  $('#res-goals').addEventListener('click', showGoals);
  $('#skip').addEventListener('click', () => {
    if (reel) { endGoals(); return; }
    skipping = true;
    timers.forEach((t) => t.resolve());
    timers = [];
    if (ball.fl) finishFlight();
    if (e2) skipE2();
  });
  $('#rematch').addEventListener('click', () => { Sound.unlock(); start(original.home, original.away); });

  function syncMute() {
    const on = Sound.isEnabled();
    const b = $('#mute');
    b.textContent = on ? '🔊' : '🔇';
    b.setAttribute('aria-pressed', String(!on));
    b.setAttribute('aria-label', on ? '사운드 끄기' : '사운드 켜기');
  }
  $('#mute').addEventListener('click', () => {
    const on = !Sound.isEnabled();
    Options.set('sound', on);
    Sound.setEnabled(on);
    if (on && $('#result').hidden) Sound.crowdStart();
    syncMute();
  });
  // "이 장면 이상함": the moment on screen is kept (seed, sim time, both sides) so it can be replayed
  // exactly (tests/e2-replay.js); its text goes to the clipboard where there is one
  $('#flag').addEventListener('click', () => {
    if (!played || !original || !$('#result').hidden) return; // no match on screen
    const flag = Flags.build({
      engine: engineName, seed: played.seed, t: tv && tv.run ? tv.run.t : e2 ? e2.t : 0, minute: live.minute, stamina: played.stamina,
      home: original.home, away: original.away,
    });
    let storage = null;
    try { storage = window.localStorage; } catch (_) { /* blocked */ }
    const kept = Flags.add(storage, flag);
    const text = Flags.text(flag);
    const minute = live.minute;
    // what really happened is said: kept on the device, copied, or neither - then the text itself
    // is shown so it can still be copied by hand
    const say = (copied) => log(minute, kept.saved
      ? `⚑ 이상한 장면으로 표시했습니다 (${kept.list.length}개 저장됨${copied ? ', 클립보드에 복사됨' : ''})`
      : copied ? '⚑ 기기에 저장하지 못했지만 클립보드에 복사했습니다'
        : `⚑ 저장하지 못했습니다. 이 텍스트를 복사해 두세요: ${text}`, null);
    let copying = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) copying = navigator.clipboard.writeText(text);
    } catch (_) { /* no clipboard */ }
    if (copying && typeof copying.then === 'function') copying.then(() => say(true), () => say(false));
    else say(false);
  });
  // the pitch can change size (rotation, split view): keep the meter -> px scale right
  if (window.ResizeObserver) {
    new ResizeObserver(() => {
      pxPerM = ($('#pitch').clientWidth || 1155) / W;
      if (!tv) { draw(); return; }
      if (tv.run && tv.run.over) return; // the last picture, behind the result: stretched rather than gone
      try {
        tv.stage.resize(); // (which empties the canvas: the same moment again at once)
        if (tv.run) tv.run.redraw(); else tv.stage.wipe(View.Stage.CUT, 'home');
      } catch (err) { failTv(err); }
    }).observe($('#pitch'));
  }
  $('#back').addEventListener('click', leave);
  $('#exit').addEventListener('click', leave);

  // `debug` exposes live state to the playback tests (tests/match.test.js)
  // engine: 'sim' | 'e2'; player: the Engine 2 player (js/e2-player.js) while one is running
  window.Match = {
    start,
    onBack: (cb) => { backCb = cb; },
    debug: () => ({
      ball, agents, live, simTime: () => simT, engine: engineName,
      player: e2, match: e2 && e2.match, track: e2 && e2.track, tv: tv && tv.run,
    }),
  };
})();
