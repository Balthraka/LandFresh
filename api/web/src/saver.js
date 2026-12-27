// One save at a time per item, always sending the latest copy with the latest version.
// Network errors and 5xx are retried (5 s, 15 s, 60 s); 4xx never are.
export function createSaver(put, onState = () => {}) {
  let latest = null, running = false, version = null, waiters = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function loop() {
    running = true;
    while (latest) {
      const body = latest; latest = null;
      let attempt = 0, done = false;
      while (!done) {
        onState({ status: 'saving' });
        try {
          const res = await put(body, version);
          version = res.version; done = true; onState({ status: latest ? 'saving' : 'saved', version });
        } catch (e) {
          const retriable = e.code === 'network' || e.code === 'server' || (e.status >= 500);
          if (!retriable || attempt >= 3) { onState({ status: 'failed', error: e }); done = true; latest = null; for (const w of waiters.splice(0)) w.reject(e); running = false; return; }
          onState({ status: 'retrying', attempt }); await sleep([5000, 15000, 60000][attempt++]);
          if (latest) { /* a newer edit replaces the failed one */ done = true; }
        }
      }
    }
    running = false;
    for (const w of waiters.splice(0)) w.resolve(version);
  }
  return {
    setVersion(v) { version = v; },
    save(copy) { latest = copy; const p = new Promise((resolve, reject) => waiters.push({ resolve, reject })); if (!running) loop(); return p; },
    get version() { return version; },
    get busy() { return running; },
  };
}
