/**
 * WebGPU buffer usage flags, as numeric literals.
 *
 * Why not `GPUBufferUsage.VERTEX` etc.: this bench is verified under vitest in
 * Node, where the WebGPU globals do not exist. A module that reads a global it
 * cannot see either throws at import time or — the worse outcome — gets a
 * `typeof x === 'undefined' ? 0 : x` fallback that makes an INDIRECT buffer
 * indistinguishable from an illegal one. These are the values the WebGPU spec
 * fixes, so a literal is exactly as authoritative as the global and has no
 * dependency on where it is imported.
 *
 * Source: WebGPU specification, §GPUBufferUsageFlags.
 */
export const BUFFER_USAGE = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
} as const;

export const MAP_MODE = { READ: 0x0001, WRITE: 0x0002 } as const;
