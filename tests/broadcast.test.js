// The broadcast view's running order (js/view.js) on its own, and whole matches watched in it (js/match.js headless).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Engine, createGame, homeOf, awayOf, logLines, mulberry32 } = require('./playback.js');
const { notes, reset } = require('./fake-canvas.js');
const Broadcast = require('../js/view.js');
const Stage = require('../js/view-stage.js');
const Scene = require('../js/view-scene.js');
const Scenes = require('../js/scenes.js');

// ---------- the running order ----------
const SCENES = [{ a: 10, b: 16 }, { a: 30, b: 37, goal: true }, { a: 50, b: 54 }];
const prepare = (s) => {
  const n = Math.round((s.b - s.a) * 10) + 1; const shot = { f0: 24, f1: 30, ev: { side: 'away' } };
  return { a: s.a, b: s.b, n, shots: [shot], goal: s.goal ? shot : null, goalF: s.goal ? 30 : Infinity, replays: s.goal ? [{ from: 2, to: 44 }] : [], scene: s };
};
function show(over = {}) {
  const seen = { draws: [], times: [], replays: [], ends: 0, errors: [], wipes: [] };
  const stage = { warm() {}, draw: (C, u, o) => seen.draws.push({ a: C.a, u, replay: !!o.replay, wipe: null }), wipe: (k) => { seen.wipes.push(k); if (seen.draws.length) seen.draws[seen.draws.length - 1].wipe = k; } };
  const run = Broadcast.run({ stage, scenes: SCENES, end: 60, prepare, onTime: (t, quiet) => seen.times.push({ t, quiet }), onReplay: (on) => seen.replays.push(on), onEnd: () => { seen.ends++; }, onError: (e, t) => seen.errors.push({ e, t }), ...over });
  const play = (sec, dt = 1 / 60) => { for (let k = 0; k < Math.round(sec / dt) && !seen.ends; k++) run.frame(dt, 0); };
  return { run, seen, stage, play };
}

test('the scenes follow each other, a goal is shown again, and the time on the clock only goes on', () => {
  const { seen, play, run } = show(); play(60);
  assert.equal(seen.ends, 1); assert.deepEqual(seen.errors, []);
  const order = seen.draws.map((d) => `${d.a}${d.replay ? 'r' : ''}`).filter((k, i, l) => k !== l[i - 1]); assert.deepEqual(order, ['10', '30', '30r', '50']);
  for (let i = 1; i < seen.times.length; i++) assert.ok(seen.times[i].t >= seen.times[i - 1].t, `${seen.times[i - 1].t} then ${seen.times[i].t}`);
  // between the scenes it is told quietly, in them aloud, and nothing at all while a goal is shown again
  for (const { t, quiet } of seen.times) assert.equal(quiet, !SCENES.some((s) => t > s.a && t <= s.b), `${t} ${quiet}`);
  assert.equal(seen.times[seen.times.length - 1].t, 60); assert.deepEqual(seen.replays.filter((on, i, l) => on !== l[i - 1]), [false, true, false]);
  assert.equal(run.over, true); const n = seen.draws.length; run.frame(0.02, 0); assert.equal(seen.draws.length, n, 'nothing after the end');
});

test('the picture changes only while the paper covers it', () => {
  const { seen, play } = show(); play(60);
  for (let i = 1; i < seen.draws.length; i++) { const p = seen.draws[i - 1]; const d = seen.draws[i]; if (p.a !== d.a || p.replay !== d.replay) { assert.equal(d.wipe, Stage.CUT); assert.equal(p.wipe, Stage.CUT, 'the covered picture stands for a frame before the work is done'); } }
  assert.equal(seen.draws[0].wipe, Stage.CUT);
});

test('lively in the build-up, slower from just before the strike, slow motion when shown again', () => {
  const { seen, play } = show(); play(60); const pace = (a, replay, u0, u1) => { const d = seen.draws.filter((x) => x.a === a && x.replay === replay && x.u >= u0 && x.u <= u1); return (d[d.length - 1].u - d[0].u) / 10 / ((d.length - 1) / 60); };
  assert.ok(Math.abs(pace(30, false, 4, 14) - Broadcast.PLAY) < 0.02, `build-up ${pace(30, false, 4, 14)}`); assert.ok(Math.abs(pace(30, false, 23, 30) - Broadcast.STRIKE) < 0.03, `strike ${pace(30, false, 23, 30)}`);
  assert.ok(Math.abs(pace(30, false, 38, 60) - Broadcast.AFTER) < 0.03, `after ${pace(30, false, 38, 60)}`); assert.ok(Broadcast.PLAY >= 1.24, 'at least as fast as life for men this large'); assert.ok(Math.abs(pace(30, true, 24, 32) - 0.3) < 0.03, `again ${pace(30, true, 24, 32)}`);
});

test('a frame that comes 5 s late moves the scene on by a tenth of a second at most', () => {
  const { run, seen, play } = show(); play(3); const u = seen.draws[seen.draws.length - 1].u; run.frame(5, 0); assert.ok(seen.draws[seen.draws.length - 1].u - u <= 1.51);
});

test('next: on to the next scene behind the paper, also out of a replay; two taps are one', () => {
  const { run, seen, play } = show(); play(2); run.next(); run.next(); play(1); assert.equal(seen.draws[seen.draws.length - 1].a, 30);
  const while_ = (f) => { for (let k = 0; k < 6000 && f(); k++) run.frame(1 / 60, 0); }; while_(() => !seen.draws[seen.draws.length - 1].replay); play(1.2); assert.ok(run.replaying); run.next(); play(1.2);
  assert.equal(seen.draws[seen.draws.length - 1].a, 50); assert.equal(run.replaying, false); play(1); run.next(); play(2); assert.equal(seen.ends, 1); assert.equal(seen.times[seen.times.length - 1].t, 60);
});

test('next, asked for while the paper is still opening, comes as soon as it has', () => {
  const { run, seen, play } = show(); play(0.1); assert.ok(run.wiping); run.next(); play(1.6); assert.equal(seen.draws[seen.draws.length - 1].a, 30); play(1); assert.equal(seen.draws[seen.draws.length - 1].a, 30, 'one tap, one scene');
});

test('the time on screen goes back with a replay, and stopping stops everything', () => {
  const { run, seen, play } = show(); for (let k = 0; k < 6000 && !run.replaying; k++) run.frame(1 / 60, 0); play(0.7); assert.ok(run.t < 34, `${run.t}`); assert.ok(run.live >= 36, `${run.live}`);
  run.stop(); const n = seen.draws.length; const t = seen.times.length; play(3); run.next(); assert.equal(seen.draws.length, n); assert.equal(seen.times.length, t); assert.equal(seen.ends, 0);
});

test('a drawing that fails is reported once, with the time the match had reached', () => {
  const s = show(); s.play(4); s.stage.draw = () => { throw new Error('no picture'); }; s.play(1);
  assert.equal(s.seen.errors.length, 1); assert.equal(s.seen.errors[0].e.message, 'no picture'); assert.ok(s.seen.errors[0].t > 12 && s.seen.errors[0].t < 16, `${s.seen.errors[0].t}`); assert.equal(s.seen.ends, 0);
  const bad = show({ prepare: () => { throw new Error('no scene'); } }); bad.play(1); assert.equal(bad.seen.errors.length, 1);
});

test('a match without a single scene just ends', () => { const { seen, play } = show({ scenes: [] }); play(3); assert.equal(seen.ends, 1); assert.deepEqual(seen.times, [{ t: 60, quiet: true }]); });

test('the watch: slow twice in a row lowers the resolution; if that does not help, it is put back', () => {
  const make = () => { const q = { at: 0, get scale() { return [2, 1.6, 1.3, 1][q.at]; }, lower() { if (q.at === 3) return false; q.at++; return true; }, best() { q.at = 0; } }; const lines = []; return { q, lines, watch: Broadcast.watch(q, (s) => lines.push(s)) }; };
  const feed = (w, ms, n, draw = 4) => { for (let k = 0; k < n; k++) w.watch(ms, draw); };
  const a = make(); feed(a, 16.7, 400); assert.equal(a.q.at, 0); assert.equal(a.lines.length, 10); assert.deepEqual(Object.keys(a.lines[0]).sort(), ['draw', 'fps', 'low', 'scale']); assert.equal(a.lines[0].fps, 60);
  const b = make(); feed(b, 30, 40); assert.equal(b.q.at, 0); feed(b, 30, 40); assert.equal(b.q.at, 1); feed(b, 16.7, 200); assert.equal(b.q.at, 1, 'it helped: it stays there');
  const c = make(); feed(c, 33.3, 2000); assert.equal(c.q.at, 0, 'held at 30 a second by the device: full resolution again'); // (low power mode)
  const d = make(); feed(d, 900, 200); assert.equal(d.q.at, 0, 'long pauses are not slowness'); assert.equal(d.lines.length, 0);
});

test('the tally of a match: usual and slow frames for each kind of moment', () => {
  const t = Broadcast.tally(); assert.deepEqual(t.sum(), {}); const at = (kind, fps, low, draw = 4, scale = 2) => t.add(kind, { fps, low, draw, scale });
  for (let k = 0; k < 20; k++) at('play', 60, 50 + k % 3); at('play', 60, 12); at('goal', 58, 40, 6); at('goal', 57, 33, 6); at('goal', 40, 31, 8); at('again', 59, 44, 5, 1.6);
  assert.deepEqual(t.sum(), { play: { fps: 60, low: 50, draw: 4 }, goal: { fps: 57, low: 31, draw: 6 }, again: { fps: 59, low: 44, draw: 5 }, scale: 1.6 });
});

// ---------- whole matches ----------
const TV = { engine2: true, broadcast: true, stamina: false };
const fakeView = (log = []) => ({ Scene, Stage: { CUT: Stage.CUT, create: () => ({ build() {}, resize() {}, warm() {}, wipe() {}, dispose() { log.push('dispose'); }, draw: (C, u, o) => { log.last = { t: C.a + u / 10, replay: !!o.replay }; }, quality: { scale: 2, lower: () => false, best() {} } }) } });
const marked = (g) => logLines(g).filter((l) => /^(⚽|🟨|🟥|🔁|하프타임|경기 종료|추가 시간)/.test(l));
const until = async (g, f, n = 40000) => { for (let k = 0; k < n && !f(); k++) await g.frame(); assert.ok(f(), 'it came to that'); };
const off = async (n) => { const g = createGame(3000 + n, { ...TV, broadcast: false }); g.setSpeed(4); g.Match.start(homeOf(n), awayOf(n)); await until(g, g.finished); return g; };

test('the same match, watched from the stand: the same score, scorers, cards and result', async () => {
  for (const n of [0, 3]) {
    const log = []; const g = createGame(3000 + n, TV, 0, { View: fakeView(log) }); g.Match.start(homeOf(n), awayOf(n)); let last = -1; let events = null;
    while (!g.finished()) { await g.frame(); const c = parseInt(g.byId['#clock'].textContent, 10); assert.ok(c >= last, `the clock goes back: ${last} ${c}`); last = c; const { match } = g.Match.debug(); if (match) events = match.events; }
    const was = await off(n); assert.deepEqual(g.errors, []); assert.deepEqual(marked(g), marked(was)); assert.equal(g.byId['#sb-home'].textContent, was.byId['#sb-home'].textContent);
    const goals = events.filter((e) => e.type === 'goal').length; assert.equal(g.sounds.filter((s) => s === 'roar').length, goals, 'every goal is heard once'); assert.equal(g.sounds.filter((s) => s === 'whistle').length > 1, true);
    assert.equal(g.byId['#pitch'].classList.contains('is-tv'), true, 'the last picture stays behind the result'); assert.equal(g.waiting(), 0, 'nothing keeps running');
  }
});

test('the scorer is named on a card after his goal, not in the replay', async () => {
  const g = createGame(3000, TV, 0, { View: fakeView() }); g.Match.start(homeOf(0), awayOf(0)); const card = () => g.byId['#tv-card'].classList.contains('is-on'); await until(g, card);
  const goal = g.Match.debug().match.events.find((e) => e.type === 'goal'); const p = (goal.side === 'home' ? homeOf(0) : awayOf(0)).lineup[goal.from].player;
  assert.equal(g.byId['#tv-name'].textContent, p.ko); assert.match(g.byId['#tv-how'].textContent, /^\d+(\+\d+)?분/); assert.equal(g.byId['#banner'].classList.contains('is-on'), false, 'no banner over the picture');
  await until(g, () => g.Match.debug().tv.replaying); assert.equal(card(), false); assert.equal(g.byId['#tv-tag'].hidden, false); await until(g, () => !g.Match.debug().tv.replaying); assert.equal(g.byId['#tv-tag'].hidden, true);
});

test('a substitute who scores in the first scene after he has come on is named himself', async () => {
  let found = null; // the first game with such a goal: he came on between the scene before and this one
  for (let k = 0; k < 150 && !found; k++) {
    const h = homeOf(k % 5); const a = awayOf(k % 5); const seed = (mulberry32(4000 + k)() * 2 ** 32) >>> 0;
    const m = Engine.create(h.lineup, a.lineup, seed, { home: h.tactic, away: a.tactic }, { stamina: true, bench: { home: h.bench, away: a.bench } }); m.advance(Infinity);
    const scenes = Scenes.pick({ events: m.events, end: (m.track.n - 1) / 10 });
    scenes.forEach((s, i) => { const goal = s.shots.find((e) => e.type === 'goal'); const sub = goal && i > 0 && m.events.find((e) => e.type === 'sub' && e.side === goal.side && e.i === goal.from && e.t > scenes[i - 1].b && e.t < goal.t); if (sub && !found) found = { k, goal, sub }; });
  }
  assert.ok(found, 'a goal like that'); const { k, goal, sub } = found; const g = createGame(4000 + k, { ...TV, stamina: true }, 0, { View: fakeView() }); g.Match.start(homeOf(k % 5), awayOf(k % 5));
  await until(g, () => { const d = g.Match.debug(); if (d.tv && d.tv.C && d.tv.C.b < goal.t && !d.tv.wiping) g.byId['#tv-next'].handlers.click(); return d.player.t >= goal.t && g.byId['#tv-card'].classList.contains('is-on'); });
  assert.equal(g.byId['#tv-name'].textContent, global.PLAYER_BY_ID[sub.in].ko); const { C } = g.Match.debug().tv; assert.equal(C.men[C.goal.p].name, global.PLAYER_BY_ID[sub.in].short); assert.ok(C.men[C.goal.p].no > 11);
});

test('a flag in a replay keeps the moment on screen', async () => {
  const log = []; const g = createGame(3000, TV, 0, { View: fakeView(log) }); g.Match.start(homeOf(0), awayOf(0)); await until(g, () => g.Match.debug().tv && g.Match.debug().tv.replaying); for (let k = 0; k < 20; k++) await g.frame();
  g.byId['#flag'].handlers.click(); const [f] = g.flags(); assert.ok(log.last.replay); assert.ok(Math.abs(f.t - log.last.t) < 0.2, `${f.t} against ${log.last.t}`); assert.ok(f.t < g.Match.debug().player.t - 0.5);
});

test('skip, leave and play again, in a scene, in a replay and while it is still computed', async () => {
  const states = { computing: () => true, scene: (g) => g.Match.debug().tv && g.Match.debug().tv.t > 0, replay: (g) => g.Match.debug().tv && g.Match.debug().tv.replaying };
  for (const [name, there] of Object.entries(states)) {
    for (const how of ['skip', 'leave', 'again']) {
      const log = []; const g = createGame(3000, TV, name === 'computing' ? 1 : 0, { View: fakeView(log) }); g.Match.start(homeOf(0), awayOf(0)); await g.frame(); await until(g, () => there(g)); for (let k = 0; k < (name === 'computing' ? 1 : 9); k++) await g.frame();
      const old = g.Match.debug().player;
      if (how === 'skip') { g.byId['#skip'].handlers.click(); await until(g, g.finished, 600); assert.equal(g.waiting(), 0); assert.match(logLines(g)[0], /^경기 종료/); }
      if (how === 'leave') { g.byId['#back'].handlers.click(); for (let k = 0; k < 60; k++) await g.frame(); assert.equal(g.waiting(), 0, `${name}: something still runs`); assert.equal(old.match, null); assert.ok(log.includes('dispose')); assert.equal(g.byId['#pitch'].classList.contains('is-tv'), false); }
      if (how === 'again') { g.Match.start(homeOf(1), awayOf(1)); assert.equal(old.match, null); await until(g, () => g.Match.debug().tv && g.Match.debug().tv.t > 0); assert.notEqual(g.Match.debug().player, old); }
      assert.deepEqual(g.errors, [], `${name} ${how}`);
    }
  }
});

test('turning the device draws the same moment at once, and leaves the last picture behind the result', async () => {
  const calls = []; const view = fakeView(); const make = view.Stage.create; view.Stage.create = (o) => ({ ...make(o), resize: () => calls.push('resize'), draw: (C, u) => calls.push(u), wipe: () => calls.push('paper') });
  const g = createGame(3000, TV, 1, { View: view }); g.Match.start(homeOf(0), awayOf(0)); await g.frame(); calls.length = 0; g.turned(); assert.deepEqual(calls, ['resize', 'paper'], 'while the match is computed');
  await until(g, () => g.Match.debug().tv && g.Match.debug().tv.u > 20); const { u } = g.Match.debug().tv; calls.length = 0; g.turned(); assert.deepEqual(calls, ['resize', u]); assert.equal(g.Match.debug().tv.u, u);
  g.byId['#skip'].handlers.click(); await until(g, g.finished, 600); calls.length = 0; g.turned(); assert.deepEqual(calls, []);
});

test('next scene: a button of its own in place of the speeds, which come back with today\'s screen', async () => {
  const g = createGame(3000, TV, 0, { View: fakeView() }); g.Match.start(homeOf(0), awayOf(0)); await until(g, () => g.Match.debug().tv && g.Match.debug().tv.t > 0); const a = g.Match.debug().tv.t; assert.equal(g.byId['#tv-next'].hidden, false); assert.equal(g.byId['#speeds'].hidden, true);
  g.byId['#tv-next'].handlers.click(); for (let k = 0; k < 45; k++) await g.frame(); assert.ok(g.Match.debug().tv.t > a + 5); g.byId['#back'].handlers.click(); assert.equal(g.byId['#tv-next'].hidden, true); assert.equal(g.byId['#speeds'].hidden, false);
});

test('when the picture fails the match goes on in today\'s screen from the same moment', async () => {
  const view = fakeView(); let left = 200; const real = view.Stage.create; view.Stage.create = (o) => ({ ...real(o), draw: () => { if (!left--) throw new Error('context lost'); } });
  const g = createGame(3000, TV, 0, { View: view }); g.setSpeed(4); g.Match.start(homeOf(0), awayOf(0)); await until(g, () => g.errors.length > 0); const t = g.Match.debug().player.t; assert.ok(t > 5);
  assert.equal(g.byId['#pitch'].classList.contains('is-tv'), false); assert.equal(g.Match.debug().tv, null); await g.frame(); assert.ok(g.Match.debug().player.t >= t && g.Match.debug().player.t < t + 1); await until(g, g.finished);
  assert.equal(g.errors.length, 1); assert.deepEqual(marked(g), marked(await off(0)));
  const none = createGame(3000, TV, 0, { View: { Scene, Stage: { CUT: Stage.CUT, create: () => { throw new Error('no canvas'); } } } }); none.setSpeed(4); none.Match.start(homeOf(0), awayOf(0)); await until(none, none.finished); assert.equal(none.errors.length, 1);
});

test('with the classic engine, or switched off, the screen is today\'s', async () => {
  for (const o of [{ engine2: false, broadcast: true }, { engine2: true, broadcast: false }]) { const g = createGame(3000, o); g.Match.start(homeOf(0), awayOf(0)); for (let k = 0; k < 30; k++) await g.frame(); assert.equal(g.byId['#pitch'].classList.contains('is-tv'), false); assert.equal(g.Match.debug().tv, null); assert.deepEqual(g.errors, []); }
});

test('the real picture in the real match screen: a minute of it, with the numbers shown', async () => {
  reset(); const g = createGame(3000, { ...TV, meter: true }); g.Match.start(homeOf(0), awayOf(0)); for (let k = 0; k < 900; k++) await g.frame();
  assert.deepEqual(g.errors, []); assert.deepEqual(notes.bad, []); assert.equal(notes.depth, 0); assert.ok(notes.fills > 100000); assert.match(g.byId['#tv-meter'].textContent, /초당 \d+장.*느린 순간 \d+장.*그리기.*해상도/); assert.equal(g.byId['#tv-meter'].hidden, false);
});

test('with the numbers on, the result screen sums them up; without, it says nothing', async () => {
  for (const meter of [true, false]) {
    const g = createGame(3000, { ...TV, meter }, 0, { View: fakeView() }); g.Match.start(homeOf(0), awayOf(0)); await until(g, () => g.Match.debug().tv && g.Match.debug().tv.replaying); await until(g, () => !g.Match.debug().tv.replaying); g.byId['#skip'].handlers.click(); await until(g, g.finished, 600);
    const el = g.byId['#res-meter']; assert.equal(el.hidden, !meter); if (meter) assert.match(el.textContent, /^성능: 평소 30장 \(느린 순간 30장\), 골 30장 \(30장\), 다시 보기 30장 \(30장\), 그리기 0\.0ms, 해상도 2\.0배$/);
  }
});

test('both switches are in the settings, and off until chosen', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'); assert.match(html, /data-opt="broadcast"/); assert.match(html, /data-opt="meter"/);
  const win = {}; new Function('window', 'localStorage', fs.readFileSync(path.join(__dirname, '../js/options.js'), 'utf8'))(win, { getItem: () => null, setItem() {} }); assert.equal(win.Options.get('broadcast'), false); assert.equal(win.Options.get('meter'), false);
});
