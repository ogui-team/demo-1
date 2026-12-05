import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { InventoryGridManager, migrateInventory } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * INV-003 — a dropped item appears in FRONT of the player, not inside them.
 *
 * The old position was `camera.eye + forward * 1.6, then 1.2 back DOWN the y
 * axis`. A camera sits 1.65 m above the capsule's feet by the shared eye
 * constant, so subtracting a flat 1.2 leaves the item at hip height, mid-body.
 * Look even slightly downward and the landing point is inside the torso, where
 * the item is clipped through the avatar and the player cannot see it.
 *
 * That is the shape AGENTS.md §3 warns about: every number involved was right and
 * the result was wrong, because two conventions (camera-relative vs
 * player-relative) met with nothing stating which one a number was in. The fix is
 * to say the convention where the number is created: player + forward * 1.5 +
 * (0, 0.5, 0).
 */

const CATALOG = [
  {
    id: 'weapon_pistol', label: 'Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1, description: '', color: '#101828', symbol: 'PST',
  },
]

async function makeManager(aim: { position: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } } | null) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/inventory/catalog')) {
      return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ catalog: CATALOG }) }
    }
    throw new Error(`unexpected REST call: ${url}`)
  }))

  const manager = new InventoryGridManager()
  await new Promise<void>((resolve) => { manager.onCatalogReady(resolve) })
  ;(manager as unknown as { playerId: string }).playerId = 'p_test'
  manager.localDropAimSource = () => aim;
  return manager
}

/** The drop position the manager computes, via the same door the drop path uses. */
async function drop(manager: InventoryGridManager) {
  const seen: Array<{ itemId: string; position: { x: number; y: number; z: number }; impulse?: { x: number; y: number; z: number } }> = [];
  manager.localDropSpawner = (itemId, position, impulse) => { seen.push({ itemId, position: position as { x: number; y: number; z: number }, impulse: impulse ?? undefined }) };
  ;(manager as unknown as { inventory: unknown }).inventory = migrateInventory({
    version: 1, cols: 10, rows: 8,
    items: [{ instanceId: 'w_1', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1, equipped: false }],
    equipment: {},
  })
  ;(manager as unknown as { offlineMode: boolean }).offlineMode = true;
  // AWAITED: the drop is an optimistic write followed by a server round trip, and
  // the local spawn happens in the `catch` for the "server unreachable in offline
  // mode" branch. Not awaiting reads the array before the promise resolves, which
  // looks exactly like a drop that spawns nothing.
  await manager.dropItem('w_1');
  return seen;
}

describe('INV-003 — drop position and impulse', () => {
  beforeEach(() => { vi.restoreAllMocks() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('lands 1.5 m forward of the player and 0.5 m above their origin', async () => {
    // A player standing at the origin facing -Z (the engine's default forward).
    const manager = await makeManager({
      position: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: -1 },
    });

    const [call] = await drop(manager);
    expect(call.position).toEqual({ x: 0, y: 0.5, z: -1.5 });
  });

  it('clears the player rather than spawning inside the model', async () => {
    // THE BUG. The old arithmetic produced y = eye(1.65) - 1.2 = 0.45 for this
    // exact pose, which is HIP HEIGHT on a 1.8 m player — inside the capsule.
    // The new rule puts the item at 0.5 above the capsule CENTRE (its origin),
    // which is hand height, and the 1.5 m forward keeps it outside the volume.
    const manager = await makeManager({
      position: { x: 10, y: 1, z: 10 },
      direction: { x: 0, y: 0, z: -1 },
    });

    const [call] = await drop(manager);
    // 1.0 is the capsule centre (feet + half-height), so 1.5 is hand height.
    expect(call.position.y).toBeCloseTo(1.5, 5);
    // And ahead of the player along the facing, not behind or beside.
    expect(call.position.z).toBeCloseTo(8.5, 5);
    expect(call.position.x).toBeCloseTo(10, 5);
  });

  it('uses the heading the player is facing, not the world south', async () => {
    // The aim source used to be a hardcoded `{x:0, y:0, z:-1}` with a comment
    // claiming "forward is unused". It WAS used — as a constant — so every drop
    // in the game landed to the world south regardless of where the player stood
    // or looked.
    const manager = await makeManager({
      position: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
    });

    const [call] = await drop(manager);
    expect(call.position).toEqual({ x: 1.5, y: 0.5, z: 0 });
  });

  it('normalises a diagonal heading so the distance is 1.5 and not 2.1', async () => {
    const manager = await makeManager({
      position: { x: 0, y: 0, z: 0 },
      direction: { x: 3, y: 0, z: 4 },
    });

    const [call] = await drop(manager);
    // (0.6, 0.8) normalised, times 1.5. An unnormalised heading would have put
    // a diagonal-facing player's drop 2.1 m away, which is past arm's length.
    expect(call.position.x).toBeCloseTo(0.9, 5);
    expect(call.position.z).toBeCloseTo(1.2, 5);
    const distance = Math.hypot(call.position.x, call.position.z);
    expect(distance).toBeCloseTo(1.5, 5);
  });

  it('gives the item a light forward impulse and no vertical component', async () => {
    const manager = await makeManager({
      position: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: -1 },
    });

    const [call] = await drop(manager);
    // Horizontal only: a vertical component would throw the item UP, and the y of
    // the position is already the half-metre lift.
    expect(call.impulse).toEqual({ x: 0, y: 0, z: -2.6 });
    const speed = Math.hypot(call.impulse!.x, call.impulse!.z);
    expect(speed).toBeCloseTo(2.6, 5);
  });

  it('falls back to the origin when there is no camera to aim from', async () => {
    // Editor, teardown, a mode with no player. Wrong but visible and recoverable,
    // which is the trade the aim source is nullable for — a drop must not throw.
    const manager = await makeManager(null);

    const [call] = await drop(manager);
    expect(call.position).toEqual({ x: 0, y: 0, z: 0 });
    // With no heading there is no direction to nudge in, so the item does not get
    // an impulse rather than a random one.
    expect(call.impulse).toEqual({ x: 0, y: 0, z: 0 });
  });
})
