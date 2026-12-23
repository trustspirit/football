// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const World = require('../js/e2-world.js');
const Rules = require('../js/e2-rules.js');

const P = global.PLAYER_BY_ID;
const lineup = (formation, ids) => global.FORMATIONS[formation].map((slot, i) => ({ player: P[ids[i]], slot }));
const home = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const away = lineup('4-4-2', ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
const mk = (opts = {}) => World.create({ home: { lineup: home, tactic: undefined, bench: [] }, away: { lineup: away, tactic: undefined, bench: [] }, seed: 1, ...opts });
const setBall = (w, x, y, h, last) => { Object.assign(w.ball, { x, y, h, last, owner: -1 }); };
const setStat = (w, pid, stats) => { w.entry[pid].player = { ...w.entry[pid].player, ...stats }; w.entry[pid].form = 1; };

test('ball over the touchline gives a throw-in to the other side of the last touch', () => {
  const w = mk();
  setBall(w, 40, -0.5, 0, 3);
  const o = Rules.outOfPlay(w);
  assert.equal(o.type, 'throwin'); assert.equal(o.side, 'away'); assert.equal(o.y, 0);
  setBall(w, 40, 69, 0, 14);
  assert.equal(Rules.outOfPlay(w).side, 'home');
  setBall(w, 40, 30, 0, 3);
  assert.equal(Rules.outOfPlay(w), null);
});

test('ball over the byline off a defender gives a corner on the side it went out', () => {
  const w = mk();
  setBall(w, -0.5, 10, 0, 2); // home defender, home goal line
  const o = Rules.outOfPlay(w);
  assert.equal(o.type, 'corner'); assert.equal(o.top, true); assert.equal(o.side, 'away');
  setBall(w, 105.5, 50, 0, 15); // away defender at the away goal line
  const c = Rules.outOfPlay(w);
  assert.equal(c.type, 'corner'); assert.equal(c.top, false); assert.equal(c.side, 'home');
});

test('a goal needs the whole ball between the posts and under the bar', () => {
  const w = mk();
  setBall(w, 105.5, 34, 1, 9);
  const g = Rules.outOfPlay(w);
  assert.equal(g.type, 'goal'); assert.equal(g.side, 'home');
  setBall(w, 105.5, 38.5, 1, 9);
  const k = Rules.outOfPlay(w);
  assert.equal(k.type, 'goalkick'); assert.equal(k.side, 'away');
  setBall(w, 105.5, 34, 2.6, 9);
  assert.equal(Rules.outOfPlay(w).type, 'goalkick');
  setBall(w, -0.5, 34, 1, 20);
  assert.deepEqual([Rules.outOfPlay(w).type, Rules.outOfPlay(w).side], ['goal', 'away']);
});

test('a hard shot at an angle is judged where it crossed the line, not where the step left it', () => {
  const w = mk();
  // from (101.6, 27.9) at 29 m/s: in at y 37.1 inside the post (37.66), 0.6 m past the line at y 38.9
  setBall(w, 105.7, 38.9, 0, 9);
  Object.assign(w.ball, { vx: 10.8, vy: 27 });
  const g = Rules.outOfPlay(w);
  assert.equal(g.type, 'goal'); assert.ok(g.y < 37.66 && g.y > 36.5, `crossed at ${g.y}`);
  // the same step with the ball going across the line wide of the post is still wide
  setBall(w, 105.7, 40.5, 0, 9);
  Object.assign(w.ball, { vx: 10.8, vy: 27 });
  assert.equal(Rules.outOfPlay(w).type, 'goalkick');
});

test('offside: beyond the second-last defender in the opposition half at the moment of the pass', () => {
  const w = mk();
  for (let p = 0; p < 22; p++) World.place(w, p, p < 11 ? 30 : 60, 10 + (p % 11) * 4);
  World.place(w, 11, 100, 34); // keeper
  World.place(w, 12, 80, 20); // second last
  setBall(w, 70, 34, 0, 9);
  World.place(w, 9, 70, 34); // passer
  World.place(w, 10, 81, 40);
  assert.equal(Rules.offsideLine(w, 'home'), 80);
  assert.equal(Rules.isOffside(w, 9, 10), true);
  World.place(w, 10, 79.5, 40);
  assert.equal(Rules.isOffside(w, 9, 10), false);
  World.place(w, 10, 40, 40); // own half
  assert.equal(Rules.isOffside(w, 9, 10), false);
  World.place(w, 10, 81, 40);
  setBall(w, 90, 34, 0, 9); // ball ahead of the receiver sets the line
  assert.equal(Rules.isOffside(w, 9, 10), false);
  setBall(w, 70, 34, 0, 9);
  assert.equal(Rules.isOffside(w, 9, 10, 'throwin'), false);
  // away attacks -x
  World.place(w, 22 - 1, 20, 30); World.place(w, 5, 25, 30); World.place(w, 6, 5, 30);
  setBall(w, 40, 34, 0, 16);
  World.place(w, 16, 40, 34); World.place(w, 20, 24, 50);
  assert.equal(Rules.offsideLine(w, 'away'), 25);
  assert.equal(Rules.isOffside(w, 16, 20), true);
});

test('better tacklers win more and better dribblers lose less', () => {
  const rate = (def, dri) => {
    const w = mk({ seed: 7 });
    setStat(w, 12, { def, pac: 75 }); setStat(w, 9, { dri, pac: 75 });
    World.place(w, 9, 50, 34); World.place(w, 12, 52, 34);
    w.fx[9] = 1; w.fy[9] = 0;
    let won = 0;
    for (let i = 0; i < 2000; i++) if (Rules.tackle(w, 12, 9).won) won++;
    return won / 2000;
  };
  assert.ok(rate(90, 70) - rate(60, 70) > 0.2);
  assert.ok(rate(75, 60) - rate(75, 90) > 0.2);
});

test('fouls come more from behind, with high press and strict referees', () => {
  const rate = (dx, press, strict) => {
    const w = mk({ seed: 3 });
    w.referee = { strict }; w.tac = { away: { press } };
    World.place(w, 9, 50, 34); World.place(w, 12, 50 + dx, 34);
    w.fx[9] = 1; w.fy[9] = 0;
    let f = 0;
    for (let i = 0; i < 2000; i++) if (Rules.tackle(w, 12, 9).foul) f++;
    return f / 2000;
  };
  assert.ok(rate(-2, 'mid', 1) > rate(2, 'mid', 1) * 1.5);
  assert.ok(rate(2, 'high', 1) > rate(2, 'low', 1));
  assert.ok(rate(2, 'mid', 1.5) > rate(2, 'mid', 0.6));
});

test('cards keep the old probability structure', () => {
  const run = (x, booked, strict) => {
    const w = mk({ seed: 5 }); w.referee = { strict };
    const c = { yellow: 0, red: 0, second: 0 };
    for (let i = 0; i < 4000; i++) {
      const r = Rules.card(w, 12, x, booked);
      if (r === 'yellow') c.yellow++; else if (r === 'red') c.red++; else if (r === 'second-yellow') c.second++;
    }
    return c;
  };
  const a = run(50, false, 1); const b = run(95, false, 1); // away fouler, fouled home attacks +x
  assert.ok(Math.abs(a.yellow / 4000 - 0.15) < 0.03);
  assert.ok(b.yellow > a.yellow);
  const s = run(50, true, 1);
  assert.ok(s.second > 0 && s.yellow === 0 && s.second < a.yellow);
});

test('a stronger player wins more headers', () => {
  const w = mk({ seed: 11 });
  setStat(w, 3, { phy: 90 }); setStat(w, 12, { phy: 60 });
  World.place(w, 3, 50, 34); World.place(w, 12, 50, 34.5);
  setBall(w, 50, 34, 2, -1);
  let a = 0;
  for (let i = 0; i < 2000; i++) if (Rules.contest(w, [3, 12], 'air') === 3) a++;
  assert.ok(a / 2000 > 0.65 && a / 2000 < 0.9, `${a / 2000}`);
  assert.equal(Rules.contest(w, [], 'air'), -1);
});

test('on the ground the closer and better player gets there first', () => {
  const w = mk({ seed: 2 });
  setStat(w, 9, { dri: 80, def: 60 }); setStat(w, 12, { dri: 80, def: 60 });
  World.place(w, 9, 50, 34); World.place(w, 12, 56, 34);
  setBall(w, 51, 34, 0, -1);
  let a = 0;
  for (let i = 0; i < 500; i++) if (Rules.contest(w, [9, 12], 'ground') === 9) a++;
  assert.ok(a > 400 && a < 500, `${a}`);
});

test('xg falls with distance and angle', () => {
  const at = (d, deg, bl = 0) => Rules.xg(105 - d * Math.cos(deg * Math.PI / 180), 34 + d * Math.sin(deg * Math.PI / 180), bl);
  assert.ok(at(11, 0) > at(18, 0) && at(18, 0) > at(25, 0));
  assert.ok(at(11, 0) > at(11, 30));
  assert.ok(Math.abs(at(11, 0) - 0.12) < 0.03, `${at(11, 0)}`);
  assert.ok(Math.abs(at(25, 0) - 0.03) < 0.015, `${at(25, 0)}`);
  assert.ok(at(11, 0, 2) < at(11, 0));
  assert.equal(Rules.xg(105 - 11, 34, 0), Rules.xg(11, 34, 0)); // symmetric for the other goal
});

test('better finishers score more, better keepers save more', () => {
  const run = (sho, gkDef) => {
    const w = mk({ seed: 21 });
    setStat(w, 9, { sho }); setStat(w, 11, { def: gkDef });
    let g = 0; let on = 0;
    for (let i = 0; i < 2000; i++) {
      const o = Rules.shotOutcome(w, 9, 11, { x: 90, y: 34, speed: 24, placement: 0.5 });
      if (o.goal) g++;
      if (o.onTarget) on++;
      assert.ok(!(o.goal && o.save));
    }
    return { g: g / 2000, on: on / 2000 };
  };
  assert.ok(run(92, 75).g > run(60, 75).g * 1.3);
  assert.ok(run(80, 60).g > run(80, 92).g * 1.2);
  const base = run(80, 75);
  assert.ok(base.g > 0.05 && base.g < 0.35, `goal rate ${base.g}`);
  assert.ok(base.on > base.g);
});

test('with no last touch restarts are neutral', () => {
  const w = mk();
  setBall(w, 20, -1, 0, -1);
  assert.equal(Rules.outOfPlay(w).side, 'home');
  setBall(w, 80, 70, 0, -1);
  assert.equal(Rules.outOfPlay(w).side, 'away');
  setBall(w, 105.5, 10, 0, -1);
  const k = Rules.outOfPlay(w);
  assert.deepEqual([k.type, k.side], ['goalkick', 'away']);
});

test('woodwork is never on target, and shot defaults and unknown press are tolerated', () => {
  const w = mk({ seed: 4 });
  w.tac = { away: { press: 'bogus' } };
  World.place(w, 9, 50, 34); World.place(w, 12, 52, 34);
  assert.equal(typeof Rules.tackle(w, 12, 9).foul, 'boolean');
  let wood = 0;
  for (let i = 0; i < 4000; i++) {
    const o = Rules.shotOutcome(w, 9, 11, { x: 90, y: 34 });
    if (o.woodwork) { wood++; assert.ok(!o.onTarget && !o.goal && !o.save && !o.caught); }
  }
  assert.ok(wood > 0);
});

test('offsideLine ignores sent-off players and is never behind halfway or the ball', () => {
  const w = mk();
  for (let p = 11; p < 22; p++) World.place(w, p, 30, 10 + (p - 11) * 4);
  World.place(w, 11, 100, 34); World.place(w, 12, 80, 20);
  setBall(w, 60, 34, 0, 9);
  assert.equal(Rules.offsideLine(w, 'home'), 80);
  w.on[12] = 0;
  assert.equal(Rules.offsideLine(w, 'home'), 60);
  World.place(w, 13, 85, 20);
  assert.equal(Rules.offsideLine(w, 'home'), 85); // 100 and 85 on: second-last is 85
  w.on[13] = 0;
  assert.equal(Rules.offsideLine(w, 'home'), 60); // keeper alone on; 30 is second-last
  setBall(w, 40, 34, 0, 9);
  assert.equal(Rules.offsideLine(w, 'home'), 52.5);
  for (let p = 0; p < 11; p++) World.place(w, p, 70, 10 + p * 4);
  setBall(w, 90, 34, 0, 16);
  assert.equal(Rules.offsideLine(w, 'away'), 52.5);
});

test('penalties are scored 70-85 % of the time, less by a poor taker and against a stand-in more', () => {
  const w = mk({ seed: 9 });
  const rate = (skill, gk) => {
    let g = 0;
    const N = 6000;
    for (let i = 0; i < N; i++) if (Rules.shotOutcome(w, 9, gk, { x: 94, y: 34, speed: 26, placement: 0.6, kind: 'penalty', skill }).goal) g++;
    return g / N;
  };
  const good = rate(85, 11);
  assert.ok(good > 0.7 && good < 0.85, `penalty conversion ${(100 * good).toFixed(1)} %`);
  assert.ok(rate(55, 11) < good - 0.05, 'a poor taker converts noticeably less');
  // an outfield player in goal (keeper sent off) keeps goal worse than the keeper
  w.entry[12] = { ...w.entry[12], slot: { ...w.entry[12].slot, role: 'GK' }, roleOverride: 'GK' };
  setStat(w, 12, { def: 90 }); setStat(w, 11, { def: 90 });
  const vsKeeper = rate(75, 11); const vsStandIn = rate(75, 12);
  assert.ok(vsStandIn > vsKeeper + 0.05, `keeper ${vsKeeper.toFixed(2)}, stand-in ${vsStandIn.toFixed(2)}`);
});

test('goals follow xG: for a typical finisher against a typical keeper, goals / xG is about 1', () => {
  // xG is the chance a shot (before it is blocked or goes wide) ends in the net, so a shot's goal
  // chance must not be xG again on top of the chance of being on target
  const w = mk({ seed: 33 });
  setStat(w, 9, { sho: 82 }); setStat(w, 11, { def: 87 });
  let goals = 0; let xg = 0; let on = 0; let n = 0;
  for (const [d, y] of [[6, 34], [9, 30], [11, 34], [14, 40], [18, 34], [22, 28], [28, 34]]) {
    for (const blockers of [0, 1, 2]) {
      for (let i = 0; i < 3000; i++) {
        const x = 105 - d;
        const placement = 0.47 + w.rng() * 0.4; // (as Brain.shoot for sho 82)
        const o = Rules.shotOutcome(w, 9, 11, { x, y, speed: 26.4, placement, blockers });
        if (o.goal) goals++;
        if (o.onTarget) on++;
        xg += Rules.xg(x, y, blockers); n++;
      }
    }
  }
  const ratio = goals / xg;
  assert.ok(ratio > 0.85 && ratio < 1.1, `goals / xG ${ratio.toFixed(2)}`);
  // and (this mix has many shots from range) a goal from more than a sixth of the shots on target
  assert.ok(goals / on > 0.18 && goals / on < 0.45, `goals / on target ${(goals / on).toFixed(2)}`);
});

test('how high a shot was: the same for the same shot, inside its outcome\'s range, more low ones than high', () => {
  assert.equal(Rules.shotHeight(7, 3, 'goal'), Rules.shotHeight(7, 3, 'goal'));
  assert.notEqual(Rules.shotHeight(7, 3, 'goal'), Rules.shotHeight(7, 4, 'goal'));
  const range = { goal: [0.15, 2.15], save: [0.15, 2.15], wide: [0.1, 2.6], block: [0.15, 1.1], post: [0.2, 2.2], bar: [2.44, 2.44] };
  for (const [outcome, [lo, hi]] of Object.entries(range)) {
    const all = Array.from({ length: 2000 }, (_, i) => Rules.shotHeight(1000 + (i % 40), Math.floor(i / 40), outcome));
    assert.ok(all.every((z) => z >= lo && z <= hi && Math.round(z * 100) / 100 === z), `${outcome} within ${lo}..${hi}, 2 decimals`);
    if (outcome === 'goal') {
      assert.ok(all.filter((z) => z < 1.1).length > 1000, 'most goals are low');
      assert.ok(all.some((z) => z > 1.8), 'some go in under the bar');
    }
  }
});
