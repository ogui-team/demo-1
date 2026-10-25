/**
 * Variation of one placed prop: how much taller, how much wider, and which way
 * it faces.
 *
 * WHAT THIS IS FOR
 * ----------------
 * A prop pack gives you one authored body per key. A forest built from 106 keys
 * still reads as 106 objects stamped repeatedly unless each placement can vary.
 * The foliage painter already varies at PLACEMENT time (`EditorPainterSystem`
 * rolls a uniform scale and a yaw per stamp); this module is the same idea for
 * a prop that is already in the scene, so an object can be re-rolled or nudged
 * after the fact from the inspector.
 *
 * WHY IT WRITES THE TRANSFORM AND HOLDS NO STATE OF ITS OWN
 * ---------------------------------------------------------
 * The variation IS `transform.scale` and `transform.rotation.y`. There is no
 * `propVariation` component, because a second copy of a number the transform
 * already owns is a number that can disagree with it — and the scene save path
 * already persists the transform. So this module is pure arithmetic on values
 * that already exist, and nothing here needs a consumer to stay alive.
 *
 * WHY A LOCAL HASH AND NOT THE ENGINE RNG
 * ---------------------------------------
 * `Engine.random` is the simulation's seeded stream. Drawing editor variation
 * from it would advance that stream, so a designer re-rolling a fern would
 * change what the world generates next — the editor changing the simulation is
 * exactly backwards. This hash is a pure function of (seed, channel): no state,
 * no ordering, and the same seed always produces the same variation.
 */

export interface PropVariation {
  /** X and Z multiplier — the footprint. 1 = as authored. */
  girth: number;
  /** Y multiplier — the height. 1 = as authored. */
  height: number;
  /** Yaw in degrees. */
  yawDeg: number;
}

export const NEUTRAL_PROP_VARIATION: PropVariation = { girth: 1, height: 1, yawDeg: 0 };

export interface PropVariationBounds {
  readonly girth: readonly [number, number];
  readonly height: readonly [number, number];
  readonly yawDeg: readonly [number, number];
}

/**
 * The band a random re-roll draws from.
 *
 * 0.8–1.2 is not a fresh guess: it is the band the foliage painter already uses
 * (`EditorPainterSystem.DEFAULT_CONFIG.randomScaleMin/Max`), so a tree stamped
 * by the brush and a tree re-rolled in the inspector vary by the same amount.
 * Two different bands for one engine's prop variation would make the painted
 * forest and the hand-placed forest look like two different games.
 */
export const DEFAULT_PROP_VARIATION_BOUNDS: PropVariationBounds = {
  girth: [0.8, 1.2],
  height: [0.8, 1.2],
  yawDeg: [0, 360],
};

/**
 * A uniform [0, 1) value for one (seed, channel) pair.
 *
 * `channel` exists so the three draws for one seed are independent; hashing the
 * seed three times without it would correlate them (a tall prop would always be
 * a wide one, which is visible immediately as "the big trees are all fat").
 * The avalanche constants are murmur3's finaliser, which is enough mixing for
 * three draws per placement and has no table to initialise.
 */
function hashUnit(seed: number, channel: number): number {
  let h = (seed | 0) ^ Math.imul(channel + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function between(range: readonly [number, number], unit: number): number {
  const [min, max] = range;
  // Rounded to the millimetre so a re-roll does not leave `0.8333333333333334`
  // in the inspector field or in the saved scene.
  return Math.round((min + (max - min) * unit) * 1000) / 1000;
}

/** The variation a seed produces. Same seed, same answer, always. */
export function randomPropVariation(
  seed: number,
  bounds: PropVariationBounds = DEFAULT_PROP_VARIATION_BOUNDS,
): PropVariation {
  return {
    girth: between(bounds.girth, hashUnit(seed, 0)),
    height: between(bounds.height, hashUnit(seed, 1)),
    yawDeg: between(bounds.yawDeg, hashUnit(seed, 2)),
  };
}

/**
 * The transform scale a variation means.
 *
 * Girth is X **and** Z together: a prop's footprint is a circle in plan, so
 * scaling only one of the two axes shears the model rather than widening it.
 */
export function variationToScale(variation: PropVariation): { x: number; y: number; z: number } {
  return { x: variation.girth, y: variation.height, z: variation.girth };
}

export function variationToYawRadians(variation: PropVariation): number {
  return (variation.yawDeg * Math.PI) / 180;
}

/**
 * Reads a variation back off a transform, so the inspector's sliders show the
 * object as it currently stands rather than whatever was last typed into them.
 *
 * Yaw is normalised into [0, 360): the transform stores radians and can hold
 * −π, so a prop rotated by a gizmo would otherwise report −180° in a field
 * whose slider starts at 0.
 */
export function variationFromTransform(
  scale: { x: number; y: number; z: number },
  rotationYRadians: number,
): PropVariation {
  const degrees = (rotationYRadians * 180) / Math.PI;
  const wrapped = ((degrees % 360) + 360) % 360;
  return {
    girth: scale.x,
    height: scale.y,
    yawDeg: wrapped,
  };
}
