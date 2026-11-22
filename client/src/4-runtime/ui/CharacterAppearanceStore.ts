/**
 * Per-character avatar appearance (model, texture, colours, scale).
 *
 * The character sheet owns the GAMEPLAY identity. The avatar's LOOK is a
 * cosmetic choice made in the creator's Model/Texture controls; it used to live
 * only in the menu identity's in-memory state, so it was gone on the next visit.
 *
 * Stored per character id, with a `last` fallback for a character whose server
 * id is not known until the POST returns.
 */

import type { AvatarAppearance } from '../../2-systems/gameplay/game/AvatarBuilder';

const PREFIX = 'mv3d.character.appearance.';
const LAST_KEY = `${PREFIX}last`;

function read(key: string): AvatarAppearance | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null ? parsed as AvatarAppearance : null;
  } catch {
    return null;
  }
}

function write(key: string, appearance: AvatarAppearance): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(appearance));
  } catch {
    /* storage full / disabled: the preview still works for this session */
  }
}

export function saveCharacterAppearance(characterId: string, appearance: AvatarAppearance): void {
  write(`${PREFIX}${characterId}`, appearance);
}

export function loadCharacterAppearance(characterId: string): AvatarAppearance | null {
  return read(`${PREFIX}${characterId}`);
}

export function saveLastAppearance(appearance: AvatarAppearance): void {
  write(LAST_KEY, appearance);
}

export function loadLastAppearance(): AvatarAppearance | null {
  return read(LAST_KEY);
}

export function resolveCharacterAppearance(characterId: string | null): AvatarAppearance | null {
  if (characterId) {
    const saved = loadCharacterAppearance(characterId);
    if (saved) return saved;
  }
  return loadLastAppearance();
}