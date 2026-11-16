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

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  InventoryGridManager,
  migrateInventory,
  type InventorySocketPort,
} from '@engine/gameplay/systems/inventory/InventoryGridManager'
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger'

// The logger owns the console sink now (see test/network/VoiceChat.signal.test.ts
// for the full why): the ring buffer is the record, with the dedup window
// flushed first, instead of a raw console.warn spy. The logger's dedup key is
// level|system|message and process-wide, so a repeat that fires inside the
// one-second window collapses to an `(xN)` line — flushing before each read
// makes a count a count regardless of how the tests interleave.
function warnLinesContaining(substring: string): string[] {
  getEngineLogger().flushDedup()
  return getEngineLogger()
    .getRecentLogs(250)
    .filter(
      (line) => line.includes('] WARN [InventoryGridManager]') && line.includes(substring),
    )
}

/**
 * The client half of making the hotbar arrangement a server fact.
 *
 * The interesting part is NOT the optimistic write — it is the sync that follows.
 * `INVENTORY_SYNC` replaces the whole inventory, so a sync that was already in
 * flight when the player pinned something arrives carrying the OLD arrangement and
 * visibly undoes the drag. That is the bug this file exists to prevent, and it is
 * why `pendingToolbarPins` exists rather than the simpler "just take the sync".
 */

interface Harness {
  manager: InventoryGridManager
  sent: Array<Record<string, string>>
  sentOk: { value: boolean }
  socket: InventorySocketPort
}

function makeHarness(sentOk = true): Harness {
  const manager = new InventoryGridManager()
  const sent: Array<Record<string, string>> = []
  const sentFlag = { value: sentOk }
  const socket: InventorySocketPort = {
    sendMove: () => true,
    sendEquip: () => true,
    sendDrop: () => true,
    sendRequest: () => true,
    sendToolbarPins: (pins) => {
      if (!sentFlag.value) return false
      sent.push(pins)
      return true
    },
  }
  manager.socket = socket
  return { manager, sent, sentOk: sentFlag, socket }
}

function seed(
  manager: InventoryGridManager,
  pins?: Record<string, string>,
  instanceIds: string[] = ['usr_alpha', 'usr_beta'],
): void {
  const items = instanceIds.map((instanceId, index) => ({
    instanceId,
    itemId: index === 0 ? 'weapon_pistol' : 'tome_fire_imp',
    gridX: index * 3,
    gridY: 0,
    quantity: 1,
    equipped: false,
  }));
  manager.handleMessage({
    type: 'INVENTORY_SYNC',
    inventory: {
      playerId: 'player-1',
      cols: 10,
      rows: 6,
      items,
      equipment: {},
      equippedWeapon: null,
      equippedArmor: null,
      ...(pins ? { toolbarPins: pins } : {}),
      version: 1,
    },
  })
}

describe('InventoryGridManager — toolbar pins', () => {
  // `vi.spyOn` returns the EXISTING spy when the method is already one, so without
  // this a later test's warning count includes an earlier test's calls. That is how
  // "warns once" passed as two.
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('adopts the pins the server sends', () => {
    const { manager } = makeHarness()

    seed(manager, { '2': 'usr_beta', '0': 'usr_alpha' })

    expect(manager.getToolbarPins()).toEqual({ '2': 'usr_beta', '0': 'usr_alpha' })
  })

  it('writes the new arrangement locally and sends it, on one call', () => {
    const { manager, sent } = makeHarness()
    seed(manager)

    const left = manager.sendToolbarPins({ '0': 'usr_beta' })

    expect(left).toBe(true)
    expect(manager.getToolbarPins()).toEqual({ '0': 'usr_beta' })
    // The whole map, not a delta: "unpin everything" has no expression as a
    // single-pin message.
    expect(sent).toEqual([{ '0': 'usr_beta' }])
  })

  it('does not let a stale in-flight sync undo the drag', () => {
    const { manager } = makeHarness()
    seed(manager, { '0': 'usr_alpha' })

    manager.sendToolbarPins({ '3': 'usr_beta' })

    // The server had already answered an earlier request when this left, so this
    // sync carries the arrangement from BEFORE the pin. It is ordered delivery, so
    // it is genuinely older — and it must not win.
    seed(manager, { '0': 'usr_alpha' })

    expect(manager.getToolbarPins()).toEqual({ '3': 'usr_beta' })
  })

  it('lets the server win when the item it pinned is gone, and says so', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { manager, sent } = makeHarness()
    seed(manager)

    // The client's copy is stale: the item was consumed server-side and the sync has
    // not landed yet, so the pin passes the CLIENT's ownership check and is sent.
    // That is the only way a pin can be refused — the two validators are
    // deliberately symmetric, so anything the client would reject never leaves.
    manager.sendToolbarPins({ '1': 'usr_beta' })
    expect(sent).toEqual([{ '1': 'usr_beta' }])

    seed(manager, {}, ['usr_alpha'])

    // The server's word is the fact, and the pin is gone.
    expect(manager.getToolbarPins()).toEqual({})
    expect(warnLinesContaining('toolbar pins').length).toBeGreaterThan(0)
  })

  it('warns once per pin episode, not once per sync', () => {
    const { manager } = makeHarness()
    seed(manager)
    const baseline = warnLinesContaining('toolbar pins').length

    manager.sendToolbarPins({ '1': 'usr_beta' })
    seed(manager, {}, ['usr_alpha'])
    seed(manager, {}, ['usr_alpha'])

    // Syncs also arrive for unrelated reasons — a kill reward fires on every frontier
    // mob — and a warning that repeats is a warning nobody reads.
    expect(warnLinesContaining('toolbar pins').length - baseline).toBe(1)
  })

  it('clears the pending pin once the server agrees', () => {
    const { manager } = makeHarness()
    seed(manager)

    manager.sendToolbarPins({ '1': 'usr_beta' })
    seed(manager, { '1': 'usr_beta' })   // the answer
    seed(manager, {})                    // a later, unrelated change now wins

    expect(manager.getToolbarPins()).toEqual({})
  })

  it('refuses a pin the local inventory cannot back, before it leaves the client', () => {
    const { manager, sent } = makeHarness()
    seed(manager)

    manager.sendToolbarPins({ '0': 'usr_alpha', '1': 'usr_imaginary' })

    expect(manager.getToolbarPins()).toEqual({ '0': 'usr_alpha' })
    expect(sent).toEqual([{ '0': 'usr_alpha' }])
  })

  it('keeps the pins in the local document when the send does not leave', () => {
    const { manager, sentOk } = makeHarness(false)
    seed(manager)

    const left = manager.sendToolbarPins({ '0': 'usr_beta' })

    expect(left).toBe(false)
    // Nothing better to fall back to, so the player's arrangement stands for this
    // session — but the client must not go on believing the server owes an echo.
    expect(manager.getToolbarPins()).toEqual({ '0': 'usr_beta' })
    seed(manager, {})
    expect(manager.getToolbarPins()).toEqual({})
  })

  it('refuses to pin an item the inventory does not hold', () => {
    const { manager, sent } = makeHarness()
    seed(manager)

    manager.sendToolbarPins({ '0': 'usr_alpha', '1': 'usr_imaginary' })

    expect(manager.getToolbarPins()).toEqual({ '0': 'usr_alpha' })
    expect(sent).toEqual([{ '0': 'usr_alpha' }])
  })

  it('works with no socket at all, which is the offline path', () => {
    const manager = new InventoryGridManager()
    seed(manager)

    expect(manager.sendToolbarPins({ '0': 'usr_beta' })).toBe(false)
    expect(manager.getToolbarPins()).toEqual({ '0': 'usr_beta' })
  })
})

describe('migrateInventory — pins', () => {
  it('normalises a pin map that arrived over the wire', () => {
    const migrated = migrateInventory({
      items: [{ instanceId: 'usr_a', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1 }],
      toolbarPins: { '1': 'usr_a', '-2': 'usr_a', 'x': 'usr_a', '4': 7 },
    })

    expect(migrated.toolbarPins).toEqual({ '1': 'usr_a' })
  })

  it('prunes a pin to an instance the document does not contain', () => {
    const migrated = migrateInventory({
      items: [{ instanceId: 'usr_a', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1 }],
      toolbarPins: { '0': 'usr_a', '1': 'usr_gone' },
    })

    expect(migrated.toolbarPins).toEqual({ '0': 'usr_a' })
  })

  it('gives a document with no pins an empty map rather than undefined', () => {
    expect(migrateInventory({ items: [] }).toolbarPins).toEqual({})
  })

  it('never calls a setter on the prototype through a pin key', () => {
    // `__proto__` in a JSON payload becomes a real own property when written with
    // bracket notation on a plain object, and `JSON.parse` produces exactly that
    // for a key of that name. Object.entries sees it; assigning through it does not
    // pollute anything, but it must not end up as a pin either.
    const migrated = migrateInventory({
      items: [{ instanceId: 'usr_a', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1 }],
      toolbarPins: JSON.parse('{"0":"usr_a","__proto__":"usr_a"}'),
    })

    expect(migrated.toolbarPins).toEqual({ '0': 'usr_a' })
    expect(({} as Record<string, unknown>).usr_a).toBeUndefined()
  })

  it('leaves the source object alone', () => {
    const raw = { items: [], toolbarPins: { '0': 'usr_a', '9': 'usr_gone' } }

    migrateInventory(raw)

    // A migration that reached back into its input would be editing the caller's
    // payload, which is the message the socket handed us.
    expect(raw.toolbarPins).toEqual({ '0': 'usr_a', '9': 'usr_gone' })
  })
})

describe('InventoryGridManager — notification behaviour', () => {
  it('notifies once per sync, so a toolbar listener sees the new arrangement', () => {
    const { manager } = makeHarness()
    const seen: Array<Record<string, string>> = []
    manager.onChange((inv) => seen.push(inv.toolbarPins))

    seed(manager, { '0': 'usr_alpha' })

    expect(seen).toHaveLength(1)
    expect(seen[0]).toEqual({ '0': 'usr_alpha' })
  })

  it('does not notify when only the local pin map changed', () => {
    const { manager } = makeHarness()
    seed(manager)
    const spy = vi.fn()
    manager.onChange(spy)
    spy.mockClear() // `onChange` replays the current inventory on subscribe

    manager.sendToolbarPins({ '0': 'usr_beta' })

    // The toolbar has already re-rendered from its own write; a notify here would
    // make it reconcile against a document it just wrote.
    expect(spy).not.toHaveBeenCalled()
  })
})