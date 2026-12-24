const test = require('node:test');
const assert = require('node:assert');
const Awake = require('../js/awake.js');

function device({ refuse = false, none = false } = {}) {
  const on = {}; const locks = [];
  const doc = { visibilityState: 'visible', addEventListener: (k, fn) => { on[k] = fn; } };
  const nav = none ? {} : { wakeLock: { async request(kind) {
    if (refuse) throw new Error('NotAllowedError');
    const l = { kind, held: true, off: null, addEventListener: (_, fn) => { l.off = fn; }, async release() { if (l.held) { l.held = false; if (l.off) l.off(); } } };
    locks.push(l); return l;
  } } };
  return { nav, doc, locks, held: () => locks.filter((l) => l.held).length, see: async (state) => { doc.visibilityState = state; if (state === 'hidden') for (const l of locks) await l.release(); await on.visibilitychange(); } };
}

test('the screen stays on while it is asked to, and no longer', async () => {
  const d = device(); const a = Awake.create(d.nav, d.doc);
  await a.hold(); await a.hold();
  assert.strictEqual(d.held(), 1);
  assert.strictEqual(d.locks[0].kind, 'screen');
  a.letGo();
  assert.strictEqual(d.held(), 0);
});

test('back from another app the screen is kept on again, only during a match', async () => {
  const d = device(); const a = Awake.create(d.nav, d.doc);
  await a.hold(); await d.see('hidden');
  assert.strictEqual(d.held(), 0);
  await d.see('visible');
  assert.strictEqual(d.held(), 1);
  a.letGo(); await d.see('hidden'); await d.see('visible');
  assert.strictEqual(d.held(), 0);
});

test('let go before the device has answered: nothing is left on', async () => {
  const d = device(); const a = Awake.create(d.nav, d.doc);
  const asked = a.hold(); a.letGo(); await asked;
  assert.strictEqual(d.held(), 0);
});

test('a device that cannot or will not: no error', async () => {
  for (const o of [{ none: true }, { refuse: true }]) { const d = device(o); const a = Awake.create(d.nav, d.doc); await a.hold(); a.letGo(); }
});
