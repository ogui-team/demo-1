/// <reference types="vitest" />

import { describe, expect, it, vi } from 'vitest';
import { applyAuthoritativeSnapshot } from '@engine/3-network/network/NetworkSyncReconciliation';

describe('applyAuthoritativeSnapshot global time (M1)', () => {
  it('calls updateServerClockOffset with snapshot.timestamp', () => {
    const updateServerClockOffset = vi.fn();
    const context: any = {
      lastAppliedSnapshotTick: null,
      lastServerTick: 0,
      updateServerClockOffset,
      networkManager: { getLocalPlayerId: () => null },
      localPlayerId: null,
      bindings: new Map(),
      processPendingAuthorityBindings: vi.fn(),
    };
    const snapshot: any = {
      tick: 7,
      timestamp: 123456,
      ackInputSeq: 0,
      entities: [],
    };
    applyAuthoritativeSnapshot(context, snapshot);
    expect(updateServerClockOffset).toHaveBeenCalledWith(123456);
  });

  it('updates lastAppliedSnapshotTick and lastServerTick from snapshot', () => {
    const context: any = {
      lastAppliedSnapshotTick: null,
      lastServerTick: 0,
      updateServerClockOffset: vi.fn(),
      networkManager: { getLocalPlayerId: () => null },
      localPlayerId: null,
      bindings: new Map(),
      processPendingAuthorityBindings: vi.fn(),
    };
    const snapshot: any = { tick: 9, timestamp: 1, ackInputSeq: 0, entities: [] };
    applyAuthoritativeSnapshot(context, snapshot);
    expect(context.lastAppliedSnapshotTick).toBe(9);
    expect(context.lastServerTick).toBe(9);
  });
});
