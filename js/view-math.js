// Broadcast view: numbers, curves, the camera and shapes in perspective. No state, no DOM.
// World: x along the pitch (0..105), y across it (0 far side .. 68 main stand), z up. Metres.
(function (root) {
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  function rng(a) { // mulberry32
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- series: one value per recorded frame, read at any u (frames) ----------
  const lin = (a, u) => {
    const c = clamp(u, 0, a.length - 1);
    const i = Math.min(a.length - 2, Math.floor(c));
    return a[i] + (a[i + 1] - a[i]) * (c - i);
  };

  // Monotone cubic: smooth in slow motion, never past a value on either side (a kick is not anticipated).
  function sampler(a) {
    const n = a.length;
    const m = new Float32Array(n);
    for (let i = 1; i < n - 1; i++) {
      const d0 = a[i] - a[i - 1];
      const d1 = a[i + 1] - a[i];
      m[i] = d0 * d1 > 0 ? (2 * d0 * d1) / (d0 + d1) : 0;
    }
    m[0] = a[1] - a[0];
    m[n - 1] = a[n - 1] - a[n - 2];
    return (u) => {
      const c = clamp(u, 0, n - 1);
      const i = Math.min(n - 2, Math.floor(c));
      const t = c - i; const t2 = t * t; const t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * a[i] + (t3 - 2 * t2 + t) * m[i] + (3 * t2 - 2 * t3) * a[i + 1] + (t3 - t2) * m[i + 1];
    };
  }

  // Smoothing forward and back: no lag.
  function both(a, k) {
    const o = Float32Array.from(a);
    for (let i = 1; i < o.length; i++) o[i] = o[i - 1] + (o[i] - o[i - 1]) * k;
    for (let i = o.length - 2; i >= 0; i--) o[i] = o[i + 1] + (o[i] - o[i + 1]) * k;
    return o;
  }

  function gauss(a, sigma) {
    const r = Math.ceil(sigma * 3);
    const g = Array.from({ length: r + 1 }, (_, k) => Math.exp(-(k * k) / (2 * sigma * sigma)));
    const last = a.length - 1;
    return Float32Array.from(a, (_, i) => {
      let s = 0; let w = 0;
      for (let k = -r; k <= r; k++) { const q = g[Math.abs(k)]; s += q * a[clamp(i + k, 0, last)]; w += q; }
      return s / w;
    });
  }

  // The smoothest way through a tube: near (xs, ys), at frame f no further from it than tube[f]. Like a rubber band drawn
  // tight inside it: evened out again and again, and put back where it has left the tube. At both ends it goes on straight.
  function ease(xs, ys, tube, rounds = 14, r = 5) {
    const n = xs.length; const to = [Float32Array.from(xs), Float32Array.from(ys)]; const from = [xs, ys]; const w = 2 * r + 1; const wide = new Float64Array(n + 2 * r); if (n < 2) return to;
    for (let k = 0; k < rounds; k++) {
      for (const a of to) {
        for (let i = 0; i < r; i++) { wide[r - 1 - i] = 2 * a[0] - a[Math.min(n - 1, i + 1)]; wide[n + r + i] = 2 * a[n - 1] - a[Math.max(0, n - 2 - i)]; }
        for (let i = 0; i < n; i++) wide[i + r] = a[i];
        let s = 0; for (let i = 0; i < w - 1; i++) s += wide[i];
        for (let i = 0; i < n; i++) { s += wide[i + w - 1]; a[i] = s / w; s -= wide[i]; }
      }
      for (let f = 0; f < n; f++) { const dx = to[0][f] - from[0][f]; const dy = to[1][f] - from[1][f]; const d = Math.hypot(dx, dy); if (d > tube[f]) { const q = tube[f] / d; to[0][f] = from[0][f] + dx * q; to[1][f] = from[1][f] + dy * q; } }
    }
    return to;
  }

  // Key moments [{ t, name: value, ... }] -> (t, out) => out: one smooth curve per name through all of them,
  // without a stop at each (monotone cubic, uneven spacing).
  function track(keys) {
    const n = keys.length;
    const T = keys.map((k) => k.t);
    const names = Object.keys(keys[0]).filter((k) => k !== 't');
    const curves = names.map((name) => {
      const v = keys.map((k) => k[name]);
      const m = new Array(n).fill(0);
      for (let i = 1; i < n - 1; i++) {
        const h0 = T[i] - T[i - 1]; const h1 = T[i + 1] - T[i];
        const d0 = (v[i] - v[i - 1]) / h0; const d1 = (v[i + 1] - v[i]) / h1;
        m[i] = d0 * d1 > 0 ? (3 * (h0 + h1)) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1) : 0;
      }
      return { v, m };
    });
    return (t, out) => {
      let i = 0;
      while (i < n - 2 && t > T[i + 1]) i++;
      const h = T[i + 1] - T[i];
      const u = clamp((t - T[i]) / h, 0, 1); const u2 = u * u; const u3 = u2 * u;
      for (let k = 0; k < names.length; k++) {
        const { v, m } = curves[k];
        out[names[k]] = (2 * u3 - 3 * u2 + 1) * v[i] + (u3 - 2 * u2 + u) * h * m[i] + (3 * u2 - 2 * u3) * v[i + 1] + (u3 - u2) * h * m[i + 1];
      }
      return out;
    };
  }

  // ---------- camera ----------
  // From p looking at t, focal length f (px). at(x, y, z) projects into X, Y (px), S (px per metre there) and
  // Z (depth); it is false when the point is behind the camera.
  const NEAR = 0.4;
  function camera(w, h, px, py, pz, tx, ty, tz, f) {
    let fx = tx - px; let fy = ty - py; let fz = tz - pz;
    const l = Math.hypot(fx, fy, fz); fx /= l; fy /= l; fz /= l;
    const rl = Math.hypot(fx, fy) || 1;
    const rx = -fy / rl; const ry = fx / rl; // to the right of the picture (level)
    const ux = -fz * ry; const uy = fz * rx; const uz = fx * ry - fy * rx; // up in the picture
    const cam = {
      w, h, px, py, pz, f, fx, fy, fz, rx, ry, ux, uy, uz, X: 0, Y: 0, S: 0, Z: 0,
      at(x, y, z) {
        const dx = x - cam.px; const dy = y - cam.py; const dz = z - cam.pz;
        cam.Z = dx * fx + dy * fy + dz * fz;
        if (cam.Z < NEAR) return false;
        const s = f / cam.Z;
        cam.S = s;
        cam.X = w / 2 + (dx * rx + dy * ry) * s;
        cam.Y = h / 2 - (dx * ux + dy * uy + dz * uz) * s;
        return true;
      },
    };
    return cam;
  }

  // ---------- shapes ----------
  // A polygon in the world ([x, y] on the grass, or at height z; or [x, y, z]) added to the current path, cut at
  // the camera. False when nothing of it is in the picture.
  const MAX = 700; // points
  const A = new Float64Array(MAX * 3);
  const B = new Float64Array(MAX * 3);
  const CUT = 0.5;
  const FAR = 9000; // px from the middle of the picture: nothing is drawn further off
  // what is left of m points on the inner side of ax + by + cz >= d (x right, y up, z ahead)
  function clip(from, m, to, a, b, c, d) {
    let n = 0;
    for (let i = 0; i < m; i++) {
      const p = i * 3; const q = ((i + 1) % m) * 3;
      const s = a * from[p] + b * from[p + 1] + c * from[p + 2] - d; const e = a * from[q] + b * from[q + 1] + c * from[q + 2] - d;
      if (s >= 0) { to[n * 3] = from[p]; to[n * 3 + 1] = from[p + 1]; to[n * 3 + 2] = from[p + 2]; n++; }
      if ((s >= 0) !== (e >= 0)) { const t = s / (s - e); for (let j = 0; j < 3; j++) to[n * 3 + j] = from[p + j] + (from[q + j] - from[p + j]) * t; n++; }
    }
    return n;
  }
  function polyPath(ctx, cam, pts, z = 0) {
    let m = pts.length; let out = 0; const k = FAR / cam.f; // out: 1 behind the camera, 2 too far to a side
    for (let i = 0; i < m; i++) {
      const p = pts[i];
      const dx = p[0] - cam.px; const dy = p[1] - cam.py; const dz = (p.length > 2 ? p[2] : z) - cam.pz;
      const x = dx * cam.rx + dy * cam.ry; const y = dx * cam.ux + dy * cam.uy + dz * cam.uz; const d = dx * cam.fx + dy * cam.fy + dz * cam.fz;
      A[i * 3] = x; A[i * 3 + 1] = y; A[i * 3 + 2] = d;
      if (d < CUT) out |= 3; else if (Math.abs(x) > k * d || Math.abs(y) > k * d) out |= 2;
    }
    let O = A;
    if (out & 1) { m = clip(O, m, B, 0, 0, 1, CUT); O = B; }
    if (out & 2) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const to = O === A ? B : A; m = clip(O, m, to, a, b, k, 0); O = to; }
    if (m < 3) return false;
    let x0 = 1e9; let x1 = -1e9; let y0 = 1e9; let y1 = -1e9;
    for (let i = 0; i < m; i++) {
      const j = i * 3; const s = cam.f / O[j + 2];
      const X = cam.w / 2 + O[j] * s; const Y = cam.h / 2 - O[j + 1] * s;
      O[j] = X; O[j + 1] = Y;
      if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
    }
    if (x1 < 0 || x0 > cam.w || y1 < 0 || y0 > cam.h) return false;
    ctx.moveTo(O[0], O[1]);
    for (let i = 1; i < m; i++) ctx.lineTo(O[i * 3], O[i * 3 + 1]);
    ctx.closePath();
    return true;
  }
  function poly(ctx, cam, pts, fill, z) {
    ctx.beginPath();
    if (polyPath(ctx, cam, pts, z)) { ctx.fillStyle = fill; ctx.fill(); }
  }

  // A picture on a flat rectangle of the world: o its top left, u its top right, v its bottom left corner.
  // sx, sw: only this part of the picture's width. Leaves the transform set (reset it after a run of these).
  function decal(ctx, cam, img, o, u, v, dpr, sx = 0, sw = img.width) {
    if (!cam.at(o[0], o[1], o[2])) return; const ox = cam.X; const oy = cam.Y;
    if (!cam.at(u[0], u[1], u[2])) return; const ax = cam.X - ox; const ay = cam.Y - oy;
    if (!cam.at(v[0], v[1], v[2])) return; const bx = cam.X - ox; const by = cam.Y - oy;
    if (Math.max(ox, ox + ax, ox + bx, ox + ax + bx) < 0 || Math.min(ox, ox + ax, ox + bx, ox + ax + bx) > cam.w) return;
    if (Math.max(oy, oy + ay, oy + by, oy + ay + by) < 0 || Math.min(oy, oy + ay, oy + by, oy + ay + by) > cam.h) return;
    const h = img.height;
    ctx.setTransform((ax / sw) * dpr, (ay / sw) * dpr, (bx / h) * dpr, (by / h) * dpr, ox * dpr, oy * dpr);
    if (sw === img.width) ctx.drawImage(img, 0, 0); else ctx.drawImage(img, sx, 0, sw, h, 0, 0, sw, h);
  }

  // A limb: a capsule from radius r1 to r2, added to the path. Always wound the same way, so limbs that cross
  // in one path stay filled.
  function cap(ctx, x1, y1, r1, x2, y2, r2) {
    const dx = x2 - x1; const dy = y2 - y1; const d = Math.hypot(dx, dy);
    if (d <= Math.abs(r1 - r2) + 1e-3) {
      const big = r1 >= r2; const x = big ? x1 : x2; const y = big ? y1 : y2; const r = Math.max(r1, r2);
      ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.closePath();
      return;
    }
    const a = Math.atan2(dy, dx); const b = Math.acos((r1 - r2) / d);
    ctx.moveTo(x1 + r1 * Math.cos(a + b), y1 + r1 * Math.sin(a + b));
    ctx.arc(x1, y1, r1, a + b, a - b + Math.PI * 2);
    ctx.arc(x2, y2, r2, a - b, a + b);
    ctx.closePath();
  }

  const api = { clamp, lerp, smooth, rng, lin, sampler, both, gauss, ease, track, camera, polyPath, poly, decal, cap };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.View = root.View || {}; root.View.Math = api; }
})(typeof window !== 'undefined' ? window : globalThis);
