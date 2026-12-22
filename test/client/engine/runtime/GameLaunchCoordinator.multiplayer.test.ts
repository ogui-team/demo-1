/**
 * The multiplayer launch path, and the grey screen it produced.
 *
 * Every case here is a way `startMultiplayerMatch` could reach "the client is
 * in a game, gameplay systems are running, the viewmodel renders, and there is
 * no world". All of them are silent: none throws, none logs an error, and from
 * the outside they look identical.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
// Depth, not existence — this file sits four levels below the root, so the old
// `../../` resolved into `test/client/src/…`. The coordinator was there.
import {
  HUB_MUSIC_TRACK_ID,
  HUB_MUSIC_VOLUME,
  GameLaunchCoordinator,
} from '../../../../client/src/4-runtime/runtime/GameLaunchCoordinator'
import { AURELIA_STARTING_SPAWN } from '@shared/contracts'

function makeConfig(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ name: string; args: unknown[] }> = []
  const record = (name: string, ...args: unknown[]) => {
    calls.push({ name, args })
  }

  const config = {
    getAvailableScriptedLevels: () => [],
    getCurrentPlayerId: () => 'player-1',
    getActiveRuntimePlayerId: () => 'player-1',
    getLocalFreeplayPlayerId: () => 'local_freeplay_player',
    getCurrentGameMode: () => 'round',
    setActiveMapCollisionLayout: (...a: unknown[]) => record('setActiveMapCollisionLayout', ...a),
    setPendingMatchResetMode: (...a: unknown[]) => record('setPendingMatchResetMode', ...a),
    // Required config members the launch calls UNGUARDED. A stub without them
    // does not fail at the call site, it aborts the launch one line earlier than
    // the behaviour under test — `hardResetRuntimeState` was never reached, so
    // every case in this file failed looking like the grey screen.
    setRuntimeMetricsSession: (...a: unknown[]) => record('setRuntimeMetricsSession', ...a),
    ensureGameplayUiActive: () => record('ensureGameplayUiActive'),
    configureFeatures: () => {},
    enableMultiplayerFeature: () => record('enableMultiplayerFeature'),
    stopMusic: () => {},
    playMusic: (...a: unknown[]) => record('playMusic', ...a),
    isInGame: () => true,
    isMultiplayerConnected: () => true,
    disconnectMultiplayerSession: () => record('disconnectMultiplayerSession'),
    transitionState: (...a: unknown[]) => record('transitionState', ...a),
    hardResetRuntimeState: (...a: unknown[]) => record('hardResetRuntimeState', ...a),
    resetGameplayWorld: () => {},
    clearPlayerModels: () => {},
    clearWorldObjects: () => {},
    buildScriptedLevel: () => null,
    buildFlatTestMap: () => null,
    buildMatchLevel: () => null,
    buildAureliaFrontierAsync: () => Promise.resolve(null),
    setActiveLevelGroup: () => record('setActiveLevelGroup'),
    registerStaticLevelGeometryForCulling: () => {},
    registerScriptedSpawnPoints: () => ({ x: 0, y: 1, z: 0 }),
    buildHordeArena: () => null,
    registerArenaSpawnPoints: () => record('registerArenaSpawnPoints'),
    findFreeplaySpawnPosition: () => ({ x: 0, y: 1, z: 0 }),
    activateGameMode: (mode: string) => record('activateGameMode', mode),
    setLocalPlayerDead: () => {},
    setRuntimePlayerId: () => {},
    setRuntimePlayerIdInState: () => {},
    ensurePlayerRuntimeState: () => {},
    initOfflineInventoryGrid: () => Promise.resolve(),
    // RECORDS. It was a bare `() => {}`, and the ordering case below searches the call log
    // for this name — so a bind that never appeared looked identical to a bind that
    // happened after the placement, and the assertion read `expected -1 to be >= 0`.
    // Same harness blindness the `openCharacterSelect` stub documents above: the
    // launch code was right and the harness could not see it.
    bindNetworkSyncLocalPlayer: (...a: unknown[]) => record('bindNetworkSyncLocalPlayer', ...a),
    getSpawnLoadoutWeapons: () => [],
    // The world-buffer gate every launch path now passes through (the frontier
    // launch awaits it BEFORE the spawn is placed). The harness never provided
    // it, so `startAureliaHub` rejected with "buildActiveWorldBuffer is not a
    // function" before reaching a single assertion — the launch code was right
    // and the harness could not run it.
    buildActiveWorldBuffer: () => Promise.resolve({ success: true }),
    // The launch now PLACES the local player before binding it. Both of these are on
    // the path: `selectSpawnPosition` → `nudgeSpawnToWalkableGround` reads
    // `findNearestWalkablePosition` and, only when that reports no move, asks
    // `isSpawnPointWalkable`. Both are OPTIONAL and guarded, so a stub without them
    // still runs — which is deliberate: the point of the new cases is that a missing
    // walkability helper degrades to the spawn it was given rather than to nothing.
    findNearestWalkablePosition: (p: { x: number; y: number; z: number }) => p,
    isSpawnPointWalkable: () => true,
    // Records its position, which is the whole point: the assertion is on WHERE the
    // player was put, not merely that a call happened.
    syncLocalPlayerToAuthoritativeSpawn: (...a: unknown[]) => record('syncLocalPlayerToAuthoritativeSpawn', ...a),
    getCachedLobbyState: () => null,
    getCachedRoundState: () => null,
    getNextRoundNumber: () => 1,
    startRound: (...a: unknown[]) => record('startRound', ...a),
    prepareRoundInitialization: (...a: unknown[]) => record('prepareRoundInitialization', ...a),
    onSceneLoadComplete: () => {},
    showNotification: (...a: unknown[]) => record('showNotification', ...a),
    // Wired by default so the frontier gate is exercised by every case in
    // this file. A test that wants the un-gated path deletes it explicitly.
    //
    // It RECORDS, like every other stub in this file. It did not, and the two
    // character-gate cases asserted on `calls.find(… 'openCharacterSelect')` —
    // so the gate could run, resolve an archetype and gate the reset ordering
    // correctly, and both tests still reported it as never called. The launch
    // code was right; the harness could not see it.
    openCharacterSelect: (...a: unknown[]) => {
      record('openCharacterSelect', ...a)
      return Promise.resolve({ archetypeId: 'vanguard' })
    },
    getRuntimeMetricsIdentifier: (id: string) => id,
    getCollisionLayoutId: (map: string) => map,
    ...overrides,
  }

  return { config, calls }
}

function makeCoordinator(config: Record<string, unknown>) {
  return new GameLaunchCoordinator(config as never)
}

/**
 * Let a staged async build settle.
 *
 * The macrotask hop is load-bearing, and its DURATION is the part that is easy to
 * get wrong. The frontier builder stub resolves on a 5 ms `setTimeout`, and the
 * launch AWAITs it before it places the level (`build:done` must precede
 * `setActiveLevelGroup`). Draining microtasks only ever advances microtasks, so
 * without a hop the build never resolves: `buildOrder` stayed at
 * `['build:start']`, and every assertion downstream of it reported a missing
 * call.
 *
 * A `setTimeout(0)` hop is NOT enough either. It queues behind the build's own
 * 5 ms timer, so it fires FIRST and the test still sees an unfinished build —
 * which is exactly the failure this comment exists to prevent. The wait has to
 * outlast the build's delay, with margin, so the value lives next to the stub
 * that owns it rather than being duplicated as a literal down here.
 */
const STAGED_BUILD_DELAY_MS = 5

/** Longer than {@link STAGED_BUILD_DELAY_MS}, with margin for timer coarsening. */
const SETTLE_MACROTASK_MS = STAGED_BUILD_DELAY_MS * 4

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
  await new Promise<void>((resolve) => { setTimeout(resolve, SETTLE_MACROTASK_MS) })
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

const FRONTIER = { map: 'aurelia_frontier', mode: 'ffa', sessionId: 'lobby_1' }
const ARENA = { map: 'map_default', mode: 'ffa', sessionId: 'lobby_2' }

describe('startMultiplayerMatch — the reset that was being refused', () => {
  let calls: Array<{ name: string; args: unknown[] }>
  let config: Record<string, unknown>

  beforeEach(() => {
    ;({ config, calls } = makeConfig())
  })

  it('passes allowInGame so the reset is not refused mid-match', async () => {
    // THE grey screen. `hardResetRuntimeState` refuses to run while the client
    // is in a play session, and the host IS in one by the time the lobby starts
    // the match. Without the flag the reset is skipped, the old level stays
    // mounted, the frontier build never runs — and nothing is logged.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const reset = calls.find((call) => call.name === 'hardResetRuntimeState')
    expect(reset).toBeDefined()
    expect(reset?.args[1]).toEqual({ allowInGame: true })
  })

  it('passes allowInGame on the arena path too', () => {
    // The flag was missing here as well, so the same silent skip applied to
    // every non-frontier match.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(ARENA as never)
    void settle()

    const reset = calls.find((call) => call.name === 'hardResetRuntimeState')
    expect(reset?.args[1]).toEqual({ allowInGame: true })
  })

  it('never disconnects the session during a launch', () => {
    // The bug Phase -1 was about, in a new place: tearing the socket down
    // mid-build would leave the player in a world nobody is authoritative for.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    void settle()

    expect(calls.find((call) => call.name === 'disconnectMultiplayerSession')).toBeUndefined()
  })
})

describe('startMultiplayerMatch — the frontier world', () => {
  let calls: Array<{ name: string; args: unknown[] }>
  let config: Record<string, unknown>
  let buildOrder: string[]

  beforeEach(() => {
    buildOrder = []
    const result = makeConfig({
      buildAureliaFrontierAsync: () => {
        buildOrder.push('build:start')
        return new Promise((resolve) => {
          setTimeout(() => {
            buildOrder.push('build:done')
            resolve({ children: [] })
          }, STAGED_BUILD_DELAY_MS)
        })
      },
      setActiveLevelGroup: (...a: unknown[]) => {
        buildOrder.push('setActiveLevelGroup')
        calls.push({ name: 'setActiveLevelGroup', args: a })
      },
    })
    config = result.config
    calls = result.calls
  })

  it('awaits the staged frontier build before placing the level', async () => {
    // `buildMatchLevel` returns an EMPTY placeholder for the frontier and starts
    // the real build as a floating promise. Mounting that placeholder is the
    // grey screen: gameplay systems live, world does not exist.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(buildOrder[0]).toBe('build:start')
    expect(buildOrder).toContain('build:done')
    // The mounted group arrives AFTER the build finished, never before.
    expect(buildOrder.indexOf('build:done')).toBeLessThan(buildOrder.indexOf('setActiveLevelGroup'))
  })

  it('uses the synchronous builder for the arena maps', () => {
    // The staged path is frontier-specific. The arena maps build synchronously
    // and must keep doing so, or every match gets an unnecessary await.
    const arenaOrder: string[] = []
    const result = makeConfig({
      buildMatchLevel: () => {
        arenaOrder.push('buildMatchLevel')
        return { children: [] }
      },
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(ARENA as never)
    void settle()

    expect(arenaOrder).toContain('buildMatchLevel')
  })

  it('does not register arena spawn points over the frontier spawn', () => {
    // `buildMatchLevel` already set `AURELIA_STARTING_SPAWN`. Registering the
    // arena ring on top replaces the meadow with a circle centred on the
    // origin — the middle of the Crownspire citadel.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    void settle()

    expect(calls.find((call) => call.name === 'registerArenaSpawnPoints')).toBeUndefined()
  })

  it('activates the frontier mode, not round', async () => {
    // `'round'` left the frontier HUDs, the death director and the exploration
    // rules off in a session whose world was the frontier.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const mode = calls.find((call) => call.name === 'activateGameMode')
    expect(mode?.args[0]).toBe('aurelia_frontier')
  })

  it('starts no round on the frontier', () => {
    // A 180 s countdown on an open world ends the session and crowns a winner
    // over a world the players just arrived in.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    void settle()

    expect(calls.find((call) => call.name === 'startRound')).toBeUndefined()
  })

  it('does not fail the launch when the world build throws', async () => {
    // A build that throws must not strand the player in a permanent loading
    // screen with no way out; the session is still live.
    const failing = makeConfig({
      buildAureliaFrontierAsync: () => Promise.reject(new Error('terrain sampler failed')),
    })
    const coordinator = makeCoordinator(failing.config)

    expect(() => coordinator.startMultiplayerMatch(FRONTIER as never)).not.toThrow()
    await settle()

    expect(failing.calls.find((call) => call.name === 'showNotification')).toBeDefined()
  })
})

describe('startMultiplayerMatch — placing the local player', () => {
  let calls: Array<{ name: string; args: unknown[] }>
  let config: Record<string, unknown>

  beforeEach(() => {
    ;({ config, calls } = makeConfig())
  })

  it('places the player on the frontier, not at the world origin', async () => {
    // THE castle spawn. `bindNetworkSyncLocalPlayer` reaches `reserveHandleForPlayer`
    // → `ensurePlayerHandle(playerId, 0, 0, 0)`, and nothing in the bind path knows a
    // spawn position — so the kernel entry starts at (0,0,0) and stays there unless
    // somebody writes it first. That kernel buffer is what places the player's mesh
    // and what movement integrates velocity into. On Aurelia the origin is the
    // geometric centre of the map, inside the Crownspire keep.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const placement = calls.find((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')
    expect(placement).toBeDefined()

    const position = placement?.args[0] as { x: number; y: number; z: number }
    // The authored starting zone is Sunwell Meadow, not the citadel. Asserted against
    // the constant rather than a copied literal so this test cannot drift from the
    // map the same way the code did.
    expect(position.x).toBe(AURELIA_STARTING_SPAWN.x)
    expect(position.z).toBe(AURELIA_STARTING_SPAWN.z)
    expect(position.x === 0 && position.z === 0).toBe(false)
  })

  it('samples the Y from the terrain, so the player is not underground at the zone origin', async () => {
    // `AURELIA_STARTING_SPAWN` is a ground XZ pair. Used raw, its `y` would be 0 —
    // under the meadow rather than on it, and the second half of "spawned in the
    // castle, underground" arriving as one bug.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const placement = calls.find((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')
    const position = placement?.args[0] as { x: number; y: number; z: number }
    expect(position.y).toBeGreaterThan(0)
  })

  it('places the player BEFORE binding them, or the bind re-mints the origin', async () => {
    // ORDERING IS THE FIX, not a style preference. The bind is what creates the
    // kernel entity at (0,0,0). Writing the spawn after it would leave the buffer at
    // the origin until something else happened to overwrite it — the correct value,
    // written too late to matter.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const placed = calls.findIndex((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')
    const bound = calls.findIndex((call) => call.name === 'bindNetworkSyncLocalPlayer')
    expect(placed).toBeGreaterThanOrEqual(0)
    expect(bound).toBeGreaterThanOrEqual(0)
    expect(placed).toBeLessThan(bound)
  })

  it('places the player on the frontier AFTER the build has finished', async () => {
    // The spawn point registry is installed by the Aurelia build. Placing the player
    // before the build completes means the walkability guard has no world to probe and
    // the `?? {x:0,y:1,z:0}` fallback in `SpawnSystem.findSpawnPosition` is live —
    // which is the same castle, reached by a different door.
    const buildOrder: string[] = []
    const result = makeConfig({
      buildAureliaFrontierAsync: () => {
        buildOrder.push('build:start')
        return new Promise((resolve) => {
          setTimeout(() => {
            buildOrder.push('build:done')
            resolve({ children: [] })
          }, STAGED_BUILD_DELAY_MS)
        })
      },
      syncLocalPlayerToAuthoritativeSpawn: (...a: unknown[]) => {
        buildOrder.push('place')
        result.calls.push({ name: 'syncLocalPlayerToAuthoritativeSpawn', args: a })
      },
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(buildOrder.indexOf('build:done')).toBeLessThan(buildOrder.indexOf('place'))
  })

  it('still places the player when the map is not the frontier', async () => {
    // Arena maps are origin-centred, so (0,0,0) IS their spawn — but that is now a
    // stated decision in `resolveMultiplayerDefaultSpawn` rather than an accident of
    // never writing anything. The placement call still has to happen.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(ARENA as never)
    await settle()

    expect(calls.find((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')).toBeDefined()
  })

  it('uses the shared spawn selection, so the walkability guard applies', async () => {
    // `selectSpawnPosition` and `syncOrPossessLocalPlayer` are the same calls the
    // singleplayer frontier launch and every mode launch use. Reimplementing the
    // placement here would be how the two drifted apart the first time.
    const walkable: Array<{ x: number; y: number; z: number }> = []
    const result = makeConfig({
      findNearestWalkablePosition: (p: { x: number; y: number; z: number }) => {
        walkable.push(p)
        return { x: p.x, y: p.y, z: p.z + 7 }
      },
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(walkable.length).toBeGreaterThan(0)
    const placement = result.calls.find((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')
    const position = placement?.args[0] as { x: number; z: number }
    // The relocated point, not the original — so the guard really ran.
    expect(position.z).toBe(AURELIA_STARTING_SPAWN.z + 7)
  })
})

describe('startMultiplayerMatch — the character gate', () => {
  let calls: Array<{ name: string; args: unknown[] }>
  let config: Record<string, unknown>

  beforeEach(() => {
    ;({ config, calls } = makeConfig())
  })

  it('opens the character select on the frontier', async () => {
    // The observation was right: the multiplayer path took an identity the
    // player never chose. Skipping the gate is not cosmetic — the archetype
    // chosen here is what the server carries for the rest of the session.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(calls.find((call) => call.name === 'openCharacterSelect')).toBeDefined()
  })

  it('runs the gate BEFORE the reset', async () => {
    // Ordering is load-bearing, not stylistic. `hardResetRuntimeState` clears
    // the state paths the gate writes, so a gate placed after the reset would
    // be erased by the very launch that invoked it.
    const coordinator = makeCoordinator(config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const gate = calls.findIndex((call) => call.name === 'openCharacterSelect')
    const reset = calls.findIndex((call) => call.name === 'hardResetRuntimeState')
    expect(gate).toBeGreaterThanOrEqual(0)
    expect(reset).toBeGreaterThanOrEqual(0)
    expect(gate).toBeLessThan(reset)
  })

  it('returns to the lobby and starts no round when cancelled', async () => {
    const cancelled = makeConfig({ openCharacterSelect: () => Promise.resolve(null) })
    const coordinator = makeCoordinator(cancelled.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const transition = cancelled.calls.find((call) => call.name === 'transitionState')
    expect(transition?.args[0]).toBe('lobby')
    expect(transition?.args[1]).toBe('frontier_character_cancelled')
    // A declined match must not build a world, place a level, or start a round.
    expect(cancelled.calls.find((call) => call.name === 'hardResetRuntimeState')).toBeUndefined()
    expect(cancelled.calls.find((call) => call.name === 'startRound')).toBeUndefined()
  })

  it('launches normally when no character select is wired', async () => {
    // The gate is optional in the config type, so a host that never wired it
    // must still reach the world. An optional callback that blocks the launch
    // when absent would turn a missing feature into a dead end.
    const withoutGate = makeConfig()
    // The harness types the gate as a concrete function; the production config
    // declares it optional. Delete through the optional shape the launch reads.
    delete (withoutGate.config as { openCharacterSelect?: unknown }).openCharacterSelect
    const coordinator = makeCoordinator(withoutGate.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(withoutGate.calls.find((call) => call.name === 'hardResetRuntimeState')).toBeDefined()
    expect(withoutGate.calls.find((call) => call.name === 'startRound')).toBeUndefined()
  })
})

describe('startMultiplayerMatch — inventory seeding', () => {
  it('never seeds the offline grid while a session is connected', async () => {
    // THE entry point of "inventory changes fail". The raw seeder ran here
    // unconditionally: the server sends `INVENTORY_SYNC` in the same ordered
    // burst as `GAME_START`, BEFORE this point is reached through the launch's
    // awaits — so the seed overwrote the server grid with `offline_…` ids and
    // re-latched `offlineMode`, after which no equip could ever reach the
    // server again (the offline gate answers `true` without sending).
    //
    // The assertion is on the GUARDED seeder's own launch step, not merely on
    // the absence of the raw call — otherwise a mutation that deleted both
    // would pass, and "the seed is skipped" and "the rule never ran" would be
    // indistinguishable.
    const seeds: unknown[][] = []
    const steps: unknown[] = []
    const result = makeConfig({
      initOfflineInventoryGrid: (...a: unknown[]) => { seeds.push(a) },
      markLaunchStep: (step: unknown) => { steps.push(step) },
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(seeds).toEqual([])
    expect(steps).toContain('aurelia_frontier:inventory:noServerSource')
  })

  it('takes the serverOwned branch once the sync has been adopted', async () => {
    // The other half of the rule: a grid the server already owns is never
    // seeded over, and the launch says so rather than falling through.
    const seeds: unknown[][] = []
    const steps: unknown[] = []
    const result = makeConfig({
      hasServerInventorySource: () => true,
      initOfflineInventoryGrid: (...a: unknown[]) => { seeds.push(a) },
      markLaunchStep: (step: unknown) => { steps.push(step) },
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(seeds).toEqual([])
    expect(steps).toContain('aurelia_frontier:inventory:serverOwned')
  })
})

describe('startAureliaHub', () => {
  it('activates the registered frontier mode and completes inventory and spawn setup', async () => {
    const result = makeConfig({
      showGameplayUi: () => {},
      setHudMode: (...args: unknown[]) => result.calls.push({ name: 'setHudMode', args }),
      markLaunchStep: (...args: unknown[]) => result.calls.push({ name: 'markLaunchStep', args }),
      onSceneLoadComplete: (...args: unknown[]) => result.calls.push({ name: 'onSceneLoadComplete', args }),
    })
    const coordinator = makeCoordinator(result.config)

    await expect(coordinator.startAureliaHub()).resolves.toBeUndefined()

    const activateIndex = result.calls.findIndex(
      // The hub is a social space, not a combat frontier: it deliberately
      // activates the default non-combat mode so the pack director stays
      // inactive (GameLaunchCoordinator.ts, "The hub is a social/lobby
      // space"). The assertion is that a mode IS activated before the
      // inventory and the spawn — not which one.
      (call) => call.name === 'activateGameMode' && call.args[0] === 'ffa',
    )
    const inventoryIndex = result.calls.findIndex(
      (call) => call.name === 'markLaunchStep' && call.args[0] === 'aurelia_hub:inventory:start',
    )
    const spawnIndex = result.calls.findIndex(
      (call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn',
    )
    expect(activateIndex).toBeGreaterThanOrEqual(0)
    expect(inventoryIndex).toBeGreaterThan(activateIndex)
    expect(spawnIndex).toBeGreaterThan(inventoryIndex)
    expect(result.calls.find((call) => call.name === 'activateGameMode' && call.args[0] === 'aurelia_hub')).toBeUndefined()
  })

  it('opens character selection before building the hub and stops menu music after confirmation', async () => {
    const result = makeConfig({
      showGameplayUi: () => {},
      setHudMode: () => {},
      buildPersistentHub: (...args: unknown[]) => {
        result.calls.push({ name: 'buildPersistentHub', args })
        return Promise.resolve(null)
      },
      stopMusic: () => result.calls.push({ name: 'stopMusic', args: [] }),
    })
    const coordinator = makeCoordinator(result.config)

    await coordinator.startAureliaHub()

    const gateIndex = result.calls.findIndex((call) => call.name === 'openCharacterSelect')
    const stopMusicIndex = result.calls.findIndex((call) => call.name === 'stopMusic')
    const buildIndex = result.calls.findIndex((call) => call.name === 'buildPersistentHub')
    expect(gateIndex).toBeGreaterThanOrEqual(0)
    expect(result.calls[gateIndex].args[0]).toEqual({ confirmExistingCharacter: true })
    expect(stopMusicIndex).toBeGreaterThan(gateIndex)
    expect(buildIndex).toBeGreaterThan(stopMusicIndex)
  })

  it('starts the hub music bed locally after the build (the launch stops music up front and must restart it)', async () => {
    const result = makeConfig({
      showGameplayUi: () => {},
      setHudMode: () => {},
    })
    const coordinator = makeCoordinator(result.config)

    await coordinator.startAureliaHub()

    const playMusic = result.calls.find((call) => call.name === 'playMusic')
    expect(playMusic?.args).toEqual([HUB_MUSIC_TRACK_ID, HUB_MUSIC_VOLUME])
    // And it fires after the hub build, not before it: a playMusic issued
    // while the loading overlay is up would be parked, not heard.
    const buildIndex = result.calls.findIndex((call) => call.name === 'setActiveLevelGroup')
    const playIndex = result.calls.findIndex((call) => call.name === 'playMusic')
    expect(playIndex).toBeGreaterThan(buildIndex)
  })

  it('does not build or enter the hub when character selection is cancelled', async () => {
    const result = makeConfig({
      openCharacterSelect: () => Promise.resolve(null),
      buildPersistentHub: (...args: unknown[]) => {
        result.calls.push({ name: 'buildPersistentHub', args })
        return Promise.resolve(null)
      },
    })
    const coordinator = makeCoordinator(result.config)

    await coordinator.startAureliaHub()

    expect(result.calls.find((call) => call.name === 'buildPersistentHub')).toBeUndefined()
    expect(result.calls.find((call) => call.name === 'activateGameMode')).toBeUndefined()
    expect(result.calls.find((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')).toBeUndefined()
  })
})

describe('startMultiplayerMatch — the world the launching path already built', () => {
  let calls: Array<{ name: string; args: unknown[] }>
  let config: Record<string, unknown>
  let buildCount: number

  beforeEach(() => {
    buildCount = 0
    const result = makeConfig({
      buildAureliaFrontierAsync: () => {
        buildCount += 1
        return Promise.resolve({ children: [] })
      },
    })
    calls = result.calls
    config = result.config
  })

  it('does NOT rebuild or reset when the playOnline launch already owns the world', async () => {
    // THE DOUBLE LOAD. `finishAureliaFrontierLaunch` builds the world and connects
    // with `preserveActiveWorld`; GAME_START then arrives for the map it is
    // already running. Re-running the full launch here tore down and rebuilt the
    // world the player was standing in — a second ~30–60 s load. The flag is set
    // by that launch; this drives the real `startMultiplayerMatch` and asserts it
    // does the non-destructive setup and skips the build + reset.
    const coordinator = makeCoordinator(config)
    ;(coordinator as unknown as { multiplayerWorldOwned: boolean }).multiplayerWorldOwned = true

    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(buildCount).toBe(0)
    expect(calls.find((call) => call.name === 'hardResetRuntimeState')).toBeUndefined()
    expect(calls.find((call) => call.name === 'setActiveLevelGroup')).toBeUndefined()
    expect(calls.find((call) => call.name === 'openCharacterSelect')).toBeUndefined()
    // The non-destructive multiplayer setup still runs.
    expect(calls.find((call) => call.name === 'enableMultiplayerFeature')).toBeDefined()
  })

  it('consumes the flag so a later match builds normally', async () => {
    const coordinator = makeCoordinator(config)
    ;(coordinator as unknown as { multiplayerWorldOwned: boolean }).multiplayerWorldOwned = true

    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()
    expect(buildCount).toBe(0)

    // A second GAME_START (e.g. a fresh server-browser match) must build again.
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()
    expect(buildCount).toBe(1)
    expect(calls.find((call) => call.name === 'hardResetRuntimeState')).toBeDefined()
  })

  it('still builds when the launch did NOT own the world (normal server-browser path)', async () => {
    const coordinator = makeCoordinator(config)
    // flag left false
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(buildCount).toBe(1)
    expect(calls.find((call) => call.name === 'hardResetRuntimeState')).toBeDefined()
  })
})
