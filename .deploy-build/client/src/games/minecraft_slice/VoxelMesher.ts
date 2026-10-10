/**
 * VoxelMesher
 * ===========
 * Builds per-chunk vertex data. Pure maths, no THREE: it returns typed arrays
 * and `VoxelWorldRenderer` is the only thing that knows about buffers.
 *
 * Two passes per chunk (opaque and transparent) so water and glass can be drawn
 * with blending and depth-write off without a sorting pass.
 *
 * Face culling rule: a face is emitted when the neighbour is not opaque, and for
 * liquid blocks also when the neighbour is not the same liquid (otherwise the
 * inside of a lake would emit ~2x its worth of invisible quads).
 */

import {
  FACE_SHADE,
  getBlockDef,
  hexToRgb,
  type BlockId,
} from './VoxelBlocks';
import { CHUNK_HEIGHT, CHUNK_SIZE, type VoxelWorld } from './VoxelWorld';

export interface ChunkMeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  /** Faces emitted — the only number worth asserting in a test. */
  faceCount: number;
}

export const EMPTY_CHUNK_MESH: ChunkMeshData = {
  positions: new Float32Array(0),
  normals: new Float32Array(0),
  colors: new Float32Array(0),
  indices: new Uint32Array(0),
  faceCount: 0,
};

type FaceKey = 'top' | 'bottom' | 'east' | 'west' | 'south' | 'north';

interface FaceDefinition {
  readonly key: FaceKey;
  readonly dir: readonly [number, number, number];
  /** Corner offsets in CCW order seen from outside the block. */
  readonly corners: ReadonlyArray<readonly [number, number, number]>;
}

const FACES: readonly FaceDefinition[] = [
  {
    key: 'east',
    dir: [1, 0, 0],
    corners: [
      [1, 1, 1],
      [1, 0, 1],
      [1, 0, 0],
      [1, 1, 0],
    ],
  },
  {
    key: 'west',
    dir: [-1, 0, 0],
    corners: [
      [0, 1, 0],
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
    ],
  },
  {
    key: 'top',
    dir: [0, 1, 0],
    corners: [
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 0],
    ],
  },
  {
    key: 'bottom',
    dir: [0, -1, 0],
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
  },
  {
    key: 'south',
    dir: [0, 0, 1],
    corners: [
      [1, 1, 1],
      [0, 1, 1],
      [0, 0, 1],
      [1, 0, 1],
    ],
  },
  {
    key: 'north',
    dir: [0, 0, -1],
    corners: [
      [0, 1, 0],
      [1, 1, 0],
      [1, 0, 0],
      [0, 0, 0],
    ],
  },
];

class MeshAccumulator {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];
  private faces = 0;

  addFace(
    face: FaceDefinition,
    ox: number,
    oy: number,
    oz: number,
    r: number,
    g: number,
    b: number,
  ): void {
    const base = this.positions.length / 3;
    const [nx, ny, nz] = face.dir;
    for (const [cx, cy, cz] of face.corners) {
      this.positions.push(ox + cx, oy + cy, oz + cz);
      this.normals.push(nx, ny, nz);
      this.colors.push(r, g, b);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    this.faces++;
  }

  build(): ChunkMeshData {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      colors: new Float32Array(this.colors),
      indices: new Uint32Array(this.indices),
      faceCount: this.faces,
    };
  }

  get isEmpty(): boolean {
    return this.faces === 0;
  }
}

/**
 * A face is emitted unless the neighbour hides it.
 *
 * The same-id case matters most: two adjacent stone blocks share a face that
 * neither can see, and emitting it doubles the triangle count of every solid
 * region in the world. Same for two water blocks and two glass blocks.
 */
function shouldEmitFace(
  world: VoxelWorld,
  x: number,
  y: number,
  z: number,
  block: BlockId,
  face: FaceDefinition,
): boolean {
  const neighbour = world.getBlock(
    x + face.dir[0],
    y + face.dir[1],
    z + face.dir[2],
  );
  if (neighbour === block) return false;
  return !getBlockDef(neighbour).opaque;
}

function faceColor(block: BlockId, face: FaceDefinition): [number, number, number] {
  const def = getBlockDef(block);
  const hex = face.key === 'top'
    ? def.colorTop
    : face.key === 'bottom'
      ? def.colorBottom
      : def.colorSide;
  const [r, g, b] = hexToRgb(hex);
  const shade = FACE_SHADE[face.key];
  return [r * shade, g * shade, b * shade];
}

export interface ChunkMeshPasses {
  opaque: ChunkMeshData;
  transparent: ChunkMeshData;
}

export function buildChunkMesh(world: VoxelWorld, cx: number, cz: number): ChunkMeshPasses {
  const opaque = new MeshAccumulator();
  const transparent = new MeshAccumulator();
  const originX = cx * CHUNK_SIZE;
  const originZ = cz * CHUNK_SIZE;

  for (let y = 0; y < CHUNK_HEIGHT; y++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const block = world.getBlock(originX + lx, y, originZ + lz);
        if (block === 0) continue;

        const target = getBlockDef(block).transparent ? transparent : opaque;
        const wx = originX + lx;
        const wz = originZ + lz;

        for (const face of FACES) {
          if (!shouldEmitFace(world, wx, y, wz, block, face)) continue;
          const [r, g, b] = faceColor(block, face);
          target.addFace(face, lx, y, lz, r, g, b);
        }
      }
    }
  }

  return {
    opaque: opaque.isEmpty ? EMPTY_CHUNK_MESH : opaque.build(),
    transparent: transparent.isEmpty ? EMPTY_CHUNK_MESH : transparent.build(),
  };
}
