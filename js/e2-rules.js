// Engine 2 rules and duels: out of play, offside, ground/air contests, tackles and fouls, cards,
// shot outcomes and xG. Randomness only through world.rng; nothing here keeps state.
// Pitch meters: x 0..105, y 0..68, home attacks +x. Optional world.referee.strict (default 1) and
// world.tac[side].press (default 'mid') are read when present.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const World = isNode ? require('./e2-world.js') : root.E2.World;

  const W = 105;
  const H = 68;
  const POST_LO = 30.34;
  const POST_HI = 37.66;
  const BAR = 2.44;
  const BALL_R = 0.11;
  const OFFSIDE_TOL = 0.3;
  const STAND_IN = 0.6; // an outfield player in goal keeps at this share of his defending
  const BOX_X = 16.5;
  const BOX_Y0 = 13.84;
  const BOX_Y1 = 54.16;
  const clamp = Sim.clamp;
  // finishing and keeping, tired: only TIRED_SHO of the tiredness Sim.eff takes off shows in a strike
  // or a save (a tired man loses a yard of pace well before his touch in front of goal)
  const effShot = World.effTech;
  // Engine 2's stats, tired: technique - shooting, passing, dribbling and dead balls (fk) - fades as
  // World.effTech (a third of it), the rest - pace, physique, defending - in full (Sim.eff). The
  // keeper's handling in shotOutcome reads his def through effShot too (reduced); only his claims and
  // reach (phy, pace) fade in full. Late in a match the legs and the concentration go before the
  // touch: tired games open up, they do not close down.
  const eff = (e, stat) => (stat === 'sho' || stat === 'pas' || stat === 'dri' || stat === 'fk' ? effShot(e, stat) : Sim.eff(e, stat));
  const sideOf = (p) => (p < 11 ? 'home' : 'away');
  const other = (s) => (s === 'home' ? 'away' : 'home');
  const strictOf = (w) => (w.referee && w.referee.strict != null ? w.referee.strict : 1);
  const pressOf = (w, side) => {
    const k = w.tac && w.tac[side] && w.tac[side].press;
    return k && Sim.PRESS[k] ? k : 'mid';
  };
  // (Task 11 calibration)
  const BLOCK0 = 0.03; const BLOCK1 = 0.07; // a shot is blocked: BLOCK0 + BLOCK1 a defender in the shooting cone
  // xG is the chance a shot (any shot, before it is blocked or goes wide) ends up in the net. On target
  // the chance it goes in is therefore xG over the chance it is on target at all (for a reference
  // finisher, SHO_REF, PLACE_REF), times GOAL_K, plus shooter against keeper...
  const GOAL_K = 1.07; // (0.92 left a mixed field finishing at 0.88 of xG; now about 0.95 on drama)
  const SHO_REF = 82; const PLACE_REF = 0.67; const SPEED_REF = 26.4; // (a reference finisher's placement and pace: Brain.shoot)
  const ON0 = 0.54; const ON_D = 0.012; const ON_Q = 0; // on target: ON0 + ON_Q x xG - ON_D a m past 11 m, + finishing
  const PEN_GOAL = 0.83; // a penalty on target goes in: PEN_GOAL + (sho - keeper) / 140
  const GK_W = 50; const GK_REF = 87; // ...(GK_REF - keeper) / GK_W + (sho - SHO_REF) / SHO_W, plus placement and pace
  // (an elite finisher beats xG by a little, a poor one falls well short of it)
  const SHO_W = 160; const SHO_W_LO = 100;
  const shoEdge = (sho) => (sho - SHO_REF) / (sho < SHO_REF ? SHO_W_LO : SHO_W);
  // from distance the shooter's edge over the keeper counts for less: in full up to LONG_D0 m, down
  // to LONG_MIN of it at LONG_D1 m (not for free kicks: a specialist's dead ball is his own art)
  const LONG_D0 = 16.5; const LONG_D1 = 30; const LONG_MIN = 0.25;
  const FOUL_K = 0.161; // base chance a tackle is a foul
  // (how much the better man's class tells: a tackle, a loose ball on the ground)
  const TACKLE_K = 60; const GROUND_K = 0.2; const GROUND_PAC = 0.4;
  const TACKLE = { won: false, foul: false }; // reused by tackle(): read it immediately

  // null while the ball is in play. side = team that restarts (for a goal: the scorer).
  // With no last touch (ball.last = -1) the restart is neutral: a throw-in goes to the side defending
  // the half the ball left from (x < 52.5: home), byline exits are goal kicks for the defending side.
  function outOfPlay(world) {
    const b = world.ball;
    const x = b.x; const y = b.y;
    const lastSide = b.last >= 0 ? sideOf(b.last) : null;
    if (y < -BALL_R || y > H + BALL_R) {
      // the whole ball is over the touchline
      return { type: 'throwin', side: lastSide ? other(lastSide) : (x < W / 2 ? 'home' : 'away'), x: clamp(x, 0, W), y: y < 0 ? 0 : H, top: y < 34 };
    }
    if (x < -BALL_R || x > W + BALL_R) {
      const right = x > W / 2;
      const defender = right ? 'away' : 'home'; // whose goal line it is
      // where it crossed the line, not where this step left it: a hard shot from close in at an angle
      // goes up to 3 m a tick, and would be judged wide of a post it went inside
      const over = right ? x - (W + BALL_R) : -BALL_R - x;
      const yl = Math.abs(b.vx) > 0.1 ? y - b.vy * (over / Math.abs(b.vx)) : y;
      if (yl >= POST_LO + BALL_R && yl <= POST_HI - BALL_R && b.h + BALL_R <= BAR) {
        return { type: 'goal', side: right ? 'home' : 'away', x: right ? W : 0, y: yl, top: yl < 34 };
      }
      if (lastSide === defender) {
        return { type: 'corner', side: other(defender), x: right ? W : 0, y: y < 34 ? 0 : H, top: y < 34 };
      }
      return { type: 'goalkick', side: defender, x: right ? W - 5.5 : 5.5, y: 34, top: y < 34 };
    }
    return null;
  }

  // Pitch x of the offside line for the side attacking: second-last opponent, ball or halfway line,
  // whichever is furthest up the pitch.
  function offsideLine(world, attSide) {
    const { px, on, ball } = world;
    const home = attSide === 'home';
    const lo = home ? 11 : 0; // opponents' pids
    let last = home ? -Infinity : Infinity;
    let second = last;
    for (let p = lo; p < lo + 11; p++) {
      if (!on[p]) continue;
      const x = px[p];
      if (home ? x > last : x < last) { second = last; last = x; } else if (home ? x > second : x < second) second = x;
    }
    return home ? Math.max(second, ball.x, W / 2) : Math.min(second, ball.x, W / 2);
  }

  // At the moment of the pass: receiver beyond the line (by 0.3 m) in the opposition half.
  function isOffside(world, passerPid, receiverPid, restart) {
    if (restart || passerPid === receiverPid) return false;
    const side = sideOf(passerPid);
    const x = world.px[receiverPid];
    const line = offsideLine(world, side);
    if (side === 'home') return x > W / 2 && x > world.ball.x && x > line + OFFSIDE_TOL;
    return x < W / 2 && x < world.ball.x && x < line - OFFSIDE_TOL;
  }

  // Who gets to the ball: ground = arrival time plus dribbling/defending, air = physique
  // (keepers add a bonus inside their own box). Returns the winning pid, -1 for an empty list.
  function contest(world, pids, kind) {
    const b = world.ball;
    const air = kind === 'air';
    let best = -1; let bestS = -Infinity;
    for (let i = 0; i < pids.length; i++) {
      const p = pids[i];
      const e = world.entry[p];
      const dx = world.px[p] - b.x; const dy = world.py[p] - b.y;
      let s;
      if (air) {
        s = eff(e, 'phy') * 0.3 - Math.sqrt(dx * dx + dy * dy) * 0.8 + (world.rng() - 0.5) * 26.7;
        if (e.slot.role === 'GK') {
          const x = sideOf(p) === 'home' ? world.px[p] : W - world.px[p];
          if (x < BOX_X && world.py[p] > BOX_Y0 && world.py[p] < BOX_Y1) s += 6;
        }
      } else {
        const t = Math.sqrt(dx * dx + dy * dy) / Math.max(1, World.topSpeed(world, p));
        s = (eff(e, 'dri') + eff(e, 'def')) * GROUND_K + (eff(e, 'pac') - 75) * GROUND_PAC - t * 8 + (world.rng() - 0.5) * 6; // (first to it: a quick man nicks it)
      }
      if (s > bestS) { bestS = s; best = p; }
    }
    return best;
  }

  // The defender goes for the ball at the attacker's feet. Returns a shared object: read it immediately.
  function tackle(world, defPid, attPid) {
    const d = world.entry[defPid]; const a = world.entry[attPid];
    const pWin = clamp(0.48 + (eff(d, 'def') - eff(a, 'dri')) / TACKLE_K + (eff(d, 'pac') - eff(a, 'pac')) / 250, 0.15, 0.85);
    return resolve(world, defPid, attPid, pWin);
  }

  // A take-on: the chance the man on the ball gets past the defender he runs at (dribbling against
  // defending, and a little pace). One duel decides it, so it is softer than a run of tackles: a poor
  // dribbler still beats one man in four, a fine one more than half.
  const BEAT0 = 0.45; const BEAT_K = 90; const BEAT_PAC = 150;
  function beatP(world, attPid, defPid) {
    const a = world.entry[attPid]; const d = world.entry[defPid];
    return clamp(BEAT0 + (eff(a, 'dri') - eff(d, 'def')) / BEAT_K + (eff(a, 'pac') - eff(d, 'pac')) / BEAT_PAC, 0.15, 0.75); // (past him for speed on the outside)
  }
  // The duel of a take-on: TACKLE.won = the defender won it, TACKLE.foul = he fouled.
  function duel(world, defPid, attPid) {
    return resolve(world, defPid, attPid, 1 - beatP(world, attPid, defPid), DUEL_FOUL);
  }

  // (in a take-on the defender stands his ground more than he lunges: DUEL_FOUL of the fouls)
  const DUEL_FOUL = 0.65;
  function resolve(world, defPid, attPid, pWin, foulK = 1) {
    const def = eff(world.entry[defPid], 'def');
    // approach angle: from behind (dot < 0 against the attacker's facing) is most dangerous
    const rx = world.px[defPid] - world.px[attPid];
    const ry = world.py[defPid] - world.py[attPid];
    const rl = Math.sqrt(rx * rx + ry * ry) || 1;
    const dot = (rx * world.fx[attPid] + ry * world.fy[attPid]) / rl; // 1 in front .. -1 behind
    const angle = dot < -0.3 ? 2 : dot < 0.5 ? 1.2 : 0.65;
    const press = Sim.PRESS[pressOf(world, sideOf(defPid))].foul;
    const pFoul = clamp(FOUL_K * foulK * angle * press * (0.7 + 0.3 * strictOf(world)) * (1.25 - def / 200), 0, 0.5);
    const foul = world.rng() < pFoul;
    const won = !foul && world.rng() < pWin;
    TACKLE.won = won; TACKLE.foul = foul;
    return TACKLE;
  }

  // x = pitch x of the foul; booked = fouler already has a yellow.
  function card(world, foulerPid, x, booked) {
    const strict = strictOf(world);
    const fouledHome = sideOf(foulerPid) === 'away';
    const depth = fouledHome ? x : W - x;
    // (a strict referee reaches for his pocket more than in proportion: strict^1.3)
    const yellowP = (0.14 + (depth >= 0.7 * W ? 0.05 : 0)) * Math.pow(strict, 1.3) * (booked ? 0.3 : 1);
    const redP = 0.003 * strict;
    const r = world.rng();
    if (r < redP) return 'red';
    if (r < redP + yellowP) return booked ? 'second-yellow' : 'yellow';
    return null;
  }

  // Chance of a shot becoming a goal from (x, y) with the given number of blockers in the way.
  // Logistic on the angle the posts span and the distance, to the nearer goal.
  // A header (head true) is worth HEAD_XG of a shot with the foot from the same place.
  const HEAD_XG = 0.5;
  function xg(x, y, blockers, head) {
    const gx = x > W / 2 ? W : 0;
    const dx = Math.abs(gx - x);
    const l = POST_LO - y; const r = POST_HI - y;
    const dist = Math.sqrt(dx * dx + (y - 34) * (y - 34));
    const theta = Math.abs(Math.atan2(dx * (r - l), dx * dx + l * r));
    const z = -2.74 + 2.233 * theta - 0.05 * dist;
    return (1 / (1 + Math.exp(-z))) * Math.pow(0.85, blockers || 0) * (head ? HEAD_XG : 1);
  }

  // The chance a shot not blocked is on target: from close in and with a clear sight of goal more often.
  const RUSH_ON = 0.2;
  function onTargetP(q, dist, sho, placement, kind) {
    return clamp(ON0 + ON_Q * q - ON_D * (dist - 11) + (sho - SHO_REF) / (sho < SHO_REF ? 150 : 400) - placement * 0.08 - (kind === 'freekick' ? 0.12 : 0), 0.15, 0.9);
  }

  // shot: x, y = where it was struck, speed in m/s, placement 0 (central, weak) .. 1 (into the corner).
  // Optional: shot.skill (replaces the shooter's sho: free-kick and penalty takers mix in fk) and
  // shot.kind 'penalty' (from the spot, as the old engine: ~78 % scored) or 'freekick' (over a wall);
  // shot.hard: an overhead kick.
  // An outfield player in goal (entry.roleOverride 'GK') keeps goal at STAND_IN of his def.
  function shotOutcome(world, shooterPid, gkPid, shot) {
    const rng = world.rng;
    const placement = shot.placement == null ? 0.5 : shot.placement;
    const speed = shot.speed == null ? 25 : shot.speed;
    const sho = shot.skill != null ? shot.skill : effShot(world.entry[shooterPid], 'sho');
    const ge = gkPid >= 0 ? world.entry[gkPid] : null;
    const gk = ge ? effShot(ge, 'def') * (ge.roleOverride === 'GK' ? STAND_IN : 1) : 20;
    const out = { onTarget: false, goal: false, save: false, caught: false, woodwork: false, deflected: false };
    if (shot.kind === 'penalty') {
      if (rng() >= clamp(0.93 + (sho - 80) / 250, 0.85, 0.97)) { out.woodwork = rng() < 0.25; return out; }
      out.onTarget = true;
      if (rng() < clamp(PEN_GOAL + (sho - gk) / 140, 0.7, 0.95)) { out.goal = true; return out; }
      if (rng() < 0.4) out.caught = true; else out.save = true;
      return out;
    }
    const head = shot.kind === 'header' || shot.hard === true;
    const q = xg(shot.x, shot.y, 0, head);
    const gx = shot.x > W / 2 ? W : 0;
    const dist = Math.sqrt((gx - shot.x) * (gx - shot.x) + (shot.y - 34) * (shot.y - 34));
    // blocked on its way: more likely through a crowd (shot.blockers: outfield men in the cone)
    // (shot.blockP: from where the men in the way stand, Play.doShot)
    const pBlock = shot.blockP != null ? clamp(shot.blockP, 0, 0.55) : shot.blockers == null ? 0.06 : clamp(BLOCK0 + BLOCK1 * shot.blockers, 0, 0.3);
    if (rng() < pBlock) { out.deflected = true; return out; }
    // (snatched, with a man on him: skewed wide or over more often, RUSH_ON less on target at worst;
    // the reference reach below is an unhurried shot's, so these chances come out under their xG)
    const pOn = Math.max(0.1, onTargetP(q, dist, sho, placement, shot.kind) - RUSH_ON * (shot.rush || 0));
    if (rng() >= pOn) { out.woodwork = rng() < 0.035; return out; }
    if (rng() < 0.012) { out.woodwork = true; return out; } // post or bar: not on target
    out.onTarget = true;
    const edge = shot.kind === 'freekick' ? 1 : clamp((LONG_D1 - dist) / (LONG_D1 - LONG_D0), LONG_MIN, 1);
    // (xG, with the men in the way, as the shot's reported xG: over the reference chance of getting
    // this far, so that goals follow xG)
    const qb = xg(shot.x, shot.y, shot.blockers || 0, head);
    const reach = (1 - pBlock) * onTargetP(q, dist, SHO_REF, PLACE_REF, shot.kind) * 0.97;
    const pGoal = clamp((qb / reach) * GOAL_K + (shoEdge(sho) + (GK_REF - gk) / GK_W) * edge + (placement - PLACE_REF) * 0.18 + (speed - SPEED_REF) / 400, 0.03, 0.95);
    if (rng() < pGoal) { out.goal = true; return out; }
    const pCatch = clamp(0.75 - 0.4 * placement - (speed - 20) / 60 + (gk - 70) / 200, 0.1, 0.85);
    if (rng() < pCatch) out.caught = true; else out.save = true;
    return out;
  }

  // How high a shot was where it ended (m). For drawing only: a shot at goal is decided on the ground plan.
  // A hash of the match's seed and the shot's number, not a draw from world.rng, so matches stay as they are.
  const HEIGHT = { goal: [0.15, 2.15], save: [0.15, 2.15], wide: [0.1, 2.6], block: [0.15, 1.1], post: [0.2, 2.2], bar: [BAR, BAR] };
  function shotHeight(seed, n, outcome) {
    let h = Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(n + 1, 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    const r = ((h ^ (h >>> 15)) >>> 0) / 4294967296;
    const [lo, hi] = HEIGHT[outcome];
    return Math.round((lo + (hi - lo) * Math.pow(r, 1.4)) * 100) / 100; // (more low ones than high)
  }

  const api = { shotHeight, OFFSIDE_TOL, outOfPlay, offsideLine, isOffside, contest, tackle, beatP, duel, card, xg, shotOutcome, effShot, eff };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Rules = api; }
})(typeof window !== 'undefined' ? window : globalThis);
