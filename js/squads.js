// The two squads being built and the six saved ones, kept on this device. Whatever is read back is checked:
// players who are gone leave empty places, unknown tactics fall back.
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const Sim = isNode ? require('./sim.js') : root.Sim;
  const DRAFT = 'mdc-draft-v1';
  const SAVES = 'mdc-squads-v1';
  const SLOTS = 6;
  const BENCH = 5;
  const TACTICS = {
    mentality: { label: '성향', options: { defensive: '수비적', balanced: '균형', attacking: '공격적' } },
    style: { label: '스타일', options: { possession: '점유', balanced: '균형', direct: '롱볼·직선적', counter: '역습' } },
    press: { label: '압박', options: { low: '낮게', mid: '중간', high: '높게' } },
  };

  const newTeam = (name, formation) => ({ name, formation, slots: Array(11).fill(null), bench: Array(BENCH).fill(null), tactic: { ...Sim.TACTIC_DEFAULT } });
  const plain = (t) => ({ name: t.name, formation: t.formation, slots: [...t.slots], bench: [...t.bench], tactic: { ...t.tactic } });

  function sanitize(s) {
    if (!s || typeof s !== 'object' || !root.FORMATIONS[s.formation] || !Array.isArray(s.slots)) return null;
    const seen = new Set();
    const once = (id) => { if (!root.PLAYER_BY_ID[id] || seen.has(id)) return null; seen.add(id); return id; };
    const slots = Array.from({ length: 11 }, (_, i) => once(s.slots[i]));
    const bench = Array.from({ length: BENCH }, (_, i) => once(Array.isArray(s.bench) ? s.bench[i] : null));
    const tactic = { ...Sim.TACTIC_DEFAULT };
    Object.keys(TACTICS).forEach((k) => { if (s.tactic && TACTICS[k].options[s.tactic[k]]) tactic[k] = s.tactic[k]; });
    return { name: String(s.name || 'Team').slice(0, 18), formation: s.formation, slots, bench, tactic, savedAt: +s.savedAt || Date.now() };
  }

  const read = (storage, key) => { try { return JSON.parse(storage.getItem(key)); } catch (_) { return null; } };
  const write = (storage, key, v) => { try { storage.setItem(key, JSON.stringify(v)); return true; } catch (_) { return false; } };

  const keep = (storage, { step, teams }) => write(storage, DRAFT, { step, teams: { home: plain(teams.home), away: plain(teams.away) } });
  function kept(storage) {
    const d = read(storage, DRAFT);
    const home = sanitize(d && d.teams && d.teams.home); const away = sanitize(d && d.teams && d.teams.away);
    if (!home || !away) return null;
    return { step: d.step === 'away' && home.slots.every(Boolean) ? 'away' : 'home', teams: { home, away } };
  }
  function readSaves(storage) {
    const list = read(storage, SAVES);
    return Array.from({ length: SLOTS }, (_, i) => sanitize(Array.isArray(list) ? list[i] : null));
  }
  const writeSaves = (storage, list) => write(storage, SAVES, list);

  const api = { TACTICS, BENCH, newTeam, keep, kept, readSaves, writeSaves, plain };
  if (isNode) module.exports = api;
  else root.Squads = api;
})(typeof window !== 'undefined' ? window : globalThis);
