import type { MusicSynthVoice } from './AudioEngine';
import type { ToneSequenceStep } from './GameAudioManager';

export interface TonePadSequence {
  bpm?: number;
  loopEnd?: string;
  steps: ToneSequenceStep[];
}

const LOOKAHEAD_SECONDS = 0.25;
const MAX_STEPS_PER_UPDATE = 8;

const NOTE_INDEX: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

/** 'F2' / 'A#3' / 'C4' → frequency, or null for an unparseable name. */
export function noteToFrequency(note: string): number | null {
  const match = note.trim().match(/^([A-G])([#b]?)(-?\d)$/);
  if (!match) return null;
  const name = match[1] + match[2];
  const idx = NOTE_INDEX[name];
  if (idx === undefined) return null;
  const midi = idx + 12 * (Number.parseInt(match[3], 10) + 1);
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** '2:0:0' (bar:beat:sixteenth) → beats. */
function positionBeats(position: string): number {
  const parts = position.split(':').map((p) => Number.parseFloat(p));
  const bar = parts[0] ?? 0;
  const beat = parts[1] ?? 0;
  const sixteenth = parts[2] ?? 0;
  if (![bar, beat, sixteenth].every(Number.isFinite)) return 0;
  return bar * 4 + beat + sixteenth / 4;
}

/** '2m' (bars) / '1n','2n','4n','8n' (note values) → beats. */
export function durationBeats(duration: string): number {
  const m = duration.trim().match(/^(\d+(?:\.\d+)?)(m|n)$/);
  if (!m) return 1;
  const count = Number.parseFloat(m[1]);
  if (!Number.isFinite(count) || count <= 0) return 1;
  return m[2] === 'm' ? count * 4 : 4 / count;
}

interface ScheduledStep {
  atBeats: number;
  durationBeats: number;
  frequency: number;
  velocity: number;
}

/**
 * Plays a `toneSequence` (the pad data the EXAMPLE tracks were authored with,
 * previously only reachable through a Tone.js global nothing loads) through
 * one protected music voice. Each step is a long, slow-attack sine pad note
 * with a soft release — the "ambient drift" the track definitions describe.
 *
 * Scheduling mirrors `ChiptuneSequencer`: fixed lookahead, missed steps are
 * skipped rather than burst-scheduled, sources register with the voice so
 * `stop()` tears the whole bed down.
 */
export class TonePadSequencer {
  private readonly context: AudioContext;
  private readonly voice: MusicSynthVoice;
  private readonly steps: ScheduledStep[] = [];
  private readonly loopBeats: number;
  private readonly stepSeconds: number;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private nextStepIndex = 0;
  private nextStepTime: number;
  private stopped = false;

  constructor(voice: MusicSynthVoice, sequence: TonePadSequence) {
    this.voice = voice;
    this.context = voice.context;
    const bpm = sequence.bpm && sequence.bpm > 0 ? sequence.bpm : 48;
    this.stepSeconds = 60 / bpm; // seconds per beat

    for (const step of sequence.steps) {
      const frequency = noteToFrequency(step.note);
      if (frequency === null) continue;
      this.steps.push({
        atBeats: positionBeats(step.time),
        durationBeats: durationBeats(step.duration),
        frequency,
        velocity: step.velocity ?? 0.3,
      });
    }
    this.steps.sort((a, b) => a.atBeats - b.atBeats);

    const lastEnd = this.steps.reduce((max, s) => Math.max(max, s.atBeats + s.durationBeats), 0);
    this.loopBeats = sequence.loopEnd ? durationBeats(sequence.loopEnd) : lastEnd;
    this.nextStepTime = this.context.currentTime + 0.08;
  }

  get stepCount(): number {
    return this.steps.length;
  }

  update(): void {
    if (this.stopped || this.steps.length === 0) return;
    const now = this.context.currentTime;
    const loopSeconds = Math.max(0.1, this.loopBeats * this.stepSeconds);

    // Skip missed steps (tab was hidden, frame hitches): advance the loop
    // position the same number of steps a catch-up loop would play, without
    // scheduling notes in the past.
    while (this.nextStepTime < now - 0.05) {
      const stepSecondsAt = this.steps[this.nextStepIndex];
      this.nextStepTime += this._secondsUntilNextStep(stepSecondsAt);
      this.nextStepIndex = (this.nextStepIndex + 1) % this.steps.length;
      if (this.nextStepTime >= now + loopSeconds) this.nextStepTime = now + 0.08;
    }

    const horizon = now + LOOKAHEAD_SECONDS;
    let scheduled = 0;
    while (this.nextStepTime < horizon && scheduled < MAX_STEPS_PER_UPDATE) {
      const step = this.steps[this.nextStepIndex];
      this._schedulePad(step, this.nextStepTime);
      this.nextStepTime += this._secondsUntilNextStep(step);
      this.nextStepIndex = (this.nextStepIndex + 1) % this.steps.length;
      scheduled += 1;
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const source of this.sources) {
      try { source.stop(); } catch (_) {}
      source.disconnect();
    }
    this.sources.length = 0;
    this.voice.handle.stop();
  }

  private _secondsUntilNextStep(current: ScheduledStep): number {
    const next = this.steps[(this.nextStepIndex + 1) % this.steps.length];
    let deltaBeats = next.atBeats - current.atBeats;
    // Negative only when wrapping the loop. Zero is a chord tone at the same
    // position — simultaneous, floored to a 10 ms stagger so catch-up loops
    // always terminate.
    if (deltaBeats < 0) deltaBeats += this.loopBeats;
    return Math.max(0.01, deltaBeats * this.stepSeconds);
  }

  private _schedulePad(step: ScheduledStep, at: number): void {
    const durationSeconds = Math.max(0.05, step.durationBeats * this.stepSeconds);
    const osc = this.context.createOscillator();
    // Triangle, not sine: the progression's root sits at 87 Hz, which small
    // speakers barely reproduce — the harmonics are what make a pad audible
    // on laptop/phone output. (Sine at the old peaks also landed ~−34 dBFS
    // after voice × music-category × master gains: effectively silent.)
    osc.type = 'triangle';
    osc.frequency.value = step.frequency;
    const gain = this.context.createGain();
    const attack = Math.min(0.9, durationSeconds * 0.25);
    // Per-note peak at the written velocity. Four chord tones sum to ~1.0 at
    // the voice input, and the voice/category/master gains below that bring
    // the bed to a listenable level without clipping.
    const peak = Math.max(0.0001, step.velocity * 0.9);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(peak, at + attack);
    gain.gain.setValueAtTime(peak, at + Math.max(attack, durationSeconds - 0.4));
    gain.gain.exponentialRampToValueAtTime(0.0001, at + durationSeconds + 0.3);
    osc.connect(gain);
    gain.connect(this.voice.output);
    osc.start(at);
    osc.stop(at + durationSeconds + 0.4);
    this.sources.push(osc);
    this.voice.registerSource(osc);
  }
}
