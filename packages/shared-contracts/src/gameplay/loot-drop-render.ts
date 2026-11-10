/**
 * The loot chest, as data both ends of the wire agree on.
 *
 * WHY THIS LIVES HERE — THE MAPPING USED TO EXIST TWICE
 * -----------------------------------------------------
 * A loot drop had two builders, and they disagreed:
 *
 * - The SERVER builds every drop — frontier mob loot and the hand
 *   `inventory_drop` alike — in `buildDropWorldObject`
 *   (`server/src/gameplay/ItemPickupCommands.ts`), and until 2026-10-08 it
 *   emitted a plain 0.35 m gold box.
 * - The CLIENT builds its own chest for singleplayer loot in
 *   `FrontierGroundDropSystem.buildChestDef`, a four-part composite.
 *
 * One mapping, two copies: that is the `duplicate-mapping-ownership` shape, and
 * it played out exactly as that rule describes. The chest was authored on the
 * client; multiplayer drops never heard about it and rendered a box nobody had
 * authorised in months, and no test could catch it because each side asserted
 * only against itself.
 *
 * So the parts are here once. The server puts them on the wire, the client's
 * `buildDropRenderData` lifts them into a render component, and `buildChestDef`
 * consumes the same parts directly — one definition, three consumers, no copy
 * to drift.
 *
 * THE TWO CONVENTIONS, AND WHY THE LIFT IS NOT DONE HERE
 * -----------------------------------------------------
 * On the wire the parts nest inside `renderData.geometry.compositeParts` — the
 * shape `RenderDataPreview` and `EditorAuthorityCoordinator.buildSpawnRequest`
 * already read. Inside a render component they sit at the TOP level
 * (`RenderComponentData.compositeParts`), which is what `EntityRenderer`'s
 * `createCompositeObject` reads. This module describes the DROP, so it emits
 * the wire shape; the lift happens on the client at the one point where a
 * remote payload becomes a local component — the same point where the parts
 * can be validated first, because on the wire they are someone else's data.
 */

/**
 * One part of a composite drop mesh.
 *
 * Structurally identical to the client's `RenderCompositePart`
 * (`client/src/2-systems/gameplay/game/components/RenderComponent.ts`) on
 * purpose: this package must not import from the client, and a structural
 * match lets the client hand `buildLootChestParts()` straight to
 * `createRenderComponent` with no cast. If either side ever gains a member the
 * other lacks, that assignment stops compiling at the call site — which is the
 * check this declaration exists to provide.
 */
export interface LootDropCompositePart {
  type: 'box' | 'sphere' | 'cylinder' | 'cone';
  color: string;
  scale: readonly [number, number, number];
  position: readonly [number, number, number];
  animation?: 'wiggle' | 'float' | 'none';
  /** Optional generated surface pattern (client SurfaceTextureLibrary family name). */
  surfaceTexture?: string;
  roughness?: number;
  metalness?: number;
  emissive?: string;
  emissiveIntensity?: number;
}

/**
 * The chest's base colour: `renderData.color` on the wire, and the colour a
 * box fallback is stamped with when a composite cannot be built.
 */
export const LOOT_CHEST_COLOR = 0x6b4a2a;

/**
 * The four parts, authored once.
 *
 * BOTTOM-ORIGIN: the base spans y 0…0.44, the lid tops out at 0.58, and the
 * clasp rides the front face. That matches where drops are placed — mob loot
 * lands at the corpse's feet, on the terrain — so the chest sits ON the ground
 * instead of half-sunk in it. Moving these parts means moving that decision
 * for every drop in the game, which is precisely why they are not copied.
 */
const CHEST_PARTS: readonly LootDropCompositePart[] = [
  { type: 'box', color: '#5c3f22', surfaceTexture: 'crate', roughness: 0.92, metalness: 0.02, scale: [0.70, 0.44, 0.52], position: [0, 0.22, 0] },
  { type: 'box', color: '#7a5430', surfaceTexture: 'crate', roughness: 0.88, metalness: 0.02, scale: [0.76, 0.16, 0.58], position: [0, 0.50, 0] },
  { type: 'box', color: '#c9a227', surfaceTexture: 'metal', roughness: 0.3, metalness: 0.8, emissive: '#c9a227', emissiveIntensity: 0.22, scale: [0.10, 0.20, 0.06], position: [0, 0.34, -0.27], animation: 'float' },
  { type: 'box', color: '#8a8f96', surfaceTexture: 'metal', roughness: 0.4, metalness: 0.7, scale: [0.08, 0.10, 0.05], position: [0, 0.34, -0.27] },
];

/**
 * The chest parts as an array the caller owns.
 *
 * A builder rather than a shared constant because whoever receives the parts
 * puts them in component data, and component data must never alias a
 * module-level array that one caller could splice. The part OBJECTS are
 * shared read-only values (the tuples are typed `readonly`); the array is the
 * caller's to keep.
 */
export function buildLootChestParts(): LootDropCompositePart[] {
  return CHEST_PARTS.map((part) => ({ ...part }));
}

/**
 * The union of every part's extent — derived, so bounds and parts cannot
 * drift apart the way two hand-copied mappings do.
 */
function unionPartBounds(parts: readonly LootDropCompositePart[]): {
  width: number;
  height: number;
  depth: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const part of parts) {
    minX = Math.min(minX, part.position[0] - part.scale[0] / 2);
    minY = Math.min(minY, part.position[1] - part.scale[1] / 2);
    minZ = Math.min(minZ, part.position[2] - part.scale[2] / 2);
    maxX = Math.max(maxX, part.position[0] + part.scale[0] / 2);
    maxY = Math.max(maxY, part.position[1] + part.scale[1] / 2);
    maxZ = Math.max(maxZ, part.position[2] + part.scale[2] / 2);
  }
  return { width: maxX - minX, height: maxY - minY, depth: maxZ - minZ };
}

/**
 * The chest's bounding box, derived from the parts above.
 *
 * This is not decoration. `getWorldObjectHalfExtents` falls back to width/
 * height/depth for a meshType it does not branch on, defaulting to 1 — so a
 * composite drop carrying no dimensions would claim a one-metre half-extent
 * the day anything asked for one. The bounds are also what a box fallback
 * renders at, so "the chest could not be built" degrades to a chest-sized box
 * rather than to a cube.
 */
export const LOOT_CHEST_BOUNDS = unionPartBounds(CHEST_PARTS);

/**
 * The wire payload for a loot drop: the composite chest.
 *
 * `geometry.compositeParts` is the WIRE convention — see the file header for
 * who lifts it, and why the lift happens on the client.
 */
export function buildLootChestRenderData(): {
  meshType: 'composite'; // doctrine-allow: not a prefab mapping — the loot chest has no prefab, so PrefabSystem cannot own it; this module is the single copy both ends consume (see header).
  color: number;
  geometry: {
    width: number;
    height: number;
    depth: number;
    compositeParts: LootDropCompositePart[];
  };
} {
  return {
    meshType: 'composite', // doctrine-allow: not a prefab mapping — the loot chest has no prefab, so PrefabSystem cannot own it; this module is the single copy both ends consume (see header).
    color: LOOT_CHEST_COLOR,
    geometry: {
      width: LOOT_CHEST_BOUNDS.width,
      height: LOOT_CHEST_BOUNDS.height,
      depth: LOOT_CHEST_BOUNDS.depth,
      compositeParts: buildLootChestParts(),
    },
  };
}
