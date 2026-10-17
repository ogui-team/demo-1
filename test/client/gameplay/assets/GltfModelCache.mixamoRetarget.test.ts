import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { resolveArmPivots } from '../../../../client/src/2-systems/gameplay/systems/assets/GltfModelCache'

/**
 * Mixamo / HL1 skeletal retargeting — the arm-pivot half.
 *
 * `resolveArmPivots` walks a loaded GLB hierarchy and recovers shoulder joints
 * from node names. This IS the retarget map: the naming convention it accepts
 * decides which authored models get procedural arm animation, so it is pinned
 * by test rather than by comment.
 *
 * Mixamo exports shoulder joints as `mixamorig:LeftArm` / `mixamorig:RightArm`;
 * HL1/GoldSrc exports `Bip01_L_UpperArm` / `Bip01_R_UpperArm`. The matcher
 * keeps the OUTERMOST match, so an armature that carries both `L.Shoulder`
 * (outer) and `Bone.L.UpperArm` (inner) resolves to the shoulder.
 */

function armature(names: string[]): THREE.Group {
  const root = new THREE.Group()
  root.name = 'Armature'
  for (const name of names) {
    const bone = new THREE.Object3D()
    bone.name = name
    root.add(bone)
  }
  return root
}

function plainGroup(names: string[]): THREE.Group {
  const root = new THREE.Group()
  root.name = 'root'
  for (const name of names) {
    const child = new THREE.Object3D()
    child.name = name
    root.add(child)
  }
  return root
}

describe('GltfModelCache resolveArmPivots — Mixamo / HL1 retarget map', () => {
  it('resolves Mixamo shoulder naming: mixamorig:LeftArm / mixamorig:RightArm', () => {
    const model = armature(['mixamorig:LeftArm', 'mixamorig:RightArm'])
    expect(resolveArmPivots(model)).toBe(true)
    expect(model.userData.leftArmPivot!.name).toBe('mixamorig:LeftArm')
    expect(model.userData.rightArmPivot!.name).toBe('mixamorig:RightArm')
  })

  it('resolves L_Shoulder / R_Shoulder naming', () => {
    const model = armature(['L_Shoulder', 'R_Shoulder'])
    expect(resolveArmPivots(model)).toBe(true)
    expect(model.userData.leftArmPivot!.name).toBe('L_Shoulder')
    expect(model.userData.rightArmPivot!.name).toBe('R_Shoulder')
  })

  it('single-side match is enough — one-armed creature is not a contract violation', () => {
    const model = armature(['mixamorig:LeftArm'])
    expect(resolveArmPivots(model)).toBe(true)
    expect(model.userData.leftArmPivot).not.toBeNull()
    expect(model.userData.rightArmPivot).toBeUndefined()
  })

  it('keeps the OUTERMOST shoulder when both shoulder and upper-arm exist', () => {
    // `Bone.L.UpperArm` is inner and excluded by the `upperarm` guard; the
    // outer `L_Shoulder` wins. Depth is measured from the model root.
    const root = new THREE.Group()
    root.name = 'Armature'
    const shoulder = new THREE.Object3D()
    shoulder.name = 'L_Shoulder'
    const upperArm = new THREE.Object3D()
    upperArm.name = 'Bone.L.UpperArm'
    shoulder.add(upperArm)
    root.add(shoulder)
    expect(resolveArmPivots(root)).toBe(true)
    expect(root.userData.leftArmPivot).toBe(shoulder)
    expect(root.userData.leftArmPivot).not.toBe(upperArm)
  })

  it('does not resolve forearm or upper-arm bones (they are not shoulders)', () => {
    const model = armature([
      'mixamorig:LeftLowerArm',
      'mixamorig:LeftUpperArm',
      'mixamorig:RightLowerArm',
      'mixamorig:RightUpperArm',
    ])
    expect(resolveArmPivots(model)).toBe(false)
    expect(model.userData.leftArmPivot).toBeUndefined()
    expect(model.userData.rightArmPivot).toBeUndefined()
  })

  it('does not resolve leg / head / torso nodes', () => {
    const model = armature([
      'mixamorig:LeftUpLeg',
      'mixamorig:LeftDownLeg',
      'mixamorig:Head',
      'mixamorig:Spine',
      'mixamorig:Hips',
    ])
    expect(resolveArmPivots(model)).toBe(false)
    expect(model.userData.leftArmPivot).toBeUndefined()
    expect(model.userData.rightArmPivot).toBeUndefined()
  })

  it('empty hierarchy resolves nothing and returns false (graceful fallback)', () => {
    const model = new THREE.Group()
    model.name = 'Armature'
    expect(resolveArmPivots(model)).toBe(false)
    expect(model.userData.leftArmPivot).toBeUndefined()
    expect(model.userData.rightArmPivot).toBeUndefined()
  })

  it('does not leak pivot references between separate instances', () => {
    // Each model must resolve its own pivots; resolving one instance must not
    // populate another instance's userData (the cache clones per instance, and
    // `instantiate()` re-resolves against the clone's own node tree).
    const modelA = armature(['mixamorig:LeftArm', 'mixamorig:RightArm']);
    const modelB = armature(['L_Shoulder', 'R_Shoulder']);

    expect(resolveArmPivots(modelA)).toBe(true);
    expect(resolveArmPivots(modelB)).toBe(true);

    expect(modelA.userData.leftArmPivot!.name).toBe('mixamorig:LeftArm');
    expect(modelA.userData.rightArmPivot!.name).toBe('mixamorig:RightArm');
    expect(modelB.userData.leftArmPivot!.name).toBe('L_Shoulder');
    expect(modelB.userData.rightArmPivot!.name).toBe('R_Shoulder');

    // Cross-instance references must not exist.
    expect(modelA.userData.leftArmPivot).not.toBe(modelB.userData.leftArmPivot);
    expect(modelA.userData.rightArmPivot).not.toBe(modelB.userData.rightArmPivot);
  })
})
