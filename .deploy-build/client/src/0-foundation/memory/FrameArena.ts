export class FrameArena {
  private buffer: ArrayBuffer
  private view: Uint8Array
  private offset = 0
  private readonly capacity: number

  constructor(capacityBytes = 64 * 1024 * 1024) {
    this.capacity = capacityBytes
    this.buffer = new ArrayBuffer(capacityBytes)
    this.view = new Uint8Array(this.buffer)
  }

  alloc(size: number, align = 4): number {
    let p = (this.offset + (align - 1)) & ~(align - 1)
    if (p + size > this.capacity) {
      throw new Error(`FrameArena OOM: need ${size} bytes (used ${this.offset})`)
    }
    this.offset = p + size
    return p
  }

  allocF32(count: number, align = 4): { ptr: number; arr: Float32Array } {
    const size = count * 4
    const ptr = this.alloc(size, align)
    return { ptr, arr: new Float32Array(this.buffer, ptr, count) }
  }

  allocU32(count: number, align = 4): { ptr: number; arr: Uint32Array } {
    const size = count * 4
    const ptr = this.alloc(size, align)
    return { ptr, arr: new Uint32Array(this.buffer, ptr, count) }
  }

  allocI32(count: number, align = 4): { ptr: number; arr: Int32Array } {
    const size = count * 4
    const ptr = this.alloc(size, align)
    return { ptr, arr: new Int32Array(this.buffer, ptr, count) }
  }

  reset(): void {
    this.offset = 0
  }

  used(): number {
    return this.offset
  }

  bytes(): ArrayBuffer {
    return this.buffer
  }
}



