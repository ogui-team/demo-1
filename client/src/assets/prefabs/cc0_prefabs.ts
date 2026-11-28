/**
 * The CC0 props, as placeable prefabs.
 *
 * GENERATED DERIVATION, NOT GENERATED CODE — the same pattern as
 * `biome_props_prefabs.ts`. The prefabs are derived from `cc0_manifest.json`
 * and `cc0Assets.ts` at module load, so they cannot drift from the pack: size,
 * blocking volume, display name and category are facts the manifest already
 * measured. Writing them out as N files would be a second owner of those numbers
 * and the place drift starts.
 *
 * It deliberately does NOT set `color` (that becomes `render.color` and
 * `applyMaterialSettings` would stamp it onto every authored material — the
 * composite-prefab colour bug from AGENTS.md §3), and does NOT apply
 * `groundOffsetY` (`GltfModelCache.normalizeToFeet` owns the origin shift).
 */

import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import manifestJson from '../props/cc0_manifest.json';
import { CC0_PROP_REGISTRY, type Cc0PropDefinition } from '../props/cc0Assets';

interface Cc0PropEntry {
  file: string;
  template: string;
  defaultHeight: number;
  decorative: boolean;
  collision: { type: string; width?: number; depth?: number; height: number; offset: [number, number, number] };
  stats: { triangles: number; parts: number; height: number };
}

interface Cc0Manifest {
  packName: string;
  propsCount: number;
  props: Cc0PropEntry[];
}

const CC0_MANIFEST = manifestJson as unknown as Cc0Manifest;

/** CC0 registry category -> catalogue category (explicit, not a name guess). */
const CATEGORY_BY_CC0: Record<Cc0PropDefinition['category'], string> = {
  architecture: 'SetDressing',
  relics: 'SetDressing',
  occult: 'SetDressing',
  foliage: 'Foliage',
  enemies: 'Enemies',
  props: 'Props',
};

/** Prefab ids are entity types, so they must be valid identifiers. */
function pascalCase(id: string): string {
  return id
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/**
 * Door-type CC0 props are generic prefabs (no `interactable`), so the E prompt
 * and the swing never appeared: the prompt + toggle come from PickupSystem
 * reading `interactable`, and DoorRuntimeSystem animates the named panel. The
 * `panelName` is the GLB's mesh node (`Arch_Door_bottompivot` / `Trapdoor`).
 * These are the engine-native config (same shape as `prop_door_single.json`) —
 * no ScriptLibrary "door" script needed (that one lifts the whole entity and
 * would fight this swing).
 */
const DOOR_OVERRIDES: Record<string, NonNullable<PrefabDefinition['interactable']>> = {
  // The arch is a SINGLE mesh, so the whole thing swings (frame included) — but
  // about a VERTICAL side hinge at mid-height (axis Y), like a normal door, not
  // a bottom pivot (which fell over). For a frame-stays swing, use
  // `prop_door_single` (separate frame_* + panel).
  cc0_q_arch_door: {
    interactionType: 'door',
    pickupable: false,
    highlightable: true,
    prompt: 'Open Gate',
    door: {
      mode: 'swing',
      axis: 'y',
      panelName: 'Arch_Door_bottompivot',
      hinge: { x: -0.9, y: 1.3, z: 0 },
      openAngle: -Math.PI / 3,
      directional: true,
      maxAngle: Math.PI / 2,
      open: false,
      promptClosed: 'Open Gate',
      promptOpen: 'Close Gate',
      toggleCollision: true,
      // Per-door cooldown (the gate, not the player). autoCloseMs 0 = stays open
      // (set e.g. 120000 to close after 2 minutes).
      cooldownMs: 1500,
      autoCloseMs: 0,
      frame: { enabled: true, thickness: 0.15, margin: 0.05, color: 0x6b6b6b },
    },
  },
  cc0_q_trap_door: {
    interactionType: 'door',
    pickupable: false,
    highlightable: true,
    prompt: 'Open Trapdoor',
    door: {
      mode: 'slide',
      axis: 'z',
      panelName: 'Trapdoor',
      slideDistance: 1.2,
      open: false,
      promptClosed: 'Open Trapdoor',
      promptOpen: 'Close Trapdoor',
      toggleCollision: true,
      cooldownMs: 1500,
      autoCloseMs: 0,
    },
  },
};

function colliderFor(entry: Cc0PropEntry): PrefabDefinition['collider'] {
  const width = entry.collision.width ?? 0;
  const depth = entry.collision.depth ?? 0;
  return {
    shape: 'box',
    size: { width, height: entry.collision.height, depth },
    isStatic: true,
  };
}

function toPrefab(entry: Cc0PropEntry): PrefabDefinition {
  const registry = CC0_PROP_REGISTRY[entry.template];
  const category = registry ? CATEGORY_BY_CC0[registry.category] : 'Props';
  const displayName = registry?.name ?? entry.template.replace(/_/g, ' ');
  const interactable = DOOR_OVERRIDES[entry.template];
  return {
    name: entry.template,
    entityType: `Prefab_${pascalCase(entry.template)}`,
    assetKey: entry.template,
    networked: true,
    collider: colliderFor(entry),
    ...(interactable ? { interactable } : {}),
    tags: ['prop', 'cc0', ...(registry ? [registry.category] : [])],
    metadata: {
      editorMetadata: {
        category,
        displayName,
        description: `${displayName} — CC0, ${entry.stats.triangles} tris, ${entry.stats.height} m tall.`,
      },
    },
  };
}

/**
 * Every CC0 prop, keyed by the id that is ALSO its registry key, its manifest
 * template and its `.glb` filename. One join, three consumers — and
 * `Cc0AssetPack.test.ts` asserts all three agree.
 */
export const CC0_PROP_PREFABS: Record<string, PrefabDefinition> = Object.fromEntries(
  CC0_MANIFEST.props.map((entry) => [entry.template, toPrefab(entry)]),
);