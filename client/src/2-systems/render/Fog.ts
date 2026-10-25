import * as THREE from 'three';
import { getScene } from './Scene';
import { resolveFogAtmosphere } from './fogDefaults';

/**
 * Fog module
 * Handles exponential fog effects
 */

let fog: THREE.FogExp2 | null = null;

interface FogConfig {
  color?: number;
  density?: number;
}

interface FogConfigResult {
  color: number;
  density: number;
}

/**
 * Defaults live in `fogDefaults.ts` so the state schema, the editor's
 * environment service and the inspector cannot each carry their own copy. They
 * did, and three of the four were left at the previous dark pair — which is how
 * the editor ended up rendering the old atmosphere.
 */
export function initFog(config: FogConfig = {}): THREE.FogExp2 {
  const resolved = resolveFogAtmosphere(true, config.color, config.density);
  fog = new THREE.FogExp2(resolved.color, resolved.density);

  const scene = getScene();
  if (scene) {
    scene.fog = fog;
  }

  return fog;
}

export function getFog(): THREE.FogExp2 | null {
  return fog;
}

export function setFogDensity(density: number): void {
  if (!fog || !Number.isFinite(density) || density < 0) return;
  fog.density = density;
}

export function setFogColor(color: number): void {
  if (!fog || !Number.isFinite(color)) return;
  fog.color = new THREE.Color(color);
}

export function getFogConfig(): FogConfigResult | null {
  if (!fog) return null;
  return {
    color: fog.color.getHex(),
    density: fog.density,
  };
}
