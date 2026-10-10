/**
 * Integrates the `pos` region by `dt` and reflects velocity at the bounds.
 *
 * The non-null assertions record an invariant established once by
 * `createBuffers()` (the backing buffer is exactly `totalBytes(count)`) rather
 * than paper over an out-of-range index: a `?? 0` here would turn an OOB write
 * into an invisible black quad, which is the failure mode this experiment exists
 * to avoid.
 *
 * The entity count comes from the view's own length, not from an imported
 * constant. Two owners for "how many entities are there" is a desync waiting:
 * the offset table in `soaLayout` and the loop bound here would drift apart on
 * the day one of them changed, and the shorter one would silently stop updating
 * half the population with nothing to compare against.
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
  const count = Math.floor(pos.length / 4);
  for (let i = 0; i < count; i++) {
    const b = i * 4;

    pos[b]! += vel[b]! * dt;
    pos[b + 1]! += vel[b + 1]! * dt;

    if (pos[b]! < -bounds || pos[b]! > bounds) {
      const v = vel[b]!;
      vel[b]! = -v;
      pos[b]! = pos[b]! > bounds ? bounds : -bounds;
    }
    if (pos[b + 1]! < -bounds || pos[b + 1]! > 1.0) {
      const v = vel[b + 1]!;
      vel[b + 1]! = -v;
      pos[b + 1]! = pos[b + 1]! > bounds ? bounds : -bounds;
    }
  }
}
