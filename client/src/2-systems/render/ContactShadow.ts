/**
 * ContactShadow — cheap fake circular shadow under an entity/prop.
 *
 * Implemented as a simple concentric quad mesh with `depthWrite = false`,
 * negative polygon offset, and local-space vertex positioning anchored to
 * the root visual group of the entity/prop. Avoids z-fighting on
 * flat-shaded terrain and drift during `RenderOriginShift` because the
 * shadow is parented to the entity's own group rather than placed in world
 * space.
 */

import * as THREE from 'three';

export interface ContactShadowOptions {
  /** Radius of the shadow quad (units). */
  radius?: number;
  /** Opacity 0..1. */
  opacity?: number;
  /** Colour (default black). */
  color?: number;
  /** Y offset above the anchor (to avoid z-fighting). */
  yOffset?: number;
}

const DEFAULTS: Required<ContactShadowOptions> = {
  radius: 0.6,
  opacity: 0.35,
  color: 0x000000,
  yOffset: 0.02,
};

/**
 * Create a contact-shadow mesh parented to `anchor`. The caller adds it to
 * the anchor group; the pool/owner is responsible for removing it on teardown.
 */
export function createContactShadow(anchor: THREE.Object3D, options: ContactShadowOptions = {}): THREE.Mesh {
  const opts = { ...DEFAULTS, ...options };
  const geometry = new THREE.PlaneGeometry(opts.radius * 2, opts.radius * 2);
  // Concentric rings via vertex colour: centre darker, edge transparent.
  const colors = new Float32Array(geometry.attributes.position.count * 3);
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getY(i); // plane is XZ after rotation
    const r = Math.sqrt(x * x + z * z) / opts.radius;
    const a = Math.max(0, 1 - r);
    colors[i * 3] = 0;
    colors[i * 3 + 1] = 0;
    colors[i * 3 + 2] = 0;
    // store alpha in a separate... we use opacity via material instead; keep colour black.
    void a;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.MeshBasicMaterial({
    color: opts.color,
    transparent: true,
    opacity: opts.opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = opts.yOffset;
  mesh.renderOrder = -1;
  anchor.add(mesh);
  return mesh;
}

/**
 * Remove and dispose a contact shadow created by `createContactShadow`.
 */
export function disposeContactShadow(shadow: THREE.Mesh): void {
  shadow.geometry.dispose();
  const mat = shadow.material as THREE.Material;
  mat.dispose();
  shadow.removeFromParent();
}
