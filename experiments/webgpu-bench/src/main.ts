import { createBuffers, ENTITY_COUNT, isSharedArrayBufferSupported } from "./buffers";
import { createIndirectBuffer } from "./indirect";
import { updateEntities } from "./update";

/**
 * Instance stride is padded to 32 bytes: vec3 offset + vec4 colour + 4 pad.
 * 28 bytes (3 + 4 floats) is legal WebGPU, but it is the one number in this
 * pipeline that could vary per backend, and a stride the implementation
 * rejects surfaces as "nothing renders" with no error of its own. The padding
 * costs 1000 * 4 bytes and removes that question.
 */
const INSTANCE_FLOATS = 8;
const INSTANCE_STRIDE = INSTANCE_FLOATS * 4;

/** Frame-audit cadence. Every frame would be the strongest signal but this is
 *  a benchmark whose frame time is the measurement, so the audit runs at 4 Hz. */
const AUDIT_EVERY_MS = 250;

function requireEnvironment(): void {
  if (!isSharedArrayBufferSupported()) {
    throw new Error(
      "SharedArrayBuffer unavailable — the page is not cross-origin isolated. " +
        "vite.config.ts declares COOP/COEP; check the response headers."
    );
  }
  if (!navigator.gpu) {
    throw new Error("WebGPU unavailable (navigator.gpu is undefined).");
  }
}

async function main(): Promise<void> {
  requireEnvironment();

  const canvas = document.getElementById("c") as HTMLCanvasElement | null;
  const hudEl = document.getElementById("hud");
  if (!canvas || !hudEl) throw new Error("missing canvas/hud");
  // `hudEl` is `HTMLElement` from here on; the old code re-narrowed `hud` inside
  // a promise callback, where TypeScript correctly loses the earlier guard.
  const hud: HTMLElement = hudEl;

  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("WebGPU adapter not found");
  const device = await adapter.requestDevice();
  if (!device) throw new Error("WebGPU device not found");

  const ctx = canvas.getContext("webgpu");
  if (!ctx) throw new Error("WebGPU context not found");

  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: "opaque" });

  // The SoA schema. `createBuffers` throws unless the buffer is exactly the
  // expected size and the canary words are writable, so the views below are
  // guaranteed to be in range — which is the invariant the update and upload
  // loops rely on when they index without a default.
  const { pos, vel, col, audit } = createBuffers();

  for (let i = 0; i < ENTITY_COUNT; i++) {
    const b = i * 4;
    pos[b]! = Math.random() * 2 - 1;
    pos[b + 1]! = Math.random() * 2 - 1;
    vel[b]! = (Math.random() * 2 - 1) * 0.2;
    vel[b + 1]! = (Math.random() * 2 - 1) * 0.2;
    col[b]! = Math.random();
    col[b + 1]! = Math.random();
    col[b + 2]! = Math.random();
    col[b + 3]! = 1.0;
  }

  const instanceBuf = device.createBuffer({
    label: "instance-data",
    size: ENTITY_COUNT * INSTANCE_STRIDE,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });

  const vs = device.createShaderModule({
    code: await (await fetch("/shaders/quad.vert.wgsl")).text(),
  });
  const fs = device.createShaderModule({
    code: await (await fetch("/shaders/quad.frag.wgsl")).text(),
  });

  const pipeline = device.createRenderPipeline({
    label: "instanced-quads",
    layout: "auto",
    vertex: {
      module: vs,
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
      module: fs,
      entryPoint: "main",
      targets: [{ format }],
    },
    primitive: { topology: "triangle-list" },
  });

  const indirectBuf = createIndirectBuffer(device, ENTITY_COUNT);

  // One staging array, allocated once. Allocating a new Float32Array per frame
  // is what a benchmark must not do, and the previous version did exactly that.
  const instanceData = new Float32Array(ENTITY_COUNT * INSTANCE_FLOATS);
  let lastAudit = 0;

  const uploadInstances = (): void => {
    for (let i = 0; i < ENTITY_COUNT; i++) {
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
    device.queue.writeBuffer(instanceBuf, 0, instanceData);
  };

  uploadInstances();

  let last = performance.now();
  function frame(now: number): void {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    updateEntities(pos, vel, dt);
    uploadInstances();

    if (now - lastAudit >= AUDIT_EVERY_MS) {
      lastAudit = now;
      audit(); // throws on an escaped write
    }

    const c = ctx!.getCurrentTexture();
    const pass = device.createCommandEncoder({ label: "frame" });
    const rp = pass.beginRenderPass({
      label: "quad-pass",
      colorAttachments: [
        {
          view: c.createView(),
          clearValue: { r: 0.05, g: 0.05, b: 0.08, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    rp.setPipeline(pipeline);
    rp.setVertexBuffer(0, instanceBuf);
    rp.drawIndirect(indirectBuf, 0);
    rp.end();
    device.queue.submit([pass.finish()]);

    hud.textContent = `entities: ${ENTITY_COUNT}\ndt: ${dt.toFixed(4)}s`;
    requestAnimationFrame(frame);
  }

  // Surface a device-level failure (context loss, OOM) rather than silently
  // stopping the loop: rAF keeps running, so a stuck canvas would otherwise
  // look like a slow scene.
  device.lost.then((info) => {
    hud.textContent = `GPU DEVICE LOST: ${info.reason} — ${info.message}`;
  });

  requestAnimationFrame(frame);
}

main().catch((e) => {
  const h = document.getElementById("hud");
  if (h) h.textContent = `ERR: ${String(e)}`;
  console.error(e);
});
