// File: client/src/1-kernel/core/material/MaterialGraph.ts
//
// Milestone 15 — material graph core: node kinds + STD140 uniform buffer packing
// (16-byte alignment). Codegen to WGSL/GLSL is a documented stub; the packing is
// real and testable.

export type MaterialNodeType = 'constant' | 'texture' | 'math' | 'uv' | 'output';
export interface MaterialNode { id: string; type: MaterialNodeType; value?: number }

export interface UniformSpec { name: string; size: number } // size in bytes (4/8/16)
export interface PackedUniform { name: string; offset: number; size: number }
export interface PackedBuffer { uniforms: PackedUniform[]; totalBytes: number }

const align = (value: number, to: number): number => Math.ceil(value / to) * to;

/**
 * Pack uniforms with STD140-style 16-byte struct alignment: each uniform starts
 * at the next 16-byte boundary; scalars/vec2 still occupy their size but the
 * next uniform re-aligns. Returns offsets + total buffer size.
 */
export function packUniforms(specs: UniformSpec[]): PackedBuffer {
  const uniforms: PackedUniform[] = [];
  let offset = 0;
  for (const spec of specs) {
    offset = align(offset, 16);
    uniforms.push({ name: spec.name, offset, size: spec.size });
    offset += spec.size;
  }
  return { uniforms, totalBytes: align(offset, 16) };
}

/** Count nodes by type (for a material-graph debug panel). */
export function countNodeTypes(nodes: readonly MaterialNode[]): Record<MaterialNodeType, number> {
  const counts: Record<MaterialNodeType, number> = { constant: 0, texture: 0, math: 0, uv: 0, output: 0 };
  for (const node of nodes) counts[node.type] += 1;
  return counts;
}