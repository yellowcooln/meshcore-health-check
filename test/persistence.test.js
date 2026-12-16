import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

function storage(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mhc-save-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    OBSERVERS_FILE: path.join(root, 'observer.json'),
    OBSERVER_ACTIVITY_FILE: path.join(root, 'activity.json'),
    RESULTS_FILE: path.join(root, 'results.json'),
    MESH_HEALTH_DISABLE_RUNTIME: 'false', TURNSTILE_ENABLED: 'false',
    DISABLE_RESULTS_FILE_WRITES: 'false', DISABLE_OBSERVER_FILE_WRITES: 'false',
    ALLOWED_REGIONS: '', ALLOWED_REGION_GROUPS: '', INITIAL_REGION: '',
    MQTT_URL: 'mqtt://127.0.0.1:1', MQTT_HOST: '127.0.0.1', PORT: '0',
  };
}

test('saves run off the request thread, preserve concurrent changes and recover from rename errors', async (t) => {
  const env = storage(t);
  Object.assign(process.env, env);
  const api = await import('../server.js?save');
  await new Promise((resolve) => api.server.listen(0, '127.0.0.1', resolve));
  t.after(() => api.server.close());
  const base = `http://127.0.0.1:${api.server.address().port}`;
  async function create() {
    const response = await fetch(`${base}/api/sessions`, { method: 'POST' });
    assert.equal(response.status, 201);
    return (await response.json()).id;
  }
  const key = 'AB'.repeat(32);
  const status = (name) => api.ingestMqttMessage(`meshcore/LAB/${key}/status`, Buffer.from(JSON.stringify({ name })));
  const write = t.mock.method(fs, 'writeFileSync');
  const stringify = t.mock.method(JSON, 'stringify');
  const first = await create();
  status('Early');
  const saving = api.flushScheduledWrites();
  status('Final');
  const second = await create();
  await saving;
  await api.flushScheduledWrites();
  assert.equal(write.mock.calls.filter(({ arguments: [file] }) => String(file).startsWith(path.dirname(env.RESULTS_FILE))).length, 0);
  assert.equal(stringify.mock.calls.filter(({ arguments: [value] }) => Array.isArray(value?.sessions)).length, 0);
  t.mock.restoreAll();
  const contents = () => fs.readFileSync(env.RESULTS_FILE, 'utf8');
  const saved = contents();
  assert.equal(saved.trim(), JSON.stringify(JSON.parse(saved)));
  assert.deepEqual(JSON.parse(saved).sessions.map((s) => s.id), [first, second]);
  assert.equal(JSON.parse(fs.readFileSync(env.OBSERVERS_FILE))[key].name, 'Final');
  const blocked = env.RESULTS_FILE + '.tmp';
  fs.mkdirSync(blocked);
  const third = await create();
  await assert.rejects(api.flushScheduledWrites(), /EISDIR/);
  assert.equal(contents(), saved);
  fs.rmdirSync(blocked);
  await api.flushScheduledWrites();
  assert.deepEqual(JSON.parse(contents()).sessions.map((s) => s.id), [first, second, third]);
  const reloaded = await import('../server.js?restart');
  await new Promise((resolve) => reloaded.server.listen(0, '127.0.0.1', resolve));
  t.after(() => reloaded.server.close());
  const result = await fetch(`http://127.0.0.1:${reloaded.server.address().port}/api/sessions/${third}`);
  assert.equal((await result.json()).id, third);
});

test('SIGTERM drains an accepted session before the batch timer fires', { timeout: 10000 }, async (t) => {
  const env = storage(t);
  // Bind the real entry point only to a disposable loopback port.
  const setup = `import http from 'node:http';
    const listen = http.Server.prototype.listen;
    http.Server.prototype.listen = function(port, ready) {
      return listen.call(this, 0, '127.0.0.1', () => {
        console.log('port=' + this.address().port);
        ready();
      });
    };`;
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(setup)}`, 'server.js'], {
    env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(() => { if (child.exitCode == null && !child.signalCode) child.kill('SIGKILL'); });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  let port;
  for await (const line of lines) {
    if (line.startsWith('port=')) { port = Number(line.slice(5)); break; }
  }
  assert.ok(port);
  const response = await fetch(`http://127.0.0.1:${port}/api/sessions`, { method: 'POST' });
  assert.equal(response.status, 201);
  const { id } = await response.json();
  child.kill('SIGTERM');
  assert.deepEqual(await exit, [0, null]);
  assert.equal(JSON.parse(fs.readFileSync(env.RESULTS_FILE)).sessions[0].id, id);
});
