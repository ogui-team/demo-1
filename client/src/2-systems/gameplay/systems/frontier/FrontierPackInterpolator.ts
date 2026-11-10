/**
 * FrontierPackInterpolator — turns 20 Hz server snapshots into smooth 144 Hz
 * client motion.
 *
 * WHY THIS LIVES ON THE CLIENT AND NOT IN shared-contracts
 * ---------------------------------------------------------
 * A shared module is a file the client can edit, and the client editing the
 * server's view of where a mob is would be a cheats menu. But this file is not
 * the server's view of anything — it is *this client's* belief about its own
 * screen, and a client that lied to itself about its own interpolation would
 * gain nothing, because the server never reads a position it did not send.
 *
 * So the *wire format* is shared (`@shared/contracts`), the *send* side is
 * server-only (`PackSnapshotSender`), and the *receive* side is client-only
 * (this file). Nothing in here imports the server, and nothing in the server
 * imports this.
 *
 * WHY A BUFFER AND NOT "USE THE LAST SNAPSHOT"
 * --------------------------------------------
 * A client rendering at 144 fps from 20 Hz snapshots has seven client frames
 * per server frame. If it uses the newest snapshot, the mob visibly steps seven
 * times, then holds still for six — a stutter that reads as broken movement. A
 * buffer with a fixed delay smooths that completely at the cost of one snapshot
 * of latency, which for a mob is invisible.
 *
 * The delay is one interval, not two. Two intervals is smoother still and costs
 * 50 ms of extra age; for something a player fights at melee range, one is the
 * better trade and the reason `RENDER_DELAY_INTERVALS` is 1 and not 2.
 */

import {
  DEFAULT_PACK_SNAPSHOT_HZ,
  decodePackState,
  type PackMobSnapshot,
  type PackMobState,
  type PackSnapshotPayload,
} from '@shared/contracts';

export type { PackMobSnapshot, PackSnapshotPayload };
export { DEFAULT_PACK_SNAPSHOT_HZ };

export interface InterpolatedMob {
  /**
   * The SoA slot. NOT an identity — slots are recycled when a mob dies. Always
   * read together with `generation`.
   */
  index: number;
  /**
   * Generation the server reported for this mob in slot `index`. A different
   * generation means a different mob that happens to occupy the same slot.
   */
  generation: number;
  archetypeId: string;
  position: { x: number; y: number; z: number };
  yaw: number;
  state: PackMobState;
  health: number;
  /**
   * The mob's level, for the health-bar readout.
   *
   * Optional and carried forward per occupant, because `lv` travels only when
   * the slot changes hands. `0` means "the server has not told us", which the
   * overlay renders as no number at all rather than as a level-0 mob.
   */
  level?: number;
  /** True while the mob is between two server frames rather than on one. */
  extrapolating: boolean;
}

/** Render one interval behind the newest frame. See the header comment. */
export const RENDER_DELAY_INTERVALS = 1;

/** The buffer holds two render intervals plus slack, and no more. */
const MAX_BUFFERED_SNAPSHOTS = 4;

/** Extrapolation is capped so a stale heading cannot compound forever. */
const MAX_EXTRAPOLATION_INTERVALS = 3;

export class PackSnapshotInterpolator {
  /** Ordered oldest to newest. */
  private readonly buffer: PackSnapshotPayload[] = [];
  private readonly snapshotIntervalMs: number;
  private readonly liveByIndex = new Map<number, InterpolatedMob>();
  /** Scratch output for `sample()` — reused every frame to avoid per-frame array/object churn. */
  private readonly sampleOut: InterpolatedMob[] = [];
  /** Scratch lookup for `lerpPair()` — avoids allocating a Map per interpolated frame. */
  private readonly olderByIndexScratch = new Map<number, PackSnapshotPayload['mobs'][number]>();
  private lastRenderAt = 0;

  constructor(snapshotHz: number = DEFAULT_PACK_SNAPSHOT_HZ) {
    this.snapshotIntervalMs = 1000 / Math.max(1, snapshotHz);
  }

  /**
   * The level to draw for `record`: its own if it sent one, else the level last
   * seen for the SAME occupant of the slot.
   *
   * This is the carry-forward `h` already needed, and it is the same trap: a
   * field the server is allowed to omit must not read as "no value" downstream,
   * or every interpolated frame of every mob loses its number and the readout
   * blinks. The generation check is what stops a recycled slot from inheriting
   * its predecessor's level.
   *
   * `0` is "unknown" and not "level zero"; there is no level-0 district.
   */
  private resolveLevel(
    record: PackSnapshotPayload['mobs'][number],
    previous?: PackSnapshotPayload['mobs'][number],
  ): number {
    if (record.lv !== undefined) return record.lv;
    const known = this.liveByIndex.get(record.i);
    if (known !== undefined && known.generation === record.g && known.level !== undefined) {
      return known.level;
    }
    if (previous !== undefined && previous.g === record.g && previous.lv !== undefined) {
      return previous.lv;
    }
    return 0;
  }

  /**
   * Add a snapshot.
   *
   * A snapshot older than the newest buffered one is dropped rather than
   * inserted: packets can arrive out of order over a real socket, and inserting
   * a late frame would make the render position jump backwards for one frame.
   */
  push(payload: PackSnapshotPayload): void {
    const newest = this.buffer[this.buffer.length - 1];
    if (newest && payload.tick < newest.tick) return;

    this.buffer.push(payload);
    while (this.buffer.length > MAX_BUFFERED_SNAPSHOTS) this.buffer.shift();

    if (payload.full) this.reconcileMembership(payload);
  }

  /**
   * Replace the live set from a full snapshot.
   *
   * The only way a mob appears or disappears. A delta snapshot cannot express
   * either - absence is not a field - so without this a mob killed on the server
   * stays on the client forever, walking to a position it no longer occupies,
   * and a mob that has already been received is not counted as alive until the
   * first render sample happens to run.
   *
   * Keyed by slot AND generation, because a full snapshot is authoritative about
   * who is alive: a slot whose generation moved on is a different mob, and the
   * entry for the previous one is gone even though the slot number still
   * appears in the payload.
   */
  private reconcileMembership(payload: PackSnapshotPayload): void {
    const seen = new Map<number, number>();
    for (const record of payload.mobs) seen.set(record.i, record.g);
    for (const [index, live] of [...this.liveByIndex.entries()]) {
      if (seen.get(index) !== live.generation) this.liveByIndex.delete(index);
    }

    // Admit as well as prune. Membership is a property of the SNAPSHOT, not of
    // the last frame that happened to be sampled: waiting for a sample meant
    // `getLiveCount()` reported zero mobs for a client that had just been told
    // about a full pack, and anything that decides "does this mob still exist"
    // from that count was reading an empty set.
    for (const record of payload.mobs) {
      const known = this.liveByIndex.get(record.i);
      // Health carries forward only for the SAME occupant of the slot.
      const carriedHealth = known !== undefined && known.generation === record.g ? known.health : 0;
      this.liveByIndex.set(record.i, {
        index: record.i,
        generation: record.g,
        archetypeId: record.a,
        position: { x: record.x, y: record.y, z: record.z },
        yaw: record.r,
        state: decodePackState(record.s),
        health: record.h ?? carriedHealth,
        level: this.resolveLevel(record),
        extrapolating: false,
      });
    }
  }

  /**
   * Sample the buffer for a render time.
   *
   * `now` is the client's clock, compared against the snapshot timestamps.
   * When the client is ahead of the newest buffered frame - a dropped packet, a
   * stall, a tab that was backgrounded - it EXTRAPOLATES from the last known
   * position rather than freezing. Freezing is the honest default and it looks
   * like a server hitch; extrapolating a few hundred milliseconds looks like a
   * mob that kept walking, which is what actually happened.
   */
  sample(now: number, snapshotIntervalMs = this.snapshotIntervalMs): InterpolatedMob[] {
    if (this.buffer.length === 0) return [];

    const renderTime = now - snapshotIntervalMs * RENDER_DELAY_INTERVALS;
    const oldest = this.buffer[0];
    const newest = this.buffer[this.buffer.length - 1];

    if (renderTime <= oldest.timestamp) {
      this.lastRenderAt = renderTime;
      return this.project(oldest, 0);
    }

    if (renderTime >= newest.timestamp) {
      // Beyond three intervals the mob's path is a guess compounding a guess,
      // and a mob sliding across the map on a stale heading looks worse than a
      // mob that briefly stops.
      const aheadMs = Math.min(
        renderTime - newest.timestamp,
        snapshotIntervalMs * MAX_EXTRAPOLATION_INTERVALS,
      );
      this.lastRenderAt = renderTime;
      return this.project(newest, aheadMs);
    }

    // Between two frames: find the bracketing pair and lerp.
    for (let index = this.buffer.length - 1; index > 0; index -= 1) {
      const newer = this.buffer[index];
      const older = this.buffer[index - 1];
      if (renderTime < older.timestamp || renderTime > newer.timestamp) continue;
      const span = newer.timestamp - older.timestamp;
      const t = span <= 0 ? 1 : (renderTime - older.timestamp) / span;
      this.lastRenderAt = renderTime;
      return this.lerpPair(older, newer, t);
    }

    this.lastRenderAt = renderTime;
    return this.project(newest, 0);
  }

  private project(snapshot: PackSnapshotPayload, aheadMs: number): InterpolatedMob[] {
    const out = this.sampleOut;
    out.length = 0;
    for (const record of snapshot.mobs) {
      const known = this.liveByIndex.get(record.i);
      // Only a record for the SAME occupant of this slot may inherit the HP we
      // last knew. A recycled slot's new mob would otherwise be drawn with the
      // previous mob's health until something happened to damage it.
      const carriedHealth = known !== undefined && known.generation === record.g ? known.health : 0;
      const level = this.resolveLevel(record);
      const state = decodePackState(record.s);
      const health = record.h ?? carriedHealth;

      let live = this.liveByIndex.get(record.i);
      if (!live) {
        live = {
          index: record.i,
          generation: record.g,
          archetypeId: record.a,
          position: { x: record.x, y: record.y, z: record.z },
          yaw: record.r,
          state,
          health,
          level,
          extrapolating: aheadMs > 0,
        };
        this.liveByIndex.set(record.i, live);
      } else {
        live.index = record.i;
        live.generation = record.g;
        live.archetypeId = record.a;
        live.position.x = record.x;
        live.position.y = record.y;
        live.position.z = record.z;
        live.yaw = record.r;
        live.state = state;
        live.health = health;
        live.level = level;
        live.extrapolating = aheadMs > 0;
      }
      out.push(live);
    }
    return out;
  }

  private lerpPair(
    older: PackSnapshotPayload,
    newer: PackSnapshotPayload,
    t: number,
  ): InterpolatedMob[] {
    const olderByIndex = this.olderByIndexScratch;
    olderByIndex.clear();
    for (let i = 0; i < older.mobs.length; i += 1) {
      const rec = older.mobs[i];
      olderByIndex.set(rec.i, rec);
    }
    const out = this.sampleOut;
    out.length = 0;

    for (const record of newer.mobs) {
      const previous = olderByIndex.get(record.i);
      // A record in the older frame only describes this mob if the generation
      // matches. When it does not, the slot was recycled between the two frames
      // and the two records describe different mobs — lerping between them
      // would send a corpse sliding to the corpse's replacement's spawn point.
      if (!previous || previous.g !== record.g) {
        // A mob that appeared in the newer frame has no previous position. Draw
        // it where the server says it is rather than lerping from the origin -
        // lerping from (0,0,0) would send every new mob sliding in from the
        // world origin, which is a genuinely memorable bug if you see it once.
        const level = this.resolveLevel(record);
        const state = decodePackState(record.s);
        const health = record.h ?? 0;
        let live = this.liveByIndex.get(record.i);
        if (!live) {
          live = {
            index: record.i, generation: record.g, archetypeId: record.a,
            position: { x: record.x, y: record.y, z: record.z },
            yaw: record.r, state, health, level, extrapolating: false,
          };
          this.liveByIndex.set(record.i, live);
        } else {
          live.index = record.i; live.generation = record.g; live.archetypeId = record.a;
          live.position.x = record.x; live.position.y = record.y; live.position.z = record.z;
          live.yaw = record.r; live.state = state; live.health = health;
          live.level = level; live.extrapolating = false;
        }
        out.push(live);
        continue;
      }

      const level = this.resolveLevel(record, previous);
      const state = decodePackState(record.s);
      const health = record.h ?? previous.h ?? 0;
      const px = previous.x + (record.x - previous.x) * t;
      const py = previous.y + (record.y - previous.y) * t;
      const pz = previous.z + (record.z - previous.z) * t;
      // Yaw is an angle, so a plain lerp takes the long way round: a mob
      // turning from 179 to -179 degrees would spin the full circle instead of
      // two degrees. The shortest-path correction is not an optimisation here,
      // it is the difference between a mob that turns and a mob that spins.
      const yaw = lerpAngle(previous.r, record.r, t);

      let live = this.liveByIndex.get(record.i);
      if (!live) {
        live = {
          index: record.i, generation: record.g, archetypeId: record.a,
          position: { x: px, y: py, z: pz },
          yaw, state, health, level, extrapolating: false,
        };
        this.liveByIndex.set(record.i, live);
      } else {
        live.index = record.i; live.generation = record.g; live.archetypeId = record.a;
        live.position.x = px; live.position.y = py; live.position.z = pz;
        live.yaw = yaw; live.state = state; live.health = health;
        live.level = level; live.extrapolating = false;
      }
      out.push(live);
    }

    return out;
  }

  /**
   * Fold a sampled frame into the live set.
   *
   * Merge, never replace. `h` is dirty-gated, so a delta legitimately carries a
   * SUBSET of the pack, and a sampled frame is exactly that subset — replacing
   * the live set with it forgot every mob the newest frame happened to omit, so
   * their health stopped carrying forward and the presenter reaped healthy mobs.
   * Removal belongs to `reconcileMembership`, and only a full snapshot reaches
   * it.
   */
  private remember(mobs: InterpolatedMob[]): void {
    for (const mob of mobs) this.liveByIndex.set(mob.index, mob);
  }

  /** How many mobs the client currently believes are alive. */
  getLiveCount(): number {
    return this.liveByIndex.size;
  }

  /**
   * The mobs the client believes are alive, keyed by the newest full snapshot and
   * the frames sampled since.
   *
   * NOT the last sampled frame. Anything that decides whether a mob still EXISTS
   * must read this: when the newest frame is a delta it is a strict subset of the
   * pack, and treating it as the roster deletes mobs that are merely absent from
   * one partial update.
   */
  getLiveMobs(): InterpolatedMob[] {
    return [...this.liveByIndex.values()];
  }

  /**
   * Visits every live mob without allocating. The hot presenter path uses this
   * instead of `getLiveMobs()` so a 60 fps reaping pass does not copy the live
   * set into a fresh array every frame.
   */
  forEachLive(fn: (mob: InterpolatedMob) => void): void {
    for (const mob of this.liveByIndex.values()) fn(mob);
  }

  /** Client time of the last sample, for a frame-age readout. */
  getLastRenderAge(): number {
    return this.lastRenderAt;
  }

  /** How many snapshots are buffered, for the diagnostics probe. */
  getBufferedCount(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer.length = 0;
    this.liveByIndex.clear();
    this.lastRenderAt = 0;
  }
}

/** Shortest-path angle interpolation. */
function lerpAngle(from: number, to: number, t: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return from + delta * t;
}