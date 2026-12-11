/**
 * Shared pure utilities for AureliaFrontierWorldBuilder components.
 * No Three.js scene graph, no mutable state — just math and helpers.
 */

import * as THREE from 'three';
import { WORLD_LABELS_ENABLED, createDisabledLabelSprite } from './worldLabels';

export { WORLD_LABELS_ENABLED, createDisabledLabelSprite } from './worldLabels';

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

export function distanceSquared(a: { x: number; z: number }, b: { x: number; z: number }): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

export function pointSegmentDistance(
  point: { x: number; z: number },
  a: { x: number; z: number },
  b: { x: number; z: number },
): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const denominator = abx * abx + abz * abz;
  if (denominator === 0) return Math.sqrt(distanceSquared(point, a));
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.z - a.z) * abz) / denominator));
  return Math.hypot(point.x - (a.x + abx * t), point.z - (a.z + abz * t));
}

/** Distance to the nearest authored road centre line. */
export function getRoadDistance(x: number, z: number, roads: Array<{ a: { x: number; z: number }; b: { x: number; z: number }; width: number }>): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const road of roads) {
    nearest = Math.min(nearest, pointSegmentDistance({ x, z }, road.a, road.b) - road.width * 0.5);
  }
  return nearest;
}

/**
 * The label gate itself lives in `./worldLabels` (see that file for the
 * 2026-12-11 removal rationale); re-exported above so existing importers of
 * this module keep one address for it.
 */

/** Creates a canvas-texture label sprite. Returns an empty sprite in non-DOM environments. */
export function createLabelSprite(text: string, color: string, scale = 12): THREE.Sprite {
  if (!WORLD_LABELS_ENABLED || typeof document === 'undefined') return createDisabledLabelSprite();
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const context = canvas.getContext('2d');
  if (!context) return new THREE.Sprite();
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'rgba(14, 12, 10, 0.84)';
  context.fillRect(8, 14, 496, 68);
  context.strokeStyle = color;
  context.lineWidth = 5;
  context.strokeRect(8, 14, 496, 68);
  context.fillStyle = color;
  context.font = 'bold 32px Georgia';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, 256, 50);
  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(scale, scale * 0.1875, 1);
  sprite.userData.cullMaxDistance = 200;
  sprite.userData.cullRadius = scale * 0.6;
  return sprite;
}
