// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const World = require('../js/e2-world.js');

const P = global.PLAYER_BY_ID;
const lineup = (formation, ids) => global.FORMATIONS[formation].map((slot, i) => ({ player: P[ids[i]], slot }));
const home = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const away = lineup('4-4-2', ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
const mk = (opts = {}) => World.create({ home: { lineup: home, tactic: undefined, bench: [] }, away: { lineup: away, tactic: undefined, bench: [] }, seed: 1, ...opts });

test('the world has 22 players with ids, sides and a ball', () => {
  const w = mk();
  assert.equal(w.px.length, 22);
  assert.equal(w.sideOf(0), 'home');
  assert.equal(w.sideOf(11), 'away');
  assert.equal(w.pid('away', 3), 14);
  assert.equal(w.idxOf(14), 3);
  assert.equal(w.entry[11].player, away[0].player);
  assert.equal(w.entry[0].energy, null);
  assert.equal(mk({ stamina: true }).entry[0].energy, 100);
  assert.ok(w.on.every((v) => v === 1));
  assert.equal(w.ball.owner, -1);
  assert.ok(w.px[0] < 20 && w.px[11] > 85);
});

test('a player accelerates towards his target and never beats his top speed', () => {
  const w = mk();
  w.on.fill(0); w.on[9] = 1; // alone on the pitch: no pushing
  World.place(w, 9, 20, 34);
  w.tx[9] = 50; w.ty[9] = 34; w.want[9] = 99; // asks for more than he has
  const top = World.topSpeed(w, 9);
  let sp = 0;
  for (let i = 0; i < 10; i++) { World.stepPlayers(w, 0.1); sp = Math.hypot(w.vx[9], w.vy[9]); }
  // (6 m/s^2, his own share of it by pace: World accK)
  assert.ok(sp <= 6 * w.accK[9] + 1e-9 && sp > 4, `speed after 1s ${sp}`);
  for (let i = 0; i < 40; i++) {
    World.stepPlayers(w, 0.1);
    assert.ok(Math.hypot(w.vx[9], w.vy[9]) <= top + 1e-9);
  }
  for (let i = 0; i < 100; i++) World.stepPlayers(w, 0.1);
  assert.ok(Math.hypot(w.vx[9], w.vy[9]) < 0.3);
  assert.ok(Math.abs(w.px[9] - 50) < 0.5);
});

test('with the ball at his feet he is slower than without it', () => {
  const w = mk();
  w.entry[9].player = { ...w.entry[9].player, dri: 70 };
  w.entry[9].form = 1;
  const free = World.topSpeed(w, 9);
  w.ball.owner = 9;
  const carry = World.topSpeed(w, 9);
  assert.ok(Math.abs(carry / free - 0.68) < 0.01, `ratio ${carry / free}`);
});

test('fatigue and form lower the top speed when stamina is on', () => {
  const w = mk({ stamina: true });
  const fresh = World.topSpeed(w, 9);
  w.entry[9].energy = 0;
  assert.ok(World.topSpeed(w, 9) < fresh * 0.9);
});

test('a pass along the ground slows down and stops', () => {
  const w = mk();
  w.ball.x = 10; w.ball.y = 34;
  World.kick(w, 9, 100, 34, { speed: 15, loft: 0 });
  assert.equal(w.ball.owner, -1);
  assert.equal(w.ball.last, 9);
  for (let i = 0; i < 10; i++) World.stepBall(w, 0.1);
  assert.ok(Math.abs(Math.hypot(w.ball.vx, w.ball.vy) - 12.8) < 0.1);
  for (let i = 0; i < 200; i++) World.stepBall(w, 0.1);
  assert.equal(Math.hypot(w.ball.vx, w.ball.vy), 0);
  assert.ok(Math.abs(w.ball.x - 10 - 51) < 2, `travelled ${w.ball.x - 10}`);
});

test('a lofted ball rises and lands', () => {
  const w = mk();
  w.ball.x = 20; w.ball.y = 34;
  const T = World.kick(w, 9, 50, 34, { speed: 20, loft: 1 });
  let maxH = 0;
  let landed = -1;
  for (let i = 1; i <= 40; i++) {
    World.stepBall(w, 0.1);
    maxH = Math.max(maxH, w.ball.h);
    if (landed < 0 && w.ball.h < 0.05) landed = i * 0.1;
  }
  assert.ok(maxH > 3, `max height ${maxH}`);
  assert.ok(Math.abs(landed - T) <= 0.15, `landed ${landed} vs ${T}`);
});

test('a lofted ball loses pace when it lands', () => {
  const w = mk();
  w.ball.x = 10; w.ball.y = 34;
  World.kick(w, 9, 55, 34, { speed: 20, loft: 1 });
  const v0 = Math.hypot(w.ball.vx, w.ball.vy);
  for (let i = 0; i < 80; i++) World.stepBall(w, 0.1);
  // it bounces and rolls on, but nowhere near the 90 m a 20 m/s roll would go
  assert.ok(w.ball.h === 0 && w.ball.x < 55 + 40, `ran on to x ${w.ball.x.toFixed(1)}`);
  assert.ok(v0 > 15);
});

test('a carried ball sits 0.6 m in front of its owner', () => {
  const w = mk();
  World.place(w, 9, 40, 30);
  w.ball.owner = 9;
  w.tx[9] = 60; w.ty[9] = 30; w.want[9] = 9;
  for (let i = 0; i < 20; i++) { World.stepPlayers(w, 0.1); World.stepBall(w, 0.1); }
  assert.ok(Math.abs(Math.hypot(w.ball.x - w.px[9], w.ball.y - w.py[9]) - 0.6) < 1e-9);
  assert.ok(w.ball.x > w.px[9]);
});

test('players do not overlap', () => {
  const w = mk();
  w.on.fill(0); w.on[9] = 1; w.on[10] = 1;
  World.place(w, 9, 50, 30);
  World.place(w, 10, 50, 38);
  for (const p of [9, 10]) { w.tx[p] = 52; w.ty[p] = 34; w.want[p] = 8; }
  for (let i = 0; i < 30; i++) World.stepPlayers(w, 0.1);
  assert.ok(Math.hypot(w.px[9] - w.px[10], w.py[9] - w.py[10]) >= 1.6);
});

test('no allocation per tick', () => {
  const w = mk();
  w.ball.owner = 9;
  for (let p = 0; p < 22; p++) { w.tx[p] = 52; w.ty[p] = 34; w.want[p] = 8; }
  const tick = () => { World.stepPlayers(w, 0.1); World.stepBall(w, 0.1); };
  for (let i = 0; i < 1000; i++) tick();
  if (global.gc) global.gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 10000; i++) tick();
  const grew = process.memoryUsage().heapUsed - before;
  assert.ok(grew < 2e6, `heap grew ${grew}`);
});

test('a sprinter stops on his target without overshooting', () => {
  const w = mk();
  w.on.fill(0); w.on[9] = 1;
  World.place(w, 9, 10, 34);
  w.tx[9] = 30; w.ty[9] = 34; w.want[9] = 99;
  let maxX = 0;
  for (let i = 0; i < 80; i++) { World.stepPlayers(w, 0.1); maxX = Math.max(maxX, w.px[9]); }
  assert.ok(maxX - 30 < 0.5, `overshoot ${maxX - 30}`);
  assert.ok(Math.abs(w.px[9] - 30) < 0.3 && Math.hypot(w.vx[9], w.vy[9]) < 0.3);
});

test('two players on the same spot are pushed apart', () => {
  const w = mk();
  w.on.fill(0); w.on[9] = 1; w.on[10] = 1;
  World.place(w, 9, 50, 34);
  World.place(w, 10, 50, 34);
  for (let i = 0; i < 30; i++) World.stepPlayers(w, 0.1);
  assert.ok(Math.hypot(w.px[9] - w.px[10], w.py[9] - w.py[10]) >= 1.6);
});

test('a kick with zero or negative speed gives no NaN', () => {
  for (const speed of [0, -5, NaN]) for (const loft of [0, 1]) {
    const w = mk();
    const T = World.kick(w, 9, 50, 34, { speed, loft });
    for (let i = 0; i < 50; i++) World.stepBall(w, 0.1);
    const b = w.ball;
    assert.ok([T, b.x, b.y, b.h, b.vx, b.vy, b.vh].every(Number.isFinite), `speed ${speed} loft ${loft}`);
  }
});

test('a wall stands shoulder to shoulder (one group), and nobody is shoved more than 0.5 m a tick', () => {
  const w = mk();
  w.on.fill(0);
  for (const p of [12, 13, 14]) { w.on[p] = 1; World.place(w, p, 80, 30 + (p - 12) * 0.65); w.group[p] = 1; }
  for (let i = 0; i < 10; i++) World.stepPlayers(w, 0.1);
  assert.ok(Math.abs(w.py[13] - w.py[12] - 0.65) < 1e-9 && Math.abs(w.py[14] - w.py[13] - 0.65) < 1e-9);
  // three players dropped on one spot: pushed apart, but no jumps
  const v = mk();
  v.on.fill(0);
  for (const p of [2, 3, 4]) { v.on[p] = 1; World.place(v, p, 50, 34); }
  for (let i = 0; i < 30; i++) {
    const x0 = [v.px[2], v.px[3], v.px[4]]; const y0 = [v.py[2], v.py[3], v.py[4]];
    World.stepPlayers(v, 0.1);
    for (let k = 0; k < 3; k++) assert.ok(Math.hypot(v.px[2 + k] - x0[k], v.py[2 + k] - y0[k]) <= 0.5 + 1e-9);
  }
  assert.ok(Math.hypot(v.px[2] - v.px[3], v.py[2] - v.py[3]) > 1.5);
});
