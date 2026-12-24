// Says when the site has a newer version than the one on screen: the number in sw.js against Flags.BUILD.
(function (root) {
  const EVERY = 30000; // ms
  const number = (text) => { const m = /mdc-v(\d+)/.exec(text || ''); return m ? +m[1] : 0; };
  const newer = (sw, build) => number(sw) > number(build);

  function create({ build, load, show, now }) {
    let last = -Infinity; let found = false;
    return {
      async check() {
        if (found || now() - last < EVERY) return;
        last = now();
        try { found = newer(await load(), build); } catch (_) { return; }
        if (found) show();
      },
    };
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { newer, create }; return; }
  const button = root.document.querySelector('#update');
  const site = create({
    build: root.Flags.BUILD, now: () => Date.now(),
    load: async () => { const r = await fetch('sw.js', { cache: 'no-store' }); return r.ok ? r.text() : ''; },
    show: () => { button.hidden = false; },
  });
  // the new files are stored first, so that the page comes back whole even on a slow connection
  button.addEventListener('click', async () => {
    button.disabled = true; button.textContent = '받는 중…';
    const sw = navigator.serviceWorker;
    try {
      const reg = sw && await sw.getRegistration();
      if (reg) {
        const changed = new Promise((ok) => sw.addEventListener('controllerchange', ok, { once: true }));
        await reg.update();
        if (reg.installing || reg.waiting) await Promise.race([changed, new Promise((ok) => setTimeout(ok, 8000))]);
      }
    } catch (_) { /* offline: the reload finds what there is */ }
    root.location.reload();
  });
  root.document.addEventListener('visibilitychange', () => { if (root.document.visibilityState === 'visible') site.check(); });
  setTimeout(site.check, 4000);
  root.Update = site;
})(typeof window !== 'undefined' ? window : globalThis);
