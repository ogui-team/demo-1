import { ITEM_CATALOG, CATALOG_MAP, GOLD_ITEM_IDS } from '../../server/src/data/itemCatalog'
import { LOOT_TABLES } from '../../server/src/actor/FrontierLootTable'

describe('ItemCatalog', () => {
  it('builds a catalog index from the full item list', () => {
    expect(CATALOG_MAP.size).toBe(ITEM_CATALOG.length)
    expect(CATALOG_MAP.get('weapon_pistol')).toEqual(
      expect.objectContaining({
        id: 'weapon_pistol',
        label: 'Pistol',
        type: 'weapon',
      }),
    )
  })

  it('defines the Wisp Torch as a non-stackable toolbar item', () => {
    expect(CATALOG_MAP.get('torch')).toEqual(expect.objectContaining({
      id: 'torch',
      label: 'Wisp Torch',
      type: 'misc',
      maxStack: 1,
    }))
  })

  it('contains consumables and ammo entries with stats', () => {
    const healthPotion = CATALOG_MAP.get('health_potion_sm')
    expect(healthPotion).toBeDefined()
    expect(healthPotion?.stats).toMatchObject({ heal: 25 })

    const rifleMag = CATALOG_MAP.get('ammo_rifle_mag')
    expect(rifleMag).toBeDefined()
    expect(rifleMag?.stats).toMatchObject({ rounds: 30 })
  })

  it('supports key items and no-stats misc items', () => {
    const redKey = CATALOG_MAP.get('key_red')
    expect(redKey).toBeDefined()
    expect(redKey?.type).toBe('key')
    expect(redKey?.stats).toBeUndefined()

    const goldCoin = CATALOG_MAP.get('gold_coin')
    expect(goldCoin).toBeDefined()
    // 999, raised from 99 on 2026-10-02. At 99 a player who could afford a
    // 700-gold skill needed eight rows to hold it, and `addItemLocal` tops up
    // partial stacks first — so eight cells of a 10x6 grid for one number.
    //
    // Also the cross-catalog check: the client's `FALLBACK_ITEM_CATALOG` and
    // `AureliaEconomyService.GOLD_ITEM_MAX_STACK` both said 999 while the server
    // said 99. The server was the outlier, so the fix moved it rather than moving
    // them. `FrontierLootCatalogSuite` checks IDS only, never fields, so nothing
    // else would have caught the divergence.
    expect(goldCoin?.maxStack).toBe(999)
  })

  it('defines every id the loot tables can roll', () => {
    // The defect this guards: `LOOT_TABLES` referenced fourteen ids that existed
    // in NO catalog, on either side. The roll succeeded, the drop replicated, and
    // `creditItem` refused it at pickup with a reason the player never sees —
    // leaving the loot on the corpse permanently.
    //
    // Asserted from the tables rather than from a copied list, so a new drop
    // entry cannot be added without a catalog row the same way the original four
    //teen were.
    const missing: string[] = []
    for (const table of LOOT_TABLES) {
      for (const entry of table.entries) {
        if (!CATALOG_MAP.has(entry.itemId)) missing.push(`${table.id}: ${entry.itemId}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('defines every id named by the gold balance list', () => {
    // The companion to the loot-table check. `GOLD_ITEM_IDS` is the authority for
    // "what counts as money", and a gold id with no catalog row would make
    // `getGoldBalance` count a stack that `giveItem` could never have created.
    const missing = GOLD_ITEM_IDS.filter((id) => !CATALOG_MAP.has(id))
    expect(missing).toEqual([])
  })

  it('grants the quest reward items the server now owes', () => {
    // `FrontierQuestContent` pays these four. Three were already present;
    // `frontier_elixir` was not, which is why the daily's entire reward was
    // ungrantable server-side — the client had it, the server did not, and quest
    // rewards go through the server.
    for (const id of ['health_potion_sm', 'stim_pack', 'health_small', 'frontier_elixir']) {
      expect(CATALOG_MAP.has(id)).toBe(true)
    }
  })

  it('never sells a gold denomination above its own stack cap', () => {
    // `giveItem` clamps the incoming quantity to `def.maxStack`, so crediting
    // 400 of a 99-stack item silently credits 99. The tiered denominations were
    // authored at 999 specifically so a `loot_elite` roll of 100-400 lands whole;
    // this pins that, because lowering a cap later would re-break the payout
    // without changing a line of loot-table code.
    for (const id of ['gold_small', 'gold_medium', 'gold_large', 'gold_elite']) {
      expect(CATALOG_MAP.get(id)?.maxStack ?? 0).toBeGreaterThanOrEqual(400)
    }
  })
})
