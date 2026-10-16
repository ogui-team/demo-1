import * as engineIndex from '../../client/src/engine/index'

describe('engine public index', () => {
  it('exposes engine domain symbols through the main engine barrel', () => {
    expect(typeof engineIndex.HUDSystem).toBe('function')
    expect(typeof engineIndex.MenuIdentitySystem).toBe('function')
    expect(typeof engineIndex.MultiplayerClient).toBe('function')
    expect(typeof engineIndex.CollisionAuthoritySystem).toBe('function')
  })

  it('does NOT pretend the foundation StateManager is part of this barrel', () => {
    // This used to assert `expect(typeof engineIndex.StateManager).toBe('function')`,
    // which could never pass: `StateManager` lives in
    // 4-runtime/runtime/foundation/state/StateManager.ts and NO root barrel
    // re-exports it. All eight export lines of client/src/index.ts were checked
    // — `0-foundation/foundation/index.ts` ships EngineGlobals, EventBus,
    // TeardownRegistry and Utils, and the state barrel is never reached.
    //
    // Asserted as an ABSENCE rather than deleted, because the asymmetry is the
    // thing worth pinning: `StateManager` is a real class used everywhere in
    // the runtime, so its absence from the public barrel is a plausible
    // oversight that someone will otherwise "fix" by assuming it was there.
    expect(engineIndex).not.toHaveProperty('StateManager')
  })
})
