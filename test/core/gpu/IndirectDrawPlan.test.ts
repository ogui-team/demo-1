import {
  DRAW_ARGS_PACKED_BYTES,
  DRAW_ARGS_STRIDE_BYTES,
  DRAW_ARGS_WORD_COUNT,
  DrawArgWord,
  IndirectDrawPlan,
  IndirectDrawPlanBuilder,
} from '../../../client/src/0-foundation/foundation/gpu/IndirectDrawPlan'
import { CACHE_LINE_BYTES } from '../../../client/src/0-foundation/foundation/CacheLine'

describe('IndirectDrawPlan', () => {
  describe('record layout', () => {
    it('matches the DrawIndexedIndirectArgs struct', () => {
      // indexCount, instanceCount, firstIndex, baseVertex, firstInstance.
      expect(DRAW_ARGS_WORD_COUNT).toBe(5)
      expect(DRAW_ARGS_PACKED_BYTES).toBe(20)
    })

    it('spaces records one cache line apart', () => {
      // WebGPU only needs 4-byte alignment, so 20 bytes packed would be legal.
      // It is also a bad idea: consecutive records would share lines, so every
      // draw the GPU issues dirties a line another draw is reading. 3.2x the
      // memory for the whole effect gone.
      expect(DRAW_ARGS_STRIDE_BYTES).toBe(CACHE_LINE_BYTES)
      expect(DRAW_ARGS_STRIDE_BYTES % CACHE_LINE_BYTES).toBe(0)
      // The packed struct does not tile the stride, which is exactly why the
      // tail of every record has to be zeroed by `append`.
      expect(DRAW_ARGS_STRIDE_BYTES % DRAW_ARGS_PACKED_BYTES).not.toBe(0)
    })

    it('keeps every field offset a whole u32 word', () => {
      for (const [name, word] of Object.entries(DrawArgWord)) {
        expect(Number.isInteger(word)).toBe(true)
        expect(word).toBeLessThan(DRAW_ARGS_STRIDE_BYTES / 4)
        expect(name).toBeTruthy()
      }
    })
  })

  describe('construction', () => {
    it('rejects a non-positive or fractional capacity', () => {
      expect(() => new IndirectDrawPlan(0)).toThrow()
      expect(() => new IndirectDrawPlan(2.5)).toThrow()
    })

    it('sizes the backing store from the cache-line stride', () => {
      const plan = new IndirectDrawPlan(4)
      expect(plan.words.length).toBe(4 * (DRAW_ARGS_STRIDE_BYTES / 4))
      expect(plan.capacityBytes).toBe(4 * DRAW_ARGS_STRIDE_BYTES)
      expect(plan.drawCount).toBe(0)
      expect(plan.usedBytes).toBe(0)
    })
  })

  describe('append', () => {
    it('writes every field at the documented word offset', () => {
      const plan = new IndirectDrawPlan(2)
      const record = plan.append({
        indexCount: 300,
        instanceCount: 17,
        firstIndex: 42,
        baseVertex: 7,
        firstInstance: 3,
      })
      expect(record).toBe(0)
      const args = plan.argsAt(0)
      expect(args.indexCount).toBe(300)
      expect(args.instanceCount).toBe(17)
      expect(args.firstIndex).toBe(42)
      expect(args.baseVertex).toBe(7)
      expect(args.firstInstance).toBe(3)
    })

    it('keeps a negative baseVertex signed through the u32 backing store', () => {
      // That is the whole difference between drawIndexed and drawIndexedIndirect:
      // baseVertex is an i32 and is routinely negative. Written through a
      // Uint32Array the bit pattern is preserved and the GPU's i32 reads it back
      // correctly.
      const plan = new IndirectDrawPlan(1)
      plan.append({
        indexCount: 6,
        instanceCount: 1,
        firstIndex: 0,
        baseVertex: -1,
        firstInstance: 0,
      })
      expect(plan.words[DrawArgWord.BASE_VERTEX]).toBe(0xffffffff)
      expect(plan.argsAt(0).baseVertex).toBe(-1)
    })

    it('does not straddle records: each starts on its own line', () => {
      const plan = new IndirectDrawPlan(4)
      for (let i = 0; i < 4; i += 1) {
        plan.append({
          indexCount: i + 1,
          instanceCount: 1,
          firstIndex: 0,
          baseVertex: 0,
          firstInstance: 0,
        })
      }
      for (let record = 0; record < 4; record += 1) {
        expect(plan.byteOffsetOf(record) % CACHE_LINE_BYTES).toBe(0)
      }
      // Reading back must not bleed into the neighbouring record's words.
      expect(plan.argsAt(0).indexCount).toBe(1)
      expect(plan.argsAt(3).indexCount).toBe(4)
    })

    it('zeroes the stride tail so a stale word cannot look like data', () => {
      const plan = new IndirectDrawPlan(2)
      plan.append({
        indexCount: 1,
        instanceCount: 1,
        firstIndex: 0,
        baseVertex: 0,
        firstInstance: 0,
      })
      // Poison the tail of record 0 directly.
      const strideWords = DRAW_ARGS_STRIDE_BYTES / 4
      for (let word = DRAW_ARGS_WORD_COUNT; word < strideWords; word += 1) {
        plan.words[word] = 0xdeadbeef
      }
      // Re-appending must clean it.
      plan.reset()
      plan.append({
        indexCount: 9,
        instanceCount: 1,
        firstIndex: 0,
        baseVertex: 0,
        firstInstance: 0,
      })
      for (let word = DRAW_ARGS_WORD_COUNT; word < strideWords; word += 1) {
        expect(plan.words[word]).toBe(0)
      }
    })

    it('returns -1 when full instead of throwing', () => {
      // Over-full is an expected condition under load: the caller's correct
      // response is to draw fewer batches this frame, not to unwind the frame.
      const plan = new IndirectDrawPlan(1)
      const args = {
        indexCount: 1,
        instanceCount: 1,
        firstIndex: 0,
        baseVertex: 0,
        firstInstance: 0,
      }
      expect(plan.append(args)).toBe(0)
      expect(plan.append(args)).toBe(-1)
      expect(plan.drawCount).toBe(1)
    })
  })

  describe('reading', () => {
    it('rejects reads outside the written range', () => {
      const plan = new IndirectDrawPlan(2)
      expect(() => plan.byteOffsetOf(0)).toThrow(/outside the written range/)
      expect(() => plan.byteOffsetOf(-1)).toThrow()
      expect(() => plan.byteOffsetOf(1.5)).toThrow()
    })

    it('returns a reused descriptor, so a read loop allocates nothing', () => {
      const plan = new IndirectDrawPlan(2)
      plan.append({
        indexCount: 1,
        instanceCount: 1,
        firstIndex: 0,
        baseVertex: 0,
        firstInstance: 0,
      })
      plan.append({
        indexCount: 2,
        instanceCount: 1,
        firstIndex: 0,
        baseVertex: 0,
        firstInstance: 0,
      })
      const first = plan.argsAt(0)
      const second = plan.argsAt(1)
      expect(first).toBe(second)
      expect(first.indexCount).toBe(2)
    })

    it('sums instanceCount as the GPU-side object count proxy', () => {
      const plan = new IndirectDrawPlan(3)
      for (const count of [5, 10, 1]) {
        plan.append({
          indexCount: 36,
          instanceCount: count,
          firstIndex: 0,
          baseVertex: 0,
          firstInstance: 0,
        })
      }
      expect(plan.totalInstanceCount()).toBe(16)
    })

    it('describes itself for diagnostics', () => {
      const plan = new IndirectDrawPlan(2)
      plan.append({
        indexCount: 12,
        instanceCount: 3,
        firstIndex: 1,
        baseVertex: -2,
        firstInstance: 0,
      })
      const text = plan.describe()
      expect(text).toContain('1/2 records')
      expect(text).toContain('64B stride')
      expect(text).toContain('3 instances')
    })
  })
})

describe('IndirectDrawPlanBuilder', () => {
  it('accumulates instances per batch without allocating a record per batch', () => {
    const plan = new IndirectDrawPlan(8)
    const builder = new IndirectDrawPlanBuilder(plan)

    builder.beginBatch(36, 0)
    for (let i = 0; i < 100; i += 1) builder.addInstance()
    builder.endBatch()

    builder.beginBatch(24, 36)
    builder.addInstance(5)
    builder.endBatch()

    expect(plan.drawCount).toBe(2)
    expect(plan.totalInstanceCount()).toBe(105)
  })

  it('drops empty batches so drawCount tracks visible batches', () => {
    // A batch with instanceCount 0 draws nothing; emitting it costs a driver
    // command to produce zero pixels.
    const plan = new IndirectDrawPlan(8)
    const builder = new IndirectDrawPlanBuilder(plan)
    builder.beginBatch(36, 0)
    builder.endBatch()
    builder.beginBatch(24, 36)
    builder.addInstance()
    builder.endBatch()
    expect(plan.drawCount).toBe(1)
  })

  it('counts batches that did not fit, as telemetry', () => {
    const plan = new IndirectDrawPlan(2)
    const builder = new IndirectDrawPlanBuilder(plan)
    for (let batch = 0; batch < 5; batch += 1) {
      builder.beginBatch(36, batch * 36)
      builder.addInstance()
      builder.endBatch()
    }
    expect(plan.drawCount).toBe(2)
    expect(builder.getDroppedBatchCount()).toBe(3)
  })

  it('resets cleanly for the next frame', () => {
    const plan = new IndirectDrawPlan(4)
    const builder = new IndirectDrawPlanBuilder(plan)
    builder.beginBatch(36, 0)
    builder.addInstance()
    builder.endBatch()
    builder.reset()
    expect(plan.drawCount).toBe(0)
    expect(builder.getDroppedBatchCount()).toBe(0)
    // And is immediately reusable.
    builder.beginBatch(12, 0)
    builder.addInstance(2)
    expect(builder.endBatch()).toBe(0)
  })

  it('propagates firstIndex, baseVertex and firstInstance into the record', () => {
    const plan = new IndirectDrawPlan(1)
    const builder = new IndirectDrawPlanBuilder(plan)
    builder.beginBatch(36, 120, -5, 900)
    builder.addInstance()
    builder.endBatch()
    const args = plan.argsAt(0)
    expect(args.indexCount).toBe(36)
    expect(args.firstIndex).toBe(120)
    expect(args.baseVertex).toBe(-5)
    expect(args.firstInstance).toBe(900)
  })
})