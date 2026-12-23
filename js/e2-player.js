// Engine 2 player: runs an Engine 2 match a little ahead of what the match screen shows.
//
//   const p = E2.Player.create({ Engine, Track, home, away, seed, tactics, opts, now })
//   each frame: p.pump()     compute ahead (at most BUDGET_MS of work, up to AHEAD_S of sim time ahead)
//               p.play(dt)   move the play position on by dt sim seconds (never past what is computed)
//               p.due(fn)    fn(ev) for each event whose time t has been reached, in order, once
//               p.sample()   positions at the play position (caller-owned buffers, no allocation)
//   p.skip(ms)   compute on towards the end for at most ms of work (default SKIP_MS), the play
//                position following; true once the match is done (skip: one call per frame)
//   p.compute(ms) compute on for at most ms of work without moving the play position; true once the match is done
//   p.seek(t)    move the play position to t (never back, never past what is computed): due() then hands out
//                the events in between
//   p.over       the match is over and every event has been handed out
//   p.result()   the result object (when the match is done)
//   p.dispose()  let go of the match and its track (leaving, replaying, after the result)
//
// No DOM here: js/match.js draws the samples and announces the events.
(function (root) {
  const BUDGET_MS = 8; // computation per frame
  const AHEAD_S = 6; // sim seconds computed ahead of the play position
  const STEP_S = 0.3; // sim seconds per advance() call (the budget is checked between calls)
  const DT = 0.1; // track frame interval (Engine 2 tick)
  const SKIP_MS = 24; // computation per frame while skipping (the screen shows it is computing)
  const SKIP_STEP_S = 1; // sim seconds per advance() call while skipping

  function create(o) {
    const Track = o.Track;
    const now = o.now || (() => Date.now());
    let match = o.Engine.create(o.home, o.away, o.seed >>> 0, o.tactics || {}, o.opts || {});
    let track = match.track;
    const buf = { pos: new Float32Array(44), ball: new Float32Array(3), ref: new Float32Array(2), flags: new Uint8Array(22) };
    let t = 0;
    let next = 0;
    const stats = { maxPumpMs: 0, pumps: 0, lastPumpMs: 0 };

    const P = {
      buf, stats,
      get match() { return match; },
      get track() { return track; },
      get t() { return t; },
      get announced() { return next; },
      get over() { return !!match && match.done && next >= match.events.length; },

      pump() {
        if (!match || match.done) return 0;
        const target = t + AHEAD_S;
        const start = now();
        let spent = 0;
        while (!match.done) {
          const until = Math.min(target, match.t + STEP_S);
          if (until < match.t + DT - 1e-9) break; // less than a tick to go: far enough ahead
          match.advance(until);
          spent = now() - start;
          if (spent >= BUDGET_MS) break;
        }
        stats.pumps++;
        stats.lastPumpMs = spent;
        if (spent > stats.maxPumpMs) stats.maxPumpMs = spent;
        return spent;
      },

      play(dt) {
        if (!match) return t;
        if (dt > 0) t = Math.min(t + dt, match.t);
        return t;
      },

      due(fn) {
        while (match && next < match.events.length && match.events[next].t <= t) {
          const ev = match.events[next++];
          fn(ev);
        }
      },

      sample(at) {
        if (track) Track.sample(track, at === undefined ? t : at, buf);
        return buf;
      },

      skip(ms) {
        if (!match) return true;
        const budget = ms === undefined ? SKIP_MS : ms;
        const start = now();
        while (!match.done) {
          match.advance(match.t + SKIP_STEP_S);
          if (now() - start >= budget) break;
        }
        t = match.t;
        return match.done;
      },

      compute(ms) {
        if (!match) return true;
        const start = now();
        while (!match.done) {
          match.advance(match.t + SKIP_STEP_S);
          if (now() - start >= ms) break;
        }
        return match.done;
      },

      seek(to) {
        if (match && to > t) t = Math.min(to, match.t);
        return t;
      },

      result() { return match ? match.result() : null; },

      dispose() {
        match = null;
        track = null;
      },
    };
    return P;
  }

  const api = { BUDGET_MS, AHEAD_S, STEP_S, SKIP_MS, SKIP_STEP_S, create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Player = api; }
})(typeof window !== 'undefined' ? window : globalThis);
