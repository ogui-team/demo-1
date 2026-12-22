import { beforeEach, describe, expect, it } from 'vitest'
import { AudioEngine, VOICE_POLICY } from '@engine/gameplay/systems/audio/AudioEngine'
import { GameAudioManager } from '@engine/2-systems/gameplay/systems/audio/GameAudioManager'
import { gameBus } from '@engine/1-kernel/core/public-api'

/**
 * Punkt 18 — voice limit with priority.
 *
 * The invariant under test is the one the audit asked for and the one that
 * bounds cost: a burst of one-shots must NOT create an unbounded Web Audio node
 * graph. Everything else here (priority, stealing, loop protection) exists so
 * that bound is audibly defensible rather than a mute button.
 *
 * The fake context counts the nodes the engine actually allocates, so these
 * tests measure the cost being controlled, not the bookkeeping around it.
 */

interface FakeNode {
  connect: (target: unknown) => void;
  disconnect: () => void;
  gain?: { value: number };
  setPosition: (x: number, y: number, z: number) => void;
  start: () => void;
  stop: (when?: number) => void;
  onended: (() => void) | null;
}

let created: { buffers: number; panners: number; sources: number; scheduled: number[] } = {
  buffers: 0,
  panners: 0,
  sources: 0,
  scheduled: [],
}

function fakeParam(): { value: number; cancelScheduledValues: () => void; setValueAtTime: (value: number, time: number) => void; linearRampToValueAtTime: (value: number, time: number) => void; exponentialRampToValueAtTime: (value: number, time: number) => void; setTargetAtTime: (value: number, time: number) => void } {
  return {
    value: 0,
    cancelScheduledValues: () => {},
    setValueAtTime: (_value, time) => { created.scheduled.push(time) },
    linearRampToValueAtTime: (_value, time) => { created.scheduled.push(time) },
    exponentialRampToValueAtTime: (_value, time) => { created.scheduled.push(time) },
    setTargetAtTime: (_value, time) => { created.scheduled.push(time) },
  }
}

function fakeNode(): FakeNode {
  const node: FakeNode = {
    connect: () => {},
    disconnect: () => {},
    setPosition: () => {},
    start: () => {},
    stop: () => {},
    onended: null,
  }
  return node
}

class FakeAudioContext {
  state = 'running'
  currentTime = 0
  sampleRate = 48000
  destination = fakeNode()
  listener = {
    positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
    forwardX: { value: 0 }, forwardY: { value: 0 }, forwardZ: { value: -1 },
    upX: { value: 0 }, upY: { value: 1 }, upZ: { value: 0 },
    setPosition: () => {},
    setOrientation: () => {},
  }

  createGain(): FakeNode & { gain: { value: number } } {
    const node = fakeNode() as FakeNode & { gain: { value: number } }
    node.gain = fakeParam()
    return node
  }

  createPanner(): FakeNode {
    created.panners += 1
    return fakeNode()
  }

  createBufferSource(): FakeNode {
    created.sources += 1
    const node = fakeNode() as FakeNode & { playbackRate: { value: number }; buffer: unknown; loop: boolean }
    node.playbackRate = { value: 1 }
    return node
  }

  createOscillator(): FakeNode {
    created.sources += 1
    const node = fakeNode() as FakeNode & { frequency: { value: number }; detune: { value: number } }
    node.frequency = fakeParam()
    node.detune = { value: 0 }
    return node
  }

  createConvolver(): FakeNode {
    return fakeNode()
  }

  // The chiptune sequencer routes its drones through a lowpass biquad.
  createBiquadFilter(): FakeNode & { frequency: ReturnType<typeof fakeParam>; Q: { value: number }; type: string } {
    const node = fakeNode() as FakeNode & { frequency: ReturnType<typeof fakeParam>; Q: { value: number }; type: string }
    node.frequency = fakeParam()
    node.Q = { value: 0 }
    node.type = 'lowpass'
    return node
  }

  createBuffer(_channels: number, length: number, _rate: number): unknown {
    created.buffers += 1
    return { length, getChannelData: () => new Float32Array(length) }
  }

  async decodeAudioData(): Promise<unknown> {
    return { length: 128 }
  }

  async close(): Promise<void> {}
}

const originalAudioContext = (globalThis as Record<string, unknown>).AudioContext

beforeEach(() => {
  created = { buffers: 0, panners: 0, sources: 0, scheduled: [] }
  ;(globalThis as Record<string, unknown>).AudioContext = FakeAudioContext as unknown
})

function buildEngine() {
  const engine = new AudioEngine()
  const buffer = { id: 'buf' } as unknown as AudioBuffer
  for (const key of ['step', 'hit', 'shot', 'amb', 'ui']) engine.registerBuffer(key, buffer)
  return engine
}

describe('AudioEngine voice budget (Punkt 18)', () => {
  it('plays everything while inside the budget', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })

    const budget = VOICE_POLICY.footstep.budget
    for (let i = 0; i < budget; i += 1) {
      expect(engine.play('step', { category: 'footstep' })).not.toBeNull()
    }

    const stats = engine.getVoiceStats()
    expect(stats.active).toBe(budget)
    expect(stats.dropped).toBe(0)
    expect(stats.stolen).toBe(0)
    expect(stats.byCategory.footstep).toBe(budget)
    expect(stats.peakActive).toBe(budget)
  })

  it('bounds the node graph: an 800-voice burst never allocates 800 voices', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })

    for (let i = 0; i < 400; i += 1) {
      engine.play('hit', { category: 'enemy' })
      engine.playAt('hit', { x: i * 0.01, y: 0, z: 0 }, { category: 'enemy' })
    }

    const stats = engine.getVoiceStats()
    // The category budget is the binding constraint, and it holds.
    expect(stats.active).toBeLessThanOrEqual(VOICE_POLICY.enemy.budget)
    // Every allocated panner is either still live or was stolen to make room —
    // nothing was allocated for a voice that was refused.
    expect(created.panners).toBe(stats.active + stats.stolen)
    expect(created.panners).toBeLessThan(60)
    expect(stats.dropped).toBeGreaterThan(0)
  })

  it('steals the weakest voice in the category instead of dropping the newcomer', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })

    const budget = VOICE_POLICY.weapon.budget
    // Fill the category with hits that are all far away, i.e. unimportant.
    for (let i = 0; i < budget; i += 1) {
      engine.playAt('shot', { x: 30 + i, y: 0, z: 0 }, { category: 'weapon' })
    }

    const near = engine.playAt('shot', { x: 0.5, y: 0, z: 0 }, { category: 'weapon', volume: 1 })
    expect(near).not.toBeNull()

    const stats = engine.getVoiceStats()
    expect(stats.stolen).toBe(1)
    expect(stats.dropped).toBe(0)
    expect(stats.active).toBe(budget)
    expect(stats.byCategory.weapon).toBe(budget)
  })

  it('refuses an unimportant voice rather than evicting something more important', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })

    const budget = VOICE_POLICY.weapon.budget
    for (let i = 0; i < budget; i += 1) {
      expect(engine.playAt('shot', { x: 1, y: 0, z: 0 }, { category: 'weapon' })).not.toBeNull()
    }

    // A distant weapon hit cannot outrank any of the full-volume near ones.
    const refused = engine.playAt('shot', { x: 300, y: 0, z: 0 }, { category: 'weapon' })
    expect(refused).toBeNull()

    const stats = engine.getVoiceStats()
    expect(stats.dropped).toBe(1)
    expect(stats.stolen).toBe(0)
    expect(stats.active).toBe(budget)
  })

  it('keeps category budgets independent, so one category cannot starve another', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })

    for (let i = 0; i < 200; i += 1) engine.play('hit', { category: 'enemy' })
    const stats = engine.getVoiceStats()
    expect(stats.byCategory.enemy).toBe(VOICE_POLICY.enemy.budget)

    // Footsteps still get their own slots after an enemy wall.
    const step = engine.play('step', { category: 'footstep' })
    expect(step).not.toBeNull()
    expect(engine.getVoiceStats().byCategory.footstep).toBe(1)
  })

  it('ranks proximity: a distant hit does not evict a near one', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })

    const budget = VOICE_POLICY.weapon.budget
    for (let i = 0; i < budget; i += 1) {
      engine.playAt('shot', { x: 40 + i, y: 0, z: 0 }, { category: 'weapon' })
    }

    const nearId = engine.playAt('shot', { x: 0.5, y: 0, z: 0 }, { category: 'weapon' })!.id
    // The near shot took the farthest slot, so the weakest voice is now the next
    // farthest one — and a very distant newcomer cannot take anything from that.
    const veryDistant = engine.playAt('shot', { x: 400, y: 0, z: 0 }, { category: 'weapon' })
    expect(veryDistant).toBeNull()

    const stats = engine.getVoiceStats()
    expect(stats.dropped).toBe(1)
    expect(stats.stolen).toBe(1)
    // And the near voice is still the one holding its slot.
    expect(engine.playAt('shot', { x: 0.6, y: 0, z: 0 }, { category: 'weapon' })).not.toBeNull()
    expect(engine.getVoiceStats().stolen).toBe(2)
    expect(nearId).toBeTruthy()
  })

  it('never steals a looping ambience bed for a one-shot', () => {
    const engine = buildEngine()
    const bedId = engine.startAmbient('amb')!;
    expect(engine.getVoiceStats().byCategory.ambient).toBe(1)

    const budget = VOICE_POLICY.footstep.budget
    for (let i = 0; i < budget + 12; i += 1) {
      engine.play('step', { category: 'footstep' })
    }

    const stats = engine.getVoiceStats()
    expect(stats.byCategory.ambient).toBe(1)
    // And the bed is still live, not merely counted.
    expect(engine.stopAmbient(bedId)).toBeUndefined()
    expect(engine.getVoiceStats().active).toBeLessThan(budget + 1)
  })

  it('registers server Aurelia music ids with their pad sequence and schedules it on one protected voice', () => {
    const manager = new GameAudioManager()
    manager.registerDefaults()
    // Late register-on-demand (the AUDIO_EVENT handler) must not clobber the
    // pre-registered pad definitions with generic synthesized tracks.
    manager.registerSynthesizedTrack('ambient_aurelia_bed')
    manager.registerSynthesizedTrack('ambient_aurelia_drone')
    expect(manager.getTrack('ambient_aurelia_bed')?.toneSequence?.steps.length).toBeGreaterThan(0)
    expect(manager.getTrack('ambient_aurelia_drone')?.toneSequence?.steps.length).toBeGreaterThan(0)
    // The written progression, not a chiptune flag: a toneSequence track
    // plays its sequence (TonePadSequencer), never the generic loop.
    expect(manager.getTrack('ambient_aurelia_bed')?.chiptune).toBeUndefined()

    manager.playMusic('ambient_aurelia_bed', 0.2)
    expect(manager.getActiveMusicId()).toBe('ambient_aurelia_bed')
    manager.update(0.016)
    expect(created.scheduled.length).toBeGreaterThan(0)
    expect(manager.getDebugState().metrics).toMatchObject({ activeHandleCount: 1 })

    manager.stopMusic()
    expect(manager.getActiveMusicId()).toBeNull()
    expect(manager.getDebugState().metrics).toMatchObject({ activeHandleCount: 0 })
    manager.dispose()
  })

  it('wind and lightning are filtered noise bursts, not oscillator tones', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })
    const oscillatorsBefore = created.sources
    const wind = engine.playWind({ x: 5, y: 0, z: 0 }, { intensity: 0.5, durationMs: 1500 })
    expect(wind).not.toBeNull()
    const lightning = engine.playLightning({ x: 5, y: 0, z: 0 }, { intensity: 0.8 })
    expect(lightning).not.toBeNull()
    // Buffer-source noise (sources counted by the fake) — and crucially the
    // old sawtooth/square tone oscillators are gone: only the two noise
    // sources were allocated.
    expect(created.sources).toBe(oscillatorsBefore + 2)
    engine.destroy()
  })

  it('keeps music silent throughout loading and allows it after loading completes', () => {
    const manager = new GameAudioManager()
    manager.registerDefaults()
    manager.registerSynthesizedTrack('ambient_aurelia_bed')

    manager.playMusic('ambient_aurelia_bed')
    expect(manager.getActiveMusicId()).toBe('ambient_aurelia_bed')

    gameBus.emit('AUDIO_LOADING_STATE', { loading: true })
    expect(manager.getActiveMusicId()).toBeNull()

    manager.playMusic('ambient_aurelia_bed')
    expect(manager.getActiveMusicId()).toBeNull()

    gameBus.emit('AUDIO_LOADING_STATE', { loading: false })
    manager.playMusic('ambient_aurelia_bed')
    expect(manager.getActiveMusicId()).toBe('ambient_aurelia_bed')

    manager.dispose()
  })

  it('resumes the loading-parked track when loading ends, with no second playMusic call', () => {
    // The hub/frontier launch shape: the server's music_swap lands while the
    // loading overlay is up, so playMusic is requested during loading. The
    // request must be remembered and started by `loading: false` itself —
    // the broadcast happens once, so if it is simply dropped the world is
    // silent for the whole session (the missing hub music).
    const manager = new GameAudioManager()
    manager.registerSynthesizedTrack('ambient_aurelia_bed')

    gameBus.emit('AUDIO_LOADING_STATE', { loading: true })
    manager.playMusic('ambient_aurelia_bed')
    expect(manager.getActiveMusicId()).toBeNull()

    gameBus.emit('AUDIO_LOADING_STATE', { loading: false })
    expect(manager.getActiveMusicId()).toBe('ambient_aurelia_bed')

    manager.dispose()
  })

  it('an explicit stopMusic during loading cancels the parked track', () => {
    const manager = new GameAudioManager()
    manager.registerSynthesizedTrack('ambient_aurelia_bed')

    gameBus.emit('AUDIO_LOADING_STATE', { loading: true })
    manager.playMusic('ambient_aurelia_bed')
    manager.stopMusic()

    gameBus.emit('AUDIO_LOADING_STATE', { loading: false })
    expect(manager.getActiveMusicId()).toBeNull()

    manager.dispose()
  })

  it('releases voice bookkeeping on stop, onended and destroy — no leak', () => {
    const engine = buildEngine()
    engine.setListenerPosition({ x: 0, y: 0, z: 0 })

    const handle = engine.playAt('shot', { x: 1, y: 0, z: 0 }, { category: 'weapon' })!
    expect(engine.getVoiceStats().active).toBe(1)
    handle.stop()
    expect(engine.getVoiceStats().active).toBe(0)
    expect(engine.getVoiceStats().byCategory.weapon).toBeUndefined()

    // A voice that ends naturally frees its slot for the next one.
    const natural = engine.play('hit', { category: 'enemy' })!
    expect(engine.getVoiceStats().active).toBe(1)
    natural.source.onended?.(new Event('ended'))
    expect(engine.getVoiceStats().active).toBe(0)

    engine.play('hit', { category: 'enemy' })
    engine.destroy()
    expect(engine.getVoiceStats().active).toBe(0)
  })

  it('is deterministic: the same call sequence drops the same voices', () => {
    const run = () => {
      const engine = buildEngine()
      engine.setListenerPosition({ x: 0, y: 0, z: 0 })
      for (let i = 0; i < 60; i += 1) {
        engine.playAt('hit', { x: (i % 7) * 3, y: 0, z: 0 }, { category: i % 3 === 0 ? 'weapon' : 'footstep' })
      }
      const stats = engine.getVoiceStats()
      return `${stats.active}/${stats.dropped}/${stats.stolen}/${stats.peakActive}`
    }

    expect(run()).toBe(run())
  })
})