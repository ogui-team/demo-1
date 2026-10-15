import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem'

/**
 * The ALTAR/TEMPLE pack.
 *
 * These four models shipped in `tropical_dark_fantasy_bundle.ts` under
 * `ALTAR_MODELS` with factories and asset keys — and that is all they had.
 * A model factory in the bundle is a THING THAT CAN BE BUILT; a prefab is the
 * thing the spawn library and the editor can actually PLACE. Without this
 * record the temples were invisible to the editor: the geometry existed, the
 * registry had a factory, and nothing anywhere said "this is a placeable prop
 * with this footprint and this collider".
 *
 * Dimensions, colours and colliders below are read off each factory — the
 * `slab(...)`/`mesh(...)` calls with their sizes and positions — so a prefab
 * matches the model it points at rather than a remembered guess. When a model
 * changes shape, this file is where the truth has to be re-read.
 */
export const TEMPLE_PREFABS: Record<string, PrefabDefinition> = {
  // Sun Step Pyramid: three stepped sandstone tiers (1.8 → 1.4 → 1.0) topped
  // with an obsidian altar stone and a glowing sun octahedron. Total height
  // ~1.1 (the sun fire sits at y = 1.02).
  'prop_temple_step_pyramid': {
    name: 'Sun Step Pyramid',
    entityType: 'Prefab_Prop',
    assetKey: 'model_temple_step_pyramid',
    color: 7893356, // 0x78716c sandstone base tier
    networked: true,
    collider: { shape: 'box', size: { width: 1.8, height: 1.1, depth: 1.8 } },
    components: [
      { name: 'light', data: { type: 'point', color: 16096779, intensity: 2.8, distance: 12, flickering: true } },
    ],
    tags: ['temple', 'pyramid', 'ziggurat', 'landmark', 'structure'],
  },

  // Sacrificial Blood Altar: granite plinth on two legs, blood-grooved table,
  // glowing blood basin. Total height ~0.86.
  'prop_altar_sacrificial_sun': {
    name: 'Sacrificial Blood Altar',
    entityType: 'Prefab_Prop',
    assetKey: 'model_altar_sacrificial_sun',
    color: 1976635, // 0x1e293b granite plinth
    networked: true,
    collider: { shape: 'box', size: { width: 1.3, height: 0.86, depth: 0.85 } },
    components: [
      { name: 'light', data: { type: 'point', color: 14427686, intensity: 2.2, distance: 10, flickering: true } },
    ],
    tags: ['temple', 'altar', 'blood', 'ritual'],
  },

  // Jade Totem Shrine: dark plinth with a back sanctuary wall, roof slab and a
  // glowing jade serpent. Total height ~1.51 (roof slab at y = 1.45).
  'prop_shrine_jade_totem': {
    name: 'Jade Totem Shrine',
    entityType: 'Prefab_Prop',
    assetKey: 'model_shrine_jade_totem',
    color: 1976635, // 0x1e293b plinth / sanctuary stone
    networked: true,
    collider: { shape: 'box', size: { width: 0.95, height: 1.51, depth: 0.65 } },
    components: [
      { name: 'light', data: { type: 'point', color: 1096065, intensity: 1.8, distance: 10, flickering: false } },
    ],
    tags: ['temple', 'shrine', 'totem', 'jade', 'serpent'],
  },

  // Cenote Blood Font: limestone pedestal and bowl overflowing with a glowing
  // blood pool. The BOWL is a radius-0.65 cylinder (diameter 1.3) and it
  // overhangs the 0.9 pedestal, so 1.3 is the real footprint — the collider
  // test caught a first pass that declared the pedestal's 0.9 and let the
  // player clip through the bowl's rim. Total height ~1.0 (pool at y = 0.98).
  'prop_fountain_blood': {
    name: 'Cenote Blood Font',
    entityType: 'Prefab_Prop',
    assetKey: 'model_prop_fountain_blood',
    color: 3359061, // 0x334155 limestone pedestal
    networked: true,
    collider: { shape: 'box', size: { width: 1.3, height: 1.0, depth: 1.3 } },
    components: [
      { name: 'light', data: { type: 'point', color: 12131356, intensity: 2.2, distance: 10, flickering: true } },
    ],
    tags: ['temple', 'fountain', 'blood', 'cenote'],
  },
}
