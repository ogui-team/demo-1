/**
 * Spelling aliases in the kernel SystemRegistry.
 *
 * Two doors register into the one storage container: phase loops under short
 * ids (`health`) and the corridor manifest under `System`-suffixed ids
 * (`healthSystem`). Before aliasing, a lookup under the "wrong" spelling
 * missed silently — the bootstrap health probe tried three spellings to find
 * one system. Registration now writes alias entries for every variant
 * (bare, suffixed, PascalCase), so any spelling resolves to the canonical
 * instance whichever door registered it.
 *
 * Invariants pinned here:
 *   - all spellings resolve to the same instance, via BOTH doors
 *     (registerSystem lifecycle path and upsertSystem façade path);
 *   - aliases never appear in listings/counts (registrationOrder-based);
 *   - alias removal never disposes; canonical removal disposes exactly once
 *     and drops every alias;
 *   - a canonical entry is never clobbered by another door's alias write;
 *   - initialize() runs once per canonical registration, never per alias.
 */
import { SystemRegistry } from '../../client/src/1-kernel/kernel/SystemRegistry'

function fakeSystem() {
  return { initialize: vi.fn(), dispose: vi.fn() }
}

describe('SystemRegistry spelling aliases', () => {
  let registry: SystemRegistry

  beforeEach(() => {
    registry = new SystemRegistry()
  })

  it('resolves every spelling after a corridor-style registration', () => {
    const health = fakeSystem()
    registry.registerSystem('healthSystem', health, { scope: 'kernel' })
    expect(registry.getSystem('healthSystem')).toBe(health)
    expect(registry.getSystem('health')).toBe(health)
    expect(registry.getSystem('HealthSystem')).toBe(health)
    expect(registry.getSystem('Health')).toBe(health)
    expect(registry.hasSystem('health')).toBe(true)
  })

  it('resolves every spelling after a phase-style (short id) registration', () => {
    const health = fakeSystem()
    registry.registerSystem('health', health, 'phase3')
    expect(registry.getSystem('health')).toBe(health)
    expect(registry.getSystem('healthSystem')).toBe(health)
    expect(registry.getSystem('HealthSystem')).toBe(health)
  })

  it('resolves aliases written through the silent upsert door (façade path)', () => {
    const goblin = fakeSystem()
    registry.upsertSystem('goblinSystem', goblin, { scope: 'kernel' })
    expect(registry.getSystem('goblin')).toBe(goblin)
    expect(registry.getSystem('GoblinSystem')).toBe(goblin)
  })

  it('keeps listings and counts canonical-only (no alias rows)', () => {
    registry.registerSystem('healthSystem', fakeSystem(), { scope: 'kernel' })
    registry.registerSystem('physics', fakeSystem(), 'phase3')
    expect(registry.getSystemIds()).toEqual(['healthSystem', 'physics'])
    expect(registry.listSystems().map((entry) => entry.id)).toEqual(['healthSystem', 'physics'])
    const diagnostics = registry.getDiagnostics() as { totalSystems: number }
    expect(diagnostics.totalSystems).toBe(2)
  })

  it('initializes once per canonical registration, never per alias', () => {
    const health = fakeSystem()
    registry.registerSystem('healthSystem', health, { scope: 'kernel' })
    expect(health.initialize).toHaveBeenCalledTimes(1)
    // Second door, same instance, other spelling: alias slot resolves already;
    // a canonical re-registration under the alias spelling must not re-init
    // through the alias path (it is refused as occupied, by design).
    registry.registerSystem('health', health, 'phase3')
    expect(health.initialize).toHaveBeenCalledTimes(1)
    expect(registry.getSystem('health')).toBe(health)
  })

  it('removing by alias spelling removes only the alias (system survives)', () => {
    const health = fakeSystem()
    registry.registerSystem('healthSystem', health, { scope: 'kernel' })
    registry.removeSystem('health')
    expect(health.dispose).not.toHaveBeenCalled()
    expect(registry.getSystem('healthSystem')).toBe(health)
    expect(registry.getSystem('health')).toBeNull()
  })

  it('removing the canonical disposes once and drops every alias', () => {
    const health = fakeSystem()
    registry.registerSystem('healthSystem', health, { scope: 'kernel' })
    registry.removeSystem('healthSystem')
    expect(health.dispose).toHaveBeenCalledTimes(1)
    expect(registry.getSystem('health')).toBeNull()
    expect(registry.getSystem('HealthSystem')).toBeNull()
    expect(registry.hasSystem('health')).toBe(false)
  })

  it('removePhaseSystems drops phase aliases with their canonical', () => {
    const physics = fakeSystem()
    registry.registerSystem('physics', physics, 'phase3')
    expect(registry.getSystem('physicsSystem')).toBe(physics)
    registry.removePhase('phase3')
    expect(physics.dispose).toHaveBeenCalledTimes(1)
    expect(registry.getSystem('physicsSystem')).toBeNull()
    expect(registry.getSystem('physics')).toBeNull()
  })

  it('force-replacement re-points aliases at the new instance and disposes the old once', () => {
    const first = fakeSystem()
    const second = fakeSystem()
    registry.registerSystem('barSystem', first, { scope: 'kernel' })
    registry.registerSystem('barSystem', second, { scope: 'kernel', force: true })
    expect(first.dispose).toHaveBeenCalledTimes(1)
    expect(registry.getSystem('bar')).toBe(second)
    expect(registry.getSystem('BarSystem')).toBe(second)
  })

  it('a canonical registration replaces an alias slot (different instance; each door keeps its spelling)', () => {
    const a = fakeSystem()
    const b = fakeSystem()
    registry.registerSystem('fooSystem', a, { scope: 'kernel' })
    // 'foo' is now an alias slot -> A. Registering a DIFFERENT instance
    // canonically under 'foo' must succeed — an alias never blocks a door.
    // (It used to be refused as a duplicate, silently keeping the alias
    // target where callers then read the corridor instance.)
    registry.registerSystem('foo', b, 'phase3')
    expect(b.initialize).toHaveBeenCalledTimes(1)
    expect(registry.getSystem('foo')).toBe(b)
    expect(registry.getSystem('fooSystem')).toBe(a)
    expect(a.dispose).not.toHaveBeenCalled()
  })

  it('dual-door registration of different instances: phase teardown drops only the phase instance', () => {
    const phaseInstance = fakeSystem()
    const corridorInstance = fakeSystem()
    registry.registerSystem('health', phaseInstance, 'phase3')
    registry.registerSystem('healthSystem', corridorInstance, { scope: 'kernel' })
    expect(registry.getSystem('health')).toBe(phaseInstance)
    expect(registry.getSystem('healthSystem')).toBe(corridorInstance)
    registry.removePhase('phase3')
    expect(phaseInstance.dispose).toHaveBeenCalledTimes(1)
    expect(corridorInstance.dispose).not.toHaveBeenCalled()
    expect(registry.getSystem('healthSystem')).toBe(corridorInstance)
    expect(registry.getSystem('health')).toBeNull()
  })

  it('dual-door registration of the SAME instance is a no-op at the alias slot (one owner)', () => {
    const health = fakeSystem()
    registry.registerSystem('health', health, 'phase3')
    registry.registerSystem('healthSystem', health, { scope: 'kernel' })
    // No second initialize, no second canonical: the alias resolves, the
    // canonical (phase) door owns scope and disposal.
    expect(health.initialize).toHaveBeenCalledTimes(1)
    expect(registry.getSystem('healthSystem')).toBe(health)
    registry.removePhase('phase3')
    expect(health.dispose).toHaveBeenCalledTimes(1)
    expect(registry.getSystem('healthSystem')).toBeNull()
  })

  it('unregister via an alias spelling leaves the canonical system registered', () => {
    const qux = fakeSystem()
    registry.upsertSystem('quxSystem', qux, { scope: 'kernel' })
    expect(registry.unregister('qux')).toBe(true)
    expect(registry.getSystem('quxSystem')).toBe(qux)
    expect(registry.getSystem('qux')).toBeNull()
    expect(qux.dispose).not.toHaveBeenCalled()
  })
})
