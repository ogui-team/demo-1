import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { InventoryGridManager, type InventorySocketPort } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * The session-bound socket has to be preferred over REST — and has to admit when
 * it did not manage to send.
 *
 * The reason the transport matters: the REST routes took `:playerId` from the URL
 * and compared it to nothing, while the server has handled the same four
 * operations over the socket since the beginning with the id taken from the
 * connection. This file pins the client's half of that switch, including the part
 * that is easy to get wrong — `_send` drops silently on a closed socket, and these
 * are mutations the grid has already applied optimistically.
 */

const mkItem = (over: Partial<Record<string, unknown>> = {}) => ({
  instanceId: 'i_1',
  itemId: 'weapon_pistol',
  gridX: 0,
  gridY: 0,
  quantity: 1,
  equipped: false,
  ...over,
})

/**
 * The two defs these tests need, in the shape `_fetchCatalog` expects.
 *
 * `equipment` is `EquipmentKind`, not a damage class: the valid values are
 * weapon / helm / armor / gloves / boots / belt / amulet / ring, and
 * `slotsForKind` returns undefined for anything else — so `'ranged'` here fails
 * with a TypeError inside the shared contract rather than a useful message. The
 * server catalog uses `'weapon'` on every firearm (`server/src/data/itemCatalog.ts`).
 */
const CATALOG = [
  {
    id: 'weapon_pistol', label: 'Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1, description: '', color: '#101828', symbol: 'PST',
  },
  {
    id: 'health_small', label: 'Medkit', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 10, description: '', color: '#203040', symbol: 'MED',
  },
]

/**
 * A manager with a known inventory and a REAL catalog.
 *
 * The catalog is fed through the constructor's own `/inventory/catalog` fetch
 * rather than by poking the private map. `_fetchCatalog` is async and calls
 * `_seedFallbackCatalog()` when it cannot use the response, so a rejected fetch
 * quietly replaces whatever the test set up — and the fallback defs carry no
 * `equipment` field, which is exactly what `equipItem` reads. Overriding the map
 * after construction looked equivalent and was not.
 *
 * Returns a PROMISE because that fetch has to land first: `canPlace` and
 * `equipItem` both return false against an empty catalog, which reads exactly like
 * a broken transport if the test does not wait.
 */
async function makeManager(opts: { items?: ReturnType<typeof mkItem>[]; offline?: boolean } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/inventory/catalog')) {
      return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ catalog: CATALOG }) }
    }
    // Any inventory mutation reaching fetch is a failure of the thing under test.
    throw new Error(`unexpected REST call: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  const manager = new InventoryGridManager()
  await new Promise<void>((resolve) => { manager.onCatalogReady(resolve) })

  const inv = {
    version: 1,
    cols: 10,
    rows: 8,
    items: opts.items ?? [mkItem()],
    equipment: {},
  }
  ;(manager as unknown as { inventory: unknown }).inventory = inv
  ;(manager as unknown as { playerId: string }).playerId = 'p_test'
  if (opts.offline === true) {
    ;(manager as unknown as { offlineMode: boolean }).offlineMode = true
  }
  return { manager, fetchMock, inv }
}

const socket = (over: Partial<InventorySocketPort> = {}): InventorySocketPort => ({
  sendMove: vi.fn(() => true),
  sendEquip: vi.fn(() => true),
  sendDrop: vi.fn(() => true),
  sendRequest: vi.fn(() => true),
  ...over,
})

describe('InventoryGridManager — socket transport', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('moves over the socket when it accepted the message', async () => {
    const { manager, fetchMock } = await makeManager();
    const port = socket();
    manager.socket = port;
    fetchMock.mockClear();

    expect(await manager.moveItem('i_1', 3, 4)).toBe(true);
    expect(port.sendMove).toHaveBeenCalledWith('i_1', 3, 4);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to REST when the socket did not actually send', async () => {
    // The closed-socket case. `_send` drops silently, so a manager that assumed
    // "socket present" would apply an optimistic move the server never heard about
    // and report success. That is a permanent divergence, not a no-op.
    const { manager, fetchMock } = await makeManager();
    manager.socket = socket({ sendMove: vi.fn(() => false) });
    fetchMock.mockClear();
    fetchMock.mockImplementation((async (input: RequestInfo | URL) => ({
      ok: true,
      headers: { get: () => 'application/json' as const },
      json: async () => ({
        inventory: { version: 1, cols: 10, rows: 8, items: [mkItem({ gridX: 3, gridY: 4 })], equipment: {} },
      }),
    })) as never);

    expect(await manager.moveItem('i_1', 3, 4)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reverts the optimistic move when neither transport answers', async () => {
    const { manager, inv, fetchMock } = await makeManager();
    manager.socket = socket({ sendMove: vi.fn(() => false) });
    fetchMock.mockClear();
    fetchMock.mockRejectedValue(new Error('offline'));

    expect(await manager.moveItem('i_1', 3, 4)).toBe(false);
    expect(inv.items[0]!.gridX).toBe(0);
    expect(inv.items[0]!.gridY).toBe(0);
  });

  it('equips over the socket', async () => {
    const { manager, fetchMock } = await makeManager();
    const port = socket();
    manager.socket = port;
    fetchMock.mockClear();

    expect(await manager.equipItem('i_1', 'weapon')).toBe(true);
    expect(port.sendEquip).toHaveBeenCalledWith('i_1', 'weapon');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops over the socket', async () => {
    const { manager, fetchMock } = await makeManager();
    const port = socket();
    manager.socket = port;
    fetchMock.mockClear();

    expect(await manager.dropItem('i_1')).toBe(true);
    expect(port.sendDrop).toHaveBeenCalledWith('i_1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('spawns nothing on a socket drop, so a refusal cannot leave a ghost', async () => {
    // The optimistic splice happens before the server agrees. If the server refuses
    // it answers INVENTORY_ERROR plus an INVENTORY_SYNC that restores the
    // inventory — but a ground entity spawned here would survive that restore and
    // be pickable a second time.
    const { manager } = await makeManager();
    const spawner = vi.fn();
    manager.localDropSpawner = spawner;
    manager.socket = socket();

    await manager.dropItem('i_1');

    expect(spawner).not.toHaveBeenCalled();
  });

  it('still spawns on the offline path, because nothing else will', async () => {
    const { manager } = await makeManager({ offline: true });
    const spawner = vi.fn();
    manager.localDropSpawner = spawner;

    expect(await manager.dropItem('i_1')).toBe(true);
    expect(spawner).toHaveBeenCalled();
  });
})

describe('InventoryGridManager.handleMessage', () => {
  it('adopts an INVENTORY_SYNC as the authority', async () => {
    const { manager } = await makeManager()
    manager.handleMessage({
      type: 'INVENTORY_SYNC',
      inventory: { version: 9, cols: 10, rows: 8, items: [mkItem({ gridX: 5, gridY: 6 })], equipment: {} },
    })
    // Read through the manager, not through the object the test seeded: a sync
    // REPLACES the inventory rather than editing it, so a local reference is stale
    // by definition the moment one arrives. Asserting on the stale copy would pass
    // while the manager held something else entirely.
    expect(manager.getInventory()!.items[0]!.gridX).toBe(5)
    expect(manager.getInventory()!.version).toBe(9)
  })

  it('records an INVENTORY_ERROR instead of discarding it', async () => {
    // It used to be handled NOWHERE. MultiplayerClient demultiplexed it, emitted
    // it locally and on the gameBus, and nothing listened — so the server's reason
    // for refusing a move was computed and thrown away.
    const { manager } = await makeManager()
    expect(manager.getLastServerError()).toBeNull()
    manager.handleMessage({ type: 'INVENTORY_ERROR', reason: 'Item instance not found' })
    expect(manager.getLastServerError()).toBe('Item instance not found')
  })

  it('clears the last error once the server syncs', async () => {
    // Otherwise a player refused once and then successful keeps seeing the stale
    // reason every time they ask.
    const { manager } = await makeManager()
    manager.handleMessage({ type: 'INVENTORY_ERROR', reason: 'nope' })
    manager.handleMessage({ type: 'INVENTORY_SYNC', inventory: { version: 2, cols: 10, rows: 8, items: [], equipment: {} } })
    expect(manager.getLastServerError()).toBeNull()
  })

  it('releases the offline latch when a sync arrives, because content and ownership are one state', async () => {
    // THE reported "inventory changes fail" bug. `offlineMode` is set by a
    // boot-time init fallback or a game-mode loadout and used to survive every
    // INVENTORY_SYNC: the grid then SHOWED server items while the manager still
    // believed they were local — `equipItem` returned `true` at its offline
    // gate without ever sending, and `hasServerInventorySource()` reported
    // false across a server-owned grid. The sync is the server claiming the
    // grid, so ownership has to move WITH the content.
    const { manager } = await makeManager({ offline: true })
    expect(manager.hasServerInventorySource()).toBe(false)

    manager.handleMessage({
      type: 'INVENTORY_SYNC',
      inventory: { version: 9, cols: 10, rows: 8, items: [mkItem()], equipment: {} },
    })

    expect(manager.hasServerInventorySource()).toBe(true)
  })

  it('actually sends the equip once the sync has claimed the grid', async () => {
    // The behavioral half of the same latch. Unreleased, this equip answered
    // `true` inside `equipItem`'s offline gate and the socket never saw it — a
    // locally complete change that goes nowhere, which is exactly what the
    // player reported.
    const { manager } = await makeManager({ offline: true })
    const port = socket()
    manager.socket = port
    manager.handleMessage({
      type: 'INVENTORY_SYNC',
      inventory: { version: 9, cols: 10, rows: 8, items: [mkItem()], equipment: {} },
    })

    expect(await manager.equipItem('i_1', 'weapon')).toBe(true)
    expect(port.sendEquip).toHaveBeenCalledWith('i_1', 'weapon')
  })

  it('ignores messages that are not inventory traffic', async () => {
    const { manager } = await makeManager()
    manager.handleMessage({ type: 'PLAYER_DAMAGE' })
    expect(manager.getLastServerError()).toBeNull()
  })
})