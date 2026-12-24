// Broadcast view: the running order. A computed match piece after piece, a goal shown again, paper pulled across
// whatever is left out. It knows no page: the match screen (js/match.js) gives it time, and is told what the match has
// reached so that it can announce it.
//
//   const run = Broadcast.run({ stage, order, end, start, speed, onTime, onReplay, onEnd, onError })
//     order             { first(), after(piece), skip(t, piece) } -> a piece ({ a, b, cut, seam, ... }) or null
//                       Broadcast.whole(film, scenes): all of the match (Scenes.film), skipping to its next shot
//                       Broadcast.highlights(scenes): its shots only (Scenes.pick)
//     end               the last moment of the match (s)
//     start(piece, C)   -> { step(ms) -> C or null } (View.Scene.start; C: the piece it goes on from, or null). The next
//                       piece is prepared while this one plays, a few ms a frame
//     speed()           1, 2, 4: how fast open play goes by; never a shot
//     onTime(t, quiet)  the match has reached t: aloud in play, quietly over what is left out; never back, not in a replay
//     onReplay(on)      a goal is being shown again / no longer
//     held()            -> true while the page has something of its own on the paper (half-time): it stays closed. Asked
//                       between two pieces, not between a goal and its replay
//     onEnd()           after the last piece;  onError(err, t): the picture failed when the match had reached t
//   run.frame(dt, now)  each frame: real seconds since the last one; now: a clock for the stands and the flags (s)
//   run.next()          on to the next shot           run.redraw()  the same moment again (another canvas size)
//   run.stop()          no more of it                 run.over      it has ended, failed or been stopped
//   run.t               the moment on screen (s), also in a replay;  run.live: the time the match has reached
//   run.C, run.u        what is on screen and where in it (frames);  run.replaying, run.wiping
//
//   Broadcast.watch(quality, report) -> (gapMs, drawMs): called each frame. Too slow twice in a row lowers the
//     resolution; if no step helps (low power mode holds every page at 30 a second) it is put back and left alone.
//     report({ fps, low, draw, scale }) every WINDOW frames.  Broadcast.tally() -> { add(kind, report), sum() }
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth } = isNode ? require('./view-math.js') : root.View.Math;
  const CUT = (isNode ? require('./view-stage.js') : root.View.Stage).CUT;

  // Match seconds a second. The men are drawn 1.24 times as large as life, so at real time they seem to dawdle: play
  // runs at one and a half, a strike at about the pace of life. Slow motion is for the replay.
  const PLAY = 1.5; const STRIKE = 0.75; const AFTER = 1.3; const FLYING = 0.5;
  const WAITING = 2.2; // times as fast while everybody waits for a restart
  const AGAIN = 0.55; const AGAIN_STRIKE = 0.3;
  const WIPE = 0.95; // s
  const EARLY = 6; // frames before the end of a piece the paper sets off
  const HOLD = 0.7; // s on the last picture of the match
  const STAND = 1.1; // s everybody stands in his place before the first kick-off
  const LATE = 0.1; // s: a frame never moves things on by more
  const AHEAD_MS = 3; const COVERED_MS = 14; // work on the next piece in a frame: while this one plays, behind the paper

  function pace(C, u, speed) {
    let strike = STRIKE; let slow = 0; let near = 0; let after = 0; let wait = 0;
    for (const k of C.shots) {
      const goal = k.ev.type === 'goal'; if (k.acro && u > k.f0 - 8 && u < k.f1 + 6) strike = FLYING;
      slow = Math.max(slow, smooth(k.f0 - 8, k.f0 - 2, u) * (1 - smooth(k.f1 + 1, k.f1 + 6, u)));
      near = Math.max(near, smooth(k.f0 - 45, k.f0 - 22, u) * (goal ? 1 : 1 - smooth(k.f1 + 10, k.f1 + 22, u)));
      after = Math.max(after, smooth(k.f1, k.f1 + 5, u) * (goal ? 1 : 1 - smooth(k.f1 + 14, k.f1 + 26, u)));
    }
    for (const d of C.dead) if (d.kick - d.from > 34) wait = Math.max(wait, smooth(d.from + 10, d.from + 18, u) * (1 - smooth(d.kick - 26, d.kick - 16, u)));
    return lerp(lerp(PLAY, AFTER, after) * lerp(speed, 1, near) * lerp(1, WAITING, wait * (1 - near)), strike, slow);
  }
  const paceAgain = (g, u) => lerp(AGAIN, AGAIN_STRIKE, smooth(g.f0 - 5, g.f0 - 1, u)) + 0.35 * smooth(g.f1 + 3, g.f1 + 9, u);

  const highlights = (scenes) => { const after = (s) => scenes[scenes.indexOf(s) + 1] || null; return { first: () => scenes[0] || null, after, skip: (t, s) => after(s) }; };
  const whole = (film, scenes) => ({ first: film.first, after: film.after, skip: (t) => { const s = scenes.find((x) => x.a > t + 1); return s ? film.at(s.a) : null; } });

  function run(o) {
    const { stage, order } = o; const speed = o.speed || (() => 1);
    let piece = order.first(); let C = null; let u = 0; let replay = null; let shown = false; // shown: its goal has been shown again
    let next = null; // { piece, work, C }: what comes after it
    let live = 0; let clock = 0; let hold = 0; let stand = 0; let over = false; let asked = false;
    let wipe = null; // { k 0..1, ready() -> true when what it covers has been changed, changed, team, state: 'closing' | 'covered' | 'opening' }

    const teamOf = (p) => { const e = p && (p.shots || []).find((x) => x.type === 'goal') || (p && (p.shots || p.cards || [])[0]); return (e && e.side) || 'home'; };
    function tell(t, quiet) { if (t > live || quiet) { live = Math.max(live, t); o.onTime(live, quiet); } }
    const prepare = (p, from) => (p ? { piece: p, work: o.start(p, from), C: null } : null);
    function work(n, ms) { if (n && !n.C) n.C = n.work.step(ms); return n && n.C; }
    function put(n) { piece = n.piece; C = n.C; replay = null; shown = false; hold = 0; const p = order.after(piece); next = prepare(p, p && !p.cut ? C : null); }
    // behind the paper: another piece, from its beginning
    function show(n) {
      return () => {
        if (!work(n, COVERED_MS)) return false;
        put(n); u = C.u0; stand = piece.a === 0 ? STAND : 0;
        o.onReplay(false); stage.warm(C);
        tell(C.a + u / 10, true);
        return true;
      };
    }
    const again = () => { replay = C.replays[0]; shown = true; u = replay.from; o.onReplay(true); return true; };
    function finish() { over = true; o.onReplay(false); tell(o.end, true); o.onEnd(); }
    function change(ready, team) { if (!wipe) wipe = { k: 0, ready, team, state: 'closing' }; }
    function skip() {
      const p = order.skip(live, piece); if (!p) { finish(); return; }
      const ready = show(next && next.piece === p ? next : prepare(p, null)); if (wipe) Object.assign(wipe, { ready, changed: false }); else change(ready, teamOf(p));
    }
    const picture = () => { if (C) stage.draw(C, u, { replay, now: clock }); if (wipe) stage.wipe(wipe.k, wipe.team); };

    function guard(fn) {
      if (over) return;
      try { fn(); } catch (err) { over = true; o.onError(err, live); }
    }
    function step(late) {
      let dt = clamp(late, 0, LATE);
      if (wipe) {
        if (wipe.state === 'covered') { wipe.changed = wipe.changed || wipe.ready(); if (wipe.changed && (replay || !o.held || !o.held())) wipe.state = 'opening'; dt = 0; } else {
          wipe.k += dt / WIPE;
          if (wipe.state === 'closing' && wipe.k >= CUT) { wipe.k = CUT; wipe.state = 'covered'; } // (it stands for a frame, then the work is done: no movement stutters)
          if (wipe.k >= 1) { wipe = null; if (asked) { asked = false; skip(); if (over) return; } }
        }
      }
      if (!C || over || dt === 0) return;
      if (!wipe || wipe.state === 'opening') work(next, AHEAD_MS);
      if (stand > 0) { if (!wipe) stand -= dt; return; }
      const to = replay ? replay.to : C.u1;
      u += dt * 10 * (replay ? paceAgain(C.goal, u) : pace(C, u, speed()));
      if (!replay && u >= to && piece.seam && next) { // on without a trace
        const from = C.a; work(next, Infinity); put(next); u -= (C.a - from) * 10;
        tell(C.a + u / 10, false);
        return;
      }
      u = Math.min(to, u);
      if (!replay) tell(C.a + u / 10, false);
      if (over || wipe || u < to - EARLY || (!replay && piece.seam && next)) return;
      if (!shown && C.replays.length) change(again, C.goal.ev.side); else if (next) change(show(next), teamOf(next.piece)); else if (u >= to && (hold += dt) >= HOLD) finish();
    }

    if (piece) wipe = { k: CUT, ready: show(prepare(piece, null)), team: teamOf(piece), state: 'covered' };
    return {
      frame(dt, now) { guard(() => { clock = now; if (!piece) { finish(); return; } step(dt); if (!over) picture(); }); },
      redraw() { guard(picture); },
      next() { guard(() => { if (!wipe || wipe.changed && wipe.state === 'covered') skip(); else if (wipe.state === 'opening') asked = true; }); }, // (while the paper closes it is on its way already)
      stop() { over = true; },
      get over() { return over; },
      get t() { return C ? C.a + u / 10 : 0; },
      get live() { return live; },
      get C() { return C; },
      get u() { return u; },
      get replaying() { return !!replay; },
      get wiping() { return !!wipe; },
    };
  }

  const WINDOW = 40; const SLOW = 21; const PAUSE = 250; // frames; ms between frames (under 48 a second); ms: not slowness, a pause
  function watch(quality, report) {
    let gaps = []; let drawn = 0; let slow = 0; let first = 0; let settled = false;
    return (gap, draw) => {
      if (gap > PAUSE || gap <= 0) return;
      gaps.push(gap); drawn += draw;
      if (gaps.length < WINDOW) return;
      gaps.sort((a, b) => a - b);
      const usual = gaps[WINDOW >> 1]; const worst = gaps[Math.floor(WINDOW * 0.95)];
      report({ fps: Math.round(1000 / usual), low: Math.round(1000 / worst), draw: drawn / WINDOW, scale: quality.scale });
      gaps = []; drawn = 0;
      slow = usual > SLOW ? slow + 1 : 0;
      if (settled || slow < 2) return;
      slow = 0;
      if (!first) first = usual;
      if (quality.lower()) return;
      settled = true;
      if (usual > first * 0.9) quality.best(); // (it was never the resolution)
    };
  }

  // The watch's reports of a whole match, by what was on screen: how many frames a second usually, and in slow moments
  // (the slowest tenth of them), the drawing time, and the lowest resolution.
  function tally() {
    const kinds = {}; let scale = Infinity;
    const at = (list, key, q) => { const l = list.map((x) => x[key]).sort((a, b) => a - b); return l[Math.min(l.length - 1, Math.floor(l.length * q))]; };
    return {
      add(kind, r) { (kinds[kind] = kinds[kind] || []).push(r); scale = Math.min(scale, r.scale); },
      sum() {
        const out = {};
        for (const k of Object.keys(kinds)) out[k] = { fps: at(kinds[k], 'fps', 0.5), low: at(kinds[k], 'low', 0.1), draw: at(kinds[k], 'draw', 0.5) };
        return scale === Infinity ? out : { ...out, scale };
      },
    };
  }

  const api = { run, whole, highlights, watch, tally, pace, PLAY, STRIKE, AFTER };
  if (isNode) module.exports = api;
  else root.Broadcast = api;
})(typeof window !== 'undefined' ? window : globalThis);
