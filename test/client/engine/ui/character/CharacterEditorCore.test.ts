// @vitest-environment happy-dom
//
// The core builds DOM (canvas, inputs, selects) and mounts a three.js preview,
// so it needs a browser environment. The preview itself is not rendered in
// these tests (no WebGL in happy-dom); only the profile logic and DOM wiring.

import { describe, expect, it } from 'vitest'
import { CharacterEditorCore } from '@engine/ui/character/CharacterEditorCore'
import type { CharacterProfile } from '@shared/contracts'

describe('CharacterEditorCore', () => {
  it('emits onChange with the current profile when fields change', () => {
    const changes: CharacterProfile[] = []
    const core = new CharacterEditorCore({
      sessionId: 's',
      onChange: (p) => changes.push(p),
    })

    core.setName('Aurelia')
    core.setGender('feminine')
    core.setHardcore(true)
    core.setAppearance({ boneColor: 0xaa4422, modelVariant: 'heavy' })

    expect(changes.length).toBe(4)
    const last = changes[changes.length - 1]
    expect(last.version).toBe(3)
    expect(last.name).toBe('Aurelia')
    expect(last.gender).toBe('feminine')
    expect(last.hardcore).toBe(true)
    expect(last.classId).toBe('vanguard')
    expect(last.sessionId).toBe('s')
    expect(last.appearance.boneColor).toBe(0xaa4422)
    expect(last.appearance.modelVariant).toBe('heavy')
  })

  it('commit fires onCommit with the current profile', () => {
    let committed: CharacterProfile | null = null
    const core = new CharacterEditorCore({
      sessionId: 's',
      onCommit: (p) => (committed = p),
    })

    core.setName('Zed')
    core.commit()

    expect(committed).not.toBeNull()
    expect(committed!.version).toBe(3)
    expect(committed!.name).toBe('Zed')
    expect(committed!.sessionId).toBe('s')
    expect(typeof committed!.appearance.boneColor).toBe('number')
  })

  it('sections can hide class and attributes controls', () => {
    const core = new CharacterEditorCore({
      sessionId: 's',
      sections: { class: false, attributes: false, appearance: true },
    })
    const root = core.element
    expect(root).not.toBeNull()

    // Class section off: no class select. Attributes off: no attribute rows.
    // Appearance on: model + texture selects remain (2).
    const selects = root!.querySelectorAll('select')
    expect(selects.length).toBe(2)
  })

  it('builds a DOM root with preview canvas and form', () => {
    const core = new CharacterEditorCore({ sessionId: 's' })
    const root = core.element
    expect(root).not.toBeNull()
    expect(root!.querySelector('canvas')).not.toBeNull()
    expect(root!.querySelector('input[type="text"]')).not.toBeNull()
    expect(root!.querySelector('input[type="color"]')).not.toBeNull()

    expect(() => core.destroy()).not.toThrow()
  })

  it('defaults to the first class and its default appearance', () => {
    const core = new CharacterEditorCore({ sessionId: 's' })
    expect(core.profile.classId).toBe('vanguard')
    expect(core.profile.appearance.textureStyle).toBe('flat')
    expect(typeof core.profile.appearance.boneColor).toBe('number')
  })
})
