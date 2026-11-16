/**
 * One builder for composite (multi-part) meshes.
 *
 * WHY THIS IS ITS OWN MODULE
 * --------------------------
 * `EntityRenderer.createCompositeObject` built composite prefabs for every
 * entity in the game. `FrontierPackPresenter` needed the same thing for the
 * server-authoritative frontier mobs and, before this existed, could only draw a
 * `BoxGeometry` — which is why a frontier mob was a coloured cube while the
 * singleplayer zombies were articulated figures.
 *
 * The obvious shortcut was to copy the builder. That is the
 * `duplicate-mapping-ownership` shape AGENTS.md §4 already flags on
 * `TitanContentPipelineUtils` and `EditorAuthorityCoordinator`: two copies of a
 * prefab→geometry mapping, and every future fix to one silently ignored by the
 * other. The doctrine gate exists to stop exactly that, so this is the extracted
 * single owner instead.
 *
 * The lesson recorded there applies to whoever reads this next: the bug was never
 * "the composite builder is broken". It was `applyMaterialSettings` stamping the
 * top-level swatch onto all six authored part colours — a later pass, correct on
 * its own terms, silently undoing the work. That pass does not exist in this
 * module, and there is no post-pass at all: the parts you pass in are the colours
 * that render.
 */

import * as THREE from 'three';
import type { RenderCompositePart } from '../gameplay/game/components/RenderComponent';
import { getTiledSurfaceTexture, resolveSurfaceFamily } from './textures/SurfaceTextureLibrary';

/**
 * Shared MeshStandardMaterial cache for composite parts.
 *
 * Without this, every composite part gets its own `MeshStandardMaterial` object
 * even when colour/emissive/roughness/metalness/map all agree. three.js treats
 * each material object as a separate shader-program key, so identical-looking
 * parts cannot be batched and the `maxMaterials` render budget burns through on
 * duplicates. Parts with the same authored values now share one material.
 */
const compositeMaterialCache = new Map<string, THREE.MeshStandardMaterial>();

function compositeMaterialKey(
  color: number,
  emissive: number,
  emissiveIntensity: number,
  roughness: number,
  metalness: number,
  mapId: number | undefined,
): string {
  return `${color}|${emissive}|${emissiveIntensity}|${roughness}|${metalness}|${mapId ?? 0}`;
}

function sharedCompositeMaterial(
  color: number,
  emissive: number,
  emissiveIntensity: number,
  roughness: number,
  metalness: number,
  map: THREE.Texture | undefined,
): THREE.MeshStandardMaterial {
  const key = compositeMaterialKey(color, emissive, emissiveIntensity, roughness, metalness, map?.id);
  let material = compositeMaterialCache.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color),
      emissive: new THREE.Color(emissive),
      emissiveIntensity,
      roughness,
      metalness,
      flatShading: true,
      map,
    });
    compositeMaterialCache.set(key, material);
  }
  return material;
}

/**
 * Geometry for one composite part.
 *
 * Every primitive is built at UNIT size and the part's own `scale` becomes the
 * mesh's scale. That is what makes `scale` on a prefab part mean metres, and it
 * is why a sphere part and a box part with the same scale array are the same size
 * — a per-primitive base size would make the numbers in the prefab data mean
 * different things per part type.
 */
function partGeometry(type: RenderCompositePart['type']): THREE.BufferGeometry {
  switch (type) {
    case 'sphere':
      return new THREE.SphereGeometry(0.5, 16, 16);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 16);
    case 'cone':
      return new THREE.ConeGeometry(0.5, 1, 16);
    case 'box':
      return new THREE.BoxGeometry(1, 1, 1);
    // Every primitive is enumerated. `RenderCompositePart['type']` is a closed
    // union, so this branch is unreachable through the type — it exists so that
    // JSON-authored prefab data, which IS unvalidated, degrades to a box rather
    // than to `undefined` geometry, and so the fallthrough is visible here
    // instead of being a silent hole in a consumer.
    default:
      return new THREE.BoxGeometry(1, 1, 1);
  }
}

/**
 * Build a composite prefab as a `THREE.Group`.
 *
 * The parts go into an INNER group. `EntityRenderer` re-writes the ROOT's
 * position, rotation and scale from the entity transform on every sync, so an
 * offset applied to the root is gone by the next frame; the inner group is never
 * touched by that write, which is what makes a decorative idle animation possible
 * at all.
 *
 * With no parts, a single grey box is returned rather than an empty group. An
 * empty `THREE.Group` is invisible AND has no geometry to raycast, so a mob built
 * from a mis-parsed prefab would be un-clickable and un-aimable — two separate
 * bugs from one missing guard.
 */
export function buildCompositeObject(
  parts: readonly RenderCompositePart[] | undefined,
  options: {
    /** Whole-prefab spin, rad/s about Y. */
    spin?: number;
    /** Whole-prefab bob, metres. */
    bob?: number;
    /** Called once per built mesh, for flags the caller needs on every part. */
    onPart?: (mesh: THREE.Mesh) => void;
  } = {},
): THREE.Group {
  const root = new THREE.Group();

  if (!parts?.length) {
    const fallback = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshPhongMaterial({ color: 0x888888, flatShading: true }),
    );
    root.add(fallback);
    return root;
  }

  const motion = new THREE.Group();
  root.add(motion);

  for (const part of parts) {
    const colorHex = new THREE.Color(part.color).getHex();
    const emissive = new THREE.Color((part as { emissive?: string }).emissive ?? '#000000');
    const emissiveIntensity = (part as { emissiveIntensity?: number }).emissiveIntensity ?? 0;
    const roughness = (part as { roughness?: number }).roughness ?? 0.82;
    const metalness = (part as { metalness?: number }).metalness ?? 0.04;

    let material: THREE.MeshStandardMaterial;
    const surfaceKey = (part as { surfaceTexture?: string }).surfaceTexture;
    if (typeof surfaceKey === 'string' && surfaceKey.length > 0) {
      const family = resolveSurfaceFamily(surfaceKey);
      const maxDim = Math.max(part.scale[0], part.scale[1], part.scale[2]);
      const metresPerTile = maxDim < 1 ? 0.35 : maxDim < 3 ? 1 : 2;
      const tiles = Math.max(1, Math.min(8, Math.round(maxDim / metresPerTile)));
      const map = getTiledSurfaceTexture({ family, variant: surfaceKey }, tiles, tiles);
      material = sharedCompositeMaterial(
        colorHex,
        emissive.getHex(),
        emissiveIntensity,
        roughness,
        metalness,
        map,
      );
      material.map = map;
      material.needsUpdate = true;
    } else {
      material = sharedCompositeMaterial(colorHex, emissive.getHex(), emissiveIntensity, roughness, metalness, undefined);
    }
    const mesh = new THREE.Mesh(partGeometry(part.type), material);
    if (typeof part.name === 'string' && part.name.trim().length > 0) {
      mesh.name = part.name.trim();
      mesh.userData.compositePartName = mesh.name;
    }
    mesh.position.set(part.position[0], part.position[1], part.position[2]);
    mesh.scale.set(part.scale[0], part.scale[1], part.scale[2]);
    mesh.userData.compositeAnimation = part.animation ?? 'none';
    mesh.userData.basePosition = mesh.position.clone();
    mesh.userData.baseRotation = mesh.rotation.clone();
    options.onPart?.(mesh);
    motion.add(mesh);
  }

  root.userData.isCompositePrefab = true;
  root.userData.compositeMotionGroup = motion;
  root.userData.compositeSpin = options.spin ?? 0;
  root.userData.compositeBob = options.bob ?? 0;
  return root;
}

/**
 * Material for a single composite part, using the same shared-material cache as
 * the initial builder so edits do not fragment shader programs.
 */
export function compositePartMaterial(part: RenderCompositePart): THREE.MeshStandardMaterial {
  const colorHex = new THREE.Color(part.color).getHex();
  const emissive = new THREE.Color((part as { emissive?: string }).emissive ?? '#000000').getHex();
  const emissiveIntensity = (part as { emissiveIntensity?: number }).emissiveIntensity ?? 0;
  const roughness = (part as { roughness?: number }).roughness ?? 0.82;
  const metalness = (part as { metalness?: number }).metalness ?? 0.04;
  const surfaceKey = (part as { surfaceTexture?: string }).surfaceTexture;
  if (typeof surfaceKey === 'string' && surfaceKey.length > 0) {
    const family = resolveSurfaceFamily(surfaceKey);
    const maxDim = Math.max(part.scale[0], part.scale[1], part.scale[2]);
    const metresPerTile = maxDim < 1 ? 0.35 : maxDim < 3 ? 1 : 2;
    const tiles = Math.max(1, Math.min(8, Math.round(maxDim / metresPerTile)));
    const map = getTiledSurfaceTexture({ family, variant: surfaceKey }, tiles, tiles);
    const material = sharedCompositeMaterial(colorHex, emissive, emissiveIntensity, roughness, metalness, map);
    material.map = map;
    material.needsUpdate = true;
    return material;
  }
  return sharedCompositeMaterial(colorHex, emissive, emissiveIntensity, roughness, metalness, undefined);
}

/**
 * Every `Mesh` under a composite root, including the root itself if it is one.
 *
 * Consumers that tint, dispose or flag a mob need ALL parts, and walking the
 * group by hand at each of those sites is how one of them ends up tinting the
 * torso and forgetting the head.
 */
export function compositeMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) out.push(child);
  });
  return out;
}