/**
 * A recording WebGPU device double for the bench experiments.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The bench's render path is the part that used to be unverifiable: the machine
 * it must run on has no WebGPU adapter, so "run it in a browser" was unavailable
 * and "TypeScript compiles" was standing in for proof. This double replaces the
 * browser, not the GPU: it records what the bench asks a device for, so a test
 * can assert the calls are the right calls.
 *
 * It is NOT a simulation. Nothing here produces a pixel, and no test asserting
 * on it claims one appears. What it proves is that the buffer is the right size,
 * the indirect buffer carries the right parameters, the instance data matches
 * the SoA, and the draw is issued once per frame — which is where every bug in
 * this experiment actually lived.
 */
import { vi } from 'vitest';

export interface Recorded {
  buffers: Array<{
    desc: { label?: string; size: number; usage: number; mappedAtCreation?: boolean };
  }>;
  pipelines: unknown[];
  /**
   * The array handle passed to `queue.writeBuffer`, not a copy. Holding the
   * handle is what lets a test read back exactly what the GPU would receive,
   * which is the only way to catch a transposed SoA-to-instance mapping.
   */
  writes: Array<{ label: string; offset: number; data: ArrayBufferView }>;
  passes: Array<{
    clear: { r: number; g: number; b: number; a?: number };
    vertexSlot: number | null;
    draw: { label: string; offset: number } | null;
    pipelineIndex: number | null;
  }>;
  submits: number;
  events: string[];
  /** Snapshot of the mapped indirect buffer, taken when it is unmapped. */
  mappedIndirect: Uint32Array | null;
  destroyed: number;
}

export interface DoubleOptions {
  maxTextureDimension2D?: number;
}

/** Bytes the double lets a live call touch beyond what was requested. Present so
 *  that an over-long `writeBuffer` is legal memory rather than a crash — the
 *  same condition that makes an out-of-bounds upload silent on real hardware. */
const PAD_BYTES = 1 << 20;

export function makeDevice(options: DoubleOptions = {}) {
  const maxDim = options.maxTextureDimension2D ?? 4096;
  const recorded: Recorded = {
    buffers: [],
    pipelines: [],
    writes: [],
    passes: [],
    submits: 0,
    events: [],
    mappedIndirect: null,
    destroyed: 0,
  };

  const createBuffer = (desc: {
    label?: string;
    size: number;
    usage: number;
    mappedAtCreation?: boolean;
  }) => {
    recorded.buffers.push({ desc });

    if (desc.mappedAtCreation) {
      const backing = new ArrayBuffer(Math.max(desc.size, 16));
      const view = new Uint32Array(backing);
      return {
        label: desc.label,
        size: desc.size,
        usage: desc.usage,
        getMappedRange: () => backing,
        // Unmapping snapshots the mapped range, because a real GPUBuffer's
        // getMappedRange() throws after unmap. Without the snapshot the test
        // would be asserting on bytes it can no longer read.
        unmap: () => {
          recorded.mappedIndirect = new Uint32Array(backing.slice(0));
        },
        mapAsync: async () => {},
        destroy: () => {
          recorded.destroyed += 1;
        },
      };
    }

    const backing = new ArrayBuffer(desc.size + PAD_BYTES);
    return {
      label: desc.label,
      size: desc.size,
      usage: desc.usage,
      getMappedRange: () => backing,
      unmap: () => {},
      mapAsync: async () => {},
      destroy: () => {
        recorded.destroyed += 1;
      },
    };
  };

  const device = {
    limits: { maxTextureDimension2D: maxDim },
    lost: new Promise<never>(() => {}),
    createBuffer: vi.fn(createBuffer),
    createShaderModule: vi.fn((desc: { label?: string; code: string }) => {
      recorded.events.push(`shader:${desc.label ?? 'unlabelled'}`);
      return { code: desc.code };
    }),
    createRenderPipeline: vi.fn((desc: unknown) => {
      recorded.pipelines.push(desc);
      recorded.events.push('pipeline');
      return { id: recorded.pipelines.length };
    }),
    createCommandEncoder: vi.fn((desc?: { label?: string }) => {
      recorded.events.push(`encoder:${desc?.label ?? 'unlabelled'}`);
      return {
        beginRenderPass: (passDesc: {
          label?: string;
          colorAttachments: Array<{
            view: unknown;
            clearValue: { r: number; g: number; b: number; a?: number };
          }>;
        }) => {
          const entry: Recorded['passes'][number] = {
            clear: passDesc.colorAttachments[0]!.clearValue,
            vertexSlot: null,
            draw: null,
            pipelineIndex: null,
          };
          recorded.passes.push(entry);
          return {
            setPipeline: (p: { id: number }) => {
              entry.pipelineIndex = p.id;
            },
            setVertexBuffer: (slot: number) => {
              entry.vertexSlot = slot;
            },
            drawIndirect: (buffer: { label?: string }, offset: number) => {
              entry.draw = { label: buffer.label ?? '?', offset };
            },
            end: () => {},
          };
        },
        copyTextureToBuffer: () => {},
        finish: () => ({ id: 'cmdbuf' }),
      };
    }),
    queue: {
      writeBuffer: vi.fn((buffer: { label?: string }, offset: number, data: ArrayBufferView) => {
        recorded.writes.push({ label: buffer.label ?? '?', offset, data });
      }),
      submit: vi.fn(() => {
        recorded.submits += 1;
      }),
    },
  };

  return { device: device as unknown as GPUDevice, recorded };
}

export function makeCanvas(overrides: Partial<{ clientWidth: number; clientHeight: number }> = {}) {
  const listeners = new Map<string, number>();
  const register = (type: string, delta: number): void => {
    listeners.set(type, (listeners.get(type) ?? 0) + delta);
  };
  return {
    canvas: {
      width: 300,
      height: 150,
      clientWidth: overrides.clientWidth ?? 1280,
      clientHeight: overrides.clientHeight ?? 720,
      devicePixelRatio: 1,
      addEventListener: (type: string) => register(type, 1),
      removeEventListener: (type: string) => register(type, -1),
    },
    listeners,
  };
}

export function makeContext() {
  const configs: unknown[] = [];
  const texture = { width: 4, height: 4, createView: () => ({}) };
  return {
    ctx: {
      configure: (d: unknown) => configs.push(d),
      getCurrentTexture: () => texture,
    } as unknown as GPUCanvasContext,
    configs,
  };
}

/** Shader sources are real WGSL strings from the module under test. */
export const stubShaders = {
  vertex: 'fn main() {}',
  fragment: 'fn main() {}',
};

export function makeEnv(overrides: DoubleOptions = {}) {
  const { device, recorded } = makeDevice(overrides);
  const { canvas, listeners } = makeCanvas();
  const { ctx, configs } = makeContext();
  return {
    device,
    recorded,
    canvas,
    listeners,
    ctx,
    configs,
    env: {
      device,
      ctx,
      format: 'bgra8unorm' as GPUTextureFormat,
      shaders: stubShaders,
      canvas,
    },
  };
}
