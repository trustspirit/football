// Engine 2 sense report: scenes that make no football sense, counted over seeded matches, with
// where each one is (seed and sim time) so it can be replayed (tests/e2-replay.js).
//   node tests/e2-sense.js [N=24] [--json]     strong vs weaker, seeds 1..N
// The match numbers of tests/e2-metrics.js can all sit in range while single scenes look wrong;
// each detector here is one such scene, described where it is defined.
// Runs in worker threads (this file is also the worker); require()d, it only gives the detectors.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const os = require('node:os');

global.window = global;
const Track = require('../js/e2-track.js');

const W = 105;
const H = 68;
const GOAL_Y = H / 2;
const S = Track.SCALE;
const DETECTORS = ['cornerChain', 'cornerReturn', 'carryAway', 'passToNobody', 'backPassFree', 'keeperBack', 'keeperInto', 'behindOwn', 'intoMan', 'openGoalBack', 'pinball'];
const CHAIN_S = 15; // s: a corner this soon after a corner for the same side
const RETURN_OUT = 20; const RETURN_IN = 9; const RETURN_S = 15; // m away from the corner, m back to a corner, within s
const CARRY_GOAL = 20; const CARRY_Y = 16; const CARRY_MORE = 8; const CARRY_FLAG = 14; // m (carryAway)
const LOOSE_V = 8; const LOOSE_EV_S = 6; const LOOSE_FREE_S = 4; // m/s struck, s without an event, s nobody has it
const BACK_DEPTH = 70; const BACK_D = 15; const BACK_ROOM = 6; // m from his own line, m back, m to the nearest opponent
const BOX_D = 16.5; const BOX_HW = 20.16; // m (keeperBack, keeperInto)
const OWN_D = 7; // m (behindOwn)
const MAN_D = 2.5; const MAN_W = 0.8; const MAN_S = 0.4; // m in front of him, m to the side, s (intoMan)
const OPEN_D = 16; const OPEN_Y = 10; const OPEN_ROOM = 1.5; // m (openGoalBack)
const PING_N = 4; const PING_S = 4; // changes of side, s (pinball)
const RESTART_KINDS = new Set(['throw', 'corner', 'fkcross']);
const SHOTS = new Set(['goal', 'save', 'miss']);
const TOUCHED = new Set(['pass', 'intercept', 'goal', 'save', 'miss', 'deflect']);

function detect(r) {
  const tr = r.track; const ev = r.events; const n = tr.n;
  const out = { counts: { corners: 0 } };
  for (const k of DETECTORS) out[k] = [];
  const bx = (f) => tr.ball[f * 3] / S;
  const by = (f) => tr.ball[f * 3 + 1] / S;
  const on = (f, p) => tr.pos[f * 44 + 2 * p] !== Track.OFF;
  const px = (f, p) => tr.pos[f * 44 + 2 * p] / S;
  const py = (f, p) => tr.pos[f * 44 + 2 * p + 1] / S;
  const frameOf = (t) => Math.min(n - 1, Math.max(0, Math.round(t * 10)));
  const holder = new Int8Array(n).fill(-1);
  for (let f = 0; f < n; f++) for (let p = 0; p < 22; p++) if (tr.flags[f * 22 + p] & Track.HAS_BALL) { holder[f] = p; break; }

  // ---- corners ----
  const corners = ev.filter((e) => e.type === 'corner');
  out.counts.corners = corners.length;
  for (let i = 0; i < corners.length; i++) {
    const c = corners[i];
    // cornerChain: the corner is taken and within CHAIN_S s the same side has another corner
    const next = corners[i + 1];
    if (next && next.side === c.side && next.t - c.t <= CHAIN_S) out.cornerChain.push(c.t);
    // cornerReturn: the ball leaves the corner (RETURN_OUT m) and within RETURN_S s of the kick is
    // back within RETURN_IN m of a corner of that goal line (brought back for the next one, or run there)
    if (n === 0) continue;
    const f0 = frameOf(c.t);
    const cx = bx(f0) > W / 2 ? W : 0;
    const cy = by(f0) > GOAL_Y ? H : 0;
    let left = false;
    for (let f = f0; f < n && f <= f0 + RETURN_S * 10; f++) {
      const x = bx(f); const y = by(f);
      if (!left) { if (Math.hypot(x - cx, y - cy) > RETURN_OUT) left = true; continue; }
      if (Math.min(Math.hypot(x - cx, y), Math.hypot(x - cx, y - H)) < RETURN_IN) { out.cornerReturn.push(c.t); break; }
    }
  }

  // ---- carryAway: a man gets it in front of the other goal (within CARRY_GOAL m of its middle, no
  // more than CARRY_Y m to either side) and, without losing it, ends CARRY_MORE m further from goal
  // and within CARRY_FLAG m of a corner flag: he ran it away from goal into the corner ----
  for (let f = 0, f0 = -1; f <= n; f++) {
    const h = f < n ? holder[f] : -1;
    const was = f0 >= 0 ? holder[f0] : -1;
    if (f0 >= 0 && h !== was) {
      const gx = was < 11 ? W : 0;
      const f1 = f - 1;
      const d0 = Math.hypot(bx(f0) - gx, by(f0) - GOAL_Y);
      const d1 = Math.hypot(bx(f1) - gx, by(f1) - GOAL_Y);
      const flag = Math.min(Math.hypot(bx(f1) - gx, by(f1)), Math.hypot(bx(f1) - gx, by(f1) - H));
      if (d0 < CARRY_GOAL && Math.abs(by(f0) - GOAL_Y) < CARRY_Y && d1 > d0 + CARRY_MORE && flag < CARRY_FLAG) out.carryAway.push(f0 / 10);
      f0 = -1;
    }
    if (h >= 0 && f0 < 0) f0 = f;
  }

  // ---- passToNobody: a man on the ball strikes it (LOOSE_V m/s or more), nothing is made of it (no
  // pass, interception or shot recorded for LOOSE_EV_S s) and it runs out of play or nobody has it
  // for LOOSE_FREE_S s ----
  let e0 = 0;
  for (let f = 1; f < n - 1; f++) {
    if (holder[f] >= 0 || holder[f - 1] < 0) continue;
    if (Math.hypot(bx(f + 1) - bx(f), by(f + 1) - by(f)) * 10 < LOOSE_V) continue;
    const t = f / 10;
    while (e0 < ev.length && ev[e0].t < t - 0.2) e0++;
    let made = false;
    for (let i = e0; i < ev.length && ev[i].t <= t + LOOSE_EV_S; i++) if (TOUCHED.has(ev[i].type)) { made = true; break; }
    if (made) continue;
    let lost = false;
    let g = f;
    for (; g < n && g <= f + LOOSE_EV_S * 10; g++) {
      if (holder[g] >= 0) break;
      if (bx(g) < 0 || bx(g) > W || by(g) < 0 || by(g) > H || g - f >= LOOSE_FREE_S * 10) { lost = true; break; }
    }
    if (lost) out.passToNobody.push(t);
  }

  // ---- backPassFree: from the final third (BACK_DEPTH m from his own line) a pass that goes
  // BACK_D m back, played with no opponent within BACK_ROOM m of him: nothing made him ----
  for (const e of ev) {
    if (e.type !== 'pass' || RESTART_KINDS.has(e.kind) || n === 0) continue;
    const fp = e.side === 'home' ? e.from : 11 + e.from;
    const fe = frameOf(e.t);
    // (back over the ball's flight to the last man who had it: the passer, or - a pass played first
    // time, a restart - nobody this detector can place, and it is left out)
    let k = fe - 1;
    while (k > 0 && fe - k < 80 && holder[k] < 0) k--;
    if (k < 0 || holder[k] !== fp) continue;
    const dir = e.side === 'home' ? 1 : -1;
    const depth = e.side === 'home' ? bx(k) : W - bx(k);
    if (depth <= BACK_DEPTH || (bx(k) - bx(fe)) * dir <= BACK_D) continue;
    const lo = e.side === 'home' ? 11 : 0;
    let room = 99;
    for (let q = lo; q < lo + 11; q++) if (on(k, q)) room = Math.min(room, Math.hypot(px(k, q) - px(k, fp), py(k, q) - py(k, fp)));
    if (room >= BACK_ROOM) out.backPassFree.push((k + 1) / 10);
  }

  // ---- a man lets go of the ball: who, when, and which way it goes ----
  const depthOf = (x, p) => (p < 11 ? x : W - x); const near = (a, b, types) => ev.some((e) => e.t >= a && e.t <= b && types.has(e.type));
  for (let f = 1; f < n - 6; f++) {
    const p = holder[f - 1];
    if (p < 0 || holder[f] === p || ev.some((e) => e.type === 'dribble' && !e.ok && Math.abs(e.t - f / 10) < 0.15)) continue; // (taken off him is not played)
    const dir = p < 11 ? 1 : -1; const t = f / 10; const x0 = bx(f - 1); const y0 = by(f - 1); const lo = p < 11 ? 11 : 0;
    let ux = bx(f + 1) - x0; let uy = by(f + 1) - y0; const ul = Math.hypot(ux, uy); if (ul < 0.6) continue; ux /= ul; uy /= ul; // (put down, or taken off him)
    let next = -1; let g = f; for (; g < n && g < f + 12 && next < 0; g++) next = holder[g]; // who has it within a second or so
    const theirs = next >= lo && next < lo + 11;
    if (p % 11 === 0 && depthOf(x0, p) < BOX_D && Math.abs(y0 - GOAL_Y) < BOX_HW) {
      // keeperBack: a keeper in his box sends the ball towards his own goal line
      if ((bx(Math.min(n - 1, f + 3)) - x0) * dir < -1.5 && !theirs) out.keeperBack.push(t);
      // keeperInto: ...or to a man of the other side, who has it (or shoots) at once
      if ((theirs && g - f <= 10) || ev.some((e) => SHOTS.has(e.type) && e.t > t && e.t < t + 1.2 && (e.side === 'home') !== (p < 11))) out.keeperInto.push(t);
    }
    // intoMan: he strikes it at a man of the other side standing right in front of him, who stops it
    for (let q = lo; q < lo + 11; q++) {
      if (!on(f - 1, q)) continue; const dx = px(f - 1, q) - x0; const dy = py(f - 1, q) - y0; const along = dx * ux + dy * uy;
      if (along <= 0.3 || along > MAN_D || Math.abs(dx * uy - dy * ux) > MAN_W || ul < 1) continue;
      if ((next === q && g - f <= MAN_S * 10) || ev.some((e) => e.type === 'deflect' && Math.abs(e.t - t) < MAN_S && e.by === q % 11)) { out.intoMan.push(t); break; }
    }
    // openGoalBack: in front of goal, nobody between him and it but the keeper, nobody on him - and he plays it back
    const gx = p < 11 ? W : 0;
    if (p % 11 && Math.hypot(gx - x0, GOAL_Y - y0) < OPEN_D && Math.abs(y0 - GOAL_Y) < OPEN_Y && (bx(Math.min(n - 1, f + 3)) - x0) * dir < -1.5 && !near(t - 0.2, t + 0.5, SHOTS)) {
      let open = true;
      for (let q = lo; q < lo + 11 && open; q++) {
        if (!on(f - 1, q)) continue; const qx = px(f - 1, q); const qy = py(f - 1, q); const u = (qx - x0) / (gx - x0);
        if (Math.hypot(qx - x0, qy - y0) < OPEN_ROOM || (q % 11 && u > 0 && u < 1 && qy > y0 + (29.8 - y0) * u - 0.4 && qy < y0 + (38.2 - y0) * u + 0.4)) open = false;
      }
      if (open) out.openGoalBack.push(t);
    }
  }

  // ---- behindOwn: a defender with the ball more than OWN_D m from his own goal line, who is not caught by it (no shot,
  // no save), plays it back over that line himself ----
  for (const c of corners) {
    const kick = frameOf(c.t); const gx = bx(kick) > W / 2 ? W : 0; let a = kick; while (a > 1 && holder[a - 1] < 0) a--;
    while (a < kick && bx(a) > 0 && bx(a) < W) a++; // where it went out, after the last man who had it
    if (a < 4 || a >= kick) continue; let f = a; let dx = bx(a) - bx(a - 1); let dy = by(a) - by(a - 1); const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    while (f > 1 && holder[f - 1] < 0) { const vx = bx(f) - bx(f - 1); const vy = by(f) - by(f - 1); const v = Math.hypot(vx, vy); if (v < 0.2 || (vx * dx + vy * dy) / v < 0.9) break; f--; } // back to where it was struck
    if (Math.abs(bx(f) - gx) <= OWN_D || near(f / 10 - 0.35, a / 10 + 0.3, SHOTS)) continue;
    const def = c.side === 'home' ? 11 : 0; let mine = 99; let other = 99;
    for (let q = 0; q < 22; q++) if (on(f, q)) { const d = Math.hypot(px(f, q) - bx(f), py(f, q) - by(f)); if (q >= def && q < def + 11) mine = Math.min(mine, d); else other = Math.min(other, d); }
    if (mine < 2.2 && mine < other) out.behindOwn.push(f / 10);
  }

  // ---- pinball: the ball goes from one side to the other PING_N times within PING_S s ----
  const turns = []; for (let f = 0, last = -1; f < n; f++) { if (holder[f] < 0) continue; const sd = holder[f] < 11 ? 0 : 1; if (last >= 0 && sd !== last) turns.push(f); last = sd; }
  for (let i = PING_N - 1, was = -1e9; i < turns.length; i++) if (turns[i] - turns[i - PING_N + 1] < PING_S * 10 && turns[i] - was > PING_S * 10) { out.pinball.push(turns[i - PING_N + 1] / 10); was = turns[i]; }
  return out;
}

// ---- matches ----
const STRONG = ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe'];
const WEAKER = ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son'];
let Engine = null;
const simulate = (seed) => { const m = create(seed); m.advance(Infinity); return m.result(); };
function create(seed) {
  if (!Engine) {
    require('../js/players.js');
    require('../js/formations.js');
    Engine = require('../js/engine.js');
  }
  const P = global.PLAYER_BY_ID;
  const lineup = (f, ids) => global.FORMATIONS[f].map((slot, i) => ({ player: P[ids[i]], slot }));
  return Engine.create(lineup('4-3-3', STRONG), lineup('4-4-2', WEAKER), seed, {}, {});
}
// Seeds from..to-1: { matches, corners, <detector>: [[seed, t], ...] }
function run(from, to) {
  const acc = { matches: 0, corners: 0 };
  for (const k of DETECTORS) acc[k] = [];
  for (let seed = from; seed < to; seed++) {
    const d = detect(simulate(seed));
    acc.matches++;
    acc.corners += d.counts.corners;
    for (const k of DETECTORS) for (const t of d[k]) acc[k].push([seed, t]);
  }
  return acc;
}

module.exports = { detect, simulate, create, run, DETECTORS };

if (!isMainThread && workerData && workerData.sense) {
  parentPort.postMessage(run(workerData.from, workerData.to));
} else if (require.main === module) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const N = Number(args.find((a) => /^\d+$/.test(a)) || 24);
  const K = Math.max(1, Math.min(N, os.cpus().length - 1));
  Promise.all(Array.from({ length: K }, (_, k) => new Promise((resolve, reject) => {
    const wk = new Worker(__filename, { workerData: { sense: true, from: 1 + Math.floor((k * N) / K), to: 1 + Math.floor(((k + 1) * N) / K) } });
    wk.once('message', resolve);
    wk.once('error', reject);
  }))).then((parts) => {
    const t = { matches: 0, corners: 0 };
    for (const k of DETECTORS) t[k] = [];
    for (const p of parts) {
      t.matches += p.matches; t.corners += p.corners;
      for (const k of DETECTORS) t[k].push(...p[k]);
    }
    if (json) { console.log(JSON.stringify(t)); return; }
    console.log(`Engine 2 sense report, strong vs weaker, ${t.matches} matches (${(t.corners / t.matches).toFixed(1)} corners a match)\n`);
    const perCorner = new Set(['cornerChain', 'cornerReturn']);
    for (const k of DETECTORS) {
      const list = t[k];
      const share = perCorner.has(k) && t.corners ? `  ${(100 * list.length / t.corners).toFixed(1)} % of corners` : '';
      console.log(`${k.padEnd(14)} ${(list.length / t.matches).toFixed(2).padStart(6)} a match${share}`);
      if (list.length) console.log(`               seed:t  ${list.slice(0, 5).map(([s, x]) => `${s}:${x}`).join('  ')}`);
    }
  });
}
