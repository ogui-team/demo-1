/**
 * WeaponPresentationSystemConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Module-level constants formerly defined inline in WeaponPresentationSystem.ts.
 * No behaviour changes — every value is identical.
 */

import * as THREE from 'three';
import type { WeaponVisualProfile } from './WeaponPresentationSystemTypes';

/** World up axis. Constant so every consumer reads the same vector instance. */
export const UP_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * Draw order WITHIN the first-person pass.
 *
 * This is no longer load-bearing for beating the world. The weapon is drawn by
 * `renderViewModelLayer` in a second `renderer.render()` call after the world
 * has already been drawn, so nothing in the world can be sequenced after it at
 * all. What is left is ordering inside the weapon's own depth-tested pass, where
 * `renderOrder` is irrelevant anyway because the depth buffer settles it.
 *
 * The value is kept because the meshes are sorted by it before their matrices
 * are known to be current, and because a future consumer of the layer may want
 * the accents on top. It no longer has to be 999 to mean anything.
 */
export const VIEWMODEL_RENDER_ORDER = 999;

/** Default visual profile applied when a weapon has no entry in the preset table. */
export const DEFAULT_WEAPON_VISUAL: WeaponVisualProfile = {
  tracerLength: 14,
  tracerColor: 0xffd37a,
  tracerLifetime: 0.1,
  flashPreset: 'bulletImpactSpark',
  impactPreset: 'bulletImpactSpark',
  tracerStyle: 'beam',
  recoilKick: 0.65,
  recoilPitch: 0.14,
  recoilYaw: 0.03,
  recoilRoll: -0.08,
  recoilPush: 0.08,
  recoilRecovery: 14,
  swayIntensity: 0.05,
  bobIntensity: 1,
  bodyColor: 0x67645c,
  gripColor: 0x2a2422,
  accentColor: 0xb67e36,
  scale: [1, 1, 1],
  offset: [0.34, -0.26, -0.5],
  rotation: [-0.08, -0.06, -0.02],
};

/** Shortest legal angular step across the ±pi seam, without allocation. */
export const TWO_PI = Math.PI * 2;
