// The broadcast view on a canvas that only takes notes: every kind of moment draws, with real numbers, in pieces
// WebKit fills quickly, and without setting type while the match runs.
const test = require('node:test');
const assert = require('node:assert/strict');

// ---------- a canvas that takes notes ----------
const notes = { bad: [], text: 0, images: 0, fills: 0, deepest: 0, depth: 0 };
const POINTS = { moveTo: 1, lineTo: 1, quadraticCurveTo: 2, bezierCurveTo: 3, arc: 4, ellipse: 4, rect: 4 };
function context(canvas) {
  let points = 0; const own = { canvas };
  const call = (name) => (...a) => {
    if (a.some((v) => typeof v === 'number' && !Number.isFinite(v))) notes.bad.push(`${name}(${a.join(', ')})`);
    if (name === 'beginPath') points = 0;
    points += POINTS[name] || 0;
    if (name === 'fill' || name === 'stroke') { notes.fills++; if (points > notes.deepest) notes.deepest = points; }
    if (name === 'fillText') notes.text++;
    if (name === 'drawImage') { notes.images++; assert.ok(a[0], 'a picture to draw'); }
    if (name === 'save') notes.depth++;
    if (name === 'restore') { notes.depth--; assert.ok(notes.depth >= 0, 'restore without save'); }
    if (name === 'measureText') return { width: a[0].length * 9 };
    if (name === 'getImageData') { // (a plain bar for every letter)
      const [, , w, h] = a; const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 72; y < 573; y++) for (let x = 40; x < 200; x++) data[(y * w + x) * 4 + 3] = 255;
      return { data };
    }
    return undefined;
  };
  return new Proxy(own, {
    get: (o, k) => (k in o ? o[k] : call(String(k))),
    set: (o, k, v) => { if (typeof v === 'number' && !Number.isFinite(v)) notes.bad.push(`${String(k)} = ${v}`); o[k] = v; return true; },
  });
}
const canvas = (w = 300, h = 150) => { const c = { width: w, height: h, getBoundingClientRect: () => ({ width: 1127, height: 620 }) }; let g = null; c.getContext = () => { g = g || context(c); return g; }; return c; };
global.window = global;
global.document = { createElement: () => canvas() };
global.devicePixelRatio = 2;

require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');
const Track = require('../js/e2-track.js');
const Scenes = require('../js/scenes.js');
const Scene = require('../js/view-scene.js');
const Stage = require('../js/view-stage.js');

const P = global.PLAYER_BY_ID;
const HOME = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
const AWAY = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
const line = (ids) => global.FORMATIONS['4-3-3'].map((slot, i) => ({ player: P[ids[i]], slot }));
const men = () => [...HOME, ...AWAY].map((id, p) => ({ id, name: P[id].short, no: (p % 11) + 1, gk: p % 11 === 0, side: p < 11 ? 'home' : 'away' }));
const ALL = [1, 2, 3].flatMap((seed) => {
  const m = Engine.create(line(HOME), line(AWAY), seed); m.advance(Infinity);
  return Scenes.pick({ events: m.events, end: (m.track.n - 1) / 10 }).map((s) => ({ s, source: { track: m.track, events: m.events, seed, men } }));
});
const of = (type) => { const { s, source } = ALL.find((x) => x.s.shots.some((e) => e.type === type)); return Scene.prepare(source, s); };
const reset = () => Object.assign(notes, { bad: [], text: 0, images: 0, fills: 0, deepest: 0, depth: 0 });
const make = (opts = {}) => { const stage = Stage.create({ canvas: canvas(), photo: () => null, calm: false, ...opts }); stage.build({ home: 'PAPER FC', away: 'INK UNITED' }); stage.resize(); return stage; };
const walk = (stage, C, replay, step = 1.7) => { const from = replay ? replay.from : 0; const to = replay ? replay.to : C.n - 1; for (let u = from; u <= to; u += step) stage.draw(C, u, { replay, now: u / 10 }); };

test('a goal, a save, a miss and a replay draw: real numbers, balanced, in small pieces', () => {
  const stage = make();
  for (const type of ['goal', 'save', 'miss']) {
    const C = of(type); reset(); walk(stage, C, null);
    assert.deepEqual(notes.bad, [], type); assert.equal(notes.depth, 0); assert.ok(notes.fills > 5000, `${notes.fills} fills`);
    assert.ok(notes.deepest <= 400, `${type}: a path of ${notes.deepest} points`);
  }
  const C = of('goal'); reset(); walk(stage, C, C.replays[0]);
  assert.deepEqual(notes.bad, []); assert.equal(notes.depth, 0); assert.ok(notes.deepest <= 400, `replay: a path of ${notes.deepest} points`);
});

test('every scene of three matches draws', () => {
  const stage = make();
  for (const { s, source } of ALL) { const C = Scene.prepare(source, s); reset(); walk(stage, C, null, 9.3); assert.deepEqual(notes.bad, [], `scene ${s.a}`); assert.equal(notes.depth, 0); }
});

test('held upright, small, and at every quality', () => {
  const C = of('goal');
  for (const [w, h] of [[390, 560], [820, 900], [1366, 760]]) {
    const cv = canvas(); cv.getBoundingClientRect = () => ({ width: w, height: h });
    const stage = make({ canvas: cv }); reset(); walk(stage, C, null, 7); walk(stage, C, C.replays[0], 7); assert.deepEqual(notes.bad, [], `${w}x${h}`);
    assert.equal(cv.width, w * 2); assert.equal(cv.height, h * 2);
  }
  const cv = canvas(); const stage = make({ canvas: cv }); const seen = [stage.quality.scale];
  while (stage.quality.lower()) { seen.push(stage.quality.scale); assert.equal(cv.width, Math.round(1127 * stage.quality.scale)); reset(); stage.draw(C, 30, { replay: null, now: 1 }); assert.deepEqual(notes.bad, []); }
  assert.deepEqual(seen, [2, 1.6, 1.3, 1]); assert.equal(stage.quality.lower(), false);
});

test('no type is set while the match runs, once a scene has been seen', () => {
  const stage = make(); const C = of('goal'); walk(stage, C, null, 1); assert.ok(notes.text > 0, 'names were set'); reset(); walk(stage, C, null, 1); assert.equal(notes.text, 0);
});

test('a photo that arrives late shows up on the name tag', () => {
  let picture = null; const stage = make({ photo: () => picture }); const C = of('miss'); const u = 20;
  stage.draw(C, u, { replay: null, now: 1 }); reset(); stage.draw(C, u, { replay: null, now: 1 }); assert.equal(notes.text, 0);
  picture = { width: 320, height: 400 }; stage.draw(C, u, { replay: null, now: 1 }); assert.ok(notes.text > 0, 'the tag is made again with the photo');
});

test('a man who is not there is not drawn', () => {
  const { s, source } = ALL[4]; const pos = source.track.pos.slice(); const a = Math.round(s.a * 10);
  for (let f = a + 30; f < source.track.n; f++) { pos[f * 44 + 6] = Track.OFF; pos[f * 44 + 7] = Track.OFF; }
  const C = Scene.prepare({ ...source, track: { ...source.track, pos } }, s); const full = Scene.prepare(source, s); const stage = make(); const count = (X) => { reset(); stage.draw(X, 45, { replay: null, now: 4 }); return notes.fills; };
  count(C); count(full); assert.ok(count(C) < count(full), `${count(C)} fills, ${count(full)} with him`);
});

test('with less motion asked for, nothing is thrown and nobody jumps in the stands', () => {
  const C = of('goal'); const calm = make({ calm: true }); const loud = make(); const count = (st) => { reset(); st.draw(C, C.goalF + 12, { replay: null, now: 7 }); return notes.images + notes.fills; };
  count(calm); count(loud); assert.ok(count(calm) < count(loud)); reset(); walk(calm, C, null, 5); assert.deepEqual(notes.bad, []);
});

test('the paper wipe covers the whole picture when the scene is changed under it', () => {
  const cv = canvas(); const stage = make({ canvas: cv }); const sheets = []; const g = cv.getContext(); let pts = [];
  Object.assign(g, { beginPath: () => { pts = []; }, moveTo: (x, y) => pts.push([x, y]), lineTo: (x, y) => pts.push([x, y]), fill: () => sheets.push(pts) });
  const inside = (ps, x, y) => ps.reduce((o, [x1, y1], i) => { const [x2, y2] = ps[(i + 1) % ps.length]; return (y1 > y) !== (y2 > y) && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1 ? !o : o; }, false);
  const covered = (k) => { sheets.length = 0; stage.wipe(k, 'away'); return [[1, 1], [1126, 1], [1, 619], [1126, 619], [560, 310]].filter(([x, y]) => sheets.some((s) => inside(s, x, y))).length; };
  assert.equal(covered(Stage.CUT), 5); assert.equal(covered(0), 0); assert.equal(covered(1), 0); assert.ok(covered(0.2) < 5);
});
