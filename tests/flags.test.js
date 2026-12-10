// Flags: a moment of a match the user marked as odd, kept so it can be replayed from its seed.
const test = require('node:test');
const assert = require('node:assert');
const Flags = require('../js/flags.js');

const team = (name) => ({
  name, tactic: { mentality: 'balanced', style: 'direct', press: 'high' },
  lineup: Array.from({ length: 11 }, (_, i) => ({ player: { id: name + i, name: 'P' + i, pac: 80 }, slot: { role: i ? 'MID' : 'GK', x: 10 + i, y: 50 } })),
  bench: [{ id: name + 'sub' }],
});
const match = (over) => ({ engine: 'e2', seed: 123456, t: 61.234, minute: 5, home: team('h'), away: team('a'), stamina: true, ...over });
const store = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; };

test('a flag holds what replays the moment: engine, seed, time, both sides by player id and slot, tactics, bench', () => {
  const f = Flags.build(match());
  assert.strictEqual(f.v, 1);
  assert.strictEqual(f.engine, 'e2');
  assert.strictEqual(f.seed, 123456);
  assert.strictEqual(f.t, 61.2);
  assert.strictEqual(f.minute, 5);
  assert.strictEqual(f.stamina, true);
  assert.deepStrictEqual(f.home.lineup[3], { id: 'h3', slot: { role: 'MID', x: 13, y: 50 } });
  assert.deepStrictEqual(f.away.bench, ['asub']);
  assert.deepStrictEqual(f.home.tactic, { mentality: 'balanced', style: 'direct', press: 'high' });
  assert.ok(typeof f.at === 'number');
});

test('a flag names the build it was made on, the service worker cache version', () => {
  const sw = require('node:fs').readFileSync(require('node:path').join(__dirname, '../sw.js'), 'utf8');
  assert.strictEqual(Flags.BUILD, /const VERSION = '([^']+)'/.exec(sw)[1]);
  assert.strictEqual(Flags.build(match()).build, Flags.BUILD);
});

test('a flag before kick-off has time 0, never a negative or missing one', () => {
  assert.strictEqual(Flags.build(match({ t: -3 })).t, 0);
  assert.strictEqual(Flags.build(match({ t: NaN })).t, 0);
  assert.strictEqual(Flags.build(match({ t: undefined })).t, 0);
});

test('a flag from the classic engine has no time: it cannot be replayed to a moment', () => {
  const f = Flags.build(match({ engine: 'sim', t: 40 }));
  assert.strictEqual(f.engine, 'sim');
  assert.strictEqual(f.t, null);
});

test('flags are kept newest first, 50 at most', () => {
  const s = store();
  for (let i = 0; i < 55; i++) assert.strictEqual(Flags.add(s, Flags.build(match({ seed: i }))).saved, true);
  const list = Flags.list(s);
  assert.strictEqual(list.length, 50);
  assert.strictEqual(list[0].seed, 54);
  assert.strictEqual(list[49].seed, 5);
});

test('a store that throws or holds rubbish loses nothing but the list', () => {
  const broken = { getItem() { throw new Error('private mode'); }, setItem() { throw new Error('full'); } };
  const f = Flags.build(match());
  assert.deepStrictEqual(Flags.add(broken, f), { list: [f], saved: false });
  assert.deepStrictEqual(Flags.list(broken), []);
  const rubbish = store(); rubbish.setItem(Flags.KEY, '{not json');
  assert.deepStrictEqual(Flags.list(rubbish), []);
  assert.deepStrictEqual(Flags.add(rubbish, f), { list: [f], saved: true });
  assert.deepStrictEqual(Flags.add(null, f), { list: [f], saved: false });
});

test('the text of a flag reads back as the flag', () => {
  const f = Flags.build(match());
  assert.deepStrictEqual(JSON.parse(Flags.text(f)), f);
  assert.ok(!Flags.text(f).includes('\n'));
});

// ---- replay (tests/e2-replay.js) ----
global.window = global;
const { replay } = require('./e2-replay.js');
const realFlag = (over) => {
  const ids = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
  const others = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
  const side = (name, list) => ({ name, tactic: {}, bench: [], lineup: global.FORMATIONS['4-3-3'].map((slot, i) => ({ id: list[i], slot })) });
  return { v: 1, build: Flags.BUILD, engine: 'e2', seed: 5, t: 30, minute: 2, stamina: false, home: side('A', ids), away: side('B', others), ...over };
};

test('a flag replays to its moment: events around it and the ball every half second', () => {
  const r = replay(realFlag(), 10, 5);
  assert.ok(r.events.length > 0 && r.events.every((e) => e.t >= 20 && e.t <= 35));
  assert.strictEqual(r.ball.length, 31);
  assert.ok(r.ball.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y)));
  assert.deepStrictEqual(replay(realFlag(), 10, 5).events, r.events); // the same seed, the same match
});

test('a classic-engine flag, or one naming a player who is gone, is refused with the reason', () => {
  assert.throws(() => replay(realFlag({ engine: 'sim', t: null })), /Engine 2/);
  const f = realFlag(); f.home.lineup[4].id = 'nobody-fc';
  assert.throws(() => replay(f), /nobody-fc/);
});

test('a flag from another build still replays, with a warning that the match may differ', () => {
  assert.strictEqual(replay(realFlag(), 10, 5).warning, null);
  assert.match(replay(realFlag({ build: 'mdc-v1' }), 10, 5).warning, /mdc-v1/);
  const old = realFlag(); delete old.build;
  assert.match(replay(old, 10, 5).warning, /build/);
});

test('after a substitution the replay names the man who came on, before it the man who started', () => {
  const bench = ['alisson', 'walker', 'dias', 'pedri', 'kane'];
  const f = realFlag({ stamina: true, seed: 3, t: 1150 }); f.home.bench = bench; f.away.bench = [];
  const r = replay(f, 1150, 5); // (the whole match up to the flag)
  const subs = r.events.filter((e) => e.type === 'sub' && e.side === 'home');
  assert.ok(subs.length > 0, 'no substitution in this match');
  const s0 = subs[0];
  assert.strictEqual(r.name('home', s0.i, s0.t - 1), s0.out);
  assert.strictEqual(r.name('home', s0.i, s0.t + 1), s0.in);
  const later = r.ball.filter((b) => b.t > subs[subs.length - 1].t && b.holder);
  const offNow = new Set(subs.map((e) => e.out)); subs.forEach((e) => offNow.delete(e.in));
  assert.ok(later.every((b) => !offNow.has(b.holder)), 'a man who went off is named on the ball');
});
