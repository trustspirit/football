const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Update = require('../js/update.js');
const Flags = require('../js/flags.js');
const SW = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
const next = SW.replace(/mdc-v(\d+)/, (_, n) => `mdc-v${+n + 1}`);

test('only a higher number than the one running is a new version', () => {
  assert.strictEqual(Update.newer(SW, Flags.BUILD), false);
  assert.strictEqual(Update.newer(next, Flags.BUILD), true);
  assert.strictEqual(Update.newer(next.replace(/mdc-v\d+/, 'mdc-v9'), 'mdc-v10'), false);
  for (const junk of ['', '<html>404</html>', null]) assert.strictEqual(Update.newer(junk, Flags.BUILD), false);
});

test('the notice comes once, when the site has something newer', async () => {
  let text = SW; let shown = 0; let asked = 0; let t = 0;
  const u = Update.create({ build: Flags.BUILD, load: async () => { asked++; return text; }, show: () => { shown++; }, now: () => t });
  await u.check(); assert.strictEqual(shown, 0);
  text = next; await u.check(); assert.strictEqual(asked, 1, 'not asked again at once');
  t += 60000; await u.check(); assert.strictEqual(shown, 1);
  t += 60000; await u.check(); assert.deepStrictEqual([shown, asked], [1, 2], 'found: no more asking');
});

test('offline: no notice, no error', async () => {
  let shown = 0; const u = Update.create({ build: Flags.BUILD, load: async () => { throw new Error('offline'); }, show: () => { shown++; }, now: () => 0 });
  await u.check(); assert.strictEqual(shown, 0);
});
