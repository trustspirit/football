// How a finished Engine 2 match is cut for the broadcast view. Times are sim seconds on recorded frames (0.1 s).
//   Scenes.pick({ events, end }) -> [{ a, b, shots, cards, from, goal, cut, seam }]   the highlights: every shot and every
//     red card with what led to it; in order, never overlapping, inside 0..end; none goes on from the one before
//     shots   the goal / save / miss events it is for; cards: the red-card fouls
//     from    'open', or the restart it comes from: 'corner', 'freekick', 'penalty', 'throwin'
//     goal    one of its shots went in
//   Scenes.film({ events, track, end }) -> { first(), after(piece), at(t) }   the whole match, in pieces of up to 38 s
//     piece   { a, b, shots, cards, goal, cut, seam, who }; cut: it does not go on from the one before (what lies
//             between is left out: from a goal's celebration to the kick-off, half-time, a long wait for a restart, a
//             substitution); seam: the next one goes on from it without a gap; who: ask who is on the pitch at this time
//     at(t)   the piece that begins at t (or after what is left out there); null after the last one
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Track = isNode ? require('./e2-track.js') : root.E2.Track;
  const LEAD = 8; // s before a shot
  const KICK = 2.2; // ...or before the restart it comes from
  const TAIL = 1.8; // s after it
  const TAIL_LONG = 3.2; // ...after a red card
  const TAIL_GOAL = 4.8; // ...after a goal: it is celebrated
  const JOIN = 2; // scenes this close together are one (a rebound, a scramble)
  const RESTARTS = new Set(['corner', 'freekick', 'penalty', 'throwin']);
  const SHOTS = new Set(['goal', 'save', 'miss']);
  const isRed = (e) => e.type === 'foul' && (e.card === 'red' || e.card === 'second-yellow');
  const r1 = (t) => Math.round(t * 10) / 10;

  function pick({ events, end }) {
    const scenes = [];
    events.forEach((e, i) => {
      const shot = SHOTS.has(e.type);
      if (!shot && !isRed(e)) return;
      const b = Math.min(end, r1(e.t + (e.type === 'goal' ? TAIL_GOAL : shot ? TAIL : TAIL_LONG)));
      let a = Math.max(0, r1(e.t - LEAD));
      let from = 'open';
      for (let k = i - 1; k >= 0 && events[k].t > e.t - LEAD; k--) {
        const o = events[k];
        if (from === 'open' && RESTARTS.has(o.type)) { from = o.type; a = Math.max(a, r1(o.t - KICK)); }
        // (a substitution changes who stands there: start after it)
        if (o.type === 'sub') a = Math.max(a, Math.min(r1(o.t + 0.1), r1(e.t - 0.1)));
      }
      const last = scenes[scenes.length - 1];
      if (last && a <= last.b + JOIN) {
        last.b = Math.max(last.b, b);
        (shot ? last.shots : last.cards).push(e);
        last.goal = last.goal || e.type === 'goal';
      } else scenes.push({ a, b, shots: shot ? [e] : [], cards: shot ? [] : [e], from, goal: e.type === 'goal', cut: true, seam: false });
    });
    return scenes;
  }

  // ---------- the whole match ----------
  const START = ['corner', 'freekick', 'penalty', 'throwin', 'goalkick', 'kickoff'];
  const WHISTLE = ['goal', 'half', 'foul', 'offside'];
  const SOON = 0.9; // s before a restart it has to be back at the latest
  const WAIT = 10; // s the ball may lie dead before some of it is left out (shorter waits are shown, at a quicker pace)
  const PIECE = [18, 30]; // s: a seam is looked for this long after a piece's beginning

  // When the ball was dead: for each restart, since when. It is dead from a goal, a whistle or half-time on; otherwise
  // for as long as nobody has it and it lies still, is off the pitch or is slid to its place by itself (25 m/s,
  // straight there).
  function deadBalls({ events, track }) {
    const { ball, flags } = track; const list = []; let before = 0;
    const held = (f) => { for (let p = 0; p < 22; p++) if (flags[f * 22 + p] & Track.HAS_BALL) return true; return false; };
    const out = (f) => ball[f * 3] < 0 || ball[f * 3] > 10500 || ball[f * 3 + 1] < 0 || ball[f * 3 + 1] > 6800;
    for (const e of events) {
      if (!START.includes(e.type)) continue;
      const kick = Math.min(track.n - 1, Math.round(e.t * 10)); let f = kick;
      const x = ball[kick * 3]; const y = ball[kick * 3 + 1]; let steps = 0; // of the slide seen so far; its last one is a short one
      while (f > before && !held(f - 1)) {
        const g = (f - 1) * 3; const vx = ball[g + 3] - ball[g]; const vy = ball[g + 4] - ball[g + 1]; const v = Math.hypot(vx, vy); // cm a frame
        const dx = x - ball[g]; const dy = y - ball[g + 1]; const slid = vx * dx + vy * dy > 0.985 * v * Math.hypot(dx, dy) && (steps ? Math.abs(v - 250) < 14 : v < 264);
        if (v > 5) { if (!slid && !out(f - 1) && !out(f)) break; steps++; }
        f--;
      }
      for (const w of events) if (WHISTLE.includes(w.type) && w.t * 10 >= before && w.t < e.t + 1e-6) f = Math.min(f, Math.round(w.t * 10));
      list.push({ from: f / 10, kick: kick / 10, type: e.type });
      before = kick;
    }
    return list;
  }

  function film({ events, track, end }) {
    const dead = deadBalls({ events, track }); const shots = events.filter((e) => SHOTS.has(e.type)); const cards = events.filter(isRed);
    // what is left out, in order: { from, to }
    const cuts = [];
    for (const d of dead) {
      const inIt = events.filter((e) => e.t > d.from - 1.5 && e.t <= d.kick + 0.05); const goal = inIt.find((e) => e.type === 'goal'); const half = inIt.find((e) => e.type === 'half');
      const card = inIt.find((e) => e.type === 'foul' && e.card); const sub = inIt.find((e) => e.type === 'sub' && e.t > d.from);
      if (!goal && !half && !sub && d.kick - d.from < WAIT) continue;
      const back = Math.max(d.from, d.kick - (d.type === 'kickoff' ? 1.5 : KICK + 0.2)); // (time to see the restart being taken)
      const seen = goal ? goal.t + TAIL_GOAL : half ? half.t + 1.4 : card ? card.t + (isRed(card) ? TAIL_LONG : 1.8) : d.from + 1.2;
      const stay = sub ? Math.min(seen, sub.t - 0.1) : seen; // (whoever comes on is not there before the paper)
      const from = Math.min(stay, Math.max(back, d.kick - SOON));
      if (d.kick > 1) cuts.push({ from: r1(from), to: r1(Math.max(from, back)) });
    }

    // A moment to change over unseen. The pieces overlap by some seconds when they are drawn (Scene PAD), so a jump or a
    // kick is in both; a keeper's dive takes longer than that to be over.
    const quiet = (t) => {
      const f = Math.round(t * 10);
      if (f + 15 >= track.n || dead.some((d) => t > d.from - 0.8 && t < d.kick + 2.5) || shots.some((e) => t > e.t - 7 && t < e.t + 3)) return false;
      for (let k = Math.max(0, f - 55); k <= f + 14; k++) if ((track.flags[k * 22] | track.flags[k * 22 + 11]) & (Track.DIVE_L | Track.DIVE_R)) return false;
      return true;
    };
    function piece(a, cut) {
      const stop = cuts.find((c) => c.from > a + 0.05); const last = stop ? stop.from : end; let b = last; let seam = false;
      if (last - a > PIECE[1] + 2) {
        // the first quiet moment; or one that keeps clear of dead balls and shots at least; or sooner; or later
        const play = (t) => !dead.some((d) => t > d.from - 0.8 && t < d.kick + 2.5); const clear = (t) => play(t) && !shots.some((e) => t > e.t - 7 && t < e.t + 3);
        const look = (from, to, ok) => { const by = from < to ? 0.2 : -0.2; for (let t = from; by > 0 ? t <= to : t >= to; t += by) if (ok(t)) return r1(t); return 0; };
        const [least, most] = PIECE; const latest = Math.min(a + most + 8, last - 1);
        b = look(a + least, a + most, quiet) || look(a + least, a + most, clear) || look(a + least, a + 8, quiet) || look(a + most, latest, clear) || look(a + least, a + 6, play) || look(a + least, latest, play) || r1(a + most); seam = true;
        if (last - b < 2) { b = last; seam = false; }
      }
      const inside = (e) => e.t > (a > 0 ? a : -1) && e.t <= b + 1e-6; const s = shots.filter(inside);
      // (a man who comes on when it is all but over - the ball dead until the final whistle - is not shown any more)
      const live = dead.find((d) => d.kick >= a - 1e-6); const late = events.find((e) => e.type === 'sub' && e.t > (live ? live.kick : a) + 0.05 && e.t <= b);
      return { a, b, shots: s, cards: cards.filter(inside), goal: s.some((e) => e.type === 'goal'), cut, seam, who: late ? late.t - 0.05 : b };
    }
    const at = (t) => { const c = cuts.find((x) => t >= x.from - 1e-6 && t < x.to); const a = c ? c.to : t; return a < end - 0.5 ? piece(r1(a), true) : null; };
    return {
      first: () => at(0),
      after: (p) => { if (p.seam) return piece(p.b, false); const c = cuts.find((x) => Math.abs(x.from - p.b) < 0.06); return c ? piece(c.to, true) : null; },
      at, cuts,
    };
  }

  const api = { LEAD, KICK, TAIL, TAIL_LONG, JOIN, pick, film, deadBalls };
  if (isNode) module.exports = api;
  else root.Scenes = api;
})(typeof window !== 'undefined' ? window : globalThis);
