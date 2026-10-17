import { Pcg32RandomImpl } from "@shared/contracts";
import { BufferUsage } from "@engine/0-foundation/gpu/GpuConstants";
import {
  DEFAULT_ENTITY_COUNT,
  createBuffers,
  soaLayout,
} from './buffers';
import { createIndirectBuffer } from './indirect';
import { requireBenchEnvironment, isSharedArrayBufferSupported } from './metrics';
import { updateEntities } from './update';

/**
 * Instance stride is padded to 32 bytes: vec3 offset + vec4 colour + 4 pad.
 * 28 bytes (3 + 4 floats) is legal WebGPU, but it is the one number in this
 * pipeline that could vary per backend, and a stride an implementation rejects
 * surfaces as "nothing renders" with no error of its own. The padding costs
 * entityCount * 4 bytes and removes that question.
 */
export const INSTANCE_FLOATS = 8;
export const INSTANCE_STRIDE = INSTANCE_FLOATS * 4;

/** Frame-audit cadence. Every frame would be the strongest signal, but this is
 *  a benchmark whose frame time is the measurement, so the audit runs at 4 Hz. */
export const AUDIT_EVERY_MS = 250;

/**
 * What `verify.mjs` reads.
 *
 * The counters exist so a verification run can assert on the pipeline that
 * actually executed rather than on the absence of an exception. `sampleFrame`
 * is the one that matters: it copies the canvas texture back and counts pixels
 * that differ from the dominant colour, so "N instances on screen" is a number
 * instead of a claim.
 */
export interface BenchProbe {
  read(): {
    ready: boolean;
    entities: number;
    frames: number;
    indirectDraws: number;
    audits: number;
    lastError: string | null;
    canvas: { width: number; height: number };
  };
  /** Pixels in the front buffer that are not the dominant (background) colour. */
  sampleFrame(): Promise<number>;
}

export interface CanvasLike {
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  devicePixelRatio: number;
  addEventListener(type: string, handler: () => void): void;
  removeEventListener(type: string, handler: () => void): void;
}

/**
 * Everything the bench needs from its host.
 *
 * Injected rather than read from globals for one reason: a bench whose wiring
 * cannot be exercised without a GPU is a bench nobody verifies, and the wiring
 * is where every bug in this experiment actually was. Shader source is an input
 * here for the same reason â€” the browser fetches it, the bench receives it.
 *
 * The device and canvas context are the real WebGPU types, not a structural
 * stand-in. A hand-written `DeviceLike` that looks like `GPUDevice` is not
 * assignable from `GPUDevice` in either direction, because `beginRenderPass`'s
 * descriptor parameter is invariant and `GPUBuffer` carries a brand. The double
 * therefore casts once, in the test, at the boundary of its own knowledge.
 */
export interface BenchEnv {
  device: GPUDevice;
  ctx: GPUCanvasContext;
  format: GPUTextureFormat;
  shaders: { vertex: string; fragment: string };
  canvas: CanvasLike;
}

export interface BenchHandle {
  readonly probe: BenchProbe;
  readonly instanceBuffer: GPUBuffer;
  readonly indirectBuffer: GPUBuffer;
  readonly pipeline: GPURenderPipeline;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly col: Float32Array;
  /** Advances the simulation and issues one draw. Returns dt in seconds. */
  frame(now: number): number;
  dispose(): void;
}

export interface BenchOptions {
  entityCount?: number;
  /**
   * Seed for the initial population. Optional in the browser, where every
   * session is meant to differ; injectable in a test, where the same two
   * sessions are the only way to observe determinism.
   *
   * The PRNG is `Pcg32RandomImpl` from the shared contracts rather than an
   * experiment-local one. The repo already owns a deterministic PRNG whose
   * docblock argues for exactly these properties â€” 2^32 period, `Math.imul`
   * wraparound, zero allocations per draw, `Math.random` forbidden in
   * deterministic paths â€” and a second implementation in an experiment is the
   * "second source of truth" that AGENTS.md Â§2 calls a bug.
   */
  seed?: number;
}

export function requireBenchEnvironment(): void {
  if (!isSharedArrayBufferSupported()) {
    throw new Error(
      "SharedArrayBuffer unavailable â€” the page is not cross-origin isolated. " +
        "vite.config.ts declares COOP/COEP; check the response headers."
    );
  }
}

/**
 * Builds the pipeline and the simulation. Returns a handle whose `frame()` is
 * driven by whoever owns the loop, which in the browser is `requestAnimationFrame`
 * and in a test is a `for` loop.
 */
export function createBench(env: BenchEnv, options: BenchOptions = {}): BenchHandle {
  const entityCount = options.entityCount ?? DEFAULT_ENTITY_COUNT;
  const random = new Pcg32RandomImpl(options.seed ?? 0x9e3779b9);
  const { device, ctx, canvas } = env;
  ctx.configure({ device, format: env.format, alphaMode: "opaque" });

  // The SoA schema. `createBuffers` throws unless the buffer is exactly the
  // expected size, so the views below are guaranteed to be in range â€” which is
  // the invariant the update and upload loops rely on when they index without a
  // default.
  const { pos, vel, col, audit } = createBuffers(entityCount);

  // Positions start inside a half-height band so the first frames of a fresh
  // session cover a spread of the viewport rather than a band along one axis.
  for (let i = 0; i < entityCount; i++) {
    const b = i * 4;
    pos[b]! = random.nextFloat(-1, 1);
    pos[b + 1]! = random.nextFloat(-0.5, 0.5);
    vel[b]! = random.nextFloat(-0.2, 0.2);
    vel[b + 1]! = random.nextFloat(-0.2, 0.2);
    col[b]! = random.next();
    col[b + 1]! = random.next();
    col[b + 2]! = random.next();
    col[b + 3]! = 1.0;
  }

  const instanceBuffer = device.createBuffer({
    label: "instance-data",
    size: entityCount * INSTANCE_STRIDE,
    usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
  });

  const vertexModule = device.createShaderModule({
    label: "quad.vert.wgsl",
    code: env.shaders.vertex,
  });
  const fragmentModule = device.createShaderModule({
    label: "quad.frag.wgsl",
    code: env.shaders.fragment,
  });

  const pipeline = device.createRenderPipeline({
    label: "instanced-quads",
    layout: "auto",
    vertex: {
      module: vertexModule,
      entryPoint: "main",
      buffers: [
        {
          arrayStride: INSTANCE_STRIDE,
          stepMode: "instance",
          attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x3" },
            { shaderLocation: 1, offset: 3 * 4, format: "float32x4" },
          ],
        },
      ],
    },
    fragment: {
      module: fragmentModule,
      entryPoint: "main",
      targets: [{ format: env.format }],
    },
    primitive: { topology: "triangle-list" },
  });

  const indirectBuffer = createIndirectBuffer(device, entityCount);

  // One staging array, allocated once. Allocating a new Float32Array per frame
  // is what a benchmark must not do, and the previous version did exactly that.
  const instanceData = new Float32Array(entityCount * INSTANCE_FLOATS);
  let frames = 0;
  let indirectDraws = 0;
  let audits = 0;
  let lastAudit = 0;
  let lastError: string | null = null;
  let lastNow = 0;
  let disposed = false;

  const onResize = (): void => sizeCanvas();
  canvas.addEventListener("resize", onResize);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    // Removing a listener this module added is part of owning it.
    canvas.removeEventListener("resize", onResize);
    instanceBuffer.destroy();
    indirectBuffer.destroy();
  };

  /**
   * The canvas element defaults to a 300x150 drawing buffer regardless of CSS,
   * so a bench that never sets width/height measures 1/20th of a frame in
   * 1/1000th of the pixels. Sized from the CSS box and capped by the adapter so
   * a 4K display does not silently request a 60 MB texture per frame.
   */
  function sizeCanvas(): void {
    const dpr = Math.min(canvas.devicePixelRatio, 2);
    const w = Math.min(
      Math.floor(canvas.clientWidth * dpr) || 300,
      device.limits.maxTextureDimension2D
    );
    const h = Math.min(
      Math.floor(canvas.clientHeight * dpr) || 150,
      device.limits.maxTextureDimension2D
    );
    canvas.width = w;
    canvas.height = h;
  }

  const uploadInstances = (): void => {
    for (let i = 0; i < entityCount; i++) {
      const b = i * 4;
      const f = i * INSTANCE_FLOATS;
      instanceData[f]! = pos[b]!;
      instanceData[f + 1]! = pos[b + 1]!;
      instanceData[f + 2]! = 0;
      instanceData[f + 3]! = col[b]!;
      instanceData[f + 4]! = col[b + 1]!;
      instanceData[f + 5]! = col[b + 2]!;
      instanceData[f + 6]! = col[b + 3]!;
      instanceData[f + 7]! = 0;
    }
    device.queue.writeBuffer(instanceBuffer, 0, instanceData);
  };

  uploadInstances();
  sizeCanvas();

  /**
   * Reads the front buffer back and reports how many pixels are not the
   * dominant colour.
   *
   * The dominant colour *is* the clear colour: N small quads on a full-window
   * canvas make the background an order of magnitude more common, so "most
   * frequent packed value" needs no knowledge of the clear colour and no
   * assumption about the canvas format's channel order. Comparing against a
   * hard-coded clear colour would pass on a renderer that had swapped red and
   * blue.
   */
  const sampleFrame = async (): Promise<number> => {
    const texture = ctx.getCurrentTexture();
    const w = texture.width;
    const h = texture.height;
    // copyTextureToBuffer requires rows aligned to 256 bytes.
    const bytesPerRow = 256 * Math.ceil((w * 4) / 256);
    const readbackBuffer = device.createBuffer({
      label: "readback",
      size: bytesPerRow * h,
      usage: BufferUsage.COPY_DST | BufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder({ label: "readback-encode" });
    encoder.copyTextureToBuffer(
      { texture },
      { buffer: readbackBuffer, bytesPerRow, rowsPerImage: h },
      [w, h]
    );
    device.queue.submit([encoder.finish()]);
    await readbackBuffer.mapAsync(MapMode.READ);
    const words = new Uint32Array(readbackBuffer.getMappedRange());
    const counts = new Map<number, number>();
    for (let y = 0; y < h; y++) {
      const start = (y * bytesPerRow) / 4;
      for (let i = start; i < start + w; i++) {
        const v = words[i]!;
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
    }
    let background = -1;
    let best = -1;
    for (const [value, count] of counts) {
      if (count > best) {
        best = count;
        background = value;
      }
    }
    let nonBackground = 0;
    for (let y = 0; y < h; y++) {
      const start = (y * bytesPerRow) / 4;
      for (let i = start; i < start + w; i++) if (words[i] !== background) nonBackground++;
    }
    readbackBuffer.unmap();
    readbackBuffer.destroy();
    return nonBackground;
  };

  const probe: BenchProbe = {
    read: () => ({
      ready: !disposed,
      entities: entityCount,
      frames,
      indirectDraws,
      audits,
      lastError,
      canvas: { width: canvas.width, height: canvas.height },
    }),
    sampleFrame,
  };

  const frame = (now: number): number => {
    if (disposed) return 0;
    const dt = lastNow === 0 ? 0 : Math.min(0.05, (now - lastNow) / 1000);
    lastNow = now;

    sizeCanvas();
    updateEntities(pos, vel, dt);
    uploadInstances();

    if (now - lastAudit >= AUDIT_EVERY_MS) {
      lastAudit = now;
      audits += 1;
      try {
        audit(); // throws on an escaped write
      } catch (e) {
        // Record and stop. Continuing to render would overwrite the corrupted
        // state, and the corruption is the finding.
        lastError = String(e);
        return dt;
      }
    }

    const texture = ctx.getCurrentTexture();
    const encoder = device.createCommandEncoder({ label: "frame" });
    const pass = encoder.beginRenderPass({
      label: "quad-pass",
      colorAttachments: [
        {
          view: texture.createView(),
          clearValue: { r: 0.05, g: 0.05, b: 0.08, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, instanceBuffer);
    pass.drawIndirect(indirectBuffer, 0);
    pass.end();
    device.queue.submit([encoder.finish()]);

    frames += 1;
    indirectDraws += 1;
    return dt;
  };

  return {
    probe,
    instanceBuffer,
    indirectBuffer,
    pipeline,
    pos,
    vel,
    col,
    frame,
    dispose,
  };
}
