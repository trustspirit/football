// Engine 2 benchmark (spec 5.10): compute time per match, the longest single advance() of 6 s of
// sim time (what playback computes ahead), track bytes per match and heap growth over 20 matches.
//   node --expose-gc tests/e2-bench.js [N=20]
// Budgets (desktop): <= 150 ms a match (judged on the mean; p95 and max are printed), track <= 3 MB, heap growth after 20 matches < 2 MB.
// Without --expose-gc the heap figure is skipped.
global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');
const Track = require('../js/e2-track.js');

const N = Number(process.argv[2]) || 20;
const P = global.PLAYER_BY_ID;
const lineup = (f, ids) => global.FORMATIONS[f].map((slot, i) => ({ player: P[ids[i]], slot }));
const home = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const away = lineup('4-4-2', ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
const bench = { home: [P.militao, P.valverde, P.musiala].filter(Boolean), away: [P.kane, P.pedri, P.saka].filter(Boolean) };
const OPTS = { stamina: true, bench };
const AHEAD_S = 6;
const now = () => Number(process.hrtime.bigint()) / 1e6;
const gc = typeof global.gc === 'function' ? global.gc : null;
const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed; };

// one match in AHEAD_S chunks, as playback runs it; returns [total ms, longest chunk ms, track bytes]
function run(seed) {
  const t0 = now();
  const m = Engine.create(home, away, seed, {}, OPTS);
  let worst = 0;
  while (!m.done) {
    const a = now();
    m.advance(m.t + AHEAD_S);
    const d = now() - a;
    if (d > worst) worst = d;
  }
  m.result();
  return [now() - t0, worst, Track.bytes(m.track), m.track];
}

for (let s = 0; s < 3; s++) run(1000 + s); // warm up the JIT
const h0 = gc ? heap() : 0;
const times = []; let worst = 0; let bytes = 0; let cap = 0;
for (let s = 1; s <= N; s++) {
  const [ms, w, b, tr] = run(s);
  times.push(ms);
  if (w > worst) worst = w;
  if (b > bytes) bytes = b;
  const c = tr.pos.byteLength + tr.ball.byteLength + tr.ref.byteLength + tr.flags.byteLength;
  if (c > cap) cap = c;
}
const h1 = gc ? heap() : 0;
const mean = times.reduce((a, b) => a + b, 0) / N;
const max = Math.max(...times);
const sorted = [...times].sort((a, b) => a - b);
const p95 = sorted[Math.min(N - 1, Math.ceil(0.95 * N) - 1)];
const MB = 1024 * 1024;
const line = (name, val, budget, ok) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(26)} ${val.padStart(10)}   (${budget})`);
console.log(`Engine 2 bench: ${N} matches (stamina, bench), advance in ${AHEAD_S} s chunks`);
line('match (mean)', `${mean.toFixed(1)} ms`, '<= 150 ms', mean <= 150);
line('match p95', `${p95.toFixed(1)} ms`, 'info', true);
line('match max', `${max.toFixed(1)} ms`, 'info', true);
line(`advance(${AHEAD_S} s) max`, `${worst.toFixed(2)} ms`, 'info', true);
line('track bytes (used)', `${(bytes / MB).toFixed(2)} MB`, '<= 3 MB', bytes <= 3 * MB);
line('track bytes (allocated)', `${(cap / MB).toFixed(2)} MB`, '<= 3 MB', cap <= 3 * MB);
if (gc) line(`heap growth (${N} matches)`, `${((h1 - h0) / MB).toFixed(2)} MB`, '< 2 MB', h1 - h0 < 2 * MB);
else console.log('SKIP  heap growth                (run with node --expose-gc)');
