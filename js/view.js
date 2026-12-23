// Broadcast view: the running order. The scenes of a computed match one after another, each goal shown again, paper
// pulled across between them. It knows no page: the match screen (js/match.js) gives it time, and is told what the
// match has reached so that it can announce it.
//
//   const run = Broadcast.run({ stage, scenes, end, prepare, onTime, onReplay, onEnd, onError })
//     scenes, end       Scenes.pick's list; the last moment of the match (s)
//     prepare(scene)    -> C (View.Scene.prepare); called while the picture is covered and still
//     onTime(t, quiet)  the match has reached t: aloud in a scene, quietly between two; never back, not in a replay
//     onReplay(on)      a goal is being shown again / no longer
//     onEnd()           after the last scene;  onError(err, t): the picture failed when the match had reached t
//   run.frame(dt, now)  each frame: real seconds since the last one; now: a clock for the stands and the flags (s)
//   run.next()          on to the next scene          run.redraw()  the same moment again (another canvas size)
//   run.stop()          no more of it                 run.over      it has ended, failed or been stopped
//   run.t               the moment on screen (s), also in a replay;  run.live: the time the match has reached
//   run.C, run.u        the scene on screen and where in it (frames);  run.replaying, run.wiping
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
  const PLAY = 1.5; const STRIKE = 0.75; const AFTER = 1.3;
  const AGAIN = 0.55; const AGAIN_STRIKE = 0.3;
  const WIPE = 0.95; // s
  const EARLY = 4; // frames before a scene's end the paper sets off
  const HOLD = 0.7; // s on the last picture of the match
  const LATE = 0.1; // s: a frame never moves things on by more

  function pace(C, u) { // slower from just before a strike until its outcome
    let slow = 0;
    for (const k of C.shots) slow = Math.max(slow, smooth(k.f0 - 8, k.f0 - 2, u) * (1 - smooth(k.f1 + 1, k.f1 + 6, u)));
    const last = C.shots[C.shots.length - 1];
    return lerp(last && u > last.f1 ? AFTER : PLAY, STRIKE, slow);
  }
  const paceAgain = (g, u) => lerp(AGAIN, AGAIN_STRIKE, smooth(g.f0 - 5, g.f0 - 1, u)) + 0.35 * smooth(g.f1 + 3, g.f1 + 9, u);

  function run(o) {
    const { stage, scenes, prepare } = o;
    let i = -1; let C = null; let u = 0; let replay = null; let live = 0; let clock = 0; let hold = 0; let over = false; let asked = false;
    let wipe = null; // { k 0..1, then, team, state: 'closing' | 'covered' | 'opening' }

    const teamOf = (s) => { const e = s && (s.shots || []).find((x) => x.type === 'goal') || (s && (s.shots || s.cards || [])[0]); return (e && e.side) || 'home'; };
    function tell(t, quiet) { if (t > live || quiet) { live = Math.max(live, t); o.onTime(live, quiet); } }
    function show(k) { // scene k from its beginning
      i = k; C = prepare(scenes[k]); u = 0; replay = null; hold = 0;
      o.onReplay(false); stage.warm(C);
      tell(C.a, true);
    }
    function again() { replay = C.replays[0]; u = replay.from; o.onReplay(true); }
    function finish() { over = true; o.onReplay(false); tell(o.end, true); o.onEnd(); }
    function change(then, team) { if (!wipe) wipe = { k: 0, then, team, state: 'closing' }; }
    function onward() { if (i + 1 < scenes.length) change(() => show(i + 1), teamOf(scenes[i + 1])); else finish(); }
    const picture = () => { if (C) stage.draw(C, u, { replay, now: clock }); if (wipe) stage.wipe(wipe.k, wipe.team); };

    function guard(fn) {
      if (over) return;
      try { fn(); } catch (err) { over = true; o.onError(err, live); }
    }
    function step(late) {
      let dt = clamp(late, 0, LATE);
      if (wipe) {
        if (wipe.state === 'covered') { wipe.state = 'opening'; wipe.then(); dt = 0; } else {
          wipe.k += dt / WIPE;
          if (wipe.state === 'closing' && wipe.k >= CUT) { wipe.k = CUT; wipe.state = 'covered'; } // (it stands for a frame, then the work is done: no movement stutters)
          if (wipe.k >= 1) { wipe = null; if (asked) { asked = false; onward(); if (over) return; } }
        }
      }
      if (!C || over || dt === 0) return;
      const to = replay ? replay.to : C.n - 1;
      u = Math.min(to, u + dt * 10 * (replay ? paceAgain(C.goal, u) : pace(C, u)));
      if (!replay) tell(C.a + u / 10, false);
      if (over || wipe || u < to - EARLY) return;
      if (!replay && C.replays.length) change(again, C.goal.ev.side); else if (i + 1 < scenes.length) onward(); else if (u >= to && (hold += dt) >= HOLD) finish();
    }

    if (scenes.length) wipe = { k: CUT, then: () => show(0), team: teamOf(scenes[0]), state: 'covered' };
    return {
      frame(dt, now) { guard(() => { clock = now; if (!scenes.length) { finish(); return; } step(dt); if (!over) picture(); }); },
      redraw() { guard(picture); },
      next() { guard(() => { if (!wipe) onward(); else if (wipe.state === 'opening') asked = true; }); }, // (while the paper closes it is on its way already)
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

  const api = { run, watch, tally, pace, PLAY, STRIKE, AFTER };
  if (isNode) module.exports = api;
  else root.Broadcast = api;
})(typeof window !== 'undefined' ? window : globalThis);
