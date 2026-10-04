import { describe, expect, it } from 'vitest'
import {
  collectDoctrineFindings,
  maskComments,
} from '../../scripts/validate-agent-doctrine.mjs'

/**
 * The doctrine gate is only worth having if it still catches the bugs it was
 * written from. Each case below is a reduced, synthetic version of a bug that
 * actually shipped in this engine and cost a debugging session. If a rule is
 * refactored into uselessness, this file fails — which is the point of putting
 * it here rather than trusting that the rule "looks right".
 */

const file = 'client/src/2-systems/render/Synthetic.ts'

function findingsFor(content: string, path = file) {
  return collectDoctrineFindings(path, content)
}

function rulesFor(content: string, path = file) {
  return findingsFor(content, path).map((finding) => finding.rule)
}

function errorsFor(content: string, path = file) {
  return findingsFor(content, path).filter((finding) => finding.severity === 'error')
}

describe('validate-agent-doctrine', () => {
  describe('maskComments', () => {
    it('preserves offsets and newlines while blanking comment text', () => {
      const source = 'const a = 1; // trailing\nconst b = 2;'
      const masked = maskComments(source)
      expect(masked).toHaveLength(source.length)
      expect(masked.split('\n')).toHaveLength(2)
      expect(masked).toContain('const a = 1;')
      expect(masked).not.toContain('trailing')
    })

    it('keeps string literals intact because two rules key off them', () => {
      expect(maskComments("const kind = 'composite';")).toContain("'composite'")
    })

    it('does not treat a // inside a string as a comment', () => {
      expect(maskComments("const url = 'https://example.test';")).toContain('https://example.test')
    })
  })

  describe('child-appearance-collapse', () => {
    it('flags a top-level swatch stamped onto every mesh in a traversal', () => {
      const source = [
        'class EntityRenderer {',
        '  private applyMaterialSettings(root: THREE.Object3D, data: RenderData): void {',
        '    root.traverse((child) => {',
        '      if (!(child instanceof THREE.Mesh)) return;',
        '      child.material.color.setHex(data.color);',
        '    });',
        '  }',
        '}',
      ].join('\n')

      const errors = errorsFor(source)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ rule: 'child-appearance-collapse', line: 5 })
    })

    it('accepts the same traversal once composites are explicitly skipped', () => {
      const source = [
        'class EntityRenderer {',
        '  private applyMaterialSettings(root: THREE.Object3D, data: RenderData): void {',
        '    const isComposite = root.userData?.isCompositePrefab === true;',
        '    if (isComposite) return;',
        '    root.traverse((child) => {',
        '      if (!(child instanceof THREE.Mesh)) return;',
        '      child.material.color.setHex(data.color);',
        '    });',
        '  }',
        '}',
      ].join('\n')

      expect(errorsFor(source)).toHaveLength(0)
    })

    it('does not flag a stamp outside any child loop', () => {
      const source = [
        'class Tinted {',
        '  private tint(mesh: THREE.Mesh, data: RenderData): void {',
        '    mesh.material.color.setHex(data.color);',
        '  }',
        '}',
      ].join('\n')

      expect(errorsFor(source)).toHaveLength(0)
    })

    it('does not flag prose that describes the old bug inside a comment', () => {
      const source = [
        'class EntityRenderer {',
        '  private applyMaterialSettings(root: THREE.Object3D, data: RenderData): void {',
        '    // This used to do child.material.color.setHex(data.color) for every mesh.',
        '    root.traverse((child) => {',
        '      if (!(child instanceof THREE.Mesh)) return;',
        '    });',
        '  }',
        '}',
      ].join('\n')

      expect(errorsFor(source)).toHaveLength(0)
    })

    it('honours an inline suppression with a reason', () => {
      const source = [
        'class EntityRenderer {',
        '  private applyMaterialSettings(root: THREE.Object3D, data: RenderData): void {',
        '    root.traverse((child) => {',
        '      if (!(child instanceof THREE.Mesh)) return;',
        '      child.material.color.setHex(data.color); // doctrine-allow: single-mesh preview objects only',
        '    });',
        '  }',
        '}',
      ].join('\n')

      expect(errorsFor(source)).toHaveLength(0)
    })
  })

  describe('cumulative-delta-compound', () => {
    it('flags a cumulative drag delta premultiplied onto the live quaternion', () => {
      const source = [
        'class GizmoSystem {',
        '  private applyRotation(worldDelta: THREE.Vector3): void {',
        '    this.target.quaternion.premultiply(deltaRotation);',
        '  }',
        '}',
      ].join('\n')

      const errors = errorsFor(source)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ rule: 'cumulative-delta-compound', line: 3 })
    })

    it('flags the position-accumulation variant as a warning', () => {
      const source = [
        'class Dragger {',
        '  onPointerMove(worldDelta: THREE.Vector3): void {',
        '    this.target.position.add(worldDelta);',
        '  }',
        '}',
      ].join('\n')

      expect(errorsFor(source)).toHaveLength(0)
      expect(rulesFor(source)).toContain('cumulative-delta-compound')
      expect(findingsFor(source).every((finding) => finding.severity === 'warn')).toBe(true)
    })

    it('accepts an absolute composition against a drag-start snapshot', () => {
      const source = [
        'class GizmoSystem {',
        '  private applyRotation(worldDelta: THREE.Vector3): void {',
        '    const worldRotation = deltaRotation.clone().multiply(snapshot.rotation);',
        '    this.applyRotationToEntity(worldRotation);',
        '  }',
        '}',
      ].join('\n')

      expect(errorsFor(source)).toHaveLength(0)
    })

    it('leaves camera-relative premultiply alone', () => {
      const source = [
        'class WeaponPresentationSystem {',
        '  private sync(): void {',
        '    this._syncQuat.premultiply(camera.quaternion);',
        '  }',
        '}',
      ].join('\n')

      expect(findingsFor(source)).toHaveLength(0)
    })
  })

  describe('silent-noop-helper-refresh', () => {
    it('flags BoxHelper.update() as a no-op in this three build', () => {
      const source = [
        'class SelectionSystem {',
        '  private helper = new THREE.BoxHelper(mesh, 0xffd44d);',
        '  refresh(): void {',
        '    this.boxHelper.update();',
        '  }',
        '}',
      ].join('\n')

      const errors = errorsFor(source)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ rule: 'silent-noop-helper-refresh', line: 4 })
    })

    it('accepts the manual corner-write path', () => {
      const source = [
        'class SelectionSystem {',
        '  private helper = new THREE.BoxHelper(mesh, 0xffd44d);',
        '  refresh(box: THREE.Box3): void {',
        '    this.writeBoxHelperGeometry(this.helper, box);',
        '  }',
        '}',
      ].join('\n')

      expect(findingsFor(source)).toHaveLength(0)
    })
  })

  describe('in-place-vector-mutation', () => {
    it('flags the exact rotation-axis corruption from GizmoSystem.applyRotation', () => {
      const source = [
        'class GizmoSystem {',
        '  private applyRotation(worldDelta: THREE.Vector3): void {',
        '    const axisDir = this.getAxisDirection(this.draggedAxis).normalize();',
        '    const camDir = this.camera.getWorldDirection(new THREE.Vector3());',
        '    const sign = axisDir.cross(worldDelta).dot(camDir) >= 0 ? 1 : -1;',
        '    const deltaRotation = new THREE.Quaternion().setFromAxisAngle(axisDir, sign);',
        '  }',
        '}',
      ].join('\n')

      const findings = findingsFor(source)
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({ rule: 'in-place-vector-mutation', severity: 'warn', line: 5 })
      expect(findings[0].detail).toContain('axisDir.cross')
    })

    it('accepts the same computation on a clone', () => {
      const source = [
        'class GizmoSystem {',
        '  private applyRotation(worldDelta: THREE.Vector3): void {',
        '    const axisDir = this.getAxisDirection(this.draggedAxis).normalize();',
        '    const sign = axisDir.clone().cross(worldDelta).dot(camDir) >= 0 ? 1 : -1;',
        '  }',
        '}',
      ].join('\n')

      expect(findingsFor(source)).toHaveLength(0)
    })

    it('accepts the copying form that never touches the receiver', () => {
      const source = [
        'class MathUtil {',
        '  static perpendicular(axis: THREE.Vector3, dir: THREE.Vector3): THREE.Vector3 {',
        '    const axisDir = axis.clone().normalize();',
        '    return new THREE.Vector3().crossVectors(axisDir, dir).normalize();',
        '  }',
        '}',
      ].join('\n')

      expect(findingsFor(source)).toHaveLength(0)
    })

    it('does not flag a mutable field, only const bindings', () => {
      const source = [
        'class Scratch {',
        '  private tmp = new THREE.Vector3();',
        '  step(a: THREE.Vector3, b: THREE.Vector3): void {',
        '    this.tmp.crossVectors(a, b);',
        '    this.tmp.applyQuaternion(q);',
        '  }',
        '}',
      ].join('\n')

      expect(findingsFor(source)).toHaveLength(0)
    })
  })

  describe('duplicate-mapping-ownership', () => {
    it('warns when a prefab composite mapping is rebuilt outside PrefabSystem', () => {
      const source = [
        'const renderData = {',
        "  meshType: 'composite',",
        '  color: prefab?.color ?? 0xffffff,',
        '  geometry: { compositeParts: prefab.compositeMesh },',
        '};',
      ].join('\n')

      const findings = findingsFor(source, 'client/src/4-runtime/runtime/EditorAuthorityCoordinator.ts')
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({ rule: 'duplicate-mapping-ownership', severity: 'warn' })
    })

    it('stays silent inside the owning PrefabSystem', () => {
      const source = [
        'toSpawnDef(prefab: PrefabDef): SpawnDef {',
        '  return {',
        "    meshType: 'composite',",
        '    color: prefab.color,',
        '    geometry: { compositeParts: prefab.compositeMesh },',
        '  };',
        '}',
      ].join('\n')

      expect(findingsFor(source, 'client/src/2-systems/gameplay/systems/spawning/PrefabSystem.ts')).toHaveLength(0)
    })
  })

  describe('black-hole-classifier-default', () => {
    it('warns when a classifier swallows unknown input without making it visible', () => {
      const source = [
        'function normalizeCategory(raw: string): SpawnCategory {',
        '  switch (raw) {',
        "    case 'enemy': return 'enemies';",
        "    case 'fx': return 'fx';",
        '    default:',
        "      return 'whitebox';",
        '  }',
        '}',
      ].join('\n')

      const findings = findingsFor(source, 'client/src/4-runtime/ui/GridSpawnLibrary.ts')
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({ rule: 'black-hole-classifier-default', severity: 'warn' })
    })

    it('accepts a classifier that keeps unknown input observable', () => {
      const source = [
        'function normalizeCategory(raw: string): SpawnCategory {',
        "  logger.warn('unknown spawn category', raw);",
        '  switch (raw) {',
        "    case 'enemy': return 'enemies';",
        "    case 'fx': return 'fx';",
        '    default:',
        "      return 'unknown';",
        '  }',
        '}',
      ].join('\n')

      expect(findingsFor(source, 'client/src/4-runtime/ui/GridSpawnLibrary.ts')).toHaveLength(0)
    })
  })
})