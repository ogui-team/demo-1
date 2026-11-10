// Audit A.2 — Audio context lifecycle & spatialization.
//
// Pins the deterministic spatial-audio core (SpatialAudioEngineCore): distance
// attenuation, Doppler, occlusion, voice pooling with priority stealing, and
// listener→source gain application. This module is pure math with no Web Audio
// API, so it runs under node and asserts the spatialization contract directly.
//
// Gaps flagged in findings (not implemented here, test-only rule):
//  - AudioContext suspended-under-autoplay and resume-on-gesture is owned by
//    AudioPlugin's Web Audio backend, which is not imported here (pure core
//    only). A browser harness test is needed to assert resume on first
//    interaction.
//  - AudioNode/GainNode per-event creation vs disposal balance is not
//    instrumented in this core (it returns parameters to apply; callers own
//    buffer playback). Teardown balance belongs at the Web Audio consumer.
//  - HRTF panner listener-position update each frame is asserted here via
//    setListener + dispatch gain, but the actual PannerNode is outside scope.

import { describe, expect, it } from 'vitest'
import {
  SpatialAudioEngineCore,
  distanceAttenuation,
  dopplerRatio,
  occlusionMuffling,
  type AudioEvent,
  type AudioListener,
} from '../../../client/src/1-kernel/audio/SpatialAudioEngineCore'

const baseEvent = (overrides: Partial<AudioEvent> = {}): AudioEvent => ({
  eventId: 'event-1',
  kind: 'footstep',
  position: { x: 0, y: 0, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  gain: 1,
  priority: 5,
  minDistance: 1,
  maxDistance: 10,
  attenuationModel: 'linear',
  attenuationRolloff: 1,
  occlusion: 0,
  occlusionStrength: 1,
  looping: false,
  ...overrides,
})

const baseListener = (): AudioListener => ({
  position: { x: 0, y: 0, z: 0 },
  forward: { x: 0, y: 0, z: -1 },
  up: { x: 0, y: 1, z: 0 },
})

describe('distance attenuation', () => {
  it('returns 1 within minDistance', () => {
    expect(distanceAttenuation(0.5, 1, 10)).toBe(1)
    expect(distanceAttenuation(1, 1, 10)).toBe(1)
  })

  it('falls to 0 at/above maxDistance', () => {
    expect(distanceAttenuation(10, 1, 10)).toBe(0)
    expect(distanceAttenuation(100, 1, 10)).toBe(0)
  })

  it('is monotonic in between for linear model', () => {
    const near = distanceAttenuation(2, 1, 10)
    const far = distanceAttenuation(9, 1, 10)
    expect(near).toBeGreaterThan(far)
    expect(far).toBeGreaterThan(0)
  })
})

describe('doppler ratio', () => {
  it('returns 1 when source and listener are coincident', () => {
    expect(
      dopplerRatio(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
      ),
    ).toBe(1)
  })

  it('is >= 0 and clamps receding-faster-than-sound to silence', () => {
    const ratio = dopplerRatio(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
      { x: 400, y: 0, z: 0 }, // receding faster than sound
    )
    expect(ratio).toBeGreaterThanOrEqual(0)
    expect(ratio).toBe(0)
  })
})

describe('occlusion muffling', () => {
  it('clamps gain to [0, 1]', () => {
    expect(occlusionMuffling(0).gain).toBe(1)
    expect(occlusionMuffling(1).gain).toBe(0)
    expect(occlusionMuffling(0.5, 1).gain).toBe(0.5)
    expect(occlusionMuffling(-1).gain).toBe(1)
    expect(occlusionMuffling(2).gain).toBe(0)
  })
})

describe('SpatialAudioEngineCore voice lifecycle', () => {
  it('plays an audible event and returns the computed gain/doppler', () => {
    const engine = new SpatialAudioEngineCore()
    engine.setListener(baseListener())

    const result = engine.dispatch(
      baseEvent({ position: { x: 0, y: 0, z: 2 }, gain: 1 }),
    )
    expect(result.reason).toBe('played')
    expect(result.voiceId).not.toBeNull()
    expect(result.gain).toBeGreaterThan(0)
    expect(result.gain).toBeLessThanOrEqual(1)
    expect(engine.activeVoiceCount).toBe(1)
  })

  it('rejects an inaudible event (below threshold)', () => {
    const engine = new SpatialAudioEngineCore()
    engine.setListener(baseListener())

    const result = engine.dispatch(
      baseEvent({ position: { x: 1000, y: 0, z: 0 }, gain: 1 }),
    )
    expect(result.reason).toBe('rejected_inaudible')
    expect(result.voiceId).toBeNull()
    expect(engine.activeVoiceCount).toBe(0)
  })

  it('refreshes an existing voice for the same eventId in place', () => {
    const engine = new SpatialAudioEngineCore()
    engine.setListener(baseListener())

    const first = engine.dispatch(baseEvent({ eventId: 'e', position: { x: 1, y: 0, z: 0 } }))
    const second = engine.dispatch(baseEvent({ eventId: 'e', position: { x: 2, y: 0, z: 0 } }))
    expect(second.reason).toBe('played')
    expect(second.voiceId).toBe(first.voiceId)
    expect(engine.activeVoiceCount).toBe(1)
    expect(engine.getVoiceForEvent('e')!.gain).toBeLessThan(first.gain) // farther → quieter
  })

  it('steals the lowest-priority voice at concurrency limit', () => {
    const engine = new SpatialAudioEngineCore({ maxConcurrentVoices: 2 })
    engine.setListener(baseListener())

    engine.dispatch(baseEvent({ eventId: 'a', priority: 1, position: { x: 1, y: 0, z: 0 } }))
    engine.dispatch(baseEvent({ eventId: 'b', priority: 2, position: { x: 1, y: 0, z: 0 } }))
    expect(engine.activeVoiceCount).toBe(2)

    const result = engine.dispatch(
      baseEvent({ eventId: 'c', priority: 9, position: { x: 1, y: 0, z: 0 } }),
    )
    expect(result.reason).toBe('stole')
    expect(engine.activeVoiceCount).toBe(2)
    expect(engine.getVoiceForEvent('a')).toBeNull() // lowest priority stolen
    expect(engine.getVoiceForEvent('b')?.priority).toBe(2)
  })

  it('does not steal when the new event is not strictly more important', () => {
    const engine = new SpatialAudioEngineCore({ maxConcurrentVoices: 1 })
    engine.setListener(baseListener())

    engine.dispatch(baseEvent({ eventId: 'a', priority: 5, position: { x: 1, y: 0, z: 0 } }))
    const result = engine.dispatch(
      baseEvent({ eventId: 'b', priority: 5, position: { x: 1, y: 0, z: 0 } }),
    )
    expect(result.reason).toBe('rejected_concurrency')
    expect(engine.activeVoiceCount).toBe(1)
    expect(engine.getVoiceForEvent('a')?.voiceId).not.toBeNull()
  })

  it('stopEvent removes a voice; stopAll clears the pool', () => {
    const engine = new SpatialAudioEngineCore()
    engine.setListener(baseListener())

    engine.dispatch(baseEvent({ eventId: 'a', position: { x: 1, y: 0, z: 0 } }))
    engine.dispatch(baseEvent({ eventId: 'b', position: { x: 1, y: 0, z: 0 } }))
    expect(engine.activeVoiceCount).toBe(2)

    expect(engine.stopEvent('a')).toBe(true)
    expect(engine.activeVoiceCount).toBe(1)
    expect(engine.stopEvent('a')).toBe(false) // already stopped

    const count = engine.stopAll()
    expect(count).toBe(1)
    expect(engine.activeVoiceCount).toBe(0)
  })

  it('listener position is applied to the gain each frame (spatialization)', () => {
    const engine = new SpatialAudioEngineCore()
    const near = engine.dispatch(
      baseEvent({ position: { x: 1, y: 0, z: 0 }, gain: 1 }),
    )
    expect(near.gain).toBeCloseTo(1, 4) // distance 0 → attenuation 1

    engine.setListener({ position: { x: 10, y: 0, z: 0 }, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } })
    const far = engine.dispatch(baseEvent({ eventId: 'e2', position: { x: 1, y: 0, z: 0 }, gain: 1 }))
    expect(far.gain).toBeLessThan(near.gain) // listener moved away → quieter
  })
})
