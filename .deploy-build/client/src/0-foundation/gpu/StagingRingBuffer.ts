export interface StagingRing {
  buffer: GPUBuffer
  mapped: boolean
}

export class StagingRingBuffer {
  private rings: StagingRing[] = []
  private index = 0
  private readonly device: GPUDevice
  private readonly chunkSize: number

  constructor(device: GPUDevice, chunkSize: number, count = 3) {
    this.device = device
    this.chunkSize = chunkSize
    for (let i = 0; i < count; i++) {
      this.rings.push({
        buffer: device.createBuffer({
          size: chunkSize,
          usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
          mappedAtCreation: false,
        }),
        mapped: false,
      })
    }
  }

  getCurrent(): StagingRing {
    return this.rings[this.index]
  }

  next(): void {
    this.index = (this.index + 1) % this.rings.length
  }

  async mapCurrent(): Promise<ArrayBuffer | null> {
    const ring = this.getCurrent()
    if (ring.mapped) {
      return null
    }
    await ring.buffer.mapAsync(GPUMapMode.WRITE)
    ring.mapped = true
    return ring.buffer.getMappedRange()
  }

  unmapCurrent(): void {
    const ring = this.getCurrent()
    if (!ring.mapped) {
      return
    }
    ring.buffer.unmap()
    ring.mapped = false
  }

  destroy(): void {
    for (const r of this.rings) {
      if (!r.mapped) {
        r.buffer.destroy()
      }
    }
  }
}
