// Engine 2 stamina and substitutions (the stamina option), as the old engine (sim.js tire / trySubs):
// energy runs down by game minute (GK 0.12, outfield 0.2..0.56 by physique, x1.2 high press,
// x0.85 low), +10 at half-time. From the 58th minute, at a dead ball, the most tired outfield player
// under 78 (not the man taking the restart) may come off for a bench player of the same position
// (at most 5). He walks to the nearest touchline and the substitute comes on there, in his pid slot.
// Works on the engine's match state M; randomness only through world.rng.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const World = isNode ? require('./e2-world.js') : root.E2.World;
  const Play = isNode ? require('./e2-play.js') : root.E2.Play;

  const H = 68;
  const SUB_FROM = 58; // minute
  const TIRED = 78; // energy
  const MAX_SUBS = 5;
  // Chance per dead ball that a side makes its change when someone is tired (the old engine: 6 % a
  // move, about 3 moves a minute; Engine 2 has a dead ball about every 1.5 minutes).
  const SUB_P = 0.3;
  const WALK_OFF = 0.55; // share of top speed he walks off at
  // he leaves by the touchline, but not by the corner flag (a corner is taken there): at least
  // EXIT_X m in from the goal line; and after WALK_MAX ticks the change is made wherever he is
  const EXIT_X = 12; const WALK_MAX = 250; const W = 105;
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const idxOf = (p) => (p < 11 ? p : p - 11);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const pressMul = (tac) => (tac.press === 'high' ? 1.2 : tac.press === 'low' ? 0.85 : 1);

  // Without the stamina option, a milder fade for everyone: from FADE_FROM minutes on the pitch
  // (first-half stoppage time counts, so about 52' of the clock), FADE slower by his 90th minute for
  // an average man, times the work he has done (m run above HI_V of his own top speed a minute,
  // against WORK_REF: 0.6..1.4) and his physique (1.2 at phy 50 down to 0.8): 3-8.4 %, about 4-5 %
  // for most. With stamina on, the energy model below (through Sim.eff) and no fade on top.
  const FADE = 0.05; const FADE_FROM = 55; const HI_V = 0.75; const WORK_REF = 12;
  function fadeTick(w, dm, dt) {
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      w.mins[p] += dm;
      const v2 = w.vx[p] * w.vx[p] + w.vy[p] * w.vy[p];
      const hi = (HI_V * World.topSpeed(w, p)) / w.fade[p]; // (of his fresh top speed)
      if (v2 > hi * hi) w.work[p] += Math.sqrt(v2) * dt;
      const late = (w.mins[p] - FADE_FROM) / (90 - FADE_FROM);
      if (late <= 0) continue;
      const e = w.entry[p];
      const load = clamp(w.work[p] / (w.mins[p] * WORK_REF), 0.6, 1.4);
      const phy = clamp(1.2 - ((e.player.phy ?? 70) - 70) / 100, 0.8, 1.2);
      w.fade[p] = 1 - FADE * (late < 1 ? late : 1) * load * phy;
    }
  }

  // One tick of play: dm game minutes of tiredness for everyone on the pitch.
  function tire(M, dm, dt) {
    const w = M.world;
    if (!w.stamina) { fadeTick(w, dm, dt); return; }
    const mh = pressMul(w.tac.home) * dm; const ma = pressMul(w.tac.away) * dm;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      const e = w.entry[p];
      const rate = e.slot.role === 'GK' ? 0.12 : Math.max(0.2, 0.56 - ((e.player.phy ?? 70) - 70) / 300);
      const v = e.energy - rate * (p < 11 ? mh : ma);
      e.energy = v > 0 ? v : 0;
    }
  }

  function halfTime(M) {
    const w = M.world;
    if (!w.stamina) return;
    for (let p = 0; p < 22; p++) if (w.on[p]) w.entry[p].energy = Math.min(100, w.entry[p].energy + 10);
  }

  // At a dead ball from the 58th minute: each side may start a change. busy(p): has a role in the
  // restart (taker, box, wall...) and stays on for it.
  function trySubs(M, minute, busy) {
    const w = M.world;
    if (!w.stamina || minute < SUB_FROM) return;
    for (let si = 0; si < 2; si++) {
      const side = si === 0 ? 'home' : 'away';
      const bench = M.bench[side];
      if (M.subP[si] >= 0 || !bench.length || M.subs[side] >= MAX_SUBS) continue;
      const lo = si * 11;
      let tired = -1; let te = TIRED;
      for (let p = lo; p < lo + 11; p++) {
        if (!w.on[p] || busy(p)) continue;
        const e = w.entry[p];
        if (e.slot.role === 'GK' || !(e.energy < te)) continue;
        te = e.energy; tired = p;
      }
      if (tired < 0 || w.rng() > SUB_P) continue;
      // a bench player of his position, else any outfield one
      const role = w.entry[tired].slot.role;
      let bi = -1;
      for (let k = 0; k < bench.length && bi < 0; k++) if (bench[k].pos === role) bi = k;
      for (let k = 0; k < bench.length && bi < 0; k++) if (bench[k].pos !== 'GK') bi = k;
      if (bi < 0) continue;
      M.subP[si] = tired; M.subIn[si] = bench.splice(bi, 1)[0]; M.subN[si] = M.n;
    }
  }

  const pending = (M) => M.subP[0] >= 0 || M.subP[1] >= 0;
  const leaving = (M, p) => M.subP[0] === p || M.subP[1] === p;

  // The player coming off walks to the nearest touchline; there the substitute takes his place.
  function walkOff(M, p) {
    const w = M.world; const si = p < 11 ? 0 : 1;
    const ey = w.py[p] < H / 2 ? 0.5 : H - 0.5;
    const ex = Math.min(Math.max(w.px[p], EXIT_X), W - EXIT_X);
    if (Math.abs(w.py[p] - ey) < 1 || M.n - M.subN[si] > WALK_MAX) { change(M, si); return; } // (always at the touchline)
    Play.steerTo(M, p, ex, ey, World.topSpeed(w, p) * WALK_OFF);
  }

  // a man leaving gives up his mark (Brain.defend)
  function releaseMark(br, p) {
    if (!br.markOf) return;
    const q = br.markOf[p];
    if (q >= 0 && br.markBy[q] === p) br.markBy[q] = -1;
    br.markOf[p] = -1;
  }

  function change(M, si) {
    const w = M.world; const p = M.subP[si]; const inP = M.subIn[si];
    const side = sideOf(p);
    const old = w.entry[p];
    w.entry[p] = { player: inP, slot: old.slot, form: w.formOf(inP.id), energy: 100, focus: old.focus };
    w.mins[p] = 0; w.work[p] = 0; w.fade[p] = 1;
    M.subP[si] = -1; M.subIn[si] = null;
    M.subs[side]++;
    M.booked[p] = 0; // the booking leaves with the player
    w.brain.run[p] = 0; w.brain.nextOff[p] = w.t;
    releaseMark(w.brain, p);
    World.place(w, p, w.px[p], w.py[p]); // he starts from a standstill where the other went off
    M.emit({ type: 'sub', side, i: idxOf(p), out: old.player.id, in: inP.id });
  }

  const api = { tire, halfTime, trySubs, pending, leaving, walkOff, releaseMark };
  if (isNode) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Squad = api; }
})(typeof window !== 'undefined' ? window : globalThis);
