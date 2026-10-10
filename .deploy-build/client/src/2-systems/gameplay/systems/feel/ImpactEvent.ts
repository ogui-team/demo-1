/**
 * ImpactEvent — the single currency of the feel layer.
 *
 * WHY A DEDICATED RECORD INSTEAD OF gameBus
 * -----------------------------------------
 * Every feel system (hitstop, trauma shake, FOV impulse, audio ducking) needs the
 * same six numbers about the same instant. Routing that through the engine-wide
 * `gameBus` would mean every consumer allocates an object literal per hit, and
 * `EventBus.emit` itself spreads the listener bucket (`[...bucket]`) on every
 * call. At the rates this engine already targets — 25k birds, 4096 residents,
 * mass horde combat — that is a garbage generator on the hot path.
 *
 * So the record is pooled and reused. The bus fills a slot, hands out a BORROWED
 * reference, and reuses it on the next hit. Consumers must read what they need
 * during the callback and must not retain the reference. That constraint is
 * stated here because it is the one thing that makes the zero-allocation
 * property true, and it is invisible at the call site.
 *
 * DETERMINISM
 * -----------
 * `tick` and `sequence` are assigned by the bus from a caller-supplied tick
 * counter, never from a clock. Two runs that produce the same impacts in the
 * same order produce byte-identical feel state, which is what makes the
 * determinism/replay gates meaningful for this layer.
 */

/**
 * Plain `enum`, not `const enum`: the codebase convention is a plain enum
 * (`AnimationEffectStorage.DeathState`) and `isolatedModules` builds cannot
 * inline a const enum across files, so `const enum` would be a type error in
 * every consumer that does not read the source directly.
 */
export enum ImpactKind {
  Light = 0,
  Heavy = 1,
  Crit = 2,
  Finisher = 3,
}

export interface ImpactEvent {
  /** Simulation tick at which the impact was resolved. */
  tick: number;
  /** Monotonic sequence number, unique per published impact. */
  sequence: number;
  /** 0 = light, 1 = heavy, 2 = crit, 3 = finisher. */
  kind: number;

  attackerId: string;
  targetId: string;
  weaponId: string;

  attackerX: number;
  attackerY: number;
  attackerZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;

  damage: number;
  isCrit: boolean;
  isKill: boolean;
}

/** Impact kinds that carry enough weight to justify freezing the world. */
export function isHeavyImpact(kind: number): boolean {
  return kind >= ImpactKind.Heavy;
}

/**
 * The freeze length for an impact kind, in ticks.
 *
 * Light deliberately returns 0. In a horde, freezing on every chip hit is the
 * difference between "punchy" and "unplayable" — the screen would stutter
 * faster than the player can read it. The spec's 3–6 frame (50–100 ms) window
 * maps onto Heavy/Crit/Finisher.
 *
 * This mapping lives here, next to the taxonomy it interprets, rather than on
 * the kernel storage: `1-kernel` cannot depend on 2-systems, so the storage
 * takes a tick count and this decides what the count is.
 */
export function ticksForImpactKind(kind: number): number {
  switch (kind) {
    case ImpactKind.Finisher: return 6;
    case ImpactKind.Crit: return 5;
    case ImpactKind.Heavy: return 3;
    default: return 0;
  }
}

export function createPooledImpact(attackerId: string, targetId: string, weaponId: string): ImpactEvent {
  return {
    tick: 0,
    sequence: 0,
    kind: ImpactKind.Light,
    attackerId,
    targetId,
    weaponId,
    attackerX: 0,
    attackerY: 0,
    attackerZ: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    damage: 0,
    isCrit: false,
    isKill: false,
  };
}
