import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * Single-writer guard for character persistence.
 *
 * The bug this prevents is the one AGENTS.md §3 keeps finding: two writers of
 * one mapping, each correct against its own code. `FileCharacterStore` is now
 * import-only; if any live path constructs one, the server has a second writer
 * and the SQLite sheet is no longer authoritative.
 *
 * A source scan is the right tool here (the same category as
 * `InteractionWiring.guard.test.ts`): "which constructor does the live path
 * call" is a fact a scan can check, unlike reachability.
 */
describe('character persistence single writer', () => {
  const serverSrc = path.join(process.cwd(), 'server/src')

  it('exports the SQLite store as the live singleton', () => {
    const source = fs.readFileSync(path.join(serverSrc, 'auth/character-store.ts'), 'utf8')
    expect(source).toMatch(/export const characterStore = new SqliteCharacterStore\(\)/)
  })

  it('constructs FileCharacterStore only in the importer', () => {
    const files = fs.readdirSync(serverSrc, { recursive: true })
      .map((entry) => String(entry))
      .filter((entry) => entry.endsWith('.ts'))

    const offenders = files.filter((file) => {
      if (file.endsWith('import-character-store.ts')) return false
      const content = fs.readFileSync(path.join(serverSrc, file), 'utf8')
      return /new FileCharacterStore\s*\(/.test(content)
    })

    expect(offenders).toEqual([])
  })
})