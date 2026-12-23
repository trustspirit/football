// The scenes a finished Engine 2 match is shown in: every shot and every red card, with what led to it.
//   Scenes.pick({ events, end }) -> [{ a, b, shots, cards, from, goal }]
//     a, b    sim seconds on recorded frames (0.1 s); in order, never overlapping, inside 0..end
//     shots   the goal / save / miss events it is for; cards: the red-card fouls
//     from    'open', or the restart it comes from: 'corner', 'freekick', 'penalty', 'throwin'
//     goal    one of its shots went in
(function (root) {
  const LEAD = 8; // s before a shot
  const KICK = 2.2; // ...or before the restart it comes from
  const TAIL = 1.8; // s after it
  const TAIL_LONG = 3.2; // ...after a goal or a red card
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
      const b = Math.min(end, r1(e.t + (e.type === 'goal' || !shot ? TAIL_LONG : TAIL)));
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
      } else scenes.push({ a, b, shots: shot ? [e] : [], cards: shot ? [] : [e], from, goal: e.type === 'goal' });
    });
    return scenes;
  }

  const api = { LEAD, KICK, TAIL, TAIL_LONG, JOIN, pick };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Scenes = api;
})(typeof window !== 'undefined' ? window : globalThis);
