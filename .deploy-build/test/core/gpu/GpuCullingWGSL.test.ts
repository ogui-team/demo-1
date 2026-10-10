import {
  CULL_BIND_GROUP_LAYOUT,
  CULL_PARAMS_BYTES,
  CULL_WORKGROUP_SIZE,
  GPU_CULL_WGSL,
} from '../../../client/src/0-foundation/foundation/gpu/GpuCullingWGSL'
import {
  DRAW_ARGS_STRIDE_BYTES,
  DRAW_ARGS_WORD_COUNT,
  DrawArgWord,
} from '../../../client/src/0-foundation/foundation/gpu/IndirectDrawPlan'
import { FrustumCuller } from '../../../client/src/0-foundation/foundation/gpu/FrustumCuller'

/**
 * What can actually be verified about a WGSL source string without a GPU, and
 * what cannot.
 *
 * CAN: the shader's constants agree with the CPU-side layout, the bind-group
 * decorators agree with the declared layout table, the workgroup size agrees
 * with the dispatch contract, the braces balance, and the plane arithmetic it
 * spells out is the same arithmetic `FrustumCuller` performs.
 *
 * CANNOT: that it compiles, that it produces correct output, that it runs fast.
 * Those need a device. The value of the checks below is that the shader becomes
 * a *transcription of a tested specification* rather than an untestable
 * assertion — when a visual bug shows up as "some entities are missing", the
 * question becomes answerable instead of open.
 */
describe('GpuCullingWGSL', () => {
  describe('structural integrity', () => {
    it('has balanced braces, so nothing truncated the template literal', () => {
      const opens = (GPU_CULL_WGSL.match(/\{/g) ?? []).length
      const closes = (GPU_CULL_WGSL.match(/\}/g) ?? []).length
      expect(opens).toBe(closes)
      expect(opens).toBeGreaterThanOrEqual(10)
    })

    it('declares exactly one compute entry point', () => {
      const entries = GPU_CULL_WGSL.match(/@compute/g) ?? []
      expect(entries).toHaveLength(1)
    })

    it('has no backticks that could terminate the surrounding template', () => {
      expect(GPU_CULL_WGSL).not.toContain('`')
    })

    it('normalizes the frustum planes on the CPU, not per object in the shader', () => {
      // Six sqrt per FRAME instead of six per OBJECT per frame. At 50 000
      // objects that is 300 000 square roots a frame avoided, and the matrix
      // changes once per frame while the objects change constantly.
      expect(GPU_CULL_WGSL).not.toContain('normalize(')
      expect(GPU_CULL_WGSL).toContain('planes.data[plane]')
    })
  })

  describe('layout agreement with the CPU side', () => {
    it('hardcodes the same draw stride the IndirectDrawPlan uses', () => {
      // A mismatch here is a GPU validation error that surfaces as "nothing
      // draws", with no mention of strides anywhere in the message.
      expect(GPU_CULL_WGSL).toContain(`const DRAW_STRIDE_WORDS: u32 = ${DRAW_ARGS_STRIDE_BYTES / 4}u`)
    })

    it('addresses the same arg words the IndirectDrawPlan writes', () => {
      expect(GPU_CULL_WGSL).toContain(`const ARG_INDEX_COUNT: u32 = ${DrawArgWord.INDEX_COUNT}u`)
      expect(GPU_CULL_WGSL).toContain(`const ARG_INSTANCE_COUNT: u32 = ${DrawArgWord.INSTANCE_COUNT}u`)
      expect(GPU_CULL_WGSL).toContain(`const ARG_FIRST_INDEX: u32 = ${DrawArgWord.FIRST_INDEX}u`)
      expect(GPU_CULL_WGSL).toContain(`const ARG_BASE_VERTEX: u32 = ${DrawArgWord.BASE_VERTEX}u`)
      expect(GPU_CULL_WGSL).toContain(`const ARG_FIRST_INSTANCE: u32 = ${DrawArgWord.FIRST_INSTANCE}u`)
    })

    it('writes only instanceCount, which is the field the CPU does not own', () => {
      // The CPU fills the static part of the record; the GPU's decision is
      // instanceCount alone. Touching anything else would race with the CPU's
      // write of the same record.
      const atomicAdds = GPU_CULL_WGSL.match(/atomicAdd\(&drawArgs\[slot\], 1u\)/g) ?? []
      expect(atomicAdds).toHaveLength(1)
      expect(GPU_CULL_WGSL).toContain('ARG_INSTANCE_COUNT] = 0u')
    })

    it('emits the declared workgroup size', () => {
      expect(GPU_CULL_WGSL).toContain(`@compute @workgroup_size(${CULL_WORKGROUP_SIZE})`)
      expect(CULL_WORKGROUP_SIZE).toBe(64)
    })

    it('uses a power-of-two workgroup size so the dispatch division is a shift', () => {
      // One wave on a 32-lane desktop GPU, two on ARM. Workgroup size 1 would
      // serialise; 256+ costs occupancy on mobile for no measurable gain on a
      // cull this cheap.
      expect(Number.isInteger(Math.log2(CULL_WORKGROUP_SIZE))).toBe(true)
    })
  })

  describe('bind group agreement', () => {
    it('declares every binding the layout table promises', () => {
      for (const entry of CULL_BIND_GROUP_LAYOUT) {
        expect(GPU_CULL_WGSL).toContain(`@binding(${entry.binding})`)
      }
    })

    it('declares no binding the layout table does not promise', () => {
      const declared = Array.from(GPU_CULL_WGSL.matchAll(/@binding\((\d+)\)/g)).map((match) => Number(match[1]))
      const promised = CULL_BIND_GROUP_LAYOUT.map((entry) => entry.binding)
      expect(new Set(declared)).toEqual(new Set(promised))
    })

    it('names each binding consistently between the table and the shader', () => {
      // Catches the transposition that renames a binding while leaving its
      // number alone — the single most likely copy error in this pair, and one
      // that produces a bind group that validates and renders nothing.
      for (const entry of CULL_BIND_GROUP_LAYOUT) {
        const pattern = new RegExp(`@binding\\(${entry.binding}\\)\\s+var<[^>]+>\\s+(\\w+)\\s*:`)
        const match = GPU_CULL_WGSL.match(pattern)
        expect(match, `binding ${entry.binding} is not declared`).not.toBeNull()
        expect(match![1]).toBe(entry.name)
      }
    })

    it('uses a 16-byte-aligned cullParams uniform, matching the declared size', () => {
      expect(CULL_PARAMS_BYTES % 16).toBe(0)
      expect(GPU_CULL_WGSL).toContain('objectCount: u32')
      expect(GPU_CULL_WGSL).toContain('strideWords: u32')
      expect(GPU_CULL_WGSL).toContain('maxVisible: u32')
    })

    it('sizes the plane uniform to a whole number of vec4s', () => {
      // 6 vec4 = 96 bytes, which is what a `var<uniform>` struct array of vec4
      // requires. WebGPU's 256-byte rule applies to *dynamic* offsets, which this
      // binding does not use; asserting a 256-byte minimum here would be a
      // plausible-sounding wrong number that costs 160 wasted bytes per bind group.
      const planesBinding = CULL_BIND_GROUP_LAYOUT.find((entry) => entry.name === 'planes')
      expect(planesBinding?.minBindingSize).toBe(96)
      expect((planesBinding?.minBindingSize ?? 0) % 16).toBe(0)
      expect(GPU_CULL_WGSL).toContain('data: array<vec4<f32>, 6>,')
    })
  })

  describe('arithmetic parity with the CPU reference', () => {
    it('tests six planes with the same signed-distance rule', () => {
      // WGSL: `if (distance < -r) { visible = 0; }` for each of 6 planes.
      expect(GPU_CULL_WGSL).toContain('for (var plane = 0u; plane < 6u; plane = plane + 1u)')
      expect(GPU_CULL_WGSL).toContain('let distance = dot(p.xyz, centre) + p.w;')
      expect(GPU_CULL_WGSL).toContain('if (distance < -r)')

      // And the CPU reference agrees, on hand-computed cases.
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(new Float32Array([
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
      ]))
      expect(culler.testAabb(0, 0, 0, 0.1)).toBe(1)
      expect(culler.testAabb(0, 0, -50, 0.1)).toBe(0)
      expect(culler.testAabb(0, 0, -50, 60)).toBe(1)
    })

    it('reads the bounding sphere from the same per-object radius column', () => {
      expect(GPU_CULL_WGSL).toContain('let r = radius[objectIndex];')
    })

    it('reads positions from the same struct-of-arrays columns the CPU culler takes', () => {
      for (const column of ['positionX', 'positionY', 'positionZ']) {
        expect(GPU_CULL_WGSL).toContain(`${column}[objectIndex]`)
      }
    })
  })

  describe('the one behaviour that differs from the CPU reference', () => {
    it('compacts with an atomic append, so the order is non-deterministic', () => {
      // Accepted knowingly: the same count and the same set, in a different order
      // between runs. A frame-exact replay that needs a stable order has to sort
      // on a baked key, or use the CPU culler, which is deterministic by
      // construction. This test exists so the limitation is a stated fact in the
      // suite rather than a discovery during a flaky replay.
      expect(GPU_CULL_WGSL).toContain('atomicAdd')
      expect(GPU_CULL_WGSL).toContain('visibleIndices[out] = objectIndex;')
    })

    it('guards the compaction store but not the counter increment', () => {
      // Every lane counts itself, including one that will not fit. Writing past
      // capacity would corrupt the NEXT batch's record — a far worse failure than
      // dropping objects — so only the store is guarded.
      expect(GPU_CULL_WGSL).toContain('if (out < capacity) {')
    })
  })

  it('keeps DRAW_ARGS_WORD_COUNT in step with the stride it divides', () => {
    expect(DRAW_ARGS_STRIDE_BYTES % DRAW_ARGS_WORD_COUNT).toBeGreaterThan(0)
    // The packed struct does not tile the 64-byte stride, which is exactly why
    // `IndirectDrawPlan.append` zeroes the tail of every record.
    expect(DRAW_ARGS_WORD_COUNT).toBeLessThan(DRAW_ARGS_STRIDE_BYTES / 4)
  })
})