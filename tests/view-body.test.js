// The bodies of the broadcast view: camera, footsteps, reach, kicks and the keeper's dive, in numbers.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/view-math.js');
const Body = require('../js/view-body.js');
const Gait = require('../js/view-gait.js');
const Actions = require('../js/view-actions.js');

const S = 1.24;
const joint = (J, j) => [J[j * 3], J[j * 3 + 1], J[j * 3 + 2]];
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], (a[2] || 0) - (b[2] || 0));

// a man on a path x(t), y(t) (s), as the scene hands him to the gait: 10 frames a second
function walker(path, secs, over = {}) {
  const n = Math.round(secs * 10) + 1;
  const at = (f) => path(Math.max(0, Math.min(n - 1, f)) / 10);
  const xs = Array.from({ length: n }, (_, f) => at(f)[0]);
  const ys = Array.from({ length: n }, (_, f) => at(f)[1]);
  const v = xs.map((_, f) => { const a = Math.max(0, f - 1); const b = Math.min(n - 1, f + 1); return [((xs[b] - xs[a]) * 10) / (b - a), ((ys[b] - ys[a]) * 10) / (b - a)]; });
  const sp = v.map(([x, y]) => Math.hypot(x, y));
  const m = { p: 3, x: M.sampler(xs), y: M.sampler(ys), sp, hx: v.map(([x], f) => (sp[f] > 0.1 ? x / sp[f] : 1)), hy: v.map(([, y], f) => (sp[f] > 0.1 ? y / sp[f] : 0)), stride: 1, foot: 1, ...over };
  Gait.plan(m, n, S);
  return m;
}
const straight = (v) => (t) => [10 + v * t, 30];

test('the camera: what it looks at is in the middle, a shape reaching behind it is cut, not dropped', () => {
  const cam = M.camera(1000, 600, 50, 110, 30, 60, 30, 0, 1500);
  assert.ok(cam.at(60, 30, 0));
  assert.ok(Math.abs(cam.X - 500) < 1e-6 && Math.abs(cam.Y - 300) < 1e-6);
  cam.at(61, 30, 0); assert.ok(cam.X > 500, 'x to the right, seen from the main stand');
  cam.at(60, 30, 2); assert.ok(cam.Y < 300, 'up is up');
  assert.equal(cam.at(50, 150, 30), false, 'behind it');
  const pts = [];
  const ctx = { moveTo: (x, y) => pts.push([x, y]), lineTo: (x, y) => pts.push([x, y]), closePath() {} };
  assert.ok(M.polyPath(ctx, cam, [[-20, -20], [125, -20], [125, 200], [-20, 200]]));
  assert.ok(pts.length >= 4 && pts.flat().every(Number.isFinite));
});

test('a line that runs on past the camera still points the way it should', () => {
  for (const [px, py, tx, ty] of [[116.8, 23, 100, 38], [116.8, 45, 100, 30], [-11.8, 23, 6, 40]]) {
    const cam = M.camera(1140, 603, px, py, 3.7, tx, ty, 1.5, 860); const gx = px > 50 ? 105 : 0; let n = 0;
    const pts = []; const ctx = { moveTo: (x, y) => pts.push([x, y]), lineTo: (x, y) => pts.push([x, y]), closePath() {} };
    assert.ok(M.polyPath(ctx, cam, [[gx - 0.5, 0], [gx + 0.5, 0], [gx + 0.5, 68], [gx - 0.5, 68]]));
    const holds = (x, y) => { let c = false; for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) { const [x1, y1] = pts[a]; const [x2, y2] = pts[b]; if ((y1 > y) !== (y2 > y) && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) c = !c; } return c; };
    for (let y = 1; y < 68; y += 0.5) { if (!cam.at(gx, y, 0) || cam.X < 0 || cam.X > 1140 || cam.Y < 0 || cam.Y > 603) continue; n++; assert.ok(holds(cam.X, cam.Y), `camera ${px}, ${py}: ${gx}, ${y}`); }
    assert.ok(n > 10, `${n} points of the line in the picture`); assert.ok(pts.every(([x, y]) => Math.abs(x) < 2e4 && Math.abs(y) < 2e4), 'and nothing far off');
  }
});

test('a planted foot stays where it was put, walking, running, sprinting and round a bend', () => {
  const paths = { walk: straight(1.4), run: straight(5), sprint: straight(8), bend: (t) => [30 + 12 * Math.cos(t * 0.45), 30 + 12 * Math.sin(t * 0.45)] };
  for (const [name, path] of Object.entries(paths)) {
    const m = walker(path, 6); const o = {}; let steps = 0; let air = 0; let longest = 0;
    const was = [null, null];
    for (let t = 0.8; t < 5.4; t += 0.01) {
      let down = 0;
      for (const i of [0, 1]) {
        Gait.foot(m, i, t, S, o); down += o.down;
        const flat = o.down && o.z < 0.08 * S + 0.012;
        if (flat && was[i]) { const d = Math.hypot(o.x - was[i][0], o.y - was[i][1]); assert.ok(d < 0.02, `${name}: foot moved ${d.toFixed(3)} m while flat`); } else if (flat) { was[i] = [o.x, o.y]; steps++; } else if (!o.down) was[i] = null;
        const reach = Math.hypot(o.x - m.x(t * 10), o.y - m.y(t * 10)); assert.ok(reach < 1.25 * S, `${name}: foot ${reach.toFixed(2)} m from him`);
      }
      air = down ? 0 : air + 0.01; longest = Math.max(longest, air);
    }
    assert.ok(steps >= 5, `${name}: ${steps} steps`);
    assert.ok(longest <= 0.25, `${name}: off the ground for ${longest.toFixed(2)} s`);
  }
});

test('he walks at a metre a second and runs from two on: moments with both feet off the grass, bent arms, a lean', () => {
  const inAir = (v) => { const m = walker(straight(v), 8); const L = {}; const R = {}; let n = 0; let air = 0; for (let t = 2; t < 7; t += 0.01) { Gait.foot(m, 0, t, S, L); Gait.foot(m, 1, t, S, R); n++; if (!L.down && !R.down) air++; } return air / n; };
  assert.equal(inAir(1), 0, 'a walk'); for (const v of [2, 3, 4, 5.5]) assert.ok(inAir(v) > 0.1, `${v} m/s: ${(inAir(v) * 100).toFixed(0)} % in the air`);
  assert.equal(Body.running(0.9), 0); assert.ok(Body.running(3) > 0.7, `${Body.running(3)}`); const q = new Float32Array(Body.NP); Body.runPose(q, 4); assert.ok(q[Body.P.T] > 0.08 && q[Body.P.T] < 0.18, `leans ${q[Body.P.T].toFixed(2)}`);
});

// One stride of a man running straight on, as his joints show it: at each hundredth of it the right thigh against the
// upright and the bend of the knee (degrees), where the ankle is from the hips, and how high the hips are (own units).
function stride(v, secs = 9) {
  const m = walker(straight(v), secs); const J = new Float32Array(Body.NJ * 3); const q = new Float32Array(Body.NP); const feet = [{}, {}]; const deg = (a) => (a * 180) / Math.PI;
  const a = m.steps[1].find((s) => s.ts > 3); const b = m.steps[1][m.steps[1].indexOf(a) + 1]; const rows = [];
  for (let k = 0; k <= 100; k++) {
    const t = a.ts + ((b.ts - a.ts) * k) / 100; const x = m.x(t * 10); for (const i of [0, 1]) Gait.foot(m, i, t, S, feet[i]);
    q.fill(0); Body.runPose(q, v); Body.standOn(J, q, S, x, 30, 1, 0, 0, 0, Gait.hips(m, t, S), feet);
    const [hx, , hz] = joint(J, Body.HL + 1); const [kx, , kz] = joint(J, Body.KL + 1); const [ax, , az] = joint(J, Body.AL + 1); const thigh = Math.atan2(kx - hx, hz - kz); const shin = Math.atan2(ax - kx, kz - az);
    rows.push({ thigh: deg(thigh), knee: deg(thigh - shin), ahead: (ax - x) / S, hips: J[2] / S, ankle: [ax, joint(J, Body.AL + 1)[1], az], toe: joint(J, Body.TL + 1)[2] });
  }
  return { rows, off: Math.round(((a.tl - a.ts) / (b.ts - a.ts)) * 100) };
}

test('he runs as runners do: off a nearly straight leg behind him, the knee lifted and the heel folded up by how fast he is', () => {
  // (real runners at his pace, he being 1.24 times life size: Novacheck 1998; Schache et al. 2011)
  const real = { 2: { lift: [24, 40], fold: [58, 82], back: -8 }, 3: { lift: [32, 46], fold: [74, 96], back: -13 }, 5: { lift: [44, 60], fold: [96, 118], back: -18 }, 8: { lift: [60, 80], fold: [118, 138], back: -20 } };
  for (const [v, want] of Object.entries(real)) {
    const { rows, off } = stride(+v); const at = (k) => rows[k]; const lift = Math.max(...rows.map((r) => r.thigh)); const fold = Math.max(...rows.map((r) => r.knee)); const what = `${v} m/s`;
    assert.ok(at(off).knee < 36 && at(off).thigh < want.back, `${what}: he leaves the grass with the knee bent ${at(off).knee.toFixed(0)}, the thigh at ${at(off).thigh.toFixed(0)}`);
    assert.ok(at(0).knee < 30 && at(0).ahead > 0.1 && at(0).ahead < 0.36, `${what}: he comes down ${at(0).ahead.toFixed(2)} in front of himself, the knee bent ${at(0).knee.toFixed(0)}`);
    assert.ok(Math.max(...rows.slice(0, off).map((r) => r.knee)) < 56, `${what}: he sinks into his knee`);
    assert.ok(lift >= want.lift[0] && lift <= want.lift[1], `${what}: the knee lifted to ${lift.toFixed(0)}`); assert.ok(fold >= want.fold[0] && fold <= want.fold[1], `${what}: folded ${fold.toFixed(0)}`);
    const hips = rows.map((r) => r.hips); const bob = Math.max(...hips) - Math.min(...hips); assert.ok(bob > 0.015 && bob < 0.085, `${what}: his hips rise and fall ${bob.toFixed(3)}`);
    rows.forEach((r, k) => { assert.ok(r.toe > 0.02, `${what}: a toe under the grass`); if (k) { const p = rows[k - 1]; assert.ok(Math.abs(r.knee - p.knee) < 11 && Math.abs(r.thigh - p.thigh) < 6, `${what}: the leg jumps at ${k} %: knee ${p.knee.toFixed(0)} to ${r.knee.toFixed(0)}, thigh ${p.thigh.toFixed(0)} to ${r.thigh.toFixed(0)}`); } });
  }
});

test('his arms answer his legs: each goes forward with the leg of the other side', () => {
  for (const v of [1.2, 3, 7]) {
    const m = walker(straight(v), 9); let same = 0; const o = {};
    for (let t = 3; t < 7; t += 0.02) { const x = m.x(t * 10); const ahead = [0, 1].map((i) => Gait.foot(m, i, t, S, o).x - x); assert.ok(Math.abs(Gait.swing(m, 0, t) + Gait.swing(m, 1, t)) < 1e-6); if ((ahead[0] - ahead[1]) * Gait.swing(m, 0, t) > 0) same++; }
    assert.ok(same / 200 > 0.8, `${v} m/s: with his legs ${same / 2} % of the time`);
  }
});

test('his arms and shoulders go by his speed: a jogger does not swing them like a sprinter', () => {
  const q = new Float32Array(Body.NP); const { P } = Body; const deg = 180 / Math.PI;
  const at = (v) => {
    let lo = 9; let hi = -9; let turn = 0; let bent = 9;
    for (let k = 0; k < 60; k++) { const s = Math.sin((k / 30) * Math.PI); Body.runPose(q, v); Body.arms(q, v, s, -s, { arm: 1, elbow: 0 }, 0); lo = Math.min(lo, q[P.mL]); hi = Math.max(hi, q[P.mL]); turn = Math.max(turn, Math.abs(q[P.tw])); bent = Math.min(bent, q[P.eL]); assert.ok(q[P.mL] * s < q[P.mL] * s + 1); }
    return { span: (hi - lo) * deg, ahead: hi * deg, behind: -lo * deg, turn: turn * deg, bent: bent * deg };
  };
  const [walk, jog, run, sprint] = [1.2, 3, 5.5, 8].map(at); const say = JSON.stringify({ walk, jog, run, sprint });
  assert.ok(walk.span < 35 && walk.bent < 40, say); assert.ok(jog.span > 40 && jog.span < 70 && jog.bent > 60, say); assert.ok(run.span > jog.span + 10 && sprint.span > run.span + 10 && sprint.span < 125, say);
  for (const x of [jog, run, sprint]) assert.ok(x.behind > x.ahead && x.turn > 4 && x.turn < 16, say);
});

test('when he stops, both feet come down and stay down', () => {
  const m = walker((t) => [10 + 4 * Math.min(t, 2), 30], 6); const o = {};
  for (let t = 3; t < 5.5; t += 0.05) for (const i of [0, 1]) { Gait.foot(m, i, t, S, o); assert.equal(o.down, 1, `foot ${i} at ${t.toFixed(2)}`); }
});

test('legs keep their length on any footing, and nothing goes under the grass', () => {
  const J = new Float32Array(Body.NJ * 3); const q = new Float32Array(Body.NP); const { THIGH, SHIN } = Body;
  const m = walker(straight(6), 4); const feet = [{}, {}];
  for (let t = 0.5; t < 3.5; t += 0.03) {
    for (const i of [0, 1]) Gait.foot(m, i, t, S, feet[i]);
    Body.runPose(q, 6, 0); Body.standOn(J, q, S, m.x(t * 10), 30, 1, 0, 0, 0, 1.08, feet);
    for (const i of [0, 1]) {
      assert.ok(Math.abs(gap(joint(J, Body.HL + i), joint(J, Body.KL + i)) - THIGH * S) < 0.002, 'thigh');
      assert.ok(Math.abs(gap(joint(J, Body.KL + i), joint(J, Body.AL + i)) - SHIN * S) < 0.002, 'shin');
    }
    for (let j = 0; j < Body.NJ; j++) assert.ok(J[j * 3 + 2] > 0, `joint ${j} at ${J[j * 3 + 2].toFixed(2)}`);
  }
});

test('the working foot goes through the ball, either foot, for a pass, a shot and a trap', () => {
  for (const kind of ['pass', 'shot', 'trap']) for (const foot of [0, 1]) for (const turn of [-0.5, 0, 0.6]) {
    const ball = [20.62, 30 + (foot ? 0.12 : -0.12), 0.19]; const dx = Math.cos(turn); const dy = Math.sin(turn);
    const act = { kind, t: 1, foot, dx, dy, size: 1, px: 20, py: 30 }; const feet = [{ x: 20, y: 29.9, z: 0.1, yaw: 0, pitch: 0, down: 1 }, { x: 20, y: 30.1, z: 0.1, yaw: 0, pitch: 0, down: 1 }];
    const q = new Float32Array(Body.NP); const hip = { x: 0, y: 0, z: 0 };
    assert.ok(Actions.apply(act, 1, S, 20, 30, feet, q, hip, ball, ball) > 0.9);
    const f = feet[foot]; assert.ok(Math.hypot(f.x - ball[0], f.y - ball[1]) < 0.32, `${kind} ${foot}: ${Math.hypot(f.x - ball[0], f.y - ball[1]).toFixed(2)} m from the ball`);
    assert.ok(f.z < 0.35, `${kind}: foot at ${f.z.toFixed(2)} m`);
    assert.equal(Actions.apply(act, 0.4, S, 20, 30, feet, q, hip, ball, ball), 0, 'nothing long before');
    assert.equal(Actions.apply(act, 1.7, S, 20, 30, feet, q, hip, ball, ball), 0, 'nothing long after');
  }
});

test('the keeper: down on the grass after his dive, never through it, and on his feet at the end', () => {
  const top = {};
  for (const flat of [0, 1]) for (const dy of [-1, 1]) {
    const d = { dx: 0, dy, flat, rise: M.lerp(2.3, 0.35, flat), rest: 1.2, long: 1.5 };
    const J = new Float32Array(Body.NJ * 3); const q = new Float32Array(Body.NP);
    let highest = 0; let lay = 9;
    for (let t = -0.25; t < 2.7; t += 0.01) {
      const w = Actions.dive(J, d, t, S, 103, 34, -1, 0, q);
      assert.ok(w >= 0 && w <= 1);
      let low = 9;
      for (let j = 0; j < Body.NJ; j++) { assert.ok(Number.isFinite(J[j * 3 + 2])); low = Math.min(low, J[j * 3 + 2] - Body.THICK[j] * S); }
      assert.ok(low > -0.001, `through the grass at ${t.toFixed(2)}`);
      if (t > 0.9) assert.ok(low < 0.02, `floating ${low.toFixed(2)} m at ${t.toFixed(2)}`);
      if (t > 0.1 && t < 0.5) highest = Math.max(highest, J[2]);
      if (t > 0.9 && t < 1.2) lay = Math.min(lay, J[2]);
    }
    top[flat] = highest;
    assert.ok(lay < 0.4, `lying down his hip is at ${lay.toFixed(2)} m`);
    assert.ok(J[2] > 0.8 * S, 'up again');
  }
  assert.ok(top[0] > top[1] + 0.12, `a high ball takes him up: hip at ${top[0].toFixed(2)} m, ${top[1].toFixed(2)} m for a low one`);
});
