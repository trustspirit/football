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
// pieces: 10..16 a cut, 16..30 on from it, 30..37 on from that with a goal, 50..54 after a cut
const PIECES = [{ a: 10, b: 16, cut: true, seam: true }, { a: 16, b: 30, cut: false, seam: true }, { a: 30, b: 37, cut: false, seam: false, goal: true }, { a: 50, b: 54, cut: true, seam: false }];
const prepared = (s) => { // (as Scene.prepare: from 5 s before a piece that goes on from another)
  const a = s.cut ? s.a : s.a - 5; const u0 = Math.round((s.a - a) * 10); const u1 = Math.round((s.b - a) * 10); const shot = { f0: u0 + 24, f1: u0 + 30, ev: { side: 'away', type: s.goal ? 'goal' : 'miss' } }; const shots = s.goal || s.shot ? [shot] : [];
  return { a, u0, u1, n: u1 + 1 + (s.seam ? 50 : 0), shots, dead: s.dead || [], goal: s.goal ? shot : null, goalF: s.goal ? shot.f1 : Infinity, replays: s.goal ? [{ from: u0 + 2, to: u0 + 44 }] : [], scene: s };
};
const orderOf = (list) => ({ first: () => list[0] || null, after: (p) => list[list.indexOf(p) + 1] || null, skip: (t) => list.find((p) => p.a > t + 1) || null });
function show(over = {}, list = PIECES) {
  const seen = { draws: [], times: [], replays: [], ends: 0, errors: [], works: [] };
  const stage = { warm() {}, draw: (C, u, o) => seen.draws.push({ a: C.scene.a, t: C.a + u / 10, u: u - C.u0, replay: !!o.replay, wipe: null }), wipe: (k) => { if (seen.draws.length) seen.draws[seen.draws.length - 1].wipe = k; } };
  const start = (p, prev) => { const w = { p, prev, left: 12, asked: [], step(ms) { w.asked.push(ms); w.left = ms === Infinity ? 0 : w.left - 1; return w.left > 0 ? null : prepared(p); } }; seen.works.push(w); return w; };
  const run = Broadcast.run({ stage, order: orderOf(list), end: 60, start, speed: () => 1, onTime: (t, quiet) => seen.times.push({ t, quiet }), onReplay: (on) => seen.replays.push(on), onEnd: () => { seen.ends++; }, onError: (e, t) => seen.errors.push({ e, t }), ...over });
  const play = (sec, dt = 1 / 60) => { for (let k = 0; k < Math.round(sec / dt) && !seen.ends; k++) run.frame(dt, 0); };
  const until = (f) => { for (let k = 0; k < 9000 && !f(); k++) run.frame(1 / 60, 0); assert.ok(f()); };
  return { run, seen, stage, play, until, last: () => seen.draws[seen.draws.length - 1] };
}

test('piece after piece, a goal shown again, and the time on the clock only goes on', () => {
  const { seen, play, run } = show(); play(60);
  assert.equal(seen.ends, 1); assert.deepEqual(seen.errors, []);
  assert.deepEqual(seen.draws.map((d) => `${d.a}${d.replay ? 'r' : ''}`).filter((k, i, l) => k !== l[i - 1]), ['10', '16', '30', '30r', '50']);
  for (let i = 1; i < seen.times.length; i++) assert.ok(seen.times[i].t >= seen.times[i - 1].t, `${seen.times[i - 1].t} then ${seen.times[i].t}`);
  for (const { t, quiet } of seen.times) assert.equal(quiet, !(t > 10 && t <= 37) && !(t > 50 && t <= 54), `${t} ${quiet}`); // (aloud in play, quietly over what is left out, nothing in a replay)
  assert.equal(seen.times[seen.times.length - 1].t, 60); assert.deepEqual(seen.replays.filter((on, i, l) => on !== l[i - 1]), [false, true, false]);
  assert.equal(run.over, true); const n = seen.draws.length; run.frame(0.02, 0); assert.equal(seen.draws.length, n, 'nothing after the end');
});

test('a seam: no paper, no pause, and time goes on evenly; a cut: only while the paper covers the picture', () => {
  const { seen, play } = show(); play(60); let seams = 0; let cuts = 0;
  for (let i = 1; i < seen.draws.length; i++) {
    const p = seen.draws[i - 1]; const d = seen.draws[i]; if (p.a === d.a && p.replay === d.replay) continue;
    if (!d.replay && !p.replay && d.a !== 50) { seams++; assert.equal(d.wipe, null); assert.ok(d.t > p.t && d.t - p.t < 0.03, `${p.t} then ${d.t}`); } else { cuts++; assert.equal(d.wipe, Stage.CUT); assert.equal(p.wipe, Stage.CUT, 'the covered picture stands for a frame before the work is done'); }
  }
  assert.equal(seams, 2); assert.equal(cuts, 2); assert.equal(seen.draws[0].wipe, Stage.CUT);
});

test('the next piece is prepared ahead, a few milliseconds a frame, from the one before', () => {
  const { seen, play } = show(); play(60); assert.deepEqual(seen.works.map((w) => w.p.a), [10, 16, 30, 50]);
  for (const w of seen.works) { assert.ok(w.asked.every((ms) => ms <= 16), `${w.p.a}: ${Math.max(...w.asked)} ms at once`); assert.equal(!!w.prev, !w.p.cut); if (w.prev) assert.equal(w.prev.scene, PIECES[PIECES.indexOf(w.p) - 1]); }
  const late = show({}, [{ a: 10, b: 10.6, cut: true, seam: true }, { a: 10.6, b: 20, cut: false, seam: false }]); late.play(12); assert.equal(late.seen.ends, 1); assert.ok(late.seen.works[1].asked.includes(Infinity) || late.seen.works[1].left === 0, 'if it is not ready in time it is finished on the spot');
});

test('lively in the build-up, slower from just before the strike, slow motion when shown again', () => {
  const { seen, play } = show(); play(60); const pace = (a, replay, u0, u1) => { const d = seen.draws.filter((x) => x.a === a && x.replay === replay && x.u >= u0 && x.u <= u1); return (d[d.length - 1].u - d[0].u) / 10 / ((d.length - 1) / 60); };
  assert.ok(Math.abs(pace(16, false, 4, 100) - Broadcast.PLAY) < 0.02, `play ${pace(16, false, 4, 100)}`); assert.ok(Math.abs(pace(30, false, 23, 30) - Broadcast.STRIKE) < 0.03, `strike ${pace(30, false, 23, 30)}`);
  assert.ok(Math.abs(pace(30, true, 24, 32) - 0.3) < 0.03, `again ${pace(30, true, 24, 32)}`); assert.ok(Broadcast.PLAY >= 1.24, 'at least as fast as life for men this large');
});

test('a chosen speed is for open play: near a shot it is given up in time, and a long wait goes by quicker', () => {
  const list = [{ a: 0, b: 30, cut: true, seam: false, dead: [{ from: 100, kick: 180 }] }, { a: 40, b: 60, cut: true, seam: false, shot: true }]; const { seen, play } = show({ speed: () => 4 }, list); play(60); assert.equal(seen.ends, 1);
  const pace = (a, u0, u1) => { const d = seen.draws.filter((x) => x.a === a && x.u >= u0 && x.u <= u1); return (d[d.length - 1].u - d[0].u) / 10 / ((d.length - 1) / 60); };
  assert.ok(Math.abs(pace(0, 30, 95) - 4 * Broadcast.PLAY) < 0.2, `open play ${pace(0, 30, 95)}`); assert.ok(pace(0, 125, 150) > 1.8 * 4 * Broadcast.PLAY, `waiting ${pace(0, 125, 150)}`); assert.ok(Math.abs(pace(40, 23, 30) - Broadcast.STRIKE) < 0.05, `strike ${pace(40, 23, 30)}`); assert.ok(Math.abs(pace(40, 80, 150) - 4 * Broadcast.PLAY) < 0.3, `after it ${pace(40, 80, 150)}`);
});

test('a frame that comes 5 s late moves things on by a tenth of a second at most', () => {
  const { run, play, last } = show(); play(3); const { t } = last(); run.frame(5, 0); assert.ok(last().t - t <= 0.151);
});

test('next: on to the next shot behind the paper, also out of a replay; two taps are one', () => {
  const { run, seen, play, until, last } = show(); play(2); run.next(); run.next(); play(1.6); assert.equal(last().a, 16); until(() => run.replaying && !run.wiping); run.next(); play(1.6);
  assert.equal(last().a, 50); assert.equal(run.replaying, false); play(0.2); run.next(); play(2); assert.equal(seen.ends, 1); assert.equal(seen.times[seen.times.length - 1].t, 60);
});

test('next, asked for while the paper is still opening, comes as soon as it has', () => {
  const { run, play, last } = show({}, [{ a: 10, b: 30, cut: true, seam: false }, { a: 40, b: 60, cut: true, seam: false }, { a: 70, b: 90, cut: true, seam: false }]); play(0.35); assert.ok(run.wiping); run.next(); play(1.8); assert.equal(last().a, 40); play(1); assert.equal(last().a, 40, 'one tap, one scene');
});

test('the paper stays for as long as the page has something on it; the next shot can be asked for meanwhile', () => {
  const list = [{ a: 10, b: 16, cut: true, seam: false }, { a: 30, b: 40, cut: true, seam: false }, { a: 50, b: 60, cut: true, seam: false }]; let busy = false; let asked = 0; const over = { held: () => { asked++; return busy; } };
  const s = show(over, list); s.play(3); busy = true; s.until(() => s.last().a === 30); const { t } = s.last(); s.play(5); assert.equal(s.last().t, t, 'nothing moves under it'); assert.equal(s.last().wipe, Stage.CUT); assert.ok(asked > 200, `${asked}`); assert.equal(s.seen.works.filter((w) => w.p.a === 30).length, 1);
  busy = false; s.play(1.5); assert.ok(s.last().t > t); assert.equal(s.run.wiping, false);
  const two = show(over, list); two.play(3); busy = true; two.until(() => two.last().a === 30); two.play(0.2); two.run.next(); two.play(0.5); assert.equal(two.last().a, 50); assert.equal(two.last().wipe, Stage.CUT); two.run.next(); assert.equal(two.seen.ends, 1, 'no shot is left: the end');
  const when = []; const goal = show({ held: () => { when.push(goal.run.replaying); return false; } }); goal.play(60); assert.ok(goal.seen.replays.includes(true)); assert.ok(when.length > 0); assert.ok(!when.includes(true), 'never between a goal and its replay');
});

test('the time on screen goes back with a replay, and stopping stops everything', () => {
  const { run, seen, play, until } = show(); until(() => run.replaying && !run.wiping); assert.ok(run.t < 34, `${run.t}`); assert.ok(run.live >= 36, `${run.live}`);
  run.stop(); const n = seen.draws.length; const t = seen.times.length; play(3); run.next(); assert.equal(seen.draws.length, n); assert.equal(seen.times.length, t); assert.equal(seen.ends, 0);
});

test('a drawing that fails is reported once, with the time the match had reached', () => {
  const s = show(); s.play(4); s.stage.draw = () => { throw new Error('no picture'); }; s.play(1);
  assert.equal(s.seen.errors.length, 1); assert.equal(s.seen.errors[0].e.message, 'no picture'); assert.ok(s.seen.errors[0].t > 12 && s.seen.errors[0].t < 17, `${s.seen.errors[0].t}`); assert.equal(s.seen.ends, 0);
  const bad = show({ start: () => ({ step() { throw new Error('no scene'); } }) }); bad.play(1); assert.equal(bad.seen.errors.length, 1);
});

test('a match without a single piece just ends', () => { const { seen, play } = show({}, []); play(3); assert.equal(seen.ends, 1); assert.deepEqual(seen.times, [{ t: 60, quiet: true }]); });

test('the two orders: the whole match, or its shots only', () => {
  const scenes = [{ a: 20, b: 30 }, { a: 50, b: 60 }]; const h = Broadcast.highlights(scenes); assert.equal(h.first(), scenes[0]); assert.equal(h.after(scenes[0]), scenes[1]); assert.equal(h.after(scenes[1]), null); assert.equal(h.skip(5, scenes[0]), scenes[1]);
  const film = { first: () => 'first', after: (p) => `after ${p}`, at: (t) => `at ${t}` }; const w = Broadcast.whole(film, scenes); assert.equal(w.first(), 'first'); assert.equal(w.after('x'), 'after x'); assert.equal(w.skip(3), 'at 20'); assert.equal(w.skip(25), 'at 50'); assert.equal(w.skip(55), null);
});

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
const thereThey = (C, u) => { const men = C.men.filter((m) => C.visible(m, u)); assert.ok(men.length > 15, `${men.length} men`); for (const m of men) { C.pose(m, u, 0); assert.ok(m.J.every(Number.isFinite), `${m.name} is nowhere at ${C.a + u / 10}`); } }; // (looked at now and then; it ends up in the game's errors)
const fakeView = (log = []) => ({ Scene, Stage: { CUT: Stage.CUT, create: () => ({ build() {}, resize() {}, warm() {}, wipe() {}, dispose() { log.push('dispose'); }, draw: (C, u, o) => { log.last = { t: C.a + u / 10, replay: !!o.replay }; log.n = (log.n || 0) + 1; if (C !== log.C || log.n % 60 === 0) thereThey(C, u); log.C = C; }, quality: { scale: 2, lower: () => false, best() {} } }) } });
const marked = (g) => logLines(g).filter((l) => /^(⚽|🟨|🟥|🔁|하프타임|경기 종료|추가 시간)/.test(l));
const until = async (g, f, n = 40000) => { for (let k = 0; k < n && !f(); k++) await g.frame(); assert.ok(f(), 'it came to that'); };
const off = async (n) => { const g = createGame(3000 + n, { ...TV, broadcast: false }); g.setSpeed(4); g.Match.start(homeOf(n), awayOf(n)); await until(g, g.finished); return g; };

test('the same match, watched from the stand: the same score, scorers, cards and result, all of it or its shots only', async () => {
  for (const [n, highlights] of [[0, false], [3, false], [3, true]]) {
    const log = []; const g = createGame(3000 + n, { ...TV, highlights }, 0, { View: fakeView(log) }); g.Match.start(homeOf(n), awayOf(n)); g.setSpeed(4); let last = -1; let events = null; const heard = new Set();
    while (!g.finished()) { await g.frame(); const c = parseInt(g.byId['#clock'].textContent, 10); assert.ok(c >= last, `the clock goes back: ${last} ${c}`); last = c; heard.add(g.byId['#clock'].textContent); const { match } = g.Match.debug(); if (match) events = match.events; }
    const was = await off(n); assert.deepEqual(g.errors, []); assert.deepEqual(marked(g), marked(was)); assert.equal(g.byId['#sb-home'].textContent, was.byId['#sb-home'].textContent);
    const goals = events.filter((e) => e.type === 'goal').length; assert.equal(g.sounds.filter((s) => s === 'roar').length, goals, 'every goal is heard once'); assert.ok(g.sounds.filter((s) => s === 'whistle').length > (highlights ? 0 : 1));
    if (!highlights) assert.ok(heard.size > 85, `${heard.size} of the minutes seen`); assert.equal(g.byId['#pitch'].classList.contains('is-tv'), true, 'the last picture stays behind the result'); assert.equal(g.waiting(), 0, 'nothing keeps running');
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

test('the device is kept from going dark from the kick-off to the result, or until the match is left', async () => {
  const g = createGame(3003, { ...TV, highlights: true }, 0, { View: fakeView() }); g.Match.start(homeOf(3), awayOf(3)); assert.deepEqual(g.awake, ['on']);
  g.byId['#skip'].handlers.click(); await until(g, g.finished); assert.deepEqual(g.awake, ['on', 'off']);
  g.Match.start(homeOf(3), awayOf(3)); await g.frame(); assert.equal(g.awake.at(-1), 'on'); g.byId['#exit'].handlers.click(); assert.equal(g.awake.at(-1), 'off');
});

test('after the whistle every goal can be seen once more, and the result is there again as it was', async () => {
  for (const over of [TV, { ...TV, broadcast: false }]) {
    const log = []; const g = createGame(3003, over, 0, { View: fakeView(log) }); g.setSpeed(4); g.Match.start(homeOf(3), awayOf(3)); g.byId['#skip'].handlers.click(); await until(g, g.finished);
    const goals = logLines(g).filter((l) => l.startsWith('⚽')).length; const final = [g.byId['#sb-home'].textContent, g.byId['#sb-away'].textContent, g.byId['#clock'].textContent]; const lines = logLines(g).length; const roars = g.sounds.filter((s) => s === 'roar').length;
    assert.ok(goals > 0); assert.equal(g.byId['#res-goals'].hidden, false);
    const watch = async () => { const seen = new Set(); const scores = new Set(); let again = 0; g.byId['#res-goals'].handlers.click(); assert.equal(g.finished(), false); assert.equal(g.awake.at(-1), 'on'); while (!g.finished()) { await g.frame(); const { tv } = g.Match.debug(); if (tv && tv.C && tv.C.goal) seen.add(tv.C.goal.ev); if (tv && tv.replaying) again++; scores.add(`${g.byId['#sb-home'].textContent}${g.byId['#sb-away'].textContent}`); } return { seen, scores, again }; };
    const first = await watch(); assert.equal(first.seen.size, goals); assert.equal(first.scores.size, goals + 1, 'the score goes up with each'); assert.ok(first.again > 20, 'each once more from behind'); assert.equal(g.sounds.filter((s) => s === 'roar').length, roars + goals);
    assert.deepEqual([g.byId['#sb-home'].textContent, g.byId['#sb-away'].textContent, g.byId['#clock'].textContent], final); assert.equal(logLines(g).length, lines, 'nothing is written twice'); assert.equal(g.awake.at(-1), 'off'); assert.equal(g.waiting(), 0); assert.deepEqual(g.errors, []);
    g.byId['#res-goals'].handlers.click(); for (let i = 0; i < 40; i++) await g.frame(); g.byId['#skip'].handlers.click(); assert.ok(g.finished(), 'back to the result half-way'); await g.frame(); assert.equal(g.waiting(), 0);
    g.byId['#res-goals'].handlers.click(); for (let i = 0; i < 40; i++) await g.frame(); g.byId['#exit'].handlers.click(); await g.frame(); assert.equal(g.waiting(), 0); assert.equal(g.byId['#match'].hidden, true);
  }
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

test('next shot, and speeds of its own: 1x to begin with, the choice kept; the usual screen has its own', async () => {
  const g = createGame(3000, TV, 0, { View: fakeView() }); g.setSpeed(4); const on = () => [1, 2, 4].filter((v) => g.speedOn(v)); assert.deepEqual(on(), [4]); g.Match.start(homeOf(0), awayOf(0)); assert.deepEqual(on(), [1]);
  await until(g, () => g.Match.debug().tv && g.Match.debug().tv.t > 6); const t = () => g.Match.debug().tv.t; const pace = async () => { const a = t(); for (let k = 0; k < 20; k++) await g.frame(); return (t() - a) / (20 * 0.033); }; const one = await pace(); g.setSpeed(2); assert.deepEqual(on(), [2]); const two = await pace(); assert.ok(Math.abs(one - Broadcast.PLAY) < 0.1 && Math.abs(two - 2 * Broadcast.PLAY) < 0.2, `${one} ${two}`);
  const a = t(); assert.equal(g.byId['#tv-next'].hidden, false); g.byId['#tv-next'].handlers.click(); for (let k = 0; k < 45; k++) await g.frame(); assert.ok(t() > a + 5); g.byId['#back'].handlers.click(); assert.equal(g.byId['#tv-next'].hidden, true); assert.deepEqual(on(), [4]);
});

test('half-time: the score and the numbers so far stand on the paper for a while, or until a tap; not on the way to a shot', async () => {
  const start = (highlights) => { const g = createGame(3000, { ...TV, highlights }, 0, { View: fakeView() }); g.Match.start(homeOf(0), awayOf(0)); g.setSpeed(4); return g; }; const sheet = (g) => g.byId['#tv-half'].classList.contains('is-on'); const past = (g) => parseInt(g.byId['#clock'].textContent, 10) > 46;
  const g = start(false); await until(g, () => sheet(g)); const { events } = g.Match.debug().match; const first = events.slice(0, events.findIndex((e) => e.type === 'half')); const count = (side, ...types) => String(first.filter((e) => e.side === side && types.includes(e.type)).length);
  assert.ok(g.Match.debug().tv.wiping); assert.equal(g.byId['#half-score'].children[1].textContent, `${count('home', 'goal')} : ${count('away', 'goal')}`); const rows = g.byId['#half-stats'].children.map((tr) => tr.children.map((c) => c.textContent)); const row = (name) => rows.find((r) => r[1].startsWith(name));
  assert.equal(rows.length, 5); assert.deepEqual([row('슈팅')[0], row('슈팅')[2]], ['home', 'away'].map((s) => `${count(s, 'goal', 'save', 'miss')} (${count(s, 'goal', 'save')})`)); assert.deepEqual([row('코너킥')[0], row('코너킥')[2]], [count('home', 'corner'), count('away', 'corner')]); assert.equal(parseInt(row('점유율')[0], 10) + parseInt(row('점유율')[2], 10), 100);
  let n = 0; while (sheet(g) && n < 999) { await g.frame(); n++; } assert.ok(n * 33 > 1500 && n * 33 < 4000, `${n * 33} ms at 4x`); await until(g, () => past(g)); assert.equal(sheet(g), false); assert.deepEqual(g.errors, []);
  const tap = start(true); await until(tap, () => sheet(tap)); tap.byId['#half-on'].handlers.click(); await tap.frame(); assert.equal(sheet(tap), false); await until(tap, () => past(tap));
  const next = start(true); let seen = false; while (!past(next)) { next.byId['#tv-next'].handlers.click(); for (let k = 0; k < 25; k++) { await next.frame(); seen = seen || sheet(next); } } assert.equal(seen, false);
});

test('the log opens over the picture and closes again, and is as it was in the usual screen', async () => {
  const g = createGame(3000, TV, 0, { View: fakeView() }); g.Match.start(homeOf(0), awayOf(0)); const open = () => g.byId['.feed'].classList.contains('is-open'); assert.equal(g.byId['#match'].classList.contains('is-tv'), true); assert.equal(g.byId['#tv-log'].hidden, false); assert.equal(open(), false);
  g.byId['#tv-log'].handlers.click(); assert.equal(open(), true); assert.equal(g.byId['#tv-log'].attrs['aria-expanded'], 'true'); g.byId['#tv-log'].handlers.click(); assert.equal(open(), false); g.byId['#tv-log'].handlers.click();
  g.byId['#back'].handlers.click(); assert.equal(open(), false); assert.equal(g.byId['#match'].classList.contains('is-tv'), false); assert.equal(g.byId['#tv-log'].hidden, true);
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

const optionsOf = (store) => { const win = {}; new Function('window', 'localStorage', fs.readFileSync(path.join(__dirname, '../js/options.js'), 'utf8'))(win, { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } }); return win.Options; };
test('the switches are in the settings: the broadcast view is on, its highlights and numbers are off until chosen', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'); for (const o of ['broadcast', 'highlights', 'meter']) assert.match(html, new RegExp(`data-opt="${o}"`));
  const o = optionsOf({}); assert.equal(o.get('broadcast'), true); for (const k of ['highlights', 'meter']) assert.equal(o.get(k), false); assert.equal(o.get('tvSpeed'), 1);
});

test('the broadcast view comes on where options were saved before it was the default; whoever turns it off now keeps it off', () => {
  const saved = (v) => ({ 'mdc-options-v1': JSON.stringify(v) });
  const o = optionsOf(saved({ v: 2, engine2: false, broadcast: false, sound: false, highlights: true, tvSpeed: 2 })); assert.equal(o.get('broadcast'), true); assert.equal(o.get('engine2'), false); assert.equal(o.get('sound'), false); assert.equal(o.get('highlights'), true); assert.equal(o.get('tvSpeed'), 2);
  const first = optionsOf(saved({ engine2: false, broadcast: false })); assert.equal(first.get('broadcast'), true); assert.equal(first.get('engine2'), true);
  const store = {}; optionsOf(store).set('broadcast', false); assert.equal(optionsOf(store).get('broadcast'), false); optionsOf(store).set('sound', false); assert.equal(optionsOf(store).get('broadcast'), false);
});
