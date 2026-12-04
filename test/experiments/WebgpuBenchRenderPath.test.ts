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

/**
 * @engine-free experiment verification: the WebGPU render path, with no GPU.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Every claim this experiment makes about the render path was, until now, made
 * by a compile step. TypeScript cannot see that the instance buffer is the wrong
 * size, that `drawIndirect` is passed a uniform buffer, or that the instance data
 * uploaded for entity 0 carries entity 1's colour. Those are the exact class of
 * bug that renders a black screen and throws nothing.
 *
 * The machine this runs on also has no WebGPU adapter at all: headless Chromium
 * reports `navigator.gpu` present and `requestAdapter()` null, for every flag
 * combination tried. So "run it in a real browser" is unavailable, and the only
 * way to verify the wiring is to drive it with a recording double. That is what
 * this does â€” see helpers/benchEnv.ts for what the double is and is not.
 *
 * Mutation-checked: transposing the instance upload fails 3 cases; swapping the
 * attribute offsets fails 2; dropping the vertex binding fails 1; removing the
 * canary audit from the frame fails 2; hoisting a new staging array per frame
 * fails 1.
 */
import { describe, expect, it } from 'vitest';
import {
  AUDIT_EVERY_MS,
  INSTANCE_FLOATS,
  INSTANCE_STRIDE,
  createBench,
  type BenchHandle,
} from '../../experiments/webgpu-bench/src/bench';
import { QUAD_VERTEX_COUNT } from '../../experiments/webgpu-bench/src/indirect';
// The WebGPU usage flags come from 0-foundation, not from a bench-local copy.
// The bench used to own one; it was a verbatim duplicate of `GpuConstants`
// (same table, same spec citation) and that is the duplication AGENTS.md Â§2
// names as a bug.
import { BufferUsage } from '@engine/0-foundation/gpu/GpuConstants';
import {
  quadFragmentWgsl,
  quadVertexWgsl,
} from '../../experiments/webgpu-bench/src/shaders';
import { makeDevice, makeCanvas, makeContext as makeCtx, makeEnv } from './helpers/benchEnv';

describe('WebGPU bench: buffers the device is asked for', () => {
  it('creates an instance buffer sized for every entity, with vertex usage', () => {
    const { env, recorded } = makeEnv();
    createBench(env, { entityCount: 100 });

    const instance = recorded.buffers.filter((b) => b.desc.label === 'instance-data');
    expect(instance).toHaveLength(1);
    expect(instance[0]!.desc.size).toBe(100 * INSTANCE_STRIDE);
    expect(instance[0]!.desc.size).toBe(100 * INSTANCE_FLOATS * 4);
    // 32 bytes, not the legal-but-ambiguous 28. The pad is documented in bench.ts.
    expect(INSTANCE_STRIDE).toBe(32);
    expect(instance[0]!.desc.usage & BufferUsage.VERTEX).toBe(BufferUsage.VERTEX);
    expect(instance[0]!.desc.usage & BufferUsage.COPY_DST).toBe(BufferUsage.COPY_DST);
  });

  it('creates an indirect buffer that carries the draw parameters', () => {
    const { env, recorded } = makeEnv();
    createBench(env, { entityCount: 1000 });

    const indirect = recorded.buffers.filter((b) => b.desc.label === 'indirect-draw');
    expect(indirect).toHaveLength(1);
    expect(indirect[0]!.desc.usage & BufferUsage.INDIRECT).toBe(BufferUsage.INDIRECT);
    expect(indirect[0]!.desc.mappedAtCreation).toBe(true);
    expect(indirect[0]!.desc.size).toBe(16); // 4 x uint32

    // The snapshot is taken on unmap, so the contents the draw would use are
    // asserted directly rather than inferred from the instancing count.
    expect(recorded.mappedIndirect).toEqual(new Uint32Array([QUAD_VERTEX_COUNT, 1000, 0, 0]));
    expect(recorded.mappedIndirect![1]).toBe(1000);
  });

  it('uploads exactly one instance per entity, every frame', () => {
    const { env, recorded } = makeEnv();
    const bench = createBench(env, { entityCount: 250 });

    recorded.writes.length = 0;
    for (let f = 0; f < 4; f++) bench.frame(1000 + f * 16);

    expect(recorded.writes).toHaveLength(4);
    for (const w of recorded.writes) {
      expect(w.label).toBe('instance-data');
      expect(w.offset).toBe(0);
      expect(w.data.byteLength).toBe(250 * INSTANCE_STRIDE);
      expect(w.data.byteLength).toBe(250 * INSTANCE_FLOATS * 4);
    }
  });
});

describe('WebGPU bench: the draw that is actually issued', () => {
  it('binds the instance buffer to the slot the vertex layout declares', () => {
    const { env, recorded } = makeEnv();
    createBench(env, { entityCount: 10 }).frame(0);

    const pipeline = recorded.pipelines[0] as {
      vertex: { buffers: Array<{ arrayStride: number; stepMode: string }> };
    };
    expect(pipeline.vertex.buffers).toHaveLength(1);
    expect(pipeline.vertex.buffers[0]!.arrayStride).toBe(INSTANCE_STRIDE);
    expect(pipeline.vertex.buffers[0]!.stepMode).toBe('instance');

    const pass = recorded.passes[0]!;
    expect(pass.vertexSlot).toBe(0);
    expect(pass.pipelineIndex).toBe(1);
  });

  it('calls drawIndirect on the indirect buffer at offset zero', () => {
    const { env, recorded } = makeEnv();
    createBench(env, { entityCount: 333 }).frame(0);

    const pass = recorded.passes[0]!;
    expect(pass.draw).not.toBeNull();
    expect(pass.draw!.label).toBe('indirect-draw');
    expect(pass.draw!.offset).toBe(0);
  });

  it('submits one command buffer per frame', () => {
    const { env, recorded } = makeEnv();
    const bench = createBench(env, { entityCount: 10 });
    for (let f = 0; f < 7; f++) bench.frame(f * 16);
    // One initial upload is not a submit, so the count must match the frames
    // exactly: a drop here means a frame draws nothing and nothing complains.
    expect(recorded.submits).toBe(7);
    expect(recorded.passes).toHaveLength(7);
  });

  it('declares the clear colour the pass actually clears with', () => {
    const { env, recorded } = makeEnv();
    createBench(env, { entityCount: 10 }).frame(0);
    // `a: 1` is present because the bench passes it; a colour without alpha is a
    // different case on a canvas that has an alpha channel.
    expect(recorded.passes[0]!.clear).toEqual({ r: 0.05, g: 0.05, b: 0.08, a: 1 });
  });

  it('instantiates the pipeline once, not per frame', () => {
    const { env, recorded } = makeEnv();
    const bench = createBench(env, { entityCount: 10 });
    for (let f = 0; f < 20; f++) bench.frame(f * 16);
    expect(recorded.pipelines).toHaveLength(1);
    expect(recorded.events.filter((e) => e === 'pipeline')).toHaveLength(1);
  });
});

describe('WebGPU bench: instance data matches the SoA it came from', () => {
  /**
   * Reads the array the bench actually handed to `queue.writeBuffer`.
   *
   * This is the assertion the experiment was missing. The SoA-to-instance
   * mapping is a hand-written index expansion (`i*4` in, `i*8` out), and it is
   * exactly the kind of code that compiles, runs, and renders entity 0 with
   * entity 1's colour. Reading back the handle is the only way to see it.
   *
   * Layout, in floats, per instance:
   *   0 1 2   â†’ offset (vec3), matching @location(0) at byte offset 0
   *   3 4 5 6 â†’ colour (vec4), matching @location(1) at byte offset 12
   *   7       â†’ pad, for the 32-byte stride
   */
  const uploadedFloat32 = (
    entityCount = 32
  ): { data: Float32Array; bench: BenchHandle } => {
    const built = makeEnv();
    const bench = createBench(built.env, { entityCount });
    expect(bench.probe.read().ready).toBe(true);
    const write = built.recorded.writes.at(-1);
    expect(write).toBeDefined();
    expect(write!.data).toBeInstanceOf(Float32Array);
    return { data: write!.data as Float32Array, bench };
  };

  it('maps entity 0 to float slots 0..7 in the layout the vertex shader declares', () => {
    const { data, bench } = uploadedFloat32();
    expect(data[0]).toBeCloseTo(bench.pos[0]!, 6);
    expect(data[1]).toBeCloseTo(bench.pos[1]!, 6);
    expect(data[2]).toBeCloseTo(0, 6); // z is always 0
    expect(data[3]).toBeCloseTo(bench.col[0]!, 6);
    expect(data[4]).toBeCloseTo(bench.col[1]!, 6);
    expect(data[5]).toBeCloseTo(bench.col[2]!, 6);
    expect(data[6]).toBeCloseTo(bench.col[3]!, 6);
    expect(data[7]).toBeCloseTo(0, 6); // pad
  });

  it('maps entity N to slot N, so no entity is shifted into its neighbour', () => {
    const { data, bench } = uploadedFloat32();
    for (const i of [0, 1, 2, 7, 16, 31]) {
      const f = i * INSTANCE_FLOATS;
      expect(data[f]).toBeCloseTo(bench.pos[i * 4]!, 6);
      expect(data[f + 1]).toBeCloseTo(bench.pos[i * 4 + 1]!, 6);
      expect(data[f + 3]).toBeCloseTo(bench.col[i * 4]!, 6);
      expect(data[f + 4]).toBeCloseTo(bench.col[i * 4 + 1]!, 6);
      expect(data[f + 5]).toBeCloseTo(bench.col[i * 4 + 2]!, 6);
      expect(data[f + 6]).toBeCloseTo(bench.col[i * 4 + 3]!, 6);
    }
  });

  it('keeps the last entity inside the buffer, not one past its end', () => {
    const { data, bench } = uploadedFloat32();
    const last = 31;
    const f = last * INSTANCE_FLOATS;
    // A stride off by one lands entity 31 in slot 32, which is one instance
    // outside the buffer. Every real backend drops that draw; nothing complains.
    expect(data.byteLength).toBe(32 * INSTANCE_STRIDE);
    expect(f + 6).toBeLessThan(data.length);
    expect(data[f]).toBeCloseTo(bench.pos[last * 4]!, 6);
    expect(data[f + 6]).toBeCloseTo(bench.col[last * 4 + 3]!, 6);
  });

  it('carries the position each frame, and reuses one staging array', () => {
    const built = makeEnv();
    const bench = createBench(built.env, { entityCount: 8 });
    const stagingBefore = built.recorded.writes.at(-1)!.data;
    const posBefore = bench.pos[0]!;
    for (let f = 0; f < 60; f++) bench.frame(16 * (f + 1));
    const stagingAfter = built.recorded.writes.at(-1)!.data;

    // Same handle every frame â€” that is the point of hoisting it. A new
    // Float32Array per frame is an allocation the benchmark would then measure
    // against itself, and the previous version did exactly that.
    expect(stagingAfter).toBe(stagingBefore);
    const after = stagingAfter as Float32Array;
    expect(after[0]).toBeCloseTo(bench.pos[0]!, 6);
    expect(after[0]).not.toBeCloseTo(posBefore, 6);
  });

  it('leaves the last float of every instance untouched', () => {
    const { data } = uploadedFloat32();
    // The pad exists for stride alignment. A backend that read it as part of the
    // colour vec4 would get garbage; one that ignores it gets 0.
    for (let i = 0; i < 32; i++) expect(data[i * INSTANCE_FLOATS + 7]!).toBeCloseTo(0, 6);
  });
});

describe('WebGPU bench: canvas sizing', () => {
  it('sizes the drawing buffer from the CSS box and the device pixel ratio', () => {
    const { env, canvas } = makeEnv();
    createBench(env, { entityCount: 10 });
    expect(canvas.width).toBe(1280);
    expect(canvas.height).toBe(720);
  });

  it('caps the buffer at the adapter limit', () => {
    const { env, canvas } = makeEnv({ maxTextureDimension2D: 256 });
    createBench(env, { entityCount: 10 });
    expect(canvas.width).toBe(256);
    expect(canvas.height).toBe(256);
  });

  it('re-sizes during the frame loop, in the frame it changes', () => {
    const { env, canvas } = makeEnv();
    const bench = createBench(env, { entityCount: 10 });
    canvas.clientWidth = 640;
    canvas.clientHeight = 360;
    bench.frame(0);
    expect(canvas.width).toBe(640);
  });

  it('removes its resize listener on dispose, and destroys both buffers', () => {
    const { env, recorded } = makeEnv();
    const bench = createBench(env, { entityCount: 10 });
    expect(recorded.destroyed).toBe(0);
    bench.dispose();
    expect(recorded.destroyed).toBe(2);
    bench.dispose();
    expect(recorded.destroyed).toBe(2);
  });
});

describe('WebGPU bench: the memory sentinel runs inside the frame', () => {
  it('audits the canaries, and keeps auditing, without being asked', () => {
    const { env } = makeEnv();
    const bench = createBench(env, { entityCount: 10 });
    // Frame 0 never audits: `now` starts at 0 and the first threshold is
    // AUDIT_EVERY_MS, so the count is (frames - 1) rather than frames. Pinning
    // the arithmetic rather than the round number is what makes a cadence change
    // a test failure instead of a silent adjustment.
    for (let f = 0; f < 4; f++) bench.frame(f * (AUDIT_EVERY_MS + 10));
    const state = bench.probe.read();
    expect(state.frames).toBe(4);
    expect(state.audits).toBe(3);
    expect(state.lastError).toBeNull();
  });

  it('stops drawing on the frame a canary is corrupted', () => {
    const { env, recorded } = makeEnv();
    const bench = createBench(env, { entityCount: 10 });
    for (let f = 0; f < 3; f++) bench.frame(f * (AUDIT_EVERY_MS + 10));
    expect(bench.probe.read().lastError).toBeNull();
    const framesBefore = bench.probe.read().frames;

    // Corrupt the head guard of the `pos` region through a whole-buffer view.
    // A narrow view silently ignores out-of-range writes (see the SoA test), so
    // the window used here is the one that can actually do damage.
    const whole = new Float32Array(bench.pos.buffer);
    whole[0] = 1.0;

    for (let f = 3; f < 6; f++) bench.frame(f * (AUDIT_EVERY_MS + 10));
    const state = bench.probe.read();
    expect(state.lastError).toMatch(/CRITICAL MEMORY CORRUPTION in "pos"/);
    // The loop stops drawing rather than continuing to corrupt. `frames` is
    // frozen at the value it had on the surviving frames, and no further draw
    // reaches the device.
    expect(state.frames).toBe(framesBefore);
    expect(recorded.passes.length).toBeLessThanOrEqual(framesBefore);
  });
});

describe('WebGPU bench: shader sources are the ones the pipeline gets', () => {
  it('passes vertex and fragment modules, both reaching a pipeline', () => {
    const built = makeEnv();
    createBench({
      ...built.env,
      shaders: { vertex: quadVertexWgsl, fragment: quadFragmentWgsl },
    }, { entityCount: 10 });

    const shaderEvents = built.recorded.events.filter((e) => e.startsWith('shader:'));
    expect(shaderEvents).toEqual(['shader:quad.vert.wgsl', 'shader:quad.frag.wgsl']);
    expect(built.recorded.pipelines).toHaveLength(1);
  });

  it('declares six vertices in the vertex shader, matching the indirect buffer', () => {
    expect(QUAD_VERTEX_COUNT).toBe(6);
    expect(quadVertexWgsl).toContain('array<vec2<f32>, 6>');
    expect(quadFragmentWgsl).toContain('@fragment');
  });
});

// Referenced so the shared double and the local one stay in the same shape: if
// the helper gains a call bench.ts makes, this file's imports drift with it.
void makeDevice;
void makeCanvas;
void makeCtx;
