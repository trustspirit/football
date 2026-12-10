// The sense report's detectors on hand-built matches (events + a position track), and the engine
// held to them on real seeded matches.
const test = require('node:test');
const assert = require('node:assert');

global.window = global;
const Track = require('../js/e2-track.js');
const Sense = require('./e2-sense.js');

// A match of n frames. at(k) -> { ball: [x, y, h], holder: pid or -1, pos: { pid: [x, y] }, off: [pid] }
function build(n, at, events) {
  const track = Track.create();
  const flags = new Uint8Array(22);
  const world = { on: new Array(22).fill(true), px: new Float64Array(22), py: new Float64Array(22), ball: { x: 0, y: 0, h: 0 } };
  for (let k = 0; k < n; k++) {
    const f = at(k) || {};
    flags.fill(0);
    for (let p = 0; p < 22; p++) {
      world.on[p] = !(f.off && f.off.includes(p));
      const xy = f.pos && f.pos[p];
      world.px[p] = xy ? xy[0] : p < 11 ? 30 : 60; // (parked in midfield, far from both goals)
      world.py[p] = xy ? xy[1] : 4 + (p % 11) * 6;
    }
    const b = f.ball || [52, 34, 0];
    world.ball.x = b[0]; world.ball.y = b[1]; world.ball.h = b[2];
    if (f.holder >= 0) flags[f.holder] = Track.HAS_BALL;
    Track.push(track, world, flags, 50, 40);
  }
  return { events: events || [], track };
}
const lerp = (a, b, u) => a + (b - a) * Math.min(1, Math.max(0, u));

test('a corner 10 s after a corner for the same side is a corner chain', () => {
  const r = build(300, () => ({ ball: [105, 0, 0] }), [
    { type: 'corner', side: 'home', t: 5 }, { type: 'corner', side: 'home', t: 15 },
  ]);
  const d = Sense.detect(r);
  assert.deepStrictEqual(d.cornerChain, [5]);
  assert.strictEqual(d.counts.corners, 2);
});

test('corners 20 s apart, or for the other side, are no chain', () => {
  const r = build(400, () => ({ ball: [105, 0, 0] }), [
    { type: 'corner', side: 'home', t: 5 }, { type: 'corner', side: 'home', t: 25 }, { type: 'corner', side: 'away', t: 30 },
  ]);
  assert.deepStrictEqual(Sense.detect(r).cornerChain, []);
});

test('the ball taken 30 m out and back to the corner within 15 s is a corner return', () => {
  // corner at t = 2 from (105, 0): out to (80, 20) by t = 6, back at the far corner (105, 68) by t = 12
  const r = build(200, (k) => {
    const t = k / 10;
    if (t < 2) return { ball: [105, 0, 0] };
    if (t < 6) return { ball: [lerp(105, 80, (t - 2) / 4), lerp(0, 20, (t - 2) / 4), 0] };
    return { ball: [lerp(80, 104, (t - 6) / 6), lerp(20, 66, (t - 6) / 6), 0] };
  }, [{ type: 'corner', side: 'home', t: 2 }]);
  assert.deepStrictEqual(Sense.detect(r).cornerReturn, [2]);
});

test('a corner cleared up the pitch is no corner return', () => {
  const r = build(200, (k) => ({ ball: [lerp(105, 40, (k / 10 - 2) / 6), lerp(0, 30, (k / 10 - 2) / 6), 0] }), [{ type: 'corner', side: 'home', t: 2 }]);
  assert.deepStrictEqual(Sense.detect(r).cornerReturn, []);
});

test('a man who gets it in front of goal and runs it to the corner flag is a carry away', () => {
  // home's 9 gets it at (95, 34) at t = 1 and has it at (101, 60) by t = 6
  const r = build(100, (k) => {
    const t = k / 10;
    if (t < 1) return {};
    const x = lerp(95, 101, (t - 1) / 5); const y = lerp(34, 60, (t - 1) / 5);
    return t <= 6 ? { ball: [x + 0.5, y, 0], holder: 9, pos: { 9: [x, y] } } : { ball: [70, 30, 0] };
  });
  assert.deepStrictEqual(Sense.detect(r).carryAway, [1]);
});

test('the same run by the away side at the other end is a carry away too', () => {
  const r = build(100, (k) => {
    const t = k / 10;
    if (t < 1) return {};
    const x = lerp(10, 4, (t - 1) / 5); const y = lerp(34, 8, (t - 1) / 5);
    return t <= 6 ? { ball: [x - 0.5, y, 0], holder: 20, pos: { 20: [x, y] } } : { ball: [40, 30, 0] };
  });
  assert.deepStrictEqual(Sense.detect(r).carryAway, [1]);
});

test('a carry at goal from the edge of the box is no carry away', () => {
  const r = build(100, (k) => {
    const t = k / 10;
    if (t < 1) return {};
    const x = lerp(88, 99, (t - 1) / 3);
    return t <= 4 ? { ball: [x + 0.5, 34, 0], holder: 9, pos: { 9: [x, 34] } } : { ball: [70, 30, 0] };
  });
  assert.deepStrictEqual(Sense.detect(r).carryAway, []);
});

test('a ball struck to where nobody is and out of play is a pass to nobody', () => {
  // 9 has it at (60, 30) until t = 2, then it runs at 20 m/s to the touchline and out; no event follows
  const r = build(120, (k) => {
    const t = k / 10;
    if (t < 2) return { ball: [60.5, 30, 0], holder: 9, pos: { 9: [60, 30] } };
    return { ball: [60.5, Math.max(-2, 30 - (t - 2) * 20), 0], pos: { 9: [60, 30] } };
  }, [{ type: 'throwin', side: 'away', t: 8 }]);
  assert.deepStrictEqual(Sense.detect(r).passToNobody, [2]);
});

test('a ball struck and recorded as a pass is no pass to nobody', () => {
  const r = build(120, (k) => {
    const t = k / 10;
    if (t < 2) return { ball: [60.5, 30, 0], holder: 9, pos: { 9: [60, 30] } };
    if (t < 3) return { ball: [60.5 + (t - 2) * 15, 30, 0], pos: { 9: [60, 30] } };
    return { ball: [75.5, 30, 0], holder: 8, pos: { 8: [75, 30], 9: [60, 30] } };
  }, [{ type: 'pass', kind: 'short', side: 'home', from: 9, to: 8, t: 3 }]);
  assert.deepStrictEqual(Sense.detect(r).passToNobody, []);
});

test('a ball played 25 m back from the final third with nobody near him is a free back pass', () => {
  const at = (k) => {
    const t = k / 10;
    if (t < 2) return { ball: [90.5, 30, 0], holder: 9, pos: { 9: [90, 30], 5: [65, 30] } };
    if (t < 3.5) return { ball: [lerp(90, 65, (t - 2) / 1.5), 30, 0], pos: { 9: [90, 30], 5: [65, 30] } };
    return { ball: [65.5, 30, 0], holder: 5, pos: { 9: [90, 30], 5: [65, 30] } };
  };
  const r = build(80, at, [{ type: 'pass', kind: 'short', side: 'home', from: 9, to: 5, t: 3.5 }]);
  assert.deepStrictEqual(Sense.detect(r).backPassFree, [2]);
  // the same pass with a defender 3 m from him: he was closed down, it makes sense
  const pressed = build(80, (k) => { const f = at(k); f.pos[14] = [92, 32]; return f; }, [{ type: 'pass', kind: 'short', side: 'home', from: 9, to: 5, t: 3.5 }]);
  assert.deepStrictEqual(Sense.detect(pressed).backPassFree, []);
});

test('a match with no events, and one with a man sent off, give empty lists and no NaN', () => {
  for (const r of [build(50, () => ({})), build(50, () => ({ off: [3, 15] })), { events: [], track: Track.create() }]) {
    const d = Sense.detect(r);
    for (const k of Sense.DETECTORS) {
      assert.deepStrictEqual(d[k], [], k);
    }
    assert.strictEqual(d.counts.corners, 0);
  }
});

// ---- the engine held to the detectors: seeds 1..16, strong vs weaker (one run, shared) ----
let pooled = null;
const pool = () => pooled || (pooled = Sense.run(1, 17));

// (18 % before the fix, about 12 % since; 15 % leaves room for the sample of some 115 corners)
test('no more than 15 % of corners are followed by another within 15 s', () => {
  const t = pool();
  assert.ok(t.corners >= 80, `only ${t.corners} corners in 16 matches`);
  const share = t.cornerChain.length / t.corners;
  assert.ok(share <= 0.15, `${t.cornerChain.length} of ${t.corners} corners (${(100 * share).toFixed(1)} %) were followed by another`);
});

test('a man who gets it in front of goal hardly ever runs it away to the corner flag', () => {
  const t = pool();
  assert.ok(t.carryAway.length <= 2, `${t.carryAway.length} carries away from goal in 16 matches: ${t.carryAway.slice(0, 6).map(([s, x]) => `${s}:${x}`).join(' ')}`);
});
