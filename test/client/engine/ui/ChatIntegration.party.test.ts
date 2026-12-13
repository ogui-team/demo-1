// @vitest-environment happy-dom
//
// The party command is intercepted on the CLIENT because it needs a live
// PartyClient that the chat layer does not otherwise know about. This suite
// proves the interception exists: without it, `/invite Bob` would be sent to
// the server as ordinary chat and no party would ever form.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { ChatIntegration } from '../../../../client/src/4-runtime/runtime/bootstrap/ChatIntegration'

function createIntegration() {
  const sendGameplayCommand = vi.fn()
  const party = {
    invite: vi.fn(),
    accept: vi.fn(),
    decline: vi.fn(),
    leave: vi.fn(),
    kick: vi.fn(),
    disband: vi.fn(),
  }

  const integration = new ChatIntegration({
    inputRouter: {} as never,
    multiplayerClient: { sendGameplayCommand },
    canvas: document.createElement('canvas'),
    party: party as never,
  } as never)

  return { integration, sendGameplayCommand, party }
}

describe('ChatIntegration party commands', () => {
  let integration: ChatIntegration | null = null

  beforeEach(() => {
    integration = null
  })

  afterEach(() => {
    integration?.dispose()
    integration = null
    document.body.replaceChildren()
  })

  it('routes /invite to the party client and never sends it as chat', () => {
    const harness = createIntegration()
    integration = harness.integration

    harness.integration.getChatSystem().send('global', '/invite Bob')

    expect(harness.party.invite).toHaveBeenCalledWith('Bob')
    expect(harness.sendGameplayCommand).not.toHaveBeenCalled()
  })

  it('routes /party leave and /party kick', () => {
    const harness = createIntegration()
    integration = harness.integration

    harness.integration.getChatSystem().send('global', '/party kick Bob')
    harness.integration.getChatSystem().send('global', '/party leave')

    expect(harness.party.kick).toHaveBeenCalledWith('Bob')
    expect(harness.party.leave).toHaveBeenCalledTimes(1)
    expect(harness.sendGameplayCommand).not.toHaveBeenCalled()
  })

  it('still sends ordinary text as chat', () => {
    const harness = createIntegration()
    integration = harness.integration

    harness.integration.getChatSystem().send('global', 'hello world')

    // 'chat_send' is the server's declared wire name (GameplayCommands.ts);
    // this assertion used to pin 'CHAT_SEND', which the server's exact-match
    // switch dropped — a test that guarded the bug as if it were the contract.
    expect(harness.sendGameplayCommand).toHaveBeenCalledWith('chat_send', {
      channel: 'global',
      text: 'hello world',
    })
    expect(harness.party.invite).not.toHaveBeenCalled()
  })

  it('shows usage when /invite has no target instead of sending an empty invite', () => {
    const harness = createIntegration()
    integration = harness.integration

    harness.integration.getChatSystem().send('global', '/invite')

    expect(harness.party.invite).not.toHaveBeenCalled()
    expect(harness.sendGameplayCommand).not.toHaveBeenCalled()
  })
})