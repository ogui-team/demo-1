/**
 * PerPlayerPackSnapshotRouter — point 7 of `docs/SCALE_AUDIT_30_POINTS.md`.
 *
 * WHAT WAS WRONG
 * --------------
 * `GameSession._broadcastPackSnapshot` sent ONE payload to everybody:
 * `_broadcastAll({ type: 'FRONTIER_PACK_SNAPSHOT', snapshot: payload })`. Every
 * client received every mob of every zone, so the 72 m relevance sphere that
 * governs ordinary entities did not apply to the mob population at all. Two
 * players standing in different districts each paid for the whole world's mobs.
 *
 * WHY THIS IS NOT "FILTER THE ARRAY AND SEND IT"
 * ----------------------------------------------
 * Two pieces of state in `PackSnapshotSender` are per-*recipient*, and sharing
 * them across players is silently wrong in both directions:
 *
 *  1. **The health baseline.** `h` is only sent when a mob's health changed
 *     since the LAST SEND. With one shared baseline, a player who walks into
 *     range after that send receives a mob record with no `h` — and has never
 *     seen the mob at all. The client would draw it at whatever health it
 *     defaults to. Over-sending `h` is harmless; omitting it for a mob the
 *     recipient has never seen is not, so the baseline has to be per player.
 *
 *  2. **Membership.** A delta snapshot cannot express absence — that is not a
 *     field. The only thing that removes a mob on the client is
 *     `PackSnapshotInterpolator.reconcileMembership`, which runs on `full`
 *     alone. So the moment a mob enters or leaves ONE player's radius, that
 *     player's next payload must be full, or their mesh cache keeps the mob as
 *     a ghost walking to a position it no longer occupies. This is the same
 *     argument `GameSession._armFrontierPackZones` already makes about a zone
 *     change, applied per player.
 *
 * Both fall out of giving each recipient its own `PackSnapshotSender` and
 * remembering which indices that recipient was last sent.
 *
 * WHY A RADIUS AND NOT A ZONE MEMBERSHIP TEST
 * --------------------------------------------
 * A zone test would be cheaper, and it is the next step, but it is a bigger
 * behavioural change: zones are authored discs with a `populationCap`, and a
 * radius is the same shape of decision the entity path already makes. The
 * default radius is `FrontierPackPresenter.drawDistance` (120 m) so the filter
 * cannot remove a mob the client is able to draw — a mob that vanishes at the
 * filter edge and reappears at the draw edge pops. The saving comes from
 * excluding OTHER DISTRICTS, not from shaving the boundary.
 *
 * WHAT THIS DOES NOT FIX
 * ----------------------
 * The per-recipient filter now runs off a uniform grid rather than a linear scan, so its
 * cost is constant in mob count instead of linear — see `rebuildGrid`. What is still O(n)
 * in mob count is the binning itself, once per send, and the snapshot build itself, which
 * has to walk the mobs it is about to send. Those are the terms that grow with world
 * SIZE rather than with player count, and they are the next thing to attack past a few
 * hundred mobs.
 *
 * Also still per-recipient: one `PackSnapshotSender` and one index set each. That is
 * player-count linear, which is unavoidable — every player gets their own delta
 * baseline — but it means memory, not CPU, is the ceiling at high player counts.
 */

import type { PackHealthBaseline, PackSnapshotPayload } from './FrontierPackSnapshot';
import {
  DEFAULT_PACK_SNAPSHOT_HZ,
  PackSnapshotSender,
  estimateSnapshotBytes,
} from './FrontierPackSnapshot';
import type { FrontierPackMob } from './FrontierPackRuntime';

/**
 * Matches the client's `FrontierPackPresenter.drawDistance` default (120 m).
 *
 * Not the same MEASUREMENT as that constant, and the header must not claim
 * otherwise: the presenter measures 3-D distance from the CAMERA, this measures
 * 2-D XZ distance from the PLAYER. The number is deliberately the same so the
 * filter is not what makes a mob the client could have drawn disappear, but that
 * is an argument about magnitudes, not an equality that is enforced anywhere.
 * `FrontierPackPresenter` hardcodes its own `?? 120` default; no test couples
 * them, so lowering one and not the other would reintroduce pop-in silently.
 */
export const DEFAULT_PACK_AOI_RADIUS_METRES = 120;

/**
   * `PackSnapshotSender.maybeBuild` ignores this argument and substitutes its own
   * baseline, so this is a compile-time readonly rather than a frozen object —
   * `Object.freeze` on a Map would not stop `.set` anyway. Safe only because
   * `buildPackSnapshot` calls `.get` and nothing else on it.
   *
   * The unfiltered call site allocates a `new Map()` on every 60 Hz tick, not
   * 20 times a second: `maybeBuild` is reached before any cadence check. This
   * one is built once per module.
   */
const NO_PREVIOUS_HEALTH: ReadonlyMap<number, PackHealthBaseline> = new Map();

/** Where a recipient stands. Position only — the filter is a 2-D XZ sphere. */
export interface PackRecipient {
  readonly id: string;
  readonly x: number;
  readonly z: number;
}

export interface PackDelivery {
  readonly playerId: string;
  readonly snapshot: PackSnapshotPayload;
  readonly mobCount: number;
  readonly estimatedBytes: number;
  /**
   * Why this payload was full, or `null` for a plain delta. Reported so a
   * bandwidth measurement can be read against the number of full sends — a
   * player walking a boundary produces one full per crossing, and a router that
   * forces full every frame is indistinguishable from no router at all.
   */
  readonly forcedFullReason: 'membership' | 'global' | null;
}

export interface RoutePackSnapshotsOptions {
  readonly tick: number;
  readonly timestamp: number;
  readonly mobs: readonly FrontierPackMob[];
  readonly healthByIndex: ReadonlyMap<number, number>;
  readonly recipients: readonly PackRecipient[];
  /** Zone change, recycled slot, request. Applies to every recipient. */
  readonly forceFull?: boolean;
}

export interface PerPlayerPackSnapshotRouterOptions {
  readonly hz?: number;
  readonly radiusMetres?: number;
}

interface RecipientState {
  readonly sender: PackSnapshotSender;
  /** Indices in the last payload actually delivered to THIS recipient. */
  readonly lastSentIndices: Set<number>;
  /** Reused per frame; `length = 0` instead of a fresh array per recipient. */
  readonly relevant: FrontierPackMob[];
}

export class PerPlayerPackSnapshotRouter {
  private readonly states = new Map<string, RecipientState>();
  private readonly radiusMetres: number;
  private readonly hz: number | undefined;
  /** Reused per `route` call to detect recipients that went away. */
  private readonly liveRecipients = new Set<string>();
  /**
   * Mob positions binned by cell, rebuilt once per send.
   *
   * Two levels — `cellX -> cellZ -> mobs` — rather than one packed integer key, because a
   * packed key collides and a collision changes what a player can see. See
   * `rebuildGrid`. Reused across calls so the outer map is not reallocated; `clear()`
   * drops the columns.
   */
  private readonly grid = new Map<number, Map<number, FrontierPackMob[]>>();

  private sends = 0;
  private membershipForcedFulls = 0;
  private globalForcedFulls = 0;
  private deliveredMobRecords = 0;
  private withheldMobRecords = 0;
  private deliveredBytes = 0;

  constructor(options: PerPlayerPackSnapshotRouterOptions = {}) {
    this.hz = options.hz;
    this.radiusMetres = options.radiusMetres ?? DEFAULT_PACK_AOI_RADIUS_METRES;
  }

  /**
   * Build one payload per recipient. Recipients whose cadence gate skips this
   * frame get no delivery — the gate is per recipient, so two players who joined
   * at different moments settle at the same 20 Hz a tick or two apart rather than
   * sharing one phase. A global force is the exception: it bypasses the gate and
   * re-synchronises everyone onto one phase, which is intended.
   */
  route(options: RoutePackSnapshotsOptions): PackDelivery[] {
    const deliveries: PackDelivery[] = [];
    const radiusSq = this.radiusMetres * this.radiusMetres;
    this.liveRecipients.clear();
    for (const recipient of options.recipients) this.liveRecipients.add(recipient.id);

    // Pruned BEFORE the cadence gate, not after. A player who disconnects
    // during a frame the gate skips must still be forgotten here, or their
    // baseline outlives the connection and a reconnecting client receives deltas
    // for a population it has never seen. Anything that returns early has to do
    // this first.
    this.forgetDepartedRecipients();

    // Checked before the filter. `route` is called on the 60 Hz tick and only
    // every third call produces a payload, so filtering first would do the same
    // distance sweep three times for one send.
    //
    // A global force bypasses the gate entirely: it carries a fact about the
    // world — the zone set changed, a slot's generation was recycled — and a
    // recipient that is out of phase would otherwise keep a stale baseline
    // until its own next send, which the client cannot recover from on its own.
    if (options.forceFull !== true && !this.anyRecipientDue(options.timestamp, options.recipients)) {
      return deliveries;
    }

    // AFTER the gate, so the binning is paid at the send rate and not the tick rate.
    // Cell size equals the filter radius, which is what makes the 3x3 walk in
    // `collectRelevant` exact rather than an approximation.
    const cellSize = this.radiusMetres;
    this.rebuildGrid(options.mobs, cellSize);

    for (const recipient of options.recipients) {
      const state = this.stateFor(recipient.id);

      const relevant = this.collectRelevant(recipient.x, recipient.z, radiusSq, cellSize, state.relevant);

      // Compared against the last DELIVERED set, not the last computed one: a
      // cadence skip must not consume the comparison, or the next real send
      // would diff against a frame the client never saw and stay silent.
      const globalForce = options.forceFull === true;
      const membershipChanged = !sameIndexSet(state.lastSentIndices, relevant);
      const forceFull = globalForce || membershipChanged;

      const snapshot = globalForce
        ? state.sender.forceBuild({
            tick: options.tick,
            timestamp: options.timestamp,
            mobs: relevant,
            healthByIndex: options.healthByIndex,
            previousHealthByIndex: NO_PREVIOUS_HEALTH,
            forceFull,
          })
        : state.sender.maybeBuild({
            tick: options.tick,
            timestamp: options.timestamp,
            mobs: relevant,
            healthByIndex: options.healthByIndex,
            previousHealthByIndex: NO_PREVIOUS_HEALTH,
            forceFull,
          });
      if (!snapshot) continue;

      replaceIndexSet(state.lastSentIndices, relevant);

      const forcedFullReason = snapshot.full
        ? (membershipChanged && !globalForce ? 'membership' : 'global')
        : null;
      if (forcedFullReason === 'membership') this.membershipForcedFulls += 1;
      if (forcedFullReason === 'global') this.globalForcedFulls += 1;

      const estimatedBytes = estimateSnapshotBytes(snapshot);
      this.sends += 1;
      this.deliveredMobRecords += snapshot.mobs.length;
      // What the unfiltered broadcast would have carried to this recipient.
      this.withheldMobRecords += options.mobs.length - snapshot.mobs.length;
      this.deliveredBytes += estimatedBytes;

      deliveries.push({
        playerId: recipient.id,
        snapshot,
        mobCount: snapshot.mobs.length,
        estimatedBytes,
        forcedFullReason,
      });
    }

    return deliveries;
  }

  /**
   * Drop a departing player's baseline.
   *
   * Without this the map grows for the life of the session, and a player who
   * reconnects would inherit their previous baseline and receive deltas for a
   * mob population their fresh client has never seen.
   */
  forget(playerId: string): void {
    this.states.delete(playerId);
  }

  reset(): void {
    this.states.clear();
    this.liveRecipients.clear();
    this.sends = 0;
    this.membershipForcedFulls = 0;
    this.globalForcedFulls = 0;
    this.deliveredMobRecords = 0;
    this.withheldMobRecords = 0;
    this.deliveredBytes = 0;
  }

  /**
   * `deliveredRatio` is the mob RECORDS ratio, not a byte or frame count: it
   * compares records sent against the population a single unfiltered broadcast
   * would have carried to the same recipient at the same instant. It is blind to
   * the cost of a forced full, which is why `forcedFullReasons` is reported next
   * to it rather than folded in — a run can improve this ratio and still get more
   * expensive.
   */
  getDiagnostics(): Record<string, unknown> {
    const totalRecords = this.deliveredMobRecords + this.withheldMobRecords;
    return {
      radiusMetres: this.radiusMetres,
      trackedRecipients: this.states.size,
      sends: this.sends,
      snapshotHz: this.hz ?? DEFAULT_PACK_SNAPSHOT_HZ,
      membershipForcedFulls: this.membershipForcedFulls,
      globalForcedFulls: this.globalForcedFulls,
      deliveredMobRecords: this.deliveredMobRecords,
      withheldMobRecords: this.withheldMobRecords,
      deliveredRatio: totalRecords === 0 ? 1 : this.deliveredMobRecords / totalRecords,
      estimatedBytes: this.deliveredBytes,
    };
  }

  private stateFor(playerId: string): RecipientState {
    const existing = this.states.get(playerId);
    if (existing) return existing;
    const created: RecipientState = {
      sender: new PackSnapshotSender(this.hz),
      lastSentIndices: new Set<number>(),
      relevant: [],
    };
    this.states.set(playerId, created);
    return created;
  }

  /**
   * Is anybody due to send? An unknown recipient always is — it has no baseline
   * and needs a full snapshot to exist on the client at all.
   */
  private anyRecipientDue(now: number, recipients: readonly PackRecipient[]): boolean {
    for (const recipient of recipients) {
      const state = this.states.get(recipient.id);
      if (!state || state.sender.shouldSend(now)) return true;
    }
    return false;
  }

  /**
   * Drop every tracked recipient that is not in this call's list.
   *
   * Membership, not size: a disconnect and a join landing in the same tick leave
   * the two collections the same length with one different entry, and a size
   * comparison would skip the prune for exactly that tick. The cost is one pass
   * over a handful of ids.
   */
private forgetDepartedRecipients(): void {
    // Prune DURING iteration, not against a materialised key array. `[...keys()]`
    // allocated a player-count array on every call — and this runs on the 60 Hz tick,
    // before the cadence gate, so once per frame per recipient for a prune that almost
    // always removes nothing. `Map` iteration is safe to mutate: deleting the current
    // entry is specified, and deleting a not-yet-visited one is simply never visited.
    for (const playerId of this.states.keys()) {
      if (!this.liveRecipients.has(playerId)) this.states.delete(playerId);
    }
  }

/**
 * Bin every mob into its grid cell. O(mobs), once per send.
 *
 * THE POINT OF THE WHOLE GRID. The filter used to be, per recipient, a linear sweep of
 * every mob — so one frame cost `recipients x mobs` distance tests on the tick path.
 * At the current population that is nothing; it is also the single term that stops being
 * nothing at scale, and a frontier is supposed to grow. Binning turns the per-recipient
 * work into "look at the nine cells around the player", which is constant in mob count.
 *
 * TWO-LEVEL MAP, NOT A PACKED INTEGER KEY. The obvious optimisation is to fold
 * `(cellX, cellZ)` into one integer, and it was tried: `cellX * A ^ cellZ * B` with two
 * large primes. XOR is not injective — it discards the bit structure that made the
 * products distinct — and the collision showed up immediately as a player silently not
 * receiving mobs that a linear sweep would have sent them. Two map lookups cost more and
 * cannot be wrong. A collision here changes what a player can SEE, which is the one class
 * of bug that never reaches a stack trace.
 *
 * Built only after the cadence gate has passed, so it costs the 20 Hz send rate rather
 * than the 60 Hz tick rate.
 */
private rebuildGrid(mobs: readonly FrontierPackMob[], cellSize: number): void {
    this.grid.clear();
    const inverse = 1 / cellSize;
    for (const mob of mobs) {
      // `Math.floor` on the reciprocal rather than dividing per axis: one multiply, and
      // negative coordinates land correctly because Math.floor is not truncation.
      const cellX = Math.floor(mob.position.x * inverse);
      const cellZ = Math.floor(mob.position.z * inverse);
      let column = this.grid.get(cellX);
      if (column === undefined) {
        column = new Map<number, FrontierPackMob[]>();
        this.grid.set(cellX, column);
      }
      const bucket = column.get(cellZ);
      if (bucket === undefined) column.set(cellZ, [mob]);
      else bucket.push(mob);
    }
  }

  /**
   * Collect the mobs within `radiusSq` of a recipient into `out`.
   *
   * Walks the 3x3 cell neighbourhood, which is exact because the cell size EQUALS the
   * filter radius: no point within the radius can be more than one cell away in either
   * axis, so the true neighbourhood is always contained in those nine cells. A mob just
   * outside the radius is picked up by the distance test and discarded — the grid bounds
   * the work, it does not decide membership.
   */
  private collectRelevant(
    x: number,
    z: number,
    radiusSq: number,
    cellSize: number,
    out: FrontierPackMob[],
  ): FrontierPackMob[] {
    out.length = 0;
    const inverse = 1 / cellSize;
    const centreX = Math.floor(x * inverse);
    const centreZ = Math.floor(z * inverse);
    for (let dx = -1; dx <= 1; dx += 1) {
      const column = this.grid.get(centreX + dx);
      if (column === undefined) continue;
      for (let dz = -1; dz <= 1; dz += 1) {
        const bucket = column.get(centreZ + dz);
        if (bucket === undefined) continue;
        for (const mob of bucket) {
          const ddx = mob.position.x - x;
          const ddz = mob.position.z - z;
          if (ddx * ddx + ddz * ddz <= radiusSq) out.push(mob);
        }
      }
    }
    return out;
  }
}

/** Same members, regardless of order — the mobs arrive in SoA slot order. */
function sameIndexSet(indices: ReadonlySet<number>, mobs: readonly FrontierPackMob[]): boolean {
  if (indices.size !== mobs.length) return false;
  for (const mob of mobs) {
    if (!indices.has(mob.index)) return false;
  }
  return true;
}

function replaceIndexSet(indices: Set<number>, mobs: readonly FrontierPackMob[]): void {
  indices.clear();
  for (const mob of mobs) indices.add(mob.index);
}