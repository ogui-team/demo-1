// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import { EditorDayNightToggle } from '@engine/4-runtime/editor/EditorDayNightToggle'

describe('EditorDayNightToggle', () => {
  let container: HTMLDivElement
  let setTimeOfDayCalls: number[]
  let setNightSkyCalls: { top: number; horizon: number; factor: number }[]
  let setFogCalls: { density: number; color: number }[]
  let authoredFog: THREE.FogExp2 | null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    setTimeOfDayCalls = []
    setNightSkyCalls = []
    setFogCalls = []
    authoredFog = new THREE.FogExp2(0x334444, 0.02)
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('starts in day mode and renders a button', () => {
    const toggle = new EditorDayNightToggle({
      setTimeOfDay: (t) => setTimeOfDayCalls.push(t),
      setNightSky: (top, horizon, factor) => {
        setNightSkyCalls.push({ top: top.getHex(), horizon: horizon.getHex(), factor })
      },
      setFog: (density, color) => setFogCalls.push({ density, color }),
      getSceneFog: () => authoredFog,
    })
    toggle.mount(container)

    expect(toggle.isEnabled()).toBe(false)
    expect(container.querySelector('button')).not.toBeNull()
    const btn = container.querySelector('button') as HTMLButtonElement
    expect(btn.textContent).toContain('DAY')

    toggle.destroy()
  })

  it('toggles to night and back', () => {
    const toggle = new EditorDayNightToggle({
      setTimeOfDay: (t) => setTimeOfDayCalls.push(t),
      setNightSky: (top, horizon, factor) => {
        setNightSkyCalls.push({ top: top.getHex(), horizon: horizon.getHex(), factor })
      },
      setFog: (density, color) => setFogCalls.push({ density, color }),
      getSceneFog: () => authoredFog,
    })
    toggle.mount(container)

    toggle.toggle() // day -> night
    expect(toggle.isEnabled()).toBe(true)
    expect(setTimeOfDayCalls).toContain(0.75)
    expect(setNightSkyCalls.at(-1)?.factor).toBe(1)
    expect(setFogCalls.at(-1)?.density).toBe(0.02)
    expect(setFogCalls.at(-1)?.color).toBe(0x05070e)

    toggle.toggle() // night -> day
    expect(toggle.isEnabled()).toBe(false)
    expect(setTimeOfDayCalls).toContain(0.5)
    expect(setNightSkyCalls.at(-1)?.factor).toBe(0)
    expect(setFogCalls.at(-1)?.density).toBe(0.02) // authored restored
    expect(setFogCalls.at(-1)?.color).toBe(0x334444)

    toggle.destroy()
  })

  it('setEnabled forces a state without double-applying', () => {
    const toggle = new EditorDayNightToggle({
      setTimeOfDay: (t) => setTimeOfDayCalls.push(t),
      setFog: (density, color) => setFogCalls.push({ density, color }),
      getSceneFog: () => authoredFog,
    })
    toggle.mount(container)

    toggle.setEnabled(true)
    expect(toggle.isEnabled()).toBe(true)
    expect(setTimeOfDayCalls).toEqual([0.75])

    toggle.setEnabled(true) // no-op
    expect(setTimeOfDayCalls).toEqual([0.75])

    toggle.setEnabled(false)
    expect(setTimeOfDayCalls).toEqual([0.75, 0.5])

    toggle.destroy()
  })

  it('captures authored fog values for day restore', () => {
    authoredFog = new THREE.FogExp2(0x1a0808, 0.08)
    const toggle = new EditorDayNightToggle({
      setTimeOfDay: () => {},
      setNightSky: () => {},
      setFog: (density, color) => setFogCalls.push({ density, color }),
      getSceneFog: () => authoredFog,
    })
    toggle.mount(container)

    toggle.toggle() // day -> night
    toggle.toggle() // night -> day, should restore authored

    expect(setFogCalls.at(-1)).toEqual({ density: 0.08, color: 0x1a0808 })

    toggle.destroy()
  })

  it('destroys cleanly and removes button from DOM', () => {
    const toggle = new EditorDayNightToggle({
      setTimeOfDay: () => {},
      setFog: () => {},
      getSceneFog: () => authoredFog,
    })
    toggle.mount(container)
    expect(container.querySelector('button')).not.toBeNull()

    toggle.destroy()
    expect(container.querySelector('button')).toBeNull()
  })

  it('updateButton reflects enabled state', () => {
    const toggle = new EditorDayNightToggle({
      setTimeOfDay: () => {},
      setFog: () => {},
      getSceneFog: () => authoredFog,
    })
    toggle.mount(container)

    const btn = container.querySelector('button') as HTMLButtonElement
    expect(btn.style.borderColor).toMatch(/70,.*110.*150/)

    toggle.toggle()
    expect(btn.style.borderColor).toMatch(/143.*160.*200/)

    toggle.destroy()
  })
})
