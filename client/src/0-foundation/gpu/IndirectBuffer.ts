/**
 * WebGPU `drawIndexedIndirect` argument layout: five consecutive u32 values
 * (indexCount, instanceCount, firstIndex, baseVertex, firstInstance).
 * A compute shader writes these in VRAM and the CPU issues exactly one draw.
 */
export const DRAW_ARGS_STRIDE = 20

import { BufferUsage } from './GpuConstants'

export interface IndirectDrawArgs {
  indexCount: number
  instanceCount: number
  firstIndex: number
  baseVertex: number
  firstInstance: number
}

export class IndirectBuffer {
  readonly buffer: GPUBuffer
  readonly capacity: number
  private readonly device: GPUDevice

  constructor(device: GPUDevice, capacity = 1024) {
    this.device = device
    this.capacity = capacity
    this.buffer = device.createBuffer({
      size: capacity * DRAW_ARGS_STRIDE,
      usage: BufferUsage.INDIRECT | BufferUsage.STORAGE | BufferUsage.COPY_DST,
      mappedAtCreation: false,
    })
  }

  writeArgs(index: number, args: IndirectDrawArgs): void {
    if (index < 0 || index >= this.capacity) {
      throw new Error(
        `IndirectBuffer.writeArgs index ${index} out of range 0..${this.capacity - 1}`
      )
    }
    const array = new Uint32Array(5)
    array[0] = args.indexCount
    array[1] = args.instanceCount
    array[2] = args.firstIndex
    array[3] = args.baseVertex
    array[4] = args.firstInstance
    this.device.queue.writeBuffer(this.buffer, index * DRAW_ARGS_STRIDE, array)
  }

  destroy(): void {
    this.buffer.destroy()
  }
}


