// Offline, bounded benchmark. No broker, production volumes or operator .env.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { buildGroupTextEnvelope } from '../test/support/build-meshcore-fixture.js';

const small = process.argv.includes('--small');
const profiles = small ? 64 : 13092;
const visible = small ? 16 : 119;
const history = small ? 12 : 594;
const sent = small ? 8 : 185;
const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhc-benchmark-'));
const secretHex = randomBytes(16).toString('hex');
const round = n => Number(n.toFixed(2));
const keys = Array.from({ length: profiles }, (_, i) =>
  createHash('sha256').update(`synthetic-${i}`).digest('hex').toUpperCase());
const targets = keys.slice(0, visible);

function prepare() {
  for (const name of ['server.js', 'package.json', 'lib', 'public']) {
    fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  // Isolate inherited file paths and broker settings as well as the local env file.
  for (const key of Object.keys(process.env)) {
    if (!['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP'].includes(key)) delete process.env[key];
  }
  Object.assign(process.env, {
    MESH_HEALTH_DISABLE_RUNTIME: 'true', TEST_CHANNEL_SECRET: secretHex,
    OBSERVER_RETENTION_SECONDS: '172800', REGION_GROUP_PROPERTY: 'group',
    REGIONS_FILE: path.join(root, 'regions/us-states.geojson'),
  });
  fs.mkdirSync(path.join(dir, 'data'));
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  function seed(file, content) {
    fs.writeFileSync(path.join(dir, 'data', file + '.json'), JSON.stringify(content));
  }
  seed('observer', Object.fromEntries(keys.map((key, i) => [key, {
    name: `Fixture ${i}`, lat: 42 + (i % 40) / 100, lon: -71 - (i % 19) / 100,
  }])));
  seed('observer-activity', { version: 1, observers: Object.fromEntries(targets.map((key, i) =>
    [key, { lastPacketAt: now, days: { [day]: i + 1 } }])) });
  const receipts = targets.slice(0, 37).map((observerKey, i) => ({
    observerKey, firstSeenAt: now - 900000, lastSeenAt: now - 899900, count: 2,
    path: keys.slice(i, i + 7).map(key => key.slice(0, 4)),
  }));
  seed('session-results', { version: 1, sessions: Array.from({ length: history }, (_, i) => ({
    id: `retained-${i}`, code: `LAB-${i}`, createdAt: now - 1200000 - i, expiresAt: now - 600000,
    status: 'expired', expectedObserverKeys: targets.slice(0, 10), receipts: i % 2 ? receipts : [],
  })) });
}

async function measure(api) {
  await new Promise(resolve => api.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${api.server.address().port}`;
  const get = async (route, options) => {
    const response = await fetch(origin + route, { signal: AbortSignal.timeout(10000), ...options });
    assert.ok(response.ok, `${route}: ${response.status}`);
    return response.json();
  };
  const bootstrap = await get('/api/bootstrap');
  assert.equal(bootstrap.observerDirectory.length, visible);
  const session = await get('/api/sessions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedObserverKeys: targets }),
  });
  const cold = performance.now();
  await api.flushScheduledWrites();
  const initialSaveMs = round(performance.now() - cold);
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/?stream=2');
  const next = async () => (await once(socket, 'message', { signal: AbortSignal.timeout(8000) }))[0];
  try {
    const first = await next();
    assert.equal(JSON.parse(first).type, 'snapshot');
    const packet = Buffer.from(JSON.stringify(buildGroupTextEnvelope({
      secretHex, sender: 'Fixture', message: session.code, messageHash: 'DEADBEEF12345678',
      timestamp: Math.floor(Date.now() / 1000), path: keys.slice(0, 9).map(key => key.slice(0, 4)),
    })));
    const deliver = i => api.ingestMqttMessage(`meshcore/LAB/${targets[i % targets.length]}/packets`, packet);
    const leading = next();
    deliver(0);
    const delta = await leading;
    assert.equal(JSON.parse(delta).type, 'delta');
    const trailing = next();
    const start = performance.now();
    for (let i = 1; i < sent; i++) deliver(i);
    const ingestMs = round(performance.now() - start);
    const saveStart = performance.now();
    const save = api.flushScheduledWrites().then(() => round(performance.now() - saveStart));
    const latencies = [];
    for (let i = 0; i < 9; i++) {
      const tick = performance.now();
      const result = await get('/api/sessions/' + session.id);
      latencies.push(performance.now() - tick);
      assert.equal(result.receipts.reduce((n, r) => n + r.count, 0), sent);
    }
    const saveMs = await save;
    const final = JSON.parse(await trailing);
    assert.equal(final.base, JSON.parse(delta).revision);
    assert.ok(final.refresh);
    const bytes = fs.readFileSync(api.RESULTS_FILE_PATH);
    const stored = JSON.parse(bytes).sessions;
    const receiptsOnDisk = stored.find(s => s.id === session.id).receipts.reduce((n, r) => n + r.count, 0);
    assert.equal(stored.length, history + 1);
    assert.equal(receiptsOnDisk, sent);
    latencies.sort((a, b) => a - b);
    console.log(JSON.stringify({
      version: bootstrap.site.version, profiles, visible, history, sent, receiptsOnDisk,
      sessionsOnDisk: stored.length, resultsBytes: bytes.length, initialSaveMs, ingestMs, saveMs,
      httpMedianMs: round(latencies[4]), httpMaxMs: round(latencies.at(-1)),
      legacyBytes: Buffer.byteLength(JSON.stringify(bootstrap)), snapshotBytes: first.length,
      deltaBytes: delta.length, rssMiB: round(process.memoryUsage().rss / 1048576),
    }));
  } finally {
    socket.terminate();
  }
}

let api;
try {
  prepare();
  api = await import(pathToFileURL(path.join(dir, 'server.js')).href);
  await measure(api);
} finally {
  if (api) {
    api.server.close();
    await api.flushScheduledWrites();
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
