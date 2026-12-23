// Playback tests: runs js/match.js headless (stub DOM, fake clock, seeded Math.random)
// through whole matches and checks that what is drawn stays physically sane.
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Sim = require('../js/sim.js');
const Engine = require('../js/engine.js');
const E2 = {
  World: require('../js/e2-world.js'),
  Track: require('../js/e2-track.js'),
  Rules: require('../js/e2-rules.js'),
  Brain: require('../js/e2-brain.js'),
  Label: require('../js/e2-label.js'),
  Play: require('../js/e2-play.js'),
  Referee: require('../js/e2-referee.js'),
  Setpiece: require('../js/e2-setpiece.js'),
  Squad: require('../js/e2-squad.js'),
  Player: require('../js/e2-player.js'),
};

const Flags = require('../js/flags.js');
const SRC = fs.readFileSync(path.join(__dirname, '../js/match.js'), 'utf8');
const FRAME_MS = 33;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stubElement() {
  const cls = new Set();
  return {
    children: [], style: {}, dataset: {}, hidden: false, textContent: '', handlers: {},
    classList: {
      add: (...c) => c.forEach((x) => cls.add(x)),
      remove: (...c) => c.forEach((x) => cls.delete(x)),
      toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)),
      contains: (c) => cls.has(c),
    },
    set className(v) { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => cls.add(x)); },
    get className() { return [...cls].join(' '); },
    set innerHTML(v) { if (v === '') this.children.length = 0; },
    get innerHTML() { return ''; },
    set outerHTML(v) { this.replacedWith = v; /* replaced in place */ },
    append(...n) { this.children.push(...n); },
    prepend(...n) { this.children.unshift(...n); },
    querySelector() { return this.child || (this.child = stubElement()); },
    addEventListener(type, fn) { this.handlers[type] = fn; },
    setAttribute() {}, focus() {}, remove() {},
    get offsetWidth() { return 1; },
    clientWidth: 1155,
  };
}

// A fresh copy of the match screen with its own clock, DOM and random stream.
// options: extra Options values (e.g. { engine2: true } plays the match with Engine 2).
// perfStep: performance.now() moves on this many ms with every call (a slow device: computation is costly).
function createGame(seed, options = {}, perfStep = 0) {
  const clock = { now: 0, raf: [], timeouts: [] };
  const byId = {};
  const speedButtons = [1, 2, 4].map((s) => { const b = stubElement(); b.dataset.speed = String(s); return b; });
  const errors = [];
  const stored = {};
  const win = { addEventListener() {}, scrollTo() {}, localStorage: { getItem: (k) => (k in stored ? stored[k] : null), setItem: (k, v) => { stored[k] = String(v); } } };
  const doc = {
    body: stubElement(),
    querySelector: (s) => byId[s] || (byId[s] = stubElement()),
    querySelectorAll: (s) => (s === '[data-speed]' ? speedButtons : []),
    createElement: () => stubElement(),
  };
  const math = Object.create(Math);
  math.random = mulberry32(seed);
  const silent = new Proxy({}, { get: (_, k) => (k === 'isEnabled' ? () => false : () => {}) });
  const env = {
    window: win,
    document: doc,
    Math: math,
    performance: { now: () => (clock.perf = (clock.perf || 0) + perfStep) + clock.now },
    requestAnimationFrame: (cb) => { clock.raf.push(cb); return 0; },
    setTimeout: (cb, ms) => { clock.timeouts.push({ at: clock.now + (ms || 0), cb }); return 0; },
    clearTimeout: () => {},
    console: { error: (...a) => errors.push(a), log() {}, warn() {} },
    Sound: silent,
    Options: { get: (k) => (k in options ? options[k] : k === 'stamina'), set() {} },
    Photos: { html: (p) => `<span class="photo" data-id="${p && p.id}"></span>` },
    PLAYER_BY_ID: global.PLAYER_BY_ID,
    Shape: require('../js/shape.js'),
    Sim,
    Engine,
    E2,
    Track: E2.Track,
    Flags,
  };
  new Function(...Object.keys(env), SRC)(...Object.values(env));

  const yieldToPromises = () => new Promise((r) => setImmediate(r));
  async function frame() {
    clock.now += FRAME_MS;
    const due = clock.timeouts.filter((t) => t.at <= clock.now);
    clock.timeouts = clock.timeouts.filter((t) => t.at > clock.now);
    due.forEach((t) => t.cb());
    const q = clock.raf;
    clock.raf = [];
    q.forEach((cb) => cb(clock.now));
    await yieldToPromises();
    await yieldToPromises();
  }
  return {
    Match: win.Match, frame, errors, byId,
    flags: () => Flags.list(win.localStorage), win,
    setSpeed: (s) => speedButtons.find((b) => b.dataset.speed === String(s)).handlers.click(),
    finished: () => byId['#result'] && byId['#result'].hidden === false,
  };
}

const P = global.PLAYERS;
function team(name, formation, offset, tactic) {
  const pool = { GK: [], DEF: [], MID: [], FWD: [] };
  P.forEach((p) => pool[p.pos].push(p));
  const used = { GK: offset, DEF: offset * 4, MID: offset * 4, FWD: offset * 3 };
  const next = (role) => pool[role][used[role]++ % pool[role].length];
  return {
    name, tactic,
    lineup: global.FORMATIONS[formation].map((slot) => ({ player: next(slot.role), slot })),
    bench: ['DEF', 'DEF', 'MID', 'MID', 'FWD'].map(next),
  };
}

const FORMS = Object.keys(global.FORMATIONS);
const TACTICS = [
  { mentality: 'attacking', style: 'direct', press: 'high' },
  { mentality: 'balanced', style: 'counter', press: 'mid' },
  { mentality: 'defensive', style: 'possession', press: 'low' },
];
const finite = (p) => Number.isFinite(p.x) && Number.isFinite(p.y);

const offsideMargins = [];
const corners = { n: 0, wrongSide: [] };

// Plays one whole match and returns everything that looked wrong on the way.
async function playMatch(n, speed) {
  const game = createGame(1000 + n);
  game.setSpeed(speed);
  game.Match.start(
    team('Home', FORMS[n % FORMS.length], n, TACTICS[n % 3]),
    team('Away', FORMS[(n * 3 + 1) % FORMS.length], n + 7, TACTICS[(n + 1) % 3]),
  );
  const { ball, agents, live } = game.Match.debug();
  const problems = [];
  let flags = 0;
  let frames = 0;
  let outY = null; // where the ball last went out over a byline
  let inCorner = false;
  const limit = (20 * 60 * 1000) / FRAME_MS; // 20 minutes of real time is far more than any match needs
  while (!game.finished() && frames < limit && problems.length < 5) {
    await game.frame();
    frames++;
    // every offside flag: how far beyond the last defender the runner was when the ball was played
    if (live.offside && live.offside.n > flags) { flags = live.offside.n; offsideMargins.push(live.offside.margin); }
    // a corner is taken from the side of the goal the ball went out on
    // (at 4x a frame is a third of a second: the ball may go out and the corner be set up in one frame,
    // so the last sighting of a loose ball near a byline counts)
    if ((ball.p.x < 8 || ball.p.x > 97) && ball.mode !== 'held' && !live.setPiece && finite(ball.p)) outY = ball.p.y;
    const corner = live.setPiece && live.setPiece.type === 'corner';
    if (corner && !inCorner && outY !== null) {
      corners.n++;
      if ((outY < 34) !== (ball.p.y < 34)) corners.wrongSide.push(`frame ${frames}: out at y ${outY.toFixed(1)}, corner at y ${ball.p.y.toFixed(1)}`);
    }
    inCorner = corner;
    if (!finite(ball.p) || !Number.isFinite(ball.h)) problems.push(`ball position is not a number (frame ${frames})`);
    Object.values(agents).forEach((o) => {
      if (!o.gone && !finite(o.p)) problems.push(`${o.key} position is not a number (frame ${frames})`);
    });
    if (ball.mode === 'held' && ball.holder && finite(ball.p)) {
      const o = agents[ball.holder];
      const d = Math.hypot(ball.p.x - o.p.x, ball.p.y - o.p.y);
      if (d > 4.5) problems.push(`ball jumped ${d.toFixed(1)} m to ${ball.holder} (frame ${frames})`);
    }
  }
  return { finished: game.finished(), problems, errors: game.errors };
}

for (const [n, speed] of [[0, 4], [1, 2], [2, 4], [3, 4], [4, 1], [5, 4], [6, 4], [7, 4], [8, 4], [9, 4]]) {
  test(`playback ${n} (${speed}x) reaches full time with the ball always in sight`, async () => {
    const r = await playMatch(n, speed);
    assert.deepEqual(r.errors, [], 'no playback errors');
    assert.deepEqual(r.problems, []);
    assert.ok(r.finished, 'the match reaches the result screen');
  });
}

test('offside is given against a player who really is beyond the last defender', () => {
  const beyond = offsideMargins.filter((m) => m > 0).length;
  assert.ok(offsideMargins.length >= 5, `offside flags seen in the matches above: ${offsideMargins.length}`);
  assert.ok(beyond / offsideMargins.length >= 0.9, `${beyond} of ${offsideMargins.length} flagged runners were in an offside position`);
});

test('corners are taken on the side the ball went out', () => {
  assert.ok(corners.n >= 10, `corners seen in the matches above: ${corners.n}`);
  assert.deepEqual(corners.wrongSide, []);
});

test('skipping jumps straight to the result', async () => {
  const game = createGame(77);
  game.Match.start(team('Home', '4-3-3', 1, TACTICS[0]), team('Away', '4-4-2', 9, TACTICS[1]));
  for (let i = 0; i < 90; i++) await game.frame();
  game.byId['#skip'].handlers.click();
  for (let i = 0; i < 200 && !game.finished(); i++) await game.frame();
  assert.ok(game.finished());
  assert.deepEqual(game.errors, []);
});

// ---------- Engine 2: playback from the position track ----------
const E2_OPT = { engine2: true };
const homeOf = (n) => team('Home', FORMS[n % FORMS.length], n, TACTICS[n % 3]);
const awayOf = (n) => team('Away', FORMS[(n * 3 + 1) % FORMS.length], n + 7, TACTICS[(n + 1) % 3]);
const logLines = (game) => game.byId['#log'].children.map((li) => li.children[1].textContent);

// Plays one Engine 2 match frame by frame; `each` sees the game after every frame.
async function playE2(n, speed, each) {
  const game = createGame(2000 + n, E2_OPT);
  game.setSpeed(speed);
  game.Match.start(homeOf(n), awayOf(n));
  const dbg = game.Match.debug();
  const problems = [];
  let frames = 0;
  const limit = (20 * 60 * 1000) / FRAME_MS;
  while (!game.finished() && frames < limit && problems.length < 5) {
    await game.frame();
    frames++;
    const { ball, agents } = dbg;
    if (!finite(ball.p) || !Number.isFinite(ball.h)) problems.push(`ball position is not a number (frame ${frames})`);
    Object.values(agents).forEach((o) => {
      if (!o.gone && !finite(o.p)) problems.push(`${o.key} position is not a number (frame ${frames})`);
    });
    if (ball.mode === 'held' && ball.holder && finite(ball.p)) {
      const o = agents[ball.holder];
      const d = Math.hypot(ball.p.x - o.p.x, ball.p.y - o.p.y);
      if (d > 4.5) problems.push(`ball jumped ${d.toFixed(1)} m to ${ball.holder} (frame ${frames})`);
    }
    if (each) each(game, frames, problems);
  }
  return { game, finished: game.finished(), problems, errors: game.errors, frames };
}

for (const [n, speed] of [[0, 4], [1, 4], [2, 2], [3, 4], [4, 4], [5, 4]]) {
  test(`engine 2 playback ${n} (${speed}x) reaches full time with the ball always in sight`, async () => {
    const r = await playE2(n, speed);
    assert.equal(r.game.Match.debug().engine, 'e2');
    assert.deepEqual(r.errors, [], 'no playback errors');
    assert.deepEqual(r.problems, []);
    assert.ok(r.finished, 'the match reaches the result screen');
    assert.match(logLines(r.game)[0], /^경기 종료 \d+ : \d+$/);
  });
}

test('engine 2: the clock and the score on screen follow the events', async () => {
  let player = null;
  let maxPump = 0;
  const seen = { goals: 0, early: [] };
  const r = await playE2(0, 4, (game, frame, problems) => { // (match 1 is goalless since the Task 11 fix round 2)
    const d = game.Match.debug();
    if (!d.player) return; // the result screen is up
    player = d.player;
    const t = player.t;
    maxPump = Math.max(maxPump, player.stats.maxPumpMs);
    // the engine stays ahead of playback
    if (!player.match.done && player.match.t < t) problems.push(`playback at ${t} ran past the engine at ${player.match.t}`);
    const due = player.match.events.filter((e) => e.t <= t);
    const score = { home: 0, away: 0 };
    due.filter((e) => e.type === 'goal').forEach((e) => { score[e.side]++; });
    seen.goals = score.home + score.away;
    const sb = [game.byId['#sb-home'].textContent, game.byId['#sb-away'].textContent].map(Number);
    if (sb[0] !== score.home || sb[1] !== score.away) problems.push(`score ${sb} at ${t}s, events say ${score.home}-${score.away}`);
    const c = player.match.minuteAt(t);
    const want = (c.plus ? `${c.minute}+${c.plus}` : String(c.minute)) + "'";
    if (game.byId['#clock'].textContent !== want) problems.push(`clock ${game.byId['#clock'].textContent} at ${t}s, want ${want}`);
    // nothing is announced before it happens
    if (player.announced > due.length) seen.early.push(`${player.announced} announced, ${due.length} due at ${t}s`);
  });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(seen.early, []);
  assert.ok(r.finished);
  assert.ok(seen.goals > 0, 'the match had goals to check');
  const res = r.game.byId['#res-score'];
  assert.ok(res.children.some((c) => c.textContent === `${r.game.byId['#sb-home'].textContent} : ${r.game.byId['#sb-away'].textContent}`), 'result screen shows the final score');
  assert.equal(logLines(r.game).filter((l) => l.startsWith('⚽ 골!')).length, seen.goals, 'one log line per goal');
  assert.ok(player.match === null && player.track === null, 'the finished match lets go of the engine and its track');
});

test('engine 2: computing ahead never takes more than the frame budget', () => {
  // a clock that moves 1 ms with every look at it: the pump must stop at 8 ms
  let now = 0;
  const p = E2.Player.create({
    Engine, Track: E2.Track, home: homeOf(2).lineup, away: awayOf(2).lineup, seed: 5,
    now: () => (now += 1),
  });
  p.pump();
  assert.ok(p.stats.maxPumpMs <= 8 + 1, `pump took ${p.stats.maxPumpMs} ms`);
  assert.ok(p.match.t > 0 && p.match.t < 6, `computed ${p.match.t}s in one budget`);
  // with time to spare it gets about 6 s ahead and stops there
  const q = E2.Player.create({ Engine, Track: E2.Track, home: homeOf(2).lineup, away: awayOf(2).lineup, seed: 5, now: () => 0 });
  q.pump();
  assert.ok(Math.abs(q.match.t - 6) <= 0.1 + 1e-9, `ahead to ${q.match.t}`);
  q.play(100); // playback cannot run past what has been computed
  assert.equal(q.t, q.match.t);
  q.pump();
  assert.ok(Math.abs(q.match.t - (q.t + 6)) <= 0.1 + 1e-9);
});

test('engine 2: skipping computes the rest over several frames, then shows the result', async () => {
  // a clock that moves 1 ms with every look: each frame's skip work stops at its budget
  const game = createGame(78, E2_OPT, 1);
  game.Match.start(homeOf(3), awayOf(3));
  for (let i = 0; i < 90; i++) await game.frame();
  const player = game.Match.debug().player;
  const match = player.match;
  assert.ok(player && !match.done);
  const calls = [];
  const advance = match.advance;
  match.advance = (until) => { calls.push({ from: match.t, until }); return advance.call(match, until); };
  const remaining = 20 * 60 - match.t; // (about: a match is 20 minutes of sim time and more)
  game.byId['#skip'].handlers.click();
  assert.equal(game.byId['#skip'].disabled, true, 'the button is off while computing');
  assert.match(game.byId['#skip'].textContent, /계산 중/);
  assert.ok(!game.finished(), 'nothing is computed in the click itself');
  let frames = 0;
  let busy = 0; // frames that computed
  while (!game.finished() && frames < 400) {
    const n = calls.length;
    await game.frame();
    frames++;
    if (calls.length > n) busy++;
  }
  assert.ok(game.finished());
  assert.deepEqual(game.errors, []);
  assert.ok(busy >= 5, `the rest of the match was computed in ${busy} frames`);
  assert.ok(calls.every((c) => Number.isFinite(c.until)), 'no advance(Infinity)');
  const most = Math.max(...calls.map((c) => c.until - c.from));
  assert.ok(most <= E2.Player.SKIP_STEP_S + 1e-9 && most < remaining / 10, `one advance call did ${most} s of ${remaining} s`);
  const lines = logLines(game);
  assert.match(lines[0], /^경기 종료 \d+ : \d+$/);
  const [h, a] = lines[0].match(/(\d+) : (\d+)/).slice(1).map(Number);
  assert.deepEqual([+game.byId['#sb-home'].textContent, +game.byId['#sb-away'].textContent], [h, a]);
  assert.ok(player.match === null && player.track === null);
  // the next match starts with the button back
  game.Match.start(homeOf(4), awayOf(4));
  assert.equal(game.byId['#skip'].disabled, false);
  assert.match(game.byId['#skip'].textContent, /결과 보기/);
});

test('engine 2: leaving or replaying mid-skip stops the computation', async () => {
  for (const how of ['leave', 'replay']) {
    const game = createGame(81, E2_OPT, 1);
    game.Match.start(homeOf(2), awayOf(2));
    for (let i = 0; i < 30; i++) await game.frame();
    const old = game.Match.debug().player;
    const match = old.match;
    let calls = 0;
    const advance = match.advance;
    match.advance = (...a) => { calls++; return advance.apply(match, a); };
    game.byId['#skip'].handlers.click();
    for (let i = 0; i < 3; i++) await game.frame();
    assert.ok(calls > 0 && !match.done, `${how}: the skip is under way`);
    if (how === 'leave') game.byId['#back'].handlers.click();
    else game.Match.start(homeOf(6), awayOf(6));
    calls = 0;
    for (let i = 0; i < 40; i++) await game.frame();
    assert.equal(calls, 0, `${how}: the skipped match is not advanced any more`);
    assert.ok(old.match === null && old.track === null, `${how}: it let go of its match`);
    assert.ok(!game.finished(), `${how}: no result screen for the dropped match`);
    if (how === 'replay') {
      const d = game.Match.debug();
      assert.ok(d.player && d.player !== old && d.player.t > 0, 'the new match plays');
      assert.equal(game.byId['#skip'].disabled, false);
    }
    assert.deepEqual(game.errors, []);
  }
});

test('leaving or replaying mid-match stops the old engine', async () => {
  const game = createGame(79, E2_OPT);
  game.setSpeed(4);
  game.Match.start(homeOf(4), awayOf(4));
  let d = game.Match.debug();
  while (d.player.t < 30) await game.frame();
  const old = d.player;
  const oldMatch = old.match;
  const oldTrack = old.track;
  let calls = 0;
  const advance = oldMatch.advance;
  oldMatch.advance = (...a) => { calls++; return advance.apply(oldMatch, a); };
  for (let i = 0; i < 5; i++) await game.frame();
  assert.ok(calls > 0, 'the spy sees the engine being advanced');
  // replay
  calls = 0;
  game.Match.start(homeOf(5), awayOf(5));
  for (let i = 0; i < 60; i++) await game.frame();
  assert.equal(calls, 0, 'the old match is not advanced any more');
  d = game.Match.debug();
  assert.notEqual(d.track, oldTrack);
  assert.notEqual(d.match, oldMatch);
  assert.ok(old.match === null && old.track === null, 'the old player let go of its match and track');
  // leave
  const cur = d.player;
  const curMatch = cur.match;
  let calls2 = 0;
  const adv2 = curMatch.advance;
  curMatch.advance = (...a) => { calls2++; return adv2.apply(curMatch, a); };
  game.byId['#back'].handlers.click();
  for (let i = 0; i < 30; i++) await game.frame();
  assert.equal(calls2, 0, 'leaving stops the engine');
  d = game.Match.debug();
  assert.equal(d.player, null);
  assert.equal(d.track, null);
  assert.ok(cur.match === null && cur.track === null);
  assert.deepEqual(game.errors, []);
});

// The first game seed from `from` (at most n of them) whose Engine 2 match, teams 5, has a red card
// and at least two substitutions: worked out on the match the game starts (run straight to the end),
// so any change to the engine finds its own seed instead of breaking a hardcoded one.
async function seedWithRed(from, n) {
  for (let s = from; s < from + n; s++) {
    const g = createGame(s, E2_OPT);
    g.Match.start(homeOf(5), awayOf(5));
    await g.frame();
    const m = g.Match.debug().player.match;
    m.advance(Infinity);
    const red = m.events.some((e) => e.type === 'foul' && (e.card === 'red' || e.card === 'second-yellow'));
    if (red && m.events.filter((e) => e.type === 'sub').length >= 2) return s;
  }
  return -1;
}

test('engine 2: a sent-off player walks off and disappears, a substitute takes over his token', async () => {
  // the first seed from 3000 with a red card and substitutions (about one match in 15 has a red)
  const seed = await seedWithRed(3000, 300);
  assert.ok(seed >= 0, 'no match with a sending-off in 300 seeds');
  const game = createGame(seed, E2_OPT);
  game.setSpeed(4);
  game.Match.start(homeOf(5), awayOf(5));
  const d = game.Match.debug();
  const { agents } = d;
  const seen = { red: null, leaving: false, hidden: false, subs: [] };
  let checked = 0;
  for (let f = 0; f < 6000 && !game.finished(); f++) {
    const p = game.Match.debug().player;
    const before = p ? p.announced : 0;
    await game.frame();
    if (!p || !p.match) continue;
    for (let k = before; k < p.announced; k++) {
      const ev = p.match.events[k];
      if (ev.type === 'foul' && (ev.card === 'red' || ev.card === 'second-yellow') && !seen.red) seen.red = { o: agents[`${ev.side}-${ev.by}`], t: ev.t };
      if (ev.type === 'sub') seen.subs.push({ o: agents[`${ev.side}-${ev.i}`], ev });
    }
    if (seen.red) {
      const o = seen.red.o;
      if (o.el.classList.contains('is-off-pitch') && !o.el.hidden) seen.leaving = true;
      if (o.el.hidden) {
        assert.ok(seen.leaving, 'he is seen walking off before he disappears');
        seen.hidden = true;
      }
    }
    // a substitute's token shows him from the moment the change is announced
    for (; checked < seen.subs.length; checked++) {
      const { o, ev } = seen.subs[checked];
      const inP = global.PLAYER_BY_ID[ev.in];
      const node = o.el.querySelector('em');
      assert.equal(node.textContent, inP.short, 'the name on the token');
      assert.match(o.el.querySelector('.photo').replacedWith, new RegExp(`data-id="${inP.id}"`), 'the photo on the token');
      assert.equal(o.since, ev.minute + (ev.plus || 0));
    }
  }
  assert.ok(game.finished());
  assert.ok(seen.red, 'the match had a sending-off');
  assert.ok(seen.leaving && seen.hidden, `sent-off token: leaving ${seen.leaving}, hidden ${seen.hidden}`);
  assert.ok(!seen.red.o.el.hidden || seen.red.o.gone, 'a hidden token is out of play');
  assert.ok(seen.subs.length >= 2, `substitutions seen: ${seen.subs.length}`);
  assert.deepEqual(game.errors, []);
});

test('engine 2: playback and its clock hold while the engine is behind', async () => {
  // a clock that jumps 20 ms with every look: the pump gets one 0.3 s step per frame, less than 4x plays
  const game = createGame(80, E2_OPT, 20);
  game.setSpeed(4);
  game.Match.start(homeOf(1), awayOf(1));
  let held = 0;
  for (let i = 0; i < 200; i++) {
    const p = game.Match.debug().player;
    const t0 = p.t;
    const s0 = game.Match.debug().simTime();
    await game.frame();
    // what was played is exactly what the banner/net clock moved on by
    assert.ok(Math.abs((game.Match.debug().simTime() - s0) - (p.t - t0)) < 1e-9, `frame ${i}`);
    assert.ok(p.t <= p.match.t);
    if (p.t - t0 < 0.32) held++; // (4x wants 0.33 s a frame)
  }
  assert.ok(held > 100, `frames where playback was held back by computation: ${held}`);
});

// ---------- Settings toggle and shipping ----------
test('engine2 off uses the old engine, on uses engine 2', () => {
  const off = createGame(11, { engine2: false });
  off.Match.start(homeOf(0), awayOf(0));
  assert.equal(off.Match.debug().engine, 'sim');
  const on = createGame(11, { engine2: true });
  on.Match.start(homeOf(0), awayOf(0));
  assert.equal(on.Match.debug().engine, 'e2');
});

// Loads js/options.js against a fake localStorage and returns its Options.
function loadOptions(store) {
  const vm = require('vm');
  const src = fs.readFileSync(path.join(__dirname, '../js/options.js'), 'utf8');
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  const ctx = { localStorage, JSON };
  ctx.window = ctx;
  vm.runInNewContext(src, ctx);
  return ctx.Options;
}

test('engine 2 is on by default, also for players who saved options before it was', () => {
  assert.equal(loadOptions({}).get('engine2'), true);
  // saved by an older version: engine2 false was only the old default, the other choices stay
  const old = loadOptions({ 'mdc-options-v1': JSON.stringify({ stamina: true, sound: false, engine2: false }) });
  assert.equal(old.get('engine2'), true);
  assert.equal(old.get('sound'), false);
  assert.equal(old.get('stamina'), true);
  // a player who turns it off now keeps it off
  const store = {};
  loadOptions(store).set('engine2', false);
  assert.equal(loadOptions(store).get('engine2'), false);
});

test('every script in index.html exists and is cached by the service worker', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const shell = sw.slice(sw.indexOf('const SHELL'), sw.indexOf('];', sw.indexOf('const SHELL')));
  const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(srcs.length > 10);
  for (const s of srcs) {
    assert.ok(fs.existsSync(path.join(root, s)), `${s} exists`);
    assert.ok(shell.includes(`'${s}'`), `${s} is in sw.js SHELL`);
  }
  for (const f of fs.readdirSync(path.join(root, 'js'))) assert.ok(srcs.includes(`js/${f}`), `js/${f} is loaded by index.html`);
});

test('opened from the home screen, the strip behind the status bar is our own solid paper', () => {
  // iPadOS 26 and later lay a haze over the top of a home-screen app unless they find a fixed, opaque element
  // there to take the colour from. WebKit (LocalFrameView::fixedContainerEdges) looks 4 px below the top, and
  // it has to be a real element (a ::before counts as its parent), more than 10 px high.
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const html = read('index.html');
  const css = read('style.css');
  const meta = (name) => new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(html)[1];
  const paper = /--paper:\s*(#[0-9a-f]{6})/i.exec(css)[1];
  assert.equal(meta('apple-mobile-web-app-status-bar-style'), 'default');
  assert.equal(meta('theme-color'), paper);
  assert.equal(JSON.parse(read('manifest.webmanifest')).theme_color, paper);
  assert.match(html, /<body>\s*<div class="top-strip" aria-hidden="true"><\/div>/, 'a real element, directly in the page');
  const strip = /\n\.top-strip\s*\{([^}]*)\}/.exec(css)[1];
  for (const rule of [/position:\s*fixed/, /top:\s*0/, /left:\s*0/, /right:\s*0/, /height:\s*env\(safe-area-inset-top/, /background:\s*var\(--paper\)/]) assert.match(strip, rule);
  const least = /@media \(display-mode: standalone\)\s*\{\s*\.top-strip\s*\{\s*height:\s*max\((\d+)px, env\(safe-area-inset-top/.exec(css);
  assert.ok(least && +least[1] > 10, 'high enough even when the inset is reported as 0');
});

test('the settings list has the engine 2 switch', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(html, /data-opt="engine2"/);
});

test('flagging a moment keeps the seed, the time on screen and both sides; before a match it does nothing', async () => {
  const game = createGame(77, { engine2: true });
  game.byId['#flag'].handlers.click(); // no match yet
  assert.deepEqual(game.flags(), []);
  const home = team('Home', '4-3-3', 0, TACTICS[0]); const away = team('Away', '4-4-2', 1, TACTICS[1]);
  game.Match.start(home, away);
  for (let i = 0; i < 90; i++) await game.frame();
  game.byId['#flag'].handlers.click();
  const [f] = game.flags();
  assert.equal(f.engine, 'e2');
  assert.ok(f.t > 5 && f.t < 30, `t ${f.t}`);
  assert.deepEqual(f.home.lineup.map((e) => e.id), home.lineup.map((e) => e.player.id));
  assert.deepEqual(f.away.tactic, TACTICS[1]);
  // the same seed plays the same match: the flagged moment can be replayed
  const lineup = (t) => t.lineup.map((e) => ({ player: global.PLAYER_BY_ID[e.id], slot: e.slot }));
  const a = Engine.create(lineup(f.home), lineup(f.away), f.seed, { home: f.home.tactic, away: f.away.tactic }, { stamina: f.stamina, bench: { home: [], away: [] } });
  a.advance(f.t);
  assert.ok(a.events.length > 0);
  game.byId['#flag'].handlers.click();
  assert.equal(game.flags().length, 2);
  assert.deepEqual(game.errors, []);
});

test('a flag that could not be kept says so and shows its text, instead of claiming it was saved', async () => {
  const game = createGame(78, { engine2: true });
  game.Match.start(team('Home', '4-3-3', 0, TACTICS[0]), team('Away', '4-4-2', 1, TACTICS[1]));
  for (let i = 0; i < 30; i++) await game.frame();
  const lines = () => game.byId['#log'].children.map((li) => li.children[1].textContent);
  game.byId['#flag'].handlers.click();
  await game.frame();
  assert.ok(lines().some((l) => l.includes('1개 저장됨')), lines()[0]);
  game.win.localStorage.setItem = () => { throw new Error('quota'); };
  game.byId['#flag'].handlers.click();
  await game.frame();
  const top = lines().find((l) => l.includes('⚑'));
  assert.ok(!top.includes('저장됨'), top);
  assert.ok(top.includes('"seed":'), top); // (no storage and no clipboard here: the text itself is shown)
  assert.deepEqual(game.errors, []);
});
