// Dedicated DriftBomb debug map package (placeholder scaffold).
export const DRIFT_BOMB_DEBUG_MAP_ID = 'driftbomb_debug';

export function isDriftBombDebugMap(mapId: string | null | undefined): boolean {
  return mapId === DRIFT_BOMB_DEBUG_MAP_ID;
}
