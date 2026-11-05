// @vitest-environment happy-dom
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { NPCConversationUI } from '@engine/ui/NPCConversationUI'

class FakeMumble {
  calls: string[] = []
  stopped = false
  playLetter(_letter: string, _voice: unknown, _ctx: unknown): { stop: () => void } | null {
    this.calls.push(_letter)
    return null
  }
  stop(): void { this.stopped = true }
  isSpeaking(): boolean { return false }
  dispose(): void {}
}

describe('NPCConversationUI mumble typewriter', () => {
  let ui: NPCConversationUI
  let mumble: FakeMumble

  beforeEach(() => {
    vi.useFakeTimers()
    mumble = new FakeMumble()
    ui = new NPCConversationUI({ mumble: mumble as any })
  })

  afterEach(() => {
    ui.dispose()
    vi.useRealTimers()
  })

  it('reveals the first letter immediately and types the rest on the timer', () => {
    ui.open('npc_1', 'Guard', 'Hi', [{ kind: 'chitchat', label: 'Hi', enabled: true }])

    const dialogue = document.querySelector('.npc-dialogue') as HTMLParagraphElement
    expect(dialogue.textContent).toBe('H')

    // 'H' is a consonant -> silent; wait one letter gap (80 ms), then 'i' voices.
    vi.advanceTimersByTime(80)
    expect(dialogue.textContent).toBe('Hi')
    expect(mumble.calls).toContain('i')
  })

  it('skip reveals the whole line at once and stops the voice', () => {
    ui.open('npc_1', 'Guard', 'Hello there', [{ kind: 'leave', label: 'Leave', enabled: true }])

    const dialogue = document.querySelector('.npc-dialogue') as HTMLParagraphElement
    dialogue.click()

    expect(dialogue.textContent).toBe('Hello there')
    expect(mumble.stopped).toBe(true)
  })
})
