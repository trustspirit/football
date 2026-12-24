// The match screen (js/match.js) run headless: stub DOM, a clock of its own, seeded Math.random. Shared by the
// playback tests (match.test.js, broadcast.test.js).
const fs = require('node:fs');
const path = require('node:path');
const Canvas = require('./fake-canvas.js');

global.window = global;
global.document = global.document || { createElement: () => Canvas.canvas() }; // (what the drawing makes for itself)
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
    attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, focus() {}, remove() {},
    get offsetWidth() { return 1; },
    clientWidth: 1155,
  };
}

// A fresh copy of the match screen with its own clock, DOM and random stream.
// options: extra Options values (e.g. { engine2: true } plays the match with Engine 2).
// over: names the screen finds in place of the real ones (e.g. a View whose stage only takes notes).
// perfStep: performance.now() moves on this many ms with every call (a slow device: computation is costly).
function createGame(seed, options = {}, perfStep = 0, over = {}) {
  const clock = { now: 0, raf: [], timeouts: [] };
  const byId = {};
  const speedButtons = [1, 2, 4].map((s) => { const b = stubElement(); b.dataset.speed = String(s); return b; });
  const errors = [];
  const stored = {};
  const sized = []; // who wants to know of another size
  const ResizeObserver = class { constructor(fn) { sized.push(fn); } observe() {} };
  const win = { addEventListener() {}, scrollTo() {}, ResizeObserver, localStorage: { getItem: (k) => (k in stored ? stored[k] : null), setItem: (k, v) => { stored[k] = String(v); } } };
  const doc = {
    body: stubElement(),
    querySelector: (s) => byId[s] || (byId[s] = s === '#tv-canvas' ? Object.assign(Canvas.canvas(), { hidden: false }) : stubElement()),
    querySelectorAll: (s) => (s === '[data-speed]' ? speedButtons : []),
    createElement: () => stubElement(),
  };
  const math = Object.create(Math);
  math.random = mulberry32(seed);
  const sounds = []; const awake = [];
  const silent = new Proxy({}, { get: (_, k) => (k === 'isEnabled' ? () => false : () => { sounds.push(k); }) });
  const env = {
    window: win,
    document: doc,
    ResizeObserver,
    Math: math,
    performance: { now: () => (clock.perf = (clock.perf || 0) + perfStep) + clock.now },
    requestAnimationFrame: (cb) => { clock.raf.push(cb); return 0; },
    setTimeout: (cb, ms) => { clock.timeouts.push({ at: clock.now + (ms || 0), cb }); return 0; },
    clearTimeout: () => {},
    console: { error: (...a) => errors.push(a), log() {}, warn() {} },
    Sound: silent,
    Options: { get: (k) => (k in options ? options[k] : k === 'stamina'), set() {} },
    Awake: { hold() { awake.push('on'); }, letGo() { awake.push('off'); } },
    Photos: { html: (p) => `<span class="photo" data-id="${p && p.id}"></span>`, face: () => null },
    PLAYER_BY_ID: global.PLAYER_BY_ID,
    Shape: require('../js/shape.js'),
    Sim,
    Engine,
    E2,
    Track: E2.Track,
    Flags,
    Scenes: require('../js/scenes.js'),
    Broadcast: require('../js/view.js'),
    View: { Stage: require('../js/view-stage.js'), Scene: require('../js/view-scene.js') },
    ...over,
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
    Match: win.Match, frame, errors, byId, sounds, awake,
    waiting: () => clock.raf.length + clock.timeouts.length,
    turned: () => sized.forEach((fn) => fn()), // the pitch has another size
    flags: () => Flags.list(win.localStorage), win,
    setSpeed: (s) => speedButtons.find((b) => b.dataset.speed === String(s)).handlers.click(),
    speedOn: (s) => speedButtons.find((b) => b.dataset.speed === String(s)).classList.contains('is-on'),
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

const E2_OPT = { engine2: true };
const homeOf = (n) => team('Home', FORMS[n % FORMS.length], n, TACTICS[n % 3]);
const awayOf = (n) => team('Away', FORMS[(n * 3 + 1) % FORMS.length], n + 7, TACTICS[(n + 1) % 3]);
const logLines = (game) => game.byId['#log'].children.map((li) => li.children[1].textContent);

module.exports = { Sim, Engine, E2, Flags, FRAME_MS, mulberry32, createGame, team, FORMS, TACTICS, P, finite, E2_OPT, homeOf, awayOf, logLines };
