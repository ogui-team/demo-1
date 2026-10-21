/**
 * CLIP EVENTS: the markers inside a clip that mean something happened.
 *
 * ── WHAT A MARKER IS ──────────────────────────────────────────────────────────
 *
 * A marker is a moment INSIDE a clip. The one this module knows is the
 * footstep: the frame the character's foot is on the ground, which is the
 * moment the footstep sound belongs to. A walk cycle has two of them (left
 * foot, right foot), so a marker is a list of TIMES, not a boolean.
 *
 * ── WHERE THE MARKERS COME FROM ──────────────────────────────────────────────
 *
 * `GLTFLoader` does NOT copy a glTF animation's `extras` onto the clip it
 * builds, and `THREE.AnimationClip` has no `userData` field at all in the
 * three.js version this project uses. So the TRACKS are the only channel a
 * rig has to talk to the loader, and the marker rides on a track.
 *
 * A FOOTSTEP MARKER NODE: a node whose name matches the reserved pattern
 * below. The marker times are the RISING EDGES of that node's animated
 * value.
 *
 * The name is RESERVED, and deliberately unlike anything a bone would be
 * called. A pattern that matched `foot_l` or `Footstep` would strip the real
 * foot's animation out of the clip and turn two contacts into four. The
 * reserved prefix cannot collide with a bone.
 *
 * ── WHY A RISING EDGE AND NOT EVERY KEYFRAME ─────────────────────────────────
 *
 * A rig author marks a contact by pulsing the marker node's value: 0, then 1
 * at the contact, then back to 0. The RISING edge is the contact. Reading
 * every keyframe instead would fire a footstep at every sample of a baked
 * export — a walk cycle that spams the sound thirty times a second.
 *
 * The rule also degrades safely: a marker node that was baked to a constant
 * value has no rising edges, so it produces NO markers rather than a stream
 * of false ones. The absence is visible (the marker count is zero) instead of
 * silent.
 *
 * ── THE MARKER TRACK IS REMOVED BEFORE THE MIXER SEES IT ─────────────────────
 *
 * The marker node usually does not exist in the scene graph, and a track that
 * binds to nothing makes three.js log "Trying to update node for track … but
 * it wasn't found" on EVERY FRAME. `prepareClip` removes the marker tracks
 * and hands the mixer a clip without them, so the noise never happens and
 * the marker node never moves.
 */

import * as THREE from 'three';

/**
 * The node-name pattern that marks a footstep marker node.
 *
 * `footstep_marker`, `footstep-marker`, `footstepmarker`, and the same with
 * an `_l` / `_r` suffix for the left and right foot.
 */
export const FOOTSTEP_MARKER_NODE_PATTERN = /^footstep[_-]?marker(?:[_-][lr])?$/i;

/**
 * The node a track targets.
 *
 * A three.js track is named `nodeName.property`, and the NODE name may itself
 * contain dots (`Armature.bones.Foot`), so the node name is everything before
 * the LAST dot. A track with no dot at all has no property part and is not a
 * property track; it is treated as naming the node directly.
 */
export function trackTargetNodeName(trackName: string): string {
  const lastDot = trackName.lastIndexOf('.');
  return lastDot === -1 ? trackName : trackName.slice(0, lastDot);
}

/** True when a track is a footstep marker track. */
export function isFootstepMarkerTrack(track: THREE.KeyframeTrack): boolean {
  return FOOTSTEP_MARKER_NODE_PATTERN.test(trackTargetNodeName(track.name));
}

/**
 * A clip and its markers, ready for a mixer.
 */
export interface PreparedClip {
  /** The clip WITHOUT the marker tracks — safe to hand to a mixer. */
  readonly clip: THREE.AnimationClip;
  /** The footstep marker times, in seconds, ascending. */
  readonly footstepTimes: readonly number[];
}

/**
 * The prepared form of a clip, cached per clip.
 *
 * A `WeakMap`, so a clip that goes out of scope takes its prepared form with
 * it. The prepared clip is SHARED between every mixer that plays the same
 * authored clip: a `THREE.AnimationClip` is bound by NAME against whichever
 * root the mixer is given, so one clip drives any number of instances.
 */
const preparedClips = new WeakMap<THREE.AnimationClip, PreparedClip>();

/**
 * The footstep marker times of a clip, in seconds, ascending.
 *
 * Empty when the clip carries no markers. The list is a COPY: the caller
 * cannot mutate the clip's own data through it.
 */
export function readFootstepMarkers(clip: THREE.AnimationClip): number[] {
  const times: number[] = [];
  for (const track of clip.tracks) {
    if (!isFootstepMarkerTrack(track as THREE.KeyframeTrack)) continue;
    for (const time of risingEdgeTimes(track as THREE.KeyframeTrack)) {
      times.push(time);
    }
  }
  times.sort((left, right) => left - right);
  return times;
}

/**
 * The keyframe times at which a track's value RISES.
 *
 * The first keyframe is never a rising edge: there is nothing before it to
 * rise from.
 */
function risingEdgeTimes(track: THREE.KeyframeTrack): number[] {
  const times = track.times;
  const values = track.values;
  if (!times || !values || times.length === 0) return [];

  const size = Math.max(1, track.getValueSize());
  const result: number[] = [];
  let previous = scalarAt(values, 0, size);
  for (let i = 1; i < times.length; i += 1) {
    const current = scalarAt(values, i, size);
    if (current > previous) result.push(times[i]);
    previous = current;
  }
  return result;
}

/**
 * A per-keyframe magnitude, so "did the value rise?" can be asked of a
 * number, a vector or a quaternion.
 *
 *   - one component: the value itself
 *   - two or three: the length of the vector
 *   - four (a quaternion): the deviation from the identity rotation, which
 *     is `1 - |w|`
 */
function scalarAt(values: ArrayLike<number>, keyframe: number, size: number): number {
  const base = keyframe * size;
  if (size === 1) return values[base];
  if (size === 4) return 1 - Math.abs(values[base + 3]);
  let sum = 0;
  for (let i = 0; i < size; i += 1) {
    const value = values[base + i];
    sum += value * value;
  }
  return Math.sqrt(sum);
}

/**
 * The clip in the form the mixer wants it, with its markers beside it.
 *
 * The marker tracks are removed, so a marker node that does not exist in the
 * scene graph cannot make three.js log a binding warning every frame.
 */
export function prepareClip(clip: THREE.AnimationClip): PreparedClip {
  const cached = preparedClips.get(clip);
  if (cached) return cached;

  const footstepTimes = readFootstepMarkers(clip);
  const playableTracks = clip.tracks.filter((track) => !isFootstepMarkerTrack(track as THREE.KeyframeTrack));

  const prepared: PreparedClip = {
    clip: playableTracks.length === clip.tracks.length
      ? clip
      : new THREE.AnimationClip(clip.name, clip.duration, playableTracks, clip.blendMode),
    footstepTimes,
  };
  preparedClips.set(clip, prepared);
  return prepared;
}

/**
 * The markers crossed between two points of a clip's local time.
 *
 * The interval is HALF-OPEN on the left — `(previous, current]` — so a marker
 * at exactly `previous` does not fire twice when two updates land on the same
 * time, and a marker at exactly `current` does fire.
 *
 * A clip that LOOPS wraps: its local time goes from just under the duration
 * back to zero. The wrapped interval is the two pieces `(previous, duration]`
 * and `[0, current]`, and both are returned.
 *
 * `duration` is the clip's duration. A non-finite or non-positive duration
 * means the clip does not loop in any way this function can see, so the
 * interval is treated as a plain forward one.
 */
export function collectCrossedMarkers(
  previous: number,
  current: number,
  markers: readonly number[],
  duration: number,
): number[] {
  if (markers.length === 0) return [];
  if (!Number.isFinite(previous) || !Number.isFinite(current)) return [];

  const wrapped = Number.isFinite(duration) && duration > 0 && current < previous;

  const inRange = (from: number, to: number, inclusiveStart: boolean): number[] =>
    markers.filter((marker) =>
      inclusiveStart ? marker >= from && marker <= to : marker > from && marker <= to,
    );

  if (!wrapped) {
    return inRange(previous, current, false);
  }
  return [...inRange(previous, duration, false), ...inRange(0, current, true)];
}
