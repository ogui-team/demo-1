/**
 * The 106 biome props are placeable, and they are placeable AS THE PACK SAYS.
 *
 * WHAT THESE CASES ARE FOR
 * ------------------------
 * The prefabs are derived from `biome_manifest.json` at module load, which means
 * they cannot drift from the pack — but only as long as the derivation is
 * correct and the entries actually reach the spawn library. A prefab that
 * registers with a zero-width collider, or that never reaches
 * `BUILTIN_PREFABS`, is invisible in exactly the way that matters: the tree
 * appears in the scene and nothing blocks against it.
 *
 * THE `color` CASE IS THE IMPORTANT ONE
 * -------------------------------------
 * `PrefabSystem.toSpawnDef` turns a prefab's `color` into `render.color`, and
 * `EntityRenderer.applyMaterialSettings` then writes that colour onto every
 * `MeshStandardMaterial` in the body. These props are authored `.glb` files with
 * 1–6 materials each, so a swatch would collapse `blighted_palm`'s five
 * materials into one flat colour — the composite-prefab colour bug from
 * AGENTS.md §3, earning a new payload.
 *
 * So the generator omits `color` deliberately, and this suite fails if anyone
 * adds one "for the library chip". The chip derives its swatch from the
 * prefab's surface family instead.
 */

import { describe, expect, it } from 'vitest';
import { BIOME_PROP_PREFABS, BUILTIN_PREFABS } from '../../../client/src/assets/prefabs';
import { BIOME_MANIFEST, WORLD_PROP_REGISTRY } from '../../../client/src/assets/props';

const CATEGORY_BY_REGISTRY: Record<string, string> = {
  trees: 'Foliage',
  foliage: 'Foliage',
  fences: 'Props',
  occult: 'SetDressing',
  relics: 'SetDressing',
  enemies: 'Enemies',
};

describe('biome prop prefabs: one entry per prop, keyed by the pack id', () => {
  it('covers every prop in the manifest, and nothing else', () => {
    const manifestIds = BIOME_MANIFEST.props.map((prop) => prop.template).sort();
    const prefabIds = Object.keys(BIOME_PROP_PREFABS).sort();
    expect(prefabIds).toEqual(manifestIds);
    expect(prefabIds).toHaveLength(106);
  });

  it('every prefab names the id as its own asset key, so one prop is one prefab', () => {
    const mismatched = Object.entries(BIOME_PROP_PREFABS)
      .filter(([id, prefab]) => prefab.assetKey !== id || prefab.name !== id)
      .map(([id, prefab]) => `${id}: assetKey=${prefab.assetKey} name=${prefab.name}`);
    expect(mismatched).toEqual([]);
  });

  it('every prefab is actually registered, so the spawn library can offer it', () => {
    const unregistered = Object.keys(BIOME_PROP_PREFABS).filter((id) => !(id in BUILTIN_PREFABS));
    expect(unregistered).toEqual([]);
  });

  it('registers none of them over an existing prefab id', () => {
    // The pack must not silently replace a hand-authored prefab that happens to
    // share a name. There are no such ids today; the guard is here because the
    // failure would be a missing prop in a level, with no error anywhere.
    const colliding = Object.keys(BIOME_PROP_PREFABS).filter((id) => {
      const registered = (BUILTIN_PREFABS as Record<string, { assetKey?: string }>)[id];
      return registered !== undefined && registered.assetKey !== id;
    });
    expect(colliding).toEqual([]);
  });
});

describe('biome prop prefabs: the blocking volume is the manifest volume', () => {
  it('takes height from the collision data, not from the visual height', () => {
    const wrong = BIOME_MANIFEST.props
      .filter((prop) => BIOME_PROP_PREFABS[prop.template]?.collider?.size.height !== prop.collision.height)
      .map((prop) => `${prop.template}: collider=${BIOME_PROP_PREFABS[prop.template]?.collider?.size.height} manifest=${prop.collision.height}`);
    expect(wrong).toEqual([]);
  });

  it('reads the footprint field each collision kind actually owns', () => {
    const wrong: string[] = [];
    for (const prop of BIOME_MANIFEST.props) {
      const size = BIOME_PROP_PREFABS[prop.template]?.collider?.size ?? {};
      const width = Number(size.width ?? 0);
      const depth = Number(size.depth ?? 0);
      if (prop.collision.type === 'cylinder') {
        const expected = (prop.collision.radius ?? 0) * 2;
        if (Math.abs(width - expected) > 1e-9 || Math.abs(depth - expected) > 1e-9) {
          wrong.push(`${prop.template}: cylinder r=${prop.collision.radius} -> ${width}x${depth}`);
        }
      } else {
        if (width !== prop.collision.width || depth !== prop.collision.depth) {
          wrong.push(`${prop.template}: box ${prop.collision.width}x${prop.collision.depth} -> ${width}x${depth}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('never emits a degenerate blockade', () => {
    // A zero on any axis is invisible: the prop renders, and nothing collides
    // with it. This is the assertion that catches a type that lost `width`.
    const degenerate = Object.entries(BIOME_PROP_PREFABS)
      .filter(([, prefab]) => {
        const size = prefab.collider?.size ?? {};
        return !(Number(size.width) > 0) || !(Number(size.height) > 0) || !(Number(size.depth) > 0);
      })
      .map(([id, prefab]) => `${id}: ${JSON.stringify(prefab.collider?.size)}`);
    expect(degenerate).toEqual([]);
  });

  it('every collider is static, because props do not fall over', () => {
    const movable = Object.entries(BIOME_PROP_PREFABS)
      .filter(([, prefab]) => prefab.collider?.isStatic !== true)
      .map(([id]) => id);
    expect(movable).toEqual([]);
  });
});

describe('biome prop prefabs: appearance is the pack author\'s, not ours', () => {
  it('sets no colour, so the prefab swatch cannot repaint an authored palette', () => {
    const painted = Object.entries(BIOME_PROP_PREFABS)
      .filter(([, prefab]) => prefab.color !== undefined)
      .map(([id, prefab]) => `${id}: color=${prefab.color}`);
    expect(painted).toEqual([]);
  });

  it('files each prop under the registry category, not a name guess', () => {
    // The failure this prevents: `cursed_ironwood` has no known id prefix and no
    // `foliage` tag, so the heuristic files it as a generic prop while the
    // registry says it is a tree.
    const misfiled: string[] = [];
    for (const prop of BIOME_MANIFEST.props) {
      const registry = WORLD_PROP_REGISTRY[prop.template];
      if (!registry) {
        misfiled.push(`${prop.template}: missing from WORLD_PROP_REGISTRY`);
        continue;
      }
      const expected = CATEGORY_BY_REGISTRY[registry.category];
      const actual = BIOME_PROP_PREFABS[prop.template]?.metadata?.editorMetadata?.category;
      if (actual !== expected) misfiled.push(`${prop.template}: ${actual} (want ${expected} for ${registry.category})`);
    }
    expect(misfiled).toEqual([]);
  });

  it('carries the human display name, so the library does not show snake_case ids', () => {
    const unnamed = BIOME_MANIFEST.props
      .filter((prop) => {
        const display = BIOME_PROP_PREFABS[prop.template]?.metadata?.editorMetadata?.displayName;
        return !display || display === prop.template;
      })
      .map((prop) => prop.template);
    expect(unnamed).toEqual([]);
  });
});
