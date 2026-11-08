/**
 * client/src/assets/audio/index.ts — Audio-Beats für Engine und Aurelia-Modus.
 *
 * Exportiert die beiden Beat-Sequencer. Jeder Sequencer verwaltet sein eigenes
 * Sample-Set (WAV unter client/src/assets/audio/) und spielt über die
 * AudioEngine (3D-positional, Voice-Budget, Kategorie-Gain).
 *
 * Usage:
 *   import { EngineBeats, AureliaBeats } from '@engine/assets/audio';
 *   const engine = new EngineBeats(audioEngine, { x: 0, y: 0, z: 0 });
 *   await engine.preload();
 *   engine.start();
 *
 *   const aurelia = new AureliaBeats(audioEngine, { x: 10, y: 2, z: -5 });
 *   await aurelia.preload();
 *   aurelia.start();
 */
export { EngineBeats, type BeatPosition as EngineBeatPosition } from './engine-beats';
export { AureliaBeats, type BeatPosition as AureliaBeatPosition } from './aurelia-beats';
export { CombatSounds, type CombatPosition, type CombatSoundKey, SOUND_KEYS as COMBAT_SOUND_KEYS, VARIANTS as COMBAT_SOUND_VARIANTS } from './combat-sounds';
export { CheetahmenSounds, type CheetahmenPosition, type CheetahmenSoundKey, SOUND_KEYS as CHEETAHMEN_SOUND_KEYS } from './cheetahmen-sounds';
export { CheetahmenBeats, type BeatPosition as CheetahmenBeatPosition } from './cheetahmen-beats';
export { CheetahmenChiptune, type BeatPosition as CheetahmenChiptunePosition } from './cheetahmen-chiptune';
export { CheetahmenStageMusic, type StageMusicTrackId, getStageTrackLabel } from './cheetahmen-stage-music';
