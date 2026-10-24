import * as THREE from 'three';
import { getScene } from './Scene';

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

const defaultConfig: Required<FogConfig> = {
  color: 0x7aaed6,
  density: 0.004,
};

export function initFog(config: FogConfig = {}): THREE.FogExp2 {
  const settings = { ...defaultConfig, ...config };
  if (!Number.isFinite(settings.density) || settings.density < 0) settings.density = defaultConfig.density;
  if (!Number.isFinite(settings.color)) settings.color = defaultConfig.color;

  fog = new THREE.FogExp2(settings.color, settings.density);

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
