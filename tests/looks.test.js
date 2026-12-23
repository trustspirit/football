// Every card has a look of its own, and it is one that can be drawn.
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
const Looks = require('../js/looks.js');
const Man = require('../js/view-man.js');

test('every card has a look, within what can be drawn', () => {
  const missing = global.PLAYERS.filter((p) => !Looks.has(p.id)).map((p) => p.id); assert.deepEqual(missing, []);
  for (const p of global.PLAYERS) {
    const l = Looks.get(p.id); assert.ok(l.skin >= 1 && l.skin <= 6, `${p.id} skin ${l.skin}`); assert.ok(Looks.CUTS.includes(l.cut) && Man.CUTS.includes(l.cut), `${p.id} cut ${l.cut}`); assert.ok(Looks.HAIR.includes(l.hair) && Man.HAIR[l.hair], `${p.id} hair ${l.hair}`);
    assert.ok(l.beard >= 0 && l.beard < 1, `${p.id} beard ${l.beard}`); assert.ok(l.h >= 160 && l.h <= 205, `${p.id} ${l.h} cm`); assert.ok(l.foot === 0 || l.foot === 1); for (const k of ['tips', 'band']) if (l[k]) assert.match(l[k], /^#[0-9a-f]{6}$/);
  }
});

test('they do not all look alike, and the referee is one of a few', () => {
  const kinds = {}; for (const p of global.PLAYERS) { const l = Looks.get(p.id); const k = [l.skin, l.hair, l.cut, l.beard > 0.35].join(); kinds[k] = (kinds[k] || 0) + 1; }
  assert.ok(Object.keys(kinds).length > 60, `${Object.keys(kinds).length} kinds`); assert.ok(Math.max(...Object.values(kinds)) < 25, JSON.stringify(Object.entries(kinds).sort((a, b) => b[1] - a[1])[0]));
  for (const cut of Looks.CUTS) assert.ok(global.PLAYERS.some((p) => Looks.get(p.id).cut === cut), cut); assert.ok(global.PLAYERS.filter((p) => Looks.get(p.id).foot === 0).length > 40);
  const refs = new Set([0, 1, 2, 3, 4, 5, 6].map((s) => Looks.referee(s))); assert.ok(refs.size > 3); assert.equal(Looks.referee(4294967295), Looks.referee(4294967295));
});
