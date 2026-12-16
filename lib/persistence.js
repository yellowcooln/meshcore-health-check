import { Worker } from 'node:worker_threads';

// One in-flight write across all three files. After the initial copy the
// writer receives only changed entries, never the whole retained directory.
export function createPersistence(stores, retentionMs, onError) {
  let worker;
  let pending = new Map();
  let timer;
  let running;
  const initialized = new Set();

  function schedule(delay) {
    if (timer || running) return;
    timer = setTimeout(() => {
      timer = null;
      start().catch(onError);
    }, delay);
  }

  function dirty(name, key) {
    if (stores[name].disabled) return;
    if (!pending.has(name)) pending.set(name, new Set());
    if (key == null) initialized.delete(name);
    else pending.get(name).add(key);
    schedule(250);
  }

  function send(batch) {
    return new Promise((resolve, reject) => {
      if (!worker) {
        worker = new Worker(new URL('./persistence-worker.js', import.meta.url), {
          workerData: { retentionMs }, execArgv: [],
        });
        const current = worker;
        worker.on('exit', () => {
          if (worker === current) {
            initialized.clear();
            worker = null;
          }
        });
      }
      const target = worker;
      function finish(error) {
        target.off('error', finish);
        target.off('message', finish);
        target.off('exit', exited);
        target.unref();
        if (error) reject(error);
        else resolve();
      }
      const exited = () => finish(new Error('Persistence worker exited before acknowledgement'));
      target.once('error', finish);
      target.once('exit', exited);
      target.once('message', finish);
      target.ref();
      try {
        target.postMessage(batch);
      } catch (error) {
        finish(error);
      }
    });
  }

  function start() {
    const changes = pending;
    pending = new Map();
    const batch = [];
    for (const [name, keys] of changes) {
      const { records, path } = stores[name];
      const reset = !initialized.has(name);
      const entries = reset ? records : [...keys].map(key => [key, records.get(key)]);
      batch.push({ name, path, reset, entries });
      initialized.add(name);
    }
    let failed = false;
    running = send(batch).catch((error) => {
      // Rebuild failed writes from authoritative memory, including changes
      // that arrived while the worker owned the old batch.
      failed = true;
      for (const name of changes.keys()) {
        initialized.delete(name);
        pending.set(name, new Set());
      }
      throw error;
    }).finally(() => {
      running = null;
      if (pending.size) schedule(failed ? 2000 : 250);
    });
    return running;
  }

  async function flush() {
    while (running || pending.size) {
      clearTimeout(timer);
      timer = null;
      await (running || start());
    }
  }

  async function close() {
    try {
      await flush();
    } finally {
      clearTimeout(timer);
      timer = null;
      await worker?.terminate();
    }
  }
  return { dirty, flush, close };
}
