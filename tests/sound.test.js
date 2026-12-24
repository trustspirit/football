const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const SRC = fs.readFileSync(path.join(__dirname, '../js/sound.js'), 'utf8');

function phone() {
  const on = {}; const made = []; const param = () => new Proxy({ value: 0 }, { get: (t, k) => (k in t ? t[k] : () => {}) });
  const node = () => new Proxy({ gain: param(), frequency: param(), Q: param() }, { get: (t, k) => (k in t ? t[k] : k === 'connect' ? (n) => n : () => {}) });
  class AudioContext {
    constructor() { Object.assign(this, { state: 'suspended', currentTime: 0, sampleRate: 100, destination: node(), resumes: 0, deaf: 0 }); made.push(this); }
    async resume() { this.resumes++; if (this.deaf > 0) { this.deaf--; return; } this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    createBuffer() { return { getChannelData: () => new Float32Array(200) }; }
    createGain() { return node(); } createOscillator() { return node(); } createBufferSource() { return node(); } createBiquadFilter() { return node(); }
  }
  const win = { AudioContext }; const listen = (k, fn) => { (on[k] = on[k] || []).push(fn); };
  const document = { visibilityState: 'visible', addEventListener: listen }; win.addEventListener = listen;
  new Function('window', 'document', SRC)(win, document);
  const fire = async (k) => { for (const fn of on[k] || []) await fn({}); await new Promise((r) => setImmediate(r)); };
  return { Sound: win.Sound, ctx: () => made[0], fire, see: (v) => { document.visibilityState = v; return fire('visibilitychange'); } };
}

test('interrupted by another app, the sound comes back with the app', async () => {
  const d = phone(); d.Sound.unlock(); await d.fire('none');
  d.ctx().state = 'interrupted';
  await d.see('visible');
  assert.strictEqual(d.ctx().state, 'running');
});

test('said to be running after a break but silent (iOS): it is started afresh', async () => {
  const d = phone(); d.Sound.unlock(); await d.fire('none'); const before = d.ctx().resumes;
  await d.see('hidden'); await d.see('visible');
  assert.strictEqual(d.ctx().state, 'running');
  assert.ok(d.ctx().resumes > before);
});

test('when it cannot come back by itself, the next touch brings it back', async () => {
  const d = phone(); d.Sound.unlock(); await d.fire('none');
  d.ctx().state = 'interrupted'; d.ctx().deaf = 1;
  await d.see('visible');
  assert.strictEqual(d.ctx().state, 'interrupted');
  await d.fire('pointerup');
  assert.strictEqual(d.ctx().state, 'running');
});

test('switched off, nothing starts it', async () => {
  const d = phone(); d.Sound.unlock(); await d.fire('none');
  d.Sound.setEnabled(false); d.ctx().state = 'interrupted'; const before = d.ctx().resumes;
  await d.see('visible'); await d.fire('pointerup');
  assert.strictEqual(d.ctx().resumes, before);
});
