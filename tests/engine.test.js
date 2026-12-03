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
const World = require('../js/e2-world.js');
const Label = require('../js/e2-label.js');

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
// Every many-match run (worker threads, below) is declared with lazy(): kickAll() queues them all at
// once, right after the budget test has been timed, so the workers are busy while the other tests run.
const LAZY = [];
const lazy = (fn) => { let p = null; const get = () => p || (p = fn()); LAZY.push(get); return get; };
const kickAll = () => { for (const get of LAZY) get().catch(() => {}); };
const HALF_S = Engine.HALF_T / 10; // s of sim time per half

const frameOf = (t) => Math.round(t * 10);
const ballAt = (tr, f) => ({ x: tr.ball[f * 3] / Track.SCALE, y: tr.ball[f * 3 + 1] / Track.SCALE, h: tr.ball[f * 3 + 2] / Track.SCALE });
const posAt = (tr, f, p) => ({ x: tr.pos[f * 44 + 2 * p] / Track.SCALE, y: tr.pos[f * 44 + 2 * p + 1] / Track.SCALE });
const ownerAt = (tr, f) => {
  for (let p = 0; p < 22; p++) if (tr.flags[f * 22 + p] & Track.HAS_BALL) return p;
  return -1;
};

test('a whole match is simulated within budget', () => {
  Engine.simulate(strong, weaker, 100); // warm up
  const t0 = process.hrtime.bigint();
  for (let s = 101; s <= 105; s++) Engine.simulate(strong, weaker, s);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 5;
  // (timed first, on a quiet machine; then the many-match runs start in the background)
  kickAll();
  assert.ok(ms < 300, `${ms.toFixed(1)} ms per match`);
});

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
  assert.ok(r.track.n > 2 * Engine.HALF_T, `track frames ${r.track.n}`); // (two halves and stoppage time)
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
  const m = Engine.create(strong, weaker, 1); // (a first half with 14 s or more of added time)
  m.advance(Infinity);
  const k1 = m.events[0].t;
  assert.ok(m.events.find((e) => e.type === 'half').t > k1 + HALF_S + 14, 'the first half runs 14 s into added time');
  assert.deepEqual(m.minuteAt(k1 + HALF_S / 2), { minute: 22, plus: 0 });
  assert.deepEqual(m.minuteAt(k1 + HALF_S), { minute: 45, plus: 0 });
  assert.deepEqual(m.minuteAt(k1 + HALF_S + 14), { minute: 45, plus: 1 });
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
      assert.ok(['shot', 'long', 'header', 'freekick', 'penalty'].includes(g.kind), `goal kind ${g.kind}`);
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
      // (not one he let run under his foot: a poor first touch, flagged, is not a missed meeting)
      if (e.type !== 'intercept' || e.miscontrol) continue;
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
        if (tr.pos[f * 44 + 2 * p] === Track.OFF) continue; // (sent off)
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
        if (tr.pos[f0 * 44 + 2 * p] === Track.OFF) continue;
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
  // (and a sweep of shapes and tactics, with stamina: every set-up after a goal or half time, not
  // just these two matches', within 15 s)
  const forms = Object.keys(global.FORMATIONS); const TAC = [{}, att, def];
  for (let s = 47000; s < 47024; s++) cases.push([lineup(forms[s % 4], ids), s, { home: TAC[s % 3], away: TAC[(s + 1) % 3] }]);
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

test('the whistle waits for the attack in progress, never for one in its own half', () => {
  let waited = 0; let onTime = 0;
  for (const s of SEEDS) {
    const r = play(s);
    const tr = r.track;
    const boards = r.events.filter((e) => e.type === 'added');
    const whistles = r.events.filter((e) => e.type === 'half' || e.type === 'end');
    assert.equal(boards.length, 2);
    for (let h = 0; h < 2; h++) {
      const board = boards[h];
      // (at most 4 minutes in the first half; 5 in the second, with time wasted by a side ahead)
      assert.ok(board.extra >= 1 && board.extra <= (h === 0 ? 4 : 5), `extra ${board.extra}`);
      assert.equal(board.minute, h === 0 ? 45 : 90);
      const limit = board.t + (board.extra * HALF_S) / 45;
      const wt = whistles[h].t;
      assert.ok(wt >= limit - 0.15, `seed ${s}: whistle ${wt} before time ${limit}`);
      // never more than 1.5 minutes on the clock past it (or past a corner or free kick in the
      // attacking half given before time was up and taken after it: that attack plays out too; or a
      // penalty given in the attack he waited for, which is always taken)
      const late = r.events.filter((e) => (e.type === 'corner' || e.type === 'freekick' || e.type === 'penalty') && e.t >= limit && e.t <= wt).at(-1);
      const from = late ? late.t : limit;
      assert.ok(wt <= from + (1.5 * HALF_S) / 45 + 0.25, `seed ${s}: whistle ${wt} long after ${from}`);
      // (the engine's own tick for time up: the board's minutes in whole ticks, rounded up)
      const f = Math.ceil(limit * 10 - 1e-6);
      const o = ownerAt(tr, f);
      const b = ballAt(tr, f);
      // (it waited if it went a tick or more after time was up: an attack that ends on the very next
      // tick, the ball lost, was still waited for)
      if (wt > f / 10 + 0.05) {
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

// Time up with a corner or a free kick in the attacking half given: it is taken, the attack that
// follows plays out (under the 1.5 clock-minute play-on cap, counted from the kick), then the whistle.
// Each half is ticked through from the added-time board; a half whose whistle goes while such a
// restart is being set up is a failure.
const LATE = lazy(() => pool(1, 201, (c, s) => {
  const HALF_S = c.Engine.HALF_T / 10;
  const PLAY_ON_S = (1.5 * HALF_S) / 45;
  const m = c.Engine.create(c.strong, c.weaker, s);
  const out = { late: 0, skipped: [], long: [] };
  let limit = -1; let lastLate = -1; let prev = null;
  const pending = () => {
    const r = m.restart;
    if (!r) return null;
    const att = r.side === 'home' ? r.x > c.W / 2 : r.x < c.W / 2;
    return r.type === 'corner' || (r.type === 'freekick' && att) ? `${r.type} for ${r.side} at x ${r.x.toFixed(1)}` : null;
  };
  while (!m.done) {
    const evs = m.advance(limit < 0 ? m.t + 5 : m.t + 0.1);
    for (const e of evs) {
      if (e.type === 'added') limit = e.t + (e.extra * HALF_S) / 45;
      if ((e.type === 'corner' || e.type === 'freekick') && limit >= 0 && e.t >= limit) { out.late++; lastLate = e.t; }
      if (e.type === 'corner' || e.type === 'freekick') prev = null; // (taken in this same step, just before the whistle)
      if (e.type === 'half' || e.type === 'end') {
        const left = prev || (e.type === 'end' ? pending() : null);
        if (left) out.skipped.push(`seed ${s}: ${e.type} at ${e.t} with a ${left} not taken`);
        if (lastLate >= 0 && e.t > lastLate + PLAY_ON_S + 0.25) out.long.push(`seed ${s}: ${e.type} at ${e.t}, ${(e.t - lastLate).toFixed(1)} s after a late restart`);
        limit = -1; lastLate = -1;
      }
    }
    prev = limit >= 0 ? pending() : null;
  }
  return out;
}));

test('time up: a corner or a free kick in the attacking half is taken before the whistle', async () => {
  const rows = await LATE();
  const skipped = rows.flatMap((r) => r.skipped);
  const long = rows.flatMap((r) => r.long);
  const late = rows.reduce((a, r) => a + r.late, 0);
  assert.deepEqual(skipped, [], `${skipped.length} restarts left untaken in 400 halves`);
  assert.deepEqual(long, []);
  assert.ok(late >= 5, `only ${late} corners / free kicks taken after time was up in 400 halves`);
});

// ---------- fouls, cards, set pieces, offside, sending-offs, substitutions ----------
const pidOf = (side, i) => (side === 'home' ? i : 11 + i);
// event x / y (0..100 in that side's frame) -> pitch meters
const toPitch = (side, x, y) => (side === 'home' ? { x: (x * W) / 100, y: (y * H) / 100 } : { x: W - (x * W) / 100, y: H - (y * H) / 100 });
// (event x / y are rounded to whole frame units: m = 1 keeps clear of the edge of the box)
const inBoxFrame = (x, y, m = 0) => x >= ((W - 16.5) / W) * 100 + m && y > (13.84 / H) * 100 + m && y < (54.16 / H) * 100 - m;
const outBoxFrame = (x, y) => !inBoxFrame(x, y, -1);
const RESTARTS = ['freekick', 'penalty', 'corner', 'throwin', 'goalkick', 'kickoff'];
const SHOTS = ['goal', 'save', 'miss'];
const isOff = (tr, f, p) => tr.pos[f * 44 + 2 * p] === Track.OFF;
const bench = {
  home: ['alisson', 'dias', 'pedri', 'kane', 'salah'].map((id) => P[id]),
  away: ['raya', 'gabriel', 'odegaard', 'saka', 'kvara'].map((id) => P[id]),
};
// every tackle on a man in the opposition box is a foul (the referee may still wave it on)
function withBoxFouls(fn) {
  const tackle = Rules.tackle;
  Rules.tackle = function (w, d, a) {
    const r = tackle.call(this, w, d, a);
    const x = a < 11 ? w.px[a] : W - w.px[a];
    if (x > W - 16.5 && w.py[a] > 13.84 && w.py[a] < 54.16) { r.foul = true; r.won = false; }
    return r;
  };
  try { return fn(); } finally { Rules.tackle = tackle; }
}

test('fouls are given where the tackle happened, and the free kick is taken from there', () => {
  let fouls = 0; let fks = 0;
  for (const s of SEEDS) {
    const r = play(s);
    const tr = r.track;
    r.events.forEach((e, i) => {
      if (e.type !== 'foul') return;
      fouls++;
      assert.notEqual(e.side, e.victimSide);
      assert.ok(Number.isInteger(e.by) && Number.isInteger(e.on));
      assert.ok([null, 'yellow', 'second-yellow', 'red'].includes(e.card), `card ${e.card}`);
      const f = frameOf(e.t);
      const spot = toPitch(e.victimSide, e.x, e.y);
      const a = posAt(tr, f, pidOf(e.side, e.by));
      const v = posAt(tr, f, pidOf(e.victimSide, e.on));
      // where the two met (event x / y are whole frame units: up to 0.6 m off)
      assert.ok(Math.hypot(a.x - spot.x, a.y - spot.y) < 2.6, `seed ${s}: fouler ${Math.hypot(a.x - spot.x, a.y - spot.y).toFixed(2)} m from the foul`);
      assert.ok(Math.hypot(v.x - spot.x, v.y - spot.y) < 1.6, `seed ${s}: victim ${Math.hypot(v.x - spot.x, v.y - spot.y).toFixed(2)} m from the foul`);
      const nx = r.events.slice(i + 1).find((x) => RESTARTS.includes(x.type) || x.type === 'half' || x.type === 'end');
      assert.ok(nx && (nx.type === 'freekick' || nx.type === 'penalty' || nx.type === 'half' || nx.type === 'end'), `seed ${s}: ${nx && nx.type} after a foul`);
      if (nx.type !== 'freekick') return;
      fks++;
      assert.equal(nx.side, e.victimSide);
      assert.deepEqual([nx.x, nx.y], [e.x, e.y]);
      const b = ballAt(tr, frameOf(nx.t));
      assert.ok(Math.hypot(b.x - spot.x, b.y - spot.y) < 1, `seed ${s}: free kick taken ${Math.hypot(b.x - spot.x, b.y - spot.y).toFixed(2)} m from the foul`);
      assert.ok(typeof nx.direct === 'boolean' && typeof nx.routine === 'boolean' && typeof nx.range === 'boolean');
      assert.ok(Number.isInteger(nx.holder));
    });
    for (const side of ['home', 'away']) {
      const ev = r.events.filter((e) => e.type === 'foul' && e.side === side);
      const st = r.stats[side];
      assert.equal(st.fouls, ev.length);
      assert.equal(st.yellows, ev.filter((e) => e.card === 'yellow' || e.card === 'second-yellow').length);
      assert.equal(st.reds, ev.filter((e) => e.card === 'red' || e.card === 'second-yellow').length);
      assert.equal(st.freekicks, r.events.filter((e) => e.type === 'freekick' && e.side === side).length);
      assert.equal(st.offsides, r.events.filter((e) => e.type === 'offside' && e.side === side).length);
    }
  }
  assert.ok(fouls >= 12, `only ${fouls} fouls in ${SEEDS.length} matches`);
  assert.ok(fks >= 8, `only ${fks} free kicks`);
});

test('a foul in the box is a penalty, and the best taker steps up', () => {
  let pens = 0; let boxFouls = 0;
  withBoxFouls(() => {
    for (let s = 301; s <= 304; s++) {
      const r = Engine.simulate(strong, weaker, s);
      const off = { home: new Set(), away: new Set() };
      r.events.forEach((e, i) => {
        if (e.type === 'foul' && (e.card === 'red' || e.card === 'second-yellow')) off[e.side].add(e.by);
        if (e.type === 'foul') {
          const nx = r.events.slice(i + 1).find((x) => RESTARTS.includes(x.type) || x.type === 'half' || x.type === 'end');
          if (inBoxFrame(e.x, e.y, 1)) {
            boxFouls++;
            assert.ok(nx.type === 'penalty' || nx.type === 'half' || nx.type === 'end', `seed ${s}: ${nx.type} after a foul in the box`);
          } else if (outBoxFrame(e.x, e.y)) assert.notEqual(nx.type, 'penalty', `seed ${s}: penalty for a foul outside the box (${e.x}, ${e.y})`);
        }
        if (e.type !== 'penalty') return;
        pens++;
        // the foul that gave it
        const foul = r.events.slice(0, i).reverse().find((x) => x.type === 'foul');
        assert.ok(foul && foul.victimSide === e.side && inBoxFrame(foul.x, foul.y, -1));
        // the best 0.6 shooting + 0.4 kicking outfield player still on the pitch (form counts)
        const lu = e.side === 'home' ? strong : weaker;
        let best = -1; let bv = -Infinity;
        lu.forEach((en, k) => {
          if (en.slot.role === 'GK' || off[e.side].has(k)) return;
          const v = (0.6 * en.player.sho + 0.4 * en.player.fk) * r.form[en.player.id];
          if (v > bv) { bv = v; best = k; }
        });
        assert.equal(e.holder, best, `seed ${s}: penalty taken by ${e.holder}, best taker ${best}`);
        // struck from the spot at once
        const shot = r.events[i + 1];
        assert.ok(SHOTS.includes(shot.type) && shot.kind === 'penalty' && shot.from === e.holder && shot.side === e.side, `seed ${s}: ${shot.type}/${shot.kind} after the penalty`);
        const wh = r.events.find((x) => (x.type === 'half' || x.type === 'end') && x.t >= e.t);
        assert.ok(shot.t <= wh.t, `seed ${s}: whistle before the penalty kick`);
        const b = ballAt(r.track, frameOf(e.t));
        const spotX = e.side === 'home' ? W - 11 : 11;
        assert.ok(Math.hypot(b.x - spotX, b.y - H / 2) < 0.3, `penalty spot ${b.x},${b.y}`);
        assert.equal(r.stats[e.side].penalties, r.events.filter((x) => x.type === 'penalty' && x.side === e.side).length);
      });
    }
  });
  assert.ok(boxFouls > 0 && pens > 0, `${boxFouls} fouls in the box, ${pens} penalties`);
});

test('offside is judged at the moment of the pass', () => {
  let n = 0;
  for (const s of SEEDS) {
    const r = play(s);
    const tr = r.track;
    assert.equal(r.events.filter((e) => e.type === 'nogoal').length, 0);
    r.events.forEach((e, i) => {
      if (e.type !== 'offside') return;
      n++;
      const fp = pidOf(e.side, e.from); const rp = pidOf(e.side, e.to);
      // the pass: the last frame the passer had the ball or went up for it (a header), or the
      // restart he took
      let f = frameOf(e.t);
      while (f > 0 && !(tr.flags[f * 22 + fp] & (Track.HAS_BALL | Track.JUMP))) f--;
      if (!(tr.flags[f * 22 + fp] & Track.HAS_BALL)) while (f > 0 && (tr.flags[(f - 1) * 22 + fp] & Track.JUMP)) f--; // (the jump's first frame)
      const rs = r.events.slice(0, i).reverse().find((x) => RESTARTS.includes(x.type));
      if (rs && rs.side === e.side && rs.holder === e.from && frameOf(rs.t) > f) f = frameOf(rs.t);
      assert.ok(frameOf(e.t) - f < 120, `seed ${s}: no pass found for the offside at ${e.t}`);
      const home = e.side === 'home';
      const xs = [];
      for (let q = home ? 11 : 0; q < (home ? 22 : 11); q++) {
        if (isOff(tr, f, q) || (tr.flags[f * 22 + q] & Track.LEAVING)) continue;
        xs.push(posAt(tr, f, q).x);
      }
      xs.sort((a, b) => (home ? b - a : a - b));
      const b = ballAt(tr, f).x;
      const line = home ? Math.max(xs[1], b, W / 2) : Math.min(xs[1], b, W / 2);
      const x = posAt(tr, f, rp).x;
      assert.ok(home ? x > line + 0.1 : x < line - 0.1, `seed ${s}: offside at ${e.t}, receiver x ${x}, line ${line}`);
      // an indirect free kick to the defending side, where he stood
      const fk = r.events.slice(i + 1).find((x) => RESTARTS.includes(x.type) || x.type === 'half' || x.type === 'end');
      if (fk.type !== 'freekick') return;
      assert.equal(fk.side, home ? 'away' : 'home');
      assert.equal(fk.direct, false);
      const spot = toPitch(fk.side, fk.x, fk.y);
      const at = posAt(tr, f, rp);
      assert.ok(Math.hypot(spot.x - at.x, spot.y - at.y) < 1, `free kick ${Math.hypot(spot.x - at.x, spot.y - at.y).toFixed(2)} m from where he stood`);
    });
  }
  assert.ok(n > 0, 'no offside in the sample');
});

test('ten men keep playing', () => {
  const r = Engine.simulate(strong, weaker, 26, null, { forceRed: { pid: 3, t: 300 } }); // (seed 21 had an away red as well, 24 a second home red after the final fix round, 25 after round 4)
  const tr = r.track;
  const red = r.events.find((e) => e.type === 'foul' && e.card === 'red');
  assert.ok(red && red.side === 'home' && red.by === 3, 'the red card');
  assert.deepEqual(r.sentOff, { home: [3], away: [] });
  assert.equal(r.stats.home.reds, 1);
  const f0 = frameOf(red.t);
  // he walks off (no jump), then he is off the pitch for the rest of the match
  let gone = -1;
  for (let f = f0; f < tr.n; f++) {
    if (isOff(tr, f, 3)) { if (gone < 0) gone = f; } else assert.ok(gone < 0, `back on at frame ${f}`);
  }
  assert.ok(gone > f0 && gone - f0 <= 200, `off the pitch after ${(gone - f0) / 10} s`);
  for (let f = f0 + 1; f < gone; f++) assert.ok(tr.flags[f * 22 + 3] & Track.LEAVING, `frame ${f}: not flagged as leaving`);
  for (let f = gone; f < tr.n; f += 50) {
    let on = 0;
    for (let p = 0; p < 11; p++) if (!isOff(tr, f, p)) on++;
    assert.equal(on, 10);
  }
  // the ten play on, without him
  const after = r.events.slice(r.events.indexOf(red) + 1);
  assert.ok(after.filter((e) => e.type === 'pass' && e.side === 'home').length > 50, 'home keep passing');
  for (const e of after) {
    if (e.side === 'home') for (const k of ['from', 'to', 'holder']) assert.notEqual(e[k], 3, `${e.type}.${k} after the red`);
    if (e.side === 'home' && e.type === 'foul') assert.notEqual(e.by, 3);
    if (e.side === 'away' && ['intercept', 'dribble'].includes(e.type)) assert.notEqual(e.by, 3);
    if (e.side === 'away' && e.type === 'foul') assert.notEqual(e.on, 3);
  }
  assert.equal(r.events.at(-1).type, 'end');
});

test('an outfield player goes in goal when the keeper is sent off', () => {
  const r = Engine.simulate(strong, weaker, 23, null, { forceRed: { pid: 0, t: 300 } });
  const tr = r.track;
  const red = r.events.find((e) => e.type === 'foul' && e.card === 'red');
  assert.ok(red && red.side === 'home' && red.by === 0);
  assert.deepEqual(r.sentOff.home, [0]);
  // the defender strongest in the air
  let sub = -1; let phy = -1;
  strong.forEach((e, i) => { if (e.slot.role === 'DEF' && e.player.phy > phy) { phy = e.player.phy; sub = i; } });
  const f0 = frameOf(red.t) + 200;
  let near = 0; let frames = 0;
  for (let f = f0; f < tr.n; f++) {
    const b = ballAt(tr, f);
    if (b.x > 35 || b.x < 0) continue;
    frames++;
    const q = posAt(tr, f, sub);
    if (q.x <= 8.5 && Math.abs(q.y - H / 2) <= 8) near++;
  }
  assert.ok(frames > 300, `ball near the home goal in only ${frames} frames`);
  assert.ok(near / frames > 0.85, `stand-in keeper in goal ${(100 * near / frames).toFixed(1)} % of the time`);
  // his saves are his
  for (const e of r.events.filter((x) => x.type === 'save' && x.side === 'away' && x.t > red.t)) assert.equal(e.keeper, sub);
  assert.equal(r.events.at(-1).type, 'end');
});

test('the penalty area and arc are clear when a penalty is taken, without waiting for the time-out', () => {
  let n = 0;
  withBoxFouls(() => {
    for (let s = 301; s <= 310; s++) {
      const r = Engine.simulate(strong, weaker, s);
      const tr = r.track;
      r.events.forEach((e, i) => {
        if (e.type !== 'penalty') return;
        n++;
        const foul = r.events.slice(0, i).reverse().find((x) => x.type === 'foul');
        // (the set-up gives up at 15 s and takes it anyway: it must never need that)
        assert.ok(e.t - foul.t < 14.5, `seed ${s}: penalty taken ${(e.t - foul.t).toFixed(1)} s after the foul`);
        const f = frameOf(e.t);
        const home = e.side === 'home';
        const spotX = home ? W - 11 : 11;
        const taker = pidOf(e.side, e.holder);
        for (let p = 0; p < 22; p++) {
          // (not a man just sent off, walking to the touchline: he is no longer in the game)
          if (p === taker || isOff(tr, f, p) || (tr.flags[f * 22 + p] & Track.LEAVING)) continue;
          const lu = p < 11 ? strong : weaker;
          if (lu[p < 11 ? p : p - 11].slot.role === 'GK') continue;
          const q = posAt(tr, f, p);
          const d = Math.hypot(q.x - spotX, q.y - H / 2);
          assert.ok(d >= 9.15, `seed ${s}: pid ${p} ${d.toFixed(2)} m from the spot at the kick`);
          const depth = home ? W - q.x : q.x;
          assert.ok(!(depth < 16.5 && q.y > 13.84 && q.y < 54.16), `seed ${s}: pid ${p} in the box at the kick`);
        }
      });
    }
  });
  assert.ok(n >= 5, `only ${n} penalties`);
});

test('a rebound to a man who was offside when the shot was struck is offside', () => {
  // Scenario: a home player on the ball 20 m out shoots (Brain.onBall stubbed), the keeper parries
  // (Rules.shotOutcome stubbed), and a team-mate who stood beyond the last defender at the strike
  // gets to the rebound.
  const World = require('../js/e2-world.js');
  const Brain = require('../js/e2-brain.js');
  const m = Engine.create(strong, weaker, 7);
  const w = m.world;
  while (!(w.ball.owner >= 1 && w.ball.owner < 11 && m.t > 30)) m.advance(m.t + 0.1);
  const o = w.ball.owner;
  const q = o === 9 ? 10 : 9; // a striker
  World.place(w, o, W - 20, H / 2);
  World.place(w, q, W - 4, H / 2 + 6);
  for (let p = 12; p < 22; p++) World.place(w, p, W - 25, 4 + (p - 12) * 6); // the defenders up the pitch
  World.place(w, 11, W - 1, H / 2);
  const { onBall, dueOnBall } = Brain; const { shotOutcome, contest } = Rules;
  let shot = false;
  Brain.dueOnBall = (ww, p) => (!shot && p === o) || dueOnBall(ww, p);
  Brain.onBall = (ww, p, out) => {
    if (shot || p !== o) return onBall(ww, p, out);
    shot = true;
    Object.assign(out, { action: 'shoot', to: -1, tx: W, ty: H / 2, speed: 22, loft: 0, placement: 0.3, takeOn: -1 });
    return out;
  };
  Rules.shotOutcome = () => ({ onTarget: true, goal: false, save: true, caught: false, woodwork: false, deflected: false });
  Rules.contest = (ww, pids, kind) => (pids.includes(q) ? q : contest(ww, pids, kind));
  let evs = [];
  try {
    const t0 = m.t;
    let saved = false;
    while (m.t < t0 + 6 && !evs.some((e) => e.type === 'offside' || RESTARTS.includes(e.type))) {
      if (saved && w.ball.owner < 0) World.place(w, q, w.ball.x, w.ball.y); // he follows up
      const got = m.advance(m.t + 0.1);
      if (got.some((e) => e.type === 'save')) saved = true;
      evs = evs.concat(got);
    }
  } finally {
    Object.assign(Brain, { onBall, dueOnBall });
    Object.assign(Rules, { shotOutcome, contest });
  }
  const types = evs.map((e) => e.type);
  assert.ok(types.includes('save'), `no save: ${types}`);
  const off = evs.find((e) => e.type === 'offside');
  assert.ok(off, `no offside on the rebound: ${types}`);
  assert.deepEqual([off.side, off.from, off.to], ['home', o, q]);
  const fk = m.advance(m.t + 30).find((e) => RESTARTS.includes(e.type));
  assert.deepEqual([fk.type, fk.side, fk.direct], ['freekick', 'away', false]);
});

test('the whistle waits for a penalty given as time runs out', () => {
  // A penalty given just before time is up is taken after it, and the whistle goes once it is over.
  // Scenario: a home player on the ball 2 s before the first half's time is up is put in the away box,
  // where the forceRed test hook makes an away defender bring him down.
  const World = require('../js/e2-world.js');
  let found = 0;
  for (let s = 501; s <= 530 && !found; s++) {
    const first = Engine.create(strong, weaker, s);
    let board = null;
    while (!board) board = first.advance(first.t + 10).find((e) => e.type === 'added') || null;
    const limit = board.t + (board.extra * HALF_S) / 45;
    // (nothing before the hook's time differs: it only reads the clock)
    const m = Engine.create(strong, weaker, s, null, { forceRed: { pid: 12, t: limit - 2 } });
    m.advance(limit - 2.1);
    const w = m.world;
    while (!m.done && m.t < limit - 0.5 && !m.events.some((e) => e.type === 'foul' && e.card === 'red')) {
      const o = w.ball.owner;
      if (o >= 0 && o < 11 && m.t >= limit - 2.05) World.place(w, o, W - 12, H / 2);
      m.advance(m.t + 0.1);
    }
    m.advance(Infinity);
    const ev = m.events;
    const foul = ev.find((e) => e.type === 'foul' && e.card === 'red');
    const half = ev.find((e) => e.type === 'half');
    if (!foul || foul.t > half.t) continue;
    const i = ev.indexOf(foul);
    const pen = ev[ev.findIndex((e, k) => k > i && RESTARTS.includes(e.type))];
    if (pen.type !== 'penalty') continue;
    found++;
    assert.ok(pen.t > limit, `seed ${s}: penalty at ${pen.t}, time up at ${limit}`);
    const shot = ev[ev.indexOf(pen) + 1];
    assert.ok(SHOTS.includes(shot.type) && shot.kind === 'penalty');
    assert.ok(half.t >= shot.t && half.t <= shot.t + 3.5, `seed ${s}: kick at ${shot.t}, whistle at ${half.t}`);
    // nothing else happened in between: a save is followed by the whistle, a goal by the celebration
    const between = ev.slice(ev.indexOf(shot) + 1, ev.indexOf(half)).map((e) => e.type);
    assert.ok(between.every((t) => t === 'gkball'), `seed ${s}: ${between} before the whistle`);
  }
  assert.ok(found > 0, 'no penalty given at the end of a half');
});

test('with stamina on, tired players are replaced after the hour, at most five', () => {
  let total = 0;
  for (let s = 1; s <= 10; s++) {
    const r = Engine.simulate(strong, weaker, s, null, { stamina: true, bench });
    const tr = r.track;
    const ids = { home: strong.map((e) => e.player.id), away: weaker.map((e) => e.player.id) };
    const used = new Set();
    const subs = r.events.filter((e) => e.type === 'sub');
    const half = r.events.find((e) => e.type === 'half');
    for (const e of subs) {
      assert.ok(e.minute >= 58 && e.t > half.t, `sub at ${e.minute}'`);
      assert.equal(e.out, ids[e.side][e.i], 'the player at that index goes off');
      assert.ok(bench[e.side].some((p) => p.id === e.in) && !used.has(e.in), `${e.in} from the bench, once`);
      assert.notEqual((e.side === 'home' ? strong : weaker)[e.i].slot.role, 'GK');
      used.add(e.in);
      ids[e.side][e.i] = e.in;
      // he comes on at the touchline
      const q = posAt(tr, frameOf(e.t), pidOf(e.side, e.i));
      assert.ok(q.y < 1.6 || q.y > H - 1.6, `seed ${s}: substitute starts at y ${q.y}`);
      // and the man going off walked there (no jump in that pid's track)
      const f = frameOf(e.t);
      for (let g = f - 150; g <= Math.min(f + 5, tr.n - 1); g++) { // (a sub just before the end: the track stops there)
        const a = posAt(tr, g - 1, pidOf(e.side, e.i)); const b2 = posAt(tr, g, pidOf(e.side, e.i));
        assert.ok(Math.hypot(b2.x - a.x, b2.y - a.y) <= 1.5, `seed ${s}: jump at the substitution`);
      }
      // and only while the ball is dead
      assert.ok(ownerAt(tr, frameOf(e.t)) < 0);
    }
    for (const side of ['home', 'away']) {
      const n = subs.filter((e) => e.side === side).length;
      assert.ok(n <= 5);
      assert.equal(r.subs[side], n);
    }
    total += subs.length;
  }
  assert.ok(total >= 20, `${total} subs in 10 matches`);
  // tiredness: energy runs down over a half at the old engine's rate, and the break gives back 10
  const m = Engine.create(strong, weaker, 5, null, { stamina: true, bench });
  while (!m.events.some((e) => e.type === 'half')) m.advance(m.t + 0.1);
  const w = m.world;
  // one clock minute = HALF_S / 45 s of sim time, from the kick-off to the half-time whistle
  const played = ((m.events.find((x) => x.type === 'half').t - m.events[0].t) * 45) / HALF_S;
  for (let p = 0; p < 22; p++) {
    if (!w.on[p]) continue; // (sent off: his energy stops where he left)
    const e = w.entry[p];
    const rate = e.slot.role === 'GK' ? 0.12 : Math.max(0.2, 0.56 - (e.player.phy - 70) / 300);
    const want = Math.min(100, 100 - rate * played + 10); // (default tactics: mid press, x1)
    assert.ok(Math.abs(e.energy - want) < 0.2, `pid ${p}: energy ${e.energy.toFixed(2)}, expected ${want.toFixed(2)}`);
  }
  // no subs without the option
  assert.equal(Engine.simulate(strong, weaker, 3, null, { bench }).events.filter((e) => e.type === 'sub').length, 0);
});


// A world with the keepers and the listed players on: [pid, x, y]. Home attacks +x (pids 0-10), away 11-21.
function labelScene(cast) {
  const w = World.create({ home: { lineup: strong, bench: [] }, away: { lineup: weaker, bench: [] }, seed: 7 });
  w.on.fill(0);
  w.on[0] = 1; w.on[11] = 1;
  World.place(w, 0, 3, 34);
  World.place(w, 11, 102, 34);
  for (const [p, x, y] of cast) { w.on[p] = 1; World.place(w, p, x, y); }
  return w;
}
const flank = (ys) => ys.map((y, i) => [12 + i, 60 + i, y]); // away outfielders at y

test('a switch needs the opposition crowded to the ball side and a 30 m move to the far flank', () => {
  const w = labelScene(flank([52, 55, 58, 50, 56, 60, 53, 57, 59, 54]));
  assert.equal(Label.crowd(w, 'home', 60), 1);
  assert.equal(Label.crowd(w, 'home', 10), 0, 'the ball is on the side they are not');
  assert.ok(Label.switchPlay(1, 60, 12));
  assert.ok(!Label.switchPlay(1, 60, 34), 'only 26 m across');
  assert.ok(!Label.switchPlay(0, 60, 8), 'nobody was drawn over');
  const c = labelScene(flank([30, 38, 34, 36, 32, 35, 33, 34, 37, 31]));
  assert.equal(Label.crowd(c, 'home', 60), 0, 'a compact block is not drawn over');
  const l = labelScene(flank([10, 12, 8, 14, 9, 11, 13, 7, 12, 10]));
  assert.equal(Label.crowd(l, 'home', 8), -1);
  assert.equal(Label.crowd(l, 'away', 8), 0, 'the far side judges its own opponents');
});

test('a one-two: back to the first passer inside 3 s with a defender left behind', () => {
  const w = labelScene([[8, 66, 30], [9, 64, 36], [12, 60, 30], [13, 80, 20]]);
  const lp = { side: 'home', from: 8, to: 9, n: 100, ax: 52 };
  assert.ok(Label.oneTwo(w, lp, 9, 8, 125), 'A (66) is past the defender (60) he started behind (52)');
  assert.ok(!Label.oneTwo(w, lp, 9, 8, 131), 'more than 3 s later');
  assert.ok(!Label.oneTwo(w, lp, 9, 10, 120), 'not back to the first passer');
  assert.ok(!Label.oneTwo(w, { ...lp, ax: 62 }, 9, 8, 120), 'nobody was passed');
  assert.ok(!Label.oneTwo(w, { ...lp, side: 'away' }, 9, 8, 120), 'a different side played the first pass');
  assert.ok(!Label.oneTwo(w, { ...lp, ot: true }, 9, 8, 120), 'a ping-pong chain is flagged once');
  assert.ok(!Label.oneTwo(w, { ...lp, ax: 64 }, 9, 8, 120), 'A progressed only 2 m');
  const far = labelScene([[8, 66, 30], [9, 64, 36], [12, 60, 50]]);
  assert.ok(!Label.oneTwo(far, lp, 9, 8, 120), 'the defender is 20 m away across the pitch');
  const a = labelScene([[12, 40, 30], [13, 60, 20], [3, 50, 25]]);
  const lpa = { side: 'away', from: 12, to: 13, n: 100, ax: 60 };
  assert.ok(Label.oneTwo(a, lpa, 13, 12, 110), 'away attacks -x: he ran from 60 to 40 past a home man at 50');
  assert.ok(!Label.oneTwo(a, { ...lpa, ax: 45 }, 13, 12, 110), 'the home man was already behind him');
});

test('a take-on on the wing is one on the first 14 m or the last 14 m of the width', () => {
  const w = labelScene([[8, 60, 6], [9, 60, 34], [10, 60, 60]]);
  assert.ok(Label.wing(w, 8));
  assert.ok(Label.wing(w, 10));
  assert.ok(!Label.wing(w, 9));
});

test('a shot within 3 s of the keeper saving or the post by the same side is a rebound', () => {
  assert.ok(Label.rebound(130, 105, 'home', 'home'));
  assert.ok(!Label.rebound(140, 105, 'home', 'home'), '3.5 s later');
  assert.ok(!Label.rebound(110, 105, 'home', 'away'), 'the other side');
  assert.ok(!Label.rebound(110, -1, '', 'home'), 'no save yet');
});

// Strong v weaker, seeds 1..SVW_N, simulated once in worker threads and shared by the tests that read
// them: wing play, switches and one-twos, offside, the result screen's stats and labels, the referee.
const SVW_N = 150;
const svw = lazy(() => pool(1, SVW_N + 1, (c, s) => {
  const r = c.Engine.simulate(c.strong, c.weaker, s);
  const ev = r.events; const tr = r.track;
  const o = { runs: 0, delivered: 0, crosses: 0, cutbacks: 0, crossGoals: 0, headers: 0, switches: 0, longSwitches: 0, oneTwos: 0, oneTwosWon: 0, offsides: 0, fromRuns: 0, exempt: 0 };
  const pid = (side, i) => (side === 'home' ? i : 11 + i);
  ev.forEach((e, i) => {
    const isPass = e.type === 'pass' || e.type === 'intercept';
    if (e.type === 'dribble' && e.ok && e.wing) {
      o.runs++;
      const nx = ev.slice(i + 1).find((x) => x.type !== 'foul' && x.type !== 'freekick');
      if (nx && nx.side === e.side && ['pass', 'intercept', 'goal', 'save', 'miss'].includes(nx.type)) o.delivered++;
    }
    if (isPass && e.kind === 'cross') o.crosses++;
    if (isPass && e.kind === 'cutback') o.cutbacks++;
    if (e.type === 'goal' && e.kind === 'header') o.headers++;
    if (e.type === 'goal') {
      const pv = ev.slice(0, i).reverse().find((x) => x.type === 'pass' || x.type === 'intercept');
      if (pv && pv.type === 'pass' && pv.side === e.side && pv.to === e.from && ['cross', 'cutback', 'corner', 'fkcross'].includes(pv.kind) && e.t - pv.t < 3) o.crossGoals++;
    }
    if (e.switchPlay) { o.switches++; if (e.kind === 'switch') o.longSwitches++; }
    if (e.onetwo) { o.oneTwos++; if (e.type === 'pass') o.oneTwosWon++; }
    if (e.type === 'offside') {
      o.offsides++;
      if (['throw', 'corner', 'goalkick'].includes(e.kind)) o.exempt++;
      // the pass: the last frame the passer had the ball; the runner's last second before it
      const fp = pid(e.side, e.from); const rp = pid(e.side, e.to);
      let f = Math.round(e.t * 10);
      while (f > 0 && !(tr.flags[f * 22 + fp] & c.Track.HAS_BALL)) f--;
      const x = (g) => tr.pos[g * 44 + 2 * rp] / c.Track.SCALE;
      const fwd = (x(f) - x(Math.max(0, f - 10))) * (e.side === 'home' ? 1 : -1);
      if (fwd > 1) o.fromRuns++;
    }
  });
  // labels: each flag only on the events it belongs to; a rebound only after a save or the post
  const flags = { switchPlay: 0, onetwo: 0, wing: 0, rebound: 0, onetwoLost: 0 }; const bad = [];
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (e.switchPlay) { flags.switchPlay++; if (e.type !== 'pass') bad.push('switchPlay on ' + e.type); }
    if (e.onetwo) { if (e.type === 'pass') flags.onetwo++; else if (e.type === 'intercept') flags.onetwoLost++; else bad.push('onetwo on ' + e.type); }
    if (e.wing) { flags.wing++; if (e.type !== 'dribble' || !e.ok) bad.push('wing on ' + e.type); }
    if (e.rebound) {
      flags.rebound++;
      if (!['goal', 'save', 'miss'].includes(e.type)) bad.push('rebound on ' + e.type);
      let ok = false;
      for (let j = i - 1; j >= 0 && e.t - ev[j].t <= 8; j--) {
        const q = ev[j];
        if (q.side === e.side && (q.type === 'save' && !q.caught || q.type === 'miss' && q.woodwork)) ok = true;
      }
      if (!ok) bad.push('rebound without a save/post before it at ' + e.t);
    }
  }
  const st = r.stats;
  const cards = st.home.yellows + st.away.yellows + st.home.reds + st.away.reds - ev.filter((e) => e.card === 'second-yellow').length;
  return { o, flags, bad, stats: st, ref: [r.referee.strict, st.home.yellows + st.away.yellows, cards] };
}));
const total = (rows) => rows.reduce((a, r) => { for (const k of Object.keys(r)) a[k] = (a[k] || 0) + r[k]; return a; }, {});
const svwTotal = async () => total((await svw()).map((m) => m.o));

test('result screen rows are filled', async () => {
  const rows = await svw();
  const flags = total(rows.map((m) => m.flags));
  const sum = total(rows.map((m) => total([m.stats.home, m.stats.away])));
  assert.deepEqual(rows.flatMap((m) => m.bad), []);
  for (const k of ['switches', 'oneTwos', 'dribbles', 'fkShots']) assert.ok(sum[k] > 0, `${k} ${sum[k]}`);
  assert.ok(flags.wing > 0 && flags.rebound > 0, JSON.stringify(flags));
  assert.equal(sum.switches, flags.switchPlay, 'stats.switches counts the flag');
  assert.ok(flags.switchPlay > 0);
  assert.equal(sum.oneTwosWon, flags.onetwo);
  assert.equal(sum.oneTwos, flags.onetwo + flags.onetwoLost);
  assert.ok(sum.oneTwosWon <= sum.oneTwos);
});

test('labels are wired through the real passes, and add nothing but their own fields', () => {
  let flagged = 0;
  for (const s of SEEDS) {
    const ev = play(s).events;
    ev.forEach((e, i) => {
      if (!e.onetwo || e.type !== 'pass') return;
      flagged++;
      const prev = ev.slice(0, i).reverse().find((x) => x.type === 'pass' || x.type === 'intercept');
      assert.ok(prev && prev.type === 'pass' && prev.side === e.side && prev.from === e.to && prev.to === e.from, `seed ${s}: no first pass before the return at ${e.t}`);
      assert.ok(e.t - prev.t <= 3.01, `seed ${s}: ${e.t - prev.t} s between the passes`);
      assert.ok(!prev.onetwo, 'chains are flagged once');
    });
  }
  assert.ok(flagged > 0, 'no one-two in six matches');
  // the same matches with every labeller switched off: identical events bar the new fields
  const keep = {};
  for (const k of ['crowd', 'oneTwo', 'wing', 'rebound']) keep[k] = Label[k];
  Label.crowd = () => 0; Label.oneTwo = () => false; Label.wing = () => false; Label.rebound = () => false;
  try {
    for (const s of [1, 2, 3]) {
      const off = Engine.simulate(strong, weaker, s);
      const strip = (e) => { const c = { ...e }; delete c.switchPlay; delete c.onetwo; delete c.wing; delete c.rebound; return c; };
      assert.equal(JSON.stringify(off.events), JSON.stringify(play(s).events.map(strip)), `seed ${s}`);
    }
  } finally { Object.assign(Label, keep); }
});

// ---------- behaviour, ported from tests/sim.test.js ----------
// Many matches in worker threads. job is a function's source: it runs in the worker and may use
// nothing from this file but its ctx (Engine, Track, lineups, clones, arg). job(ctx, seed) is
// called for every seed in [from, to); the results come back in seed order.
// One set of workers serves every pool: each takes the next match from a shared queue as soon as it
// is free (so the quicker cores do more), and pools queue up behind each other with no gap.
const WK = { list: [], queue: [], jobs: 0 };
function workers() {
  if (WK.list.length) return WK.list;
  const { Worker } = require('node:worker_threads');
  const path = require('node:path');
  const os = require('node:os');
  // (one core left for the main thread: tests keep running there, and the budget test times it)
  const K = Math.max(1, Math.min(7, (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length) - 1));
  const src = `
    const { parentPort, workerData } = require('node:worker_threads');
    global.window = global;
    require(workerData.dir + '/players.js');
    require(workerData.dir + '/formations.js');
    const Engine = require(workerData.dir + '/engine.js');
    const Track = require(workerData.dir + '/e2-track.js');
    const Label = require(workerData.dir + '/e2-label.js');
    const World = require(workerData.dir + '/e2-world.js');
    const Rules = require(workerData.dir + '/e2-rules.js');
    const P = global.PLAYER_BY_ID;
    const lineup = (f, ids) => global.FORMATIONS[f].map((slot, i) => ({ player: P[ids[i]], slot }));
    // all-75 sides as tests/e2-baseline.js; over applies to the roles (or the one index) given
    const clones = (over = {}, roles = null, idx = null) => global.FORMATIONS['4-3-3'].map((slot, i) => {
      const player = { id: 'c' + i, name: 'C' + i, ko: 'C', short: 'C', pos: slot.role, ovr: 75, att: 75, pas: 75, def: 75, pac: 75, dri: 75, phy: 75, fk: 75, sho: 75 };
      if ((!roles || roles.includes(slot.role)) && (idx == null || idx === i)) Object.assign(player, over);
      return { player, slot };
    });
    const base = {
      Engine, Track, Label, World, Rules, P, lineup, clones, W: 105, H: 68, FORMATIONS: global.FORMATIONS,
      strong: lineup('4-3-3', ${JSON.stringify(strong.map((e) => e.player.id))}),
      weaker: lineup('4-4-2', ${JSON.stringify(weaker.map((e) => e.player.id))}),
    };
    const jobs = {};
    parentPort.on('message', (m) => {
      if (m.src) { jobs[m.id] = { fn: (0, eval)('(' + m.src + ')'), ctx: { ...base, arg: m.arg } }; return; }
      const j = jobs[m.id];
      parentPort.postMessage({ id: m.id, seed: m.seed, out: j.fn(j.ctx, m.seed) });
    });
  `;
  const dir = path.join(__dirname, '..', 'js');
  for (let k = 0; k < K; k++) {
    const w = new Worker(src, { eval: true, workerData: { dir } });
    w.seen = new Set(); w.busy = null;
    w.on('message', (m) => { const t = w.busy; w.busy = null; t.job.done(m.seed, m.out); next(w); });
    w.on('error', (e) => { if (w.busy) w.busy.job.fail(e); });
    w.unref();
    WK.list.push(w);
  }
  return WK.list;
}
function next(w) {
  const t = WK.queue.shift();
  if (!t) { w.unref(); return; }
  w.ref(); w.busy = t;
  if (!w.seen.has(t.job.id)) { w.seen.add(t.job.id); w.postMessage({ id: t.job.id, src: t.job.src, arg: t.job.arg }); }
  w.postMessage({ id: t.job.id, seed: t.seed });
}
function pool(from, to, job, arg) {
  return new Promise((resolve, reject) => {
    const out = new Array(to - from); let left = to - from;
    const j = {
      id: WK.jobs++, src: job.toString(), arg,
      done(seed, o) { out[seed - from] = o; if (--left === 0) resolve(out); },
      fail: reject,
    };
    for (let s = from; s < to; s++) WK.queue.push({ job: j, seed: s });
    for (const w of workers()) if (!w.busy) next(w);
  });
}
const sumUp = (rows) => rows.reduce((a, r) => a.map((v, i) => v + r[i]), rows[0].map(() => 0));

// Skill and tactic effects, measured on the setups of tests/e2-baseline.js (all-75 4-3-3 sides, one
// skill changed on the home side). Engine 2 must show at least min(0.9 x the old engine's good/poor
// ratio, 2.0), the same way round. Each match gives a row of counts for the measure named.
function skillJob(c, s) {
  const a = c.arg;
  if (a.measure === 'passMiss' && !c.miss) {
    // how far 18-22 m ground passes in open play end up from where they were aimed: Label.pass sees
    // the aim (KICK) just before doPass kicks it, astray, with World.kick
    const M = c.miss = { sum: 0, n: 0, aim: null };
    const pass = c.Label.pass; const kick = c.World.kick;
    c.Label.pass = function (w, p, to, k) {
      const len = Math.hypot(k.tx - k.x0, k.ty - k.y0);
      M.aim = !k.restart && !(k.loft > 0) && len >= 18 && len <= 22 ? { p, tx: k.tx, ty: k.ty } : null;
      return pass.apply(this, arguments);
    };
    c.World.kick = function (w, p, tx, ty) {
      if (M.aim && M.aim.p === p) { M.sum += Math.hypot(tx - M.aim.tx, ty - M.aim.ty); M.n++; }
      M.aim = null;
      return kick.apply(this, arguments);
    };
  }
  const home = c.clones(a.over, a.roles, a.idx);
  if (a.taker) home[a.taker.i] = { ...home[a.taker.i], player: { ...home[a.taker.i].player, ...a.taker.over } };
  // a mirrored match: the poor player on the away side (for one-man skills, so one match measures both)
  const away = a.away ? c.clones(a.away, a.roles, a.idx) : c.clones();
  const r = c.Engine.simulate(home, away, s, a.tac);
  const ev = r.events; const st = r.stats.home;
  const count = (f) => ev.filter(f).length;
  const SET = ['corner', 'fkcross', 'throw', 'cross', 'cutback'];
  const CLAIM = ['cross', 'corner', 'fkcross'];
  const opp = (side) => (side === 'home' ? 'away' : 'home');
  // one-man measures for each side's man: [home's, away's]
  const both = (f) => [f('home'), f('away')].flat();
  switch (a.measure) {
    case 'striker2': return both((sd) => count((e) => e.type === 'goal' && e.side === sd && e.from === 9));
    // crosses and corners his keeper takes (e2-baseline: "crosses/corners claimed"; not a ball rolled to him)
    case 'claims2': return both((sd) => count((e) => e.type === 'intercept' && e.side === opp(sd) && e.by === 0 && CLAIM.includes(e.kind)));
    case 'saves2': return both((sd) => [count((e) => e.side === opp(sd) && e.type === 'save'), count((e) => e.side === opp(sd) && (e.type === 'save' || e.type === 'goal'))]);
    case 'fk2': return both((sd) => [count((e) => e.type === 'goal' && e.side === sd && e.kind === 'freekick'), count((e) => e.type === 'freekick' && e.side === sd && e.range), count((e) => e.type === 'freekick' && e.side === sd && e.range && e.direct)]);
    case 'passing': return [st.completed, st.passes, st.oneTwos, st.oneTwosWon, st.switches];
    case 'dribbling': return [st.dribblesWon, st.dribbles];
    case 'passMiss': { const out = [c.miss.sum, c.miss.n]; c.miss.sum = 0; c.miss.n = 0; return out; }
    case 'conceded': return [r.score.away];
    case 'through': return [count((e) => e.kind === 'through' && e.side === 'home' && e.type === 'pass'), count((e) => e.kind === 'through' && e.side === 'home' && (e.type === 'pass' || e.type === 'intercept'))];
    case 'shots': return [st.shots];
    case 'wins': {
      // balls the away side loses in open play, and how many of them in its own half (the home side's attacking half)
      const won = ev.filter((e) => e.type === 'intercept' && e.side === 'away' && !SET.includes(e.kind));
      return [won.length, won.filter((e) => r.track.ball[Math.round(e.t * 10) * 3] / c.Track.SCALE > c.W / 2).length];
    }
    case 'kinds': {
      const n = (k) => count((e) => (e.type === 'pass' || e.type === 'intercept') && e.side === 'home' && k.includes(e.kind));
      return [n(['short']), n(['long', 'through', 'switch']), n(['short', 'long', 'through', 'switch', 'cross', 'cutback'])];
    }
    default: throw new Error('unknown measure ' + a.measure);
  }
}
const BASE = require('./e2-baseline.json');
const barOf = (name) => Math.min(BASE[name].ratio * 0.9, 2.0);
async function goodPoor(n, measure, good, poor, from = 1) {
  const [g, p] = (await Promise.all([pool(from, from + n, skillJob, { measure, ...good }), pool(from, from + n, skillJob, { measure, ...poor })])).map(sumUp);
  return { g, p };
}
// One-man skills: the good man on the home side, the poor one on the away side, everyone else the
// same, so each match measures both (the first half of the row is the home man's, the rest his).
async function mirrored(n, measure, arg) {
  const row = sumUp(await pool(1, n + 1, skillJob, { measure, ...arg }));
  const h = row.length / 2;
  return { g: row.slice(0, h), p: row.slice(h) };
}
const ratioMsg = (name, g, p, ratio) => `${name}: good ${g.toFixed(3)} poor ${p.toFixed(3)} ratio ${ratio.toFixed(2)}, bar ${barOf(name).toFixed(2)} (old engine ${BASE[name].ratio})`;


const SHOOTING = lazy(() => mirrored(120, 'striker2', { over: { sho: 95 }, away: { sho: 55 }, idx: 9 }));
test('shooting skill: a better finisher scores more from the same slot', async () => {
  const { g, p } = await SHOOTING();
  const name = 'shooting_striker_goals';
  assert.ok(g[0] / p[0] >= barOf(name), ratioMsg(name, g[0], p[0], g[0] / p[0]));
});


// I4 ruling: a pas-72 passer's 20 m ball, over all his passes in a match (pressed or not), misses
// by 1.3-1.8 m on average
const PASS_MISS = lazy(() => pool(1, 21, skillJob, { measure: 'passMiss', over: { pas: 72 }, away: { pas: 72 } }));
test('a pas-72 20 m pass misses by 1.3-1.8 m on average in a match', async () => {
  const [sum, n] = sumUp(await PASS_MISS());
  assert.ok(n > 500, `only ${n} passes measured`);
  assert.ok(sum / n >= 1.3 && sum / n <= 1.8, `mean miss ${(sum / n).toFixed(2)} m over ${n} passes`);
});

const PASSING = lazy(() => goodPoor(60, 'passing', { over: { pas: 92 } }, { over: { pas: 55 } }));
test('passing skill: better passers complete more passes, and pull off more of their one-twos', async () => {
  const { g, p } = await PASSING();
  const name = 'passing_completion';
  const cg = g[0] / g[1]; const cp = p[0] / p[1];
  assert.ok(cg / cp >= barOf(name), ratioMsg(name, cg, cp, cg / cp));
  assert.ok(g[3] / g[2] > p[3] / p[2], `one-twos won: passers ${(g[3] / g[2]).toFixed(2)} vs poor ${(p[3] / p[2]).toFixed(2)}`);
  assert.ok(g[4] > p[4], `switches: passers ${g[4]} vs poor ${p[4]}`);
});


const DRIBBLING = lazy(() => goodPoor(80, 'dribbling', // (80: a poor dribbler tries only about twice a match)
  { over: { dri: 92 } }, { over: { dri: 55 } }));
test('dribbling skill: good dribblers win more of their take-ons, poor ones still try now and then', async () => {
  const { g, p } = await DRIBBLING();
  const name = 'dribbling_win_rate';
  // per take-on attempted (stats.dribbles counts take-ons only, not every tackle lost)
  const rg = g[0] / g[1]; const rp = p[0] / p[1];
  assert.ok(rg / rp >= barOf(name), ratioMsg(name, rg, rp, rg / rp));
  assert.ok(rg > 0.45 && rg < 0.7 && rp > 0.2 && rp < 0.4, `take-ons won: good ${rg.toFixed(2)}, poor ${rp.toFixed(2)}`);
  // they choose to take men on less, not almost never
  assert.ok(g[1] > p[1] && g[1] < p[1] * 4, `take-ons a match: good ${g[1] / 80}, poor ${p[1] / 80}`);
});


const DEFENDING = lazy(() => goodPoor(20, 'conceded', { over: { def: 93 } }, { over: { def: 55 } }));
test('defending skill: good defenders concede fewer goals', async () => {
  const { g, p } = await DEFENDING();
  const name = 'defending_goals_conceded';
  assert.ok(p[0] / g[0] >= barOf(name), ratioMsg(name, g[0] / 20, p[0] / 20, p[0] / g[0]));
});


// (600 matches a side on seeds 5001.., none of which the engine was tuned on: about 1300 through
// balls from the slow side, so the ratio's error is about 0.03, and it must clear the bar by that)
const PACE = lazy(() => goodPoor(600, 'through', { over: { pac: 93 } }, { over: { pac: 55 } }, 5001));
test('pace: quick runners get on the end of more through balls', async () => {
  const { g, p } = await PACE();
  const name = 'pace_through_ball_success';
  const rg = g[0] / g[1]; const rp = p[0] / p[1];
  assert.ok(rg / rp >= barOf(name) + 0.03, ratioMsg(name, rg, rp, rg / rp));
});


const CLAIMS = lazy(() => mirrored(150, 'claims2', { over: { phy: 95 }, away: { phy: 55 }, roles: ['GK'] }));
test('a commanding goalkeeper (physical) claims more crosses and corners', async () => {
  const { g, p } = await CLAIMS();
  const name = 'physical_gk_claims_per_match';
  assert.ok(g[0] / p[0] >= barOf(name), ratioMsg(name, g[0] / 150, p[0] / 150, g[0] / p[0]));
});


const SAVES = lazy(() => mirrored(80, 'saves2', { over: { def: 95 }, away: { def: 55 }, roles: ['GK'] }));
test('goalkeeping: a good keeper saves more of the shots on target', async () => {
  const { g, p } = await SAVES();
  const name = 'goalkeeper_save_rate';
  const rg = g[0] / g[1]; const rp = p[0] / p[1];
  assert.ok(rg / rp >= barOf(name), ratioMsg(name, rg, rp, rg / rp));
});


const FREEKICKS = lazy(() => mirrored(250, 'fk2', { over: { fk: 60 }, away: { fk: 60 }, taker: { i: 7, over: { fk: 99 } } }));
test('free kicks: a specialist goes for goal from range more often, and scores from them', async () => {
  // home: slot 7 kicks at 99, everyone else at 60 (the best taker on the pitch takes them); away: all at 60
  const { g, p } = await FREEKICKS();
  assert.ok(g[0] > p[0] && g[0] > 0, `direct free-kick goals: specialist ${g[0]} vs poor takers ${p[0]}`);
  assert.ok(g[1] > 30 && p[1] > 30, `free kicks in range: ${g[1]} / ${p[1]}`);
  assert.ok(g[2] / g[1] > p[2] / p[1] + 0.15, `struck at goal from range: specialist ${(g[2] / g[1]).toFixed(2)}, poor takers ${(p[2] / p[1]).toFixed(2)}`);
});


// (300 matches a side on seeds 7001.., none of which it was tuned on: the ratio's error is about
// 0.03, and it must clear the bar by 0.09, to 1.18)
const ATTACKING = lazy(() => goodPoor(300, 'shots', { tac: { home: { mentality: 'attacking' } } }, { tac: { home: { mentality: 'defensive' } } }, 7001));
test('tactics: an attacking side shoots more than a defensive one', async () => {
  const { g, p } = await ATTACKING();
  const name = 'tactics_attacking_shots';
  assert.ok(g[0] / p[0] >= barOf(name) + 0.09, ratioMsg(name, g[0] / 300, p[0] / 300, g[0] / p[0]));
});


const PRESS = lazy(() => goodPoor(80, 'wins', { tac: { home: { press: 'high' } } }, { tac: { home: { press: 'low' } } }));
test('tactics: a high press wins the ball back more, and more of it in the opposition half', async () => {
  const { g, p } = await PRESS();
  const name = 'tactics_press_ball_wins';
  assert.ok(g[0] / p[0] >= barOf(name), ratioMsg(name, g[0] / 80, p[0] / 80, g[0] / p[0]));
  assert.ok(g[1] / p[1] >= barOf(name), `won in the opposition half: high ${g[1] / 80} vs low ${p[1] / 80} a match`);
});


const STYLES = lazy(() => goodPoor(20, 'kinds', { tac: { home: { style: 'possession' } } }, { tac: { home: { style: 'direct' } } }));
test('tactics: a possession side plays more short passes, a direct side more long ones', async () => {
  const { g: pos, p: dir } = await STYLES();
  const short = (a) => a[0] / a[2]; const long = (a) => a[1] / a[2];
  assert.ok(short(pos) > short(dir) + 0.05, `short passes: possession ${short(pos).toFixed(2)} vs direct ${short(dir).toFixed(2)}`);
  assert.ok(long(dir) > long(pos) * 1.2, `long passes: direct ${long(dir).toFixed(2)} vs possession ${long(pos).toFixed(2)}`);
});

test('referee: a strict referee (1.2 and over) shows more yellows than a lenient one (0.8 and under), and more cards', async () => {
  // the shared strong v weaker matches: [strictness, yellows, cards (a second yellow counted once)]
  const rows = (await svw()).map((m) => m.ref);
  const avg = (a, k) => a.reduce((t, q) => t + q[k], 0) / a.length;
  const strict = avg(rows.filter((q) => q[0] >= 1.2), 1); const lenient = avg(rows.filter((q) => q[0] <= 0.8), 1);
  const name = 'referee_yellows_per_match';
  assert.ok(strict / lenient >= barOf(name), ratioMsg(name, strict, lenient, strict / lenient));
  // and by quarters of strictness, all cards
  const all = rows.slice().sort((p, q) => p[0] - q[0]);
  const q = Math.floor(all.length / 4);
  const lo = avg(all.slice(0, q), 2); const hi = avg(all.slice(all.length - q), 2);
  assert.ok(hi > lo * 1.3, `strictest quarter ${hi.toFixed(2)} cards a match, most lenient ${lo.toFixed(2)}`);
});

const GAME_STATE = lazy(() => pool(1, 151, (c, s) => {
  const r = c.Engine.simulate(c.strong, c.strong, s);
  const sc = { home: 0, away: 0 }; let trailing = 0; let leading = 0;
  for (const e of r.events) {
    if (['goal', 'save', 'miss'].includes(e.type) && e.minute >= 70 && e.kind !== 'penalty') {
      const diff = sc[e.side] - sc[e.side === 'home' ? 'away' : 'home'];
      if (diff < 0) trailing++;
      if (diff > 0) leading++;
    }
    if (e.type === 'goal') sc[e.side]++;
  }
  return [trailing, leading];
}));

test('game state: a side chasing the game late on shoots more than one protecting a lead', async () => {
  // equal sides, so being ahead does not just mean being the better team
  const rows = await GAME_STATE();
  const [trailing, leading] = sumUp(rows);
  assert.ok(trailing > leading * 1.15, `late shots: trailing ${trailing} vs leading ${leading}`);
});

test('form on the day: players vary from match to match, the same seed gives the same form', () => {
  const a = play(1).form;
  assert.ok(a && Object.keys(a).length >= 22);
  assert.deepEqual(a, Engine.simulate(strong, weaker, 1).form);
  assert.notDeepEqual(a, play(2).form);
  Object.values(a).forEach((f) => assert.ok(f >= 0.9 && f <= 1.1, `form ${f}`));
});


test('wing play: wide men take it down the line, then cross or cut back, and crosses are headed in', async () => {
  const N = SVW_N;
  const o = await svwTotal();
  assert.ok(o.runs / N >= 1, `wing runs per match ${o.runs / N}`);
  assert.ok(o.delivered / o.runs > 0.5, `the wing run ends in a pass or shot ${(100 * o.delivered / o.runs).toFixed(1)}%`);
  assert.ok(o.crosses / N >= 4, `crosses per match ${o.crosses / N}`);
  assert.ok(o.cutbacks / N >= 0.6, `cut-backs per match ${o.cutbacks / N}`);
  assert.ok(o.crossGoals / N >= 0.22, `goals from crosses / cut-backs per match ${o.crossGoals / N}`);
  assert.ok(o.headers / N >= 0.15, `headed goals per match ${o.headers / N}`);
});

test('switching play and one-twos happen at sensible rates', async () => {
  const N = SVW_N;
  const o = await svwTotal();
  assert.ok(o.switches / N > 0.3, `switches per match ${o.switches / N}`);
  assert.ok(o.longSwitches / N > 0.1, `long switches per match ${o.longSwitches / N}`);
  assert.ok(o.oneTwos / N > 1 && o.oneTwos / N < 15, `one-twos per match ${o.oneTwos / N}`); // (real: about 8-15 wall passes)
  assert.ok(o.oneTwosWon / o.oneTwos > 0.4 && o.oneTwosWon / o.oneTwos < 0.97, `one-twos won ${(100 * o.oneTwosWon / o.oneTwos).toFixed(1)}%`);
});

test('offside is only given against a run in behind, never from a throw-in, corner or goal kick', async () => {
  const N = SVW_N;
  const o = await svwTotal();
  assert.ok(o.offsides / N > 0.4 && o.offsides / N < 3, `offsides per match ${o.offsides / N}`);
  assert.equal(o.exempt, 0, 'offside from a restart that cannot give it');
  assert.ok(o.fromRuns / o.offsides > 0.8, `offside men running forward as the ball was played: ${o.fromRuns} of ${o.offsides}`);
});

const STREAM = lazy(() => pool(1, 41, (c, s) => {
  const forms = Object.keys(c.FORMATIONS);
  const home = c.lineup(forms[s % forms.length], c.strong.map((e) => e.player.id));
  const away = c.lineup(forms[(s * 3 + 1) % forms.length], c.weaker.map((e) => e.player.id));
  const r = c.Engine.simulate(home, away, s * 7717, null, { stamina: s % 2 === 0, bench: { home: [c.P.kane, c.P.pedri], away: [c.P.salah, c.P.rodri] } });
  const bad = []; const tr = r.track;
  const pid = (side, i) => (side === 'home' ? i : 11 + i);
  // played by whoever has it: the passer / shooter was on the ball (within 2 m of it) at some
  // frame since the previous event
  const near = (p, f0, f1) => {
    for (let g = Math.max(0, f0); g <= f1; g++) {
      if (Math.hypot(tr.pos[g * 44 + 2 * p] / c.Track.SCALE - tr.ball[g * 3] / c.Track.SCALE, tr.pos[g * 44 + 2 * p + 1] / c.Track.SCALE - tr.ball[g * 3 + 1] / c.Track.SCALE) <= 2) return true;
    }
    return false;
  };
  let t = -1; let clock = -1; const n = { home: {}, away: {} };
  // one carry (dribble events by the same man with nothing else between) beats each defender once
  // (one he loses it in ends it: he may win it back off a loose ball, with no event, and go again)
  let carry = ''; const beat = new Set(); const takeOns = { home: [0, 0], away: [0, 0] };
  r.events.forEach((e, i) => {
    const who = e.side + ':' + e.from;
    if (e.type !== 'dribble' || who !== carry) { carry = e.type === 'dribble' ? who : ''; beat.clear(); }
    if (e.type === 'dribble' && !e.ok) beat.clear();
    if (e.type === 'dribble' && e.ok) {
      if (beat.has(e.by)) bad.push(`${who} beat ${e.by} twice in one carry at ${e.t}`);
      beat.add(e.by);
    }
    if (e.type === 'dribble' && e.takeOn) { takeOns[e.side][0]++; if (e.ok) takeOns[e.side][1]++; }
    if (e.t < t) bad.push(`${e.type} at ${e.t} after ${t}`);
    t = e.t;
    if (e.type === 'half') clock = 45;
    else { const m = e.minute + (e.plus || 0) / 100; if (m < clock) bad.push(`clock ${m} after ${clock}`); clock = m; }
    if (e.side) n[e.side][e.type] = (n[e.side][e.type] || 0) + 1;
    if (['pass', 'intercept', 'dribble', 'goal', 'save', 'miss', 'offside'].includes(e.type)) {
      // (offside on a rebound names the man who struck it: look from before the save or the post)
      const skip = e.type === 'offside' ? ['added', 'sub', 'foul', 'save', 'miss'] : ['added', 'sub', 'foul'];
      const prev = r.events.slice(0, i).reverse().find((x) => !skip.includes(x.type));
      const f0 = prev ? Math.round(prev.t * 10) - 1 : 0;
      if (!near(pid(e.side, e.from), f0, Math.round(e.t * 10))) bad.push(`${e.type} at ${e.t}: ${e.side} ${e.from} never had the ball`);
    }
  });
  for (const side of ['home', 'away']) {
    const st = r.stats[side]; const k = (x) => n[side][x] || 0;
    if (st.shots !== k('goal') + k('save') + k('miss')) bad.push('shots');
    if (st.onTarget !== k('goal') + k('save')) bad.push('on target');
    if (st.corners !== k('corner')) bad.push('corners');
    if (st.fouls !== k('foul')) bad.push('fouls');
    if (st.offsides !== k('offside')) bad.push('offsides');
    if (st.completed !== k('pass') || st.completed > st.passes) bad.push('passes');
    if (st.goals !== r.score[side]) bad.push('goals');
    if (st.dribbles !== takeOns[side][0] || st.dribblesWon !== takeOns[side][1]) bad.push('take-ons');
  }
  return bad.map((b) => `seed ${s * 7717}: ${b}`);
}));

test('the event stream is consistent: the clock never runs back, the ball is played by whoever has it, stats match events', async () => {
  const rows = await STREAM();
  assert.deepEqual(rows.flat(), []);
});

// Where shots are struck from (the ball on the track, the last frame the shooter had it at his feet
// before the event): about a fifth or more from outside the box, none from beyond 35 m.
const SHOT_SPOTS = lazy(() => pool(1, 61, (c, s) => {
  const r = c.Engine.simulate(c.strong, c.weaker, s);
  const tr = r.track;
  const o = { n: 0, out: 0, far: 0 };
  for (const e of r.events) {
    if (!['goal', 'save', 'miss'].includes(e.type) || e.drift) continue;
    o.n++;
    if (e.kind === 'penalty') continue;
    const sp = e.side === 'home' ? e.from : 11 + e.from;
    let f = Math.round(e.t * 10);
    const f1 = f - 60; // (6 s: a free kick wide may roll on for a while before it is out)
    const bx = (g) => tr.ball[g * 3] / c.Track.SCALE; const by = (g) => tr.ball[g * 3 + 1] / c.Track.SCALE;
    const near = (g, m) => Math.hypot(bx(g) - tr.pos[g * 44 + 2 * sp] / c.Track.SCALE, by(g) - tr.pos[g * 44 + 2 * sp + 1] / c.Track.SCALE) <= m;
    const fe = f;
    while (f > f1 && f > 0 && !near(f, 1.6)) f--;
    if (f <= f1 || f <= 0) { f = fe; while (f > f1 && f > 0 && !near(f, 2.5)) f--; } // (a free kick: he may stand further off)
    const gx = e.side === 'home' ? c.W : 0;
    const x = tr.pos[f * 44 + 2 * sp] / c.Track.SCALE; const y = tr.pos[f * 44 + 2 * sp + 1] / c.Track.SCALE;
    if (Math.abs(gx - x) > 16.5 || Math.abs(y - c.H / 2) > 20.16) o.out++;
    if (Math.hypot(gx - x, c.H / 2 - y) > 35.5) o.far++;
  }
  return o;
}));

test('shots: at least 15 % from outside the box, none from beyond 35 m', async () => {
  const t = total(await SHOT_SPOTS());
  assert.ok(t.n > 1000, `${t.n} shots`);
  assert.ok(t.out / t.n >= 0.15, `${t.out} of ${t.n} shots from outside the box (${((100 * t.out) / t.n).toFixed(1)} %)`);
  assert.equal(t.far, 0, `${t.far} shots from beyond 35 m`);
});

// (seeds 1900..: on 900.. one match of the 48 went 7-2 after the round-3 changes. Since Round 5's
// goals follow-up the tail has grown: matches of 8+ goals 0.79 -> 1.07 %, of 9+ 0.11 -> 0.16 %
// (goals review, 3200 matches); e2-metrics reports the 8+ share so a heavier tail stays visible)
const SWEEP = lazy(() => pool(0, 48, (c, i) => {
  const forms = Object.keys(c.FORMATIONS); // 4 formations: 16 pairings x 3 tactics
  const TAC = [{}, { mentality: 'attacking', style: 'direct', press: 'high' }, { mentality: 'defensive', style: 'possession', press: 'low' }];
  const f = Math.floor(i / 3) % 16; const k = i % 3;
  const home = c.lineup(forms[Math.floor(f / 4)], c.strong.map((e) => e.player.id));
  const away = c.lineup(forms[f % 4], c.weaker.map((e) => e.player.id));
  const r = c.Engine.simulate(home, away, 1900 + i, { home: TAC[k], away: TAC[(k + 1) % 3] });
  let back = false; let t = -1; let gap = 0;
  for (const e of r.events) { if (e.t < t) back = true; gap = Math.max(gap, e.t - t); t = e.t; }
  return {
    what: `${forms[Math.floor(f / 4)]} v ${forms[f % 4]}, tactics ${k}`, end: r.events.at(-1).type,
    goals: r.score.home + r.score.away, passes: r.stats.home.passes + r.stats.away.passes, back, gap,
  };
}));

test('every formation and tactic pairing finishes with sane numbers', async () => {
  const rows = await SWEEP();
  assert.equal(rows.length, 48);
  for (const m of rows) {
    assert.equal(m.end, 'end', `${m.what}: did not finish`);
    // (a sanity bound on one match, not a calibration: 3-6 on 4.0 xG happens; 3 in 480 sweep
    // matches reach 9 since Round 5's fix round, 1 before)
    assert.ok(m.goals >= 0 && m.goals <= 10, `${m.what}: ${m.goals} goals`);
    assert.ok(m.passes >= 120, `${m.what}: ${m.passes} passes`);
    assert.ok(!m.back, `${m.what}: the clock ran back`);
    assert.ok(m.gap < 40, `${m.what}: nothing happened for ${m.gap.toFixed(1)} s (the ball stuck)`);
  }
  const avg = rows.reduce((t, m) => t + m.goals, 0) / rows.length;
  assert.ok(avg > 1.5 && avg < 4.5, `${avg.toFixed(2)} goals a match over the sweep`);
});

// ---------- movement, read off the track (seeds 1..6, the cached matches) ----------
// Measured as the controller's scripts do: speeds frame to frame, the defending side's shape while
// the other side has the ball, the attacking side's depth with the ball in the final third.
const MOVE = (() => {
  let m = null;
  return () => {
    if (m) return m;
    const SC = Track.SCALE; const OFF = Track.OFF;
    const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; };
    const bands = [0, 0, 0, 0]; let ticks = 0;
    const jockey = []; const len = []; const sd = []; const backD = []; const fbD = []; const inF = []; const behind = [];
    let lonely = 0;
    for (const s of SEEDS) {
      const tr = play(s).track; const n = tr.n; const P = tr.pos;
      // (defending a corner the back line is in the box on its men, not flat: its flatness is taken
      // outside 3 s before to 10 s after a corner; since round 4 there are ~10 corners a match, not ~6)
      const cw = play(s).events.filter((e) => e.type === 'corner').map((e) => Math.round(e.t * 10));
      for (let p = 0; p < 22; p++) {
        for (let i = 1; i < n; i++) {
          const a = P[(i - 1) * 44 + 2 * p]; const b = P[i * 44 + 2 * p];
          if (a === OFF || b === OFF) continue;
          const v = Math.hypot(b - a, P[i * 44 + 2 * p + 1] - P[(i - 1) * 44 + 2 * p + 1]) / SC / 0.1;
          ticks++; bands[v < 2 ? 0 : v < 4 ? 1 : v <= 5.5 ? 2 : 3]++;
        }
      }
      let run = 0;
      for (let i = 1; i < n; i++) {
        const h = ownerAt(tr, i);
        const bx = tr.ball[i * 3] / SC; const by = tr.ball[i * 3 + 1] / SC; const bh = tr.ball[i * 3 + 2] / SC;
        // a lonely ball: loose on the ground in the pitch, nobody within 6 m, for 1.5 s or more
        let nd = Infinity;
        for (let p = 0; p < 22; p++) { const x = P[i * 44 + 2 * p]; if (x !== OFF) nd = Math.min(nd, Math.hypot(x / SC - bx, P[i * 44 + 2 * p + 1] / SC - by)); }
        if (h < 0 && bx > 0 && bx < W && by > 0 && by < H && bh < 0.5 && nd > 6) run++;
        else { if (run >= 15) lonely++; run = 0; }
        if (h < 0) continue;
        const hx = P[i * 44 + 2 * h] / SC; const hy = P[i * 44 + 2 * h + 1] / SC;
        // the nearest defender 1.5-4 m from the man on the ball
        const lo = h < 11 ? 11 : 0; let best = -1; let bd = Infinity;
        for (let k = lo; k < lo + 11; k++) { const x = P[i * 44 + 2 * k]; if (x === OFF) continue; const d = Math.hypot(x / SC - hx, P[i * 44 + 2 * k + 1] / SC - hy); if (d < bd) { bd = d; best = k; } }
        if (best >= 0 && bd >= 1.5 && bd < 4 && P[(i - 1) * 44 + 2 * best] !== OFF) {
          jockey.push(Math.hypot(P[i * 44 + 2 * best] - P[(i - 1) * 44 + 2 * best], P[i * 44 + 2 * best + 1] - P[(i - 1) * 44 + 2 * best + 1]) / SC / 0.1);
        }
        if (i % 5) continue;
        for (const side of [0, 1]) {
          const lu = side ? weaker : strong; const sl = side * 11; const attacking = h >= sl && h < sl + 11;
          const depth = (x) => (side ? W - x : x);
          const xs = []; const back = []; const fb = []; let nF = 0; let nB = 0;
          for (let k = 1; k < 11; k++) {
            const x = P[i * 44 + 2 * (sl + k)]; if (x === OFF) continue;
            const X = x / SC; xs.push(X);
            if (lu[k].slot.role === 'DEF') { back.push(X); if (lu[k].slot.y < 20 || lu[k].slot.y > 48) fb.push(depth(X)); }
            if (depth(X) > 70) nF++;
            if (depth(X) < depth(bx)) nB++;
          }
          if (!attacking) {
            len.push(Math.max(...xs) - Math.min(...xs));
            if (back.length >= 3 && !cw.some((f) => i >= f - 30 && i <= f + 100)) { const mu = back.reduce((t, v) => t + v, 0) / back.length; sd.push(Math.sqrt(back.reduce((t, v) => t + (v - mu) ** 2, 0) / back.length)); }
          } else if (depth(bx) > 70) {
            backD.push(Math.min(...back.map(depth))); if (fb.length) fbD.push(fb.reduce((t, v) => t + v, 0) / fb.length);
            inF.push(nF); behind.push(nB);
          }
        }
      }
    }
    m = {
      slow: bands[0] / ticks, mid: (bands[1] + bands[2]) / ticks, fast: bands[3] / ticks, jockey: q(jockey, 0.5),
      len: q(len, 0.5), len90: q(len, 0.9), sd: q(sd, 0.5), sd90: q(sd, 0.9),
      back: q(backD, 0.5), fb: q(fbD, 0.5), inF: q(inF, 0.5), behindMin: q(behind, 0.05), lonely: lonely / SEEDS.length,
    };
    return m;
  };
})();

test('movement: players jog most of the time, walking and sprinting are the exceptions', () => {
  const m = MOVE();
  assert.ok(m.fast <= 0.15, `above 5.5 m/s ${(100 * m.fast).toFixed(1)} %`);
  assert.ok(m.slow <= 0.32, `below 2 m/s ${(100 * m.slow).toFixed(1)} %`);
  assert.ok(m.mid >= 0.5, `2-5.5 m/s ${(100 * m.mid).toFixed(1)} %`);
});

test('the nearest defender jockeys the man on the ball: median 2.5 m/s or less at 1.5-4 m', () => {
  const m = MOVE();
  assert.ok(m.jockey <= 2.5, `median ${m.jockey.toFixed(2)} m/s`);
});

test('out of possession the block stays compact and the back line flat', () => {
  const m = MOVE();
  assert.ok(m.len <= 36 && m.len90 <= 44, `length median ${m.len.toFixed(1)} m, p90 ${m.len90.toFixed(1)} m`);
  assert.ok(m.sd <= 2.5 && m.sd90 <= 7, `back line x sd median ${m.sd.toFixed(1)} m, p90 ${m.sd90.toFixed(1)} m`);
});

test('in possession the side pushes up with the ball, and keeps men behind it', () => {
  const m = MOVE();
  assert.ok(m.back >= 45, `back line ${m.back.toFixed(1)} m with the ball in the final third`);
  assert.ok(m.fb >= 58, `full-backs ${m.fb.toFixed(1)} m`);
  assert.ok(m.inF >= 5, `${m.inF} outfielders in the final third`);
  assert.ok(m.behindMin >= 2, `${m.behindMin} outfielders behind the ball (5th percentile)`);
});

test('a loose ball is not left lying with nobody near it', () => {
  const m = MOVE();
  assert.ok(m.lonely <= 6, `${m.lonely.toFixed(1)} lonely balls a match`);
});

test('players are steered round each other, never shoved: position follows velocity', () => {
  // displacement a tick that the player's own velocity does not explain, over 2 m/s (a separation
  // shove applied straight to position would show here as a jump in on-screen pace)
  const m = Engine.create(strong, weaker, 2);
  const w = m.world; const X = new Float64Array(22); const Y = new Float64Array(22);
  let ticks = 0; let off = 0;
  while (!m.done) {
    for (let p = 0; p < 22; p++) { X[p] = w.px[p]; Y[p] = w.py[p]; }
    m.advance(m.t + 0.1); ticks++;
    for (let p = 0; p < 22; p++) {
      if (!w.on[p]) continue;
      if (Math.hypot(w.px[p] - X[p] - w.vx[p] * 0.1, w.py[p] - Y[p] - w.vy[p] * 0.1) / 0.1 > 2) off++;
    }
  }
  const perMin = off / ((ticks * 22) / 600);
  assert.ok(perMin <= 0.5, `${perMin.toFixed(2)} off-velocity jumps per player-minute`);
});

test('midfielders arrive to shoot: the forwards do not take every shot, and some are speculative', () => {
  // (12 matches: the share swings by several points between sets of six; on this pairing the
  // forwards are Haaland, Mbappe, Leao and Son)
  const role = {}; let n = 0; let low = 0;
  for (const s of [...SEEDS, 7, 8, 9, 10, 11, 12]) {
    for (const e of play(s).events) {
      if (!['goal', 'save', 'miss'].includes(e.type) || e.kind === 'penalty') continue;
      const r = (e.side === 'home' ? strong : weaker)[e.from].slot.role;
      role[r] = (role[r] || 0) + 1; n++;
      if (e.xg < 0.05) low++;
    }
  }
  assert.ok((role.MID || 0) / n >= 0.14, `midfielders ${role.MID} of ${n} shots`);
  assert.ok(role.FWD / n <= 0.8, `forwards ${role.FWD} of ${n} shots`);
  assert.ok(low / n >= 0.15, `xG under 0.05: ${low} of ${n} shots`);
});

// Goals are spread: midfielders arriving late, full-backs at the far post and centre-backs from set
// pieces chip in (every formation pairing, the strong side and the weaker one; 640 matches, about 1600
// goals: there, with Haaland and Mbappe up front, forwards 83.2 %, midfielders 13.4 %, defenders 3.4 %,
// against 85.6 / 11.9 / 2.5 before round 3, which fails all three bars; each bar is about 2 errors in)
const SPREAD = lazy(() => pool(1, 641, (c, s) => {
  const forms = Object.keys(c.FORMATIONS);
  const home = c.lineup(forms[s % 4], c.strong.map((e) => e.player.id));
  const away = c.lineup(forms[(s >> 2) % 4], c.weaker.map((e) => e.player.id));
  const r = c.Engine.simulate(home, away, 31000 + s);
  const row = [0, 0, 0, 0]; // FWD, MID, DEF goals, headers
  for (const e of r.events) {
    if (e.type !== 'goal' || e.drift) continue;
    const role = (e.side === 'home' ? home : away)[e.from].slot.role;
    row[role === 'FWD' ? 0 : role === 'MID' ? 1 : 2]++;
    if (e.kind === 'header') row[3]++;
  }
  return row;
}));
test('goals are spread: the forwards do not score them all, midfielders and defenders chip in', async () => {
  const [f, m, d, h] = sumUp(await SPREAD()); const n = f + m + d;
  assert.ok(n > 1000, `only ${n} goals`);
  assert.ok(f / n <= 0.85, `forwards ${f} of ${n}`);
  assert.ok(m / n >= 0.12, `midfielders ${m} of ${n}`);
  assert.ok(d / n >= 0.026, `defenders ${d} of ${n}`);
  assert.ok(h / n >= 0.1 && h / n <= 0.25, `headers ${h} of ${n}`);
});

// Set pieces bring shots: within 15 s of a corner, a free kick (not struck at goal) or a throw-in,
// before the other side has won it (an interception or a tackle), as tests of drama count them
const SET_SHOTS = lazy(() => pool(1, 81, (c, s) => {
  const forms = Object.keys(c.FORMATIONS);
  const r = c.Engine.simulate(c.lineup(forms[s % 4], c.strong.map((e) => e.player.id)), c.lineup(forms[(s >> 2) % 4], c.weaker.map((e) => e.player.id)), 41000 + s);
  let shots = 0; let set = 0; let from = null; let t0 = -99;
  for (const e of r.events) {
    if (['corner', 'throwin'].includes(e.type) || (e.type === 'freekick' && !e.direct)) { from = e.side; t0 = e.t; continue; }
    if ((e.type === 'intercept' && e.side !== from) || (e.type === 'dribble' && !e.ok && e.side !== from)) from = null;
    if (!['goal', 'save', 'miss'].includes(e.type) || e.kind === 'penalty') continue;
    shots++;
    if (e.kind !== 'freekick' && e.side === from && e.t - t0 <= 15) set++;
  }
  return [set, shots];
}));
test('set pieces bring shots: about a fifth come from a corner, a worked or crossed free kick or a throw', async () => {
  const [set, shots] = sumUp(await SET_SHOTS());
  assert.ok(set / shots >= 0.13 && set / shots <= 0.32, `${set} of ${shots} shots from set pieces`);
});

// Support: short of the final third, the man on the ball (not the keeper) has a team-mate within 20 m
// he can find, the lane to him clear of opponents ahead of the ball (none within 1.5 m of the line
// beyond the first half metre). Sampled every 0.5 s while a side has it: 8.1 % isolated (9.6 % before
// the support runs).
const SUPPORT = lazy(() => pool(1, 41, (c, s) => {
  const tr = c.Engine.simulate(c.strong, c.weaker, 61000 + s).track; const S = c.Track.SCALE; const OFF = c.Track.OFF;
  const X = (f, p) => tr.pos[f * 44 + 2 * p] / S; const Y = (f, p) => tr.pos[f * 44 + 2 * p + 1] / S;
  const blocked = (f, h, q) => {
    const ax = X(f, h); const ay = Y(f, h); const dx = X(f, q) - ax; const dy = Y(f, q) - ay; const L = Math.hypot(dx, dy) || 1e-9;
    for (let o = h < 11 ? 11 : 0, e = o + 11; o < e; o++) {
      if (tr.pos[f * 44 + 2 * o] === OFF) continue;
      const t = ((X(f, o) - ax) * dx + (Y(f, o) - ay) * dy) / L;
      if (t < 0.5) continue;
      const tt = Math.min(t, L);
      if (Math.hypot(ax + (tt * dx) / L - X(f, o), ay + (tt * dy) / L - Y(f, o)) < 1.5) return true;
    }
    return false;
  };
  const row = [0, 0, 0]; // samples, isolated, nobody within 15 m
  for (let f = 0; f < tr.n; f += 5) {
    let h = -1; for (let p = 0; p < 22; p++) if (tr.flags[f * 22 + p] & c.Track.HAS_BALL) h = p;
    if (h < 0 || h % 11 === 0) continue;
    const d = h < 11 ? X(f, h) : c.W - X(f, h);
    if (d >= 70) continue;
    row[0]++;
    let ok = false; let near = Infinity;
    for (let q = h < 11 ? 0 : 11, e = q + 11; q < e; q++) {
      if (q === h || q % 11 === 0 || tr.pos[f * 44 + 2 * q] === OFF) continue;
      const d = Math.hypot(X(f, q) - X(f, h), Y(f, q) - Y(f, h));
      near = Math.min(near, d);
      if (!ok && d <= 20 && !blocked(f, h, q)) ok = true;
    }
    if (!ok) row[1]++;
    if (near > 15) row[2]++;
  }
  return row;
}));
test('short of the final third the man on the ball has a team-mate to find', async () => {
  const [n, iso, alone] = sumUp(await SUPPORT());
  assert.ok(iso / n <= 0.09, `isolated ${iso} of ${n} samples`);
  // (the user's own words: nobody around him, no outfield team-mate within 15 m: 9.3 %; 12.1 % at 418348b)
  assert.ok(alone / n <= 0.105, `nobody within 15 m in ${alone} of ${n} samples`);
});

// The wide outlet: with a winger on the ball out wide in the other half, his full-back comes level
// with him or past him (outside: an overlap; inside: an underlap); spells counted once each.
const OVERLAPS = lazy(() => pool(1, 41, (c, s) => {
  const tr = c.Engine.simulate(c.strong, c.weaker, 62000 + s).track; const S = c.Track.SCALE;
  const X = (f, p) => tr.pos[f * 44 + 2 * p] / S; const Y = (f, p) => tr.pos[f * 44 + 2 * p + 1] / S;
  const wide = (sl) => (sl.role === 'FWD' && Math.abs(sl.y - 50) >= 25) || (sl.role === 'MID' && Math.abs(sl.y - 50) >= 30);
  let n = 0;
  for (const [L, lo, dir] of [[c.strong, 0, 1], [c.weaker, 11, -1]]) {
    let was = false;
    for (let f = 0; f < tr.n; f += 5) {
      let h = -1; for (let p = lo; p < lo + 11; p++) if (tr.flags[f * 22 + p] & c.Track.HAS_BALL) h = p;
      let now = false;
      if (h >= 0 && wide(L[h - lo].slot)) {
        const hx = X(f, h); const hy = Y(f, h); const d = dir > 0 ? hx : c.W - hx;
        if (d > 55 && Math.abs(hy - 34) > 14) {
          for (let q = 0; q < 11; q++) {
            const sl = L[q].slot;
            if (sl.role !== 'DEF' || Math.abs(sl.y - 50) < 30) continue;
            const qx = X(f, lo + q); const qy = Y(f, lo + q);
            if ((qy - 34) * (hy - 34) > 0 && (qx - hx) * dir > 1 && Math.hypot(qx - hx, qy - hy) < 20) now = true;
          }
        }
      }
      if (now && !was) n++;
      was = now;
    }
  }
  return [n, 1];
}));
test('a full-back overlaps (or underlaps) his winger on the ball', async () => {
  const [n, m] = sumUp(await OVERLAPS());
  assert.ok(n / m >= 1.5, `${(n / m).toFixed(2)} overlaps a match`); // (3.0; 0.25 before the outlet)
});

// Shots from the side of the box: struck more than 9.16 m off the middle (outside the six-yard box's
// width), where the shooter was when he struck it (as tests/e2-metrics.js finds it); and goals from
// an angle go in at the far post at least as often as at the near one
const WIDE = lazy(() => pool(1, 61, (c, s) => {
  const r = c.Engine.simulate(c.strong, c.weaker, 51000 + s); const tr = r.track; const S = c.Track.SCALE;
  const X = (f, p) => tr.pos[f * 44 + 2 * p] / S; const Y = (f, p) => tr.pos[f * 44 + 2 * p + 1] / S;
  const row = [0, 0, 0, 0]; // shots, from an angle, far-post goals, near-post goals (from an angle)
  for (const e of r.events) {
    if (!['goal', 'save', 'miss'].includes(e.type) || e.kind === 'penalty' || e.drift) continue;
    const p = e.side === 'home' ? e.from : 11 + e.from;
    let f = Math.round(e.t * 10); const f1 = f - 60;
    while (f > f1 && f > 0 && Math.hypot(tr.ball[f * 3] / S - X(f, p), tr.ball[f * 3 + 1] / S - Y(f, p)) > 1.6) f--;
    if (f <= f1) continue;
    row[0]++;
    const off = Y(f, p) - 34;
    if (Math.abs(off) <= 9.16) continue;
    row[1]++;
    if (e.type === 'goal') { const g = tr.ball[Math.round(e.t * 10) * 3 + 1] / S - 34; if (g * off < 0) row[2]++; else row[3]++; }
  }
  return row;
}));
test('shots come from the side of the box too, and from an angle they go in at the far post more', async () => {
  const [n, wide, far, near] = sumUp(await WIDE());
  assert.ok(wide / n >= 0.1, `${wide} of ${n} shots from an angle`);
  assert.ok(far >= near, `from an angle: ${far} in at the far post, ${near} at the near one`);
});

test('a side that wins it back in its own half breaks fast: some shots come on the counter', () => {
  // a counter shot (as tests/drama.js): the ball won in open play in the shooting side's own 60 m,
  // the shot within 15 s of it and more than 25 m further up
  let counters = 0; const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
  for (const s of seeds) {
    const m = Engine.create(strong, weaker, s);
    const live = [0];
    while (!m.done) { m.advance(m.t + 0.1); live.push(m.world.ball.live ? 1 : 0); }
    const r = m.result(); const tr = r.track;
    for (const e of r.events) {
      if (!['goal', 'save', 'miss'].includes(e.type) || e.kind === 'penalty' || e.kind === 'freekick') continue;
      const home = e.side === 'home'; const depth = (x) => (home ? x : W - x);
      const f = frameOf(e.t);
      for (let k = f - 1; k >= 0 && f - k <= 150 && live[k]; k--) {
        const o = ownerAt(tr, k);
        if (o >= 0 && (o < 11) !== home) {
          const won = depth(ballAt(tr, k + 1).x);
          if (won < 60 && depth(ballAt(tr, f).x) - won > 25) counters++;
          break;
        }
      }
    }
  }
  assert.ok(counters / seeds.length >= 0.5, `counter shots ${(counters / seeds.length).toFixed(2)} a match`);
});

test('late on, a side behind pushes up and a side ahead sits deeper and takes its time', () => {
  let seen = 0;
  for (const s of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const m = Engine.create(strong, weaker, s);
    while (!m.done && m.minuteAt(m.t).minute < 85) m.advance(m.t + 1);
    if (m.done) continue;
    const h = m.events.filter((e) => e.type === 'goal' && e.side === 'home').length;
    const a = m.events.filter((e) => e.type === 'goal' && e.side === 'away').length;
    if (h === a) continue;
    const lead = h > a ? 'home' : 'away'; const behind = h > a ? 'away' : 'home';
    const gs = m.world.gs;
    assert.ok(gs[behind].shift > 3 && gs[behind].forward > 1.2 && gs[behind].shoot > 1.2, `behind ${JSON.stringify(gs[behind])}`);
    assert.ok(gs[lead].shift < -2 && gs[lead].waste > 0.5 && gs[lead].forward < 1, `ahead ${JSON.stringify(gs[lead])}`);
    seen++;
  }
  assert.ok(seen >= 3, `${seen} matches with a lead at 85'`);
});

test('one man on each opponent: no two defenders mark the same man, nobody marks two', () => {
  // Defenders decide at different ticks (every 0.5-1 s, staggered), so a man's mark is the one he
  // chose at his last decision and holds until the next: on how many live ticks do two men of a side
  // hold the same opponent? (Cleared each tick, the claims de-duplicated only men deciding together: 41 %.)
  let ticks = 0; let dupTicks = 0; let marked = 0;
  for (const s of [1, 2, 3]) {
    const m = Engine.create(strong, weaker, s);
    const w = m.world; const cur = new Int8Array(22).fill(-1); const prevNext = new Float64Array(22);
    while (!m.done) {
      m.advance(m.t + 0.1);
      const br = w.brain;
      if (!br || !w.ball.live) continue;
      for (let p = 0; p < 22; p++) {
        if (br.nextOff[p] === prevNext[p]) continue;
        prevNext[p] = br.nextOff[p];
        let q0 = -1; const k = p < 11 ? 0 : 1;
        if (w.t - br.markT[k] < 0.15) for (let q = 0; q < 22; q++) if (br.markBy[q] === p) { assert.equal(q0, -1, `${p} marks two men`); q0 = q; }
        cur[p] = q0; if (q0 >= 0) marked++;
      }
      ticks++;
      let dup = false;
      for (let a = 0; a < 22 && !dup; a++) {
        for (let b = a + 1; b < 22; b++) {
          if (cur[a] >= 0 && cur[a] === cur[b] && (a < 11) === (b < 11) && w.on[a] && w.on[b]) { dup = true; break; }
        }
      }
      if (dup) dupTicks++;
    }
  }
  assert.ok(marked > 1000, `${marked} marks taken`);
  assert.ok(dupTicks / ticks <= 0.05, `an opponent marked by two men on ${(100 * dupTicks / ticks).toFixed(1)} % of live ticks`);
});

test('a man substituted at a corner does not walk to the corner flag, and the change is made', () => {
  // regression: the man coming off went to the nearest touchline straight out from him, so by the
  // goal line he walked to the corner flag, into the taker, and the corner waited for him for ever
  const Squad = require('../js/e2-squad.js');
  const w = World.create({ home: { lineup: strong, tactic: undefined, bench: [] }, away: { lineup: weaker, tactic: undefined, bench: [] }, seed: 1 });
  w.brain = { run: new Uint8Array(22), nextOff: new Float64Array(22) };
  for (let p = 0; p < 22; p++) { World.place(w, p, 30 + (p % 11) * 3, 20 + (p % 7) * 4); w.tx[p] = w.px[p]; w.ty[p] = w.py[p]; w.want[p] = 0; }
  // an away corner on the home goal line: the taker at the flag, men around him
  World.place(w, 21, 0.6, 0.6); World.place(w, 20, 2.5, 1.2); World.place(w, 3, 1.5, 2.2);
  w.lead = 21;
  const out = 2; World.place(w, out, 1.0, 3.5); // the home man coming off, by the flag
  const M = {
    world: w, n: 0, subP: new Int8Array([out, -1]), subIn: [weaker[1].player, null], subN: new Int32Array(2),
    subs: { home: 0, away: 0 }, booked: new Uint8Array(22), OV: new Uint8Array(22), emit: () => {},
  };
  let minX = Infinity;
  for (; M.n < 400 && M.subP[0] >= 0; M.n++) {
    M.OV.fill(0);
    Squad.walkOff(M, out);
    for (const p of [21, 20, 3]) { w.tx[p] = w.px[p]; w.ty[p] = w.py[p]; w.want[p] = 0; }
    if (M.subP[0] >= 0) minX = Math.min(minX, w.tx[out]);
    World.stepPlayers(w, 0.1);
    w.t += 0.1;
  }
  assert.equal(M.subP[0], -1, 'the change is made');
  assert.ok(M.n < 300, `made after ${M.n} ticks`);
  assert.ok(minX >= 10, `he heads for the touchline ${minX.toFixed(1)} m from the goal line, not the flag`);
});

test('the centre-backs go up for corners and a header is worth less than a shot with the foot', () => {
  let toDef = 0; let all = 0;
  for (const s of SEEDS) {
    for (const e of play(s).events) {
      if (e.type !== 'pass' || (e.kind !== 'corner' && e.kind !== 'fkcross')) continue;
      all++;
      if ((e.side === 'home' ? strong : weaker)[e.to].slot.role === 'DEF') toDef++;
    }
  }
  assert.ok(all >= 10 && toDef / all >= 0.25, `deliveries met by a defender: ${toDef} of ${all}`);
  assert.ok(Math.abs(Rules.xg(95, 34, 0, true) - 0.5 * Rules.xg(95, 34, 0)) < 1e-12);
});

const SET_PIECES = lazy(() => pool(1, 41, (c, s) => {
  let blocked = 0; let corners = 0; let spShots = 0; let lastSp = -99;
  for (const e of c.Engine.simulate(c.strong, c.weaker, s).events) {
    if (e.type === 'intercept' && e.blocked) blocked++;
    if (e.type === 'corner') corners++;
    if (e.type === 'corner' || e.type === 'freekick') lastSp = e.t;
    if (['goal', 'save', 'miss'].includes(e.type) && e.t - lastSp < 15) spShots++;
  }
  return [blocked, corners, spShots];
}));
test('set pieces come from blocked crosses and clearances, and lead to shots', async () => {
  const [blocked, corners, spShots] = sumUp(await SET_PIECES());
  const n = 40;
  assert.ok(blocked / n >= 0.1, `blocked crosses ${(blocked / n).toFixed(2)} a match`);
  assert.ok(corners / n >= 3.5, `corners ${(corners / n).toFixed(2)} a match`);
  assert.ok(spShots / n >= 2, `shots within 15 s of a set piece ${(spShots / n).toFixed(2)} a match`);
});

test('shots are blocked by the men in the way, misses are often narrow, the woodwork is rare', () => {
  let shots = 0; let blocked = 0; let wood = 0; let narrow = 0;
  for (const s of SEEDS) {
    for (const e of play(s).events) {
      if (!['goal', 'save', 'miss'].includes(e.type) || e.kind === 'penalty') continue;
      shots++;
      if (e.deflected) { blocked++; assert.ok(Number.isInteger(e.by), 'a blocked shot names the man who blocked it'); }
      if (e.woodwork) wood++;
      if (e.type === 'miss' && !e.over && !e.woodwork && !e.deflected && Math.abs(e.aimY - 50) <= 15.3) narrow++;
    }
  }
  const n = SEEDS.length;
  assert.ok(blocked / shots >= 0.1 && blocked / shots <= 0.35, `blocked ${blocked} of ${shots}`);
  assert.ok(wood / n <= 1.5, `woodwork ${(wood / n).toFixed(2)} a match`);
  assert.ok(narrow / n >= 1, `near misses ${(narrow / n).toFixed(2)} a match`);
});

test('good dribblers go at their man in the final third and out wide', () => {
  let attempts = 0;
  for (const s of SEEDS) attempts += play(s).stats.home.dribbles + play(s).stats.away.dribbles;
  assert.ok(attempts / SEEDS.length >= 18, `take-ons ${(attempts / SEEDS.length).toFixed(1)} a match`);
});

// (a keeper who mistakes where the shot will pass him lets in goals the draw never gave: they would
// pile up above xG)
const GXG = lazy(() => pool(1, 61, (c, s) => {
  let goals = 0; let xg = 0;
  for (const e of c.Engine.simulate(c.strong, c.weaker, s).events) {
    if (!['goal', 'save', 'miss'].includes(e.type) || e.kind === 'penalty') continue;
    xg += e.xg;
    if (e.type === 'goal') goals++;
  }
  return [goals, xg];
}));
test('the keeper reads the flight of the ball: goals follow xG', async () => {
  const [goals, xg] = sumUp(await GXG());
  assert.ok(goals / xg >= 0.8 && goals / xg <= 1.25, `goals ${goals} for xG ${xg.toFixed(1)}`);
});

// (late on legs go, the side behind throws men forward: the last quarter of an hour is not quieter)
// (240 matches, about 560 goals: on 60 the share's error was 3 points, and a fair 16 % could miss 13 %)
const LATE_GOALS = lazy(() => pool(1, 241, (c, s) => {
  let all = 0; let late = 0;
  for (const e of c.Engine.simulate(c.strong, c.weaker, s).events) {
    if (e.type !== 'goal') continue;
    all++;
    if (e.minute >= 76) late++;
  }
  return [all, late];
}));
test('the last quarter of an hour brings its share of goals', async () => {
  const [all, late] = sumUp(await LATE_GOALS());
  assert.ok(late / all >= 0.13, `${late} of ${all} goals from 76'`);
});

// (class tells: in a tackle, a loose ball, the keeper's and the finisher's edge)
const CLASS = lazy(() => pool(1, 61, (c, s) => {
  // the same side against itself, every rating 6 lower
  const down = (e) => {
    const p = { ...e.player };
    for (const k of ['pac', 'sho', 'pas', 'dri', 'def', 'phy', 'fk', 'att']) if (typeof p[k] === 'number') p[k] -= 6;
    return { ...e, player: p };
  };
  const weak = c.strong.map(down);
  const home = s % 2 === 1;
  const r = home ? c.Engine.simulate(c.strong, weak, s) : c.Engine.simulate(weak, c.strong, s);
  const gd = home ? r.score.home - r.score.away : r.score.away - r.score.home;
  return [gd > 0 ? 1 : 0, gd];
}));
test('the better side wins most of the time', async () => {
  const [wins, gd] = sumUp(await CLASS());
  assert.ok(wins / 60 >= 0.5, `strong side won ${wins} of 60`);
  assert.ok(gd / 60 >= 0.6, `goal difference ${(gd / 60).toFixed(2)} a match`);
});

// A save drawn for a shot is a save on the pitch: the keeper goes to where the ball passes nearest him
// (off his line too, for a cross he has come for) and it is decided once the ball is past him
const PHANTOM = lazy(() => pool(1, 101, (c, s) => {
  // each draw is held until the shot's own event (a ball that drifts in has no draw, and no pending one)
  if (!c.ph) {
    const P = c.ph = { pend: null };
    const draw = c.Rules.shotOutcome;
    c.Rules.shotOutcome = function () { const r = draw.apply(this, arguments); P.pend = r.save || r.caught; return r; };
  }
  c.ph.pend = null;
  let saves = 0; let phantoms = 0;
  const m = c.Engine.create(c.strong, c.weaker, s);
  while (!m.done) {
    for (const e of m.advance(m.t + 0.1)) {
      if (!['goal', 'save', 'miss'].includes(e.type) || c.ph.pend == null) continue;
      if (c.ph.pend) { saves++; if (e.type === 'goal') phantoms++; }
      c.ph.pend = null;
    }
  }
  return [saves, phantoms];
}));
test('a save drawn is not turned into a goal on the pitch', async () => {
  const [saves, phantoms] = sumUp(await PHANTOM());
  assert.ok(phantoms <= 3, `${phantoms} of ${saves} drawn saves went in`);
});

test('late on legs fade for everyone, more for the men who have done the running; with stamina only the energy model', () => {
  const m = Engine.create(strong, weaker, 7);
  while (!m.done) m.advance(m.t + 30);
  const w = m.world;
  const fades = [[], []];
  for (let p = 0; p < 22; p++) if (w.on[p] && w.entry[p].slot.role !== 'GK') fades[p < 11 ? 0 : 1].push(w.fade[p]);
  for (const f of fades) {
    const mean = f.reduce((a, v) => a + v, 0) / f.length;
    assert.ok(mean < 0.98 && mean > 0.88, `mean fade ${mean.toFixed(3)}`);
  }
  // (the hardest worker fades more than the least)
  let hi = -1; let lo = -1;
  for (let p = 1; p < 11; p++) {
    if (!w.on[p]) continue;
    if (hi < 0 || w.work[p] > w.work[hi]) hi = p;
    if (lo < 0 || w.work[p] < w.work[lo]) lo = p;
  }
  assert.ok(w.fade[hi] < w.fade[lo], `fade: hardest worker ${w.fade[hi].toFixed(3)}, least ${w.fade[lo].toFixed(3)}`);
  const s = Engine.create(strong, weaker, 7, undefined, { stamina: true });
  while (!s.done) s.advance(s.t + 30);
  for (let p = 0; p < 22; p++) assert.equal(s.world.fade[p], 1, 'no fade on top of the stamina model');
});

test('goal kicks: short only when it is on, otherwise long into the middle third; the opposition out of the box', () => {
  let n = 0; let short = 0; let long = 0; let inBox = 0;
  for (const s of SEEDS) {
    const r = play(s); const tr = r.track;
    for (const e of r.events) {
      if (e.type !== 'goalkick') continue;
      n++;
      const f0 = frameOf(e.t); const x0 = ballAt(tr, f0).x; const left = x0 < W / 2;
      // the opposition outside the penalty area when it is taken
      const lo = e.side === 'home' ? 11 : 0;
      for (let p = lo; p < lo + 11; p++) {
        const q = posAt(tr, f0, p);
        if (Math.abs(q.y - H / 2) < 20.16 && (left ? q.x < 16 : q.x > W - 16)) inBox++;
      }
      // how far it goes before anyone touches it (or 4 s)
      let far = 0;
      for (let f = f0 + 3; f < Math.min(tr.n, f0 + 40); f++) {
        far = Math.max(far, Math.abs(ballAt(tr, f).x - x0));
        if (f > f0 + 5 && ownerAt(tr, f) >= 0) break;
      }
      if (far < 25) short++;
      if (far >= 40) long++;
    }
  }
  assert.ok(n >= 6 * 6, `goal kicks ${n}`);
  assert.ok(short / n > 0.2 && short / n < 0.65, `short goal kicks ${(100 * short / n).toFixed(1)}%`);
  assert.ok(long / n > 0.2 && long / n < 0.65, `long goal kicks ${(100 * long / n).toFixed(1)}%`); // (real ~40-50 %)
  assert.ok(inBox / n < 0.2, `opponents in the box at the kick, per kick ${(inBox / n).toFixed(2)}`);
});

test('the referee keeps his distance: off the ball\'s path, 12-18 m from it, never sprinting', () => {
  let frames = 0; let eps = 0; let fast = 0; const dist = [];
  for (const s of SEEDS) {
    const tr = play(s).track; let inEp = false;
    for (let f = 1; f < tr.n; f++) {
      const b = ballAt(tr, f);
      const rx = tr.ref[f * 2] / Track.SCALE; const ry = tr.ref[f * 2 + 1] / Track.SCALE;
      const d = Math.hypot(b.x - rx, b.y - ry); dist.push(d); frames++;
      const close = d < 1.2 && b.h < 2;
      if (close && !inEp) eps++;
      inEp = close;
      const v = Math.hypot(rx - tr.ref[(f - 1) * 2] / Track.SCALE, ry - tr.ref[(f - 1) * 2 + 1] / Track.SCALE) / 0.1;
      if (v > 7) fast++;
    }
  }
  dist.sort((a, b) => a - b);
  const med = dist[dist.length >> 1];
  assert.ok(eps / SEEDS.length <= 4, `the ball within 1.2 m of the referee ${eps / SEEDS.length} a match`); // (was ~40)
  assert.ok(fast / frames <= 0.01, `referee over 7 m/s ${(100 * fast / frames).toFixed(2)}%`);
  assert.ok(med >= 10 && med <= 20, `median referee-ball distance ${med.toFixed(1)} m`);
});

test('pass choice: forward when it is on, a reset back when it is not, not endless square balls', () => {
  // At the moment of the decision: forward within 45 degrees of straight on, backward within 45 of
  // straight back, the rest sideways (keepers' passes left out).
  const Brain = require('../js/e2-brain.js');
  const { onBall } = Brain;
  let n = 0; let fwd = 0; let back = 0;
  Brain.onBall = (w, p, out) => {
    const o = onBall(w, p, out);
    if (o.action === 'pass' && w.entry[p].slot.role !== 'GK') {
      const dir = p < 11 ? 1 : -1;
      const a = Math.atan2(Math.abs(o.ty - w.ball.y), (o.tx - w.ball.x) * dir) * 180 / Math.PI;
      n++; if (a < 45) fwd++; else if (a > 135) back++;
    }
    return o;
  };
  try { for (let seed = 41; seed <= 48; seed++) Engine.simulate(strong, weaker, seed); } finally { Brain.onBall = onBall; }
  assert.ok(n > 8 * 200, `pass decisions ${n}`);
  assert.ok(fwd / n >= 0.3, `forward ${(100 * fwd / n).toFixed(1)}%`);
  assert.ok(back / n >= 0.1, `backward ${(100 * back / n).toFixed(1)}%`);
  assert.ok((n - fwd - back) / n <= 0.58, `sideways ${(100 * (n - fwd - back) / n).toFixed(1)}%`);
});
