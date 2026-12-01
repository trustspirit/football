// Engine 2 referee: fouls (given where the tackle happened), cards, offside calls and sending-offs.
// A sent-off player walks to the nearest touchline (not in play any more: world.on = 0, the track
// writes him with the LEAVING flag) and is then OFF; a keeper sent off is replaced in goal by the
// defender strongest in the air (entry.roleOverride = 'GK'). Works on the engine's match state M:
// events go out through M.emit, restarts through M.restart(type, side, x, y) (engine.js).
// Randomness only through world.rng.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const World = isNode ? require('./e2-world.js') : root.E2.World;
  const Rules = isNode ? require('./e2-rules.js') : root.E2.Rules;

  const W = 105;
  const H = 68;
  const BOX_X = 16.5;
  const BOX_Y0 = 13.84;
  const BOX_Y1 = 54.16;
  // Of the challenges in his own box that Rules.tackle calls fouls, the share the referee gives as a
  // penalty (the rest: the defender pulls out / it is waved on). A tackle in the box is made with
  // more care than one in midfield; Task 11 calibrates it (penalties 0.1-0.3 a match).
  const BOX_FOUL = 0.065;
  const DOWN_T = 12; // ticks the fouled man stays down
  const WALK = 0.2; // m per tick a sent-off player walks off (2 m/s)
  const clamp = Sim.clamp;
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const idxOf = (p) => (p < 11 ? p : p - 11);
  const other = (s) => (s === 'home' ? 'away' : 'home');

  // in `side`'s own penalty box
  function inOwnBox(side, x, y) {
    const d = side === 'home' ? x : W - x;
    return d < BOX_X && y > BOX_Y0 && y < BOX_Y1;
  }

  // Fouler f brought down v (the man on the ball). Returns true when the foul is given (play stops:
  // a penalty or a free kick from the spot). forced: a straight red, always given (test hook).
  function foul(M, f, v, forced) {
    const w = M.world; const b = w.ball;
    const fside = sideOf(f); const vside = sideOf(v);
    const x = clamp(b.x, 1, W - 1); const y = clamp(b.y, 1, H - 1);
    const pen = inOwnBox(fside, x, y);
    if (pen && !forced && w.rng() >= BOX_FOUL) return false;
    const card = forced ? 'red' : Rules.card(w, f, x, M.booked[f] === 1);
    M.emit({
      type: 'foul', side: fside, by: idxOf(f), on: idxOf(v), victimSide: vside, card,
      x: Math.round(World.frameD(vside, x)), y: Math.round(World.frameW(vside, y)),
    });
    M.downN[v] = DOWN_T;
    if (card === 'yellow') M.booked[f] = 1;
    else if (card) sendOff(M, f);
    M.fk.indirect = false;
    if (pen) M.restart('penalty', vside, x, y);
    else M.restart('freekick', vside, x, y);
    return true;
  }

  // q took a pass he was offside for when it was played: indirect free kick where he stood then.
  function offside(M, q) {
    const side = sideOf(q);
    M.emit({ type: 'offside', side, from: idxOf(M.offFrom), to: idxOf(q), kind: M.offKind });
    M.fk.indirect = true;
    M.restart('freekick', other(side), clamp(M.OFFX[q], 1, W - 1), clamp(M.OFFY[q], 1, H - 1));
  }

  function sendOff(M, p) {
    const w = M.world; const b = w.ball;
    const side = sideOf(p);
    const wasKeeper = w.entry[p].slot.role === 'GK';
    if (b.owner === p) b.owner = -1;
    w.on[p] = 0;
    w.vx[p] = 0; w.vy[p] = 0;
    M.ghost[p] = 1;
    M.ghostY[p] = w.py[p] < H / 2 ? -1.5 : H + 1.5;
    M.booked[p] = 0;
    M.sentOff[side].push(idxOf(p));
    w.brain.run[p] = 0;
    if (w.brain.markOf && w.brain.markOf[p] >= 0) { // (his man is free for another to take)
      const q = w.brain.markOf[p];
      if (w.brain.markBy[q] === p) w.brain.markBy[q] = -1;
      w.brain.markOf[p] = -1;
    }
    if (wasKeeper) standIn(M, side);
  }

  // The keeper is off: the defender strongest in the air (any outfield player if no defender is left)
  // goes in goal. His entry is copied with the keeper's role, so everything that asks for the keeper
  // (the brain, saves, handling in the box) finds him.
  function standIn(M, side) {
    const w = M.world; const lo = side === 'home' ? 0 : 11;
    let best = -1; let bv = -Infinity;
    for (let pass = 0; pass < 2 && best < 0; pass++) {
      for (let p = lo; p < lo + 11; p++) {
        if (!w.on[p]) continue;
        const e = w.entry[p];
        if (e.slot.role === 'GK' || (pass === 0 && e.slot.role !== 'DEF')) continue;
        const v = e.player.phy ?? 70;
        if (v > bv) { bv = v; best = p; }
      }
    }
    if (best < 0) return;
    const e = w.entry[best];
    w.entry[best] = { ...e, slot: { ...e.slot, role: 'GK' }, roleOverride: 'GK' };
    w.brain.run[best] = 0;
    w.brain.nextOff[best] = w.t;
  }

  // Sent-off players walking off (after the players' step): straight to the touchline, then OFF.
  function ghostTick(M) {
    const w = M.world;
    for (let p = 0; p < 22; p++) {
      if (!M.ghost[p]) continue;
      const dy = M.ghostY[p] - w.py[p];
      if (Math.abs(dy) <= WALK) { M.ghost[p] = 0; continue; }
      w.py[p] += dy > 0 ? WALK : -WALK;
    }
  }

  // Test hook (opts.forceRed = { pid, t }): from sim time t, the first time an opponent has the ball
  // in open play, pid fouls him and is shown a straight red.
  function forceRedTick(M) {
    const w = M.world; const b = w.ball; const fr = M.forceRed;
    if (w.t < fr.t || !w.on[fr.pid] || b.owner < 0 || sideOf(b.owner) === sideOf(fr.pid) || M.sh.on) return;
    M.forceRed = null;
    foul(M, fr.pid, b.owner, true);
  }

  const api = { BOX_FOUL, foul, offside, sendOff, ghostTick, forceRedTick, inOwnBox };
  if (isNode) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Referee = api; }
})(typeof window !== 'undefined' ? window : globalThis);
