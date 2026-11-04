// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { normalizeAvatarAppearance, createAvatarGroup, disposeAvatarGroup, setAvatarCosmeticProduct, setAvatarEquippedItem, AVATAR_SCALE_MIN, AVATAR_SCALE_XZ_MAX, AVATAR_SCALE_Y_MAX, type AvatarRig } from '../../../../../client/src/2-systems/gameplay/game/AvatarBuilder'

describe('AvatarBuilder', () => {
  it('normalizes appearance defaults and clamps scale values', () => {
    const appearance = normalizeAvatarAppearance({
      modelVariant: 'heavy',
      textureStyle: 'checker',
      bodyColor: 0x112233,
      accentColor: 0x445566,
      skinColor: 0x778899,
      legColor: 0xaabbcc,
      widthScale: 10,
      heightScale: -5,
    })

    expect(appearance.modelVariant).toBe('heavy')
    expect(appearance.textureStyle).toBe('checker')
    expect(appearance.bodyColor).toBe(0x112233)
    expect(appearance.accentColor).toBe(0x445566)
    expect(appearance.skinColor).toBe(0x778899)
    expect(appearance.legColor).toBe(0xaabbcc)
    expect(appearance.scaleX).toBe(AVATAR_SCALE_XZ_MAX)
    expect(appearance.scaleY).toBe(AVATAR_SCALE_MIN)
    expect(appearance.scaleZ).toBe(AVATAR_SCALE_XZ_MAX)
  })

  it('creates an avatar group with the expected rig and metadata', () => {
    const group = createAvatarGroup({ modelVariant: 'scout', textureStyle: 'stripes', bodyColor: 0x123456, accentColor: 0x654321 }, { includeHitbox: false })

    expect(group.userData.avatarAppearance).toBeDefined()
    expect(group.userData.avatarRig).toBeDefined()
    expect(group.userData.avatarRootOffsetY).toBeDefined()
    expect(group.userData.avatarRestPose).toBeDefined()
    expect(group.userData.avatarAppearance.modelVariant).toBe('scout')

    const rig = group.userData.avatarRig
    expect(rig.torso).toBeDefined()
    expect(rig.head).toBeDefined()
    expect(rig.leftArm).toBeDefined()
    expect(rig.rightArm).toBeDefined()
    expect(rig.leftLeg).toBeDefined()
    expect(rig.rightLeg).toBeDefined()

    expect(group.children.some((child) => child.userData.isHitbox)).toBe(false)
    expect(group.scale.x).toBeGreaterThanOrEqual(AVATAR_SCALE_MIN)
    expect(group.scale.y).toBeGreaterThanOrEqual(AVATAR_SCALE_MIN)
  })

  it('uses boneColor for the undead bone material', () => {
    const group = createAvatarGroup({ gender: 'undead', boneColor: 0xaa4422 }, { includeHitbox: false })
    let boneMeshes = 0
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.userData._baseColor === 0xaa4422) boneMeshes += 1
    })
    expect(boneMeshes).toBeGreaterThan(0)
  })

  it('undead avatar has a single skull head, not a double sphere', () => {
    const group = createAvatarGroup({ gender: 'undead' }, { includeHitbox: false })
    const heads = group.children.filter(
      (child) => child instanceof THREE.Mesh && child.geometry.type === 'SphereGeometry' && child.material.color.getHex() === 0xe8e0d0,
    )
    // headMesh IS the skull; there must be exactly one skull sphere on the root.
    expect(heads.length).toBe(1)
  })

  it('undead avatar has curved ribs, not flat slats', () => {
    const group = createAvatarGroup({ gender: 'undead' }, { includeHitbox: false })
    let ribFound = false
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.geometry.type === 'BoxGeometry') {
        // Old ribs were squashed flat (scale.z = 0.5). New ribs are full depth (scale.z = 1.0).
        const { z: sz } = child.scale
        const params = (child.geometry as any).parameters
        const isRib = params && params.height === 0.04 && sz > 0.7
        if (isRib) ribFound = true
      }
    })
    expect(ribFound).toBe(true)
  })

  it('undead avatar has a thin bone-colored neck', () => {
    const group = createAvatarGroup({ gender: 'undead' }, { includeHitbox: false })
    let neckFound = false
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.geometry.type === 'CylinderGeometry') {
        const params = (child.geometry as any).parameters
        const isThinNeck = params && params.radiusTop < 0.1 && params.radiusBottom < 0.1
        const isBone = child.material.color.getHex() === 0xe8e0d0
        if (isThinNeck && isBone) neckFound = true
      }
    })
    expect(neckFound).toBe(true)
  })

  it('undead avatar has pants using legColor', () => {
    const group = createAvatarGroup({ gender: 'undead', legColor: 0x334455 }, { includeHitbox: false })
    let legColorBoxes = 0
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material.color.getHex() === 0x334455 && child.geometry.type === 'BoxGeometry') {
        legColorBoxes += 1
      }
    })
    // 2 pants boxes (legs use boneMat, not legColor)
    expect(legColorBoxes).toBeGreaterThanOrEqual(2)
  })

  it('undead avatar does not draw flesh eyes on the skull', () => {
    const group = createAvatarGroup({ gender: 'undead' }, { includeHitbox: false })
    let eyeSphereCount = 0
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.geometry.type === 'SphereGeometry' && child.material.color.getHex() === 0x1a1a1a) eyeSphereCount += 1
    })
    expect(eyeSphereCount).toBe(0)
  })

  it('disposes avatar group resources without throwing', () => {
    const group = createAvatarGroup({}, { includeHitbox: true })
    expect(() => disposeAvatarGroup(group)).not.toThrow()
  })

  it('shows a warm, non-shadow-casting light on a remote player holding the torch', () => {
    const group = createAvatarGroup({}, { includeHitbox: false })
    const rig = group.userData.avatarRig as AvatarRig

    setAvatarEquippedItem(group, 'torch')

    const anchor = rig.rightArm.userData.equipmentAnchor as THREE.Group
    const lights: THREE.PointLight[] = []
    anchor.traverse((object) => {
      if (object instanceof THREE.PointLight) lights.push(object)
    })
    expect(lights).toHaveLength(1)
    expect(lights[0].color.getHex()).toBe(0xffb45f)
    expect(lights[0].castShadow).toBe(false)
    expect(group.userData.equippedItemId).toBe('torch')
    disposeAvatarGroup(group)
  })

  it('equips, replaces, and removes the cosmetic cape idempotently', () => {
    const group = createAvatarGroup({}, { includeHitbox: false })

    setAvatarCosmeticProduct(group, 'cape_ember')
    const firstCape = group.userData.cosmeticMesh as THREE.Mesh
    expect(firstCape.userData.isCosmeticMesh).toBe(true)
    expect(group.userData.cosmeticProductId).toBe('cape_ember')

    setAvatarCosmeticProduct(group, 'cape_ember')
    expect(group.userData.cosmeticMesh).toBe(firstCape)

    setAvatarCosmeticProduct(group, 'cape_frost')
    const secondCape = group.userData.cosmeticMesh as THREE.Mesh
    expect(secondCape).not.toBe(firstCape)
    expect(firstCape.parent).toBeNull()
    expect(group.userData.cosmeticProductId).toBe('cape_frost')

    setAvatarCosmeticProduct(group, null)
    expect(group.userData.cosmeticMesh).toBeUndefined()
    expect(group.userData.cosmeticProductId).toBe('')
    expect(secondCape.parent).toBeNull()
    disposeAvatarGroup(group)
  })
})
