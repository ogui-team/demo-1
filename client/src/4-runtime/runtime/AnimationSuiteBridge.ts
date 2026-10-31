/**
 * AnimationSuiteBridge
 *
 * Two-way bridge between the engine and the external monster/enemy animation
 * suite ("aistudio"):
 *
 *   exportAnimationSuiteState(host)  — engine  →  suite
 *   importAnimationSuitePayload(...) — suite   →  engine
 *
 * The bridge owns NO scene graph, no three.js objects, and no ECS. It talks
 * to the engine through an injected `AnimationSuiteHost` adapter, which keeps
 * it testable and keeps the 4-runtime layer from reaching into 2-systems
 * internals beyond the public prefab/asset surface.
 *
 * Data flow the external suite depends on:
 *
 *   1. Suite calls `exportPayload()` (SDK service) or listens to
 *      `animationSuite:exported` on the event bus → receives the catalog of
 *      enemies/props, the registered model inventory, and each prefab's rest
 *      transform. The suite authors idle/walk/attack/cast clips against each
 *      model key and shows them in its viewport with play/pause and speed
 *      controls.
 *   2. Suite sends back an `AnimationSuiteImportPayload` (per-enemy clip
 *      assignments + speed/loop). The bridge writes the assignment onto the
 *      prefab definition (so future spawns carry it) and applies an
 *      `animation` component to every living entity of that prefab (so the
 *      running AnimationSystem plays the clip immediately).
 */

import type {
  PrefabSpawnCatalogEntry,
  PrefabDefinition,
} from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';
import type { RegisteredAssetInfo } from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import { listRegisteredAssets } from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import {
  registerClipsForKey,
  getClipRegistryStats,
} from '@engine/2-systems/gameplay/systems/animation/AnimationClipRegistry';
import type { AnimationComponentData } from '@engine/2-systems/gameplay/systems/animation/AnimationComponent';
import { ANIMATION_SUITE_CONTRACT_VERSION } from '@shared/contracts';
import type {
  AnimationSuiteExportPayload,
  AnimationSuiteImportPayload,
  AnimationSuiteImportResult,
  AnimationSuiteEnemyEntry,
  AnimationSuiteModelEntry,
  AnimationSuiteEnemyAssignment,
  AnimationSuiteClipDefinition,
  AnimationSuiteClipRegistrationResult,
} from '@shared/contracts';

/** Public event bus channels the suite can subscribe to / emit on. */
export const ANIMATION_SUITE_SERVICE_ID = 'animation_suite';
export const EVENT_EXPORT_REQUEST = 'plugin:animationSuite:exportRequest';
export const EVENT_EXPORTED = 'plugin:animationSuite:exported';
export const EVENT_IMPORT = 'plugin:animationSuite:import';
export const EVENT_IMPORTED = 'plugin:animationSuite:imported';
export const EVENT_REGISTER_CLIPS = 'plugin:animationSuite:registerClips';
export const EVENT_REGISTERED_CLIPS = 'plugin:animationSuite:registeredClips';
export const EVENT_SET_CLIP = 'plugin:animationSuite:setClip';
export const EVENT_CLIP_SET = 'plugin:animationSuite:clipSet';

/** Default rest transform for prefabs that author none. */
const DEFAULT_REST: Required<AnimationSuiteEnemyEntry['rest']> = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
};

/** Default applied animation (the engine's animation component defaults). */
const DEFAULT_APPLIED: AnimationComponentData = {
  clip: '',
  speed: 1,
  loop: true,
  blendTime: 0.2,
};

/** The engine surface the bridge needs. One rule, one module: every consumer
 * of the prefab catalog goes through these calls, same as resolvePrefabVisualSource. */
export interface AnimationSuiteHost {
  /** Read-only catalog view (enemies, props, altar … everything in getSpawnCatalog). */
  getSpawnCatalog(): readonly PrefabSpawnCatalogEntry[];
  /** Read a single prefab definition (source of modelKey / assetKey / restTransform / animation). */
  getPrefabDefinition(name: string): PrefabDefinition | undefined;
  /** Re-register a prefab — the mutation path import uses to store assignments. */
  registerPrefab(name: string, definition: PrefabDefinition): void;
  /** Optional: living entity ids spawned from a prefab, for live component application. */
  findEntitiesByPrefab?(prefabName: string): readonly string[];
  /** Optional: add/replace the `animation` component on a living entity. */
  applyAnimationToEntity?(entityId: string, data: Partial<AnimationComponentData>): boolean;
  /** Optional: set only the clip on a living entity's animation component — the suite's mode selector (Idle / Walk / Attack / Cast) drives this. */
  setEntityAnimationClip?(entityId: string, clipName: string): boolean;
}

function restTransformOf(def: PrefabDefinition | undefined): AnimationSuiteEnemyEntry['rest'] {
  if (!def?.restTransform) return { ...DEFAULT_REST };
  return {
    position: { ...(def.restTransform.position ?? DEFAULT_REST.position) },
    rotation: { ...(def.restTransform.rotation ?? DEFAULT_REST.rotation) },
    scale: { ...(def.restTransform.scale ?? DEFAULT_REST.scale) },
  };
}

function modelKeyOf(def: PrefabDefinition | undefined): string | null {
  return def ? (def.assetKey ?? def.modelKey ?? null) : null;
}

function isModelAsset(info: RegisteredAssetInfo): boolean {
  return !info.kind || (info.kind as string) === 'model';
}

/**
 * Engine → suite. Serializes the engine's enemy/prop catalog and model
 * registry into a payload the suite can load into its viewport.
 *
 * Every enemy in `getSpawnCatalog()` is exported, whether it currently draws
 * a model (`assetKey`) or a hand-built `compositeMesh`. The suite treats a
 * null modelKey as a rig it can author against.
 */
export function exportAnimationSuiteState(
  host: AnimationSuiteHost,
  engineVersion: string,
): AnimationSuiteExportPayload {
  const enemies: AnimationSuiteEnemyEntry[] = [];
  for (const entry of host.getSpawnCatalog()) {
    const def = host.getPrefabDefinition(entry.id);
    enemies.push({
      id: entry.id,
      label: entry.label,
      category: entry.category,
      tags: entry.tags,
      accentColor: entry.accentColor,
      assetUrl: entry.assetUrl ?? null,
      modelKey: modelKeyOf(def),
      rest: restTransformOf(def),
      gameplay: def?.metadata?.runtimeMetadata as
        | { hp?: number; speed?: number; aiType?: string }
        | undefined,
    });
  }

  const models: AnimationSuiteModelEntry[] = [];
  for (const info of listRegisteredAssets()) {
    if (!isModelAsset(info)) continue;
    models.push({
      key: info.key,
      path: null,
      type: 'model',
      loaded: true,
      variants: info.variants ?? 1,
      clipNames: [],
    });
  }
  models.sort((left, right) => left.key.localeCompare(right.key));

  return {
    version: ANIMATION_SUITE_CONTRACT_VERSION,
    engineVersion,
    generatedAt: Date.now(),
    enemies,
    models,
    clipLibrary: [],
  };
}

function coerceAssignment(value: unknown): AnimationSuiteEnemyAssignment | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const out: AnimationSuiteEnemyAssignment = {};
  let hasClip = false;
  for (const key of ['idle', 'walk', 'attack', 'cast'] as const) {
    if (typeof record[key] === 'string') {
      out[key] = record[key];
      hasClip = true;
    }
  }
  if (typeof record.speed === 'number' && Number.isFinite(record.speed)) out.speed = record.speed;
  if (typeof record.loop === 'boolean') out.loop = record.loop;
  if (!hasClip) return null;
  return out;
}

function isImportPayloadShape(value: unknown): value is AnimationSuiteImportPayload {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.version === 'string' &&
    typeof record.engineVersion === 'string' &&
    typeof record.assignments === 'object' &&
    record.assignments !== null &&
    !Array.isArray(record.assignments)
  );
}

/**
 * Suite → engine. Validates the payload, writes each assignment onto its
 * prefab definition (re-registration is the supported mutation path), and
 * applies an `animation` component to every living entity of that prefab so
 * the running AnimationSystem picks the clip up immediately.
 *
 * Returns an ImportResult the suite (or a UI reflecting it) can read: which
 * assignments were applied, which prefabs were rejected and why, and any
 * schema errors. Unknown input stays observable — nothing is silently dropped.
 */
export function importAnimationSuitePayload(
  payload: unknown,
  host: AnimationSuiteHost,
  engineVersion: string,
): AnimationSuiteImportResult {
  const result: AnimationSuiteImportResult = {
    accepted: false,
    applied: 0,
    rejected: [],
    errors: [],
  };

  if (!isImportPayloadShape(payload)) {
    result.errors.push('AnimationSuiteImportPayload has an invalid shape');
    return result;
  }

  const versionOk =
    payload.version === ANIMATION_SUITE_CONTRACT_VERSION || !payload.version;
  if (!versionOk) {
    result.errors.push(
      `Animation suite contract version mismatch: payload "${payload.version}", engine expects "${ANIMATION_SUITE_CONTRACT_VERSION}"`,
    );
    // Still apply the assignments when the shape is valid — only the version
    // declaration is stale, not the data — but record it so the suite can bump.
    result.errors.push('Continuing with version mismatch; data applied on a best-effort basis');
  }

  const assignments = payload.assignments as Record<string, AnimationSuiteEnemyAssignment>;
  for (const [enemyId, raw] of Object.entries(assignments)) {
    const assignment = coerceAssignment(raw);
    if (!assignment) {
      result.rejected.push({ enemyId, reason: 'assignment has no usable idle/walk/attack/cast clip' });
      continue;
    }

    const def = host.getPrefabDefinition(enemyId);
    if (!def) {
      result.rejected.push({ enemyId, reason: 'unknown prefab id' });
      continue;
    }

    const next: PrefabDefinition = { ...def, animation: assignment };
    try {
      host.registerPrefab(enemyId, next);
    } catch (error) {
      result.rejected.push({ enemyId, reason: String(error ?? 'registration failed') });
      continue;
    }

    // Apply to living entities so the current frame reflects the import.
    const appliedClip = assignment.idle ?? DEFAULT_APPLIED.clip;
    const applied: Partial<AnimationComponentData> = {
      clip: appliedClip,
      speed: assignment.speed ?? DEFAULT_APPLIED.speed,
      loop: assignment.loop ?? DEFAULT_APPLIED.loop,
      blendTime: DEFAULT_APPLIED.blendTime,
    };
    const entityIds = host.findEntitiesByPrefab?.(enemyId) ?? [];
    for (const entityId of entityIds) {
      host.applyAnimationToEntity?.(entityId, applied);
    }

    result.applied += 1;
  }

  result.accepted = true;
  return result;
}

/**
 * Suite → engine. Registers authored clips the suite created against a model
 * key so `getAuthoredAnimationClips` (and therefore the AnimationSystem) can
 * resolve them by name. The clip data travels with the call; the registry
 * builds real `THREE.AnimationClip` objects from the serializable definitions.
 *
 * This is the write half of the import path: `importAnimationSuitePayload`
 * stores clip NAMES on prefabs; `registerModelClips` supplies the clip BODIES
 * those names refer to.
 */
export function registerModelClips(
  key: string,
  clipDefs: readonly AnimationSuiteClipDefinition[],
  host?: AnimationSuiteHost,
): AnimationSuiteClipRegistrationResult {
  const result = registerClipsForKey(key, clipDefs);

  // If a host is supplied, refresh every living entity of that model's prefab
  // so the newly registered clips become playable immediately. The registry
  // itself is the source of truth; the host pass is an optimization, not a
  // second owner of the mapping.
  if (host) {
    for (const [name, def] of prefabDefinitionsByModelKey(host)) {
      if (def.assetKey === key || def.modelKey === key) {
        const ids = host.findEntitiesByPrefab?.(name) ?? [];
        for (const entityId of ids) {
          host.setEntityAnimationClip?.(entityId, def.animation?.idle ?? '');
        }
      }
    }
  }

  return result;
}

/** Every prefab whose model key resolves to the given key, plus its definition. */
function prefabDefinitionsByModelKey(host: AnimationSuiteHost): Array<[string, PrefabDefinition]> {
  const out: Array<[string, PrefabDefinition]> = [];
  for (const entry of host.getSpawnCatalog()) {
    const def = host.getPrefabDefinition(entry.id);
    if (def) out.push([entry.id, def]);
  }
  return out;
}

/**
 * Suite → engine. Sets only the clip on a living entity's animation component.
 * This is how the suite's Mode Selector (Idle / Walk / Attack / Cast) drives
 * an entity: pick a mode, look up its clip name from the imported assignment,
 * and call this for each entity of that prefab.
 *
 * Falls back to `applyAnimationToEntity` when the host does not expose the
 * clip-only setter, preserving the clip while keeping speed/loop intact.
 */
export function setEntityAnimationClip(
  entityId: string,
  clipName: string,
  host: AnimationSuiteHost,
): boolean {
  if (typeof host.setEntityAnimationClip === 'function') {
    return host.setEntityAnimationClip(entityId, clipName);
  }
  return host.applyAnimationToEntity?.(entityId, { clip: clipName }) ?? false;
}

/** Convenience: JSON string of an export payload, ready to send to the suite. */
export function serializeExportPayload(payload: AnimationSuiteExportPayload): string {
  return JSON.stringify(payload, null, 2);
}

/** Convenience: parse an import payload from JSON the suite sent back. */
export function deserializeImportPayload(json: string): { payload: unknown; error: string | null } {
  try {
    return { payload: JSON.parse(json), error: null };
  } catch (error) {
    return { payload: null, error: `Invalid animation suite import JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

