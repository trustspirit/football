// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Sim = require('../js/sim.js');
const Track = require('../js/e2-track.js');
const Rules = require('../js/e2-rules.js');
const Engine = require('../js/engine.js');

const P = global.PLAYER_BY_ID;
const lineup = (formation, ids) => global.FORMATIONS[formation].map((slot, i) => ({ player: P[ids[i]], slot }));
const strong = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const weaker = lineup('4-4-2', ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
const W = 105;
const H = 68;

// one cached match per seed (the slow part)
const cache = {};
const play = (seed) => (cache[seed] = cache[seed] || Engine.simulate(strong, weaker, seed));
const SEEDS = [1, 2, 3, 4, 5, 6];

const frameOf = (t) => Math.round(t * 10);
const ballAt = (tr, f) => ({ x: tr.ball[f * 3] / 10, y: tr.ball[f * 3 + 1] / 10, h: tr.ball[f * 3 + 2] / 10 });
const posAt = (tr, f, p) => ({ x: tr.pos[f * 44 + 2 * p] / 10, y: tr.pos[f * 44 + 2 * p + 1] / 10 });
const ownerAt = (tr, f) => {
  for (let p = 0; p < 22; p++) if (tr.flags[f * 22 + p] & Track.HAS_BALL) return p;
  return -1;
};

test('a match runs to full time and returns the old result shape', () => {
  const r = play(1);
  const old = Sim.simulate(strong, weaker, 1);
  assert.deepEqual(Object.keys(r).sort(), [...Object.keys(old), 'track'].sort());
  const k = r.events[0];
  assert.equal(k.type, 'kickoff');
  assert.equal(k.side, 'home');
  assert.equal(k.minute, 0);
  assert.ok(Number.isInteger(k.holder) && k.holder >= 0 && k.holder < 11);
  const end = r.events.at(-1);
  assert.equal(end.type, 'end');
  assert.deepEqual(end.score, r.score);
  assert.equal(end.minute, 90);
  assert.ok(end.plus >= 1 && end.plus <= 6, `plus ${end.plus}`);
  assert.equal(r.events.filter((e) => e.type === 'half').length, 1);
  assert.equal(r.events.filter((e) => e.type === 'added').length, 2);
  const half = r.events.findIndex((e) => e.type === 'half');
  assert.deepEqual([r.events[half + 1].type, r.events[half + 1].side, r.events[half + 1].minute], ['kickoff', 'away', 45]);
  // player references are lineup indices
  for (const e of r.events) {
    for (const f of ['from', 'to', 'by', 'holder', 'assist', 'keeper']) {
      if (e[f] != null) assert.ok(Number.isInteger(e[f]) && e[f] >= 0 && e[f] < 11, `${e.type}.${f} = ${e[f]}`);
    }
  }
  assert.ok(r.track.n > 11000, `track frames ${r.track.n}`);
  assert.ok(r.ratings.players.length === 22 && r.ratings.mom);
  assert.equal(r.referee.name, old.referee.name);
  assert.deepEqual(r.form, old.form);
});

test('same seed, same match; streamed equals one go', () => {
  const a = Engine.simulate(strong, weaker, 11);
  const b = Engine.simulate(strong, weaker, 11);
  assert.equal(JSON.stringify(a.events), JSON.stringify(b.events));
  const m = Engine.create(strong, weaker, 11);
  const got = [];
  got.push(...m.advance(1));
  got.push(...m.advance(37.3));
  for (let t = 100; !m.done; t += 123.4) {
    const evs = m.advance(t);
    for (const e of evs) assert.ok(e.t <= t + 1e-9, `event at ${e.t} after advance(${t})`);
    got.push(...evs);
    assert.ok(m.t <= t + 1e-9 || m.done);
  }
  got.push(...m.advance(Infinity));
  const c = m.result();
  assert.equal(JSON.stringify(got), JSON.stringify(a.events));
  assert.equal(JSON.stringify(c.events), JSON.stringify(a.events));
  assert.deepEqual(c.score, a.score);
  assert.equal(c.track.n, a.track.n);
  const n = a.track.n;
  assert.deepEqual(c.track.pos.subarray(0, n * 44), a.track.pos.subarray(0, n * 44));
  assert.deepEqual(c.track.ball.subarray(0, n * 3), a.track.ball.subarray(0, n * 3));
  assert.deepEqual(c.track.flags.subarray(0, n * 22), a.track.flags.subarray(0, n * 22));
  assert.deepEqual(c.track.ref.subarray(0, n * 2), a.track.ref.subarray(0, n * 2));
});

test('time only moves forward and every event has a time', () => {
  for (const s of SEEDS) {
    const r = play(s);
    let t = -1;
    let clock = -1;
    for (const e of r.events) {
      assert.equal(typeof e.t, 'number', `${e.type} without t`);
      assert.ok(e.t >= t, `seed ${s}: ${e.type} at ${e.t} after ${t}`);
      t = e.t;
      assert.ok(Number.isInteger(e.minute), `${e.type} minute ${e.minute}`);
      // as the old engine: the half-time whistle reads 45 (no plus) after the 45+x events
      if (e.type === 'half') { assert.equal(e.minute, 45); clock = 45; continue; }
      const c = e.minute + (e.plus || 0) / 100;
      assert.ok(c >= clock, `seed ${s}: clock ${e.minute}+${e.plus} after ${clock}`);
      clock = c;
    }
    assert.ok(r.track.n >= frameOf(t), 'track covers the events');
  }
  const m = Engine.create(strong, weaker, 4);
  m.advance(Infinity);
  const k1 = m.events[0].t;
  assert.deepEqual(m.minuteAt(k1 + 300), { minute: 22, plus: 0 });
  assert.deepEqual(m.minuteAt(k1 + 600), { minute: 45, plus: 0 });
  assert.deepEqual(m.minuteAt(k1 + 614), { minute: 45, plus: 1 });
  assert.deepEqual(m.minuteAt(m.t), { minute: 90, plus: m.events.at(-1).plus });
});

test('the score matches the goal events and the stats add up', () => {
  let goals = 0; let shots = 0; let passes = 0;
  for (const s of SEEDS) {
    const r = play(s);
    for (const side of ['home', 'away']) {
      const ev = r.events.filter((e) => e.side === side);
      const st = r.stats[side];
      assert.equal(ev.filter((e) => e.type === 'goal').length, r.score[side]);
      assert.equal(st.goals, r.score[side]);
      assert.ok(st.passes >= st.completed, `${side} passes ${st.passes} < completed ${st.completed}`);
      assert.equal(st.completed, ev.filter((e) => e.type === 'pass').length);
      assert.equal(st.shots, ev.filter((e) => ['goal', 'save', 'miss'].includes(e.type)).length);
      assert.equal(st.onTarget, ev.filter((e) => ['goal', 'save'].includes(e.type)).length);
      goals += r.score[side]; shots += st.shots; passes += st.completed;
    }
    for (const g of r.events.filter((e) => e.type === 'goal')) {
      assert.ok(g.xg > 0 && g.xg < 1 && g.x >= 0 && g.x <= 100 && typeof g.aimY === 'number');
      assert.ok(['shot', 'long', 'header'].includes(g.kind));
    }
  }
  // scores must be possible at all (balance is Task 11)
  assert.ok(shots > 0 && passes > 0, `shots ${shots} passes ${passes}`);
});

test('the ball is never in two places', () => {
  for (const s of SEEDS) {
    const r = play(s);
    const tr = r.track;
    const shotT = r.events.filter((e) => ['goal', 'save', 'miss'].includes(e.type)).map((e) => e.t);
    const nearShot = (t) => shotT.some((st) => Math.abs(st - t) <= 0.5 + 1e-9);
    for (let f = 1; f < tr.n; f++) {
      const a = ballAt(tr, f - 1);
      const b = ballAt(tr, f);
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const lim = nearShot(f / 10) || nearShot((f - 1) / 10) ? 4.5 : 3.5;
      assert.ok(d <= lim, `seed ${s}: ball moved ${d.toFixed(2)} m at frame ${f} (t ${f / 10})`);
      const o = ownerAt(tr, f);
      if (o >= 0) {
        const p = posAt(tr, f, o);
        const dd = Math.hypot(p.x - b.x, p.y - b.y);
        assert.ok(dd <= 1.5, `seed ${s}: ball ${dd.toFixed(2)} m from its owner at frame ${f}`);
      }
    }
  }
});

test('receivers meet the ball: passes are not lost after rolling past the man they were for', () => {
  let ic = 0; let passedBy = 0; let att = 0; let comp = 0;
  for (const s of SEEDS) {
    const r = play(s);
    const tr = r.track;
    att += r.stats.home.passes + r.stats.away.passes;
    comp += r.stats.home.completed + r.stats.away.completed;
    for (const e of r.events) {
      if (e.type !== 'intercept') continue;
      ic++;
      const f = frameOf(e.t);
      const fp = (e.side === 'home' ? 0 : 11) + e.from;
      const rp = (e.side === 'home' ? 0 : 11) + e.to;
      let k = f - 1;
      while (k > 0 && !(tr.flags[k * 22 + fp] & Track.HAS_BALL) && f - k < 100) k--;
      // the ball came within 2 m of him, low, at least 0.2 s before it was cut out
      for (let g = k + 1; g <= f - 2; g++) {
        const b = ballAt(tr, g); const q = posAt(tr, g, rp);
        if (Math.hypot(b.x - q.x, b.y - q.y) < 2 && b.h < 2) { passedBy++; break; }
      }
    }
  }
  // before the fix: 23.8 % of interceptions, completion 60 %
  assert.ok(passedBy / ic < 0.12, `${passedBy} of ${ic} interceptions came after the ball passed the receiver`);
  assert.ok(comp / att >= 0.65, `completion ${(comp / att * 100).toFixed(1)} %`);
});

test('the pitch adds no goals: goals scored follow the goals drawn by Rules.shotOutcome', () => {
  const draw = Rules.shotOutcome;
  let drawn = 0;
  Rules.shotOutcome = function (...args) {
    const r = draw.apply(this, args);
    if (r.goal) drawn++;
    return r;
  };
  let scored = 0;
  try {
    for (let s = 201; s <= 210; s++) {
      const r = Engine.simulate(strong, weaker, s);
      // (all goals: the rare cross that drifts in without a shot is not drawn, and is within the margin)
      scored += r.events.filter((e) => e.type === 'goal').length;
    }
  } finally {
    Rules.shotOutcome = draw;
  }
  // a keeper who cannot reach a drawn save concedes, but that goal is owed back: at most the
  // goals still owed when a match ends separate the two
  assert.ok(Math.abs(scored - drawn) <= Math.max(3, drawn * 0.1), `scored ${scored}, drawn ${drawn}`);
});

test('nobody on the pitch moves more than 1.5 m in a frame (no teleporting, keepers dive)', () => {
  for (const s of SEEDS) {
    const tr = play(s).track;
    for (let f = 1; f < tr.n; f++) {
      for (let p = 0; p < 22; p++) {
        const x0 = tr.pos[(f - 1) * 44 + 2 * p]; const x1 = tr.pos[f * 44 + 2 * p];
        if (x0 === Track.OFF || x1 === Track.OFF) continue; // sent off / substituted
        const a = posAt(tr, f - 1, p); const b = posAt(tr, f, p);
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        assert.ok(d <= 1.5, `seed ${s}: pid ${p} moved ${d.toFixed(2)} m at frame ${f} (t ${f / 10})`);
      }
    }
  }
});

test('corners are taken from the side the ball went out', () => {
  let n = 0;
  for (const s of SEEDS) {
    const r = play(s);
    const tr = r.track;
    for (const c of r.events.filter((e) => e.type === 'corner')) {
      const fc = frameOf(c.t);
      let fo = fc;
      while (fo > 0) {
        const b = ballAt(tr, fo);
        if (b.x < 0 || b.x > W) break;
        fo--;
      }
      // the last frame the ball was over the byline before the kick
      while (fo > 0 && ballAt(tr, fo).x >= 0 && ballAt(tr, fo).x <= W) fo--;
      const out = ballAt(tr, fo);
      const spot = ballAt(tr, fc);
      assert.ok(out.x < 0 || out.x > W, `seed ${s}: no exit found before the corner at ${c.t}`);
      assert.equal(out.y < H / 2, spot.y < H / 2, `seed ${s}: out at y ${out.y}, corner from y ${spot.y}`);
      assert.ok(spot.y < 1 || spot.y > H - 1, `corner spot y ${spot.y}`);
      assert.equal(c.top, spot.y < H / 2);
      n++;
    }
  }
  assert.ok(n > 0, 'no corners in the sample');
});

test('kick-off waits until both sides are lined up', () => {
  for (const s of SEEDS.slice(0, 3)) {
    const r = play(s);
    const tr = r.track;
    const kos = r.events.filter((e) => e.type === 'kickoff');
    assert.ok(kos.length >= 2);
    for (const k of kos) {
      const f = frameOf(k.t);
      const b = ballAt(tr, f);
      assert.ok(Math.hypot(b.x - W / 2, b.y - H / 2) < 0.3, `ball at ${b.x},${b.y}`);
      for (let p = 0; p < 22; p++) {
        const side = p < 11 ? 'home' : 'away';
        const q = posAt(tr, f, p);
        const own = side === 'home' ? q.x <= W / 2 + 0.05 : q.x >= W / 2 - 0.05;
        assert.ok(own, `seed ${s} kick-off ${k.t}: pid ${p} in the other half (${q.x})`);
        if (side !== k.side) {
          const d = Math.hypot(q.x - W / 2, q.y - H / 2);
          assert.ok(d >= 9.15 - 0.1, `seed ${s}: pid ${p} inside the centre circle (${d.toFixed(2)})`);
        }
      }
      // and the whistle went 0.5 s after they were set: the frame before was lined up too
      const f0 = f - 5;
      for (let p = 0; p < 22; p++) {
        const q = posAt(tr, f0, p);
        const side = p < 11 ? 'home' : 'away';
        assert.ok(side === 'home' ? q.x <= W / 2 + 0.05 : q.x >= W / 2 - 0.05, `pid ${p} not set 0.5 s before`);
      }
    }
  }
});

test('every kick-off gets taken, whatever the shapes and tactics', () => {
  // (the 15 s guard that puts everyone on his spot must never be needed: under 15 s each, and the
  // no-teleport test below would catch it in the standard matches)
  // these once deadlocked: a striker pushed out of the circle onto a midfielder's spot, and the
  // kicker and an opposing striker walking into each other head on
  const att = { mentality: 'attacking', style: 'direct', press: 'high' };
  const def = { mentality: 'defensive', style: 'possession', press: 'low' };
  const ctr = { mentality: 'balanced', style: 'counter', press: 'mid' };
  const ids = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
  const cases = [
    [lineup('4-3-3', ids), 8 * 7919, { home: ctr, away: att }],
    [lineup('4-2-3-1', ids), 6 * 7919, { home: att, away: def }],
  ];
  for (const [away, seed, tac] of cases) {
    const m = Engine.create(strong, away, seed, tac, { stamina: true });
    m.advance(2000);
    assert.ok(m.done, `seed ${seed} still going at ${m.t} s`);
    const evs = m.events;
    assert.ok(evs[0].t < 2, `first kick-off at ${evs[0].t}`);
    let from = 0;
    for (const e of evs) {
      if (e.type === 'goal') from = e.t + 3;
      if (e.type === 'half') from = e.t;
      if (e.type === 'kickoff') assert.ok(e.t - from < 15, `seed ${seed}: kick-off set-up took ${(e.t - from).toFixed(1)} s`);
    }
  }
});

test('the whistle waits for a penalty and for the attack in progress', () => {
  let waited = 0; let onTime = 0;
  for (const s of SEEDS) {
    const r = play(s);
    const tr = r.track;
    const boards = r.events.filter((e) => e.type === 'added');
    const whistles = r.events.filter((e) => e.type === 'half' || e.type === 'end');
    assert.equal(boards.length, 2);
    for (let h = 0; h < 2; h++) {
      const board = boards[h];
      assert.ok(board.extra >= 1 && board.extra <= 4, `extra ${board.extra}`);
      assert.equal(board.minute, h === 0 ? 45 : 90);
      const limit = board.t + (board.extra * 600) / 45;
      const wt = whistles[h].t;
      assert.ok(wt >= limit - 0.15, `seed ${s}: whistle ${wt} before time ${limit}`);
      // never more than 1.5 minutes on the clock past it (20 s of sim time)
      assert.ok(wt <= limit + 20 + 0.25, `seed ${s}: whistle ${wt} long after ${limit}`);
      const f = frameOf(limit);
      const o = ownerAt(tr, f);
      const b = ballAt(tr, f);
      if (wt > limit + 0.25) {
        waited++;
        // he waited: an attack was on in the opposition half when time ran out
        if (o >= 0) {
          const att = o < 11 ? b.x > W / 2 : b.x < W / 2;
          assert.ok(att, `seed ${s}: waited although the ball was in ${o < 11 ? 'home' : 'away'}'s own half`);
        }
      } else {
        onTime++;
        if (o >= 0) {
          const own = o < 11 ? b.x <= W / 2 + 1 : b.x >= W / 2 - 1;
          // blew at once while a side was on the ball: it must have been in its own half
          assert.ok(own, `seed ${s}: blew in the middle of an attack (owner ${o}, ball x ${b.x})`);
        }
      }
    }
  }
  assert.ok(waited > 0, 'no half ever waited for an attack');
  assert.ok(onTime > 0, 'no half ended on time');
});

test('a whole match is simulated within budget', () => {
  Engine.simulate(strong, weaker, 100); // warm up
  const t0 = process.hrtime.bigint();
  for (let s = 101; s <= 105; s++) Engine.simulate(strong, weaker, s);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 5;
  assert.ok(ms < 300, `${ms.toFixed(1)} ms per match`);
});
