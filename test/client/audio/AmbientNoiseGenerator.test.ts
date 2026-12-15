// @vitest-environment happy-dom
//
// AmbientNoiseGenerator envelope durations, driven through the REAL generator
// with a fake AudioContext that records when voices are told to stop.
//
// The bug this guards: `duration` was computed as
// `Math.max(1, Math.min(120, options.durationMs ?? 60)) / 1000` — the raw
// MILLISECOND value clamped to [1, 120] before conversion, so every voice
// (wind or stream, default or explicit) died within 120ms. A 5s water stream
// was a 0.12s blip. The fix converts ms→s first, then clamps to [1, 120]s.

import { describe, expect, it } from 'vitest';
import { AmbientNoiseGenerator } from '../../../client/src/engine/audio/AmbientNoiseGenerator';
import type { SafeAudioContext } from '../../../client/src/engine/audio/SafeAudioContext';
import type { AudioBusManager } from '../../../client/src/engine/audio/AudioBusManager';

interface FakeSource {
  buffer: unknown;
  loop: boolean;
  onended: (() => void) | null;
  stopTimes: number[];
  connect: () => void;
  disconnect: () => void;
  start: () => void;
  stop: (when?: number) => void;
}

function makeFakeContext(now = 1000) {
  const sources: FakeSource[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    cancelScheduledValues: () => {},
  });
  const node = () => ({ connect: () => {}, disconnect: () => {} });
  const ctx = {
    state: 'running',
    currentTime: now,
    destination: node(),
    createBuffer: (_channels: number, length: number, sampleRate: number) => ({
      getChannelData: () => new Float32Array(length),
      duration: length / sampleRate,
      sampleRate,
      length,
    }),
    createBufferSource: () => {
      const src: FakeSource = {
        buffer: null,
        loop: false,
        onended: null,
        stopTimes: [],
        connect: () => {},
        disconnect: () => {},
        start: () => {},
        stop: (when?: number) => {
          src.stopTimes.push(when ?? -1);
        },
      };
      sources.push(src);
      return src;
    },
    createBiquadFilter: () => ({
      type: 'lowpass',
      Q: param(),
      frequency: param(),
      connect: () => {},
      disconnect: () => {},
    }),
    createOscillator: () => ({
      frequency: param(),
      type: 'sine',
      connect: () => {},
      disconnect: () => {},
      start: () => {},
      stop: () => {},
    }),
    createGain: () => ({
      gain: param(),
      connect: () => {},
      disconnect: () => {},
    }),
  };
  return { ctx, sources };
}

function makeGenerator(now = 1000) {
  const { ctx, sources } = makeFakeContext(now);
  const dest = { connect: () => {}, disconnect: () => {} };
  const busManager = {
    getEnvGain: () => dest,
    getSfxGain: () => dest,
  } as unknown as AudioBusManager;
  const audio = { getContext: () => ctx } as unknown as SafeAudioContext;
  return { generator: new AmbientNoiseGenerator(audio, busManager), sources, now };
}

describe('AmbientNoiseGenerator durations', () => {
  it('defaults to a 60s wind voice, not a 60ms blip', () => {
    const { generator, sources, now } = makeGenerator();
    generator.playWind(0.5);
    expect(sources).toHaveLength(1);
    expect(sources[0].stopTimes).toEqual([now + 60 + 0.1]);
  });

  it('honours an explicit durationMs in milliseconds (5s stream, not 0.12s)', () => {
    const { generator, sources, now } = makeGenerator();
    generator.playWaterStream({ durationMs: 5000 });
    expect(sources.length).toBeGreaterThan(0);
    for (const src of sources) {
      expect(src.stopTimes).toEqual([now + 5 + 0.1]);
    }
  });

  it('clamps absurd durations to the 120s ceiling', () => {
    const { generator, sources, now } = makeGenerator();
    generator.playWind(0.5, { durationMs: 999_999_999 });
    expect(sources[0].stopTimes).toEqual([now + 120 + 0.1]);
  });
});
