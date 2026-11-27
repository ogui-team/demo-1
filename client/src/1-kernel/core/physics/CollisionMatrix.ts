// File: client/src/1-kernel/core/physics/CollisionMatrix.ts
//
// Milestone 9 — visual collision matrix (layer × layer interaction) + joint
// limit clamping. Pure.

export type LayerInteraction = 'ignore' | 'overlap' | 'block';

export class LayerCollisionMatrix {
  private readonly layers: string[];
  private readonly matrix: LayerInteraction[][];

  constructor(layers: string[], initial: LayerInteraction = 'block') {
    this.layers = [...layers];
    this.matrix = layers.map(() => layers.map(() => initial));
  }

  private indexOf(layer: string): number { return this.layers.indexOf(layer); }

  set(a: string, b: string, mode: LayerInteraction): void {
    const i = this.indexOf(a), j = this.indexOf(b);
    if (i < 0 || j < 0) return;
    this.matrix[i]![j] = mode;
    this.matrix[j]![i] = mode; // symmetric
  }

  get(a: string, b: string): LayerInteraction {
    const i = this.indexOf(a), j = this.indexOf(b);
    if (i < 0 || j < 0) return 'block';
    return this.matrix[i]![j]!;
  }

  /** Bodies interact (produce contacts) only when the mode is 'block'. */
  collides(a: string, b: string): boolean { return this.get(a, b) === 'block'; }
  overlaps(a: string, b: string): boolean { return this.get(a, b) === 'overlap'; }
}

/** Clamp an angle (radians) to [min, max] for a hinge/slider joint limit. */
export function clampJoint(value: number, min: number, max: number): number {
  if (min > max) return value;
  return Math.max(min, Math.min(max, value));
}

/** Clamp a 6-DOF linear axis to its limit. */
export function clampLinear(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}