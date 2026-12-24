// Broadcast view: a player's skeleton. A pose (angles) and a place, or two feet to stand on, become 17 joints
// in world metres; everything else (drawing, shadows) starts from the joints.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth, cap } = isNode ? require('./view-math.js') : root.View.Math;

  // lengths of a man of 1.83 m, in his own units; S scales him
  const THIGH = 0.45; const SHIN = 0.43; const ANKLE = 0.08; const FOOT = 0.17; const HIP = 0.1;
  const TRUNK = 0.515; const SHOULDER = 0.19; const NECK = 0.194; const UPPER = 0.29; const FORE = 0.27;
  const LEG = (THIGH + SHIN) * 0.996; // as far as a leg reaches
  const SOFT = 0.955; // ...and from this share of it on ever less willingly

  // joints: L then R of each pair
  const HC = 0; const HL = 1; const KL = 3; const AL = 5; const TL = 7; const CH = 9; const SL = 10; const EL = 12; const WL = 14; const HD = 16;
  const NJ = 17;
  // how thick he is at each joint: what he rests on when he is down
  const THICK = [0.1, 0.1, 0.1, 0.055, 0.055, 0.05, 0.05, 0.035, 0.035, 0.1, 0.085, 0.085, 0.045, 0.045, 0.045, 0.045, 0.12];

  // pose: hip a, knee k (each leg), leg out s; arm m, elbow e, arm out o (each arm); trunk forward T and to the
  // side, shoulders turned tw, crouch drop, head, fly 1: the feet need not reach the ground. Radians, forward +.
  const P = { aL: 0, kL: 1, aR: 2, kR: 3, sL: 4, sR: 5, mL: 6, eL: 7, oL: 8, mR: 9, eR: 10, oR: 11, T: 12, side: 13, tw: 14, drop: 15, head: 16, fly: 17 };
  const NP = 18;
  const pose = (o) => { const q = new Float32Array(NP); Object.keys(o).forEach((k) => { q[P[k]] = o[k]; }); return q; };
  function blend(q, to, w, only) {
    if (w <= 0) return;
    if (only) for (let k = 0; k < only.length; k++) { const i = only[k]; q[i] += (to[i] - q[i]) * w; } else for (let i = 0; i < NP; i++) q[i] += (to[i] - q[i]) * w;
  }
  const ARMS = [P.mL, P.eL, P.oL, P.mR, P.eR, P.oR, P.head];

  const POSE = {
    ready: pose({ aL: 0.62, kL: 1.02, aR: 0.62, kR: 1.02, sL: 0.26, sR: 0.26, mL: 0.55, eL: 0.75, oL: 0.6, mR: 0.55, eR: 0.75, oR: 0.6, T: 0.42, head: -0.3 }),
    plane: pose({ kL: 0.2, kR: 0.2, mL: 0.15, eL: 0.1, oL: 1.42, mR: 0.15, eR: 0.1, oR: 1.42, T: 0.12, head: -0.35 }),
    cheer: pose({ kL: 0.1, kR: 0.1, sL: 0.1, sR: 0.1, mL: 2.7, eL: 0.25, oL: 0.35, mR: 2.7, eR: 0.25, oR: 0.35, T: -0.04, head: -0.25 }),
    embrace: pose({ kL: 0.1, kR: 0.1, sL: 0.1, sR: 0.1, mL: 1.35, eL: 0.45, oL: 0.4, mR: 1.2, eR: 0.55, oR: 0.4, T: 0.12, head: 0 }),
    sad: pose({ aL: 0.05, kL: 0.1, aR: 0.05, kR: 0.1, sL: 0.1, sR: 0.1, mL: -0.25, eL: 0.9, oL: 0.62, mR: -0.25, eR: 0.9, oR: 0.62, T: 0.2, head: 0.5 }),
    headBack: pose({ aL: -0.35, kL: 1.0, aR: -0.15, kR: 0.8, sL: 0.08, sR: 0.08, mL: 0.5, eL: 1.2, oL: 1.0, mR: 0.5, eR: 1.2, oR: 1.0, T: -0.3, head: -0.35, fly: 1 }),
    headHit: pose({ aL: 0.35, kL: 0.5, aR: 0.2, kR: 0.4, sL: 0.08, sR: 0.08, mL: -0.4, eL: 0.9, oL: 0.8, mR: -0.4, eR: 0.9, oR: 0.8, T: 0.5, head: 0.25, fly: 1 }),
  };

  // Upper body from a pose, hips at height h (own units), into L (forward, right, up).
  const L = new Float32Array(NJ * 3);
  const set = (j, f, r, u) => { L[j * 3] = f; L[j * 3 + 1] = r; L[j * 3 + 2] = u; };
  function upper(q, h) {
    const tw = q[P.tw]; const T = q[P.T]; const sd = q[P.side];
    set(HC, 0, 0, h);
    const cf = TRUNK * Math.sin(T); const cr = TRUNK * Math.sin(sd); const cu = h + TRUNK * Math.cos(T) * Math.cos(sd);
    set(CH, cf, cr, cu);
    const hp = T * 0.4 + q[P.head];
    set(HD, cf + NECK * Math.sin(hp), cr * 1.25, cu + NECK * Math.cos(hp));
    for (let i = 0; i < 2; i++) {
      const sg = i ? 1 : -1; const b = P.mL + i * 3;
      const m = q[b]; const e = q[b + 1]; const o = q[b + 2];
      set(HL + i, sg * HIP * Math.sin(-tw * 0.4), sg * HIP * Math.cos(tw * 0.4), h); // (the hips turn against the shoulders)
      const sf = cf + sg * SHOULDER * Math.sin(tw); const sr = cr + sg * SHOULDER * Math.cos(tw); const su = cu - 0.03;
      const ef = sf + UPPER * Math.sin(m) * Math.cos(o); const er = sr + sg * UPPER * Math.sin(o); const eu = su - UPPER * Math.cos(m) * Math.cos(o);
      // a bent arm swings across the body in front
      const o2 = lerp(o * 0.85, o * 0.3 - 0.42 * Math.max(0, m) * Math.min(1, e - 0.2), smooth(0.4, 0.9, e));
      set(SL + i, sf, sr, su);
      set(EL + i, ef, er, eu);
      set(WL + i, ef + FORE * Math.sin(m + e) * Math.cos(o2), er + sg * FORE * Math.sin(o2), eu - FORE * Math.cos(m + e) * Math.cos(o2));
    }
  }

  // A whole body from its pose, at (x, y) facing (hx, hy), zj off the ground. lie { b, dx, dy, z }: tipped over by
  // b towards (dx, dy) about the hips, which are at height z.
  function skeleton(out, q, S, x, y, hx, hy, zj, lie) {
    const ext = (a, k) => THIGH * Math.cos(a) + SHIN * Math.cos(a - k);
    const h = ANKLE + lerp(Math.max(ext(q[0], q[1]), ext(q[2], q[3])), (THIGH + SHIN) * 0.985, q[P.fly]) - q[P.drop];
    upper(q, h);
    for (let i = 0; i < 2; i++) {
      const sg = i ? 1 : -1; const a = q[i * 2]; const s = a - q[i * 2 + 1]; const sp = q[P.sL + i];
      const H = (HL + i) * 3;
      const kf = L[H] + THIGH * Math.sin(a); const kr = L[H + 1] + sg * THIGH * Math.sin(sp); const ku = h - THIGH * Math.cos(a) * Math.cos(sp);
      const af = kf + SHIN * Math.sin(s); const ar = kr + sg * SHIN * Math.sin(sp * 0.5); const au = ku - SHIN * Math.cos(s) * Math.cos(sp * 0.5);
      const t = clamp(s, -1.45, 0.4);
      set(KL + i, kf, kr, ku);
      set(AL + i, af, ar, au);
      set(TL + i, af + FOOT * Math.cos(t), ar + sg * 0.02, au - 0.035 + FOOT * Math.sin(t));
    }
    const c = lie ? Math.cos(lie.b) : 1; const s = lie ? Math.sin(lie.b) : 0;
    for (let j = 0; j < NJ; j++) {
      const f = L[j * 3] * S; const r = L[j * 3 + 1] * S; const u = L[j * 3 + 2] * S;
      const vx = f * hx - r * hy; const vy = f * hy + r * hx;
      if (!lie) { out[j * 3] = x + vx; out[j * 3 + 1] = y + vy; out[j * 3 + 2] = u + zj; continue; }
      const vz = u - h * S;
      const along = vx * lie.dx + vy * lie.dy; const across = -vx * lie.dy + vy * lie.dx;
      const n = along * c + vz * s;
      out[j * 3] = x + n * lie.dx - across * lie.dy;
      out[j * 3 + 1] = y + n * lie.dy + across * lie.dx;
      out[j * 3 + 2] = lie.z + vz * c - along * s;
    }
  }

  // The same body standing on given feet: hips at height hz (m), knees worked out from hip and ankle. feet:
  // [{ x, y, z (ankle), yaw, pitch }, ...] in the world. (lx, ly) leans what is above the hips.
  function standOn(out, q, S, x, y, hx, hy, lx, ly, hz, feet) {
    upper(q, hz / S);
    for (let j = 0; j < NJ; j++) {
      if (j >= KL && j < CH) continue;
      const f = L[j * 3] * S; const r = L[j * 3 + 1] * S; const u = L[j * 3 + 2] * S;
      const up = Math.max(0, u - hz) * 1.5;
      out[j * 3] = x + f * hx - r * hy + up * lx;
      out[j * 3 + 1] = y + f * hy + r * hx + up * ly;
      out[j * 3 + 2] = u;
    }
    const a = THIGH * S; const b = SHIN * S; const reach = LEG * S;
    for (let i = 0; i < 2; i++) {
      const sg = i ? 1 : -1; const H = (HL + i) * 3; const foot = feet[i];
      let dx = foot.x - out[H]; let dy = foot.y - out[H + 1]; let dz = foot.z - out[H + 2];
      let d = Math.hypot(dx, dy, dz) || 1e-6;
      const near = reach * SOFT;
      if (d > near) { const e = near + (reach - near) * (1 - Math.exp(-(d - near) / (reach - near))); const k = e / d; dx *= k; dy *= k; dz *= k; d = e; } // too far: the foot comes with him, and the knee never snaps straight
      const ux = dx / d; const uy = dy / d; const uz = dz / d;
      const along = (a * a - b * b + d * d) / (2 * d); const off = Math.sqrt(Math.max(0, a * a - along * along));
      // The knee bends forward: square to the leg, ahead of it when it hangs, below it when the heel is up behind him,
      // above it when the foot is up in front - and a little outwards.
      const uf = ux * hx + uy * hy; const out1 = 0.18 * sg; const side = (uy * hx - ux * hy) * out1;
      const px = -uz * hx - out1 * hy - side * ux; const py = -uz * hy + out1 * hx - side * uy; const pz = uf - side * uz;
      const pl = Math.hypot(px, py, pz) || 1;
      const K = (KL + i) * 3; const A = (AL + i) * 3; const T = (TL + i) * 3; const cp = Math.cos(foot.pitch) * FOOT * S;
      out[K] = out[H] + ux * along + (px / pl) * off;
      out[K + 1] = out[H + 1] + uy * along + (py / pl) * off;
      out[K + 2] = out[H + 2] + uz * along + (pz / pl) * off;
      out[A] = out[H] + dx; out[A + 1] = out[H + 1] + dy; out[A + 2] = out[H + 2] + dz;
      out[T] = out[A] + Math.cos(foot.yaw) * cp;
      out[T + 1] = out[A + 1] + Math.sin(foot.yaw) * cp;
      out[T + 2] = Math.max(0.03, out[A + 2] - 0.035 * S + Math.sin(foot.pitch) * FOOT * S);
    }
  }

  // His shadow on the grass, added to the path: the same limbs, sun.x / sun.y metres away per metre of height.
  // fine: every limb; otherwise the few that show from far away.
  const GX = new Float32Array(NJ); const GY = new Float32Array(NJ); const GR = new Float32Array(NJ);
  function shadow(ctx, cam, J, S, sun, fine) {
    for (let j = 0; j < NJ; j++) {
      const z = J[j * 3 + 2];
      if (!cam.at(J[j * 3] + z * sun.x, J[j * 3 + 1] + z * sun.y, 0)) return;
      GX[j] = cam.X; GY[j] = cam.Y; GR[j] = cam.S * S * 0.8;
    }
    const c = (a, b, ra, rb) => cap(ctx, GX[a], GY[a], ra * GR[a], GX[b], GY[b], rb * GR[b]);
    if (fine) { c(SL, SL + 1, 0.085, 0.085); c(SL, HL, 0.085, 0.1); c(SL + 1, HL + 1, 0.085, 0.1); }
    c(CH, HC, fine ? 0.13 : 0.2, fine ? 0.13 : 0.15);
    c(CH, HD, 0.1, 0.1);
    for (let i = 0; i < 2; i++) {
      c(HL + i, KL + i, 0.1, 0.065);
      c(KL + i, AL + i, 0.06, 0.048);
      if (fine) { c(AL + i, TL + i, 0.045, 0.035); c(SL + i, EL + i, 0.06, 0.045); c(EL + i, WL + i, 0.042, 0.035); } else c(SL + i, WL + i, 0.055, 0.04);
    }
    const r = 0.135 * GR[HD];
    ctx.moveTo(GX[HD] + r, GY[HD]); ctx.arc(GX[HD], GY[HD], r, 0, Math.PI * 2); ctx.closePath();
  }

  const running = (v) => smooth(0.9, 3.5, v); // 0 he walks .. 1 he runs

  // how he holds himself at a speed (m/s), arms hanging
  function runPose(q, v) {
    const mv = smooth(0.12, 1.1, v); const rf = running(v);
    q.fill(0);
    q[P.sL] = lerp(0.09, 0.02, mv); q[P.sR] = q[P.sL];
    q[P.mL] = 0.05; q[P.mR] = 0.05; q[P.eL] = 0.22; q[P.eR] = 0.22;
    q[P.oL] = lerp(0.14, 0.2, rf); q[P.oR] = q[P.oL];
    q[P.T] = 0.03 + 0.085 * smooth(1.2, 4.4, v) + 0.1 * smooth(4.5, 8, v);
    q[P.head] = -0.12 * rf;
  }

  // left, right: -1..1, how far each arm is behind him or in front; own: his habits { arm, elbow }; ball: 0..1 at his feet
  const swingAt = (v) => (v < 2 ? lerp(0.12, 0.4, smooth(0.3, 2, v)) : v < 5 ? lerp(0.4, 0.66, (v - 2) / 3) : lerp(0.66, 0.95, Math.min(1, (v - 5) / 3)));
  function arms(q, v, left, right, own, ball) {
    const mv = smooth(0.12, 1.1, v); const run = smooth(1.2, 2.4, v); const swing = mv * swingAt(v) * own.arm * lerp(1, 0.75, ball);
    const apart = lerp(lerp(0.05, 0.13, running(v)), 0.42, ball * mv); const bend = 0.26 + (1.28 + own.elbow * 0.6 + 0.16 * smooth(3, 8, v)) * run;
    for (let i = 0; i < 2; i++) {
      const s = i ? right : left;
      q[P.mL + i * 3] = 0.02 - 0.3 * run + swing * s;
      q[P.eL + i * 3] = bend + 0.1 * (1 - run) * mv * Math.max(0, s) + run * s * (s > 0 ? 0.36 : 0.16);
      q[P.oL + i * 3] = apart - 0.07 * run * s;
    }
    q[P.tw] = mv * (right - left) * (v < 2 ? 0.055 : lerp(0.07, 0.115, smooth(2, 8, v)));
  }

  const api = { THIGH, SHIN, ANKLE, LEG, HC, HL, KL, AL, TL, CH, SL, EL, WL, HD, NJ, NP, THICK, P, ARMS, POSE, pose, blend, running, runPose, arms, skeleton, standOn, shadow };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Body = api; }
})(typeof window !== 'undefined' ? window : globalThis);
