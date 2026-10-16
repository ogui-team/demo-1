import { BufferUsage } from "@engine/0-foundation/gpu/GpuConstants";

/**
 * The procedural quad in quad.vert.wgsl: two triangles. It is not part of the
 * indirect draw's parameters, so it is named here only to give one source for
 * the "where does 6 come from" question.
 */
export const QUAD_VERTEX_COUNT = 6;

/**
 * The indirect-draw buffer.
 *
 * WebGPU reads four uint32s before the first vertex: vertexCount,
 * instanceCount, firstVertex, firstInstance. They are the draw call's own
 * parameters, on the GPU, so a CPU that only decides *how many* instances exist
 * never re-encodes a command. That is the entire point of the instanced form.
 *
 * Written through a mapped range because `mappedAtCreation` makes the initial
 * contents part of the buffer's creation: there is no queue ordering between
 * "write" and "first draw" left to get wrong.
 */
export function createIndirectBuffer(device: GPUDevice, instanceCount: number): GPUBuffer {
  const data = new Uint32Array([
    QUAD_VERTEX_COUNT,
    instanceCount,
    0, // firstVertex
    0, // firstInstance
  ]);

  const buffer = device.createBuffer({
    label: "indirect-draw",
    size: data.byteLength,
    usage: BufferUsage.INDIRECT | BufferUsage.COPY_DST,
    mappedAtCreation: true,
  });
  new Uint32Array(buffer.getMappedRange()).set(data);
  buffer.unmap();
  return buffer;
}


