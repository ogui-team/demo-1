import type { WebSocket } from 'ws'
import {
  classifyGameplayCommandKey,
  consumeRateLimit,
  type SocketGuardState,
} from '../../server/src/http/httpGuards'

// E1: second-level rate buckets for the sub-command inside GAMEPLAY_COMMAND.
// The envelope bucket alone cannot tell a chat flood from combat commands.

function fakeSocket(): WebSocket {
  return {
    readyState: 1,
    send: () => undefined,
    close: () => undefined,
    terminate: () => undefined,
  } as unknown as WebSocket
}

function freshGuard(): SocketGuardState {
  return { malformedMessages: 0, rateLimitViolations: 0, rates: new Map() }
}

describe('classifyGameplayCommandKey', () => {
  it('maps the metered families to their own buckets', () => {
    expect(classifyGameplayCommandKey('chat_send')).toBe('CHAT')
    expect(classifyGameplayCommandKey('rp_chat_whisper')).toBe('CHAT')
    expect(classifyGameplayCommandKey('trade_offer')).toBe('TRADE')
    expect(classifyGameplayCommandKey('trade_accept')).toBe('TRADE')
    expect(classifyGameplayCommandKey('auction_list')).toBe('AUCTION')
    expect(classifyGameplayCommandKey('craft_potion')).toBe('CRAFTING')
    expect(classifyGameplayCommandKey('gm_teleport')).toBe('GM_ACTION')
    expect(classifyGameplayCommandKey('debug_set_status_movement')).toBe('GM_ACTION')
    expect(classifyGameplayCommandKey('spawn_army')).toBe('GM_ACTION')
  })

  it('leaves ordinary combat commands to the envelope bucket', () => {
    expect(classifyGameplayCommandKey('attack')).toBeNull()
    expect(classifyGameplayCommandKey('skill_cast')).toBeNull()
    expect(classifyGameplayCommandKey(undefined)).toBeNull()
    expect(classifyGameplayCommandKey(null)).toBeNull()
    expect(classifyGameplayCommandKey('')).toBeNull()
  })
})

describe('consumeRateLimit second-level buckets', () => {
  it('admits up to the chat limit and refuses beyond it', () => {
    const guard = freshGuard()
    const ws = fakeSocket()
    for (let i = 0; i < 6; i += 1) {
      expect(consumeRateLimit(ws, guard, 'CHAT')).toBe(true)
    }
    expect(consumeRateLimit(ws, guard, 'CHAT')).toBe(false)
  })

  it('keeps buckets independent: a chat flood does not spend the trade quota', () => {
    const guard = freshGuard()
    const ws = fakeSocket()
    for (let i = 0; i < 8; i += 1) consumeRateLimit(ws, guard, 'CHAT')
    expect(consumeRateLimit(ws, guard, 'TRADE')).toBe(true)
    expect(consumeRateLimit(ws, guard, 'GAMEPLAY_COMMAND')).toBe(true)
  })
})
