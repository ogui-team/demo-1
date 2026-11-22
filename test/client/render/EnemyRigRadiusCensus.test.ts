/**
 * Radius census of a real enemy rig.
 *
 * The shadow gate needs a threshold, and guessing one is how the last attempt
 * went wrong: 0.05 m sounded like "small parts" and caught almost nothing,
 * because a torus's BOUNDING SPHERE is its outer radius, not the thinness that
 * actually determines whether its shadow resolves.
 *
 * So enumerate the parts of the real builder, for every role and variant, and
 * print the distribution. The threshold then lands at a natural break in the
 * data instead of at a number that reads well in a comment.
 *
 * Run: npx vitest run --config test/vitest.config.ts test/client/render/EnemyRigRadiusCensus.test.ts
 */
import { describe, it } from 'vitest'
import * as THREE from 'three'
import { EntityRenderer } from '../../../client/src/2-systems/render/EntityRenderer'

describe('enemy rig radius census', () => {
  it('prints the per-part world radius distribution', () => {
    const scene = new THREE.Scene()
    // The constructor only wires collaborators; none of them are reached by the
    // rig builder. A Proxy that answers every property with a no-op function
    // keeps this census about geometry instead of about the entity manager.
    const noopManager = new Proxy({}, {
      get: () => () => undefined,
    })
    const renderer = new EntityRenderer(noopManager as any, scene)
    const build = (renderer as any).createDummyPrefabObject.bind(renderer) as (
      color: number, bodyHeight: number, role: number, variant?: string,
    ) => THREE.Group

    const roles = [0, 1, 2, 3, 4]
    const variants = [undefined, 'rot_mask', 'tiki', 'croc', 'brute']
    const all: { role: number; variant: string; radius: number; name: string; thin: number }[] = []

    for (const role of roles) {
      for (const variant of variants) {
        let rig: THREE.Group
        try {
          rig = build(0x8a4a3a, 2.0, role, variant)
        } catch (error) {
          console.log(`role ${role} variant ${variant}: BUILD FAILED ${String(error).slice(0, 120)}`)
          continue
        }
        const parts: { radius: number; name: string; thin: number }[] = []
        rig.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return
          const g = child.geometry as THREE.BufferGeometry
          if (!g) return
          if (!g.boundingSphere) g.computeBoundingSphere()
          const bs = g.boundingSphere
          if (!bs) return
          const s = Math.max(Math.abs(child.scale.x), Math.abs(child.scale.y), Math.abs(child.scale.z))
          const radius = bs.radius * s
          // The smallest extent of the geometry's bounding BOX: a torus and a
          // coin both have a large bounding-sphere radius and a thin profile,
          // and it is the thin profile that fails to resolve in a shadow map.
          if (!g.boundingBox) g.computeBoundingBox()
          const bb = g.boundingBox as THREE.Box3
          const size = new THREE.Vector3()
          bb.getSize(size)
          const thin = Math.min(size.x, size.y, size.z) * s
          parts.push({ radius, name: child.name || '(unnamed)', thin })
        })
        parts.sort((a, b) => a.radius - b.radius)
        const radii = parts.map((p) => p.radius)
        const thins = parts.map((p) => p.thin)
        console.log(
          `role ${role} ${String(variant ?? '-').padEnd(10)} parts ${String(parts.length).padStart(2)} | ` +
          `radius min ${radii[0]?.toFixed(3)} med ${radii[Math.floor(radii.length / 2)]?.toFixed(3)} max ${radii[radii.length - 1]?.toFixed(3)} | ` +
          `minExtent min ${Math.min(...thins)?.toFixed(3)} med ${thins.sort((a, b) => a - b)[Math.floor(thins.length / 2)]?.toFixed(3)}`,
        )
        for (const p of parts) all.push({ role, variant: String(variant ?? '-'), ...p })
      }
    }

    const radii = all.map((p) => p.radius).sort((a, b) => a - b)
    const thins = all.map((p) => p.thin).sort((a, b) => a - b)
    const pct = (arr: number[], p: number) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))]
    console.log(`\nTOTAL PARTS ${all.length}`)
    console.log('radius percentiles:', [0.1, 0.25, 0.5, 0.75, 0.9, 0.95].map((p) => `${p}:${pct(radii, p).toFixed(3)}`).join(' '))
    console.log('minExtent percentiles:', [0.1, 0.25, 0.5, 0.75, 0.9, 0.95].map((p) => `${p}:${pct(thins, p).toFixed(3)}`).join(' '))
    // How many parts each candidate threshold would keep, on both measures.
    for (const t of [0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3]) {
      const keepRadius = all.filter((p) => p.radius >= t).length
      const keepThin = all.filter((p) => p.thin >= t).length
      console.log(`threshold ${t.toFixed(2)} m -> keep by radius ${keepRadius}/${all.length} (${(100 * keepRadius / all.length).toFixed(0)}%) | by minExtent ${keepThin}/${all.length} (${(100 * keepThin / all.length).toFixed(0)}%)`)
    }
    const thinnest = all.slice().sort((a, b) => a.thin - b.thin).slice(0, 15)
    console.log('\nthinnest 15 parts (minExtent, radius):')
    for (const p of thinnest) console.log(`  thin ${p.thin.toFixed(3)} radius ${p.radius.toFixed(3)} role ${p.role} ${p.variant} ${p.name}`)

    // THE ASSERTION, not just the log.
    //
    // This census was written to pick a threshold and it did: the first guess
    // (0.05 m) kept 100% of parts, because a torus's bounding sphere is its
    // OUTER radius. Pinning the cut here means the number cannot drift back to a
    // value that silently gates nothing — which is the failure this file exists
    // to prevent, and which a log-only census cannot catch.
    const keepByRadius = all.filter((p) => p.radius >= 0.15).length
    const cutPct = 100 * (1 - keepByRadius / all.length)
    console.log(`\nGATE at 0.15 m keeps ${keepByRadius}/${all.length}, cuts ${cutPct.toFixed(1)}% of shadow casters`)
    // A meaningful cut, but not a reckless one: most of a rig IS body, so a gate
    // that claims to remove half the casters is measuring the wrong thing.
    expect(cutPct).toBeGreaterThan(10)
    expect(cutPct).toBeLessThan(35)
    expect(all.length).toBeGreaterThan(0)
  })
})