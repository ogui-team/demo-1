import * as THREE from 'three';

/**
 * Utilities module
 * Common helper functions for the engine
 */

/**
 * Create a standard PS1-style material
 */
export function createPS1Material(
  color: number = 0xffffff,
  options: {
    flatShading?: boolean;
    wireframe?: boolean;
    roughness?: number;
    metalness?: number;
  } = {}
): THREE.MeshStandardMaterial {
  const defaults = {
    flatShading: true,
    wireframe: false,
    roughness: 0.8,
    metalness: 0.0,
  };

  const settings = { ...defaults, ...options };

  const material = new THREE.MeshStandardMaterial({
    color,
    flatShading: settings.flatShading,
    wireframe: settings.wireframe,
    roughness: settings.roughness,
    metalness: settings.metalness,
  });

  return material;
}

/**
 * Create a simple primitive mesh
 */
export function createBox(size: number = 1, color: number = 0xffffff): THREE.Mesh {
  const geometry = new THREE.BoxGeometry(size, size, size);
  const material = createPS1Material(color);
  return new THREE.Mesh(geometry, material);
}

export function createSphere(radius: number = 1, color: number = 0xffffff): THREE.Mesh {
  const geometry = new THREE.SphereGeometry(radius, 16, 16);
  const material = createPS1Material(color);
  return new THREE.Mesh(geometry, material);
}

export function createPlane(width: number = 10, height: number = 10, color: number = 0xffffff): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(width, height);
  const material = createPS1Material(color);
  return new THREE.Mesh(geometry, material);
}

/**
 * Vector utilities
 */
export function vec3(x: number = 0, y: number = 0, z: number = 0): THREE.Vector3 {
  return new THREE.Vector3(x, y, z);
}

export function vec2(x: number = 0, y: number = 0): THREE.Vector2 {
  return new THREE.Vector2(x, y);
}

/**
 * Clamp a value between min and max
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Linear interpolation
 */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Normalize angle to 0-360 range
 */
export function normalizeAngle(angle: number): number {
  const a = angle % 360;
  return a < 0 ? a + 360 : a;
}

/**
 * Convert degrees to radians
 */
export function toRadians(degrees: number): number {
  return degrees * (Math.PI / 180);
}

/**
 * Convert radians to degrees
 */
export function toDegrees(radians: number): number {
  return radians * (180 / Math.PI);
}

/**
 * Is the given element (default: the focused one) a text-entry field?
 *
 * A global keyboard handler must ask this before acting on a bare letter key. Two
 * independent listeners both needed it, which is why it lives here rather than being
 * written twice — the second copy is the one that drifts.
 *
 * WHY IT MATTERS FOR CAPTURE-PHASE HANDLERS SPECIFICALLY. A handler registered with
 * `addEventListener('keydown', fn, true)` on `window` runs during the CAPTURE phase,
 * which the event passes through BEFORE it reaches its target. So a text field cannot
 * protect itself by calling `stopPropagation()` on its own keydown: the global handler
 * has already run and already acted. This predicate is the only thing standing between
 * a focused input and every single-key hotkey in the engine.
 *
 * That is not hypothetical. The developer console registers its own key handling on
 * its input element, and the `P` play/editor toggle is a capture-phase `window` handler
 * — so typing `p` into the console tore the player out of the horde and into the
 * editor. Not a layout bug, not a propagation bug: the console could not have won that
 * argument from where it listens.
 *
 * `@param element` defaults to `document.activeElement`, which is what a keydown
 * handler wants. Pass the event target explicitly when the handler runs during capture
 * and the field has not been focused in the usual way (an inline field inside a
 * shadow root, say).
 */
export function isTextEntryTarget(element?: Element | null): boolean {
  const active = element ?? (typeof document !== 'undefined' ? document.activeElement : null);
  if (!active) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    || (active as HTMLElement).isContentEditable === true;
}
