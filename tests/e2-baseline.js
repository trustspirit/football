// Baseline effect sizes of the current engine (Sim.simulate), measured as good-vs-poor ratios.
// Engine 2 must show at least these effects (see tests/sim.test.js for the originals).
// Run: node tests/e2-baseline.js  -> writes tests/e2-baseline.json
// Each metric is { good, poor, ratio }; "ratio" is documented per metric below (normally good/poor,
// flipped where lower is better so that ratio > 1 always means "the good side does better").
global.window = global;
const fs = require('fs');
const path = require('path');
require('../js/players.js');
require('../js/formations.js');
const { simulate } = require('../js/sim.js');

const clones = (over = {}, roles = null, idx = null) => global.FORMATIONS['4-3-3'].map((slot, i) => {
  const player = { id: `c${i}`, name: `C${i}`, ko: 'C', short: 'C', pos: slot.role, ovr: 75, att: 75, pas: 75, def: 75, pac: 75, dri: 75, phy: 75, fk: 75, sho: 75 };
  if ((!roles || roles.includes(slot.role)) && (idx == null || idx === i)) Object.assign(player, over);
  return { player, slot };
});
const N = 1500;
const out = {};
// run n matches of (home, away, tactics); fold each result with fn into an accumulator
const run = (n, home, away, tactics, fn) => { const acc = {}; for (let s = 1; s <= n; s++) fn(simulate(home, away, s, tactics), acc); return acc; };
const add = (acc, k, v) => { acc[k] = (acc[k] || 0) + v; };
const put = (name, good, poor, ratio) => { out[name] = { good: +good.toFixed(4), poor: +poor.toFixed(4), ratio: +ratio.toFixed(4) }; console.log(name, out[name]); };
const rate = (a, b) => (b ? a / b : 0);

// shooting: goals by the striker (slot 9), sho 95 vs 55 on him. ratio = good/poor goals.
{
  const g = (sho) => run(N, clones({ sho }, null, 9), clones(), undefined, (r, a) => add(a, 'g', r.events.filter((e) => e.type === 'goal' && e.side === 'home' && e.from === 9).length)).g || 0;
  const good = g(95), poor = g(55); put('shooting_striker_goals', good, poor, rate(good, poor));
}
// passing: home pass completion, pas 92 vs 55 on every player. ratio = good/poor completion rate.
{
  const f = (pas) => { const a = run(N, clones({ pas }), clones(), undefined, (r, a) => { add(a, 'c', r.stats.home.completed); add(a, 'p', r.stats.home.passes); }); return a.c / a.p; };
  const good = f(92), poor = f(55); put('passing_completion', good, poor, rate(good, poor));
}
// dribbling: share of dribbles won, dri 92 vs 55 on every player. ratio = good/poor win rate.
{
  const f = (dri) => { const a = run(N, clones({ dri }), clones(), undefined, (r, a) => { add(a, 'w', r.stats.home.dribblesWon); add(a, 'd', r.stats.home.dribbles); }); return a.w / a.d; };
  const good = f(92), poor = f(55); put('dribbling_win_rate', good, poor, rate(good, poor));
}
// defending: goals conceded by home, def 93 vs 55 on every home player. ratio = poor/good conceded (lower is better).
{
  const f = (def) => { const a = run(N, clones({ def }), clones(), undefined, (r, a) => add(a, 'g', r.score.away)); return a.g / N; };
  const good = f(93), poor = f(55); put('defending_goals_conceded', good, poor, rate(poor, good));
}
// pace: share of home through balls that find their man, pac 93 vs 55 on every home player. ratio = good/poor.
{
  const f = (pac) => {
    const a = run(N, clones({ pac }), clones(), undefined, (r, a) => r.events.forEach((e) => {
      if (e.kind !== 'through' || e.side !== 'home') return;
      if (e.type === 'pass') add(a, 'ok', 1);
      if (e.type === 'pass' || e.type === 'intercept') add(a, 'all', 1);
    }));
    return a.ok / a.all;
  };
  const good = f(93), poor = f(55); put('pace_through_ball_success', good, poor, rate(good, poor));
}
// physical: crosses/corners claimed by the home goalkeeper per match, GK phy 95 vs 55. ratio = good/poor.
{
  const f = (phy) => { const a = run(N, clones({ phy }, ['GK']), clones(), undefined, (r, a) => add(a, 'n', r.events.filter((e) => e.type === 'intercept' && e.side === 'away' && e.by === 0).length)); return a.n / N; };
  const good = f(95), poor = f(55); put('physical_gk_claims_per_match', good, poor, rate(good, poor));
}
// free kicks: direct free-kick goals per match, taker (slot 7) fk 99 vs everyone at 60. ratio = good/poor. 4x matches (rare event).
{
  const f = (fk) => { const a = run(N * 4, clones({ fk: 60 }).map((e, i) => (i === 7 ? { ...e, player: { ...e.player, fk } } : e)), clones(), undefined, (r, a) => add(a, 'g', r.events.filter((e) => e.type === 'goal' && e.side === 'home' && e.kind === 'freekick').length)); return a.g / (N * 4); };
  const good = f(99), poor = f(60); put('freekick_goals_per_match', good, poor, rate(good, poor));
}
// goalkeeper: save share of away shots on target (saves / (saves + goals)), GK def 95 vs 55. ratio = good/poor.
{
  const f = (def) => {
    const a = run(N, clones({ def }, ['GK']), clones(), undefined, (r, a) => r.events.forEach((e) => {
      if (e.side !== 'away') return;
      if (e.type === 'save') add(a, 's', 1);
      if (e.type === 'save' || e.type === 'goal') add(a, 'on', 1);
    }));
    return a.s / a.on;
  };
  const good = f(95), poor = f(55); put('goalkeeper_save_rate', good, poor, rate(good, poor));
}
// tactics: home shots per match, attacking mentality vs defensive. ratio = attacking/defensive.
{
  const f = (mentality) => { const a = run(N, clones(), clones(), { home: { mentality } }, (r, a) => add(a, 's', r.stats.home.shots)); return a.s / N; };
  const good = f('attacking'), poor = f('defensive'); put('tactics_attacking_shots', good, poor, rate(good, poor));
}
// pressing: balls the away side loses to the home side's interceptions in open play (no set pieces) per match, high vs low press. ratio = high/low.
{
  const SET = new Set(['corner', 'fkcross', 'throw', 'cross', 'cutback']);
  const f = (press) => { const a = run(N, clones(), clones(), { home: { press } }, (r, a) => add(a, 'n', r.events.filter((e) => e.type === 'intercept' && e.side === 'away' && !SET.has(e.kind)).length)); return a.n / N; };
  const good = f('high'), poor = f('low'); put('tactics_press_ball_wins', good, poor, rate(good, poor));
}
// referee: yellow cards per match, strict (>=1.2) vs lenient (<=0.8) referees over 2x matches. ratio = strict/lenient.
{
  const S = [], L = [];
  for (let s = 1; s <= N * 2; s++) {
    const r = simulate(clones(), clones(), s);
    const y = r.stats.home.yellows + r.stats.away.yellows;
    if (r.referee.strict >= 1.2) S.push(y);
    if (r.referee.strict <= 0.8) L.push(y);
  }
  const avg = (x) => x.reduce((p, q) => p + q, 0) / x.length;
  put('referee_yellows_per_match', avg(S), avg(L), avg(S) / avg(L));
}

fs.writeFileSync(path.join(__dirname, 'e2-baseline.json'), JSON.stringify(out, null, 2) + '\n');
