import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { normalizeKey, normalizeMessageHash, normalizePathHop } from './mesh-health-core.js';
import { recordedMeshcoreScopes } from './meshcore-scopes.js';

function writeJsonFileAtomic(filePath, payload) {
  const body = `${JSON.stringify(payload)}\n`;
  const tempPath = `${filePath}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tempPath, body, 'utf8');
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    if (error?.code === 'EBUSY' || error?.code === 'EXDEV') {
      fs.writeFileSync(filePath, body, 'utf8');
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // ignore cleanup failure
      }
      return;
    }
    throw error;
  }
}

function serializeSessionRecord(session) {
  return {
    id: session.id,
    code: session.code,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    status: session.status,
    useCount: session.useCount,
    maxUses: session.maxUses,
    messageHash: session.messageHash,
    messageHashes: Array.isArray(session.messageHashes)
      ? session.messageHashes.map(normalizeMessageHash).filter(Boolean)
      : [],
    matchedAt: session.matchedAt,
    messageBody: session.messageBody,
    sender: session.sender,
    channelHash: session.channelHash,
    channelName: session.channelName,
    allowlistEnabled: Boolean(session.allowlistEnabled),
    expectedObserverKeys: Array.isArray(session.expectedObserverKeys)
      ? session.expectedObserverKeys.map(normalizeKey).filter(Boolean)
      : [],
    expectedObserverSource: String(session.expectedObserverSource || ''),
    receipts: [...(session.receipts?.values() || [])].map((receipt) => ({
      observerKey: normalizeKey(receipt.observerKey),
      observerHash: String(receipt.observerHash || '').trim().toUpperCase(),
      observerLabel: String(receipt.observerLabel || '').trim(),
      observerName: String(receipt.observerName || '').trim(),
      firstSeenAt: Number(receipt.firstSeenAt || 0),
      lastSeenAt: Number(receipt.lastSeenAt || 0),
      count: Math.max(1, Number(receipt.count || 1)),
      topic: String(receipt.topic || ''),
      messageHash: normalizeMessageHash(receipt.messageHash),
      meshcoreScopes: recordedMeshcoreScopes(receipt.meshcoreScopes),
      packetType: receipt.packetType,
      channelName: String(receipt.channelName || ''),
      rssi: Number.isFinite(Number(receipt.rssi)) ? Number(receipt.rssi) : null,
      snr: Number.isFinite(Number(receipt.snr)) ? Number(receipt.snr) : null,
      duration: Number.isFinite(Number(receipt.duration)) ? Number(receipt.duration) : null,
      path: Array.isArray(receipt.path)
        ? receipt.path.map(normalizePathHop).filter(Boolean)
        : [],
    })).filter((receipt) => receipt.observerKey),
  };
}

const stores = new Map();

function snapshot(name, records) {
  if (name === 'results') {
    const cutoff = Date.now() - workerData.retentionMs;
    return {
      version: 1,
      sessions: [...records.values()]
        .filter(session => session.createdAt > cutoff)
        .sort((a, b) => a.createdAt - b.createdAt),
    };
  }
  const entries = [...records].sort(([a], [b]) => a.localeCompare(b));
  if (name === 'activity') return { version: 1, observers: Object.fromEntries(entries) };
  return Object.fromEntries(entries.map(([key, { name, lat, lon }]) => [key, {
    ...(name ? { name } : {}),
    ...(lat != null ? { lat } : {}),
    ...(lon != null ? { lon } : {}),
  }]));
}

parentPort.on('message', (batch) => {
  let failure = null;
  for (const { name, path, reset, entries } of batch) {
    try {
      if (reset) stores.set(name, new Map());
      const records = stores.get(name);
      for (const [key, value] of entries) {
        if (!value) records.delete(key);
        else records.set(key, name === 'results' ? serializeSessionRecord(value) : value);
      }
      writeJsonFileAtomic(path, snapshot(name, records));
    } catch (error) {
      // A read-only profile mount must not prevent other stores from saving.
      failure ??= error;
    }
  }
  parentPort.postMessage(failure);
});
