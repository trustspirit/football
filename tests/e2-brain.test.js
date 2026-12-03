// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Sim = require('../js/sim.js');
const Shape = require('../js/shape.js');
const World = require('../js/e2-world.js');
const Rules = require('../js/e2-rules.js');
const Brain = require('../js/e2-brain.js');

const P = global.PLAYER_BY_ID;
const lineup = (formation, ids) => global.FORMATIONS[formation].map((slot, i) => ({ player: P[ids[i]], slot }));
const home = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const away = lineup('4-4-2', ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
const DT = 0.1;
const N = 500;

// A world with only the keepers (at their goals) and the listed players on: [pid, x, y].
function scene(cast, opts = {}) {
  const w = World.create({ home: { lineup: home, bench: [] }, away: { lineup: away, bench: [] }, seed: opts.seed || 7 });
  w.tac = { home: { ...Sim.TACTIC_DEFAULT, ...opts.home }, away: { ...Sim.TACTIC_DEFAULT, ...opts.away } };
  w.on.fill(0);
  w.on[0] = 1; w.on[11] = 1;
  World.place(w, 0, 3, 34);
  World.place(w, 11, 102, 34);
  for (const [p, x, y] of cast) { w.on[p] = 1; World.place(w, p, x, y); }
  for (let p = 0; p < 22; p++) w.entry[p].form = 1;
  Brain.init(w);
  return w;
}
const setStat = (w, p, stats) => { w.entry[p].player = { ...w.entry[p].player, pos: w.entry[p].slot.role, ...stats }; };
function giveBall(w, p) {
  Object.assign(w.ball, { owner: p, last: p, h: 0, vh: 0, live: true });
  w.poss = w.sideOf(p);
  World.place(w, p, w.px[p], w.py[p]);
}
// Share of N on-ball decisions for which pick(out) is true.
function share(w, p, pick) {
  const out = {};
  let n = 0;
  for (let i = 0; i < N; i++) if (pick(Brain.onBall(w, p, out))) n++;
  return n / N;
}
// Opponents of `side` as arrays, for measuring pass safety the way the brain does.
function safetyTo(w, fromX, fromY, p) {
  const opp = w.sideOf(p) === 'home' ? 11 : 0;
  const dx = []; const dy = []; const ds = [];
  for (let q = opp; q < opp + 11; q++) if (w.on[q]) { dx.push(w.px[q]); dy.push(w.py[q]); ds.push(World.topSpeed(w, q)); }
  return Shape.passSafetyXY(fromX, fromY, w.px[p], w.py[p], dx, dy, ds, dx.length, false);
}

// Carrier 6 at the centre circle; A (5) with a defender standing in the lane, B (7) free, both as far forward.
function freeManScene(pas) {
  const w = scene([[6, 50, 34], [5, 66, 22], [13, 58, 28], [7, 66, 46], [12, 88, 25], [14, 88, 43]]);
  setStat(w, 6, { pas });
  giveBall(w, 6);
  return w;
}

test('he passes to the free man, not into the man standing in the lane', () => {
  const sharp = share(freeManScene(85), 6, (o) => o.action === 'pass' && o.to === 7);
  const plain = share(freeManScene(55), 6, (o) => o.action === 'pass' && o.to === 7);
  assert.ok(sharp > 0.8, `pas 85: free man ${sharp}`);
  assert.ok(plain > 0.5 && plain < sharp, `pas 55: free man ${plain} (85: ${sharp})`);
});

// Two options: B (7) free well forward, C (5) less far on with a man near him. The best single
// option is the ball to B's feet (in his own half the calibrated caution, Task 11, puts the safe ball
// to feet ahead of the one into B's path; the ball into space is the weaker passer's slip).
function choiceScene(pas) {
  const w = scene([[6, 50, 34], [7, 68, 44], [5, 62, 18], [16, 70, 10], [12, 90, 25], [14, 90, 43]]);
  setStat(w, 6, { pas });
  giveBall(w, 6);
  return w;
}

test('a better passer picks the best option more often', () => {
  const best = (o) => o.action === 'pass' && o.to === 7 && o.tx < 69;
  const good = share(choiceScene(90), 6, best);
  const poor = share(choiceScene(55), 6, best);
  assert.ok(good - poor > 0.15, `pas 90: ${good}, pas 55: ${poor}`);
});

// Same picture shifted up the pitch: a safe square ball to 5, or a riskier one forward to 9 who has a man close.
function riskScene(ox) {
  const w = scene([[6, ox, 34], [5, ox - 2, 50], [9, ox + 16, 30], [13, ox + 15, 32.5], [12, ox + 26, 20], [14, ox + 26, 46]]);
  setStat(w, 6, { pas: 80 });
  giveBall(w, 6);
  return w;
}

test('in the final third he takes more risk than in his own half', () => {
  // of the times he passes (with nobody near him he often carries it on instead), how often forward to 9
  const risky = (o) => o.action === 'pass' && o.to === 9;
  const passes = (o) => o.action === 'pass';
  const own = share(riskScene(22), 6, risky) / share(riskScene(22), 6, passes);
  const fin = share(riskScene(72), 6, risky) / share(riskScene(72), 6, passes);
  assert.ok(fin > own + 0.1, `final third ${fin.toFixed(2)} vs own half ${own.toFixed(2)} of his passes`);
});

test('he shoots when clear in the box, not from 40 m', () => {
  const near = scene([[9, 93, 34]]);
  giveBall(near, 9);
  const shots = share(near, 9, (o) => o.action === 'shoot');
  assert.ok(shots > 0.8, `12 m, clear: ${shots}`);
  const far = scene([[9, 65, 34], [12, 95, 20]]);
  giveBall(far, 9);
  assert.equal(share(far, 9, (o) => o.action === 'shoot'), 0);
});

test('from 24 m a good shooter with a clear sight of goal lets fly now and then; a poor one, or one with men in the way, does not', () => {
  // 9 on the ball 24 m out in the middle, a team-mate (10) tightly marked in the box, a defender
  // stepping up to him from the side (5 m, not in the way): no easy pass, no free run on goal
  const mid = (sho, blockers) => {
    const w = scene([[9, 81, 34], [10, 92, 18], [15, 92.6, 18.4], [12, 86, 24], [13, 84, 30], ...blockers]);
    setStat(w, 9, { sho });
    giveBall(w, 9);
    return share(w, 9, (o) => o.action === 'shoot');
  };
  const good = mid(92, []);
  const poor = mid(55, []);
  const blocked = mid(92, [[13, 90, 34], [14, 96, 34.5]]);
  assert.ok(good > 0.02 && good < 0.5, `sho 92, clear: shoots in ${good} of looks`);
  assert.equal(poor, 0, `sho 55: ${poor}`);
  assert.equal(blocked, 0, `two men in the way: ${blocked}`);
});

test('a forward waits on the line, then runs in behind when the passer looks up', () => {
  const w = scene([[2, 30, 34], [6, 45, 34], [9, 66, 34], [13, 72, 28], [14, 72, 40]]);
  setStat(w, 9, { att: 92 });
  w.poss = 'home';
  w.ball.owner = -1; w.ball.last = 2; w.ball.x = 30.6; w.ball.y = 34;
  World.kick(w, 2, 44.4, 34, { speed: 12 });
  let received = false;
  let checked = false;
  for (let i = 0; i < 80 && !checked; i++) {
    const line = Rules.offsideLine(w, 'home');
    if (!received) assert.ok(w.px[9] <= line - 1 + 0.2, `before the ball arrives: x ${w.px[9].toFixed(2)}, line ${line}`);
    if (received && Brain.dueOnBall(w, 6)) {
      assert.ok(w.tx[9] > line + 3, `running in behind: target ${w.tx[9].toFixed(1)}, line ${line}`);
      assert.ok(w.vx[9] > 1.5, `on the move: vx ${w.vx[9].toFixed(2)}`);
      assert.ok(!Rules.isOffside(w, 6, 9, false), 'still onside when the pass is played');
      checked = true;
      break;
    }
    Brain.offBall(w, 9);
    World.stepPlayers(w, DT);
    World.stepBall(w, DT);
    if (!received && Math.hypot(w.ball.x - w.px[6], w.ball.y - w.py[6]) < 1) { giveBall(w, 6); received = true; }
  }
  assert.ok(received && checked, `received ${received}, decision reached ${checked}`);
});

test('the nearest defender presses at the distance his tactic asks for', () => {
  for (const [press, want] of [['high', 2.8], ['mid', 5.2], ['low', 7]]) {
    const w = scene([[20, 50, 34], [6, 35, 40]], { home: { press } });
    giveBall(w, 20);
    for (let i = 0; i < 30; i++) { Brain.offBall(w, 6); World.stepPlayers(w, DT); }
    const d = Math.hypot(w.px[6] - w.px[20], w.py[6] - w.py[20]);
    assert.ok(Math.abs(d - want) <= 1.5, `${press}: ${d.toFixed(2)} m (wants ${want})`);
    assert.ok(w.px[6] < w.px[20], `${press}: goal side of the ball`);
  }
});

test('a team-mate whose lane is blocked moves to open it', () => {
  const w = scene([[6, 45, 34], [12, 90, 25], [14, 90, 43]]);
  setStat(w, 5, { pac: 75 }); w.tsC.entry[5] = null; // (an average mover: the test is of where he goes, not how quick he is)
  giveBall(w, 6);
  const spot = Brain.homeSpot(w, 5, {});
  w.on[5] = 1; World.place(w, 5, spot.x, spot.y);
  w.on[16] = 1; World.place(w, 16, (45 + spot.x) / 2, (34 + spot.y) / 2); // in the lane
  const s0 = safetyTo(w, w.ball.x, w.ball.y, 5);
  for (let i = 0; i < 20; i++) { Brain.offBall(w, 5); World.stepPlayers(w, DT); World.stepBall(w, DT); }
  const s1 = safetyTo(w, w.ball.x, w.ball.y, 5);
  assert.ok(s1 >= s0 + 0.2, `safety ${s0.toFixed(2)} -> ${s1.toFixed(2)}`);
});

test('the keeper stays between the ball and the goal', () => {
  for (const [bx, by] of [[30, 10], [20, 50], [12, 34], [60, 60], [8, 20]]) {
    const w = scene([[20, bx, by]]);
    giveBall(w, 20);
    Brain.keeper(w, 0);
    const gx = 0; const gy = 34;
    const ux = w.ball.x - gx; const uy = w.ball.y - gy;
    const off = Math.abs((w.tx[0] - gx) * uy - (w.ty[0] - gy) * ux) / Math.hypot(ux, uy);
    assert.ok(off < 0.5, `ball ${bx},${by}: ${off.toFixed(2)} m off the ball-goal line`);
    assert.ok(w.tx[0] >= 1 - 1e-9 && w.tx[0] <= 6 + 1e-9, `ball ${bx},${by}: ${w.tx[0].toFixed(2)} m off the line`);
  }
});

test('the keeper holds the ball-goal line near his goal when the ball is within 30 m (after 1 s to move)', () => {
  const offLine = (w, k, gx) => {
    const ux = w.ball.x - gx; const uy = w.ball.y - 34;
    return Math.abs((w.px[k] - gx) * uy - (w.py[k] - 34) * ux) / Math.hypot(ux, uy);
  };
  for (const side of ['home', 'away']) {
    const k = side === 'home' ? 0 : 11;
    const gx = side === 'home' ? 0 : 105;
    const at = (d) => (side === 'home' ? d : 105 - d);
    const carrier = side === 'home' ? 20 : 9;
    // set for the ball 5 m further out (towards midfield), the ball moves anywhere within 30 m of goal
    for (let d = 2; d <= 28; d += 4) {
      for (let y = 6; y <= 62; y += 8) {
        if (Math.hypot(d, y - 34) > 30) continue;
        const cx = 52.5 - d; const cy = 34 - y; const cl = Math.hypot(cx, cy);
        const w = scene([[carrier, at(d + (cx / cl) * 5), y + (cy / cl) * 5]]);
        giveBall(w, carrier);
        for (let i = 0; i < 30; i++) { Brain.keeper(w, k); World.stepPlayers(w, DT); }
        World.place(w, carrier, at(d), y);
        for (let i = 0; i < 10; i++) { Brain.keeper(w, k); World.stepPlayers(w, DT); }
        const off = offLine(w, k, gx);
        const out = Math.abs(w.px[k] - gx);
        assert.ok(off <= 1.5, `${side}: ball ${d},${y}: keeper ${off.toFixed(2)} m off the ball-goal line`);
        assert.ok(out <= 6, `${side}: ball ${d},${y}: keeper ${out.toFixed(2)} m off his goal line`);
      }
    }
    // a ball carried across the edge of the box at 8 m/s: he keeps on the line all the way
    const w = scene([[carrier, at(18), 8]]);
    giveBall(w, carrier);
    for (let i = 0; i < 65; i++) {
      w.ball.y = Math.min(60, 8 + i * 0.8);
      Brain.keeper(w, k); World.stepPlayers(w, DT);
      if (i >= 10) assert.ok(offLine(w, k, gx) <= 1.5, `${side}: ball across at y ${w.ball.y.toFixed(1)}: ${offLine(w, k, gx).toFixed(2)} m off`);
    }
  }
});

test('the keeper comes for a high ball dropping into his box', () => {
  const w = scene([[20, 40, 60]]);
  w.poss = 'away';
  Object.assign(w.ball, { owner: -1, last: 20, x: 40, y: 60 });
  const T = World.kick(w, 20, 9, 36, { speed: 20, loft: 1 });
  Brain.keeper(w, 0);
  const land = Math.hypot(w.tx[0] - 9, w.ty[0] - 36);
  assert.ok(T > 1 && land < 1.5, `keeper heads for ${w.tx[0].toFixed(1)},${w.ty[0].toFixed(1)}`);
});

test('pressed in his own box, a defender clears it long', () => {
  const w = scene([[2, 8, 30], [20, 10, 31.5]]);
  giveBall(w, 2);
  const out = Brain.onBall(w, 2, {});
  assert.equal(out.action, 'clear');
  assert.ok(out.tx > 35 && out.loft > 0, `clears to ${out.tx.toFixed(1)}`);
});

test('decisions come round on time, staggered for players off the ball', () => {
  const w = scene([[6, 50, 34], [5, 60, 20]]);
  giveBall(w, 6);
  assert.equal(Brain.dueOnBall(w, 6), false, 'just got it: looks first');
  let t = 0;
  while (!Brain.dueOnBall(w, 6)) { World.stepPlayers(w, DT); t += DT; assert.ok(t < 1, 'decides within a second'); }
  const out = {};
  assert.equal(Brain.onBall(w, 6, out), out, 'fills the caller\'s object');
  assert.equal(Brain.dueOnBall(w, 6), false);
});

test('mirrored for the away side: the forward holds the line, the keeper guards the far goal', () => {
  const w = scene([[16, 60, 34], [6, 57.8, 34], [20, 45, 30], [2, 33, 28], [3, 33, 40]]); // carrier closed down: no run yet
  giveBall(w, 16);
  // (he jogs across, then keeps shuffling on the spot: he gets there and never steps past the line)
  const line = Rules.offsideLine(w, 'away');
  let reached = false; let past = Infinity;
  for (let i = 0; i < 80; i++) {
    Brain.offBall(w, 20); World.stepPlayers(w, DT);
    if (Math.abs(w.px[20] - (line + 2)) < 0.3) reached = true; // (a stride onside: 2 m)
    past = Math.min(past, w.px[20]);
  }
  assert.ok(reached, `away forward never on line + 2 (at ${w.px[20].toFixed(2)}, line ${line})`);
  assert.ok(past >= line, `away forward stepped offside: ${past.toFixed(2)}, line ${line}`);
  Brain.keeper(w, 11);
  const off = 105 - w.tx[11];
  assert.ok(off >= 1 && off <= 6, `away keeper ${off.toFixed(2)} m off his line`);
  const ux = w.ball.x - 105; const uy = w.ball.y - 34;
  assert.ok(Math.abs((w.tx[11] - 105) * uy - (w.ty[11] - 34) * ux) / Math.hypot(ux, uy) < 0.5, 'on the ball-goal line');
});

test('a run that gets no pass is given up: back onside soon after the passer keeps it', () => {
  // the passer never releases it (every decision is treated as a hold); the runner must not camp offside
  for (const startX of [66, 71]) {
    const w = scene([[6, 55, 34], [9, startX, 34], [13, 72, 28], [14, 72, 40]]);
    giveBall(w, 6);
    let streak = 0; let worst = 0; let runs = 0;
    for (let i = 0; i < 100; i++) {
      if (Brain.dueOnBall(w, 6)) Brain.onBall(w, 6, {});
      Brain.offBall(w, 9);
      World.stepPlayers(w, DT);
      if (w.brain.run[9]) runs++;
      streak = Rules.isOffside(w, 6, 9, false) ? streak + DT : 0;
      if (streak > worst) worst = streak;
    }
    assert.ok(runs > 0, `start ${startX}: he does make runs`);
    // he is sprinting when the pass does not come: braking and turning takes about a second and a half
    assert.ok(worst <= 1.6 + 1e-9, `start ${startX}: offside for ${worst.toFixed(1)} s in a row`);
  }
});

test('no hopeful long shots: 25-30 m out with a clear sight of goal but team-mates marked', () => {
  for (const x of [75, 80]) {
    const w = scene([[10, x, 34], [9, 92, 22], [8, 92, 46], [13, 93, 20], [14, 93, 48]]);
    setStat(w, 10, { sho: 90 });
    giveBall(w, 10);
    const shots = share(w, 10, (o) => o.action === 'shoot');
    assert.ok(shots < 0.3, `${105 - x} m: shoots ${shots}`);
  }
});

test('no endless solo carries: with nothing on, he stops running with it after 25-30 m', () => {
  // worst case: no team-mate but the keeper, the defence sits deep and does not come out
  let long = 0;
  const E = 100;
  for (let seed = 1; seed <= E; seed++) {
    const w = scene([[6, 30, 34], [13, 85, 30], [14, 85, 38], [12, 85, 20], [15, 85, 48]], { seed });
    giveBall(w, 6);
    const x0 = w.px[6]; const y0 = w.py[6];
    const out = {};
    for (let i = 0; i < 120; i++) {
      if (Brain.dueOnBall(w, 6)) {
        Brain.onBall(w, 6, out);
        if (out.action === 'dribble') { w.tx[6] = out.tx; w.ty[6] = out.ty; w.want[6] = out.speed; }
        else if (out.action === 'hold') { w.tx[6] = w.px[6]; w.ty[6] = w.py[6]; }
        else break;
      }
      World.stepPlayers(w, DT);
      World.stepBall(w, DT);
    }
    if (Math.hypot(w.px[6] - x0, w.py[6] - y0) > 30) long++;
  }
  assert.ok(long / E < 0.1, `carried over 30 m in ${long} of ${E}`);
});

test('mirrored for the away side: he passes to the free man', () => {
  const w = scene([[17, 55, 34], [16, 39, 46], [2, 47, 40], [18, 39, 22], [1, 17, 43], [4, 17, 25]]);
  setStat(w, 17, { pas: 85 });
  giveBall(w, 17);
  const free = share(w, 17, (o) => o.action === 'pass' && o.to === 18);
  assert.ok(free > 0.8, `away, pas 85: free man ${free}`);
});

test('a reset, its third man and the runs do not outlive the passage: cleared when the ball is lost and when it goes dead', () => {
  const arm = (w) => {
    const br = w.brain;
    br.rsT[0] = w.t; br.rsTo[0] = 5; br.rsFrom[0] = 6; br.tm[0] = 7; br.tmT[0] = w.t;
    br.run[9] = 1; br.runFor[9] = 6; br.reset[10] = 1;
  };
  const cleared = (w, what) => {
    const br = w.brain;
    assert.equal(br.tm[0], -1, `${what}: third man`);
    assert.equal(br.rsTo[0], -1, `${what}: the reset's receiver`);
    assert.ok(w.t - br.rsT[0] > 100, `${what}: the reset window (the forwards' drop)`);
    assert.equal(br.run[9], 0, `${what}: the run in behind`);
    assert.equal(br.reset[10], 0, `${what}: the dead run`);
  };
  // possession lost: the other side has it
  const w = scene([[5, 40, 30], [6, 50, 34], [7, 55, 40], [9, 70, 34], [10, 68, 20], [13, 52, 34]]);
  giveBall(w, 6); Brain.offBall(w, 9);
  arm(w);
  giveBall(w, 13); Brain.offBall(w, 9);
  cleared(w, 'possession lost');
  // a dead ball (a restart being set up, a kick-off, half time)
  const w2 = scene([[5, 40, 30], [6, 50, 34], [7, 55, 40], [9, 70, 34], [10, 68, 20]]);
  giveBall(w2, 6); Brain.offBall(w2, 9);
  arm(w2);
  Brain.deadBall(w2);
  cleared(w2, 'dead ball');
});

test('a long ball struck into the man closing him down is priced like a ground one: chipping it does not take it over him', () => {
  // a long ball (lofted: 36 m) to the striker, onside; the presser right in front of the ball's
  // line, or beside him (his line clear)
  const longBall = (px, py) => {
    const w = scene([[6, 40, 34], [9, 76, 34], [14, 82, 26], [15, 82, 42], [13, px, py]]);
    giveBall(w, 6);
    return share(w, 6, (o) => o.action === 'pass' && o.to === 9);
  };
  const inLane = longBall(41.6, 34); const beside = longBall(40, 35.8);
  assert.ok(beside > 0.8, `his line clear: the long ball ${beside}`);
  assert.ok(inLane < beside * 0.6, `into the man: ${inLane} (line clear: ${beside})`);
});

test('closed down by his own touchline with nothing on, he puts it out for a throw; not in the middle, not in their half', () => {
  // the full-back on it, his one team-mate marked, a man right on him
  const at = (x, y) => [[1, x, y], [2, x - 8, y + 17], [15, x - 7, y + 18], [16, x + 1.5, y + 1.5]];
  const w0 = scene(at(28, 3)); giveBall(w0, 1);
  const own = share(w0, 1, (o) => o.action === 'touch' && o.ty < 0);
  assert.ok(own > 0.3, `by his own touchline: into touch ${own}`);
  for (const [x, y, where] of [[28, 34, 'in the middle'], [70, 3, 'in their half']]) {
    const w = scene(at(x, y)); giveBall(w, 1);
    assert.equal(share(w, 1, (o) => o.action === 'touch'), 0, where);
  }
});
