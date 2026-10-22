// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from 'vitest'
import { AureliaCharacterSelect } from '@engine/4-runtime/ui/AureliaCharacterSelect'
import {
  createDefaultCharacterProfile,
  FRONTIER_PROFILE_STORAGE_KEY,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierContracts'

describe('AureliaCharacterSelect existing-character confirmation', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    window.localStorage.clear()
    window.localStorage.setItem(
      FRONTIER_PROFILE_STORAGE_KEY,
      JSON.stringify(createDefaultCharacterProfile('vanguard', false, 1, 'test')),
    )
  })

  it('shows a read-only confirmation screen for an existing character when requested', async () => {
    const state = new Map<string, unknown>()
    const selector = new AureliaCharacterSelect({
      get: (path) => state.get(path),
      set: (path, value) => { state.set(path, value) },
    }, null)

    const completion = selector.open({ confirmExistingCharacter: true })
    const root = document.querySelector('#aurelia-character-select')
    expect(root).not.toBeNull()
    expect(root?.textContent).toContain('YOUR CHARACTER')
    expect(root?.textContent).toContain('ENTER WITH THIS CHARACTER')

    const classOptions = Array.from(root?.querySelectorAll<HTMLButtonElement>('[data-archetype-id]') ?? [])
    expect(classOptions.length).toBeGreaterThan(1)
    expect(classOptions.find((option) => option.dataset.archetypeId === 'vanguard')?.disabled).toBe(false)
    expect(classOptions.filter((option) => option.dataset.archetypeId !== 'vanguard').every((option) => option.disabled))
      .toBe(true)

    const enter = Array.from(root?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((button) => button.textContent === 'ENTER WITH THIS CHARACTER')
    expect(enter).toBeDefined()
    enter?.click()
    await expect(completion).resolves.toMatchObject({ archetypeId: 'vanguard' })
    expect(document.querySelector('#aurelia-character-select')).toBeNull()
  })
})
