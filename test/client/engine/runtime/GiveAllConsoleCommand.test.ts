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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { GameConsole } from '@engine/4-runtime/editor/Console'
import type { ArmPoseDebugRow } from '@engine/2-systems/gameplay/systems/spawning/DummyEnemySystem'

/**
 * `giveall` is the command this console exists for in practice: stock the whole
 * loadout in one line instead of `giveWeapon` thirty times. It had no test at
 * all, which is not a neutral gap — it is the one command whose entire contract
 * is "loop over a list I do not control and do not break anything while doing it".
 *
 * Two properties are worth pinning and neither is obvious from the handler:
 *
 *   It must not EQUIP anything. `giveWeapon` equips; looping that would leave
 *   whichever weapon sorts last equipped, which is a worse default than whatever
 *   the player was already holding. The point is the inventory, not the loadout.
 *
 *   It must still hand over the weapons when the GAS item registry is absent.
 *   Items and weapons are different systems with different lifetimes, and outside
 *   a running game the item registry is simply not up. Coupling the two would
 *   mean `giveall` — a weapon command — silently does nothing in a horde session.
 */

const state = vi.hoisted(() => ({
  console: null as unknown,
  gas: null as unknown,
}))

vi.mock('@engine/4-runtime/runtime/foundation/Engine', () => ({
  getConsole: () => state.console,
  // Present but inert: only reached by commands other than the ones under test.
  getGasDataRegistry: () => (state.gas as { registry?: unknown } | null)?.registry ?? null,
  getGasItemSystem: () => (state.gas as { items?: unknown } | null)?.items ?? null,
  getGasAttributeStore: () => (state.gas as { attrs?: unknown } | null)?.attrs ?? null,
  getInventoryGridManager: () => null,
  getEntityManager: () => null,
  getEditorMenu: () => null,
  getEngineCamera: () => null,
  getSceneGraph: () => null,
  getEngineDiagnostics: () => null,
  getDebugOverlay: () => null,
  getEngineController: () => null,
  saveMap: () => false,
  loadMap: () => ({ success: false }),
}))

vi.mock('@engine/1-kernel/core/public-api', () => ({
  setContext: vi.fn(),
  logEvent: vi.fn(),
}))

vi.mock('../../../../client/src/2-systems/gameplay/systems/assets/AssetLoader', () => ({
  dispose: vi.fn(),
}))

const WEAPONS = ['blaster_rifle', 'combat_knife', 'scatter_shotgun', 'service_pistol']

/** Records what the command actually asked the systems to do. */
function makeHarness(overrides: { grantable?: readonly string[]; playerId?: string | null } = {}) {
  const grantable = new Set(overrides.grantable ?? WEAPONS)
  const calls = {
    initPlayer: [] as string[],
    ensurePlayer: [] as string[],
    giveWeapon: [] as { playerId: string; weapon: string; ammo: number }[],
    equip: [] as { playerId: string; weapon: string }[],
  }

  const options = {
    spawnSystem: { spawnPrefab: vi.fn(() => null) },
    worldObjectAuthorityService: { sendPlacedEntity: vi.fn() },
    inventorySystem: {
      initPlayer: vi.fn((id: string) => calls.initPlayer.push(id)),
      showInventory: vi.fn(() => ''),
    },
    weaponSystem: {
      ensurePlayer: vi.fn((id: string) => calls.ensurePlayer.push(id)),
      giveWeapon: vi.fn((playerId: string, weapon: string, ammo: number) => {
        calls.giveWeapon.push({ playerId, weapon, ammo })
        return grantable.has(weapon)
      }),
      equip: vi.fn((playerId: string, weapon: string) => calls.equip.push({ playerId, weapon })),
      listWeapons: vi.fn(() => [...WEAPONS]),
    },
    undoRedoSystem: { undo: vi.fn(() => false), redo: vi.fn(() => false) },
    prefabSystem: { validateAllPrefabs: vi.fn(() => ({})), hotReloadBuiltinPrefabs: vi.fn() },
    saveLoadManager: null,
    setLastEditorSnapshot: vi.fn(),
    syncEditorPrefabLibrary: vi.fn(),
    getActiveRuntimePlayerId: vi.fn(() => overrides.playerId === undefined ? 'active_player' : overrides.playerId),
    syncLocalPlayerToAuthoritativeSpawn: vi.fn(),
    editorMenu: null,
    netGraph: { toggle: vi.fn(), isVisible: () => false },
    runtimeIssueInspector: { toggle: vi.fn() },
    buildRuntimeIssueSnapshot: vi.fn(() => ({})),
    replaySystem: { startRecording: vi.fn(), stopRecording: vi.fn(() => ({ events: [], durationMs: 0 })) },
    getReplaySessionId: vi.fn(() => 'replay'),
    engineGameModes: { getMode: vi.fn(() => null), activate: vi.fn() },
    statusMovementDebug: {
      togglePanel: vi.fn(),
      getState: vi.fn(() => ({})),
      setConfig: vi.fn(),
      reset: vi.fn(),
    },
  }

  return { options, calls }
}

/** A GAS registry with two items, one of which occupies a slot. */
function makeGas() {
  const equip = vi.fn()
  return {
    registry: { listItems: () => [
      { id: 'ration', label: 'Ration', equipSlot: 'None' },
      { id: 'medkit', label: 'Medkit', equipSlot: 'consumable' },
    ] },
    items: {
      initPlayer: vi.fn(),
      createInstance: vi.fn((id: string) => ({ uuid: `uuid-${id}` })),
      addToBackpack: vi.fn(),
      getInventory: vi.fn(() => ({ equipped: {} as Record<string, unknown> })),
      equip,
    },
    attrs: { ensure: vi.fn() },
  }
}

/** A `getArmPoseDebug()` census shaped like the one `DummyEnemySystem` returns. */
function makeCensus(rows: Array<Partial<ArmPoseDebugRow>>) {
  return {
    override: null,
    packAiBound: true,
    total: rows.length,
    rows: rows.map((row, index) => ({
      handle: index,
      entityId: `mob_${index}`,
      pivotL: true,
      pivotR: true,
      pose: 1,
      aggro: true,
      legPivotL: true,
      legPivotR: true,
      planarSpeed: 1,
      legAngleL: 0.3,
      spatialTier: 'full',
      // Both skip gates default to healthy, so a test has to opt into breaking one.
      hasVisualEntity: true,
      hasKernelRow: true,
      // A healthy mob: differenced on many frames, and its sampled position is a
      // real world coordinate the verdict can print.
      lastVisX: 4,
      lastVisZ: 7,
      planarSamples: 240,
      ...row,
    })),
  };
}

describe('posedebug', () => {
  let gameConsole: GameConsole

  beforeEach(() => {
    gameConsole = new GameConsole()
    state.console = gameConsole
    state.gas = null
  })

  afterEach(() => {
    gameConsole.destroy()
    state.console = null
    state.gas = null
  })

  async function register(options: ReturnType<typeof makeHarness>['options']): Promise<void> {
    const { registerDeveloperConsoleCommands } = await import(
      '../../../../client/src/4-runtime/diagnostics/debug/registerDeveloperConsoleCommands'
    )
    registerDeveloperConsoleCommands(options as never)
  }

  /** `makeHarness` with a census attached, since the option is now required. */
  function harnessWith(census: unknown) {
    const harness = makeHarness()
    const withCensus = { ...harness.options, dummyEnemySystem: { getArmPoseDebug: () => census } }
    return { ...harness, options: withCensus as typeof harness.options }
  }

  it('says so when there is nothing alive', async () => {
    await register(harnessWith(makeCensus([])).options)
    expect(gameConsole.run('posedebug')).toContain('No live mobs')
  })

  it('blames a missing pivot rather than a missing walk cycle', async () => {
    await register(harnessWith(makeCensus([
      { legPivotL: false, legPivotR: false, planarSpeed: 2, legAngleL: 0 },
    ])).options)
    expect(gameConsole.run('posedebug')).toContain('NO LEG PIVOT')
  })

  it('blames a missing visualEntity before it blames anything about movement', async () => {
    // This gate skips the planar-speed sample AND `poseLegs` together, so a mob
    // without one reports speed 0 / angle 0 — identical to a mob that is merely
    // standing still. Reading these in the wrong order is how "the zombies float"
    // gets diagnosed as a tuning problem three times over.
    await register(harnessWith(makeCensus([
      { hasVisualEntity: false, planarSpeed: 0, legAngleL: 0, legPivotL: true, legPivotR: true },
    ])).options)
    const output = gameConsole.run('posedebug')
    expect(output).toContain('NO visualEntity')
    // The movement verdict must not win here, even though speed is 0.
    expect(output).not.toContain('TRANSFORM NOT MOVING')
  })

  it('blames a missing kernel row, which means the local kernel is not what moves it', async () => {
    await register(harnessWith(makeCensus([
      { hasKernelRow: false, planarSpeed: 0, legAngleL: 0 },
    ])).options)
    expect(gameConsole.run('posedebug')).toContain('NO kernel row')
  })

  it('does not reach the pivot verdict for a mob that never entered the visual sync', async () => {
    // The pivots can be present and still be irrelevant, so ordering has to hold
    // through two levels.
    await register(harnessWith(makeCensus([
      { hasKernelRow: false, legPivotL: false, legPivotR: false, planarSpeed: 0, legAngleL: 0 },
    ])).options)
    const output = gameConsole.run('posedebug')
    expect(output).toContain('NO kernel row')
    expect(output).not.toContain('NO LEG PIVOT')
  })

  it('does not call a reduced-tier integration frame a bug', async () => {
    // The tier integrates once per 0.2 s, so eleven frames out of twelve report no
    // movement while the mob walks at full speed. Reporting that as "not moving"
    // is the false positive this row exists to prevent.
    await register(harnessWith(makeCensus([
      { planarSpeed: 0, legAngleL: 0, spatialTier: 'reduced' },
    ])).options)
    const output = gameConsole.run('posedebug')
    expect(output).toContain('integration frame, not a bug')
    expect(output).not.toContain('TRANSFORM NOT MOVING')
  })

  it('separates "not moving" from "poseLegs is never reached"', async () => {
    await register(harnessWith(makeCensus([
      { planarSpeed: 0, legAngleL: 0, spatialTier: 'full' },
      { planarSpeed: 1.5, legAngleL: 0, spatialTier: 'full' },
    ])).options)
    const output = gameConsole.run('posedebug')
    expect(output).toContain('TRANSFORM NOT MOVING')
    expect(output).toContain('poseLegs is not being reached')
  })

  it('summarises the distribution before listing rows', async () => {
    await register(harnessWith(makeCensus([
      { planarSpeed: 1.5, legAngleL: 0.3 },
      { planarSpeed: 1.4, legAngleL: -0.3 },
    ])).options)
    const output = gameConsole.run('posedebug')
    expect(output).toContain('2 live, 2 with leg pivots, 2 measured by the sync, 2 moving, 2 with a non-zero leg angle')
  })

  it('reports a never-measured speed as a dash rather than as zero', async () => {
    // The distinction this census exists for. `planarSpeed` is `undefined` until the
    // visual sync computes it, and `?? 0` collapses "never measured" into "measured
    // and standing still" — opposite problems with opposite fixes, printed the same.
    // Also covers a mob that was measured and has since stopped.
    await register(harnessWith(makeCensus([
      { planarSpeed: null, legAngleL: null },
      { planarSpeed: 0, legAngleL: 0 },
    ])).options)
    const output = gameConsole.run('posedebug')
    // Two summary numbers must not agree: one row was measured, one never was.
    expect(output).toContain('1 measured by the sync')
    expect(output).toContain('never measured')
    expect(output).toContain('TRANSFORM NOT MOVING')
    // And the table must not print an unmeasured value as `0.000`.
    expect(output).not.toMatch(/\s0\.000\s+-\s+active\s+never measured/)
  })
})

describe('giveall', () => {
  let gameConsole: GameConsole

  beforeEach(() => {
    gameConsole = new GameConsole()
    state.console = gameConsole
    state.gas = null
  })

  afterEach(() => {
    gameConsole.destroy()
    state.console = null
    state.gas = null
  })

  async function register(options: ReturnType<typeof makeHarness>['options']): Promise<void> {
    const { registerDeveloperConsoleCommands } = await import(
      '../../../../client/src/4-runtime/diagnostics/debug/registerDeveloperConsoleCommands'
    )
    registerDeveloperConsoleCommands(options as never)
  }

  it('grants every registered weapon to the active player', async () => {
    const { options, calls } = makeHarness()
    await register(options)

    const output = gameConsole.run('giveall')

    expect(calls.giveWeapon.map((c) => c.weapon).sort()).toEqual([...WEAPONS].sort())
    expect(calls.giveWeapon.every((c) => c.playerId === 'active_player')).toBe(true)
    // Same reserve ammo `giveWeapon` uses, so a granted weapon is immediately usable.
    expect(calls.giveWeapon.every((c) => c.ammo === 48)).toBe(true)
    expect(output).toContain(`Gave ${WEAPONS.length}/${WEAPONS.length} weapons`)
  })

  it('never equips, so the player keeps whatever they were holding', async () => {
    const { options, calls } = makeHarness()
    await register(options)

    gameConsole.run('giveall')

    // `giveWeapon` DOES equip. Looping that would end on `service_pistol`, purely
    // because of where it sorts.
    expect(calls.equip).toHaveLength(0)
  })

  it('reports weapons it could not grant instead of pretending they arrived', async () => {
    const { options, calls } = makeHarness({ grantable: ['combat_knife', 'service_pistol'] })
    await register(options)

    const output = gameConsole.run('giveall')

    expect(calls.giveWeapon).toHaveLength(WEAPONS.length)
    expect(output).toContain('Gave 2/4 weapons')
    // Listed in `listWeapons()` order, which is the order they were attempted in.
    expect(output).toContain('Could not give: blaster_rifle, scatter_shotgun')
  })

  it('gives the weapons even when the GAS item registry is not up', async () => {
    const { options, calls } = makeHarness()
    await register(options)

    const output = gameConsole.run('giveall')

    // The failure mode this guards: items and weapons are separate systems, and
    // the item registry is not running outside a full game session.
    expect(calls.giveWeapon).toHaveLength(WEAPONS.length)
    expect(output).toContain('items skipped (GAS systems unavailable)')
  })

  it('also hands over the GAS items when that registry is up', async () => {
    state.gas = makeGas()
    const { options } = makeHarness()
    await register(options)

    const output = gameConsole.run('giveall')

    expect(output).toContain('+ 2 items')
  })

  it('takes an explicit player id over the active one', async () => {
    const { options, calls } = makeHarness()
    await register(options)

    gameConsole.run('giveall other_player')

    expect(calls.giveWeapon.every((c) => c.playerId === 'other_player')).toBe(true)
    expect(calls.initPlayer).toContain('other_player')
    expect(calls.ensurePlayer).toContain('other_player')
  })

  it('declines cleanly when there is no player to give to', async () => {
    const { options, calls } = makeHarness({ playerId: null })
    await register(options)

    expect(gameConsole.run('giveall')).toBe('No player available')
    expect(calls.giveWeapon).toHaveLength(0)
  })

  it('is discoverable from help', async () => {
    const { options } = makeHarness()
    await register(options)

    // A command nobody can find is the same as a command that does not exist.
    expect(gameConsole.run('help')).toContain('giveall')
  })
})
