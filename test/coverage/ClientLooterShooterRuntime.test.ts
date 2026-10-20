import { LOOTER_CONFIG } from '../../client/src/games/looter_shooter/config'
import { LooterFreeplayMode } from '../../client/src/games/looter_shooter/LooterGameMode'

describe('client looter shooter runtime', () => {
  it('exports a valid game config', () => {
    expect(LOOTER_CONFIG.gameName).toBe('My Looter Shooter')
    expect(typeof LOOTER_CONFIG.onEngineReady).toBe('function')
    expect(LOOTER_CONFIG.defaultGameMode).toBe('looter_freeplay')
    LOOTER_CONFIG.onEngineReady()
  })

  it('runs looter freeplay mode lifecycle methods', () => {
    const mode = new LooterFreeplayMode()
    const loadout = mode.getSpawnLoadout('player1')
    expect(loadout.weapons).toContain('shotgun')
    expect(loadout.weapons).toContain('pistol')
    expect(loadout.maxHealth).toBe(150)

    const ctx = {
      broadcastEvent: vi.fn(),
      getPlayers: () => [{ id: 'p1' }],
      spawnPlayer: vi.fn(),
    }

    mode.onStart(ctx as any)
    expect(ctx.broadcastEvent).toHaveBeenCalledWith('match_start', { mode: 'looter_freeplay' })

    mode.onPlayerJoin(ctx as any, 'p2')
    expect(ctx.spawnPlayer).toHaveBeenCalledWith('p2')

    mode.onPlayerDeath(ctx as any, 'p3')
    expect(ctx.spawnPlayer).toHaveBeenCalledWith('p3')
  })
})
