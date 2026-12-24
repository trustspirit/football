// Broadcast view: how a player looks. His joints (Body) get clothes that hang, boots, a head with a face and hair of
// his own (Looks). Two tones each, [in the shade, in the light]; drawn in the order of depth, on one ink outline.
//   draw(ctx, cam, J, S, kit, no, { dpr, look, face, shade, dim, joy })
//     face   [x, y] the way he looks, or null: the way his shoulders are turned
//     shade  -1 / +1: the side of the picture away from the sun; dim: he stands in the shadow of the stand
//     joy    his mouth is open
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { lerp, smooth, cap } = isNode ? require('./view-math.js') : root.View.Math;
  const { HL, KL, AL, TL, CH, SL, EL, WL, HD, NJ } = isNode ? require('./view-body.js') : root.View.Body;
  const HR = HL + 1; const KR = KL + 1; const AR = AL + 1; const SR = SL + 1; const ER = EL + 1; const WR = WL + 1;
  const TAU = Math.PI * 2;

  const PAPER = '#f7f3e9'; const PAPER_D = '#b5ad9b'; const INK = '#151515';
  const KIT = {
    home: { shirt: ['#a32f14', '#d94822'], shorts: ['#0e0e0e', '#282421'], sock: ['#a32f14', '#d94822'], trim: [PAPER_D, PAPER], boot: [PAPER_D, PAPER], num: ['#a32f14', INK], band: true },
    away: { shirt: ['#142d6c', '#2350b4'], shorts: ['#b9b19f', '#f5f1e6'], sock: ['#142d6c', '#2350b4'], trim: [PAPER_D, PAPER], boot: ['#a07c26', '#efc24a'], num: [PAPER_D, PAPER] },
    homeGK: { shirt: ['#a97f22', '#e8b83f'], shorts: ['#0e0e0e', '#282421'], sock: ['#a97f22', '#e8b83f'], trim: ['#0b0b0b', INK], boot: [PAPER_D, PAPER], num: [INK, INK], glove: ['#a59d8b', PAPER], long: true },
    awayGK: { shirt: ['#aaa18d', '#ece5d5'], shorts: ['#aaa18d', '#ece5d5'], sock: ['#aaa18d', '#ece5d5'], trim: ['#a32f14', '#d94822'], boot: ['#111111', '#282421'], num: [INK, INK], glove: ['#a32f14', '#d94822'], long: true },
    ref: { shirt: ['#0b0b0b', '#262321'], shorts: ['#0b0b0b', '#262321'], sock: ['#a97f22', '#e8b83f'], trim: ['#a97f22', '#e8b83f'], boot: ['#111111', '#262321'], num: [INK, INK] },
  };
  const SKIN = { 1: ['#c78e6f', '#f0c4a4'], 2: ['#bb8260', '#e6b28c'], 3: ['#b88459', '#e2b186'], 4: ['#8f6040', '#bd875c'], 5: ['#68412a', '#8f5f3e'], 6: ['#452b1d', '#6a4531'] };
  const HAIR = { black: '#1d1917', dark: '#35251b', brown: '#583c27', ginger: '#b06f3a', blond: '#d8b066', light: '#94703f', grey: '#8d8880' };
  const BROW = { blond: '#9a7838', ginger: '#7d4a26' };
  // how low the hair comes, by the angle away from the face (degrees: share of the head's half height, up is +)
  const LINE = {
    short: [[0, 0.5], [35, 0.46], [62, 0.28], [80, 0], [100, -0.1], [130, -0.48], [180, -0.62]],
    mop: [[0, 0.27], [35, 0.24], [62, 0.08], [80, -0.16], [100, -0.26], [130, -0.56], [180, -0.72]],
    fade: [[0, 0.54], [35, 0.52], [62, 0.42], [80, 0.32], [100, 0.26], [130, 0.14], [180, 0.04]],
    curly: [[0, 0.44], [35, 0.4], [62, 0.24], [80, 0.02], [100, -0.08], [130, -0.44], [180, -0.6]],
    bun: [[0, 0.62], [35, 0.55], [62, 0.32], [80, 0.04], [100, -0.05], [130, -0.4], [180, -0.55]],
    afro: [[0, 0.4], [35, 0.36], [62, 0.16], [80, -0.06], [100, -0.16], [130, -0.5], [180, -0.66]],
    long: [[0, 0.5], [35, 0.42], [62, 0.14], [80, -0.24], [100, -0.55], [130, -0.9], [180, -1]],
    wild: [[0, 0.44], [35, 0.36], [62, 0.06], [80, -0.34], [100, -0.62], [130, -0.92], [180, -1]],
    dreads: [[0, 0.48], [35, 0.42], [62, 0.18], [80, -0.14], [100, -0.42], [130, -0.8], [180, -0.95]],
    helmet: [[0, 0.34], [35, 0.28], [62, -0.12], [80, -0.5], [100, -0.62], [130, -0.7], [180, -0.75]],
    buzz: [[0, 0.55], [35, 0.5], [62, 0.34], [80, 0.06], [100, -0.06], [130, -0.45], [180, -0.6]],
  };
  const PUFF = { short: 0.012, mop: 0.022, fade: 0.016, curly: 0.022, bun: 0.01, buzz: 0.004, afro: 0.04, long: 0.018, wild: 0.042, dreads: 0.016, helmet: 0.02 }; // how far it stands off
  const lineAt = (pts, deg) => {
    for (let i = 1; i < pts.length; i++) if (deg <= pts[i][0]) { const a = pts[i - 1]; const b = pts[i]; return lerp(a[1], b[1], (deg - a[0]) / (b[0] - a[0])); }
    return pts[pts.length - 1][1];
  };

  // ---------- the man being drawn ----------
  const X = new Float32Array(NJ); const Y = new Float32Array(NJ); const R = new Float32Array(NJ); const Z = new Float32Array(NJ); // joints in the picture; R: px per his metre there
  let ctx = null; let kit = null; let skin = null; let look = null;
  let s = 0; let shade = 1; let tone = 1; let fine = false; let close = false; let inkW = 1; // s: px per his metre
  const T = { x: 0, y: 0, dx: 0, dy: 0, nx: 0, ny: 0, len: 0, across: 0, top: 0, chest: 0, waist: 0, hem: 0 }; // his trunk: from the shoulders' middle (dx, dy) down to the hips', (nx, ny) across
  const G = { w: 0, h: 0, puff: 0, chin: 0, side: 0, front: 0, yaw: 0, roll: 0, pts: null, bun: false, bx: 0, by: 0, br: 0 }; // his head

  const fill = (col) => { ctx.fillStyle = col; ctx.fill(); };
  const start = () => ctx.beginPath();
  const draws = (col, w) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.stroke(); };
  const px = (a, b, k) => X[a] + (X[b] - X[a]) * k;
  const py = (a, b, k) => Y[a] + (Y[b] - Y[a]) * k;
  const limb = (a, b, ra, rb) => cap(ctx, X[a], Y[a], ra * R[a], X[b], Y[b], rb * R[b]);
  const part = (a, b, k0, k1, ra, rb) => cap(ctx, px(a, b, k0), py(a, b, k0), ra * R[a], px(a, b, k1), py(a, b, k1), rb * R[b]);

  // cloth: round where it hangs from, cut across at the hem
  function loose(a, b, k0, k1, ra, rb, sag) {
    const ax = px(a, b, k0); const ay = py(a, b, k0); const bx = px(a, b, k1); const by = py(a, b, k1); const p = ra * R[a]; const q = rb * R[b];
    const l = Math.hypot(bx - ax, by - ay) || 1; const ux = (bx - ax) / l; const uy = (by - ay) / l; const at = Math.atan2(uy, ux);
    ctx.moveTo(ax - uy * p, ay + ux * p);
    ctx.arc(ax, ay, p, at + Math.PI / 2, at + Math.PI * 1.5);
    ctx.lineTo(bx + uy * q, by - ux * q);
    ctx.quadraticCurveTo(bx + ux * sag * s, by + uy * sag * s, bx - uy * q, by + ux * q);
    ctx.closePath();
  }

  // ---------- shapes of the parts ----------
  // a place on the trunk: k down it (0 shoulders, 1 hips), w px to the side
  const tx = (k, w) => T.x + T.dx * T.len * k + T.nx * w;
  const ty = (k, w) => T.y + T.dy * T.len * k + T.ny * w;
  const move = (k, w) => ctx.moveTo(tx(k, w), ty(k, w));
  const line = (k, w) => ctx.lineTo(tx(k, w), ty(k, w));
  const curve = (k, w, k2, w2) => ctx.quadraticCurveTo(tx(k, w), ty(k, w), tx(k2, w2), ty(k2, w2));
  function shirt() {
    const neck = 0.066 * s;
    move(-0.105, -neck); line(-0.105, neck);
    curve(-0.065, T.top * 0.72, 0.01, T.top); line(0.28, T.chest); curve(0.7, T.waist, 1.08, T.hem);
    curve(1.15, 0, 1.08, -T.hem);
    curve(0.7, -T.waist, 0.28, -T.chest); line(0.01, -T.top); curve(-0.065, -T.top * 0.72, -0.105, -neck);
    ctx.closePath();
  }
  const shorts = (i) => loose(HL + i, KL + i, -0.04, 0.6, 0.1, 0.094, 0.02);
  const thigh = (i) => part(HL + i, KL + i, 0.4, 1, 0.07, 0.05);
  const calf = (i) => { part(KL + i, AL + i, 0, 0.32, 0.05, 0.056); part(KL + i, AL + i, 0.32, 1, 0.056, 0.035); };
  const boot = (i) => { const a = AL + i; const b = TL + i; cap(ctx, X[a] - (X[b] - X[a]) * 0.3, Y[a] - (Y[b] - Y[a]) * 0.3 + 0.012 * s, 0.044 * R[a], X[b], Y[b], 0.033 * R[b]); };
  const upperArm = (i) => limb(SL + i, EL + i, 0.042, 0.037);
  const foreArm = (i) => limb(EL + i, WL + i, 0.038, 0.027);
  const sleeve = (i) => loose(SL + i, EL + i, 0, kit.long ? 1 : 0.6, 0.066, kit.long ? 0.052 : 0.068, 0.012);
  function hand(i) {
    const w = WL + i; const e = EL + i; const l = Math.hypot(X[w] - X[e], Y[w] - Y[e]) || 1; const k = (0.03 * s) / l;
    const x = X[w] + (X[w] - X[e]) * k; const y = Y[w] + (Y[w] - Y[e]) * k; const r = (kit.glove ? 0.056 : 0.036) * R[w];
    ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); ctx.closePath();
  }
  const neck = () => limb(CH, HD, 0.062, 0.055);

  // the head, around its own middle: round above, narrowing to the chin
  function skull() {
    const { w, h, chin } = G;
    ctx.moveTo(-w, -0.08 * h);
    ctx.bezierCurveTo(-w, -0.72 * h, -0.6 * w, -h, 0, -h); ctx.bezierCurveTo(0.6 * w, -h, w, -0.72 * h, w, -0.08 * h);
    ctx.bezierCurveTo(w, 0.42 * h, 0.6 * w + chin, 0.98 * h, chin, h); ctx.bezierCurveTo(-0.6 * w + chin, 0.98 * h, -w, 0.42 * h, -w, -0.08 * h);
    ctx.closePath();
  }
  const HAIR_N = 10;
  function hair(puff, pts) { // from the hairline up over the top
    const { w, h, yaw } = G; let x0 = 0; let y0 = 0; let x1 = 0; let y1 = 0;
    for (let i = 0; i <= HAIR_N; i++) {
      const a = -1 + (2 * i) / HAIR_N; const b = Math.asin(a) - yaw; const away = Math.abs(Math.atan2(Math.sin(b), Math.cos(b))) * 57.3;
      const v = -lineAt(pts, away); const x = Math.sign(a) * Math.min(Math.abs(a), Math.sqrt(Math.max(0.06, 1 - v * v))) * w; const y = v * h;
      if (i) ctx.lineTo(x, y); else { ctx.moveTo(x, y); x0 = x; y0 = y; }
      x1 = x; y1 = y;
    }
    ctx.ellipse(0, 0, w + puff, h + puff, 0, Math.atan2(y1 / (h + puff), x1 / (w + puff)), Math.atan2(y0 / (h + puff), x0 / (w + puff)), true);
    ctx.closePath();
  }
  function curls(big) {
    const n = 9; const r = 0.034 * R[HD] * big;
    for (let i = 0; i <= n; i++) {
      const a = Math.PI + 0.1 + (i / n) * (Math.PI - 0.2); const x = Math.cos(a) * (G.w + G.puff) * 0.9; const y = Math.sin(a) * (G.h + G.puff) * 0.9;
      ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); ctx.closePath();
    }
  }
  // Hair that hangs down behind him: in one piece, or in locks. Seen from the front it is behind his neck.
  const hangs = () => look.cut === 'long' || look.cut === 'dreads' || look.cut === 'wild'; const round = () => (look.cut === 'curly' ? 1 : look.cut === 'afro' ? 1.35 : look.cut === 'wild' ? 1.5 : 0); // curls of this size
  function mane() {
    const { h, side } = G; const w = G.w + G.puff; const x = -side * G.w * 0.42; const k = lerp(1, 0.82, Math.abs(side));
    if (look.cut === 'wild') { // curls all round, down to the shoulders
      for (let i = 0; i < 9; i++) { const a = -0.35 + (i / 8) * (Math.PI + 0.7); const r = 0.4 * w; const cx = x * 0.6 + Math.cos(a) * w * 1.12; const cy = 0.35 * h + Math.sin(a) * h * 0.86; ctx.moveTo(cx + r, cy); ctx.arc(cx, cy, r, 0, TAU); ctx.closePath(); }
      ctx.moveTo(x * 0.6 + w * 1.1, 0.4 * h); ctx.ellipse(x * 0.6, 0.4 * h, w * 1.1, h * 0.86, 0, 0, TAU); ctx.closePath();
      return;
    }
    if (look.cut === 'long') {
      ctx.moveTo(x - w * k, -0.2 * h);
      ctx.bezierCurveTo(x - w * k * 1.12, 0.6 * h, x - w * k * 1.08, 1.2 * h, x - w * k * 0.72, 1.52 * h);
      ctx.quadraticCurveTo(x, 1.72 * h, x + w * k * 0.72, 1.52 * h);
      ctx.bezierCurveTo(x + w * k * 1.08, 1.2 * h, x + w * k * 1.12, 0.6 * h, x + w * k, -0.2 * h);
      ctx.closePath();
      return;
    }
    for (let i = 0; i < 6; i++) { const a = -1 + (2 * i) / 5; const x0 = x + a * w * k * 0.86; cap(ctx, x0, -0.1 * h, 0.17 * w, x0 + a * 0.1 * w, (1.06 + (i % 2) * 0.16 - Math.abs(a) * 0.1) * h, 0.12 * w); }
  }
  const bun = () => { ctx.moveTo(G.bx + G.br, G.by); ctx.arc(G.bx, G.by, G.br, 0, TAU); };
  const headUp = () => { ctx.save(); ctx.translate(X[HD], Y[HD]); ctx.rotate(G.roll); };

  // ---------- the parts, painted ----------
  function outline() { // ink behind it all: one silhouette
    ctx.fillStyle = INK; ctx.strokeStyle = INK; ctx.lineWidth = inkW * 2; ctx.lineJoin = 'round';
    start(); shirt(); neck();
    for (let i = 0; i < 2; i++) { shorts(i); thigh(i); calf(i); boot(i); sleeve(i); upperArm(i); foreArm(i); hand(i); }
    ctx.fill(); ctx.stroke();
    headUp();
    start(); skull(); if (look.cut !== 'bald') hair(G.puff, G.pts); if (G.bun) bun(); ctx.fill(); ctx.stroke();
    if (hangs()) { start(); mane(); ctx.fill(); ctx.stroke(); }
    if (round()) { start(); curls(round()); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  }
  // the shaded side of a limb
  function shaded(col, a, b, k0, k1, ra, rb) {
    if (!fine || !tone) return;
    const o = shade * 0.5;
    start(); cap(ctx, px(a, b, k0) + o * ra * s, py(a, b, k0), ra * s * 0.5, px(a, b, k1) + o * rb * s, py(a, b, k1), rb * s * 0.5); fill(col[0]);
  }
  function across(a, b, k, r, w) { // a stripe across a limb
    const lx = X[b] - X[a]; const ly = Y[b] - Y[a]; const l = Math.hypot(lx, ly) || 1; const mx = (-ly / l) * r; const my = (lx / l) * r;
    start(); ctx.moveTo(px(a, b, k) - mx, py(a, b, k) - my); ctx.lineTo(px(a, b, k) + mx, py(a, b, k) + my); draws(kit.trim[tone], w);
  }
  function leg(i) {
    const h = HL + i; const k = KL + i; const a = AL + i; const t = TL + i;
    start(); thigh(i); fill(skin[tone]); shaded(skin, h, k, 0.5, 1, 0.062, 0.05);
    start(); calf(i); fill(kit.sock[tone]); shaded(kit.sock, k, a, 0.12, 0.9, 0.054, 0.036);
    if (fine) { start(); part(k, a, 0.05, 0.12, 0.052, 0.053); fill(kit.trim[tone]); }
    start(); ctx.moveTo(X[k] + 0.047 * s, Y[k]); ctx.arc(X[k], Y[k], 0.047 * s, 0, TAU); fill(skin[tone]);
    start(); boot(i); fill(kit.boot[tone]);
    if (close) { start(); ctx.moveTo(X[a] - (X[t] - X[a]) * 0.45, Y[a] + 0.05 * s); ctx.lineTo(X[t], Y[t] + 0.028 * s); draws('rgba(21,21,21,0.55)', 0.014 * s); }
    start(); shorts(i); fill(kit.shorts[tone]); shaded(kit.shorts, h, k, 0.05, 0.56, 0.1, 0.092);
    if (close) across(h, k, 0.55, 0.085 * R[k], 0.013 * s);
  }
  function arm(i, near) {
    const a = SL + i; const e = EL + i;
    if (near && fine) { start(); sleeve(i); foreArm(i); draws(INK, inkW * 1.6); }
    start(); upperArm(i); foreArm(i); fill((kit.long ? kit.shirt : skin)[tone]); shaded(kit.long ? kit.shirt : skin, e, WL + i, 0, 1, 0.036, 0.026);
    start(); hand(i); fill((kit.glove || skin)[tone]);
    start(); sleeve(i); fill(kit.shirt[tone]); shaded(kit.shirt, a, e, 0, kit.long ? 1 : 0.55, 0.062, 0.062);
    if (close && !kit.long) across(a, e, 0.54, 0.06 * s, 0.014 * s);
  }

  let NUMBERS = {};
  const forget = () => { NUMBERS = {}; }; // (drawn before their font was there)
  function number(no, col) {
    const key = no + col;
    if (!NUMBERS[key]) {
      const c = document.createElement('canvas'); c.width = 96; c.height = 84; const g = c.getContext('2d');
      g.font = '400 76px Anton, Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = col; g.fillText(String(no), 48, 46);
      NUMBERS[key] = c;
    }
    return NUMBERS[key];
  }
  function trunk(no, dpr) {
    const back = T.across > 0;
    start(); limb(HL, HR, 0.1, 0.1); fill(kit.shorts[tone]);
    start(); shirt(); fill(kit.shirt[tone]);
    if (tone) { // his side away from the sun
      const d = shade;
      start(); move(-0.02, d * T.top * 0.5); line(0.02, d * T.top); line(0.28, d * T.chest); curve(0.7, d * T.waist, 1.08, d * T.hem); line(1.1, d * T.hem * 0.42); curve(0.6, d * T.waist * 0.52, -0.02, d * T.top * 0.5);
      fill(kit.shirt[0]);
    }
    if (kit.band) { // the hoop
      const w = T.chest; const v = lerp(T.chest, T.waist, 0.45);
      start(); move(0.3, -w); curve(0.34, 0, 0.3, w); line(0.5, v); curve(0.54, 0, 0.5, -v); ctx.closePath(); fill(kit.trim[tone]);
    }
    if (fine && tone) { const d = -shade; start(); move(0.66, d * T.waist * 0.8); line(0.8, d * T.waist * 0.15); move(0.86, d * T.waist * 0.9); line(0.96, d * T.waist * 0.3); draws(kit.shirt[0], 0.011 * s); } // folds
    if (no && back && T.across > 0.05 * s && s > 19) {
      const k = (T.across / 0.175) * 0.0036; const v = 0.0072 * T.len; const at = kit.band ? 0.4 : 0.42;
      ctx.setTransform(T.nx * k * dpr, T.ny * k * dpr, T.dx * v * dpr, T.dy * v * dpr, tx(at, 0) * dpr, ty(at, 0) * dpr);
      ctx.drawImage(number(no, kit.num[tone]), -48, -42);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (fine) { start(); move(-0.085, -0.055 * s); curve(back ? -0.05 : 0.03, 0, -0.085, 0.055 * s); draws(kit.trim[tone], 0.022 * s); } // collar
  }

  function beard() {
    const { w, h, chin } = G; const q = G.side * w * 0.7;
    start(); ctx.moveTo(-w * 0.97, 0.16 * h);
    ctx.bezierCurveTo(-w * 0.95, 0.5 * h, -0.6 * w + chin, 0.98 * h, chin, h); ctx.bezierCurveTo(0.6 * w + chin, 0.98 * h, w * 0.95, 0.5 * h, w * 0.97, 0.16 * h);
    ctx.quadraticCurveTo(w * 0.8, 0.6 * h, q + w * 0.36, 0.66 * h); ctx.lineTo(q - w * 0.36, 0.66 * h); ctx.quadraticCurveTo(-w * 0.8, 0.6 * h, -w * 0.97, 0.16 * h);
    if (G.front > 0.2) { // the moustache
      ctx.moveTo(q + w * 0.34, 0.47 * h); ctx.quadraticCurveTo(q, 0.34 * h, q - w * 0.34, 0.47 * h);
      ctx.lineTo(q - w * 0.3, 0.41 * h); ctx.quadraticCurveTo(q, 0.27 * h, q + w * 0.3, 0.41 * h);
    }
    ctx.globalAlpha = look.beard; fill(HAIR[look.hair]); ctx.globalAlpha = 1;
  }
  function face(joy) { // ears, eyes, brows, nose, mouth: set round the head, so they turn with it
    const { w, h, side, front, yaw } = G;
    for (let e = -1; e < 2; e += 2) {
      const a = yaw + e * 1.5; if (Math.cos(a) <= -0.2) continue;
      start(); ctx.ellipse(Math.sin(a) * w * 0.97, 0.08 * h, w * 0.13, h * 0.17, 0, 0, TAU); fill(skin[0]);
    }
    for (let e = -1; e < 2; e += 2) {
      const a = yaw + e * 0.42; const f = Math.cos(a); if (f < 0.12) continue; const x = Math.sin(a) * w * 0.93;
      start(); ctx.ellipse(x, 0.03 * h, w * 0.115 * Math.max(0.45, f), h * 0.075, 0, 0, TAU); fill('#1a1512');
      start(); ctx.moveTo(x - w * 0.2 * f, -0.15 * h); ctx.lineTo(x + w * 0.2 * f, -0.16 * h); draws(BROW[look.hair] || '#201a17', h * 0.075);
    }
    if (front <= 0.1) return;
    start(); ctx.moveTo(side * w * 0.98, 0.08 * h); ctx.lineTo(side * w * 1.02 + w * 0.05, 0.27 * h); draws(skin[0], h * 0.07);
    const x = side * w * 0.8;
    start();
    if (joy) { ctx.ellipse(x, 0.56 * h, w * 0.3 * Math.max(0.5, front), h * 0.17, 0, 0, TAU); fill('#5a2018'); } else { ctx.moveTo(x - w * 0.24 * front, 0.54 * h); ctx.lineTo(x + w * 0.24 * front, 0.54 * h); draws('#7c4334', h * 0.06); }
  }
  function head(joy) {
    const { w, h, side, front } = G; const col = look.cut === 'helmet' ? '#23262e' : HAIR[look.hair]; const behind = G.bun && front > 0; const down = hangs();
    if (down && front > -0.25) { headUp(); start(); mane(); fill(col); ctx.restore(); }
    start(); neck(); fill(tone && front <= -0.2 ? skin[1] : skin[0]);
    headUp();
    if (behind) { start(); bun(); fill(col); }
    start(); skull(); fill(skin[tone]);
    if (fine && tone) { ctx.save(); start(); skull(); ctx.clip(); start(); ctx.ellipse(shade * w * 1.12, 0.1 * h, w * 0.62, h * 1.2, 0, 0, TAU); fill(skin[0]); ctx.restore(); }
    if (fine && Math.abs(side) > 0.45 && front > -0.6) { // the nose in profile
      const g = Math.sign(side) * w; start(); ctx.moveTo(g * 0.9, -0.1 * h); ctx.lineTo(g * (1 + 0.2 * smooth(0.45, 0.95, Math.abs(side))), 0.2 * h); ctx.lineTo(g * 0.92, 0.32 * h); fill(skin[tone]);
    }
    if (look.beard && front > -0.35) beard();
    if (fine) face(joy);
    if (look.cut === 'fade') { start(); hair(0.003 * R[HD], LINE.short); ctx.globalAlpha = 0.45; fill(col); ctx.globalAlpha = 1; }
    if (look.cut !== 'bald') { start(); hair(G.puff, G.pts); if (look.cut === 'buzz') ctx.globalAlpha = 0.86; fill(col); ctx.globalAlpha = 1; } else if (look.skin < 5) { start(); hair(0.002 * R[HD], LINE.buzz); ctx.globalAlpha = 0.13; fill(HAIR[look.hair]); ctx.globalAlpha = 1; } // (a shaved head keeps its shadow)
    if (round()) { start(); curls(round()); fill(col); }
    if (down && front <= -0.25) { start(); mane(); fill(col); }
    if (look.tips && down) { start(); const x = -side * w * 0.42; for (let i = 0; i < 6; i++) { const a = -1 + (2 * i) / 5; const x0 = x + a * (w + G.puff) * lerp(1, 0.82, Math.abs(side)) * 0.86; const y1 = (1.06 + (i % 2) * 0.16 - Math.abs(a) * 0.1) * h; cap(ctx, x0 + a * 0.07 * w, 0.72 * h, 0.13 * w, x0 + a * 0.1 * w, y1, 0.12 * w); } fill(look.tips); } // (the ends of his locks)
    if (look.band && fine) { start(); ctx.moveTo(-w * 0.99, -0.3 * h); ctx.quadraticCurveTo(0, (front > 0 ? -0.62 : -0.2) * h, w * 0.99, -0.3 * h); draws(look.band, 0.13 * h); }
    if (G.bun && !behind) { start(); bun(); fill(col); }
    ctx.restore();
  }

  // ---------- all of him ----------
  const PARTS = [{ z: 0, k: 0 }, { z: 0, k: 1 }, { z: 0, k: 2 }, { z: 0, k: 3 }]; // left arm, right arm, trunk, head
  const deeper = (a, b) => b.z - a.z;
  function draw(context, cam, J, S, itsKit, no, o) {
    for (let j = 0; j < NJ; j++) {
      if (!cam.at(J[j * 3], J[j * 3 + 1], J[j * 3 + 2])) return;
      X[j] = cam.X; Y[j] = cam.Y; R[j] = cam.S * S; Z[j] = cam.Z;
    }
    s = R[CH];
    if (X[CH] < -4 * s || X[CH] > cam.w + 4 * s || Y[CH] < -4 * s || Y[CH] > cam.h + 4 * s) return;
    ctx = context; kit = itsKit; look = o.look; skin = SKIN[look.skin] || SKIN[3]; shade = o.shade; tone = o.dim ? 0 : 1;
    fine = s > 30; close = s > 52; inkW = Math.max(0.75, 0.0125 * s);

    // his trunk, as wide as it shows from here
    T.x = (X[SL] + X[SR]) / 2; T.y = (Y[SL] + Y[SR]) / 2;
    const hx = (X[HL] + X[HR]) / 2 - T.x; const hy = (Y[HL] + Y[HR]) / 2 - T.y; const l = Math.hypot(hx, hy) || 1;
    T.dx = hx / l; T.dy = hy / l; T.nx = T.dy; T.ny = -T.dx; T.len = Math.max(l, 0.2 * s);
    T.across = ((X[SR] - X[SL]) * T.nx + (Y[SR] - Y[SL]) * T.ny) / 2; // +: we see his back
    const an = Math.abs(T.across);
    T.top = Math.hypot(an * 0.92, 0.088 * s) + 0.022 * s; T.chest = Math.hypot(an * 0.86, 0.108 * s) + 0.006 * s;
    T.waist = Math.hypot(an * 0.62, 0.092 * s) + 0.006 * s; T.hem = Math.hypot(an * 0.68, 0.104 * s) + 0.014 * s;

    // his head, and how it is turned to us (yaw 0: he looks at us, +: to the right of the picture)
    let ux = X[HD] - X[CH]; let uy = Y[HD] - Y[CH]; const ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
    let fx = o.face ? o.face[0] : J[SR * 3 + 1] - J[SL * 3 + 1]; let fy = o.face ? o.face[1] : J[SL * 3] - J[SR * 3];
    const fl = Math.hypot(fx, fy) || 1; fx /= fl; fy /= fl;
    const rh = R[HD];
    G.roll = Math.atan2(ux, -uy); G.yaw = Math.atan2(fx * cam.rx + fy * cam.ry, -(fx * cam.fx + fy * cam.fy)); G.front = Math.cos(G.yaw); G.side = Math.sin(G.yaw);
    G.w = rh * lerp(0.092, 0.101, Math.abs(G.side)); G.h = rh * 0.126; G.chin = G.side * 0.24 * G.w; G.pts = LINE[look.cut] || LINE.short; G.puff = (PUFF[look.cut] || PUFF.short) * rh;
    G.bun = look.cut === 'bun'; G.bx = -G.side * G.w * 1.02; G.by = -G.h * 0.42; G.br = 0.05 * rh;

    outline();
    const first = Z[KL] + Z[AL] > Z[KR] + Z[AR] ? 0 : 1; leg(first); leg(1 - first);
    const mid = (Z[CH] + Z[0]) / 2;
    for (const p of PARTS) p.z = p.k === 0 ? (Z[SL] + Z[EL] + Z[WL]) / 3 : p.k === 1 ? (Z[SR] + Z[ER] + Z[WR]) / 3 : p.k === 2 ? mid : Z[HD] - 0.03;
    PARTS.sort(deeper);
    for (const p of PARTS) { if (p.k === 2) trunk(no, o.dpr); else if (p.k === 3) head(o.joy); else arm(p.k, p.z < mid); }
  }

  const api = { draw, forget, KIT, HAIR, SKIN, CUTS: [...Object.keys(LINE), 'bald'] };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Man = api; }
})(typeof window !== 'undefined' ? window : globalThis);
