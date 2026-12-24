// Broadcast view: the ground. Pitch, type on the grass, stands with a crowd, boards, goals with nets, paper thrown
// from the stands. Everything that is lettering or a person in the stands is drawn once, in build(); in a match only
// plain shapes and pictures are left. (In WebKit a long path costs far more than several short ones, and a picture
// cut into many tiles more still: 800 tiles of lettering took 60 ms a frame.)
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const { clamp, lerp, smooth, rng, polyPath, poly, decal } = isNode ? require('./view-math.js') : root.View.Math;
  const W = 105; const H = 68; const MID = 34;
  const POST0 = 30.34; const POST1 = 37.66; const BAR = 2.44; const NET_BACK = 2.05; const NET_TOP = 0.95;
  const TAU = Math.PI * 2;
  const SUN = { x: 1.12, y: -0.86 }; // where a shadow falls, per metre of height (low sun behind the main stand's left end)
  const COL = {
    paper: '#f2ede2', paper2: '#e8e1d1', ink: '#151515', home: '#d4421e', away: '#1c3f94',
    grassA: '#4d8a52', grassB: '#437d49', out: '#3c7043', track: '#b9ae97', seat: '#978d79', line: 'rgba(250,247,238,0.93)',
    shade: 'rgba(16,34,44,0.36)', sky: '#e8e1d1',
  };
  const blank = (w, h) => { const c = document.createElement('canvas'); c.width = Math.ceil(w); c.height = Math.ceil(h); return c; };

  // many flat shapes in one colour, in paths of a few hundred points
  const BATCH = 320;
  function flat(ctx, cam, shapes, fill) {
    let points = 0;
    ctx.fillStyle = fill; ctx.beginPath();
    for (let i = 0; i < shapes.length; i++) {
      if (points + shapes[i].length > BATCH) { ctx.fill(); ctx.beginPath(); points = 0; }
      if (polyPath(ctx, cam, shapes[i])) points += shapes[i].length + 2;
    }
    if (points) ctx.fill();
  }

  // ---------- pitch ----------
  // The main stand throws its shadow over the near side; its end makes the slanted edge.
  const SH_Y = 55; const SH_X = 24; const SH_K = 1.3;
  const inShade = (x, y) => y > SH_Y && x > SH_X - (y - SH_Y) * SH_K;
  const TUFTS = (() => { const r = rng(7); return Float32Array.from({ length: 7200 }, (_, i) => (i % 2 ? -3 + r() * 74 : -4 + r() * 113)); })();

  const oneWay = (pts) => { // all wound the same way: lines that cross do not cancel
    let a = 0;
    pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; });
    return a < 0 ? pts.reverse() : pts;
  };
  const LINES = []; const STRIPES = [[], []]; const MOWN = []; const WORN = [[], []];
  (() => {
    const w = 0.15; const PI = Math.PI;
    const straight = (x1, y1, x2, y2) => {
      const l = Math.hypot(x2 - x1, y2 - y1); const nx = (-(y2 - y1) / l) * w * 0.5; const ny = ((x2 - x1) / l) * w * 0.5;
      LINES.push(oneWay([[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]]));
    };
    const arc = (cx, cy, r, a0, a1) => {
      const n = Math.max(6, Math.ceil(Math.abs(a1 - a0) / 0.12)); const o = r + w / 2; const q = r - w / 2;
      for (let i = 0; i < n; i++) {
        const a = lerp(a0, a1, i / n); const b = lerp(a0, a1, (i + 1.02) / n);
        LINES.push(oneWay([[cx + Math.cos(a) * o, cy + Math.sin(a) * o], [cx + Math.cos(b) * o, cy + Math.sin(b) * o], [cx + Math.cos(b) * q, cy + Math.sin(b) * q], [cx + Math.cos(a) * q, cy + Math.sin(a) * q]]));
      }
    };
    const spot = (cx, cy) => LINES.push(oneWay(Array.from({ length: 12 }, (_, i) => [cx + Math.cos((i / 6) * PI) * 0.22, cy + Math.sin((i / 6) * PI) * 0.22])));
    straight(0, 0, W, 0); straight(0, H, W, H); straight(0, 0, 0, H); straight(W, 0, W, H); straight(W / 2, 0, W / 2, H);
    arc(W / 2, MID, 9.15, 0, TAU); spot(W / 2, MID);
    [[0, 1], [W, -1]].forEach(([gx, d]) => {
      [[16.5, 13.84, 54.16], [5.5, 24.84, 43.16]].forEach(([dx, a, b]) => { straight(gx, a, gx + d * dx, a); straight(gx, b, gx + d * dx, b); straight(gx + d * dx, a, gx + d * dx, b); });
      spot(gx + d * 11, MID);
      const t = Math.acos(5.5 / 9.15);
      if (d > 0) arc(11, MID, 9.15, -t, t); else arc(W - 11, MID, 9.15, PI - t, PI + t);
    });
    arc(0, 0, 1, 0, PI / 2); arc(W, 0, 1, PI / 2, PI); arc(W, H, 1, PI, PI * 1.5); arc(0, H, 1, -PI / 2, 0);
    for (let i = -1; i <= 20; i++) { const a = Math.max(-2.6, i * 5.25); const b = Math.min(107.6, (i + 1) * 5.25); STRIPES[i & 1].push([[a, -2], [b, -2], [b, 70], [a, 70]]); }
    for (let i = 0; i < 8; i += 2) MOWN.push([[-2.6, i * 8.5], [107.6, i * 8.5], [107.6, (i + 1) * 8.5], [-2.6, (i + 1) * 8.5]]);
    // worn grass: the goalmouths, the penalty spots, the centre
    [[2.6, MID, 3.2, 5.6], [102.4, MID, 3.2, 5.6], [11, MID, 1.1, 1.1], [94, MID, 1.1, 1.1], [W / 2, MID, 1.8, 1.8]].forEach(([x, y, a, b]) => {
      for (let q = 0; q < 2; q++) {
        WORN[q].push(Array.from({ length: 28 }, (_, k) => {
          const t = (k / 28) * TAU; const j = (1 - q * 0.34) * (1 + 0.1 * Math.sin(3 * t + x + q) + 0.06 * Math.sin(5 * t + 1.3 * x));
          return [x + Math.cos(t) * a * j, y + Math.sin(t) * b * j];
        }));
      }
    });
  })();
  const GROUND = [[[-40, -40], [145, -40], [145, 130], [-40, 130]]];
  const GRASS = [[[-4.2, -3.2], [109.2, -3.2], [109.2, 73], [-4.2, 73]]];

  // seen from behind a goal: grass up to the stand, and the backs of the boards
  const behind = (cam) => (cam.px > 109 ? 1 : cam.px < -4 ? -1 : 0);
  const TURF = { 1: [[109, -16], [125, -16], [125, 84], [109, 84]], [-1]: [[-20, -16], [-4, -16], [-4, 84], [-20, 84]] };
  const within = (p, x, y) => x >= p[0][0] && x <= p[1][0] && y >= p[0][1] && y <= p[2][1];
  const green = (x, y, cam) => within(GRASS[0], x, y) || (behind(cam) !== 0 && within(TURF[behind(cam)], x, y));
  function backs(ctx, cam) {
    const d = behind(cam); if (!d) return; const x = d > 0 ? 109.6 : -4.6;
    for (let i = 0; i < 20; i++) {
      const y = -3.4 + i * 3.8; if (!cam.at(x, y + 1.9, 0.4) || cam.X < -6 * cam.S || cam.X > cam.w + 6 * cam.S) continue;
      poly(ctx, cam, [[x, y, 0], [x, y + 3.8, 0], [x, y + 3.8, 0.85], [x, y, 0.85]], '#2b2723');
      poly(ctx, cam, [[x, y, 0.77], [x, y + 3.8, 0.77], [x, y + 3.8, 0.85], [x, y, 0.85]], '#4d463d');
      poly(ctx, cam, [[x, y + 0.02, 0], [x, y + 0.1, 0], [x, y + 0.1, 0.85], [x, y + 0.02, 0.85]], '#4d463d');
    }
  }
  function pitch(ctx, cam) {
    flat(ctx, cam, GROUND, COL.track); flat(ctx, cam, GRASS, COL.out); if (behind(cam)) flat(ctx, cam, [TURF[behind(cam)]], COL.out);
    flat(ctx, cam, STRIPES[0], COL.grassA); flat(ctx, cam, STRIPES[1], COL.grassB); flat(ctx, cam, MOWN, 'rgba(255,255,240,0.035)');
    flat(ctx, cam, WORN[0], 'rgba(200,184,124,0.12)'); flat(ctx, cam, WORN[1], 'rgba(200,184,124,0.12)');
    tufts(ctx, cam);
    flat(ctx, cam, LINES, COL.line);
  }
  // Tufts of grass: something for the eye to hold on to when the camera moves. (One rectangle each: far quicker in
  // WebKit than all of them in a path.)
  function tufts(ctx, cam) {
    const { w, h, px, py, pz, f, fx, fy, fz, rx, ry, ux, uy, uz } = cam;
    for (let pass = 0; pass < 2; pass++) {
      ctx.fillStyle = pass ? 'rgba(20,56,30,0.3)' : 'rgba(206,226,160,0.26)';
      for (let i = pass * 2; i < TUFTS.length; i += 4) {
        const dx = TUFTS[i] - px; const dy = TUFTS[i + 1] - py; const z = dx * fx + dy * fy - pz * fz;
        if (z < 1) continue;
        const s = f / z;
        if (s < 14) continue;
        const X = w / 2 + (dx * rx + dy * ry) * s; if (X < 0 || X > w) continue;
        const Y = h / 2 - (dx * ux + dy * uy - pz * uz) * s; if (Y < 0 || Y > h) continue;
        const l = s > 90 ? 11 : s * 0.13;
        ctx.fillRect(X, Y - l, s > 60 ? 1.6 : 1, l);
      }
    }
  }
  const STAND_SHADE = [[SH_X, SH_Y], [150, SH_Y], [150, 120], [SH_X - 65 * SH_K, SH_Y + 65]];
  const standShade = (ctx, cam) => poly(ctx, cam, STAND_SHADE, COL.shade);

  // ---------- GOAL, painted on the grass ----------
  // The letters are traced once from the font and then drawn as four plain shapes.
  let LETTERS = null;
  const LW = 390; const LH = 630;
  function outlines(a, w, h) { // marching squares, inside always on the same hand, joined into loops
    const next = new Map(); const at = new Map(); const HALF = 128;
    const cross = (key, x0, y0, v0, x1, y1, v1) => { if (!at.has(key)) { const t = (HALF - v0) / (v1 - v0); at.set(key, [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]); } return key; };
    const STEPS = { 1: ['LB'], 2: ['BR'], 3: ['LR'], 4: ['RT'], 5: ['LB', 'RT'], 6: ['BT'], 7: ['LT'], 8: ['TL'], 9: ['TB'], 10: ['TL', 'BR'], 11: ['TR'], 12: ['RL'], 13: ['RB'], 14: ['BL'] };
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const i = y * w + x; const tl = a[i]; const tr = a[i + 1]; const br = a[i + w + 1]; const bl = a[i + w];
        const c = (tl > HALF ? 8 : 0) | (tr > HALF ? 4 : 0) | (br > HALF ? 2 : 0) | (bl > HALF ? 1 : 0);
        if (c === 0 || c === 15) continue;
        const side = {
          T: () => cross(i * 2, x, y, tl, x + 1, y, tr), B: () => cross((i + w) * 2, x, y + 1, bl, x + 1, y + 1, br),
          L: () => cross(i * 2 + 1, x, y, tl, x, y + 1, bl), R: () => cross((i + 1) * 2 + 1, x + 1, y, tr, x + 1, y + 1, br),
        };
        STEPS[c].forEach((s) => next.set(side[s[0]](), side[s[1]]()));
      }
    }
    const thin = (p, eps) => { // keep only the points that matter
      if (p.length < 3) return p;
      const [x0, y0] = p[0]; const [x1, y1] = p[p.length - 1]; const l = Math.hypot(x1 - x0, y1 - y0); let most = 0; let k = 0;
      for (let i = 1; i < p.length - 1; i++) {
        const d = l < 1e-6 ? Math.hypot(p[i][0] - x0, p[i][1] - y0) : Math.abs((x1 - x0) * (y0 - p[i][1]) - (x0 - p[i][0]) * (y1 - y0)) / l;
        if (d > most) { most = d; k = i; }
      }
      return most > eps ? [...thin(p.slice(0, k + 1), eps).slice(0, -1), ...thin(p.slice(k), eps)] : [p[0], p[p.length - 1]];
    };
    const loops = [];
    while (next.size) {
      const loop = []; let k = next.keys().next().value;
      while (next.has(k)) { loop.push(at.get(k)); const n = next.get(k); next.delete(k); k = n; }
      if (loop.length <= 8) continue;
      const half = loop.length >> 1;
      loops.push([...thin(loop.slice(0, half + 1), 0.3).slice(0, -1), ...thin([...loop.slice(half), loop[0]], 0.3).slice(0, -1)]);
    }
    return loops;
  }
  function buildLetters() {
    const g = blank(LW, LH).getContext('2d', { willReadFrequently: true });
    const word = ['G', 'O', 'A', 'L']; g.font = '400 570px Anton, Impact, sans-serif'; g.fillStyle = '#000';
    const widths = word.map((c) => g.measureText(c).width); const total = widths.reduce((a, b) => a + b, 0); let x0 = 0;
    LETTERS = word.map((c, i) => {
      g.clearRect(0, 0, LW, LH); g.fillText(c, 30, 570);
      const d = g.getImageData(0, 0, LW, LH).data; const a = new Uint8Array(LW * LH); for (let k = 0; k < a.length; k++) a[k] = d[k * 4 + 3];
      const from = x0; x0 += widths[i];
      return outlines(a, LW, LH).map((l) => l.map(([x, y]) => [(x - 30 + from) / total, (y - 72) / 501]));
    });
  }
  // reveal 0..1.1: letter by letter, each pressed down onto the grass
  function type(ctx, cam, x0, y0, w, h, reveal, gone = 0) {
    if (!LETTERS || reveal <= 0 || gone >= 1) return;
    LETTERS.forEach((loops, i) => {
      const k = clamp((reveal - i * 0.17) / 0.4, 0, 1); if (k <= 0) return;
      const lift = (1 - k) * (1 - k) * 3.2;
      ctx.globalAlpha = smooth(0, 0.5, k) * (1 - gone); ctx.fillStyle = '#f4f1e4'; ctx.beginPath();
      loops.forEach((l) => polyPath(ctx, cam, l.map(([u, v]) => [x0 + u * w, y0 + v * h]), lift));
      ctx.fill('evenodd');
    });
    ctx.globalAlpha = 1;
  }

  // ---------- stands ----------
  // Rows of people drawn beforehand as strips of 10 m, one row to a strip so that they stand upright from every side;
  // every other seat on a strip of its own, so that neighbours jump at different times.
  const CHUNK = 10; const SEAT = 0.53; const STRIP = 1.55; const RES = 34; // m, m, m, px per m
  const LOW = 16; const UP = 16; // rows in the lower and the upper tier
  const ROWS = Array.from({ length: LOW + UP }, (_, r) => (r < LOW ? { o: 8.6 + r * 0.84, z: 1.5 + r * 0.48 } : { o: 8.6 + LOW * 0.84 + 1.2 + (r - LOW) * 0.8, z: 1.5 + LOW * 0.48 + 2.7 + (r - LOW) * 0.62 }));
  const KINDS = 5;
  let CROWD = null;
  function buildCrowd() {
    const r = rng(21); const pick = (list) => list[Math.floor(r() * list.length)]; const tall = Math.round(STRIP * RES);
    const CLOTHES = {
      home: ['#c9502f', '#c9502f', '#b8492b', '#d26a49', '#dcd2bd', '#cfc4ad', '#4b4740', '#5d574d', '#9c927d', '#d8b45c'],
      away: ['#34549c', '#34549c', '#2b4788', '#4d6cb0', '#dcd2bd', '#cfc4ad', '#4b4740', '#8c98b4'],
    };
    const SKINS = ['#d9ab84', '#c08f68', '#94674a', '#71492f', '#e2bd9b']; const HAIRS = ['#2b211c', '#3b2d22', '#5b4632', '#1d1a18', '#8b8172'];
    const person = (g, x, side, up) => {
      const t = (0.56 + r() * 0.1) * RES; const w = 0.225 * RES; const col = pick(CLOTHES[side]); const skin = pick(SKINS); const base = tall;
      if (up && r() < 0.8) { // arms in the air
        const a = 0.1 + r() * 0.28; g.strokeStyle = r() < 0.6 ? skin : col; g.lineWidth = 0.09 * RES; g.beginPath();
        g.moveTo(x - w * 0.8, base - t + 3); g.lineTo(x - w - a * RES * 0.5, base - t - 0.46 * RES);
        g.moveTo(x + w * 0.8, base - t + 3); g.lineTo(x + w + a * RES * 0.4, base - t - (0.3 + r() * 0.2) * RES); g.stroke();
      }
      g.fillStyle = col; g.beginPath(); g.moveTo(x - w, base); g.lineTo(x - w, base - t + 5); g.quadraticCurveTo(x - w, base - t, x - w + 5, base - t);
      g.lineTo(x + w - 5, base - t); g.quadraticCurveTo(x + w, base - t, x + w, base - t + 5); g.lineTo(x + w, base); g.fill();
      g.fillStyle = 'rgba(21,21,21,0.16)'; g.fillRect(x + w * 0.35, base - t + 2, w * 0.65, t);
      const y = base - t - 0.12 * RES; const dot = (cy, rad, c, a0 = 0, a1 = TAU) => { g.fillStyle = c; g.beginPath(); g.arc(x, cy, rad * RES, a0, a1); g.fill(); };
      dot(y + 1, 0.185, 'rgba(30,26,22,0.5)'); dot(y, 0.145, skin); dot(y - 0.015 * RES, 0.147, r() < 0.18 ? col : pick(HAIRS), Math.PI * 1.14, Math.PI * 1.86);
    };
    CROWD = {};
    for (const side of ['home', 'away']) {
      for (const state of ['sit', 'up']) {
        CROWD[side + state] = Array.from({ length: KINDS }, () => {
          const set = [0, 1, 2].map(() => blank(CHUNK * RES, tall)); // every other seat / the seats between / all of them
          const gs = set.map((c) => { const g = c.getContext('2d'); g.lineCap = 'round'; return g; });
          for (let odd = 0; odd < 2; odd++) for (let i = odd; i < CHUNK / SEAT - 0.5; i += 2) if (r() > 0.05) person(gs[odd], (i + 0.5 + (r() - 0.5) * 0.3) * SEAT * RES, side, state === 'up');
          gs[2].drawImage(set[0], 0, 0); gs[2].drawImage(set[1], 0, 0);
          return set;
        });
        // (a bitmap draws quicker than a canvas)
        if (typeof createImageBitmap === 'function') CROWD[side + state].forEach((set) => set.forEach((c, i) => createImageBitmap(c).then((b) => { set[i] = b; }).catch(() => {})));
      }
    }
  }
  const hash = (a, b, c) => { let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; };
  const visitors = (side, r, along) => side === 'far' && r < LOW && along > 72 && along < 103; // the away end of the far side

  // side: 'far', 'near', 'left', 'right'; ex { home, away }: 0..1 how excited they are (from 0.35 up they are on their feet)
  function stand(ctx, cam, dpr, side, now, ex) {
    const along = side === 'far' || side === 'near'; const end = along ? W : H;
    const out = side === 'far' || side === 'left' ? -1 : 1; const edge = side === 'near' ? H : side === 'right' ? W : 0;
    const see = (o, t, z) => (along ? cam.at(t, edge + out * o, z) : cam.at(edge + out * o, t, z));
    const place = (r, t, dz) => { const y = edge + out * ROWS[r].o; const z = ROWS[r].z + dz; return along ? [t, y, z] : [y, t, z]; };
    const slab = (a, b, da, db, col) => { const A = ROWS[a].o; const B = ROWS[b].o; poly(ctx, cam, [place(a, -A, da), place(a, end + A, da), place(b, end + B, db), place(b, -B, db)], col); };
    const rows = (from, to) => {
      for (let r = to; r >= from; r--) {
        const { o, z } = ROWS[r];
        for (let c = 0, t = -o; t < end + o; c++, t += CHUNK) {
          const len = Math.min(CHUNK, end + o - t);
          if (!see(o, t + len / 2, z + 1.5) || cam.S < 1.2) continue;
          const s = cam.S; if (cam.X < -7 * s || cam.X > cam.w + 7 * s || cam.Y < -4 * s || cam.Y > cam.h + 4 * s) continue;
          const who = visitors(side, r, t + CHUNK / 2) ? 'away' : 'home'; const e = ex[who]; const h = hash(r, c, end); const up = e > 0.35;
          const set = CROWD[who + (up && h % 5 ? 'up' : 'sit')][h % KINDS]; const apart = up && s > 9;
          for (let k = apart ? 0 : 2; k < (apart ? 2 : 3); k++) {
            const jump = up ? e * 0.36 * Math.max(0, Math.sin(now * (8.2 + (h % 5) * 0.35) + (h % 97) * 0.4 + k * 2.1)) : 0; const top = z + STRIP + jump;
            if (!see(o, t, top)) continue; const x0 = cam.X; const y0 = cam.Y;
            if (!see(o, t + len, top)) continue; const ax = cam.X - x0; const ay = cam.Y - y0;
            if (!see(o, t, z + jump)) continue; const bx = cam.X - x0; const by = cam.Y - y0;
            const img = set[k]; const cut = Math.ceil((len / CHUNK) * img.width);
            ctx.setTransform((ax / cut) * dpr, (ay / cut) * dpr, (bx / img.height) * dpr, (by / img.height) * dpr, x0 * dpr, y0 * dpr);
            if (cut === img.width) ctx.drawImage(img, 0, 0); else ctx.drawImage(img, 0, 0, cut, img.height, 0, 0, cut, img.height);
          }
        }
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    slab(LOW, LOW + UP - 1, -0.4, 2.2, COL.seat); slab(LOW + UP - 1, LOW + UP - 1, 1.2, 2.6, COL.ink); // (the top edge of the ground)
    rows(LOW, LOW + UP - 1);
    slab(LOW, LOW, -1.7, 0.35, COL.paper2); slab(LOW, LOW, -1.7, -1.5, COL.ink); slab(LOW, LOW, 0.2, 0.35, COL.ink); // the balcony between the tiers
    slab(0, LOW - 1, -0.5, 1, COL.seat);
    rows(0, LOW - 1);
    slab(0, 0, -1.5, 0.35, '#d3c9b4'); slab(0, 0, 0.25, 0.4, COL.ink);
  }

  // ---------- boards ----------
  let BOARDS = null;
  const BW = 912; const BPX = 80; const BOARD_H = 1; const BOARD_L = 11.4; // px, px, m, m
  function buildBoards(teams) {
    BOARDS = [['MATCHDAY CARDS', COL.paper, COL.ink], [teams.home.toUpperCase(), COL.home, COL.paper], ['MATCHDAY CARDS', COL.ink, COL.paper], [teams.away.toUpperCase(), COL.away, COL.paper]].map(([text, bg, fg]) => {
      const c = blank(BW, BPX); const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, BW, BPX);
      g.fillStyle = fg; g.font = '400 58px Anton, Impact, "IBM Plex Sans KR", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, BW / 2, 43, BW - 60);
      return c;
    });
  }
  function boards(ctx, cam, dpr) {
    const run = (x, y, dx, dy, len) => {
      for (let i = 0; i < Math.ceil(len / BOARD_L); i++) {
        const l = Math.min(BOARD_L, len - i * BOARD_L); const img = BOARDS[i % 4]; const sw = (img.width / 3) * (l / BOARD_L);
        for (let k = 0; k < 3; k++) { // in thirds: a flat picture cannot follow the perspective of a long board
          const a = i * BOARD_L + (l * k) / 3; const b = a + l / 3;
          decal(ctx, cam, img, [x + dx * a, y + dy * a, BOARD_H], [x + dx * b, y + dy * b, BOARD_H], [x + dx * a, y + dy * a, 0], dpr, k * sw, sw);
        }
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    if (cam.py > -3.4) run(-4.6, -3.4, 1, 0, 114.2);
    if (cam.px < 109) run(109.6, -3.4, 0, 1, 76);
    if (cam.px > -4) run(-4.6, 72.6, 0, -1, 76);
  }

  // ---------- goals ----------
  // One goal's parts, added to `list` as { z, fn } to be drawn in order of depth. d: -1 left, +1 right.
  // hit: { t (s since it hit), side (0 back, -1 / +1 a side net), y, z, dx, push (m it is pushed out now) } or null.
  const N3 = [0, 0, 0];
  function goalParts(ctx, cam, d, hit, list) {
    const gx = d > 0 ? W : 0;
    if (!cam.at(gx + d, MID, 1.2)) return;
    const S0 = cam.S; if (cam.X < -9 * S0 || cam.X > cam.w + 9 * S0 || cam.Y < -9 * S0 || cam.Y > cam.h + 9 * S0) return;
    const fine = S0 > 46; const across = fine ? 26 : 15; const up = fine ? 9 : 5; const net = clamp(S0 * 0.018, 0.55, 2.4);
    const far = (x, y, z) => { cam.at(x, y, z); return cam.Z; };
    const deep = (z) => lerp(NET_BACK, NET_TOP, clamp(z / BAR, 0, 1));
    const give = (side, y, z, dx) => { // the net gives where it is hit, and the rest of it shakes a little later
      if (!hit || hit.side !== side) return 0;
      const q = side === 0 ? Math.hypot(y - hit.y, z - hit.z) : Math.hypot(dx - hit.dx, z - hit.z); const t = hit.t - q / 14;
      return t < 0 ? 0 : hit.push * Math.exp(-(q * q) / 1.5) + 0.07 * Math.sin(t * 26 - q * 3) * Math.exp(-t * 3.2) * Math.exp(-q * 0.35);
    };
    const mesh = (n, m, at) => {
      const thread = (i, j) => { at(i / n, j / m); return cam.at(N3[0], N3[1], N3[2]); };
      ctx.lineWidth = net; ctx.strokeStyle = 'rgba(250,248,240,0.62)';
      ctx.beginPath(); for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) { if (!thread(i, j)) return; if (j) ctx.lineTo(cam.X, cam.Y); else ctx.moveTo(cam.X, cam.Y); } ctx.stroke();
      ctx.beginPath(); for (let j = 0; j <= m; j++) for (let i = 0; i <= n; i++) { thread(i, j); if (i) ctx.lineTo(cam.X, cam.Y); else ctx.moveTo(cam.X, cam.Y); } ctx.stroke();
    };
    const set = (x, y, z) => { N3[0] = x; N3[1] = y; N3[2] = z; };
    list.push({ z: far(gx + d * 1.5, MID, 1.2), fn: () => {
      mesh(across, up, (a, b) => { const y = lerp(POST0, POST1, a); const z = b * BAR; const p = give(0, y, z, 0); set(gx + d * (deep(z) + p), y, z + p * 0.08); });
      mesh(across, fine ? 3 : 2, (a, b) => set(gx + d * b * NET_TOP, lerp(POST0, POST1, a), BAR));
    } });
    [[POST0, -1], [POST1, 1]].forEach(([y, side]) => list.push({ z: far(gx + d, y, 1.2), fn: () => {
      mesh(fine ? 6 : 4, up, (a, b) => { const z = b * BAR; const dx = a * deep(z); set(gx + d * dx, y + side * give(side, 0, z, dx), z); });
      if (!cam.at(gx, y, BAR)) return;
      ctx.strokeStyle = COL.paper2; ctx.beginPath(); ctx.moveTo(cam.X, cam.Y); // the frame that holds it up
      cam.at(gx + d * NET_TOP, y, BAR); ctx.lineTo(cam.X, cam.Y); cam.at(gx + d * NET_BACK, y, 0); ctx.lineTo(cam.X, cam.Y);
      ctx.lineWidth = Math.max(1, cam.S * 0.05); ctx.stroke();
    } }));
    const post = (y0, z0, y1, z1) => list.push({ z: far(gx, (y0 + y1) / 2, 1.2) - 0.05, fn: () => {
      if (!cam.at(gx, y0, z0)) return; const x = cam.X; const y = cam.Y; const s = cam.S; if (!cam.at(gx, y1, z1)) return;
      const l = Math.max(1.6, 0.075 * (s + cam.S));
      ctx.lineCap = 'butt'; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(cam.X, cam.Y);
      ctx.strokeStyle = COL.ink; ctx.lineWidth = l + 2; ctx.stroke(); ctx.strokeStyle = '#fbf8f0'; ctx.lineWidth = l; ctx.stroke();
    } });
    post(POST0, 0, POST0, BAR); post(POST1, 0, POST1, BAR);
    for (let i = 0; i < 3; i++) post(lerp(POST0, POST1, i / 3), BAR, lerp(POST0, POST1, (i + 1) / 3), BAR);
  }
  function flags(ctx, cam, now, list) {
    for (let i = 0; i < 4; i++) {
      const x = i & 1 ? W : 0; const y = i & 2 ? H : 0;
      if (!cam.at(x, y, 0.7)) continue;
      list.push({ z: cam.Z, fn: () => {
        cam.at(x, y, 0); const x0 = cam.X; const y0 = cam.Y; if (!cam.at(x, y, 1.6)) return;
        ctx.strokeStyle = COL.paper; ctx.lineWidth = Math.max(1.2, cam.S * 0.05); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(cam.X, cam.Y); ctx.stroke();
        const a = 0.3 + Math.sin(now * 3 + i) * 0.22;
        poly(ctx, cam, [[x, y, 1.6], [x + 0.62 * Math.cos(a), y - 0.62 * Math.sin(a), 1.42 + 0.05 * Math.sin(now * 7 + i)], [x, y, 1.16]], COL.home);
      } });
    }
  }

  // ---------- paper thrown from the stands ----------
  const BITS = (() => { const r = rng(5); return Array.from({ length: 420 }, () => ({ a: r(), y: -15 + r() * 58, z: 13 + r() * 9, late: r() * 0.9, v: 1.7 + r() * 1.5, p: r() * 7, s: 0.13 + r() * 0.17, plain: r() < 0.62 })); })();
  // t: s since the goal; between x0 and x1; col: the scoring side's colour
  function paper(ctx, cam, t, x0, x1, col) {
    for (let kind = 0; kind < 3; kind++) {
      let points = 0;
      ctx.fillStyle = kind === 0 ? COL.paper : kind === 1 ? COL.paper2 : col; ctx.beginPath();
      for (const b of BITS) {
        if (t < b.late) continue;
        const k = t - b.late + 3.2; const f = Math.cos(k * 6 + b.p); // (already on its way down when the camera finds it)
        if ((b.plain ? (f > 0 ? 0 : 1) : 2) !== kind) continue;
        const z = b.z - b.v * k; if (z < 0.03) continue;
        if (!cam.at(lerp(x0, x1, b.a) + Math.sin(k * 1.7 + b.p) * 0.9 + k * 0.7, b.y + Math.cos(k * 1.3 + b.p) * 0.7, z)) continue;
        const s = cam.S * b.s; const { X, Y } = cam; if (s < 0.6 || X < -20 || X > cam.w + 20 || Y < -20 || Y > cam.h + 20) continue;
        const g = k * 2 + b.p; const hx = Math.cos(g) * s; const hy = Math.sin(g) * s;
        if (points > BATCH) { ctx.fill(); ctx.beginPath(); points = 0; }
        ctx.moveTo(X - hx, Y - hy); ctx.lineTo(X + hy * f * 0.7, Y - hx * f * 0.7); ctx.lineTo(X + hx, Y + hy); ctx.lineTo(X - hy * f * 0.7, Y + hx * f * 0.7); ctx.closePath(); points += 5;
      }
      ctx.fill();
    }
  }

  // For a match: the teams' boards, and once for all matches the letters and the crowd (the letters again if their
  // font had not arrived the last time). True when the font has come in since.
  let inFont = false;
  function build(teams) {
    const { fonts } = document; const ready = !fonts || !fonts.check || fonts.check('400 60px Anton'); const news = ready && !inFont;
    if (!LETTERS || news) buildLetters();
    if (!CROWD) buildCrowd();
    buildBoards(teams);
    inFont = ready;
    return news;
  }

  const api = { W, H, MID, POST0, POST1, BAR, SUN, COL, build, blank, pitch, standShade, inShade, type, stand, boards, goalParts, backs, green, flags, paper };
  if (isNode) module.exports = api;
  else { root.View = root.View || {}; root.View.Ground = api; }
})(typeof window !== 'undefined' ? window : globalThis);
