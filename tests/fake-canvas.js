// A canvas that only takes notes: what was called on it, with which numbers. For tests that draw. Of calls with a
// number that is none it keeps the first few only: a broken camera makes millions, which filled the memory once.
const assert = require('node:assert/strict');

const notes = { bad: [], text: 0, images: 0, fills: 0, deepest: 0, depth: 0 };
const bad = (text) => { if (notes.bad.length < 12) notes.bad.push(text()); };
const POINTS = { moveTo: 1, lineTo: 1, quadraticCurveTo: 2, bezierCurveTo: 3, arc: 4, ellipse: 4, rect: 4 };
function context(canvas) {
  let points = 0; const own = { canvas };
  const call = (name) => (...a) => {
    if (a.some((v) => typeof v === 'number' && !Number.isFinite(v))) bad(() => `${name}(${a.map((v) => (typeof v === 'object' ? '..' : v)).join(', ')})`);
    if (name === 'beginPath') points = 0;
    points += POINTS[name] || 0;
    if (name === 'fill' || name === 'stroke') { notes.fills++; if (points > notes.deepest) notes.deepest = points; }
    if (name === 'fillText') notes.text++;
    if (name === 'drawImage') { notes.images++; assert.ok(a[0], 'a picture to draw'); }
    if (name === 'save') notes.depth++;
    if (name === 'restore') { notes.depth--; assert.ok(notes.depth >= 0, 'restore without save'); }
    if (name === 'measureText') return { width: a[0].length * 9 };
    if (name === 'getImageData') { // (a plain bar for every letter)
      const [, , w, h] = a; const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 72; y < 573; y++) for (let x = 40; x < 200; x++) data[(y * w + x) * 4 + 3] = 255;
      return { data };
    }
    return undefined;
  };
  return new Proxy(own, {
    get: (o, k) => (k in o ? o[k] : call(String(k))),
    set: (o, k, v) => { if (typeof v === 'number' && !Number.isFinite(v)) bad(() => `${String(k)} = ${v}`); o[k] = v; return true; },
  });
}
const canvas = (w = 300, h = 150) => { const c = { width: w, height: h, getBoundingClientRect: () => ({ width: 1127, height: 620 }) }; let g = null; c.getContext = () => { g = g || context(c); return g; }; return c; };
const reset = () => Object.assign(notes, { bad: [], text: 0, images: 0, fills: 0, deepest: 0, depth: 0 });

module.exports = { notes, canvas, reset };
