import type { MusicSynthVoice } from './AudioEngine';

type NoteOffset = number | null;

interface AmbientBar {
  rootMidi: number;
  chime: readonly NoteOffset[];
}

const STEPS_PER_BAR = 16;
// Dark, ritual D-minor / Phrygian progression fitting Apate's twilight & shrines
const BARS: readonly AmbientBar[] = [
  { rootMidi: 38, chime: [12, null, null, null, 19, null, null, null, 15, null, null, null, 14, null, null, null] }, // Dm
  { rootMidi: 34, chime: [12, null, null, null, 19, null, null, null, 17, null, null, null, 15, null, null, null] }, // Bbmaj7
  { rootMidi: 36, chime: [12, null, null, null, 19, null, null, null, 15, null, null, null, 12, null, null, null] }, // Cm
  { rootMidi: 33, chime: [12, null, null, null, 16, null, null, null, 19, null, null, null, 13, null, null, null] }, // A (Phrygian tension)
];

const BPM = 52;
const LOOKAHEAD_SECONDS = 0.2;
const MAX_STEPS_PER_UPDATE = 6;

function midiFrequency(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function setSoftEnvelope(
  param: AudioParam,
  at: number,
  peak: number,
  attackSec: number,
  durationSec: number,
): void {
  const safeAttack = Math.max(0.04, attackSec);
  const end = at + Math.max(safeAttack + 0.08, durationSec);
  param.cancelScheduledValues(at);
  param.setValueAtTime(0.0001, at);
  param.linearRampToValueAtTime(peak, at + safeAttack);
  param.exponentialRampToValueAtTime(0.0001, end);
}

/**
 * Dark-ambient / ritual score for Apate: warm lowpass-filtered drones and
 * soft slow chimes with gentle attack/release curves (zero clicking/popping).
 */
export class ChiptuneSequencer {
  private readonly context: AudioContext;
  private readonly voice: MusicSynthVoice;
  private readonly drone: OscillatorNode;
  private readonly droneGain: GainNode;
  private readonly pad: OscillatorNode;
  private readonly padGain: GainNode;
  private readonly chime: OscillatorNode;
  private readonly chimeGain: GainNode;
  private readonly filter: BiquadFilterNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private nextStepTime: number;
  private stepIndex = 0;
  private stopped = false;

  constructor(voice: MusicSynthVoice) {
    this.voice = voice;
    this.context = voice.context;
    this.nextStepTime = this.context.currentTime + 0.08;

    // Warm master lowpass filter removes all harsh synth edges
    this.filter = this.context.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 520;
    this.filter.Q.value = 0.7;
    this.filter.connect(voice.output);

    // 1) Deep warm drone (triangle filtered down = soft cello/organ bed)
    this.drone = this.context.createOscillator();
    this.drone.type = 'triangle';
    this.drone.frequency.value = midiFrequency(BARS[0].rootMidi);
    this.droneGain = this.context.createGain();
    this.droneGain.gain.value = 0.0001;
    this.drone.connect(this.droneGain);
    this.droneGain.connect(this.filter);
    this.drone.start(0);
    this.registerSource(this.drone);

    // 2) Shimmering fifth pad (slightly detuned sine)
    this.pad = this.context.createOscillator();
    this.pad.type = 'sine';
    this.pad.frequency.value = midiFrequency(BARS[0].rootMidi + 19) * 1.003;
    this.padGain = this.context.createGain();
    this.padGain.gain.value = 0.0001;
    this.pad.connect(this.padGain);
    this.padGain.connect(this.filter);
    this.pad.start(0);
    this.registerSource(this.pad);

    // 3) Soft bell/chime melody (sine, bypassed gently above filter)
    this.chime = this.context.createOscillator();
    this.chime.type = 'sine';
    this.chime.frequency.value = midiFrequency(BARS[0].rootMidi + 24);
    this.chimeGain = this.context.createGain();
    this.chimeGain.gain.value = 0.0001;
    this.chime.connect(this.chimeGain);
    this.chimeGain.connect(voice.output);
    this.chime.start(0);
    this.registerSource(this.chime);
  }

  update(): void {
    if (this.stopped) return;
    const stepSeconds = 60 / BPM / 4;
    const now = this.context.currentTime;
    if (this.nextStepTime < now) {
      const missed = Math.floor((now - this.nextStepTime) / stepSeconds) + 1;
      this.stepIndex = (this.stepIndex + missed) % (BARS.length * STEPS_PER_BAR);
      this.nextStepTime += missed * stepSeconds;
    }

    const horizon = now + LOOKAHEAD_SECONDS;
    let scheduled = 0;
    while (this.nextStepTime < horizon && scheduled < MAX_STEPS_PER_UPDATE) {
      this.scheduleStep(this.stepIndex, this.nextStepTime, stepSeconds);
      this.stepIndex = (this.stepIndex + 1) % (BARS.length * STEPS_PER_BAR);
      this.nextStepTime += stepSeconds;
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
    this.droneGain.disconnect();
    this.padGain.disconnect();
    this.chimeGain.disconnect();
    this.filter.disconnect();
    this.voice.handle.stop();
  }

  private registerSource(source: AudioScheduledSourceNode): void {
    this.sources.push(source);
    this.voice.registerSource(source);
  }

  private scheduleStep(index: number, at: number, stepSeconds: number): void {
    const bar = BARS[Math.floor(index / STEPS_PER_BAR)];
    const step = index % STEPS_PER_BAR;

    // Bar chord swell (smooth 0.8s fade-in, finishes cleanly before next bar)
    if (step === 0) {
      this.drone.frequency.setTargetAtTime(midiFrequency(bar.rootMidi), at, 0.25);
      setSoftEnvelope(this.droneGain.gain, at, 0.22, 0.8, stepSeconds * 15.0);

      this.pad.frequency.setTargetAtTime(midiFrequency(bar.rootMidi + 19) * 1.003, at, 0.25);
      setSoftEnvelope(this.padGain.gain, at, 0.10, 1.1, stepSeconds * 14.5);
    }

    // Soft distant chimes (only on quarter-note beats so previous note fades out completely)
    const offset = bar.chime[step];
    if (offset !== null) {
      this.chime.frequency.setValueAtTime(midiFrequency(bar.rootMidi + offset + 12), at);
      setSoftEnvelope(this.chimeGain.gain, at, 0.055, 0.08, stepSeconds * 3.4);
    }
  }
}