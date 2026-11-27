import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * The spawn library's thumbnails were blank until you hovered a card.
 *
 * `renderPreview` rendered a correct frame into the SHARED preview renderer's
 * canvas and then never copied it onto the card's own `<canvas>` — so the card
 * showed the container's dark gradient. The copy existed in exactly one place:
 * `startHoverAnimation`'s tick loop. Hover did not load anything; hovering was
 * simply the first code path that ever performed the copy.
 *
 * The fix is one helper, `blitPreviewToCard`, called by both paths. That is also
 * the shape of the guard: there must be exactly ONE copy of the shared canvas in
 * this file, and the static first render must go through it.
 */

const sourcePath = path.resolve(
  process.cwd(),
  'client/src/4-runtime/ui/docking/GridSpawnLibrary.ts',
)
const source = fs.readFileSync(sourcePath, 'utf8')

/** Extracts a method body by brace counting, and refuses to return nothing. */
function methodBody(name: string): string {
  const signature = source.indexOf(`private ${name}(`)
  expect(signature, `${name} not found — this guard would otherwise assert nothing`).toBeGreaterThanOrEqual(0)
  const bodyStart = source.indexOf('{', signature)
  let depth = 0
  for (let index = bodyStart; index < source.length; index += 1) {
    const character = source[index]
    if (character === '{') depth += 1
    if (character === '}') {
      depth -= 1
      if (depth === 0) {
        const body = source.slice(bodyStart, index + 1)
        expect(body.length).toBeGreaterThan(80)
        return body
      }
    }
  }
  throw new Error(`Unbalanced braces in ${name}`)
}

describe('spawn library preview painting', () => {
  it('copies the rendered frame onto the card in the static render, not only on hover', () => {
    // The static render delegates to `renderPreviewFrame`, which blits — the
    // wait handling in `renderPreview` itself has nothing to paint yet.
    const renderPreviewFrame = methodBody('renderPreviewFrame')
    expect(renderPreviewFrame).toContain('this.blitPreviewToCard(canvas)')
    expect(methodBody('renderPreview')).toContain('this.renderPreviewFrame(canvas, entry)')
    // The hover path keeps painting too — a card must not freeze on its first
    // frame after the pointer leaves it.
    expect(methodBody('startHoverAnimation')).toContain('this.blitPreviewToCard(canvas)')
  })

  it('keeps the shared-canvas copy in exactly one place', () => {
    const methodNames = Array.from(source.matchAll(/private ([A-Za-z0-9_]+)\(/g)).map((match) => match[1])
    expect(methodNames.length).toBeGreaterThan(20)

    // A method that paints the shared preview canvas (rather than a cached
    // bitmap decoded back into an `<Image>`) is a method that copies a frame.
    // There must be exactly one, or the next path that renders a preview grows
    // its own copy and drifts again — which is precisely how the static render
    // came to be missing one while the hover loop had it.
    const copiers = methodNames.filter((name) => {
      const body = methodBody(name)
      return body.includes('this.previewRendererCanvas')
        && body.includes('drawImage(')
        && !body.includes('new Image()')
    })
    expect(copiers).toEqual(['blitPreviewToCard'])
  })
})
