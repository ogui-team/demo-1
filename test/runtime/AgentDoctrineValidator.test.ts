import { describe, expect, it } from 'vitest'
import {
  collectDoctrineFindings,
  maskComments,
// @ts-ignore -- the validator is plain ESM JavaScript with no declarations.
} from '../../scripts/validate-agent-doctrine.mjs'

type Finding = { rule: string; severity: 'error' | 'warn' | string }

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
  return findingsFor(content, path).map((finding: Finding) => finding.rule)
}

function errorsFor(content: string, path = file) {
  return findingsFor(content, path).filter((finding: Finding) => finding.severity === 'error')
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
      expect(findingsFor(source).every((finding: Finding) => finding.severity === 'warn')).toBe(true)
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

    /**
     * Regression: the first implementation compiled two RegExp PER (line x
     * binding) — O(lines x bindings) regex construction. On the real tree that
     * was 190s of a 193s gate (88% of it in this one function), and it scaled
     * quadratically: a 12,000-line / 4,600-binding file took 280,504ms.
     *
     * The budget is deliberately loose (~20x the measured 234ms) so it cannot
     * flake on a slow CI host, while still failing the old shape by 50x+. The
     * finding count is asserted alongside it so the rule cannot "pass" this
     * test by silently scanning nothing.
     */
    it('scans a large file without recompiling a regex per binding per line', () => {
      const bindings = Array.from({ length: 600 }, (_, index) => `vec${index}`)
      const lines: string[] = []
      for (let i = 0; i < 4000; i += 1) {
        const name = bindings[i % bindings.length]
        lines.push(`const ${name} = new THREE.Vector3();`)
        lines.push(`const other${i} = ${name}.clone().normalize();`)
        lines.push(`${name}.cross(dir${i});`)
      }
      const source = lines.join('\n')

      const started = performance.now()
      const findings = findingsFor(source)
      const elapsed = performance.now() - started

      expect(findings).toHaveLength(4000)
      expect(elapsed).toBeLessThan(5000)
    })
  })

  describe('instanced-geometry-world-bake', () => {
    const vertexAoPath = 'client/src/2-systems/render/VertexAO.ts'

    it('flags the bake when the group traversal does not skip InstancedMesh', () => {
      const source = [
        'export function applyVertexAOToGroup(root: THREE.Object3D, options: VertexAOOptions = {}): number {',
        '  root.traverse((obj) => {',
        '    const mesh = obj as THREE.Mesh;',
        '    const geo = mesh.isMesh && mesh.geometry ? mesh.geometry : null;',
        '    if (!geo) return;',
        '    applyVertexAO(geo, options);',
        '  });',
        '  return 0;',
        '}',
      ].join('\n')

      const findings = findingsFor(source, vertexAoPath)
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({
        rule: 'instanced-geometry-world-bake',
        severity: 'error',
        line: 6,
      })
    })

    it('accepts the same helper when instanced geometry is skipped before the bake', () => {
      const source = [
        'export function applyVertexAOToGroup(root: THREE.Object3D, options: VertexAOOptions = {}): number {',
        '  root.traverse((obj) => {',
        '    if (obj instanceof THREE.InstancedMesh) return;',
        '    const mesh = obj as THREE.Mesh;',
        '    const geo = mesh.isMesh && mesh.geometry ? mesh.geometry : null;',
        '    if (!geo) return;',
        '    applyVertexAO(geo, options);',
        '  });',
        '  return 0;',
        '}',
      ].join('\n')

      expect(findingsFor(source, vertexAoPath)).toHaveLength(0)
    })

    it('does not inspect unrelated files or helpers', () => {
      const source = [
        'export function bakeMeshes(root: THREE.Object3D): void {',
        '  root.traverse((obj) => applyVertexAO((obj as THREE.Mesh).geometry));',
        '}',
      ].join('\n')

      expect(findingsFor(source, 'client/src/2-systems/render/OtherBake.ts')).toHaveLength(0)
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

  describe('minigame-launch-without-render-loop', () => {
    const mainMenuPath = 'client/src/4-runtime/ui/MainMenu.ts'

    it('flags a minigame RAF that ticks the harness but never starts engine rendering', () => {
      const source = [
        'class MainMenu {',
        '  private _launchMinigame(entry: Entry): void {',
        '    requestAnimationFrame(() => harness.tick());',
        '  }',
        '  private _teardownMinigame(): void {}',
        '}',
      ].join('\n')

      const findings = findingsFor(source, mainMenuPath)
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({
        rule: 'minigame-launch-without-render-loop',
        severity: 'error',
        line: 2,
      })
    })

    it('accepts a minigame launch that starts the engine render loop', () => {
      const source = [
        'class MainMenu {',
        '  private _launchMinigame(entry: Entry): void {',
        '    Engine.startEngineLoop();',
        '    requestAnimationFrame(() => harness.tick());',
        '  }',
        '  private _teardownMinigame(): void {}',
        '}',
      ].join('\n')

      expect(findingsFor(source, mainMenuPath)).toHaveLength(0)
    })

    it('does not count a render-loop start in another method', () => {
      const source = [
        'class MainMenu {',
        '  private _startOtherScreen(): void {',
        '    Engine.startEngineLoop();',
        '  }',
        '  private _launchMinigame(entry: Entry): void {',
        '    requestAnimationFrame(() => harness.tick());',
        '  }',
        '  private _teardownMinigame(): void {}',
        '}',
      ].join('\n')

      const findings = findingsFor(source, mainMenuPath)
      expect(findings).toHaveLength(1)
      expect(findings[0].rule).toBe('minigame-launch-without-render-loop')
    })
  })

  describe('shared-contracts-subpath-import', () => {
    // The real trap, three times in one week: `ClientWorldRuntimeCoordinator`
    // imported `@shared/contracts/src/gameplay/frontier-waypoints`, then the
    // same file imported `.../gameplay/frontier-waypoints` without the `/src`,
    // and `MountSystem` imported `.../gameplay/frontier-mounts`. tsc resolves
    // all three through its wildcard `paths`; vitest's exact-match alias
    // resolves none, so the suites that touched those modules died at
    // collection — hours after each commit — with nothing in the type-check
    // to say why.
    const mountPath = 'client/src/2-systems/gameplay/systems/frontier/MountSystem.ts'

    it('flags a sub-path import that only tsc can resolve', () => {
      const source = [
        "import { getMountVariantStats } from '@shared/contracts/gameplay/frontier-mounts';",
        '',
        'export function stats(): unknown {',
        '  return getMountVariantStats();',
        '}',
      ].join('\n')

      const findings = findingsFor(source, mountPath)
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({
        rule: 'shared-contracts-subpath-import',
        severity: 'error',
        line: 1,
      })
      expect(findings[0].detail).toContain('barrel')
    })

    it('accepts the barrel import, which both sides resolve', () => {
      const source = [
        "import { getMountVariantStats } from '@shared/contracts';",
        "import type { MountSnapshot } from '@shared/contracts';",
        '',
        'export function stats(): unknown {',
        '  return getMountVariantStats();',
        '}',
      ].join('\n')

      expect(findingsFor(source, mountPath)).toHaveLength(0)
    })

    it('leaves every other sub-path package alone', () => {
      const source = [
        "import { FrontierCrowdSystem } from '@engine/2-systems/gameplay/systems/frontier/FrontierCrowdSystem';",
        "import { isAureliaWalkable } from './AureliaFrontierTerrain';",
      ].join('\n')

      expect(findingsFor(source, mountPath)).toHaveLength(0)
    })
  })

  describe('worker-main-thread-atomics-wait', () => {
    // Browsers forbid Atomics.wait() on the main UI thread; a spinning lock
    // freezes input. The simulation worker writes to the back buffer and
    // atomically flips a head index; the render thread polls between frames.
    // Any Atomics.wait outside src/workers/ is a regression.
    const mainPath = 'client/src/4-runtime/runtime/SyncPoint.ts'
    const workerPath = 'client/src/workers/SimulationWorker.ts'

    it('flags Atomics.wait() on the main thread as an error', () => {
      const source = [
        'class SyncPoint {',
        '  waitForFrame(): void {',
        '    Atomics.wait(shared, 0, expected);',
        '  }',
        '}',
      ].join('\n')

      const errors = errorsFor(source, mainPath)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({
        rule: 'worker-main-thread-atomics-wait',
        severity: 'error',
        line: 3,
      })
      expect(errors[0].detail).toContain('freezes input')
    })

    it('accepts Atomics.wait() inside a Web Worker', () => {
      const source = [
        'self.onmessage = () => {',
        '  Atomics.wait(shared, 0, expected);',
        '}',
      ].join('\n')

      expect(errorsFor(source, workerPath)).toHaveLength(0)
      expect(findingsFor(source, workerPath)).toHaveLength(0)
    })

    it('stays silent when there is no Atomics.wait at all', () => {
      const source = [
        'class Poller {',
        '  poll(head: Int32Array): number {',
        '    return Atomics.load(head, 0);',
        '  }',
        '}',
      ].join('\n')

      expect(findingsFor(source, mainPath)).toHaveLength(0)
    })
  })
  describe('type-discriminating-catch-all-else', () => {
    // The real bug: `LightingSystem.createLightEntry` branched
    //   if (data.type === 'spot') { SpotLight } else { PointLight }
    // where `data.type` was typed `'point' | 'spot'` but arrives as unvalidated
    // component data, and `WorldBuildService` wrote `type: 'directional'`. The
    // unrecognised value became a shadow-casting, infinite-range PointLight — six
    // cube faces, per frame, for a light the author had asked to be a sun.
    const lightingPath = 'client/src/2-systems/gameplay/systems/rendering/LightingSystem.ts'

    it('flags an else branch that substitutes a different type than the if branch', () => {
      const source = [
        '  private createLightEntry(data: LightComponentData): LightMapEntry {',
        "    if (data.type === 'spot') {",
        '      const spot = new THREE.SpotLight(data.color, data.intensity);',
        '      return { light: spot, type: "spot", originalCastShadow: true };',
        '    } else {',
        '      const point = new THREE.PointLight(data.color, data.intensity);',
        '      return { light: point, type: "point", originalCastShadow: true };',
        '    }',
        '  }',
      ].join('\n')

      const findings = findingsFor(source, lightingPath)
      expect(findings).toHaveLength(1)
      expect(findings[0]).toMatchObject({ rule: 'type-discriminating-catch-all-else', severity: 'warn' })
    })

    it('accepts the fixed shape, which enumerates every kind and makes the residual observable', () => {
      const source = [
        '  private createLightEntry(data: LightComponentData): LightMapEntry | null {',
        '    switch (data.type) {',
        "      case 'spot': {",
        '        const spot = new THREE.SpotLight(data.color, data.intensity);',
        '        return { light: spot, type: "spot", originalCastShadow: true };',
        '      }',
        "      case 'point': {",
        '        const point = new THREE.PointLight(data.color, data.intensity);',
        '        return { light: point, type: "point", originalCastShadow: true };',
        '      }',
        '      default: {',
        '        console.warn("unknown light type", data.type);',
        '        return null;',
        '      }',
        '    }',
        '  }',
      ].join('\n')

      expect(findingsFor(source, lightingPath)).toHaveLength(0)
    })

    it('does not flag an else branch that builds the SAME type — a threshold, not a catch-all', () => {
      // The false-positive surface matters more than the true positive here. An
      // `else` that constructs the same type is ordinary control flow, and flagging
      // those would train people to suppress the rule.
      const source = [
        '  private buildMaterial(data: MaterialData): THREE.Material {',
        '    if (data.transparent) {',
        '      const mat = new THREE.MeshLambertMaterial({ transparent: true });',
        '      return mat;',
        '    } else {',
        '      const mat = new THREE.MeshLambertMaterial({ transparent: false });',
        '      return mat;',
        '    }',
        '  }',
      ].join('\n')

      expect(findingsFor(source, 'client/src/2-systems/gameplay/systems/assets/MaterialManager.ts')).toHaveLength(0)
    })

    it('does not flag an else branch that already reports the unknown case', () => {
      const source = [
        '  private createLightEntry(data: LightComponentData): LightMapEntry {',
        "    if (data.type === 'spot') {",
        '      const spot = new THREE.SpotLight(data.color, data.intensity);',
        '      return { light: spot, type: "spot", originalCastShadow: true };',
        '    } else if (data.type !== "point") {',
        '      throw new Error(`unknown light type ${data.type}`);',
        '    } else {',
        '      const point = new THREE.PointLight(data.color, data.intensity);',
        '      return { light: point, type: "point", originalCastShadow: true };',
        '    }',
        '  }',
      ].join('\n')

      expect(findingsFor(source, lightingPath)).toHaveLength(0)
    })

    it('does not flag a non-discriminating if/else at all', () => {
      const source = [
        '  private buildShape(data: ShapeData): THREE.BufferGeometry {',
        '    if (data.size > 12) {',
        '      return new THREE.SphereGeometry(data.size, 24, 16);',
        '    } else {',
        '      return new THREE.SphereGeometry(data.size, 8, 6);',
        '    }',
        '  }',
      ].join('\n')

      expect(findingsFor(source, 'client/src/assets/models/shared.ts')).toHaveLength(0)
    })
  })

  // NOT AUTOMATED, DELIBERATELY. See AGENTS.md §4 and §8.
  //
  // The E key was dead because `InteractionManager` and `PickupSystem` were
  // complete, correct, and covered by a passing test — and completely
  // unreachable: never constructed on the live boot route, never ticked, and
  // never placed in `InputRouter`'s routed chain, whose `interactionSystem` slot
  // was constructor-ONLY with the sole caller sitting on a boot path that has no
  // call site.
  //
  // Two candidate rules were written and both were WRONG:
  //
  //   1. "A routed slot with no setter is unreachable." False on four slots —
  //      `editorTool`, `editorSelection`, `editorGizmo`, `editorController` — all
  //      of which are legitimately bound from the constructor config
  //      (InputRouter.ts:128-131). Four false positives on files other agents own.
  //   2. "A routed slot no `new InputRouter({...})` call site passes." This is
  //      closer, but "is that call site reachable" is precisely the question that
  //      made the bug possible in the first place. Deciding it statically re-encodes
  //      the mistake instead of catching it.
  //
  // §4: "static detection lies and a gate that cries wolf gets ignored." So this
  // lesson is guarded by `test/client/gameplay/InteractionWiring.guard.test.ts`,
  // which asserts against the ACTUAL live bootstrap call sites — including their
  // relative order — and therefore has no false-positive surface. A test is the
  // right instrument here; a regex is not.
})