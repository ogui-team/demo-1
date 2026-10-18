/**
 * Shared material helpers for the procedural model library.
 *
 * WHY THIS IS A SEPARATE MODULE
 * -----------------------------
 * Every model in this library — the 33 in `index.ts` and the 65 in the
 * `altars` / `fetish` / `fx` family modules — is a `THREE.Group` of primitives
 * assembled by hand. The one thing they must all agree on is how a surface is
 * shaded, and that agreement used to live in a private function inside
 * `index.ts`, which made it unavailable to every other family module and
 * therefore a convention rather than a guarantee.
 *
 * It is here so style consistency is STRUCTURAL: a new model cannot use a
 * different material without importing a different helper on purpose, and
 * that choice is visible at the import line rather than buried in a file
 * nobody re-reads.
 *
 * THE STYLE
 * ---------
 * `MeshLambertMaterial` with `flatShading: true`, everywhere, no exceptions.
 * Lambert rather than Standard or Phong because it is the cheapest lit
 * material three.js offers and these are all flat-faceted low-poly forms where
 * a specular highlight would read as a mistake. `flatShading` because it
 * makes every facet read as a distinct plane — the entire reason a box looks
 * like a carved object rather than a placeholder, at zero texture cost.
 *
 * Enemies are the one exception and are deliberately not unified
 * with the Lambert helpers: enemies are `MeshPhongMaterial` (see
 * `enemyMesh` below), because the hit-flash path
 * (`EntityRenderer.createDummyPrefabObject`) drives per-variant
 * emissive at runtime, which Lambert cannot do cheaply. The
 * exception lives HERE rather than in each enemy module, so an
 * enemy model cannot accidentally use a Lambert part — the
 * material choice is structural, made at the import line, not a
 * per-builder decision.
 */

import * as THREE from 'three';
import { applyVertexAO } from '@engine/2-systems/render/VertexAO';

/**
 * A flat-shaded surface that carries procedural vertex AO.
 *
 * Same as `mesh()` but with `vertexColors: true` and an AO bake applied to
 * the geometry. Use this for environment/structural geometry where the
 * grounded, corner-darkened PS2 look is wanted. Zero runtime cost.
 */
export function meshAO(geometry: THREE.BufferGeometry, color: number): THREE.Mesh {
  if (!geometry.getAttribute('color')) {
    const arr = new Float32Array(geometry.attributes.position.count * 3);
    arr.fill(1);
    geometry.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }
  applyVertexAO(geometry);
  return new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color, flatShading: true, vertexColors: true }));
}

/**
 * A flat-shaded opaque surface.
 *
 * The default for all structural geometry: crates, stone, bone, wood, cloth.
 */
export function mesh(geometry: THREE.BufferGeometry, color: number): THREE.Mesh {
  // PS2 grounding: bake procedural vertex AO into the geometry so structural
  // meshes read as grounded and corner-darkened. Zero runtime cost.
  if (!geometry.getAttribute('color')) {
    const arr = new Float32Array(geometry.attributes.position.count * 3);
    arr.fill(1);
    geometry.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }
  applyVertexAO(geometry);
  return new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color, flatShading: true, vertexColors: true }));
}

/**
 * A flat-shaded surface that emits its own colour.
 *
 * For anything that is meant to BE the light rather than merely sit near a
 * `light` component. This matters for the tropical-horror prop set: those
 * prefabs declare flickering point lights in their component data, but a point
 * light alone leaves the mesh itself looking unlit and matte — a green glow
 * that lights the ground while the object casting it stays flat grey reads as
 * a bug, not as magic. The emissive material is what makes the surface itself
 * look like the source.
 *
 * `intensity` defaults above 1 on purpose: these read as magical light sources
 * in a dark jungle, and at 1.0 the emissive is indistinguishable from a
 * brightly lit surface. Values above 1 are legal on Lambert and only blow out
 * once the surrounding scene is bright enough for that to matter.
 */
export function glowMesh(
  geometry: THREE.BufferGeometry,
  color: number,
  intensity = 1.6,
): THREE.Mesh {
  return new THREE.Mesh(
    geometry,
    new THREE.MeshLambertMaterial({
      color,
      emissive: color,
      emissiveIntensity: intensity,
      flatShading: true,
    }),
  );
}

/**
 * The shared flat-shaded ground/slab helper.
 *
 * Sits a unit-height box so the caller's `y` reads as the object's CENTRE
 * height. Builders below pass `height / 2` explicitly rather than relying on a
 * hidden origin convention, because the existing 33 models in `index.ts` are
 * inconsistent on this (some sit on y=0, some are centred) and a builder that
 * guessed would be wrong half the time.
 */
export function slab(width: number, height: number, depth: number, color: number): THREE.Mesh {
  const result = mesh(new THREE.BoxGeometry(width, height, depth), color);
  result.position.y = height / 2;
  return result;
}

/** Clone-and-place, for the repeated elements that make these props read. */
export function placed(source: THREE.Object3D, x: number, y: number, z: number): THREE.Object3D {
  const copy = source.clone();
  copy.position.set(x, y, z);
  return copy;
}

/**
 * An enemy surface — the one material exception to the style above.
 *
 * `MeshPhongMaterial` rather than Lambert, with an explicit black emissive:
 * enemies are hit-flashed by writing per-variant emissive at runtime
 * (`EntityRenderer.createDummyPrefabObject`), and Lambert has no emissive
 * channel to write. Every part of an enemy body built through this helper
 * can therefore flash without a material swap, and a builder cannot
 * accidentally give an enemy a Lambert part that would not flash.
 */
export function enemyMesh(geometry: THREE.BufferGeometry, color: number): THREE.Mesh {
  return new THREE.Mesh(
    geometry,
    new THREE.MeshPhongMaterial({ color, flatShading: true, emissive: 0x000000 }),
  );
}
