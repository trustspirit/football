// The same seed is the same match: digests of whole Engine 2 matches (events and every recorded position),
// kept in engine-golden.json. A change that is meant to leave matches alone must leave these alone.
//   node tests/engine-golden.test.js --write   after a change that is meant to alter matches
// `z` (how high a shot was) is left out: it was added later and is only for drawing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');

const FILE = path.join(__dirname, 'engine-golden.json');
const P = global.PLAYER_BY_ID;
const side = (f, ids) => global.FORMATIONS[f].map((slot, i) => ({ player: P[ids[i]], slot }));
const HOME = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
const AWAY = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
const pool = (pos, not) => global.PLAYERS.filter((p) => p.pos === pos && !not.includes(p.id));
const bench = (not) => [...pool('DEF', not).slice(0, 2), ...pool('MID', not).slice(0, 2), pool('FWD', not)[0]];

const MATCHES = [1, 2, 3, 4, 5, 6].map((seed) => ({ seed, stamina: seed > 3, home: seed % 2 ? '4-3-3' : '4-4-2', away: seed % 3 ? '4-3-3' : '3-5-2' }));

function play(m) {
  const opts = m.stamina ? { stamina: true, bench: { home: bench(HOME), away: bench(AWAY) } } : {};
  return Engine.simulate(side(m.home, HOME), side(m.away, AWAY), m.seed, {}, opts);
}

// FNV-1a, 32 bit
function digest(r) {
  let h = 0x811c9dc5;
  const byte = (b) => { h ^= b; h = Math.imul(h, 0x01000193); };
  const text = JSON.stringify(r.events.map(({ z, ...e }) => e));
  for (let i = 0; i < text.length; i++) byte(text.charCodeAt(i) & 255);
  const tr = r.track;
  for (const [a, k] of [[tr.pos, 44], [tr.ball, 3], [tr.ref, 2], [tr.flags, 22]]) {
    const bytes = new Uint8Array(a.buffer, a.byteOffset, tr.n * k * a.BYTES_PER_ELEMENT);
    for (let i = 0; i < bytes.length; i++) byte(bytes[i]);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

if (process.argv.includes('--write')) {
  fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(MATCHES.map((m) => [m.seed, digest(play(m))])), null, 2) + '\n');
  console.log('written', FILE);
} else {
  const golden = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  for (const m of MATCHES) {
    test(`seed ${m.seed} is the match it always was`, () => { assert.equal(digest(play(m)), golden[m.seed]); });
  }

  test('every shot says how high the ball was where it ended', () => {
    let shots = 0; let over = 0;
    for (const m of MATCHES) {
      for (const e of play(m).events) {
        if (!['goal', 'save', 'miss'].includes(e.type)) { assert.equal(e.z, undefined, `${e.type} has no z`); continue; }
        shots++;
        assert.ok(Number.isFinite(e.z), `${e.type} ${e.kind} at ${e.t} has a height`);
        if (e.over) { over++; assert.ok(e.z >= 2.75 && e.z < 8, `over the bar at ${e.z} m`); } else if (e.woodwork === 'bar') assert.equal(e.z, 2.44); else if (e.type !== 'miss' || e.deflected) assert.ok(e.z > 0 && e.z < 2.44, `${e.type} at ${e.z} m is under the bar`);
      }
    }
    assert.ok(shots > 100 && over > 5, `${shots} shots, ${over} over`);
  });
}
