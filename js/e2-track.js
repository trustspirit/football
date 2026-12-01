// Engine 2 track: compact recording of player, ball and referee positions, one frame per 0.1 s.
// Positions are Int16 in 1/SCALE m units (0.01 m: +-327 m); a sent-off player is written as OFF (-32768) and never interpolated,
// except while he walks off (flag LEAVING: not in play, his position is still written).
// sample() fills caller-owned buffers in place and never allocates.
(function (root) {
  const CHUNK = 4096; // frames per capacity step
  const OFF = -32768;
  const SCALE = 100; // stored units per meter
  const MAXV = 32767;
  // meters -> stored units, clamped so nothing ever wraps or lands on OFF
  const enc = (v) => { const r = Math.round(v * SCALE); return r > MAXV ? MAXV : r < -MAXV ? -MAXV : r; };
  const FLAGS = { HAS_BALL: 1, DOWN: 2, JUMP: 4, DIVE_L: 8, DIVE_R: 16, CELEBRATE: 32, THROW: 64, LEAVING: 128 };
  const BYTES_PER_FRAME = 44 * 2 + 3 * 2 + 2 * 2 + 22;

  const grow = (old, size, Type) => {
    const a = new Type(size);
    a.set(old);
    return a;
  };

  function create() {
    return {
      dt: 0.1, n: 0, cap: 0,
      pos: new Int16Array(0), ball: new Int16Array(0), flags: new Uint8Array(0), ref: new Int16Array(0),
    };
  }

  function push(track, world, flags, refX, refY) {
    if (track.n >= track.cap) {
      const cap = track.cap + CHUNK;
      track.pos = grow(track.pos, cap * 44, Int16Array);
      track.ball = grow(track.ball, cap * 3, Int16Array);
      track.ref = grow(track.ref, cap * 2, Int16Array);
      track.flags = grow(track.flags, cap * 22, Uint8Array);
      track.cap = cap;
    }
    const n = track.n;
    const p = n * 44;
    for (let i = 0; i < 22; i++) {
      if (world.on[i] || (flags[i] & FLAGS.LEAVING)) {
        track.pos[p + 2 * i] = enc(world.px[i]);
        track.pos[p + 2 * i + 1] = enc(world.py[i]);
      } else {
        track.pos[p + 2 * i] = OFF;
        track.pos[p + 2 * i + 1] = OFF;
      }
      track.flags[n * 22 + i] = flags[i];
    }
    const b = world.ball;
    track.ball[n * 3] = enc(b.x);
    track.ball[n * 3 + 1] = enc(b.y);
    track.ball[n * 3 + 2] = enc(b.h);
    track.ref[n * 2] = enc(refX);
    track.ref[n * 2 + 1] = enc(refY);
    track.n = n + 1;
  }

  function sample(track, t, out) {
    const n = track.n;
    if (n === 0) return out;
    let f = t / track.dt;
    if (!(f > 0)) f = 0;
    if (f > n - 1) f = n - 1;
    let i = Math.floor(f);
    if (i > n - 2) i = Math.max(0, n - 2);
    const a = f - i;
    const j = n > 1 ? i + 1 : i;
    const P = track.pos;
    for (let k = 0; k < 44; k++) {
      const v0 = P[i * 44 + k];
      const v1 = P[j * 44 + k];
      out.pos[k] = v0 === OFF || v1 === OFF ? OFF : (v0 + (v1 - v0) * a) / SCALE;
    }
    const B = track.ball;
    for (let k = 0; k < 3; k++) out.ball[k] = (B[i * 3 + k] + (B[j * 3 + k] - B[i * 3 + k]) * a) / SCALE;
    const R = track.ref;
    for (let k = 0; k < 2; k++) out.ref[k] = (R[i * 2 + k] + (R[j * 2 + k] - R[i * 2 + k]) * a) / SCALE;
    const near = a < 0.5 ? i : j;
    for (let k = 0; k < 22; k++) out.flags[k] = track.flags[near * 22 + k];
    return out;
  }

  const bytes = (track) => track.n * BYTES_PER_FRAME;

  const api = { create, push, sample, bytes, OFF, SCALE, ...FLAGS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.E2 = root.E2 || {}; root.E2.Track = api; }
})(typeof window !== 'undefined' ? window : globalThis);
