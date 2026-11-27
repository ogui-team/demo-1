// File: client/src/1-kernel/core/sequencer/Sequencer.ts
//
// Milestone 10 — non-linear timeline: keyframe tracks with step/linear/smooth
// interpolation, evaluated at a time. Pure.

export type Interpolation = 'step' | 'linear' | 'smooth';

export interface Keyframe {
  time: number;
  value: number;
  interpolation?: Interpolation;
}

export interface Track {
  id: string;
  keys: Keyframe[];
}

export function evaluateTrack(track: Track, time: number): number {
  const keys = [...track.keys].sort((a, b) => a.time - b.time);
  if (keys.length === 0) return 0;
  if (time <= keys[0]!.time) return keys[0]!.value;
  if (time >= keys[keys.length - 1]!.time) return keys[keys.length - 1]!.value;

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!, b = keys[i + 1]!;
    if (time >= a.time && time <= b.time) {
      const span = b.time - a.time || 1;
      const t = (time - a.time) / span;
      switch (a.interpolation ?? 'linear') {
        case 'step': return a.value;
        case 'smooth': return a.value + (b.value - a.value) * (t * t * (3 - 2 * t));
        case 'linear':
        default: return a.value + (b.value - a.value) * t;
      }
    }
  }
  return keys[keys.length - 1]!.value;
}

export function findKeyframe(track: Track, time: number): Keyframe | null {
  return track.keys.find((key) => key.time === time) ?? null;
}