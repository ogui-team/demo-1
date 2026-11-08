/**
 * cheetahmen-sounds.ts — Sound effects for the cheetahmen action-platformer minigame.
 *
 * All samples are synthesized PCM WAV under client/src/assets/audio/ (see
 * scripts/generate-cheetahmen-audio.mjs). Nothing is downloaded; every sound
 * is deterministic and replay-safe.
 *
 * Usage:
 *   const sfx = new CheetahmenSounds(audioEngine);
 *   await sfx.preload();
 *   sfx.play('cheetah_attack_melee', pos, { category: 'weapon', volume: 0.7 });
 *   sfx.play('cheetah_hit_enemy', pos, { category: 'enemy', volume: 0.8 });
 *
 * Category mapping (caller decides, per engine convention):
 *   cheetah_attack_*      -> 'weapon'
 *   cheetah_hit_enemy     -> 'enemy'
 *   cheetah_enemy_defeated -> 'enemy'
 *   cheetah_boss_*        -> 'enemy'
 *   cheetah_player_hurt   -> 'enemy'
 *   cheetah_jump          -> 'footstep'
 *   cheetah_stage_clear   -> 'ui'
 *   cheetah_pickup        -> 'ui'
 *   cheetah_ui_*          -> 'ui'
 */

import { AudioEngine, SoundOptions } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

export const SOUND_KEYS = {
  // Combat
  attack_melee:   'cheetah_attack_melee',
  attack_ranged:  'cheetah_attack_ranged',
  hit_enemy:      'cheetah_hit_enemy',
  enemy_defeated: 'cheetah_enemy_defeated',
  boss_defeated:  'cheetah_boss_defeated',
  player_hurt:    'cheetah_player_hurt',
  // Movement
  jump:           'cheetah_jump',
  // Boss
  boss_slam:      'cheetah_boss_slam',
  boss_shoot:     'cheetah_boss_shoot',
  boss_shockwave: 'cheetah_boss_shockwave',
  // Progression / UI
  stage_clear:    'cheetah_stage_clear',
  pickup:         'cheetah_pickup',
  ui_confirm:     'cheetah_ui_confirm',
  ui_cancel:      'cheetah_ui_cancel',
} as const;

export type CheetahmenSoundKey = keyof typeof SOUND_KEYS;

export const PRELOAD_MANIFEST: Record<string, string> = {
  [SOUND_KEYS.attack_melee]:   '/assets/audio/cheetah_attack_melee.wav',
  [SOUND_KEYS.attack_ranged]:  '/assets/audio/cheetah_attack_ranged.wav',
  [SOUND_KEYS.hit_enemy]:      '/assets/audio/cheetah_hit_enemy.wav',
  [SOUND_KEYS.enemy_defeated]: '/assets/audio/cheetah_enemy_defeated.wav',
  [SOUND_KEYS.boss_defeated]:  '/assets/audio/cheetah_boss_defeated.wav',
  [SOUND_KEYS.player_hurt]:    '/assets/audio/cheetah_player_hurt.wav',
  [SOUND_KEYS.jump]:           '/assets/audio/cheetah_jump.wav',
  [SOUND_KEYS.boss_slam]:      '/assets/audio/cheetah_boss_slam.wav',
  [SOUND_KEYS.boss_shoot]:     '/assets/audio/cheetah_boss_shoot.wav',
  [SOUND_KEYS.boss_shockwave]: '/assets/audio/cheetah_boss_shockwave.wav',
  [SOUND_KEYS.stage_clear]:    '/assets/audio/cheetah_stage_clear.wav',
  [SOUND_KEYS.pickup]:         '/assets/audio/cheetah_pickup.wav',
  [SOUND_KEYS.ui_confirm]:     '/assets/audio/cheetah_ui_confirm.wav',
  [SOUND_KEYS.ui_cancel]:      '/assets/audio/cheetah_ui_cancel.wav',
};

export interface CheetahmenPosition {
  x: number;
  y: number;
  z: number;
}

export class CheetahmenSounds {
  private readonly audio: AudioEngine;

  constructor(audio: AudioEngine) {
    this.audio = audio;
  }

  preload(): Promise<void> {
    return this.audio.preload(PRELOAD_MANIFEST);
  }

  /**
   * Play a named cheetahmen sound effect at a world position.
   * Returns the SoundHandle, or null if the buffer failed to load.
   */
  play(
    key: CheetahmenSoundKey,
    position: CheetahmenPosition,
    opts: SoundOptions = {},
  ): ReturnType<AudioEngine['playAt']> {
    return this.audio.playAt(SOUND_KEYS[key], position, opts);
  }

  /** Play a 2D (non-positional) sound — UI, stage clear, music stings. */
  play2D(key: CheetahmenSoundKey, opts: SoundOptions = {}): ReturnType<AudioEngine['play']> {
    return this.audio.play(SOUND_KEYS[key], opts);
  }
}
