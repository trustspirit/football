// Shared team shape and pitch control (js/shape.js), used by both the engine and the playback.
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const Shape = require('../js/shape.js');

const def = (x, y, speed = 7) => ({ p: { x, y }, speed });
const from = { x: 30, y: 34 };
const to = { x: 50, y: 34 };

test('an open pass is safe, one through a defender standing in the lane is not', () => {
  const open = Shape.passSafety(from, to, [def(40, 50), def(70, 20)], false);
  const blocked = Shape.passSafety(from, to, [def(40, 34.5), def(70, 20)], false);
  assert.ok(open.safe > 0.8, `open ${open.safe.toFixed(2)}`);
  assert.ok(blocked.safe < 0.2, `blocked ${blocked.safe.toFixed(2)}`);
  assert.deepEqual(blocked.threat.p, { x: 40, y: 34.5 }, 'the man in the lane is the one who wins it');
});

test('a marker behind the receiver is less of a risk than one in front of him', () => {
  const behind = Shape.passSafety(from, to, [def(52.5, 34)], false).safe;
  const inFront = Shape.passSafety(from, to, [def(46, 34)], false).safe;
  assert.ok(behind > inFront + 0.2, `behind ${behind.toFixed(2)} vs in front ${inFront.toFixed(2)}`);
});

test('a lofted ball goes over the lane, but not over a man waiting where it lands', () => {
  const far = { x: 70, y: 34 };
  const inLane = [def(50, 34)];
  assert.ok(Shape.passSafety(from, far, inLane, true).safe > Shape.passSafety(from, far, inLane, false).safe + 0.3);
  assert.ok(Shape.passSafety(from, far, [def(69, 34)], true).safe < 0.4);
});

test('a quicker defender closes the same gap more often', () => {
  const slow = Shape.passSafety(from, to, [def(44, 40, 6)], false).safe;
  const quick = Shape.passSafety(from, to, [def(44, 40, 8.4)], false).safe;
  assert.ok(quick < slow, `quick ${quick.toFixed(2)} vs slow ${slow.toFixed(2)}`);
});

test('team shape: the block follows the ball, the side on the ball pushes on', () => {
  const slot = { role: 'MID', x: 45, y: 50 };
  const tac = { mentality: 'balanced', press: 'mid' };
  const deep = Shape.shapeSpot(slot, tac, 30, 50, true).d;
  const high = Shape.shapeSpot(slot, tac, 70, 50, true).d;
  const without = Shape.shapeSpot(slot, tac, 70, 50, false).d;
  assert.ok(high > deep + 10, `ball high ${high.toFixed(1)} vs deep ${deep.toFixed(1)}`);
  assert.ok(high > without, 'in possession the side is further up than out of it');
});

test('the array version of pass safety matches the object version', () => {
  const defs = [def(40, 34.5), def(52.5, 34), def(70, 20, 8.4)];
  const dx = Float64Array.from(defs.map((d) => d.p.x));
  const dy = Float64Array.from(defs.map((d) => d.p.y));
  const ds = Float64Array.from(defs.map((d) => d.speed));
  for (const air of [false, true]) {
    const a = Shape.passSafety(from, to, defs, air).safe;
    const b = Shape.passSafetyXY(from.x, from.y, to.x, to.y, dx, dy, ds, defs.length, air);
    assert.ok(Math.abs(a - b) < 1e-9, `${air}: ${a} vs ${b}`);
  }
});
