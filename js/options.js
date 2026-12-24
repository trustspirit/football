// User options, kept on this device. Read anywhere with Options.get('sound').
(function () {
  const KEY = 'mdc-options-v1';
  // v2: engine2 became the default. Options saved before that hold engine2 false only because it
  // was the old default, so it is dropped from them; the other saved choices are kept.
  // v3: the same for broadcast.
  const VERSION = 3;
  const DEFAULTS = {
    stamina: false, // stamina + substitutions from a 5-player bench
    sound: true,    // whistle, ball and crowd sounds
    engine2: true,  // the spatial match engine (js/engine.js); false plays the classic one (js/sim.js)
    broadcast: true, // an Engine 2 match from the main stand (js/view*.js) instead of from above
    highlights: false, // ...only its shots and red cards
    figures: true,    // ...with the men modelled in Blender (js/view-figure.js) instead of drawn (js/view-man.js)
    tvSpeed: 1,       // ...open play at this many times its usual pace: 1, 2 or 4
    meter: false,     // ...with frames a second, drawing time and resolution written on the picture
  };
  let opts = { ...DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (!(saved.v >= 2)) delete saved.engine2;
    if (!(saved.v >= 3)) delete saved.broadcast;
    Object.keys(DEFAULTS).forEach((k) => { if (typeof saved[k] === typeof DEFAULTS[k]) opts[k] = saved[k]; });
  } catch (_) { /* private mode etc. */ }

  const listeners = [];
  window.Options = {
    get: (k) => opts[k],
    set(k, v) {
      opts[k] = v;
      try { localStorage.setItem(KEY, JSON.stringify({ ...opts, v: VERSION })); } catch (_) { /* ignore */ }
      listeners.forEach((fn) => fn(k, v));
    },
    onChange: (fn) => listeners.push(fn),
  };
})();
