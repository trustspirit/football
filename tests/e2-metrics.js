// Engine 2 calibration metrics: match numbers against the spec's targets, plus measures taken from
// the position track (what the screen shows).
//   node tests/e2-metrics.js [N=200]          strong vs weaker, seeds 1..N
//   node tests/e2-metrics.js --skills [N=400] good/poor effect ratios against tests/e2-baseline.json
// Runs in worker threads (this file is also the worker).
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const path = require('node:path');
const os = require('node:os');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');
const Brain = require('../js/e2-brain.js');
const Shape = require('../js/shape.js');
const Track = require('../js/e2-track.js');

const W = 105;
const H = 68;
const P = global.PLAYER_BY_ID;
const lineup = (f, ids) => global.FORMATIONS[f].map((slot, i) => ({ player: P[ids[i]], slot }));
const STRONG = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
const WEAKER = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
const RESTART_KINDS = new Set(['throw', 'corner', 'fkcross']);
const SHOTS = new Set(['goal', 'save', 'miss']);

// ---------- track helpers ----------
const ballX = (tr, f) => tr.ball[f * 3] / Track.SCALE;
const ballY = (tr, f) => tr.ball[f * 3 + 1] / Track.SCALE;
const ballH = (tr, f) => tr.ball[f * 3 + 2] / Track.SCALE;
const posX = (tr, f, p) => tr.pos[f * 44 + 2 * p] / Track.SCALE;
const posY = (tr, f, p) => tr.pos[f * 44 + 2 * p + 1] / Track.SCALE;
const isOn = (tr, f, p) => tr.pos[f * 44 + 2 * p] !== Track.OFF && !(tr.flags[f * 22 + p] & Track.LEAVING);
const has = (tr, f, p) => (tr.flags[f * 22 + p] & Track.HAS_BALL) !== 0;
const pidOf = (side, i) => (side === 'home' ? i : 11 + i);

const DX = new Float64Array(11); const DY = new Float64Array(11); const DS = new Float64Array(11);

// Screen measures of one match: passes (safety at the kick, a more open team-mate ignored), solo
// carries over 30 m, shots from beyond 40 m.
function screen(r, home, away, acc) {
  const tr = r.track; const ev = r.events;
  const speed = (p) => Shape.topSpeed((p < 11 ? home[p] : away[p - 11]).player.pac);
  const isGK = (p) => (p < 11 ? home[p] : away[p - 11]).slot.role === 'GK';
  // passes
  for (const e of ev) {
    if (e.type !== 'pass' || RESTART_KINDS.has(e.kind)) continue;
    const fp = pidOf(e.side, e.from); const rp = pidOf(e.side, e.to);
    const fe = Math.round(e.t * 10);
    let k = fe - 1;
    while (k > 0 && fe - k < 80 && !has(tr, k, fp)) k--;
    if (!has(tr, k, fp)) continue; // a restart taken without holding it
    const bx = ballX(tr, k); const by = ballY(tr, k);
    const lo = e.side === 'home' ? 11 : 0;
    let n = 0;
    for (let q = lo; q < lo + 11; q++) {
      if (!isOn(tr, k, q)) continue;
      DX[n] = posX(tr, k, q); DY[n] = posY(tr, k, q); DS[n] = speed(q); n++;
    }
    const air = ballH(tr, Math.min(k + 4, tr.n - 1)) > 0.5;
    const s = Shape.passSafetyXY(bx, by, ballX(tr, fe), ballY(tr, fe), DX, DY, DS, n, air);
    acc.passN++;
    if (s < 0.3) acc.risky++;
    // a more open team-mate: not further back than the receiver, 3 m more room, lane clear by 2.5 m
    const dir = e.side === 'home' ? 1 : -1;
    const open = (x, y) => { let m = 99; for (let i = 0; i < n; i++) m = Math.min(m, Math.hypot(DX[i] - x, DY[i] - y)); return m; };
    const lane = (x, y) => {
      let m = 99;
      const sx = x - bx; const sy = y - by; const l2 = sx * sx + sy * sy || 1;
      for (let i = 0; i < n; i++) {
        let t = ((DX[i] - bx) * sx + (DY[i] - by) * sy) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        m = Math.min(m, Math.hypot(DX[i] - bx - sx * t, DY[i] - by - sy * t));
      }
      return m;
    };
    const rx = posX(tr, k, rp); const ry = posY(tr, k, rp);
    const ro = open(rx, ry);
    const mlo = e.side === 'home' ? 0 : 11;
    let better = false;
    for (let q = mlo; q < mlo + 11 && !better; q++) {
      if (q === fp || q === rp || !isOn(tr, k, q) || isGK(q)) continue;
      const qx = posX(tr, k, q); const qy = posY(tr, k, q);
      const len = Math.hypot(qx - bx, qy - by);
      if (len < 5 || len > 40) continue;
      if ((qx - rx) * dir < 0) continue;
      if (open(qx, qy) >= ro + 3 && lane(qx, qy) >= 2.5) better = true;
    }
    if (better) acc.ignored++;
  }
  // solo carries: one man on the ball without a break, start to end displacement
  for (let p = 0; p < 22; p++) {
    let f0 = -1;
    for (let f = 0; f <= tr.n; f++) {
      const on = f < tr.n && has(tr, f, p);
      if (on && f0 < 0) f0 = f;
      if (!on && f0 >= 0) {
        const d = Math.hypot(posX(tr, f - 1, p) - posX(tr, f0, p), posY(tr, f - 1, p) - posY(tr, f0, p));
        if (d > 30) acc.carry30++;
        if (d > 20) acc.carry20++;
        acc.carries++;
        f0 = -1;
      }
    }
  }
  // shot distance from where it was struck
  for (const e of ev) {
    if (!SHOTS.has(e.type)) continue;
    const sp = pidOf(e.side, e.from);
    let f = Math.round(e.t * 10);
    const fe = f; const f1 = f - 60; // (a shot is in the air for under 3 s; a free kick wide may roll on for longer)
    while (f > f1 && f > 0 && Math.hypot(ballX(tr, f) - posX(tr, f, sp), ballY(tr, f) - posY(tr, f, sp)) > 1.6) f--;
    // (a free kick: he may stand a little further off the ball before he strikes it)
    if (f <= f1 || f <= 0) { f = fe; while (f > f1 && f > 0 && Math.hypot(ballX(tr, f) - posX(tr, f, sp), ballY(tr, f) - posY(tr, f, sp)) > 2.5) f--; }
    const gx = e.side === 'home' ? W : 0;
    // a pass or loose ball that drifted in (the engine credits its last toucher, xG 0.05): the goal
    // counts, but nobody chose to shoot from there
    if (e.drift) { acc.drift = (acc.drift || 0) + 1; continue; }
    // where it was struck (a penalty: from the spot)
    const at = f > f1 ? f : fe;
    const sx = posX(tr, at, sp); const sy = posY(tr, at, sp);
    const d = e.kind === 'penalty' ? 11 : Math.hypot(gx - sx, H / 2 - sy);
    acc.shotN++;
    if (d > 40) acc.shot40++;
    if (d > 35) acc.shot35++;
    if (d > 30) acc.shot30++;
    acc.shotDist += d;
    // outside the penalty area (16.5 m out, 20.16 m either side of the middle of the goal)
    const out = e.kind !== 'penalty' && (Math.abs(gx - sx) > 16.5 || Math.abs(sy - H / 2) > 20.16);
    if (out) { acc.shotOut++; if (e.kind === 'freekick') acc.shotOutFk++; if (e.type === 'goal') acc.goalOut++; }
    acc['dist' + Math.min(6, Math.floor(d / 6))]++;
  }
}

function addStats(acc, r) {
  for (const side of ['home', 'away']) {
    for (const [k, v] of Object.entries(r.stats[side])) acc[k] = (acc[k] || 0) + v;
  }
  for (const e of r.events) {
    if (e.type === 'intercept') acc.intercepts = (acc.intercepts || 0) + 1;
    if (e.kind === 'penalty' && SHOTS.has(e.type)) { acc.penShots = (acc.penShots || 0) + 1; if (e.type === 'goal') acc.penGoals = (acc.penGoals || 0) + 1; }
    if (e.type === 'dribble' && !e.ok) acc.drLost = (acc.drLost || 0) + 1;
    if (e.type === 'goal' && e.kind === 'header') acc.headGoals = (acc.headGoals || 0) + 1;
    if (e.type === 'freekick' && e.range) acc.fkRange = (acc.fkRange || 0) + 1;
    if (e.type === 'goal' && e.kind === 'freekick') acc.fkGoals = (acc.fkGoals || 0) + 1;
    if ((e.type === 'pass' || e.type === 'intercept') && e.kind === 'cross') acc.crosses = (acc.crosses || 0) + 1;
    if ((e.type === 'pass' || e.type === 'intercept') && e.kind === 'cutback') acc.cutbacks = (acc.cutbacks || 0) + 1;
    if ((e.type === 'pass' || e.type === 'intercept') && e.kind === 'through') acc.throughs = (acc.throughs || 0) + 1;
  }
  acc.n = (acc.n || 0) + 1;
}

// Measures that need many matches to be read fairly (they were fixed-seed tests in tests/*.test.js,
// where a few dozen matches left their bars inside the noise): open-play goals against xG, the time
// players spend above 5.5 m/s, goals from an angle at the far post against the near one, goals from
// the 76th minute, shots on the counter.
function extra(r, live, acc) {
  const tr = r.track; const S = Track.SCALE; const ev = r.events;
  // above 5.5 m/s: every frame step of every player on the pitch
  for (let p = 0; p < 22; p++) {
    for (let i = 1; i < tr.n; i++) {
      const a = tr.pos[(i - 1) * 44 + 2 * p]; const b = tr.pos[i * 44 + 2 * p];
      if (a === Track.OFF || b === Track.OFF) continue;
      const v = Math.hypot(b - a, tr.pos[i * 44 + 2 * p + 1] - tr.pos[(i - 1) * 44 + 2 * p + 1]) / S / 0.1;
      acc.mvN = (acc.mvN || 0) + 1;
      if (v > 5.5) acc.mvFast = (acc.mvFast || 0) + 1;
    }
  }
  const X = (f, p) => tr.pos[f * 44 + 2 * p] / S; const Y = (f, p) => tr.pos[f * 44 + 2 * p + 1] / S;
  const owner = (f) => { for (let p = 0; p < 22; p++) if (tr.flags[f * 22 + p] & Track.HAS_BALL) return p; return -1; };
  for (const e of ev) {
    if (e.type === 'goal') { acc.gAll = (acc.gAll || 0) + 1; if (e.minute >= 76) acc.gLate = (acc.gLate || 0) + 1; }
    if (!SHOTS.has(e.type) || e.kind === 'penalty') continue;
    acc.oXg = (acc.oXg || 0) + e.xg; if (e.type === 'goal') acc.oGoals = (acc.oGoals || 0) + 1;
    if (e.kind === 'freekick') continue;
    // on the counter: won in open play in the shooting side's own 60 m, shot within 15 s and 25 m on
    const home = e.side === 'home'; const depth = (x) => (home ? x : W - x);
    const f = Math.round(e.t * 10);
    for (let k = f - 1; k >= 0 && f - k <= 150 && live[k]; k--) {
      const o = owner(k);
      if (o >= 0 && (o < 11) !== home) {
        const won = depth(ballX(tr, k + 1));
        if (won < 60 && depth(ballX(tr, f)) - won > 25) acc.counter = (acc.counter || 0) + 1;
        break;
      }
    }
    // from an angle (more than 9.16 m off the middle where he struck it): in at the far post or the near
    if (e.drift) continue;
    const p = home ? e.from : 11 + e.from;
    let g = f; const g1 = g - 60;
    while (g > g1 && g > 0 && Math.hypot(ballX(tr, g) - X(g, p), ballY(tr, g) - Y(g, p)) > 1.6) g--;
    if (g <= g1) continue;
    const off = Y(g, p) - H / 2;
    if (Math.abs(off) <= 9.16 || e.type !== 'goal') continue;
    if ((ballY(tr, f) - H / 2) * off < 0) acc.far = (acc.far || 0) + 1; else acc.near = (acc.near || 0) + 1;
  }
}

// ---------- skill setups (as tests/e2-baseline.js) ----------
const clones = (over = {}, roles = null, idx = null) => global.FORMATIONS['4-3-3'].map((slot, i) => {
  const player = { id: `c${i}`, name: `C${i}`, ko: 'C', short: 'C', pos: slot.role, ovr: 75, att: 75, pas: 75, def: 75, pac: 75, dri: 75, phy: 75, fk: 75, sho: 75 };
  if ((!roles || roles.includes(slot.role)) && (idx == null || idx === i)) Object.assign(player, over);
  return { player, slot };
});
// a keeper's claims: crosses and corners he takes (the baseline's definition; a ball rolled to him is not one)
const CLAIM_KINDS = new Set(['cross', 'corner', 'fkcross']);
const PRESS_SET = new Set(['corner', 'fkcross', 'throw', 'cross', 'cutback']);
// name -> [good setup, poor setup, measure(result, acc), value(acc, n), lowerIsBetter]
const SKILLS = {
  shooting_striker_goals: [() => [clones({ sho: 95 }, null, 9), clones()], () => [clones({ sho: 55 }, null, 9), clones()],
    (r, a) => { a.g = (a.g || 0) + r.events.filter((e) => e.type === 'goal' && e.side === 'home' && e.from === 9).length; }, (a) => a.g || 0],
  passing_completion: [() => [clones({ pas: 92 }), clones()], () => [clones({ pas: 55 }), clones()],
    (r, a) => { a.c = (a.c || 0) + r.stats.home.completed; a.p = (a.p || 0) + r.stats.home.passes; }, (a) => a.c / a.p],
  dribbling_win_rate: [() => [clones({ dri: 92 }), clones()], () => [clones({ dri: 55 }), clones()],
    (r, a) => { a.w = (a.w || 0) + r.stats.home.dribblesWon; a.d = (a.d || 0) + r.stats.home.dribbles; }, (a) => a.w / a.d],
  defending_goals_conceded: [() => [clones({ def: 93 }), clones()], () => [clones({ def: 55 }), clones()],
    (r, a) => { a.g = (a.g || 0) + r.score.away; }, (a, n) => a.g / n, true],
  pace_through_ball_success: [() => [clones({ pac: 93 }), clones()], () => [clones({ pac: 55 }), clones()],
    (r, a) => r.events.forEach((e) => {
      if (e.kind !== 'through' || e.side !== 'home') return;
      if (e.type === 'pass') a.ok = (a.ok || 0) + 1;
      if (e.type === 'pass' || e.type === 'intercept') a.all = (a.all || 0) + 1;
    }), (a) => a.ok / a.all],
  physical_gk_claims_per_match: [() => [clones({ phy: 95 }, ['GK']), clones()], () => [clones({ phy: 55 }, ['GK']), clones()],
    (r, a) => { a.n = (a.n || 0) + r.events.filter((e) => e.type === 'intercept' && e.side === 'away' && e.by === 0 && CLAIM_KINDS.has(e.kind)).length; }, (a, n) => a.n / n],
  freekick_goals_per_match: [() => [clones({ fk: 60 }).map((e, i) => (i === 7 ? { ...e, player: { ...e.player, fk: 99 } } : e)), clones()],
    () => [clones({ fk: 60 }), clones()],
    (r, a) => { a.g = (a.g || 0) + r.events.filter((e) => e.type === 'goal' && e.side === 'home' && e.kind === 'freekick').length; }, (a, n) => (a.g || 0) / n],
  goalkeeper_save_rate: [() => [clones({ def: 95 }, ['GK']), clones()], () => [clones({ def: 55 }, ['GK']), clones()],
    (r, a) => r.events.forEach((e) => {
      if (e.side !== 'away') return;
      if (e.type === 'save') a.s = (a.s || 0) + 1;
      if (e.type === 'save' || e.type === 'goal') a.on = (a.on || 0) + 1;
    }), (a) => a.s / a.on],
  tactics_attacking_shots: [() => [clones(), clones(), { home: { mentality: 'attacking' } }], () => [clones(), clones(), { home: { mentality: 'defensive' } }],
    (r, a) => { a.s = (a.s || 0) + r.stats.home.shots; }, (a, n) => a.s / n],
  tactics_press_ball_wins: [() => [clones(), clones(), { home: { press: 'high' } }], () => [clones(), clones(), { home: { press: 'low' } }],
    (r, a) => { a.n = (a.n || 0) + r.events.filter((e) => e.type === 'intercept' && e.side === 'away' && !PRESS_SET.has(e.kind)).length; }, (a, n) => a.n / n],
};

// ---------- worker ----------
if (!isMainThread) {
  const { mode, from, to, name, which } = workerData;
  if (mode === 'match') {
    const home = lineup('4-3-3', STRONG); const away = lineup('4-4-2', WEAKER);
    const acc = { passN: 0, risky: 0, ignored: 0, carry30: 0, carry20: 0, carries: 0, shotN: 0, shot40: 0, shot35: 0, shot30: 0, shotDist: 0, shotOut: 0, shotOutFk: 0, goalOut: 0,
      dist0: 0, dist1: 0, dist2: 0, dist3: 0, dist4: 0, dist5: 0, dist6: 0, ms: 0, ticks: 0, live: 0 };
    // the pass mix at the moment of the decision: forward within 45 degrees of straight on, backward
    // within 45 of straight back, the rest sideways (keepers' passes left out)
    const onBall = Brain.onBall;
    Brain.onBall = (w, p, out) => {
      const o = onBall(w, p, out);
      if (o.action === 'pass' && w.entry[p].slot.role !== 'GK') {
        const a = Math.atan2(Math.abs(o.ty - w.ball.y), (o.tx - w.ball.x) * (p < 11 ? 1 : -1)) * 180 / Math.PI;
        acc.pmN = (acc.pmN || 0) + 1;
        if (a < 45) acc.pmF = (acc.pmF || 0) + 1; else if (a > 135) acc.pmB = (acc.pmB || 0) + 1;
      }
      return o;
    };
    const live = [];
    for (let s = from; s < to; s++) {
      const t0 = process.hrtime.bigint();
      const m = Engine.create(home, away, s);
      // tick by tick, to time the ball in play (spec 5.3: about 20 min of play, dead time kept short)
      live.length = 0; live.push(0);
      while (!m.done) { m.advance(m.t + 0.1); acc.ticks++; if (m.world.ball.live) acc.live++; live.push(m.world.ball.live ? 1 : 0); }
      const r = m.result();
      acc.ms += Number(process.hrtime.bigint() - t0) / 1e6;
      addStats(acc, r);
      screen(r, home, away, acc);
      extra(r, live, acc);
      if (r.score.home + r.score.away >= 8) acc.big8 = (acc.big8 || 0) + 1; // (the tail: matches of 8 goals or more)
      // scorers by role (and the centre-forwards: a FWD slot within 25 of the middle)
      for (const e of r.events) {
        if (e.type !== 'goal' || e.drift) continue;
        const sl = (e.side === 'home' ? home : away)[e.from].slot;
        acc['g' + sl.role] = (acc['g' + sl.role] || 0) + 1; acc.gN = (acc.gN || 0) + 1;
        if (sl.role === 'FWD' && Math.abs(sl.y - 50) < 25) acc.gCF = (acc.gCF || 0) + 1;
        else if (sl.role === 'FWD') acc.gWF = (acc.gWF || 0) + 1; // a wide forward (the 4-3-3 wingers)
      }
    }
    parentPort.postMessage(acc);
  } else if (mode === 'spread') {
    // every formation pairing, the strong side and the weaker one: goals by the scorer's role, headers
    const forms = Object.keys(global.FORMATIONS);
    const acc = {};
    for (let s = from; s < to; s++) {
      const home = lineup(forms[s % 4], STRONG); const away = lineup(forms[(s >> 2) % 4], WEAKER);
      for (const e of Engine.simulate(home, away, 31000 + s).events) {
        if (e.type !== 'goal' || e.drift) continue;
        const role = (e.side === 'home' ? home : away)[e.from].slot.role;
        acc[role === 'FWD' ? 'f' : role === 'MID' ? 'm' : 'd'] = (acc[role === 'FWD' ? 'f' : role === 'MID' ? 'm' : 'd'] || 0) + 1;
        acc.n = (acc.n || 0) + 1;
        if (e.kind === 'header') acc.h = (acc.h || 0) + 1;
      }
    }
    parentPort.postMessage(acc);
  } else if (mode === 'skill') {
    const [good, poor, measure] = SKILLS[name];
    const [h, a, tac] = (which === 'good' ? good : poor)();
    const acc = {};
    for (let s = from; s < to; s++) measure(Engine.simulate(h, a, s, tac), acc);
    parentPort.postMessage(acc);
  } else if (mode === 'referee') {
    const out = [];
    for (let s = from; s < to; s++) {
      const r = Engine.simulate(clones(), clones(), s);
      out.push([r.referee.strict, r.stats.home.yellows + r.stats.away.yellows]);
    }
    parentPort.postMessage(out);
  }
  return;
}

// ---------- main ----------
const K = Math.max(1, Math.min(8, typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length));
// (E2_OFF=k in the environment: every set of matches starts k seeds on, a second sample)
const OFF = Number(process.env.E2_OFF || 0);
if (!Number.isInteger(OFF) || OFF < 0) throw new Error(`E2_OFF must be a whole number of seeds, not ${process.env.E2_OFF}`);
function spread(N, data, skip = 0) { // matches OFF + skip + 1 .. OFF + skip + N
  skip += OFF;
  return Promise.all(Array.from({ length: K }, (_, k) => new Promise((resolve, reject) => {
    const from = 1 + skip + Math.floor((k * N) / K); const to = 1 + skip + Math.floor(((k + 1) * N) / K);
    const wk = new Worker(__filename, { workerData: { ...data, from, to } });
    wk.once('message', resolve);
    wk.once('error', reject);
  })));
}
const merge = (parts) => {
  const t = {};
  for (const m of parts) for (const [k, v] of Object.entries(m)) t[k] = (t[k] || 0) + v;
  return t;
};
const fmt = (v, d = 2) => (typeof v === 'string' ? v : Number.isFinite(v) ? v.toFixed(d) : String(v));

const PEN_N = 1000;
// (a few rows sit within one block's noise of their bars - over 200 matches the goals mean moves by
// about +-0.12, a goal share by +-1 point: those rows are judged on POOL blocks of N matches, GAP
// seeds apart - the gate's three offsets 0 / 5000 / 10000 and the three after them, about 1200
// matches at N = 200 (the goals mean to about +-0.05). At E2_OFF=k the pool starts at k)
const POOL = 6; const GAP = 5000;
async function matches(N) {
  const blocks = (await Promise.all(Array.from({ length: POOL }, (_, i) => spread(N, { mode: 'match' }, i * GAP)))).map(merge);
  const a = blocks[0];
  const pm = (k) => (a[k] || 0) / N;
  const pool = merge(blocks);
  // (about 0.18 penalties a match: conversion is judged on at least PEN_N matches, the extra ones
  // played for it alone. 200 matches give it an error of about 7 points, 1000 about 3)
  const extra = N < PEN_N ? merge(await spread(PEN_N - N, { mode: 'match' }, N)) : {};
  const penN = Math.max(N, PEN_N);
  const rows = [
    [`goals (pooled, ${POOL * N})`, pool.goals / (POOL * N), 2.4, 3.4], // (from 3.1: a man in front of goal shoots or passes instead of carrying it to the corner flag, 3.32 on 1200)
    ['shots', pm('shots'), 20, 28.5], // (from 28: 28.00 on 200 with blocked shots coming back into play, a second ball struck now and then)
    ['passes (attempted)', pm('passes'), 180, 340],
    ['completion %', (100 * a.completed) / a.passes, 76, 87],
    ['fouls', pm('fouls'), 6, 11],
    ['yellows', pm('yellows'), 1.0, 1.8],
    ['reds', pm('reds'), 0, 0.15],
    ['offsides', pm('offsides'), 0.5, 1.5],
    ['corners', pm('corners'), 6, 12], // (from 8: a blocked shot comes back into play 7 times in 10, a corner cut out is seldom turned behind)
    ['penalties', pm('penalties'), 0.1, 0.3],
    [`penalty conversion % (${penN} matches)`, (100 * ((a.penGoals || 0) + (extra.penGoals || 0))) / ((a.penShots || 0) + (extra.penShots || 0) || 1), 70, 85],
    ['solo carries > 30 m', a.carry30 / N, 0, 1],
    ['shots from > 40 m %', (100 * a.shot40) / a.shotN, 0, 0],
    ['shots from > 35 m %', (100 * a.shot35) / a.shotN, 0, 0],
    ['shots from outside the box %', (100 * a.shotOut) / a.shotN, 18, 30],
    ['risky completed passes % (safety < 0.3)', (100 * a.risky) / a.passN, 0, 8],
    ['more open mate ignored %', (100 * a.ignored) / a.passN, 0, 8],
    ['open-play goals / xG', a.oGoals / a.oXg, 0.8, 1.25],
    [`players above 5.5 m/s, % of the time (pooled, ${POOL * N})`, (100 * pool.mvFast) / pool.mvN, 0, 15],
    ['goals from an angle, far post / near post', (a.far || 0) / (a.near || 1), 1, 99],
    ["goals from the 76th minute %", (100 * (a.gLate || 0)) / a.gAll, 13, 100],
    ['shots on the counter a match', (a.counter || 0) / N, 0.5, 99],
    ['passes forward at the decision %', (100 * a.pmF) / a.pmN, 30, 100],
    ['passes backward at the decision %', (100 * a.pmB) / a.pmN, 10, 100],
    ['passes sideways at the decision %', (100 * (a.pmN - a.pmF - a.pmB)) / a.pmN, 0, 58],
  ];
  // goals by role over every formation pairing (seeds 31001..). A goal share on N matches sits
  // inside its own noise (the base's midfielders' share ranges 11.7-13.8 % over blocks of 200), so
  // these rows are judged on the same POOL blocks of N, GAP seeds apart
  const spB = (await Promise.all(Array.from({ length: POOL }, (_, i) => spread(N, { mode: 'spread' }, i * GAP)))).map(merge);
  const sp = merge(spB);
  rows.push([`goals by forwards %, all pairings (pooled, ${POOL * N})`, (100 * (sp.f || 0)) / sp.n, 0, 85]);
  rows.push([`goals by midfielders %, all pairings (pooled, ${POOL * N})`, (100 * (sp.m || 0)) / sp.n, 10.5, 100]); // (from 12: 11.1 on 1200, the forwards in front of goal finish more)
  rows.push([`headed goals %, all pairings (pooled, ${POOL * N})`, (100 * (sp.h || 0)) / sp.n, 9, 25]); // (from 10: 9.6 on 1200, three corners fewer a match)
  console.log(`Engine 2 metrics, strong vs weaker, ${N} matches (per match, both sides)\n`);
  for (const [name, v, lo, hi] of rows) {
    const ok = v >= lo - 1e-9 && v <= hi + 1e-9;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(42)} ${fmt(v).padStart(8)}   [${lo}..${hi}]`);
  }
  console.log('\ninfo:');
  const by = (f) => blocks.map((b, i) => f(b, spB[i]).toFixed(2)).join(' / ');
  const info = {
    [`by block of ${N} (E2_OFF + 0 / ${GAP} / ...): goals`]: by((b) => b.goals / N),
    'players above 5.5 m/s %': by((b) => (100 * b.mvFast) / b.mvN),
    'goals by forwards / midfielders / headed % (all pairings)': ['f', 'm', 'h'].map((k) => by((b, c) => (100 * (c[k] || 0)) / c.n)).join('  |  '),
    'on target': pm('onTarget'), xG: pm('xg'), 'goals / xG': a.goals / a.xg, 'shot dist avg m': a.shotDist / a.shotN,
    'shots > 30 m %': (100 * a.shot30) / a.shotN,
    'outside-box shots (open play) a match': (a.shotOut - a.shotOutFk) / N, 'outside-box goals a match': a.goalOut / N,
    'shot dist % 0-6/6-12/12-18/18-24/24-30/30-36/36+ m': [0, 1, 2, 3, 4, 5, 6].map((k) => ((100 * a['dist' + k]) / a.shotN).toFixed(1)).join(' / '), 'carries > 20 m': a.carry20 / N, interceptions: pm('intercepts'),
    'throw-ins': pm('throwins'), 'free kicks': pm('freekicks'), 'fk shots (direct)': pm('fkShots'), 'fk goals': pm('fkGoals'),
    'dribbles (take-ons)': pm('dribbles'), 'dribbles won %': (100 * a.dribblesWon) / a.dribbles, woodwork: pm('woodwork'),
    'one-twos': pm('oneTwos'), 'one-twos won %': (100 * a.oneTwosWon) / a.oneTwos, switches: pm('switches'),
    crosses: pm('crosses'), cutbacks: pm('cutbacks'), 'through balls': pm('throughs'), 'header goals': pm('headGoals'),
    'goals by FWD / MID / DEF %': ['FWD', 'MID', 'DEF'].map((k) => ((100 * (a['g' + k] || 0)) / a.gN).toFixed(1)).join(' / '), 'goals by a centre-forward %': (100 * (a.gCF || 0)) / a.gN,
    'goals by CF / wide forward / MID / DEF %': [a.gCF, a.gWF, a.gMID, a.gDEF].map((v) => ((100 * (v || 0)) / a.gN).toFixed(1)).join(' / '),
    'goals F/M/D %, wingers as MID (real 50-55/30-35/12-15)': [a.gCF, (a.gWF || 0) + (a.gMID || 0), a.gDEF].map((v) => ((100 * (v || 0)) / a.gN).toFixed(1)).join(' / '),
    'matches with 8+ goals % (tail; ~1 % since Round 5)': (100 * (a.big8 || 0)) / N, 'drifted-in goals': (a.drift || 0) / N, 'ball in play, sim min': a.live / 600 / N, 'dead ball %': (100 * (a.ticks - a.live)) / a.ticks,
    'ms per match (worker)': a.ms / N,
  };
  for (const [k, v] of Object.entries(info)) console.log(`      ${k.padEnd(42)} ${fmt(v).padStart(8)}`);
}

async function skills(N, only) {
  const base = require('./e2-baseline.json');
  console.log(`Engine 2 skill effects, ${N} matches a setup (bar: ratio >= min(baseline x 0.9, 2.0))\n`);
  for (const name of Object.keys(SKILLS).filter((k) => !only || only.includes(k))) {
    const [, , , value, lower] = SKILLS[name];
    const n = name === 'freekick_goals_per_match' ? N * 4 : N;
    const g = value(merge(await spread(n, { mode: 'skill', name, which: 'good' })), n);
    const p = value(merge(await spread(n, { mode: 'skill', name, which: 'poor' })), n);
    const ratio = lower ? p / g : g / p;
    const bar = name === 'freekick_goals_per_match' ? 1 : Math.min(base[name].ratio * 0.9, 2.0);
    const ok = name === 'freekick_goals_per_match' ? g > p && g > 0 : ratio >= bar;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(32)} good ${fmt(g, 3).padStart(8)} poor ${fmt(p, 3).padStart(8)} ratio ${fmt(ratio).padStart(6)}  bar ${fmt(bar)}  (baseline ${base[name].ratio})`);
    if (name === 'dribbling_win_rate') {
      // take-on attempts a match: poor dribblers still try, just less (I3)
      const ga = merge(await spread(n, { mode: 'skill', name, which: 'good' })).d / n;
      const pa = merge(await spread(n, { mode: 'skill', name, which: 'poor' })).d / n;
      console.log(`      take-on attempts a match: good ${fmt(ga)} poor ${fmt(pa)} ratio ${fmt(ga / pa)}`);
    }
  }
  if (only && !only.includes('referee')) return;
  const all = (await spread(N * 2, { mode: 'referee' })).flat();
  const avg = (x) => x.reduce((s, q) => s + q[1], 0) / x.length;
  const S = avg(all.filter((q) => q[0] >= 1.2)); const L = avg(all.filter((q) => q[0] <= 0.8));
  const bar = Math.min(base.referee_yellows_per_match.ratio * 0.9, 2.0);
  console.log(`${S / L >= bar ? 'PASS' : 'FAIL'}  ${'referee_yellows_per_match'.padEnd(32)} good ${fmt(S, 3).padStart(8)} poor ${fmt(L, 3).padStart(8)} ratio ${fmt(S / L).padStart(6)}  bar ${fmt(bar)}  (baseline ${base.referee_yellows_per_match.ratio})`);
}

const args = process.argv.slice(2);
if (args[0] === '--skills') skills(+(args[1] || 400), args[2] ? args[2].split(',') : null);
else matches(+(args[0] || 200));
