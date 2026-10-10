// ArrayBuffer is fine; SharedArrayBuffer requires COOP/COEP headers.
import { createBuffers, ENTITY_COUNT } from "./buffers";
import { createIndirectBuffer } from "./indirect";
import { updateEntities } from "./update";

async function main() {
  const canvas = document.getElementById("c") as HTMLCanvasElement | null;
  const hud = document.getElementById("hud");
  if (!canvas || !hud) throw new Error("missing canvas/hud");

  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("WebGPU adapter not found");
  const device = await adapter.requestDevice();
  if (!device) throw new Error("WebGPU device not found");

  const ctx = canvas.getContext("webgpu");
  if (!ctx) throw new Error("WebGPU context not found");

  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: "opaque" });

  // Init SoA
// ArrayBuffer is fine; SharedArrayBuffer requires COOP/COEP headers.
  const { pos, vel, col } = createBuffers();
  // Seed
  for (let i = 0; i < ENTITY_COUNT; i++) {
    const b = i * 4;
    pos[b + 0] = (Math.random() * 2 - 1);
    pos[b + 1] = (Math.random() * 2 - 1);
    pos[b + 2] = 0.0;
    vel[b + 0] = (Math.random() * 2 - 1) * 0.2;
    vel[b + 1] = (Math.random() * 2 - 1) * 0.2;
    vel[b + 2] = 0;
    col[b + 0] = Math.random();
    col[b + 1] = Math.random();
    col[b + 2] = Math.random();
    col[b + 3] = 1.0;
  }

  // Vertex/index not needed (procedural quad in VS), but we need instance buffer
  // Build instance buffer: interleaved offset(vec3)+color(vec4)
  const instanceStride = (3 + 4) * 4;
  const instanceBuf = device.createBuffer({
    label: "instance-data",
    size: ENTITY_COUNT * instanceStride,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });

  // Shader modules
  const vs = device.createShaderModule({ code: await (await fetch("/shaders/quad.vert.wgsl")).text() });
  const fs = device.createShaderModule({ code: await (await fetch("/shaders/quad.frag.wgsl")).text() });

  const pipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: {
      module: vs,
      entryPoint: "main",
      buffers: [
        {
          arrayStride: instanceStride,
          stepMode: "instance",
          attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x3" }, // offset
            { shaderLocation: 1, offset: 3 * 4, format: "float32x4" }, // color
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
  const depthStencil: GPUTexture | null = null; // keep simple

  const updateInstanceBuffer = () => {
    // Write pos+col into instance buffer
    const dst = new Float32Array(ENTITY_COUNT * (3 + 4));
    for (let i = 0; i < ENTITY_COUNT; i++) {
      const b = i * 4;
      dst[i * 7 + 0] = (pos[b + 0] ?? 0);
      dst[i * 7 + 1] = (pos[b + 1] ?? 0);
      dst[i * 7 + 2] = (pos[b + 2] ?? 0);
      dst[i * 7 + 3] = (col[b + 0] ?? 0);
      dst[i * 7 + 4] = (col[b + 1] ?? 0);
      dst[i * 7 + 5] = (col[b + 2] ?? 0);
      dst[i * 7 + 6] = (col[b + 3] ?? 0);
    }
    device.queue.writeBuffer(instanceBuf, 0, dst);
  };

  let last = performance.now();
  function frame(now: number) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    // CPU update
    updateEntities(pos, vel, dt);
    // Upload
    updateInstanceBuffer();

    const c = ctx!.getCurrentTexture();
    const pass = device.createCommandEncoder();
    const rp = pass.beginRenderPass({
      colorAttachments: [
        { view: c.createView(), clearValue: { r: 0.05, g: 0.05, b: 0.08, a: 1 }, loadOp: "clear", storeOp: "store" },
      ],
    });
    rp.setPipeline(pipeline);
    rp.setVertexBuffer(0, instanceBuf);
    rp.drawIndirect(indirectBuf, 0);
    rp.end();
    device.queue.submit([pass.finish()]);

    if (hud) hud.textContent = `entities: ${ENTITY_COUNT}\ndt: ${dt.toFixed(4)}s`;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

main().catch((e) => {
  const h = document.getElementById("hud");
  if (h) h.textContent = `ERR: ${String(e)}`;
  console.error(e);
});
