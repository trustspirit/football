// What men do in the broadcast view beyond running and kicking, looked at where it happens in whole matches: throw-ins,
// set pieces, tackles, falls, saves, headers, and how they take a miss.
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');
const Track = require('../js/e2-track.js');
const Scenes = require('../js/scenes.js');
const Body = require('../js/view-body.js');
const Moves = require('../js/view-moves.js');
const Joy = require('../js/view-joy.js');
const Acro = require('../js/view-acro.js');
const Looks = require('../js/looks.js');
const Scene = require('../js/view-scene.js');

const P = global.PLAYER_BY_ID;
const HOME = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
const AWAY = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
const line = (ids) => global.FORMATIONS['4-3-3'].map((slot, i) => ({ player: P[ids[i]], slot }));
const men = () => [...HOME, ...AWAY].map((id, p) => ({ id, name: P[id].short, no: (p % 11) + 1, gk: p % 11 === 0, side: p < 11 ? 'home' : 'away' }));
const ALL = [1, 2, 3, 4, 5].map((seed) => { // every piece of five matches
  const m = Engine.create(line(HOME), line(AWAY), seed); m.advance(Infinity); const end = (m.track.n - 1) / 10; const source = { track: m.track, events: m.events, seed, men, dead: Scenes.deadBalls({ events: m.events, track: m.track }) };
  const film = Scenes.film({ events: m.events, track: m.track, end }); const pieces = []; let C = null; for (let p = film.first(); p; p = film.after(p)) { C = Scene.prepare(source, p, p.cut ? null : C); pieces.push(C); } return { m, pieces, seed };
});
const each = (fn) => { for (const { m, pieces, seed } of ALL) for (const C of pieces) fn(C, m, (u) => `match ${seed} at ${(C.a + u / 10).toFixed(1)}`); };
const at = (J, j) => [J[j * 3], J[j * 3 + 1], J[j * 3 + 2]]; const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); const B = [0, 0, 0];
const hands = (J) => { const l = at(J, Body.WL); const r = at(J, Body.WL + 1); return [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2]; };
const median = (l) => l.slice().sort((a, b) => a - b)[l.length >> 1];
const within = (C, a, b) => a >= C.u0 && b <= C.u1;

test('a throw-in is thrown: from behind his head with both hands, standing outside, and the ball flies on from there', () => {
  let n = 0;
  each((C, m, when) => { for (const t of C.takers) {
    if (t.type !== 'throwin' || !within(C, t.kick - 6, t.kick + 6)) continue; n++; const w = C.men[t.p]; assert.ok(!w.acts.some((a) => Math.abs(a.f - t.kick) < 4), `${when(t.kick)}: with the foot`);
    const y = w.y(t.kick); assert.ok(y < 0 || y > 68, `${when(t.kick)}: inside, at ${y.toFixed(2)}`);
    for (const u of [t.kick - 5, t.kick - 2, t.kick - 0.5]) { const J = Float32Array.from(C.pose(w, u, 1)); C.ball(u, B); assert.ok(gap(hands(J), B) < 0.3, `${when(u)}: the ball ${gap(hands(J), B).toFixed(2)} m from his hands`); if (u > t.kick - 3) assert.ok(B[2] > J[Body.HD * 3 + 2] - 0.15, `${when(u)}: ball at ${B[2].toFixed(2)}, head at ${J[Body.HD * 3 + 2].toFixed(2)}`); }
  } });
  assert.ok(n > 15, `${n} throw-ins`);
});

test('a set piece is taken with a run-up, and struck where and when the match says', () => {
  const n = {}; const foot = [];
  each((C, m, when) => { for (const t of C.takers) {
    if (t.type === 'throwin' || !within(C, t.kick - 12, t.kick + 3)) continue; n[t.type] = (n[t.type] || 0) + 1; const w = C.men[t.p]; C.ball(t.kick - 0.5, B); const spot = B.slice(); const far = (u) => Math.hypot(w.x(u) - spot[0], w.y(u) - spot[1]);
    assert.ok(far(t.kick - 12) > 1.7 && far(t.kick - 12) < 5.5, `${when(t.kick)} ${t.type}: ${far(t.kick - 12).toFixed(1)} m off before he starts`); assert.ok(far(t.kick) < 1.05, `${when(t.kick)} ${t.type}: strikes from ${far(t.kick).toFixed(2)} m`);
    assert.ok(w.sp[t.kick - 2] > 1.8, `${when(t.kick)} ${t.type}: at ${w.sp[t.kick - 2].toFixed(1)} m/s`); const a = w.acts.find((x) => Math.abs(x.f - t.kick) < 2); assert.ok(a, `${when(t.kick)} ${t.type}: he does not kick`); const J = C.pose(w, a.f, 1); C.ball(a.f, B); foot.push(gap(at(J, Body.TL + a.foot), B));
  } });
  for (const k of ['corner', 'freekick', 'goalkick']) assert.ok(n[k] > 5, JSON.stringify(n)); assert.ok(median(foot) < 0.3, `the foot is ${median(foot).toFixed(2)} m from the ball`);
});

test('a man who is fouled goes down, lies, and is on his feet again', () => {
  let n = 0;
  each((C, m, when) => { for (const w of C.men) for (const d of w.dives) {
    if (!d.fall || !within(C, d.f, d.up + 3)) continue; n++; const z = (u) => C.pose(w, u, 1)[2]; assert.ok(z(d.f - 3) > 0.75, `${when(d.f)}: upright before`); assert.ok(z(d.f + 6) < 0.45, `${when(d.f)}: hips at ${z(d.f + 6).toFixed(2)} m`); assert.ok(z(d.up + 2.5) > 0.75, `${when(d.up)}: hips at ${z(d.up + 2.5).toFixed(2)} m after getting up`);
    for (let u = d.f - 2; u < d.up + 3; u += 0.5) { const J = C.pose(w, u, 1); for (let j = 0; j < Body.NJ; j++) assert.ok(J[j * 3 + 2] > -0.02, `${when(u)}: joint ${j} under the grass`); }
  } });
  assert.ok(n > 20, `${n} falls`);
});

test('hands meet the ball at a save, a head at a header, a foot at a tackle, a leg at a block, a chest', () => {
  const d = { caught: [], parried: [], header: [], tackle: [], block: [], chest: [] };
  each((C, m) => {
    for (const k of C.shots) {
      if (!within(C, k.f0 - 2, k.f1 + 2)) continue; const u = k.f1 - 0.01;
      if (k.headed) { const J = C.pose(C.men[k.p], k.f0, 1); C.ball(k.f0, B); d.header.push(gap(at(J, Body.HD), B)); }
      if (k.keeper >= 0) { const J = C.pose(C.men[k.keeper], u, 1); C.ball(u, B); d[k.ev.caught ? 'caught' : 'parried'].push(Math.min(gap(at(J, Body.WL), B), gap(at(J, Body.WL + 1), B))); }
      if (k.block) { const w = C.men[k.block.p]; const v = Math.min(k.block.f, k.f1 - 0.01); const J = C.pose(w, v, 1); C.ball(v, B); d.block.push(Math.min(...[Body.AL, Body.AL + 1, Body.TL, Body.TL + 1, Body.KL, Body.KL + 1, 0].map((j) => gap(at(J, j), B)))); }
    }
    for (const w of C.men) for (const a of w.acts) if ((a.kind === 'tackle' || a.kind === 'chest') && within(C, a.f - 3, a.f + 3)) { const J = C.pose(w, a.f, 1); C.ball(a.f, B); d[a.kind].push(gap(at(J, a.kind === 'chest' ? Body.CH : Body.TL + a.foot), B)); }
  });
  for (const [k, most, few] of [['caught', 0.3, 7], ['parried', 0.35, 8], ['header', 0.35, 9], ['tackle', 0.5, 30], ['block', 0.45, 8], ['chest', 0.45, 5]]) assert.ok(d[k].length > few && median(d[k]) < most, `${k}: ${d[k].length} times, median ${median(d[k]).toFixed(2)} m`);
});

test('a shooter takes a miss or a save to heart, unless he is still in play; the wall holds still and jumps', () => {
  let shots = 0; let felt = 0; let walls = 0;
  each((C) => {
    for (const k of C.shots) { if (k.ev.type === 'goal' || !within(C, k.f0, k.f1 + 16)) continue; shots++; if (C.men[k.p].moves.some((x) => x.reaction && x.f >= k.f1 && x.f < k.f1 + 8)) felt++; }
    for (const w of C.men) for (const x of w.moves) if (x.kind === 'wall') walls++;
  });
  assert.ok(felt / shots > 0.45, `${felt} of ${shots}`); assert.ok(walls > 2, `${walls} men in walls`);
});

test('overhead, side-on, or with a diving header: he leaves the ground, meets the ball and gets up again', () => {
  const n = {}; const met = [];
  for (let seed = 1; seed <= 40; seed++) {
    const m = Engine.create(line(HOME), line(AWAY), seed); m.advance(Infinity); if (!m.events.some((e) => Acro.KINDS[e.tech])) continue;
    const source = { track: m.track, events: m.events, seed, men };
    for (const s of Scenes.pick({ events: m.events, end: (m.track.n - 1) / 10 })) {
      if (!s.shots.some((e) => Acro.KINDS[e.tech])) continue; const C = Scene.prepare(source, s);
      for (const k of C.shots) {
        if (!k.acro || k.f0 < 10 || k.f0 > C.n - 19) continue; const d = k.acro; const w = C.men[k.p]; const what = `match ${seed} at ${(C.a + k.f0 / 10).toFixed(1)}, ${k.tech}`; n[k.tech] = (n[k.tech] || 0) + 1;
        const J = Float32Array.from(C.pose(w, k.f0, 1)); C.ball(k.f0, B); met.push(gap(at(J, Acro.joint(d)), B)); const feet = Math.min(J[Body.AL * 3 + 2], J[Body.AL * 3 + 5]);
        if (k.tech !== 'diving') assert.ok(feet > 0.18, `${what}: a foot ${feet.toFixed(2)} m up`); if (k.tech === 'overhead') { const foot = at(J, Acro.joint(d)); assert.ok(foot[2] > J[Body.HD * 3 + 2] + 0.5, `${what}: his foot at ${foot[2].toFixed(2)} m, his head at ${J[Body.HD * 3 + 2].toFixed(2)}`); assert.ok((J[Body.HD * 3] - J[0]) * d.sx + (J[Body.HD * 3 + 1] - J[1]) * d.sy > 0.4, `${what}: he does not lie back towards the goal`); }
        assert.ok(C.pose(w, Math.min(C.n - 1, d.up + 4), 1)[2] > 0.85, `${what}: he does not get up`); let was = null;
        for (let u = d.f - 3; u < Math.min(C.n - 1, d.up + 5); u += 0.1) { const K = Float32Array.from(C.pose(w, u, 1)); for (let j = 0; j < Body.NJ; j++) { assert.ok(K[j * 3 + 2] > -0.03, `${what}: joint ${j} under the grass`); if (was) assert.ok(gap(at(K, j), at(was, j)) < 0.32, `${what}: joint ${j} leaps ${gap(at(K, j), at(was, j)).toFixed(2)} m at ${((u - k.f0) / 10).toFixed(2)}`); } was = K; }
      }
    }
  }
  assert.ok(n.overhead > 4 && n.scissors > 3 && n.diving > 1, JSON.stringify(n)); assert.ok(Math.max(...met) < 0.35, `${Math.max(...met).toFixed(2)} m from the ball`);
});

const SHOTS = ALL.flatMap(({ m, seed }) => Scenes.pick({ events: m.events, end: (m.track.n - 1) / 10 }).filter((s) => s.shots.length === 1).map((s) => ({ m, seed, s, e: s.shots[0] })));
// the same scene with its record or its shot changed: change(track, frame of the strike, shot)
const altered = ({ m, seed, s, e }, tech, change) => {
  const track = { ...m.track, ball: m.track.ball.slice(), pos: m.track.pos.slice() }; const ev = tech ? { ...e, tech } : e; const events = m.events.map((x) => (x === e ? ev : x)); const scene = { ...s, shots: [ev] }; const source = { track, events, seed, men };
  const was = Scene.prepare(source, scene); const [k] = was.shots; change(track, Math.round(was.a * 10) + k.f0, k); return Scene.prepare(source, scene);
};

test('a ball struck off his feet that is stopped at once: he keeps his shape', () => {
  let n = 0;
  for (const x of SHOTS.filter(({ e }) => e.kind === 'shot' && !e.tech && !e.drift).slice(0, 12)) {
    const C = altered(x, 'overhead', (track, f) => { for (let g = f + 1; g < f + 12; g++) for (let j = 0; j < 3; j++) track.ball[g * 3 + j] = track.ball[f * 3 + j]; });
    const [k] = C.shots; if (!k.acro) continue; n++; const J = Float32Array.from(C.pose(C.men[k.p], k.f0, 1)); const head = at(J, Body.HD);
    assert.ok(gap(head, at(J, 0)) > 0.4 && Math.hypot(head[0] - J[0], head[1] - J[1]) > 0.3, `match ${x.seed} at ${x.e.t}: head ${head.map((v) => v.toFixed(2))}, hip ${at(J, 0).map((v) => v.toFixed(2))}`);
  }
  assert.ok(n > 5, `${n} strikes`);
});

test('at a free kick one man strikes the ball, however near another stands', () => {
  const kicks = SHOTS.filter(({ e }) => e.kind === 'freekick'); assert.ok(kicks.length > 1, `${kicks.length} free kicks`);
  for (const x of kicks) {
    const C = altered(x, null, (track, f, k) => { const q = k.p % 11 === 5 ? k.p + 1 : k.p - (k.p % 11) + 5; for (let g = f - 25; g < f + 3; g++) { track.pos[g * 44 + 2 * q] = track.ball[f * 3] + 25; track.pos[g * 44 + 2 * q + 1] = track.ball[f * 3 + 1] + 25; } });
    const [k] = C.shots; assert.deepEqual(C.kicks.filter((q) => Math.abs(q.f - k.f0) < 3).map((q) => q.p), [k.p], `match ${x.seed} at ${x.e.t}`); for (const t of C.takers) if (Math.abs(t.kick - k.f0) < 3) assert.equal(t.p, k.p, `match ${x.seed} at ${x.e.t}: the taker`);
  }
});

test('a keeper lets go of a ball he holds with his hand or off his foot, and it flies on from there', () => {
  const n = {}; const far = { throws: [], rolls: [], punts: [], drops: [] };
  each((C, m, when) => { for (const l of C.releases) {
    if (!within(C, l.f - 7, l.f + 7) || C.shots.some((k) => k.f0 >= l.f && k.f0 < l.f + 7)) continue; /* (or it is shot straight back at him) */ n[l.kind] = (n[l.kind] || 0) + 1; const w = C.men[l.p]; const u = l.f - 0.01; const J = Float32Array.from(C.pose(w, u, 1)); C.ball(u, B); const { hand } = l; if (w.down > 0.05) { n.down = (n.down || 0) + 1; continue; } /* (he has only just caught it, and lies there) */ const foot = l.kind === 'punts' ? w.acts.find((a) => a.f === l.f).foot : 0;
    far[l.kind].push(gap(l.kind === 'punts' ? at(J, Body.TL + foot) : l.kind === 'drops' ? hands(J) : at(J, Body.WL + hand), B)); if (l.kind === 'throws') assert.ok(B[2] > 1.5, `${when(u)}: thrown from ${B[2].toFixed(2)} m`); if (l.kind === 'rolls') assert.ok(B[2] < 0.95, `${when(u)}: rolled from ${B[2].toFixed(2)} m`);
    let was = null; for (let v = l.f - 6.5; v < l.f + 6.1; v += 0.1) { C.ball(v, B); if (was) assert.ok(gap(was, B) < 0.42, `${when(v)} ${l.kind}: the ball leaps ${gap(was, B).toFixed(2)} m in a hundredth of a second`); was = B.slice(); }
    assert.ok(!w.acts.some((a) => Math.abs(a.f - l.f) < 4 && l.kind !== 'punts'), `${when(u)}: with the foot as well`);
  } });
  assert.ok(n.throws > 8 && n.rolls > 1 && n.punts > 8 && (n.down || 0) < 12, JSON.stringify(n)); for (const k of Object.keys(far)) if (far[k].length) assert.ok(Math.max(...far[k]) < 0.45, `${k}: ${Math.max(...far[k]).toFixed(2)} m from it`);
});

// a made-up record: the home keeper has the ball from 1 s on and goes where at(t) says; everyone else is far away
function alone(at, secs, until = secs) {
  const n = Math.round(secs * 10) + 1; const pos = new Int16Array(n * 44); const ball = new Int16Array(n * 3); const ref = new Int16Array(n * 2).fill(5000); const flags = new Uint8Array(n * 22);
  for (let f = 0; f < n; f++) {
    const t = f / 10; const [x, y] = at(t); const gone = Math.max(0, t - until);
    for (let p = 0; p < 22; p++) { pos[f * 44 + 2 * p] = (p ? 60 + (p % 5) * 6 : x) * Track.SCALE; pos[f * 44 + 2 * p + 1] = (p ? 6 + p * 2.6 : y) * Track.SCALE; }
    ball[f * 3] = (t < 1 ? x + (1 - t) * 14 : x + 0.4 + gone * 18) * Track.SCALE; ball[f * 3 + 1] = y * Track.SCALE; if (t >= 1 && t <= until) flags[f * 22] = Track.HAS_BALL;
  }
  return Scene.prepare({ track: { n, pos, ball, ref, flags }, events: [], seed: 3, men, dead: [] }, { a: 0, b: secs, shots: [], cards: [], who: 0, cut: true, seam: false });
}
const BOX = { x: 16.5, y0: 13.84, y1: 54.16 }; // of the home side
const held = (C, u) => { const J = Float32Array.from(C.pose(C.men[0], u, 1)); C.ball(u, B); return gap(hands(J), B); };

test('a keeper who leaves his box puts the ball down before the line and goes on with it at his feet', () => {
  for (const [name, at] of [['the front', (t) => [9 + Math.max(0, t - 2) * 2.6, 34]], ['the side', (t) => [8, 20 - Math.max(0, t - 2) * 2.4]]]) {
    const C = alone(at, 9, 8); assert.ok(held(C, 22) < 0.3, `${name}: in his hands at first`); let down = 0; let was = null; let most = 0;
    for (let u = 16; u < 80; u += 0.25) {
      const h = held(C, u); const outside = B[0] > BOX.x || B[1] < BOX.y0; if (outside) assert.ok(h > 0.5 && B[2] < 0.75, `${name} at ${(u / 10).toFixed(2)}: ${h.toFixed(2)} m from his hands, ${B[2].toFixed(2)} m up, outside the box`); if (outside && !down) down = u;
      if (was) most = Math.max(most, gap(was, B)); was = B.slice();
    }
    assert.ok(down > 30, `${name}: he does leave it`); assert.ok(most < 0.35, `${name}: the ball leaps ${most.toFixed(2)} m`); C.ball(70, B); assert.ok(B[2] < 0.2 && Math.hypot(B[0] - C.men[0].x(70), B[1] - C.men[0].y(70)) < 1.3, `${name}: it is at his feet later on`); assert.ok(!C.hands.some((h) => h.b > down), name);
  }
});

test('a keeper on the edge of his box, or on his line, has the ball in his hands inside it', () => {
  for (const [name, x, y] of [['front', 16.3, 34], ['side', 9, 14.1], ['corner', 16.2, 53.9], ['goal line', 0.1, 33]]) {
    const C = alone(() => [x, y], 6); let n = 0;
    for (let u = 13; u < 58; u += 0.5) { if (held(C, u) > 0.35) continue; n++; assert.ok(B[0] > 0.2 && B[0] < BOX.x && B[1] > BOX.y0 && B[1] < BOX.y1, `${name} at ${u}: the ball at ${B[0].toFixed(2)}, ${B[1].toFixed(2)}`); }
    assert.ok(n > 60, `${name}: he holds it, ${n}`); assert.ok(Math.hypot(C.men[0].x(30) - x, C.men[0].y(30) - y) < 0.6);
  }
});

test('in whole matches no keeper has the ball in his hands out of his box or behind his line', () => {
  let n = 0;
  each((C, m, when) => { for (const h of C.hands) for (let u = Math.max(C.u0, h.a + 1.6); u <= Math.min(C.u1, h.b); u += 0.5) {
    if (held2(C, h.p, u) > 0.35) continue; n++; const x = h.p ? 105 - B[0] : B[0]; assert.ok(x > 0.1 && x < BOX.x && B[1] > BOX.y0 && B[1] < BOX.y1, `${when(u)}: the ball at ${x.toFixed(2)}, ${B[1].toFixed(2)}`);
  } });
  assert.ok(n > 300, `${n} moments`);
});
const held2 = (C, p, u) => { const J = Float32Array.from(C.pose(C.men[p], u, 1)); C.ball(u, B); return Math.min(gap(hands(J), B), gap(at(J, Body.WL), B), gap(at(J, Body.WL + 1), B)); };

test('a dribble: a foot meets the ball at every touch, and between two touches it rolls straight on and slows down', () => {
  const met = []; const T3 = [0, 0, 0]; let both = 0; let n = 0; let bend = 0; let far = 0; const gaps = { tight: [], open: [] };
  each((C, m, when) => { for (const d of C.dribbles) {
    const w = C.men[d.p]; const l = d.touches; const feet = new Set();
    l.forEach((t, i) => {
      if (t.u < C.u0 || t.u > C.u1) return; if (t.foot >= 0) { n++; feet.add(t.foot); const J = C.pose(w, t.u, 1); C.ball(t.u, B); met.push(gap(at(J, Body.TL + t.foot), B)); }
      const next = l[i + 1]; if (!next || next.u - t.u < 2 || next.u > C.u1 || i === 0 || C.shots.some((k) => k.f0 < next.u && k.f1 > t.u) || C.releases.some((k) => k.f < next.u && k.f + 6 > t.u)) return; const L = Math.hypot(next.x - t.x, next.y - t.y); let v0 = Infinity;
      for (let u = t.u + 0.2; u < next.u - 0.5; u += 0.3) { // on the line between the two, never back, never faster than before
        C.ball(u, B); C.ball(u + 0.3, T3); if (B[2] > 0.2) continue; /* (still in the air: off his chest) */ const off = Math.abs((B[0] - t.x) * (next.y - t.y) - (B[1] - t.y) * (next.x - t.x)) / (L || 1); if (L > 0.2) bend = Math.max(bend, off); const v = Math.hypot(T3[0] - B[0], T3[1] - B[1]) / 0.03; assert.ok(v < v0 + 0.25, `${when(u)}: the ball speeds up by itself, ${v0.toFixed(1)} to ${v.toFixed(1)} m/s`); v0 = v; if (w.sp[Math.round(u)] > 2) far = Math.max(far, Math.hypot(B[0] - w.x(u), B[1] - w.y(u)));
      }
      if (t.foot >= 0 && next.foot >= 0) { const v = w.sp[Math.round(t.u)]; const near = Math.min(...C.men.filter((o) => o.p < 22 && o.side !== w.side).map((o) => Math.hypot(o.x(t.u) - w.x(t.u), o.y(t.u) - w.y(t.u)))); if (v > 3) gaps[near < 2.5 ? 'tight' : near > 8 ? 'open' : 'other'] ? gaps[near < 2.5 ? 'tight' : 'open'].push(next.u - t.u) : 0; }
    }); if (feet.size === 2) both++;
  } });
  assert.ok(n > 1500, `${n} touches`); assert.ok(median(met) < 0.24, `the toe is ${median(met).toFixed(2)} m from the ball`); assert.ok(met.filter((d) => d > 0.4).length / met.length < 0.05, `${met.filter((d) => d > 0.4).length} of ${met.length} miss it`); assert.ok(bend < 0.03, `it bends by ${bend.toFixed(2)} m`);
  assert.ok(far < 2.6, `${far.toFixed(1)} m from him`); assert.ok(both > 60, `${both} dribbles with both feet`); assert.ok(median(gaps.tight) < median(gaps.open) - 1, `a touch every ${(median(gaps.tight) / 10).toFixed(2)} s with a man near, ${(median(gaps.open) / 10).toFixed(2)} s in the open`);
});

test('who gets the ball turns to it and has it in front of him; running on, he lets it by at his side', () => {
  let slow = 0; let behind = 0; let first = 0; let through = 0;
  each((C) => { for (const d of C.dribbles) {
    if (d.a < C.u0 + 1 || d.a > C.u1 - 6) continue; const w = C.men[d.p]; const v = w.sp[d.a]; C.ball(d.a, B); const ahead = (B[0] - w.x(d.a)) * w.hx[d.a] + (B[1] - w.y(d.a)) * w.hy[d.a];
    if (v < 3 && w.acts.some((a) => a.kind === 'trap' && Math.abs(a.f - d.a) < 2)) { slow++; if (ahead < -0.1) behind++; }
    const next = d.touches[1]; if (!next || next.foot < 0) continue; first++; let hit = false; for (let u = d.a + 1; u < next.u; u += 0.25) { C.ball(u, B); if (B[2] < 0.6 && Math.hypot(B[0] - w.x(u), B[1] - w.y(u)) < 0.16) hit = true; } if (hit) through++;
  } });
  assert.ok(slow > 500 && behind / slow < 0.05, `${behind} of ${slow} have it behind them`); assert.ok(through / first < 0.03, `${through} of ${first} go through his legs`);
});

test('nobody kicks a ball he keeps: who gets it takes it down, and swings his leg only when it leaves him', () => {
  let traps = 0; let kicks = 0;
  each((C, m, when) => {
    const has = (f, p) => (m.track.flags[(C.a0 + f) * 22 + p] & Track.HAS_BALL) !== 0;
    for (const w of C.men) for (const a of w.acts) {
      if (!within(C, a.f, a.f + 3)) continue; if (a.kind === 'trap') traps++; if ((a.kind !== 'pass' && a.kind !== 'shot') || C.shots.some((k) => k.p === w.p && Math.abs(k.f0 - a.f) < 4)) continue; // (a shot may come straight back to him)
      kicks++; assert.ok(!(has(a.f + 1, w.p) && has(a.f + 2, w.p) && has(a.f + 3, w.p)), `${when(a.f)}: ${w.name} acts out a ${a.kind} and keeps the ball`);
    }
  });
  assert.ok(kicks > 1000 && traps > 600, `${kicks} kicks, ${traps} taken down`);
});

test('a goal is celebrated: the scorer stops, does what is his own, and those near him come to him', () => {
  let n = 0; let came = 0; let mates = 0; const kinds = new Set();
  each((C, m, when) => {
    if (!C.goal) return; n++; const j = C.joy; assert.ok(j, `${when(C.goalF)}: nobody celebrates`); const him = C.men[j.p]; assert.equal(j.p, C.goal.p); kinds.add(j.kind); const own = Joy.kindOf(him.id, Looks.get(him.id)); assert.ok(j.kind === own || (own === 'slide' && j.kind === 'fists')); const last = C.n - 1;
    if (j.still) assert.ok(him.sp[last] < 0.6, `${when(last)}: still at ${him.sp[last].toFixed(1)} m/s`); assert.ok(last - j.f > 25, `${when(j.f)}: time for it`);
    for (const q of Object.keys(j.mates)) { mates++; const d = Math.hypot(C.men[q].x(last) - him.x(last), C.men[q].y(last) - him.y(last)); if (d < 2.6) { came++; const w = C.men[q]; const to = ((him.x(last) - w.x(last)) * w.hx[last] + (him.y(last) - w.y(last)) * w.hy[last]) / d; if (w.sp[last] < 1) assert.ok(to > 0.6, `${when(last)}: turned away from him, ${to.toFixed(2)}`); } assert.ok(d > 0.8, `${when(last)}: they stand in each other, ${d.toFixed(2)} m`); for (let f = 1; f < C.n; f++) assert.ok(C.men[q].sp[f] < 9.6, `${when(f)}: runs at ${C.men[q].sp[f].toFixed(1)}`); }
    if (j.still) for (const q of Object.keys(j.mates)) { const f = j.f + 9; const d = Math.hypot(C.men[q].x(f) - him.x(f), C.men[q].y(f) - him.y(f)); const was = Math.hypot(C.men[q].x(j.f - 6) - him.x(f), C.men[q].y(j.f - 6) - him.y(f)); if (was > 2.4) assert.ok(d > 1.6, `${when(f)}: ${d.toFixed(2)} m from him while he celebrates`); }
    for (let u = C.goalF; u <= last; u += 0.5) for (const w of [him, ...Object.keys(j.mates).map((q) => C.men[q])]) { const J = C.pose(w, u, 1); for (let k = 0; k < Body.NJ; k++) assert.ok(Number.isFinite(J[k * 3]) && J[k * 3 + 2] > -0.03, `${when(u)} ${j.kind}: joint ${k} at ${J[k * 3 + 2]}`); }
  });
  assert.ok(n > 8, `${n} goals`); assert.ok(kinds.size > 3, [...kinds].join(' ')); assert.ok(came / mates > 0.45, `${came} of ${mates} reached him`);
});

test('a man who is sent off walks away with his head down and his hands on his hips', () => {
  const m = Engine.create(line(HOME), line(AWAY), 2, {}, { forceRed: { pid: 5, t: 200 } }); m.advance(Infinity); const source = { track: m.track, events: m.events, seed: 2, men, dead: Scenes.deadBalls({ events: m.events, track: m.track }) }; const red = m.events.find((e) => e.type === 'foul' && e.card === 'red'); assert.ok(red);
  const film = Scenes.film({ events: m.events, track: m.track, end: (m.track.n - 1) / 10 }); const C = Scene.prepare(source, film.at(red.t)); const w = C.men[(red.side === 'home' ? 0 : 11) + red.by]; const leaves = (f) => (m.track.flags[(C.a0 + f) * 22 + w.p] & Track.LEAVING) !== 0; let n = 0;
  const bow = (f) => { const J = C.pose(w, f, 1); return (J[Body.HD * 3] - J[Body.CH * 3]) * w.hx[f] + (J[Body.HD * 3 + 1] - J[Body.CH * 3 + 1]) * w.hy[f]; };
  for (let f = 12; f < C.n; f++) if (leaves(f) && leaves(f - 10) && C.visible(w, f) && w.down < 0.05) { n++; assert.ok(bow(f) > 0.09, `head ${bow(f).toFixed(2)} m forward at ${f}`); } assert.ok(n > 10, `${n} frames`);
});

test('every kind of celebration moves smoothly, on the grass or above it, and everyone has one', () => {
  for (const kind of Joy.KINDS) {
    const J = new Float32Array(Body.NJ * 3); const F = new Float32Array(Body.NJ * 3); const q = new Float32Array(Body.NP); let was = null; let top = 0;
    for (let t = -1.4; t < 3.4; t += 0.01) {
      q.fill(0); const drop = Joy.shape(kind, t, q, 1); assert.ok(drop >= 0 && drop < 0.2); Body.skeleton(J, q, 1.24, 0, 0, 0, 1, 0, null); const w = Joy.body(kind, t, F, 1.24, 0, 0, 0, 1, new Float32Array(Body.NP)); if (w > 0) for (let i = 0; i < J.length; i++) J[i] += (F[i] - J[i]) * w; Joy.hands(kind, t, J, 1.24, 0, 1, 1);
      top = Math.max(top, Math.min(J[Body.AL * 3 + 2], J[Body.AL * 3 + 5])); for (let i = 0; i < J.length; i++) { assert.ok(Number.isFinite(J[i])); if (was) assert.ok(Math.abs(J[i] - was[i]) < 0.12, `${kind} at ${t.toFixed(2)}: joint ${Math.floor(i / 3)} leaps ${Math.abs(J[i] - was[i]).toFixed(2)} m`); } was = Float32Array.from(J);
    }
    assert.equal(top > 0.35, kind === 'siu' || kind === 'punch', `${kind}: his feet are ${top.toFixed(2)} m up`);
  }
  for (const p of global.PLAYERS) assert.ok(Joy.KINDS.includes(Joy.kindOf(p.id, Looks.get(p.id))), p.id); assert.equal(Joy.kindOf('ronaldo', Looks.get('ronaldo')), 'siu'); assert.equal(Joy.kindOf('nobody', {}), Joy.kindOf('nobody', {}));
});

test('every move bends him by degrees, both ways round, and is over when it is over', () => {
  for (const kind of Object.keys(Moves.SPAN)) for (const side of [-1, 1]) {
    const [a, b] = Moves.SPAN[kind]; let was = null; for (let t = a; t <= b; t += 0.01) { const q = new Float32Array(Body.NP); const drop = Moves.shape(kind, t, q, 1, side); assert.ok(drop >= 0 && drop < 0.3); q.forEach((v) => assert.ok(Number.isFinite(v))); if (was) q.forEach((v, i) => assert.ok(Math.abs(v - was[i]) < 0.35, `${kind} at ${t.toFixed(2)}: ${was[i].toFixed(2)} to ${v.toFixed(2)}`)); was = q; }
  }
  const J = new Float32Array(Body.NJ * 3); const q = new Float32Array(Body.NP); Body.skeleton(J, q, 1.24, 0, 0, 1, 0, 0, null); Moves.reach(J, 1.24, 1, 0.4, 0.3, 1.5, 1); assert.ok(gap(at(J, Body.WL + 1), [0.4, 0.3, 1.5]) < 0.02, 'the hand is there'); Moves.reach(J, 1.24, 1, 9, 0, 1.5, 1); assert.ok(Math.abs(gap(at(J, Body.WL + 1), at(J, Body.SL + 1)) - 0.985 * 0.56 * 1.24) < 0.01, 'or as far as the arm goes'); void Track;
});
