/**
 * cheetahmen-chiptune.ts — harder chiptune beat for the cheetahmen minigame.
 *
 * Built on the same synth-voice foundation as ChiptuneSequencer (square lead,
 * triangle bass, noise percussion through one protected music voice), but
 * faster, more aggressive, and driven by a harder pattern set. 168 BPM.
 *
 * Usage:
 *   const chiptune = new CheetahmenChiptune(audioEngine);
 *   await chiptune.preload();   // no-op, kept for API parity
 *   chiptune.start({ x: 0, y: 0, z: 0 });
 *   chiptune.stop();
 *
 * Everything is synthesized on the AudioContext — no assets downloaded.
 */

import { AudioEngine } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';
import type { MusicSynthVoice } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

const BPM = 168;
const STEPS_PER_BAR = 16;
const LOOKAHEAD_SECONDS = 0.15;
const MAX_STEPS_PER_UPDATE = 8;

function midiToFreq(note: number): number { return 440 * Math.pow(2, (note - 69) / 12); }

function setEnvelope(param: AudioParam, at: number, peak: number, duration: number): void {
  const end = at + Math.max(0.012, duration);
  param.cancelScheduledValues(at);
  param.setValueAtTime(0.0001, at);
  param.linearRampToValueAtTime(peak, at + 0.003);
  param.exponentialRampToValueAtTime(0.0001, end);
}

function createNoiseBuffer(context: AudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, 4096, context.sampleRate);
  const channel = buffer.getChannelData(0);
  let seed = 0xC3E774A7;
  for (let i = 0; i < channel.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    channel[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buffer;
}

type LeadStep = number | null;

interface ChiptuneBar {
  rootMidi: number;
  lead: readonly LeadStep[];
  bass: readonly LeadStep[];
  kick: readonly boolean[];
  snare: readonly boolean[];
}

/** Four aggressive bars, minor key, driving rhythm. */
const BARS: readonly ChiptuneBar[] = [
  {
    rootMidi: 50, // D3
    lead: [12, null, 15, null, 19, 17, 15, null, 24, null, 19, null, 17, null, 15, null],
    bass: [0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null],
    kick:   [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false],
    snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
  },
  {
    rootMidi: 46, // A2
    lead: [12, null, 15, null, 17, null, 19, null, 24, null, 19, null, 17, null, 14, null],
    bass: [0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null],
    kick:   [true, false, true, false, true, false, false, false, true, false, true, false, true, false, false, false],
    snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
  },
  {
    rootMidi: 48, // C3
    lead: [12, null, 15, null, 19, null, 17, 15, 24, null, 19, null, 17, null, 15, null],
    bass: [0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null],
    kick:   [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false],
    snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
  },
  {
    rootMidi: 43, // G2
    lead: [12, null, 16, null, 19, 16, 12, null, 24, null, 19, null, 16, null, 12, null],
    bass: [0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null, 0, null],
    kick:   [true, false, true, false, true, false, false, false, true, false, true, false, true, false, false, false],
    snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
  },
];

export interface BeatPosition {
  x: number;
  y: number;
  z: number;
}

export class CheetahmenChiptune {
  private readonly context: AudioContext;
  private readonly voice: MusicSynthVoice;
  private readonly lead: OscillatorNode;
  private readonly leadGain: GainNode;
  private readonly bass: OscillatorNode;
  private readonly bassGain: GainNode;
  private readonly noiseSource: AudioBufferSourceNode;
  private readonly noiseGain: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private nextStepTime: number;
  private stepIndex = 0;
  private stopped = false;

  constructor(audioEngine: AudioEngine, position: BeatPosition = { x: 0, y: 0, z: 0 }) {
    const voice = audioEngine.startMusicSynth(0.9);
    if (!voice) {
      throw new Error('[CheetahmenChiptune] Music voice budget refused');
    }
    this.voice = voice;
    this.context = voice.context;

    // Square lead — bright, aggressive
    this.lead = this.context.createOscillator();
    this.lead.type = 'square';
    this.lead.frequency.value = midiToFreq(BARS[0].rootMidi + 12);
    this.leadGain = this.context.createGain();
    this.leadGain.gain.value = 0.0001;
    this.lead.connect(this.leadGain);
    this.leadGain.connect(voice.output);
    this.lead.start(0);
    this.registerSource(this.lead);

    // Triangle bass — driving low end
    this.bass = this.context.createOscillator();
    this.bass.type = 'triangle';
    this.bass.frequency.value = midiToFreq(BARS[0].rootMidi - 12);
    this.bassGain = this.context.createGain();
    this.bassGain.gain.value = 0.0001;
    this.bass.connect(this.bassGain);
    this.bassGain.connect(voice.output);
    this.bass.start(0);
    this.registerSource(this.bass);

    // Noise percussion — snare/kick body
    this.noiseSource = this.context.createBufferSource();
    this.noiseSource.buffer = createNoiseBuffer(this.context);
    this.noiseSource.loop = true;
    this.noiseGain = this.context.createGain();
    this.noiseGain.gain.value = 0.0001;
    this.noiseSource.connect(this.noiseGain);
    this.noiseGain.connect(voice.output);
    this.noiseSource.start(0);
    this.registerSource(this.noiseSource);

    this.nextStepTime = this.context.currentTime + 0.05;
  }

  preload(): Promise<void> { return Promise.resolve(); }

  start(): void {
    this.stopped = false;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const source of this.sources) {
      try { source.stop(); } catch (_) {}
      source.disconnect();
    }
    this.leadGain.disconnect();
    this.bassGain.disconnect();
    this.noiseGain.disconnect();
    this.voice.handle.stop();
  }

  isRunning(): boolean { return !this.stopped; }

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

  private registerSource(source: AudioScheduledSourceNode): void {
    this.sources.push(source);
    this.voice.registerSource(source);
  }

  private scheduleStep(index: number, at: number, stepSeconds: number): void {
    const bar = BARS[Math.floor(index / STEPS_PER_BAR)];
    const step = index % STEPS_PER_BAR;
    const leadOffset = bar.lead[step];
    const bassOffset = bar.bass[step];

    // Lead: square, fast arpeggio, short bite
    if (leadOffset !== null) {
      this.lead.frequency.setValueAtTime(midiToFreq(bar.rootMidi + leadOffset), at);
      setEnvelope(this.leadGain.gain, at, 0.14, stepSeconds * 0.85);
    }

    // Bass: triangle, root on every 4th step, longer sustain
    if (step % 4 === 0 && bassOffset !== null) {
      this.bass.frequency.setValueAtTime(midiToFreq(bar.rootMidi + bassOffset), at);
      setEnvelope(this.bassGain.gain, at, 0.18, stepSeconds * 4);
    }

    // Kick: noise burst on kick steps
    if (bar.kick[step]) {
      setEnvelope(this.noiseGain.gain, at, 0.09, stepSeconds * 0.6);
    }

    // Snare: sharper noise burst on snare steps
    if (bar.snare[step]) {
      setEnvelope(this.noiseGain.gain, at, 0.11, stepSeconds * 0.4);
    }

    // Extra hi-hat-like tick on off-beats (quiet noise)
    if (step % 2 === 1 && !bar.kick[step] && !bar.snare[step]) {
      setEnvelope(this.noiseGain.gain, at, 0.035, stepSeconds * 0.15);
    }
  }
}
