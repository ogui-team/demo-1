// @vitest-environment happy-dom
// Milestone 15 — material graph: STD140 uniform packing + node census.

import { describe, expect, it } from 'vitest';
import { countNodeTypes, packUniforms } from '@engine/1-kernel/core/public-api';

describe('MaterialGraph', () => {
  it('packs uniforms on 16-byte boundaries', () => {
    const packed = packUniforms([{ name: 'a', size: 4 }, { name: 'b', size: 4 }, { name: 'c', size: 16 }]);
    expect(packed.uniforms[0]).toMatchObject({ name: 'a', offset: 0 });
    expect(packed.uniforms[1]!.offset).toBe(16); // aligned
    expect(packed.uniforms[2]!.offset).toBe(32);
    expect(packed.totalBytes % 16).toBe(0);
  });

  it('counts node types', () => {
    const counts = countNodeTypes([{ id: '1', type: 'constant' }, { id: '2', type: 'texture' }, { id: '3', type: 'constant' }]);
    expect(counts.constant).toBe(2);
    expect(counts.texture).toBe(1);
  });
});