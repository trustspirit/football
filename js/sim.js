// Match engine: produces a deterministic list of events from two lineups + seed (+ tactics).
// A lineup is [{ player, slot: { role, x, y } }, ...] (11 entries).
//
// What shapes the result:
//  - Player skills: sho (shooting), fk (free kicks / set-piece delivery), att, dri, pas, def,
//    pac (pace), phy (aerial/strength).
//  - Out-of-position penalty, sent-off players (10 vs 11), line strength by formation.
//  - Tactics per team: mentality, style, press.
//  - Set pieces: fouls -> free kicks / penalties (+ yellow/red cards), corners from
//    parries, deflections and clearances.
(function (root) {
  // team shape and pitch control, shared with the playback (js/shape.js)
  const Shape = typeof module !== 'undefined' && module.exports ? require('./shape.js') : root.Shape;
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const other = (side) => (side === 'home' ? 'away' : 'home');

  const TACTIC_DEFAULT = { mentality: 'balanced', style: 'balanced', press: 'mid' };
  const LINE_NORM = { DEF: 4, MID: 3.5, FWD: 2.5 };
  // Pass choice: team-mates within NEAR meters are equally easy to find; beyond that the chance
  // of being picked falls off (by a factor e every FALLOFF meters, stretched for direct sides).
  const NEAR = 16;
  const FALLOFF = 9;
  // Chance per touch of shooting inside the box / from its edge, and of a pass or dribble being fouled.
  // pass success: how much the pitch-control safety of the chosen pass moves it, around its usual value
  const SAFE_MEAN = 0.7;
  const SAFE_WEIGHT = 0.25;
  const SHOOT_BOX = 0.23;
  const SHOOT_EDGE = 0.12;
  const FOUL_P = 0.042; // about 8 fouls a match: a real match has more, but this one is over in a few minutes
  const AERIAL = new Set(['long', 'switch', 'cross', 'punt', 'corner', 'fkcross']);

  const PASS_MOD = {
    short: 0.03, cutback: 0.02, through: -0.08, long: -0.1, switch: -0.06, cross: -0.12, punt: -0.2, corner: -0.05, fkcross: -0.05,
  };
  const SHOT_MOD = {
    shot: { on: 0.06, goal: 0.06 },
    long: { on: -0.1, goal: -0.05 },
    header: { on: 0.04, goal: 0.1 },
    freekick: { on: -0.12, goal: 0 },
  };
  const MENTALITY = {
    defensive: { shoot: 0.85, forward: 0.85, defLine: 3 },
    balanced: { shoot: 1, forward: 1, defLine: 0 },
    attacking: { shoot: 1.15, forward: 1.3, defLine: -3 },
  };
  const STYLE = {
    possession: { short: 0.04, long: 0.5, through: 0.8, cross: 0.8 },
    balanced: { short: 0, long: 1, through: 1, cross: 1 },
    direct: { short: 0, long: 1.6, through: 1.1, cross: 1.4, aerial: 0.05 },
    counter: { short: 0, long: 1.1, through: 1.2, cross: 1 },
  };
  const PRESS = {
    low: { ownHalf: 0.03, foul: 0.8, fwdLine: -6 },
    mid: { ownHalf: 0, foul: 1, fwdLine: 0 },
    high: { ownHalf: -0.06, foul: 1.35, fwdLine: 6 },
  };

  // Referees (fictional). Strictness 0.55 (lets play go on) .. 1.5 (card-happy).
  const REFEREES = [
    '김도윤', '박지훈', '이서준', '최민재', 'Marco Ferretti', 'Lukas Brandt', 'Jonas Vik', 'Ahmed Saleh',
    'Pedro Alves', 'Tomás Ruiz', 'Liam Carter', 'Yuto Morita', 'Antoine Leclerc', 'Nikola Petrov',
  ];
  function pickReferee(seed) {
    const r = mulberry32((seed ^ 0x9e3779b9) >>> 0); // own stream: does not disturb the match
    const name = REFEREES[Math.floor(r() * REFEREES.length)];
    const strict = Math.round((0.55 + 0.95 * ((r() + r()) / 2)) * 100) / 100; // most are middling
    return { name, strict };
  }

  // Tiredness (only with the stamina option): 100 energy = full strength, 0 = 75 %.
  const fatigueOf = (entry) => (entry.energy == null ? 1 : 0.75 + 0.25 * (entry.energy / 100));

  // A player out of their natural role loses effectiveness (technical stats only).
  function eff(entry, stat) {
    const { player, slot } = entry;
    // form on the day (about +-3 %, up to +-8 %) and tiredness
    const v = (player[stat] ?? (stat === 'dri' ? 60 : 70)) * fatigueOf(entry) * (entry.form ?? 1);
    if (stat === 'pac' || stat === 'phy' || stat === 'fk') return v;
    if (player.pos === slot.role) return v;
    if (player.pos === 'GK' || slot.role === 'GK') return v * 0.5;
    return v * 0.88;
  }

  // ---------- player ratings (6.0 base, like a newspaper match report) ----------
  // Walks the event list, tracking who is in each lineup index (substitutions change it),
  // and tags goal / card events with player ids so names stay right after subs.
  function rateMatch(events, startIds, score) {
    const ids = { home: [...startIds.home], away: [...startIds.away] };
    const R = {};
    const touch = (side, i) => {
      const id = ids[side][i];
      if (!R[id]) R[id] = { id, side, r: 6.0, goals: 0, assists: 0, saves: 0, cards: '', subIn: null, subOut: null };
      return R[id];
    };
    ['home', 'away'].forEach((s) => ids[s].forEach((_, i) => touch(s, i)));
    const opp = (s) => (s === 'home' ? 'away' : 'home');
    const gkIndex = { home: startIds.gk.home, away: startIds.gk.away };
    const SHOTS = new Set(['goal', 'save', 'miss']);
    events.forEach((e, n) => {
      switch (e.type) {
        case 'pass': {
          const passer = touch(e.side, e.from);
          passer.r += e.kind === 'through' || e.kind === 'cross' ? 0.08 : 0.03;
          // key pass: the receiver shoots next
          const nx = events[n + 1];
          if (nx && SHOTS.has(nx.type) && nx.side === e.side && nx.from === e.to) passer.r += 0.2;
          break;
        }
        case 'intercept':
          touch(opp(e.side), e.by).r += 0.12;
          touch(e.side, e.from).r -= 0.03;
          break;
        case 'goal': {
          e.pid = ids[e.side][e.from];
          const g = touch(e.side, e.from); g.r += 1.0; g.goals++;
          if (e.assist != null) { e.apid = ids[e.side][e.assist]; const a = touch(e.side, e.assist); a.r += 0.55; a.assists++; }
          touch(opp(e.side), gkIndex[opp(e.side)]).r -= 0.3;
          break;
        }
        case 'save': {
          const k = touch(opp(e.side), e.keeper); k.r += 0.2; k.saves++;
          touch(e.side, e.from).r += 0.05;
          break;
        }
        case 'miss': touch(e.side, e.from).r -= 0.05; break;
        case 'onetwo':
          // give-and-go: both players share the credit, the defender takes it when he reads it
          if (e.ok) { touch(e.side, e.from).r += 0.08; touch(e.side, e.via).r += 0.06; touch(opp(e.side), e.by).r -= 0.04; }
          else { touch(e.side, e.from).r -= 0.03; touch(opp(e.side), e.by).r += 0.1; }
          break;
        case 'dribble':
          if (e.ok) { touch(e.side, e.from).r += 0.1; touch(opp(e.side), e.by).r -= 0.04; }
          else { touch(e.side, e.from).r -= 0.04; touch(opp(e.side), e.by).r += 0.1; }
          break;
        case 'foul': {
          e.pid = ids[e.side][e.by];
          const f = touch(e.side, e.by);
          f.r -= 0.05;
          touch(e.victimSide, e.on).r += 0.05;
          if (e.card === 'yellow') { f.r -= 0.3; f.cards += 'Y'; }
          if (e.card === 'second-yellow') { f.r -= 1.2; f.cards += 'YR'; }
          if (e.card === 'red') { f.r -= 1.5; f.cards += 'R'; }
          break;
        }
        case 'sub': {
          touch(e.side, e.i).subOut = e.minute;
          ids[e.side][e.i] = e.in;
          touch(e.side, e.i).subIn = e.minute;
          break;
        }
        default: break;
      }
    });
    // team result and clean sheets
    Object.values(R).forEach((p) => {
      const gf = score[p.side];
      const ga = score[opp(p.side)];
      // the result counts in proportion to minutes played (a late sub barely shares it)
      const played = Math.max(0, (p.subOut ?? 90) - (p.subIn ?? 0)) / 90;
      p.r += (gf > ga ? 0.3 : gf < ga ? -0.25 : 0) * played;
      const pl = PLAYER_LOOKUP(p.id);
      if (ga === 0 && pl && (pl.pos === 'GK' || pl.pos === 'DEF')) p.r += (pl.pos === 'GK' ? 0.4 : 0.3) * played;
      p.r = Math.round(clamp(p.r, 3, 10) * 10) / 10;
    });
    const list = Object.values(R);
    const mom = list.slice().sort((a, b) => b.r - a.r || (score[b.side] - score[opp(b.side)]) - (score[a.side] - score[opp(a.side)]))[0];
    return { players: list, mom: mom && mom.id };
  }
  const PLAYER_LOOKUP = (id) => (root.PLAYER_BY_ID ? root.PLAYER_BY_ID[id] : null);

  function pickWeighted(rng, items, weight) {
    const ws = items.map(weight);
    let r = rng() * ws.reduce((a, b) => a + b, 0);
    for (let i = 0; i < items.length; i++) {
      r -= ws[i];
      if (r <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  function newStats() {
    return {
      passes: 0, completed: 0, shots: 0, onTarget: 0, goals: 0,
      fouls: 0, yellows: 0, reds: 0, corners: 0, freekicks: 0, penalties: 0, throwins: 0,
      dribbles: 0, dribblesWon: 0, offsides: 0, woodwork: 0, xg: 0, oneTwos: 0, oneTwosWon: 0, switches: 0, fkShots: 0, fkRoutines: 0,
    };
  }

  // Form on the day: its own random stream per seed, drawn lazily in first-request order per
  // player id. `store` (optional) receives the values, as result.form does.
  function makeForm(seed, store = {}) {
    const formRng = mulberry32((seed ^ 0x85ebca6b) >>> 0);
    return (id) => {
      if (store[id] == null) store[id] = Math.round(clamp(1 + (formRng() + formRng() + formRng() - 1.5) * 0.055, 0.92, 1.08) * 1000) / 1000;
      return store[id];
    };
  }

  // opts: { stamina: bool, bench: { home: [player], away: [player] } }
  function simulate(home, away, seed, tactics, opts = {}) {
    const rng = mulberry32(seed >>> 0);
    const referee = pickReferee(seed >>> 0);
    const stamina = !!opts.stamina;
    // Entries are copied: energy and substitutions must not leak into the caller's lineup.
    // Form on the day: its own random stream, so the rest of the match is not disturbed.
    const form = {};
    const formOf = makeForm(seed, form);
    const prep = (lineup) => lineup.map((e) => ({ ...e, energy: stamina ? 100 : null, form: formOf(e.player.id) }));
    const T = {
      home: { lineup: prep(home), tac: { ...TACTIC_DEFAULT, ...(tactics && tactics.home) }, off: new Set(), booked: new Set(),
        bench: stamina ? [...((opts.bench && opts.bench.home) || [])].filter(Boolean) : [], subs: 0 },
      away: { lineup: prep(away), tac: { ...TACTIC_DEFAULT, ...(tactics && tactics.away) }, off: new Set(), booked: new Set(),
        bench: stamina ? [...((opts.bench && opts.bench.away) || [])].filter(Boolean) : [], subs: 0 },
    };
    const startIds = {
      home: T.home.lineup.map((e) => e.player.id),
      away: T.away.lineup.map((e) => e.player.id),
      gk: {
        home: Math.max(0, T.home.lineup.findIndex((e) => e.slot.role === 'GK')),
        away: Math.max(0, T.away.lineup.findIndex((e) => e.slot.role === 'GK')),
      },
    };
    const stats = { home: newStats(), away: newStats() };
    const score = { home: 0, away: 0 };
    const events = [];
    let minute = 0;
    let secondHalf = false;
    let side = 'home';
    let holder = 0;
    let lastPasser = null;
    let fromCross = false;
    let setPiece = null;      // { type: 'freekick'|'penalty'|'corner', side, x, y, direct }
    let counterLeft = 0;      // passes left in a counter-attack
    let space = 0;            // bonus after beating a high press
    let carry = { key: null, adv: 0, n: 0 }; // ground gained by the current ball carrier's dribbles
    let chance = false;       // clear chance: in behind / beat the man in the box / arriving late
    let wingRun = false;      // just went down the line on the flank: look to cross
    let inBehind = false;     // the chance came from a run in behind: an offside flag may follow
    let rebound = false;      // the next shot is a second ball (parry / woodwork)
    let fresh = false;        // play has just restarted (kick-off, goal kick, keeper's ball)
    let crowd = 0;            // where the defending block has shifted to: -1 one touchline .. 0 central .. +1 the other

    // Game state: late on, a team behind throws men forward and a team ahead sits on its lead.
    const gameState = (s) => {
      const diff = score[s] - score[other(s)];
      const late = clamp((minute - (secondHalf ? 55 : 200)) / 35, 0, 1) * Math.min(2, Math.abs(diff));
      if (!diff || !late) return { shoot: 1, forward: 1, waste: 0, exposed: 0 };
      return diff < 0
        ? { shoot: 1 + 0.3 * late, forward: 1 + 0.35 * late, waste: 0, exposed: 2.5 * late }
        : { shoot: 1 - 0.25 * late, forward: 1 - 0.3 * late, waste: 0.12 * late, exposed: 0 };
    };

    // ---------- helpers ----------
    const active = (s) => T[s].lineup.map((e, i) => ({ e, i })).filter((o) => !T[s].off.has(o.i));
    const gkOf = (s) => {
      const a = active(s);
      const g = a.find((o) => o.e.slot.role === 'GK') || a.slice().sort((p, q) => p.e.slot.x - q.e.slot.x)[0];
      return g.i;
    };
    const kickoffTaker = (s) => {
      let best = gkOf(s);
      let bestScore = -Infinity;
      active(s).forEach(({ e, i }) => {
        const sc = e.slot.x - Math.abs(e.slot.y - 50) * 0.6;
        if (sc > bestScore) { bestScore = sc; best = i; }
      });
      return best;
    };
    const bestBy = (s, fn, filter = () => true) => {
      let best = null;
      let bv = -Infinity;
      active(s).filter((o) => filter(o.e)).forEach((o) => {
        const v = fn(o.e);
        if (v > bv) { bv = v; best = o.i; }
      });
      return best ?? gkOf(s);
    };
    // Opponent nearest to a point given in the attacking team's coordinates.
    const nearestOpponent = (oppSide, x, y, filter = () => true) => {
      let best = gkOf(oppSide);
      let bestD = Infinity;
      active(oppSide).filter((o) => filter(o.e)).forEach(({ e, i }) => {
        const d = (100 - e.slot.x - x) ** 2 + (100 - e.slot.y - y) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      });
      return best;
    };
    // Pitch-control picture for the side on the ball, holder at (depth, h.slot.y) in its frame (meters).
    function passSafetyMap(candidates) {
      const oppSide = other(side);
      const h = T[side].lineup[holder];
      const carried = carry.key === side + holder ? carry.adv : 0;
      // where the man on the ball really is: the playback puts him where the shape says for a ball at
      // his own feet (a fixed point), plus whatever he has carried it forward
      let bd = h.slot.x;
      let bw = h.slot.y;
      if (h.slot.role !== 'GK') {
        for (let k = 0; k < 4; k++) {
          const q = Shape.shapeSpot(h.slot, T[side].tac, bd, bw, true);
          bd = clamp(q.d, 1.5, 96);
          bw = clamp(q.w, 4, 96);
        }
      }
      bd = clamp(bd + Math.max(0, carried) * 0.8, 1.5, 92);
      const ballM = { x: bd * 1.05, y: bw * 0.68 };
      const at = (q, flip) => ({
        x: (flip ? 100 - clamp(q.d, 1.5, 96) : clamp(q.d, 1.5, 96)) * 1.05,
        y: (flip ? 100 - clamp(q.w, 4, 96) : clamp(q.w, 4, 96)) * 0.68,
      });
      const oppTac = T[oppSide].tac;
      const defs = active(oppSide).map((o) => ({
        i: o.i,
        gk: o.e.slot.role === 'GK',
        p: at(Shape.shapeSpot(o.e.slot, oppTac, 100 - bd, 100 - bw, false), true),
        speed: Shape.topSpeed(eff(o.e, 'pac')),
      }));
      // the nearest outfield man closes the ball down, staying goal side: how close depends on the press
      let presser = null;
      defs.forEach((o) => { if (!o.gk && (!presser || Math.hypot(o.p.x - ballM.x, o.p.y - ballM.y) < Math.hypot(presser.p.x - ballM.x, presser.p.y - ballM.y))) presser = o; });
      if (presser) presser.p = { x: ballM.x + (oppTac.press === 'high' ? 2.6 : oppTac.press === 'low' ? 7 : 5.2), y: ballM.y };
      const map = new Map();
      candidates.forEach((o) => {
        const to = at(Shape.shapeSpot(o.e.slot, T[side].tac, bd, bw, true), false);
        const len = Math.hypot(to.x - ballM.x, to.y - ballM.y);
        map.set(o.i, Shape.passSafety(ballM, to, defs, len > 30));
      });
      return map;
    }

    // Strength of the opponent line guarding zone x: average defending, scaled by how
    // many players are in it (formation balance) and by their tactics.
    const pressure = (oppSide, x) => {
      const role = x >= 60 ? 'DEF' : x >= 30 ? 'MID' : 'FWD';
      const line = active(oppSide).filter((o) => o.e.slot.role === role);
      const tac = T[oppSide].tac;
      if (!line.length) return 45;
      const avg = line.reduce((s, o) => s + eff(o.e, 'def'), 0) / line.length;
      let p = avg * Math.pow(line.length / LINE_NORM[role], 0.15);
      if (role === 'DEF') p += MENTALITY[tac.mentality].defLine - gameState(oppSide).exposed;
      if (role === 'FWD') p += PRESS[tac.press].fwdLine;
      return p;
    };
    // How often the keeper comes off his line to claim a high ball: a commanding (strong) keeper more often.
    const claimP = (s) => {
      const g = T[s].lineup[gkOf(s)];
      return g.player.pos === 'GK' ? clamp(0.3 + (eff(g, 'phy') - 80) / 100, 0.12, 0.5) : 0.1;
    };
    const hasFullbacks = (s) => active(s).some((o) => o.e.slot.role === 'DEF' && (o.e.slot.y <= 25 || o.e.slot.y >= 75));
    const menDown = (s) => T[s].off.size;

    const restart = (s, idx, type) => {
      carry = { key: null, adv: 0, n: 0 };
      side = s; holder = idx; lastPasser = null; fromCross = false; counterLeft = 0; space = 0; chance = false; wingRun = false;
      inBehind = false; rebound = false; fresh = true; crowd = 0;
      // the kick-off is taken on the halfway line, not from the forward's usual spot
      if (type === 'kickoff') carry = { key: s + idx, adv: 50 - T[s].lineup[idx].slot.x, n: 2 };
      events.push({ type, side, holder, minute: Math.floor(minute) });
    };
    // `at`: how far up the pitch (the new side's frame) the ball was won. The player who wins it
    // is there, not at his usual place in the formation: a forward who heads a corner clear is in
    // his own box, not on the edge of theirs.
    const turnover = (newSide, idx, at = null) => {
      const e = T[newSide].lineup[idx];
      carry = at === null || e.slot.role === 'GK' ? { key: null, adv: 0, n: 0 } : { key: newSide + idx, adv: at - e.slot.x, n: 0 };
      side = newSide; holder = idx; lastPasser = null; fromCross = false; space = 0; chance = false; wingRun = false;
      inBehind = false; rebound = false; crowd = 0;
      if (lastAttack) lastAttack = 'nobody'; // time was already up: that was the last attack
      const tac = T[newSide].tac;
      // a side that has pushed everyone up leaves space to break into
      const oppAttacking = T[other(newSide)].tac.mentality === 'attacking' || gameState(other(newSide)).exposed > 1;
      counterLeft = tac.style === 'counter' ? 3 : oppAttacking ? 2 : 0;
    };

    // ---------- shots ----------
    // x: depth the shot is taken from (team frame), recorded on the event.
    // clear: a one-on-one (through on goal, beat the last man, arriving unmarked) — easier to finish
    function shoot(kind, idx, edge = false, x = null, clear = false) {
      const team = T[side];
      const oppSide = other(side);
      const sh = team.lineup[idx];
      const st = stats[side];
      minute += 0.4;
      st.shots++;
      const gkIdx = gkOf(oppSide);
      const gk = eff(T[oppSide].lineup[gkIdx], 'def');
      // shooting skill drives every kind of shot; power (fk) and heading (phy) mix in
      const sho = eff(sh, 'sho');
      let a = 0.75 * sho + 0.25 * eff(sh, 'att');
      // (pace, strength and kicking go through eff() too: tired legs and form on the day count for them)
      if (kind === 'long') a = 0.6 * sho + 0.4 * eff(sh, 'fk');
      if (kind === 'header') a = 0.5 * sho + 0.5 * eff(sh, 'phy');
      if (kind === 'freekick') a = 0.15 * sho + 0.85 * eff(sh, 'fk'); // free-kick specialists
      if (kind === 'penalty') a = 0.6 * sho + 0.4 * eff(sh, 'fk');

      let onTarget;
      let pGoal;
      if (kind === 'penalty') {
        // ~78 % scored overall: ~5 % off target, the rest mostly beats the keeper
        onTarget = clamp(0.93 + (a - 80) / 250, 0.85, 0.97);
        pGoal = clamp(0.8 + (a - gk) / 140, 0.65, 0.93);
      } else {
        const mod = SHOT_MOD[kind];
        const range = edge ? 0.03 : 0;
        // a one-on-one is easier to finish, the more so for a quick, close-control forward who has left his marker behind
        const open = clear && kind === 'shot' ? 1 : 0;
        const away = open * clamp((0.5 * eff(sh, 'pac') + 0.5 * eff(sh, 'dri') - 75) / 200, -0.04, 0.1);
        onTarget = clamp(0.17 + (a - 70) / 90 + mod.on - range + open * 0.04, 0.1, 0.65);
        pGoal = clamp(0.185 + (a - gk) / 110 + mod.goal - range + menDown(oppSide) * 0.03 + open * 0.04 + away, 0.04, 0.55);
      }
      const spot = x ?? (kind === 'penalty' ? 89 : kind === 'header' ? 90 : 70);
      const xg = Math.round(clamp(onTarget * pGoal, 0.01, 0.95) * 100) / 100;
      st.xg += xg;
      const base = { side, from: idx, kind, x: Math.round(spot), minute: Math.floor(minute), aimY: 38 + rng() * 24, xg };
      if (rebound) base.rebound = true;
      const wasInBehind = inBehind;
      rebound = false;
      inBehind = false;
      // second ball in the box after a parry / the woodwork: an attacker (or a defender) gets there first
      const secondBall = (pAtt) => {
        if (rng() < pAtt) {
          const att = active(side).filter((o) => o.e.slot.role !== 'GK' && o.i !== idx);
          const pick = pickWeighted(rng, att, (o) => (o.e.slot.role === 'FWD' ? 3 : o.e.slot.role === 'MID' ? 1.5 : 0.4) * (eff(o.e, 'pac') / 80));
          holder = pick.i;
          lastPasser = null;
          carry = { key: side + pick.i, adv: Math.max(0, 84 - pick.e.slot.x), n: 2 };
          chance = true;
          rebound = true;
          return true;
        }
        const def = nearestOpponent(oppSide, 88, 50, (e) => e.slot.role !== 'GK');
        turnover(oppSide, def, 12);
        return false;
      };

      if (rng() >= onTarget) {
        const over = rng() < (kind === 'shot' || kind === 'penalty' ? 0.3 : 0.5);
        const aimY = over ? 40 + rng() * 20 : rng() < 0.5 ? 30 + rng() * 7 : 63 + rng() * 7;
        const deflected = kind !== 'penalty' && rng() < (kind === 'freekick' ? 0.3 : 0.22);
        // off the post / the bar: the ball stays in play
        if (!deflected && rng() < 0.06) {
          st.woodwork++;
          const woodwork = over || rng() < 0.35 ? 'bar' : 'post';
          events.push({ ...base, type: 'miss', aimY: woodwork === 'bar' ? 42 + rng() * 16 : (aimY < 50 ? 38 : 62), woodwork });
          secondBall(0.45);
          return;
        }
        events.push({ ...base, type: 'miss', aimY, over: over && !deflected, deflected });
        if (deflected) setPiece = { type: 'corner', side };
        else restart(oppSide, gkIdx, 'goalkick');
        return;
      }
      st.onTarget++;
      if (rng() < pGoal) {
        // the flag was up: through on goal, but from an offside position
        if (wasInBehind && rng() < 0.1) {
          st.shots--; st.onTarget--; st.xg -= xg; st.offsides++;
          events.push({ ...base, type: 'nogoal', reason: 'offside' });
          setPiece = { type: 'freekick', side: oppSide, x: 22, y: 100 - (T[side].lineup[idx].slot.y), direct: false };
          return;
        }
        st.goals++;
        score[side]++;
        events.push({ ...base, type: 'goal', assist: kind === 'penalty' || kind === 'freekick' ? null : lastPasser, score: { ...score } });
        restart(oppSide, kickoffTaker(oppSide), 'kickoff');
      } else {
        const caught = rng() < 0.55;
        events.push({ ...base, type: 'save', keeper: gkIdx, caught });
        if (caught) { restart(oppSide, gkIdx, 'gkball'); return; }
        // parried: behind for a corner, or loose in the box
        const r = rng();
        if (r < 0.4) setPiece = { type: 'corner', side };
        else if (r < 0.62) restart(oppSide, gkIdx, 'gkball'); // gathered at the second attempt
        else secondBall(0.5);
      }
    }

    // ---------- fouls ----------
    function maybeFoul(victimIdx, t) {
      const oppSide = other(side);
      const victim = T[side].lineup[victimIdx].player;
      const flair = 0.75 + (victim.pac + victim.att) / 400;
      const zone = t.x >= 60 ? 1.2 : 1;
      const pf = FOUL_P * PRESS[T[oppSide].tac.press].foul * flair * zone * (0.85 + 0.15 * referee.strict);
      if (rng() >= pf) return false;

      minute += 0.6;
      const by = nearestOpponent(oppSide, t.x, t.y, (e) => e.slot.role !== 'GK');
      const fouler = T[oppSide].lineup[by];
      const os = stats[oppSide];
      os.fouls++;
      let card = null;
      const r = rng();
      // the referee decides how many fouls are bookable; a booked player goes in more carefully
      const booked = T[oppSide].booked.has(by);
      const yellowP = (0.15 + (t.x >= 70 ? 0.05 : 0)) * referee.strict * (booked ? 0.3 : 1);
      const redP = 0.003 * referee.strict;
      if (r < redP) card = 'red';
      else if (r < redP + yellowP) card = booked ? 'second-yellow' : 'yellow';
      if (fouler.slot.role === 'GK' && card === 'red') card = 'yellow';
      if (card === 'yellow') { T[oppSide].booked.add(by); os.yellows++; }
      if (card === 'red' || card === 'second-yellow') {
        if (card === 'second-yellow') os.yellows++;
        os.reds++;
        T[oppSide].off.add(by);
      }
      events.push({ type: 'foul', side: oppSide, by, on: victimIdx, victimSide: side, card, x: t.x, y: t.y, minute: Math.floor(minute) });

      // forwards' slots sit at x ~70-76: treat fouls there as in/around the box
      const inBox = t.x >= 68 && Math.abs(t.y - 50) < 30;
      if (inBox && rng() < 0.14) setPiece = { type: 'penalty', side };
      else {
        const x = inBox ? 68 : t.x;
        const central = Math.abs(t.y - 50) < 28;
        // (in shooting range: whether it is struck at goal or worked is decided by who takes it)
        setPiece = { type: 'freekick', side, x, y: t.y, inRange: x >= 66 && central };
      }
      return true;
    }

    // Aerial delivery into the box (corner / free-kick cross).
    function deliver(kind, takerIdx) {
      const oppSide = other(side);
      const taker = T[side].lineup[takerIdx].player;
      const targets = active(side).filter((o) => o.i !== takerIdx && o.e.slot.role !== 'GK');
      const tgt = pickWeighted(rng, targets, (o) => Math.pow(o.e.player.phy / 70, 3) * (o.e.slot.role === 'FWD' ? 1.4 : 1));
      const marker = bestBy(oppSide, (e) => e.player.phy, (e) => e.slot.role !== 'GK');
      const markerPhy = eff(T[oppSide].lineup[marker], 'phy');
      const p = clamp(0.45 + (eff(T[side].lineup[takerIdx], 'fk') - 75) / 150 + (eff(tgt.e, 'phy') - markerPhy) / 120 + PASS_MOD[kind], 0.2, 0.75);
      stats[side].passes++;
      minute += 0.3;
      if (rng() < p) {
        stats[side].completed++;
        events.push({ type: 'pass', kind, side, from: takerIdx, to: tgt.i, minute: Math.floor(minute) });
        lastPasser = takerIdx;
        holder = tgt.i;
        fromCross = true;
      } else {
        const keeperClaims = rng() < claimP(oppSide);
        const by = keeperClaims ? gkOf(oppSide) : marker;
        events.push({ type: 'intercept', kind, side, from: takerIdx, to: tgt.i, by, minute: Math.floor(minute) });
        if (!keeperClaims && rng() < 0.2) { setPiece = { type: 'corner', side }; return; }
        turnover(oppSide, by, 12);
      }
    }

    function playSetPiece(sp) {
      crowd = 0;
      inBehind = false; // a free kick or penalty is a new phase: nobody is offside from the earlier run
      side = sp.side;
      lastPasser = null;
      fromCross = false;
      const st = stats[side];
      if (sp.type === 'penalty') {
        st.penalties++;
        const taker = bestBy(side, (e) => 0.6 * eff(e, 'sho') + 0.4 * eff(e, 'fk'), (e) => e.slot.role !== 'GK');
        events.push({ type: 'penalty', side, holder: taker, minute: Math.floor(minute) });
        holder = taker;
        shoot('penalty', taker);
        return;
      }
      if (sp.type === 'throwin') {
        // Taken by the nearest outfield player; thrown to a nearby team-mate.
        st.throwins++;
        const own = (o) => o.e.slot.role !== 'GK';
        const near = (o) => (o.e.slot.x - sp.x) ** 2 + (o.e.slot.y - sp.y) ** 2;
        const pool = active(side).filter(own).sort((a, b) => near(a) - near(b));
        const taker = pool[0].i;
        events.push({ type: 'throwin', side, holder: taker, x: sp.x, y: sp.y, minute: Math.floor(minute) });
        const to = pool[1 + Math.floor(rng() * Math.min(3, pool.length - 1))] || pool[0];
        minute += 0.3 + rng() * 0.2;
        if (rng() < 0.88) {
          events.push({ type: 'pass', kind: 'throw', side, from: taker, to: to.i, minute: Math.floor(minute) });
          lastPasser = taker;
          holder = to.i;
          carry = { key: side + to.i, adv: sp.x - to.e.slot.x, n: 0 }; // he is by the touchline where it was thrown
        } else {
          // the opponent closest to the receiver (nearestOpponent takes the throwing team's coordinates)
          const by = nearestOpponent(other(side), to.e.slot.x, to.e.slot.y, (e) => e.slot.role !== 'GK');
          events.push({ type: 'intercept', kind: 'throw', side, from: taker, to: to.i, by, minute: Math.floor(minute) });
          turnover(other(side), by, 100 - sp.x);
        }
        return;
      }
      if (sp.type === 'corner') {
        st.corners++;
        const taker = bestBy(side, (e) => e.player.fk, (e) => e.slot.role !== 'GK');
        events.push({ type: 'corner', side, holder: taker, top: rng() < 0.5, minute: Math.floor(minute) });
        holder = taker;
        deliver('corner', taker);
        return;
      }
      // free kick
      st.freekicks++;
      const taker = bestBy(side, (e) => e.player.fk, (e) => e.slot.role !== 'GK');
      const fk = eff(T[side].lineup[taker], 'fk');
      // In range, a specialist goes for goal (the closer, the more often); otherwise it is worked:
      // rolled square for a team-mate to strike past the wall, or swung into the box.
      // Wide in the final third it is mostly crossed, now and then played short.
      let plan = 'short';
      if (sp.inRange) {
        const wShot = clamp(1 + (fk - 72) / 12, 0.25, 3) * (sp.x >= 72 ? 1.3 : 1);
        plan = pickWeighted(rng, [['direct', wShot], ['routine', 0.8], ['cross', 0.6]], (o) => o[1])[0];
      } else if (sp.x >= 55) plan = rng() < 0.22 ? 'routine' : 'cross';
      const direct = plan === 'direct';
      events.push({ type: 'freekick', side, holder: taker, x: sp.x, y: sp.y, direct, routine: plan === 'routine', range: !!sp.inRange, minute: Math.floor(minute) });
      holder = taker;
      if (direct) { st.fkShots++; shoot('freekick', taker, false, sp.x); return; }
      if (plan === 'cross') { deliver('fkcross', taker); return; }
      if (plan === 'routine') {
        st.fkRoutines++;
        // the best striker of a ball near by (not the taker) takes the lay-off
        const mates = active(side).filter((o) => o.i !== taker && o.e.slot.role !== 'GK');
        const mate = pickWeighted(rng, mates, (o) => Math.pow(eff(o.e, 'sho') / 75, 3) * (o.e.slot.role === 'DEF' ? 0.3 : 1));
        stats[side].passes++; stats[side].completed++;
        minute += 0.3;
        events.push({ type: 'pass', kind: 'short', fk: true, side, from: taker, to: mate.i, minute: Math.floor(minute) });
        lastPasser = taker;
        holder = mate.i;
        // he is where the free kick was, not at his usual place in the formation
        carry = { key: side + mate.i, adv: sp.x - T[side].lineup[mate.i].slot.x, n: 2 };
        // struck first time from the edge of the box (the wall has to break before it can close him down)
        if (sp.inRange && rng() < 0.7) shoot(sp.x >= 72 ? 'shot' : 'long', mate.i, true, sp.x);
        return;
      }
      // otherwise: taken short, play continues from the taker - from where the foul was,
      // not from his usual place in the formation (the specialist may be a forward taking it in his own half)
      carry = { key: side + taker, adv: sp.x - T[side].lineup[taker].slot.x, n: 2 };
    }

    // ---------- stamina & substitutions (option) ----------
    let lastMin = 0;
    const tire = () => {
      const dt = minute - lastMin;
      lastMin = minute;
      if (!stamina || dt <= 0) return;
      ['home', 'away'].forEach((s) => {
        const pressMul = T[s].tac.press === 'high' ? 1.2 : T[s].tac.press === 'low' ? 0.85 : 1;
        active(s).forEach(({ e }) => {
          const rate = e.slot.role === 'GK' ? 0.12 : Math.max(0.2, 0.56 - (e.player.phy - 70) / 300);
          e.energy = Math.max(0, e.energy - dt * rate * pressMul);
        });
      });
    };
    // From the hour mark, a tired outfield player (not on the ball) may be replaced,
    // preferably by a bench player of the same position. Max 5 substitutions.
    const trySubs = () => {
      if (!stamina || minute < 58) return;
      ['home', 'away'].forEach((s) => {
        const t = T[s];
        if (!t.bench.length || t.subs >= 5) return;
        const tired = active(s)
          .filter((o) => o.e.slot.role !== 'GK' && o.e.energy < 78 && !(s === side && o.i === holder))
          .sort((a, b) => a.e.energy - b.e.energy)[0];
        if (!tired || rng() > 0.06) return;
        let bi = t.bench.findIndex((p) => p.pos === tired.e.slot.role);
        if (bi < 0) bi = t.bench.findIndex((p) => p.pos !== 'GK');
        if (bi < 0) return;
        const inP = t.bench.splice(bi, 1)[0];
        const outP = tired.e.player;
        t.lineup[tired.i] = { player: inP, slot: tired.e.slot, energy: 100, form: formOf(inP.id) };
        t.booked.delete(tired.i); // the booking leaves with the player
        t.subs++;
        events.push({ type: 'sub', side: s, i: tired.i, out: outP.id, in: inP.id, minute: Math.floor(minute) });
      });
    };

    restart('home', kickoffTaker('home'), 'kickoff');
    let added1 = null;
    let added2 = null;
    // The referee does not blow in the middle of an attack. When time is up, the side that is on
    // the ball in the opposition half may finish its move: play goes on until the ball is lost,
    // goes dead, a shot is taken or the attack is taken back (and never much more than a minute).
    let lastAttack = null; // side allowed to finish, set the moment time runs out
    const playOn = (limit) => {
      if (minute < limit) { lastAttack = null; return true; }
      if (lastAttack === null) lastAttack = fresh ? 'nobody' : side;
      const e = T[side].lineup[holder];
      const depth = e.slot.x + (carry.key === side + holder ? carry.adv : 0);
      return lastAttack === side && !fresh && depth >= 55 && minute < limit + 1.6;
    };

    for (;;) {
      tire();
      // a free kick / penalty / corner already awarded is always taken, even on the whistle
      if (setPiece) {
        const sp = setPiece;
        setPiece = null;
        playSetPiece(sp);
        continue;
      }
      if (!secondHalf) {
        // stoppage time is announced at 45' and played before the break
        if (added1 === null && minute >= 45) {
          added1 = 1 + Math.floor(rng() * 3);
          events.push({ type: 'added', minute: 45, extra: added1 });
        }
        if (added1 !== null && !playOn(45 + added1)) {
          lastAttack = null;
          secondHalf = true;
          minute = 45;
          lastMin = 45;
          events.push({ type: 'half', minute: 45 });
          if (stamina) ['home', 'away'].forEach((s) => T[s].lineup.forEach((e) => { e.energy = Math.min(100, e.energy + 10); }));
          restart('away', kickoffTaker('away'), 'kickoff');
        }
      } else {
        if (added2 === null && minute >= 90) {
          const busy = stats.home.reds + stats.away.reds + Math.floor((T.home.subs + T.away.subs) / 3) + Math.floor((score.home + score.away) / 3);
          added2 = Math.min(7, 2 + Math.floor(rng() * 3) + busy);
          events.push({ type: 'added', minute: 90, extra: added2 });
        }
        if (added2 !== null && !playOn(90 + added2)) break;
        trySubs();
      }

      const oppSide = other(side);
      const team = T[side];
      const h = team.lineup[holder];
      const carried = carry.key === side + holder ? carry : { adv: 0, n: 0 };
      const depth = Math.min(92, h.slot.x + carried.adv);
      const isGK = h.slot.role === 'GK';
      // The defending block slides across towards the side the ball is on. The longer play stays
      // on one flank, the more bodies there — and the more room on the far side.
      crowd += (clamp((h.slot.y - 50) / 35, -1, 1) - crowd) * 0.3;
      const base = MENTALITY[team.tac.mentality];
      const gs = gameState(side);
      const men = { ...base, shoot: base.shoot * gs.shoot, forward: base.forward * gs.forward };
      const sty = STYLE[team.tac.style];

      // --- Shot decision -------------------------------------------------
      // Only from the attacking half, more often the closer to goal, and good shooters
      // pull the trigger more readily (poor ones look for a pass instead).
      let shotKind = null;
      let edge = false; // shot from the edge of the box (attacking midfielders)
      let stepUp = false; // a midfielder moving forward to shoot from distance
      // The flag can only go up for a shot taken straight from the run in behind. Once he has
      // dribbled, combined or passed, that run is history (it used to rule out goals scored
      // after a dribble, or even from the free kick that followed).
      const ranInBehind = inBehind;
      inBehind = false;
      const wasFresh = fresh; // first touch after a restart (kick-off, goal kick...): nobody shoots from there
      fresh = false;
      const shooter = clamp((eff(h, 'sho') - 55) / 30, 0.3, 1.45); // sho 85 -> 1
      const longRange = clamp((0.6 * eff(h, 'sho') + 0.4 * eff(h, 'fk') - 68) / 18, 0.15, 1.4);
      const onGoal = chance && !isGK && depth >= 60;
      chance = false;
      if (fromCross) {
        // met in the air: strong players head it, good finishers may volley or control and shoot
        const r = rng();
        const pHead = clamp(0.37 + (eff(h, 'phy') - 70) / 70, 0.2, 0.66);
        if (r < pHead) shotKind = 'header';
        else if (r < pHead + 0.22 * shooter) shotKind = 'shot';
      }
      else if (onGoal) { if (rng() < clamp(0.6 * men.shoot * shooter, 0.35, 0.85)) shotKind = 'shot'; }
      else if (depth >= 70) { if (rng() < SHOOT_BOX * men.shoot * shooter) shotKind = 'shot'; }
      else if (depth >= 58 && h.slot.role !== 'DEF') {
        if (rng() < SHOOT_EDGE * men.shoot * shooter) { shotKind = 'shot'; edge = true; }
        // nothing on: a player who can hit them has a go from distance
        else if (depth < 66 && rng() < 0.03 * men.shoot * longRange) shotKind = 'long';
      }
      else if (depth >= 52 && (h.slot.role === 'MID' || h.slot.role === 'FWD')) {
        if (rng() < 0.045 * men.shoot * longRange) shotKind = 'long';
      }
      // a central midfielder on the ball in the opposition half steps up and lets fly now and then
      // (midfield slots sit at depth 40-46, so without this only a No. 10 ever shot from range)
      else if (depth >= 40 && h.slot.role === 'MID' && !wasFresh) {
        if (rng() < 0.02 * men.shoot * longRange) { shotKind = 'long'; stepUp = true; }
      }
      const crossShot = fromCross;
      fromCross = false;
      if (shotKind) { inBehind = ranInBehind && !crossShot; shoot(shotKind, holder, edge, shotKind === 'header' || crossShot ? 88 : stepUp ? Math.max(depth, 54) : depth, onGoal && !crossShot); continue; }

      // --- Wing play: a wide player runs down the line to get to the byline ------
      const onFlank = Math.abs(h.slot.y - 50) >= 30; // real wide players (wingers, full-backs, wide mids)
      const wasWingRun = wingRun;
      wingRun = false;
      if (!isGK && onFlank && !onGoal && depth >= 45 && depth < 82 && carried.n < 2) {
        const fullback = h.slot.role === 'DEF';
        const styleMul = { possession: 0.8, balanced: 1, counter: 1.2, direct: 1.2 }[team.tac.style] || 1;
        const pRun = clamp((eff(h, 'pac') - 68) / 90 + ((h.player.dri ?? 60) - 70) / 150, 0.04, 0.32) * styleMul * (fullback ? 0.45 : 1);
        if (rng() < pRun) {
          const by = nearestOpponent(oppSide, depth + 6, h.slot.y, (e) => e.slot.role !== 'GK');
          const m = T[oppSide].lineup[by];
          // a race down the line: pace first, then dribbling against the full-back
          const pWin = clamp(0.5 + (eff(h, 'pac') - eff(m, 'pac')) / 70 + (eff(h, 'dri') - eff(m, 'def')) / 140, 0.25, 0.85);
          minute += 0.25 + rng() * 0.2;
          stats[side].dribbles++;
          if (rng() < pWin) {
            stats[side].dribblesWon++;
            const adv = 10 + rng() * 8;
            events.push({ type: 'dribble', side, from: holder, by, ok: true, wing: true, minute: Math.floor(minute) });
            carry = { key: side + holder, adv: carried.adv + adv, n: 2 };
            wingRun = true;
            maybeFoul(holder, { x: Math.min(92, depth + adv), y: h.slot.y });
          } else {
            events.push({ type: 'dribble', side, from: holder, by, ok: false, wing: true, minute: Math.floor(minute) });
            turnover(oppSide, by, 100 - depth);
          }
          continue;
        }
      }

      // --- One-two (give-and-go): with a defender in front, the holder plays it to a team-mate
      // close by, runs past his man and gets it straight back. Passing ability of both players
      // (against the defender's reading of the game) decides it; quick players get away better.
      if (!isGK && depth >= 35 && carried.n < 2 && !wasFresh) {
        const mates = active(side).filter((o) => o.i !== holder && o.e.slot.role !== 'GK'
          && o.e.slot.x >= h.slot.x - 10
          && Math.hypot((o.e.slot.x - h.slot.x) * 1.05, (o.e.slot.y - h.slot.y) * 0.68) <= 26);
        if (mates.length) {
          const styleMul = { possession: 1.5, balanced: 1, counter: 0.9, direct: 0.6 }[team.tac.style] || 1;
          const pTry = clamp((eff(h, 'pas') - 62) / 260, 0.015, 0.13) * styleMul * (h.slot.role === 'DEF' ? 0.5 : 1);
          if (rng() < pTry) {
            const mate = pickWeighted(rng, mates, (o) => Math.pow(eff(o.e, 'pas') / 75, 2));
            const by = nearestOpponent(oppSide, depth + 6, h.slot.y, (e) => e.slot.role !== 'GK');
            const m = T[oppSide].lineup[by];
            const combo = 0.5 * eff(h, 'pas') + 0.5 * eff(mate.e, 'pas');
            const pWin = clamp(0.58 + (combo - eff(m, 'def')) / 100 + (eff(h, 'pac') - eff(m, 'pac')) / 200, 0.3, 0.88);
            minute += 0.25 + rng() * 0.15;
            stats[side].passes += 2;
            stats[side].oneTwos++;
            if (rng() < pWin) {
              stats[side].completed += 2;
              stats[side].oneTwosWon++;
              const adv = 8 + rng() * 8;
              events.push({ type: 'onetwo', side, from: holder, via: mate.i, by, ok: true, minute: Math.floor(minute) });
              carry = { key: side + holder, adv: carried.adv + adv, n: carried.n + 1 };
              lastPasser = mate.i; // the wall player gets the assist if the runner scores
              space = Math.max(space, 0.04);
              chance = depth + adv >= 68; // played in behind his man in or near the box
            } else {
              stats[side].completed += 1;
              events.push({ type: 'onetwo', side, from: holder, via: mate.i, by, ok: false, minute: Math.floor(minute) });
              turnover(oppSide, by, 100 - depth - 4);
            }
            continue;
          }
        }
      }

      // --- Dribble: good dribblers sometimes take a defender on ----------------
      // Success gains ground (and maybe a foul); failure loses the ball to the tackler.
      if (!isGK && depth >= 30 && carried.n < 2) {
        const styleMul = { possession: 1, balanced: 1, counter: 1.3, direct: 0.7 }[team.tac.style] || 1;
        let pTry = clamp(((h.player.dri ?? 60) - 70) / 100, 0, 0.24) * styleMul * (h.slot.role === 'DEF' ? 0.4 : 1);
        if (onGoal) pTry = clamp(0.45 + ((h.player.dri ?? 60) - 75) / 60, 0.3, 0.75);
        if (rng() < pTry) {
          const by = nearestOpponent(oppSide, depth + 6, h.slot.y, (e) => e.slot.role !== 'GK');
          const m = T[oppSide].lineup[by];
          const pWin = clamp(0.52 + (eff(h, 'dri') - eff(m, 'def')) / 90 + (eff(h, 'pac') - eff(m, 'pac')) / 250, 0.25, 0.85);
          minute += 0.2 + rng() * 0.15;
          stats[side].dribbles++;
          if (rng() < pWin) {
            stats[side].dribblesWon++;
            const adv = 6 + rng() * 8;
            events.push({ type: 'dribble', side, from: holder, by, ok: true, minute: Math.floor(minute) });
            carry = { key: side + holder, adv: carried.adv + adv, n: carried.n + 1 };
            space = Math.max(space, 0.04);
            chance = depth + adv >= 68; // beat the defender in or near the box
            maybeFoul(holder, { x: Math.min(92, depth + adv), y: h.slot.y });
          } else {
            events.push({ type: 'dribble', side, from: holder, by, ok: false, minute: Math.floor(minute) });
            turnover(oppSide, by, 100 - depth);
          }
          continue;
        }
      }

      // --- Delivery from the flank: cross (to the strongest in the air) or cut-back --
      const boxRunners = active(side).filter((o) => o.i !== holder && o.e.slot.role !== 'GK'
        && (o.e.slot.role === 'FWD' || (o.e.slot.role === 'MID' && Math.abs(o.e.slot.y - 50) < 30)));
      if (!isGK && onFlank && boxRunners.length && (wasWingRun || depth >= 70)
        && rng() < (wasWingRun ? 0.85 : 0.5) * Math.min(1.3, sty.cross)) {
        const byline = depth >= 72;
        const kind = byline && rng() < 0.75 ? 'cutback' : 'cross';
        const tgt = pickWeighted(rng, boxRunners, (o) => (kind === 'cross'
          ? Math.pow(o.e.player.phy / 70, 3) * (o.e.slot.role === 'FWD' ? 1.5 : 0.8)
          : (o.e.slot.role === 'MID' ? 1.4 : 1) * Math.pow(eff(o.e, 'sho') / 75, 2)));
        const markerIdx = nearestOpponent(oppSide, 76, tgt.e.slot.y, (e) => e.slot.role !== 'GK');
        const marker = T[oppSide].lineup[markerIdx];
        const deliverer = 0.5 * eff(h, 'pas') + 0.5 * eff(h, 'fk');
        let p = 0.64 + (deliverer - pressure(oppSide, 75)) / 140 + PASS_MOD[kind] + (wasWingRun ? 0.1 : 0);
        p += kind === 'cross' ? (eff(tgt.e, 'phy') - eff(marker, 'phy')) / 120 + (sty.aerial || 0) + (hasFullbacks(oppSide) ? 0 : 0.08)
          : (eff(tgt.e, 'pac') - eff(marker, 'pac')) / 200;
        stats[side].passes++;
        minute += 0.35 + rng() * 0.2;
        if (rng() < clamp(p, 0.3, 0.85)) {
          stats[side].completed++;
          events.push({ type: 'pass', kind, side, from: holder, to: tgt.i, minute: Math.floor(minute) });
          lastPasser = holder;
          holder = tgt.i;
          if (kind === 'cross') { carry = { key: null, adv: 0, n: 0 }; fromCross = true; }
          else { carry = { key: side + tgt.i, adv: Math.max(0, 74 - tgt.e.slot.x), n: 2 }; chance = true; }
        } else {
          const keeper = kind === 'cross' && rng() < claimP(oppSide);
          const by = keeper ? gkOf(oppSide) : markerIdx;
          events.push({ type: 'intercept', kind, side, from: holder, to: tgt.i, by, minute: Math.floor(minute) });
          if (!keeper && rng() < (kind === 'cross' ? 0.35 : 0.2)) { setPiece = { type: 'corner', side }; continue; }
          turnover(oppSide, by, kind === 'cross' ? 12 : 100 - Math.min(depth + 12, 92));
        }
        continue;
      }

      // --- Pass ------------------------------------------------------------
      const wide = Math.abs(h.slot.y - 50) >= 28 && depth >= 55;
      const goLong = isGK && rng() < 0.4 + (team.tac.style === 'direct' ? 0.25 : team.tac.style === 'possession' ? -0.25 : 0);
      const countering = counterLeft > 0;
      const candidates = active(side)
        .filter((o) => o.i !== holder && o.e.slot.role !== 'GK')
        .filter((o) => !goLong || o.e.slot.x >= 40);
      // A player with vision sees that the block has been dragged across and moves the ball away
      // from it: round the back to the free side, or with one long switch of play.
      const packed = !isGK && depth >= 30 && depth < 66 && Math.abs(crowd) >= 0.45; // (in the final third a wide player crosses instead)
      const vision = clamp((eff(h, 'pas') - 62) / 25, 0.2, 1.4);
      // how far towards the free side a team-mate is, seen from the holder (0 = no further, 1+ = other half of the pitch)
      const awayOf = (y) => clamp(((h.slot.y - y) / 35) * Math.sign(crowd), 0, 1.6);
      // Pitch control: everybody where the shape puts him for this ball (the playback uses the same
      // shape), the nearest opponent closing the ball down. For each team-mate: how likely is it that
      // he still has the ball when it gets to him, with nobody stepping across the line of it first?
      const safety = passSafetyMap(candidates);
      const target = pickWeighted(rng, candidates, (o) => {
        const forward = o.e.slot.x - depth;
        const dist = Math.hypot(forward, o.e.slot.y - h.slot.y);
        // backward passes are short lay-offs, rarely a long ball back to the defence,
        // and the further up the pitch the holder is, the less he looks back
        const back = -forward;
        const lookBack = depth >= 55 ? 0.22 : 0.35;
        const maxBack = onGoal ? 15 : depth >= 62 ? 30 : Infinity;
        let progress = forward > -5 ? 1 + (forward / 18) * men.forward * (countering ? 1.5 : 1)
          : back > maxBack || h.slot.x - o.e.slot.x > maxBack + 5 ? 0 : lookBack * Math.exp(-Math.max(0, back - 5) / 18);
        const away = packed ? awayOf(o.e.slot.y) : 0;
        // going back a little to come out the other side is a good pass, not a retreat
        if (away >= 0.5 && back > 5 && back <= 30) progress = Math.max(progress, 0.7);
        // the nearer team-mate is the natural pass: the further away he is, the less often he is picked
        // (direct sides look long more readily, possession sides less; a counter is played quickly forward)
        const meters = Math.hypot(forward * 1.05, (o.e.slot.y - h.slot.y) * 0.68);
        const taste = sty.long * (countering ? 1.5 : 1);
        const inBox = o.e.slot.role === 'FWD' || (o.e.slot.role === 'MID' && o.e.slot.x >= 55 && Math.abs(o.e.slot.y - 50) < 20);
        const boxBias = wide && inBox ? 2 : 1;
        // (a wide player looking into the box is crossing: that ball is meant to travel)
        let reach = goLong || boxBias > 1 ? 1 : Math.exp(-Math.max(0, meters - NEAR) / (FALLOFF * taste)) * (dist > 50 ? 0.25 : 1);
        // the far side is a long way off, but that is the point of a switch
        if (away >= 0.9) reach = Math.max(reach, Math.min(1, 0.45 * vision));
        const outlet = 1 + Math.abs(crowd) * vision * 1.2 * away;
        // the free man with a clear line is found far more often than the marked one, and the better
        // the passer reads the game, the more surely he picks the safe option
        // (in the final third a side has to take risks to create anything; through on goal nobody looks for safety)
        const caution = onGoal ? 0 : depth >= 60 ? 0.45 : depth >= 48 ? 0.75 : 1;
        const free = Math.pow(0.25 + safety.get(o.i).safe, (0.5 + 0.7 * vision) * caution);
        return progress === 0 ? 1e-6 : Math.max(0.002, progress * reach * boxBias * outlet * free);
      });

      const t = target.e.slot;
      const dx = t.x - depth;
      const dy = t.y - h.slot.y;
      const dist = Math.hypot(dx, dy);
      const awayT = packed ? awayOf(t.y) : 0;
      // out of the crowd to the other side of the pitch (the holder himself is on the crowded side)
      const switching = awayT >= 0.9 && (h.slot.y - 50) * Math.sign(crowd) >= 12;
      let kind = 'short';
      if (isGK) kind = goLong ? 'punt' : 'short';
      else if (switching && Math.abs(dy) >= 40) kind = 'switch'; // one long diagonal
      else if (wide && t.x >= 55 && Math.abs(t.y - 50) < 30 && rng() < 0.5 * sty.cross) kind = 'cross';
      else if (Math.abs(dy) >= 55 && dist >= 50 && rng() < 0.5 * sty.long) kind = 'switch';
      else if (dx >= 30 && dist >= 38 && rng() < Math.min(0.95, 0.6 * sty.long * (countering ? 1.3 : 1))) kind = 'long';
      else if (dx >= 10 && t.x >= 55 && rng() < Math.min(0.9, 0.4 * sty.through * (countering ? 1.8 : 1))) kind = 'through';

      const passer = AERIAL.has(kind) ? 0.6 * eff(h, 'pas') + 0.4 * eff(h, 'fk') : eff(h, 'pas');
      let p = 0.82 + (passer - pressure(oppSide, t.x)) / 140 + PASS_MOD[kind];
      if (kind === 'short') p += sty.short;
      if (t.x >= 60 && kind !== 'cross') p -= 0.1;
      if (t.x < 45) p += PRESS[T[oppSide].tac.press].ownHalf;
      // the side chasing the game hunts the ball; the side ahead is happy to give it up and regroup
      p -= gameState(oppSide).exposed * 0.012;
      if (countering) p += 0.05;
      p += space;
      p += menDown(oppSide) * 0.03 - menDown(side) * 0.02;
      // pace and aerial battles against the nearest marker
      const markerIdx = nearestOpponent(oppSide, t.x, t.y, (e) => e.slot.role !== 'GK');
      const marker = T[oppSide].lineup[markerIdx];
      if (kind === 'through') p += (eff(target.e, 'pac') - eff(marker, 'pac')) / 120;
      if (AERIAL.has(kind)) p += (eff(target.e, 'phy') - eff(marker, 'phy')) / 120 + (sty.aerial || 0);
      if (kind === 'cross' && !hasFullbacks(oppSide)) p += 0.08;
      // into the crowd is harder, out of it to the free side easier
      if (packed) p += switching ? 0.06 * Math.abs(crowd) : awayT <= 0.1 ? -0.05 * Math.abs(crowd) : 0;
      // a short pass to feet is safer than a long one
      if (!isGK) p += clamp((22 - Math.hypot(dx * 1.05, dy * 0.68)) / 250, -0.07, 0.05);
      // and what the pitch looks like: a man in the lane or on the receiver's back makes it harder
      const sf = safety.get(target.i);
      if (!isGK && kind !== 'cross') p += (sf.safe - SAFE_MEAN) * SAFE_WEIGHT;
      const pSuccess = clamp(p, 0.35, 0.96);

      stats[side].passes++;
      // a short pass to a near team-mate is played quickly; a long ball takes its time
      const quick = Math.hypot(dx * 1.05, dy * 0.68) < 26 ? 0.2 : 0.28;
      minute += quick + rng() * 0.22 + (kind === 'short' || kind === 'through' ? 0 : 0.1) + gs.waste;
      if (counterLeft > 0) counterLeft--;

      // a run in behind (through ball / ball over the top to an attacker) may be flagged offside;
      // clever movers time it better, a high defensive line catches more
      const runner = (kind === 'through' || kind === 'long') && t.x >= 58 && target.e.slot.role !== 'DEF';
      if (runner) {
        const oppTac = T[oppSide].tac;
        const line = (oppTac.mentality === 'attacking' ? 1.35 : oppTac.mentality === 'defensive' ? 0.75 : 1) * (oppTac.press === 'high' ? 1.3 : 1);
        // a good forward bends his run along the line and a good passer releases the ball in time:
        // mostly it is the poorly timed run of a lesser pairing that gets caught
        const timing = 0.6 * eff(target.e, 'att') + 0.4 * eff(h, 'pas');
        const pOff = (kind === 'through' ? 0.085 : 0.055) * line * clamp(1 - (timing - 78) / 30, 0.45, 1.5);
        if (rng() < pOff) {
          stats[side].offsides++;
          events.push({ type: 'offside', side, from: holder, to: target.i, kind, minute: Math.floor(minute) });
          setPiece = { type: 'freekick', side: oppSide, x: clamp(100 - t.x, 8, 40), y: 100 - t.y, direct: false };
          continue;
        }
      }

      if (rng() < pSuccess) {
        stats[side].completed++;
        events.push({ type: 'pass', kind, side, from: holder, to: target.i, minute: Math.floor(minute) });
        space = depth < 45 && t.x >= 45 && T[oppSide].tac.press === 'high' ? 0.05 : 0;
        if (switching) {
          // the block is caught on the wrong side: room to play in until it gets back across
          events[events.length - 1].switchPlay = true;
          stats[side].switches++;
          space = Math.max(space, 0.07);
          crowd *= -0.2;
        }
        lastPasser = holder;
        holder = target.i;
        carry = { key: null, adv: 0, n: 0 };
        // cut-back / lay-off from the final third: a midfielder arriving late into the box
        // takes it there (the better the attacker, the more often he makes the run)
        if (!isGK && depth >= 62 && target.e.slot.role === 'MID' && t.x < 70 && kind === 'short'
          && rng() < 0.45 * clamp((eff(target.e, 'att') - 60) / 30, 0.2, 1.2)) {
          carry = { key: side + target.i, adv: 72 - t.x, n: 2 };
          chance = true;
        }
        // a through ball into the final third puts the runner in behind the line
        if (kind === 'through' && t.x >= 60) {
          carry = { key: side + target.i, adv: Math.max(0, 76 - t.x), n: 1 };
          chance = true;
          inBehind = true;
        }
        fromCross = kind === 'cross';
        maybeFoul(target.i, t);
      } else {
        // on the ground it is the man pitch control says gets there first (the one in the lane)
        const by = AERIAL.has(kind) || !sf.threat ? markerIdx : sf.threat.i;
        events.push({ type: 'intercept', kind, side, from: holder, to: target.i, by, minute: Math.floor(minute) });
        // a cross cleared behind -> corner
        if (kind === 'cross' && rng() < 0.3) { setPiece = { type: 'corner', side }; continue; }
        // knocked out over the touchline -> throw-in to the defending side
        const pOut = (kind === 'long' || kind === 'switch' || kind === 'punt') ? 0.3 : Math.abs(t.y - 50) >= 25 ? 0.2 : 0.06;
        const byGK = T[oppSide].lineup[by].slot.role === 'GK';
        if (!byGK && rng() < pOut) {
          events[events.length - 1].out = true;
          // spot in the throwing team's own frame (depth/width 0..100)
          setPiece = { type: 'throwin', side: oppSide, x: clamp(100 - t.x, 3, 97), y: t.y >= 50 ? 0 : 100 };
          continue;
        }
        // won on the way to (or at) the receiver
        turnover(oppSide, by, Math.min(70, 100 - (depth + (t.x - depth) * 0.5)));
      }
    }

    if (setPiece) { const sp = setPiece; setPiece = null; playSetPiece(sp); }
    events.push({ type: 'end', minute: Math.floor(minute), score: { ...score } });

    // The fourth official's board goes up before anything that happens in stoppage time: one action
    // can carry the clock past 45' / 90', and its event would otherwise sit in front of the board.
    events.filter((e) => e.type === 'added').forEach((board) => {
      const at = events.indexOf(board);
      let first = at;
      for (let i = at - 1; i >= 0 && events[i].type !== 'half' && (events[i].minute === undefined || events[i].minute > board.minute); i--) first = i;
      // never split a set piece from the kick that belongs to it
      while (first > 0 && ['foul', 'freekick', 'penalty', 'corner', 'throwin', 'offside', 'nogoal'].includes(events[first - 1].type)) first--;
      if (first < at) {
        events.splice(at, 1);
        events.splice(first, 0, board);
        // (shown a moment early if a set piece straddles the 45th / 90th minute: the clock must not run back)
        const next = events[first + 1];
        if (next && next.minute !== undefined && next.minute < board.minute) board.minute = next.minute;
      }
    });

    // Minutes in stoppage time are shown as 45+2 / 90+3: split them into minute + plus.
    let half2 = false;
    events.forEach((e) => {
      if (e.type === 'half') { half2 = true; return; }
      if (e.minute === undefined) return;
      const base = half2 ? 90 : 45;
      if (e.minute > base) { e.plus = e.minute - base; e.minute = base; }
    });

    const ratings = rateMatch(events, startIds, score);
    return {
      events, score, stats, seed, ratings, referee, form,
      subs: { home: T.home.subs, away: T.away.subs },
      sentOff: { home: [...T.home.off], away: [...T.away.off] },
    };
  }

  const api = { simulate, eff, TACTIC_DEFAULT, mulberry32, clamp, rateMatch, pickReferee, makeForm, newStats, fatigueOf, MENTALITY, STYLE, PRESS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sim = api;
})(typeof window !== 'undefined' ? window : globalThis);
