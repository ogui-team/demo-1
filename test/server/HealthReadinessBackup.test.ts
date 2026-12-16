import { describe, expect, it } from 'vitest';
import {
  buildLivenessReport,
  buildReadinessReport,
  checkPayload,
  DEFAULT_PAYLOAD_CAPS,
} from '../../server/src/gameplay/HealthReadiness';
import { BackupManager, type FileOps } from '../../server/src/gameplay/BackupRestore';

function memOps(files = new Map<string, string>()): FileOps & { files: Map<string, string> } {
  const map = new Map<string, string>(files);
  return {
    files: map,
    readText: (p) => map.get(p) ?? null,
    writeTextAtomic: (p, text) => { map.set(p, text); },
    exists: (p) => map.has(p),
    listDir: (prefix) => [...map.keys()].filter((k) => k.startsWith(prefix)),
    remove: (p) => { map.delete(p); },
  };
}

describe('Health/readiness (E22)', () => {
  it('reports liveness ok and readiness only when persistence is healthy', () => {
    expect(buildLivenessReport(1).status).toBe('ok');
    const ok = buildReadinessReport({ persistence: { ping: async () => true, isHealthy: () => true } });
    expect(ok.ready).toBe(true);
    expect(ok.checks.some((c) => c.name === 'persistence' && c.ok)).toBe(true);

    const bad = buildReadinessReport({ persistence: { ping: async () => false, isHealthy: () => false } });
    expect(bad.ready).toBe(false);
    expect(bad.checks.find((c) => c.name === 'persistence')!.ok).toBe(false);
  });
});

describe('Payload caps (E22)', () => {
  it('accepts within caps and rejects oversize before parsing', () => {
    expect(checkPayload('ws', DEFAULT_PAYLOAD_CAPS.maxWsMessageBytes).ok).toBe(true);
    expect(checkPayload('ws', DEFAULT_PAYLOAD_CAPS.maxWsMessageBytes + 1)).toMatchObject({ ok: false, reason: 'ws_too_large' });
    expect(checkPayload('http', DEFAULT_PAYLOAD_CAPS.maxHttpBodyBytes + 1)).toMatchObject({ ok: false, reason: 'http_too_large' });
  });
});

describe('Backup/restore round-trip (E22)', () => {
  it('backs up, rotates to retention and restores exactly', () => {
    const ops = memOps();
    let tick = 0;
    const mgr = new BackupManager(ops, '/data/backups', { retention: 2, now: () => 1000 + (tick += 1), newId: () => 'id' });
    mgr.backup('a1');
    mgr.backup('a2');
    mgr.backup('a3'); // should rotate out a1
    const snapshots = mgr.listSnapshots();
    expect(snapshots.length).toBe(2);
    expect(ops.files.has(`/data/backups/snapshot-1000-id.ndjson`)).toBe(false); // oldest removed

    const res = mgr.restore();
    expect(res.ok).toBe(true);
    expect(ops.files.get('/data/backups/current.ndjson')).toBe('a3');
  });

  it('fails closed with no snapshot', () => {
    const ops = memOps();
    const mgr = new BackupManager(ops, '/data/backups', { retention: 3 });
    expect(mgr.restore()).toMatchObject({ ok: false, reason: 'no_snapshot' });
  });
});
