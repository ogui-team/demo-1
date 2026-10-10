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

  static createSoA<T extends Record<string, ArrayBufferView>>(
    capacity: number,
    build: (arenaBuf: ArrayBuffer, capacity: number) => T
  ): SoABase & T {
    const base = SoAStore.createBase(capacity)
    const views = build(base.ids.buffer, capacity)
    return Object.assign(base, views)
  }
}
