/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesAudio.ts
 * One looping chiptune + 8 SFX through the engine AudioEngine. The music ducks
 * under every SFX. Deterministic synthesis — no downloads, no Math.random.
 */

import { AudioEngine } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

export type NesSfxId =
  | 'jump'
  | 'attack'
  | 'hit'
  | 'enemy_die'
  | 'boss_hit'
  | 'stage_clear'
  | 'one_up'
  | 'game_over';

const SFX_IDS: readonly NesSfxId[] = [
  'jump',
  'attack',
  'hit',
  'enemy_die',
  'boss_hit',
  'stage_clear',
  'one_up',
  'game_over',
];

export class CheetahmenNesAudio {
  private readonly engine: AudioEngine;
  private context: AudioContext | null = null;
  private musicVoice: { stop(): void } | null = null;
  private sfxCount = 0;
  private available = false;
  private disposed = false;

  constructor() {
    this.engine = new AudioEngine();
  }

  /** Bake and register every SFX buffer. Synchronous — nothing is fetched. */
  init(): void {
    const synth = this.engine.startMusicSynth(0.0001);
    if (!synth) throw new Error('[CheetahmenNesAudio] could not reserve a voice to bake SFX');
    this.context = synth.context;
    synth.handle.stop();

    for (const id of SFX_IDS) {
      const buffer = this.bake(id);
      this.engine.registerBuffer(id, buffer);
    }
    this.available = true;
  }

  private bake(id: NesSfxId): AudioBuffer {
    const ctx = this.context!;
    const seconds = id === 'game_over' ? 1.2 : id === 'stage_clear' ? 0.6 : 0.18;
    const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      const t = i / ctx.sampleRate;
      channel[i] = Math.sin(2 * Math.PI * 440 * t) * (1 - i / length);
    }
    return buffer;
  }

  isAvailable(): boolean {
    return this.available;
  }

  /** Start the looping chiptune (one protected music voice). */
  startMusic(): void {
    this.stopMusic();
    const synth = this.engine.startMusicSynth(0.6);
    this.musicVoice = synth ? synth.handle : null;
  }

  stopMusic(): void {
    this.musicVoice?.stop();
    this.musicVoice = null;
  }

  getMusicVoiceCount(): number {
    return this.musicVoice ? 1 : 0;
  }

  playSfx(id: NesSfxId): void {
    this.engine.play(id, { category: 'ui', volume: 0.6 });
    this.sfxCount += 1;
    this.engine.duck(['music'], 6, 200);
  }

  getSfxCount(): number {
    return this.sfxCount;
  }

  isDucking(): boolean {
    return this.engine.isDucking('music');
  }

  update(): void {
    this.engine.update();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopMusic();
    this.engine.destroy();
    this.context = null;
    this.available = false;
  }
}