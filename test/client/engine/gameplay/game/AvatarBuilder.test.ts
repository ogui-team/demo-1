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
import { normalizeAvatarAppearance, createAvatarGroup, disposeAvatarGroup, setAvatarEquippedItem, AVATAR_SCALE_MIN, AVATAR_SCALE_XZ_MAX, AVATAR_SCALE_Y_MAX, type AvatarRig } from '../../../../../client/src/2-systems/gameplay/game/AvatarBuilder'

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
})
