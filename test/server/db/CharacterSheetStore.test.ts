import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { SQLiteAccountDatabase } from '../../../server/src/db/SQLiteAccountDatabase'
import {
  FileCharacterStore,
  SqliteCharacterStore,
  type CharacterRecord,
} from '../../../server/src/auth/character-store'
import { importFileCharacterStore } from '../../../server/src/auth/import-character-store'
import type { CharacterGender, FrontierArchetypeId, FrontierJobId, RaceId, VocationId } from '@shared/contracts'

const TEST_CHARACTER_ID = `chr_${'a'.repeat(32)}`

function record(overrides: Partial<CharacterRecord> = {}): CharacterRecord {
  return {
    characterId: TEST_CHARACTER_ID,
    ownerUserId: 'usr_test',
    name: 'Alice',
    archetypeId: 'vanguard' as FrontierArchetypeId,
    allocation: { strength: 5, dexterity: 5, vitality: 5, energy: 5 },
    hardcore: false,
    jobId: 'neutral' as FrontierJobId,
    gender: 'feminine' as CharacterGender,
    raceId: 'human_female' as RaceId,
    vocationId: 'vagabond' as VocationId,
    vocationChangedAtMs: 0,
    playedAt: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    exp: 0,
    level: 1,
    skillCredits: 0,
    skills: {},
    questProgress: [],
    ...overrides,
  }
}

describe('SqliteCharacterStore', () => {
  let dir: string
  let dbPath: string
  let db: SQLiteAccountDatabase

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv3d-charsheet-'))
    dbPath = path.join(dir, 'accounts.sqlite')
    db = new SQLiteAccountDatabase(dbPath)
  })

  afterEach(() => {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('persists an imported sheet so a fresh store over a fresh connection reads it', () => {
    const writer = new SqliteCharacterStore(db)
    writer.importRecord(record())

    db.close()
    const reopenedDb = new SQLiteAccountDatabase(dbPath)
    try {
      const reader = new SqliteCharacterStore(reopenedDb)
      expect(reader.findById(TEST_CHARACTER_ID)?.name).toBe('Alice')
      expect(reader.listByOwner('usr_test')).toHaveLength(1)
    } finally {
      reopenedDb.close()
      // Re-open for afterEach's close.
      db = new SQLiteAccountDatabase(dbPath)
    }
  })

  it('persists progression awards', () => {
    const store = new SqliteCharacterStore(db)
    store.importRecord(record())

    const awarded = store.awardXp(TEST_CHARACTER_ID, 250, 2_000)
    expect(awarded?.character.exp).toBe(250)

    db.close()
    const reopenedDb = new SQLiteAccountDatabase(dbPath)
    try {
      const reader = new SqliteCharacterStore(reopenedDb)
      expect(reader.findById(TEST_CHARACTER_ID)?.exp).toBe(250)
    } finally {
      reopenedDb.close()
      db = new SQLiteAccountDatabase(dbPath)
    }
  })

  it('deletes the sheet from SQLite, not only from memory', () => {
    const store = new SqliteCharacterStore(db)
    store.importRecord(record())

    expect(store.deleteOwned('usr_test', TEST_CHARACTER_ID)).toBe(true)

    db.close()
    const reopenedDb = new SQLiteAccountDatabase(dbPath)
    try {
      const reader = new SqliteCharacterStore(reopenedDb)
      expect(reader.findById(TEST_CHARACTER_ID)).toBeNull()
    } finally {
      reopenedDb.close()
      db = new SQLiteAccountDatabase(dbPath)
    }
  })

  it('migrates the legacy file store once and skips it on the second run', () => {
    const filePath = path.join(dir, 'characters.json')
    const file = new FileCharacterStore(filePath)
    const created = file.createOrFetch('usr_legacy', {
      name: 'Bob',
      archetypeId: 'vanguard',
      allocation: { strength: 5, dexterity: 5, vitality: 5, energy: 5 },
      hardcore: false,
      jobId: 'neutral',
      gender: 'neutral',
    }, 1_000)
    expect(created.created).toBe(true)

    const sqlite = new SqliteCharacterStore(db)
    const first = importFileCharacterStore({ fileStore: file, sqliteStore: sqlite })
    expect(first).toEqual({ imported: 1, skipped: 0, total: 1 })

    const second = importFileCharacterStore({ fileStore: file, sqliteStore: sqlite })
    expect(second).toEqual({ imported: 0, skipped: 1, total: 1 })

    const forced = importFileCharacterStore({ fileStore: file, sqliteStore: sqlite, force: true })
    expect(forced.imported).toBe(1)
  })
})