import { PHYSICS_CONSTANTS } from '@shared/contracts'
import { classifyHitLocation as serverClassify, hitZoneDamageMultiplier, scaleDamageByZone } from '../../server/src/rules/hitLocation'
import { classifyHitLocation as clientClassify, resolveHitLocationEffect } from '../../client/src/1-kernel/combat/HitLocationEffects'
import { resolveRayHitLocation } from '../../server/src/session/combatValidationRuntime'
import { applyPlayerDamage } from '../../server/src/session/playerLifecycleRuntime'
import { refreshPlayerStatusMovementModifier } from '../../server/src/gameplay/StatusRuntime'
import { MOVEMENT_STATUS_DURATIONS_MS } from '../../server/src/rules/AbilityRules'

/**
 * AP-2 server half: the authoritative limb slow.
 *
 * Three things are pinned here, and each one is a place the two sides could
 * silently disagree:
 *
 *   1. The zone BANDS. The server classifies against the authoritative capsule;
 *      the client classifies against the rendered bounds. They must use the
 *      same thresholds or a headshot multiplier and a limb slow describe the
 *      same ray differently. The sweep below imports BOTH classifiers.
 *   2. The RAY→ZONE resolution. A ray above the head is a head hit, a ray at
 *      knee height is a limb hit, and a dead target resolves to null.
 *   3. The STATUS. `status_slowed` is 0.75, expires, and its duration matches
 *      the client's `hit_zone_limb_slow` template to the millisecond.
 */
describe('HitZoneSlow (server)', () => {
  const halfHeight = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT

  function makePlayer(y = 1, dead = false): any {
    return {
      id: 'target',
      dead,
      position: { x: 0, y, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      activeMovementStatuses: [],
      statusMovementModifier: null,
      debugStatusOverride: null,
      mountVariantId: null,
    }
  }

  function resolve(rayY: number, player = makePlayer()) {
    return resolveRayHitLocation({
      origin: { x: 0, y: rayY, z: -10 },
      direction: { x: 0, y: 0, z: 1 },
      targetId: 'target',
      players: new Map<string, any>([['target', player]]),
      entities: new Map(),
      entityFrame: null,
    })
  }

  it('uses the same bands as the client across a whole standing capsule', () => {
    const minY = 0
    const maxY = halfHeight * 2
    const height = maxY - minY
    for (let i = 0; i <= 100; i += 1) {
      const hitY = minY + (i / 100) * height
      expect(serverClassify(hitY, minY, maxY)).toBe(clientClassify(hitY, minY, maxY))
    }
    // The boundaries themselves, stated once so a threshold change fails here
    // rather than only in the sweep.
    expect(serverClassify(minY + height * 0.75 + 0.001, minY, maxY)).toBe('head')
    expect(serverClassify(minY + height * 0.25 - 0.001, minY, maxY)).toBe('limb')
    // A degenerate capsule degrades to torso on BOTH sides, not to a throw.
    expect(serverClassify(1, 0, 0)).toBe(clientClassify(1, 0, 0))
  })

  it('resolves a ray above the head to a head hit', () => {
    const headY = halfHeight * 2 * 0.9
    expect(resolve(headY)).toBe('head')
  })

  it('resolves a ray at chest height to a torso hit', () => {
    expect(resolve(halfHeight)).toBe('torso')
  })

  it('resolves a ray at knee height to a limb hit', () => {
    const limbY = halfHeight * 2 * 0.2
    expect(resolve(limbY)).toBe('limb')
  })

  it('resolves null for a dead target', () => {
    expect(resolve(halfHeight, makePlayer(1, true))).toBeNull()
  })

  it('resolves null for a target that is not in the player map', () => {
    expect(resolveRayHitLocation({
      origin: { x: 0, y: halfHeight, z: -10 },
      direction: { x: 0, y: 0, z: 1 },
      targetId: 'missing',
      players: new Map<string, any>(),
      entities: new Map(),
      entityFrame: null,
    })).toBeNull()
  })

  it('applies a 0.75 speed multiplier while status_slowed is active', () => {
    const player: any = {
      rotation: { x: 0, y: 0, z: 0 },
      activeMovementStatuses: [{ statusId: 'status_slowed', expiresAt: 10_000 }],
      statusMovementModifier: null,
      debugStatusOverride: null,
      mountVariantId: null,
    }

    expect(refreshPlayerStatusMovementModifier(player, 5_000)).toBe(true)
    expect(player.statusMovementModifier?.speedMultiplier).toBeCloseTo(0.75)
  })

  it('clears status_slowed when it expires', () => {
    const player: any = {
      rotation: { x: 0, y: 0, z: 0 },
      activeMovementStatuses: [{ statusId: 'status_slowed', expiresAt: 10_000 }],
      statusMovementModifier: null,
      debugStatusOverride: null,
      mountVariantId: null,
    }

    refreshPlayerStatusMovementModifier(player, 5_000)
    expect(refreshPlayerStatusMovementModifier(player, 20_000)).toBe(true)
    expect(player.activeMovementStatuses).toHaveLength(0)
    expect(player.statusMovementModifier).toBeNull()
  })

  it('keeps the server duration in lockstep with the client template', () => {
    // The limb-slow template moved into the hit-location table, which is the
    // one owner both sides read. Reading a stale effects catalogue made this
    // case pass on `undefined` rather than on the agreement it names.
    const template = resolveHitLocationEffect('limb').status
    expect(template).not.toBeNull()
    expect(MOVEMENT_STATUS_DURATIONS_MS.status_slowed).toBe((template?.durationSec ?? 0) * 1000)
  })

  // ── AP-6: the zone multiplier and per-class armour are authoritative ──────

  function makePlayerState(overrides: Record<string, unknown> = {}): any {
    return {
      id: 'target',
      name: 'Target',
      dead: false,
      position: { x: 0, y: 1, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      health: 100,
      maxHealth: 100,
      armor: 0,
      maxArmor: 0,
      damageReduction: 0,
      damageMultiplier: 1,
      activeMovementStatuses: [],
      statusMovementModifier: null,
      debugStatusOverride: null,
      mountVariantId: null,
      ...overrides,
    }
  }

  function damage(target: any, amount: number, extra: { hitLocation?: any; physical?: any } = {}): void {
    applyPlayerDamage({
      players: new Map<string, any>([['target', target]]),
      targetId: 'target',
      amount,
      sourceId: 'attacker',
      hitLocation: extra.hitLocation,
      physical: extra.physical,
      killLimit: 0,
      persistent: true,
      now: 1000,
      getRespawnDelayMs: () => 0,
      syncPlayerEntity: () => {},
      broadcastAll: () => {},
      broadcastScoreUpdate: () => {},
      scheduleRespawn: () => {},
      onKillLimitReached: () => {},
      sendDamageTaken: () => {},
      awardKillXp: () => {},
    })
  }

  it('keeps the server zone multipliers in lockstep with the client table', () => {
    for (const zone of ['head', 'torso', 'limb'] as const) {
      expect(hitZoneDamageMultiplier(zone)).toBe(resolveHitLocationEffect(zone).damageMultiplier)
    }
  })

  it('scales damage by the zone and clamps negatives', () => {
    expect(scaleDamageByZone(20, 'head')).toBeCloseTo(35)
    expect(scaleDamageByZone(20, 'limb')).toBeCloseTo(13)
    expect(scaleDamageByZone(20, undefined)).toBe(20)
    expect(scaleDamageByZone(-5, 'head')).toBe(0)
  })

  it('applies the head multiplier to the authoritative damage', () => {
    const player = makePlayerState()
    damage(player, 20, { hitLocation: 'head' })
    expect(player.health).toBeCloseTo(65)
  })

  it('applies the limb multiplier to the authoritative damage', () => {
    const player = makePlayerState()
    damage(player, 20, { hitLocation: 'limb' })
    expect(player.health).toBeCloseTo(87)
  })

  it('scales a physical split by the zone multiplier before armour', () => {
    const player = makePlayerState()
    damage(player, 0, { physical: { blunt: 10, pierce: 0, slash: 0 }, hitLocation: 'head' })
    expect(player.health).toBeCloseTo(82.5)
  })

  it('uses the per-class armour profile when a split is supplied', () => {
    const player = makePlayerState({
      physicalArmor: {
        flat: { blunt: 5, pierce: 0, slash: 0 },
        percent: { blunt: 0, pierce: 0, slash: 0 },
      },
    })
    damage(player, 0, { physical: { blunt: 20, pierce: 0, slash: 0 } })
    expect(player.health).toBeCloseTo(85)
  })
})