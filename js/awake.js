// Keeps the screen from going dark during a match (iPadOS 18.4 and later for an app on the home screen).
(function (root) {
  function create(nav, doc) {
    let wanted = false; let lock = null; let asking = false;
    async function ask() {
      if (!wanted || lock || asking || !nav.wakeLock || doc.visibilityState !== 'visible') return;
      asking = true;
      try {
        const got = await nav.wakeLock.request('screen');
        if (wanted) { lock = got; got.addEventListener('release', () => { if (lock === got) lock = null; }); } else got.release();
      } catch (_) { /* the device says no: it goes dark as it always did */ }
      asking = false;
    }
    doc.addEventListener('visibilitychange', ask);
    return {
      hold() { wanted = true; return ask(); },
      letGo() { wanted = false; const had = lock; lock = null; if (had) had.release(); },
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { create };
  else root.Awake = create(root.navigator, root.document);
})(typeof window !== 'undefined' ? window : globalThis);
