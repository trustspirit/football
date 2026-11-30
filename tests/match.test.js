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
    set outerHTML(v) { /* replaced in place */ },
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
function createGame(seed) {
  const clock = { now: 0, raf: [], timeouts: [] };
  const byId = {};
  const speedButtons = [1, 2, 4].map((s) => { const b = stubElement(); b.dataset.speed = String(s); return b; });
  const errors = [];
  const win = { addEventListener() {}, scrollTo() {} };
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
    performance: { now: () => clock.now },
    requestAnimationFrame: (cb) => { clock.raf.push(cb); return 0; },
    setTimeout: (cb, ms) => { clock.timeouts.push({ at: clock.now + (ms || 0), cb }); return 0; },
    clearTimeout: () => {},
    console: { error: (...a) => errors.push(a), log() {}, warn() {} },
    Sound: silent,
    Options: { get: (k) => k === 'stamina', set() {} },
    Photos: { html: () => '<span class="photo"></span>' },
    PLAYER_BY_ID: global.PLAYER_BY_ID,
    Shape: require('../js/shape.js'),
    Sim,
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
