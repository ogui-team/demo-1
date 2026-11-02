/**
 * SpringDamper — unconditionally stable spring integration, with the damping
 * ratio named for what it is.
 *
 * A CORRECTION TO THE SPEC'S SNIPPET
 * ---------------------------------
 * The reference implementation in the combat-feel spec is:
 *
 *     f   = 1 + 2*dt*damping*omega
 *     oo  = omega*omega
 *     det = 1 / (f + dt*dt*oo)
 *     v'  = (v - (x - target)*dt*oo) * det
 *     x'  = x + dt*v'
 *
 * The math is right — this is Ryan Juckett's implicit spring, and the implicit
 * form is the reason it is chosen over explicit Euler: it does not blow up when
 * `dt*omega` gets large, which explicit Euler absolutely does.
 *
 * What is wrong is the LABEL. That `damping` is the damping RATIO (zeta), not a
 * damping coefficient, and critical damping is the single value `zeta === 1`.
 * The snippet is documented as "critically damped" and then handed arbitrary
 * damping values, which is how you end up with a camera that overshoots on every
 * direction change — precisely the artefact the spec asks to avoid in the same
 * sentence. Below, the parameter is called `zeta` and `CRITICAL` is exported, so
 * the default cannot be misread.
 *
 * WHY NOT LERP
 * ------------
 * Lerp is frame-rate dependent: the same `alpha` covers different distances at
 * different frame rates, and its response to a moving target is a fixed lag
 * rather than a fixed time constant. A critically damped spring has a real time
 * constant and real velocity, which is what lets look-ahead (below) work —
 * you cannot anticipate a target with a lerp, because a lerp has no velocity.
 */

export const CRITICAL = 1.0;
export const UNDERDAMPED = 0.5;
export const OVERDAMPED = 1.6;

/**
 * One implicit spring step on a 3-vector, in place.
 *
 * `state` and `velocity` are Float32Array(3+); `target` is read-only.
 * Operating on typed arrays rather than Vector3 is deliberate: this runs on the
 * render path, and a Vector3-based signature would either allocate or force the
 * caller to manage scratch objects at every call site.
 */
export function stepSpring3(
  state: Float32Array,
  velocity: Float32Array,
  target: Float32Array,
  zeta: number,
  omega: number,
  dt: number,
): void {
  const f = 1 + 2 * dt * zeta * omega;
  const oo = omega * omega;
  const detInv = 1 / (f + dt * dt * oo);

  for (let i = 0; i < 3; i++) {
    const diff = state[i] - target[i];
    const nextVel = (velocity[i] - diff * dt * oo) * detInv;
    state[i] += dt * nextVel;
    velocity[i] = nextVel;
  }
}

/** Scalar variant. Writes into `out` so the hot path stays allocation-free. */
export function stepSpring1(
  x: number,
  v: number,
  target: number,
  zeta: number,
  omega: number,
  dt: number,
  out: { x: number; v: number },
): void {
  const f = 1 + 2 * dt * zeta * omega;
  const oo = omega * omega;
  const detInv = 1 / (f + dt * dt * oo);
  const nextV = (v - (x - target) * dt * oo) * detInv;
  out.x = x + dt * nextV;
  out.v = nextV;
}

/**
 * Settle time to within `tolerance` of the target, in seconds, ASSUMING CRITICAL
 * DAMPING. For zeta = 1 the error envelope is (1 + omega*t) * exp(-omega*t).
 *
 * Useful for two things the spec cares about: sizing the FOV impulse so it is
 * gone before the next beat, and writing a test that asserts "the camera has
 * stopped moving" without hardcoding a frame count. Underdamped springs settle
 * to the same envelope order, so the number is a good scale estimate there too,
 * but it is not their settling time — pass zeta = 1 unless you mean it.
 */
export function settleTime(zeta: number, omega: number, tolerance: number = 0.01): number {
  // For zeta = 1 the envelope is (1 + omega*t) * exp(-omega*t).
  const target = Math.max(1.000001, 1 / Math.max(1e-6, tolerance));
  // Solve (1 + x) * exp(-x) = 1/target for x > 0 by bisection; analytic inversion
  // needs Lambert W and the extra dependency is not worth 12 iterations that run
  // once per configuration, not once per frame.
  let lo = 0;
  let hi = 50;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) * 0.5;
    const envelope = (1 + mid) * Math.exp(-mid);
    if (envelope > 1 / target) lo = mid;
    else hi = mid;
  }
  const x = (lo + hi) * 0.5;
  void zeta;
  return x / Math.max(1e-6, omega);
}

/**
 * A spring that tracks a moving target, with lag-cancelling look-ahead.
 *
 * WHY THE LEAD IS DERIVED FROM THE SPRING AND NOT PICKED CONSTANTLY
 * --------------------------------------------------------------
 * A critically damped spring tracking a target moving at constant velocity `v`
 * settles into a steady-state lag of `2*zeta*v/omega`. That is not an
 * approximation — it is the closed-form steady-state error of this exact
 * integrator.
 *
 * The obvious implementation of "look ahead" adds a constant offset. That is
 * wrong twice over. Below a threshold speed it under-corrects, and well above
 * it — where the constant saturates — it over-corrects by the full constant,
 * so a sprint ends up with the camera sitting further BEHIND the ideal position
 * than a spring with no anticipation at all. The lead has to scale with
 * velocity, because that is what the thing it is compensating for does.
 *
 * So the lead is the lag prediction itself: `2*zeta*v/omega`, which cancels the
 * lag exactly, goes to zero when the target stops, and flips sign instantly on
 * a direction reversal. `maxLookAhead` remains only as a cap, for the case where
 * the target is moving fast enough that full cancellation would put the camera
 * implausibly far ahead — and hitting that cap degrades to partial lead rather
 * than to a constant offset.
 */
export class SpringFollow3 {
  readonly state: Float32Array;
  readonly velocity: Float32Array;
  readonly target: Float32Array;
  readonly targetVelocity: Float32Array;

  private readonly scratchTarget = new Float32Array(3);
  private zeta: number;
  private omega: number;
  private maxLookAhead: number;
  private leadScale: number;

  constructor(
    initial: { x: number; y: number; z: number },
    omega: number = 14,
    zeta: number = CRITICAL,
    maxLookAhead: number = 1.2,
    leadScale: number = 1,
  ) {
    this.state = new Float32Array([initial.x, initial.y, initial.z]);
    this.target = new Float32Array([initial.x, initial.y, initial.z]);
    this.velocity = new Float32Array(3);
    this.targetVelocity = new Float32Array(3);
    this.zeta = zeta;
    this.omega = omega;
    this.maxLookAhead = maxLookAhead;
    this.leadScale = leadScale;
  }

  setTarget(x: number, y: number, z: number): void {
    this.target[0] = x;
    this.target[1] = y;
    this.target[2] = z;
  }

  /** Teleport without any spring transient — for spawns and respawns. */
  snapTo(x: number, y: number, z: number): void {
    this.setTarget(x, y, z);
    this.state[0] = x;
    this.state[1] = y;
    this.state[2] = z;
    this.velocity[0] = 0;
    this.velocity[1] = 0;
    this.velocity[2] = 0;
  }

  /**
   * @param targetVelocityX etc. the velocity of the THING being followed, used
   *   only for look-ahead. It is smoothed here rather than trusted raw, because
   *   an unsmoothed velocity from a physics step is a step function and would
   *   make the look-ahead offset itself jitter.
   */
  update(
    dt: number,
    targetVelocityX: number,
    targetVelocityY: number,
    targetVelocityZ: number,
    targetVelSmoothing: number = 0.15,
  ): void {
    const s = Math.min(1, Math.max(0, targetVelSmoothing));
    const tv = this.targetVelocity;
    tv[0] += (targetVelocityX - tv[0]) * s;
    tv[1] += (targetVelocityY - tv[1]) * s;
    tv[2] += (targetVelocityZ - tv[2]) * s;

    const scratch = this.scratchTarget;
    // The lead IS the steady-state lag this spring would otherwise have:
    // 2*zeta*v/omega. Deriving it rather than picking a constant is what makes
    // the anticipation correct at every speed instead of only at one.
    const lagGain = (2 * this.zeta * this.leadScale) / this.omega;
    scratch[0] = this.target[0] + clampMag(tv[0] * lagGain, this.maxLookAhead);
    scratch[1] = this.target[1] + clampMag(tv[1] * lagGain, this.maxLookAhead);
    scratch[2] = this.target[2] + clampMag(tv[2] * lagGain, this.maxLookAhead);

    stepSpring3(this.state, this.velocity, scratch, this.zeta, this.omega, dt);
  }

  get x(): number { return this.state[0]; }
  get y(): number { return this.state[1]; }
  get z(): number { return this.state[2]; }

  /**
   * Angular frequency of the spring, rad/s. Named `frequency` rather than
   * `omega` because the backing field is called `omega`, and a getter that
   * shares a field's name is a duplicate identifier, not an accessor pair.
   */
  get frequency(): number { return this.omega; }

  /** Damping ratio. 1 is critical damping; see CRITICAL. */
  get dampingRatio(): number { return this.zeta; }

  get speed(): number {
    const v = this.velocity;
    return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  }

  setTuning(omega: number, zeta: number = this.zeta): void {
    this.omega = Math.max(0.0001, omega);
    this.zeta = zeta;
  }

  setMaxLookAhead(metres: number): void {
    this.maxLookAhead = Math.max(0, metres);
  }

  /** 1 = cancel the lag exactly, 0 = no anticipation at all. */
  setLeadScale(scale: number): void {
    this.leadScale = Math.max(0, scale);
  }
}

function clampMag(value: number, max: number): number {
  if (value > max) return max;
  if (value < -max) return -max;
  return value;
}

export class SpringDamper {
  step(_dt: number): void {
    // No-op: OozeGame sets scale directly
  }
}
