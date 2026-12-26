/**
 * client/src/games/minigames/cheetahmen/CheetahmenAudio.ts
 * Per-stage music + SFX for the cheetahmen minigame, played through the engine
 * AudioEngine.
 *
 * Everything is deterministic synthesis — no downloads, no Math.random:
 *   - Music: one protected music voice per track
 *     (AudioEngine.startMusicSynth) with a square lead, triangle bass and
 *     noise percussion, stepped by a chiptune sequencer advanced from
 *     update(). Stage tracks loop; game_over plays once.
 *   - SFX: PCM buffers baked from summed sines and an LCG noise source, then
 *     registered with AudioEngine.registerBuffer and played through
 *     playAt/play so voice budget, panning, categories and positional audio
 *     still apply. Pitch jitter is hashed from (soundId, sequence), so
 *     replays stay bit-identical.
 *
 * init() is synchronous — nothing is fetched. Every id is explicit: an
 * unknown music or sound id is warned and ignored, never silently
 * substituted (doctrine: no black-hole classifier default). The module owns
 * no scene-graph resources, so there are no geometries or materials to
 * register with ctx.registerTeardown; dispose() releases the AudioEngine
 * and its AudioContext.
 */

import * as THREE from 'three';
import { AudioEngine, type SoundCategory, type SoundHandle, type SoundOptions } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';
import { hashString } from '@engine/2-systems/gameplay/systems/feel/Deterministic';
import type { CheetahmenMusicId, CheetahmenSoundId } from './CheetahmenTypes';
import type { StageType } from './CheetahmenTypes';

// ─── Deterministic primitives — pure functions, no Math.random ──────────────

/** LCG stream: the same seed always yields the same sequence, on every engine. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** 5 ms attack then exponential decay; zero at and after `dur`. */
function env(t: number, tau: number, dur: number): number {
  const attack = 0.005;
  if (t >= dur || t < 0) return 0;
  const a = t <= attack ? t / attack : 1;
  return a * Math.exp(-Math.max(0, t - attack) / tau);
}

function osc(freq: number): (t: number) => number {
  return (t) => Math.sin(2 * Math.PI * freq * t);
}

function square(freq: number): (t: number) => number {
  const s = osc(freq);
  return (t) => s(t) + 0.5 * s(t * 3) + 0.25 * s(t * 5);
}

function sawish(freq: number): (t: number) => number {
  const s = osc(freq);
  return (t) => s(t) + 0.5 * s(t * 2) + (1 / 3) * s(t * 3);
}

function sweep(f0: number, f1: number, dur: number): (t: number) => number {
  return (t) => {
    if (t >= dur) return 0;
    const phase = 2 * Math.PI * (f0 * t + ((f1 - f0) * t * t) / (2 * dur));
    return Math.sin(phase);
  };
}

function arpeggio(notes: readonly number[], durPerNote: number, tau: number): (t: number) => number {
  const dur = notes.length * durPerNote;
  return (t) => {
    if (t >= dur) return 0;
    const i = Math.min(notes.length - 1, Math.floor(t / durPerNote));
    const tt = t - i * durPerNote;
    return env(tt, tau, durPerNote) * Math.sin(2 * Math.PI * midiToFreq(notes[i]) * tt);
  };
}

function mix(...fns: Array<(t: number) => number>): (t: number) => number {
  return (t) => {
    let sum = 0;
    for (const fn of fns) sum += fn(t);
    return sum;
  };
}

function render(context: AudioContext, seconds: number, sample: (t: number) => number): AudioBuffer {
  const length = Math.max(1, Math.floor(context.sampleRate * seconds));
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) channel[i] = sample(i / context.sampleRate);
  return buffer;
}

function normalize(buffer: AudioBuffer): AudioBuffer {
  const channel = buffer.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i]));
  if (peak > 1) {
    for (let i = 0; i < channel.length; i++) channel[i] /= peak;
  }
  return buffer;
}

/** Deterministic noise baked once per sound (seed derived from the sound id). */
function noise(context: AudioContext, seconds: number, seed: number): AudioBuffer {
  const roll = lcg(seed);
  const length = Math.max(1, Math.floor(context.sampleRate * seconds));
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) channel[i] = roll();
  return buffer;
}

// ─── SFX ────────────────────────────────────────────────────────────────────

interface SfxSpec {
  readonly category: SoundCategory;
  readonly volume: number;
  readonly build: (context: AudioContext) => AudioBuffer;
}

const SFX: Record<CheetahmenSoundId, SfxSpec> = {
  jump: {
    category: 'footstep',
    volume: 0.5,
    build: (context) => {
      const roll = lcg(hashString('jump_noise'));
      return normalize(render(context, 0.16, (t) => {
        const e = env(t, 0.08, 0.16);
        const phase = 2 * Math.PI * (150 * t + (370 * t * t) / (2 * 0.16));
        return e * (Math.sin(phase) * 0.85 + roll() * 0.12);
      }))
    },
  },
  attack_normal: {
    category: 'weapon',
    volume: 0.7,
    build: (context) => {
      const roll = lcg(hashString('attack_normal'));
      return normalize(render(context, 0.12, (t) => {
        const e = env(t, 0.05, 0.12);
        const s = (f: number) => Math.sin(2 * Math.PI * f * t);
        return e * ((s(200) + 0.5 * s(600)) * 0.65 + (t < 0.025 ? roll() * 0.5 : 0));
      }))
    },
  },
  attack_special: {
    category: 'weapon',
    volume: 0.85,
    build: (context) => {
      const roll = lcg(hashString('attack_special'));
      return normalize(render(context, 0.26, (t) => {
        const e = env(t, 0.12, 0.26);
        const s = (f: number) => Math.sin(2 * Math.PI * f * t);
        return e * ((s(130) + 0.5 * s(195)) * 0.7 + (t < 0.04 ? roll() * 0.45 : 0));
      }))
    },
  },
  enemy_hit: {
    category: 'enemy',
    volume: 0.8,
    build: (context) => {
      const roll = lcg(hashString('enemy_hit'));
      return normalize(render(context, 0.16, (t) => {
        const e = env(t, 0.07, 0.16);
        return e * (sawish(110)(t) * 0.6 + (t < 0.04 ? roll() * 0.5 : 0));
      }))
    },
  },
  enemy_defeated: {
    category: 'enemy',
    volume: 0.75,
    build: (context) => normalize(render(context, 0.4, arpeggio([587, 698, 880, 1047], 0.1, 0.11))) ,
  },
  stage_clear: {
    category: 'ui',
    volume: 0.7,
    build: (context) => normalize(render(context, 0.6, arpeggio([523, 659, 784, 1047, 1318], 0.12, 0.14))) ,
  },
  boss_hit: {
    category: 'enemy',
    volume: 0.85,
    build: (context) => {
      const roll = lcg(hashString('boss_hit'));
      return normalize(render(context, 0.4, (t) => {
        const e = env(t, 0.18, 0.4);
        return e * (Math.sin(2 * Math.PI * 55 * t) * 0.6 + roll() * 0.35);
      }))
    },
  },
  boss_defeated: {
    category: 'enemy',
    volume: 0.8,
    build: (context) => normalize(render(context, 0.7, arpeggio([988, 880, 784, 659, 523], 0.14, 0.13))) ,
  },
  cheetah_death: {
    category: 'enemy',
    volume: 0.7,
    build: (context) => {
      const roll = lcg(hashString('cheetah_death'));
      return normalize(render(context, 1.2, (t) => {
        const e = env(t, 0.5, 1.2);
        const phase = 2 * Math.PI * (110 * t + (0 - 110) * t * t / (2 * 1.2));
        return e * (Math.sin(phase) * 0.4 + roll() * 0.5);
      }))
    },
  },
  scream: {
    category: 'enemy',
    volume: 0.9,
    build: (context) => {
      const roll = lcg(hashString('scream'));
      return normalize(render(context, 1.1, (t) => {
        const e = env(t, 0.4, 1.1);
        return e * roll() * (0.55 + 0.45 * Math.sin(2 * Math.PI * 18 * t));
      }))
    },
  },
  hookshot: {
    category: 'weapon',
    volume: 0.6,
    build: (context) => normalize(render(context, 0.4, sweep(280, 1500, 0.4))) ,
  },
  door_open: {
    category: 'ui',
    volume: 0.5,
    build: (context) => {
      return normalize(render(context, 1.0, (t) => {
        const e = env(t, 0.5, 1.0);
        const s = (f: number) => Math.sin(2 * Math.PI * f * t);
        return e * (s(880) * 1.0 + s(1320) * 0.7 + s(1760) * 0.5);
      }));
    },
  },
};

// ─── Music ──────────────────────────────────────────────────────────────────

const STEPS_PER_BAR = 16;
const LOOKAHEAD_SECONDS = 0.15;
const MAX_STEPS_PER_UPDATE = 8;

interface Bar {
  readonly rootMidi: number;
  readonly lead: readonly (number | null)[];
  readonly bass: readonly (number | null)[];
  readonly kick: readonly boolean[];
  readonly snare: readonly boolean[];
  readonly hihat: readonly boolean[];
}

interface Track {
  readonly id: CheetahmenMusicId;
  readonly bpm: number;
  readonly bars: readonly Bar[];
  readonly loop: boolean;
}

const KICK_FOUR = [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false];
const KICK_ONE = [true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false];
const SNARE = [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false];
const HH_EIGHTH = [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true];
const HH_SIXTH = [false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false];

function bar(
  rootMidi: number,
  lead: readonly (number | null)[],
  bass: readonly (number | null)[],
  kick: readonly boolean[],
  snare: readonly boolean[],
  hihat: readonly boolean[],
): Bar {
  return { rootMidi, lead, bass, kick, snare, hihat };
}

const TRACKS: readonly Track[] = [
  {
    id: 'menu',
    bpm: 96,
    loop: true,
    bars: [
      bar(48, [12,null,14,null,16,null,17,null,19,null,17,null,16,null,14,null], [0,null,null,null,0,null,null,null,0,null,null,null,0,null,null], KICK_ONE, SNARE, HH_SIXTH),
      bar(53, [14,null,16,null,17,null,19,null,21,null,19,null,17,null,16,null], [5,null,null,null,5,null,null,null,5,null,null,null,5,null,null], KICK_ONE, SNARE, HH_SIXTH),
      bar(48, [12,null,14,null,16,null,17,null,19,null,17,null,16,null,14,null], [0,null,null,null,0,null,null,null,0,null,null,null,0,null,null], KICK_ONE, SNARE, HH_SIXTH),
      bar(43, [14,null,12,null,14,null,16,null,17,null,14,null,12,null,14,null], [0,null,null,null,0,null,null,null,0,null,null,null,0,null,null], KICK_ONE, SNARE, HH_SIXTH),
    ],
  },
  {
    id: 'stage_beat_em_up',
    bpm: 150,
    loop: true,
    bars: [
      bar(50, [14,null,17,null,21,19,17,null,24,null,21,null,19,null,17,null], [0,null,7,null,0,null,7,null,0,null,5,null,0,null,7,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(47, [14,null,17,null,19,null,21,null,24,null,21,null,19,null,17,null], [7,null,0,null,5,null,0,null,7,null,0,null,5,null,0,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(50, [14,null,17,null,21,null,19,17,24,null,21,null,19,null,17,null], [0,null,7,null,0,null,5,null,0,null,7,null,0,null,5,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(45, [17,null,19,null,21,19,17,null,24,null,21,null,19,null,17,null], [7,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], KICK_FOUR, SNARE, HH_EIGHTH),
    ],
  },
  {
    id: 'stage_platformer',
    bpm: 112,
    loop: true,
    bars: [
      bar(53, [12,null,15,null,17,null,19,null,21,null,19,null,17,null,15,null], [0,null,5,null,7,null,0,null,0,null,5,null,7,null,0,null], [true,false,true,false,false,false,true,false,true,false,true,false,false,false,true,false], SNARE, HH_EIGHTH),
      bar(50, [15,null,17,null,19,null,21,null,24,null,21,null,19,null,17,null], [5,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], [true,false,true,false,false,false,true,false,true,false,true,false,false,false,true,false], SNARE, HH_EIGHTH),
      bar(53, [12,null,14,null,17,null,19,null,21,null,19,null,17,null,14,null], [0,null,7,null,5,null,0,null,0,null,7,null,5,null,0,null], [true,false,true,false,false,false,true,false,true,false,true,false,false,false,true,false], SNARE, HH_EIGHTH),
      bar(48, [15,null,17,null,19,null,21,null,24,null,21,null,19,null,17,null], [7,null,0,null,5,null,0,null,7,null,0,null,5,null,0,null], [true,false,true,false,false,false,true,false,true,false,true,false,false,false,true,false], SNARE, HH_EIGHTH),
    ],
  },
  {
    id: 'stage_boss',
    bpm: 176,
    loop: true,
    bars: [
      bar(45, [21,null,24,null,28,26,24,null,31,null,28,null,26,null,24,null], [0,null,7,null,0,null,5,null,0,null,7,null,0,null,5,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(42, [21,null,24,null,26,null,28,null,31,null,28,null,26,null,24,null], [5,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(45, [21,null,24,null,28,null,26,24,31,null,28,null,26,null,24,null], [0,null,5,null,0,null,7,null,0,null,5,null,0,null,7,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(40, [24,null,26,null,28,26,24,null,31,null,28,null,26,null,24,null], [7,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], KICK_FOUR, SNARE, HH_EIGHTH),
    ],
  },
  {
    id: 'stage_end_boss',
    bpm: 200,
    loop: true,
    bars: [
      bar(40, [24,null,26,null,28,null,31,null,33,null,31,null,28,null,26,null], [0,null,7,null,0,null,5,null,0,null,7,null,0,null,5,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(35, [24,null,26,null,28,null,31,null,33,null,31,null,28,null,26,null], [5,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(40, [28,null,31,null,33,null,36,null,38,null,36,null,33,null,31,null], [0,null,5,null,0,null,7,null,0,null,5,null,0,null,7,null], KICK_FOUR, SNARE, HH_EIGHTH),
      bar(35, [31,null,28,null,26,null,24,null,21,null,24,null,26,null,28,null], [7,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], KICK_FOUR, SNARE, HH_EIGHTH),
    ],
  },
  {
    id: 'game_over',
    bpm: 84,
    loop: false,
    bars: [
      bar(48, [14,null,12,null,10,null,9,null,7,null,5,null,4,null,2,null,0,null], [0,null,7,null,5,null,0,null,0,null,7,null,5,null,0,null], KICK_ONE, SNARE, HH_SIXTH),
      bar(43, [12,null,10,null,9,null,7,null,5,null,4,null,2,null,0,null,-2,null], [5,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], KICK_ONE, SNARE, HH_SIXTH),
      bar(40, [10,null,9,null,7,null,5,null,4,null,2,null,0,null,-2,null,-3,null], [0,null,7,null,5,null,0,null,0,null,7,null,5,null,0,null], KICK_ONE, SNARE, HH_SIXTH),
      bar(35, [7,null,5,null,4,null,2,null,0,null,-2,null,-3,null,-5,null,-7,null], [7,null,0,null,7,null,0,null,5,null,0,null,7,null,0,null], KICK_ONE, SNARE, HH_SIXTH),
    ],
  },
];

const TRACK_BY_ID = new Map<CheetahmenMusicId, Track>(TRACKS.map((t) => [t.id, t]));

function setGainEnvelope(param: AudioParam, at: number, peak: number, duration: number): void {
  const end = at + Math.max(0.01, duration);
  param.cancelScheduledValues(at);
  param.setValueAtTime(0.0001, at);
  param.linearRampToValueAtTime(peak, at + 0.003);
  param.exponentialRampToValueAtTime(0.0001, end);
}

class MusicPlayer {
  private readonly context: AudioContext;
  private readonly track: Track;
  private readonly voice: SoundHandle;
  private readonly lead: OscillatorNode;
  private readonly leadGain: GainNode;
  private readonly bass: OscillatorNode;
  private readonly bassGain: GainNode;
  private readonly noise: AudioBufferSourceNode;
  private readonly noiseGain: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private nextStepTime: number;
  private stepIndex = 0;
  private readonly totalSteps: number;
  private stopped = false;

  constructor(audioEngine: AudioEngine, track: Track) {
    const synth = audioEngine.startMusicSynth(0.72);
    if (!synth) {
      throw new Error(`[CheetahmenAudio] Music voice budget refused for "${track.id}"`);
    }
    this.voice = synth.handle;
    this.context = synth.context;
    this.track = track;
    this.totalSteps = track.bars.length * STEPS_PER_BAR;

    this.lead = this.context.createOscillator();
    this.lead.type = 'square';
    this.lead.frequency.value = midiToFreq(track.bars[0].rootMidi + 12);
    this.leadGain = this.context.createGain();
    this.leadGain.gain.value = 0.0001;
    this.lead.connect(this.leadGain);
    this.leadGain.connect(synth.output);
    this.lead.start(0);
    synth.registerSource(this.lead);

    this.bass = this.context.createOscillator();
    this.bass.type = 'triangle';
    this.bass.frequency.value = midiToFreq(track.bars[0].rootMidi - 12);
    this.bassGain = this.context.createGain();
    this.bassGain.gain.value = 0.0001;
    this.bass.connect(this.bassGain);
    this.bassGain.connect(synth.output);
    this.bass.start(0);
    synth.registerSource(this.bass);

    this.noise = this.context.createBufferSource();
    this.noise.buffer = noise(this.context, 2, 0xC3E774A7);
    this.noise.loop = true;
    this.noiseGain = this.context.createGain();
    this.noiseGain.gain.value = 0.0001;
    this.noise.connect(this.noiseGain);
    this.noiseGain.connect(synth.output);
    this.noise.start(0);
    synth.registerSource(this.noise);

    this.nextStepTime = this.context.currentTime + 0.05;
  }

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
    this.sources.length = 0;
    this.leadGain.disconnect();
    this.bassGain.disconnect();
    this.noiseGain.disconnect();
    this.voice.stop();
  }

  update(): void {
    if (this.stopped) return;
    const stepSeconds = 60 / this.track.bpm / 4;
    const now = this.context.currentTime;
    if (this.nextStepTime < now) {
      const missed = Math.floor((now - this.nextStepTime) / stepSeconds) + 1;
      this.stepIndex = (this.stepIndex + missed) % this.totalSteps;
      this.nextStepTime += missed * stepSeconds;
      if (!this.track.loop && this.stepIndex === 0) {
        this.stop();
        return;
      }
    }
    const horizon = now + LOOKAHEAD_SECONDS;
    let scheduled = 0;
    while (this.nextStepTime < horizon && scheduled < MAX_STEPS_PER_UPDATE) {
      this.scheduleStep(this.stepIndex, this.nextStepTime, stepSeconds);
      this.stepIndex = (this.stepIndex + 1) % this.totalSteps;
      this.nextStepTime += stepSeconds;
      scheduled += 1;
      if (!this.track.loop && this.stepIndex === 0) {
        this.stop();
        return;
      }
    }
  }

  private scheduleStep(index: number, at: number, stepSeconds: number): void {
    const bar = this.track.bars[Math.floor(index / STEPS_PER_BAR)];
    const step = index % STEPS_PER_BAR;
    const leadOffset = bar.lead[step];
    const bassOffset = bar.bass[step];

    if (leadOffset !== null) {
      this.lead.frequency.setValueAtTime(midiToFreq(bar.rootMidi + leadOffset), at);
      setGainEnvelope(this.leadGain.gain, at, 0.1, stepSeconds * 0.8);
    }
    if (bassOffset !== null) {
      this.bass.frequency.setValueAtTime(midiToFreq(bar.rootMidi + bassOffset), at);
      setGainEnvelope(this.bassGain.gain, at, 0.15, stepSeconds * 0.9);
    }
    if (bar.kick[step]) {
      setGainEnvelope(this.noiseGain.gain, at, 0.09, stepSeconds * 0.6);
    }
    if (bar.snare[step]) {
      setGainEnvelope(this.noiseGain.gain, at, 0.11, stepSeconds * 0.4);
    }
    if (bar.hihat[step] && !bar.kick[step] && !bar.snare[step]) {
      setGainEnvelope(this.noiseGain.gain, at, 0.035, stepSeconds * 0.15);
    }
  }
}

// ─── CheetahmenAudio ────────────────────────────────────────────────────────

export class CheetahmenAudio {
  private readonly audioEngine: AudioEngine;
  private context: AudioContext | null = null;
  private readonly buffers: Map<CheetahmenSoundId, AudioBuffer> = new Map();
  private _sfxSequence = 0;
  private _music: MusicPlayer | null = null;
  private _musicId: CheetahmenMusicId | null = null;
  private _disposed = false;

  constructor() {
    this.audioEngine = new AudioEngine();
  }

  /** Build the engine and bake every SFX into a PCM buffer. Synchronous — nothing is fetched. */
  init(): void {
    const synth = this.audioEngine.startMusicSynth(0.0001);
    if (!synth) {
      throw new Error('[CheetahmenAudio] Could not reserve a voice to bake SFX');
    }
    this.context = synth.context;
    synth.handle.stop();

    for (const [id, spec] of Object.entries(SFX)) {
      this.buffers.set(id as CheetahmenSoundId, spec.build(this.context!));
    }
  }

  /** Start the named stage music track, stopping whatever was playing before. */
  startMusic(trackId: string): void {
    this.stopMusic();
    const track = TRACK_BY_ID.get(trackId as CheetahmenMusicId);
    if (!track) {
      console.warn(`[CheetahmenAudio] Unknown music track "${trackId}" — silence.`);
      return;
    }
    const player = new MusicPlayer(this.audioEngine, track);
    player.start();
    this._music = player;
    this._musicId = track.id;
  }

  /** Stop all music. */
  stopMusic(): void {
    this._music?.stop();
    this._music = null;
    this._musicId = null;
  }

  /** Play the named SFX at a world position (positional when given, 2D otherwise). */
  play(soundId: string, position?: THREE.Vector3): void {
    const spec = SFX[soundId as CheetahmenSoundId];
    const buffer = this.buffers.get(soundId as CheetahmenSoundId);
    if (!spec || !buffer) {
      console.warn(`[CheetahmenAudio] Sound "${soundId}" is not available`);
      return;
    }
    const opts: SoundOptions = {
      category: spec.category,
      volume: spec.volume,
      pitchJitter: 0.25,
      playbackSalt: hashString(soundId),
      playbackSaltB: this._sfxSequence++,
    };
    if (position) {
      this.audioEngine.playAt(soundId, position, opts);
    } else {
      this.audioEngine.play(soundId, opts);
    }
  }

  /** Pump the engine and advance the music sequencer once per tick. */
  update(): void {
    this.audioEngine.update();
    this._music?.update();
  }

  /** Release the music voice, the engine context and every baked buffer. Idempotent — the game and the singleton both dispose it. */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.stopMusic();
    this.audioEngine.destroy();
    this.buffers.clear();
    this.context = null;
  }
}

/** Singleton used by CheetahmenGame. Created once at setup, disposed at teardown. */
let _audio: CheetahmenAudio | null = null;

export function getCheetahmenAudio(): CheetahmenAudio {
  if (!_audio) _audio = new CheetahmenAudio();
  return _audio;
}

export function disposeCheetahmenAudio(): void {
  _audio?.dispose();
  _audio = null;
}

/** Map a stage type to its music track — every StageType handled explicitly. */
export function musicIdForStageType(type: StageType): CheetahmenMusicId {
  switch (type) {
    case 'beat-em-up': return 'stage_beat_em_up';
    case 'platformer': return 'stage_platformer';
    case 'boss': return 'stage_boss';
    case 'end-boss': return 'stage_end_boss';
    case 'water': return 'stage_beat_em_up';
  }
  throw new Error(`[CheetahmenAudio] Unknown stage type "${type as string}" — no music track.`);
}






