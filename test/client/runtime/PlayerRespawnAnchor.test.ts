/**
 * Player-owned respawn anchor — "my respawn point" that survives sessions.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * An anchor set for one playerId is consulted by the spawn resolver before
 * the world origin, survives `clearSpawnPoints` (anchors live outside the
 * spawn-point table), and clears to null. Per character (playerId-scoped),
 * never account-wide.
 */

import { describe, expect, it } from 'vitest';
import { SpawnSystem } from '@engine/gameplay/systems/spawning/SpawnSystem';

type Vector3 = { x: number; y: number; z: number };

const makeManager = () => ({ getEntities: () => [] as { getPosition: () => Vector3 }[] });

const makeSpawnSystem = () => new SpawnSystem(makeManager(), { create: () => ({} as any) });

const anchor = { zoneId: 'willowmere-gate', x: -318, z: 268 };

describe('player respawn anchor lifecycle', () => {
  it('is null until set', () => {
    const spawnSystem = makeSpawnSystem()
    expect(spawnSystem.getPlayerRespawnAnchor('p1')).toBeNull()
  })

  it('is set and read back for the same playerId', () => {
    const spawnSystem = makeSpawnSystem()
    spawnSystem.setPlayerRespawnAnchor('p1', anchor)
    expect(spawnSystem.getPlayerRespawnAnchor('p1')).toEqual(anchor)
  })

  it('is scoped per playerId, never account-wide', () => {
    const spawnSystem = makeSpawnSystem()
    spawnSystem.setPlayerRespawnAnchor('p1', anchor)
    spawnSystem.setPlayerRespawnAnchor('p2', { zoneId: 'sunwell', x: 178, z: 128 })
    expect(spawnSystem.getPlayerRespawnAnchor('p1')).toEqual(anchor)
    expect(spawnSystem.getPlayerRespawnAnchor('p2')).toEqual({ zoneId: 'sunwell', x: 178, z: 128 })
    expect(spawnSystem.getPlayerRespawnAnchor('p3')).toBeNull()
  })

  it('clears to null', () => {
    const spawnSystem = makeSpawnSystem()
    spawnSystem.setPlayerRespawnAnchor('p1', anchor)
    spawnSystem.setPlayerRespawnAnchor('p1', null)
    expect(spawnSystem.getPlayerRespawnAnchor('p1')).toBeNull()
  })

  it('survives clearSpawnPoints — anchors live outside the spawn-point table', () => {
    const spawnSystem = makeSpawnSystem()
    spawnSystem.registerSpawnPoint({
      id: 's1', position: { x: 0, y: 0, z: 0 }, weight: 1, radius: 0.5, tags: [],
    })
    spawnSystem.setPlayerRespawnAnchor('p1', anchor)
    spawnSystem.clearSpawnPoints()
    expect(spawnSystem.listSpawnPoints()).toHaveLength(0)
    expect(spawnSystem.getPlayerRespawnAnchor('p1')).toEqual(anchor)
  })
})

describe('spawn resolver integration', () => {
  it('uses the personal anchor as the spawn base before the world origin', () => {
    const spawnSystem = makeSpawnSystem()
    spawnSystem.setPlayerRespawnAnchor('p1', anchor)

    const result = spawnSystem.findSpawnPosition({ playerId: 'p1' })

    expect(result.y).toBe(1)
    expect(result.z).toBe(anchor.z)
    // The spiral search's first candidate sits `clearance` (1.5) out on X.
    expect(Math.abs(result.x - anchor.x)).toBeLessThanOrEqual(1.5)
  })

  it('falls back to the world origin when no anchor is set', () => {
    const spawnSystem = makeSpawnSystem()
    const result = spawnSystem.findSpawnPosition({ playerId: 'p1' })

    expect(result.y).toBe(1)
    expect(Math.abs(result.x)).toBeLessThanOrEqual(1.5)
    expect(result.z).toBe(0)
  })

  it('setting an anchor changes where the resolver lands', () => {
    const spawnSystem = makeSpawnSystem()
    const without = spawnSystem.findSpawnPosition({ playerId: 'p1' })
    spawnSystem.setPlayerRespawnAnchor('p1', anchor)
    const withAnchor = spawnSystem.findSpawnPosition({ playerId: 'p1' })
    expect(withAnchor.z).toBe(anchor.z)
    expect(without.z).toBe(0)
  })
})
