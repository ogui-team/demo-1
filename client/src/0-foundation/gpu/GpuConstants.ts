/**
 * WebGPU bitflags, as numeric literals.
 *
 * `@webgpu/types` ships the ambient TYPES but not the globals: `GPUBufferUsage`
 * and `GPUMapMode` only exist as runtime objects inside a browser that has
 * WebGPU. Reading them at runtime therefore fails anywhere else — Node, vitest,
 * an SSR pass — with a `ReferenceError` rather than a clear "no GPU here".
 *
 * These values are normative in the WebGPU specification, not implementation
 * details, so they are safe to write down:
 * https://www.w3.org/TR/webgpu/#buffer-usage
 */
export const BufferUsage = {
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
} as const

/** https://www.w3.org/TR/webgpu/#dom-gpumapmode */
export const MapMode = {
  READ: 0x0001,
  WRITE: 0x0002,
} as const
