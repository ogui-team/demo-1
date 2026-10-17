/// <reference types="vitest" />

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { NetworkSyncSystem } from '@engine/3-network/network/NetworkSyncSystem';

const makeAdapter = () => ({
  onInputCommand: vi.fn(() => () => {}),
  onSnapshot: vi.fn(() => () => {}),
  onHitValidationResult: vi.fn(() => () => {}),
  onHitValidationRequest: vi.fn(() => () => {}),
  onAbilityRequest: vi.fn(() => () => {}),
  onAbilityValidation: vi.fn(() => () => {}),
  nextInputSequence: vi.fn(() => 0),
  sendInputCommand: vi.fn(),
  sendAbilityRequest: vi.fn(),
  sendHitValidationRequest: vi.fn(),
  getLocalPlayerId: vi.fn(() => null),
  sendSnapshot: vi.fn(),
  sendHitValidationResult: vi.fn(),
  sendAbilityValidation: vi.fn(),
});

const makeEntityManager = () => ({
  getEntities: vi.fn(() => []),
});

const makeReplicationSystem = () => ({
  unregisterBinding: vi.fn(),
  registerBinding: vi.fn(),
  applySnapshots: vi.fn(() => []),
  applySnapshot: vi.fn(() => true),
  captureSnapshots: vi.fn(() => []),
});

const makeSpatialPartition = () => ({
  updateEntry: vi.fn(),
  markUsed: vi.fn(),
  getRelevantEntityIds: vi.fn(() => []),
});

let proxyNow = 1000000;

beforeEach(() => {
  proxyNow = 1000000;
  (globalThis as any).__ENGINE_PROXY__ = {
    time: { now: () => proxyNow },
  };
});

afterEach(() => {
  delete (globalThis as any).__ENGINE_PROXY__;
});

const buildSystem = (configOverrides: Record<string, unknown> = {}) => {
  const config = {
    networkManager: makeAdapter(),
    entityManager: makeEntityManager(),
    replicationSystem: makeReplicationSystem(),
    spatialPartition: makeSpatialPartition(),
    ...configOverrides,
  };
  return new NetworkSyncSystem(config as any);
};

describe('NetworkSyncSystem global time (M1 P0)', () => {
  it('reports zero clock offset before any snapshot', () => {
    const system = buildSystem();
    expect(system.getServerClockOffsetMs()).toBe(0);
  });

  it('updates the clock offset from a server timestamp', () => {
    const system = buildSystem();
    proxyNow = 1000000;
    const serverTimestamp = 1000050; // server is 50 ms ahead
    system.updateServerClockOffset(serverTimestamp);
    expect(system.getServerClockOffsetMs()).toBe(50);
  });

  it('reports a negative offset when the server is behind the client', () => {
    const system = buildSystem();
    proxyNow = 1000000;
    const serverTimestamp = 999950; // server is 50 ms behind
    system.updateServerClockOffset(serverTimestamp);
    expect(system.getServerClockOffsetMs()).toBe(-50);
  });

  it('returns client time plus offset as synchronized time', () => {
    const system = buildSystem();
    proxyNow = 1000000;
    system.updateServerClockOffset(1000050); // +50 ms offset
    expect(system.getSynchronizedTimeMs()).toBe(1000050);
  });

  it('returns synchronized time equal to server timestamp after offset update', () => {
    const system = buildSystem();
    proxyNow = 1000000;
    const serverTimestamp = 1000123;
    system.updateServerClockOffset(serverTimestamp);
    expect(system.getSynchronizedTimeMs()).toBeCloseTo(serverTimestamp, 0);
  });

  it('re-computes synchronized time when the client clock advances', () => {
    const system = buildSystem();
    proxyNow = 1000000;
    system.updateServerClockOffset(1000050); // +50 ms offset
    expect(system.getSynchronizedTimeMs()).toBe(1000050);

    proxyNow = 1000100; // client clock advanced 100 ms
    expect(system.getSynchronizedTimeMs()).toBe(1000150); // offset preserved
  });
});
