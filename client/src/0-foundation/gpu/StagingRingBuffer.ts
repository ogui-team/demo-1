/**
 * Triple-buffered (by default) staging ring for CPU→GPU uploads.
 *
 * Frame N     : GPU reads   ring 0 (as COPY_SRC)
 * Frame N + 1 : DMA copies  ring 1
 * Frame N + 2 : CPU writes  ring 2 via mapAsync
 *
 * The ring only keeps that promise if the caller advances exactly once per
 * frame with `unmapAndAdvance()`. Mapping a ring that is already mapped, or
 * destroying one that is, throws rather than silently skipping — both are
 * caller bugs that would otherwise surface as a stalled upload with no
 * diagnostic.
 */
import { BufferUsage, MapMode } from './GpuConstants'

export class StagingRingBuffer {
  private readonly rings: GPUBuffer[] = []
  private readonly mappedFlags: boolean[] = []
  private index = 0
  readonly chunkSize: number
  readonly ringCount: number

  constructor(device: GPUDevice, chunkSize: number, count = 3) {
    if (count < 1) {
      throw new Error(`StagingRingBuffer needs at least one ring, got ${count}`)
    }
    if (chunkSize <= 0) {
      throw new Error(`StagingRingBuffer chunkSize must be > 0, got ${chunkSize}`)
    }
    this.chunkSize = chunkSize
    this.ringCount = count
    for (let i = 0; i < count; i++) {
      this.rings.push(
        device.createBuffer({
          size: chunkSize,
          usage: BufferUsage.MAP_WRITE | BufferUsage.COPY_SRC,
          mappedAtCreation: false,
        })
      )
      this.mappedFlags.push(false)
    }
  }

  /** The buffer the CPU should write into this frame. */
  getCurrentBuffer(): GPUBuffer {
    return this.rings[this.index]
  }

  isCurrentMapped(): boolean {
    return this.mappedFlags[this.index]
  }

  /** Maps the current ring and returns a byte view over the whole chunk. */
  async mapCurrent(): Promise<Uint8Array> {
    const ring = this.rings[this.index]
    if (this.mappedFlags[this.index]) {
      throw new Error('StagingRingBuffer.mapCurrent: current ring is already mapped')
    }
    await ring.mapAsync(MapMode.WRITE)
    this.mappedFlags[this.index] = true
    return new Uint8Array(ring.getMappedRange())
  }

  /** Unmaps the current ring and advances to the next one. One frame = one call. */
  unmapAndAdvance(): void {
    const ring = this.rings[this.index]
    if (!this.mappedFlags[this.index]) {
      throw new Error('StagingRingBuffer.unmapAndAdvance: current ring is not mapped')
    }
    ring.unmap()
    this.mappedFlags[this.index] = false
    this.index = (this.index + 1) % this.rings.length
  }

  /**
   * Queues a GPU-side copy of the ring the writer is currently positioned on
   * into `destination`.
   *
   * Call it BEFORE `unmapAndAdvance()` if you want to copy the chunk you just
   * filled, or after it if you want the previous frame's chunk. Buffer-to-buffer
   * copies go through a `GPUCommandEncoder`; there is no method on `GPUBuffer`
   * itself, and `copyBufferToBuffer` cannot take a mapped source.
   */
  copyRingToBuffer(
    encoder: GPUCommandEncoder,
    destination: GPUBuffer,
    sourceOffset = 0,
    destinationOffset = 0,
    size = this.chunkSize
  ): void {
    const ringIndex = this.index
    if (this.mappedFlags[ringIndex]) {
      throw new Error('StagingRingBuffer.copyRingToBuffer: cannot copy a mapped ring')
    }
    if (sourceOffset + size > this.chunkSize || destinationOffset + size > destination.size) {
      throw new Error(
        `StagingRingBuffer.copyRingToBuffer: copy range [${sourceOffset}, ${sourceOffset + size}) ` +
          `exceeds source chunk ${this.chunkSize} or destination buffer ${destination.size}`
      )
    }
    encoder.copyBufferToBuffer(
      this.rings[ringIndex],
      sourceOffset,
      destination,
      destinationOffset,
      size
    )
  }

  destroy(): void {
    for (let i = 0; i < this.rings.length; i++) {
      if (this.mappedFlags[i]) {
        throw new Error(
          `StagingRingBuffer.destroy: ring ${i} is still mapped; unmap before destroying`
        )
      }
    }
    for (const ring of this.rings) {
      ring.destroy()
    }
  }
}
