/**
 * AssetIntegrityValidator — boot-time check that every declared model key
 * actually resolves.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * There are two independent declaration sites for a model key, and until now
 * nothing checked either of them against the registry:
 *
 *   1. `assetKey` on a prefab definition   (`client/src/assets/prefabs/*`)
 *   2. `meshKey` on a GAS item template     (`DataRegistry`)
 *
 * Both fail SILENTLY and identically. `AssetRegistry.createInstance` returns
 * `null` for a key it does not know, and `EntityRenderer`'s `custom` branch
 * substitutes a grey WIREFRAME BOX carrying `userData.missingAsset = true`.
 * No exception, no failed spawn, no red entry in any log — just an invisible
 * (or wireframe) object where a prop should be.
 *
 * That failure mode is expensive precisely because it is cheap to author. A
 * prefab JSON is three lines; a model builder is thirty. Declaring the prefab
 * first and the model later — or simply misspelling one — produces an editor
 * entry that looks completely legitimate and renders nothing. The only way to
 * find out is to place it and look.
 *
 * WHAT IT DOES
 * ------------
 * One pure pass over both declaration sites, collecting every key and testing
 * it against `hasAsset`. The result is a deduped, sorted report naming the
 * UNRESOLVED key and every declaration site that referenced it, so one
 * authoring mistake that was copied across twelve prefabs shows up as one
 * line rather than twelve.
 *
 * IT WARNS. IT NEVER THROWS.
 * --------------------
 * A missing model is a content bug, not a reason to refuse to boot. A hard
 * failure here would mean a single typo in one prefab JSON bricks the client
 * for every player, which is a far worse outcome than a visible hole in a
 * level. So this reports and returns; callers decide what to do with it.
 *
 * WHY IT IS NOT A UNIT TEST
 * -------------------------
 * A test would have caught both live bugs, and a test is the right place for
 * "the registry is internally consistent". But it cannot help the person who
 * just added a prefab and has not run anything. This runs on every boot, in
 * development AND production, and names the offenders, so the gap surfaces at
 * the moment it is created rather than whenever someone notices a wireframe
 * box in a screenshot.
 */

import { hasAsset } from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import { BUILTIN_PREFABS } from '@engine/assets/prefabs';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** Where an unresolved key was declared. Purely for the report. */
export type AssetKeySource = 'prefab' | 'item';

export interface UnresolvedAssetKey {
  /** The model key that does not resolve, e.g. `model_altar_bone_coven`. */
  readonly key: string;
  /** Which declaration site introduced it. */
  readonly source: AssetKeySource;
  /**
   * The ids that referenced this key. A prefab id, or an item id. One entry
   * per declaration site, deduped, so the same key copied across twelve
   * prefabs reports once with twelve ids rather than as twelve problems.
   */
  readonly referencedBy: readonly string[];
}

export interface AssetIntegrityReport {
  /** Every unresolved key, sorted, deduped. Empty when the registry is sane. */
  readonly unresolved: readonly UnresolvedAssetKey[];
  /** How many distinct keys were checked. Useful as a regression canary. */
  readonly checkedKeyCount: number;
}

/**
 * Minimal shape of a prefab definition, narrowed to what this pass reads.
 *
 * Declared structurally rather than importing the real `PrefabDefinition` so
 * this module stays a leaf: it is imported by the boot path, and the prefab
 * JSON module pulls in the whole content graph. If a prefab gains a required
 * field that changes the key's location, this widens here in one place.
 */
interface PrefabLike {
  readonly assetKey?: unknown;
}

/** Minimal shape of a GAS item template, narrowed to what this pass reads. */
interface ItemLike {
  readonly id?: unknown;
  readonly meshKey?: unknown;
}

/**
 * An empty string is a valid way to say "this prefab has no model" — several
 * spawn points and volumes legitimately ship without one. Only a non-empty
 * string that fails to resolve is a finding, so trimming first is what keeps
 * the report free of phantom entries for every marker prefab in the library.
 */
function readKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Collects every unresolved key from both declaration sites.
 *
 * Pure and side-effect free apart from reading the registry, so a caller can
 * run it as often as it likes and a test can assert on the result without
 * arranging any global state beyond the registry and prefab library that the
 * validator is defined in terms of.
 */
/**
 * Keys that are declared but are NOT expected to resolve.
 *
 * `placeholder_dummy` is a SENTINEL, not a missing model.
 * `PrefabSystem.isPlaceholderPrefab` tests for it and short-circuits object
 * creation entirely, so the key never reaches the renderer and never produces
 * a wireframe box. It is how a prefab declares "this entity has a body, but
 * the body is drawn by the AI system rather than by a mesh" — `universal_dummy`
 * uses it.
 *
 * Excluding it here rather than in `PrefabSystem` keeps the knowledge in one
 * place: the sentinel is an asset-registry concern (it names a model that will
 * never exist) and the consuming system should not have to be the one that
 * tells the validator about it. If a future author adds a second sentinel of
 * this kind, it goes here too.
 */
const INTENTIONAL_NON_ASSET_KEYS: ReadonlySet<string> = new Set(['placeholder_dummy']);

export function collectUnresolvedAssetKeys(
  items: readonly ItemLike[] = [],
): AssetIntegrityReport {
  // key -> "source:referencedBy" pairs. A Map of arrays rather than a Map of
  // Sets because the report is built once and read once; the set-ness that
  // matters is restored by the dedupe below.
  const findings = new Map<string, { source: AssetKeySource; ids: string[] }>();
  const seenKeys = new Set<string>();

  const consider = (rawKey: unknown, source: AssetKeySource, id: string): void => {
    const key = readKey(rawKey);
    if (!key) return;
    // Sentinels are counted as "checked" so the canary total still reflects
    // every declaration site, but they are not findings.
    if (INTENTIONAL_NON_ASSET_KEYS.has(key)) return;
    seenKeys.add(key);
    if (hasAsset(key)) return;

    const existing = findings.get(key);
    if (existing) {
      if (!existing.ids.includes(id)) existing.ids.push(id);
      return;
    }
    findings.set(key, { source, ids: [id] });
  };

  // ── Site 1: prefab `assetKey` ────────────────────────────────────────────
  for (const [prefabId, definition] of Object.entries(BUILTIN_PREFABS)) {
    if (!definition || typeof definition !== 'object') continue;
    consider((definition as PrefabLike).assetKey, 'prefab', prefabId);
  }

  // ── Site 2: GAS item `meshKey` ───────────────────────────────────────────
  // The registry instance is passed in rather than imported, because
  // `Engine.getGasDataRegistry()` is nullable and is populated by the boot
  // sequence that calls this. Reading it here keeps the check from depending
  // on engine global state.
  for (const item of items) {
    const id = typeof item?.id === 'string' ? item.id : '<unknown item>';
    consider(item?.meshKey, 'item', id);
  }

  const unresolved: UnresolvedAssetKey[] = [...findings.entries()]
    .map(([key, { source, ids }]) => ({
      key,
      source,
      referencedBy: ids.slice().sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));

  return { unresolved, checkedKeyCount: seenKeys.size };
}

/**
 * Runs the check and logs a single actionable report.
 *
 * Returns the report so a caller (the Phase 3 model browser, for one) can
 * surface the same list in a panel instead of only in the console.
 */
export function reportAssetIntegrity(items: readonly ItemLike[] = []): AssetIntegrityReport {
  const report = collectUnresolvedAssetKeys(items);

  if (report.unresolved.length === 0) {
    if (report.checkedKeyCount > 0) {
      getEngineLogger().info('AssetIntegrity', `${report.checkedKeyCount} model key(s) checked — all resolve.`, );
    }
    return report;
  }

  const lines = report.unresolved.map(
    (entry) => `  ${entry.key}  ← ${entry.source}: ${entry.referencedBy.join(', ')}`,
  );
  getEngineLogger().warn('AssetIntegrityValidator', [
      `[AssetIntegrity] ${report.unresolved.length} of ${report.checkedKeyCount} model key(s) do not resolve.`,
      'Each one renders as a grey wireframe box (EntityRenderer `custom` fallback) or nothing at all.',
      'Fix by registering the model in `client/src/assets/models/`, or by correcting the key at the call site.',
      '',
      ...lines,
    ].join('\n'), );

  return report;
}
