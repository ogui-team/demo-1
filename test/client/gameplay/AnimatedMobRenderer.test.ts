import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { AnimationSuiteClipDefinition } from '@shared/contracts'
import { AnimatedMobRenderer, type MobAnimationState } from '../../../client/src/2-systems/gameplay/systems/frontier/AnimatedMobRenderer'
import { registerClipsForKey, unregisterClipsForKey } from '../../../client/src/2-systems/gameplay/systems/animation/AnimationClipRegistry'

const KEY = 'test_monster'

function clipDef(name: string, duration: number): AnimationSuiteClipDefinition {
  return {
    name,
    duration,
    loop: name === 'Idle' || name === 'Walk',
    tracks: [
      {
        target: 'Hips.quaternion',
        times: [0, duration],
        values: [0, 0, 0, 1, 0, 0, 0, 1],
        valueSize: 4,
      },
    ],
  }
}

const IDLE_DEF = clipDef('Idle', 1)
const WALK_DEF = clipDef('Walk', 1)
const ATTACK_DEF = clipDef('Attack', 0.5)

function buildSkinnedMesh(key: string): THREE.SkinnedMesh {
  const bone = new THREE.Bone()
  bone.name = 'Hips'
  const skeleton = new THREE.Skeleton([bone])
  const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshLambertMaterial({ color: 0x123456 }))
  mesh.name = 'Monster'
  mesh.bind(skeleton, new THREE.Matrix4())
  mesh.add(bone)
  mesh.userData.assetRegistryKey = key
  return mesh
}

function makeRenderer(createInstance = (key: string) => {
  const mesh = buildSkinnedMesh(key)
  registerClipsForKey(key, [IDLE_DEF, WALK_DEF, ATTACK_DEF])
  return mesh
}) {
  const scene = new THREE.Scene()
  return new AnimatedMobRenderer({ host: scene, createInstance })
}

afterEach(() => {
  unregisterClipsForKey(KEY)
})

describe('AnimatedMobRenderer (CM-3)', () => {
  it('spawns a real animated model body (not a proxy)', () => {
    const renderer = makeRenderer()
    const mesh = renderer.spawn(1, KEY)

    expect(mesh).toBeInstanceOf(THREE.SkinnedMesh)
    expect(renderer.getActiveCount()).toBe(1)
    expect(mesh.visible).toBe(true)
    // Seated at the feet: base at y == 0 after the feet shift.
    const skinned = mesh as THREE.SkinnedMesh
    const geoBox = new THREE.Box3().setFromBufferAttribute(skinned.geometry.attributes.position as any)
    expect(skinned.position.y + geoBox.min.y).toBeCloseTo(0, 4)
  })

  it('crossfades between states: idle -> walk -> attack -> idle', () => {
    const renderer = makeRenderer()
    renderer.spawn(1, KEY)

    renderer.setState(1, 'walk', 0)
    renderer.update(0.2)
    renderer.setState(1, 'attack', 0.2)
    renderer.update(0.4)

    // Attack one-shot returns to idle when it finishes.
    renderer.update(0.6)
    const v: any = (renderer as unknown as { active: Map<number, { state: MobAnimationState | null }> }).active
      .get(1)!
    expect(v.state).toBe('idle')
  })

  it('dead state holds until despawn', () => {
    const renderer = makeRenderer()
    renderer.spawn(1, KEY)
    renderer.setState(1, 'dead', 0)
    renderer.update(5)
    const v: any = (renderer as unknown as { active: Map<number, { state: MobAnimationState | null }> }).active
      .get(1)!
    expect(v.state).toBe('dead')
  })

  it('despawn returns the instance to the pool (reused on respawn)', () => {
    const renderer = makeRenderer()
    const mesh = renderer.spawn(1, KEY)
    renderer.despawn(1)
    expect(renderer.getActiveCount()).toBe(0)
    expect(mesh.visible).toBe(false)

    const mesh2 = renderer.spawn(1, KEY)
    expect(renderer.getActiveCount()).toBe(1)
    expect(mesh2).toBe(mesh) // same instance reused
    expect(mesh2.visible).toBe(true)
  })

  it('load failure -> proxy cube fallback, never a silent static model', () => {
    const scene = new THREE.Scene()
    const renderer = new AnimatedMobRenderer({ host: scene, createInstance: () => null })
    const mesh = renderer.spawn(2, KEY)

    expect(mesh).toBeInstanceOf(THREE.Group) // proxy cube
    expect(mesh).not.toBeInstanceOf(THREE.SkinnedMesh)
    expect(renderer.getActiveCount()).toBe(1)
  })

  it('disposes cleanly: hides meshes and clears the pool', () => {
    const renderer = makeRenderer()
    renderer.spawn(1, KEY)
    renderer.spawn(2, KEY)
    expect(renderer.getActiveCount()).toBe(2)

    renderer.dispose()
    expect(renderer.getActiveCount()).toBe(0)
    const m1 = (renderer as unknown as { active: Map<number, unknown> }).active.get(1)
    expect(m1).toBeUndefined()
  })
})


