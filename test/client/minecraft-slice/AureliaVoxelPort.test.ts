import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { BLOCK } from '../../../client/src/games/minecraft_slice/VoxelBlocks';
import { ITEM } from '../../../client/src/games/minecraft_slice/VoxelItems';
import {
  MAX_BUILD_HEIGHT,
  AureliaVoxelLayer,
  type DynamicColliderPort,
  type TerrainHeightSource,
} from '../../../client/src/games/aurelia_voxel/AureliaVoxelLayer';
import {
  VOXEL_ITEM_IDS,
  itemIdMap,
  toEngineItemId,
  toSliceItemId,
} from '../../../client/src/games/aurelia_voxel/AureliaVoxelItems';
import {
  RECIPES,
  canCraft,
  emptyGrid,
  findRecipe,
  previewCraft,
} from '../../../client/src/games/minecraft_slice/VoxelCrafting';

/**
 * The Aurelia port's pure layer.
 *
 * The slice already has `VoxelSlice.test.ts` for its own world; this file covers
 * the three things the port introduced that are worth pinning by hand:
 *
 *   1. The cell key packing. A collision is silent — two blocks share a Map entry
 *      and one of them simply stops existing — so it gets a brute-force test.
 *   2. The terrain mapping. Aurelia's ground is a function returning a
 *      FRACTIONAL height, and every rule about what is solid follows from how it
 *      is quantised.
 *   3. The item bridge, because a wrong id does not throw. It puts junk in the
 *      real player inventory.
 */

/** A flat floor, which is the one terrain shape that makes hand maths possible. */
function flatTerrain(floorY: number): TerrainHeightSource {
  return {
    getHeightAt: (): number => floorY,
  };
}

/** A terrain that slopes, for the tests that need a real gradient. */
function slopedTerrain(floorY: number): TerrainHeightSource {
  return {
    getHeightAt: (x): number => floorY + x * 0.5,
  };
}

class RecordingColliders implements DynamicColliderPort {
  readonly upserts: Array<{ id: string; y: number }> = [];
  readonly removals: string[] = [];
  clearCount = 0;

  upsertDynamicCollider(id: string, position: { y: number }): void {
    this.upserts.push({ id, y: position.y });
  }

  removeDynamicCollider(id: string): void {
    this.removals.push(id);
  }

  clearDynamicColliders(): void {
    this.clearCount++;
  }
}

function makeLayer(terrain: TerrainHeightSource, colliders: RecordingColliders): AureliaVoxelLayer {
  return new AureliaVoxelLayer({ terrain, colliders });
}

describe('AureliaVoxelLayer cell keys', () => {
  it('never collides inside the band the layer supports', () => {
    // The packing has to be exact over the whole supported range, not just
    // "usually". A single collision means one block silently overwrites another
    // somewhere in a 1024 m world, with no error to trace it from.
    const seen = new Map<number, string>();
    let checked = 0;

    for (let x = -600; x <= 600; x += 7) {
      for (let z = -600; z <= 600; z += 11) {
        for (const y of [0, 1, 7, 64, 200, MAX_BUILD_HEIGHT - 1]) {
          const key = AureliaVoxelLayer.key(x, y, z);
          const label = `${x}/${y}/${z}`;
          const previous = seen.get(key);
          if (previous !== undefined) {
            throw new Error(`key collision: ${previous} and ${label} both map to ${key}`);
          }
          seen.set(key, label);
          checked++;
        }
      }
    }

    expect(checked).toBeGreaterThan(10000);
  });

  it('round-trips negative coordinates without aliasing onto positive ones', () => {
    expect(AureliaVoxelLayer.key(-1, 0, -1)).not.toBe(AureliaVoxelLayer.key(1, 0, 1));
    expect(AureliaVoxelLayer.key(-1, 0, 0)).not.toBe(AureliaVoxelLayer.key(0, 0, 1));
  });
});

describe('AureliaVoxelLayer terrain mapping', () => {
  it('reads the surface cell and air above it, with a fractional floor quantised', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);

    // Below the surface: solid rock.
    expect(layer.isSolidAt(0, 9, 0)).toBe(true);
    // The surface cell itself.
    expect(layer.isSolidAt(0, 10, 0)).toBe(true);
    // Air above, and air far above.
    expect(layer.isSolidAt(0, 11, 0)).toBe(false);
    expect(layer.isSolidAt(0, 200, 0)).toBe(false);
  });

  it('quantises a fractional floor DOWN, so a body standing on 10.6 is not inside rock', () => {
    // Aurelia's sampler interpolates, so the real value is rarely an integer.
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10.6), colliders);

    expect(layer.heightAt(0, 0)).toBe(10);
    expect(layer.isSolidAt(0, 10, 0)).toBe(true);
    expect(layer.isSolidAt(0, 11, 0)).toBe(false);
  });

  it('follows a slope, so a block on a hillside lines up with the ground', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(slopedTerrain(10), colliders);

    expect(layer.heightAt(0, 0)).toBe(10);
    expect(layer.heightAt(4, 0)).toBe(12);
    expect(layer.isSolidAt(4, 12, 0)).toBe(true);
    expect(layer.isSolidAt(4, 13, 0)).toBe(false);
  });

  it('lets a placed block win over the terrain answer', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);

    expect(layer.place(3, 11, 3, BLOCK.BRICK)).toBe(true);
    expect(layer.getBlock(3, 11, 3)).toBe(BLOCK.BRICK);
    expect(layer.isSolidAt(3, 11, 3)).toBe(true);
  });
});

describe('AureliaVoxelLayer placement rules', () => {
  it('refuses the ground, an occupied cell, and a cell inside a body', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);

    // Into the terrain.
    expect(layer.canPlaceAt(0, 9, 0)).toBe(false);
    expect(layer.canPlaceAt(0, 10, 0)).toBe(false);
    // Free air above ground.
    expect(layer.canPlaceAt(0, 11, 0)).toBe(true);

    // Into the player.
    const bodies = [{ minX: -0.3, minY: 11, minZ: -0.3, maxX: 0.3, maxY: 12.8, maxZ: 0.3 }];
    expect(layer.canPlaceAt(0, 11, 0, bodies)).toBe(false);
    expect(layer.canPlaceAt(2, 11, 0, bodies)).toBe(true);

    // Occupied.
    expect(layer.place(1, 11, 1, BLOCK.WOOD)).toBe(true);
    expect(layer.canPlaceAt(1, 11, 1)).toBe(false);
    expect(layer.place(1, 11, 1, BLOCK.WOOD)).toBe(false);
  });

  it('rejects a non-solid block, so water can never be built as a wall', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);
    expect(layer.place(0, 11, 0, BLOCK.WATER)).toBe(false);
    expect(layer.place(0, 11, 0, BLOCK.AIR)).toBe(false);
  });

  it('keeps placement inside the band the raycast traverses', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);

    // Above the cutoff a block would be invisible to targeting: unhighlightable,
    // unbreakable, unreachable. Placement has to refuse it.
    expect(layer.canPlaceAt(0, MAX_BUILD_HEIGHT, 0)).toBe(false);
    expect(layer.canPlaceAt(0, MAX_BUILD_HEIGHT - 1, 0)).toBe(true);
    expect(layer.canPlaceAt(0, -1, 0)).toBe(false);
  });

  it('registers and releases a namespaced collider per block', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);

    layer.place(2, 11, 5, BLOCK.STONE);
    expect(colliders.upserts).toHaveLength(1);
    // Namespaced, because the dynamic-collider registry is a flat namespace also
    // used by FrontierCombatLockSystem.
    expect(colliders.upserts[0].id).toBe('aurelia-voxel:2:11:5');
    expect(colliders.upserts[0].y).toBe(11.5);

    expect(layer.remove(2, 11, 5)).toBe(BLOCK.STONE);
    expect(colliders.removals).toEqual(['aurelia-voxel:2:11:5']);
    expect(layer.remove(2, 11, 5)).toBeNull();
  });

  it('clears every structure and its collider', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);

    layer.place(0, 11, 0, BLOCK.WOOD);
    layer.place(1, 11, 0, BLOCK.WOOD);
    expect(layer.size).toBe(2);

    layer.clear();
    expect(layer.size).toBe(0);
    expect(colliders.removals).toHaveLength(2);
    expect(layer.canPlaceAt(0, 11, 0)).toBe(true);
  });
});

describe('AureliaVoxelLayer targeting', () => {
  it('hits the ground below and reports the up-facing normal', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);

    // Reach 10, not the default 6: the floor is ten cells down and the default
    // reach stops at six, so the default can never see it. The reported distance
    // is 9 rather than 10 because `travelled` is the crossing INTO the solid
    // cell — the ray stops on the world-y 11 plane, the top face of block y=10.
    const hit = layer.raycast(
      new THREE.Vector3(0.5, 20, 0.5),
      new THREE.Vector3(0, -1, 0),
      10,
    );

    expect(hit).not.toBeNull();
    expect(hit?.isTerrain).toBe(true);
    expect(hit?.x).toBe(0);
    expect(hit?.y).toBe(10);
    expect(hit?.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(hit?.distance).toBe(9);
  });

  it('reports nothing when the reach stops short of the ground', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);
    expect(layer.raycast(new THREE.Vector3(0.5, 20, 0.5), new THREE.Vector3(0, -1, 0), 4)).toBeNull();
    expect(layer.raycast(new THREE.Vector3(0.5, 20, 0.5), new THREE.Vector3(0, 1, 0), 6)).toBeNull();
  });

  it('prefers a placed block over the ground behind it', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);
    layer.place(0, 14, 0, BLOCK.BRICK);

    const hit = layer.raycast(
      new THREE.Vector3(0.5, 20, 0.5),
      new THREE.Vector3(0, -1, 0),
    );
    expect(hit?.isTerrain).toBe(false);
    expect(hit?.y).toBe(14);
    expect(hit?.block).toBe(BLOCK.BRICK);
  });

  it('refuses a ray that starts inside a block, because there is no face to build on', () => {
    const colliders = new RecordingColliders();
    const layer = makeLayer(flatTerrain(10), colliders);
    layer.place(0, 20, 0, BLOCK.BRICK);

    // A zero normal would make `place()` compute the same cell and fail with a
    // misleading "cannot build there" while the highlight box is drawn.
    expect(layer.raycast(new THREE.Vector3(0.5, 20.5, 0.5), new THREE.Vector3(0, -1, 0))).toBeNull();
  });
});

describe('AureliaVoxelItems bridge', () => {
  it('maps every slice item under a namespaced engine id', () => {
    for (const name of Object.keys(ITEM) as Array<keyof typeof ITEM>) {
      const engineId = toEngineItemId(ITEM[name]);
      expect(engineId, `${name} has no engine id`).toBeTruthy();
      expect(engineId?.startsWith('voxel_')).toBe(true);
    }
    expect(VOXEL_ITEM_IDS.size).toBe(Object.keys(ITEM).length);
  });

  it('maps each item to the id its own NAME says, not to a block-derived one', () => {
    // This is the assertion that catches the block-mirror bug that shipped once:
    // deriving ids from BLOCK clobbered 13 entries, so `ITEM.STONE_BLOCK` came
    // back as `voxel_sand_block` and nothing anywhere threw.
    expect(toEngineItemId(ITEM.STONE_BLOCK)).toBe('voxel_stone_block');
    expect(toEngineItemId(ITEM.LOG)).toBe('voxel_log');
    expect(toEngineItemId(ITEM.PLANKS_BLOCK)).toBe('voxel_planks_block');
    expect(toEngineItemId(ITEM.SNOW_BLOCK)).toBe('voxel_snow_block');
  });

  it('round-trips in both directions', () => {
    for (const [numeric, engine] of VOXEL_ITEM_IDS) {
      expect(toEngineItemId(numeric)).toBe(engine);
      expect(toSliceItemId(engine)).toBe(numeric);
    }
  });

  it('never produces the same engine id twice', () => {
    // A duplicate would make two different slice items collapse into one, and the
    // inventory would show the wrong label with no error anywhere.
    const engines = new Set(VOXEL_ITEM_IDS.values());
    expect(engines.size).toBe(VOXEL_ITEM_IDS.size);
  });

  it('has no mapping for an unknown id rather than guessing one', () => {
    expect(toEngineItemId(9999)).toBeNull();
    expect(toSliceItemId('not_a_voxel_item')).toBeNull();
  });

  it('hands the tool a plain object it can index by numeric id', () => {
    const map = itemIdMap();
    expect(map[ITEM.STICK]).toBe('voxel_stick');
    expect(Object.keys(map).length).toBe(VOXEL_ITEM_IDS.size);
  });
});

describe('VoxelCrafting recipes', () => {
  it('turns two logs into planks in either orientation', () => {
    const vertical = emptyGrid(3, 3);
    vertical[0][0] = ITEM.LOG;
    vertical[1][0] = ITEM.LOG;
    expect(canCraft(vertical)).toBe(true);
    expect(findRecipe(vertical)?.result).toBe(ITEM.PLANKS_BLOCK);
    expect(findRecipe(vertical)?.count).toBe(4);

    // Horizontal too. `matchesShaped` retries a recipe against its transpose, so
    // the 1x2 plank pattern also covers a 2x1 row — the asymmetry a player would
    // otherwise read as a bug.
    const horizontal = emptyGrid(3, 3);
    horizontal[0][0] = ITEM.LOG;
    horizontal[0][1] = ITEM.LOG;
    expect(findRecipe(horizontal)?.result).toBe(ITEM.PLANKS_BLOCK);
    expect(findRecipe(horizontal)?.count).toBe(4);

    // One log is not enough, and three in a row is not planks either.
    const single = emptyGrid(3, 3);
    single[0][0] = ITEM.LOG;
    expect(findRecipe(single)).toBeNull();
  });

  it('matches a recipe pushed away from the origin', () => {
    const grid = emptyGrid(3, 3);
    // A wooden sword in the right-hand column. The trim collapses the grid to a
    // single column, and the matcher finds the 3x1 pattern against it — the case
    // a 3x3 pattern cannot demonstrate, because after the trim there is nowhere
    // else left for a full-size pattern to sit.
    grid[0][2] = ITEM.PLANKS_BLOCK;
    grid[1][2] = ITEM.PLANKS_BLOCK;
    grid[2][2] = ITEM.STICK;

    const match = findRecipe(grid);
    expect(match?.recipe.id).toBe('wooden_sword');
    expect(match?.result).toBe(ITEM.WOODEN_SWORD);
  });

  it('ignores empty cells around a recipe', () => {
    // A 5x5 grid with a wooden pickaxe in the middle: the trim must drop the
    // empty border and the match must still land.
    const grid = emptyGrid(5, 5);
    grid[1][0] = ITEM.PLANKS_BLOCK;
    grid[1][1] = ITEM.PLANKS_BLOCK;
    grid[1][2] = ITEM.PLANKS_BLOCK;
    grid[2][1] = ITEM.STICK;
    grid[3][1] = ITEM.STICK;

    const match = findRecipe(grid);
    expect(match?.recipe.id).toBe('wooden_pickaxe');
    expect(match?.result).toBe(ITEM.WOODEN_PICKAXE);
  });

  it('makes glass from sand and coal', () => {
    const grid = emptyGrid(3, 3);
    grid[1][1] = ITEM.SAND_BLOCK;
    grid[1][2] = ITEM.COAL;
    expect(findRecipe(grid)?.result).toBe(ITEM.GLASS_BLOCK);
  });

  it('rejects an empty grid and a grid with an unrelated item', () => {
    expect(findRecipe(emptyGrid(3, 3))).toBeNull();
    const noise = emptyGrid(3, 3);
    noise[0][0] = ITEM.DIAMOND;
    expect(findRecipe(noise)).toBeNull();
  });

  it('clears the grid on a craft, and only the ingredient cells were occupied', () => {
    const grid = emptyGrid(3, 3);
    grid[0][0] = ITEM.SAND_BLOCK;
    grid[0][1] = ITEM.COAL;
    const preview = previewCraft(grid);
    expect(preview).not.toBeNull();
    // Every filled cell IS an ingredient once a recipe matches, so "consume the
    // ingredients" and "empty the grid" are the same operation here.
    expect(preview?.consumed.every((row) => row.every((cell) => cell === null))).toBe(true);
  });

  it('has no recipe whose pattern cannot fit a 3x3 grid', () => {
    // A pattern bigger than the grid can never match, and would sit in the book
    // looking like a working recipe.
    for (const recipe of RECIPES) {
      if (recipe.kind !== 'shaped') continue;
      expect(recipe.pattern.length).toBeLessThanOrEqual(3);
      expect(recipe.pattern[0].length).toBeLessThanOrEqual(3);
      // Every non-space character has a key, or the recipe can never fill.
      for (const row of recipe.pattern) {
        for (const char of row) {
          if (char === ' ') continue;
          expect(recipe.keys[char], `${recipe.id} has unmapped char "${char}"`).toBeDefined();
        }
      }
    }
  });
});
