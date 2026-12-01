// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const World = require('../js/e2-world.js');
const Track = require('../js/e2-track.js');

const P = global.PLAYER_BY_ID;
const lineup = (formation, ids) => global.FORMATIONS[formation].map((slot, i) => ({ player: P[ids[i]], slot }));
const home = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const away = lineup('4-4-2', ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
const mk = () => World.create({ home: { lineup: home, tactic: undefined, bench: [] }, away: { lineup: away, tactic: undefined, bench: [] }, seed: 1 });
const mkOut = () => ({ pos: new Float32Array(44), ball: new Float32Array(3), ref: new Float32Array(2), flags: new Uint8Array(22) });

test('positions survive the round trip to within 5 cm', () => {
  const w = mk(); const tr = Track.create(); const out = mkOut();
  w.px[3] = 47.123; w.py[3] = 12.987; w.ball.x = 52.449; w.ball.y = 34.051; w.ball.h = 1.234;
  Track.push(tr, w, new Uint8Array(22), 50.55, 20.04);
  Track.sample(tr, 0, out);
  assert.ok(Math.abs(out.pos[6] - 47.123) <= 0.05);
  assert.ok(Math.abs(out.pos[7] - 12.987) <= 0.05);
  assert.ok(Math.abs(out.ball[0] - 52.449) <= 0.05);
  assert.ok(Math.abs(out.ball[2] - 1.234) <= 0.05);
  assert.ok(Math.abs(out.ref[0] - 50.55) <= 0.05);
  assert.ok(Math.abs(out.ref[1] - 20.04) <= 0.05);
});

test('positions are stored to the centimeter: a slow walker never shows as standing still', () => {
  assert.equal(Track.SCALE, 100);
  const w = mk(); const tr = Track.create(); const out = mkOut(); const f = new Uint8Array(22);
  w.px[3] = 47.123; w.py[3] = 12.987;
  Track.push(tr, w, f, 0, 0);
  Track.sample(tr, 0, out);
  assert.ok(Math.abs(out.pos[6] - 47.123) <= 0.005);
  assert.ok(Math.abs(out.pos[7] - 12.987) <= 0.005);
  // 0.5 m/s for 2 s: every 0.1 s frame shows the 5 cm step
  for (let i = 0; i < 20; i++) { w.px[3] += 0.05; Track.push(tr, w, f, 0, 0); }
  for (let i = 1; i < tr.n; i++) {
    const step = (tr.pos[i * 44 + 6] - tr.pos[(i - 1) * 44 + 6]) / Track.SCALE;
    assert.ok(Math.abs(step - 0.05) <= 0.011, `frame ${i}: step ${step}`);
  }
  // far off the pitch it clamps instead of wrapping into OFF
  w.ball.x = 400; w.ball.y = -400; Track.push(tr, w, f, 0, 0);
  assert.ok(tr.ball[(tr.n - 1) * 3] > 0 && tr.ball[(tr.n - 1) * 3 + 1] !== Track.OFF);
});

test('sampling between frames interpolates', () => {
  const w = mk(); const tr = Track.create(); const out = mkOut();
  const f = new Uint8Array(22);
  w.px[0] = 10; Track.push(tr, w, f, 0, 0);
  w.px[0] = 11; Track.push(tr, w, f, 0, 0);
  assert.ok(Math.abs(Track.sample(tr, 0.05, out).pos[0] - 10.5) <= 0.01);
  Track.sample(tr, 99, out); assert.ok(Math.abs(out.pos[0] - 11) <= 0.01);
  Track.sample(tr, -5, out); assert.ok(Math.abs(out.pos[0] - 10) <= 0.01);
});

test('flags come from the nearer frame', () => {
  const w = mk(); const tr = Track.create(); const out = mkOut();
  const f = new Uint8Array(22);
  Track.push(tr, w, f, 0, 0);
  f[4] = Track.HAS_BALL | Track.JUMP; Track.push(tr, w, f, 0, 0);
  assert.equal(Track.sample(tr, 0.03, out).flags[4], 0);
  assert.equal(Track.sample(tr, 0.07, out).flags[4], 5);
});

test('a 20-minute match fits in 3 MB', () => {
  const w = mk(); const tr = Track.create(); const f = new Uint8Array(22);
  for (let i = 0; i < 12500; i++) Track.push(tr, w, f, 0, 0);
  assert.equal(tr.n, 12500);
  assert.ok(Track.bytes(tr) < 3000000, `bytes ${Track.bytes(tr)}`);
});

test('a sent-off player stays off the pitch', () => {
  const w = mk(); const tr = Track.create(); const out = mkOut(); const f = new Uint8Array(22);
  Track.push(tr, w, f, 0, 0);
  w.on[5] = 0; Track.push(tr, w, f, 0, 0);
  Track.sample(tr, 0.05, out);
  assert.equal(out.pos[10], -32768);
  assert.equal(out.pos[11], -32768);
  Track.sample(tr, 0.01, out);
  assert.equal(out.pos[10], -32768);
});

test('storage grows in chunks and keeps old frames', () => {
  const w = mk(); const tr = Track.create(); const f = new Uint8Array(22); const out = mkOut();
  w.px[0] = 7; Track.push(tr, w, f, 0, 0);
  const first = tr.pos;
  for (let i = 0; i < 4096; i++) Track.push(tr, w, f, 0, 0);
  assert.notEqual(tr.pos, first);
  assert.ok(Math.abs(Track.sample(tr, 0, out).pos[0] - 7) <= 0.05);
});

test('a player walking off (LEAVING) is still written; once off he is OFF', () => {
  const w = mk(); const tr = Track.create(); const out = mkOut();
  const f = new Uint8Array(22);
  w.on[3] = 0; w.px[3] = 40; w.py[3] = -1;
  f[3] = Track.LEAVING;
  Track.push(tr, w, f, 0, 0);
  f[3] = 0;
  Track.push(tr, w, f, 0, 0);
  assert.deepEqual([tr.pos[6], tr.pos[7]], [40 * Track.SCALE, -1 * Track.SCALE]);
  assert.equal(tr.flags[3] & Track.LEAVING, Track.LEAVING);
  assert.deepEqual([tr.pos[44 + 6], tr.pos[44 + 7]], [Track.OFF, Track.OFF]);
  // (never interpolated into OFF)
  assert.equal(Track.sample(tr, 0.05, out).pos[6], Track.OFF);
});
