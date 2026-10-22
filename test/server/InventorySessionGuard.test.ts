import { describe, expect, it, beforeEach } from 'vitest'
import { InventorySessionGuard } from '../../server/src/auth/inventory-session-guard'

/**
 * The REST inventory routes take `:playerId` from the URL and check nothing, so
 * any anonymous caller can move, equip or DELETE a connected player's items. The
 * server has handled the same operations over the socket from the start with the
 * id taken from the connection; nobody sent one, which is why the insecure route
 * was the only route in use.
 *
 * These tests pin the two properties that make the guard safe to ship: it refuses
 * exactly the connected population, and it does not leak state between sockets.
 */

const ws = (name: string) => ({ name }) as unknown as Parameters<InventorySessionGuard['bind']>[0]

describe('InventorySessionGuard', () => {
  let guard: InventorySessionGuard

  beforeEach(() => { guard = new InventorySessionGuard() })

  it('refuses a mutation for a connected player', () => {
    guard.bind(ws('a'), 'p_1')
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }

    expect(guard.guardMutation(res, 'p_1')).toBe(true)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'INVENTORY_OWNED_BY_LIVE_SESSION' }),
    )
  })

  it('lets a player with no socket through', () => {
    // Single-player against a local server. Gating the routes the way
    // `/inventory/give` is gated would have broken exactly this case.
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    expect(guard.guardMutation(res, 'p_alone')).toBe(false)
    expect(res.status).not.toHaveBeenCalled()
  })

  it('does not touch another player', () => {
    guard.bind(ws('a'), 'p_1')
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    expect(guard.guardMutation(res, 'p_2')).toBe(false)
  })

  it('stops guarding once the socket closes', () => {
    const socket = ws('a')
    guard.bind(socket, 'p_1')
    guard.unbind(socket)
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }

    expect(guard.guardMutation(res, 'p_1')).toBe(false)
  })

  it('keeps guarding while a SECOND tab is still open', () => {
    // Unbinding is by socket, never by player. Unbinding by player would leave
    // one tab's disconnect unguarding the other tab's live session.
    const first = ws('first')
    const second = ws('second')
    guard.bind(first, 'p_1')
    guard.bind(second, 'p_1')

    guard.unbind(second)
    expect(guard.isConnected('p_1')).toBe(true)

    guard.unbind(first)
    expect(guard.isConnected('p_1')).toBe(false)
  })

  it('overwrites rather than accumulating on a re-join', () => {
    // A count keyed by player would climb on every re-join and keep answering
    // "connected" after the last socket closed.
    const socket = ws('a')
    guard.bind(socket, 'p_1')
    guard.bind(socket, 'p_1')
    guard.bind(socket, 'p_1')
    expect(guard.size).toBe(1)
    guard.unbind(socket)
    expect(guard.isConnected('p_1')).toBe(false)
  })

  it('rebinds a socket that changed player', () => {
    const socket = ws('a')
    guard.bind(socket, 'p_1')
    guard.bind(socket, 'p_2')

    expect(guard.isConnected('p_1')).toBe(false)
    expect(guard.isConnected('p_2')).toBe(true)
  })

  it('routes a socket to its character inventory and guards that inventory over REST', () => {
    const socket = ws('character-session')
    guard.bind(socket, 'account-1', 'character-1')
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }

    expect(guard.inventoryIdForSocket(socket)).toBe('character-1')
    expect(guard.guardMutation(res, 'character-1')).toBe(true)
  })

  it('ignores an empty player id', () => {
    guard.bind(ws('a'), '')
    expect(guard.size).toBe(0)
    expect(guard.isConnected('')).toBe(false)
  })

  it('unbinding an unknown socket is harmless', () => {
    expect(() => { guard.unbind(ws('ghost')) }).not.toThrow()
  })
})