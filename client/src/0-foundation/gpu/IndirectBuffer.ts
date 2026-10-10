export interface IndirectDrawArgs {
  indexCount: number
  instanceCount: number
  firstIndex: number
  baseVertex: number
  firstInstance: number
}

export class IndirectBuffer {
  readonly buffer: GPUBuffer
  private readonly device: GPUDevice

  constructor(device: GPUDevice, capacity = 1024) {
    this.device = device
    const size = capacity * 20
    this.buffer = device.createBuffer({
      size,
      usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      mappedAtCreation: false,
    })
  }

  writeArgs(index: number, args: IndirectDrawArgs): void {
    const offset = index * 20
    const array = new Uint32Array(5)
    array[0] = args.indexCount
    array[1] = args.instanceCount
    array[2] = args.firstIndex
    array[3] = args.baseVertex
    array[4] = args.firstInstance
    this.device.queue.writeBuffer(this.buffer, offset, array)
  }

  destroy(): void {
    this.buffer.destroy()
  }
}
