export const FOLIAGE_ENTITY_COMPONENT = 'foliage';

export interface FoliageEntityComponentData {
  atlasId: string;
  frame: string;
  width?: number;
  height?: number;
  tint?: number;
}

export type FoliageEntityRevisionEntry = {
  id: string;
  x: number;
  y: number;
  z: number;
  atlasId: string;
  frame: string;
  width?: number;
  height?: number;
  tint?: number;
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
};

function computeHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function buildFoliageRevision(entries: FoliageEntityRevisionEntry[]): string {
  const normalized = entries
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((entry) => `${entry.id}:${entry.x}:${entry.y}:${entry.z}:${entry.atlasId}:${entry.frame}:${entry.width ?? ''}:${entry.height ?? ''}:${entry.tint ?? ''}:${entry.rotation.x}:${entry.rotation.y}:${entry.rotation.z}:${entry.scale.x}:${entry.scale.y}:${entry.scale.z}`)
    .join('|');
  return computeHash(normalized);
}
