const test = require('node:test');
const assert = require('node:assert');
global.window = global;
require('../js/players.js');
require('../js/formations.js');
require('../js/sim.js');
const Squads = require('../js/squads.js');

const store = (data = {}) => ({ data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } });
const ids = (n, from = 0) => global.PLAYERS.slice(from, from + n).map((p) => p.id);
const full = (name, from) => ({ ...Squads.newTeam(name, '4-3-3'), slots: ids(11, from), bench: ids(5, from + 20), tactic: { mentality: 'attacking', style: 'counter', press: 'high' } });

test('the squads being built are there again after the app was closed', () => {
  const s = store(); const teams = { home: full('Reds', 0), away: { ...full('Blues', 40), formation: '4-4-2' } };
  Squads.keep(s, { step: 'away', teams });
  const back = Squads.kept(s);
  assert.strictEqual(back.step, 'away');
  for (const side of ['home', 'away']) for (const k of ['name', 'formation', 'slots', 'bench', 'tactic']) assert.deepStrictEqual(back.teams[side][k], teams[side][k], `${side} ${k}`);
});

test('a half-built home side is returned to, not the away step after it', () => {
  const s = store(); const home = full('Reds', 0); home.slots[4] = null;
  Squads.keep(s, { step: 'away', teams: { home, away: Squads.newTeam('Blues', '4-4-2') } });
  assert.strictEqual(Squads.kept(s).step, 'home');
  assert.strictEqual(Squads.kept(s).teams.home.slots[4], null);
});

test('nothing kept, rubbish or a blocked storage: the screen starts empty', () => {
  assert.strictEqual(Squads.kept(store()), null);
  assert.strictEqual(Squads.kept(store({ 'mdc-draft-v1': '{oops' })), null);
  assert.strictEqual(Squads.kept(store({ 'mdc-draft-v1': '{"teams":{"home":{"formation":"9-9-9"}}}' })), null);
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.strictEqual(Squads.kept(blocked), null);
  assert.strictEqual(Squads.keep(blocked, { step: 'home', teams: { home: full('Reds', 0), away: full('Blues', 40) } }), false);
  assert.strictEqual(Squads.kept(null), null);
});

test('players who are gone and players twice in a side leave empty places', () => {
  const s = store(); const home = full('Reds', 0); home.slots[2] = 'nobody'; home.slots[3] = home.slots[1]; home.bench[0] = home.slots[5];
  Squads.keep(s, { step: 'home', teams: { home, away: full('Blues', 40) } });
  const t = Squads.kept(s).teams.home;
  assert.deepStrictEqual([t.slots[2], t.slots[3], t.bench[0]], [null, null, null]);
  assert.strictEqual(t.slots[1], home.slots[1]);
});

test('the six save slots read back what was written, and survive rubbish', () => {
  const s = store(); const list = Array(6).fill(null); list[2] = { ...full('Reds', 0), savedAt: 5 };
  assert.strictEqual(Squads.writeSaves(s, list), true);
  const back = Squads.readSaves(s);
  assert.strictEqual(back.length, 6);
  assert.strictEqual(back[2].name, 'Reds');
  assert.strictEqual(back[0], null);
  assert.deepStrictEqual(Squads.readSaves(store({ 'mdc-squads-v1': 'x' })), Array(6).fill(null));
});
