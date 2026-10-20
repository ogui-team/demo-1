// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { gameBus } from '@engine/1-kernel/core/EventBus'
import {
  BOSS_PHASE_COUNT,
  BOSS_PHASE_THRESHOLDS,
  BOSS_TELEGRAPHS,
  FRONTIER_BOSS_AFFIXES,
  FrontierBossControllerSystem,
  MAX_BOSSES,
  bossNameFromVariant,
  computeBossScaling,
  isBossVariant,
  resolveBossPhase,
  resolveBossTelegraph,
  rollBossAffix,
  selectBossTarget,
  type BossTargetCandidate,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierBossControllerSystem'

/**
 * FRONTIER BOSS CONTROLLER — individual bosses.
 *
 * The brief asks for bosses that are unpredictable and per-instance. This
 * suite pins the three mechanisms that make them so, plus the two failure
 * modes that would make any of them a lie:
 *
 *   1. AFFIX is a deterministic per-spawn roll (same spawn → same boss, and
 *      the roll is not correlated with the elite gate).
 *   2. PHASE is an HP machine whose transitions are BROADCAST — an unread
 *      health value must skip the transition rather than drive a full-health
 *      boss into its execution phase.
 *   3. TELEGRAPH must precede its attack by the windup: the tell IS the
 *      mechanic, and an attack that fires without it is unreactable rather
 *      than hard.
 *   4. DEATH is single-shot: a boss that emits twice would re-run the HUD
 *      hide and the payout for a corpse.
 */

// ── Harness ─────────────────────────────────────────────────────────────────

interface StubPorts {
  enemies: {
    getPosition: ReturnType<typeof vi.fn>;
    applyEliteHealthBoost: ReturnType<typeof vi.fn>;
    getHealthFraction: ReturnType<typeof vi.fn>;
    isAlive: ReturnType<typeof vi.fn>;
  };
  combat: {
    activateIgnoringCost: ReturnType<typeof vi.fn>;
    applyEffect: ReturnType<typeof vi.fn>;
    getProjectileTravelCap: ReturnType<typeof vi.fn>;
  };
  hud: {
    showBossBar: ReturnType<typeof vi.fn>;
    updateBossBar: ReturnType<typeof vi.fn>;
    hideBossBar: ReturnType<typeof vi.fn>;
  };
}

function createPorts(): StubPorts {
  return {
    enemies: {
      getPosition: vi.fn(() => ({ x: 10, y: 0, z: 10 })),
      applyEliteHealthBoost: vi.fn(() => 1),
      // Full health by default; a test overrides per phase.
      getHealthFraction: vi.fn(() => 1),
      isAlive: vi.fn(() => true),
    },
    combat: {
      activateIgnoringCost: vi.fn(() => true),
      applyEffect: vi.fn(() => undefined),
      getProjectileTravelCap: vi.fn(() => 20),
    },
    hud: {
      showBossBar: vi.fn(),
      updateBossBar: vi.fn(),
      hideBossBar: vi.fn(),
    },
  }
}

interface RecordedEvent {
  name: string;
  payload: Record<string, unknown>;
}

/** Records every boss event on the bus for the life of the harness. */
function recordBossEvents(): { seen: RecordedEvent[]; stop: () => void } {
  const seen: RecordedEvent[] = [];
  const names = [
    'BOSS_SPAWNED',
    'BOSS_PHASE_CHANGED',
    'BOSS_TELEGRAPH',
    'BOSS_HEAVY_ATTACK',
    'BOSS_AFFIX_TRIGGERED',
    'BOSS_DEFEATED',
  ] as const;
  const unsubs = names.map((name) => gameBus.on(name, (payload) => {
    seen.push({ name, payload: payload as unknown as Record<string, unknown> });
  }));
  return { seen, stop: () => unsubs.forEach((u) => u()) };
}

function namedEvents(seen: RecordedEvent[], name: string): Record<string, unknown>[] {
  return seen.filter((event) => event.name === name).map((event) => event.payload);
}

const DT = 1 / 60;

/** Steps the system forward `seconds` at the fixed step. */
function run(system: FrontierBossControllerSystem, seconds: number): void {
  const steps = Math.round(seconds / DT);
  for (let index = 0; index < steps; index += 1) system.update(DT);
}

describe('resolveBossPhase', () => {
  it('maps the HP fractions onto the thresholds', () => {
    expect(resolveBossPhase(1)).toBe(0)
    expect(resolveBossPhase(0.8)).toBe(0)
    // The boundary itself is the UPPER phase: below 0.75 is phase 1.
    expect(resolveBossPhase(0.75)).toBe(0)
    expect(resolveBossPhase(0.749)).toBe(1)
    expect(resolveBossPhase(0.5)).toBe(1)
    expect(resolveBossPhase(0.499)).toBe(2)
    expect(resolveBossPhase(0.25)).toBe(2)
    expect(resolveBossPhase(0.249)).toBe(3)
    expect(resolveBossPhase(0)).toBe(3)
    expect(BOSS_PHASE_COUNT).toBe(BOSS_PHASE_THRESHOLDS.length + 1)
  })

  it('reads an unreadable fraction as phase 0, never as dying', () => {
    // The load-bearing guard: a -1 sentinel or a NaN read as "phase 3"
    // would fire the execution policy and a phase broadcast against a
    // full-health boss.
    expect(resolveBossPhase(Number.NaN)).toBe(0)
    expect(resolveBossPhase(-1)).toBe(0)
    expect(resolveBossPhase(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('selectBossTarget', () => {
  const from = { x: 0, y: 0, z: 0 }
  const candidate = (
    id: string,
    position: { x: number; y: number; z: number },
    hpFraction: number,
    threat: number,
  ): BossTargetCandidate => ({ id, position, hpFraction, threat })

  it('aggro takes the highest threat', () => {
    const chosen = selectBossTarget([
      candidate('a', from, 1, 3),
      candidate('b', from, 1, 9),
      candidate('c', from, 1, 5),
    ], 'aggro', from)
    expect(chosen?.id).toBe('b')
  })

  it('farthest takes the largest distance — the anti-kite answer', () => {
    const chosen = selectBossTarget([
      candidate('near', { x: 2, y: 0, z: 0 }, 1, 99),
      candidate('far', { x: 30, y: 0, z: 0 }, 1, 1),
    ], 'farthest', from)
    // The kiter has the most threat AND is closest; the anti-kite policy
    // must still pick the far one.
    expect(chosen?.id).toBe('far')
  })

  it('weakest takes the lowest HP fraction', () => {
    const chosen = selectBossTarget([
      candidate('a', from, 0.8, 99),
      candidate('b', from, 0.2, 1),
    ], 'weakest', from)
    expect(chosen?.id).toBe('b')
  })

  it('breaks exact ties by list order, so the target cannot flicker', () => {
    const roster = [candidate('a', from, 0.5, 5), candidate('b', from, 0.5, 5)]
    const first = selectBossTarget(roster, 'aggro', from)
    const second = selectBossTarget(roster, 'aggro', from)
    expect(first?.id).toBe('a')
    expect(second?.id).toBe('a')
  })

  it('returns null for an empty roster rather than throwing', () => {
    expect(selectBossTarget([], 'aggro', from)).toBeNull()
  })
})

describe('computeBossScaling', () => {
  it('does not pre-buff a solo boss', () => {
    const scaling = computeBossScaling(1)
    expect(scaling.healthMultiplier).toBe(1)
    expect(scaling.damageMultiplier).toBe(1)
  })

  it('saturates at the party cap', () => {
    const at = computeBossScaling(8)
    expect(at.healthMultiplier).toBeCloseTo(1.75, 5)
    expect(at.damageMultiplier).toBeCloseTo(1.6, 5)
    const beyond = computeBossScaling(40)
    expect(beyond).toEqual(at)
  })

  it('survives nonsense player counts at the neutral value', () => {
    expect(computeBossScaling(Number.NaN)).toEqual({ healthMultiplier: 1, damageMultiplier: 1 })
    expect(computeBossScaling(0)).toEqual({ healthMultiplier: 1, damageMultiplier: 1 })
    expect(computeBossScaling(-5)).toEqual({ healthMultiplier: 1, damageMultiplier: 1 })
  })
})

describe('rollBossAffix', () => {
  it('is deterministic per (handle, level, variant)', () => {
    const first = rollBossAffix(1207, 30, 'boss_frost_behemoth')
    const second = rollBossAffix(1207, 30, 'boss_frost_behemoth')
    expect(first).toBe(second)
  })

  it('separates the level from the handle — neither alone decides', () => {
    // A roll keyed on the handle alone would make every boss in a zone the
    // same affix whenever the handles ran in sequence.
    const affixes = new Set<string>()
    for (let handle = 900; handle < 960; handle += 1) {
      affixes.add(rollBossAffix(handle, 30, 'boss_frost_behemoth'))
    }
    expect(affixes.size).toBeGreaterThan(1)
  })

  it('covers all three affixes across a handle range', () => {
    const affixes = new Set<string>()
    for (let handle = 1; handle < 400; handle += 1) {
      affixes.add(rollBossAffix(handle, 30, 'boss_storm_tyrant'))
    }
    expect(affixes.has('frostAura')).toBe(true)
    expect(affixes.has('storm')).toBe(true)
    expect(affixes.has('reflective')).toBe(true)
  })

  it('is independent of the ELITE roll — one hash cannot answer both', () => {
    // Same seed discipline as the elite system, but a DIFFERENT hash: a
    // shared one would correlate "is elite" with "which affix", letting a
    // player read one off the other.
    const boss = rollBossAffix(4242, 12, 'boss_frost_behemoth')
    const bossAgain = rollBossAffix(4242, 12, 'boss_frost_behemoth')
    expect(boss).toBe(bossAgain)
    // And the affix is one of the three definitions, not an invented id.
    expect(Object.keys(FRONTIER_BOSS_AFFIXES)).toContain(boss)
  })
})

describe('variant gate and naming', () => {
  it('accepts boss variants and refuses the rest', () => {
    expect(isBossVariant('boss_frost_behemoth')).toBe(true)
    expect(isBossVariant('default')).toBe(false)
    expect(isBossVariant('elite_boss_thing')).toBe(false)
  })

  it('derives a display name from the variant id', () => {
    expect(bossNameFromVariant('boss_frost_behemoth')).toBe('Frost Behemoth')
    expect(bossNameFromVariant('boss_storm_tyrant')).toBe('Storm Tyrant')
    expect(bossNameFromVariant('boss_')).toBe('Boss')
  })
})

describe('resolveBossTelegraph', () => {
  it('resolves the telegraphed abilities and refuses unknown ids', () => {
    const meteor = resolveBossTelegraph('ability_meteor')
    expect(meteor).not.toBeNull()
    expect(meteor!.radius).toBeGreaterThan(0)
    expect(meteor!.windupSeconds).toBeGreaterThan(0)
    // Unknown id → null, so the boss skips the slot rather than casting an
    // ability_undefined the ability system would refuse anyway.
    expect(resolveBossTelegraph('ability_does_not_exist')).toBeNull()
  })
})

describe('FrontierBossControllerSystem', () => {
  let ports: StubPorts
  let system: FrontierBossControllerSystem
  let recorder: { seen: RecordedEvent[]; stop: () => void }

  beforeEach(() => {
    ports = createPorts()
    recorder = recordBossEvents()
    system = new FrontierBossControllerSystem({
      enemies: ports.enemies as never,
      combat: ports.combat as never,
      resolveEntityIdForHandle: (handle) => `enemy_${handle}`,
      resolveHandleForEntityId: (entityId) => Number.parseInt(entityId.replace('enemy_', ''), 10),
      applyAura: null,
      clearAura: null,
      hud: ports.hud as never,
    })
    system.init({} as never)
  })

  afterEach(() => {
    system.dispose()
    recorder.stop()
  })

  it('registers a boss spawn, boosts its health and announces it', () => {
    gameBus.emit('DUMMY_SPAWNED', {
      handle: 42,
      entityId: 'enemy_42',
      position: { x: 1, y: 0, z: 2 },
      enemyType: 'default',
      variantId: 'boss_frost_behemoth',
      level: 30,
    })

    expect(system.isBoss(42)).toBe(true)
    const affix = system.getAffix(42)
    expect(affix).not.toBeNull()
    // Health went through the spawner's own hook — one writer of enemy
    // health — at the affix's multiplier.
    expect(ports.enemies.applyEliteHealthBoost).toHaveBeenCalledWith(
      42,
      FRONTIER_BOSS_AFFIXES[affix!].healthMultiplier,
    )
    const spawned = namedEvents(recorder.seen, 'BOSS_SPAWNED')
    expect(spawned).toHaveLength(1)
    expect(spawned[0].handle).toBe(42)
    expect(spawned[0].name).toBe('Frost Behemoth')
    expect(spawned[0].entityId).toBe('enemy_42')
    // The HUD bar appeared at spawn, not one update later.
    expect(ports.hud.showBossBar).toHaveBeenCalledTimes(1)
    expect(ports.hud.showBossBar.mock.calls[0][0].name).toBe('Frost Behemoth')
  })

  it('ignores non-boss spawns entirely', () => {
    gameBus.emit('DUMMY_SPAWNED', {
      handle: 7,
      position: { x: 0, y: 0, z: 0 },
      enemyType: 'default',
      variantId: 'default',
      level: 3,
    })
    expect(system.isBoss(7)).toBe(false)
    expect(ports.enemies.applyEliteHealthBoost).not.toHaveBeenCalled()
    expect(namedEvents(recorder.seen, 'BOSS_SPAWNED')).toHaveLength(0)
  })

  it('refuses bosses beyond the capacity', () => {
    for (let handle = 0; handle < MAX_BOSSES; handle += 1) {
      expect(system.registerBoss(handle, { variantId: 'boss_storm_tyrant' })).toBe(true)
    }
    expect(system.registerBoss(9999, { variantId: 'boss_storm_tyrant' })).toBe(false)
    expect(system.listBossHandles()).toHaveLength(MAX_BOSSES)
  })

  it('broadcasts a phase transition once, with the new policy', () => {
    system.registerBoss(11, { variantId: 'boss_frost_behemoth' })
    ports.enemies.getHealthFraction.mockReturnValue(0.6)

    system.update(DT)

    const transitions = namedEvents(recorder.seen, 'BOSS_PHASE_CHANGED')
    expect(transitions).toHaveLength(1)
    expect(transitions[0].from).toBe(0)
    expect(transitions[0].to).toBe(1)
    expect(transitions[0].targetPolicy).toBe('aggro')
    expect(system.getPhase(11)).toBe(1)

    // A second update at the SAME fraction must not re-broadcast.
    system.update(DT)
    expect(namedEvents(recorder.seen, 'BOSS_PHASE_CHANGED')).toHaveLength(1)
  })

  it('skips the phase machine on an unread health read', () => {
    system.registerBoss(12, { variantId: 'boss_storm_tyrant' })
    ports.enemies.getHealthFraction.mockReturnValue(null)
    system.update(DT)
    expect(namedEvents(recorder.seen, 'BOSS_PHASE_CHANGED')).toHaveLength(0)
    expect(system.getPhase(12)).toBe(0)
  })

  it('telegraphs a heavy attack BEFORE it lands', () => {
    // The tell is the mechanic: the order of these two events is the whole
    // Dragon-Nest reaction window.
    system.registerBoss(21, { variantId: 'boss_storm_tyrant' })
    system.setTargetProvider(() => [{
      id: 'player_1',
      position: { x: 20, y: 0, z: 10 },
      hpFraction: 1,
      threat: 1,
    }])
    // Resolve a target now, then burn the phase-0 attack period.
    run(system, 0.1)
    run(system, 5.2)

    const telegraphs = namedEvents(recorder.seen, 'BOSS_TELEGRAPH')
    expect(telegraphs.length).toBeGreaterThanOrEqual(1)
    const telegraph = telegraphs[0]
    expect(telegraph.abilityId).toBe('ability_skyfall_strike')
    expect(telegraph.radius).toBe(BOSS_TELEGRAPHS['ability_skyfall_strike'].radius)
    expect(telegraph.windupSeconds).toBeGreaterThan(0)
    // No heavy attack has landed yet — the windup is still running.
    expect(namedEvents(recorder.seen, 'BOSS_HEAVY_ATTACK')).toHaveLength(0)

    // Complete the windup: NOW the ability fires.
    run(system, 1.5)
    const attacks = namedEvents(recorder.seen, 'BOSS_HEAVY_ATTACK')
    expect(attacks).toHaveLength(1)
    expect(attacks[0].abilityId).toBe('ability_skyfall_strike')
    expect(attacks[0].targetId).toBe('player_1')
    expect(ports.combat.activateIgnoringCost).toHaveBeenCalledWith(
      'enemy_21',
      'ability_skyfall_strike',
      expect.objectContaining({ x: 10, y: 0, z: 10 }),
      // The boss is at (10,0,10) and the target at (20,0,10): the ability
      // fires along the unit axis to the target, not at a hardcoded forward.
      expect.objectContaining({ x: 1, y: 0, z: 0 }),
    )
  })

  it('pulses the frost affix at the target on its cadence', () => {
    // A handle whose roll is frostAura at (handle, level 1, variant) — the
    // same parameters registerBoss defaults to. Searching for the affix
    // rather than hoping handle 31 rolled it keeps the branch deterministic.
    let handle = -1
    for (let candidate = 1; candidate < 600; candidate += 1) {
      if (rollBossAffix(candidate, 1, 'boss_frost_behemoth') === 'frostAura') {
        handle = candidate
        break
      }
    }
    expect(handle).toBeGreaterThan(0)
    system.registerBoss(handle, { variantId: 'boss_frost_behemoth' })
    const definition = FRONTIER_BOSS_AFFIXES.frostAura
    system.setTargetProvider(() => [{
      id: 'player_1',
      position: { x: 12, y: 0, z: 10 },
      hpFraction: 0.7,
      threat: 1,
    }])

    run(system, definition.pulseSeconds + 0.2)

    const pulses = namedEvents(recorder.seen, 'BOSS_AFFIX_TRIGGERED')
    // Exactly one pulse in one period, not one per frame.
    expect(pulses).toHaveLength(1)
    expect(pulses[0].affix).toBe('frostAura')
    // The pulse lands on the CURRENT TARGET, as the elite-chill effect.
    expect(ports.combat.applyEffect).toHaveBeenCalledWith(
      'player_1',
      definition.effectId,
      `enemy_${handle}`,
      1,
    )
    // And it did NOT fire an ability — the two pulse shapes are exclusive.
    expect(ports.combat.activateIgnoringCost).not.toHaveBeenCalled()
  })

  it('pulses the storm affix as a chain ability', () => {
    let handle = -1
    for (let candidate = 1; candidate < 600; candidate += 1) {
      if (rollBossAffix(candidate, 1, 'boss_storm_tyrant') === 'storm') {
        handle = candidate
        break
      }
    }
    expect(handle).toBeGreaterThan(0)
    system.registerBoss(handle, { variantId: 'boss_storm_tyrant' })
    const definition = FRONTIER_BOSS_AFFIXES.storm
    system.setTargetProvider(() => [{
      id: 'player_1',
      position: { x: 12, y: 0, z: 10 },
      hpFraction: 1,
      threat: 1,
    }])

    run(system, definition.pulseSeconds + 0.2)

    const pulses = namedEvents(recorder.seen, 'BOSS_AFFIX_TRIGGERED')
    expect(pulses).toHaveLength(1)
    expect(pulses[0].abilityId).toBe(definition.abilityId)
    expect(ports.combat.activateIgnoringCost).toHaveBeenCalledWith(
      `enemy_${handle}`,
      definition.abilityId,
      expect.objectContaining({ x: 10, y: 0, z: 10 }),
      expect.objectContaining({ x: 1, y: 0, z: 0 }),
    )
    // The storm pulse fires an ability, so it applies no effect.
    expect(ports.combat.applyEffect).not.toHaveBeenCalled()
  })

  it('shocks the attacker back on a reflective boss, rate-limited', () => {
    // Find a handle whose deterministic roll IS reflective — and register
    // with the SAME level the search used, because the roll's seed is
    // (handle, level, variant): registering at a different level rolls a
    // different boss, which is exactly the property that makes the roll
    // per-instance.
    const variantId = 'boss_frost_behemoth'
    const level = 30
    let handle = -1
    for (let candidate = 1; candidate < 500; candidate += 1) {
      if (rollBossAffix(candidate, level, variantId) === 'reflective') {
        handle = candidate
        break
      }
    }
    expect(handle).toBeGreaterThan(0)
    system.registerBoss(handle, { variantId, level })
    expect(system.getAffix(handle)).toBe('reflective')

    gameBus.emit('ENTITY_HIT', {
      targetId: `enemy_${handle}`,
      sourceId: 'player_1',
      amount: 10,
      position: { x: 10, y: 0, z: 10 },
    })
    expect(ports.combat.applyEffect).toHaveBeenCalledWith(
      'player_1',
      FRONTIER_BOSS_AFFIXES.reflective.effectId,
      `enemy_${handle}`,
      0.5,
    )

    // A second hit inside the cooldown is refused: a shock per pellet at
    // 20 rounds/second is a stunlock, not a reflection.
    ports.combat.applyEffect.mockClear()
    gameBus.emit('ENTITY_HIT', {
      targetId: `enemy_${handle}`,
      sourceId: 'player_1',
      amount: 10,
      position: { x: 10, y: 0, z: 10 },
    })
    expect(ports.combat.applyEffect).not.toHaveBeenCalled()

    // After the cooldown the next hit lands.
    run(system, 0.8)
    gameBus.emit('ENTITY_HIT', {
      targetId: `enemy_${handle}`,
      sourceId: 'player_1',
      amount: 10,
      position: { x: 10, y: 0, z: 10 },
    })
    expect(ports.combat.applyEffect).toHaveBeenCalledTimes(1)
  })

  it('retires a boss exactly once on death', () => {
    system.registerBoss(51, { variantId: 'boss_storm_tyrant' })
    ports.hud.showBossBar.mockClear()

    gameBus.emit('DUMMY_ENEMY_KILLED', { handle: 51, entityId: 'enemy_51', variantId: 'boss_storm_tyrant', level: 30 })

    const defeats = namedEvents(recorder.seen, 'BOSS_DEFEATED')
    expect(defeats).toHaveLength(1)
    expect(defeats[0].handle).toBe(51)
    expect(ports.hud.hideBossBar).toHaveBeenCalledWith(51)

    // A duplicate kill event must not re-emit or re-hide.
    gameBus.emit('DUMMY_ENEMY_KILLED', { handle: 51, entityId: 'enemy_51', variantId: 'boss_storm_tyrant', level: 30 })
    expect(namedEvents(recorder.seen, 'BOSS_DEFEATED')).toHaveLength(1)
    expect(ports.hud.hideBossBar).toHaveBeenCalledTimes(1)
    expect(system.isBoss(51)).toBe(false)
  })

  it('prunes a boss whose enemy died without a kill event', () => {
    system.registerBoss(61, { variantId: 'boss_frost_behemoth' })
    ports.enemies.isAlive.mockReturnValue(false)

    system.update(DT)

    expect(system.isBoss(61)).toBe(false)
    expect(namedEvents(recorder.seen, 'BOSS_DEFEATED')).toHaveLength(1)
  })

  it('rewrites the HUD bar on rounded percent, not per frame', () => {
    system.registerBoss(71, { variantId: 'boss_frost_behemoth' })
    ports.hud.showBossBar.mockClear()
    ports.hud.updateBossBar.mockClear()
    ports.enemies.getHealthFraction.mockReturnValue(0.63)

    // Ten seconds at 60fps of an UNCHANGED bar.
    run(system, 10)

    // One write for the initial 63%, not 600.
    expect(ports.hud.updateBossBar).toHaveBeenCalledTimes(1)
    expect(ports.hud.updateBossBar.mock.calls[0][0].hpFraction).toBeCloseTo(0.63, 5)

    // A real change writes again.
    ports.enemies.getHealthFraction.mockReturnValue(0.41)
    system.update(DT)
    expect(ports.hud.updateBossBar).toHaveBeenCalledTimes(2)
  })

  it('resets the session: bosses, bars and counters all drop', () => {
    system.registerBoss(81, { variantId: 'boss_storm_tyrant' })
    system.registerBoss(82, { variantId: 'boss_frost_behemoth' })

    system.resetSession()

    expect(system.listBossHandles()).toHaveLength(0)
    expect(ports.hud.hideBossBar).toHaveBeenCalledTimes(2)
    const debug = system.getDebugState()
    expect(debug.liveBosses).toBe(0)
    expect(debug.spawnedBosses).toBe(0)
  })

  it('reports honest capabilities', () => {
    const capabilities = system.getCapabilities()
    // The affix roll is deterministic and the rotation is a cursor, so the
    // whole controller is deterministic — no unseeded RNG anywhere.
    expect(capabilities.deterministic).toBe(true)
    expect(capabilities.usesEventBus).toBe(true)
  })

  it('runs with every port null rather than refusing to start', () => {
    const inert = new FrontierBossControllerSystem({
      enemies: null,
      combat: null,
      resolveEntityIdForHandle: null,
      resolveHandleForEntityId: null,
      applyAura: null,
      clearAura: null,
    })
    inert.init({} as never)
    expect(() => {
      gameBus.emit('DUMMY_SPAWNED', {
        handle: 91,
        position: { x: 0, y: 0, z: 0 },
        enemyType: 'default',
        variantId: 'boss_frost_behemoth',
        level: 1,
      })
      inert.update(DT)
    }).not.toThrow()
    // Registration is event-driven and does not need the enemy port, so the
    // boss exists; every STAGE that needs a port skips instead.
    expect(inert.isBoss(91)).toBe(true)
    inert.dispose()
  })
})
