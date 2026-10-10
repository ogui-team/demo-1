export type SoAId = number

export interface SoABase {
  ids: Uint32Array
  count: number
  capacity: number
}

export class SoAStore {
  static createBase(capacity: number): SoABase {
    return {
      ids: new Uint32Array(capacity),
      count: 0,
      capacity,
    }
  }

  /**
   * Allocates one backing ArrayBuffer of `byteLength` and merges the typed views
   * the factory builds over it with the id base.
   *
   * `byteLength` is required, not derived from `capacity`: the id array alone is
   * only `capacity * 4` bytes, and a factory that asks for a wider view — three
   * floats of position per entity, say — would construct a TypedArray whose
   * length exceeds its buffer and throw from inside the factory with no hint
   * that the mistake was the buffer size.
   */
  static createSoA<T extends Record<string, ArrayBufferView>>(
    capacity: number,
    byteLength: number,
    build: (buf: ArrayBuffer, capacity: number) => T
  ): SoABase & T {
    if (byteLength < capacity * 4) {
      throw new Error(
        `SoAStore.createSoA: byteLength ${byteLength} cannot hold ${capacity} ids (${capacity * 4} bytes)`
      )
    }
    const buffer = new ArrayBuffer(byteLength)
    const ids = new Uint32Array(buffer, 0, capacity)
    const base: SoABase = { ids, count: 0, capacity }
    const views = build(buffer, capacity)
    return Object.assign(base, views)
  }
}
