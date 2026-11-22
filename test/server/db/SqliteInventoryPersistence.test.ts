import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { SQLiteAccountDatabase } from '../../../server/src/db/SQLiteAccountDatabase'
import { SqliteInventoryPersistence } from '../../../server/src/db/SqliteInventoryPersistence'
import {
  InventoryManager,
  setInventoryPersistence,
} from '../../../server/src/system/InventoryManager'

describe('SqliteInventoryPersistence', () => {
  let dir: string
  let db: SQLiteAccountDatabase

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv3d-inv-'))
    db = new SQLiteAccountDatabase(path.join(dir, 'accounts.sqlite'))
  })

  afterEach(() => {
    setInventoryPersistence(null)
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('round-trips the JSON through the database', () => {
    const port = new SqliteInventoryPersistence(db)
    port.save('inv_1', '{"playerId":"inv_1","items":[]}')

    expect(port.load('inv_1')).toBe('{"playerId":"inv_1","items":[]}')
    expect(port.load('missing')).toBeNull()
  })

  it('routes the inventory manager through the port when installed', () => {
    setInventoryPersistence(new SqliteInventoryPersistence(db))

    const manager = new InventoryManager()
    manager.getOrCreate('inv_sqlite')
    expect(manager.giveItem('inv_sqlite', 'health_potion_sm', 1).ok).toBe(true)

    // A fresh manager has an empty cache; it can only find the item through the
    // port, which is the whole point of the test.
    const reloaded = new InventoryManager().getOrCreate('inv_sqlite')
    expect(reloaded.items.some((item) => item.itemId === 'health_potion_sm')).toBe(true)
  })
})