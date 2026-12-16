import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('offline performance probe verifies wire updates, persisted observations and isolated files', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmark-test-'));
  try {
    const canary = path.join(sandbox, 'unrelated.json');
    fs.writeFileSync(canary, 'untouched');
    const result = spawnSync(process.execPath, ['scripts/benchmark.js', '--small'], {
      encoding: 'utf8', timeout: 25000,
      env: { ...process.env, TMPDIR: sandbox, RESULTS_FILE: canary, MESHCORE_REGION_SCOPES_FILE: canary },
    });
    assert.equal(result.status, 0, result.stderr);
    const stats = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.equal(stats.receiptsOnDisk, stats.sent);
    assert.ok(stats.sent > 1);
    assert.equal(stats.sessionsOnDisk, stats.history + 1);
    assert.ok(stats.deltaBytes < stats.snapshotBytes);
    assert.ok(stats.snapshotBytes < stats.legacyBytes);
    assert.ok(stats.saveMs > 0 && stats.httpMedianMs > 0);
    assert.equal(fs.readFileSync(canary, 'utf8'), 'untouched');
    assert.deepEqual(fs.readdirSync(sandbox).filter(name => name.startsWith('mhc-benchmark-')), []);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
