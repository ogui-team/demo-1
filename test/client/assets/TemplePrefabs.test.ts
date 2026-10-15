import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BUILTIN_PREFABS, TEMPLE_PREFABS } from '@engine/assets/prefabs';
import { registerBuiltinModelAssets } from '@engine/assets/models';
import * as AssetRegistry from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';

/**
 * The ALTAR/TEMPLE pack.
 *
 * All four models shipped in the tropical bundle with factories and asset keys
 * — and with nothing that could PLACE them. A model factory makes geometry; a
 * prefab is what the spawn library offers. Without these records the temples
 * were invisible to the editor: buildable, registered, and unreachable.
 *
 * Each case below checks one half of the join, because either half can be
 * missing independently: the prefab can exist pointing at an asset key that
 * does not (a dead entry that spawns nothing), or the asset can exist with no
 * prefab (the bug this pack just fixed). The bounding-box case is the one that
 * keeps the colliders honest — they are numbers read off the factories, and
 * nothing elsewhere would catch a model that changed shape.
 */
describe('TEMPLE_PREFABS', () => {
  registerBuiltinModelAssets();

  const entries = Object.entries(TEMPLE_PREFABS);

  it('covers all four altar models from the bundle', () => {
    expect(entries.map(([id]) => id).sort()).toEqual([
      'prop_altar_sacrificial_sun',
      'prop_fountain_blood',
      'prop_shrine_jade_totem',
      'prop_temple_step_pyramid',
    ]);
  });

  it('is merged into BUILTIN_PREFABS so the registry can see it', () => {
    for (const [id, prefab] of entries) {
      expect(BUILTIN_PREFABS[id as keyof typeof BUILTIN_PREFABS]).toBe(prefab);
    }
  });

  it('points every entry at a model template that is actually registered', () => {
    // The join that was missing: an assetKey that resolves to nothing spawns
    // an empty entity and reads as "the prefab is broken", not "the key is
    // wrong" — so this has to be asserted, not assumed.
    for (const [id, prefab] of entries) {
      const assetKey = (prefab as { assetKey?: string }).assetKey;
      expect(assetKey, `${id} has no assetKey`).toBeTruthy();
      expect(AssetRegistry.hasAsset(assetKey!), `${id} → ${assetKey} is not registered`).toBe(true);
    }
  });

  it('builds each model, and the collider matches its real footprint', () => {
    for (const [id, prefab] of entries) {
      const assetKey = (prefab as { assetKey?: string }).assetKey!;
      const instance = AssetRegistry.createInstance(assetKey);
      expect(instance, `${id} model did not build`).not.toBeNull();

      const box = new THREE.Box3().setFromObject(instance!);
      const size = new THREE.Vector3();
      box.getSize(size);
      const collider = (prefab as { collider?: { size?: { width: number; height: number; depth: number } } }).collider?.size;
      expect(collider, `${id} has no collider`).toBeTruthy();

      // Tolerance is one grid unit on the longest axis: these are hand-read
      // dimensions from box/cylinder primitives arranged by eye, so the test
      // asserts the ORDER and the rough scale, not centimetre precision.
      const tolerance = Math.max(size.x, size.z) * 0.15;
      for (const [declared, measured, axis] of [
        [collider!.width, size.x, 'width'],
        [collider!.depth, size.z, 'depth'],
      ] as const) {
        expect(Math.abs(declared - measured), `${id} ${axis}: declared ${declared}, model ${measured.toFixed(2)}`)
          .toBeLessThan(tolerance);
      }
      // Height matters more than width: a collider that is too short makes the
      // player walk into an invisible step.
      expect(Math.abs(collider!.height - size.y), `${id} height: declared ${collider!.height}, model ${size.y.toFixed(2)}`)
        .toBeLessThanOrEqual(0.25);
      // Every model in this pack sits on y = 0 (`slab(...)` is "base sits on
      // y = 0"), so a model whose bottom drifts off the ground has moved.
      expect(box.min.y, `${id} bottom is off the ground`).toBeGreaterThan(-0.06);
    }
  });

  it('carries the fields the spawn library and editor need', () => {
    for (const [id, prefab] of entries) {
      const p = prefab as {
        name?: string; entityType?: string; networked?: boolean;
        tags?: string[]; components?: Array<{ name: string; data: { color?: number } }>;
      };
      expect(p.name?.length, `${id} display name`).toBeGreaterThan(0);
      expect(p.entityType).toBe('Prefab_Prop');
      expect(p.networked).toBe(true);
      expect(p.tags?.length ?? 0, `${id} needs tags for search`).toBeGreaterThan(0);
      expect(p.tags).toContain('temple');
      // Each model has exactly one glow part, so each prefab carries exactly
      // one light — a second would be a copy-paste from a neighbouring entry.
      expect(p.components?.length ?? 0, `${id} light count`).toBe(1);
    }
  });

  it('keeps ids unique across the whole builtin registry', () => {
    // First-wins registration makes a duplicate id SILENTLY ignore the second
    // definition: one of the four would be unreachable and nothing would say so.
    const ids = Object.keys(BUILTIN_PREFABS);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [id] of entries) {
      expect(ids.filter((key) => key === id)).toHaveLength(1);
    }
  });
});
