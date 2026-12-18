import { describe, expect, it } from 'vitest';
import { TerrainChunkTripleBuffer, type ChunkPayload } from '../../client/src/workers/TerrainChunkTripleBuffer';

function payload(tag: number): ChunkPayload {
  return {
    positions: new Float32Array([tag, 0, 0]),
    colors: new Float32Array([tag]),
    uvs: new Float32Array([0, 0]),
    indices: new Uint32Array([1]),
  };
}

describe('TerrainChunkTripleBuffer (E24)', () => {
  it('publishes a complete payload and reads it back stable', () => {
    const b = new TerrainChunkTripleBuffer(1);
    const slot = b.beginWrite();
    expect(slot).toBeGreaterThanOrEqual(0);
    b.write(slot, payload(7));
    const read = b.read();
    expect(read).not.toBeNull();
    expect(read!.positions[0]).toBe(7);
  });

  it('never exposes a partially written slot (write is atomic replace)', () => {
    const b = new TerrainChunkTripleBuffer(1);
    const slot = b.beginWrite();
    expect(b.read()).toBeNull(); // nothing published yet
    b.write(slot, payload(1));
    expect(b.read()!.positions[0]).toBe(1);
  });

  it('rotates across the configured buffer count', () => {
    const b = new TerrainChunkTripleBuffer(1, { bufferCount: 3 });
    expect(b.bufferCount).toBe(3);
    const s1 = b.beginWrite();
    b.write(s1, payload(1));
    expect(b.read()!.positions[0]).toBe(1);
    // a second write should still be readable as the newest
    const s2 = b.beginWrite();
    if (s2 >= 0) b.write(s2, payload(2));
    expect(b.read()!.positions[0]).toBe(2);
  });

  it('works in the non-atomic fallback path (no crossOriginIsolated)', () => {
    const b = new TerrainChunkTripleBuffer(1, { atomic: false });
    const slot = b.beginWrite();
    expect(slot).toBeGreaterThanOrEqual(0);
    b.write(slot, payload(9));
    expect(b.read()!.positions[0]).toBe(9);
    // rotation still works in the simple path
    const slot2 = b.beginWrite();
    if (slot2 >= 0) b.write(slot2, payload(11));
    expect(b.read()!.positions[0]).toBe(11);
    expect(b.filledSlots).toBeGreaterThanOrEqual(1);
  });

  it('dispose clears buffers', () => {
    const b = new TerrainChunkTripleBuffer(1);
    const slot = b.beginWrite();
    b.write(slot, payload(5));
    expect(b.filledSlots).toBe(1);
    b.dispose();
    expect(b.read()).toBeNull();
  });
});
