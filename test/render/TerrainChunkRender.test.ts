// File: test/render/TerrainChunkRender.test.ts
//
// THE TWO BUGS THE EXISTING SUITE COULD NOT HAVE CAUGHT
// -----------------------------------------------------
// Both of these were found by RUNNING the pipeline for the first time, in a
// browser, by eye. Nothing in the repository would have reported either, because
// nothing imported `TerrainChunkRenderer`.
//
//   1. The index range was always the finest tier's. The pool sizes ONE index
//      array for 32x32 and returns its full span for every LOD, having no per-tier
//      offset. A coarse chunk therefore referenced up to 31^2 vertices belonging
//      to the NEXT chunk in the shared buffer — garbage triangles spilling out of
//      every chunk in the outer ring.
//   2. The vertex stride is duplicated between `TerrainChunkPool` (which must stay
//      free of three.js) and `TerrainChunkRenderer`. Widening the layout to add a
//      colour channel and forgetting the mirror is not a type error. It is every
//      chunk rendering nothing, silently.
//
// These need three.js, which is why they live here rather than in the pool's
// own self-test module.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TerrainChunkPool } from '@engine/2-systems/render/world/terrain/TerrainChunkPool';
import { TerrainChunkRenderer } from '@engine/2-systems/render/world/terrain/TerrainChunkRenderer';
import { packSector } from '@engine/1-kernel/core/world/precision/SectorCoordinate';

/** Floats per vertex, as this file independently believes it to be. */
const STRIDE = 13;

function buildChunk(lod: number, sectorX: number, sectorZ: number): {
  pool: TerrainChunkPool;
  geometry: THREE.BufferGeometry;
} {
  const pool = new TerrainChunkPool({ capacity: 8 });
  const scene = new THREE.Scene();
  const renderer = new TerrainChunkRenderer({
    pool,
    scene,
    material: new THREE.MeshLambertMaterial({ vertexColors: true }),
    castShadow: false,
    receiveShadow: false,
  });
  const handle = pool.acquire(packSector({ sx: sectorX, sy: 0, sz: sectorZ }), lod);
  if (handle === null) throw new Error('pool refused the very first acquire');
  const mesh = renderer.createMesh(handle, lod) as { geometry?: THREE.BufferGeometry };
  const geometry = mesh.geometry;
  if (geometry === undefined) throw new Error('chunk mesh carried no geometry');
  // Fill the vertices with a recognisable pattern so an attribute reading at the
  // wrong pitch cannot accidentally look right.
  const range = pool.verticesFor(handle.slot);
  for (let index = 0; index < range.count; index += 1) {
    const base = range.offset + index * STRIDE;
    for (let field = 0; field < STRIDE; field += 1) range.array[base + field] = index * 100 + field;
  }
  return { pool, geometry };
}

describe('TerrainChunkRenderer geometry layout', () => {
  it('reads the vertex stride the pool actually writes', () => {
    const { geometry } = buildChunk(2, 0, 0);
    const position = geometry.getAttribute('position');
    // Vertex 7 must be exactly what was written for vertex 7. A stride mismatch
    // reads a different vertex's data and the assertion fails on the FIRST vertex,
    // let alone the seventh.
    expect(position.getX(7)).toBe(7 * 100 + 0);
    expect(position.getY(7)).toBe(7 * 100 + 1);
    expect(position.getZ(7)).toBe(7 * 100 + 2);
  });

  it('reads every interleaved attribute at its own field offset', () => {
    const { geometry } = buildChunk(2, 0, 0);
    const normal = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    const ao = geometry.getAttribute('aAo');
    const material = geometry.getAttribute('aMaterial');
    const color = geometry.getAttribute('color');

    expect(normal.getX(3)).toBe(3 * 100 + 3);
    expect(uv.getX(3)).toBe(3 * 100 + 6);
    expect(uv.getY(3)).toBe(3 * 100 + 7);
    expect(ao.getX(3)).toBe(3 * 100 + 8);
    expect(material.getX(3)).toBe(3 * 100 + 9);
    expect(color.getX(3)).toBe(3 * 100 + 10);
    expect(color.getY(3)).toBe(3 * 100 + 11);
    expect(color.getZ(3)).toBe(3 * 100 + 12);
  });

  it('scopes a chunk index range to ITS OWN resolution', () => {
    // The bug. Before the fix every LOD took the pool's fixed high-tier span, so a
    // coarse chunk's index range ran past its own vertices into the next chunk's.
    for (const [lod, resolution] of [[0, 8], [1, 16], [2, 32]] as const) {
      const { geometry } = buildChunk(lod, 0, 0);
      const index = geometry.getIndex();
      if (index === null) throw new Error('chunk geometry carried no index');
      const expected = (resolution - 1) * (resolution - 1) * 6;
      expect(index.count).toBe(expected);
      // And no index may reach outside the chunk's own vertex range. This is the
      // assertion that actually names the failure: "count is wrong" is a symptom,
      // "an index points at another chunk" is the bug.
      const highest = Math.max(
        ...Array.from({ length: index.count }, (_, i) => index.getX(i)),
      );
      expect(highest).toBeLessThanOrEqual(resolution * resolution - 1);
    }
  });

  it('keeps two adjacent chunks from sharing index ranges', () => {
    // The failure presented as geometry leaking across a chunk boundary, so the
    // check is on the RANGES rather than on the values: adjacent slots get
    // adjacent, non-overlapping index spans.
    const pool = new TerrainChunkPool({ capacity: 4 });
    const renderer = new TerrainChunkRenderer({
      pool,
      scene: new THREE.Scene(),
      material: new THREE.MeshLambertMaterial({ vertexColors: true }),
      castShadow: false,
      receiveShadow: false,
    });
    const first = pool.acquire(packSector({ sx: 0, sy: 0, sz: 0 }), 2);
    const second = pool.acquire(packSector({ sx: 1, sy: 0, sz: 0 }), 2);
    if (first === null || second === null) throw new Error('pool refused an acquire');

    const a = pool.indicesFor16(first.slot);
    const b = pool.indicesFor16(second.slot);
    expect(b.offset).toBeGreaterThanOrEqual(a.offset + a.count);
  });

  it('places a chunk by its sector, relative to the render origin', () => {
    // The floating-origin contract, in one assertion: a chunk created before a
    // re-base is wrong in world space and right in render space, so the transform
    // is re-derived every frame rather than written once.
    const pool = new TerrainChunkPool({ capacity: 4 });
    const renderer = new TerrainChunkRenderer({
      pool,
      scene: new THREE.Scene(),
      material: new THREE.MeshLambertMaterial({ vertexColors: true }),
      castShadow: false,
      receiveShadow: false,
    });
    const handle = pool.acquire(packSector({ sx: 3, sy: 0, sz: -2 }), 0);
    if (handle === null) throw new Error('pool refused an acquire');
    const mesh = renderer.createMesh(handle, 0);
    const group = (mesh as { group?: THREE.Object3D }).group;
    if (group === undefined) throw new Error('chunk mesh carried no group');

    // Identity origin: the chunk sits at its own sector corner.
    TerrainChunkRenderer.applyOrigin(mesh, 3, -2, 0, 0, 0);
    expect(group.position.x).toBe(3 * 4096);
    // `-originY` with a zero origin is NEGATIVE zero, and `Object.is(-0, 0)` is
    // false. Comparing an exact position against an exact zero is the wrong tool
    // here; the quantity is a float32 that arrived through arithmetic.
    expect(group.position.y).toBeCloseTo(0, 6);
    expect(group.position.z).toBe(-2 * 4096);

    // After a re-base, the same chunk moves by exactly the origin.
    TerrainChunkRenderer.applyOrigin(mesh, 3, -2, 12288, 512, -8192);
    expect(group.position.x).toBe(3 * 4096 - 12288);
    expect(group.position.y).toBeCloseTo(-512, 6);
    expect(group.position.z).toBe(-2 * 4096 + 8192);
  });
});