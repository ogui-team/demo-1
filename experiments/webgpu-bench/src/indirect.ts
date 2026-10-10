/**
 * Indirect draw buffer for instanced draw.
 * WebGPU requires (vertexCount, instanceCount, firstVertex, firstInstance) as uint32 x 4.
 */
export function createIndirectBuffer(device: GPUDevice, instanceCount: number): GPUBuffer {
  const data = new Uint32Array(4);
  data[0] = 6; // 2 triangles quad
  data[1] = instanceCount;
  data[2] = 0;
  data[3] = 0;
  const buf = device.createBuffer({
    label: "indirect-draw",
    size: data.byteLength,
    usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
    mappedAtCreation: true,
  });
  new Uint32Array(buf.getMappedRange()).set(data);
  buf.unmap();
  return buf;
}