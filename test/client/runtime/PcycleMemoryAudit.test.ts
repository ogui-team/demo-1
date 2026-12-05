// Audit A.7 — Memory / disposal across editor↔play P-cycles.
//
// Pins TeardownRegistry (the teardown single source of truth) and FrameArena
// (the frame allocator) so listener/node/texture accumulation across P-cycles
// cannot silently regress. Where the doctrine names behaviour that does not
// exist yet (nested FrameArena commit/rollback, localStorage quota surfacing,
// stored-preference schema migration), the gap is reported in the findings
// rather than invented here.

import { describe, expect, it, vi } from 'vitest'
import { TeardownRegistry } from '../../../client/src/0-foundation/foundation/TeardownRegistry'
import { FrameArena } from '../../../client/src/0-foundation/memory/FrameArena'

describe('TeardownRegistry across a simulated P-cycle', () => {
  it('size returns to 0 after a full teardown (no accumulation across cycles)', () => {
    const registry = new TeardownRegistry()
    const a = vi.fn()
    const b = vi.fn(() => {
      throw new Error('target b blows up')
    })
    const c = vi.fn()

    registry.register(a)
    registry.register(b)
    registry.register(c)
    expect(registry.size).toBe(3)

    registry.dispose()

    expect(registry.size).toBe(0)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)
    expect(c).toHaveBeenCalledTimes(1)
  })

  it('a second dispose() is a safe no-op (no double-dispose, no re-execution)', () => {
    const registry = new TeardownRegistry()
    const a = vi.fn()
    registry.register(a)

    registry.dispose()
    expect(registry.size).toBe(0)
    expect(a).toHaveBeenCalledTimes(1)

    registry.dispose()
    expect(registry.size).toBe(0)
    expect(a).toHaveBeenCalledTimes(1)
  })

  it('register() after dispose executes immediately and registers nothing (size stays 0)', () => {
    const registry = new TeardownRegistry()
    registry.dispose()

    const target = vi.fn()
    const unregister = registry.register(target)

    expect(target).toHaveBeenCalledTimes(1)
    expect(registry.size).toBe(0)
    expect(typeof unregister).toBe('function')
    unregister()
    expect(registry.size).toBe(0)
  })

  it('a throwing target is swallowed but does not stop the other targets, and the registry still empties', () => {
    const registry = new TeardownRegistry()
    const a = vi.fn()
    const boom = vi.fn(() => {
      throw new Error('kaboom')
    })
    const c = vi.fn()

    registry.register(a)
    registry.register(boom)
    registry.register(c)

    expect(() => registry.dispose()).not.toThrow()
    expect(registry.size).toBe(0)
    expect(a).toHaveBeenCalledTimes(1)
    expect(boom).toHaveBeenCalledTimes(1)
    expect(c).toHaveBeenCalledTimes(1)
  })

  it('simulated editor→play→editor cycle leaves no registered targets behind', () => {
    const registry = new TeardownRegistry()

    // Editor phase: register listeners / nodes / textures.
    const editorDispose = registry.register(vi.fn() as never)
    const playDispose = registry.register(vi.fn() as never)
    expect(registry.size).toBe(2)

    // Teardown the editor session.
    editorDispose()
    expect(registry.size).toBe(1)

    // Play phase: register runtime resources.
    registry.register(vi.fn() as never)
    registry.register(vi.fn() as never)
    expect(registry.size).toBe(3)

    // Full P-cycle teardown.
    registry.dispose()
    expect(registry.size).toBe(0)
    playDispose() // already-disposed unregister is a safe no-op
    expect(registry.size).toBe(0)
  })
})

describe('FrameArena cursor lifecycle', () => {
  it('alloc advances the cursor and reset restores it (frame rollback boundary)', () => {
    const arena = new FrameArena(1024)

    expect(arena.used()).toBe(0)
    const p1 = arena.alloc(16)
    const p2 = arena.alloc(32)
    expect(arena.used()).toBeGreaterThan(p1)
    expect(arena.used()).toBeGreaterThan(p2)

    arena.reset()
    expect(arena.used()).toBe(0)

    // After reset the same addresses are reusable.
    const p3 = arena.alloc(16)
    expect(p3).toBe(p1)
  })

  it('alloc beyond capacity throws OOM rather than silently corrupting', () => {
    const arena = new FrameArena(16)
    expect(() => arena.alloc(32)).toThrow(/OOM/)
  })

  it('allocF32 and allocU32 return views over the arena buffer', () => {
    const arena = new FrameArena(1024)
    const f32 = arena.allocF32(4)
    const u32 = arena.allocU32(2)

    f32.arr[0] = 1.5
    u32.arr[0] = 7

    expect(f32.arr[0]).toBe(1.5)
    expect(u32.arr[0]).toBe(7)
    expect(f32.arr.buffer).toBe(arena.bytes())
    expect(u32.arr.buffer).toBe(arena.bytes())
  })
})
