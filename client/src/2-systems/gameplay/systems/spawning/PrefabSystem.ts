import * as THREE from 'three';
import { Entity, Vector3 } from '../../../../1-kernel/core/Entity';
import { SceneGraph } from '@engine/1-kernel/core/SceneGraph';
import { gameBus } from '@engine/1-kernel/core/EventBus';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/SystemContract';
import { createBoxCollider, createCapsuleCollider, createSphereCollider } from '../../game/components/ColliderComponent';
import { createRenderComponent } from '../../game/components/RenderComponent';
import type { RenderCompositePart } from '../../game/components/RenderComponent';
type MultiplayerEventSource = unknown;
import { registerBuiltinModelAssets } from '@engine/assets/models';
import { BUILTIN_PREFABS } from '@engine/assets/prefabs';
import type {
  AnimationComponentData,
  Input2DComponentData,
  Physics2DBodyData,
  SpritePrefabData,
  TilemapPrefabData,
  UIPrefabData,
} from '@engine/2-systems/render/2d/TwoDTypes';
import { PickupComponent, createPickupComponent } from '../components/PickupComponent';
import type { InteractableComponent } from '../components/InteractableComponent';
import { createInteractableComponent } from '../components/InteractableComponent';
import type { WallOpeningComponent } from '../components/WallOpeningComponent';
import { createWallOpeningComponent } from '../components/WallOpeningComponent';
import { createAnimationComponent } from '../animation/AnimationComponent';
import { hasAsset, invalidateAsset, listRegisteredAssets } from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import { resolvePrefabVisualSource } from '@engine/2-systems/gameplay/systems/assets/PrefabVisualSource';
import type { AnimationSuiteEnemyAssignment } from '@shared/contracts';
import {
  getSurfaceSwatch,
  resolveSurfaceFamily,
  type SurfaceTextureFamily,
} from '@engine/2-systems/render/textures/SurfaceTextureLibrary';

type ColliderShape = 'box' | 'sphere' | 'capsule';

export interface PrefabColliderDefinition {
  shape: ColliderShape;
  size: {
    width?: number;
    height?: number;
    depth?: number;
    radius?: number;
    capsuleRadius?: number;
    capsuleHeight?: number;
  };
  /** If true, this collider belongs to a static/immovable object */
  isStatic?: boolean;
}

export interface PrefabComponentDefinition {
  name: string;
  data: Record<string, unknown>;
}

export interface PrefabRuntimeMetadata {
  biomeCompatibility?: string[];
  surfaceTypes?: string[];
  affinities?: string[];
  traits?: string[];
  navigationFlags?: string[];
  streamingCost?: number;
  encounterAffinity?: string[];
  materialAffinity?: string[];
  audioSurfaceType?: string;
  gpuInstancing?: boolean;
  renderCompatibility?: string[];
  aiMetadata?: Record<string, unknown>;
  gameplay?: Record<string, unknown>;
  collisionClass?: string;
  destruction?: {
    state?: string;
    variants?: string[];
  };
  traversal?: {
    walkable?: boolean;
    climbable?: boolean;
    jumpable?: boolean;
    occludesSight?: boolean;
  };
}

export interface PrefabEditorMetadata {
  category?: string;
  displayName?: string;
  description?: string;
  iconKey?: string;
  tags?: string[];
}

export interface PrefabMetadata {
  runtimeMetadata?: PrefabRuntimeMetadata;
  editorMetadata?: PrefabEditorMetadata;
}

export interface CompositeMeshPart {
  /** Optional stable name for runtime targeting/editor authoring (e.g. door panels). */
  name?: string;
  type: 'box' | 'sphere' | 'cylinder' | 'cone';
  color: string;
  // readonly: composite parts are static data; allows `as const` / literal tuples
  scale: readonly [number, number, number];
  position: readonly [number, number, number];
  animation?: 'wiggle' | 'float' | 'none';
  /** Optional generated surface pattern (SurfaceTextureLibrary family name). */
  surfaceTexture?: string;
  roughness?: number;
  metalness?: number;
  emissive?: string;
  emissiveIntensity?: number;
}

function normalizeTag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/\s+/g, '_');
  return normalized === '' ? null : normalized;
}

function humanizePrefabId(value: string): string {
  return value
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Which broad genre a prefab belongs to.
 *
 * This is the SOURCE OF TRUTH for the library's category field, and
 * `GridSpawnLibrary.normalizeCategory` consumes it. The two lists drifted apart
 * for a long time: the source produced twelve categories (`Enemies`, `FX`,
 * `Spawns`, `Navigation`, â€¦) while the consumer only knew five, so everything
 * unrecognised landed in its `return 'whitebox'` catch-all. That filed all 24
 * enemies and all 23 FX prefabs under "whitebox" â€” a category a level designer
 * reads as throwaway blockout. Adding a category here therefore means adding an
 * arm in the consumer too.
 */
export type PrefabCatalogCategory =
  | 'Primitives'
  | 'Surfaces'
  | 'Structures'
  | 'Templates'
  | 'Logic'
  | 'Navigation'
  | 'Spawns'
  | 'Enemies'
  | 'FX'
  | 'Pickups'
  | 'Foliage'
  | 'Props'
  | 'SetDressing'
  | 'Structures_Set'
  | 'Landmarks';

function deriveCatalogCategory(prefab: PrefabDefinition): PrefabCatalogCategory | string {
  const explicit = prefab.metadata?.editorMetadata?.category?.trim();
  if (explicit) return explicit;

  const tags = new Set(prefab.tags ?? []);
  const id = prefab.name.toLowerCase();

  // Explicit authored metadata wins over every heuristic below. A prefab whose
  // JSON says `category: "Structures"` must not be re-filed by a name match.
  if (tags.has('pickup') || id.includes('pickup') || id.startsWith('weapon_')) return 'Pickups';
  if (id.includes('enemy') || id.includes('dummy')) return 'Enemies';
  if (tags.has('fx') || id.startsWith('fx_') || id.includes('torch') || id.includes('light')) return 'FX';
  if (id.includes('spawn')) return 'Spawns';

  // â”€â”€ Id PREFIX rules â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  //
  // The prefix is the strongest signal available and this block used to not
  // exist at all, which is why 88 well-structured prefabs collapsed into a
  // single `'Prefabs'` bucket. They were never uncategorised â€” they were simply
  // never looked at.
  //
  // LONGEST prefix first. `prop_altar_` must be tested before `prop_`, or every
  // altar becomes a generic prop and the distinction that makes the library
  // navigable is lost.
  const PREFIX_CATEGORIES: ReadonlyArray<readonly [string, string]> = [
    ['prop_altar_', 'Structures_Set'],
    ['prop_mask_', 'SetDressing'],
    ['prop_brazier', 'SetDressing'],
    ['prop_lantern', 'SetDressing'],
    ['prop_', 'Props'],
    ['castle_', 'Structures_Set'],
    ['dungeon_', 'Structures_Set'],
    ['pillar_', 'Structures_Set'],
    ['vegetation_', 'Foliage'],
  ];
  for (const [prefix, category] of PREFIX_CATEGORIES) {
    if (id.startsWith(prefix)) return category;
  }

  // Tag fallbacks. Checked AFTER the prefixes so a mislabelled tag cannot
  // outvote the id, but before the final fallback so an authored `foliage`
  // tag still rescues an oddly-named plant.
  if (tags.has('foliage') || tags.has('plant') || tags.has('vegetation')) return 'Foliage';
  if (tags.has('navigation') || id.includes('navmesh')) return 'Navigation';
  if (tags.has('logic') || id.includes('trigger') || id.includes('gate')) return 'Logic';

  return 'Props';
}

/**
 * The glyph drawn in the corner of a spawn-library card.
 *
 * THESE WERE MOJIBAKE, AND THE MAPPING IS KNOWN
 * ---------------------------------------------
 * Every shape below arrived in the library as its own UTF-8 bytes decoded as
 * CP1252 and re-encoded - a fern was literally `ðŸŒ¿` on screen, drawn by
 * `renderThumbnail` with `ctx.fillText`. This file has been round-tripped
 * through two encodings, and the damage is reversible: those characters are the
 * original code points, recovered by decoding the bytes back as UTF-8.
 *
 * So the answer is not to hide the symptom behind letters, it is to put the
 * right code point back. What makes this worth a docblock is that the SAME
 * damage can be reintroduced by any tool that writes this file as CP1252, which
 * is why the guard for it is a test that reads the bytes rather than the visible
 * characters.
 *
 * Category names come from `deriveCatalogCategory`, so adding a category there
 * means adding its glyph here.
 */
function deriveCatalogGlyph(prefab: PrefabDefinition): string {
  const explicit = prefab.metadata?.editorMetadata?.iconKey?.trim();
  if (explicit) return explicit;
  const category = deriveCatalogCategory(prefab).toLowerCase();
  if (category.includes('pickup')) return '◇';
  if (category.includes('foliage')) return '🌿';
  if (category.includes('fx')) return '✦';
  if (category.includes('enemy')) return '☠';
  if (category.includes('spawn')) return '◉';
  // Ordered BEFORE the generic structure/prop checks below, because the split
  // between a placeable SET PIECE and a small decoration is exactly what the
  // glyph is for. Without these two the 22 altars and 11 castle pieces all drew
  // the same ◼ as a swamp fern, which is what made the library unreadable
  // before the categories were split apart.
  if (category.includes('set') || category.includes('landmark')) return '⌂';
  if (category.includes('structure')) return '▣';
  if (category.includes('prop') || category.includes('dressing')) return '☘';
  return '◼';
}

function normalizeTags(tags: unknown): string[] {
  const seen = new Set<string>();
  if (!Array.isArray(tags)) return [];
  for (const tag of tags) {
    const normalized = normalizeTag(tag);
    if (normalized) {
      seen.add(normalized);
    }
  }
  return [...seen].sort();
}

/** Material family plus the surface response that goes with it. */
export interface PrefabSurface {
  /** Passed through to `RenderComponent.surfaceTexture`. */
  readonly textureKey: SurfaceTextureFamily;
  /** Base colour the generated map is multiplied by. */
  readonly tint: number;
  readonly roughness: number;
  readonly metalness: number;
}

/**
 * Per-family surface response.
 *
 * `tint` is white on purpose, and that is worth being explicit about: the
 * generated map already bakes the family's colour in, so white is the
 * NEUTRAL multiplier and the map supplies the hue. A coloured tint here would
 * double-count and wash the family out.
 *
 * What genuinely differs per family is `roughness` / `metalness`, and these are
 * worth real numbers rather than the single `0.6 / 0.1` every prefab used to
 * get. Metalness above all: a steel plate at metalness 0.1 renders as grey
 * paint, because a non-metal surface never picks up the environment's specular
 * response. Getting metalness right is most of what makes a prop look like its
 * material instead of like a tinted box.
 */
const PREFAB_SURFACE_TINTS: Record<SurfaceTextureFamily, PrefabSurface> = {
  crate: { textureKey: 'crate', tint: 0xffffff, roughness: 0.72, metalness: 0.05 },
  wood: { textureKey: 'wood', tint: 0xffffff, roughness: 0.78, metalness: 0.04 },
  fabric: { textureKey: 'fabric', tint: 0xffffff, roughness: 0.92, metalness: 0 },
  ground: { textureKey: 'ground', tint: 0xffffff, roughness: 0.95, metalness: 0 },
  plaster: { textureKey: 'plaster', tint: 0xffffff, roughness: 0.88, metalness: 0 },
  stone: { textureKey: 'stone', tint: 0xffffff, roughness: 0.85, metalness: 0.03 },
  stone_path: { textureKey: 'stone', tint: 0xffffff, roughness: 0.85, metalness: 0.03 },
  brick: { textureKey: 'brick', tint: 0xffffff, roughness: 0.84, metalness: 0.03 },
  metal: { textureKey: 'metal', tint: 0xffffff, roughness: 0.42, metalness: 0.72 },
  roof: { textureKey: 'roof', tint: 0xffffff, roughness: 0.8, metalness: 0.05 },
  water: { textureKey: 'water', tint: 0xffffff, roughness: 0.3, metalness: 0.1 },
};

/**
 * Decide what material a prefab is made of, from its name.
 *
 * Prefabs are authored as JSON with an optional `color` and no texture concept
 * at all, so the only signal available for "what is this made of" is the name.
 * `resolveSurfaceFamily` owns the name-matching; this adds the surface
 * RESPONSE, which differs sharply between a wooden crate and a steel plate even
 * though both are just boxes.
 *
 * Exported so the editor can display the resolved material for a prefab rather
 * leaving the user to infer it from pixels.
 */
export function resolvePrefabSurface(prefab: Pick<PrefabDefinition, 'name' | 'metadata'>): PrefabSurface {
  // An explicit material affinity in metadata wins over the name heuristic â€”
  // it is an authored statement, whereas the name is a guess.
  const declared = prefab.metadata?.runtimeMetadata?.materialAffinity?.[0];
  const family: SurfaceTextureFamily = declared && declared in PREFAB_SURFACE_TINTS
    ? declared as SurfaceTextureFamily
    : resolveSurfaceFamily(prefab.name);
  return PREFAB_SURFACE_TINTS[family] ?? PREFAB_SURFACE_TINTS.stone;
}

function stableStringify(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function computeHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function computePrefabContentHash(prefab: PrefabDefinition): string {
  const content = {
    name: prefab.name,
    entityType: prefab.entityType,
    assetKey: prefab.assetKey,
    color: prefab.color,
    networked: prefab.networked,
    spawnWeight: prefab.spawnWeight,
    minSpacing: prefab.minSpacing,
    maxDrawDistance: prefab.maxDrawDistance,
    collider: prefab.collider,
    pickup: prefab.pickup,
    interactable: prefab.interactable,
    components: prefab.components,
    tags: normalizeTags(prefab.tags ?? []),
    metadata: prefab.metadata?.runtimeMetadata ?? {},
    children: prefab.children?.map((child) => ({ ...child, contentHash: undefined })),
  };
  return computeHash(stableStringify(content));
}

function migrateLegacyMetadata(prefab: PrefabDefinition): void {
  if (!prefab.metadata || typeof prefab.metadata !== 'object' || Array.isArray(prefab.metadata)) {
    return;
  }

  const runtimeMetadata: Record<string, unknown> = {
    ...(prefab.metadata.runtimeMetadata ?? {}),
  };
  const editorMetadata: Record<string, unknown> = {
    ...(prefab.metadata.editorMetadata ?? {}),
  };

  const legacyRuntimeKeys = new Set([
    'biomeCompatibility',
    'audioSurfaceType',
    'streamingCost',
    'gpuInstancing',
    'renderCompatibility',
    'destruction',
    'traversal',
    'collisionClass',
    'aiMetadata',
    'gameplay',
    'materialAffinity',
    'encounterAffinity',
    'surfaceTypes',
    'affinities',
    'traits',
    'navigationFlags',
  ]);
  const legacyEditorKeys = new Set(['category', 'displayName', 'description', 'iconKey', 'tags']);

  for (const key of Object.keys(prefab.metadata)) {
    if (key === 'runtimeMetadata' || key === 'editorMetadata') {
      continue;
    }
    const value = (prefab.metadata as Record<string, unknown>)[key];
    if (legacyRuntimeKeys.has(key)) {
      runtimeMetadata[key] = value;
      continue;
    }
    if (legacyEditorKeys.has(key)) {
      editorMetadata[key] = value;
      continue;
    }
    // unknown fields are handled later by validation
  }

  prefab.metadata = {
    runtimeMetadata: runtimeMetadata as PrefabRuntimeMetadata,
    editorMetadata: editorMetadata as PrefabEditorMetadata,
  };

  for (const child of prefab.children ?? []) {
    migrateLegacyMetadata(child);
  }
}

export interface PrefabDefinition {
  name: string;
  entityType: string;
  assetKey?: string;
  modelKey?: string;
  color?: number;
  networked?: boolean;
  spawnWeight?: number;
  minSpacing?: number;
  maxDrawDistance?: number;
  collider?: PrefabColliderDefinition;
  pickup?: Omit<PickupComponent, 'type'>;
  interactable?: Omit<InteractableComponent, 'type'>;
  wallOpening?: Omit<WallOpeningComponent, 'type'>;
  components?: PrefabComponentDefinition[];
  tags?: string[];
  metadata?: PrefabMetadata;
  offset?: { x: number; y: number; z: number };
  children?: PrefabDefinition[];
  sprite2d?: SpritePrefabData;
  animation2d?: AnimationComponentData;
  tilemap2d?: TilemapPrefabData;
  ui2d?: UIPrefabData;
  physics2d?: Partial<Physics2DBodyData>;
  input2d?: Partial<Input2DComponentData>;
  compositeMesh?: CompositeMeshPart[];
  contentHash?: string;
  /** Authored rest transform (base pose the animation suite returns to on pause). */
  restTransform?: {
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
  };
  /** Animation assignment authored in the suite and imported back into the engine. */
  animation?: AnimationSuiteEnemyAssignment;
}

/** Canonical normalized catalog entry shared by editor and gameplay spawn UI. */
export interface PrefabSpawnCatalogEntry {
  id: string;
  entityType: string;
  label: string;
  category: string;
  description: string;
  glyph: string;
  accentColor: string;
  assetUrl: string | null;
  tags: string[];
  aliases: string[];
}

export interface PrefabCreateOptions {
  position: Vector3;
  rotation?: Vector3;
  scale?: Vector3;
  networked?: boolean;
  parentId?: string | null;
  networkEntityId?: string;
  /** Optional preferred ECS entity id (used for deterministic scene restores). */
  entityId?: string;
}

interface PrefabInstanceRecord {
  prefabName: string;
  objectId: string;
  entityId: string;
}

type PrefabEntityAdapter = Entity;

interface PrefabEntityManagerAdapter {
  onEntityDestroyed(listener: (entity: { id: string }) => void): void;
  getEntity(entityId: string): PrefabEntityAdapter | undefined;
  getEntities(): Iterable<PrefabEntityAdapter>;
  destroyEntity(idOrEntity: string | PrefabEntityAdapter): boolean;
}

type PrefabComponentDef = unknown;

interface ObjectFactoryNode {
  id: string;
  entityId: string;
  children: Array<{ id: string; entityId: string }>;
}

interface ObjectSpawnDef {
  name: string;
  entityType?: string;
  networked?: boolean;
  transform?: {
    position: Vector3;
    rotation: Vector3;
    scale: Vector3;
  };
  components?: PrefabComponentDef[];
  children?: ObjectSpawnDef[];
}

interface PrefabObjectFactory {
  init?(ctx: SystemContext): void;
  setSystemContext?(ctx: SystemContext): void;
  attachClient?(client: MultiplayerEventSource | null): void;
  update(dt: number): void;
  savePrefab(name: string, def: unknown): void;
  spawn(def: unknown, parentId: string | null): string;
  get(id: string): ObjectFactoryNode | undefined;
  remove(id: string): void;
}

interface PrefabStateStoreAdapter {
  set(path: string, value: unknown): void;
}

interface TwoDPrefabExtensionAdapter {
  validatePrefab?(prefab: PrefabDefinition): string[];
  build2DComponents?(prefab: PrefabDefinition): {
    components: Array<{ name: string; data: Record<string, unknown> }>;
    skipDefaultRender: boolean;
  };
}

function clonePrefab<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isLegacyGruntAssetName(value: string): boolean {
  return value.toLowerCase().includes('grunt');
}

function getLegacyPrefabReplacementName(entityType: string): string | null {
  if (isLegacyGruntAssetName(entityType)) {
    return 'universal_dummy';
  }
  return null;
}

export class PrefabSystem {
  private scene: THREE.Scene;
  private entityManager: PrefabEntityManagerAdapter;
  private stateManager: PrefabStateStoreAdapter;
  private objectCreator: PrefabObjectFactory;
  private sceneGraph: SceneGraph | null;
  private prefabs = new Map<string, PrefabDefinition>();
  private instances = new Map<string, PrefabInstanceRecord>();
  private enableLogging: boolean;
  private systemContext: SystemContext | null = null;
  private client: MultiplayerEventSource | null = null;

  constructor(config: {
    scene: THREE.Scene;
    entityManager: PrefabEntityManagerAdapter;
    stateManager: PrefabStateStoreAdapter;
    objectFactory: PrefabObjectFactory;
    sceneGraph?: SceneGraph | null;
    client?: MultiplayerEventSource;
    enableLogging?: boolean;
  }) {
    this.scene = config.scene;
    this.entityManager = config.entityManager;
    this.stateManager = config.stateManager;
    this.sceneGraph = config.sceneGraph ?? null;
    this.enableLogging = config.enableLogging ?? false;
    this.objectCreator = config.objectFactory;

    registerBuiltinModelAssets();
    this.registerBuiltinPrefabs();
    this.entityManager.onEntityDestroyed((entity) => {
      const instance = this.instances.get(entity.id);
      if (!instance) return;
      this.instances.delete(entity.id);
      this.stateManager.set(`prefabInstances.${entity.id}`, undefined as any);
      gameBus.emit('prefabRemoved', {
        prefabName: instance.prefabName,
        entityId: instance.entityId,
        objectId: instance.objectId,
      });
    });

    gameBus.on('CLEANUP_PLACEHOLDER', ({ entityId, networkEntityId, prefabName }) => {
      const entities = [...this.entityManager.getEntities()];
      for (const entity of entities) {
        if (entity.id === entityId) {
          continue;
        }
        const placeholderData = entity.getComponent('placeholder')?.data;
        if (placeholderData?.isPlaceholder !== true) {
          continue;
        }
        const placeholderNetworkEntityId = typeof placeholderData.networkEntityId === 'string'
          ? placeholderData.networkEntityId
          : null;
        if (networkEntityId && placeholderNetworkEntityId !== networkEntityId) {
          continue;
        }
        this.entityManager.destroyEntity(entity.id);
        console.log('[PrefabSystem] Placeholder cleaned up', {
          placeholderEntityId: entity.id,
          replacementEntityId: entityId,
          networkEntityId,
          prefabName,
        });
      }
    });

    if (config.client) {
      this.attachClient(config.client);
    }
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.objectCreator.setSystemContext?.(ctx);
    this.objectCreator.init?.(ctx);
    if (!this.client) {
      this.attachClient(this.resolveContextClient());
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  attachClient(client: MultiplayerEventSource | null = this.resolveContextClient()): void {
    if (!client || client === this.client) return;
    this.client = client;
    this.getObjectFactory().attachClient?.(client);
  }

  update(dt: number): void {
    this.getObjectFactory().update(dt);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        registeredPrefabs: this.prefabs.size,
        liveInstances: this.instances.size,
        hasSystemContext: this.systemContext !== null,
        hasClient: this.client !== null,
        spawnCount: this.instances.size,
        samplePrefabs: this.listPrefabs().slice(0, 12),
      },
    };
  }

  registerPrefab(name: string, definition: PrefabDefinition): void {
    if (isLegacyGruntAssetName(name) || isLegacyGruntAssetName(definition.entityType)) {
      throw new Error(`FATAL_ASSET_ERROR: Legacy grunt asset registration blocked (${name})`);
    }
    const prefab = clonePrefab({ ...definition, name });
    migrateLegacyMetadata(prefab);
    prefab.tags = normalizeTags(prefab.tags ?? []);
    prefab.contentHash = computePrefabContentHash(prefab);
    const issues = this.validatePrefabDefinition(prefab);
    const fatalIssue = issues.some((issue) => issue.startsWith('Unknown metadata namespace:') || issue.startsWith('Invalid metadata field:'));
    if (fatalIssue) {
      throw new Error(`Prefab registration failed for ${name}: ${issues.join('; ')}`);
    }
    this.prefabs.set(name, prefab);
    this.getObjectFactory().savePrefab(name, this.toSpawnDef(prefab, { x: 0, y: 0, z: 0 }));
    this.stateManager.set(`prefabRegistry.${name}`, prefab);
    this.stateManager.set(`prefabRegistryValidation.${name}`, issues);
  }

  registerModelPrefab(assetKey: string): string {
    const name = assetKey;
    // A CURATED PREFAB WINS. The Model Browser calls this unconditionally when
    // a model card is picked, and this method used to overwrite whatever was
    // registered under that key with a generic definition: no collider (the
    // body would stop blocking), `category: 'Props'` (a tree would leave the
    // Foliage folder) and `color: 0xffffff`.
    //
    // The guard belongs HERE rather than at the call site, because the call
    // site is not the only one — the drag path already guards itself, which is
    // how the difference stayed invisible: one caller was careful and the other
    // silently replaced authored data. Two owners of one mapping, again.
    if (this.prefabs.has(name)) return name;
    const definition: PrefabDefinition = {
      name,
      entityType: 'prop',
      assetKey,
      modelKey: assetKey,
      color: 0xffffff,
      tags: ['prop', 'model'],
      metadata: {
        editorMetadata: {
          category: 'Props',
          displayName: humanizePrefabId(assetKey),
          description: `Spawnable model prop: ${assetKey}`,
        },
      },
    };
    this.registerPrefab(name, definition);
    return name;
  }

  registerBuiltinPrefabs(): void {
    Object.entries(BUILTIN_PREFABS).forEach(([name, definition]) => {
      this.registerPrefab(name, definition as PrefabDefinition);
    });
  }

  listPrefabs(): string[] {
    return [...this.prefabs.keys()].sort();
  }

  getSpawnCatalog(): PrefabSpawnCatalogEntry[] {
    return [...this.prefabs.values()]
      .map((prefab) => ({
        id: prefab.name,
        entityType: prefab.entityType,
        label: prefab.metadata?.editorMetadata?.displayName?.trim() || humanizePrefabId(prefab.name),
        category: deriveCatalogCategory(prefab),
        description: prefab.metadata?.editorMetadata?.description?.trim() || `Prefab: ${prefab.entityType}`,
        glyph: deriveCatalogGlyph(prefab),
        // The list swatch used to be `prefab.color ?? 0x8a8a8a`, so every
        // colourless prefab showed the same grey chip â€” the list looked broken
        // even where the 3D prop now renders fine. Falls back to the resolved
        // MATERIAL's swatch rather than to the material's tint (which is white
        // by design, being the neutral map multiplier), or every chip would be
        // white and the change would buy nothing.
        accentColor: `#${((prefab.color ?? getSurfaceSwatch(resolvePrefabSurface(prefab).textureKey)) & 0xffffff).toString(16).padStart(6, '0')}`,
         assetUrl: (prefab.assetKey ?? prefab.modelKey) ? `/assets/models/${(prefab.assetKey ?? prefab.modelKey)}.glb` : null,
        tags: normalizeTags(prefab.tags ?? []),
        aliases: prefab.pickup?.itemId
          ? [String(prefab.pickup.itemId)]
          : prefab.interactable?.itemId
            ? [String(prefab.interactable.itemId)]
            : [],
      }))
      .sort((left, right) => left.label.localeCompare(right.label));
  }

  getPrefabDefinition(prefabName: string): PrefabDefinition | undefined {
    return this.getPrefab(prefabName);
  }

  findPrefabNameByEntityType(entityType: string): string | null {
    const legacyReplacement = getLegacyPrefabReplacementName(entityType);
    if (legacyReplacement && this.prefabs.has(legacyReplacement)) {
      return legacyReplacement;
    }

    for (const [name, prefab] of this.prefabs) {
      if (prefab.entityType === entityType) return name;
    }
    return null;
  }

  getPrefab(name: string): PrefabDefinition | undefined {
    const prefab = this.prefabs.get(name);
    return prefab ? clonePrefab(prefab) : undefined;
  }

  create(prefabName: string, position: Vector3, overrides: Partial<PrefabCreateOptions> = {}): Entity {
    if (isLegacyGruntAssetName(prefabName)) {
      throw new Error(`FATAL_ASSET_ERROR: Legacy grunt prefab creation blocked (${prefabName})`);
    }
    const prefab = this.prefabs.get(prefabName);
    if (!prefab) {
      throw new Error(`Unknown prefab: ${prefabName}`);
    }

    console.log('[SpawnDiagnostics] PREFAB RESOLVED', {
      requestedPrefabId: prefabName,
      entityType: prefab.entityType,
      assetKey: prefab.assetKey ?? null,
      position,
    });

    const objectFactory = this.getObjectFactory();
    const spawnDef = this.toSpawnDef(prefab, position, overrides);
    if (overrides.entityId) (spawnDef as any).entityId = overrides.entityId;
    const objectId = objectFactory.spawn(spawnDef, overrides.parentId ?? null);
    const object = objectFactory.get(objectId);
    if (!object) {
      throw new Error(`Failed to create prefab: ${prefabName}`);
    }

    const entity = this.entityManager.getEntity(object.entityId);
    if (!entity) {
      throw new Error(`Prefab entity missing after spawn: ${prefabName}`);
    }

    if (prefab.pickup) {
      entity.addComponent({ name: 'pickup', data: { type: 'pickup', ...clonePrefab(prefab.pickup) } });
    }

    if (prefab.interactable) {
      entity.addComponent({ name: 'interactable', data: { type: 'interactable', ...clonePrefab(prefab.interactable) } });
    }

    if (prefab.wallOpening) {
      entity.addComponent({ name: 'wallOpening', data: { type: 'wallOpening', ...clonePrefab(prefab.wallOpening) } });
    }

    entity.addComponent({
      name: 'prefab',
      data: {
        prefabName,
        tags: normalizeTags(prefab.tags ?? []),
        metadata: clonePrefab(prefab.metadata?.runtimeMetadata ?? {}),
        contentHash: prefab.contentHash,
      },
    });

    // Carry the prefab's declared components (e.g. `gameplay` for enemies:
    // hp/speed/aiType) onto the entity. `objectFactory.spawn` applies render and
    // collider but NOT the generic `components` array, so without this a placed
    // enemy has no `gameplay` component — the inspector shows no enemy settings
    // and nothing reads its AI type on play entry.
    if (prefab.components?.length) {
      for (const component of prefab.components) {
        if (!entity.hasComponent(component.name)) {
          entity.addComponent({ name: component.name, data: clonePrefab(component.data) });
        }
      }
    }

    if (prefab.animation) {
      entity.addComponent(
        createAnimationComponent({
          clip: prefab.animation.idle ?? '',
          speed: prefab.animation.speed ?? 1,
          loop: prefab.animation.loop ?? true,
        }),
      );
    }

    if (this.isPlaceholderPrefab(prefabName, prefab)) {
      entity.addComponent({
        name: 'placeholder',
        data: {
          isPlaceholder: true,
          prefabName,
          entityType: prefab.entityType,
          networkEntityId: overrides.networkEntityId ?? entity.id,
        },
      });
    }
    this.instances.set(entity.id, { prefabName, objectId, entityId: entity.id });
    this.stateManager.set(`prefabInstances.${entity.id}`, {
      prefabName,
      objectId,
      entityId: entity.id,
    });
    gameBus.emit('prefabCreated', {
      prefabName,
      entityId: entity.id,
      objectId,
    });

    this.linkHierarchy(objectId);

    if (this.enableLogging) {
      console.log(`[PrefabSystem] Spawned ${prefabName} as ${entity.id}`);
    }

    if (prefab.entityType === 'player' && !this.isPlaceholderPrefab(prefabName, prefab)) {
      gameBus.emit('CLEANUP_PLACEHOLDER', {
        entityId: entity.id,
        networkEntityId: overrides.networkEntityId ?? entity.id,
        prefabName,
        timestamp: Engine.time.now(),
      });
    }

    return entity;
  }

  createByEntityType(entityType: string, position: Vector3, overrides: Partial<PrefabCreateOptions> = {}): Entity | null {
    const netId = typeof overrides.networkEntityId === 'string' ? overrides.networkEntityId : null;
    if (getLegacyPrefabReplacementName(entityType)) {
      console.warn('[PrefabSystem] Dropping legacy grunt snapshot entity', {
        entityType,
        networkEntityId: netId,
      });
      gameBus.emit('STALE_SNAPSHOT_ENTITY_DROPPED', {
        entityType,
        netId,
        timestamp: Engine.time.now(),
      });
      return null;
    }

    const prefabName = this.findPrefabNameByEntityType(entityType);
    if (!prefabName) {
      console.warn(`[DANGER] Dropping stale entity from snapshot: ${entityType}`, {
        netId,
        source: 'prefab_lookup',
        reason: 'no_registered_prefab_drop',
        registeredPrefabs: this.prefabs.size,
      });
      gameBus.emit('STALE_SNAPSHOT_ENTITY_DROPPED', {
        entityType,
        netId,
        timestamp: Engine.time.now(),
      });
      return null;
    }

    return this.create(prefabName, position, overrides);
  }

  /**
   * Wrapper for create() with try/catch error handling.
   * Returns the created entity on success, null on failure.
   * Logs the error but does not throw.
   */
  tryCreate(prefabName: string, position: Vector3, overrides: Partial<PrefabCreateOptions> = {}): Entity | null {
    try {
      return this.create(prefabName, position, overrides);
    } catch (error) {
      console.error(`[PrefabSystem] tryCreate failed for "${prefabName}":`, error);
      return null;
    }
  }

  duplicate(entityId: string, position?: Vector3): Entity | null {
    const record = this.instances.get(entityId);
    if (!record) return null;

    const currentEntity = this.entityManager.getEntity(entityId);
    const currentPosition = currentEntity?.getPosition() ?? { x: 0, y: 0, z: 0 };
    return this.create(record.prefabName, position ?? currentPosition);
  }

  remove(entityId: string): boolean {
    const record = this.instances.get(entityId);
    if (!record) return false;
    this.getObjectFactory().remove(record.objectId);
    return true;
  }

  getObjectCreator(): PrefabObjectFactory {
    return this.getObjectFactory();
  }

  logPrefabs(): string {
    const names = this.listPrefabs();
    const summary = names.map((name) => {
      const prefab = this.prefabs.get(name)!;
      return `${name} -> ${prefab.entityType}${prefab.pickup ? ' [pickup]' : ''}`;
    }).join('\n');
    console.log(summary || '[PrefabSystem] No prefabs registered');
    return summary;
  }

  validateAllPrefabs(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [name, prefab] of this.prefabs) {
      out[name] = this.validatePrefabDefinition(prefab);
    }
    this.stateManager.set('prefabRegistryValidation', out);
    return out;
  }

  hotReloadBuiltinPrefabs(): void {
    for (const asset of listRegisteredAssets()) {
      invalidateAsset(asset.key);
    }
    this.prefabs.clear();
    this.registerBuiltinPrefabs();
  }

  rebuildFromEntityManager(): void {
    this.instances.clear();
    for (const entity of this.entityManager.getEntities()) {
      const prefabName = entity.getComponent('prefab')?.data?.prefabName as string | undefined;
      if (!prefabName) continue;
      this.instances.set(entity.id, {
        prefabName,
        objectId: entity.id,
        entityId: entity.id,
      });
    }
  }

  exportState(): { registry: Record<string, PrefabDefinition>; validation: Record<string, string[]> } {
    const registry: Record<string, PrefabDefinition> = {};
    for (const [name, prefab] of this.prefabs) {
      registry[name] = clonePrefab(prefab);
    }
    return {
      registry,
      validation: this.validateAllPrefabs(),
    };
  }

  importState(state: { registry?: Record<string, PrefabDefinition> } | undefined): void {
    if (state?.registry) {
      for (const [name, prefab] of Object.entries(state.registry)) {
        this.registerPrefab(name, prefab);
      }
    }
    this.rebuildFromEntityManager();
  }

  private resolveContextClient(): MultiplayerEventSource | null {
    return (this.systemContext?.network.getClient() as MultiplayerEventSource | null) ?? null;
  }

  private validatePrefabDefinition(prefab: PrefabDefinition): string[] {
    const issues: string[] = [];
    if (!prefab.entityType.trim()) issues.push('Missing entityType');
    if (prefab.assetKey && !hasAsset(prefab.assetKey)) issues.push(`Missing assetKey: ${prefab.assetKey}`);
    if (prefab.modelKey && !hasAsset(prefab.modelKey)) issues.push(`Missing modelKey: ${prefab.modelKey}`);
    if (prefab.collider && !['box', 'sphere', 'capsule'].includes(prefab.collider.shape)) {
      issues.push(`Unsupported collider shape: ${prefab.collider.shape}`);
    }
    if ((prefab.spawnWeight ?? 1) <= 0) issues.push('spawnWeight must be > 0');
    if ((prefab.minSpacing ?? 0) < 0) issues.push('minSpacing must be >= 0');
    if (prefab.tags && !Array.isArray(prefab.tags)) {
      issues.push('tags must be an array of strings');
    }
    if (prefab.metadata !== undefined) {
      if (typeof prefab.metadata !== 'object' || prefab.metadata === null || Array.isArray(prefab.metadata)) {
        issues.push('metadata must be an object');
      } else {
        for (const key of Object.keys(prefab.metadata)) {
          if (key !== 'runtimeMetadata' && key !== 'editorMetadata') {
            issues.push(`Unknown metadata namespace: ${key}`);
          }
        }
        issues.push(...this.validateRuntimeMetadata(prefab.metadata.runtimeMetadata, 'metadata.runtimeMetadata'));
        issues.push(...this.validateEditorMetadata(prefab.metadata.editorMetadata, 'metadata.editorMetadata'));
      }
    }
    if (this.isTwoDPrefab(prefab)) {
      const extension = this.getTwoDPrefabExtension();
      if (!extension) {
        issues.push('2D prefab extension is not registered');
      } else {
        issues.push(...(extension.validatePrefab?.(prefab) ?? []));
      }
    }
    for (const child of prefab.children ?? []) {
      issues.push(...this.validatePrefabDefinition(child).map((issue) => `child:${child.name}:${issue}`));
    }
    return issues;
  }

  private validateRuntimeMetadata(metadata: PrefabRuntimeMetadata | undefined, path: string): string[] {
    const issues: string[] = [];
    if (metadata === undefined) return issues;
    if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
      return [`${path} must be an object`];
    }
    const allowed = new Set([
      'biomeCompatibility',
      'surfaceTypes',
      'affinities',
      'traits',
      'navigationFlags',
      'streamingCost',
      'encounterAffinity',
      'materialAffinity',
      'audioSurfaceType',
      'gpuInstancing',
      'renderCompatibility',
      'destruction',
      'traversal',
      'collisionClass',
      'aiMetadata',
      'gameplay',
    ]);
    for (const key of Object.keys(metadata)) {
      if (!allowed.has(key)) {
        issues.push(`Invalid metadata field: ${path}.${key}`);
      }
    }
    if (metadata.biomeCompatibility && !Array.isArray(metadata.biomeCompatibility)) {
      issues.push(`${path}.biomeCompatibility must be an array of strings`);
    }
    if (metadata.surfaceTypes && !Array.isArray(metadata.surfaceTypes)) {
      issues.push(`${path}.surfaceTypes must be an array of strings`);
    }
    if (metadata.affinities && !Array.isArray(metadata.affinities)) {
      issues.push(`${path}.affinities must be an array of strings`);
    }
    if (metadata.traits && !Array.isArray(metadata.traits)) {
      issues.push(`${path}.traits must be an array of strings`);
    }
    if (metadata.navigationFlags && !Array.isArray(metadata.navigationFlags)) {
      issues.push(`${path}.navigationFlags must be an array of strings`);
    }
    if (metadata.streamingCost !== undefined && typeof metadata.streamingCost !== 'number') {
      issues.push(`${path}.streamingCost must be a number`);
    }
    if (metadata.audioSurfaceType !== undefined && typeof metadata.audioSurfaceType !== 'string') {
      issues.push(`${path}.audioSurfaceType must be a string`);
    }
    if (metadata.gpuInstancing !== undefined && typeof metadata.gpuInstancing !== 'boolean') {
      issues.push(`${path}.gpuInstancing must be a boolean`);
    }
    if (metadata.renderCompatibility && !Array.isArray(metadata.renderCompatibility)) {
      issues.push(`${path}.renderCompatibility must be an array of strings`);
    }
    if (metadata.destruction !== undefined && (typeof metadata.destruction !== 'object' || metadata.destruction === null || Array.isArray(metadata.destruction))) {
      issues.push(`${path}.destruction must be an object`);
    }
    if (metadata.traversal !== undefined && (typeof metadata.traversal !== 'object' || metadata.traversal === null || Array.isArray(metadata.traversal))) {
      issues.push(`${path}.traversal must be an object`);
    }
    if (metadata.aiMetadata !== undefined && (typeof metadata.aiMetadata !== 'object' || metadata.aiMetadata === null || Array.isArray(metadata.aiMetadata))) {
      issues.push(`${path}.aiMetadata must be an object`);
    }
    if (metadata.gameplay !== undefined && (typeof metadata.gameplay !== 'object' || metadata.gameplay === null || Array.isArray(metadata.gameplay))) {
      issues.push(`${path}.gameplay must be an object`);
    }
    if (metadata.collisionClass !== undefined && typeof metadata.collisionClass !== 'string') {
      issues.push(`${path}.collisionClass must be a string`);
    }
    return issues;
  }

  private validateEditorMetadata(metadata: PrefabEditorMetadata | undefined, path: string): string[] {
    const issues: string[] = [];
    if (metadata === undefined) return issues;
    if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
      return [`${path} must be an object`];
    }
    const allowed = new Set(['category', 'displayName', 'description', 'iconKey', 'tags']);
    for (const key of Object.keys(metadata)) {
      if (!allowed.has(key)) {
        issues.push(`Invalid metadata field: ${path}.${key}`);
      }
    }
    if (metadata.tags && !Array.isArray(metadata.tags)) {
      issues.push(`${path}.tags must be an array of strings`);
    }
    return issues;
  }

  private getPrefabRuntimeMetadata(prefabName: string): PrefabRuntimeMetadata {
    return this.prefabs.get(prefabName)?.metadata?.runtimeMetadata ?? {};
  }

  getSurfaceType(entity: Entity): string | null {
    const metadata = entity.getComponent('prefab')?.data?.metadata as PrefabRuntimeMetadata | undefined;
    return metadata?.surfaceTypes?.[0] ?? null;
  }

  hasTrait(entity: Entity, trait: string): boolean {
    const metadata = entity.getComponent('prefab')?.data?.metadata as PrefabRuntimeMetadata | undefined;
    const traits = metadata?.traits;
    return Array.isArray(traits) && traits.includes(trait);
  }

  getStreamingCost(prefabName: string): number | null {
    return this.getPrefabRuntimeMetadata(prefabName).streamingCost ?? null;
  }

  getEncounterAffinity(entity: Entity): string[] {
    const metadata = entity.getComponent('prefab')?.data?.metadata as PrefabRuntimeMetadata | undefined;
    const encounterAffinity = metadata?.encounterAffinity;
    return Array.isArray(encounterAffinity) ? [...encounterAffinity] : [];
  }

  getPrefabContentHash(prefabName: string): string | null {
    return this.prefabs.get(prefabName)?.contentHash ?? null;
  }

  private linkHierarchy(rootObjectId: string): void {
    if (!this.sceneGraph) return;
    const root = this.getObjectFactory().get(rootObjectId);
    if (!root) return;
    for (const child of root.children) {
      this.sceneGraph.reparent(child.entityId, root.entityId);
      this.linkHierarchy(child.id);
    }
  }

  private getObjectFactory(): PrefabObjectFactory {
    return (this.systemContext?.systems?.objectCreatorSystem as PrefabObjectFactory | undefined)
      ?? (this.systemContext?.systems?.objectCreator as PrefabObjectFactory | undefined)
      ?? this.objectCreator;
  }

  private getTwoDPrefabExtension(): TwoDPrefabExtensionAdapter | null {
    return (this.systemContext?.systems?.spritePrefabExtension as TwoDPrefabExtensionAdapter | undefined) ?? null;
  }

  private isTwoDPrefab(prefab: PrefabDefinition): boolean {
    return prefab.entityType === 'sprite'
      || prefab.entityType === 'tilemap'
      || prefab.entityType === 'ui'
      || !!prefab.sprite2d
      || !!prefab.animation2d
      || !!prefab.tilemap2d
      || !!prefab.ui2d
      || !!prefab.physics2d
      || !!prefab.input2d;
  }

  private isPlaceholderPrefab(prefabName: string, prefab: PrefabDefinition): boolean {
    return prefabName === 'universal_dummy' || prefab.assetKey === 'placeholder_dummy';
  }

  private resolvePrimitiveMeshType(prefab: PrefabDefinition): 'box' | 'sphere' | 'cylinder' | 'wedge' | 'plane' | 'capsule' | null {
    const identifiers = new Set([
      prefab.name,
      prefab.entityType,
      prefab.name.toLowerCase().replace(/-/g, '_'),
      prefab.entityType.toLowerCase().replace(/-/g, '_'),
    ]);
    for (const identifier of identifiers) {
      const key = String(identifier).toLowerCase().replace(/^editorobject_/, '').replace(/^prefab_/, '');
      if (['cube', 'primitive_cube', 'whitebox_cube'].includes(key)) return 'box';
      if (['sphere', 'primitive_sphere'].includes(key)) return 'sphere';
      if (['cylinder', 'primitive_cylinder'].includes(key)) return 'cylinder';
      if (['wedge', 'primitive_wedge'].includes(key)) return 'wedge';
      if (['plane', 'primitive_plane', 'surface_plane'].includes(key)) return 'plane';
      if (['capsule', 'primitive_capsule'].includes(key)) return 'capsule';
    }
    return null;
  }

  private getPrimitiveGeometry(meshType: 'box' | 'sphere' | 'cylinder' | 'wedge' | 'plane' | 'capsule'): Record<string, unknown> {
    if (meshType === 'sphere') return { radius: 1, segments: 32 };
    if (meshType === 'cylinder') return { width: 2, height: 2, depth: 2, radialSegments: 24 };
    if (meshType === 'wedge') return { width: 2, height: 2, depth: 2 };
    if (meshType === 'plane') return { width: 4, height: 4 };
    if (meshType === 'capsule') return { radius: 0.4, height: 1.2, radialSegments: 8 };
    return { width: 2, height: 2, depth: 2 };
  }

  private getPrimitiveCollider(meshType: 'box' | 'sphere' | 'cylinder' | 'wedge' | 'plane' | 'capsule'): PrefabComponentDef {
    if (meshType === 'sphere') return createSphereCollider(1);
    if (meshType === 'capsule') return createCapsuleCollider(0.4, 1.2);
    if (meshType === 'cylinder') return createBoxCollider(1.42, 2, 1.42);
    if (meshType === 'plane') return createBoxCollider(4, 0.1, 4);
    return createBoxCollider(2, 2, 2);
  }

  private toSpawnDef(prefab: PrefabDefinition, position: Vector3, overrides: Partial<PrefabCreateOptions> = {}): ObjectSpawnDef {
    const components: PrefabComponentDef[] = [];
    const primitiveMeshType = this.resolvePrimitiveMeshType(prefab);
    const resolvedAssetKey = prefab.modelKey ?? prefab.assetKey;
    const twoDResult = this.isTwoDPrefab(prefab)
      ? this.getTwoDPrefabExtension()?.build2DComponents?.(prefab) ?? null
      : null;

    if (!twoDResult?.skipDefaultRender) {
      // A prefab that NAMES a resolvable model renders that model, even when it
      // also carries `compositeMesh`.
      //
      // The order used to be composite-first, which was right while the two were
      // alternatives and wrong the moment they became a pair. The twelve enemy
      // prefabs carry both, so `compositeMesh` won, the `assetKey` was inert, and
      // the ~30 enemy models registered in the tropical dark-fantasy bundle had
      // NO reachable render path at all: the altars took the asset path only
      // because they declare `assetKey` and no composite, so the enemies lost to
      // theirs while looking exactly as designed.
      //
      //
      // The rule now lives in `resolvePrefabVisualSource`, which the frontier
      // pack presenter also calls. It was written out inline here, and the
      // presenter answered the same question differently — which is how a mob
      // could be a detailed model in singleplayer and a six-box rig online. One
      // rule, one place.
       const assetPreferred = resolvePrefabVisualSource({ assetKey: resolvedAssetKey, compositeMesh: prefab.compositeMesh }).kind === 'model';
      if (!assetPreferred && prefab.compositeMesh?.length) {
        components.push(createRenderComponent(
          'composite',
          prefab.color ?? 0xffffff,
          {},
          { compositeParts: prefab.compositeMesh, flatShading: true },
        ));
      } else {
        // THE WHITE-PREFAB FIX.
        //
        // These two lines used to be a bare `prefab.color ?? 0xffffff` and
        // `?? 0xaaaaaa`. Any prefab whose JSON omitted `color` therefore
        // rendered as a white (or flat grey) box â€” which is exactly what
        // happened to a large share of the catalog and read as "the bot got
        // the colours wrong". Nothing was wrong with the colours; the prefabs
        // simply had no colour to read, and the fallback was a placeholder
        // nobody replaced.
        //
        // `resolvePrefabSurface` derives a material family from the prefab's
        // NAME (`wooden_crate` -> crate, `castle_wall` -> stone, ...), so the
        // pattern is authored once, on the fly, and shared by every prefab of
        // that material. The `color` fallback is still needed as a tint, but it
        // now multiplies a textured map instead of BEING the whole appearance.
        //
        // Prefabs that already declare `color` keep it â€” this only supplies the
        // pattern, never overrides an author's explicit choice.
        const surface = resolvePrefabSurface(prefab);
        components.push(createRenderComponent(
           resolvedAssetKey ? 'custom' : primitiveMeshType ?? 'box',
          prefab.color ?? surface.tint,
          // Mirrors the mesh-type default on the line above: when the prefab
          // declares no primitive, the mesh falls back to 'box', so the
          // geometry must use the same fallback rather than being handed a
          // `null` the primitive builder cannot accept.
            resolvedAssetKey
             ? { assetKey: resolvedAssetKey }
             : this.getPrimitiveGeometry(primitiveMeshType ?? 'box'),
          primitiveMeshType
            ? {
              roughness: surface.roughness,
              metalness: surface.metalness,
              flatShading: true,
               // Authored `.glb` assets carry their own materials; painting a
               // generated surface over one would fight the artist's textures.
               ...(resolvedAssetKey ? {} : { surfaceTexture: surface.textureKey }),
            }
            : {},
        ));
      }
    }

    if (twoDResult?.components?.length) {
      components.push(...twoDResult.components);
    }

    if (prefab.components?.length) {
      components.push(...prefab.components.map((component) => ({
        name: component.name,
        data: component.data,
      })));
    }

    if (prefab.collider) {
      if (prefab.collider.shape === 'sphere') {
        components.push(createSphereCollider(prefab.collider.size.radius ?? 0.5, {
          isStatic: prefab.collider.isStatic,
        }));
      } else if (prefab.collider.shape === 'capsule') {
        components.push(createCapsuleCollider(
          prefab.collider.size.capsuleRadius ?? 0.4,
          prefab.collider.size.capsuleHeight ?? 1.2,
          { isStatic: prefab.collider.isStatic },
        ));
      } else {
        components.push(createBoxCollider(
          prefab.collider.size.width ?? 1,
          prefab.collider.size.height ?? 1,
          prefab.collider.size.depth ?? 1,
          { isStatic: prefab.collider.isStatic },
        ));
      }
    } else if (primitiveMeshType) {
      const primitiveCollider = this.getPrimitiveCollider(primitiveMeshType);
      components.push(primitiveCollider);
    }

    if (prefab.interactable) {
      components.push(createInteractableComponent(prefab.interactable));
    }

    if (prefab.wallOpening) {
      components.push(createWallOpeningComponent(prefab.wallOpening));
    }

    if (prefab.pickup) {
      components.push(createPickupComponent(prefab.pickup));
    }

    return {
      name: prefab.name,
      entityType: prefab.entityType,
      networked: overrides.networked ?? prefab.networked ?? true,
      transform: {
        position,
        rotation: overrides.rotation ?? { x: 0, y: 0, z: 0 },
        scale: overrides.scale ?? { x: 1, y: 1, z: 1 },
      },
      components,
      children: prefab.children?.map((child) => this.toSpawnDef(child, child.offset ?? { x: 0, y: 0, z: 0 })),
    };
  }
}
