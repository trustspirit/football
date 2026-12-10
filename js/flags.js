// Flags: a moment of a match the user marked as odd ("이 장면 이상함"). A flag holds what replays the
// match up to that moment - engine, seed, sim time, both sides by player id and slot, tactics,
// bench - so tests/e2-replay.js can show the same scene again (Engine 2: same seed, same match).
//   Flags.build({ engine, seed, t, minute, home, away, stamina }) -> flag   (home/away: as Match.start)
//   Flags.add(storage, flag) -> list, newest first, MAX at most   Flags.list(storage)   Flags.text(flag)
// A storage that is missing, throws or holds rubbish never loses the flag in hand: add() still
// returns it, so the screen can offer its text.
(function (root) {
  const KEY = 'mdc-flags-v1';
  const MAX = 50;

  const side = (t) => ({
    name: t.name,
    tactic: { ...t.tactic },
    lineup: t.lineup.map((e) => ({ id: e.player.id, slot: { ...e.slot } })),
    bench: (t.bench || []).map((p) => p.id),
  });

  function build(m) {
    const e2 = m.engine === 'e2';
    return {
      v: 1, at: Date.now(), engine: m.engine, seed: m.seed >>> 0,
      t: e2 ? (m.t > 0 ? Math.round(m.t * 10) / 10 : 0) : null, // (the classic engine has no sim time)
      minute: m.minute > 0 ? Math.floor(m.minute) : 0,
      stamina: !!m.stamina,
      home: side(m.home), away: side(m.away),
    };
  }

  function list(storage) {
    try {
      const a = JSON.parse(storage.getItem(KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (_) { return []; }
  }

  function add(storage, flag) {
    const a = [flag, ...list(storage)].slice(0, MAX);
    try { storage.setItem(KEY, JSON.stringify(a)); } catch (_) { /* private mode, full, no storage */ }
    return a;
  }

  const text = (flag) => JSON.stringify(flag);

  const api = { KEY, MAX, build, list, add, text };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Flags = api;
})(typeof window !== 'undefined' ? window : globalThis);
