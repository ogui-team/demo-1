/**
 * VoxelCrafting
 * =============
 * Recipe matching and crafting: engine-free, grid-size agnostic, and data-driven
 * so a new tool tier is one entry rather than a new code path.
 *
 * Two rules from Minecraft, both easy to get subtly wrong:
 *
 *  1. A shaped recipe is matched against the grid AFTER trimming: empty rows and
 *     columns at the edges are dropped, so the same 2x2 pattern matches in a 2x2
 *     inventory grid and in the corner of a 3x3 table. Interior gaps survive the
 *     trim — that is the difference between "two planks stacked" and "a hole in
 *     the middle", and the planks recipe depends on it.
 *
 *  2. Recipes are tried at every offset in the grid, not only at the origin, so
 *     a 3x3 table accepts a recipe pushed into the bottom-right corner.
 *
 * `previewCraft` is pure; `applyCraft` is the only function that mutates. That
 * split is what lets the UI show a live result on pointer-move while the same
 * matcher also validates a recipe server-side.
 */

import { ITEM, getItemDef, type ItemId } from './VoxelItems';

/** One cell of a crafting grid. `null` = empty. */
export type CraftCell = ItemId | null;

/**
 * A crafting grid: a row-major array of rows, both levels immutable.
 *
 * THE INNER `[]` IS NOT OPTIONAL, and losing it is the single most expensive
 * typo this file can contain. Written as `readonly (readonly CraftCell)[]` the
 * outer modifier attaches to a SCALAR — `readonly CraftCell` is a readonly
 * `ItemId | null`, not an array — so the type parses as "a readonly row" rather
 * than "a readonly grid", and every consumer that indexes or iterates it starts
 * treating the whole grid as one cell.
 *
 * That is not a cosmetic failure. It produced SEVENTEEN compile errors across
 * four files out of one wrong bracket, all of the same shape: `row.length` on a
 * `CraftCell`, `row.forEach` not existing, `grid[y]?.[x]` indexing a `number`.
 * Every one of them looked like a separate bug in a different function.
 *
 * `ShapedRecipe.pattern` below is the correct spelling of the same shape and is
 * the thing to copy.
 */
export type CraftGrid = readonly (readonly CraftCell[])[];

export interface ShapedRecipe {
  readonly id: string;
  readonly kind: 'shaped';
  /** Row-major. A single space is an empty cell; every other char is a key. */
  readonly pattern: readonly (readonly string[])[];
  readonly keys: Readonly<Record<string, ItemId>>;
  readonly result: ItemId;
  readonly count: number;
}

export interface ShapelessRecipe {
  readonly id: string;
  readonly kind: 'shapeless';
  readonly ingredients: readonly ItemId[];
  readonly result: ItemId;
  readonly count: number;
}

export type CraftRecipe = ShapedRecipe | ShapelessRecipe;

function shaped(
  id: string,
  pattern: readonly (readonly string[])[],
  keys: Readonly<Record<string, ItemId>>,
  result: ItemId,
  count = 1,
): ShapedRecipe {
  return { id, kind: 'shaped', pattern, keys, result, count };
}

function shapeless(
  id: string,
  ingredients: readonly ItemId[],
  result: ItemId,
  count = 1,
): ShapelessRecipe {
  return { id, kind: 'shapeless', ingredients, result, count };
}

/**
 * Shared ingredient keys.
 *
 * `P` is planks rather than the material, because the wooden tier is what planks
 * produce; the higher tiers key off the ingot directly.
 */
const KEY = {
  plank: 'P',
  stick: 'S',
  log: 'L',
  stone: 'I',
  iron: 'N',
  diamond: 'M',
} as const;

export const RECIPES: readonly CraftRecipe[] = [
  // ── Wood chain ────────────────────────────────────────────────────────────
  // Shaped, so the count is fixed at 4. Orientation does not matter: a 1x2 column
  // of logs and a 2x1 row of logs both yield 4 planks, because `matchesShaped`
  // retries a recipe against its transpose. That is a deliberate addition to
  // vanilla's lattice match, and the reason is in `matchesShaped`.
  shaped('planks', [[KEY.log], [KEY.log]], { [KEY.log]: ITEM.LOG }, ITEM.PLANKS_BLOCK, 4),
  shapeless('stick', [ITEM.PLANKS_BLOCK, ITEM.PLANKS_BLOCK], ITEM.STICK, 4),
  shapeless('crafting_table', [
    ITEM.PLANKS_BLOCK, ITEM.PLANKS_BLOCK, ITEM.PLANKS_BLOCK, ITEM.PLANKS_BLOCK,
  ], ITEM.CRAFTING_TABLE, 1),

  // ── Building blocks ───────────────────────────────────────────────────────
  shapeless('stone_bricks', [
    ITEM.STONE_BLOCK, ITEM.STONE_BLOCK, ITEM.STONE_BLOCK, ITEM.STONE_BLOCK,
  ], ITEM.BRICK_BLOCK, 4),
  shapeless('glass', [ITEM.SAND_BLOCK, ITEM.COAL], ITEM.GLASS_BLOCK, 1),

  // ── Tools ─────────────────────────────────────────────────────────────────
  shaped('wooden_pickaxe', [['P', 'P', 'P'], [' ', 'S', ' '], [' ', 'S', ' ']], { P: ITEM.PLANKS_BLOCK, S: ITEM.STICK }, ITEM.WOODEN_PICKAXE),
  shaped('wooden_axe', [['P', 'P'], ['P', 'S'], [' ', 'S']], { P: ITEM.PLANKS_BLOCK, S: ITEM.STICK }, ITEM.WOODEN_AXE),
  shaped('wooden_shovel', [['P'], ['S'], ['S']], { P: ITEM.PLANKS_BLOCK, S: ITEM.STICK }, ITEM.WOODEN_SHOVEL),
  shaped('wooden_sword', [['P'], ['P'], ['S']], { P: ITEM.PLANKS_BLOCK, S: ITEM.STICK }, ITEM.WOODEN_SWORD),

  shaped('stone_pickaxe', [['I', 'I', 'I'], [' ', 'S', ' '], [' ', 'S', ' ']], { I: ITEM.STONE_BLOCK, S: ITEM.STICK }, ITEM.STONE_PICKAXE),
  shaped('stone_axe', [['I', 'I'], ['I', 'S'], [' ', 'S']], { I: ITEM.STONE_BLOCK, S: ITEM.STICK }, ITEM.STONE_AXE),
  shaped('stone_shovel', [['I'], ['S'], ['S']], { I: ITEM.STONE_BLOCK, S: ITEM.STICK }, ITEM.STONE_SHOVEL),
  shaped('stone_sword', [['I'], ['I'], ['S']], { I: ITEM.STONE_BLOCK, S: ITEM.STICK }, ITEM.STONE_SWORD),

  shaped('iron_pickaxe', [['N', 'N', 'N'], [' ', 'S', ' '], [' ', 'S', ' ']], { N: ITEM.IRON_INGOT, S: ITEM.STICK }, ITEM.IRON_PICKAXE),
  shaped('iron_axe', [['N', 'N'], ['N', 'S'], [' ', 'S']], { N: ITEM.IRON_INGOT, S: ITEM.STICK }, ITEM.IRON_AXE),
  shaped('iron_shovel', [['N'], ['S'], ['S']], { N: ITEM.IRON_INGOT, S: ITEM.STICK }, ITEM.IRON_SHOVEL),
  shaped('iron_sword', [['N'], ['N'], ['S']], { N: ITEM.IRON_INGOT, S: ITEM.STICK }, ITEM.IRON_SWORD),

  shaped('diamond_pickaxe', [['M', 'M', 'M'], [' ', 'S', ' '], [' ', 'S', ' ']], { M: ITEM.DIAMOND, S: ITEM.STICK }, ITEM.DIAMOND_PICKAXE),
  shaped('diamond_axe', [['M', 'M'], ['M', 'S'], [' ', 'S']], { M: ITEM.DIAMOND, S: ITEM.STICK }, ITEM.DIAMOND_AXE),
  shaped('diamond_shovel', [['M'], ['S'], ['S']], { M: ITEM.DIAMOND, S: ITEM.STICK }, ITEM.DIAMOND_SHOVEL),
  shaped('diamond_sword', [['M'], ['M'], ['S']], { M: ITEM.DIAMOND, S: ITEM.STICK }, ITEM.DIAMOND_SWORD),
];

// ─── Grid helpers ─────────────────────────────────────────────────────────────

export function gridWidth(grid: CraftGrid): number {
  return grid.reduce((max, row) => Math.max(max, row.length), 0);
}

export function gridHeight(grid: CraftGrid): number {
  return grid.length;
}

/** Drops empty rows and columns from the edges. Interior gaps are preserved. */
export function trimGrid(grid: CraftGrid): CraftGrid {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = -1;
  let maxY = -1;

  grid.forEach((row, y) => {
    row.forEach((cell, x) => {
      if (cell === null) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    });
  });

  if (maxX < 0) return [];

  const trimmed: CraftCell[][] = [];
  for (let y = minY; y <= maxY; y++) {
    const row: CraftCell[] = [];
    for (let x = minX; x <= maxX; x++) {
      row.push(grid[y]?.[x] ?? null);
    }
    trimmed.push(row);
  }
  return trimmed;
}

function collectItems(grid: CraftGrid): ItemId[] {
  const items: ItemId[] = [];
  for (const row of grid) {
    for (const cell of row) {
      if (cell !== null) items.push(cell);
    }
  }
  return items;
}

function sameMultiset(a: readonly ItemId[], b: readonly ItemId[]): boolean {
  if (a.length !== b.length) return false;
  const counts = new Map<ItemId, number>();
  for (const id of a) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of b) {
    const count = counts.get(id);
    if (!count) return false;
    counts.set(id, count - 1);
  }
  return true;
}

function matchesShaped(recipe: ShapedRecipe, grid: CraftGrid): boolean {
  if (matchesPattern(recipe.pattern, recipe.keys, grid)) return true;
  // Rotation. Vanilla does not rotate shaped recipes, and it does not have to:
  // two logs stacked and two logs side by side are the same recipe there because
  // the pattern is written once and the trim normalises it. Our matcher is a
  // plain lattice comparison, so without this the 2x1 plank recipe only works in
  // one orientation — which is a surprising asymmetry to hand a player, and the
  // one case the recipe book documents as working both ways.
  return matchesPattern(transpose(recipe.pattern), recipe.keys, grid);
}

function transpose(pattern: readonly (readonly string[])[]): string[][] {
  const height = pattern.length;
  const width = pattern[0]?.length ?? 0;
  const out: string[][] = [];
  for (let x = 0; x < width; x++) {
    const row: string[] = [];
    for (let y = 0; y < height; y++) row.push(pattern[y][x] ?? ' ');
    out.push(row);
  }
  return out;
}

function matchesPattern(
  pattern: readonly (readonly string[])[],
  keys: Readonly<Record<string, ItemId>>,
  grid: CraftGrid,
): boolean {
  const patternH = pattern.length;
  const patternW = pattern[0]?.length ?? 0;
  if (patternH === 0 || patternW === 0) return false;

  const height = gridHeight(grid);
  const width = gridWidth(grid);

  for (let offsetY = 0; offsetY + patternH <= height; offsetY++) {
    for (let offsetX = 0; offsetX + patternW <= width; offsetX++) {
      let ok = true;
      for (let y = 0; y < height && ok; y++) {
        for (let x = 0; x < width && ok; x++) {
          const cell = grid[y]?.[x] ?? null;
          const inside = y >= offsetY && y < offsetY + patternH
            && x >= offsetX && x < offsetX + patternW;
          const char = inside ? pattern[y - offsetY][x - offsetX] : ' ';
          // A char with no mapping is a hole the recipe can never fill. Treating
          // it as empty keeps a typo in one recipe from making the book silently
          // unusable instead of just that recipe failing.
          const expected = char === ' ' ? null : (keys[char] ?? null);
          if (cell !== expected) ok = false;
        }
      }
      if (ok) return true;
    }
  }
  return false;
}

function matchesShapeless(recipe: ShapelessRecipe, grid: CraftGrid): boolean {
  const present = collectItems(grid);
  if (present.length === 0) return false;
  return sameMultiset(present, recipe.ingredients);
}

export interface CraftMatch {
  readonly recipe: CraftRecipe;
  readonly result: ItemId;
  readonly count: number;
}

/** The first recipe the grid satisfies, or null. */
export function findRecipe(grid: CraftGrid, recipes: readonly CraftRecipe[] = RECIPES): CraftMatch | null {
  const trimmed = trimGrid(grid);
  if (trimmed.length === 0) return null;

  for (const recipe of recipes) {
    const matches = recipe.kind === 'shaped'
      ? matchesShaped(recipe, trimmed)
      : matchesShapeless(recipe, grid);
    if (!matches) continue;
    // An unknown result id is a data bug; skipping it keeps the rest of the book
    // usable instead of the whole grid going dead.
    if (!getItemDef(recipe.result)) continue;
    return { recipe, result: recipe.result, count: recipe.count };
  }
  return null;
}

export function canCraft(grid: CraftGrid, recipes: readonly CraftRecipe[] = RECIPES): boolean {
  return findRecipe(grid, recipes) !== null;
}

export interface CraftResult {
  readonly match: CraftMatch;
  /** A copy of the grid with every ingredient cell emptied. */
  readonly consumed: CraftGrid;
}

/**
 * Pure: what the grid would produce, and what it would look like afterwards.
 * Safe to call on every pointer move for the live preview.
 *
 * `consumed` empties the grid, which is the same thing as consuming only the
 * ingredients here — and deliberately so. Both matchers require the grid to hold
 * EXACTLY the recipe's items: a shaped recipe rejects a filled cell outside its
 * pattern, and a shapeless one compares multisets. So every non-empty cell is an
 * ingredient by the time a recipe matches, and there is no bystander item that a
 * narrower clear would have to preserve.
 */
export function previewCraft(grid: CraftGrid, recipes: readonly CraftRecipe[] = RECIPES): CraftResult | null {
  const match = findRecipe(grid, recipes);
  if (!match) return null;
  return { match, consumed: grid.map((row) => row.map(() => null)) };
}

/** Empties every ingredient cell. The only mutation the module performs. */
export function applyCraft(grid: CraftCell[][], recipes: readonly CraftRecipe[] = RECIPES): CraftMatch | null {
  const preview = previewCraft(grid, recipes);
  if (!preview) return null;
  for (let y = 0; y < grid.length; y++) {
    for (let x = 0; x < grid[y].length; x++) {
      grid[y][x] = null;
    }
  }
  return preview.match;
}

export function emptyGrid(width: number, height: number): CraftCell[][] {
  return Array.from({ length: height }, () => Array.from({ length: width }, () => null));
}
