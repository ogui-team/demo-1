import { describe, expect, it } from 'vitest'
// @ts-ignore -- the manifest codegen is plain ESM JavaScript with no declarations.
import { generateManifest } from '../../scripts/codegen-manifest.mjs'
import fs from 'node:fs'
import path from 'node:path'

describe('EngineManifest', () => {
  it('validates schema and system files exist', () => {
    const m = generateManifest(process.cwd())
    expect(m).toHaveProperty('components')
    expect(m).toHaveProperty('systems')
    expect(m).toHaveProperty('events')
    expect(m).toHaveProperty('ports')
    expect(m).toHaveProperty('counts')
    for (const s of m.systems) {
      expect(fs.existsSync(path.resolve(process.cwd(), s.file))).toBe(true)
    }
  })
})
