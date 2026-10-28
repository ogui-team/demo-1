/**
 * combat-sounds.ts — KAMPF- & WELT-SAMPLES (generiert, NICHT handediten).
 *
 * AKTUELL LEER: noch keine Sounds importiert. Der Stub existiert, damit der
 * Export in ./index.ts und der Boot-Pfad von Tag eins an kompilieren; der
 * erste Lauf von `npm run audio:import` überschreibt diese Datei mit den
 * echten Schlüsseln (Format identisch, siehe unten).
 *
 * Erzeugt von scripts/convert-combat-audio.mjs aus client/src/assets/audio-drop/.
 * Struktur folgt engine-beats.ts: SOUND_KEYS + PRELOAD_MANIFEST.
 * Quelle der Slot-Namen: docs/AUDIO_SAMPLE_CHECKLIST.md.
 *
 * Usage:
 *   const combat = new CombatSounds(audioEngine);
 *   await combat.preload();
 *   combat.play('sword_swing_a', pos, { category: 'weapon', volume: 0.9 });
 *   combat.playVariant('sword_swing', pos, { category: 'weapon' }, salt);
 *
 * playVariant wählt DETERMINISTISCH über den salt (entity/sequence), nie
 * Math.random() — Replays müssen bit-identisch bleiben (AGENTS.md §5).
 * Ein fehlender Sound wird von AudioEngine als null gemeldet; die
 * prozeduralen Fallbacks in GameAudioManager bleiben unberührt.
 *
 * Kategorie-Zuordnung (Aufrufstelle entscheidet, wie überall):
 *   step_* -> 'footstep' | *_loop -> 'ambient' | enemy_* -> 'enemy'
 *   ui_* -> 'ui' | alles andere -> 'weapon'
 */
import { AudioEngine, SoundOptions } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

/** Welche Schlüssel existieren — der Dateiname nach dem Import. */
export const SOUND_KEYS = {
} as const;

export type CombatSoundKey = keyof typeof SOUND_KEYS;

/** Schlüssel -> URL. Die OGGs liegen in client/src/assets/audio/ und werden vom Build mitkopiert. */
const PRELOAD_MANIFEST: Record<string, string> = {
};

/** Basis-Slot -> Varianten. Angelegt von _a/_b/_c-Suffixen. */
export const VARIANTS: Readonly<Record<string, readonly string[]>> = {
// keine Varianten-Gruppen (je eine Datei pro Basis-Slot)
};

export interface CombatPosition {
  x: number;
  y: number;
  z: number;
}

export class CombatSounds {
  private readonly audio: AudioEngine;

  constructor(audio: AudioEngine) {
    this.audio = audio;
  }

  preload(): Promise<void> {
    return this.audio.preload(PRELOAD_MANIFEST);
  }

  play(key: CombatSoundKey, position: CombatPosition, opts: SoundOptions = {}): ReturnType<AudioEngine['playAt']> {
    return this.audio.playAt(key, position, opts);
  }

  /**
   * Deterministische Variante eines Basis-Slots (sword_swing -> _a/_b/_c).
   * salt = entity-Hash oder Sequenznummer, wie AudioEngine.pitchJitter.
   */
  playVariant(
    base: string,
    position: CombatPosition,
    opts: SoundOptions = {},
    salt = 0,
  ): ReturnType<AudioEngine['playAt']> {
    const list = VARIANTS[base] as readonly string[] | undefined;
    if (!list || list.length === 0) {
      return this.audio.playAt(base, position, opts);
    }
    const idx = Math.abs(Math.imul(salt | 0, 2654435761)) % list.length;
    return this.audio.playAt(list[idx], position, opts);
  }
}
