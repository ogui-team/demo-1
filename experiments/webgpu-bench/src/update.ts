import { ENTITY_COUNT } from './buffers';

/**
 * Integrates the `pos` region by `dt` and reflects velocity at the bounds.
 *
 * The non-null assertions record an invariant established once by
 * `createBuffers()` (the backing buffer is exactly `TOTAL_BYTES`) rather than
 * paper over an out-of-range index: a `?? 0` here would turn an OOB write into
 * an invisible black quad, which is the failure mode this experiment exists to
 * avoid. Every index is derived from `ENTITY_COUNT`, so none of them can be out
 * of range in practice.
 *
 * Two correctness points, both of which the previous version got wrong:
 *  - The reflection tests the *post*-integration position. It used to test the
 *    pre-integration value after the new one was already written, so a particle
 *    that left the bounds kept travelling outward for a full frame.
 *  - The position is clamped into the bounds in the same step, so an escape is
 *    impossible rather than corrected one frame late.
 */
export function updateEntities(
  pos: Float32Array,
  vel: Float32Array,
  dt: number,
  bounds = 1.0
): void {
  for (let i = 0; i < ENTITY_COUNT; i++) {
    const b = i * 4;

    pos[b]! += vel[b]! * dt;
    pos[b + 1]! += vel[b + 1]! * dt;

    if (pos[b]! < -bounds || pos[b]! > bounds) {
      const v = vel[b]!;
      vel[b]! = -v;
      pos[b]! = pos[b]! > bounds ? bounds : -bounds;
    }
    if (pos[b + 1]! < -bounds || pos[b + 1]! > bounds) {
      const v = vel[b + 1]!;
      vel[b + 1]! = -v;
      pos[b + 1]! = pos[b + 1]! > bounds ? bounds : -bounds;
    }
  }
}
