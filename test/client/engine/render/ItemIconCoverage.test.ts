/**
 * Every item id the inventory can hold must resolve to a REAL icon frame.
 *
 * WHY THIS EXISTS
 * ---------------
 * The icon atlas (`ItemIconAtlas.ts`) has a fixed frame list, and
 * `resolveFrameId` falls back to a single shared `unknown_item` frame for
 * anything outside it â€” plus a small alias map for ids that spell differently
 * from the frame they should use. When the frontier content landed (charms,
 * materials, runes, and archetype weapons named `pistol` rather than
 * `weapon_pistol`), nothing added frames, so 22 distinct items rendered as ONE
 * gray box and were told apart only by the symbol text drawn over it. The
 * menu looked like it worked, which is why it survived as long as it did.
 *
 * The atlas cannot be built headless (it needs a 2D canvas â€” the same reason
 * the geometry-guard test stubs `getTiledSurfaceTexture`), so this asserts on
 * the ID SETS instead: for every id the three catalogs can hand the UI, the id
 * or its alias must be a frame. That is exactly `resolveFrameId`'s three lines,
 * and it is the invariant that matters.
 *
 * THE VACUITY TRAP
 * ----------------
 * A source-scanning test whose extraction matches nothing passes on any input,
 * including the bug it was written for. So each extraction asserts a plausible
 * non-empty count AND a known member: if a catalog is renamed or moves, this
 * fails loudly instead of silently scanning zero ids.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const atlasPath = path.resolve(import.meta.dirname, '../../../../client/src/2-systems/render/ui/ItemIconAtlas.ts');
const itemsPath = path.resolve(import.meta.dirname, '../../../../packages/shared-contracts/src/gameplay/frontier-items.ts');
const archetypesPath = path.resolve(import.meta.dirname, '../../../../packages/shared-contracts/src/gameplay/frontier-archetypes.ts');
const managerPath = path.resolve(import.meta.dirname, '../../../../client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts');
/**
 * The one item catalog. Until 2026-11-04 this case read `managerPath`: the
 * client kept its own row set inside `InventoryGridManager.ts`. The W15
 * extraction moved it to `@shared/contracts`, left the manager holding
 * `FALLBACK_ITEM_CATALOG = SHARED_ITEM_CATALOG`, and the manager then held zero
 * `id: '...'` rows. `extractCatalogIds` fails on its count floor, so the case
 * broke loudly rather than passing over an empty list -- but it broke as
 * "the extraction region is wrong", which is the correct diagnosis of a stale
 * path. The path now points at the catalog itself.
 */
const catalogPath = path.resolve(import.meta.dirname, '../../../../packages/shared-contracts/src/gameplay/item-catalog.ts');

const atlasSource = readFileSync(atlasPath, 'utf8');

function extractAtlasIds(): string[] {
  const block = atlasSource.match(/const ITEM_IDS = \[([\s\S]*?)\] as const;/);
  expect(block, 'ITEM_IDS list not found â€” did the atlas change shape?').not.toBeNull();
  const ids = [...block![1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  expect(ids.length).toBeGreaterThan(30);
  expect(ids).toContain('unknown_item');
  return ids;
}

function extractAliasKeys(): string[] {
  const block = atlasSource.match(/const aliasMap[^=]*= \{([\s\S]*?)\};/);
  expect(block, 'aliasMap not found').not.toBeNull();
  const keys = [...block![1].matchAll(/^\s*([A-Za-z_][\w]*):/gm)].map((match) => match[1]);
  expect(keys.length).toBeGreaterThan(3);
  return keys;
}

function extractAliasMap(): Record<string, string> {
  const block = atlasSource.match(/const aliasMap[^=]*= \{([\s\S]*?)\};/);
  expect(block, 'aliasMap not found').not.toBeNull();
  const pairs = [...block![1].matchAll(/([A-Za-z_][\w]*):\s*'([^']+)'/g)].map((match) => [match[1], match[2]]);
  return Object.fromEntries(pairs);
}

function extractCategoryFallback(): [RegExp, string][] {
  const block = atlasSource.match(/const CATEGORY_FALLBACK[^=]*=\s*\[([\s\S]*?)\];/);
  expect(block, 'CATEGORY_FALLBACK not found').not.toBeNull();
  const pairs: [RegExp, string][] = [];
  for (const match of block![1].matchAll(/\[\s*\/(.*?)\/(\w*)\s*,\s*'([^']+)'\s*\]/g)) {
    pairs.push([new RegExp(match[1], match[2]), match[3]]);
  }
  expect(pairs.length).toBeGreaterThan(5);
  return pairs;
}

function extractCatalogIds(filePath: string, pattern: RegExp, minCount: number, known: string): string[] {
  const source = readFileSync(filePath, 'utf8');
  const ids = [...new Set([...source.matchAll(pattern)].map((match) => match[1]))];
  expect(ids.length, `only ${ids.length} ids matched in ${path.basename(filePath)} â€” the extraction region is wrong`).toBeGreaterThanOrEqual(minCount);
  expect(ids, `known id missing from ${path.basename(filePath)}`).toContain(known);
  return ids;
}

const atlasIds = extractAtlasIds();
const aliasMap = extractAliasMap();
const categoryFallback = extractCategoryFallback();

/** `resolveFrameId`, verbatim: direct match, then aliasMap target, then category chain, else unknown. */
const resolvesToRealFrame = (itemId: string): boolean => {
  // 1. Direct frame membership.
  if (atlasIds.includes(itemId)) return true;
  // 2. Alias: short names map to prefixed frames.
  const aliased = aliasMap[itemId];
  if (aliased && atlasIds.includes(aliased)) return true;
  // 3. Category fallback chain — first matching pattern wins.
  for (const [pattern, frame] of categoryFallback) {
    if (pattern.test(itemId)) {
      return atlasIds.includes(frame);
    }
  }
  return false;
};

describe('item icon coverage â€” no catalog id may reach the unknown frame', () => {
  it('covers every frontier catalog item', () => {
    const ids = extractCatalogIds(itemsPath, /\bid:\s*'([^']+)'/g, 12, 'charm_hunters_tooth');
    const unmapped = ids.filter((id) => !resolvesToRealFrame(id));
    expect(unmapped, `unmapped ids render the shared placeholder: ${unmapped.join(', ')}`).toEqual([]);
  });

  it('covers every frontier archetype loadout weapon', () => {
    const ids = extractCatalogIds(archetypesPath, /itemId:\s*'([^']+)'/g, 5, 'shortsword');
    const unmapped = ids.filter((id) => !resolvesToRealFrame(id));
    expect(unmapped, `unmapped ids: ${unmapped.join(', ')}`).toEqual([]);
  });

  it('covers every id in the shared item catalog', () => {
    // `weapon_pistol` is the known-good anchor: the catalog is 160+ rows, so the
    // floor also catches an emptied or relocated catalog instead of reporting
    // "0 unmapped ids" over nothing.
    const ids = extractCatalogIds(catalogPath, /\bid:\s*'([^']+)'/g, 100, 'weapon_pistol');
    const unmapped = ids.filter((id) => !resolvesToRealFrame(id));
    expect(unmapped, `unmapped ids: ${unmapped.join(', ')}`).toEqual([]);
  });

  it('keeps the alias target a real frame', () => {
    // An alias pointing at a missing frame is worse than no alias: it resolves,
    // then misses, and lands on the fallback with nothing to show why.
    const pairs = Object.entries(aliasMap);
    expect(pairs.length).toBeGreaterThan(5);
    for (const [from, to] of pairs) {
      expect(atlasIds, `alias ${from} -> ${to} targets a missing frame`).toContain(to);
    }
  });
});
