import {
  AuctionHouseService,
  AUCTION_HOUSE_FEE_RATE,
  type AuctionHousePorts,
} from '../../server/src/gameplay/AuctionHouseService'
import type { MarketplaceListingRow } from '../../server/src/db/SQLiteAccountDatabase'

// E3: the double-buy lock and the money trail. Fake ports reproduce the
// store's one-winner semantics (markSoldIfActive flips exactly once) and an
// in-memory inventory per account, so the arithmetic is asserted exactly.

function fakeWorld() {
  const listings = new Map<string, MarketplaceListingRow>()
  const inventories = new Map<string, Map<string, number>>()
  let seq = 0

  const countOf = (accountId: string, itemId: string): number =>
    inventories.get(accountId)?.get(itemId) ?? 0
  const add = (accountId: string, itemId: string, count: number): void => {
    const inv = inventories.get(accountId) ?? new Map<string, number>()
    inv.set(itemId, (inv.get(itemId) ?? 0) + count)
    inventories.set(accountId, inv)
  }

  const ports: AuctionHousePorts = {
    createListing: (row) => {
      if (listings.has(row.listingId)) return 'duplicate'
      listings.set(row.listingId, {
        listingId: row.listingId,
        sellerAccountId: row.sellerAccountId,
        sellerCharacterId: row.sellerCharacterId,
        itemId: row.itemId,
        itemType: row.itemType,
        priceMinor: row.priceMinor,
        currency: row.currency,
        quantity: row.quantity,
        status: 'active',
        createdAt: 1000,
        expiresAt: row.expiresAt,
        itemMetadata: row.itemMetadata ?? null,
      })
      return 'recorded'
    },
    getListing: (id) => listings.get(id) ?? null,
    markSoldIfActive: (id) => {
      const row = listings.get(id)
      if (!row || row.status !== 'active') return false
      listings.set(id, { ...row, status: 'sold' })
      return true
    },
    markCancelledIfActive: (id) => {
      const row = listings.get(id)
      if (!row || row.status !== 'active') return false
      listings.set(id, { ...row, status: 'cancelled' })
      return true
    },
    updateListingStatus: (id, status) => {
      const row = listings.get(id)
      if (!row) return false
      listings.set(id, { ...row, status })
      return true
    },
    countItem: countOf,
    removeItem: (accountId, itemId, count) => {
      if (countOf(accountId, itemId) < count) return false
      add(accountId, itemId, -count)
      return true
    },
    giveItem: (accountId, itemId, count) => {
      add(accountId, itemId, count)
      return true
    },
    getGold: (accountId) => countOf(accountId, 'gold_coin'),
    spendGold: (accountId, amount) => {
      if (countOf(accountId, 'gold_coin') < amount) return false
      add(accountId, 'gold_coin', -amount)
      return true
    },
    creditGold: (accountId, amount) => {
      add(accountId, 'gold_coin', amount)
      return true
    },
    now: () => 2000,
    newListingId: () => `ah_test_${(seq += 1)}`,
  }

  return { ports, listings, countOf, add }
}

describe('AuctionHouseService', () => {
  it('takes the item on list and refuses items the seller does not own', () => {
    const world = fakeWorld()
    world.add('seller', 'iron_ore', 5)
    const service = new AuctionHouseService(world.ports)

    const refused = service.listItem({
      sellerAccountId: 'seller', itemId: 'iron_ore', quantity: 2, priceGold: 100,
    })
    expect(refused.ok).toBe(true)
    expect(world.countOf('seller', 'iron_ore')).toBe(3)

    const notOwned = service.listItem({
      sellerAccountId: 'seller', itemId: 'iron_ore', quantity: 99, priceGold: 100,
    })
    expect(notOwned.ok).toBe(false)
    expect(notOwned.reason).toBe('not-owned')
    expect(world.countOf('seller', 'iron_ore')).toBe(3)
  })

  it('lock: the second buyer is refused and neither gold nor item moves twice', () => {
    const world = fakeWorld()
    world.add('seller', 'starsteel_shard', 1)
    world.add('buyer-a', 'gold_coin', 500)
    world.add('buyer-b', 'gold_coin', 500)
    const service = new AuctionHouseService(world.ports)

    const listed = service.listItem({
      sellerAccountId: 'seller',
      itemId: 'starsteel_shard',
      quantity: 1,
      priceGold: 200,
      metadata: { weaponAppearance: { finish: 'void_prismatic' } },
    })
    expect(listed.ok).toBe(true)
    expect(world.listings.get(listed.listingId!)?.itemMetadata).toContain('void_prismatic')

    const first = service.buyItem('buyer-a', listed.listingId!)
    expect(first.ok).toBe(true)
    expect(first.sellerProceeds).toBe(Math.floor(200 * (1 - AUCTION_HOUSE_FEE_RATE)))
    expect(world.countOf('buyer-a', 'gold_coin')).toBe(300)
    expect(world.countOf('buyer-a', 'starsteel_shard')).toBe(1)
    // Seller proceeds land in the persistent inventory (the offline claim).
    expect(world.countOf('seller', 'gold_coin')).toBe(first.sellerProceeds)

    const second = service.buyItem('buyer-b', listed.listingId!)
    expect(second.ok).toBe(false)
    expect(second.reason).toBe('already-sold')
    expect(world.countOf('buyer-b', 'gold_coin')).toBe(500)
    expect(world.countOf('buyer-b', 'starsteel_shard')).toBe(0)
  })

  it('refuses a buyer buying their own listing', () => {
    const world = fakeWorld()
    world.add('seller', 'iron_ore', 1)
    world.add('seller', 'gold_coin', 500)
    const service = new AuctionHouseService(world.ports)
    const listed = service.listItem({
      sellerAccountId: 'seller', itemId: 'iron_ore', quantity: 1, priceGold: 10,
    })
    const buy = service.buyItem('seller', listed.listingId!)
    expect(buy.ok).toBe(false)
    expect(buy.reason).toBe('own-listing')
    expect(world.countOf('seller', 'gold_coin')).toBe(500)
  })

  it('cancel returns the item and closes the listing to buyers', () => {
    const world = fakeWorld()
    world.add('seller', 'sunroot', 4)
    world.add('buyer', 'gold_coin', 500)
    const service = new AuctionHouseService(world.ports)
    const listed = service.listItem({
      sellerAccountId: 'seller', itemId: 'sunroot', quantity: 4, priceGold: 40,
    })

    const cancelled = service.cancelListing('seller', listed.listingId!)
    expect(cancelled.ok).toBe(true)
    expect(world.countOf('seller', 'sunroot')).toBe(4)

    const buy = service.buyItem('buyer', listed.listingId!)
    expect(buy.ok).toBe(false)
    expect(buy.reason).toBe('already-sold')
  })
})
