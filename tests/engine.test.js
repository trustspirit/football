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

test('a stricter referee shows more cards', async () => {
  // 1,000 matches: run in worker threads (one match is ~0.2 s)
  const { Worker } = require('node:worker_threads');
  const path = require('node:path');
  const os = require('node:os');
  const N = 1000;
  const K = Math.max(1, Math.min(7, typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length));
  const src = `
    const { parentPort, workerData } = require('node:worker_threads');
    global.window = global;
    require(workerData.dir + '/players.js');
    require(workerData.dir + '/formations.js');
    const Engine = require(workerData.dir + '/engine.js');
    const P = global.PLAYER_BY_ID;
    const lineup = (f, ids) => global.FORMATIONS[f].map((slot, i) => ({ player: P[ids[i]], slot }));
    const a = lineup('4-3-3', ${JSON.stringify(['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'])});
    const b = lineup('4-4-2', ${JSON.stringify(['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'])});
    const out = [];
    for (let s = workerData.from; s < workerData.to; s++) {
      const r = Engine.simulate(a, b, s);
      const st = r.stats;
      out.push([r.referee.strict, st.home.yellows + st.away.yellows + st.home.reds + st.away.reds - (r.events.filter((e) => e.card === 'second-yellow').length)]);
    }
    parentPort.postMessage(out);
  `;
  const dir = path.join(__dirname, '..', 'js');
  const parts = await Promise.all(Array.from({ length: K }, (_, k) => new Promise((resolve, reject) => {
    const from = 1 + Math.floor((k * N) / K); const to = 1 + Math.floor(((k + 1) * N) / K);
    const wk = new Worker(src, { eval: true, workerData: { dir, from, to } });
    let got = false;
    wk.once('message', (m) => { got = true; resolve(m); });
    wk.once('error', reject);
    wk.once('exit', (code) => { if (!got) reject(new Error(`worker ${k} exited (code ${code}) without a result`)); });
  })));
  const all = parts.flat().sort((p, q) => p[0] - q[0]);
  assert.equal(all.length, N);
  const q = Math.floor(N / 4);
  const avg = (a) => a.reduce((s, p) => s + p[1], 0) / a.length;
  const lenient = avg(all.slice(0, q)); const strict = avg(all.slice(N - q));
  assert.ok(strict > lenient * 1.3, `strictest quarter ${strict.toFixed(2)} cards a match, most lenient ${lenient.toFixed(2)}`);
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
      // the pass: the last frame the passer had the ball, or the restart he took
      let f = frameOf(e.t);
      while (f > 0 && !(tr.flags[f * 22 + fp] & Track.HAS_BALL)) f--;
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
  const r = Engine.simulate(strong, weaker, 21, null, { forceRed: { pid: 3, t: 300 } });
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
  const r = Engine.simulate(strong, weaker, 22, null, { forceRed: { pid: 0, t: 300 } });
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
          if (p === taker || isOff(tr, f, p)) continue;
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

test('the whistle waits for a penalty', () => {
  // A penalty given just before time is up is taken after it, and the whistle goes once it is over.
  // Scenario: a home player on the ball 2 s before the first half's time is up is put in the away box,
  // where the forceRed test hook makes an away defender bring him down.
  const World = require('../js/e2-world.js');
  let found = 0;
  for (let s = 501; s <= 530 && !found; s++) {
    const first = Engine.create(strong, weaker, s);
    let board = null;
    while (!board) board = first.advance(first.t + 10).find((e) => e.type === 'added') || null;
    const limit = board.t + (board.extra * 600) / 45;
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
      for (let g = f - 150; g <= f + 5; g++) {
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
  // one clock minute = 600 / 45 s of sim time, from the kick-off to the half-time whistle
  const played = ((m.events.find((x) => x.type === 'half').t - m.events[0].t) * 45) / 600;
  for (let p = 0; p < 22; p++) {
    const e = w.entry[p];
    const rate = e.slot.role === 'GK' ? 0.12 : Math.max(0.2, 0.56 - (e.player.phy - 70) / 300);
    const want = Math.min(100, 100 - rate * played + 10); // (default tactics: mid press, x1)
    assert.ok(Math.abs(e.energy - want) < 0.2, `pid ${p}: energy ${e.energy.toFixed(2)}, expected ${want.toFixed(2)}`);
  }
  // no subs without the option
  assert.equal(Engine.simulate(strong, weaker, 3, null, { bench }).events.filter((e) => e.type === 'sub').length, 0);
});

test('a whole match is simulated within budget', () => {
  Engine.simulate(strong, weaker, 100); // warm up
  const t0 = process.hrtime.bigint();
  for (let s = 101; s <= 105; s++) Engine.simulate(strong, weaker, s);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 5;
  assert.ok(ms < 300, `${ms.toFixed(1)} ms per match`);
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

// 200 matches in worker threads: stats and labelled events.
async function manyMatches(from, to) {
  const { Worker } = require('node:worker_threads');
  const path = require('node:path');
  const os = require('node:os');
  const N = to - from;
  const K = Math.max(1, Math.min(7, typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length));
  const src = `
    const { parentPort, workerData } = require('node:worker_threads');
    global.window = global;
    require(workerData.dir + '/players.js');
    require(workerData.dir + '/formations.js');
    const Engine = require(workerData.dir + '/engine.js');
    const P = global.PLAYER_BY_ID;
    const lineup = (f, ids) => global.FORMATIONS[f].map((slot, i) => ({ player: P[ids[i]], slot }));
    const a = lineup('4-3-3', ${JSON.stringify(['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'])});
    const b = lineup('4-4-2', ${JSON.stringify(['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'])});
    const tot = { flags: { switchPlay: 0, onetwo: 0, wing: 0, rebound: 0, onetwoLost: 0 }, bad: [] };
    for (const side of ['home', 'away']) tot[side] = {};
    for (let s = workerData.from; s < workerData.to; s++) {
      const r = Engine.simulate(a, b, s);
      for (const side of ['home', 'away']) for (const k of Object.keys(r.stats[side])) tot[side][k] = (tot[side][k] || 0) + r.stats[side][k];
      const ev = r.events;
      for (let i = 0; i < ev.length; i++) {
        const e = ev[i];
        if (e.switchPlay) { tot.flags.switchPlay++; if (e.type !== 'pass') tot.bad.push('switchPlay on ' + e.type); }
        if (e.onetwo) { if (e.type === 'pass') tot.flags.onetwo++; else if (e.type === 'intercept') tot.flags.onetwoLost++; else tot.bad.push('onetwo on ' + e.type); }
        if (e.wing) { tot.flags.wing++; if (e.type !== 'dribble' || !e.ok) tot.bad.push('wing on ' + e.type); }
        if (e.rebound) {
          tot.flags.rebound++;
          if (!['goal', 'save', 'miss'].includes(e.type)) tot.bad.push('rebound on ' + e.type);
          let ok = false;
          for (let j = i - 1; j >= 0 && e.t - ev[j].t <= 8; j--) {
            const q = ev[j];
            if (q.side === e.side && (q.type === 'save' && !q.caught || q.type === 'miss' && q.woodwork)) ok = true;
          }
          if (!ok) tot.bad.push('rebound without a save/post before it at ' + e.t);
        }
      }
    }
    parentPort.postMessage(tot);
  `;
  const dir = path.join(__dirname, '..', 'js');
  const parts = await Promise.all(Array.from({ length: K }, (_, k) => new Promise((resolve, reject) => {
    const f = from + Math.floor((k * N) / K); const t = from + Math.floor(((k + 1) * N) / K);
    const wk = new Worker(src, { eval: true, workerData: { dir, from: f, to: t } });
    let got = false;
    wk.once('message', (m) => { got = true; resolve(m); });
    wk.once('error', reject);
    wk.once('exit', (code) => { if (!got) reject(new Error(`worker ${k} exited (code ${code}) without a result`)); });
  })));
  const tot = { flags: {}, bad: [], home: {}, away: {}, sum: {} };
  for (const m of parts) {
    for (const k of Object.keys(m.flags)) tot.flags[k] = (tot.flags[k] || 0) + m.flags[k];
    tot.bad.push(...m.bad);
    for (const side of ['home', 'away']) for (const k of Object.keys(m[side])) tot[side][k] = (tot[side][k] || 0) + m[side][k];
  }
  for (const k of Object.keys(tot.home)) tot.sum[k] = tot.home[k] + tot.away[k];
  return tot;
}

test('result screen rows are filled', async () => {
  const tot = await manyMatches(1, 201);
  if (process.env.E2_COUNTS) console.log(JSON.stringify({ sum: tot.sum, flags: tot.flags }));
  assert.deepEqual(tot.bad, []);
  for (const k of ['switches', 'oneTwos', 'dribbles', 'fkShots']) assert.ok(tot.sum[k] > 0, `${k} ${tot.sum[k]}`);
  assert.ok(tot.flags.wing > 0 && tot.flags.rebound > 0, JSON.stringify(tot.flags));
  assert.equal(tot.sum.switches, tot.flags.switchPlay, 'stats.switches counts the flag');
  assert.ok(tot.flags.switchPlay > 0);
  assert.equal(tot.sum.oneTwosWon, tot.flags.onetwo);
  assert.equal(tot.sum.oneTwos, tot.flags.onetwo + tot.flags.onetwoLost);
  assert.ok(tot.sum.oneTwosWon <= tot.sum.oneTwos);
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
