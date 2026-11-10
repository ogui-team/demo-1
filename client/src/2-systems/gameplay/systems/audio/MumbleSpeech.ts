/**
 * MumbleSpeech — synthesised NPC "mumble" (talking noises instead of words).
 *
 * The text box reveals one letter at a time. Each time a letter lands, the
 * game decides whether that letter voices a sound: only the first vowel of a
 * vowel group does (one sound per syllable-ish group, roughly ten a second
 * instead of thirty). The letter picks the vowel; the character's voice picks
 * the pitch; punctuation picks the tune.
 *
 * Every sound is synthesised through an AudioBackend (oscillators), so nothing
 * is downloaded and a rewritten line never goes out of date. Every pitch and
 * nudge is a pure function of (text, voice, letter index) — no shared random
 * stream — so the same line sounds identical on every machine and every run.
 *
 * Layer: 2-systems.
 */

import { timer } from '@engine/0-foundation/foundation/EngineGlobals';
import { signedNoise } from '@engine/2-systems/gameplay/systems/feel/Deterministic';
import type { SoundHandle, ToneOptions } from './AudioEngine';

const VOWEL_RATIO: Record<string, number> = {
  a: 1.00,
  e: 1.33,
  i: 1.50,
  o: 1.78,
  u: 2.00,
};

function isVowel(letter: string): boolean {
  return 'aeiou'.indexOf(letter.toLowerCase()) !== -1;
}

export interface MumbleVoice {
  /** Stable id used to salt the per-letter imperfection hash. */
  readonly id: string;
  readonly label: string;
  /** Fundamental pitch of the voice in Hz (the vowel 'a' sounds at pitchBase). */
  readonly pitchBase: number;
  /** Tube size: < 1 shortens the tube (raises formants -> child/pirate), > 1 lengthens it. */
  readonly tubeSize: number;
  /** Per-sound pitch jitter 0..1 (0 = robot-perfect; higher = more unsteady). */
  readonly imperfection: number;
  /** Volume 0..1. */
  readonly volume: number;
  readonly waveform: OscillatorType;
}

export const DEFAULT_VOICE: MumbleVoice = {
  id: 'default',
  label: 'Default',
  pitchBase: 150,
  tubeSize: 1.0,
  imperfection: 0.15,
  volume: 0.22,
  waveform: 'triangle',
};

export const VOICES: Record<string, MumbleVoice> = {
  default: DEFAULT_VOICE,
  guard: { id: 'guard', label: 'Guard', pitchBase: 105, tubeSize: 1.0, imperfection: 0.10, volume: 0.24, waveform: 'triangle' },
  child: { id: 'child', label: 'Child', pitchBase: 250, tubeSize: 0.85, imperfection: 0.12, volume: 0.26, waveform: 'triangle' },
  old:   { id: 'old',   label: 'Old',   pitchBase: 140, tubeSize: 1.0, imperfection: 0.30, volume: 0.20, waveform: 'triangle' },
  pirate:{ id: 'pirate',label: 'Pirate',pitchBase: 130, tubeSize: 0.70, imperfection: 0.25, volume: 0.18, waveform: 'sawtooth' },
  merchant: { id: 'merchant', label: 'Merchant', pitchBase: 165, tubeSize: 0.95, imperfection: 0.18, volume: 0.23, waveform: 'triangle' },
  king:   { id: 'king',   label: 'King',   pitchBase: 110, tubeSize: 1.10, imperfection: 0.08, volume: 0.25, waveform: 'triangle' },
};

export interface MumbleTiming {
  readonly baseMs: number;
  readonly commaMultiplier: number;
  readonly sentenceMultiplier: number;
  /** How long each mumble sound rings (kept slightly longer than the gap so voices overlap into a stream). */
  readonly soundMs: number;
}

export const DEFAULT_TIMING: MumbleTiming = {
  baseMs: 80,
  commaMultiplier: 3,
  sentenceMultiplier: 2,
  soundMs: 150,
};

export interface MumbleLetterContext {
  readonly letterIndex: number;
  readonly previousLetter: string;
  /** Letters revealed since the last sentence-ending punctuation (. ? !). */
  readonly phraseIndex: number;
  /** Letters in the current phrase up to the next sentence-ending punctuation. */
  readonly phraseLength: number;
  /** This letter is uppercase (a shout). */
  readonly shout: boolean;
  /** Sentence-ending punctuation immediately after this letter, else ''. */
  readonly endPunctuation: string;
  /** True if the exclamation tune should start this phrase high. */
  readonly exclamationStart: boolean;
  readonly isLast: boolean;
}

export interface MumblePort {
  /** Voice the next revealed letter (returns null for letters that stay silent). */
  playLetter(letter: string, voice: MumbleVoice, context: MumbleLetterContext): SoundHandle | null;
  /** Stop every in-flight mumble voice immediately (skip / close). */
  stop(): void;
  /** True while at least one mumble voice is sounding. */
  isSpeaking(): boolean;
  /** Drop every node and timer this instance owns. */
  dispose(): void;
}

export class MumbleSpeech implements MumblePort {
  private readonly playToneAt: (frequency: number, position: { x: number; y: number; z: number }, opts: ToneOptions) => SoundHandle | null;
  private readonly active = new Map<string, SoundHandle>();
  private readonly pruneTimers: Array<ReturnType<typeof timer.setTimeout>> = [];
  private handleCounter = 0;

  constructor(backend: { playToneAt?: (frequency: number, position: { x: number; y: number; z: number }, opts: ToneOptions) => SoundHandle | null }) {
    if (typeof backend.playToneAt !== 'function') {
      throw new Error('[MumbleSpeech] backend does not implement playToneAt');
    }
    this.playToneAt = backend.playToneAt.bind(backend);
  }

  playLetter(letter: string, voice: MumbleVoice, context: MumbleLetterContext): SoundHandle | null {
    if (!this.isVowelGroupStart(letter, context.previousLetter)) return null;

    let frequency = voice.pitchBase * (VOWEL_RATIO[letter.toLowerCase()] ?? 1);

    // Tube: a shorter tube raises the vowel's characteristic frequency.
    if (voice.tubeSize && voice.tubeSize > 0 && voice.tubeSize !== 1) {
      frequency *= Math.pow(1 / voice.tubeSize, 0.5);
    }

    // Phrase drift: pitch walks down through the phrase.
    const progress = context.phraseLength > 0 ? context.phraseIndex / context.phraseLength : 0;
    frequency *= 1 - 0.12 * progress;

    // Exclamation starts the phrase high.
    if (context.exclamationStart) frequency *= 1.12;

    // End-of-phrase tune.
    if (context.endPunctuation === '?') frequency *= 1 + 0.18;
    else if (context.endPunctuation === '!') frequency *= 1 + 0.08;
    else if (context.endPunctuation === '.') frequency *= 1 - 0.04;

    // Shout: louder and higher.
    let volume = voice.volume;
    if (context.shout) {
      frequency *= 1.15;
      volume = Math.min(1, volume * 1.6);
    }

    // Deterministic imperfection: a pure function of voice + letter index,
    // so the same line sounds identical on every run (no shared random stream).
    const nudge = signedNoise(this.voiceIdHash(voice.id), context.letterIndex);
    frequency *= 1 + nudge * voice.imperfection * 0.03;

    frequency = Math.max(55, Math.min(1300, frequency));
    const durationMs = context.isLast ? 220 : DEFAULT_TIMING.soundMs;

    const handle = this.playToneAt(frequency, { x: 0, y: 0, z: 0 }, {
      category: 'ui',
      volume: volume,
      durationMs: durationMs,
      waveform: voice.waveform,
      maxDist: 999,
      pitchJitter: 0,
    });

    if (!handle) return null;

    const id = 'mumble_' + ++this.handleCounter;
    this.active.set(id, handle);
    const prune = timer.setTimeout(() => {
      this.active.delete(id);
    }, durationMs + 20);
    this.pruneTimers.push(prune);
    return handle;
  }

  stop(): void {
    for (const [, handle] of this.active) {
      try { handle.stop(); } catch { /* already ended */ }
    }
    this.active.clear();
    for (const t of this.pruneTimers) timer.clearTimeout(t);
    this.pruneTimers.length = 0;
  }

  isSpeaking(): boolean {
    return this.active.size > 0;
  }

  dispose(): void {
    this.stop();
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private isVowelGroupStart(letter: string, previousLetter: string): boolean {
    if (!isVowel(letter)) return false;
    return previousLetter === '' || !isVowel(previousLetter);
  }

  /** Stable 32-bit salt from a voice id (pure hash, no table). */
  private voiceIdHash(id: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
}
