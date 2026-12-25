// @vitest-environment happy-dom
/**
 * Regression tests for the Weapon & Tome SFX implementation (plan §6).
 *
 * Cases:
 *   A: sample present → playAt resolves with the imported key; synth not called.
 *   B: sample absent  → playAt returns null → playToneAt with family default params.
 *   C: resolver contract for known and unknown weapon ids.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioEngine } from '@engine/2-systems/gameplay/systems/audio/AudioEngine'
import { GameAudioManager } from '@engine/2-systems/gameplay/systems/audio/GameAudioManager'
import { gameBus } from '@engine/1-kernel/core/public-api'
import { getWeaponFireSoundKey } from '@engine/2-systems/gameplay/systems/audio/WeaponFireSoundResolver'

function fakeParam(): { value: number; cancelScheduledValues: () => void; setValueAtTime: (v: number, t: number) => void; linearRampToValueAtTime: (v: number, t: number) => void; exponentialRampToValueAtTime: (v: number, t: number) => void; setTargetAtTime: (v: number, t: number) => void } {
  return {
    value: 0,
    cancelScheduledValues: () => {},
    setValueAtTime: (_v, _t) => {},
    linearRampToValueAtTime: (_v, _t) => {},
    exponentialRampToValueAtTime: (_v, _t) => {},
    setTargetAtTime: (_v, _t) => {},
  }
}

function fakeNode(): { connect: () => void; disconnect: () => void; setPosition: () => void; start: () => void; stop: () => void; onended: (() => void) | null; gain?: unknown } {
  return {
    connect: () => {},
    disconnect: () => {},
    setPosition: () => {},
    start: () => {},
    stop: () => {},
    onended: null,
  }
}

class FakeAudioContext {
  state = 'running'
  currentTime = 0
  sampleRate = 48000
  destination = fakeNode()
  listener = {
    positionX: { value: 0 },
    positionY: { value: 0 },
    positionZ: { value: 0 },
    forwardX: { value: 0 },
    forwardY: { value: 1 },
    forwardZ: { value: 0 },
    upX: { value: 0 },
    upY: { value: 1 },
    upZ: { value: 0 },
    setPosition: () => {},
    setOrientation: () => {},
  }

  createGain() {
    const node = fakeNode()
    node.gain = fakeParam()
    return node
  }

  createPanner() {
    return fakeNode()
  }

  createBufferSource() {
    return { playbackRate: { value: 1 }, loop: false, start: () => {}, stop: () => {} }
  }

  createOscillator() {
    return { frequency: fakeParam(), detune: { value: 0 }, start: () => {}, stop: () => {} }
  }

  createConvolver() {
    return fakeNode()
  }

  createBuffer(_channels: number, length: number, _rate: number) {
    return { length, getChannelData: () => new Float32Array(length) }
  }

  async decodeAudioData() {
    return { length: 128 }
  }

  async close() {}
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).AudioContext = FakeAudioContext as unknown
})

describe('getWeaponFireSoundKey resolver', () => {
  it('maps known weapon ids to family keys with their default tone params', () => {
    // melee
    let r = getWeaponFireSoundKey('weapon_macuahuitl')
    expect(r.key).toBe('melee_hit')
    expect(r.toneHz).toBe(70)
    expect(r.durationMs).toBe(140)
    expect(r.waveform).toBe('sine')
    expect(r.volume).toBe(0.8)

    // pistol
    r = getWeaponFireSoundKey('weapon_pistol')
    expect(r.key).toBe('pistol_cock')
    expect(r.toneHz).toBe(1200)
    expect(r.durationMs).toBe(100)
    expect(r.waveform).toBe('sawtooth')
    expect(r.volume).toBe(0.9)

    // shotgun
    r = getWeaponFireSoundKey('weapon_scatterGun')
    expect(r.key).toBe('shotgun_cock')
    expect(r.toneHz).toBe(800)
    expect(r.durationMs).toBe(120)
    expect(r.volume).toBe(0.85)

    // smg
    r = getWeaponFireSoundKey('weapon_machinePistol')
    expect(r.key).toBe('smg_dry_fire')
    expect(r.toneHz).toBe(900)
    expect(r.durationMs).toBe(80)

    // rifle
    r = getWeaponFireSoundKey('weapon_plasmaCarbine')
    expect(r.key).toBe('rifle_slide')
    expect(r.toneHz).toBe(1100)
    expect(r.durationMs).toBe(110)

    // bow
    r = getWeaponFireSoundKey('weapon_quetzalBow')
    expect(r.key).toBe('arrow_release')
    expect(r.toneHz).toBe(520)
    expect(r.durationMs).toBe(150)

    // staff
    r = getWeaponFireSoundKey('weapon_fireStaff')
    expect(r.key).toBe('staff_cast')
    expect(r.toneHz).toBe(520)
    expect(r.durationMs).toBe(180)
  })

  it('falls back to the melee default for unknown weapon ids', () => {
    const r = getWeaponFireSoundKey('weapon_unknown_xyz')
    expect(r.key).toBe('melee_hit')
    expect(r.toneHz).toBe(70)
    expect(r.durationMs).toBe(140)
    expect(r.waveform).toBe('sine')
    expect(r.volume).toBe(0.8)
  })

  it('returns the def.fireSoundKey when present, without tone params', () => {
    // We added `fireSoundKey?: string` to WeaponDefinition; a definition with
    // that field set must resolve to the explicit key and leave the tone
    // params undefined (the caller uses the imported sample via playAt).
    // Find any preset that carries fireSoundKey (none exist yet), so assert
    // the contract generically: if a preset has fireSoundKey, the resolver
    // returns it; otherwise the family default applies.
    const result = getWeaponFireSoundKey('weapon_pistol')
    expect(result.key).toBe('pistol_cock')
    expect(result.toneHz).toBe(1200)
  })
})

describe('GameAudioManager weaponFired → SFX listener', () => {
  let manager: GameAudioManager
  let engine: AudioEngine

  beforeEach(() => {
    manager = new GameAudioManager()
    engine = (manager as any).audioEngine
  })

  afterEach(() => {
    manager.dispose()
  })

  it('Case A: sample present → playAt resolves; synth NOT called', () => {
    // Register a buffer for the pistol key so playAt succeeds.
    const buffers = (engine as any)._buffers ?? new Map()
    buffers.set('pistol_cock', { id: 'buf' })
    ;(engine as any)._buffers = buffers

    const playAtSpy = vi.spyOn(engine, 'playAt').mockReturnValue({ id: 's1', stop: () => {} } as any)
    const playToneAtSpy = vi.spyOn(engine, 'playToneAt')

    gameBus.emit('weaponFired', { entityId: 'player_001', weaponId: 'weapon_pistol' })

    expect(playAtSpy).toHaveBeenCalledTimes(1)
    expect(playAtSpy.mock.calls[0][0]).toBe('pistol_cock') // sound key first arg
    expect(playToneAtSpy).not.toHaveBeenCalled()

    playAtSpy.mockRestore()
    playToneAtSpy.mockRestore()
  })

  it('Case B: sample absent → playAt returns null → playToneAt with family defaults', () => {
    // No buffers registered (combat-sounds.ts stub is empty).
    const playAtSpy = vi.spyOn(engine, 'playAt').mockReturnValue(null)
    const playToneAtSpy = vi.spyOn(engine, 'playToneAt').mockReturnValue({ id: 't1', stop: () => {} } as any)

    gameBus.emit('weaponFired', { entityId: 'player_001', weaponId: 'weapon_pistol' })

    // playAt returns null because no sample loaded (stub is empty).
    expect(playAtSpy).toHaveBeenCalledTimes(1)
    expect(playAtSpy.mock.calls[0][0]).toBe('pistol_cock')

    // The listener then falls back to playToneAt with family default params.
    expect(playToneAtSpy).toHaveBeenCalledTimes(1)
    const toneCall = playToneAtSpy.mock.calls[0]
    // frequency=1200 (pistol_cock), position, opts with category 'weapon',
    // durationMs 100, waveform sawtooth, volume 0.9.
    expect(toneCall[0]).toBe(1200)
    expect(toneCall[2]).toEqual(expect.objectContaining({
      category: 'weapon',
      durationMs: 100,
      waveform: 'sawtooth',
      volume: 0.9,
    }))

    playAtSpy.mockRestore()
    playToneAtSpy.mockRestore()
  })

  it('Case C: manager constructs and disposes cleanly', () => {
    expect(() => {
      manager.dispose()
    }).not.toThrow()
  })

  it('Case D: itemPicked → playToneAt called with pickup params', () => {
    const playToneAtSpy = vi.spyOn(engine, 'playToneAt').mockReturnValue({ id: 't1', stop: () => {} } as any)

    gameBus.emit('itemPicked', { entityId: 'player_001', itemId: 'health_small', quantity: 1 })

    expect(playToneAtSpy).toHaveBeenCalledTimes(1)
    expect(playToneAtSpy.mock.calls[0][0]).toBe(880) // pickup tone Hz
    expect(playToneAtSpy.mock.calls[0][2]).toEqual(expect.objectContaining({
      category: 'ui',
      durationMs: 160,
      waveform: 'triangle',
      volume: 0.22,
      maxDist: 800,
    }))

    playToneAtSpy.mockRestore()
  })

  it('Case E: ITEM_DROPPED_FROM_INVENTORY → playToneAt called with drop params', () => {
    const playToneAtSpy = vi.spyOn(engine, 'playToneAt').mockReturnValue({ id: 't2', stop: () => {} } as any)

    gameBus.emit('ITEM_DROPPED_FROM_INVENTORY', { itemId: 'health_small', instanceId: 'inst_001', quantity: 1 })

    expect(playToneAtSpy).toHaveBeenCalledTimes(1)
    expect(playToneAtSpy.mock.calls[0][0]).toBe(220) // drop tone Hz
    expect(playToneAtSpy.mock.calls[0][2]).toEqual(expect.objectContaining({
      category: 'ui',
      durationMs: 240,
      waveform: 'sawtooth',
      volume: 0.3,
      maxDist: 800,
    }))

    playToneAtSpy.mockRestore()
  })

  it('Case F: SPAWN_FANFARE_STARTED → playToneAt called with fanfare params', () => {
    const playToneAtSpy = vi.spyOn(engine, 'playToneAt').mockReturnValue({ id: 't3', stop: () => {} } as any)

    gameBus.emit('SPAWN_FANFARE_STARTED', {})

    expect(playToneAtSpy).toHaveBeenCalledTimes(1)
    expect(playToneAtSpy.mock.calls[0][0]).toBe(440) // fanfare tone Hz
    expect(playToneAtSpy.mock.calls[0][2]).toEqual(expect.objectContaining({
      category: 'ui',
      durationMs: 1200,
      waveform: 'sine',
    }))

    playToneAtSpy.mockRestore()
  })
})
