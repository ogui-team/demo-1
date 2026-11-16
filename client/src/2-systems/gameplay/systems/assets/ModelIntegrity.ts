import { hasAsset } from './AssetRegistry';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface ModelIntegrityIssue {
  readonly prefab: string;
  readonly field: 'assetKey' | 'modelKey';
  readonly key: string;
}

export interface PrefabLikeForIntegrity {
  readonly name?: string;
  readonly assetKey?: string;
  readonly modelKey?: string;
  readonly compositeMesh?: unknown;
}

export interface PrefabSystemLike {
  listPrefabs(): string[];
  getPrefab(name: string): PrefabLikeForIntegrity | undefined;
}

type ResolvedPrefab = { name: string; def: PrefabLikeForIntegrity };

function resolvePrefabs(input: unknown): ResolvedPrefab[] {
  if (Array.isArray(input)) {
    return input.map((def, i) => ({
      name: (def && typeof def === 'object' && typeof (def as PrefabLikeForIntegrity).name === 'string')
        ? (def as PrefabLikeForIntegrity).name as string
        : `prefab_${i}`,
      def: (def && typeof def === 'object' ? def : {}) as PrefabLikeForIntegrity,
    }));
  }
  if (input && typeof (input as PrefabSystemLike).listPrefabs === 'function') {
    const ps = input as PrefabSystemLike;
    return ps.listPrefabs().map((name) => ({ name, def: ps.getPrefab(name) ?? {} }));
  }
  if (input && (input as { prefabs?: unknown }).prefabs instanceof Map) {
    const map = (input as { prefabs: Map<string, PrefabLikeForIntegrity> }).prefabs;
    return [...map.entries()].map(([name, def]) => ({ name, def: def ?? {} }));
  }
  return [];
}

export function validateModelIntegrity(input: unknown): ModelIntegrityIssue[] {
  const issues: ModelIntegrityIssue[] = [];
  for (const { name, def } of resolvePrefabs(input)) {
    for (const field of ['assetKey', 'modelKey'] as const) {
      const raw = def[field];
      if (typeof raw !== 'string' || raw.trim() === '') continue;
      const key = raw.trim();
      if (hasAsset(key)) continue;
      issues.push({ prefab: name, field, key });
    }
  }

  if (issues.length > 0) {
    getEngineLogger().warn(
      'ModelIntegrity',
      `${issues.length} prefab model key(s) do not resolve:`,
      issues.map((i) => `${i.prefab}.${i.field} = ${i.key}`).join(', '),
    );
  }
  return issues;
}
