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
  for (let i = 0; i < 55; i++) Flags.add(s, Flags.build(match({ seed: i })));
  const list = Flags.list(s);
  assert.strictEqual(list.length, 50);
  assert.strictEqual(list[0].seed, 54);
  assert.strictEqual(list[49].seed, 5);
});

test('a store that throws or holds rubbish loses nothing but the list', () => {
  const broken = { getItem() { throw new Error('private mode'); }, setItem() { throw new Error('full'); } };
  const f = Flags.build(match());
  assert.deepStrictEqual(Flags.add(broken, f), [f]);
  assert.deepStrictEqual(Flags.list(broken), []);
  const rubbish = store(); rubbish.setItem(Flags.KEY, '{not json');
  assert.deepStrictEqual(Flags.list(rubbish), []);
  assert.strictEqual(Flags.add(rubbish, f).length, 1);
  assert.deepStrictEqual(Flags.add(null, f), [f]);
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
  const side = (name) => ({ name, tactic: {}, bench: [], lineup: global.FORMATIONS['4-3-3'].map((slot, i) => ({ id: ids[i], slot })) });
  return { v: 1, engine: 'e2', seed: 5, t: 30, minute: 2, stamina: false, home: side('A'), away: side('B'), ...over };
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
