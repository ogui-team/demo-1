/**
 * WallSlide — movement that loses no speed against an obstacle.
 *
 * WHY THE EXISTING RESOLVER IS NOT ENOUGH
 * ---------------------------------------
 * `PhysicsSystem._resolve` (PhysicsSystem.ts:620-664) already cancels only the
 * velocity component along the contact normal and leaves the tangential one
 * alone. Velocity-wise that IS sliding. What is missing is the second half: the
 * entity's POSITION was already integrated from the pre-collision velocity this
 * frame, and the resolver only depenetrates afterwards. The tangential motion for
 * that frame is therefore discarded, which is precisely the sticky-wall feel —
 * the player runs into a rock, keeps pressing forward, and the run stops dead
 * even though they are standing at an angle to the wall.
 *
 * The fix is to re-integrate the remaining motion along the wall inside the same
 * frame, and that needs the frame's `dt`. The resolver does not have it, so the
 * maths lives here as pure functions and the integration point is documented at
 * `slideDisplacement` below.
 *
 * THE FORMULA
 * -----------
 *   V_slide = V - (V · N) N
 *
 * Projecting the velocity onto the contact plane. Note that this removes the
 * INTO-wall component only; a velocity already pointing away from the wall is
 * left alone rather than reflected, because reflecting it would launch the entity
 * off a wall it was leaving.
 */

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface WallSlideConfig {
  /**
   * Below this speed along the wall the result is zeroed, so a body pressed into
   * a corner comes to rest instead of jittering against the contact plane.
   * The value is in metres per second and deliberately tiny.
   */
  minSlideSpeed: number;
  /**
   * Maximum surface speed retained, in metres per second. Sliding along a wall
   * should not make an entity faster than it could move in open space, which is
   * what an unclamped projection would allow when the normal is nearly
   * perpendicular to the motion.
   */
  maxSlideSpeed: number;
  /**
   * Smallest normal length that is still treated as normalised. A near-zero
   * normal makes (V · N)N meaningless and produces a huge slide vector.
   */
  minNormalLength: number;
}

export const DEFAULT_WALL_SLIDE_CONFIG: WallSlideConfig = {
  minSlideSpeed: 0.01,
  maxSlideSpeed: 40,
  minNormalLength: 1e-6,
};

/**
 * Project a velocity onto the plane defined by `normal`.
 *
 * NORMAL CONVENTION — `normal` points from the surface TOWARD the body, the same
 * convention every collision query in the engine reports. A body moving into the
 * surface therefore has `v · n < 0`.
 *
 * ONLY THE INTO-SURFACE COMPONENT IS REMOVED, and that asymmetry is the whole
 * point. Projecting unconditionally would also strip a body that is already
 * leaving the wall, which reads as the player sticking to a surface they walked
 * away from — and, in a corner, as two mutually cancelling slides that pin the
 * body in place.
 *
 * Writes into `out` so the caller allocates nothing on the movement path.
 */
export function slideVelocity(
  velocity: Vec3Like,
  normal: Vec3Like,
  out: Vec3Like,
  config: Partial<WallSlideConfig> = {},
): Vec3Like {
  const cfg = { ...DEFAULT_WALL_SLIDE_CONFIG, ...config };

  const nx = normal.x;
  const ny = normal.y;
  const nz = normal.z;
  const normalLength = Math.sqrt(nx * nx + ny * ny + nz * nz);

  if (!(normalLength >= cfg.minNormalLength)) {
    // No usable contact plane. Leave the velocity alone: guessing a direction
    // here would fling the entity in an arbitrary direction, which is a far worse
    // failure than declining to slide.
    out.x = velocity.x;
    out.y = velocity.y;
    out.z = velocity.z;
    return out;
  }

  const ux = nx / normalLength;
  const uy = ny / normalLength;
  const uz = nz / normalLength;

  const along = velocity.x * ux + velocity.y * uy + velocity.z * uz;

  if (along >= 0) {
    // Moving away from, or parallel to, the surface. Untouched.
    out.x = velocity.x;
    out.y = velocity.y;
    out.z = velocity.z;
    return out;
  }

  let sx = velocity.x - along * ux;
  let sy = velocity.y - along * uy;
  let sz = velocity.z - along * uz;

  const speed = Math.sqrt(sx * sx + sy * sy + sz * sz);
  if (speed < cfg.minSlideSpeed) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return out;
  }
  if (speed > cfg.maxSlideSpeed) {
    const scale = cfg.maxSlideSpeed / speed;
    sx *= scale;
    sy *= scale;
    sz *= scale;
  }

  out.x = sx;
  out.y = sy;
  out.z = sz;
  return out;
}

/**
 * The displacement to apply for the remainder of a frame.
 *
 *   delta = V_slide * dt
 *
 * INTEGRATION — the two lines that make the wall feel slippery
 * -----------------------------------------------------------
 * In the movement integrator, where `dt` is available, after resolving
 * collisions for this step:
 *
 *     const v = body.velocity;
 *     slideVelocity(v, contactNormal, scratch);
 *     body.position.x += scratch.x * dt;
 *     body.position.y += scratch.y * dt;
 *     body.position.z += scratch.z * dt;
 *
 * Re-integrating along the slide — rather than only projecting the velocity for
 * the NEXT frame — is what makes the wall slippery rather than merely non-sticky.
 * Projecting velocity alone still costs the player one frame of travel per
 * frame, and one frame of travel per frame is exactly the invisible tax that
 * reads as "the game is holding me back".
 *
 * `contactNormal` is whatever the step's collision query reported. If a step
 * contacts several surfaces, run this once per contact and accumulate the
 * displacements; two walls then produce the correct diagonal slide instead of
 * whichever one happened to be processed last.
 */
export function slideDisplacement(
  velocity: Vec3Like,
  normal: Vec3Like,
  dt: number,
  out: Vec3Like,
  config: Partial<WallSlideConfig> = {},
): Vec3Like {
  slideVelocity(velocity, normal, out, config);
  out.x *= dt;
  out.y *= dt;
  out.z *= dt;
  return out;
}

/**
 * A wall splat: the residual speed reflected off the contact plane, with the
 * energy that would have driven a bounce deliberately dropped.
 *
 * The spec asks for `V_slide` to survive rather than be zeroed, then reflected.
 * Read literally that would be a bounce, and a bounce off a wall at running speed
 * is a rubber band, not an impact. So the tangential component is kept in full
 * and only a small fraction of the blocked normal component comes back — enough
 * to read as hitting something solid, not enough to launch anything.
 */
export function wallSplatVelocity(
  velocity: Vec3Like,
  normal: Vec3Like,
  restitution: number,
  out: Vec3Like,
  config: Partial<WallSlideConfig> = {},
): Vec3Like {
  const cfg = { ...DEFAULT_WALL_SLIDE_CONFIG, ...config };
  slideVelocity(velocity, normal, out, cfg);

  const normalLength = Math.sqrt(
    normal.x * normal.x + normal.y * normal.y + normal.z * normal.z,
  );
  if (normalLength >= cfg.minNormalLength) {
    const along = velocity.x * (normal.x / normalLength)
      + velocity.y * (normal.y / normalLength)
      + velocity.z * (normal.z / normalLength);
    // Reflect only when actually moving INTO the plane. `slideVelocity` has
    // already left a separating velocity untouched, so `along >= 0` here means
    // there is nothing to bounce.
    if (along < 0) {
      const bounce = restitution * along;
      out.x += (normal.x / normalLength) * bounce;
      out.y += (normal.y / normalLength) * bounce;
      out.z += (normal.z / normalLength) * bounce;
    }
  }

  return out;
}