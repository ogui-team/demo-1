import * as THREE from 'three';
import {
  Mulberry32,
  ProceduralContext,
  ProceduralRecipe,
  palette,
  paletteColor,
} from '../proceduralKit';
import { ruinArchRecipe } from './ruinArch';
import { frontierBeaconRecipe } from './frontierBeacon';
import { windBentTreeRecipe } from './windBentTree';

/** Registry of all signature hero prop recipes. */
export const HERO_RECIPES: ProceduralRecipe[] = [
  ruinArchRecipe,
  frontierBeaconRecipe,
  windBentTreeRecipe,
];

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Look up a recipe by id (or short name). */
export function findRecipe(id: string): ProceduralRecipe | undefined {
  const key = normalizeKey(id);
  return HERO_RECIPES.find((r) => {
    const n = normalizeKey(r.id);
    return n === key || n.includes(key) || key.includes(n);
  });
}

/** Build a recipe by id, returning a grounded group. */
export function buildRecipe(id: string, seed: number = 1): THREE.Group {
  const recipe = findRecipe(id);
  if (!recipe) throw new Error(`No procedural recipe with id/name: ${id}`);
  const ctx: ProceduralContext = {
    rng: new Mulberry32(seed),
    palette,
    paletteColor,
  };
  return recipe.build(seed, ctx);
}

/** Look up a recipe by short name (case-insensitive). */
export function findShortRecipe(short: string): ProceduralRecipe | undefined {
  const normalized = normalizeKey(short);
  return HERO_RECIPES.find((r) => normalizeKey(r.id) === normalized);
}
