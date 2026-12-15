/**
 * Streamed-terrain gate for instanced prop batches.
 *
 * THE REGRESSION THIS LOCKS DOWN
 * ------------------------------
 * Terrain streams in progressively (near-spawn chunks first, the rest in
 * the background over seconds), but prop batches existed everywhere from
 * the first frame — thousands of trees rendering over skybox/void where
 * no ground had loaded yet. The gate ties batch visibility to terrain
 * presence chunk-for-chunk through `userData.forceHidden` (the flag the
 * cull pass already honors), so a batch appears exactly when its terrain
 * lands. Mutation check: deleting the gate writes (or the builder's
 * reveal call) turns these assertions red.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three'

import { AureliaInstancedProps } from '../../../../client/src/4-runtime/runtime/coordinators/AureliaInstancedProps'

const HALF = 5000 // AURELIA_WORLD_HALF (10 km world)

function makeProps() {
  const props = new AureliaInstancedProps()
  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const material = new THREE.MeshLambertMaterial({ color: 0x336633 })
  // Prop chunk col 0 / row 0 (x,z within 1024 m of the -5000 corner).
  props.addBox('tree-test', geometry, material, -HALF + 100, 0, -HALF + 100, 2, 6, 2)
  // Prop chunk col 1 / row 0 (x offset 1500 m → 1024..2048 cell).
  props.addBox('tree-test', geometry, material, -HALF + 1500, 0, -HALF + 100, 2, 6, 2)
  const parent = new THREE.Group()
  return { props, parent }
}

function meshesByChunk(parent: THREE.Group): Map<string, THREE.InstancedMesh> {
  const out = new Map<string, THREE.InstancedMesh>()
  for (const child of parent.children) {
    if (child instanceof THREE.InstancedMesh) {
      out.set(child.userData.propChunkKey as string, child)
    }
  }
  return out
}

describe('AureliaInstancedProps terrain gate', () => {
  it('is ungated by default (no forceHidden written)', () => {
    const { props, parent } = makeProps()
    props.build(parent)
    for (const mesh of meshesByChunk(parent).values()) {
      expect(mesh.userData.forceHidden).toBeUndefined()
    }
  })

  it('hides every batch on arm, then reveals per terrain chunk', () => {
    const { props, parent } = makeProps()
    props.build(parent)
    props.armTerrainGate()

    const chunks = meshesByChunk(parent)
    expect(chunks.get('chunk_0_0')?.userData.forceHidden).toBe(true)
    expect(chunks.get('chunk_0_1')?.userData.forceHidden).toBe(true)

    // Terrain (0,0) overlaps only prop chunk col 0 (cols 0..1 × rows 0..1
    // overlap ranges: col0 rect covers terrain cols 0-1; col1 covers 1-3,
    // but its ROW range is also 0-1 — (0,0) keys col1? (0,0) is terrain
    // col 0 which col1 does not include). So only col 0 opens.
    props.revealTerrainChunk(0, 0)
    expect(chunks.get('chunk_0_0')?.userData.forceHidden).toBe(false)
    expect(chunks.get('chunk_0_1')?.userData.forceHidden).toBe(true)

    // Terrain (2,0) lies inside prop col 1's overlap range (cols 1..3).
    props.revealTerrainChunk(2, 0)
    expect(chunks.get('chunk_0_1')?.userData.forceHidden).toBe(false)
  })

  it('ignores reveals for unrelated chunks', () => {
    const { props, parent } = makeProps()
    props.build(parent)
    props.armTerrainGate()
    props.revealTerrainChunk(15, 15)
    for (const mesh of meshesByChunk(parent).values()) {
      expect(mesh.userData.forceHidden).toBe(true)
    }
  })

  it('batches born into an armed gate start hidden and open on reveal', () => {
    const { props, parent } = makeProps()
    props.armTerrainGate()
    props.build(parent)
    const chunks = meshesByChunk(parent)
    expect(chunks.get('chunk_0_0')?.userData.forceHidden).toBe(true)
    props.revealTerrainChunk(0, 0)
    expect(chunks.get('chunk_0_0')?.userData.forceHidden).toBe(false)
    expect(chunks.get('chunk_0_1')?.userData.forceHidden).toBe(true)
  })

  it('reveal before arming is remembered (streaming raced ahead of build)', () => {
    const { props, parent } = makeProps()
    props.revealTerrainChunk(0, 0)
    props.build(parent)
    props.armTerrainGate()
    const chunks = meshesByChunk(parent)
    expect(chunks.get('chunk_0_0')?.userData.forceHidden).toBe(false)
    expect(chunks.get('chunk_0_1')?.userData.forceHidden).toBe(true)
  })

  it('the world builder arms the gate and reveals per streamed chunk (wiring)', () => {
    // Source scan in the repo's guard-test style: the unit cases above pin
    // the gate logic; this pins the two builder call sites that drive it in
    // production. Removing either line reopens the floating-trees window.
    const builder = readFileSync(
      resolve(__dirname, '../../../../client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts'),
      'utf8',
    )
    const buildAt = builder.indexOf('instancedProps.build(root)')
    const armAt = builder.indexOf('instancedProps.armTerrainGate()')
    expect(buildAt).toBeGreaterThan(-1)
    expect(armAt).toBeGreaterThan(buildAt)
    expect(armAt - buildAt).toBeLessThan(400)
    const revealAt = builder.indexOf('instancedProps.revealTerrainChunk(chunk.chunkX, chunk.chunkZ)')
    expect(revealAt).toBeGreaterThan(-1)
    const addAt = builder.indexOf('addedChunkKeys.add(key)')
    expect(revealAt).toBeGreaterThan(addAt)
    expect(revealAt - addAt).toBeLessThan(200)
  })
})
