/**
 * FrontierPackSnapshot — the wire format and cadence for the mob population.
 *
 * WHY A SEPARATE CHANNEL AND NOT THE EXISTING SNAPSHOT
 * ---------------------------------------------------
 * `SnapshotBroadcast` is entity-shaped and relevance-filtered by a 72 m radius
 * around players. Mobs are a *population*, not a set of entities, and three
 * properties of that population do not fit the existing shape:
 *
 *  1. It is a variable-length list, and sending it as entities would make every
 *     mob look like a world object with its own replication history. The mob
 *     list is rebuilt from the pack every tick, so delta-coding it against
 *     per-entity previous state is the wrong shape entirely.
 *  2. A State bitmask is 8x cheaper than a string enum for the same field, and
 *     the mob's state is the single most-replicated piece of its data.
 *  3. HP and state only need sending on change. Position always changes, so it
 *     is always sent; the rest is gated per mob. That is where the bandwidth
 *     saving actually is, and it is why the format separates "always" from
 *     "on change" rather than sending one uniform record.
 *
 * CADENCE, AND WHY IT IS A NUMBER AND NOT A CONSTANT
 * ---------------------------------------------------
 * 20 Hz is the plan's figure, inherited from a document that explicitly marks
 * it [U] — unverified. It is exposed as a parameter and reported in the
 * diagnostics rather than buried, because the plan's open question 1 is exactly
 * this number and a measurement is the only honest answer. At 60 Hz server
 * ticks, 20 Hz means three identical frames are suppressed between sends; a mob
 * interpolating across a 50 ms gap with a lerp is smooth, and one interpolating
 * with no buffer is not.
 */

import {
  DEFAULT_PACK_SNAPSHOT_HZ,
  MAX_FRONTIER_PACK_ACTORS,
  PackStateBits,
  encodePackState,
  type PackMobSnapshot,
  type PackSnapshotPayload,
} from '@shared/contracts';
import { type FrontierPackMob } from './FrontierPackRuntime';

export { DEFAULT_PACK_SNAPSHOT_HZ, PackStateBits };
export type { PackMobSnapshot, PackSnapshotPayload };

export interface BuildPackSnapshotOptions {
  tick: number;
  timestamp: number;
  mobs: readonly FrontierPackMob[];
  /** Health by mob index, for the dirty-gated field. */
  healthByIndex: ReadonlyMap<number, number>;
  /**
   * Last snapshot's health, to decide whether a mob is dirty.
   *
   * Keyed by index AND generation, because the index is recycled: without the
   * generation a slot's new occupant would inherit the previous occupant's
   * health baseline and its first snapshot would arrive un-dirtyed, leaving the
   * client drawing the previous mob's HP on a mob the server never damaged.
   */
  previousHealthByIndex: ReadonlyMap<number, PackHealthBaseline>;
  /**
   * Force a full snapshot. Set on the first send, after a zone change, and on
   * request — not on a timer, because a periodic full is bandwidth spent on a
   * state nobody changed.
   */
  forceFull?: boolean;
}

/** A mob's last-sent HP, valid only for one specific generation of its slot. */
export interface PackHealthBaseline {
  generation: number;
  health: number;
}

/**
 * Build one snapshot, sending HP only where it changed.
 *
 * The `Dirty` bit is the whole bandwidth story: a mob at rest in a zone sends
 * 5 numbers and a bit, and only pays for the HP field when something actually
 * hit it. The alternative — HP on every record for every mob, every frame — is
 * the difference between a pack that scales and one that does not.
 */
export function buildPackSnapshot(options: BuildPackSnapshotOptions): PackSnapshotPayload {
  const mobs: PackMobSnapshot[] = [];
  const full = options.forceFull === true;

  for (const mob of options.mobs) {
    if (mob.index >= MAX_FRONTIER_PACK_ACTORS) continue;

    const health = options.healthByIndex.get(mob.index) ?? mob.health;
    // A slot is recycled, so a baseline only describes this mob if the
    // generations agree. Without the check a new mob would inherit the previous
    // occupant's HP and its first snapshot would omit the field, leaving the
    // client drawing a mob the server never damaged.
    const baseline = options.previousHealthByIndex.get(mob.index);
    const sameOccupant = baseline !== undefined && baseline.generation === mob.generation;
    const previous = sameOccupant ? baseline.health : undefined;
    const healthChanged = full || previous === undefined || Math.abs(previous - health) > 0.0001;

    const record: PackMobSnapshot = {
      i: mob.index,
      g: mob.generation,
      a: mob.archetypeId,
      x: round(mob.position.x),
      y: round(mob.position.y),
      z: round(mob.position.z),
      r: round(mob.rotation.y),
      s: encodePackState(mob.state) | (healthChanged ? PackStateBits.Dirty : 0),
    };
    if (healthChanged) record.h = round(health);
    // The level changes hands with the OCCUPANT rather than with the mob's
    // health, so it is gated on "does this record introduce the slot's current
    // occupant", not on the dirty bit. `!sameOccupant` covers both the mob the
    // client has never seen and a recycled slot; `full` covers a payload the
    // client is rebuilding from scratch, where no baseline describes anything.
    if (!sameOccupant || full) record.lv = mob.level;
    mobs.push(record);
  }

  return { tick: options.tick, timestamp: options.timestamp, mobs, full };
}

/**
 * Three decimals — about a millimetre.
 *
 * Enough that two clients rendering the same snapshot agree to within a pixel
 * at any sane camera distance, and coarse enough that the JSON is materially
 * smaller. Full float precision would cost roughly 40% more bytes for a
 * difference nobody can see.
 */
function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface PackSnapshotDiagnostics {
  sent: number;
  skipped: number;
  lastMobCount: number;
  lastBytes: number;
  averageBytes: number;
  peakBytes: number;
  /** Mobs sent with a health field, i.e. mobs that actually changed. */
  lastDirtyCount: number;
  totalDirtyRatio: number;
}

export function createInitialPackSnapshotDiagnostics(): PackSnapshotDiagnostics {
  return {
    sent: 0,
    skipped: 0,
    lastMobCount: 0,
    lastBytes: 0,
    averageBytes: 0,
    peakBytes: 0,
    lastDirtyCount: 0,
    totalDirtyRatio: 0,
  };
}

/**
 * The cadence gate.
 *
 * Separate from the builder because the two answer different questions: "what
 * does a snapshot contain" and "is it time to send one". Keeping them apart is
 * what lets a test drive the builder at 60 Hz and the sender at 20 Hz without
 * either knowing about the other.
 */
export class PackSnapshotSender {
  private readonly hz: number;
  private readonly minIntervalMs: number;
  private lastSentAt = 0;
  private readonly healthBaselineByIndex = new Map<number, PackHealthBaseline>();
  private diagnostics = createInitialPackSnapshotDiagnostics();

  constructor(hz: number = DEFAULT_PACK_SNAPSHOT_HZ) {
    this.hz = Math.max(1, hz);
    this.minIntervalMs = 1000 / this.hz;
  }

  /** Is it time to send? */
  shouldSend(now: number): boolean {
    return now - this.lastSentAt >= this.minIntervalMs;
  }

  /**
   * Build and account for one snapshot, if the cadence allows it.
   *
   * Returns null on a skipped frame — which is the common case, and the reason
   * `skipped` is counted rather than treated as an error. A sender that
   * reported an error every suppressed frame would bury the real failures.
   */
  maybeBuild(options: BuildPackSnapshotOptions): PackSnapshotPayload | null {
    if (!this.shouldSend(options.timestamp)) {
      this.diagnostics.skipped += 1;
      return null;
    }
    return this.buildAndAccount(options);
  }

  /**
   * Build and account for one snapshot regardless of the cadence.
   *
   * For a world-wide event every recipient has to hear about on the same tick —
   * a zone change, or a slot whose generation was recycled. A per-recipient
   * cadence cannot express that: with one shared sender everybody is in lockstep
   * and everybody sees the event, but once each player owns a sender, two
   * recipients joined at different moments are out of phase, and one of them
   * would carry on with a stale baseline until its next scheduled send. The
   * client cannot recover from that on its own — membership only reconciles on
   * a full snapshot, and a delta carrying a bumped generation is dropped
   * against a mob the client is still holding.
   */
  forceBuild(options: BuildPackSnapshotOptions): PackSnapshotPayload {
    return this.buildAndAccount(options);
  }

  private buildAndAccount(options: BuildPackSnapshotOptions): PackSnapshotPayload {
    const payload = buildPackSnapshot({
      ...options,
      previousHealthByIndex: this.healthBaselineByIndex,
    });

    // Update the baseline only after a successful build, so a skipped frame
    // does not reset the delta reference and cause a spurious dirty flag on
    // the next send. The generation rides along so a recycled slot never
    // reads its previous occupant's baseline.
    for (const record of payload.mobs) {
      if (record.h !== undefined) {
        this.healthBaselineByIndex.set(record.i, { generation: record.g, health: record.h });
      }
    }

    this.lastSentAt = options.timestamp;

    let dirtyCount = 0;
    for (const record of payload.mobs) {
      if (record.h !== undefined) dirtyCount += 1;
    }
    const bytes = estimateSnapshotBytes(payload);
    this.diagnostics.sent += 1;
    this.diagnostics.lastMobCount = payload.mobs.length;
    this.diagnostics.lastDirtyCount = dirtyCount;
    this.diagnostics.lastBytes = bytes;
    this.diagnostics.averageBytes = this.diagnostics.averageBytes === 0
      ? bytes
      : (this.diagnostics.averageBytes * (this.diagnostics.sent - 1) + bytes) / this.diagnostics.sent;
    this.diagnostics.peakBytes = Math.max(this.diagnostics.peakBytes, bytes);
    this.diagnostics.totalDirtyRatio = this.diagnostics.lastMobCount === 0
      ? 0
      : dirtyCount / this.diagnostics.lastMobCount;

    return payload;
  }

  /**
   * The answer to the plan's open question 1, stated as a number.
   *
   * `dirtyRatio` is the one to watch: if almost every mob is dirty every
   * snapshot, the HP gating is not buying anything and the 20 Hz figure needs
   * revisiting. If it is near zero, the cadence is affordable at this
   * population and can be lowered.
   */
  getDiagnostics(): Record<string, unknown> {
    return {
      ...this.diagnostics,
      snapshotHz: this.hz,
      minIntervalMs: Math.round(this.minIntervalMs * 100) / 100,
      bytesPerSecond: Math.round(this.diagnostics.averageBytes * this.hz),
    };
  }

  reset(): void {
    this.healthBaselineByIndex.clear();
    this.lastSentAt = 0;
    this.diagnostics = createInitialPackSnapshotDiagnostics();
  }
}

/**
 * A rough byte count, for budgeting.
 *
 * Deliberately an estimate rather than a real `JSON.stringify().length`: the
 * point is a number for capacity planning, and a real serialisation per
 * snapshot on the hot path would be the exact cost this file exists to avoid.
 * Overestimates slightly, which is the safe direction for a bandwidth budget.
 */
export function estimateSnapshotBytes(payload: PackSnapshotPayload): number {
  let bytes = 64; // envelope: type, tick, timestamp, full
  for (const mob of payload.mobs) {
    // slot + generation + archetype + 4 numbers + bitmask, plus JSON punctuation.
    bytes += 16 + mob.a.length + 4 * 9 + 6 + 8;
    if (mob.h !== undefined) bytes += 10;
  }
  return bytes;
}
