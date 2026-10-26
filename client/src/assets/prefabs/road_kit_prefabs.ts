/**
 * The road and ground kit, as placeable prefabs.
 *
 * WHY THIS IS DERIVED AND NOT NINE JSON FILES
 * -------------------------------------------
 * Same reason as `biome_props_prefabs.ts`: the footprint of a road section is
 * not authored data, it is `(halfWidth + shoulder) * 2` by `length` — the exact
 * numbers the mesh was built from. Writing the collider out by hand would make
 * a second owner of that arithmetic, and a width change in `road_kit.ts` would
 * silently leave a collider standing in the old shape. `roadSectionFootprint`
 * and `groundPlateFootprint` are the kit's own answers, so the prefab cannot
 * disagree with the body it describes.
 *
 * WHAT THIS DELIBERATELY DOES NOT SET
 * -----------------------------------
 *  1. `color`. A prefab's colour becomes `render.color`, and
 *     `applyMaterialSettings` stamps it onto every material in the body — the
 *     composite-prefab colour collapse from AGENTS.md §3. These roads grade
 *     themselves with vertex colours (crown, shoulders, verge), and one swatch
 *     would flatten that into a single flat surface.
 *  2. `groundOffsetY`. The kit already puts the driving surface at y = 0, and
 *     `GltfModelCache.normalizeToFeet` does the same job for authored models.
 *     Adding an offset here would sink the road by its own correction.
 */

import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import {
  GROUND_PLATE_STYLES,
  ROAD_SECTION_BEND,
  ROAD_SECTION_LENGTH,
  ROAD_STYLES,
  groundPlateFootprint,
  roadSectionFootprint,
  type GroundPlateStyleId,
  type RoadStyleId,
} from '../models/road_kit';

/** Prefab ids are entity types, so they must be valid identifiers. */
function pascalCase(id: string): string {
  return id
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/**
 * How a road surface sounds underfoot.
 *
 * Read by the audio system when a player walks on the piece, and it is the one
 * piece of data here that genuinely differs BETWEEN styles rather than being
 * derived from a measurement.
 */
const AUDIO_SURFACE_BY_ROAD: Record<RoadStyleId, string> = {
  dirt: 'dirt',
  cobble: 'stone',
  flagstone: 'stone',
  timber: 'wood',
};

function roadPrefab(style: RoadStyleId, bend: number | null): PrefabDefinition {
  const road = ROAD_STYLES[style];
  const suffix = bend === null ? '' : '_bend';
  const name = `road_section_${style}${suffix}`;
  const footprint = roadSectionFootprint(style, ROAD_SECTION_LENGTH);
  return {
    name,
    entityType: `Prefab_${pascalCase(name)}`,
    assetKey: `model_${name}`,
    networked: true,
    collider: {
      shape: 'box',
      size: {
        // A bent section still fits inside the straight footprint: the arc's
        // sagitta is inside the width, and the collider is a placement aid, not
        // a cloth. Stated here because a bent tile is visibly not a box.
        width: footprint.width,
        height: 0.24,
        depth: footprint.depth,
      },
      isStatic: true,
    },
    tags: ['road', 'kit', 'surface', 'modular'],
    metadata: {
      editorMetadata: {
        category: 'Structures_Set',
        displayName: `Road — ${road.label}${bend === null ? '' : ' (bend)'}`,
        description: `${footprint.width.toFixed(2)} m wide, ${ROAD_SECTION_LENGTH} m long, ${
          bend === null ? 'straight' : `${Math.round((bend * 180) / Math.PI)}° turn`
        }. Driving surface sits at y = 0.`,
      },
      runtimeMetadata: {
        biomeCompatibility: ['medieval', 'dark_fantasy', 'ruins'],
        collisionClass: 'static',
        traversal: { walkable: true, climbable: false },
        audioSurfaceType: AUDIO_SURFACE_BY_ROAD[style],
        streamingCost: 1,
        gpuInstancing: true,
        renderCompatibility: ['3d', 'orthographic', 'top-down'],
        gameplay: { walkableSurface: true },
      },
    },
  };
}

function groundPlatePrefab(style: GroundPlateStyleId): PrefabDefinition {
  const plate = GROUND_PLATE_STYLES[style];
  const name = `ground_plate_${style}`;
  const footprint = groundPlateFootprint();
  return {
    name,
    entityType: `Prefab_${pascalCase(name)}`,
    assetKey: `model_${name}`,
    networked: true,
    collider: {
      shape: 'box',
      size: { width: footprint.width, height: footprint.height, depth: footprint.depth },
      isStatic: true,
    },
    tags: ['floor', 'kit', 'surface', 'modular'],
    metadata: {
      editorMetadata: {
        category: 'Structures_Set',
        displayName: plate.label,
        description: `${footprint.width} m square floor plate. Top face sits at y = 0, so plates tile without a lip.`,
      },
      runtimeMetadata: {
        biomeCompatibility: ['medieval', 'dark_fantasy', 'ruins'],
        collisionClass: 'static',
        traversal: { walkable: true, climbable: false },
        audioSurfaceType: style === 'timber_deck' ? 'wood' : style === 'packed_earth' ? 'dirt' : 'stone',
        streamingCost: 1,
        gpuInstancing: true,
        renderCompatibility: ['3d', 'orthographic', 'top-down'],
        gameplay: { walkableSurface: true },
      },
    },
  };
}

const BEND = ROAD_SECTION_BEND;

const ROAD_PREFABS = (Object.keys(ROAD_STYLES) as RoadStyleId[]).flatMap((style) => [
  roadPrefab(style, null),
  roadPrefab(style, BEND),
]);

const PLATE_PREFABS = (Object.keys(GROUND_PLATE_STYLES) as GroundPlateStyleId[]).map(groundPlatePrefab);

/** Every road section and ground plate, keyed by prefab name. */
export const ROAD_KIT_PREFABS: Record<string, PrefabDefinition> = Object.fromEntries(
  [...ROAD_PREFABS, ...PLATE_PREFABS].map((prefab) => [prefab.name, prefab]),
);
