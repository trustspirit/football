// A scene prepared for drawing: the record of a match made into paths, footsteps, a ball with height, cameras.
// Every scene of six matches is prepared and walked through.
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');
const Track = require('../js/e2-track.js');
const Scenes = require('../js/scenes.js');
const Scene = require('../js/view-scene.js');

const P = global.PLAYER_BY_ID;
const HOME = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
const AWAY = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
const line = (ids) => global.FORMATIONS['4-3-3'].map((slot, i) => ({ player: P[ids[i]], slot }));
const spare = (pos, n) => global.PLAYERS.filter((p) => p.pos === pos && ![...HOME, ...AWAY].includes(p.id)).slice(0, n);
const BENCH = [...spare('DEF', 2), ...spare('MID', 2), ...spare('FWD', 1)];

function play(seed, stamina) {
  const m = Engine.create(line(HOME), line(AWAY), seed, {}, stamina ? { stamina: true, bench: { home: BENCH, away: BENCH } } : {});
  m.advance(Infinity);
  // who is on the pitch at a time: the line-ups, changed by the substitutions so far
  const men = (t) => {
    const on = [...HOME, ...AWAY];
    m.events.filter((e) => e.type === 'sub' && e.t <= t).forEach((e) => { on[(e.side === 'home' ? 0 : 11) + e.i] = e.in; });
    return on.map((id, p) => ({ id, name: P[id].short, no: (p % 11) + 1, gk: p % 11 === 0, side: p < 11 ? 'home' : 'away' }));
  };
  const source = { track: m.track, events: m.events, seed, men };
  return { m, source, scenes: Scenes.pick({ events: m.events, end: (m.track.n - 1) / 10 }) };
}
const MATCHES = [1, 2, 3, 4, 5, 6].map((s) => play(s, s % 2 === 0));
const ALL = MATCHES.flatMap(({ source, scenes, m }, k) => scenes.map((s) => ({ s, source, m, name: `match ${k + 1} at ${s.a}`, C: Scene.prepare(source, s) })));
const raw = (m, f, p) => [m.track.pos[f * 44 + 2 * p], m.track.pos[f * 44 + 2 * p + 1]];

test('every number of every scene is a number', () => {
  assert.ok(ALL.length > 100, `${ALL.length} scenes`);
  const o = [0, 0, 0];
  for (const { C, s, name } of ALL) {
    assert.equal(C.n, Math.round((s.b - s.a) * 10) + 1);
    for (let u = 0; u <= C.n - 1; u += 0.7) {
      C.ball(u, o); assert.ok(o.every(Number.isFinite), `${name}: ball at ${u}`); assert.ok(o[2] >= 0 && o[2] < 14, `${name}: ball ${o[2].toFixed(1)} m up`);
      const c = C.cam(u); assert.ok(Number.isFinite(c.tx + c.ty + c.zoom), `${name}: camera at ${u}`);
      C.men.forEach((m) => { if (!C.visible(m, u)) return; const J = C.pose(m, u, u / 10); for (let j = 0; j < J.length; j++) assert.ok(Number.isFinite(J[j]), `${name}: man ${m.p} joint ${j} at ${u.toFixed(1)}`); });
    }
  }
});

test('the ball: no leaps in play, and each shot ends as high as the match says', () => {
  const o = [0, 0, 0]; const q = [0, 0, 0]; let shots = 0;
  for (const { C, name } of ALL) {
    for (let u = 0; u < C.n - 1.1; u += 0.5) {
      if (!C.ballSeen(u) || !C.ballSeen(u + 0.5)) continue;
      C.ball(u, o); C.ball(u + 0.5, q);
      const d = Math.hypot(q[0] - o[0], q[1] - o[1], q[2] - o[2]); assert.ok(d < 2.3, `${name}: the ball moves ${d.toFixed(1)} m in 0.05 s at ${u} of ${C.n}`);
    }
    for (const k of C.shots) {
      shots++; assert.ok(k.f0 < k.f1, `${name}: struck before it ends`); assert.ok(k.f1 - k.f0 < 26, `${name}: ${k.ev.kind} takes ${k.f1 - k.f0} frames`);
      C.ball(k.f1 - 0.001, o); const want = Math.max(k.ev.z, 0) + Scene.BALL; assert.ok(Math.abs(o[2] - want) < 0.12, `${name}: ${k.ev.type} ends at ${o[2].toFixed(2)} m, not ${want.toFixed(2)}`);
    }
  }
  assert.ok(shots > 120, `${shots} shots`);
});

test('the ball is there to be seen: in every shot, and on its spot when a scene begins with a set piece', () => {
  const o = [0, 0, 0]; const q = [0, 0, 0]; let hidden = 0; let all = 0; let set = 0;
  for (const { C, s, m, name } of ALL) {
    const over = Math.max(0, ...C.shots.map((k) => k.f1)); // (after the last shot it may be in the crowd)
    for (let u = 0; u < over; u++) { all++; if (!C.ballSeen(u)) hidden++; }
    for (const k of C.shots) for (let u = k.f0; u <= Math.min(C.n - 1, k.f1 + 2); u += 0.5) assert.ok(C.ballSeen(u), `${name}: ${k.ev.type} unseen at ${(u - k.f0).toFixed(1)}`);
    const kick = m.events.find((e) => ['corner', 'freekick', 'penalty'].includes(e.type) && e.t > s.a && e.t < s.a + 2.4); if (!kick || s.from === 'open' || m.events.some((e) => ['foul', 'offside'].includes(e.type) && e.t > s.a && e.t <= kick.t)) continue;
    const f = Math.round((kick.t - s.a) * 10); C.ball(f, o); C.ball(0, q); set++;
    assert.ok(C.ballSeen(0) && C.ballSeen(f / 2), `${name}: ${kick.type} without a ball`); assert.ok(Math.hypot(o[0] - q[0], o[1] - q[1]) < 0.6, `${name}: the ball lies ${Math.hypot(o[0] - q[0], o[1] - q[1]).toFixed(1)} m from the ${kick.type}`);
  }
  assert.ok(set > 12, `${set} set pieces`); assert.ok(hidden / all < 0.01, `${((100 * hidden) / all).toFixed(1)} % without a ball`);
});

test('the man named: the shooter at every strike, and the taker before a set piece', () => {
  for (const { C, s, m, name } of ALL) {
    for (const k of C.shots) assert.equal(C.focus[k.f0], k.p, `${name}: ${C.focus[k.f0]} named, ${k.p} shoots`);
    const kick = m.events.find((e) => ['corner', 'freekick', 'penalty'].includes(e.type) && e.t > s.a + 1 && e.t < s.a + 2.4); if (!kick || s.from === 'open') continue;
    const f = Math.round((kick.t - s.a) * 10); const taker = C.kicks.find((k) => Math.abs(k.f - f) < 3); if (taker) assert.equal(C.focus[Math.round(f / 2)], taker.p, `${name}: ${kick.type}`);
  }
});

test('a goal ends in the net', () => {
  const o = [0, 0, 0]; let goals = 0;
  for (const { C, s, name } of ALL) {
    if (!s.goal) continue; goals++;
    const k = C.shots.find((x) => x.ev.type === 'goal'); const home = k.ev.side === 'home'; const gx = home ? 105 : 0;
    C.ball(Math.min(C.n - 1, k.f1 + 14), o);
    const deep = home ? o[0] - gx : gx - o[0]; assert.ok(deep > 0 && deep < 3.2, `${name}: ${deep.toFixed(1)} m past the line`);
    assert.ok(o[1] > 29.4 && o[1] < 38.6, `${name}: at ${o[1].toFixed(1)}`); assert.ok(C.net && C.net.side !== undefined, 'the net knows where it was hit');
    assert.equal(C.replays.length, 1); assert.ok(C.replays[0].from < k.f0 && C.replays[0].to > k.f1);
  }
  assert.ok(goals > 10, `${goals} goals`);
});

const O3 = [0, 0, 0];
test('men stay where the match has them, and out of each other', () => {
  let far = 0; let n = 0; let over = 0; let frames = 0;
  for (const { C, s, m, name } of ALL) {
    const a = Math.round(s.a * 10);
    for (let f = 0; f < C.n; f++) {
      const at = [];
      C.men.forEach((w) => {
        if (w.p === 22 || !C.visible(w, f)) return;
        const [x, y] = raw(m, a + f, w.p); if (x === Track.OFF) return;
        at.push([w.x(f), w.y(f)]);
        if (w.dives.some((d) => f >= d.f && f <= d.back) || C.takers.some((k) => k.p === w.p && f >= k.a && f <= k.b)) return;
        if (C.shots.some((k) => k.acro && k.p === w.p && f > k.f0 - 18 && f < k.f0 + 36)) return; // (he goes to where he can strike it out of the air)
        if (C.joy && f > C.goalF && (w.p === C.joy.p || C.joy.mates[w.p] !== undefined)) return; // (nobody plays: they celebrate)
        const d = Math.hypot(w.x(f) - x / 100, w.y(f) - y / 100); n++; C.ball(f, O3); const ball = Math.hypot(O3[0] - x / 100, O3[1] - y / 100); if (d > (ball < 3 ? 0.55 : 1.15)) far++; assert.ok(d < 1.3, `${name}: man ${w.p} is ${d.toFixed(2)} m off at ${f}, ${ball.toFixed(1)} m from the ball`);
      });
      frames++; let hit = false; for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) if (Math.hypot(at[i][0] - at[j][0], at[i][1] - at[j][1]) < 0.55) hit = true; if (hit) over++;
    }
  }
  assert.ok(far / n < 0.001, `${far} of ${n}`); assert.ok(over / frames < 0.06, `${((100 * over) / frames).toFixed(1)} % of frames with two men in one place`);
});

test('a man sent off is not drawn once he has gone, and a substitute is himself', () => {
  for (const { C, s, m, source } of ALL) {
    const a = Math.round(s.a * 10); const first = [...s.shots, ...s.cards].map((e) => e.t).sort((x, y) => x - y)[0];
    source.men(first).forEach((w, p) => assert.equal(C.men[p].id, w.id));
    for (let p = 0; p < 22; p++) if (raw(m, a, p)[0] === Track.OFF) { assert.equal(C.visible(C.men[p], 0), false); assert.equal(C.visible(C.men[p], C.n - 1), false); }
  }
  assert.ok(ALL.some(({ C }) => C.men.some((w) => BENCH.some((b) => b.id === w.id))), 'substitutes appear');
  // a man who leaves half-way: the record is cut so that he does
  const { source, scenes } = MATCHES[0]; const s = scenes[2]; const a = Math.round(s.a * 10); const pos = source.track.pos.slice(); for (let f = a + 30; f < source.track.n; f++) { pos[f * 44 + 6] = Track.OFF; pos[f * 44 + 7] = Track.OFF; }
  const C = Scene.prepare({ ...source, track: { ...source.track, pos } }, s); assert.equal(C.visible(C.men[3], 20), true); assert.equal(C.visible(C.men[3], 40), false); assert.ok(Array.from(C.pose(C.men[3], 20, 1)).every(Number.isFinite));
});

test('the same scene twice is the same, and one is ready quickly', () => {
  const { source, scenes } = MATCHES[1]; const A = Scene.prepare(source, scenes[4]); const B = Scene.prepare(source, scenes[4]);
  for (let u = 0; u < A.n; u += 3.3) { assert.deepEqual(A.ball(u, [0, 0, 0]), B.ball(u, [0, 0, 0])); for (const p of [0, 5, 14, 22]) assert.deepEqual(Array.from(A.pose(A.men[p], u, 1)), Array.from(B.pose(B.men[p], u, 1))); }
  const ms = scenes.slice(0, 12).map((s) => { const t = performance.now(); Scene.prepare(source, s); return performance.now() - t; }).sort((x, y) => x - y);
  assert.ok(ms[6] < 60, `median ${ms[6].toFixed(0)} ms`);
});

test('the keeper gets up after a dive before he does anything else', () => {
  let dives = 0;
  for (const { C, name } of ALL) for (const w of C.men) for (const d of w.dives) {
    dives++; const up = d.f + (d.rest + d.long) * 10; assert.ok(d.rest > 0.3 && d.long > 0.4, `${name}: ${d.rest.toFixed(2)} + ${d.long.toFixed(2)} s`);
    if (up + 2 < C.n) { const J = C.pose(w, up + 2, 1); assert.ok(J[2] > 0.75, `${name}: hip at ${J[2].toFixed(2)} m after getting up`); }
    const next = w.dives.find((x) => x.f > d.f); if (next) assert.ok(up <= next.f + 0.01, `${name}: up at ${up.toFixed(0)}, down again at ${next.f}`);
  }
  assert.ok(dives > 30, `${dives} dives`);
});

// ---------- the whole match, piece after piece ----------
const FILMS = MATCHES.slice(0, 3).map(({ m, source }, k) => { const end = (m.track.n - 1) / 10; return { m, source: { ...source, dead: Scenes.deadBalls({ events: m.events, track: m.track }) }, film: Scenes.film({ events: m.events, track: m.track, end }), name: `match ${k + 1}` }; });
const each = (fn) => { for (const F of FILMS) { let C = null; for (let p = F.film.first(); p; p = F.film.after(p)) { const N = Scene.prepare(F.source, p, p.cut ? null : C); fn(N, p, C, F); C = N; } } };

test('at a seam there is nothing to see: men, ball and camera are where they were', () => {
  let seams = 0; let named = 0; let other = 0; const worst = { joint: [0], ball: [0], look: [0], zoom: [0] }; let shows = 0; const note = (k, v, at) => { if (k === 'joint' && v > 0.005) shows++; if (v > worst[k][0]) worst[k] = [v, at]; }; const o = [0, 0, 0]; const q = [0, 0, 0];
  each((N, p, C, F) => {
    if (p.cut) return; seams++;
    for (const dt of [-0.2, 0]) {
      const t = p.a + dt; const u = (t - C.a) * 10; const v = (t - N.a) * 10; const at = `${F.name} at ${t.toFixed(1)}`;
      for (const w of C.men) { const z = N.men[w.p]; assert.equal(z.id, w.id); assert.equal(C.visible(w, u), N.visible(z, v)); if (!C.visible(w, u)) continue; const A = Float32Array.from(C.pose(w, u, t)); const B = N.pose(z, v, t); let d = 0; for (let j = 0; j < A.length; j += 3) d = Math.max(d, Math.hypot(A[j] - B[j], A[j + 1] - B[j + 1], A[j + 2] - B[j + 2])); note('joint', d, `${at} man ${w.p}`); }
      assert.equal(C.ballSeen(u), N.ballSeen(v), at); if (C.ballSeen(u)) { C.ball(u, o); N.ball(v, q); note('ball', Math.hypot(o[0] - q[0], o[1] - q[1], o[2] - q[2]), at); }
      const c = { ...C.cam(u) }; const d = N.cam(v); note('look', Math.hypot(c.tx - d.tx, c.ty - d.ty), at); note('zoom', Math.abs(c.zoom - d.zoom), at); named++; if (C.focus[Math.round(u)] !== N.focus[Math.round(v)]) other++;
    }
  });
  assert.ok(seams > 100, `${seams} seams`); assert.ok(other / named < 0.01, `another man is named ${other} times in ${named}`); assert.ok(worst.joint[0] < 0.06, `a joint jumps ${worst.joint}`); assert.ok(shows / (seams * 46) < 0.01, `${shows} men not quite where they were`); assert.ok(worst.ball[0] < 0.06, `the ball jumps ${worst.ball}`); assert.ok(worst.look[0] < 0.05, `the camera jumps ${worst.look}`); assert.ok(worst.zoom[0] < 0.005, `the zoom jumps ${worst.zoom}`);
});

test('a scene does not go on from one that ended long before it: it stands on its own', () => {
  const { source, scenes } = MATCHES[0]; const [first, second] = scenes; assert.ok(second.a > first.b + 1); const C = Scene.prepare(source, second, Scene.prepare(source, first)); const own = Scene.prepare(source, second);
  for (const u of [C.u0, (C.u0 + C.u1) / 2, C.u1]) for (const m of C.men) { C.pose(m, u, 0); assert.ok(m.J.every(Number.isFinite), `${m.name} is nowhere at ${u}`); }
  assert.equal(C.a, own.a); assert.equal(C.n, own.n);
});

test('a piece can be prepared a little at a time, with the same outcome', () => {
  const { film, source } = FILMS[0]; const a = film.first(); const A = Scene.prepare(source, a); const b = film.after(a); const s = Scene.start(source, b, A); const took = []; let C = null; while (!C) { const t = performance.now(); C = s.step(0); took.push(performance.now() - t); }
  const whole = Scene.prepare(source, b, A); assert.ok(took.length > 30, `${took.length} steps`); took.sort((x, y) => x - y); const all = took.reduce((x, y) => x + y, 0); const long = took[Math.floor(took.length * 0.9)]; assert.ok(long / all < 0.12, `a step is ${((100 * long) / all).toFixed(0)} % of the work`); // (not in ms: the computer may be busy)
  for (const u of [C.u0, C.u0 + 40, C.u1]) for (const p of [0, 7, 15]) assert.deepEqual(Array.from(C.pose(C.men[p], u, 1)), Array.from(whole.pose(whole.men[p], u, 1)));
});

test('the whole match: real numbers everywhere, the ball never leaps in sight, and it lies ready before every restart', () => {
  const o = [0, 0, 0]; const q = [0, 0, 0]; let ready = 0; let restarts = 0;
  each((C, p, _, F) => {
    assert.equal(C.u0, Math.round((p.a - C.a) * 10)); assert.equal(C.u1, Math.round((p.b - C.a) * 10));
    for (let u = C.u0; u < C.u1 - 0.5; u += 0.5) {
      C.ball(u, o); assert.ok(o.every(Number.isFinite)); const c = C.cam(u); assert.ok(Number.isFinite(c.tx + c.ty + c.zoom)); if (!C.ballSeen(u) || !C.ballSeen(u + 0.5)) continue; C.ball(u + 0.5, q); const d = Math.hypot(q[0] - o[0], q[1] - o[1], q[2] - o[2]); assert.ok(d < 2.3, `${F.name} at ${(C.a + u / 10).toFixed(1)}: the ball moves ${d.toFixed(1)} m in 0.05 s`);
    }
    for (let u = C.u0; u < C.u1; u += 13) C.men.forEach((m) => { if (C.visible(m, u)) { const J = C.pose(m, u, u / 10); for (let j = 0; j < J.length; j++) assert.ok(Number.isFinite(J[j])); } });
    for (const d of C.dead) { if (d.kick < C.u0 + 8 || d.kick > C.u1) continue; restarts++; if (C.ballSeen(d.kick - 5)) ready++; }
  });
  assert.ok(restarts > 80 && ready / restarts > 0.95, `${ready} of ${restarts}`);
});

test('men run evenly: they do not stop and start again every other second, and they are quick when it matters', () => {
  let changes = 0; let minutes = 0; let top = 0;
  for (const { source, m } of MATCHES.slice(0, 2)) {
    const film = Scenes.film({ events: m.events, track: m.track, end: (m.track.n - 1) / 10 }); let C = null;
    for (let p = film.first(); p; p = film.after(p)) {
      C = Scene.prepare(source, p, p.cut ? null : C);
      for (const w of C.men) {
        if (w.p === 22 || w.gk) continue; let hi = w.sp[C.u0]; let lo = hi; let up = true;
        for (let f = C.u0 + 1; f < C.u1; f++) {
          if (w.down > 0 || C.dead.some((d) => f >= d.from && f < d.kick)) { hi = w.sp[f]; lo = hi; up = true; continue; }
          minutes += 0.1 / 60; const v = w.sp[f]; top = Math.max(top, v); if (up) { hi = Math.max(hi, v); if (v < hi - 1.2) { changes++; up = false; lo = v; } } else { lo = Math.min(lo, v); if (v > lo + 1.2) { changes++; up = true; hi = v; } }
        }
      }
    }
  }
  assert.ok(changes / minutes < 15, `${(changes / minutes).toFixed(1)} changes of pace a man a minute`); assert.ok(top > 7.5, `nobody faster than ${top.toFixed(1)} m/s`);
});

test('bodies move smoothly: nothing jumps from one hundredth of a second to the next', () => {
  const { film, source } = FILMS[1]; let C = null; let secs = 0; const n = { hips: 0, feet: 0, head: 0 }; let worst = [0, ''];
  let k = 0; for (let p = film.first(); p && k < 9; p = film.after(p), k++) {
    C = Scene.prepare(source, p, p.cut ? null : C);
    for (const w of C.men) {
      if (w.p % 4) continue; let a = null; let b = null;
      for (let u = C.u0; u < C.u1; u += 0.1) {
        if (!C.visible(w, u)) { a = null; b = null; continue; } const J = Float32Array.from(C.pose(w, u, u / 10)); secs += 0.01;
        if (a) for (const [name, j] of [['hips', 0], ['feet', 5], ['feet', 6], ['head', 16]]) { const d = Math.hypot(...[0, 1, 2].map((i) => J[j * 3 + i] - 2 * b[j * 3 + i] + a[j * 3 + i])); if (d > 0.03) n[name]++; if (name === 'hips' && d > worst[0]) worst = [d, `man ${w.p} at ${(C.a + u / 10).toFixed(2)}`]; }
        a = b; b = J;
      }
    }
  }
  assert.ok(n.hips / secs < 0.08, `hips ${(n.hips / secs).toFixed(3)} a second`); assert.ok(n.feet / secs < 0.4, `feet ${(n.feet / secs).toFixed(3)} a second`); assert.ok(n.head / secs < 0.12, `head ${(n.head / secs).toFixed(3)} a second`); assert.ok(worst[0] < 0.2, `hips jump ${worst}`);
});
