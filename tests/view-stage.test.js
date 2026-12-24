// The broadcast view on a canvas that only takes notes: every kind of moment draws, with real numbers, in pieces
// WebKit fills quickly, and without setting type while the match runs.
const test = require('node:test');
const assert = require('node:assert/strict');

const { notes, canvas, reset } = require('./fake-canvas.js');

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
const Ground = require('../js/view-ground.js');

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
  const C = of('goal'); const all = [C, of('save'), of('miss')];
  for (const [w, h] of [[390, 560], [820, 900], [854, 709], [1366, 760]]) {
    const cv = canvas(); cv.getBoundingClientRect = () => ({ width: w, height: h });
    const stage = make({ canvas: cv }); reset(); for (const X of all) walk(stage, X, null, 7); walk(stage, C, C.replays[0], 7); assert.deepEqual(notes.bad, [], `${w}x${h}`);
    assert.equal(cv.width, w * 2); assert.equal(cv.height, h * 2);
  }
  const cv = canvas(); const stage = make({ canvas: cv }); const seen = [stage.quality.scale];
  while (stage.quality.lower()) { seen.push(stage.quality.scale); assert.equal(cv.width, Math.round(1127 * stage.quality.scale)); reset(); stage.draw(C, 30, { replay: null, now: 1 }); assert.deepEqual(notes.bad, []); }
  assert.deepEqual(seen, [2, 1.6, 1.3, 1]); assert.equal(stage.quality.lower(), false);
});

// Whole matches, as the broadcast shows them: where things are in the picture, for the pictures an iPad, a phone and a
// wide window have.
const FILMS = [1, 2, 3].map((seed) => {
  const m = Engine.create(line(HOME), line(AWAY), seed); m.advance(Infinity);
  const source = { track: m.track, events: m.events, seed, men, dead: Scenes.deadBalls({ events: m.events, track: m.track }) };
  const film = Scenes.film({ events: m.events, track: m.track, end: (m.track.n - 1) / 10 }); const list = []; let C = null;
  for (let p = film.first(); p; p = film.after(p)) { C = Scene.prepare(source, p, p.cut ? null : C); list.push(C); }
  return list;
});
const PICTURES = [[1140, 603], [975, 545], [1312, 795], [800, 690], [374, 520], [1390, 570]];
const inPlay = (each, step = 2) => { const b = [0, 0, 0]; for (const film of FILMS) for (const C of film) for (let u = C.u0; u < C.u1; u += step) { if (u > C.goalF || !C.ballSeen(u)) continue; C.ball(u, b); if (b[1] < -0.5 || b[1] > 68.5 || b[0] < 0 || b[0] > 105) continue; each(C, u, b); } };

test('the camera keeps play in the picture: the ball, the feet of the man on it and the touchline he runs along', () => {
  for (const [w, h] of PICTURES) {
    let n = 0; let low = 0; let high = 0; let aside = 0; let wide = 0; let line = 0; let feet = 0; let had = 0;
    inPlay((C, u, b) => {
      const cam = Stage.fromStand(w, h, C, u); n++;
      assert.ok(cam.at(b[0], b[1], 0)); if (cam.Y > h * 0.96) low++; if (cam.Y < h * 0.06) high++; if (cam.X < 0 || cam.X > w) aside++;
      if (b[1] > 58) { wide++; cam.at(b[0], 68, 0); if (cam.Y > h * 0.99) line++; }
      const d = C.dribbles.find((x) => u >= x.a && u <= x.b); if (d) { had++; const m = C.men[d.p]; cam.at(m.x(u), m.y(u), 0); if (cam.Y > h * 0.95) feet++; }
    });
    const what = `${w}x${h}`; assert.ok(n > 9000 && wide > 800 && had > 4000, `${n} ${wide} ${had}`);
    assert.ok(low / n < 0.001, `${what}: the ball at the lower edge or below it ${((100 * low) / n).toFixed(1)} % of play`);
    assert.ok(feet / had < 0.001, `${what}: the feet of the man on the ball cut off ${((100 * feet) / had).toFixed(1)} % of the time`);
    assert.ok(line / wide < 0.01, `${what}: play by the near touchline without the line ${((100 * line) / wide).toFixed(1)} %`);
    assert.ok(high / n < 0.001 && aside / n < (w < h ? 0.03 : 0.005), `${what}: ball too high ${high}, aside ${aside} of ${n}`);
  }
});

test('an overhead kick and the like are in the picture, the man and the ball, wherever the cross came from', () => {
  const o = [0, 0, 0]; const out = []; let n = 0;
  for (const seed of [8, 14, 35, 41, 43]) {
    const m = Engine.create(line(HOME), line(AWAY), seed); m.advance(Infinity); const source = { track: m.track, events: m.events, seed, men, dead: Scenes.deadBalls({ events: m.events, track: m.track }) };
    const film = Scenes.film({ events: m.events, track: m.track, end: (m.track.n - 1) / 10 });
    for (let p = film.first(); p; p = film.after(p)) {
      if (!(p.shots || []).some((e) => ['overhead', 'scissors', 'diving'].includes(e.tech))) continue;
      const C = Scene.prepare(source, p);
      for (const k of C.shots.filter((x) => x.acro)) for (const [w, h] of [[1140, 603], [1140, 660], [760, 640]]) for (let u = k.f0 - 8; u <= k.f0 + 5; u += 1) {
        n++; const cam = Stage.fromStand(w, h, C, u); const q = C.men[k.p]; const inside = () => cam.X > 0 && cam.X < w && cam.Y > 0 && cam.Y < h; const at = `${seed}, ${k.ev.tech}, ${w}x${h}, ${u - k.f0}`;
        for (const z of [0, 2.3]) { cam.at(q.x(u), q.y(u), z); if (!inside()) out.push(`${at}: the man`); }
        if (u <= k.f0 + 1) { C.ball(u, o); cam.at(o[0], o[1], o[2]); if (!inside()) out.push(`${at}: the ball`); }
      }
    }
  }
  assert.ok(n > 300, `${n} moments`); assert.deepEqual(out, []);
});

test('the big letters are read whole, and are gone before the camera is in on the scorer', () => {
  const stage = make(); const type = Ground.type; const goals = ALL.filter(({ s }) => s.shots.some((e) => e.type === 'goal' && !e.tech)).slice(0, 4); assert.equal(goals.length, 4);
  const overhead = ({ s, source }) => { const e = s.shots.find((x) => x.type === 'goal'); const ev = { ...e, tech: 'overhead' }; return Scene.prepare({ ...source, events: source.events.map((x) => (x === e ? ev : x)) }, { ...s, shots: s.shots.map((x) => (x === e ? ev : x)) }); };
  for (const C of goals.flatMap((g) => [Scene.prepare(g.source, g.s), overhead(g)])) { const seen = [];
  Ground.type = (ctx, cam, x, y, w, h, reveal, gone) => { cam.at(x, y + h, 0); const left = cam.X; cam.at(x + w, y + h, 0); seen.push({ whole: left > 0 && cam.X < cam.w && cam.Y < cam.h, there: reveal >= 0.91 && !(gone > 0), any: !(gone >= 1) }); };
  try { for (let s = 0.05; s < 3.6; s += 0.05) stage.draw(C, C.goalF + s * 10, { now: s }); } finally { Ground.type = type; }
  assert.ok(seen.filter((x) => x.there && x.whole).length >= 9, 'half a second to read them'); assert.ok(seen.every((x) => x.whole || !x.there), 'never cut off while they are all there');
  assert.ok(seen.slice(-18).every((x) => !x.any), 'gone in the close-up'); }
});

test('a goal shown again from behind has grass and boards in front of it, not bare ground', () => {
  for (const { s, source } of ALL.filter((x) => x.s.shots.some((e) => e.type === 'goal'))) {
    const C = Scene.prepare(source, s); const r = C.replays[0]; if (!r) continue;
    for (let u = r.from; u <= r.to; u += 3) {
      const cam = Stage.fromGoal(1140, 603, C, u, r); const { fx, fy, fz, rx, ry, ux, uy, uz, f, px, py, pz } = cam;
      for (const X of [0, 285, 570, 855, 1140]) for (const Y of [603, 480]) {
        const a = (X - 570) / f; const b = (301.5 - Y) / f; const d = [fx + rx * a + ux * b, fy + ry * a + uy * b, fz + uz * b]; if (d[2] > -0.02) continue; const k = -pz / d[2]; const x = px + d[0] * k; const y = py + d[1] * k;
        assert.ok(Ground.green(x, y, cam), `${X},${Y} at ${u}: ${x.toFixed(1)}, ${y.toFixed(1)}`);
      }
    }
  }
});

test('the camera shows the pitch, not the grass in front of it, and moves smoothly', () => {
  for (const [w, h] of PICTURES) {
    let n = 0; let front = 0; let most = 0;
    inPlay((C, u) => { const cam = Stage.fromStand(w, h, C, u); cam.at(C.cam(u).tx, 74.5, 0); n++; if (cam.Y < h) front++; }, 5);
    assert.ok(front / n < 0.01, `${w}x${h}: more than 6 m of grass in front of the touchline ${((100 * front) / n).toFixed(1)} % of the time`);
    for (const C of FILMS[0]) {
      let a = null; let b = null;
      for (let u = C.u0; u < Math.min(C.u1, C.goalF); u += 0.5) { const c = Stage.fromStand(w, h, C, u); if (a && b) most = Math.max(most, Math.abs(c.fz - 2 * b.fz + a.fz) * c.f); a = b; b = c; }
    }
    assert.ok(most < h * 0.004, `${w}x${h}: the picture jerks by ${most.toFixed(2)} px`);
  }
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
