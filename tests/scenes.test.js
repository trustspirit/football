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
  const one = Scenes.pick({ events: [ev(50, 'save'), ev(51.5, 'goal')], end: 1000 });
  assert.equal(one.length, 1);
  assert.deepEqual([one[0].a, one[0].b, one[0].goal], [42, 54.7, true]);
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
