// @vitest-environment happy-dom
//
// The character creator lets the player choose a model (male / female /
// skeleton / robot). The choice lives in the menu identity's in-memory
// appearance and was never persisted, so selecting a character showed whatever
// the last menu state held. These cases pin the per-character persistence and
// the "last" fallback used while a new character's server id is unknown.

import { afterEach, describe, expect, it } from 'vitest'
import {
  loadCharacterAppearance,
  loadLastAppearance,
  resolveCharacterAppearance,
  saveCharacterAppearance,
  saveLastAppearance,
} from '../../../../client/src/4-runtime/ui/CharacterAppearanceStore'
import type { AvatarAppearance } from '../../../../client/src/2-systems/gameplay/game/AvatarBuilder'

const ROBOT = { modelVariant: 'robot', textureStyle: 'checker' } as unknown as AvatarAppearance
const FEMALE = { modelVariant: 'female', textureStyle: 'flat' } as unknown as AvatarAppearance

describe('CharacterAppearanceStore', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('persists a look per character id', () => {
    saveCharacterAppearance('chr_a', ROBOT)
    saveCharacterAppearance('chr_b', FEMALE)

    expect(loadCharacterAppearance('chr_a')).toEqual(ROBOT)
    expect(loadCharacterAppearance('chr_b')).toEqual(FEMALE)
  })

  it('falls back to the last committed look for a new character', () => {
    saveLastAppearance(ROBOT)

    expect(resolveCharacterAppearance('chr_new')).toEqual(ROBOT)
    expect(loadLastAppearance()).toEqual(ROBOT)
  })

  it('prefers the character-specific look over the last one', () => {
    saveLastAppearance(ROBOT)
    saveCharacterAppearance('chr_a', FEMALE)

    expect(resolveCharacterAppearance('chr_a')).toEqual(FEMALE)
  })

  it('returns null when nothing has been saved', () => {
    expect(resolveCharacterAppearance('chr_missing')).toBeNull()
    expect(loadCharacterAppearance('chr_missing')).toBeNull()
  })
})