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

test('a pass played first time is not measured from where he had the ball earlier', () => {
  // 9 has it unmarked at (92, 30), lays it off to 8, and 4 s later plays 8's return first time
  // (never holding it) from (75, 30) back to 5: no free back pass from the final third
  const r = build(120, (k) => {
    const t = k / 10;
    const pos = { 9: t < 3 ? [92, 30] : [75, 30], 8: [85, 36], 5: [70, 30] };
    if (t < 2) return { ball: [92.5, 30, 0], holder: 9, pos };
    if (t < 3) return { ball: [lerp(92, 85, t - 2), lerp(30, 36, t - 2), 0], pos };
    if (t < 5) return { ball: [85.5, 36, 0], holder: 8, pos };
    if (t < 6) return { ball: [lerp(85, 75, t - 5), lerp(36, 30, t - 5), 0], pos };
    if (t < 7) return { ball: [lerp(75, 70, t - 6), 30, 0], pos };
    return { ball: [70.5, 30, 0], holder: 5, pos };
  }, [
    { type: 'pass', kind: 'short', side: 'home', from: 9, to: 8, t: 3 },
    { type: 'pass', kind: 'short', side: 'home', from: 8, to: 9, t: 6 },
    { type: 'pass', kind: 'short', side: 'home', from: 9, to: 5, t: 7 },
  ]);
  assert.deepStrictEqual(Sense.detect(r).backPassFree, []);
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

test('a keeper who sends the ball back towards his own line, or to a man of the other side', () => {
  const back = build(60, (k) => { const t = k / 10; return t < 2 ? { ball: [5.4, 34, 0], holder: 0, pos: { 0: [5, 34] } } : { ball: [5.4 - (t - 2) * 9, 34 + (t - 2) * 6, 0], pos: { 0: [5, 34] } }; });
  assert.deepStrictEqual(Sense.detect(back).keeperBack, [2]);
  const into = build(60, (k) => { const t = k / 10; if (t < 2) return { ball: [5.4, 34, 0], holder: 0, pos: { 0: [5, 34], 20: [8, 34] } }; return { ball: [8, 34, 0], holder: 20, pos: { 0: [5, 34], 20: [8, 34] } }; });
  const d = Sense.detect(into); assert.deepStrictEqual(d.keeperInto, [2]); assert.deepStrictEqual(d.keeperBack, []); assert.deepStrictEqual(d.intoMan, []);
  const out = build(60, (k) => { const t = k / 10; if (t < 2) return { ball: [5.4, 34, 0], holder: 0, pos: { 0: [5, 34], 3: [22, 20] } }; if (t < 3) return { ball: [lerp(5.4, 22, t - 2), lerp(34, 20, t - 2), 0], pos: { 0: [5, 34], 3: [22, 20] } }; return { ball: [22.4, 20, 0], holder: 3, pos: { 0: [5, 34], 3: [22, 20] } }; });
  const ok = Sense.detect(out); assert.deepStrictEqual([ok.keeperBack, ok.keeperInto], [[], []]);
});

test('a defender who plays it over his own goal line from far out, a ball struck at the man in front, a ping-pong', () => {
  const own = build(160, (k) => { const t = k / 10; if (t < 2) return { ball: [14, 30, 0], pos: { 3: [14, 31], 20: [25, 40] } }; if (t < 4) return { ball: [14 - (t - 2) * 8, 30 - (t - 2) * 4, 0], pos: { 3: [14, 31], 20: [25, 40] } }; return { ball: [0.3, 0.3, 0] }; }, [{ type: 'corner', side: 'away', t: 12 }]);
  assert.strictEqual(Sense.detect(own).behindOwn.length, 1);
  const man = build(60, (k) => { const t = k / 10; return t < 2 ? { ball: [40.4, 30, 0], holder: 6, pos: { 6: [40, 30], 14: [42, 30] } } : t < 2.1 ? { ball: [41.6, 30, 0], pos: { 6: [40, 30], 14: [42, 30] } } : { ball: [42, 30, 0], holder: 14, pos: { 6: [40, 30], 14: [42, 30] } }; });
  assert.deepStrictEqual(Sense.detect(man).intoMan, [2]);
  const ping = build(80, (k) => ({ ball: [50, 30, 0], holder: Math.floor(k / 8) % 2 ? 14 : 6, pos: { 6: [49.5, 30], 14: [50.5, 30] } }));
  assert.ok(Sense.detect(ping).pinball.length >= 1);
});

test('the goal open in front of him and he plays it back', () => {
  const at = (block) => build(60, (k) => { const t = k / 10; const pos = { 9: [95, 33], 8: [84, 36], 11: [103, 34], ...(block ? { 14: [98, 33.5] } : {}) }; if (t < 2) return { ball: [95.4, 33, 0], holder: 9, pos }; if (t < 3) return { ball: [lerp(95.4, 84, t - 2), lerp(33, 36, t - 2), 0], pos }; return { ball: [84.4, 36, 0], holder: 8, pos }; });
  assert.deepStrictEqual(Sense.detect(at(false)).openGoalBack, [2]); assert.deepStrictEqual(Sense.detect(at(true)).openGoalBack, []);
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

test('nobody plays nonsense: keepers, clearances, passes, chances', () => {
  const t = pool(); const where = (k) => `${t[k].length} ${k} in 16 matches: ${t[k].slice(0, 6).map(([s, x]) => `${s}:${x}`).join(' ')}`;
  const most = { keeperBack: 1, keeperInto: 3, behindOwn: 14, intoMan: 12, openGoalBack: 6, pinball: 9 }; // (they were 25, 52, 23, 65, 12, 36)
  for (const [k, n] of Object.entries(most)) assert.ok(t[k].length <= n, where(k));
});

test('a keeper with the ball in his hands is left alone, stays in his box and finds a team-mate', () => {
  let n = 0; let thrown = 0; let kept = 0; let walked = 0; let crowd = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const m = Sense.create(seed); let k = -1; let at = 0; let far = false; const sent = [];
    while (!m.done) {
      m.advance(m.t + 0.1); const w = m.world; const h = w.hands;
      if (h >= 0) {
        assert.equal(w.ball.owner, h); const d = h ? 105 - w.px[h] : w.px[h]; assert.ok(d < 16.6 && Math.abs(w.py[h] - 34) < 20.3, `${seed}: out of his box with it at ${m.t}`);
        if (h !== k) { k = h; at = m.t; n++; } far = m.t - at > 2;
        if (far) { walked++; for (let q = h ? 0 : 11, e = q + 11; q < e; q++) if (w.on[q] && Math.hypot(w.px[q] - w.px[h], w.py[q] - w.py[h]) < 4) { crowd++; break; } }
        assert.ok(m.t - at < 7.5, `${seed}: he keeps it for ever at ${m.t}`);
      } else { if (k >= 0) sent.push([k, m.t, w.ball.x, w.ball.y]); k = -1; }
    }
    for (const [h, t, x, y] of sent) {
      const e = m.events.find((v) => v.t > t - 0.01 && ['pass', 'intercept', 'throwin', 'foul', 'half', 'end'].includes(v.type)); if (!e || !['pass', 'intercept'].includes(e.type) || e.from !== 0 || (e.side === 'home') !== (h === 0)) continue;
      const f = Math.round(e.t * 10); if (Math.hypot(m.track.ball[f * 3] / Track.SCALE - x, m.track.ball[f * 3 + 1] / Track.SCALE - y) > 36) continue; thrown++; if (e.type === 'pass') kept++;
    }
  }
  assert.ok(n > 80, `${n} times`); assert.ok(crowd / walked < 0.12, `a man at his side ${((100 * crowd) / walked).toFixed(0)} % of the time`);
  assert.ok(thrown > 30 && kept / thrown > 0.9, `${kept} of ${thrown} short balls reach a team-mate`);
});

test('now and then a ball in the air is struck on the volley, side-on, over the head, or met with a diving header', () => {
  const n = {}; const N = 60;
  for (let seed = 1; seed <= N; seed++) for (const e of Sense.simulate(seed).events) if (e.tech) { n[e.tech] = (n[e.tech] || 0) + 1; assert.ok(['goal', 'save', 'miss'].includes(e.type)); assert.equal(e.kind === 'header', e.tech === 'diving', `${e.tech} ${e.kind}`); }
  const a = (k) => (n[k] || 0) / N; assert.ok(a('overhead') > 0.1 && a('overhead') < 0.7, `overhead ${a('overhead').toFixed(2)}`); assert.ok(a('scissors') > 0.1 && a('scissors') < 0.9, `scissors ${a('scissors').toFixed(2)}`); assert.ok(a('diving') > 0.1 && a('diving') < 1, `diving ${a('diving').toFixed(2)}`); assert.ok(a('volley') > 0.3 && a('volley') < 3.5, `volleys ${a('volley').toFixed(2)}`);
});

test('a blocked shot that comes back bounces off the man who blocked it, not in mid-air', () => {
  const Tr = Track; let n = 0; const far = [];
  for (let seed = 1; seed <= 20; seed++) {
    const r = Sense.simulate(seed); const tr = r.track;
    for (const e of r.events) {
      if (e.type !== 'miss' || !e.deflected) continue;
      const f = Math.min(tr.n - 1, Math.round(e.t * 10));
      // (it went behind: recorded as it crossed the line, a frame or two before the track shows it there)
      const gone = (g) => { const x = tr.ball[Math.min(tr.n - 1, g) * 3] / Tr.SCALE; return x <= 0.6 || x >= 104.4; };
      if (gone(f) || gone(f + 1) || gone(f + 2)) continue;
      // (smothered at his feet and back with a man within the tick: the track never shows it loose)
      let held = false;
      for (let p = 0; p < 22; p++) if (tr.flags[f * 22 + p] & Tr.HAS_BALL) held = true;
      if (held) continue;
      const q = (e.side === 'home' ? 11 : 0) + e.by;
      let d = 99;
      for (const g of [f - 1, f, f + 1]) {
        if (g < 0 || g >= tr.n || tr.pos[g * 44 + 2 * q] === Tr.OFF) continue;
        d = Math.min(d, Math.hypot(tr.ball[g * 3] / Tr.SCALE - tr.pos[g * 44 + 2 * q] / Tr.SCALE, tr.ball[g * 3 + 1] / Tr.SCALE - tr.pos[g * 44 + 2 * q + 1] / Tr.SCALE));
      }
      n++;
      if (d > 1.5) far.push(`${seed}:${e.t} ${d.toFixed(1)} m`);
    }
  }
  assert.ok(n >= 10, `only ${n} blocks came back in 20 matches`);
  // (he moves while a shot from range is on its way, and the ball is not teleported to him: one in
  // ten may bounce further off; before the fix 61 % were over 2 m away)
  assert.ok(far.length <= n * 0.1, `${far.length} of ${n} bounced over 1.5 m from the blocker: ${far.join(', ')}`);
});
