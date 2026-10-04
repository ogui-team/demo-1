/**
 * SpawnPointComponent
 * ===================
 * Authored, editable spawn marker data.
 *
 * Why this exists
 * ---------------
 * Team affiliation used to be baked into the prefab asset
 * (`drift_bomb_attacker_spawn_point` / `..._defender_...` and their tags). That
 * forces an author to pick the right prefab instead of configuring the object,
 * and a marker could not be re-teamed without deleting and re-placing it.
 *
 * This component makes the team a property of the placed instance, so the same
 * "Player Spawn Point" prefab can serve any mode. Existing prefabs keep
 * working: `team` defaults to `'neutral'`, and
 * `readSpawnTeamFromEntity()` falls back to the prefab's baked tags when no
 * explicit team was authored.
 */

export type SpawnTeam =
  | 'neutral'
  | 'attacker'
  | 'defender'
  | 'vampire'
  | 'human'
  | 'survivor'
  | 'spectator';

export const SPAWN_TEAM_OPTIONS: ReadonlyArray<{ value: SpawnTeam; label: string }> = [
  { value: 'neutral', label: 'Neutral / any team' },
  { value: 'attacker', label: 'Attacker' },
  { value: 'defender', label: 'Defender' },
  { value: 'vampire', label: 'Vampire' },
  { value: 'human', label: 'Human' },
  { value: 'survivor', label: 'Survivor' },
  { value: 'spectator', label: 'Spectator' },
];

export interface SpawnPointComponentData {
  type: 'spawnPoint';
  /** Which team this marker belongs to. */
  team: SpawnTeam;
  /**
   * Optional relative weighting when several markers of the same team exist.
   * Higher values are picked more often.
   */
  weight: number;
  /** Search radius around the marker used to find a clear standing spot. */
  radius: number;
  /** Only spawn a player here in these game modes; empty means all modes. */
  modeFilter: string[];
  /** When false the marker is ignored at runtime (handy while authoring). */
  enabled: boolean;
}

export function createSpawnPointComponent(overrides: Partial<SpawnPointComponentData> = {}): SpawnPointComponentData {
  return {
    type: 'spawnPoint',
    team: overrides.team ?? 'neutral',
    weight: Math.max(0.01, overrides.weight ?? 1),
    radius: Math.max(0.1, overrides.radius ?? 1.5),
    modeFilter: Array.isArray(overrides.modeFilter) ? [...overrides.modeFilter] : [],
    enabled: overrides.enabled ?? true,
  };
}

const TEAM_VALUES = new Set<string>([
  'neutral', 'attacker', 'defender', 'vampire', 'human', 'survivor', 'spectator',
]);

export function isValidSpawnTeam(value: unknown): value is SpawnTeam {
  return typeof value === 'string' && TEAM_VALUES.has(value);
}

/**
 * Resolves the team for a placed spawn marker.
 *
 * Priority: explicit `spawnPoint.team` component → prefab `tags` → prefab
 * `metadata.gameplay.markerType` → 'neutral'.
 */
export function readSpawnTeamFromEntity(entity: {
  getComponent(name: string): { data?: Record<string, unknown> } | undefined;
  type?: string;
}): SpawnTeam {
  const explicit = entity.getComponent('spawnPoint')?.data as { team?: unknown } | undefined;
  // Bind the value first. A type predicate on `explicit?.team` proves the VALUE
  // is a SpawnTeam, but it does not re-narrow `explicit` itself, so returning
  // `explicit.team` was still "possibly undefined".
  const explicitTeam = explicit?.team;
  if (isValidSpawnTeam(explicitTeam)) {
    return explicitTeam;
  }

  const prefab = entity.getComponent('prefab')?.data as {
    tags?: unknown;
    metadata?: { gameplay?: { markerType?: unknown } };
  } | undefined;

  // Same reason as above: `Array.isArray(prefab?.tags)` narrows the tags value,
  // never the `prefab` object, so `prefab.tags` stayed possibly-undefined.
  const prefabTags = prefab?.tags;
  const tags = Array.isArray(prefabTags)
    ? prefabTags.filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.toLowerCase())
    : [];
  for (const candidate of TEAM_VALUES) {
    if (candidate !== 'neutral' && tags.includes(candidate)) {
      return candidate as SpawnTeam;
    }
  }

  const markerType = String(prefab?.metadata?.gameplay?.markerType ?? '').toLowerCase();
  if (markerType.includes('attacker')) return 'attacker';
  if (markerType.includes('defender')) return 'defender';

  const typeLower = String(entity.type ?? '').toLowerCase();
  if (typeLower.includes('attacker')) return 'attacker';
  if (typeLower.includes('defender')) return 'defender';
  if (typeLower.includes('vampire')) return 'vampire';

  return 'neutral';
}
