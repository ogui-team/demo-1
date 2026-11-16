// File: client/src/2-systems/camera/shots/CameraDirector.ts
//
// SHOTS → CAMERA CHANNELS
// =======================
// `CameraStateAdapter` already has the seam this needs: `setPositionOffset(channel,
// …)`, `setRotationOffset(channel, …)`, `setFovOffset(channel, …)`, each keyed by a
// string, each ADDITIVE, and each applied without writing to the state store. Several
// channels coexist and are summed. Screen shake is one of them today.
//
// That is a better foundation than anything the fly-through demo could offer, and
// the reason is worth stating because it is easy to get backwards: an ABSOLUTE camera
// write (`applySnapshot`) publishes `camera.position.x` into the state store, which
// is shared, replicated state. A dialogue camera that did that would be publishing
// a local presentation decision into the multiplayer authority — the exact class of
// bug this codebase has already paid for twice, with the frontier pack and with the
// local quest runtime. Offsets never touch it. So offsets are the mechanism, and this
// class is a bookkeeper for them.
//
// WHY THIS CLASS EXISTS AT ALL
// ---------------------------
// Because of one line in the adapter: it re-applies only when a setter is called.
// Write an offset once and it stays there. A shot that stops without clearing its
// channel leaves the camera permanently displaced, and because the displacement is a
// constant offset from a base that is itself re-based every frame, it does not even
// look like a camera bug — it looks like the player is walking slightly wrong.
//
// So the invariant this class enforces is: EVERY channel it writes, it clears. Not on
// finish, not on pause — on stop, and on a shot that throws away its own player.
//
// IT IMPORTS NOTHING
// ------------------
// The sink is a structural interface, and `CameraStateAdapter` satisfies it
// structurally without either file knowing about the other. That is what lets this
// run in vitest against a recording fake: the channel bookkeeping is the part with
// the real failure modes, and a test that needed a GL context could not check any of
// them.

import type { CinematicShot, ShotSample } from './CinematicShot';
import { ZERO_VEC3 } from './CinematicShot';
import { ShotPlayer, type ShotPlayerOptions } from './ShotPlayer';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/**
 * What the director needs from the camera. `CameraStateAdapter` satisfies this as-is.
 *
 * Declared rather than imported so this file stays free of `three` and of the render
 * layer, and so a test can substitute a recorder without constructing a camera.
 */
export interface CameraOffsetSink {
  setPositionOffset(channel: string, offset: { x: number; y: number; z: number }): void;
  setRotationOffset(channel: string, offset: { x: number; y: number; z: number }): void;
  setFovOffset(channel: string, offset: number): void;
  clearPositionOffset(channel: string): void;
  clearRotationOffset(channel: string): void;
  clearFovOffset(channel: string): void;
}

export interface PlayShotOptions extends ShotPlayerOptions {
  /**
   * Channel to write. Defaults to the shot id.
   *
   * Two shots may share a channel only by taking it over deliberately, because they
   * would otherwise both write it every frame and the winner would be whichever ran
   * last — a race that reads as the camera stuttering between two framings.
   */
  readonly channel?: string;
  /** Start this time into the shot. For staging a sequence without a scrubber. */
  readonly startAtSeconds?: number;
}

interface ActiveShot {
  readonly channel: string;
  readonly player: ShotPlayer;
}

export class CameraDirector {
  private readonly sink: CameraOffsetSink;
  private readonly active = new Map<string, ActiveShot>();

  constructor(sink: CameraOffsetSink) {
    this.sink = sink;
  }

  /** Channels currently written. The set that must be empty when nothing plays. */
  activeChannels(): string[] {
    return [...this.active.keys()];
  }

  playerFor(channel: string): ShotPlayer | null {
    return this.active.get(channel)?.player ?? null;
  }

  /**
   * Start a shot on its channel. Returns false and warns if the channel is taken.
   *
   * A refusal is the honest answer here. Overwriting a running shot silently is how
   * you get a camera that is being driven by two players with different ideas about
   * what time it is, and the symptom — a framing that drifts — points nowhere near
   * the cause.
   */
  play(shot: CinematicShot, options: PlayShotOptions = {}): boolean {
    const channel = options.channel ?? shot.id;
    const existing = this.active.get(channel);
    if (existing !== undefined && existing.player.id !== shot.id) {
      getEngineLogger().warn('CameraDirector', `channel "${channel}" already plays "${existing.player.id}"; `
          + `"${shot.id}" refused. Stop the first, or pass a different channel.`, );
      return false;
    }
    if (existing !== undefined) this.stop(channel);

    const player = new ShotPlayer(shot, {
      blendSeconds: options.blendSeconds,
      startPaused: options.startPaused,
      // The channel is cleared FIRST and unconditionally, then the caller's
      // callback runs.
      //
      // It used to be `options.onFinish ?? (() => this.stop(channel))`, which meant
      // a caller who supplied a callback silently took over the cleanup as well —
      // and the symptom is a camera left displaced after a shot ends, on a codebase
      // where that bug has four plausible sources. A caller wanting to know a shot
      // ended should not have to know that they also have to clear it.
      onFinish: () => {
        this.stop(channel);
        options.onFinish?.();
      },
    });
    if (options.startAtSeconds !== undefined) player.seek(options.startAtSeconds);
    this.active.set(channel, { channel, player });
    return true;
  }

  /** Stop one shot and CLEAR its channel. Idempotent. */
  stop(channel: string): void {
    const existing = this.active.get(channel);
    if (existing === undefined) return;
    this.active.delete(channel);
    this.clearChannel(channel);
  }

  stopAll(): void {
    for (const channel of [...this.active.keys()]) this.stop(channel);
  }

  /**
   * Advance every active shot and write it. Call once per frame, with the GAME delta.
   *
   * Writing on EVERY frame rather than only on change is deliberate, and it is what
   * makes a paused shot behave: the adapter holds the last written offset, so a
   * director that wrote only on motion would leave the camera where the shot stopped
   * instead of where the blend says it should be.
   */
  advance(deltaSeconds: number): void {
    // SNAPSHOT THE LIST, AND RE-CHECK MEMBERSHIP AFTER `advance()`.
    //
    // `player.advance()` can finish a shot, and finishing calls `stop()`, which
    // deletes the channel from `this.active`. Writing the sample unconditionally
    // afterwards would then re-dirty the channel that was just cleared — the camera
    // would keep the last offset of a shot that had already ended, which is the
    // precise failure this class exists to prevent, arrived at from the other
    // direction. It is also why the membership is re-checked rather than read once.
    for (const entry of [...this.active.values()]) {
      if (!this.active.has(entry.channel)) continue;
      entry.player.advance(deltaSeconds);
      if (!this.active.has(entry.channel)) continue;
      this.writeSample(entry.channel, entry.player.sample());
    }
  }

  /** Write one sample by hand. For a camera driven by gameplay rather than a shot. */
  write(channel: string, sample: ShotSample): void {
    this.writeSample(channel, sample);
  }

  /**
   * Collapse a channel to neutral without stopping a player.
   *
   * For handing the camera back mid-shot — the player pressed Escape, the dialogue
   * was interrupted. The player keeps running so the shot resumes where it was
   * rather than starting over, and the channel is left clean.
   */
  release(channel: string): void {
    this.clearChannel(channel);
  }

  private writeSample(channel: string, sample: ShotSample): void {
    this.sink.setPositionOffset(channel, sample.positionOffset);
    this.sink.setRotationOffset(channel, sample.rotationOffset);
    this.sink.setFovOffset(channel, sample.fovOffset);
  }

  private clearChannel(channel: string): void {
    // All THREE, always. Clearing only the channels a given shot happened to touch
    // would need per-shot bookkeeping of which ones those were, and the failure mode
    // of getting it wrong is a camera stuck 8° into a roll forever.
    this.sink.clearPositionOffset(channel);
    this.sink.clearRotationOffset(channel);
    this.sink.clearFovOffset(channel);
  }

  /**
   * The neutral sample. Exported so a caller can hand a camera back with one value
   * instead of constructing an object at each of its own call sites.
   */
  static neutral(): ShotSample {
    return { positionOffset: ZERO_VEC3, rotationOffset: ZERO_VEC3, fovOffset: 0 };
  }
}