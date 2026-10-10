/**
 * Guard for the Carmack-level memory and ECS primitives (manifest #1 and #7).
 *
 * These are the pieces that keep the frame path allocation-free: a bump arena
 * whose offset resets to zero, and a Structure-of-Arrays transform store that
 * never hands an object to a hot loop. What is asserted here is the observable
 * contract — offsets, alignment, SMI-safe ids, and the fact that nothing escapes
 * as a fresh object per entity.
 *
 * Mutation-checked: removing the arena bound check, the alignment rounding, or
 * the SoA capacity check each fail a case below.
 */
import { describe, expect, it } from 'vitest'
import { FrameArena } from '../../../client/src/0-foundation/memory/FrameArena'
import { IdPool } from '../../../client/src/0-foundation/ecs/IdPool'
import {
  addTransform,
  createTransformSoA,
  getIndexById,
} from '../../../client/src/0-foundation/ecs/TransformSoA'
import { SoAStore } from '../../../client/src/0-foundation/ecs/SoAStore'

describe('FrameArena (manifest #7)', () => {
  it('bumps forward and resets to zero without freeing', () => {
    const arena = new FrameArena(1024)
    const a = arena.alloc(16)
    const b = arena.alloc(32)
    expect(a).toBe(0)
    expect(b).toBe(16)
    expect(arena.used()).toBe(48)
    arena.reset()
    expect(arena.used()).toBe(0)
    expect(arena.alloc(4)).toBe(0)
  })

  it('rounds every allocation up to the requested alignment', () => {
    const arena = new FrameArena(1024)
    expect(arena.alloc(1)).toBe(0)
    // a 1-byte alloc leaves offset at 1, so an 8-aligned request must skip to 8
    expect(arena.alloc(4, 8)).toBe(8)
    expect(arena.alloc(16, 4)).toBe(12)
  })

  it('returns typed views over the single backing buffer, not fresh arrays', () => {
    const arena = new FrameArena(4096)
    const view = arena.allocF32(4)
    view.arr[0] = 1.5
    view.arr[3] = 2.5
    // the SAME bytes, read back through a second view over the same arena buffer
    const again = new Float32Array(arena.bytes(), view.ptr, 4)
    expect(Array.from(again)).toEqual([1.5, 0, 0, 2.5])
    expect(view.arr.buffer).toBe(arena.bytes())
  })

  it('throws instead of running off the end of the arena', () => {
    const arena = new FrameArena(64)
    expect(() => arena.alloc(128)).toThrow(/OOM/)
  })

  it('hands out u32 and i32 views of the requested length', () => {
    const arena = new FrameArena(4096)
    const u = arena.allocU32(3)
    const i = arena.allocI32(5)
    expect(u.arr).toBeInstanceOf(Uint32Array)
    expect(u.arr.length).toBe(3)
    expect(i.arr).toBeInstanceOf(Int32Array)
    expect(i.arr.length).toBe(5)
  })
})

describe('IdPool (manifest #2)', () => {
  it('hands out SMI-safe ids below 2^30', () => {
    const pool = new IdPool()
    const ids = [pool.acquire(), pool.acquire(), pool.acquire()]
    expect(ids.every((id) => Number.isInteger(id))).toBe(true)
    expect(Math.max(...ids)).toBeLessThan(1 << 30)
    expect(new Set(ids).size).toBe(3)
  })

  it('recycles a released id instead of minting a new one', () => {
    const pool = new IdPool()
    const a = pool.acquire()
    const b = pool.acquire()
    expect(pool.used()).toBe(2)
    pool.release(a)
    expect(pool.used()).toBe(1)
    expect(pool.acquire()).toBe(a)
    expect(pool.used()).toBe(2)
    expect(pool.acquire()).not.toBe(b)
  })

  it('stops at the configured ceiling rather than wrapping into HeapNumber land', () => {
    const pool = new IdPool(4)
    pool.acquire()
    pool.acquire()
    pool.acquire()
    pool.acquire()
    expect(() => pool.acquire()).toThrow(/exhausted/)
  })

  it('ignores a release of an id below the valid range', () => {
    const pool = new IdPool()
    pool.release(0)
    expect(pool.used()).toBe(0)
    expect(pool.acquire()).toBe(1)
  })
})

describe('TransformSoA (manifest #1)', () => {
  it('stores each field in its own typed array with no per-entity object', () => {
    const soa = createTransformSoA(4)
    addTransform(soa, 11, 1, 2, 3, 0, 0, 0, 1, 1, 1)
    addTransform(soa, 22, 10, 20, 30, 0, 90, 0, 2, 2, 2)
    expect(soa.count).toBe(2)
    expect(soa.ids[1]).toBe(22)
    expect(soa.px[1]).toBe(10)
    expect(soa.ry[1]).toBe(90)
    expect(soa.sx[1]).toBe(2)
    // the store is a monomorphic record of buffers, never a bag of entities
    expect(Object.keys(soa).sort()).toEqual(
      ['capacity', 'count', 'ids', 'px', 'py', 'pz', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz']
    )
  })

  it('writes at the dense slot index and finds it back by id', () => {
    const soa = createTransformSoA(8)
    const first = addTransform(soa, 7, 5, 6, 7)
    const second = addTransform(soa, 9, 8, 9, 10)
    expect(first).toBe(0)
    expect(second).toBe(1)
    expect(getIndexById(soa, 7)).toBe(0)
    expect(getIndexById(soa, 9)).toBe(1)
    expect(getIndexById(soa, 404)).toBe(-1)
  })

  it('refuses to write past capacity', () => {
    const soa = createTransformSoA(1)
    addTransform(soa, 1)
    expect(() => addTransform(soa, 2)).toThrow(/full/)
  })

  it('defaults scale to one so a caller can omit it', () => {
    const soa = createTransformSoA(1)
    addTransform(soa, 5, 1, 2, 3)
    expect(soa.sx[0]).toBe(1)
    expect(soa.sy[0]).toBe(1)
    expect(soa.sz[0]).toBe(1)
  })
})

describe('SoAStore (manifest #1)', () => {
  it('builds a base and merges views over one shared backing buffer', () => {
    const base = SoAStore.createBase(4)
    expect(base.ids).toBeInstanceOf(Uint32Array)
    expect(base.count).toBe(0)

    // ids occupy the first capacity*4 bytes; position takes the rest.
    const built = SoAStore.createSoA(3, 3 * 4 + 3 * 12, (buf, capacity) => ({
      position: new Float32Array(buf, capacity * 4, capacity * 3),
    }))
    expect(built.ids.length).toBe(3)
    expect(built.position.length).toBe(9)
    // one buffer, several views — that is the whole point of the store
    expect(built.position.buffer).toBe(built.ids.buffer)

    built.ids[0] = 42
    built.position[1] = 7.25
    expect(new Uint32Array(built.ids.buffer, 0, 3)[0]).toBe(42)
    // the float landed in the position region, not on top of the id
    expect(new Float32Array(built.ids.buffer, 3 * 4, 9)[1]).toBe(7.25)
  })

  it('refuses a backing buffer too small to hold the id array', () => {
    expect(() => SoAStore.createSoA(8, 8, () => ({}) )).toThrow(/cannot hold/)
  })
})
