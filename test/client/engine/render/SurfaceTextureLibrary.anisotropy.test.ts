import { describe, expect, it } from 'vitest'
import { SURFACE_TEXTURE_ANISOTROPY } from '@engine/render/textures/SurfaceTextureLibrary'

/**
 * Water / surface moire fix. Mipmaps were already enabled on generated surface
 * textures (`minFilter = LinearMipmapLinearFilter` + three's default
 * `generateMipmaps = true`); the aliasing the tester saw on the minified ocean
 * and river planes is fixed by anisotropic filtering, which is this one value.
 *
 * It is pinned as a RANGE, not a literal, because the point is "high enough to
 * kill grazing-angle moire" (>= 8) without pretending more than a 16x tap ever
 * helps (<= 16). A regression back toward the old `4` — which shimmered on the
 * 10 km ocean plane — fails the lower bound.
 *
 * NOTE: `getSurfaceTexture()` itself paints onto a `<canvas>` and cannot run
 * under the jsdom/happy-dom test environment, so APPLYING this constant to a
 * texture is a one-line live check (`aurelia_frontier` ocean, HARWARE max
 * clamps it). This test pins the value that is applied; the assignment site is
 * `SurfaceTextureLibrary.getSurfaceTexture`.
 */
describe('surface texture anisotropy (water moire fix)', () => {
  it('is set in the 8-16x range so minified water planes do not alias into moire', () => {
    expect(SURFACE_TEXTURE_ANISOTROPY).toBeGreaterThanOrEqual(8)
    expect(SURFACE_TEXTURE_ANISOTROPY).toBeLessThanOrEqual(16)
  })
})
