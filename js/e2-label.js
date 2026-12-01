// Engine 2 labels: what kind of pass a kick was, and the per-side match stats built from events.
// Pass kinds follow the old engine's names so the log, ratings and stats screens keep working.
// Pitch meters, x 0..105, y 0..68, home attacks +x. Nothing here allocates per call.
(function (root) {
  const W = 105;
  const BOX_DEPTH = W - 16.5; // depth (m from his own goal line) where the opponent's box starts
  const BOX_Y0 = 13.84;
  const BOX_Y1 = 54.16;
  const LONG = 30; // m
  const SWITCH_W = 40; // m across, in the air
  const WING_Y0 = 14;
  const WING_Y1 = 54;
  const FINAL_THIRD = (2 * W) / 3;
  const BYLINE = W - 11; // within 11 m of the byline
  const sideOf = (p) => (p < 11 ? 'home' : 'away');

  // Pitch x of the second-last defender of the side defending against `side` (keeper usually last).
  function secondLast(world, side) {
    const home = side === 'home';
    const lo = home ? 11 : 0;
    let last = home ? -Infinity : Infinity;
    let second = last;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q]) continue;
      const x = world.px[q];
      if (home ? x > last : x < last) { second = last; last = x; } else if (home ? x > second : x < second) second = x;
    }
    return second;
  }

  // kick: { x0, y0, tx, ty, loft, restart } — where it was struck from, the intended target, loft > 0
  // for a lofted ball, restart = 'throw' | 'corner' | 'fkcross' | null.
  function pass(world, from, to, kick) {
    if (kick.restart === 'throw' || kick.restart === 'corner' || kick.restart === 'fkcross') return kick.restart;
    const side = sideOf(from);
    const dir = side === 'home' ? 1 : -1;
    const dx = kick.tx - kick.x0;
    const dy = kick.ty - kick.y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    const air = kick.loft > 0;
    const d0 = side === 'home' ? kick.x0 : W - kick.x0;
    const dT = side === 'home' ? kick.tx : W - kick.tx;
    const inBox = dT >= BOX_DEPTH && kick.ty > BOX_Y0 && kick.ty < BOX_Y1;
    if (world.entry[from].slot.role === 'GK' && (len > LONG || air)) return 'punt';
    if (d0 >= BYLINE && dx * dir < -1 && dT >= W - 22) return 'cutback';
    if (d0 >= FINAL_THIRD && (kick.y0 < WING_Y0 || kick.y0 > WING_Y1) && inBox) return 'cross';
    if (air && Math.abs(dy) >= SWITCH_W) return 'switch';
    if (dx * dir > 0 && (kick.tx - secondLast(world, side)) * dir > 0) return 'through';
    if (len > LONG || air) return 'long';
    return 'short';
  }

  // ---------- scenes recognised after the fact (from where the players really are) ----------
  const MID_Y = 34;
  const CROWD = 8; // m the opposition's outfield mean y is drawn towards the ball's flank
  const SWITCH_MOVE = 30; // m across
  const ONETWO_N = 30; // ticks (3 s)

  // The ball's flank (+1 y > 34, -1 y < 34) when the opposition of `side` has been drawn over to it, else 0.
  function crowd(world, side, y0) {
    const lo = side === 'home' ? 11 : 0;
    let sum = 0; let n = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || world.entry[q].slot.role === 'GK') continue;
      sum += world.py[q]; n++;
    }
    if (!n) return 0;
    const dev = sum / n - MID_Y;
    const s = y0 >= MID_Y ? 1 : -1;
    return dev * s >= CROWD ? s : 0;
  }

  // s = crowd()'s answer when the ball was played: it went 30 m or more across to the far flank.
  function switchPlay(s, y0, y1) {
    return s !== 0 && (y0 - y1) * s >= SWITCH_MOVE && (y1 - MID_Y) * s < 0;
  }

  // The return pass of a one-two: `from` (B) plays it back to `to` (A) within 3 s of A's pass to him
  // (lp: the last completed pass, ax = where A stood playing it, ot = it was itself a return, so a
  // ping-pong chain is not flagged again). A is now ahead of B, at least 5 m further on, and beyond a defender
  // who was ahead of him then and is within 9 m of him across the pitch.
  const ONETWO_GAIN = 5; // m A has progressed (less, and it was a ball laid back and returned, not a wall pass)
  const ONETWO_LAT = 9; // m across, defender to A
  function oneTwo(world, lp, from, to, n) {
    if (lp.ot || lp.from !== to || lp.to !== from || n - lp.n > ONETWO_N || sideOf(from) !== lp.side) return false;
    const dir = lp.side === 'home' ? 1 : -1;
    const lo = lp.side === 'home' ? 11 : 0;
    const x = world.px[to]; const y = world.py[to];
    if ((x - lp.ax) * dir < ONETWO_GAIN || (x - world.px[from]) * dir < 0) return false; // (and not a ball played back)
    for (let q = lo; q < lo + 11; q++) {
      if (!world.on[q] || world.entry[q].slot.role === 'GK') continue;
      if ((world.px[q] - lp.ax) * dir > 0 && (world.px[q] - x) * dir < 0 && Math.abs(world.py[q] - y) <= ONETWO_LAT) return true;
    }
    return false;
  }

  // A take-on on the wing: the man is out on the first or last 14 m of the width.
  function wing(world, p) { return world.py[p] < WING_Y0 || world.py[p] > WING_Y1; }

  // A shot within 3 s of the keeper saving (or the woodwork turning away) one by the same side.
  function rebound(n, saveN, saveSide, side) { return saveN >= 0 && n - saveN <= ONETWO_N && saveSide === side; }

  // Add one event to the stats ({ home, away } of Sim.newStats()). Pass attempts are counted by the
  // engine when the ball is kicked (a pass that runs out of play has no event).
  function tally(stats, ev) {
    const st = stats[ev.side];
    if (!st) return;
    switch (ev.type) {
      case 'pass':
        st.completed++;
        if (ev.switchPlay) st.switches++;
        if (ev.onetwo) { st.oneTwos++; st.oneTwosWon++; }
        break;
      case 'intercept': if (ev.onetwo) st.oneTwos++; break; // side = the side that passed
      case 'goal': st.shots++; st.onTarget++; st.goals++; st.xg += ev.xg; break;
      case 'save': st.shots++; st.onTarget++; st.xg += ev.xg; break;
      case 'miss':
        st.shots++; st.xg += ev.xg;
        if (ev.woodwork) st.woodwork++;
        break;
      case 'dribble': if (ev.takeOn) { st.dribbles++; if (ev.ok) st.dribblesWon++; } break; // take-ons (not every tackle lost)
      case 'corner': st.corners++; break;
      case 'throwin': st.throwins++; break;
      case 'foul': // side = the side that fouled
        st.fouls++;
        if (ev.card === 'yellow' || ev.card === 'second-yellow') st.yellows++;
        if (ev.card === 'red' || ev.card === 'second-yellow') st.reds++;
        break;
      case 'freekick':
        st.freekicks++;
        if (ev.direct) st.fkShots++;
        if (ev.routine) st.fkRoutines++;
        break;
      case 'penalty': st.penalties++; break;
      case 'offside': st.offsides++; break;
      default: break;
    }
  }

  const api = { pass, tally, crowd, switchPlay, oneTwo, wing, rebound };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Label = api; }
})(typeof window !== 'undefined' ? window : globalThis);
