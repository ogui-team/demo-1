/**
 * EntityRendererTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces and types formerly defined inline in EntityRenderer.ts,
 * extracted so the simulation file is not a wall of type declarations. No
 * behaviour changes — every field, docblock and type member is identical.
 */

import * as THREE from 'three';
import type { RenderCompositePart } from '../gameplay/game/components/RenderComponent';

/**
 * The material-affecting fields of a render component, as a comparable record.
 *
 * THESE FOUR AND NO MORE are the fields `EntityRenderer.applyMaterialSettings`
 * reads. Everything else in `RenderComponentData` is consumed once, when the
 * geometry and the material are built.
 *
 * The record exists so the per-frame entity→mesh bridge can tell whether the
 * material settings have CHANGED since the last time it applied them. Applying
 * them unconditionally every frame is a per-entity, per-material traversal of
 * the whole mesh hierarchy, ending in `material.needsUpdate = true` — which
 * forces three.js to rebuild the program cache key for every material, every
 * frame. With the frontier's pack of ~512 mobs that is thousands of material
 * writes and program-key builds per frame, on a path that had never run
 * before the tick driver was restored.
 */
export interface MaterialSignature {
  color?: number;
  roughness?: number;
  metalness?: number;
  wireframe?: boolean;
}

export interface RenderComponentData {
  meshType: 'box' | 'sphere' | 'cylinder' | 'plane' | 'capsule' | 'cone' | 'wedge' | 'custom' | 'dummyPrefab' | 'fireballOrb' | 'flyingMaskPrefab' | 'composite';
  color?: number;
  emissive?: number;
  emissiveIntensity?: number;
  transparent?: boolean;
  opacity?: number;
  flatShading?: boolean;
  wireframe?: boolean;
  roughness?: number;
  metalness?: number;
  uvScale?: { x: number; y: number };
  textureMode?: 'prototypeGrid' | 'painter';
  /**
   * Generated tileable surface pattern, by name. Resolved against
   * `SurfaceTextureLibrary` at material-construction time; unknown names fall
   * back to the flat `color`. See `RenderComponent.surfaceTexture`.
   */
  surfaceTexture?: string;
  surfaceRepeat?: { x: number; y: number };
  /**
   * Pixel size of the generated surface texture (128 / 256 / 512). Larger =
   * sharper close-up but more VRAM per distinct surface. Defaults to 256 in
   * `SurfaceTextureLibrary.DEFAULT_SIZE`. Kept here so the inspector can offer
   * a size selector without importing the texture module.
   */
  surfaceTextureSize?: number;
  scale?: { x: number; y: number; z: number };
  geometry?: {
    width?: number;
    height?: number;
    depth?: number;
    radius?: number;
    segments?: number;
    radialSegments?: number;
    radiusTop?: number;
    radiusBottom?: number;
    widthSegments?: number;
    heightSegments?: number;
    heightData?: number[];
    /** Local axis `heightData` displaces (TerrainPenTool records it; default 'y'). */
    heightAxis?: 'x' | 'y' | 'z';
    assetKey?: string;
  };
  texture?: {
    type: 'checkerboard';
    colorA?: number | string;
    colorB?: number | string;
    repeat?: { x: number; y: number };
    size?: number;
  };
  compositeParts?: RenderCompositePart[];
  /**
   * Whole-prefab spin (rad/s about Y) and bob (metres). See
   * `RenderComponent.compositeSpin` / `compositeBob` — mirrored here because
   * this is the structural type the renderer reads, not the component factory's.
   */
  compositeSpin?: number;
  compositeBob?: number;
  /**
   * Which pack role this body is drawn as, so support and elite roles can be
   * told apart from a rank-and-file mob at a glance.
   *
   * A plain NUMBER, mirroring `FrontierPackManifest`'s `PackRole` numbering, and
   * deliberately not that enum.
   *
   * The alternative was importing `PackRole`. That was rejected on evidence: the
   * client build runs ts-loader with `transpileOnly: !isProduction`, so in the
   * dev server — the one a developer actually runs — there is no type
   * information, the const-enum import is not elided, and a
   * `2-systems/gameplay` -> `2-systems/render` runtime edge appears in the
   * dependency graph purely so one mob can be drawn with a staff. The render
   * layer renders every entity in the game; it should not acquire a content
   * dependency to do that.
   *
   * The numbering is asserted where the two are joined, in
   * `DummyEnemySystem.createVisualEntity`, which is the single place that maps
   * one to the other — so the two cannot drift apart silently, and a new role
   * fails there instead of quietly rendering as a swarmer.
   */
  enemyRole?: number;
  /**
   * Which enemy VARIANT this body is, as a plain string.
   *
   * A string rather than a number for the same reason `enemyRole` is a number
   * rather than the `PackRole` enum: importing `DummyEnemyVariantId` from
   * `2-systems/gameplay` into the render layer would create a runtime edge
   * from render onto gameplay content, for the sole purpose of naming a shape.
   *
   * This is the axis that `enemyRole` is not. Role says what a mob DOES within
   * a pack and is chosen per spawn; variant says what species it IS and comes
   * from the zone's content. A pack of three husk swarmers and a pack of three
   * husk shamans share a variant and differ in role; two packs of the same
   * role but different species differ only here. Before this field the three
   * species rendered as near-identical bodies distinguished mainly by colour
   * and dimensions, which is unreadable at distance once the scene desaturates.
   *
   * Unknown values fall back to the generic body, so adding a variant to
   * `DummyEnemyVariants` without teaching `createDummyPrefabObject` about it
   * degrades to today's appearance rather than throwing.
   */
  enemyVariant?: string;
  /**
   * Authored `.glb` to draw for this enemy instead of the procedural
   * silhouette.
   *
   * Undefined for every current variant — this is the seam, not a feature in
   * use. When set, the renderer builds from `GltfModelCache`, which falls back
   * to the procedural body if the file is missing, so authoring a broken model
   * changes how one mob looks rather than deleting it from the world.
   *
   * Deliberately NOT folded into `geometry.assetKey`: that field means "this is
   * a custom-mesh entity, use the asset registry", and reusing it would make
   * every enemy with an authored model take the `custom` path and lose the
   * variant tells, role dressing and hit-flash materials entirely.
   */
  authoredAssetKey?: string;
}

/**
 * The parts of a body that variant tells are allowed to move.
 *
 * Passed by reference from the builder rather than discovered by searching
 * `root.children`, because the parts a tell needs to address are not reliably
 * distinguishable by position: torso, waist and shoulder yoke all sit within a
 * few centimetres of each other on Y, and the yoke is added third. A heuristic
 * lookup therefore returns the torso, and a tell written against it rotates the
 * chest instead of the shoulders — which still produces a visible shape
 * change, so the bug survives a casual look and only shows up as "the droop is
 * in the wrong place". Naming the parts makes the question single-valued.
 */
export interface VariantTellTargets {
  readonly root: THREE.Group;
  /**
   * The skull. Not the jaw, which is a separate mesh hanging below it.
   *
   * Mutable rather than readonly because the builder creates the holder before
   * the meshes exist — the yoke and the skull are constructed partway down a
   * long function — and writes each reference in as it is built. A readonly
   * field would force the whole body to be constructed first and passed in,
   * which is a much larger refactor of a function that is otherwise correct.
   */
  head: THREE.Mesh | null;
  /** The shoulder yoke. Wider than the head; what the arms hang from. */
  yoke: THREE.Mesh | null;
  /**
   * The group that carries the variant's own lean, wrapped in the body root.
   *
   * THE ROOT ITSELF IS OFF LIMITS. `DummyEnemyVisualSync` writes the mob's
   * facing to `visualMesh.rotation.set(...)` every frame, and `visualMesh` IS
   * the root returned here. A lean applied to the root is therefore erased
   * within one frame — silently, because the body then renders exactly as it
   * did before the tell was added. Rotating a CHILD group instead composes with
   * the sim's yaw rather than being overwritten by it.
   *
   * This is the single most important constraint on variant tells, and it is
   * invisible until measured: the tell is not "slightly wrong", it is absent.
   */
  readonly leanGroup: THREE.Group;
  /**
   * The per-variant arm offset groups, one per arm, sitting INSIDE the
   * shoulder pivots.
   *
   * `DummyEnemyVisualSync.poseArms` assigns `rotation.x` on both pivots from
   * `ARM_REST_POSE` and `ARM_REACH_POSE` every frame, so a tell that sets an
   * absolute arm rotation is erased within one frame. Putting the offset on a
   * child group instead makes it COMPOSE with whatever the sim writes, through
   * the scene graph, with no change to the synchroniser at all: the sim turns
   * the pivot, the offset group holds the species' contribution on top.
   */
  readonly armOffsetGroups: THREE.Group[];
}

export interface CullingSystemAdapter {
  registerForCulling(object: THREE.Object3D, id?: string): void;
  unregisterForCulling(id: string): void;
}

/**
 * What an injected position interpolator must provide.
 *
 * The method is named `update`, and it is named that because `InterpolationSystem`
 * already has it — the previous stand-in was `{ interpolate: () => {} }`, so the
 * port below is simultaneously the record of that mismatch.
 */
export interface InterpolationPort {
  /** Returns a `Float32Array` of `activeCount * 3` XYZ triples. */
  update(activeCount: number): Float32Array;
}
