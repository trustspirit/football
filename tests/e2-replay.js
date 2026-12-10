// Replays a flagged moment (js/flags.js: the ⚑ button on the match screen) from its seed.
//   node tests/e2-replay.js '<flag json>' [before=12] [after=6]
// Prints the events from `before` s before the flag to `after` s past it, and where the ball was
// (x, y, height, the man on it) every 0.5 s. Engine 2 only: the classic engine has no sim time.
global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Engine = require('../js/engine.js');
const Track = require('../js/e2-track.js');

function replay(flag, before = 12, after = 6) {
  if (!flag || flag.engine !== 'e2' || typeof flag.t !== 'number') throw new Error('only an Engine 2 flag (engine "e2", with a time t) can be replayed');
  const P = global.PLAYER_BY_ID;
  const man = (id) => { if (!P[id]) throw new Error(`player "${id}" is no longer in js/players.js`); return P[id]; };
  const lineup = (s) => s.lineup.map((e) => ({ player: man(e.id), slot: e.slot }));
  const bench = (s) => (s.bench || []).map(man);
  const m = Engine.create(lineup(flag.home), lineup(flag.away), flag.seed, { home: flag.home.tactic, away: flag.away.tactic },
    { stamina: !!flag.stamina, bench: { home: bench(flag.home), away: bench(flag.away) } });
  m.advance(flag.t + after);
  const t0 = Math.max(0, flag.t - before); const t1 = flag.t + after;
  const name = (side, i) => (i == null ? '' : (side === 'home' ? flag.home : flag.away).lineup[i].id);
  const events = m.events.filter((e) => e.t >= t0 && e.t <= t1);
  const tr = m.track; const ball = [];
  for (let f = Math.round(t0 * 10); f < tr.n && f <= Math.round(t1 * 10); f += 5) {
    let h = -1;
    for (let p = 0; p < 22; p++) if (tr.flags[f * 22 + p] & Track.HAS_BALL) h = p;
    ball.push({ t: f / 10, x: tr.ball[f * 3] / Track.SCALE, y: tr.ball[f * 3 + 1] / Track.SCALE, h: tr.ball[f * 3 + 2] / Track.SCALE, holder: h < 0 ? null : name(h < 11 ? 'home' : 'away', h % 11) });
  }
  return { events, ball, name };
}

module.exports = { replay };

if (require.main === module) {
  const [json, before, after] = process.argv.slice(2);
  let flag;
  try { flag = JSON.parse(json); } catch (_) { console.error('usage: node tests/e2-replay.js \'<flag json>\' [before=12] [after=6]'); process.exit(1); }
  try {
    const r = replay(flag, before ? Number(before) : 12, after ? Number(after) : 6);
    console.log(`${flag.home.name} v ${flag.away.name}, seed ${flag.seed}, flagged at ${flag.t} s (${flag.minute}')\n\nevents`);
    for (const e of r.events) {
      const { type, t, side, minute, ...rest } = e;
      console.log(`  ${t.toFixed(1).padStart(7)}${Math.abs(t - flag.t) < 0.05 ? ' <' : '  '} ${String(side || '').padEnd(5)} ${type}${e.kind ? ':' + e.kind : ''}  ${e.from != null ? r.name(side, e.from) : ''}${e.to != null ? ' -> ' + r.name(side, e.to) : ''}  ${JSON.stringify(rest)}`);
    }
    console.log('\nball (every 0.5 s: x, y, height, on the ball)');
    for (const b of r.ball) console.log(`  ${b.t.toFixed(1).padStart(7)}${Math.abs(b.t - flag.t) < 0.26 ? ' <' : '  '} ${b.x.toFixed(1).padStart(6)} ${b.y.toFixed(1).padStart(6)} ${b.h.toFixed(1).padStart(5)}  ${b.holder || ''}`);
  } catch (err) { console.error(err.message); process.exit(1); }
}
