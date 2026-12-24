// The scenes a finished Engine 2 match is shown in: every shot, once, with what led to it.
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');
const Track = require('../js/e2-track.js');
const Player = require('../js/e2-player.js');
const Scenes = require('../js/scenes.js');

const P = global.PLAYER_BY_ID;
const side = (ids) => global.FORMATIONS['4-3-3'].map((slot, i) => ({ player: P[ids[i]], slot }));
const HOME = side(['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const AWAY = side(['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
const taken = [...HOME, ...AWAY].map((e) => e.player.id);
const spare = (pos, n) => global.PLAYERS.filter((p) => p.pos === pos && !taken.includes(p.id)).slice(0, n);
const bench = [...spare('DEF', 2), ...spare('MID', 2), ...spare('FWD', 1)];
const start = (seed, stamina) => Engine.create(HOME, AWAY, seed, {}, stamina ? { stamina: true, bench: { home: bench, away: bench.slice().reverse() } } : {});
const finish = (seed, stamina) => { const m = start(seed, stamina); m.advance(Infinity); return m; };
const MATCHES = Array.from({ length: 12 }, (_, i) => finish(i + 1, i % 2 === 1));
const isShot = (e) => ['goal', 'save', 'miss'].includes(e.type);
const isRed = (e) => e.type === 'foul' && (e.card === 'red' || e.card === 'second-yellow');
const pick = (m) => Scenes.pick({ events: m.events, end: (m.track.n - 1) / 10 });

test('every shot and every red card is in exactly one scene, in order, inside the record', () => {
  for (const m of MATCHES) {
    const end = (m.track.n - 1) / 10;
    const scenes = pick(m);
    scenes.forEach((s, i) => {
      assert.ok(s.a >= 0 && s.a < s.b && s.b <= end, `0 <= ${s.a} < ${s.b} <= ${end}`);
      assert.ok(Math.abs(s.a * 10 - Math.round(s.a * 10)) < 1e-6 && Math.abs(s.b * 10 - Math.round(s.b * 10)) < 1e-6, 'on recorded frames');
      if (i) assert.ok(s.a >= scenes[i - 1].b, 'scenes do not overlap');
      assert.equal(s.goal, s.shots.some((e) => e.type === 'goal'));
    });
    assert.deepEqual(scenes.flatMap((s) => s.shots), m.events.filter(isShot));
    assert.deepEqual(scenes.flatMap((s) => s.cards), m.events.filter(isRed));
    for (const s of scenes) for (const e of [...s.shots, ...s.cards]) assert.ok(e.t > s.a && e.t <= s.b);
  }
});

test('a scene starts 8 s before, or just before the corner, free kick, penalty or throw it comes from', () => {
  const from = {};
  for (const m of MATCHES) {
    for (const s of pick(m)) {
      from[s.from] = (from[s.from] || 0) + 1;
      const first = [...s.shots, ...s.cards].sort((x, y) => x.t - y.t)[0];
      assert.ok(first.t - s.a <= 8.05, `starts ${(first.t - s.a).toFixed(1)} s before`);
      if (s.from !== 'open') {
        const kick = m.events.filter((e) => e.type === s.from && e.t <= first.t).pop();
        assert.ok(kick && kick.t - s.a <= 2.25, `${s.from} ${(kick.t - s.a).toFixed(1)} s into the scene`);
      }
    }
  }
  assert.ok(from.open > 100 && from.corner > 5 && from.freekick > 5, JSON.stringify(from));
});

test('nobody changes places between the start of a scene and its first shot', () => {
  let subs = 0;
  for (const m of MATCHES) for (const s of pick(m)) { const t = Math.min(...[...s.shots, ...s.cards].map((e) => e.t)); subs += m.events.filter((e) => e.type === 'sub' && e.t > s.a && e.t <= t).length; }
  assert.equal(subs, 0);
});

test('two shots close together are one scene; a goal and a red card get time to sink in', () => {
  const ev = (t, type, more) => ({ t, type, side: 'home', from: 9, ...more });
  const one = Scenes.pick({ events: [ev(50, 'save'), ev(51.5, 'goal')], end: 1000 }); assert.equal(one[0].cut, true, 'none goes on from the one before'); assert.equal(one[0].seam, false);
  assert.equal(one.length, 1);
  assert.deepEqual([one[0].a, one[0].b, one[0].goal], [42, 56.3, true]);
  assert.equal(Scenes.pick({ events: [ev(50, 'save'), ev(70, 'miss')], end: 1000 }).length, 2);
  assert.equal(Scenes.pick({ events: [ev(50, 'miss')], end: 1000 })[0].b, 51.8);
  assert.equal(Scenes.pick({ events: [ev(50, 'foul', { card: 'red', by: 3 })], end: 1000 })[0].b, 53.2);
});

test('a shot just after kick-off, a shot on the whistle, a match without one', () => {
  const s = Scenes.pick({ events: [{ t: 3, type: 'miss', side: 'home', from: 9 }, { t: 99.9, type: 'goal', side: 'away', from: 9 }], end: 100 });
  assert.equal(s[0].a, 0);
  assert.equal(s[1].b, 100);
  assert.deepEqual(Scenes.pick({ events: [{ t: 0, type: 'kickoff', side: 'home' }, { t: 90, type: 'end' }], end: 100 }), []);
});

test('the player computes a match ahead without moving, then goes to a moment handing out what lies between', () => {
  let clock = 0;
  const p = Player.create({ Engine, Track, home: HOME, away: AWAY, seed: 5, now: () => (clock += 1) });
  let calls = 0;
  while (!p.compute(5)) { calls++; assert.equal(p.t, 0); assert.equal(p.announced, 0); }
  assert.ok(calls > 10, 'in many short turns');
  assert.ok(p.match.done);
  const seen = [];
  p.seek(300); p.due((e) => seen.push(e)); assert.equal(p.t, 300); assert.ok(seen.every((e) => e.t <= 300));
  p.seek(100); assert.equal(p.t, 300, 'never back');
  p.seek(1e9); assert.equal(p.t, p.match.t); p.due((e) => seen.push(e));
  assert.deepEqual(seen, p.match.events);
  assert.ok(p.over);
});

// ---------- the whole match ----------
const film = (m) => Scenes.film({ events: m.events, track: m.track, end: (m.track.n - 1) / 10 });
const pieces = (m) => { const f = film(m); const l = []; for (let p = f.first(); p; p = f.after(p)) { l.push(p); assert.ok(l.length < 200, 'it comes to an end'); } return l; };

test('the whole match: pieces from the kick-off to the end, joined without a gap or with paper over what is left out', () => {
  const left = [];
  for (const m of MATCHES) {
    const end = (m.track.n - 1) / 10; const l = pieces(m);
    assert.equal(l[0].a, 0); assert.equal(l[0].cut, true); assert.ok(Math.abs(l[l.length - 1].b - end) < 0.11, `${l[l.length - 1].b} of ${end}`); let out = 0;
    l.forEach((p, i) => {
      assert.ok(p.b > p.a, `${p.a}-${p.b}`); assert.ok(p.b - p.a <= 40.1, `${(p.b - p.a).toFixed(1)} s long`);
      if (!i) return; const q = l[i - 1]; assert.equal(q.seam, !p.cut); if (!p.cut) assert.equal(p.a, q.b); else { assert.ok(p.a >= q.b, `back from ${q.b} to ${p.a}`); out += p.a - q.b; }
    });
    left.push(out / end);
    assert.deepEqual(l.flatMap((p) => p.shots), m.events.filter(isShot)); assert.deepEqual(l.flatMap((p) => p.cards), m.events.filter(isRed)); assert.ok(l.every((p) => p.shots.filter((e) => e.type === 'goal').length <= 1));
  }
  assert.ok(Math.max(...left) < 0.2, `left out ${left.map((x) => (100 * x).toFixed(0)).join(' ')} %`); // (celebrations, half-time, long waits for a restart)
});

test('after a goal the celebration, then paper until the kick-off; the same at half-time', () => {
  let goals = 0;
  for (const m of MATCHES) {
    const l = pieces(m); const kick = (t) => m.events.find((e) => e.type === 'kickoff' && e.t > t);
    l.forEach((p, i) => {
      const goal = p.shots.find((e) => e.type === 'goal'); if (!goal) return; goals++;
      assert.ok(!p.seam && (p.b - goal.t < 4.9 || i === l.length - 1) && p.b - goal.t > 1, `goal at ${goal.t}, on until ${p.b}`); const k = kick(goal.t); if (k) { const q = l[i + 1]; assert.ok(q.cut && k.t - q.a < 1.6 && k.t > q.a, `kick-off at ${k.t}, back at ${q.a}`); }
    });
    const half = m.events.find((e) => e.type === 'half'); const i = l.findIndex((p) => half.t > p.a + 0.05 && half.t <= p.b + 0.05); if (l[i].cut && kick(half.t).t - l[i].a < 1.6) continue; /* (a goal just before it: straight to the second half) */ assert.ok(l[i].b - half.t < 1.5 && l[i + 1].cut && kick(half.t).t - l[i + 1].a < 1.6, `half-time at ${half.t}, on until ${l[i].b}, back at ${l[i + 1].a} for ${kick(half.t).t}`);
  }
  assert.ok(goals > 30, `${goals} goals`);
});

test('a substitution does not cut off a shot: it is seen to go out, and the restart to be taken', () => {
  for (const [wait, type, on] of [[20, 'goalkick', 16], [20, 'goalkick', 20], [34, 'corner', 34], [15, 'throwin', 15], [80, 'goalkick', 80]]) {
    const n = 500; const track = { n, ball: new Int16Array(n * 3), flags: new Uint8Array(n * 22), pos: new Int16Array(n * 44), ref: new Int16Array(n * 2) }; const out = 207; const kick = out + wait;
    for (let f = 0; f < n; f++) { track.ball[f * 3] = f <= 200 ? 9000 : f <= out ? 9000 + 250 * (f - 200) : Math.max(9950, 10750 - 250 * (f - out)); track.ball[f * 3 + 1] = 3400; if (f <= 200 || f > kick) track.flags[f * 22 + 9] = Track.HAS_BALL; }
    const cuts = Scenes.film({ track, end: (n - 1) / 10, events: [{ type: 'miss', side: 'home', from: 9, t: out / 10 }, { type: 'sub', side: 'home', i: 3, t: (out + on) / 10 }, { type, side: 'away', t: kick / 10 }] }).cuts;
    const what = `${type} after ${wait / 10} s, on at ${on / 10}: ${JSON.stringify(cuts)}`; assert.equal(cuts.length, 1, what); const [c] = cuts;
    assert.ok(c.from >= out / 10 + Math.min(0.5, wait / 10 - 1), what); assert.ok(c.from < (out + on) / 10 && c.to >= c.from, what); assert.ok(c.to <= kick / 10 - 0.8 && c.to >= kick / 10 - 2.5, what);
  }
});

test('nothing that is play is left out, and nobody changes places in the middle of a piece', () => {
  for (const m of MATCHES) {
    const l = pieces(m); const t = m.track; const shown = (s) => l.some((p) => s >= p.a - 1e-6 && s <= p.b + 1e-6);
    for (const e of m.events) if (['pass', 'dribble', 'intercept', 'goal', 'save', 'miss', 'corner', 'freekick', 'penalty', 'throwin', 'goalkick', 'kickoff'].includes(e.type)) assert.ok(shown(e.t), `${e.type} at ${e.t}`);
    for (let f = 0; f < t.n; f++) { let has = false; for (let p = 0; p < 22 && !has; p++) has = (t.flags[f * 22 + p] & Track.HAS_BALL) !== 0; if (has && !shown(f / 10)) { const dead = l.some((p, i) => p.cut && i && f / 10 > l[i - 1].b && f / 10 < p.a); assert.ok(dead); const next = m.events.find((e) => e.t >= f / 10); assert.ok(next, `${f / 10}`); } }
    for (const e of m.events.filter((x) => x.type === 'sub')) { // only behind the paper, or while the ball waits at a piece's beginning (after the last restart: not shown)
      const p = l.find((x) => e.t > x.a && e.t <= x.b); if (!p) continue; const live = m.events.find((x) => x.t >= p.a && ['corner', 'freekick', 'penalty', 'throwin', 'goalkick', 'kickoff'].includes(x.type));
      if (live && live.t >= e.t - 0.01) assert.ok(p.cut && p.who >= e.t, `${e.t} in ${p.a}-${p.b}`); else { assert.equal(p, l[l.length - 1], `${e.t} in ${p.a}-${p.b}`); assert.ok(p.who < e.t); }
    }
  }
});

test('a seam is at a quiet moment: the ball in play, no keeper down, no shot near', () => {
  let n = 0; let rough = 0; let held = 0;
  for (const m of MATCHES) {
    const dead = Scenes.deadBalls({ events: m.events, track: m.track });
    for (const p of pieces(m)) {
      if (!p.seam) continue; n++; const f = Math.round(p.b * 10); const waiting = dead.some((d) => p.b > d.from && p.b < d.kick + 2); assert.ok(!waiting || ++held < n * 0.01 + 1, `${held} seams while the ball is dead`); let calm = !waiting;
      for (let k = f - 50; k <= f + 12; k++) for (const g of [0, 11]) if (m.track.flags[k * 22 + g] & (Track.DIVE_L | Track.DIVE_R)) calm = false;
      for (const e of m.events) if (isShot(e) && e.t > p.b - 3 && e.t < p.b + 7) calm = false;
      if (!calm) rough++;
    }
  }
  assert.ok(n > 250, `${n} seams`); assert.ok(rough / n < 0.05, `${rough} of ${n} at a bad moment`); // (that nothing shows even there: view-scene.test.js)
});

test('from any moment on: the piece that begins there, or after what is left out', () => {
  const m = MATCHES[1]; const f = film(m); const all = pieces(m);
  for (const s of pick(m)) { const p = f.at(s.a); assert.equal(p.cut, true); assert.ok(p.a >= s.a && p.a < s.a + 16, `${s.a} -> ${p.a}`); assert.ok(p.b > p.a); const after = f.after(p); if (after) assert.ok(after.a >= p.b); }
  const cut = all.find((p, i) => i && p.cut && p.a > all[i - 1].b + 2); assert.equal(f.at(cut.a - 1).a, cut.a);
});
