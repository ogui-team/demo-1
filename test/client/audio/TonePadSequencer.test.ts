import { describe, expect, it, vi } from 'vitest';
import {
  TonePadSequencer,
  durationBeats,
  noteToFrequency,
} from '../../../client/src/2-systems/gameplay/systems/audio/TonePadSequencer';
import { AMBIENT_PAD_SEQUENCE } from '../../../client/src/2-systems/gameplay/systems/audio/GameAudioManager';

describe('note/duration parsing', () => {
  it('parses note names to the frequencies the progression was written in', () => {
    expect(noteToFrequency('A4')).toBeCloseTo(440);
    expect(noteToFrequency('F2')).toBeCloseTo(87.31, 1);
    expect(noteToFrequency('Bb3')).toBeCloseTo(233.08, 1);
    expect(noteToFrequency('H2')).toBeNull();
    expect(noteToFrequency('')).toBeNull();
  });

  it('parses bar and note-value durations to beats', () => {
    expect(durationBeats('8m')).toBe(32);
    expect(durationBeats('2m')).toBe(8);
    expect(durationBeats('1m')).toBe(4);
    expect(durationBeats('4n')).toBe(1);
    expect(durationBeats('8n')).toBe(0.5);
  });
});

function fakeVoice() {
  const started: { freq: number; at: number }[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const context = {
    currentTime: 0,
    createOscillator: () => {
      const osc = {
        type: 'sine',
        frequency: { value: 0 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: (at: number) => started.push({ freq: osc.frequency.value, at }),
        stop: vi.fn(),
      };
      return osc;
    },
    createGain: () => ({
      gain: param(),
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
  };
  const stop = vi.fn();
  const voice = {
    context,
    output: { connect: vi.fn(), disconnect: vi.fn() },
    handle: { id: 'pad_voice', stop },
    registerSource: vi.fn(),
  };
  return { voice: voice as never, started, stop };
}

describe('TonePadSequencer', () => {
  it('schedules the opening chord of the ambient progression on update', () => {
    const { voice, started } = fakeVoice();
    const seq = new TonePadSequencer(voice, AMBIENT_PAD_SEQUENCE);
    expect(seq.stepCount).toBe(16);

    seq.update();
    // Fmaj7 spread at bar 0: F2 A3 C4 E4, all near t=0.08.
    const freqs = started.map((s) => Math.round(s.freq)).sort((a, b) => a - b);
    expect(freqs).toEqual([87, 220, 262, 330]);
    expect(started.every((s) => s.at < 1)).toBe(true);
  });

  it('stop() stops the voice handle exactly once', () => {
    const { voice, stop } = fakeVoice();
    const seq = new TonePadSequencer(voice, AMBIENT_PAD_SEQUENCE);
    seq.update();
    seq.stop();
    seq.stop();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
