// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');

global.window = global;
require('../js/players.js');
require('../js/formations.js');
const Sim = require('../js/sim.js');

const P = global.PLAYER_BY_ID;
const lineup = (formation, ids) => global.FORMATIONS[formation].map((slot, i) => ({ player: P[ids[i]], slot }));
const strong = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'mbappe']);
const weaker = lineup('4-4-2', ['oblak', 'theo', 'kimminjae', 'bastoni', 'davies', 'leekangin', 'rice', 'dejong', 'bernardo', 'leao', 'son']);
// strong v weaker with the default tactics is simulated once per seed and shared by every test that
// reads it (the same seed gives the same match); anything else is simulated as asked
const SVW = [];
const simulate = (home, away, seed, ...rest) => {
  if (home !== strong || away !== weaker || rest.length) return Sim.simulate(home, away, seed, ...rest);
  return SVW[seed] || (SVW[seed] = Sim.simulate(home, away, seed));
};

test('player data is complete and unique', () => {
  const ids = global.PLAYERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of global.PLAYERS) {
    assert.ok(p.ko && p.short && p.wiki, `missing names for ${p.id}`);
    assert.ok(['GK', 'DEF', 'MID', 'FWD'].includes(p.pos));
  }
});

test('every formation has 11 slots with exactly one GK', () => {
  for (const [name, slots] of Object.entries(global.FORMATIONS)) {
    assert.equal(slots.length, 11, name);
    assert.equal(slots.filter((s) => s.role === 'GK').length, 1, name);
  }
});

test('simulation is deterministic for a given seed', () => {
  assert.deepEqual(Sim.simulate(strong, weaker, 42), Sim.simulate(strong, weaker, 42)); // (not the shared copy)
});

test('score matches goal events and the match ends at 90', () => {
  const r = simulate(strong, weaker, 7);
  const goals = r.events.filter((e) => e.type === 'goal');
  assert.equal(goals.filter((g) => g.side === 'home').length, r.score.home);
  assert.equal(goals.filter((g) => g.side === 'away').length, r.score.away);
  assert.equal(r.events.at(-1).type, 'end');
});

test('scorelines are realistic and the stronger team wins more often', () => {
  let goals = 0, wins = 0, losses = 0;
  const n = 300;
  for (let s = 1; s <= n; s++) {
    const r = simulate(strong, weaker, s);
    goals += r.score.home + r.score.away;
    if (r.score.home > r.score.away) wins++;
    if (r.score.home < r.score.away) losses++;
  }
  const avg = goals / n;
  assert.ok(avg > 1.5 && avg < 5, `avg goals per match ${avg}`);
  assert.ok(wins > losses, `wins ${wins} vs losses ${losses}`);
});

test('players can be placed out of position (same player allowed on both teams)', () => {
  const allForwards = lineup('4-3-3', ['messi', 'mbappe', 'haaland', 'kane', 'salah', 'yamal', 'vinicius', 'son', 'dembele', 'raphinha', 'lewandowski']);
  const r = simulate(allForwards, allForwards, 3);
  assert.equal(r.events.at(-1).type, 'end');
});

test('every player has pace / physical / kicking skills in range', () => {
  for (const p of global.PLAYERS) {
    for (const k of ['pac', 'phy', 'fk']) assert.ok(p[k] >= 30 && p[k] <= 99, `${p.id}.${k}=${p[k]}`);
  }
});

test('fouls, cards and set pieces happen at realistic rates', () => {
  const n = 200;
  const t = { fouls: 0, yellows: 0, reds: 0, corners: 0, freekicks: 0, penalties: 0 };
  for (let s = 1; s <= n; s++) {
    const r = simulate(strong, weaker, s);
    for (const side of ['home', 'away']) for (const k of Object.keys(t)) t[k] += r.stats[side][k];
  }
  const per = (k) => t[k] / n;
  assert.ok(per('fouls') > 6 && per('fouls') < 30, `fouls ${per('fouls')}`);
  assert.ok(per('yellows') > 1 && per('yellows') < 7, `yellows ${per('yellows')}`);
  assert.ok(per('reds') < 1, `reds ${per('reds')}`);
  assert.ok(per('corners') > 3 && per('corners') < 14, `corners ${per('corners')}`);
  assert.ok(per('penalties') > 0.05 && per('penalties') < 0.8, `penalties ${per('penalties')}`);
});

test('a sent-off player takes no further part', () => {
  for (let s = 1; s <= 400; s++) {
    const r = simulate(strong, weaker, s);
    const reds = r.events.filter((e) => e.type === 'foul' && (e.card === 'red' || e.card === 'second-yellow'));
    if (!reds.length) continue;
    const red = reds[0];
    const after = r.events.slice(r.events.indexOf(red) + 1);
    const involved = after.some((e) => e.side === red.side && [e.from, e.to, e.holder].includes(red.by));
    assert.ok(!involved, `seed ${s}: player ${red.by} acted after a red card`);
    return;
  }
  assert.fail('no red card in 400 matches');
});

test('every set-piece event is followed by its delivery or shot', () => {
  const r = simulate(strong, weaker, 11, { home: { mentality: 'attacking', style: 'direct', press: 'high' } });
  r.events.forEach((e, i) => {
    if (e.type === 'penalty') assert.equal(r.events[i + 1].kind, 'penalty');
    if (e.type === 'corner') assert.equal(r.events[i + 1].kind, 'corner');
  });
});

test('tactics are accepted and change the match', () => {
  const a = simulate(strong, weaker, 5);
  const b = simulate(strong, weaker, 5, { home: { mentality: 'attacking', style: 'possession', press: 'high' } });
  assert.notDeepEqual(a.events, b.events);
});

test('every foul is followed by its free kick or penalty, and throw-ins by a throw', () => {
  for (let s = 1; s <= 150; s++) {
    const ev = simulate(strong, weaker, s).events;
    ev.forEach((e, i) => {
      if (e.type === 'foul') assert.ok(['freekick', 'penalty'].includes(ev[i + 1].type), `seed ${s}: foul then ${ev[i + 1].type}`);
      if (e.type === 'throwin') assert.equal(ev[i + 1].kind, 'throw', `seed ${s}`);
    });
  }
});

test('stoppage time is announced in both halves and played', () => {
  const r = simulate(strong, weaker, 21);
  const added = r.events.filter((e) => e.type === 'added');
  assert.equal(added.length, 2);
  assert.equal(added[0].minute, 45);
  assert.equal(added[1].minute, 90);
  const end = r.events.at(-1);
  assert.equal(end.minute, 90);
  assert.ok(end.plus >= 1, `end at 90+${end.plus}`);
  // no event before the break is labelled as second-half time
  const half = r.events.findIndex((e) => e.type === 'half');
  assert.ok(r.events.slice(0, half).every((e) => e.minute === undefined || e.minute <= 45));
});

test('stamina option: tired players are substituted from the bench (max 5)', () => {
  const bench = { home: ['alisson', 'dias', 'pedri', 'kane', 'salah'].map((id) => P[id]), away: ['raya', 'gabriel', 'odegaard', 'saka', 'kvara'].map((id) => P[id]) };
  let total = 0;
  for (let s = 1; s <= 40; s++) {
    const r = simulate(strong, weaker, s, null, { stamina: true, bench });
    const subs = r.events.filter((e) => e.type === 'sub');
    total += subs.length;
    for (const side of ['home', 'away']) assert.ok(subs.filter((e) => e.side === side).length <= 5);
    subs.forEach((e) => assert.ok(e.minute >= 58));
  }
  assert.ok(total / 40 >= 2, `avg subs ${total / 40}`);
  // the caller's lineup is never mutated
  assert.equal(strong[9].player.id, 'haaland');
  assert.equal(strong[9].energy, undefined);
  // without the option there are no subs
  assert.equal(simulate(strong, weaker, 3, null, { bench }).events.filter((e) => e.type === 'sub').length, 0);
});

test('ratings: everyone who played is rated 3-10, goals are credited, there is a man of the match', () => {
  const bench = { home: ['pedri', 'kane'].map((id) => P[id]), away: ['saka'].map((id) => P[id]) };
  for (let s = 1; s <= 30; s++) {
    const r = simulate(strong, weaker, s, null, { stamina: true, bench });
    const { players, mom } = r.ratings;
    assert.ok(players.length >= 22);
    players.forEach((p) => assert.ok(p.r >= 3 && p.r <= 10, `${p.id} ${p.r}`));
    assert.ok(players.some((p) => p.id === mom));
    r.events.filter((e) => e.type === 'goal').forEach((g) => assert.ok(P[g.pid], 'goal has scorer id'));
    const goals = players.reduce((n, p) => n + p.goals, 0);
    assert.equal(goals, r.score.home + r.score.away);
  }
});

test('dribbles: good dribblers take players on more often, failures lose the ball', () => {
  global.PLAYERS.forEach((p) => assert.ok(p.dri >= 25 && p.dri <= 99, `${p.id}.dri=${p.dri}`));
  const winger = lineup('4-3-3', ['courtois', 'hakimi', 'vandijk', 'saliba', 'taa', 'rodri', 'bellingham', 'debruyne', 'yamal', 'haaland', 'vinicius']);
  let byStars = 0, byDefs = 0;
  for (let s = 1; s <= 200; s++) {
    const ev = simulate(winger, weaker, s).events;
    ev.forEach((e, i) => {
      if (e.type !== 'dribble' || e.side !== 'home') return;
      if (e.from === 8 || e.from === 10) byStars++;
      if (winger[e.from].slot.role === 'DEF') byDefs++;
      // the next event with a team (skipping 'added' / 'half' boards) belongs to the tackler's side
      const nx = ev.slice(i + 1).find((x) => x.side);
      if (!e.ok && nx && !['half', 'kickoff'].includes(nx.type)) assert.equal(nx.side, 'away', 'a lost dribble gives the ball away');
    });
  }
  assert.ok(byStars > byDefs * 2, `stars ${byStars} vs defenders ${byDefs}`);
});

const OPEN_SHOTS = new Set(['shot', 'long']);
const isShot = (e) => ['goal', 'save', 'miss'].includes(e.type);

test('every player has a shooting skill in range', () => {
  global.PLAYERS.forEach((p) => assert.ok(p.sho >= 20 && p.sho <= 99, `${p.id}.sho=${p.sho}`));
});

test('open-play shots come from the attacking half, never from deep', () => {
  let n = 0;
  for (let s = 1; s <= 150; s++) {
    simulate(strong, weaker, s).events.filter((e) => isShot(e) && OPEN_SHOTS.has(e.kind)).forEach((e) => {
      n++;
      assert.ok(e.x >= 50, `seed ${s}: ${e.kind} shot from x=${e.x}`);
    });
  }
  assert.ok(n > 1000);
});

test('attacks keep moving forward: few passes go back from the final third', () => {
  let fromAtt = 0; let back = 0; let backDeep = 0;
  for (let s = 1; s <= 150; s++) {
    simulate(strong, weaker, s).events.forEach((e) => {
      if (e.type !== 'pass' || e.kind === 'throw') return;
      const L = e.side === 'home' ? strong : weaker;
      const fx = L[e.from].slot.x; const tx = L[e.to].slot.x;
      if (fx < 55) return;
      fromAtt++;
      if (tx < fx - 5) back++;
      if (tx < 30) backDeep++;
    });
  }
  assert.ok(back / fromAtt < 0.4, `backward ${(100 * back / fromAtt).toFixed(1)}%`);
  assert.ok(backDeep / fromAtt < 0.06, `back to the defence ${(100 * backDeep / fromAtt).toFixed(1)}%`);
});

test('shooting skill matters: a better finisher scores more from the same slot', () => {
  const withStriker = (sho) => strong.map((e, i) => (i === 9 ? { ...e, player: { ...e.player, sho } } : e));
  const goalsBy = (lu) => {
    let g = 0;
    for (let s = 1; s <= 300; s++) g += simulate(lu, weaker, s).events.filter((e) => e.type === 'goal' && e.side === 'home' && e.from === 9).length;
    return g;
  };
  const good = goalsBy(withStriker(95));
  const poor = goalsBy(withStriker(55));
  assert.ok(good > poor * 1.4, `sho 95: ${good} goals vs sho 55: ${poor}`);
});

test('in on goal after a through ball: shoot or take the man on, rarely pass back', () => {
  let n = 0; let decisive = 0; let longBack = 0; let fwdPasses = 0;
  for (let s = 1; s <= 150; s++) {
    const ev = simulate(strong, weaker, s).events;
    ev.forEach((e, i) => {
      const L = e.side === 'home' ? strong : weaker;
      // open play only: a corner or free kick aimed at a centre-back who has come up is not a back pass
      // (nor is the kick-off, which a forward plays back from the centre spot), and only a forward who
      // was found up the pitch by a team-mate: one who won the ball back in his own half may well lay it back
      const prev = ev[i - 1];
      const foundUpfield = !!prev && prev.type === 'pass' && prev.side === e.side && prev.to === e.from && prev.kind !== 'throw';
      if (e.type === 'pass' && !['throw', 'corner', 'fkcross'].includes(e.kind) && L[e.from].slot.x >= 70 && foundUpfield) {
        fwdPasses++;
        if (L[e.from].slot.x - L[e.to].slot.x > 30) longBack++;
      }
      if (e.type !== 'pass' || e.kind !== 'through' || L[e.to].slot.x < 60) return;
      const nx = ev[i + 1];
      if (!nx || nx.type === 'foul' || nx.type === 'added' || nx.type === 'half' || nx.type === 'end') return;
      n++;
      if (isShot(nx) || nx.type === 'dribble') decisive++;
    });
  }
  assert.ok(decisive / n > 0.6, `shot/dribble after a through ball ${(100 * decisive / n).toFixed(1)}%`);
  assert.ok(longBack / fwdPasses < 0.03, `long back passes from forwards ${(100 * longBack / fwdPasses).toFixed(1)}%`);
});

test('wing play: wingers run down the line, then cross or cut back into the box', () => {
  let runs = 0; let thenDelivery = 0; let crossGoals = 0; let headers = 0; let cutbacks = 0;
  const N = 150;
  for (let s = 1; s <= N; s++) {
    const ev = simulate(strong, weaker, s).events;
    ev.forEach((e, i) => {
      if (e.type === 'dribble' && e.ok && e.wing) {
        const nx = ev.slice(i + 1).find((x) => x.type !== 'foul' && x.type !== 'freekick');
        runs++;
        if (nx && (nx.type === 'pass' || nx.type === 'intercept') && (nx.kind === 'cross' || nx.kind === 'cutback')) thenDelivery++;
      }
      if ((e.type === 'pass' || e.type === 'intercept') && e.kind === 'cutback') cutbacks++;
      if (e.type === 'goal' && e.kind === 'header') headers++;
      const pv = ev[i - 1];
      if (e.type === 'goal' && pv && pv.type === 'pass' && (pv.kind === 'cross' || pv.kind === 'cutback')) crossGoals++;
    });
  }
  assert.ok(runs / N >= 2, `wing runs per match ${runs / N}`);
  assert.ok(thenDelivery / runs > 0.5, `delivery after a wing run ${(100 * thenDelivery / runs).toFixed(1)}%`);
  assert.ok(cutbacks / N >= 0.6, `cut-back attempts per match ${cutbacks / N}`);
  assert.ok(crossGoals / N >= 0.22, `goals from crosses / cut-backs per match ${crossGoals / N}`);
  assert.ok(headers / N >= 0.15, `headed goals per match ${headers / N}`);
});

test('free-kick skill decides direct free kicks, shooting skill decides open-play shots', () => {
  // the best free-kick taker on the pitch takes them: compare a specialist with a poor taker
  const withTaker = (fk) => strong.map((e, i) => (i === 7 ? { ...e, player: { ...e.player, fk } } : e));
  const fkGoals = (lu) => {
    let g = 0;
    for (let s = 1; s <= 600; s++) g += simulate(lu, weaker, s).events.filter((e) => e.type === 'goal' && e.side === 'home' && e.kind === 'freekick').length;
    return g;
  };
  const specialist = fkGoals(withTaker(99));
  const poor = fkGoals(withTaker(60).map((e) => ({ ...e, player: { ...e.player, fk: Math.min(e.player.fk, 60) } })));
  assert.ok(specialist > poor * 1.5, `fk 99: ${specialist} free-kick goals vs all takers <= 60: ${poor}`);
});

test('nobody shoots straight from the kick-off', () => {
  for (let s = 1; s <= 300; s++) {
    const ev = simulate(strong, weaker, s).events;
    ev.forEach((e, i) => {
      if (e.type === 'kickoff') assert.ok(!isShot(ev[i + 1] || {}), `seed ${s}: shot right after kick-off at ${e.minute}'`);
    });
  }
});

test('penalties are scored at a realistic rate (~3 in 4), better takers score more', () => {
  // the strong side's 2,000 matches (~125 penalties) are the shared ones; the poor takers', far
  // below, show in 800
  const rate = (home, n0) => {
    let n = 0; let g = 0;
    for (let s = 1; s <= n0; s++) {
      simulate(home, weaker, s).events.forEach((e) => {
        if (e.kind === 'penalty' && e.side === 'home' && isShot(e)) { n++; if (e.type === 'goal') g++; }
      });
    }
    return g / n;
  };
  const r = rate(strong, 2000);
  assert.ok(r > 0.72 && r < 0.85, `penalty conversion ${(100 * r).toFixed(1)}%`);
  const poor = strong.map((e) => ({ ...e, player: { ...e.player, sho: 55, fk: 55 } }));
  assert.ok(rate(poor, 800) < r - 0.05, 'a poor taker converts noticeably less');
});

test('each match has a referee; cards are realistic and depend on how strict he is', () => {
  const N = 600;
  let y = 0; let r = 0;
  const strict = []; const lenient = [];
  for (let s = 1; s <= N; s++) {
    const res = simulate(strong, weaker, s);
    assert.ok(res.referee && res.referee.name, 'referee named');
    assert.ok(res.referee.strict >= 0.5 && res.referee.strict <= 1.6, `strictness ${res.referee.strict}`);
    const yy = res.stats.home.yellows + res.stats.away.yellows;
    y += yy; r += res.stats.home.reds + res.stats.away.reds;
    if (res.referee.strict >= 1.2) strict.push(yy);
    if (res.referee.strict <= 0.8) lenient.push(yy);
  }
  assert.ok(y / N > 1.2 && y / N < 3, `yellows per match ${y / N}`);
  assert.ok(r / N < 0.15, `reds per match ${r / N}`);
  const avg = (a) => a.reduce((p, q) => p + q, 0) / a.length;
  assert.ok(strict.length > 30 && lenient.length > 30, 'both kinds of referee turn up');
  assert.ok(avg(strict) > avg(lenient) * 1.6, `strict ${avg(strict).toFixed(2)} vs lenient ${avg(lenient).toFixed(2)} yellows`);
  // the same seed always gets the same referee
  assert.deepEqual(simulate(strong, weaker, 7).referee, simulate(strong, weaker, 7).referee);
});

// ---------- realism pack: offside, woodwork & rebounds, game state, form, xG ----------
const many = (n, fn, home = strong, away = weaker) => { for (let s = 1; s <= n; s++) fn(simulate(home, away, s), s); };

test('offside: runs are flagged now and then, and play restarts with a free kick to the defenders', () => {
  let flags = 0; let ruledOut = 0; const N = 300;
  many(N, (r, s) => r.events.forEach((e, i) => {
    if (e.type === 'offside') {
      flags++;
      const nx = r.events[i + 1];
      assert.equal(nx.type, 'freekick', `seed ${s}: offside then ${nx.type}`);
      assert.notEqual(nx.side, e.side, `seed ${s}: free kick goes to the defending side`);
    }
    if (e.type === 'nogoal') ruledOut++;
  }));
  assert.ok(flags / N > 0.4 && flags / N < 3, `offsides per match ${flags / N}`);
  assert.ok(ruledOut / N > 0.03 && ruledOut / N < 0.35, `goals ruled out per match ${ruledOut / N}`);
  many(50, (r) => {
    const goals = r.events.filter((e) => e.type === 'goal');
    assert.equal(goals.filter((g) => g.side === 'home').length, r.score.home, 'ruled-out goals do not count');
  });
});

test('offside: well-timed runs and passes are caught less often than clumsy ones', () => {
  const flags = (home) => { let n = 0; many(600, (r) => { n += r.stats.home.offsides; }, home); return n / 600; };
  const clumsy = strong.map((e) => ({ ...e, player: { ...e.player, att: 58, pas: 58 } }));
  const good = flags(strong);
  assert.ok(flags(clumsy) > good * 1.5, `clumsy ${flags(clumsy)} vs good ${good} offsides per match`);
});

test('free kicks: specialists go for goal, otherwise they are worked short or crossed', () => {
  const count = (home) => {
    const c = { range: 0, direct: 0, routine: 0, layoffShots: 0 };
    many(800, (r) => r.events.forEach((e, i) => {
      if (e.type === 'freekick' && e.side === 'home' && e.range) { c.range++; if (e.direct) c.direct++; }
      if (e.type === 'freekick' && e.side === 'home' && e.routine) {
        c.routine++;
        const pass = r.events[i + 1];
        assert.ok(pass.type === 'pass' && pass.fk && pass.from === e.holder, 'a worked free kick is rolled to a team-mate');
        if (isShot(r.events[i + 2] || {})) c.layoffShots++;
      }
    }), home);
    return c;
  };
  const good = count(strong);
  const poor = count(strong.map((e) => ({ ...e, player: { ...e.player, fk: 55 } })));
  assert.ok(good.routine > 50 && good.layoffShots > 20, `worked free kicks ${good.routine}, struck after the lay-off ${good.layoffShots}`);
  assert.ok(good.direct / good.range > poor.direct / poor.range + 0.15, `direct from range: good takers ${(good.direct / good.range).toFixed(2)}, poor ${(poor.direct / poor.range).toFixed(2)}`);
});

test('a player who wins the ball plays on from where he won it, not from his place in the formation', () => {
  let cleared = 0; let shotStraightAway = 0;
  many(1500, (r) => r.events.forEach((e, i) => {
    if (e.type !== 'intercept' || !['corner', 'fkcross', 'cross'].includes(e.kind)) return;
    cleared++;
    const nx = r.events.slice(i + 1).find((x) => x.type !== 'added');
    // won in his own box: nobody shoots at the other goal with his next touch
    if (nx && isShot(nx) && nx.side !== e.side) shotStraightAway++;
  }));
  assert.ok(cleared > 500, `crosses and corners cleared: ${cleared}`);
  assert.equal(shotStraightAway, 0, `shots straight after clearing a ball from his own box: ${shotStraightAway}`);
});

test('woodwork and rebounds: shots hit the frame, parries and posts give second chances', () => {
  let wood = 0; let rebounds = 0; let reboundGoals = 0; const N = 300;
  many(N, (r) => r.events.forEach((e) => {
    if (e.type === 'miss' && e.woodwork) wood++;
    if (isShot(e) && e.rebound) { rebounds++; if (e.type === 'goal') reboundGoals++; }
  }));
  assert.ok(wood / N > 0.3 && wood / N < 1.4, `woodwork per match ${wood / N}`);
  assert.ok(rebounds / N > 0.4, `rebound shots per match ${rebounds / N}`);
  assert.ok(reboundGoals / N > 0.05, `rebound goals per match ${reboundGoals / N}`);
});

test('game state: a team chasing the game late attacks more, a team protecting a lead sits back', () => {
  let trailingLate = 0; let leadingLate = 0;
  // equal sides, so being ahead does not just mean being the better team
  many(500, (r) => {
    const sc = { home: 0, away: 0 };
    r.events.forEach((e) => {
      if (e.type === 'half') return;
      if (isShot(e) && e.minute >= 70 && e.kind !== 'penalty') {
        const diff = sc[e.side] - sc[e.side === 'home' ? 'away' : 'home'];
        if (diff < 0) trailingLate++;
        if (diff > 0) leadingLate++;
      }
      if (e.type === 'goal') sc[e.side]++;
    });
  }, strong, strong);
  // the real effect is about 1.3x (measured over 8000 seeds); 500 seeds scatter around it, so leave a margin
  assert.ok(trailingLate > leadingLate * 1.15, `late shots: trailing ${trailingLate} vs leading ${leadingLate}`);
});

test('form on the day: players vary from match to match, the same seed gives the same form', () => {
  const a = simulate(strong, weaker, 11).form;
  const b = simulate(strong, weaker, 12).form;
  assert.ok(a && Object.keys(a).length >= 22);
  assert.deepEqual(a, simulate(strong, weaker, 11).form);
  assert.notDeepEqual(a, b);
  Object.values(a).forEach((f) => assert.ok(f >= 0.9 && f <= 1.1, `form ${f}`));
});

test('xG is recorded for every shot and adds up to a sensible match total', () => {
  let xg = 0; let goals = 0; const N = 300;
  many(N, (r) => {
    r.events.filter(isShot).forEach((e) => assert.ok(e.xg > 0 && e.xg < 1, `xg ${e.xg}`));
    xg += r.stats.home.xg + r.stats.away.xg;
    goals += r.score.home + r.score.away;
  });
  assert.ok(Math.abs(xg - goals) / goals < 0.15, `xG ${(xg / N).toFixed(2)} vs goals ${(goals / N).toFixed(2)} per match`);
});

test('legends: a pool of all-time greats with full skills that plays like anyone else', () => {
  const legends = PLAYERS.filter((p) => p.legend);
  assert.ok(legends.length >= 60, `legends ${legends.length}`);
  ['GK', 'DEF', 'MID', 'FWD'].forEach((pos) => assert.ok(legends.filter((p) => p.pos === pos).length >= 10, pos));
  const ids = PLAYERS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  legends.forEach((p) => {
    ['att', 'pas', 'def', 'pac', 'phy', 'fk', 'dri', 'sho', 'ovr'].forEach((k) => assert.ok(p[k] >= 10 && p[k] <= 99, `${p.id}.${k}=${p[k]}`));
    assert.ok(p.ko && p.short && p.wiki, p.id);
  });
  const pick = (ids2, f) => FORMATIONS[f].map((slot, i) => ({ player: PLAYER_BY_ID[ids2[i]], slot }));
  const legendXI = pick(['yashin', 'cafu', 'beckenbauer', 'maldini', 'robertocarlos', 'xavi', 'zidane', 'matthaus', 'maradona', 'pele', 'cruyff'], '4-3-3');
  let w = 0; let l = 0;
  for (let s = 1; s <= 200; s++) {
    const r = simulate(legendXI, weaker, s);
    if (r.score.home > r.score.away) w++;
    if (r.score.home < r.score.away) l++;
  }
  assert.ok(w > l * 2, `legends ${w} wins vs ${l} losses`);
});

// ---------- every skill is wired into the match ----------
const clones = (over = {}, roles = null) => global.FORMATIONS['4-3-3'].map((slot, i) => {
  const player = { id: `c${i}`, name: `C${i}`, ko: 'C', short: 'C', pos: slot.role, ovr: 75, att: 75, pas: 75, def: 75, pac: 75, dri: 75, phy: 75, fk: 75, sho: 75 };
  if (!roles || roles.includes(slot.role)) Object.assign(player, over);
  return { player, slot };
});

test('long-range shots happen, and players who strike the ball well take more of them', () => {
  const longShots = (lu) => {
    let n = 0;
    for (let s = 1; s <= 400; s++) n += simulate(lu, clones(), s).events.filter((e) => isShot(e) && e.kind === 'long' && e.side === 'home').length;
    return n / 400;
  };
  const average = longShots(clones());
  const strikers = longShots(clones({ sho: 92, fk: 92 }, ['MID']));
  assert.ok(average > 0.08, `long shots per match (average side) ${average}`);
  assert.ok(strikers > average * 1.6, `long shots: strikers of the ball ${strikers} vs average ${average}`);
});

test('a commanding goalkeeper claims more crosses and corners', () => {
  const claims = (phy) => {
    let n = 0;
    const home = clones({ phy }, ['GK']);
    for (let s = 1; s <= 400; s++) n += simulate(home, clones(), s).events.filter((e) => e.type === 'intercept' && e.side === 'away' && e.by === 0).length;
    return n;
  };
  const strong = claims(95);
  const weak = claims(55);
  assert.ok(strong > weak * 1.5, `high balls claimed: phy 95 ${strong} vs phy 55 ${weak}`);
});

test('the best penalty taker steps up (shooting and kicking, not general attacking play)', () => {
  // index 9 is the best finisher; index 8 has the higher "att" but is a poor striker of the ball
  const home = clones().map((e, i) => (i === 9 ? { ...e, player: { ...e.player, sho: 95, fk: 90 } }
    : i === 8 ? { ...e, player: { ...e.player, att: 99, sho: 60, fk: 60 } } : e));
  let n = 0;
  for (let s = 1; s <= 400; s++) {
    simulate(home, clones(), s).events.forEach((e) => {
      if (e.type === 'penalty' && e.side === 'home') { n++; assert.equal(e.holder, 9, `seed ${s}`); }
    });
  }
  assert.ok(n >= 10, `penalties seen ${n}`);
});

test('pace, dribbling and strength each help a side win', () => {
  // mean goal difference over seeds 1..n; the same seeds for every side compared (common random
  // numbers). The big effects show in 300 matches; free-kick skill, the smallest, gets 800.
  const diffs = (over, n) => {
    const gd = [];
    for (let s = 1; s <= n; s++) { const r = simulate(clones(over), clones(), s); gd.push(r.score.home - r.score.away); }
    return gd;
  };
  const mean = (a, n) => a.slice(0, n).reduce((t, x) => t + x, 0) / n;
  const even = diffs({}, 800);
  for (const k of ['pac', 'dri', 'phy', 'sho', 'pas', 'def', 'att', 'fk']) {
    const n = k === 'fk' ? 800 : 300;
    const d = mean(diffs({ [k]: 93 }, n), n);
    assert.ok(d > mean(even, n), `${k} +18 on every player: goal difference ${d.toFixed(2)} vs ${mean(even, n).toFixed(2)} for equal sides (${n} matches)`);
  }
});

test('one-twos: players combine past a defender, better passers pull it off more often', () => {
  const run = (lu) => {
    let n = 0; let ok = 0;
    for (let s = 1; s <= 400; s++) {
      const r = simulate(lu, clones(), s);
      r.events.forEach((e, i) => {
        if (e.type !== 'onetwo' || e.side !== 'home') return;
        n++;
        if (e.ok) ok++;
        assert.notEqual(e.from, e.via, 'played off a team-mate');
        assert.notEqual(lu[e.via].slot.role, 'GK');
        // lost: the next event with a team belongs to the defender who read it
        if (!e.ok) {
          const nx = r.events.slice(i + 1).find((x) => x.side);
          if (nx) assert.equal(nx.side, 'away', `seed ${s}: ${nx.type} after a lost one-two`);
        }
      });
      assert.equal(r.stats.home.oneTwos, r.events.filter((e) => e.type === 'onetwo' && e.side === 'home').length);
    }
    return { perMatch: n / 400, rate: ok / n };
  };
  const average = run(clones());
  const passers = run(clones({ pas: 92 }));
  assert.ok(average.perMatch > 1 && average.perMatch < 12, `one-twos per match ${average.perMatch}`);
  assert.ok(passers.perMatch > average.perMatch * 1.3, `attempts: passers ${passers.perMatch} vs average ${average.perMatch}`);
  assert.ok(passers.rate > average.rate + 0.08, `success: passers ${passers.rate.toFixed(2)} vs average ${average.rate.toFixed(2)}`);
});

test('switching play: when the block is dragged to one side, players with vision move the ball to the other', () => {
  const run = (lu) => {
    let n = 0; let long = 0;
    for (let s = 1; s <= 300; s++) {
      const r = simulate(lu, clones(), s);
      r.events.forEach((e) => {
        if (!e.switchPlay || e.side !== 'home') return;
        n++;
        if (e.kind === 'switch') long++;
        // it really goes across: from one side of the pitch towards the other
        const from = lu[e.from].slot.y; const to = lu[e.to].slot.y;
        assert.ok(Math.abs(to - from) >= 30, `seed ${s}: switch from y=${from} to y=${to}`);
        assert.ok(Math.abs(from - 50) >= 10, `seed ${s}: switch started centrally (y=${from})`);
      });
      assert.equal(r.stats.home.switches, r.events.filter((e) => e.switchPlay && e.side === 'home').length);
    }
    return { perMatch: n / 300, long: long / 300 };
  };
  const average = run(clones());
  const playmakers = run(clones({ pas: 92 }));
  assert.ok(average.perMatch > 0.3, `switches per match ${average.perMatch}`);
  assert.ok(average.long > 0.1, `long switches per match ${average.long}`);
  assert.ok(playmakers.perMatch > average.perMatch * 1.3, `playmakers ${playmakers.perMatch} vs average ${average.perMatch}`);
});

test('a goal is only ruled out for offside when it is scored straight from the run in behind', () => {
  let ruledOut = 0;
  for (let s = 1; s <= 1500; s++) {
    const ev = simulate(strong, weaker, s).events;
    ev.forEach((e, i) => {
      if (e.type !== 'nogoal') return;
      ruledOut++;
      const prev = ev.slice(0, i).reverse().find((x) => x.type !== 'added'); // (the stoppage-time board may sit in between)
      // the event before it is the through ball / ball over the top to the same player
      assert.equal(prev.type, 'pass', `seed ${s}: goal ruled out after a ${prev.type}`);
      assert.ok(prev.kind === 'through' || prev.kind === 'long', `seed ${s}: ruled out after a ${prev.kind} pass`);
      assert.equal(prev.to, e.from);
      assert.equal(e.kind, 'shot');
    });
  }
  assert.ok(ruledOut >= 5, `goals ruled out in 1500 matches: ${ruledOut}`);
});

test('the event stream is consistent: the clock never runs back, the ball is played by whoever has it, stats match events', () => {
  const SHOTS = new Set(['goal', 'save', 'miss', 'nogoal']);
  const opp = (x) => (x === 'home' ? 'away' : 'home');
  const forms = Object.keys(global.FORMATIONS);
  for (let s = 1; s <= 300; s++) {
    const home = lineup(forms[s % forms.length], strong.map((e) => e.player.id));
    const away = lineup(forms[(s * 3 + 1) % forms.length], weaker.map((e) => e.player.id));
    const r = simulate(home, away, s * 7717, null, { stamina: s % 2 === 0, bench: { home: [P.kane, P.pedri], away: [P.salah, P.rodri] } });
    let holder = null; let clock = -1; const n = { home: {}, away: {} };
    r.events.forEach((e, i) => {
      const nx = r.events[i + 1];
      if (e.type === 'half') clock = 45;
      if (e.minute !== undefined && e.type !== 'half') {
        const abs = e.minute + (e.plus || 0);
        assert.ok(abs >= clock, `seed ${s}: ${e.type} at ${abs}' after ${clock}'`);
        clock = abs;
      }
      const plays = ['pass', 'intercept', 'offside', 'dribble', 'onetwo'].includes(e.type) || SHOTS.has(e.type);
      if (plays && holder && !['throw', 'corner', 'fkcross'].includes(e.kind)) {
        assert.deepEqual({ side: e.side, i: e.from }, holder, `seed ${s}: ${e.type} by a player who does not have the ball (after ${r.events[i - 1].type})`);
      }
      if (['kickoff', 'goalkick', 'gkball', 'freekick', 'penalty', 'corner', 'throwin'].includes(e.type)) holder = { side: e.side, i: e.holder };
      else if (e.type === 'pass') holder = { side: e.side, i: e.to };
      else if (e.type === 'intercept') holder = nx && (nx.type === 'corner' || nx.type === 'throwin') ? null : { side: opp(e.side), i: e.by };
      else if (e.type === 'dribble') holder = nx && nx.type === 'foul' ? null : e.ok ? { side: e.side, i: e.from } : { side: opp(e.side), i: e.by };
      else if (e.type === 'onetwo') holder = e.ok ? { side: e.side, i: e.from } : { side: opp(e.side), i: e.by };
      else if (e.type !== 'added' && e.type !== 'sub') holder = null;
      if (e.side) n[e.side][e.type] = (n[e.side][e.type] || 0) + 1;
    });
    for (const side of ['home', 'away']) {
      const st = r.stats[side]; const c = (k) => n[side][k] || 0;
      assert.equal(st.shots, c('goal') + c('save') + c('miss'), `seed ${s}: shots`);
      assert.equal(st.onTarget, c('goal') + c('save'), `seed ${s}: on target`);
      assert.equal(st.corners, c('corner'), `seed ${s}: corners`);
      assert.equal(st.fouls, c('foul'), `seed ${s}: fouls`);
      assert.equal(st.offsides, c('offside') + c('nogoal'), `seed ${s}: offsides`);
      assert.ok(st.completed <= st.passes);
    }
  }
});
