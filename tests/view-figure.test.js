const test = require('node:test');
const assert = require('node:assert/strict');
const { canvas, notes, reset } = require('./fake-canvas.js');
global.window = global; global.document = { createElement: () => canvas() }; global.devicePixelRatio = 2;
require('../js/players.js'); require('../js/formations.js');
const Engine = require('../js/engine.js');
const Scenes = require('../js/scenes.js');
const Scene = require('../js/view-scene.js');
const Stage = require('../js/view-stage.js');
const Man = require('../js/view-man.js');
const B = require('../js/view-body.js');
const Mesh = require('../js/view-mesh.js');
const Figure = require('../js/view-figure.js');

const P = global.PLAYER_BY_ID;
const HOME = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
const AWAY = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
const line = (ids) => global.FORMATIONS['4-3-3'].map((slot, i) => ({ player: P[ids[i]], slot }));
const men = () => [...HOME, ...AWAY].map((id, p) => ({ id, name: P[id].short, no: (p % 11) + 1, gk: p % 11 === 0, side: p < 11 ? 'home' : 'away' }));
const PIECES = (() => {
  const m = Engine.create(line(HOME), line(AWAY), 43); m.advance(Infinity); const source = { track: m.track, events: m.events, seed: 43, men, dead: Scenes.deadBalls({ events: m.events, track: m.track }) };
  const film = Scenes.film({ events: m.events, track: m.track, end: (m.track.n - 1) / 10 }); const out = []; let C = null;
  for (let p = film.first(), i = 0; p && i < 18; p = film.after(p), i++) { C = Scene.prepare(source, p, p.cut ? null : C); out.push(C); }
  return out;
})();
const bytes = (s, T) => new T(new Uint8Array(Buffer.from(s, 'base64')).buffer);

test('the model: whole triangles, every point held by the bones, and hair for every cut there is', () => {
  const idx = bytes(Mesh.idx, Uint16Array); const bi = bytes(Mesh.bi, Uint8Array); const bw = bytes(Mesh.bw, Uint8Array);
  assert.equal(bytes(Mesh.pos, Int16Array).length, Mesh.n * 3); assert.equal(idx.length % 3, 0); assert.ok(idx.every((i) => i < Mesh.n)); assert.ok(bi.every((b) => b < Mesh.bones.length));
  for (let i = 0; i < Mesh.n; i++) { const s = bw[i * 4] + bw[i * 4 + 1] + bw[i * 4 + 2] + bw[i * 4 + 3]; assert.ok(Math.abs(s - 255) < 4, `point ${i}: ${s}`); }
  for (const cut of Man.CUTS) { const r = Figure.hairOf(cut); if (cut === 'bald') assert.equal(r, null); else assert.ok(r && r[1] > 300 && r[0] + r[1] <= idx.length, cut); }
  assert.ok(Mesh.range.body[1] / 3 < 6000, 'light enough for 23 of them');
});

const at = (M, name, p) => { const m = Mesh.bones.indexOf(name) * 12; return [0, 1, 2].map((i) => M[m + i * 4] * p[0] + M[m + i * 4 + 1] * p[1] + M[m + i * 4 + 2] * p[2] + M[m + i * 4 + 3]); };
test('the body sits on his joints, whatever he does', () => {
  let n = 0;
  for (const C of PIECES) for (const m of C.men) for (let u = C.u0 + 3; u < C.u1; u += 37) {
    if (!C.visible(m, u)) continue; C.pose(m, u, u / 10); const M = Figure.bones(m.J, m.S, m.face, m.down); n++;
    for (const [k, s] of [['L', 1], ['R', -1]]) { const i = s > 0 ? 0 : 1; const j = (a) => [Mesh.joints[a][0] * s, Mesh.joints[a][1], Mesh.joints[a][2]];
      for (const [bone, rest, joint] of [['thigh', 'H', B.HL], ['thigh', 'K', B.KL], ['shin', 'K', B.KL], ['shin', 'A', B.AL], ['foot', 'A', B.AL], ['fore', 'E', B.EL], ['fore', 'W', B.WL], ['uarm', 'E', B.EL]]) {
        const p = at(M, bone + k, j(rest)); const o = (joint + i) * 3; const d = Math.hypot(p[0] + m.J[0] - m.J[o], p[1] + m.J[1] - m.J[o + 1], p[2] + m.J[2] - m.J[o + 2]);
        assert.ok(d < 1e-4, `${m.name} at ${u}: ${bone}${k} is ${d.toFixed(3)} m off`);
      } }
  }
  assert.ok(n > 1000);
});

test('nothing of him flips over from one moment to the next', () => {
  const bones = Mesh.bones.length; const was = new Float32Array(bones * 9); let over = 0; let n = 0;
  for (const C of PIECES.slice(0, 8)) for (const m of C.men) { let first = true;
    for (let u = C.u0 + 1; u < C.u1 - 1; u += 0.1) {
      if (!C.visible(m, u)) { first = true; continue; } C.pose(m, u, u / 10); const M = Figure.bones(m.J, m.S, m.face, m.down); n++;
      for (let b = 0; b < bones; b++) { let bad = 0; for (let j = 0; j < 3; j++) { const x = M[b * 12 + j]; const y = M[b * 12 + 4 + j]; const z = M[b * 12 + 8 + j]; const l = Math.hypot(x, y, z); const k = b * 9 + j * 3; if (!first) bad = Math.max(bad, Math.acos(Math.min(1, (x * was[k] + y * was[k + 1] + z * was[k + 2]) / l))); was[k] = x / l; was[k + 1] = y / l; was[k + 2] = z / l; } if (bad > 1.2) over++; }
      first = false;
    } }
  assert.ok(n > 1e5); assert.ok(over < n / 20000, `${over} times in ${n}`);
});

test('all of them fit on the sheet, smaller when there is no room, and none lies over another', () => {
  for (const [w, h, n] of [[170, 210, 23], [560, 760, 14], [900, 1000, 23]]) {
    const cells = Array.from({ length: n }, (_, i) => ({ w: w - i, h: h - i * 3 })); const q = Figure.pack(cells);
    assert.ok(q > 0 && q <= 1); if (n * w * h < 1e6) assert.equal(q, 1);
    for (const c of cells) assert.ok(c.sx >= 0 && c.sx + c.pw <= Figure.WIDE && c.sy >= 0 && c.sy + c.ph <= Figure.HIGH, `${c.sx}, ${c.sy}`);
    for (const a of cells) for (const b of cells) if (a !== b) assert.ok(a.sx + a.pw <= b.sx || b.sx + b.pw <= a.sx || a.sy + a.ph <= b.sy || b.sy + b.ph <= a.sy);
  }
});

test('where there is no WebGL the men are drawn as before', () => {
  assert.equal(Figure.get(), null);
  const stage = Stage.create({ canvas: canvas(), photo: () => null, calm: false, figures: true }); stage.build({ home: 'PAPER FC', away: 'INK UNITED' }); stage.resize(); reset();
  const C = PIECES[2]; stage.draw(C, C.u0 + 20, { now: 1 }); assert.deepEqual(notes.bad, []); assert.ok(notes.fills > 300, `${notes.fills} fills`);
});

test('with WebGL every man takes his turn among the ball, the goal and the others; without a picture of him he is drawn', () => {
  const real = Figure.get; const seen = { add: 0, put: 0, render: 0 }; let works = true; const C = PIECES[2]; const draw = Man.draw; let drawn = 0; Man.draw = (...a) => { drawn++; return draw(...a); };
  Figure.get = () => ({ begin() {}, add() { seen.add++; return {}; }, render() { seen.render++; return works; }, put() { seen.put++; }, done() {} });
  try {
    const stage = Stage.create({ canvas: canvas(), photo: () => null, calm: false, figures: true }); stage.build({ home: 'A', away: 'B' }); stage.resize();
    stage.draw(C, C.u0 + 20, { now: 1 }); assert.ok(seen.add > 15 && seen.put === seen.add && seen.render === 1 && drawn === 0, JSON.stringify({ ...seen, drawn }));
    works = false; stage.draw(C, C.u0 + 21, { now: 1 }); assert.ok(drawn > 15, 'the context is lost: drawn by hand meanwhile');
    drawn = 0; const old = Stage.create({ canvas: canvas(), photo: () => null, calm: false, figures: false }); old.build({ home: 'A', away: 'B' }); old.resize(); old.draw(C, C.u0 + 20, { now: 1 }); assert.ok(drawn > 15, 'switched off');
  } finally { Figure.get = real; Man.draw = draw; }
});
