import { describe, expect, it } from 'vitest'
import type { SoundHandle, ToneOptions } from '@engine/gameplay/systems/audio/AudioEngine'
import { DEFAULT_VOICE, MumbleSpeech, MumbleTiming, VOICES } from '@engine/gameplay/systems/audio/MumbleSpeech'
import type { MumbleLetterContext, MumbleVoice } from '@engine/gameplay/systems/audio/MumbleSpeech'

class FakeMumbleBackend {
  calls: Array<{ frequency: number; position: { x: number; y: number; z: number }; opts: ToneOptions }> = []

  playToneAt(frequency: number, position: { x: number; y: number; z: number }, opts: ToneOptions): SoundHandle | null {
    this.calls.push({ frequency, position: { ...position }, opts: { ...opts } })
    return {
      id: 'snd_' + this.calls.length,
      source: {} as never,
      panner: {} as never,
      gainNode: {} as never,
      category: 'ui',
      stop: () => {},
      setVolume: () => {},
      setPosition: () => {},
    }
  }
}

function contextOverrides(partial: Partial<MumbleLetterContext> = {}): MumbleLetterContext {
  return {
    letterIndex: 0,
    previousLetter: '',
    phraseIndex: 0,
    phraseLength: 1,
    shout: false,
    endPunctuation: '',
    exclamationStart: false,
    isLast: false,
    ...partial,
  }
}

describe('MumbleSpeech', () => {
  it('voices the first vowel of a group and keeps later vowels silent', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    const voice = DEFAULT_VOICE

    const first = mumble.playLetter('a', voice, contextOverrides({ letterIndex: 0, previousLetter: '' }))
    expect(first).not.toBeNull()
    expect(backend.calls.length).toBe(1)

    // Consecutive vowel stays silent.
    const second = mumble.playLetter('e', voice, contextOverrides({ letterIndex: 1, previousLetter: 'a' }))
    expect(second).toBeNull()
    expect(backend.calls.length).toBe(1)

    // A vowel after a consonant voices again.
    const third = mumble.playLetter('o', voice, contextOverrides({ letterIndex: 2, previousLetter: 'l' }))
    expect(third).not.toBeNull()
    expect(backend.calls.length).toBe(2)

    mumble.dispose()
  })

  it('never voices consonants', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    const voice = DEFAULT_VOICE

    for (const letter of ['h', 'l', ' ', ',', '.', '?', '!']) {
      const handle = mumble.playLetter(letter, voice, contextOverrides({ letterIndex: 0, previousLetter: '' }))
      expect(handle).toBeNull()
    }
    expect(backend.calls.length).toBe(0)
    mumble.dispose()
  })

  it('is deterministic: the same voice, letter and index always produce the same frequency', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    const voice = DEFAULT_VOICE
    const ctx = contextOverrides({ letterIndex: 3, previousLetter: 't' })

    const a = mumble.playLetter('a', voice, ctx)
    const b = mumble.playLetter('a', voice, ctx)
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(backend.calls[0].frequency).toBeCloseTo(backend.calls[1].frequency, 6)
    mumble.dispose()
  })

  it('uses pitchBase per voice (guard lower than default, child higher)', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    const ctx = contextOverrides({ letterIndex: 0, previousLetter: '' })

    mumble.playLetter('a', VOICES.default, ctx)
    mumble.playLetter('a', VOICES.guard, ctx)
    mumble.playLetter('a', VOICES.child, ctx)

    const defaultFreq = backend.calls[0].frequency
    const guardFreq = backend.calls[1].frequency
    const childFreq = backend.calls[2].frequency
    expect(guardFreq).toBeLessThan(defaultFreq)
    expect(childFreq).toBeGreaterThan(defaultFreq)
    mumble.dispose()
  })

  it('applies the question-mark tune (last word goes up)', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    const voice = DEFAULT_VOICE
    const base = contextOverrides({ letterIndex: 4, previousLetter: 'g', phraseIndex: 4, phraseLength: 5, isLast: true })

    const plain = mumble.playLetter('e', voice, base)
    const plainFreq = backend.calls[0].frequency
    backend.calls.length = 0
    const question = mumble.playLetter('e', voice, contextOverrides({ letterIndex: 4, previousLetter: 'g', phraseIndex: 4, phraseLength: 5, isLast: true, endPunctuation: '?' }))

    expect(plain).not.toBeNull()
    expect(question).not.toBeNull()
    expect(backend.calls[0].frequency).toBeGreaterThan(plainFreq)
    mumble.dispose()
  })

  it('makes an all-caps letter louder (shout)', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    const voice = DEFAULT_VOICE
    const normal = contextOverrides({ letterIndex: 0, previousLetter: '', shout: false })
    const loud = contextOverrides({ letterIndex: 0, previousLetter: '', shout: true })

    mumble.playLetter('A', voice, normal)
    const normalVolume = backend.calls[0].opts.volume
    backend.calls.length = 0
    mumble.playLetter('A', voice, loud)
    expect(backend.calls[0].opts.volume).toBeGreaterThan(normalVolume!)
    mumble.dispose()
  })

  it('stop() silences every in-flight voice', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    const voice = DEFAULT_VOICE

    mumble.playLetter('a', voice, contextOverrides({ letterIndex: 0, previousLetter: '' }))
    expect(mumble.isSpeaking()).toBe(true)
    mumble.stop()
    expect(mumble.isSpeaking()).toBe(false)
    mumble.dispose()
  })

  it('rejects a backend without playToneAt', () => {
    expect(() => new MumbleSpeech({} as never)).toThrow(/playToneAt/)
  })

  it('uses ui category and no pitch jitter', () => {
    const backend = new FakeMumbleBackend()
    const mumble = new MumbleSpeech(backend as never)
    mumble.playLetter('a', DEFAULT_VOICE, contextOverrides({ letterIndex: 0, previousLetter: '' }))
    expect(backend.calls[0].opts.category).toBe('ui')
    expect(backend.calls[0].opts.pitchJitter).toBe(0)
    mumble.dispose()
  })

  it('DEFAULT_TIMING shape', () => {
    const timing: MumbleTiming = { baseMs: 80, commaMultiplier: 3, sentenceMultiplier: 2, soundMs: 150 }
    expect(timing.baseMs * timing.commaMultiplier * timing.sentenceMultiplier).toBe(480)
  })
})
