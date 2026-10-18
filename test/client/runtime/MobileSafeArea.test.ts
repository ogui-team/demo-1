import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function readIndexHtml(): string {
  return readFileSync(resolve(process.cwd(), 'client/src/index.html'), 'utf8')
}

describe('mobile safe-area (index.html)', () => {
  it('declares viewport-fit=cover so env(safe-area-inset-*) resolves', () => {
    const html = readIndexHtml()
    expect(html).toContain('viewport-fit=cover')
  })

  it('applies safe-area-inset padding to the boot UI', () => {
    const html = readIndexHtml()
    expect(html).toContain('env(safe-area-inset-bottom')
  })

  it('uses dynamic viewport height units for mobile browsers', () => {
    const html = readIndexHtml()
    expect(html).toContain('100dvh')
  })
})
