/**
 * AppEventBus — typed cross-phase bus (0-foundation).
 *
 * The bus itself is a thin typed skin over EventBus (whose tombstone/no-alloc
 * delivery has its own coverage); these tests pin the APP-LEVEL contract:
 * the event map, unsubscribe-on-teardown, and — load-bearing — that phase3's
 * feel adapter is actually subscribed through the bus with a matching
 * unsubscribe + sink clear in dispose. Deleting the phase3 subscription
 * silently kills hitstop/shake/audio-ducking with no other symptom, which is
 * exactly the shape the source-scan guard exists to catch (repo precedent:
 * PoiseWiring.guard).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AppEventBus,
  appEventBus,
  type CombatHitEvent,
} from '../../../client/src/0-foundation/foundation/AppEventBus';

const sampleHit: CombatHitEvent = {
  attackerId: 'p1',
  targetId: 'mob-7',
  weaponId: 'rifle',
  attackerPos: { x: 1, y: 2, z: 3 },
  targetPos: { x: 4, y: 5, z: 6 },
  damage: 42,
  isCrit: false,
  isKill: true,
};

describe('AppEventBus', () => {
  it('delivers typed payloads to subscribers', () => {
    const bus = new AppEventBus();
    const seen: CombatHitEvent[] = [];
    bus.on('combat:hit', (hit) => seen.push(hit));
    bus.emit('combat:hit', sampleHit);
    expect(seen).toEqual([sampleHit]);
  });

  it('stops delivery after unsubscribe (the teardown contract)', () => {
    const bus = new AppEventBus();
    const fn = vi.fn();
    const unsubscribe = bus.on('combat:hit', fn);
    bus.emit('combat:hit', sampleHit);
    unsubscribe();
    bus.emit('combat:hit', sampleHit);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a fresh instance is isolated from the process singleton', () => {
    const bus = new AppEventBus();
    const fn = vi.fn();
    bus.on('quest:updated', fn);
    appEventBus.emit('quest:updated', { questCount: 3 });
    expect(fn).not.toHaveBeenCalled();
  });

  it('dispose() clears every subscription', () => {
    const bus = new AppEventBus();
    const fn = vi.fn();
    bus.on('mode:changed', fn);
    bus.dispose();
    bus.emit('mode:changed', { modeName: 'ffa', profile: 'full' });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('phase3 feel wiring through the bus', () => {
  const phase3Path = resolve(__dirname, '../../../client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts');
  const source = readFileSync(phase3Path, 'utf8');

  it('subscribes the feel adapter to combat:hit', () => {
    expect(source).toContain("appEventBus.on('combat:hit'");
    expect(source).toContain("appEventBus.emit('combat:hit'");
  });

  it('unsubscribes and clears the health sink on dispose, before destroy', () => {
    const disposeIndex = source.indexOf('unsubscribeCombatHit();');
    const clearIndex = source.indexOf('healthSystem.setImpactSink(null);');
    const destroyIndex = source.indexOf('feelCoordinator.destroy();');
    expect(disposeIndex).toBeGreaterThan(-1);
    expect(clearIndex).toBeGreaterThan(-1);
    expect(destroyIndex).toBeGreaterThan(disposeIndex);
    expect(destroyIndex).toBeGreaterThan(clearIndex);
  });
});
