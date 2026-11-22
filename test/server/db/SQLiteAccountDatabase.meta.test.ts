import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { SQLiteAccountDatabase } from '../../../server/src/db/SQLiteAccountDatabase'

/**
 * The meta table exists for ONE job: the one-time file -> SQLite character
 * import must not run again on every boot, or a character the player deleted
 * would be resurrected from the legacy file.
 */
describe('SQLiteAccountDatabase meta', () => {
  let dir: string
  let db: SQLiteAccountDatabase

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv3d-meta-'))
    db = new SQLiteAccountDatabase(path.join(dir, 'accounts.sqlite'))
  })

  afterEach(() => {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('returns null for an unknown key', () => {
    expect(db.getMeta('character_file_import_v1')).toBeNull()
  })

  it('stores and overwrites a value', () => {
    db.setMeta('character_file_import_v1', 'done')
    expect(db.getMeta('character_file_import_v1')).toBe('done')

    db.setMeta('character_file_import_v1', 'done')
    expect(db.getMeta('character_file_import_v1')).toBe('done')
  })
})