import { describe, expect, it } from 'vitest';
import {
  allocatePrefabId,
  buildGeneratedPrefab,
  computePartsBounds,
  derivePrefabId,
  normalizeHexColor,
} from '@engine/4-runtime/editor/tools/PrefabGenerator';

/**
 * The generator.
 *
 * Its whole value is that the designer does NOT type a collider: the number is
 * measured from the parts. The temple pack shipped with hand-written colliders
 * and `prop_fountain_blood` was wrong — declared 0.9 for the pedestal while
 * the bowl is a radius-0.65 cylinder (1.3 across) — so the player clipped
 * through the rim and nothing complained. A generator that asks for a collider
 * just moves that mistake into a dialog.
 */
describe('PrefabGenerator', () => {
  const well = () => ({
    name: 'Stone Well',
    kind: 'prop' as const,
    parts: [
      { type: 'box' as const, color: '#8a7f6a', size: { x: 1.6, y: 0.3, z: 1.6 }, position: { x: 0, y: 0.15, z: 0 } },
      { type: 'cylinder' as const, color: '#6b6252', size: { x: 1.2, y: 0.9, z: 1.2 }, position: { x: 0, y: 0.6, z: 0 } },
      { type: 'box' as const, color: '#4a3f30', size: { x: 0.3, y: 1.2, z: 0.3 }, position: { x: 0, y: 1.0, z: 0.4 } },
    ],
  });

  describe('id derivation', () => {
    it('slugs a display name and picks the prefix from the kind', () => {
      expect(derivePrefabId('Blood Well Mk II', 'prop')).toBe('prop_blood_well_mk_ii');
      expect(derivePrefabId('Cursed Sentinel', 'enemy')).toBe('enemy_cursed_sentinel');
      expect(derivePrefabId('  Multiple   Spaces!  ', 'object')).toBe('prop_multiple_spaces');
    });

    it('falls back to the bare prefix for an unsluggable name', () => {
      expect(derivePrefabId('!!!', 'prop')).toBe('prop');
    });

    it('never reuses an id that is already registered', () => {
      // registerPrefab is last-wins, so a reused id silently REPLACES a shipped
      // asset. The suffix has to be applied before registration.
      expect(allocatePrefabId('prop_well', [])).toBe('prop_well');
      expect(allocatePrefabId('prop_well', ['prop_well'])).toBe('prop_well_2');
      expect(allocatePrefabId('prop_well', ['prop_well', 'prop_well_2'])).toBe('prop_well_3');
    });
  });

  describe('bounds', () => {
    it('measures across all parts including overhangs', () => {
      // The blood-font lesson: the bowl overhangs the pedestal, so the widest
      // part decides — not the base.
      const bounds = computePartsBounds([
        { type: 'box', color: '#000000', size: { x: 0.9, y: 0.25, z: 0.9 }, position: { x: 0, y: 0.125, z: 0 } },
        { type: 'cylinder', color: '#000000', size: { x: 1.3, y: 0.3, z: 1.3 }, position: { x: 0, y: 0.85, z: 0 } },
      ]);
      expect(bounds.width).toBeCloseTo(1.3, 5);
      expect(bounds.depth).toBeCloseTo(1.3, 5);
      // 0 .. 1.0 — the pedestal bottom is at y = 0 (a `slab` base sits on the
      // ground), the bowl top at y = 1.0.
      expect(bounds.height).toBeCloseTo(1.0, 5);
      expect(bounds.minY).toBeCloseTo(0, 5);
    });

    it('reports minY so a floating prop is detectable', () => {
      expect(computePartsBounds([
        { type: 'box', color: '#000000', size: { x: 1, y: 1, z: 1 }, position: { x: 0, y: 0.4, z: 0 } },
      ]).minY).toBeCloseTo(-0.1, 5);
    });

    it('degenerates safely with no parts', () => {
      expect(computePartsBounds([])).toEqual({ width: 1, height: 1, depth: 1, minY: 0 });
    });
  });

  describe('definition building', () => {
    it('derives the box collider from the parts, not from a guess', () => {
      const { definition } = buildGeneratedPrefab(well());
      const bounds = computePartsBounds(well().parts);
      expect(definition.collider).toEqual({
        shape: 'box',
        size: { width: bounds.width, height: bounds.height, depth: bounds.depth },
      });
    });

    it('gives an enemy a capsule collider sized from its body', () => {
      const spec = {
        ...well(),
        name: 'Cursed Sentinel',
        kind: 'enemy' as const,
        enemy: { hp: 250, speed: 4.2, aiType: 'sentinel' },
      };
      const { definition } = buildGeneratedPrefab(spec);
      const bounds = computePartsBounds(spec.parts);
      expect(definition.entityType).toBe('Prefab_Enemy');
      expect(definition.collider?.shape).toBe('capsule');
      expect(definition.collider?.size).toEqual({
        capsuleRadius: Math.max(bounds.width, bounds.depth) / 2,
        capsuleHeight: bounds.height + Math.max(bounds.width, bounds.depth),
      });
      // Without the gameplay component it is a statue with a name like an enemy.
      const gameplay = definition.components?.find((c) => c.name === 'gameplay');
      expect(gameplay?.data).toEqual({ hp: 250, speed: 4.2, aiType: 'sentinel' });
      expect(definition.tags).toContain('enemy');
    });

    it('keeps an inert object visible to the library without enemy machinery', () => {
      const { definition } = buildGeneratedPrefab({ ...well(), kind: 'object' });
      expect(definition.entityType).toBe('Prefab_Prop');
      expect(definition.collider?.shape).toBe('box');
      expect(definition.components ?? []).toHaveLength(0);
    });

    it('normalizes every part colour and warns about a bad one', () => {
      const spec = {
        ...well(),
        parts: [
          { type: 'box' as const, color: '8a7f6a', size: { x: 1, y: 1, z: 1 }, position: { x: 0, y: 0.5, z: 0 } },
          { type: 'box' as const, color: '#zzz', size: { x: 1, y: 1, z: 1 }, position: { x: 0, y: 1.5, z: 0 } },
        ],
      };
      const { definition, warnings } = buildGeneratedPrefab(spec);
      expect(definition.compositeMesh?.[0].color).toBe('#8a7f6a');
      expect(definition.compositeMesh?.[1].color).toBe('#ffffff');
      expect(warnings.join(' ')).toContain('invalid colour');
      expect(definition.color).toBe(0x8a7f6a); // first part drives the swatch
    });

    it('warns when parts sink below the base', () => {
      const spec = {
        ...well(),
        parts: [
          { type: 'box' as const, color: '#000000', size: { x: 1, y: 1, z: 1 }, position: { x: 0, y: -0.4, z: 0 } },
        ],
      };
      const { warnings } = buildGeneratedPrefab(spec);
      expect(warnings.join(' ')).toContain('below the base');
    });

    it('suffixes the id and says so when the name is already taken', () => {
      const { prefabId, warnings } = buildGeneratedPrefab(well(), ['prop_stone_well']);
      expect(prefabId).toBe('prop_stone_well_2');
      expect(warnings.join(' ')).toContain('already registered');
    });

    it('carries the editor metadata the library reads', () => {
      const { definition } = buildGeneratedPrefab(well());
      expect(definition.metadata?.editorMetadata?.displayName).toBe('Stone Well');
      expect(definition.metadata?.editorMetadata?.category).toBe('Props');
      expect(definition.compositeMesh).toHaveLength(3);
      expect(definition.networked).toBe(true);
      expect(definition.tags).toContain('generated');
    });

    it('refuses a nameless or partless spec', () => {
      expect(() => buildGeneratedPrefab({ ...well(), name: '   ' })).toThrow(/needs a name/);
      expect(() => buildGeneratedPrefab({ ...well(), parts: [] })).toThrow(/at least one part/);
    });
  });
});
