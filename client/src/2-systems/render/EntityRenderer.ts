/**
}
  });

}
/**
 * Entity Renderer
 * Manages Three.js objects for entities
 * Reads entity data and updates Three.js representations
 * Rendering does NOT control entity data - it only reads and displays
 */

import * as THREE from 'three';
import type { SimulationKernel } from '@engine/1-kernel/core/kernel/SimulationKernel';
import { Entity } from '@engine/1-kernel/core/Entity';
import { EntityManager } from '@engine/1-kernel/core/EntityManager';
import * as EntityAttributes from '@engine/1-kernel/core/EntityAttributes';
type StateManager = { get: (path: string) => unknown; set: (path: string, value: unknown) => void; subscribe: (path: string, cb: (newVal: unknown, oldVal: unknown) => void) => () => void } | null;
import { setRaycastLayers } from '@engine/1-kernel/core/RaycastLayers';
import { createInstance as createAssetInstance } from '../gameplay/systems/assets/AssetRegistry';
import {
  DISMEMBER_TAG,
  DISMEMBER_LIMB_ID_TAG,
  LIMB_HEAD,
  LIMB_LEFT_ARM,
  LIMB_LEFT_LEG,
  LIMB_RIGHT_ARM,
  LIMB_RIGHT_LEG,
} from './Dismemberment';
import {
  clearGltfModelCache,
  createBestAvailableInstance,
  hasLoadedGltfModel,
  isAuthoredModelBody,
  loadGltfModel,
} from '../gameplay/systems/assets/GltfModelCache';
import {
  clearSurfaceTextureCache,
  getTiledSurfaceTexture,
  resolveSurfaceFamily,
} from './textures/SurfaceTextureLibrary';
import {
  clearSurfaceTextureAtlas,
  resolveSurfaceTexture,
  atlasMaterialMap,
} from './textures/SurfaceTextureAtlas';
import { resolveEntityRoot } from './world/EntityRootOriginOffset';
import { getScene } from './Scene';
import { proxy2DManager } from './Proxy2DManager';
import { buildCompositeObject, compositeMeshes, compositePartMaterial } from './CompositeMeshBuilder';
import type { Proxy2DComponentData } from './2d/TwoDTypes';
import type { RenderCompositePart } from '../gameplay/game/components/RenderComponent';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { EntityHandle } from '@engine/1-kernel/core/kernel/types';
import { ENEMY_ROLE, occlusionScanQueue } from './EntityRendererConstants';
import type {
  MaterialSignature,
  RenderComponentData,
  VariantTellTargets,
  CullingSystemAdapter,
  InterpolationPort,
} from './EntityRendererTypes';

/** Reusable default scale so `updateMeshForEntity` does not allocate a new
 * object on every entity, every frame, when the entity has no explicit scale. */
const DEFAULT_SCALE = { x: 1, y: 1, z: 1 };

/**
 * The material-affecting fields of a render component, as a comparable record.
 *
 * A function rather than an inline literal so the two sides of the comparison --
 * what was applied, and what is being applied now -- are built the same way. A
 * comparison that reads one side from a literal and the other from a helper is
 * a comparison that can drift.
 */
function materialSignatureOf(data: RenderComponentData): MaterialSignature {
  return {
    color: data.color,
    roughness: data.roughness,
    metalness: data.metalness,
    wireframe: data.wireframe,
  };
}

/** Field-wise equality. `undefined` is a real value here, not "absent". */
function sameMaterialSignature(applied: MaterialSignature, data: RenderComponentData): boolean {
  return (
    applied.color === data.color &&
    applied.roughness === data.roughness &&
    applied.metalness === data.metalness &&
    applied.wireframe === data.wireframe
  );
}

/**
 * Comparable signature of one composite part's authored appearance. Used by
 * `applyCompositePartSettings` to skip unchanged parts and avoid per-frame
 * material churn.
 */
function compositePartSignature(part: RenderCompositePart): string {
  const color = new THREE.Color(part.color).getHex();
  const emissive = new THREE.Color((part as { emissive?: string }).emissive ?? '#000000').getHex();
  return `${color}|${emissive}|${Number(part.emissiveIntensity ?? 0)}|${Number(part.roughness ?? 0.82)}|${Number(part.metalness ?? 0.04)}|${part.surfaceTexture ?? ''}`;
}

export class EntityRenderer {
  private entityManager: EntityManager;
  private scene: THREE.Object3D;
  private meshMap: Map<string | number, THREE.Object3D> = new Map(); // Support both string entity IDs and number handles

  /**
   * The render-component DATA OBJECT each mesh was built from, by entity id.
   *
   * `syncEntity` updates an existing mesh in place instead of recreating it, so
   * it needs a way to tell "the same snapshot again" from "a different body".
   * It cannot enumerate the fields that select a body: the set spans
   * `meshType`, `geometry.assetKey`, `compositeParts`, `enemyVariant` and more,
   * and an exhaustive list that misses one is a silent stale-avatar bug. The
   * data object's own identity answers the real question, because an edit
   * replaces the object rather than mutating it.
   *
   * Deliberately a private Map and NOT `mesh.userData`: userData is serialised
   * with the scene, and holding an arbitrary component data object in it would
   * put a reference cycle in the save path.
   */
  private readonly meshRenderDataSources = new Map<string | number, unknown>();
  private unsubscribers: Array<() => void> = [];
  private enableLogging: boolean = false;
  private stateManager: StateManager | null = null;
  private cullingSystem: CullingSystemAdapter | null = null;
  private pendingAssetReloads: Map<string, Set<string>> = new Map();
  /**
   * Enemies waiting on an authored `.glb`, by asset key.
   *
   * Separate from `pendingAssetReloads` because the completion condition
   * differs: that map waits on `AssetLoader`'s registry notification, this waits
   * on `GltfModelCache`'s own cache. Sharing one map would let a key present in
   * both resolve its waiters through the wrong completion path.
   */
  private pendingAuthoredModelReloads: Map<string, Set<string>> = new Map();
  public kernel: SimulationKernel | null = null; // PUBLIC: SimulationKernel reference for DOD mesh syncing (can be injected)
  /**
   * Optional position interpolator, injected by whoever owns both.
   *
   * THIS USED TO BE `kernel.interpolationSystem`, and that was wrong twice over.
   * A simulation kernel should not know that anything renders, and the field it
   * held was a literal `{ interpolate: () => {} }` — an object whose only method
   * was a name no caller invokes. `update()` below called `.update()` on it, so
   * the moment this path ran at all it would have thrown; it never ran, because
   * `update()` has exactly one call site (`EngineBootstrapper.ts:1309`) and
   * `EngineBootstrapper` is not on the default boot route.
   *
   * `InterpolationSystem` (`2-systems/graphics/`) is a real, complete
   * implementation and is still not wired — see that file. What changed here is
   * that the affordance now sits on the CONSUMER, in the same layer as the class
   * that would satisfy it, so wiring it is a call to `setInterpolationSystem`
   * rather than a layer violation.
   *
   * `null` is the honest current state, and it is the correct rendering answer:
   * `update()` falls back to the kernel's published read buffer.
   */
  private interpolationSystem: InterpolationPort | null = null;

  constructor(entityManager: EntityManager, scene: THREE.Object3D, entityRoot?: THREE.Group, enableLogging: boolean = false, stateManager?: StateManager, kernel?: SimulationKernel) {
    this.entityManager = entityManager;
    // `??` only falls through on null/undefined, so a value that is merely
    // WRONG � a boolean in the third slot, a string, a stale import � becomes
    // the scene and every `this.scene.add` dies with "not a function" three
    // layers away from the mistake. This is the `if (x)`-is-not-a-distinction
    // shape: nullish coalescing answers "was a value supplied", not "was a
    // valid node supplied". `instanceof` answers the question that was meant,
    // and a wrong-typed entityRoot falls back to the scene it was given
    // rather than replacing it.
    this.scene = entityRoot instanceof THREE.Object3D ? entityRoot : scene;
    this.enableLogging = enableLogging;
    this.stateManager = stateManager || null;
    this.kernel = kernel || null;

    if (this.enableLogging) {
      console.log('[EntityRenderer] Initialized');
    }

    this.setupListeners();
  }

  /**
   * How many times a surface pattern tiles across a mesh, from its own size.
   *
   * Grain size is a WORLD quantity, not a texture quantity. If the repeat were
   * a constant, a 0.5 m crate and a 12 m wall would show the same number of
   * tiles and the wall's bricks would be the size of the crate's whole side —
   * the classic tell of a texture applied without thinking about scale.
   * Dividing the extent by a fixed metres-per-tile keeps a "brick" roughly a
   * brick at any prop size.
   *
   * Uses the geometry's own bounding box rather than `data.geometry`, because a
   * composite or procedurally modified geometry is not described by the same
   * numbers, and a wrong-but-reasonable value is better than a NaN reaching a
   * texture's `repeat` (which silently renders nothing at all).
   */
  private deriveSurfaceRepeat(surfaceKey: string, geometry: THREE.BufferGeometry): { x: number; y: number } {
    // Roofs and small props want a finer tile than a wall does.
    const metresPerTile = /roof|thatch|shingle|fabric|cloth/.test(surfaceKey) ? 1 : 2;
    let extent = 0;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (box) {
      extent = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
    }
    if (!Number.isFinite(extent) || extent <= 0) return { x: 1, y: 1 };
    const tiles = Math.max(1, Math.round(extent / metresPerTile));
    return { x: tiles, y: tiles };
  }

  /**
   * Derive the surface repeat for a geometry, caching the result on the
   * geometry itself so a repeat derivation is never recomputed. The key is
   * the surface texture key, since one geometry can carry different surface
   * textures at different times.
   */
  private deriveSurfaceRepeatCached(surfaceKey: string, geometry: THREE.BufferGeometry): { x: number; y: number } {
    const cache = geometry.userData.surfaceRepeatCache as Map<string, { x: number; y: number }> | undefined;
    if (cache) {
      const hit = cache.get(surfaceKey);
      if (hit) return hit;
    }
    const result = this.deriveSurfaceRepeat(surfaceKey, geometry);
    if (!cache) {
      geometry.userData.surfaceRepeatCache = new Map([[surfaceKey, result]]);
    } else {
      cache.set(surfaceKey, result);
    }
    return result;
  }

  /**
   * Setup listeners for entity lifecycle
   */
  /**
   * The generated-texture cache: one canvas texture per DISTINCT appearance.
   *
   * THE LEAK THIS FIXES
   * -------------------
   * `createCheckerTexture` and `createPrototypeGridTexture` used to build a
   * brand new `THREE.CanvasTexture` for EVERY entity that asked for one. Two
   * hundred cycled entities meant two hundred 128�128 canvas textures, each
   * with its own GPU upload: the same twelve hundred pixels, copied two
   * hundred times, and re-uploaded every time a mob was recycled. The
   * textures were individually disposable, so nothing "leaked" in the sense
   * of an unreachable object � the cost was in the COUNT, and it scaled with
   * the population rather than with the number of distinct appearances.
   *
   * The fix is the one `EnemyHealthBars` already uses for its level chips:
   * cache by KEY, so the texture is shared by everything that looks the same.
   * Distinct appearances are a small authored set; entities are not.
   *
   * DISPOSAL OWNERSHIP RUNS ONE LEVEL DEEPER THAN THE OBJECT GRAPH
   * --------------------------------------------------------------
   * Whoever creates a GPU resource owns its `dispose()`. The cache creates
   * these textures, so the CACHE disposes them � and the per-entity
   * teardown must NOT, because the other forty-nine entities drawing the
   * same checkerboard would be left sampling a deleted texture. This is the
   * same rule the shared body geometries follow, and it is enforced the same
   * way: the shared texture is flagged, and `disposeRenderedObjectResources`
   * skips flagged textures.
   */
  private static readonly sharedTextureCache = new Map<string, THREE.Texture>();

  /**
   * Fetch (or build) a shared generated texture.
   *
   * The returned texture is flagged `sharedGeneratedTexture`, so the
   * per-entity teardown leaves it alone and only the cache may release it.
   */
  private static sharedGeneratedTexture(key: string, build: () => THREE.Texture): THREE.Texture {
    const cached = EntityRenderer.sharedTextureCache.get(key);
    if (cached) return cached;
    const texture = build();
    texture.userData.sharedGeneratedTexture = true;
    EntityRenderer.sharedTextureCache.set(key, texture);
    return texture;
  }

  /**
   * Drop every shared generated texture. Called from `destroy()` only �
   * per-entity disposal must never reach these, and a texture is only
   * unreachable once the whole renderer is going away with it.
   */
  private static disposeSharedGeneratedTextures(): void {
    for (const texture of EntityRenderer.sharedTextureCache.values()) texture.dispose();
    EntityRenderer.sharedTextureCache.clear();
  }

  /**
   * Shared MeshStandardMaterial cache for primitive bodies.
   *
   * Without this, every primitive mesh (box, sphere, cylinder …) gets its own
   * `MeshStandardMaterial` even when colour, roughness, metalness and surface
   * texture all agree. three.js treats each material object as a separate
   * shader-program key, so identical-looking primitives cannot be batched and
   * the program-cache budget burns through on duplicates. Primitives with the
   * same authored values now share one material.
   *
   * Returned materials are NOT marked `perEntityMaterial`: hit flash writes
   * emissive directly, which would hit every entity sharing the material.
   * `HitFlash.firstFlashableMaterial` clones on first write (copy-on-write),
   * so the first hit on an entity detaches its material from the shared pool.
   */
  private static readonly primitiveMaterialCache = new Map<string, THREE.MeshStandardMaterial>();

  /**
   * Comparable signature of one primitive body's authored appearance.
   */
  private static primitiveMaterialKey(params: {
    color: number;
    emissive: number;
    emissiveIntensity: number;
    transparent: boolean;
    opacity: number;
    flatShading: boolean;
    roughness: number;
    metalness: number;
    wireframe: boolean;
    mapId: number;
  }): string {
    return (
      `${params.color}|${params.emissive}|${params.emissiveIntensity}|${Number(params.transparent)}|` +
      `${params.opacity}|${Number(params.flatShading)}|${params.roughness}|${params.metalness}|` +
      `${Number(params.wireframe)}|${params.mapId}`
    );
  }

  /**
   * Fetch (or build) a shared primitive material from the cache.
   *
   * The material is never mutated in place — recolouring one entity always
   * produces a fresh cache entry, so a sibling that happens to match is never
   * repainted as a side effect. Hit flash clones on first write.
   */
  private static sharedPrimitiveMaterial(params: {
    color?: THREE.ColorRepresentation;
    emissive?: THREE.ColorRepresentation;
    emissiveIntensity?: number;
    transparent?: boolean;
    opacity?: number;
    flatShading?: boolean;
    roughness?: number;
    metalness?: number;
    wireframe?: boolean;
    map?: THREE.Texture | null;
  }): THREE.MeshStandardMaterial {
    const color = new THREE.Color(params.color ?? 0xffffff).getHex();
    const emissive = new THREE.Color(params.emissive ?? 0x000000).getHex();
    const emissiveIntensity = params.emissiveIntensity ?? 0;
    const transparent = params.transparent ?? false;
    const opacity = params.opacity ?? 1;
    const flatShading = params.flatShading ?? true;
    const roughness = params.roughness ?? 0.8;
    const metalness = params.metalness ?? 0;
    const wireframe = params.wireframe ?? false;
    const map = params.map ?? undefined;
    const key = EntityRenderer.primitiveMaterialKey({
      color: color,
      emissive: emissive,
      emissiveIntensity: emissiveIntensity,
      transparent: transparent,
      opacity: opacity,
      flatShading: flatShading,
      roughness: roughness,
      metalness: metalness,
      wireframe: wireframe,
      mapId: map ? map.id : 0,
    });
    let material = EntityRenderer.primitiveMaterialCache.get(key);
    if (!material) {
      // `map` is included only when a texture exists: passing the key with an
      // `undefined` value makes three log "parameter 'map' has value of
      // undefined" for every untextured cached material (four per launch).
      material = new THREE.MeshStandardMaterial({
        color: color,
        emissive: new THREE.Color(emissive),
        emissiveIntensity: emissiveIntensity,
        transparent: transparent,
        opacity: opacity,
        flatShading: flatShading,
        roughness: roughness,
        metalness: metalness,
        wireframe: wireframe,
        ...(map ? { map } : {}),
      });
      EntityRenderer.primitiveMaterialCache.set(key, material);
    }
    return material;
  }

  /** Drop every shared primitive material. Called from `destroy()` only. */
  private static disposeSharedPrimitiveMaterials(): void {
    for (const material of EntityRenderer.primitiveMaterialCache.values()) material.dispose();
    EntityRenderer.primitiveMaterialCache.clear();
  }

  /** How many distinct shared primitive materials are alive. Observable, so a leak is visible. */
  static get primitiveMaterialCount(): number {
    return EntityRenderer.primitiveMaterialCache.size;
  }

  /** How many distinct shared generated textures are alive. Observable, so a leak is visible. */
  static get sharedTextureCount(): number {
    return EntityRenderer.sharedTextureCache.size;
  }

  private createPrototypeGridTexture(options: {
    colorA?: number | string;
    colorB?: number | string;
  }): THREE.Texture {
    const size = 64;
    const colorA = String(options.colorA ?? '#aeb4ba');
    const colorB = String(options.colorB ?? '#d5d7d9');
    const key = `prototypeGrid|${size}|${colorA}|${colorB}|2x2`;
    return EntityRenderer.sharedGeneratedTexture(key, () => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Unable to create prototype grid texture');
      context.fillStyle = colorB;
      context.fillRect(0, 0, size, size);
      context.strokeStyle = colorA;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0.5, 0);
      context.lineTo(0.5, size);
      context.moveTo(0, 0.5);
      context.lineTo(size, 0.5);
      context.stroke();
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.repeat.set(2, 2);
      texture.needsUpdate = true;
      return texture;
    });
  }

  private createCheckerTexture(options: {
    size?: number;
    colorA?: number | string;
    colorB?: number | string;
    repeatX?: number;
    repeatY?: number;
  }): THREE.Texture {
    const size = options.size ?? 128;
    const colorA = String(options.colorA ?? '#d4d4d4');
    const colorB = String(options.colorB ?? '#999999');
    const repeatX = options.repeatX ?? 64;
    const repeatY = options.repeatY ?? 64;
    // The key carries EVERYTHING that changes the pixels or how they are
    // tiled. Two entities that ask for the same key are asking for the same
    // texture; two that differ in any of these fields are not, and sharing
    // them would be the "a later pass undid the builder" shape in reverse �
    // one entity's tiling silently stamped onto another's.
    const key = `checker|${size}|${colorA}|${colorB}|${repeatX}x${repeatY}`;
    return EntityRenderer.sharedGeneratedTexture(key, () => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Unable to create checker texture');
      }

      const half = size / 2;
      ctx.fillStyle = colorA;
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = colorB;
      ctx.fillRect(0, 0, half, half);
      ctx.fillRect(half, half, half, half);

      const texture = new THREE.CanvasTexture(canvas);
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(repeatX, repeatY);
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.needsUpdate = true;
      return texture;
    });
  }

  // ─── Occlusion dither ─────────────────────────────────────────────────────────

  /**
   * Install the dither hook on newly created per-entity materials.
   *
   * OFF by default. With it off, no entity carries the discard branch, no uniform
   * is added, and nothing about the frame changes — which is the only acceptable
   * way to land a rendering change in a project this size without a screenshot
   * to compare against. Turning it on installs the hook; driving it is a separate
   * decision about WHICH entities occlude, and that needs an occlusion raycast
   * policy this renderer deliberately does not own.
   */
  enableDitherOcclusion: boolean = false;

  /**
   * Install the ordered-dither occlusion dissolve on a per-entity material.
   *
   * WHY DISCARD AND NOT ALPHA BLENDING
   * ---------------------------------
   * Fading an occluder with alpha means rendering it transparent: out of the opaque
   * pass, sorted back to front, depth-write off, and everything behind it drawn
   * again. For three overlapping occluders that is three extra overdraws plus a
   * depth sort, every frame, on pixels that are only occasionally behind
   * something. It also forfeits early-Z, which is the cheapest optimisation the
   * rasteriser offers.
   *
   * A dithered discard keeps the mesh opaque: still depth-writing, still
   * early-Z-eligible, no blend, no sort.
   *
   * THE UNIFORM, AND WHY IT DEFAULTS TO 1
   * -------------------------------------
   * `uOcclusionVisibility` is 1 — fully solid — until something drives it, and 1
   * discards nothing. That is what makes installing this hook free: a renderer
   * that has never heard of occlusion looks exactly as it did before. `DITHER_
   * OCCLUSION` is not even defined here, so the chunk compiles to nothing until a
   * caller opts in per material.
   *
   * THE TYPE IS `MeshStandardMaterial` BUT THE REQUIREMENT IS ONLY `userData`
   * ------------------------------------------------------------------------
   * The parameter type was narrowed to `MeshStandardMaterial` because that is
   * what the single original call site passed. The patch itself is
   * `onBeforeCompile` plus a `userData` uniform, and both of those
   * `MeshPhongMaterial` supports identically — and `MeshPhongMaterial` is what
   * the enemy rig actually uses. `createDummyPrefabObject` builds the entire
   * twenty-part body from Phong materials.
   *
   * With the type left narrow, `applyDitherOcclusionHook` was simply never
   * called for the rig, so a correctly wired occlusion pass reported
   * `deepHooked: 0` against a live twenty-mesh body and faded nothing. Widening
   * the parameter to the base `THREE.Material` is what lets the hook reach the
   * geometry it was written for.
   */
  static applyDitherOcclusionHook(material: THREE.Material): void {
    if (!material || material.userData.ditherOcclusionHooked === true) return;
    material.userData.ditherOcclusionHooked = true;
    material.userData.occlusionVisibility = { value: 1 };

    const previous = material.onBeforeCompile;
    // The parameter type is DERIVED from the hook's own signature rather than named.
    //
    // It used to be spelled `THREE.WebGLProgramParametersWithUniforms`, which does
    // not exist in the installed typings — they declare the hook as
    // `(shader: Shader, renderer: WebGLRenderer)`. Naming a type that the compiler
    // does not have makes this line a build break that has nothing to do with the
    // feature, and deriving it means the same source keeps compiling whether the
    // installed typings name the injected object `Shader`,
    // `WebGLProgramParameters` or `WebGLProgramParametersWithUniforms`.
    //
    // The property is a METHOD on `Material`, so its parameter position is
    // bivariant even under `strictFunctionTypes` and the assignment below is legal.
    type OnBeforeCompile = NonNullable<THREE.Material['onBeforeCompile']>;
    material.onBeforeCompile = (shader: Parameters<OnBeforeCompile>[0], renderer: Parameters<OnBeforeCompile>[1]) => {
      previous?.call(material, shader, renderer);

      shader.uniforms.uOcclusionVisibility = material.userData.occlusionVisibility;
      // `DITHER_OCCLUSION` is deliberately NOT defined: the hook installs the
      // machinery and the uniform, and a caller opts in per material by setting
      // `userData.ditherOcclusionEnabled` and forcing a recompile. Defining it
      // here would make every entity in the game carry a discard branch it never
      // uses.
      //
      // NO VARYING IS DECLARED, AND THAT IS THE POINT — the previous revision of
      // this hook declared `varying vec2 vFeelFragCoord` in BOTH stages and
      // assigned `gl_FragCoord.xy` to it from the fragment stage:
      //
      //     shader.fragmentShader.replace('void main() {',
      //       'varying vec2 vFeelFragCoord;\nvoid main() {\n  vFeelFragCoord = gl_FragCoord.xy;')
      //
      // That never compiled. Under GLSL ES 3.00 — which is what three.js emits
      // for WebGL2, and it downgrades the spelling to `in`/`out` — a varying
      // reaching the fragment stage is an `in`, and an `in` is read-only. The
      // driver rejected the program:
      //
      //     ERROR: 0:1317: 'assign' : l-value required
      //             (can't modify an input "vFeelFragCoord")
      //
      // The visible symptom was not a compile error in a log: it was
      // `WebGL: INVALID_OPERATION: useProgram: program not valid` every frame,
      // and every material carrying the hook silently rendering nothing. Because
      // the hook defaults to OFF, this was invisible until something opted in —
      // which is exactly what "HOOK INSTALLED, DRIVER MISSING" meant, except the
      // hook itself was also broken.
      //
      // `gl_FragCoord` is already available in the fragment stage, so the Bayer
      // index needs no varying at all. Dropping it removes the interpolation, the
      // assignment, and the write to a read-only location. The vertex stage is
      // untouched: the fragment position is not a per-vertex quantity and
      // interpolating it was never meaningful.
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        'uniform float uOcclusionVisibility;\nvoid main() {'
          + '\n  if (uOcclusionVisibility < 1.0) {'
          + '\n    // Ordered Bayer by recursive doubling — the SAME composition'
          + '\n    // feel/DitherOcclusion.ts evaluates, so the shipped shader and'
          + '\n    // the tested TypeScript cannot drift apart.'
          + '\n    vec2 bc = floor(gl_FragCoord.xy);'
          + '\n    float b2 = fract(floor(bc).x / 2.0 + floor(bc).y * floor(bc).y * 0.75);'
          + '\n    vec2 hb = 0.5 * bc;'
          + '\n    float bh = fract(floor(hb).x / 2.0 + floor(hb).y * floor(hb).y * 0.75);'
          + '\n    if (uOcclusionVisibility < bh * 0.25 + b2) discard;'
          + '\n  }',
      );
    };
    // Uniform was added, so the program key must change or three reuses a
    // program compiled without it.
    material.needsUpdate = true;
  }

  /**
   * Fade one entity's occluder. `visibility` is 1 = solid, 0 = invisible.
   *
   * Silently ignores an entity with no flashable material rather than throwing:
   * this is called per entity per frame from an occlusion pass, and a single
   * composed or prefab body must not take the whole pass down.
   *
   * THE ROOT IS USUALLY A `Group`, NOT A `Mesh`
   * -------------------------------------------
   * A composed enemy is a rig of twenty sub-meshes — torso, waist, head, jaw,
   * brow, eyes, legs, arms (`createMeshForEntity` builds exactly that). Its
   * `material` is `undefined`, so a single lookup on the root would find nothing
   * and the fade would silently do nothing for precisely the bodies that most
   * need it. That is not hypothetical: with a root-only lookup the occlusion
   * pass reported `swept: 0` against a live, correctly-hooked rig.
   *
   * So the write is DEPTH-FIRST across the rig, and every leaf carrying a hooked
   * uniform is written — not just the first. Writing only the first would fade
   * one arm and leave the rest solid.
   *
   * The traversal reuses one module-level queue array, so a 20-part rig does not
   * allocate 20 array entries per entity per frame. `occlusionScanQueue.length`
   * is reset at entry, and it is not shared across re-entrant calls: the only
   * caller is the occlusion pass, which is not re-entrant.
   */
  setOcclusionVisibility(entityId: string, visibility: number): void {
    const mesh = this.meshMap.get(entityId);
    if (!mesh) return;

    const clamped = Math.max(0, Math.min(1, visibility));

    const queue = occlusionScanQueue;
    queue.length = 0;
    queue.push(mesh);

    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];
      if (!node) continue;

      const material = (node as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      const uniform = material?.userData?.occlusionVisibility as { value: number } | undefined;
      if (uniform) uniform.value = clamped;

      const children = node.children;
      if (children) {
        for (let c = 0; c < children.length; c++) {
          const child = children[c];
          if (child) queue.push(child);
        }
      }
    }
  }

  private setupListeners(): void {
    // Listen to entity creation
    const unsubscribeCreate = this.entityManager.onEntityCreated((entity) => {
      this.createMeshForEntity(entity);
    });

    // Listen to entity destruction
    const unsubscribeDestroy = this.entityManager.onEntityDestroyed((entity) => {
      this.removeMeshForEntity(entity);
    });

    // Listen to entity updates
    const unsubscribeUpdate = this.entityManager.onEntityUpdated((entity) => {
      this.updateMeshForEntity(entity);
    });

    this.unsubscribers.push(unsubscribeCreate, unsubscribeDestroy, unsubscribeUpdate);

    // VISUAL BRIDGE: Listen for DOD-spawned dummy armies
    // This hook ensures batch-spawned entities get visual representations
    const unsubscribeDummyArmy = (gameBus as { on: (event: string, cb: (payload: unknown) => void) => () => void }).on('DUMMY_ARMY_SPAWNED', (payload: unknown) => {
      this.onDummyArmySpawned(payload);
    });

    this.unsubscribers.push(() => {
      if (typeof unsubscribeDummyArmy === 'function') {
        unsubscribeDummyArmy();
      }
    });
  }

  /**
   * Create Three.js mesh for entity
   */
  private createMeshForEntity(entity: Entity): void {
    const renderComponent = entity.getComponent('render');
    const proxyData = entity.getComponent('proxy2d')?.data as Proxy2DComponentData | undefined;
    if ((entity.type === 'EditorObject_Group' || entity.hasComponent('editorProperties') && entity.getComponent('editorPlacement')?.data?.kind === 'group')
      && !renderComponent) {
      return;
    }
    if (!renderComponent && !proxyData) {
      return;
    }

    if (this.meshMap.has(entity.id)) {
      this.removeMeshForEntity(entity);
    }

    const transform = entity.getTransform();
    let mesh: THREE.Object3D | null = null;
    let proxySource: THREE.Object3D | null = null;

    if (renderComponent) {
      const data = renderComponent.data as RenderComponentData;
      /**
 * DEFINE ASSIGNMENT, and the reason is a correlation the checker cannot see.
 *
 * The mesh-type switch below has two kinds of branch. Some build a primitive and
 * assign `geometry`; others (`dummyPrefab`, `composite`, `custom`, `fireballOrb`)
 * assign `sceneObject` and leave `geometry` alone. The material chain is guarded
 * by `if (!sceneObject)`, so by the time `geometry` is read the primitive branches
 * are the only ones that could have run.
 *
 * TypeScript does not connect those two facts. It tracks "was this variable
 * assigned" per variable, not "could this branch have been taken", so every path
 * through the switch looks unassigned and every read of `geometry` inside the
 * `!sceneObject` block is "used before being assigned".
 *
 * The alternative is `let geometry: THREE.BufferGeometry | undefined`, which is
 * honest but then poisons eight assignment sites and the `geometry.attributes`
 * read in the `cone` branch, each needing a guard for a state that cannot occur.
 *
 * So the assertion says what is actually true: every path that reaches a read of
 * `geometry` has assigned it.
 */
let geometry!: THREE.BufferGeometry;
      let material: THREE.Material;
      let sceneObject: THREE.Object3D | null = null;

      switch (data.meshType) {
        case 'dummyPrefab':
          // Authored model wins over the procedural silhouette, but only when
          // one has actually loaded. `createBestAvailableInstance` returns null
          // on the first frame for every key (the fetch is async and the render
          // switch is not), so the procedural body is not merely a nicer
          // fallback — it is the only thing available until the file arrives.
          sceneObject = data.authoredAssetKey
            ? createBestAvailableInstance(data.authoredAssetKey)
            : null;
          if (sceneObject && data.authoredAssetKey && isAuthoredModelBody(data.authoredAssetKey)) {
            sceneObject.userData.isAuthoredModel = true;
          }
          if (!sceneObject) {
            if (data.authoredAssetKey) {
              // Queue a rebuild for when the file does arrive, otherwise the mob
              // silently keeps its procedural body for the rest of the session —
              // indistinguishable from the feature not working.
              this.ensurePendingAuthoredModel(data.authoredAssetKey, entity.id);
            }
            sceneObject = this.createDummyPrefabObject(
              data.color ?? 0xb63a20,
              data.geometry?.height ?? 2.04,
              data.enemyRole ?? ENEMY_ROLE.SWARMER,
              data.enemyVariant,
            );
          }
          break;
        case 'flyingMaskPrefab':
          sceneObject = this.createFlyingMaskPrefabObject(data.color ?? 0x7e2bb5);
          break;
        case 'fireballOrb':
          sceneObject = this.createFireballOrbObject(data.color ?? 0xff5a1f, data.emissive ?? 0xffa347);
          break;
        case 'custom': {
          const assetKey = data.geometry?.assetKey;
          if (assetKey) {
            // `createBestAvailableInstance` prefers a `.glb` in
            // public/assets/models/ and falls back to the procedural template.
            // The asset registry resolves templates FIRST and
            // `registerModelTemplate` is idempotent, so a plain
            // `createInstance` can never see an authored file at all — without
            // this the drop-in GLB path would be unreachable.
            sceneObject = createBestAvailableInstance(assetKey);
            // Marked here, at the one moment we know which of the two bodies we
            // actually got, so `applyMaterialSettings` (below, once per build)
            // can leave an artist's materials alone. A procedural template is
            // generated geometry and keeps the swatch behaviour.
            if (sceneObject) {
              if (isAuthoredModelBody(assetKey)) {
                sceneObject.userData.isAuthoredModel = true;
              } else {
                // Procedural/template model: its own materials define the look.
                // Preserve them from top-level swatch recoloring (e.g. a drop
                // spawned with a neutral tint must not bleach the model white).
                sceneObject.userData.preserveModelColors = true;
              }
            }
          }
          if (!sceneObject) {
            if (assetKey) {
              this.ensurePendingAssetReload(assetKey, entity.id);
            }
            const fallback = new THREE.Mesh(
              new THREE.BoxGeometry(1, 1, 1),
              new THREE.MeshBasicMaterial({ color: 0x888888, wireframe: true }),
            );
            fallback.userData.isFallbackMesh = true;
            fallback.userData.assetKey = assetKey ?? null;
            fallback.userData.missingAsset = true;
            sceneObject = fallback;
            console.warn('[EntityRenderer] Missing custom asset instance; keeping entity invisible', {
              entityId: entity.id,
              entityType: entity.type,
              assetKey: assetKey ?? null,
            });
          }
          break;
        }
        case 'composite':
          sceneObject = this.createCompositeObject(data);
          break;
        case 'sphere': {
          const geometrySpec = data.geometry ?? {} as Record<string, unknown>;
          const radius = (geometrySpec.radius as number) ?? 1;
          const segments = (geometrySpec.segments as number) ?? 32;
          geometry = new THREE.SphereGeometry(radius, segments, segments);
          break;
        }
        case 'plane': {
          const geometrySpec = data.geometry ?? {};
          const planeWidth = (geometrySpec.width as number) ?? 10;
          const planeHeight = (geometrySpec.height as number) ?? 10;
          const planeWidthSegments = (geometrySpec.widthSegments as number) ?? 1;
          const planeHeightSegments = (geometrySpec.heightSegments as number) ?? 1;
          geometry = new THREE.PlaneGeometry(planeWidth, planeHeight, planeWidthSegments, planeHeightSegments);

          // Bind the value before the test. `Array.isArray(data.geometry?.heightData)`
          // narrows the array, never `data.geometry`, so the read on the next
          // line was still possibly-undefined.
          const heightData = data.geometry?.heightData;
          if (Array.isArray(heightData) && geometry.attributes.position) {
            const position = geometry.attributes.position as THREE.BufferAttribute;
            if (position.count === heightData.length) {
              // Height axis is recorded by the writer: terrain planes are
              // mesh-rotated -90degX with displacement in local Z, while
              // authored primitive planes carry it in local Y. Writing Z
              // displacement into Y (the old behaviour) rebuilt a flat
              // plane and silently ate every terrain stroke.
              const heightAxis = (geometrySpec.heightAxis as string | undefined) ?? 'y';
              for (let index = 0; index < position.count; index += 1) {
                if (heightAxis === 'z') position.setZ(index, heightData[index]);
                else if (heightAxis === 'x') position.setX(index, heightData[index]);
                else position.setY(index, heightData[index]);
              }
              geometry.computeVertexNormals();
            }
          }
          break;
        }
        case 'capsule': {
          const capsuleRadius = data.geometry?.radius || 0.4;
          const capsuleHeight = data.geometry?.height || 1.0;
          const capsuleSegs = data.geometry?.radialSegments || 8;
          geometry = new THREE.CapsuleGeometry(capsuleRadius, capsuleHeight, 4, capsuleSegs);
          break;
        }
        case 'cylinder': {
          const width = data.geometry?.width || 2;
          const height = data.geometry?.height || 2;
          const depth = data.geometry?.depth || width;
          // Explicit taper radii win over the width/depth fallback.
          //
          // This used to always derive the radius from `width`/`depth`, which
          // default to 2 when a caller supplies only a taper. A loot beam that
          // asks for a 9 cm shaft and a 22 cm base therefore came out as a
          // 2 m-wide, 2 m-deep post — the "the light column is far too thick"
          // report — and a caller could not fix it by asking for a thinner
          // taper, because the taper was thrown away. `width`/`depth` stay as the
          // fallback so every existing symmetric cylinder is unchanged.
          const radiusTop = data.geometry?.radiusTop ?? Math.max(0.01, Math.min(width, depth) * 0.5);
          const radiusBottom = data.geometry?.radiusBottom ?? radiusTop;
          const radialSegments = data.geometry?.radialSegments || 24;
          geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments);
          break;
        }
        case 'wedge': {
          const width = data.geometry?.width || 2;
          const height = data.geometry?.height || 2;
          const depth = data.geometry?.depth || 2;
          geometry = this.createWedgeGeometry(width, height, depth);
          break;
        }
        case 'box':
        default: {
          const width = data.geometry?.width || 2;
          const height = data.geometry?.height || 2;
          const depth = data.geometry?.depth || 2;
          // Bind the concrete type. `geometry` is declared as the common
          // `BufferGeometry` supertype, so assigning a BoxGeometry widened the
          // variable and the very next call could no longer prove it was a
          // BoxGeometry. The local keeps the precise type for the call and
          // costs nothing — the same object, not a copy.
          const boxGeometry = new THREE.BoxGeometry(width, height, depth);
          geometry = boxGeometry;
          if (data.textureMode === 'prototypeGrid') this.applyWorldAlignedBoxUv(boxGeometry, width, height, depth);
          break;
        }
      }

      if (!sceneObject) {
        const color = data.color || 0xffffff;
        const materialOptions: THREE.MeshStandardMaterialParameters = {
          color,
          emissive: new THREE.Color(data.emissive ?? 0x000000),
          emissiveIntensity: data.emissiveIntensity ?? 0,
          transparent: data.transparent ?? false,
          opacity: data.opacity ?? 1,
          flatShading: data.flatShading ?? true,
          roughness: data.roughness ?? 0.8,
          metalness: data.metalness ?? 0,
          wireframe: data.wireframe ?? false,
        };

        if (data.texture?.type === 'checkerboard') {
          const checkerTexture = this.createCheckerTexture({
            size: data.texture.size ?? 128,
            colorA: data.texture.colorA ?? '#d4d4d4',
            colorB: data.texture.colorB ?? '#999999',
            repeatX: data.texture.repeat?.x ?? 64,
            repeatY: data.texture.repeat?.y ?? 64,
          });
          // Use a lit material so the ground reacts to lighting consistently
          // with the runtime level builders (buildFlatTestMap uses Lambert).
          material = new THREE.MeshLambertMaterial({
            map: checkerTexture,
            color: new THREE.Color(color),
            side: THREE.DoubleSide,
          });
        } else if (data.textureMode === 'prototypeGrid') {
          // The repeat is part of the cache KEY and is applied when the
          // texture is built. Writing it here would mutate a SHARED texture
          // after the fact � which is the "a later pass undid the builder"
          // shape in reverse.
          const gridTexture = this.createPrototypeGridTexture({ colorA: '#aeb4ba', colorB: '#d5d7d9' });
          material = EntityRenderer.sharedPrimitiveMaterial({
            color: color as number,
            emissive: (materialOptions.emissive as THREE.Color).getHex(),
            emissiveIntensity: materialOptions.emissiveIntensity ?? 0,
            transparent: materialOptions.transparent ?? false,
            opacity: materialOptions.opacity ?? 1,
            flatShading: materialOptions.flatShading ?? true,
            roughness: materialOptions.roughness ?? 0.8,
            metalness: materialOptions.metalness ?? 0,
            wireframe: materialOptions.wireframe ?? false,
            map: gridTexture,
          });
        } else if (data.surfaceTexture) {
          // Generated surface pattern, now packed into the surface atlas so all
          // atlas-backed materials share ONE GPU texture image instead of one
          // per surface cell. Each material gets its own clone of the atlas
          // texture with its cell's UV window (offset/repeat), so editing one
          // material's tiles never moves another's.
          const family = resolveSurfaceFamily(data.surfaceTexture);
          const repeat = data.surfaceRepeat
            ?? this.deriveSurfaceRepeatCached(data.surfaceTexture, geometry);
          const surfaceTexture = (() => {
            const resolved = resolveSurfaceTexture(family, data.surfaceTexture, data.surfaceTextureSize ?? 256);
            if (resolved.kind === 'atlas') {
              const tex = atlasMaterialMap(resolved.entry);
              tex.repeat.set(repeat.x, repeat.y);
              tex.needsUpdate = true;
              return tex;
            }
            return resolved.texture;
          })();
          material = EntityRenderer.sharedPrimitiveMaterial({
            color: color as number,
            emissive: (materialOptions.emissive as THREE.Color).getHex(),
            emissiveIntensity: materialOptions.emissiveIntensity ?? 0,
            transparent: materialOptions.transparent ?? false,
            opacity: materialOptions.opacity ?? 1,
            flatShading: materialOptions.flatShading ?? true,
            roughness: materialOptions.roughness ?? 0.8,
            metalness: materialOptions.metalness ?? 0,
            wireframe: materialOptions.wireframe ?? false,
            map: surfaceTexture,
          });
        } else {
          material = EntityRenderer.sharedPrimitiveMaterial({
            color: color as number,
            emissive: (materialOptions.emissive as THREE.Color).getHex(),
            emissiveIntensity: materialOptions.emissiveIntensity ?? 0,
            transparent: materialOptions.transparent ?? false,
            opacity: materialOptions.opacity ?? 1,
            flatShading: materialOptions.flatShading ?? true,
            roughness: materialOptions.roughness ?? 0.8,
            metalness: materialOptions.metalness ?? 0,
            wireframe: materialOptions.wireframe ?? false,
            map: undefined,
          });
        }

        // PROVENANCE MARKER — read by the combat-feel hit flash.
        //
        // Primitive materials now come from a shared cache, so they are NOT
        // marked `perEntityMaterial` here. Hit flash clones on first write
        // (copy-on-write in `HitFlash.firstFlashableMaterial`), detaching the
        // material from the shared pool so the flash lands on this entity
        // alone. The mark is set ONLY on this branch: prefabs, composites and
        // authored assets keep their own material provenance rules.
        material.userData.perEntityMaterial = true;

        // OPT-IN OCCLUSION DITHER — see `applyDitherOcclusionHook`.
        //
        // The hook is installed further down, once `mesh` is known, because a
        // composed prefab is a Group whose materials live on its children.
        // Doing it here would only ever reach the single-mesh case.

        sceneObject = new THREE.Mesh(geometry!, material);
      }

      mesh = sceneObject;
      proxySource = mesh;

      // ── Central dither-hook installation ─────────────────────────────────
      //
      // This is the ONE place every renderable ends up passing through, whether
      // it was built as a single `Mesh` (the private-material branch above) or
      // composed into a `Group` by a prefab builder. Installing the hook here,
      // across the whole subtree, replaces the per-material call that used to
      // sit inside the `if (material)` branch.
      //
      // WHY IT HAD TO MOVE: a composed enemy is a `Group` of twenty
      // `MeshPhongMaterial` sub-meshes built by `createDummyPrefabObject`, which
      // never entered that branch. With the hook installed only there, a fully
      // wired occlusion pass reported `deepHooked: 0` against a live twenty-part
      // body and faded nothing at all. The occlusion feature existed, was
      // enabled, had a driver — and was structurally incapable of affecting the
      // one geometry class it was written for.
      //
      // `applyDitherOcclusionHook` is idempotent (`ditherOcclusionHooked`), so
      // the already-hooked single-mesh case is a cheap no-op here.
      if (this.enableDitherOcclusion) {
        const hookQueue: THREE.Object3D[] = [mesh];
        for (let i = 0; i < hookQueue.length; i++) {
          const node = hookQueue[i];
          if (!(node instanceof THREE.Mesh)) {
            if (node.children) for (const child of node.children) hookQueue.push(child);
            continue;
          }
          EntityRenderer.applyDitherOcclusionHook(node.material);
          if (node.children) for (const child of node.children) hookQueue.push(child);
        }
      }

      mesh.name = `entity_${entity.id}`;
      mesh.userData.entityId = entity.id;
      mesh.userData.entityType = entity.type;
      const placementData = entity.getComponent('editorPlacement')?.data as {
        isWhitebox?: boolean;
        paintable?: boolean;
      } | undefined;
      // The ECS component is the fact; `userData.editorPlacement` is how the
      // cull pass reads it. Nothing used to copy one to the other, so the
      // exemption in `CullingSystem._updateFrustumCulling` was dead code and
      // editor-placed bodies were culled like any other.
      const hasEditorPlacement = entity.hasComponent('editorPlacement');
      mesh.userData.editorPlacement = hasEditorPlacement;
      mesh.userData.isWhitebox = entity.type === 'Whitebox' || placementData?.isWhitebox === true;
      mesh.userData.paintable = entity.type === 'Whitebox' || placementData?.paintable === true;
      mesh.userData.whitebox = mesh.userData.isWhitebox === true;
      const nonInteractiveEntities = new Set(['Skybox', 'WorldGround', 'EditorObject_Floor']);
      // Snapshot the three flags into consts before the closure.
      //
      // `mesh` is a mutable `let` and the `traverse` callback captures it.
      // TypeScript drops the null-narrowing inside a closure precisely because
      // it cannot prove the variable is unchanged between the assignment and
      // the moment the callback runs — so all three reads were "possibly
      // null" even though `mesh` was assigned on the line above. The consts
      // also make the intended semantics explicit: these are the PARENT's
      // flags, inherited by every child, not each child's own state.
      const isWhiteboxMesh = mesh.userData.isWhitebox === true;
      const isPaintableMesh = mesh.userData.paintable === true;
      const isWhiteboxLegacy = mesh.userData.whitebox === true;
      const isEditorPlaced = mesh.userData.editorPlacement === true;
      mesh.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
        child.userData.entityId = entity.id;
        child.userData.entityType = entity.type;
        child.userData.isWhitebox = isWhiteboxMesh;
        child.userData.paintable = isPaintableMesh;
        child.userData.whitebox = isWhiteboxLegacy;
        child.userData.editorPlacement = isEditorPlaced;
        if (entity.type !== 'LocalPlayer' && entity.type !== 'RemotePlayer') {
          if (nonInteractiveEntities.has(entity.type ?? '')) {
            setRaycastLayers(child, ['world', 'noninteractive']);
          } else {
            setRaycastLayers(child, ['world', 'editor']);
          }
        }
      });

      const baseScale = data.scale ?? { x: 1, y: 1, z: 1 };
      const entityScale = transform.scale ?? { x: 1, y: 1, z: 1 };
      mesh.position.set(transform.position.x, transform.position.y, transform.position.z);
      mesh.rotation.order = 'XYZ';
      mesh.rotation.set(transform.rotation.x, transform.rotation.y, transform.rotation.z);
      mesh.scale.set(
        baseScale.x * entityScale.x,
        baseScale.y * entityScale.y,
        baseScale.z * entityScale.z,
      );
      mesh.userData.baseScale = {
        x: mesh.scale.x,
        y: mesh.scale.y,
        z: mesh.scale.z,
      };

      this.applyMaterialSettings(mesh, data);
      const liveScene = getScene();
      const liveRoot = liveScene ? resolveEntityRoot(liveScene) : this.scene;
      if (liveRoot !== this.scene) this.scene = liveRoot;
      this.scene.add(mesh);
      this.meshMap.set(entity.id, mesh);
      mesh.userData.forceHidden = false;
    }

    if (proxyData?.enabled) {
      const sourceMesh = renderComponent ? (mesh as THREE.Object3D) : undefined;
      const sourceProxy = proxySource ?? new THREE.Object3D();
      if (!renderComponent) {
        sourceProxy.position.set(transform.position.x, transform.position.y, transform.position.z);
        sourceProxy.rotation.order = 'XYZ';
        sourceProxy.rotation.set(transform.rotation.x, transform.rotation.y, transform.rotation.z);
        sourceProxy.scale.set(
          transform.scale?.x ?? 1,
          transform.scale?.y ?? 1,
          transform.scale?.z ?? 1,
        );
      }

      const proxyMesh = proxy2DManager.registerProxy(entity.id, proxyData, sourceProxy, sourceMesh);
      if (proxyMesh) {
        this.scene.add(proxyMesh);
        if (!renderComponent) {
          this.meshMap.set(entity.id, proxyMesh);
          mesh = proxyMesh;
        }
      }
    }

    if (!mesh) {
      return;
    }
    const meshObject = mesh;
    const editorProperties = entity.getComponent('editorProperties')?.data as {
      visible?: boolean;
    } | undefined;
    if (editorProperties?.visible === false) {
      meshObject.visible = false;
      meshObject.userData.editorHidden = true;
    }

    if (this.stateManager) {
      const isInvisible = EntityAttributes.isInvisible(entity, this.stateManager);
      meshObject.userData.forceHidden = isInvisible;
      this.applyInvisibleDebugStyle(meshObject, isInvisible);

      const unsubscribe = EntityAttributes.subscribeToAttributes(entity, this.stateManager, (newAttrs, oldAttrs) => {
        if (!oldAttrs || newAttrs.isInvisible !== oldAttrs.isInvisible) {
          // `meshObject`, not `mesh`. The callback closes over a mutable `let`,
          // so its null-narrowing does not survive into the closure — the
          // immediate code above already had to bind `meshObject` for that
          // reason, and this callback was simply missed. Because it is a
          // `const` the reference is also captured by value, which is the
          // correct lifetime here: the subscription is unsubscribed in the
          // teardown below and must never observe a reassigned `mesh`.
          meshObject.userData.forceHidden = newAttrs.isInvisible;
          this.applyInvisibleDebugStyle(meshObject, newAttrs.isInvisible);
        }
      });

      this.unsubscribers.push(unsubscribe);
    }

    this.cullingSystem?.registerForCulling(mesh, entity.id);
  }

  private applyWorldAlignedBoxUv(
    geometry: THREE.BoxGeometry,
    width: number,
    height: number,
    depth: number,
  ): void {
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    for (let index = 0; index < position.count; index += 1) {
      const nx = Math.abs(normal.getX(index));
      const ny = Math.abs(normal.getY(index));
      const nz = Math.abs(normal.getZ(index));
      if (nx >= ny && nx >= nz) {
        uv.setXY(index, position.getZ(index), position.getY(index));
      } else if (ny >= nx && ny >= nz) {
        uv.setXY(index, position.getX(index), position.getZ(index));
      } else {
        uv.setXY(index, position.getX(index), position.getY(index));
      }
    }
    uv.needsUpdate = true;
    geometry.userData.worldAlignedSize = { width, height, depth };
  }

  private createWedgeGeometry(width: number, height: number, depth: number): THREE.BufferGeometry {
    const halfWidth = width * 0.5;
    const halfHeight = height * 0.5;
    const halfDepth = depth * 0.5;
    const positions = new Float32Array([
      -halfWidth, -halfHeight, -halfDepth,
       halfWidth, -halfHeight, -halfDepth,
       halfWidth, -halfHeight,  halfDepth,
      -halfWidth, -halfHeight,  halfDepth,
      -halfWidth,  halfHeight,  halfDepth,
       halfWidth,  halfHeight,  halfDepth,
    ]);
    const indices = [
      0, 2, 1,
      0, 3, 2,
      0, 1, 4,
      1, 5, 4,
      3, 4, 5,
      3, 5, 2,
      0, 4, 3,
      1, 2, 5,
    ];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }

  /**
   * Queues a rebuild for a `custom` entity whose body was not ready.
   *
   * IT MUST WAIT ON THE CACHE THE RENDERER READS.
   * --------------------------------------------
   * This used to load the file with `AssetLoader.loadGLTF` and rebuild when
   * `AssetLoader` reported it ready. The renderer, however, draws from
   * `GltfModelCache` (`createBestAvailableInstance`), which is a DIFFERENT cache:
   * `AssetLoader` holding the GLTF says nothing about `GltfModelCache` holding an
   * instance. So the rebuild fired while the cache was still empty, re-created
   * the identical wireframe box, and cleared the waiter list — and nothing waited
   * on `GltfModelCache` at all, so the box was permanent until some unrelated
   * `syncEntity` (a selection, a drag, an inspector edit) re-ran the builder.
   *
   * That is the whole of three separate reports: props that "only load when I
   * hover over them in the scene hierarchy", props with "no model shown", and a
   * placeholder that appears to fight the prefab that eventually replaces it.
   * It also explains why the SPAWN LIBRARY thumbnail looked right while the world
   * did not: the thumbnail resolves through `AssetRegistry`, which reads
   * `AssetLoader` — the cache the old code populated. The world reads the other
   * one.
   *
   * `ensurePendingAuthoredModel` below already got this right. There were two
   * mechanisms for one event and one of them was pointed at the wrong source;
   * this is the same wait, so it is the same code path shape.
   */
  private ensurePendingAssetReload(assetKey: string, entityId: string): void {
    let pending = this.pendingAssetReloads.get(assetKey);
    if (!pending) {
      pending = new Set<string>();
      this.pendingAssetReloads.set(assetKey, pending);
      void loadGltfModel(assetKey).then(() => this.onPendingAssetReady(assetKey));
    }
    pending.add(entityId);
  }

  private onPendingAssetReady(assetKey: string): void {
    const pending = this.pendingAssetReloads.get(assetKey);
    if (!pending) return;
    this.pendingAssetReloads.delete(assetKey);

    // A failed load must not consume the waiters. Rebuilding here would replace
    // the stand-in with the identical stand-in and, with the set already
    // deleted, leave nothing to rebuild when a later attempt succeeds.
    if (!hasLoadedGltfModel(assetKey)) return;

    for (const entityId of pending) {
      const entity = this.entityManager.getEntity(entityId);
      if (!entity) continue;
      this.rebuildMeshForEntity(entity);
    }
  }

  /**
   * Rebuilds an enemy once its authored model has finished loading.
   *
   * The render `switch` is synchronous and cannot await a fetch, so the first
   * frame of every authored mob necessarily draws the procedural fallback.
   * Without this the placeholder would be permanent — the mob looks fine, so
   * nothing is wrong, and the authored file is simply never seen.
   *
   * Deliberately a no-op once the model has loaded: it only ever rebuilds on a
   * miss, so a mob already drawing the `.glb` is not re-created per frame.
   */
  private ensurePendingAuthoredModel(assetKey: string, entityId: string): void {
    if (hasLoadedGltfModel(assetKey)) return;

    let pending = this.pendingAuthoredModelReloads.get(assetKey);
    if (!pending) {
      pending = new Set<string>();
      this.pendingAuthoredModelReloads.set(assetKey, pending);

      void loadGltfModel(assetKey).then(() => {
        const waiters = this.pendingAuthoredModelReloads.get(assetKey);
        this.pendingAuthoredModelReloads.delete(assetKey);
        if (!waiters) return;

        // Only rebuild if the model actually arrived. Rebuilding on a failed
        // load would tear down working procedural meshes and replace them with
        // the identical procedural mesh, for nothing.
        if (!hasLoadedGltfModel(assetKey)) return;

        for (const waitingId of waiters) {
          const waiting = this.entityManager.getEntity(waitingId);
          if (!waiting) continue;
          this.rebuildMeshForEntity(waiting);
        }
      });
    }
    pending.add(entityId);
  }

  private applyMaterialSettings(root: THREE.Object3D, data: RenderComponentData): void {
    // Record what is being applied, so the per-frame bridge can tell whether the
    // settings CHANGED since the last application.
    //
    // Recorded BEFORE the composite early-return below, and on purpose: a
    // composite's settings are not applied at all (its colours are per-part and
    // authored), so the signature for a composite has to be recorded too --
    // otherwise the per-frame path would call this every frame, read the
    // composite flag, and return having done nothing. A per-frame call that
    // does nothing is still a per-frame call.
    root.userData.appliedMaterialSignature = materialSignatureOf(data);
    // A composite carries its colour PER PART, and those are authored values —
    // `enemy_bloodspawn` declares six of them (`#6c2e2c` body, `#892b2e`
    // head, `#861a1d` spines, `#4b2d2d` legs). The prefab's top-level `color`
    // is only a preview swatch for the library chip; it is NOT the body colour.
    //
    // The traversal below used to stamp `data.color` onto every mesh it found,
    // which collapsed all six parts to the swatch (`#4d1111`) and made every
    // enemy in the editor a flat monochrome blob — the per-part palette was
    // silently discarded on the very frame the prefab was placed.
    //
    // Composites are therefore excluded from the top-level recolour. Instead,
    // when an editor edit changes a part's colour (or emissive / roughness /
    // metalness / surface texture), `applyCompositePartSettings` replaces that
    // part's material with a fresh cache entry keyed by the new values. A shared
    // material is never mutated in place, so repainting one part cannot bleed
    // into a sibling that happens to match.
    const isComposite = root.userData?.isCompositePrefab === true;
    if (isComposite) {
      this.applyCompositePartSettings(root, data);
      return;
    }

    // An authored `.glb` carries the artist's materials: `blighted_palm` ships
    // five, and the pack's 106 props ship up to six each. `data.color` here is
    // only the prefab's catalogue swatch (or the surface-family tint derived
    // from its name), so stamping it would collapse every one of those
    // materials to a single flat colour — the composite-colour bug from
    // AGENTS.md §3, one payload later.
    //
    // Scalars are still applied: roughness, metalness and wireframe are
    // inspector-level overrides on top of the artwork, not replacements for it.
    // The BASE COLOUR is the artwork, and the answer to "is this body authored"
    // comes from `isAuthoredModelBody` at build time (see `createMeshForEntity`),
    // which set this marker on the instance.
    //
    // The comment that used to sit in the loop below said "Imported GLTF PBR
    // materials are authoritative. Mutate only scalar properties" and then wrote
    // `material.color` on the very next line. It read as a guarantee during
    // review, which is why nobody checked it: a docblock that names a rule the
    // code breaks is worse than no docblock.
    const isAuthoredModel = root.userData?.isAuthoredModel === true;
    const preserveModelColors = root.userData?.preserveModelColors === true;

    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      // A missing custom asset renders as an explicit fallback indicator (grey
      // wireframe). Stamping the requested swatch onto it would recolor that
      // indicator — e.g. a 0xffffff drop tint turns the fallback into a solid
      // white box, which reads as a broken/white drop rather than a missing
      // model. The fallback keeps its own color; only authored/composite bodies
      // are protected from unrelated recolors above.
      const isFallback = child.userData?.isFallbackMesh === true || child.userData?.missingAsset === true;
      const canRecolor = !isAuthoredModel && !preserveModelColors && !isFallback;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (let mi = 0; mi < materials.length; mi += 1) {
        let material = materials[mi];
        if (!(material)) continue;
        // COPY-ON-WRITE for EVERY body: authored `.glb` materials are shared
        // per-key by GltfModelCache, so inspector scalars (roughness/metalness/
        // wireframe) written in place repainted every mob of that key. Clone
        // first and swap onto the mesh; colour rules below still gate on
        // canRecolor, so authored palettes survive (the clone copies them).
        // The clone is marked per-entity so the next edit finds it directly.
        if (material.userData?.perEntityMaterial !== true) {
          const clone = material.clone();
          clone.userData.perEntityMaterial = true;
          material = clone;
          if (Array.isArray(child.material)) {
            (child.material as THREE.Material[])[mi] = clone;
          } else {
            child.material = clone;
          }
        }
        if (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshPhysicalMaterial) {
          // Retain every existing texture map; never replace the loaded material
          // with a bare untextured shader during inspector edits.
          const existingMap = material.map;
          const existingNormalMap = material.normalMap;
          material.roughness = data.roughness ?? material.roughness;
          material.metalness = data.metalness ?? material.metalness;
          material.wireframe = data.wireframe ?? material.wireframe;
          if (data.color !== undefined && canRecolor) material.color.setHex(data.color);
          material.map = existingMap;
          material.normalMap = existingNormalMap;
          // A generated surface texture (wood, stone, brick …) is how the editor
          // gives a primitive body a material without an image asset. It
          // multiplies `material.color`, so the colour swatch still tints it.
          // Only generated bodies take it — authored `.glb` materials keep their
          // own maps, and the map is cleared when the user switches back to
          // "none" so a stale texture cannot survive the edit.
          if (data.surfaceTexture && canRecolor) {
            const family = resolveSurfaceFamily(data.surfaceTexture);
            const repeat = data.surfaceRepeat ?? this.deriveSurfaceRepeatCached(data.surfaceTexture, child.geometry);
            const surfaceTexture = (() => {
              const resolved = resolveSurfaceTexture(family, data.surfaceTexture, data.surfaceTextureSize ?? 256);
              if (resolved.kind === 'atlas') {
                const tex = atlasMaterialMap(resolved.entry);
                tex.repeat.set(repeat.x, repeat.y);
                tex.needsUpdate = true;
                return tex;
              }
              return resolved.texture;
            })();
            material.map = surfaceTexture;
            material.map.userData.generatedSurfaceMap = true;
          } else if (!data.surfaceTexture && existingMap?.userData.generatedSurfaceMap) {
            material.map = null;
          }
          material.needsUpdate = true;
          continue;
        }
        if (data.color !== undefined && canRecolor) {
          (material as THREE.Material & { color?: THREE.Color }).color?.setHex(data.color);
        }
        material.needsUpdate = true;
      }
    });
  }

  /**
   * Update a composite prefab's per-part materials when the editor changes one
   * part's colour (or emissive / roughness / metalness / surface texture).
   *
   * Parts are matched to meshes by build order: `compositeMeshes(root)` walks
   * the inner group's children in the order `buildCompositeObject` added them,
   * which is exactly `data.compositeParts` order. A shared material is never
   * mutated in place — a changed part gets a fresh material keyed by its new
   * values, so recolouring one part never bleeds into a sibling that happens to
   * match, and the applied signature is tracked so a repeated call with the
   * same data is a no-op.
   */
  private applyCompositePartSettings(root: THREE.Object3D, data: RenderComponentData): void {
    const parts = data.compositeParts;
    if (!parts?.length) return;
    const nextSignatures: string[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i] as RenderCompositePart | undefined;
      if (!part) break;
      nextSignatures.push(compositePartSignature(part));
    }
    const previous = root.userData.compositeAppliedSignatures as string[] | undefined;
    if (
      previous &&
      previous.length === nextSignatures.length &&
      previous.every((signature, index) => signature === nextSignatures[index])
    ) {
      return;
    }
    const meshes = compositeMeshes(root);
    for (let i = 0; i < meshes.length && i < parts.length; i += 1) {
      const mesh = meshes[i];
      if (!(mesh instanceof THREE.Mesh)) continue;
      mesh.material = compositePartMaterial(parts[i] as RenderCompositePart);
      const mat = mesh.material;
      if (!Array.isArray(mat)) {
        mat.needsUpdate = true;
      }
    }
    root.userData.compositeAppliedSignatures = nextSignatures;
  }
  /**
   * Apply the material settings ONLY when they have changed since last time.
   *
   * WHY THIS EXISTS
   * ---------------
   * `updateMeshForEntity` is the per-frame entity-to-mesh bridge, and it runs
   * once per entity per frame for every entity in the world. It used to call
   * `applyMaterialSettings` unconditionally, which is a traversal of the whole
   * mesh hierarchy that ends in `material.needsUpdate = true` on every
   * material -- and `needsUpdate` is what makes three.js rebuild the program
   * cache key for that material on the next draw.
   *
   * That is a CREATION-time concern being paid at FRAME rate. It only became
   * visible when the tick driver was restored: before that, `EntityManager.update`
   * never ran, so this bridge never ran, so the cost had never been paid once.
   * Turning the bridge on without this gate would have handed the frontier pack
   * of ~512 mobs a per-frame cost of thousands of material writes and
   * program-key builds -- a regression introduced by the fix for a different bug.
   *
   * The settings themselves change only when the render component data changes,
   * which the editor does explicitly through `applyEntityMaterialSettings`
   * (and which this gate also catches, because it compares the fields rather
   * than assuming a call happened). So the gate removes the redundant work and
   * keeps the behaviour.
   */
  private applyMaterialSettingsIfChanged(root: THREE.Object3D, data: RenderComponentData): void {
    const applied = root.userData.appliedMaterialSignature as MaterialSignature | undefined;
    if (applied !== undefined && sameMaterialSignature(applied, data)) {
      return;
    }
    this.applyMaterialSettings(root, data);
  }

  private applyInvisibleDebugStyle(root: THREE.Object3D, isInvisible: boolean): void {
    root.visible = !isInvisible && root.userData.editorHidden !== true;
    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        if (!material) continue;
        const typedMaterial = material as THREE.Material & {
          color?: THREE.Color;
          emissive?: THREE.Color;
          transparent?: boolean;
          opacity?: number;
          depthWrite?: boolean;
        };
        if (!child.userData.invisibleDebugOriginal) {
          child.userData.invisibleDebugOriginal = {
            transparent: typedMaterial.transparent ?? false,
            opacity: typedMaterial.opacity ?? 1,
            depthWrite: typedMaterial.depthWrite ?? true,
            color: typedMaterial.color?.getHex?.() ?? null,
            emissive: typedMaterial.emissive?.getHex?.() ?? null,
          };
        }

        const original = child.userData.invisibleDebugOriginal as {
          transparent: boolean;
          opacity: number;
          depthWrite: boolean;
          color: number | null;
          emissive: number | null;
        };

        if (isInvisible) {
          typedMaterial.transparent = true;
          typedMaterial.opacity = 0.25;
          typedMaterial.depthWrite = false;
          typedMaterial.color?.setHex?.(0xff2f2f);
          typedMaterial.emissive?.setHex?.(0x330000);
        } else {
          typedMaterial.transparent = original.transparent;
          typedMaterial.opacity = original.opacity;
          typedMaterial.depthWrite = original.depthWrite;
          if (typeof original.color === 'number') {
            typedMaterial.color?.setHex?.(original.color);
          }
          if (typeof original.emissive === 'number') {
            typedMaterial.emissive?.setHex?.(original.emissive);
          }
        }
        typedMaterial.needsUpdate = true;
      }
    });
  }

  /**
   * Proportions of the primitive enemy body, as fractions of the body height.
   *
   * The body is authored as fractions of a total height rather than as metres so
   * that the variant's `geometry.height` is the ONE number that decides the
   * silhouette. That matters because the simulation already derives its
   * collider, health-bar height and torso-sphere position from that same height:
   * a model built from independent literals is guaranteed to drift from the
   * hitbox the moment either is retuned, and a mob whose hitbox stops at its
   * knees is worse than a mob that is merely ugly.
   *
   * `LEG` ends where the torso begins, not where the torso is centred. The old
   * body seated a 0.62 m torso box centred at y=0.34 — spanning 0.03..0.65 —
   * over 0.32 m legs spanning 0.00..0.32, so the legs were swallowed up to the
   * ankle and only the last centimetres of shin showed. That is the "feet are
   * inside the body" report, and it is arithmetic, not a rendering artefact.
   */
  private static readonly BODY_PROPORTIONS = {
    legHeight: 0.46,
    legWidth: 0.17,
    legSpread: 0.115,
    torsoHeight: 0.36,
    torsoWidth: 0.44,
    torsoDepth: 0.26,
    torsoCentre: 0.63,
    /** Skull sits directly on the torso; no neck gap to read as a floating ball. */
    headHeight: 0.16,
    headWidth: 0.25,
    headDepth: 0.27,
    /**
     * 0.91, not 0.885: the crown is `headCentre + headHeight/2`, so 0.885 put the
     * top of the skull at 0.965 × bodyHeight — the model was 3.5 % shorter than
     * the number the collider and health bar are derived from, on every mob,
     * invisibly. 0.91 puts the crown exactly on `bodyHeight` and leaves the
     * lower 0.02 as a neck, so the head reads as attached rather than balanced
     * on the shoulders.
     */
    headCentre: 0.91,
    shoulderY: 0.78,
    shoulderSpread: 0.29,
    armLength: 0.34,
    armWidth: 0.13,
  } as const;

  /**
   * Shared, immutable `BufferGeometry` for the primitive-built bodies.
   *
   * These bodies are pure functions of a small set of numbers, so two mobs of
   * the same variant and role have byte-identical geometry. Every spawn used to
   * `new` eight geometries and clone three materials per mob, which at a 50-mob
   * pack is 400 geometries for a shape that exists in three variants — the
   * single largest source of GC pressure and GPU-side duplication in the frame.
   *
   * Sharing is safe here BECAUSE the geometries are never mutated: no code path
   * scales a primitive in place (scaling happens on the mesh's transform, not
   * its buffer), and the material is what carries per-mob colour and hit-flash.
   * The cache is keyed by variant+role+part, so disposing one mob's geometry
   * would corrupt every other mob — see `sharedBodyGeometry`'s disposal guard.
   */
  private static readonly bodyGeometryCache = new Map<string, THREE.BufferGeometry>();

  /**
   * Fetch (or build) a shared body-part geometry.
   *
   * The returned geometry is flagged `userData.sharedBodyGeometry` and every
   * mesh using it is flagged as well, so `disposeRenderedObjectResources` skips
   * it. Disposing a shared geometry when one of its fifty owners dies would
   * leave the other forty-nine rendering from a deleted buffer.
   */
  private static sharedBodyGeometry(key: string, build: () => THREE.BufferGeometry): THREE.BufferGeometry {
    const cached = EntityRenderer.bodyGeometryCache.get(key);
    if (cached) return cached;
    const geometry = build();
    geometry.userData.sharedBodyGeometry = true;
    EntityRenderer.bodyGeometryCache.set(key, geometry);
    return geometry;
  }

  /**
   * Drop every shared body geometry. Called from `destroy()` only — per-entity
   * disposal must never reach these, and a geometry is only unreachable once the
   * whole renderer is going away with it.
   */
  private static disposeSharedBodyGeometries(): void {
    for (const geometry of EntityRenderer.bodyGeometryCache.values()) geometry.dispose();
    EntityRenderer.bodyGeometryCache.clear();
  }

  /**
   * Placeholder body assembled from primitives, standing in for an authored
   * model. The simulation writes enemy positions straight from the terrain
   * height, so the model's origin MUST sit at its feet and it MUST expose
   * `userData.leftArmPivot` / `userData.rightArmPivot` as shoulder-joint
   * groups. See `DummyEnemySystem.createVisualEntity` before replacing this.
   *
   * AUTHORED IN METRES FOR ONCE
   * --------------------------
   * Every part below is `fraction × bodyHeight` where `bodyHeight` comes from
   * the variant's `geometry.height`. The body is therefore ~2 m tall as the
   * simulation already assumes (`ENEMY_HALF_HEIGHT` is 1.02, i.e. a 2.04 m
   * body), instead of the previous hard-coded 0.98 m — which rendered a mob
   * half the size of its own collider, floating its health bar a metre above
   * its head and letting projectiles pass over it.
   *
   * Role is a silhouette contract, not decoration: at melee range a player has
   * roughly a second to decide whether the thing in front of them throws
   * something or heals something, and colour alone does not survive dusk, fog
   * and the hit-flash that briefly bleaches every material in the scene.
   *
   * VARIANT IS THE SAME CONTRACT, ONE AXIS FURTHER OUT
   * --------------------------------------------------
   * Role answers "what does this one do". Variant answers "what species is
   * it". Both have to be legible from shape alone, for the same reason, and
   * they compose: a husk shaman and a stalker shaman differ in the species
   * tells while keeping the shaman's staff and cowl.
   *
   * `variant` is passed as a plain string and matched here rather than imported
   * as `DummyEnemyVariantId` — see `RenderComponentData.enemyVariant` for why
   * the render layer refuses that dependency. An unknown variant is not an
   * error; it falls through to the generic body, which is what a newly authored
   * variant renders as until someone teaches this function about it.
   */
  private createDummyPrefabObject(
    color: number,
    bodyHeight: number,
    role: number,
    variant?: string,
  ): THREE.Group {
    const P = EntityRenderer.BODY_PROPORTIONS;
    const h = bodyHeight > 0.5 ? bodyHeight : 2.04;
    const root = new THREE.Group();

    const bodyMaterial = new THREE.MeshPhongMaterial({
      color,
      emissive: 0x2c0b06,
      emissiveIntensity: 0.45,
      flatShading: true,
    });
    // Separate head material: a paler, bloodless skull is the single cheapest
    // silhouette upgrade available, and it survives being backlit.
    const headMaterial = new THREE.MeshPhongMaterial({
      color: 0xc9b49a,
      emissive: 0x241408,
      emissiveIntensity: 0.25,
      flatShading: true,
    });
    const eyeMaterial = new THREE.MeshBasicMaterial({ color: 0xfff2b3 });
    /**
     * A SECOND material, for the eyes alone.
     *
     * `eyeMaterial` above is shared by four meshes: both eyes, the rot-mask face
     * plate and the shaman's staff orb. That sharing was free while every one of
     * them was a static colour. It stops being free the moment anything wants to
     * animate the eyes — a pulse on the shared instance would make a shaman's
     * staff orb throb in time with his eyes, and a rot-mask would have its whole
     * face plate flickering.
     *
     * So the eyes get their own instance and the shared one keeps serving the
     * props. Two materials per mob is one allocation each; a synchronised staff
     * orb is a bug nobody would attribute to this line.
     *
     * STILL `MeshBasicMaterial`, and that is deliberate rather than a leftover. It
     * has no `emissive` property, so `DummyEnemySystem.applyHitFeedback` — which
     * writes emissive on anything with an emissive channel — skips the eyes. The
     * face flashes white around two eyes that stay put, which reads as a
     * deliberate hit tell. Switching to a lit material to get a glow would have
     * switched the eyes to flashing with it.
     */
    const eyeGlowMaterial = new THREE.MeshBasicMaterial({ color: 0xfff2b3 });

    // Brutes are broader and stouter; casters are narrower. Scaling these rather
    // than the whole silhouette keeps the hitbox authored in one place, and the
    // asymmetry stops a shaman reading as "a slightly thin husk".
    const bulk = role === ENEMY_ROLE.TANK_BRUTE ? 1.28 : role === ENEMY_ROLE.RANGED_KITER ? 0.86 : 1;
    // The variant is part of the cache key, and that is load-bearing rather than
    // tidy. `sharedBodyGeometry` returns the SAME BufferGeometry for a given
    // key, so two mobs whose keys collide silently share one set of vertex
    // buffers — and a variant that changes a proportion would then be drawing
    // the previous variant's dimensions for half the pack. Normalising to a
    // fixed-width token matters too: `'a'` and `'aa'` must not produce the same
    // key for different variants.
    const variantToken = variant ? String(variant).padEnd(12, '_') : 'generic______';
    const key = `${h.toFixed(2)}_${role}_${variantToken}`;

    const torsoH = P.torsoHeight * h;
    const torsoY = P.torsoCentre * h;
    const legH = P.legHeight * h;
    const headH = P.headHeight * h;
    const headY = P.headCentre * h;
    // Direct references to the parts the variant tells adjust. They are
    // captured here rather than looked up by `find` inside `applyVariantTells`
    // because a positional search over `root.children` is a guess: the torso
    // and the shoulder yoke sit within a few centimetres of each other on Y,
    // so "the first mesh above headCentre" or "the first shared mesh" silently
    // returns whichever was added first — which is the torso, not the yoke.
    // A tell that rotates the torso instead of the shoulders looks like the
    // feature is working, which is the dangerous kind of wrong.
    const variantTargets: VariantTellTargets = {
      root,
      head: null,
      yoke: null,
      leanGroup: new THREE.Group(),
      armOffsetGroups: [],
    };

    // ── Torso ────────────────────────────────────────────────────────────────
    // A box, but tapered by a narrower waist box stacked under it so the
    // silhouette has a shoulder line rather than being one slab.
    //
    // Everything from here down is parented to `body` rather than to `root`.
    // `body` is the lean group: it starts at identity and a variant tell may
    // rotate it, whereas `root` carries the sim's facing and is rewritten every
    // frame. One extra group in the hierarchy is the price of a lean that
    // survives; paying it in the scene graph rather than by editing the
    // synchroniser keeps the sim ignorant of species, which is where it
    // belongs.
    const body = variantTargets.leanGroup;
    root.add(body);

    const torsoW = P.torsoWidth * h * bulk;
    const torsoD = P.torsoDepth * h;
    const torso = new THREE.Mesh(
      EntityRenderer.sharedBodyGeometry(`${key}_torso`, () => new THREE.BoxGeometry(torsoW, torsoH, torsoD)),
      bodyMaterial,
    );
    torso.position.set(0, torsoY, 0);
    body.add(torso);

    const waistW = torsoW * 0.74;
    const waistH = torsoH * 0.55;
    const waist = new THREE.Mesh(
      EntityRenderer.sharedBodyGeometry(`${key}_waist`, () => new THREE.BoxGeometry(waistW, waistH, torsoD * 0.86)),
      bodyMaterial,
    );
    waist.position.set(0, torsoY - torsoH * 0.68, 0);
    body.add(waist);

    // Shoulder yoke. Reads as a chest plate and gives the arms something to
    // hang from that is wider than the head — the difference between a body and
    // a stack of boxes.
    const yokeW = torsoW * 1.18;
    const yoke = new THREE.Mesh(
      EntityRenderer.sharedBodyGeometry(`${key}_yoke`, () => new THREE.BoxGeometry(yokeW, torsoH * 0.3, torsoD * 1.05)),
      bodyMaterial,
    );
    yoke.position.set(0, torsoY + torsoH * 0.34, 0);
    body.add(yoke);
    variantTargets.yoke = yoke;

    // ── Head ─────────────────────────────────────────────────────────────────
    // A box, deliberately. The sphere this used was the "ball on a stick" look,
    // and it was also the only rounded element on the body, so it read as a
    // golf ball stuck to a crate. A box skull with a jaw reads as a head at
    // every distance and matches the flat-shaded language of the rest.
    const headW = P.headWidth * h * bulk;
    const headD = P.headDepth * h;
    const head = new THREE.Mesh(
      EntityRenderer.sharedBodyGeometry(`${key}_head`, () => new THREE.BoxGeometry(headW, headH, headD)),
      headMaterial,
    );
    head.position.set(0, headY, 0);
    body.add(head);
    // Detachable as one unit, with the jaw, the brow and the eyes. These five meshes
    // sit within centimetres of each other in a flat sibling list, so they are
    // marked by an explicit id rather than found by position or by name — a lookup
    // that returns the brow produces a decapitation with the eyebrows still on the
    // corpse.
    //
    // The id is also what makes the head behave. The head is the one limb whose
    // absence changes the silhouette enough to read as a HIT rather than as damage:
    // the player can see that they hit it there. That is the entire difference from
    // the previous behaviour, which detached the same head on every death and left
    // a grey box on the floor as the only surviving evidence of the kill.
    head.userData[DISMEMBER_TAG] = true;
    head.userData[DISMEMBER_LIMB_ID_TAG] = LIMB_HEAD;
    // The JAW is a separate mesh hanging below the skull, so "the head" for
    // the purposes of a tell is the skull alone — tipping the jaw sideways to
    // suggest a dropped shoulder would look like a broken neck.
    variantTargets.head = head;

    // Jaw juts forward and down. Two boxes where there was one sphere is the
    // difference between a face and a ball.
    const jaw = new THREE.Mesh(
      EntityRenderer.sharedBodyGeometry(`${key}_jaw`, () => new THREE.BoxGeometry(headW * 0.74, headH * 0.42, headD * 0.86)),
      headMaterial,
    );
    jaw.position.set(0, headY - headH * 0.4, headD * 0.16);
    body.add(jaw);
    // Same limb as the skull. One call takes the whole head, and a jaw left on the
    // stump would be the exact artifact the id exists to prevent.
    jaw.userData[DISMEMBER_TAG] = true;
    jaw.userData[DISMEMBER_LIMB_ID_TAG] = LIMB_HEAD;

    // Sunk eye sockets: dark boxes recessed behind a thin brow ridge, which is
    // what makes two emissive dots read as EYES rather than as headlights.
    const eyeSize = headW * 0.17;
    const brow = new THREE.Mesh(
      EntityRenderer.sharedBodyGeometry(`${key}_brow`, () => new THREE.BoxGeometry(headW * 0.86, headH * 0.2, headD * 0.24)),
      bodyMaterial,
    );
    brow.position.set(0, headY + headH * 0.24, headD * 0.44);
    body.add(brow);
    // The brow is not emissive, so it carries no colour of its own to lose, and it
    // goes with the skull rather than hovering at head height above a neck stump.
    brow.userData[DISMEMBER_TAG] = true;
    brow.userData[DISMEMBER_LIMB_ID_TAG] = LIMB_HEAD;

    const eyeOffset = headW * 0.24;
    const leftEye = new THREE.Mesh(
      EntityRenderer.sharedBodyGeometry(`${key}_eye`, () => new THREE.BoxGeometry(eyeSize, eyeSize, eyeSize * 0.6)),
      eyeGlowMaterial,
    );
    leftEye.position.set(-eyeOffset, headY + headH * 0.04, headD * 0.47);
    body.add(leftEye);
    // Tagged BEFORE the clone, because `Object3D.copy` deep-copies `userData` and
    // the right eye is a clone of the left. Tagging afterwards would leave a lit
    // pair of eyes floating at head height over a neck stump, which is the single
    // most obviously broken thing a decapitated corpse can do.
    leftEye.userData[DISMEMBER_TAG] = true;
    leftEye.userData[DISMEMBER_LIMB_ID_TAG] = LIMB_HEAD;

    const rightEye = leftEye.clone();
    rightEye.position.x = eyeOffset;
    body.add(rightEye);

    /**
     * The eye meshes, published for the per-frame pulse.
     *
     * The array rather than two separate keys because the pulse is one colour write
     * on one shared material, so what the synchroniser needs is the material, not
     * the meshes — but the handles are what make it reachable from outside this
     * function, and `DummyEnemyVisualSync` already resolves limbs this way. Named
     * meshes with no handle are a thing nobody can animate.
     */
    root.userData.eyeMeshes = [leftEye, rightEye];

    /**
     * The detachable limb ids, published so anything outside this function can ask
     * what this mesh is capable of losing without walking the subtree.
     *
     * Purely informational. Nothing reads it to decide behaviour —
     * `resolveLimbAtHit` answers from the meshes themselves — and that is on
     * purpose: a list that has to be kept in step with the tags is a list that will
     * eventually not be. It exists for a console census and for a test, where
     * "which limbs does this prefab have" is otherwise a question with no cheap
     * answer.
     */
    root.userData.dismemberLimbs = [
      LIMB_HEAD,
      LIMB_LEFT_ARM,
      LIMB_RIGHT_ARM,
      LIMB_LEFT_LEG,
      LIMB_RIGHT_LEG,
    ];

    // ── Legs ─────────────────────────────────────────────────────────────────
    // BOTTOM-ANCHORED, which is the fix. The old legs were a 0.32 m box centred
    // at y=0.16 under a torso spanning 0.03..0.65, so the torso covered the legs
    // down to the ankle and only the last 3 cm of shin showed: the "feet are
    // inside the body" report, and pure arithmetic rather than a rendering
    // artefact. The leg now spans 0..legHeight — sole exactly on the model's
    // origin, hip exactly where the waist begins — so the whole leg hangs below
    // the torso instead of being swallowed by it.
    const legW = P.legWidth * h * bulk;
    const legSpread = P.legSpread * h * bulk;
    const legCentreY = legH * 0.5;

    // A HIP PIVOT, mirroring `buildArm` below, and it is the difference between a
    // leg that walks and a leg that cannot.
    //
    // The mesh's own origin is its geometric centre, so a `rotation.x` written on
    // the leg itself hinges it about the middle of the shin: the foot lifts, the
    // hip tears open, and the mesh visibly sinks through the floor. That is not a
    // subtle artefact — it is why the mobs walked with their upper body doing
    // everything, and why the legs looked like scenery. The arms never had this
    // problem because `buildArm` puts the shoulder at the pivot and hangs the mesh
    // BELOW it; a leg needs the same thing with the offset inverted, because the
    // joint is at the TOP.
    //
    // The hip sits at `legH` because the leg spans `0 .. legH` — sole on the
    // model's origin, hip where the waist begins. The geometry below is therefore
    // unchanged: same box, same place, one extra transform level.
    const buildLeg = (side: 'left' | 'right', spread: number): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.name = `${side}LegPivot`;
      pivot.position.set(spread, legH, 0);

      const legMesh = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_leg`, () => new THREE.BoxGeometry(legW, legH, legW * 0.92)),
        bodyMaterial,
      );
      legMesh.position.set(0, -legCentreY, 0);
      // Detachable, and identified by side rather than by position. The id is what
      // lets `resolveLimbAtHit` answer "which leg" from the impact point, and what
      // lets one call take the leg's meshes together instead of one box at a time.
      legMesh.userData[DISMEMBER_TAG] = true;
      legMesh.userData[DISMEMBER_LIMB_ID_TAG] = side === 'left' ? LIMB_LEFT_LEG : LIMB_RIGHT_LEG;
      pivot.add(legMesh);

      body.add(pivot);
      // Published on the root for `DummyEnemyVisualSync`, which resolves arm pivots
      // by this exact mechanism. A leg that only exists in a local variable cannot
      // be animated from outside this function, which is exactly what happened for
      // as long as the legs were bare meshes.
      root.userData[`${side}LegPivot`] = pivot;
      return pivot;
    };

    buildLeg('left', -legSpread);
    buildLeg('right', legSpread);

    // ── Arms ─────────────────────────────────────────────────────────────────
    // Shoulder pivot groups so rotation animates around the shoulder joint, at
    // the yoke's height rather than at a hard-coded 0.52 that no longer matched
    // anything once the body was rebuilt to metric scale.
    const armLen = P.armLength * h;
    const armW = P.armWidth * h * bulk;
    const shoulderY = P.shoulderY * h;
    const shoulderSpread = P.shoulderSpread * h * bulk;
    const armCentre = -armLen * 0.5;

    // The arm hierarchy is THREE levels deep, and every level earns its place:
    //
    //   root                 — carries the sim's facing, rewritten every frame
    //     body (leanGroup)   — the variant's whole-body lean
    //       armPivot         — the sim's rest/reach pose, rewritten every frame
    //         armOffsetGroup  — the variant's contribution to the arm angle
    //           armMesh
    //
    // Writing the species' arm angle on the pivot itself would be erased by
    // `poseArms` on the very next frame, and writing the lean on the root would
    // be erased by the facing write. Both would look correct in the editor and
    // be absent in play, which is the worst possible failure mode: the feature
    // appears to work right up until it matters.
    const buildArm = (side: 'left' | 'right', spread: number): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.name = `${side}ArmPivot`;
      pivot.position.set(spread, shoulderY, 0);
      // reaching-forward zombie pose; the sim overrides this every frame
      pivot.rotation.x = -Math.PI * 0.75;

      const offsetGroup = new THREE.Group();
      offsetGroup.name = `${side}ArmOffset`;
      variantTargets.armOffsetGroups.push(offsetGroup);
      pivot.add(offsetGroup);

      const armMesh = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_arm`, () => new THREE.BoxGeometry(armW, armLen, armW * 0.92)),
        bodyMaterial,
      );
      armMesh.position.set(0, armCentre, 0);
      // Detachable, and identified by side. Tagged on the MESH rather than on the
      // pivot so that the id resolves to the thing that actually flies; the pivot
      // group stays behind as the stump, which is what a missing arm should leave.
      armMesh.userData[DISMEMBER_TAG] = true;
      armMesh.userData[DISMEMBER_LIMB_ID_TAG] = side === 'left' ? LIMB_LEFT_ARM : LIMB_RIGHT_ARM;
      offsetGroup.add(armMesh);

      body.add(pivot);
      root.userData[`${side}ArmPivot`] = pivot;
      return pivot;
    };

    // Built for their side effects: each call registers its pivot on
    // `root.userData` under the name `DummyEnemyVisualSync.adoptArmPivots`
    // looks up, and pushes its offset group for the variant tells to find.
    buildArm('left', -shoulderSpread);
    buildArm('right', shoulderSpread);

    // ── Role tells ──────────────────────────────────────────────────────────
    // Each is a silhouette change a player can name at a glance, because colour
    // is not available to them: everything in this scene goes grey and
    // desaturated at distance and washes out to white for a fifth of a second
    // on every hit.
    this.applyRoleTells(root, role, h, key, bodyMaterial, eyeMaterial);

    // ── Variant tells ────────────────────────────────────────────────────────
    // Same reasoning, applied to species rather than to pack function, and
    // applied AFTER the role tells so a variant's shapes are not competing with
    // a role's for the same silhouette budget.
    this.applyVariantTells(variantTargets, variant, h, key, bodyMaterial, eyeMaterial);

    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.castShadow = true;
      child.receiveShadow = true;
      const material = Array.isArray(child.material) ? child.material[0] : child.material;
      child.userData.baseEmissive = material instanceof THREE.MeshPhongMaterial
        ? material.emissive.getHex()
        : 0x000000;
      child.userData.baseEmissiveIntensity = material instanceof THREE.MeshPhongMaterial
        ? material.emissiveIntensity
        : 0;
    });

    return root;
  }

  /**
   * Adds the species' silhouette tells to a body.
   *
   * THE ONE HARD RULE IN HERE: a tell may not change the body's BOUNDING BOX.
   *
   * `variant.geometry` is the single source of truth for three separate things
   * — the collider, the health-bar height and (via `bodyHeight`) the mesh's own
   * height. If a tell grew a mob past those dimensions it would desynchronise
   * all three, and the failure is invisible until a player shoots a husk and
   * the bullet passes through where its arm visibly is. So every tell below is
   * INSIDE the existing envelope: it redistributes mass, or leans the body, or
   * hangs something within the existing width. Nothing extends the footprint.
   *
   * The three variants were previously told apart by colour and by a few
   * percent of height, which is unreadable at 30 m in fog. These are the
   * differences a player can actually name:
   *
   *   decay-husk      top-heavy and slouched, one shoulder dropped. The classic
   *                   shambling corpse read: weight above the waist, arms low.
   *   canopy-stalker  tall and thin, elongated limbs, pitched forward, head
   *                   thrust out. Reads as "fast" without needing to move.
   *   rot-mask        hunched and wide-hipped, arms raised high. The raised
   *                   arms are the tell that matters: they are visible over
   *                   its own body at any angle, which is what makes a caster
   *                   readable when it is standing still and winding up.
   *
   * A lean or a hunch is a rotation of a group that already exists, or a
   * small position offset. Neither touches a collider, which is a separate
   * axis-aligned box the simulation owns outright.
   */
  private applyVariantTells(
    targets: VariantTellTargets,
    variant: string | undefined,
    h: number,
    key: string,
    bodyMaterial: THREE.MeshPhongMaterial,
    eyeMaterial: THREE.Material,
  ): void {
    if (!variant) return;
    // `root` is deliberately NOT destructured: nothing here may touch it. The
    // simulation rewrites `root.rotation` from the facing every frame, so any
    // tell written against it is erased within one frame — invisibly, because
    // the body then renders exactly as it would have without the tell.
    const { head, yoke, leanGroup, armOffsetGroups } = targets;
    const P = EntityRenderer.BODY_PROPORTIONS;

    // ── decay-husk ───────────────────────────────────────────────────────────
    if (variant === 'decay-husk') {
      // Drop one shoulder. A symmetric droop would read as a slump; the
      // asymmetry is what reads as a corpse that has partially come apart.
      if (yoke) {
        yoke.rotation.z = 0.09;
        yoke.position.y -= P.torsoHeight * h * 0.08;
      }
      // A slight forward slump of the whole body. Small, because the sim owns
      // the root's rotation and this is a CHILD group — a big angle here would
      // read as the mob leaning into its own collider rather than as posture.
      leanGroup.rotation.x = 0.07;
      // The head tips forward and down: the posture of something that stopped
      // being a person and became a carrier.
      if (head) {
        head.rotation.x = 0.28;
        head.position.z += P.headDepth * h * 0.16;
        head.position.y -= P.headHeight * h * 0.04;
      }
      return;
    }

    // ── canopy-stalker ───────────────────────────────────────────────────────
    if (variant === 'canopy-stalker') {
      // Pitch the whole body forward. On the LEAN GROUP, not the root: the sim
      // rewrites `root.rotation` from the facing every frame, so a lean applied
      // there survives exactly zero frames. Rotating a child composes with the
      // sim's yaw instead of competing with it.
      //
      // Pivot is at the group origin, which is the model's feet, so the mob
      // hinges at the ankles rather than through its middle. That keeps the
      // soles planted — a lean about the torso's centre would lift the feet off
      // the terrain and the mob would appear to float.
      leanGroup.rotation.x = 0.2;
      // Arms drop lower and straighter than the reaching-forward default, which
      // is the difference between "reaching" and "prowling". Written to the
      // offset groups so it ADDS to the sim's rest/reach pose rather than being
      // overwritten by it: a prowling stalker still reaches when it aggros, it
      // just reaches from a lower, more forward posture.
      for (const offsetGroup of armOffsetGroups) {
        offsetGroup.rotation.x = -0.34;
      }
      // A forward-thrust head, so the profile is a wedge rather than a slab.
      if (head) {
        head.position.z += P.headDepth * h * 0.3;
        head.rotation.x = -0.18;
      }
      return;
    }

    // ── rot-mask ─────────────────────────────────────────────────────────────
    if (variant === 'rot-mask') {
      // Arms held raised, above the shoulders rather than below them — the one
      // tell that stays visible when a caster is stationary and winding up,
      // which is exactly when a player needs to read it.
      //
      // This is an OFFSET, not an absolute pose, and the distinction is the
      // whole reason it works: `poseArms` writes `ARM_REST_POSE` (arms down) on
      // an idle mob and `ARM_REACH_POSE` (arms forward) on an aggroed one. An
      // absolute rotation here would be replaced by whichever the sim chose,
      // so a rot-mask would look identical to a husk while idle and identical
      // to a kiter while awake. Adding a constant to both states gives it
      // raised arms throughout, which is the species' defining silhouette.
      //
      // Positive because the arms hang DOWN the body at rest (rotation 0 with
      // the mesh offset below the pivot) and swing forward toward negative X
      // when reaching. A positive value therefore pushes them further back and
      // up, past vertical.
      for (const offsetGroup of armOffsetGroups) {
        offsetGroup.rotation.x = Math.PI * 0.62;
      }
      // A hunch: the head drops toward the chest and the skull tips forward.
      if (head) {
        head.position.y -= P.headHeight * h * 0.3;
        head.position.z += P.headDepth * h * 0.1;
        head.rotation.x = 0.34;
      }
      // A wide collar of bone plates across the shoulders, at the existing
      // torso width rather than at the shoulder spread — the "mask" reading, and
      // the reason a rot-mask is identifiable even when its arms are hidden
      // behind other mobs in a pack.
      const collar = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_collar`, () => new THREE.BoxGeometry(
          P.torsoWidth * h * 1.02,
          P.torsoHeight * h * 0.22,
          P.torsoDepth * h * 0.9,
        )),
        bodyMaterial,
      );
      collar.position.y = P.shoulderY * h + P.torsoHeight * h * 0.1;
      leanGroup.add(collar);

      // Two horns, angled outward. Small, inside the head's own width, and the
      // single clearest "this one is masked" cue at 40 m.
      for (const sign of [-1, 1]) {
        const horn = new THREE.Mesh(
          EntityRenderer.sharedBodyGeometry(`${key}_horn`, () => new THREE.BoxGeometry(
            P.headWidth * h * 0.16,
            P.headHeight * h * 0.5,
            P.headWidth * h * 0.16,
          )),
          bodyMaterial,
        );
        horn.position.set(
          sign * P.headWidth * h * 0.36,
          P.headCentre * h + P.headHeight * h * 0.42,
          -P.headDepth * h * 0.1,
        );
        horn.rotation.z = sign * 0.45;
        leanGroup.add(horn);
      }

      // The mask itself: a bright plate over the face, so the skull reads as
      // covered rather than bare even in silhouette.
      const mask = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_mask`, () => new THREE.BoxGeometry(
          P.headWidth * h * 0.82,
          P.headHeight * h * 0.66,
          P.headDepth * h * 0.14,
        )),
        eyeMaterial,
      );
      mask.position.set(
        0,
        P.headCentre * h + P.headHeight * h * 0.06,
        P.headDepth * h * 0.46,
      );
      leanGroup.add(mask);
      return;
    }

    // -- The twelve added with the full Downs roster ----------------------------
    // One posture each, same discipline as the three above: a rotation or an
    // offset on a group that already exists, so the collider envelope is never
    // touched and a silhouette change can never outrun its hitbox.
    if (variant === 'bog-fiend') {
      if (leanGroup) leanGroup.rotation.x = 0.12;
      for (const g of armOffsetGroups) g.rotation.x = -0.3;
      if (head) head.rotation.x = 0.26;
    }
    if (variant === 'ash-covenant') {
      if (leanGroup) leanGroup.rotation.x = -0.1;
      for (const g of armOffsetGroups) g.rotation.x = -0.42;
      if (head) { head.position.y -= P.headHeight * h * 0.2; head.rotation.x = -0.22; }
    }
    if (variant === 'drowned-court') {
      if (leanGroup) leanGroup.rotation.x = 0.16;
      for (const g of armOffsetGroups) g.rotation.x = Math.PI * 0.3;
      if (head) { head.position.y -= P.headHeight * h * 0.24; head.rotation.x = 0.3; }
    }
    if (variant === 'obsidian-choir') {
      if (leanGroup) leanGroup.rotation.x = -0.06;
      for (const g of armOffsetGroups) g.rotation.x = -0.5;
      if (head) { head.position.y += P.headHeight * h * 0.04; head.rotation.x = -0.16; }
    }
    if (variant === 'harpy-clutch') {
      // The only tell that moves a LIMB outward rather than rotating it: wings
      // read as width, and width is the one axis the pack silhouette never uses.
      for (const g of armOffsetGroups) { g.rotation.x = -0.38; g.rotation.z = 0.3; }
      if (leanGroup) leanGroup.rotation.x = -0.12;
      if (head) head.position.z += P.headDepth * h * 0.12;
    }
    if (variant === 'sun-adept') {
      for (const g of armOffsetGroups) g.rotation.x = -0.34;
      if (leanGroup) leanGroup.rotation.x = -0.04;
      if (head) { head.position.y += P.headHeight * h * 0.08; head.rotation.x = -0.1; }
    }
    if (variant === 'caiman-warden') {
      // Long and low: the deepest forward pitch of the set, because a beast
      // that walks on four short legs reads as a slope, not a stance.
      if (leanGroup) leanGroup.rotation.x = 0.34;
      for (const g of armOffsetGroups) g.rotation.x = 0.2;
      if (head) { head.position.y -= P.headHeight * h * 0.4; head.position.z += P.headDepth * h * 0.3; head.rotation.x = 0.4; }
    }
    if (variant === 'drake-ascendant') {
      for (const g of armOffsetGroups) g.rotation.x = -0.44;
      if (leanGroup) leanGroup.rotation.x = -0.2;
      if (head) { head.position.y += P.headHeight * h * 0.1; head.rotation.x = -0.26; }
    }
    if (variant === 'kraken-tide') {
      // The slowest thing in the table, told the same way the rootscourge is:
      // by weight. A drop, not a slump.
      if (leanGroup) leanGroup.rotation.x = 0.2;
      for (const g of armOffsetGroups) g.rotation.x = 0.12;
      if (head) { head.position.y -= P.headHeight * h * 0.36; head.rotation.x = 0.46; }
    }
    if (variant === 'jungle-titan') {
      for (const g of armOffsetGroups) g.rotation.x = -0.22;
      if (leanGroup) leanGroup.rotation.x = 0.14;
      if (head) { head.position.y -= P.headHeight * h * 0.3; head.rotation.x = 0.34; }
    }
    if (variant === 'blood-monarch') {
      for (const g of armOffsetGroups) g.rotation.x = -0.52;
      if (leanGroup) leanGroup.rotation.x = -0.14;
      if (head) { head.position.y += P.headHeight * h * 0.02; head.rotation.x = -0.2; }
    }
    if (variant === 'abyssal-lords') {
      for (const g of armOffsetGroups) g.rotation.x = Math.PI * 0.34;
      if (leanGroup) leanGroup.rotation.x = 0.18;
      if (head) { head.position.y += P.headHeight * h * 0.06; head.rotation.x = -0.24; }
    }
    // An unrecognised variant falls through and renders as the generic body.
    // That is deliberate: `DummyEnemyVariants` is a content file an author
    // edits, and a new entry must not break the boot or the pack spawn. It
    // shows up as "indistinguishable from a husk", which is a visible bug
    // someone will report, rather than as an exception nobody sees.

    // -- bog-witch ------------------------------------------------------------
    // The only difference that matters is that it LEANS BACK. A caster holds its
    // ground and lets something else travel, and a body pitched away from the
    // player reads as that at any distance, in any fog. Rotation of a group
    // that already exists, so the collider is untouched.
    if (variant === 'bog-witch') {
      if (leanGroup) leanGroup.rotation.x = -0.16;
      // Both arms forward and together, not raised: the pose is a casting grip
      // rather than the rot-mask's summons, and the two must be distinguishable
      // from behind at 30 m.
      for (const offsetGroup of armOffsetGroups) offsetGroup.rotation.x = -0.5;
      if (head) {
        head.rotation.x = 0.22;
        head.position.y -= P.headHeight * h * 0.12;
      }
    }

    // -- rootscourge ----------------------------------------------------------
    // Wide and low, and it STOPS swaying. Everything else in the table bobs with
    // the walk; a body that does not reads as rooted, which is the whole species.
    // No rotation here at all � the geometry is already wide in the stats, and
    // the tell is the absence of motion rather than a change of shape.
    if (variant === 'rootscourge') {
      if (leanGroup) leanGroup.rotation.x = 0.1;
      for (const offsetGroup of armOffsetGroups) offsetGroup.rotation.x = -0.28;
      if (head) {
        head.position.y -= P.headHeight * h * 0.34;
        head.rotation.x = 0.42;
      }
    }

    // -- nightmare-raptor -----------------------------------------------------
    // Pitched hard FORWARD and the head pushed out. One angle, used once. The
    // stalker already leans slightly; the raptor's angle is more than double it,
    // which is what makes the fastest body in the table read as fast while it
    // stands still.
    if (variant === 'nightmare-raptor') {
      if (leanGroup) leanGroup.rotation.x = -0.42;
      for (const offsetGroup of armOffsetGroups) offsetGroup.rotation.x = -0.34;
      if (head) {
        head.position.z += P.headDepth * h * 0.34;
        head.position.y += P.headHeight * h * 0.06;
        head.rotation.x = -0.3;
      }
    }
  }

  /**
   * Adds the role's silhouette tells to a body.
   *
   * A healer that looks like a healer is a mechanic the player can plan around;
   * a healer that looks like a slightly green husk is a mechanic they die to.
   * That is the whole reason these exist, and it is also why they change the
   * SHAPE rather than the palette.
   */
  private applyRoleTells(
    root: THREE.Group,
    role: number,
    h: number,
    key: string,
    bodyMaterial: THREE.MeshPhongMaterial,
    eyeMaterial: THREE.Material,
  ): void {
    const P = EntityRenderer.BODY_PROPORTIONS;

    if (role === ENEMY_ROLE.SUPPORT_SHAMAN) {
      // A totem staff planted in the ground beside the mob. Taller than the
      // mob, unmistakably not a weapon held in a fist — the silhouette says
      // "this one is doing something to its neighbours" before the aura pulse
      // is even visible.
      const staffH = h * 1.15;
      const staffW = h * 0.035;
      const staff = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_staff`, () => new THREE.BoxGeometry(staffW, staffH, staffW)),
        bodyMaterial,
      );
      staff.position.set(h * 0.34, staffH * 0.5, 0);
      root.add(staff);

      // Glowing head on the staff: the heal aura, visible as a light source the
      // player learns to break line of sight to.
      const orbSize = h * 0.1;
      const orb = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_staff_orb`, () => new THREE.BoxGeometry(orbSize, orbSize, orbSize)),
        eyeMaterial,
      );
      orb.position.set(h * 0.34, staffH * 0.97, 0);
      root.add(orb);

      // A cowl ridge over the skull, so a shaman never reads as a bare-headed
      // husk in a crowd of them.
      const cowl = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_cowl`, () => new THREE.BoxGeometry(P.headWidth * h * 1.24, P.headHeight * h * 0.5, P.headDepth * h * 1.16)),
        bodyMaterial,
      );
      cowl.position.set(0, P.headCentre * h + P.headHeight * h * 0.34, -P.headDepth * h * 0.06);
      root.add(cowl);
      return;
    }

    if (role === ENEMY_ROLE.RANGED_KITER) {
      // A held crossbow stub at chest height, angled away from the body. Reads
      // as "this one shoots" from the front, which is the only angle a player
      // sees it from when it matters.
      const bowW = h * 0.3;
      const bow = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_bow`, () => new THREE.BoxGeometry(bowW, h * 0.045, h * 0.045)),
        bodyMaterial,
      );
      bow.position.set(h * 0.3, P.shoulderY * h - h * 0.06, h * 0.16);
      root.add(bow);
      return;
    }

    if (role === ENEMY_ROLE.TANK_BRUTE) {
      // A slab of a back plate. The silhouette is already 2.2x; the plate is
      // what makes a wall of them read as armour rather than as a crowd that
      // happens to be large.
      const plateW = P.torsoWidth * h * 1.3;
      const plate = new THREE.Mesh(
        EntityRenderer.sharedBodyGeometry(`${key}_plate`, () => new THREE.BoxGeometry(plateW, P.torsoHeight * h * 1.05, P.torsoDepth * h * 0.34)),
        bodyMaterial,
      );
      plate.position.set(0, P.torsoCentre * h, -P.torsoDepth * h * 0.6);
      root.add(plate);
    }
  }

  private createFlyingMaskPrefabObject(color: number): THREE.Group {
    const root = new THREE.Group();

    const maskMaterial = new THREE.MeshPhongMaterial({
      color,
      emissive: 0x3c1b6e,
      emissiveIntensity: 0.8,
      flatShading: true,
    });

    const glowMaterial = new THREE.MeshBasicMaterial({
      color: 0xe28eff,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    });

    const face = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), maskMaterial);
    face.scale.set(1.05, 0.9, 0.4);
    root.add(face);

    const leftHorn = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.18, 10), maskMaterial);
    leftHorn.position.set(-0.12, 0.05, -0.08);
    leftHorn.rotation.set(-Math.PI * 0.45, 0, -Math.PI * 0.2);
    root.add(leftHorn);

    const rightHorn = leftHorn.clone();
    rightHorn.position.set(0.12, 0.05, -0.08);
    rightHorn.rotation.set(-Math.PI * 0.45, 0, Math.PI * 0.2);
    root.add(rightHorn);

    const eyeGlowA = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.02, 8, 20), glowMaterial);
    eyeGlowA.rotation.set(Math.PI * 0.5, 0, 0);
    eyeGlowA.position.set(-0.06, 0, 0.14);
    root.add(eyeGlowA);

    const eyeGlowB = eyeGlowA.clone();
    eyeGlowB.position.set(0.06, 0, 0.14);
    root.add(eyeGlowB);

    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.02, 8, 24), glowMaterial);
    halo.rotation.set(Math.PI * 0.5, 0, 0);
    halo.position.set(0, 0.08, 0);
    root.add(halo);

    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.castShadow = true;
      child.receiveShadow = true;
      const material = Array.isArray(child.material) ? child.material[0] : child.material;
      child.userData.baseEmissive = material instanceof THREE.MeshPhongMaterial
        ? material.emissive.getHex()
        : 0x000000;
      child.userData.baseEmissiveIntensity = material instanceof THREE.MeshPhongMaterial
        ? material.emissiveIntensity
        : 0;
    });

    return root;
  }

  private createFireballOrbObject(color: number, emissiveColor: number): THREE.Group {
    const root = new THREE.Group();

    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.18, 1),
      new THREE.MeshPhongMaterial({
        color,
        emissive: emissiveColor,
        emissiveIntensity: 1.8,
        flatShading: true,
        transparent: true,
        opacity: 0.98,
      }),
    );
    root.add(core);

    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 14, 14),
      new THREE.MeshBasicMaterial({
        color: 0xffd17a,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
      }),
    );
    root.add(shell);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.26, 0.03, 8, 18),
      new THREE.MeshBasicMaterial({
        color: 0xffb347,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
      }),
    );
    ring.rotation.x = Math.PI * 0.5;
    root.add(ring);

    root.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.castShadow = false;
      child.receiveShadow = false;
    });

    return root;
  }

  private createCompositeObject(data: RenderComponentData): THREE.Group {
    // Delegates to the single owner in `render/CompositeMeshBuilder`.
    //
    // The body of this method used to live here, and `FrontierPackPresenter` grew
    // a second copy of the same prefab→geometry mapping when frontier mobs became
    // prefab bodies. Two copies is the `duplicate-mapping-ownership` shape: every
    // fix to one silently leaves the other wrong. The builder is now the only
    // place that knows a 'sphere' part is a `SphereGeometry(0.5, 16, 16)`.
    return buildCompositeObject(data.compositeParts, {
      spin: data.compositeSpin ?? 0,
      bob: data.compositeBob ?? 0,
    });
  }

  /**
   * Update Three.js mesh position/rotation from entity
   */
  private updateMeshForEntity(entity: Entity): void {
    const mesh = this.meshMap.get(entity.id);
    if (!mesh) return;

    const transform = entity.getTransform();

    // Update position
    mesh.position.set(transform.position.x, transform.position.y, transform.position.z);

    // Update rotation
    mesh.rotation.set(transform.rotation.x, transform.rotation.y, transform.rotation.z);

    // Cache component lookups: each `getComponent` walks the entity's component
    // map, and this method runs once per entity per frame, so a second lookup
    // for the same component is a per-frame tax on every synced mesh.
    const renderComponent = entity.getComponent('render');
    const data = renderComponent?.data as RenderComponentData | undefined;
    const baseScale = data?.scale ?? DEFAULT_SCALE;
    const entityScale = transform.scale ?? DEFAULT_SCALE;
    mesh.scale.set(
      baseScale.x * entityScale.x,
      baseScale.y * entityScale.y,
      baseScale.z * entityScale.z,
    );
    if (data) this.applyMaterialSettingsIfChanged(mesh, data);

    const editorProperties = entity.getComponent('editorProperties')?.data as { visible?: boolean } | undefined;
    mesh.visible = editorProperties?.visible !== false && mesh.userData.forceHidden !== true;
    mesh.userData.editorHidden = editorProperties?.visible === false;
    // An entity can gain the component AFTER its body was created (the editor
    // stamps it on spawn), so the flag is re-read on every sync, not only at
    // creation. Otherwise the exemption would apply only to things that were
    // already placed when the mesh was first built.
    mesh.userData.editorPlacement = entity.hasComponent('editorPlacement');

    const proxyData = entity.getComponent('proxy2d')?.data as Proxy2DComponentData | undefined;
    if (proxyData?.enabled) {
      if (!proxy2DManager.hasProxy(entity.id)) {
        const sourceMesh = renderComponent ? mesh : undefined;
        const proxySource = mesh ?? new THREE.Object3D();
        proxy2DManager.registerProxy(entity.id, proxyData, proxySource, sourceMesh);
      } else {
        const sourceMesh = renderComponent ? mesh : undefined;
        proxy2DManager.updateProxyTransform(entity.id, mesh, proxyData, sourceMesh);
      }
    } else {
      proxy2DManager.unregisterProxy(entity.id);
    }
  }

  /**
   * Rebuild an entity's body, keeping the render-data bookkeeping consistent.
   *
   * The asynchronous model loads (`onPendingAssetReady`,
   * `onPendingAuthoredModel`) used to call `removeMeshForEntity` followed by
   * `createMeshForEntity` inline. `removeMeshForEntity` clears
   * `meshRenderDataSources`, and the inline pair never put it back, so the next
   * `syncEntity` saw "no record" and rebuilt again -- a rebuild that disposes
   * the geometry it just created. Every rebuild after an async load was
   * therefore paid twice, and the second one is what a click triggered.
   *
   * One owner for "rebuild this body", so the record cannot be dropped by a
   * caller that forgot it.
   */
  private rebuildMeshForEntity(entity: Entity): void {
    const renderData = entity.getComponent('render')?.data;
    this.removeMeshForEntity(entity);
    this.createMeshForEntity(entity);
    if (this.meshMap.has(entity.id)) {
      this.meshRenderDataSources.set(entity.id, renderData);
    }
  }

  /**
   * Remove Three.js mesh for entity
   */
  private removeMeshForEntity(entity: Entity): void {
    proxy2DManager.unregisterProxy(entity.id);
    this.meshRenderDataSources.delete(entity.id);
    const mesh = this.meshMap.get(entity.id);
    if (mesh) {
      this.cullingSystem?.unregisterForCulling(entity.id);
      this.scene.remove(mesh);

      if (mesh.userData.sharedAssetInstance) {
        this.meshMap.delete(entity.id);
        return;
      }

      disposeRenderedObjectResources(mesh);
      this.meshMap.delete(entity.id);
    }
  }

  /**
   * VISUAL BRIDGE: Handle batch-spawned DOD entities
   * Called when DummyEnemySystem spawns an army of 500 entities
   * Creates fallback meshes (red cubes) for entities that lack custom assets
   * This ensures visual manifestation while asset loading is resolved
   */
private onDummyArmySpawned(payload: unknown): void {
    const p = payload as { handles?: unknown; origin?: { x: number; y: number; z: number }; spacing?: number; timestamp?: number } | null;
    if (!p?.handles || !Array.isArray(p.handles)) {
      console.warn('[EntityRenderer] onDummyArmySpawned received invalid payload', { payload });
      return;
    }

    const handles = p.handles as number[];
    const origin = p.origin || { x: 16, y: 1, z: 16 };
    const spacing = p.spacing || 2.0;

    // ALWAYS log this critical event
    console.log('[EntityRenderer] VISUAL BRIDGE: Processing dummy army spawn', {
      count: handles.length,
      origin,
      spacing,
      timestamp: p.timestamp,
    });

    // Calculate grid dimensions
    const cols = Math.ceil(Math.sqrt(handles.length));
    const rows = Math.ceil(handles.length / cols);

    // Create fallback meshes for all spawned entities
    for (let i = 0; i < handles.length; i++) {
      const handle = handles[i];
      const dummySystem = (globalThis as { __dummyEnemySystem?: { getVisualEntityId?: (handle: number) => unknown } }).__dummyEnemySystem;
      if (dummySystem?.getVisualEntityId?.(handle)) {
        continue;
      }
      
      // Skip if mesh already exists for this handle
      if (this.meshMap.has(handle)) {
        console.warn(`[EntityRenderer] Mesh already exists for handle ${handle}, skipping`);
        continue;
      }

      try {
        // Calculate grid position
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = origin.x + (col - cols / 2) * spacing;
        const z = origin.z + (row - rows / 2) * spacing;
        const y = origin.y;

        // Body height and role are NOT optional at the call site, so a
        // fallback has to be chosen here. 2.04 is the height the simulation
        // itself assumes (`ENEMY_HALF_HEIGHT` is 1.02), so the debug silhouette
        // matches the collider it is standing in for instead of rendering at
        // some other scale. `SWARMER` is the same default the real spawn path
        // uses for a missing role, so the debug grid and a role-less spawned mob
        // cannot diverge.
        const mesh = this.createDummyPrefabObject(0x9f2f18, 2.04, ENEMY_ROLE.SWARMER);

        // Store handle reference for later lookup
        mesh.name = `dummy_${handle}`;
        mesh.userData.entityHandle = handle;
        mesh.userData.isFallbackMesh = true;
        mesh.userData.baseScale = { x: 0.95, y: 0.95, z: 0.95 };

        // Position at calculated grid location
        mesh.position.set(x, y, z);
        mesh.scale.setScalar(0.95);
        mesh.traverse((child) => {
          child.userData.entityHandle = handle;
          if (child instanceof THREE.Mesh) {
            setRaycastLayers(child, ['world', 'editor']);
          }
        });

        this.scene.add(mesh);
        this.meshMap.set(handle, mesh);
        this.cullingSystem?.registerForCulling(mesh, `${handle}`); // Convert to string for culling API

        if (i < 5 || i % 50 === 0) {
          console.log(`[EntityRenderer] Created cube ${i+1}/500 for handle ${handle} at (${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)})`);
        }
      } catch (error) {
        console.error(`[EntityRenderer] Failed to create fallback mesh for ${handle}:`, error);
      }
    }

    console.log('[EntityRenderer] VISUAL BRIDGE: Fallback meshes created', {
      count: handles.length,
      timestamp: Engine.time.now(),
    });
  }

  private updateCompositeAnimations(time: number): void {
    for (const mesh of this.meshMap.values()) {
      if (!mesh.userData?.isCompositePrefab) {
        continue;
      }

      // Whole-prefab motion FIRST, on the inner group. Doing it here rather
      // than on the root is what keeps it alive: `updateMeshForEntity`
      // re-writes the root's transform from the entity on every sync, so a
      // root-level spin or bob would be overwritten the next frame and the
      // prefab would visibly stutter instead of turning.
      const motion = mesh.userData.compositeMotionGroup as THREE.Group | undefined;
      const spin = (mesh.userData.compositeSpin as number | undefined) ?? 0;
      const bob = (mesh.userData.compositeBob as number | undefined) ?? 0;
      if (motion && (spin !== 0 || bob !== 0)) {
        motion.rotation.y = spin !== 0 ? time * spin : 0;
        motion.position.y = bob !== 0 ? Math.sin(time * 2.2) * bob : 0;
      }

      mesh.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const animation = child.userData?.compositeAnimation as string | undefined;
        const basePosition = child.userData?.basePosition as THREE.Vector3 | undefined;
        const baseRotation = child.userData?.baseRotation as THREE.Euler | undefined;
        if (!basePosition || !baseRotation) return;

        if (animation === 'wiggle') {
          child.position.set(
            basePosition.x + Math.sin(time * 5 + basePosition.x * 1.1) * 0.02,
            basePosition.y,
            basePosition.z,
          );
          child.rotation.set(
            baseRotation.x,
            baseRotation.y,
            baseRotation.z + Math.sin(time * 6 + basePosition.y * 0.8) * 0.18,
          );
        } else if (animation === 'float') {
          child.position.set(
            basePosition.x,
            basePosition.y + Math.sin(time * 1.8 + basePosition.x * 0.9) * 0.05,
            basePosition.z,
          );
          child.rotation.copy(baseRotation);
        } else {
          child.position.copy(basePosition);
          child.rotation.copy(baseRotation);
        }
      });
    }
  }

  /**
   * Manually sync entity mesh (call this after adding components)
   *
   * If a mesh already exists for this entity AND was built from the same
   * render-component data object, it is updated in place via
   * `updateMeshForEntity` rather than removed and recreated. That keeps
   * fast-moving entities (projectiles, wards, orbs) from leaving a trail of
   * disposed geometries behind them every time their position changes.
   *
   * If the render data object CHANGED, the mesh is rebuilt: the body is
   * selected by that data, so reusing the old geometry would silently keep the
   * previous avatar. See `meshRenderDataSources`.
   */
  syncEntity(entity: Entity): void {
    const mesh = this.meshMap.get(entity.id);
    const renderData = entity.getComponent('render')?.data;
    if (mesh) {
      // SAME data object => the same body, moved: update transform/scale/
      // material in place and keep the geometry. A DIFFERENT data object means
      // the entity was re-authored (weapon swap, prefab change, variant
      // change), and the only correct answer then is a rebuild -- the previous
      // unconditional remove-and-recreate did that by accident, and doing it
      // unconditionally every frame is what left a trail of disposed
      // geometries behind fast-moving entities.
      //
      // A MISSING entry is NOT a difference. `meshRenderDataSources` records
      // what the last `syncEntity` built; the asynchronous model rebuild
      // (`onPendingAssetReady`, `onPendingAuthoredModel`) builds a body
      // WITHOUT going through this method, and `removeMeshForEntity` clears
      // the entry. Reading that absence as "the data changed" rebuilt a body
      // that was already correct -- and, because the rebuild disposes the
      // previous geometry, a body that was on screen the frame before. That is
      // the "placed model vanishes when I click it" report: the click is only
      // the first `syncEntity` after the model finished loading.
      const builtFrom = this.meshRenderDataSources.get(entity.id);
      if (builtFrom === undefined || builtFrom === renderData) {
        if (builtFrom === undefined) this.meshRenderDataSources.set(entity.id, renderData);
        this.updateMeshForEntity(entity);
        return;
      }
      this.removeMeshForEntity(entity);
    }

    // Create new mesh if entity has render component
    if (entity.hasComponent('render')) {
      this.createMeshForEntity(entity);
      if (this.meshMap.has(entity.id)) {
        this.meshRenderDataSources.set(entity.id, renderData);
      }

      if (this.enableLogging) {
        console.log(`[EntityRenderer] Synced entity: ${entity.id}`);
      }
    }
  }

  setCullingSystem(cullingSystem: CullingSystemAdapter | null): void {
    this.cullingSystem = cullingSystem;
    if (!cullingSystem) return;
    for (const [entityId, mesh] of this.meshMap.entries()) {
      cullingSystem.registerForCulling(mesh, `${entityId}`); // Convert handle to string for culling API
    }
  }

  /**
   * Inject kernel reference for DOD mesh synchronization
   * Called after engine initialization when kernel becomes available
   */
  setKernel(kernel: SimulationKernel): void {
    this.kernel = kernel;
    if (this.enableLogging && kernel) {
      console.log('[EntityRenderer] Kernel injected for DOD sync');
    }
  }

  /**
   * Supply a position interpolator, or `null` to read raw kernel positions.
   *
   * Takes the port rather than the concrete `InterpolationSystem` so this file
   * does not have to know which class fills it — the same reason `setKernel`
   * takes `any`.
   */
  setInterpolationSystem(system: InterpolationPort | null): void {
    this.interpolationSystem = system;
  }

  /**
   * Get Three.js mesh for entity
   */
  getMeshForEntity(entityId: string): THREE.Object3D | undefined {
    return this.meshMap.get(entityId);
  }

  /**
   * Live, read-only view of the mesh table.
   *
   * WHY THIS EXISTS RATHER THAN `getAllMeshes()`
   * --------------------------------------------
   * `getAllMeshes()` returns `new Map(this.meshMap)` — a full copy of the world's
   * mesh table. That is fine for a one-shot query and wrong for a per-frame
   * consumer: the occlusion pass runs 20 times a second, and copying the table
   * each time would put a fresh Map on the heap 20x/second to read it once.
   *
   * `Map` iteration order is insertion order and is stable while no entry is
   * added or removed, so a caller that iterates and does not mutate is safe.
   * Mutating during iteration — `removeMeshForEntity` does — is not, which is
   * why this returns the map itself and the doc says so: the caller must
   * collect first and act afterwards.
   *
   * TypeScript marks `meshMap` private, but that is compile-time only. This
   * accessor is the supported way in; reaching through a cast would work and
   * would also be invisible to a rename.
   */
  getMeshEntries(): ReadonlyMap<string | number, THREE.Object3D> {
    return this.meshMap;
  }

  setEntityVisibility(entityId: string, visible: boolean): void {
    const mesh = this.meshMap.get(entityId);
    if (!mesh) return;
    mesh.userData.editorHidden = !visible;
    mesh.visible = visible && mesh.userData.forceHidden !== true;
  }

  applyEntityMaterialSettings(entityId: string, settings: RenderComponentData): void {
    const mesh = this.meshMap.get(entityId);
    if (!mesh) return;
    this.applyMaterialSettings(mesh, settings);
  }

  /**
   * Get all meshes
   */
  getAllMeshes(): Map<string | number, THREE.Object3D> {
    return new Map(this.meshMap);
  }

  rebindSceneMeshes(liveScene: THREE.Object3D): void {
    // Re-target the render root BEFORE binding. `liveScene` carries freshly
    // mounted clones (`replaceSceneRoot` swaps the scene's children on every
    // editor↔play transition), while the constructor's entityRoot reference
    // has been detached by that same swap. Traversing the held reference — the
    // pre-fix behaviour — bound meshMap to the detached tree: the visible
    // world was the mounted clones, every later update mesh- and parent-wise
    // landed outside it, and new placements were invisible in the viewport
    // while showing in the hierarchy. After re-targeting, a mesh bound here is
    // the clone the renderer can see, a mesh created later is added under the
    // live entity root, and a mesh destroyed leaves the live tree.
    // `resolveEntityRoot` is the same by-name convention the per-frame render
    // window already trusts; its fallback (the scene itself) covers roots
    // that legitimately carry no named group.
    //
    // meshRenderDataSources must be cleared too: after a scene-root swap the
    // bound mesh may be a fallback (e.g. an authored model whose .glb was still
    // loading). If the stale renderData reference survives, syncEntity sees
    // meshRenderDataSources[id] === renderData as true and calls updateMeshForEntity
    // on the fallback instead of rebuilding — so the real model never replaces
    // the wireframe box. Clearing forces syncEntity to call createMeshForEntity,
    // which retries createBestAvailableInstance and installs the loaded model.
    this.scene = resolveEntityRoot(liveScene);
    this.meshMap.clear();
    this.meshRenderDataSources.clear();
    this.scene.traverse((object) => {
      // Only bind top-level entity roots. Descendant meshes of multipart prefabs also
      // carry entityId for picking, but tracking them here causes updates/removals to
      // target a single child instead of the prefab root after scene restoration.
      const entityId = typeof object.name === 'string' && object.name.startsWith('entity_')
        ? object.name.slice(7)
        : null;
      if (!entityId) return;
      this.meshMap.set(entityId, object);
      // A clone can arrive with visible=false (culled before the swap); the cull
      // tick would otherwise keep it hidden. Reset so the cull re-evaluates fresh
      // (editorHidden is re-applied by the cull pass).
      object.visible = true;
      this.cullingSystem?.registerForCulling(object, entityId);
    });
  }

  /**
   * Sync all entities with their meshes
   */
  syncAll(): void {
    for (const entity of this.entityManager.getEntities()) {
      this.updateMeshForEntity(entity);
    }
  }

  /**
   * Per-frame update: Sync DOD mesh positions from kernel buffers
   * Called from the game loop every frame to keep fallback meshes in sync with kernel state
   */
  update(): void {
    // Lazy-load kernel if not set (will be injected after engine init)
    if (!this.kernel) {
      // Try to get DummyEnemySystem and extract kernel from it
      try {
        const dummyEnemySystem = (globalThis as { __dummyEnemySystem?: { kernel?: SimulationKernel } }).__dummyEnemySystem;
        if (dummyEnemySystem && dummyEnemySystem.kernel) {
          this.kernel = dummyEnemySystem.kernel;
          if (this.enableLogging) {
            console.log('[EntityRenderer] Auto-discovered kernel from DummyEnemySystem');
          }
        }
      } catch (error) {
        // Silently fail - kernel will be set up next frame or via setKernel()
      }
    }

    const time = performance.now() * 0.001;
    this.updateCompositeAnimations(time);

    // Skip if no kernel (fallback meshes require kernel buffer access)
    if (!this.kernel || !this.kernel.positions) {
      return;
    }

    // TICK INTERPOLATION: Get interpolated positions instead of raw kernel positions
    // This eliminates microsnapping caused by 60Hz kernel ticks vs 144fps rendering
    //
    // The raw read buffer is the DEFAULT, not the fallback: no interpolator is
    // injected today (see `interpolationSystem`), so this is what actually runs.
    let visualPositions = this.kernel.positions.getReadBuffer();
    const activeCount = this.kernel.entities.activeCount;

    if (this.interpolationSystem) {
      // If interpolation system is available, use interpolated positions
      visualPositions = this.interpolationSystem.update(activeCount);
    }

    const entityRegistry = this.kernel.entities;

    // DEBUG: Count fallback meshes
    let fallbackMeshCount = 0;
    let failedDenseIndexCount = 0;

    // The diagnostic below fires on ~1.6% of frames, and it is the ONLY reader of
    // these samples. Deciding whether to log BEFORE the loop — rather than after it,
    // with the samples already built — is the whole difference between paying for
    // them every frame and paying only on the frames that print.
    //
    // It was the other way round: the array, and up to five two-element arrays
    // inside it, were allocated unconditionally on every frame, then 98% of the time
    // dropped unread. `Engine.random.next()` is consumed either way so the sampling
    // cadence is unchanged — moving the draw earlier must not shift which frames log.
    const shouldLogSync = Engine.random.next() < 0.016;
    const samplePositions: Array<[EntityHandle, [number, number, number]]> = [];

    // Iterate through all tracked meshes and update positions from kernel
    for (const [handle, mesh] of this.meshMap.entries()) {
      // Skip if this isn't a fallback mesh (regular meshes are updated via entity lifecycle)
      if (!mesh.userData?.isFallbackMesh) {
        continue;
      }

      fallbackMeshCount++;

      try {
        // Get dense index for this handle
        const denseIndex = entityRegistry.getDenseIndex(handle as number);
        if (denseIndex < 0) {
          failedDenseIndexCount++;
          if (failedDenseIndexCount === 1) {
            console.warn(`[EntityRenderer] WARNING: getDenseIndex(${handle}) returned ${denseIndex} - entity not found in registry`);
          }
          continue; // Entity no longer exists
        }

        // Read INTERPOLATED position from visual buffer (or raw if interpolation disabled)
        const basePos = denseIndex * 3;
        const x = visualPositions[basePos];
        const y = visualPositions[basePos + 1];
        const z = visualPositions[basePos + 2];

        // Update mesh position
        mesh.position.set(x, y, z);

        // Sample first 5 for debugging
        if (shouldLogSync && samplePositions.length < 5) {
          samplePositions.push([handle as EntityHandle, [x, y, z]]);
        }
      } catch (error) {
        // Silently skip errors to avoid watchdog freeze
        if (this.enableLogging) {
          console.warn(`[EntityRenderer] Failed to sync mesh ${handle}:`, error);
        }
      }
    }

    // DEBUG: Log sync status with sample positions
    if (fallbackMeshCount > 0 && shouldLogSync) {
      const interpolationStatus = this.interpolationSystem ? '[INTERPOLATED]' : '[RAW]';
      console.log(`[EntityRenderer] Syncing ${fallbackMeshCount} meshes ${interpolationStatus} | Samples: ${samplePositions.map(([h, [x, y, z]]) => `h${h}@(${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)})`).join(', ')}`);
    }
  }

  /**
   * Cleanup
   */
  destroy(): void {
    // Remove all meshes
    for (const [entityId, mesh] of this.meshMap.entries()) {
      this.cullingSystem?.unregisterForCulling(`${entityId}`); // Convert to string for culling API
      this.scene.remove(mesh);
      if (!mesh.userData.sharedAssetInstance) disposeRenderedObjectResources(mesh);
    }

    // Unsubscribe from listeners
    this.unsubscribers.forEach((unsub) => unsub());

    this.meshMap.clear();
    this.pendingAssetReloads.clear();
    // Drop the waiter sets so an in-flight authored-model load cannot resolve
    // after teardown and rebuild meshes into a destroyed renderer.
    this.pendingAuthoredModelReloads.clear();
    // The per-entity pass above deliberately leaves shared body geometries
    // alone, so the cache is the one place that can still release them. Ordered
    // after it: disposing first would walk meshes that are already detached.
    EntityRenderer.disposeSharedBodyGeometries();
    // Same reasoning, one level deeper: the shared GENERATED TEXTURES are
    // still bound as `map` on materials created above, and they are owned by
    // the texture cache rather than by any one entity. Ordered after the
    // per-entity pass, which deliberately left them alone.
    EntityRenderer.disposeSharedGeneratedTextures();
    // Same reasoning, one level deeper again: the shared PRIMITIVE MATERIALS
    // are still bound to meshes created above, and they are owned by the
    // material cache rather than by any one entity.
    EntityRenderer.disposeSharedPrimitiveMaterials();
    // Last, because it disposes the buffers the meshes above were drawing from.
    clearGltfModelCache();
    // Same reasoning: generated surface textures are still bound as `map` on
    // materials created above, so this goes after the per-entity pass.
    clearSurfaceTextureCache();
    // Same reasoning, one level deeper: the atlas texture and its cells are
    // shared by every atlas-backed material, so they are released here, not by
    // any single entity.
    clearSurfaceTextureAtlas();
  }
}

function disposeRenderedObjectResources(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    // Shared body geometries are owned by `EntityRenderer.bodyGeometryCache`
    // and outlive every individual mob that draws with them. Disposing one
    // here would leave the other forty-nine rendering from a deleted buffer,
    // so the cache — and only the cache — is allowed to release them.
    if (!object.geometry?.userData?.sharedBodyGeometry) {
      object.geometry?.dispose();
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        // Same rule, one level deeper: a SHARED GENERATED TEXTURE is owned by
        // `EntityRenderer.sharedTextureCache`. Every entity drawing the same
        // checkerboard samples the same texture object, so disposing it here
        // would delete the texture out from under all of them � the visible
        // symptom is a black or magenta square on every other mob, long after
        // the entity that "caused" it is gone.
        if (value instanceof THREE.Texture && value.userData?.sharedGeneratedTexture) {
          continue;
        }
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

// ??? Re-exports ?????????????????????????????????????????????????????????????
// Public types previously exported from EntityRenderer.ts are re-exported here
// so existing consumers are unaffected by the split.

export type {
  RenderComponentData,
  VariantTellTargets,
  CullingSystemAdapter,
  InterpolationPort,
} from './EntityRendererTypes';

