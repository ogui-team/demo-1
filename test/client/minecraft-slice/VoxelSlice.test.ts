import { describe, expect, it } from 'vitest';

// Three levels up, not two: this file is `test/client/minecraft-slice/`, so `../../`
// lands on `test/client/` — which has no `src`. The path that resolves is the one
// below, and getting it wrong makes the whole file fail on its first import.
import { AIR, BLOCK, HOTBAR_BLOCKS, getBlockDef, isSolidBlock } from '../../../client/src/games/minecraft_slice/VoxelBlocks';
import {
  CHUNK_HEIGHT,
  SEA_LEVEL,
  VoxelWorld,
  boxesOverlap,
  boxFromBody,
} from '../../../client/src/games/minecraft_slice/VoxelWorld';
import { buildChunkMesh } from '../../../client/src/games/minecraft_slice/VoxelMesher';
import {
  DEFAULT_PLAYER_PHYSICS,
  VoxelBodyPhysics,
  createBody,
  type VoxelBody,
} from '../../../client/src/games/minecraft_slice/VoxelBodyPhysics';

/**
 * The Minecraft slice's pure layer.
 *
 * Everything asserted here used to be "just try it in the browser": a face-cull
 * bug shows up as a lake made of invisible interior quads, a step-up bug shows
 * up as a player who cannot climb a one-block ledge. Both are cheap to assert and
 * expensive to eyeball, so the world, the mesher and the collision solver are
 * pinned here. The THREE-facing renderer and the runtime are deliberately out of
 * scope for this file.
 */

function flatWorld(seed = 7): VoxelWorld {
  return new VoxelWorld({ seed, radiusInChunks: 1, generate: false });
}

function fill(world: VoxelWorld, id: number, y: number, xs: number[], zs: number[]): void {
  for (let z = zs[0]; z <= zs[1]; z++) {
    for (let x = xs[0]; x <= xs[1]; x++) {
      world.setBlock(x, y, z, id);
    }
  }
}

/** Runs the solver for `seconds` at a fixed step, like a 60 Hz frame. */
function simulate(
  physics: VoxelBodyPhysics,
  body: VoxelBody,
  seconds: number,
  intent: Parameters<VoxelBodyPhysics['integrate']>[2],
  yaw = 0,
): void {
  const step = 1 / 60;
  for (let t = 0; t < seconds; t += step) {
    physics.integrate(body, step, intent, yaw);
  }
}

describe('VoxelBlocks palette', () => {
  it('separates solidity from opacity, because the mesher and the solver read different properties', () => {
    expect(isSolidBlock(BLOCK.STONE)).toBe(true);
    expect(getBlockDef(BLOCK.STONE).opaque).toBe(true);

    expect(isSolidBlock(BLOCK.WATER)).toBe(false);
    expect(getBlockDef(BLOCK.WATER).opaque).toBe(false);

    expect(isSolidBlock(BLOCK.GLASS)).toBe(true);
    expect(getBlockDef(BLOCK.GLASS).opaque).toBe(false);

    expect(isSolidBlock(AIR)).toBe(false);
  });

  it('offers a hotbar that is entirely placeable', () => {
    expect(HOTBAR_BLOCKS.length).toBeGreaterThan(0);
    for (const id of HOTBAR_BLOCKS) {
      expect(id).not.toBe(AIR);
      expect(getBlockDef(id).label.length).toBeGreaterThan(0);
    }
  });
});

describe('VoxelWorld terrain', () => {
  it('is deterministic for a seed — the same seed must rebuild the same world', () => {
    const a = new VoxelWorld({ seed: 4242, radiusInChunks: 1 });
    const b = new VoxelWorld({ seed: 4242, radiusInChunks: 1 });
    const other = new VoxelWorld({ seed: 4243, radiusInChunks: 1 });

    let compared = 0;
    let differingFromOtherSeed = 0;
    for (let x = -12; x <= 12; x += 3) {
      for (let z = -12; z <= 12; z += 3) {
        expect(a.heightAt(x, z)).toBe(b.heightAt(x, z));
        if (a.heightAt(x, z) !== other.heightAt(x, z)) differingFromOtherSeed++;
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(50);
    // Otherwise "deterministic" would also be satisfied by a constant world.
    expect(differingFromOtherSeed).toBeGreaterThan(0);
  });

  it('always has bedrock at y=0 and air above the build limit', () => {
    const world = new VoxelWorld({ seed: 99, radiusInChunks: 1 });
    for (let x = -8; x <= 8; x += 4) {
      expect(world.getBlock(x, 0, 0)).toBe(BLOCK.BEDROCK);
    }
    expect(world.getBlock(0, CHUNK_HEIGHT, 0)).toBe(AIR);
    expect(world.getBlock(0, -1, 0)).toBe(BLOCK.BEDROCK);
  });

  it('flattens a spawn pad above the water line so a fresh world never drowns the player', () => {
    const world = new VoxelWorld({ seed: 7, radiusInChunks: 2 });
    expect(world.spawn.y).toBeGreaterThan(SEA_LEVEL);
    const ground = world.getBlock(Math.floor(world.spawn.x), Math.floor(world.spawn.y) - 1, Math.floor(world.spawn.z));
    expect(isSolidBlock(ground)).toBe(true);
    expect(ground).not.toBe(BLOCK.WATER);
  });

  it('rejects edits outside the generated world and accepts edits inside it', () => {
    const world = flatWorld();
    expect(world.setBlock(0, 5, 0, BLOCK.STONE)).toBe(true);
    expect(world.getBlock(0, 5, 0)).toBe(BLOCK.STONE);

    const far = world.radiusInChunks * 16 + 64;
    expect(world.setBlock(far, 5, 0, BLOCK.STONE)).toBe(false);
    expect(world.setBlock(0, CHUNK_HEIGHT + 1, 0, BLOCK.STONE)).toBe(false);
    expect(world.setBlock(0, -1, 0, BLOCK.STONE)).toBe(false);
  });

  it('marks the edited chunk and its neighbour dirty so border faces get rebuilt', () => {
    const world = flatWorld();
    world.clearDirty(0, 0);
    world.clearDirty(-1, 0);
    world.clearDirty(0, 1);

    // Interior column: lx and lz are both off the borders, so only chunk (0, 0).
    // (x=0 would ALSO dirty (-1, 0) — the border rule is not optional, which is
    // why this uses 4 rather than 0.)
    world.setBlock(4, 5, 4, BLOCK.STONE);
    expect(world.getDirtyChunkCount()).toBe(1);

    // z=15 is the last row of chunk (0, 0), so the +Z neighbour joins the set.
    world.setBlock(4, 6, 15, BLOCK.STONE);
    expect(world.getDirtyChunkCount()).toBe(2);
  });

  it('treats the world edge as solid so a body cannot walk off into the void', () => {
    const world = flatWorld();
    expect(world.isInsideWorldXZ(0, 0)).toBe(true);
    const outside = world.radiusInChunks * 16 + 8;
    expect(world.isInsideWorldXZ(outside, 0)).toBe(false);
    expect(world.isBoxSolid({
      minX: outside, minY: 1, minZ: -1,
      maxX: outside + 1, maxY: 2, maxZ: 1,
    })).toBe(true);
  });
});

describe('VoxelWorld raycast', () => {
  it('hits the first solid block and reports the face normal', () => {
    const world = flatWorld();
    world.setBlock(0, 2, 0, BLOCK.STONE);

    const hit = world.raycast({ x: 0.5, y: 10, z: 0.5 }, { x: 0, y: -1, z: 0 }, 20);
    expect(hit).not.toBeNull();
    if (!hit) throw new Error('expected a raycast hit');

    expect(hit.x).toBe(0);
    expect(hit.y).toBe(2);
    expect(hit.z).toBe(0);
    expect(hit.block).toBe(BLOCK.STONE);
    expect(hit.normal).toEqual({ x: 0, y: 1, z: 0 });
    // The ray starts inside cell y=10 and stops on the top face of the block at
    // y=2, i.e. world y=3 — so 10 - 3, not 10 - 2.
    expect(hit.distance).toBeCloseTo(10 - 3, 3);
  });

  it('returns null for empty sky and for rays that stop short', () => {
    const world = flatWorld();
    expect(world.raycast({ x: 0.5, y: 10, z: 0.5 }, { x: 0, y: 1, z: 0 }, 20)).toBeNull();
    expect(world.raycast({ x: 0.5, y: 10, z: 0.5 }, { x: 0, y: -1, z: 0 }, 2)).toBeNull();
  });

  it('places new blocks in the empty cell the normal points at', () => {
    const world = flatWorld();
    world.setBlock(3, SEA_LEVEL, -4, BLOCK.STONE);
    const hit = world.raycast({ x: 3.5, y: 30, z: -3.5 }, { x: 0, y: -1, z: 0 }, 40);
    expect(hit).not.toBeNull();
    const cell = world.getPlacementCell(hit!);
    expect(cell).toEqual({ x: 3, y: SEA_LEVEL + 1, z: -4 });
    expect(world.canPlaceAt(cell.x, cell.y, cell.z, [])).toBe(true);
  });

  it('refuses to place into an occupied cell or into a body', () => {
    const world = flatWorld();
    expect(world.canPlaceAt(2, 3, 2, [])).toBe(true);

    world.setBlock(2, 3, 2, BLOCK.STONE);
    expect(world.canPlaceAt(2, 3, 2, [])).toBe(false);

    const standing = new VoxelWorld({ seed: 1, radiusInChunks: 1, generate: false });
    const body = { x: 6.5, y: 5, z: 6.5, width: 0.6, height: 1.8 };
    expect(standing.canPlaceAt(6, 5, 6, [boxFromBody(body, body.width, body.height)])).toBe(false);
  });
});

describe('boxesOverlap', () => {
  it('is exclusive on touching faces, so a body can stand on a block', () => {
    const block = { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 };
    const standing = boxFromBody({ x: 0.5, y: 1, z: 0.5 }, 0.6, 1.8);
    expect(boxesOverlap(block, standing)).toBe(false);

    const inside = boxFromBody({ x: 0.5, y: 0.5, z: 0.5 }, 0.6, 1.8);
    expect(boxesOverlap(block, inside)).toBe(true);
  });
});

describe('VoxelMesher face culling', () => {
  it('emits six faces for an isolated block', () => {
    const world = flatWorld();
    world.setBlock(8, 6, 8, BLOCK.STONE);
    const { opaque } = buildChunkMesh(world, 0, 0);
    expect(opaque.faceCount).toBe(6);
    expect(opaque.positions.length).toBe(6 * 4 * 3);
    expect(opaque.indices.length).toBe(6 * 6);
  });

  it('drops the two shared faces between adjacent blocks', () => {
    const world = flatWorld();
    world.setBlock(8, 6, 8, BLOCK.STONE);
    world.setBlock(9, 6, 8, BLOCK.STONE);
    const { opaque } = buildChunkMesh(world, 0, 0);
    // 6 + 6 minus the two faces the pair hides from each other.
    expect(opaque.faceCount).toBe(10);
  });

  it('culls against the neighbour chunk, not against the chunk border', () => {
    const world = flatWorld();
    // x=15 is the last column of chunk 0, x=16 the first of chunk 1.
    world.setBlock(15, 6, 8, BLOCK.STONE);
    world.setBlock(16, 6, 8, BLOCK.STONE);

    expect(buildChunkMesh(world, 0, 0).opaque.faceCount).toBe(5);
    expect(buildChunkMesh(world, 1, 0).opaque.faceCount).toBe(5);
  });

  it('routes transparent blocks into their own pass', () => {
    const world = flatWorld();
    world.setBlock(4, 6, 4, BLOCK.WATER);
    const passes = buildChunkMesh(world, 0, 0);
    expect(passes.opaque.faceCount).toBe(0);
    expect(passes.transparent.faceCount).toBe(6);
  });
});

describe('VoxelBodyPhysics', () => {
  function floorWorld(): VoxelWorld {
    const world = flatWorld();
    fill(world, BLOCK.STONE, 0, [-16, 15], [-16, 15]);
    return world;
  }

  it('falls and comes to rest on the ground instead of sinking through it', () => {
    const world = floorWorld();
    const physics = new VoxelBodyPhysics(world, DEFAULT_PLAYER_PHYSICS);
    const body = createBody({ x: 0.5, y: 12, z: 0.5 }, 0.6, 1.8);

    simulate(physics, body, 3, { forward: 0, strafe: 0, jump: false, sprint: false });

    expect(body.position.y).toBeCloseTo(1, 2);
    expect(body.onGround).toBe(true);
    expect(Math.abs(body.velocity.y)).toBeLessThan(0.001);
  });

  it('jumps only from the ground and actually gains height', () => {
    const world = floorWorld();
    const physics = new VoxelBodyPhysics(world, DEFAULT_PLAYER_PHYSICS);
    const body = createBody({ x: 0.5, y: 1, z: 0.5 }, 0.6, 1.8);

    // Settle first: `onGround` is what gates the jump, and a body that has never
    // been integrated is legitimately airborne.
    simulate(physics, body, 0.5, { forward: 0, strafe: 0, jump: false, sprint: false });
    expect(body.onGround).toBe(true);

    physics.integrate(body, 1 / 60, { forward: 0, strafe: 0, jump: true, sprint: false }, 0);
    expect(body.velocity.y).toBeGreaterThan(0);
    expect(body.position.y).toBeGreaterThan(1);

    // A second jump while airborne must not add speed.
    const peak = body.velocity.y;
    physics.integrate(body, 1 / 60, { forward: 0, strafe: 0, jump: true, sprint: false }, 0);
    expect(body.velocity.y).toBeLessThan(peak);
  });

  it('is stopped by a wall taller than the step height', () => {
    const world = floorWorld();
    fill(world, BLOCK.STONE, 1, [5, 5], [-8, 8]);
    fill(world, BLOCK.STONE, 2, [5, 5], [-8, 8]);
    const physics = new VoxelBodyPhysics(world, DEFAULT_PLAYER_PHYSICS);
    const body = createBody({ x: 1.5, y: 1, z: 0.5 }, 0.6, 1.8);

    // yaw -PI/2 walks towards +X, into the wall at x=5.
    simulate(physics, body, 2, { forward: 1, strafe: 0, jump: false, sprint: true }, -Math.PI / 2);

    expect(body.position.x).toBeLessThan(5);
    expect(body.position.x).toBeGreaterThan(4);
    expect(body.velocity.x).toBe(0);
  });

  it('walks up a one-block ledge without jumping', () => {
    const world = floorWorld();
    fill(world, BLOCK.STONE, 1, [5, 5], [-8, 8]);
    const physics = new VoxelBodyPhysics(world, DEFAULT_PLAYER_PHYSICS);
    const body = createBody({ x: 1.5, y: 1, z: 0.5 }, 0.6, 1.8);

    simulate(physics, body, 2, { forward: 1, strafe: 0, jump: false, sprint: false }, -Math.PI / 2);

    // Getting past the block is only possible via the step-up path.
    expect(body.position.x).toBeGreaterThan(5.5);
    expect(body.position.y).toBeGreaterThan(0.5);
    expect(body.position.y).toBeLessThan(1.5);
  });

  it('cannot tunnel through a wall at speeds that exceed one block per frame', () => {
    const world = floorWorld();
    // Three blocks tall, because a one-block wall is a ledge by design and the
    // step-up test above already covers that.
    fill(world, BLOCK.STONE, 1, [5, 5], [-8, 8]);
    fill(world, BLOCK.STONE, 2, [5, 5], [-8, 8]);
    fill(world, BLOCK.STONE, 3, [5, 5], [-8, 8]);

    // 40 m/s at a 100 ms frame is 4 m of travel per frame. Starting at x=4.6 the
    // body is already within that 4 m of the wall, so the difference between a
    // sub-stepped and an unclamped move is the difference between stopping at
    // x=4.7 and landing at x=8.6 — behind a wall that is only 1 m thick.
    const physics = new VoxelBodyPhysics(world, {
      ...DEFAULT_PLAYER_PHYSICS,
      walkSpeed: 40,
      sprintSpeed: 40,
      acceleration: 1000,
    });
    const body = createBody({ x: 4.6, y: 1, z: 0.5 }, 0.6, 1.8);

    for (let i = 0; i < 10; i++) {
      physics.integrate(body, 0.1, { forward: 1, strafe: 0, jump: false, sprint: true }, -Math.PI / 2);
    }

    expect(body.position.x).toBeLessThan(5);
  });
});
