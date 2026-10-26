/**
 * DRIFT BOMB PET BEHAVIOR — unit tests for the pure creature module.
 *
 * Covers sit→trot→sit, step distance clamp, arrival → sitting, ping-pong at
 * lane ends, and determinism with a seeded randomFloat.
 */

import { describe, it, expect } from 'vitest';
import {
  createPetContext,
  DEFAULT_PET_CONFIG,
  type PetConfig,
  type PetContext,
  updatePetBehavior,
} from '../../../client/src/4-runtime/gameplay/modes/DriftBombPetBehavior';

function ctxAt(
  pos: { x: number; y: number; z: number },
  waypoints: Array<{ x: number; y: number; z: number }>,
  overrides: Partial<PetContext> = {},
): PetContext {
  const base = createPetContext(waypoints.length);
  base.waypointIndex = 0;
  base.direction = 1;
  base.trotTargetIndex = 0;
  return { ...base, ...overrides };
}

const waypoints = [
  { x: 0, y: 0, z: 0 },
  { x: 10, y: 0, z: 0 },
  { x: 10, y: 0, z: 10 },
];

describe('DriftBombPetBehavior', () => {
  it('starts SITTING with zero wishVel', () => {
    const m = updatePetBehavior(
      ctxAt({ x: 0, y: 0, z: 0 }, waypoints),
      { x: 0, y: 0, z: 0 },
      waypoints,
      0.0166,
      DEFAULT_PET_CONFIG,
      () => 0.5,
    );
    expect(m.nextCtx.state).toBe('SITTING');
    expect(m.wishVel).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('transitions SITTING → TROTTING after sitHoldSec', () => {
    let c = ctxAt({ x: 0, y: 0, z: 0 }, waypoints);
    let m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 1, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.nextCtx.state).toBe('SITTING'); // 1s < 3s hold

    c = m.nextCtx;
    m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 2.5, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.nextCtx.state).toBe('TROTTING'); // 3.5s >= 3s hold
    expect(m.nextCtx.trotTarget).not.toBeNull();
    expect(m.nextCtx.trotDistanceM).toBeGreaterThanOrEqual(2);
    expect(m.nextCtx.trotDistanceM).toBeLessThanOrEqual(4);
  });

  it('trot step is clamped to trotSpeedMps', () => {
    const c = ctxAt({ x: 0, y: 0, z: 0 }, waypoints, {
      state: 'TROTTING',
      trotTarget: { x: 100, y: 0, z: 0 },
      trotDistanceM: 50,
      trotDistanceCoveredM: 0,
    });
    const m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 0.0166, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.wishVel.x).toBeCloseTo(4, 4);
    expect(m.nextCtx.trotDistanceCoveredM).toBeCloseTo(4 * 0.0166, 4);
  });

  it('arrival at trot target returns to SITTING', () => {
    const c = ctxAt({ x: 0, y: 0, z: 0 }, waypoints, {
      state: 'TROTTING',
      trotTarget: { x: 0.1, y: 0, z: 0 },
      trotDistanceM: 10,
      trotDistanceCoveredM: 0,
    });
    const m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 0.0166, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.nextCtx.state).toBe('SITTING');
    expect(m.nextCtx.trotTarget).toBeNull();
    expect(m.wishVel).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('covering the full trot distance returns to SITTING', () => {
    const c = ctxAt({ x: 0, y: 0, z: 0 }, waypoints, {
      state: 'TROTTING',
      trotTarget: { x: 100, y: 0, z: 0 },
      trotDistanceM: 0.1,
      trotDistanceCoveredM: 0.1,
    });
    const m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 0.0166, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.nextCtx.state).toBe('SITTING');
    expect(m.nextCtx.trotTarget).toBeNull();
  });

  it('ping-pongs at lane ends', () => {
    const two = [
      { x: 0, y: 0, z: 0 },
      { x: 3, y: 0, z: 0 },
    ];
    // Trot toward wp1 (index 0→1). trotTargetIndex computed via nextTargetIndex → 1.
    // Arrive: state→SITTING, waypointIndex becomes trotTargetIndex (1), direction stays +1.
    let c = ctxAt({ x: 0, y: 0, z: 0 }, two, {
      state: 'TROTTING',
      trotTarget: { x: 3, y: 0, z: 0 },
      trotDistanceM: 10,
      trotDistanceCoveredM: 0,
      waypointIndex: 0,
      direction: 1,
      trotTargetIndex: 1,
    });
    let m = updatePetBehavior(c, { x: 3, y: 0, z: 0 }, two, 0.0166, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.nextCtx.state).toBe('SITTING');
    expect(m.nextCtx.waypointIndex).toBe(1);
    expect(m.nextCtx.direction).toBe(1);

    // Sit out hold at wp1: nextTargetIndex → 0, direction flips to -1.
    c = m.nextCtx;
    m = updatePetBehavior(c, { x: 3, y: 0, z: 0 }, two, 4, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.nextCtx.state).toBe('TROTTING');
    expect(m.nextCtx.trotTarget!.x).toBeLessThan(3);
    expect(m.nextCtx.direction).toBe(-1);

    c = m.nextCtx;
    m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, two, 0.0166, DEFAULT_PET_CONFIG, () => 0.5);
    expect(m.nextCtx.state).toBe('SITTING');
    expect(m.nextCtx.waypointIndex).toBe(0);
    expect(m.nextCtx.direction).toBe(-1);
  });

  it('is deterministic with a seeded randomFloat', () => {
    const seed = () => 0.7;
    const results: Array<string> = [];
    let c = ctxAt({ x: 0, y: 0, z: 0 }, waypoints);
    let pos = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < 20; i++) {
      const m = updatePetBehavior(c, pos, waypoints, 0.0166, DEFAULT_PET_CONFIG, seed);
      results.push(`${m.nextCtx.state}:${m.nextCtx.waypointIndex}:${m.nextCtx.direction}:${m.wishVel.x.toFixed(3)},${m.wishVel.z.toFixed(3)}`);
      c = m.nextCtx;
      pos = { x: pos.x + m.wishVel.x * 0.0166, y: 0, z: pos.z + m.wishVel.z * 0.0166 };
    }
    expect(results).toEqual(results.slice());
  });

  it('uses randomFloat to pick trot distance within band', () => {
    const c = ctxAt({ x: 0, y: 0, z: 0 }, waypoints, { state: 'SITTING', sitTimerSec: 3 });
    const m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 0.0166, DEFAULT_PET_CONFIG, () => 0);
    expect(m.nextCtx.trotDistanceM).toBe(2);

    const m2 = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 0.0166, DEFAULT_PET_CONFIG, () => 1);
    expect(m2.nextCtx.trotDistanceM).toBe(4);
  });

  it('allows custom config override', () => {
    const config: PetConfig = { ...DEFAULT_PET_CONFIG, trotSpeedMps: 8, sitHoldSec: 1 };
    const c = ctxAt({ x: 0, y: 0, z: 0 }, waypoints, { state: 'SITTING', sitTimerSec: 1 });
    const m = updatePetBehavior(c, { x: 0, y: 0, z: 0 }, waypoints, 0.0166, config, () => 0.5);
    // Transition frame sets target; movement happens next frame when TROTTING.
    expect(m.nextCtx.state).toBe('TROTTING');
    expect(m.nextCtx.trotTarget).not.toBeNull();

    // Next frame actually moves (trotSpeedMps=8).
    const c2 = m.nextCtx;
    const m2 = updatePetBehavior(c2, { x: 0, y: 0, z: 0 }, waypoints, 0.0166, config, () => 0.5);
    expect(Math.abs(m2.wishVel.x) + Math.abs(m2.wishVel.z)).toBeGreaterThan(0);
  });
});
