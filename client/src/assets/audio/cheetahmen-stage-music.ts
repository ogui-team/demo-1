/**
 * cheetahmen-stage-music.ts — per-stage Castlevania-style chiptune tracks.
 *
 * Every stage gets its own synthesized score (square lead + triangle bass +
 * noise percussion through one protected music voice). No assets downloaded;
 * everything is deterministic PCM synthesis on the AudioContext.
 *
 * Castlevania/SNES inspiration, cheetah-speed:
 *   Stage 1 — The Street:      150 BPM, driving D minor, upbeat action
 *   Stage 2 — The Climb:       112 BPM, climbing arpeggios, hopeful minor
 *   Stage 3 — The Keep:        176 BPM, dark aggressive boss battle
 *   Stage 4 — The Flooded:     96 BPM, sluggish watery feel, reverb-heavy
 *
 * Players are created lazily — only the active stage reserves a music voice.
 *
 * Usage:
 *   const stageMusic = new CheetahmenStageMusic(audioEngine);
 *   await stageMusic.init();
 *   stageMusic.playStage('stage_1');
 *   stageMusic.stop();
 *
 * Call playStage() whenever CheetahmenGame loads a stage; stop() on teardown.
 */

import { AudioEngine } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';
import type { MusicSynthVoice } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

function midiToFreq(note: number): number { return 440 * Math.pow(2, (note - 69) / 12); }

function setEnvelope(param: AudioParam, at: number, peak: number, duration: number): void {
  const end = at + Math.max(0.01, duration);
  param.cancelScheduledValues(at);
  param.setValueAtTime(0.0001, at);
  param.linearRampToValueAtTime(peak, at + 0.003);
  param.exponentialRampToValueAtTime(0.0001, end);
}

function createNoiseBuffer(context: AudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, 4096, context.sampleRate);
  const channel = buffer.getChannelData(0);
  let seed = 0xD4E1B5A7;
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
  hihat: readonly boolean[];
}

interface StageTrack {
  id: string;
  label: string;
  bpm: number;
  bars: readonly ChiptuneBar[];
}

/** Stage 1 — The Street. 150 BPM D minor, cheetah-speed disco action. Hard disco bass: syncopated root/fifth off-beats. */
const TRACK_STAGE_1: StageTrack = {
  id: 'stage_1',
  label: 'The Street',
  bpm: 150,
  bars: [
    {
      rootMidi: 50, // D3
      lead: [14, null, 17, null, 21, 19, 17, null, 24, null, 21, null, 19, null, 17, null],
      bass: [0, null, 7, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 47, // A2
      lead: [14, null, 17, null, 19, null, 21, null, 24, null, 21, null, 19, null, 17, null],
      bass: [7, null, 0, null, 5, null, 0, null, 7, null, 0, null, 5, null, 0, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 50, // D3
      lead: [14, null, 17, null, 21, null, 19, 17, 24, null, 21, null, 19, null, 17, null],
      bass: [0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null, 5, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 45, // A1 (lower)
      lead: [17, null, 19, null, 21, 19, 17, null, 24, null, 21, null, 19, null, 17, null],
      bass: [7, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
  ],
};

/** Stage 2 — The Climb. 112 BPM, climbing arpeggios, hopeful minor, hard disco bass. */
const TRACK_STAGE_2: StageTrack = {
  id: 'stage_2',
  label: 'The Climb',
  bpm: 112,
  bars: [
    {
      rootMidi: 53, // C3
      lead: [12, null, 15, null, 17, null, 19, null, 21, null, 19, null, 17, null, 15, null],
      bass: [0, null, 5, null, 7, null, 0, null, 0, null, 5, null, 7, null, 0, null],
      kick:   [true, false, true, false, false, false, true, false, true, false, true, false, false, false, true, false],
      snare:  [false, false, false, false, false, false, true, false, false, false, false, false, false, false, true, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 50, // D2
      lead: [15, null, 17, null, 19, null, 21, null, 24, null, 21, null, 19, null, 17, null],
      bass: [5, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null],
      kick:   [true, false, true, false, false, false, true, false, true, false, true, false, false, false, true, false],
      snare:  [false, false, false, false, false, false, true, false, false, false, false, false, false, false, true, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 53, // C3
      lead: [12, null, 14, null, 17, null, 19, null, 21, null, 19, null, 17, null, 14, null],
      bass: [0, null, 7, null, 5, null, 0, null, 0, null, 7, null, 5, null, 0, null],
      kick:   [true, false, true, false, false, false, true, false, true, false, true, false, false, false, true, false],
      snare:  [false, false, false, false, false, false, true, false, false, false, false, false, false, false, true, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 48, // A1
      lead: [15, null, 17, null, 19, null, 21, null, 24, null, 21, null, 19, null, 17, null],
      bass: [7, null, 0, null, 5, null, 0, null, 7, null, 0, null, 5, null, 0, null],
      kick:   [true, false, true, false, false, false, true, false, true, false, true, false, false, false, true, false],
      snare:  [false, false, false, false, false, false, true, false, false, false, false, false, false, false, true, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
  ],
};

/** Stage 3 — The Keep. 176 BPM, dark aggressive boss battle, hard disco bass. */
const TRACK_STAGE_3: StageTrack = {
  id: 'stage_3',
  label: 'The Keep',
  bpm: 176,
  bars: [
    {
      rootMidi: 45, // A1
      lead: [21, null, 24, null, 28, 26, 24, null, 31, null, 28, null, 26, null, 24, null],
      bass: [0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null, 5, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 42, // E1
      lead: [21, null, 24, null, 26, null, 28, null, 31, null, 28, null, 26, null, 24, null],
      bass: [5, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 45, // A1
      lead: [21, null, 24, null, 28, null, 26, 24, 31, null, 28, null, 26, null, 24, null],
      bass: [0, null, 5, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
    {
      rootMidi: 40, // E0 (lower)
      lead: [24, null, 26, null, 28, 26, 24, null, 31, null, 28, null, 26, null, 24, null],
      bass: [7, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
    },
  ],
};

/** Stage 4 — The Flooded Ruins. 96 BPM, sluggish watery feel, hard disco bass. */
const TRACK_STAGE_4: StageTrack = {
  id: 'stage_4',
  label: 'The Flooded Ruins',
  bpm: 96,
  bars: [
    {
      rootMidi: 48, // C2
      lead: [12, null, null, 15, null, null, 17, null, 19, null, null, 17, null, null, 15, null],
      bass: [0, null, 5, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false],
    },
    {
      rootMidi: 45, // A1
      lead: [15, null, null, 17, null, null, 19, null, 21, null, null, 19, null, null, 17, null],
      bass: [5, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false],
    },
    {
      rootMidi: 48, // C2
      lead: [12, null, null, 14, null, null, 15, null, 17, null, null, 15, null, null, 14, null],
      bass: [0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null, 5, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false],
    },
    {
      rootMidi: 43, // G1
      lead: [15, null, null, 17, null, null, 19, null, 21, null, null, 19, null, null, 17, null],
      bass: [7, null, 0, null, 7, null, 0, null, 5, null, 0, null, 7, null, 0, null],
      kick:   [true, false, true, false, true, false, true, false, true, false, true, false, true, false, true, false],
      snare:  [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat:  [false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false],
    },
  ],
};

const TRACKS: readonly StageTrack[] = [TRACK_STAGE_1, TRACK_STAGE_2, TRACK_STAGE_3, TRACK_STAGE_4];
const TRACK_BY_ID = new Map(TRACKS.map((t) => [t.id, t]));

const STEPS_PER_BAR = 16;
const LOOKAHEAD_SECONDS = 0.15;
const MAX_STEPS_PER_UPDATE = 8;

export interface BeatPosition {
  x: number;
  y: number;
  z: number;
}

/** One active stage track — owns its synth voice and sequencer state. */
class StageTrackPlayer {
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
  private __bars!: readonly ChiptuneBar[];
  private __bpm!: number;

  constructor(audioEngine: AudioEngine, track: StageTrack, position: BeatPosition) {
    const voice = audioEngine.startMusicSynth(0.85);
    if (!voice) {
      throw new Error(`[CheetahmenStageMusic] Music voice budget refused for "${track.id}"`);
    }
    this.voice = voice;
    this.context = voice.context;
    this.__bars = track.bars;
    this.__bpm = track.bpm;

    this.lead = this.context.createOscillator();
    this.lead.type = 'square';
    this.lead.frequency.value = midiToFreq(track.bars[0].rootMidi + 12);
    this.leadGain = this.context.createGain();
    this.leadGain.gain.value = 0.0001;
    this.lead.connect(this.leadGain);
    this.leadGain.connect(voice.output);
    this.lead.start(0);
    this.registerSource(this.lead);

    this.bass = this.context.createOscillator();
    this.bass.type = 'triangle';
    this.bass.frequency.value = midiToFreq(track.bars[0].rootMidi - 12);
    this.bassGain = this.context.createGain();
    this.bassGain.gain.value = 0.0001;
    this.bass.connect(this.bassGain);
    this.bassGain.connect(voice.output);
    this.bass.start(0);
    this.registerSource(this.bass);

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
    const stepSeconds = 60 / this.__bpm / 4;
    const now = this.context.currentTime;
    if (this.nextStepTime < now) {
      const missed = Math.floor((now - this.nextStepTime) / stepSeconds) + 1;
      this.stepIndex = (this.stepIndex + missed) % (this.__bars.length * STEPS_PER_BAR);
      this.nextStepTime += missed * stepSeconds;
    }

    const horizon = now + LOOKAHEAD_SECONDS;
    let scheduled = 0;
    while (this.nextStepTime < horizon && scheduled < MAX_STEPS_PER_UPDATE) {
      this.scheduleStep(this.stepIndex, this.nextStepTime, stepSeconds);
      this.stepIndex = (this.stepIndex + 1) % (this.__bars.length * STEPS_PER_BAR);
      this.nextStepTime += stepSeconds;
      scheduled += 1;
    }
  }

  private registerSource(source: AudioScheduledSourceNode): void {
    this.sources.push(source);
    this.voice.registerSource(source);
  }

  private scheduleStep(index: number, at: number, stepSeconds: number): void {
    const barIndex = Math.floor(index / STEPS_PER_BAR);
    const bar = this.__bars[barIndex];
    const step = index % STEPS_PER_BAR;
    const leadOffset = bar.lead[step];
    const bassOffset = bar.bass[step];

    if (leadOffset !== null) {
      this.lead.frequency.setValueAtTime(midiToFreq(bar.rootMidi + leadOffset), at);
      setEnvelope(this.leadGain.gain, at, 0.13, stepSeconds * 0.85);
    }

    if (bassOffset !== null) {
      this.bass.frequency.setValueAtTime(midiToFreq(bar.rootMidi + bassOffset), at);
      setEnvelope(this.bassGain.gain, at, 0.17, stepSeconds * 0.9);
    }

    if (bar.kick[step]) {
      setEnvelope(this.noiseGain.gain, at, 0.095, stepSeconds * 0.6);
    }

    if (bar.snare[step]) {
      setEnvelope(this.noiseGain.gain, at, 0.115, stepSeconds * 0.4);
    }

    if (step % 2 === 1 && !bar.kick[step] && !bar.snare[step] && bar.hihat[step]) {
      setEnvelope(this.noiseGain.gain, at, 0.04, stepSeconds * 0.15);
    }
  }
}

/**
 * CheetahmenStageMusic — stage-specific Castlevania-style chiptune.
 *
 * Owns no AudioEngine of its own — receives one shared engine so all stage
 * tracks compete fairly for the music voice budget. Players are created
 * lazily so only the active stage reserves a voice.
 */
export class CheetahmenStageMusic {
  private readonly audioEngine: AudioEngine;
  private readonly players = new Map<string, StageTrackPlayer>();
  private activeId: string | null = null;
  private position: BeatPosition = { x: 0, y: 0, z: 0 };

  constructor(audioEngine: AudioEngine) {
    this.audioEngine = audioEngine;
  }

  /** Preload all stage tracks (no-op — synthesized, kept for API parity). */
  async init(): Promise<void> {
    await Promise.resolve();
  }

  /** Play the track for the given stage id. Stops any previously playing track. */
  playStage(stageId: string): void {
    const track = TRACK_BY_ID.get(stageId);
    if (!track) {
      console.warn(`[CheetahmenStageMusic] Unknown stage id "${stageId}" — no track.`);
      return;
    }
    if (this.activeId === stageId) return;
    this.stop();
    let player = this.players.get(stageId);
    if (!player) {
      player = new StageTrackPlayer(this.audioEngine, track, this.position);
      this.players.set(stageId, player);
    }
    player.start();
    this.activeId = stageId;
  }

  /** Stop the currently playing stage track. */
  stop(): void {
    if (this.activeId) {
      const player = this.players.get(this.activeId);
      player?.stop();
      this.activeId = null;
    }
  }

  setPosition(pos: BeatPosition): void {
    this.position = pos;
  }

  isPlaying(stageId?: string): boolean {
    if (stageId) return (this.activeId === stageId && this.players.get(stageId)?.isRunning()) ?? false;
    return (this.activeId !== null && this.players.get(this.activeId)?.isRunning()) ?? false;
  }

  /** Call each frame from the game loop. */
  update(): void {
    for (const player of this.players.values()) {
      player.update();
    }
  }

  /** Drop every voice and node. Call on minigame teardown. */
  dispose(): void {
    this.stop();
    for (const player of this.players.values()) {
      player.stop();
    }
    this.players.clear();
    this.activeId = null;
  }
}

/** Track label lookup for UI/debug. */
export function getStageTrackLabel(stageId: string): string {
  return TRACK_BY_ID.get(stageId)?.label ?? stageId;
}

export type StageMusicTrackId = typeof TRACKS[number]['id'];
