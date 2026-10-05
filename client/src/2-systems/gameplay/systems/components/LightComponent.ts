/**
 * The light kinds a `light` component can ask for.
 *
 * `'directional'` was NOT in this union, and every caller that wanted a sun
 * wrote `type: 'directional'` anyway - it type-checked, because the component is
 * stored as `data: Record<string, unknown>` and nothing validated the string.
 * `LightingSystem.createLightEntry` then branched `if (data.type === 'spot') …
 * else PointLight`, so the unrecognised value fell into the catch-all and became
 * a `PointLight` with `distance: undefined` (three's default `0`, i.e. infinite)
 * and `castShadow: true`. A point-light shadow is SIX cube faces at 1024² each
 * with a 500 m far plane, so one mis-typed sun cost six extra full-scene depth
 * passes every frame - see `WorldBuildService`, which creates exactly such an
 * entity, and `LightingSystem`, whose catch-all is now explicit about the
 * unknown case.
 *
 * Adding the member is what makes the authored intent expressible; making the
 * classifier's default branch observable is what stops the next unexpressible
 * value from being reinterpreted in silence.
 */
export type LightComponentType = 'point' | 'spot' | 'directional';

export interface LightComponentData {
  type: LightComponentType;
  color: number;
  intensity: number;
  distance?: number;
  decay?: number;
  angle?: number;
  penumbra?: number;
  castShadow?: boolean;
  shadowBias?: number;
  shadowRadius?: number;
  /**
   * Half-width, in world units, of the square a DIRECTIONAL light shadows.
   *
   * Only meaningful for `directional`; point and spot lights shadow a fixed volume
   * around themselves. Defaults to 80 in `LightingSystem`, and exists because
   * three.js's own default is 5 — a ten-metre box — which costs the same
   * full-scene depth pass as a correct one and shows a hundredth of the shadows.
   */
  shadowExtent?: number;
  targetOffset?: { x: number; y: number; z: number };
}

export interface LightComponent {
  name: 'light';
  data: LightComponentData;
}

/**
 * These factories default `castShadow` to FALSE, and that is the whole point of
 * them existing in this form.
 *
 * They used to default it to `true`. A point-light shadow is six cube faces — six
 * full-scene depth passes per frame — and a spot-light shadow is one more full-scene
 * pass, so a default of `true` silently opted every caller into a shadow map whose
 * cost is invisible in the code that asked for it and enormous on the GPU. It
 * surfaced as one projectile light carrying `castShadow: true` while the projectile
 * mesh beside it carried `false`.
 *
 * No production call site relied on the old default — all five pass the field
 * explicitly — so flipping it changes nothing today and removes the trap for the
 * next caller. The rule it encodes: the expensive thing is opt-in, and you write
 * down that you asked for it.
 */
export function createPointLightComponent(
  overrides: Partial<LightComponentData> = {},
): LightComponent {
  return {
    name: 'light',
    data: {
      type: 'point',
      color: 0xffffff,
      intensity: 1.4,
      distance: 14,
      decay: 2,
      castShadow: false,
      shadowBias: -0.001,
      shadowRadius: 2,
      ...overrides,
    },
  };
}

export function createSpotLightComponent(
  overrides: Partial<LightComponentData> = {},
): LightComponent {
  return {
    name: 'light',
    data: {
      type: 'spot',
      color: 0xffd8b4,
      intensity: 2.4,
      distance: 18,
      decay: 2,
      angle: Math.PI * 0.34,
      penumbra: 0.45,
      castShadow: false,
      shadowBias: -0.001,
      shadowRadius: 3,
      targetOffset: { x: 0, y: -1, z: 0 },
      ...overrides,
    },
  };
}
