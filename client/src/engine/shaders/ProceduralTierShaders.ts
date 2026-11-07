/**
 * ProceduralTierShaders — custom shader modifiers for the 5 procedural
 * equipment tiers (0=Rusty, 1=Iron, 2=Steel, 3=Obsidian, 4=Bloodglass).
 *
 * PURPOSE
 * -------
 * Each tier is a `THREE.MeshStandardMaterial` with a tier-specific colour,
 * roughness/metalness, and an optional emissive glow. Tiers 3 (Obsidian) and
 * 4 (Bloodglass) add a time-based pulsating emissive driven by a `uTime`
 * uniform.
 *
 * Every material built here is registered with the `GPUResourceManager` so it
 * is tracked for disposal on chunk unload.
 *
 * Zero dependencies on SaveLoadManager, Worker pools, or UI logic.
 */

import * as THREE from 'three';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** The five equipment tiers. */
export type EquipmentTier = 0 | 1 | 2 | 3 | 4;

/** Result of building a tier material. */
export interface TierMaterialResult {
  readonly tier: EquipmentTier;
  readonly material: THREE.MeshStandardMaterial;
  /** The `uTime` uniform for tiers that use it (3 and 4); null otherwise. */
  readonly timeUniform: THREE.IUniform | null;
}

/** Tier definitions: base colour, roughness, metalness, emissive, emissive intensity. */
const TIER_DEFS: Record<EquipmentTier, {
  label: string;
  color: number;
  roughness: number;
  metalness: number;
  emissive: number;
  emissiveIntensity: number;
  /** Whether this tier has a time-based pulsating emissive glow. */
  glowing: boolean;
}> = {
  0: {
    label: 'Rusty',
    color: 0x8b4513,
    roughness: 0.9,
    metalness: 0.1,
    emissive: 0x000000,
    emissiveIntensity: 0,
    glowing: false,
  },
  1: {
    label: 'Iron',
    color: 0x7f8c8d,
    roughness: 0.6,
    metalness: 0.8,
    emissive: 0x000000,
    emissiveIntensity: 0,
    glowing: false,
  },
  2: {
    label: 'Steel',
    color: 0xbdc3c7,
    roughness: 0.3,
    metalness: 0.9,
    emissive: 0x000000,
    emissiveIntensity: 0,
    glowing: false,
  },
  3: {
    label: 'Obsidian',
    color: 0x1a1a1a,
    roughness: 0.2,
    metalness: 0.5,
    emissive: 0x440044,
    emissiveIntensity: 0.6,
    glowing: true,
  },
  4: {
    label: 'Bloodglass',
    color: 0x4a0000,
    roughness: 0.1,
    metalness: 0.3,
    emissive: 0x8b0000,
    emissiveIntensity: 1.0,
    glowing: true,
  },
} as const;

/**
 * Build a `MeshStandardMaterial` for the given tier. The material is
 * registered with the `GPUResourceManager` under the owner key
 * `tier_<tier>` so it is tracked for disposal on chunk unload.
 *
 * For glowing tiers (3, 4) the returned `timeUniform` carries a `uTime`
 * value the caller advances each frame; the material's `onBeforeCompile`
 * injects the uniform and a pulsating emissive multiplier into the shader.
 */
export function buildTierMaterial(
  tier: EquipmentTier,
  manager: GPUResourceManager,
): TierMaterialResult {
  const def = TIER_DEFS[tier];
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(def.color),
    roughness: def.roughness,
    metalness: def.metalness,
    emissive: new THREE.Color(def.emissive),
    emissiveIntensity: def.emissiveIntensity,
    flatShading: true,
  });
  material.name = `tier_${tier}_${def.label}`;

  let timeUniform: THREE.IUniform | null = null;

  if (def.glowing) {
    timeUniform = { value: 0 } as unknown as THREE.IUniform;
    const previous = material.onBeforeCompile;
    type OnBeforeCompile = NonNullable<THREE.Material['onBeforeCompile']>;
    material.onBeforeCompile = (shader: Parameters<OnBeforeCompile>[0], renderer: Parameters<OnBeforeCompile>[1]) => {
      previous?.call(material, shader, renderer);
      if (timeUniform) shader.uniforms.uTime = timeUniform;
      // Pulsating emissive: sin wave in [0.5, 1.5], multiplied by the base
      // emissive intensity. Tiers 3 and 4 share the same curve; the base
      // emissive colour/intensity differs per tier.
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        'uniform float uTime;\nvoid main() {',
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        'gl_FragColor = vec4( outgoingLight, diffuseColor.a );',
        `
          float pulse = 0.5 + 0.5 * sin(uTime * 6.0);
          outgoingLight *= mix(1.0, 1.6, pulse * 0.5);
          gl_FragColor = vec4( outgoingLight, diffuseColor.a );
        `,
      );
      material.needsUpdate = true;
    };
  }

  // Register with the GPUResourceManager so the material is tracked for
  // disposal on chunk unload.
  manager.registerMaterial(`tier_${tier}`, material);

  return { tier, material, timeUniform };
}

/** Build all five tier materials at once. */
export function buildAllTierMaterials(
  manager: GPUResourceManager,
): TierMaterialResult[] {
  const tiers: EquipmentTier[] = [0, 1, 2, 3, 4];
  return tiers.map((tier) => buildTierMaterial(tier, manager));
}

/** Advance the `uTime` uniform on a glowing tier material. */
export function advanceTierTime(
  result: TierMaterialResult,
  deltaSeconds: number,
): void {
  if (!result.timeUniform) return;
  result.timeUniform.value = (result.timeUniform.value as number) + deltaSeconds;
  // Keep the float bounded so long sessions don't lose precision in the sine.
  if (result.timeUniform.value > 1e6) result.timeUniform.value = 0;
}
