import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as editorStack from '@engine/4-runtime/runtime/bootstrap/bootstrapEditorStack'
import * as engineRuntimeApi from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi'

/**
 * THE INSPECTOR'S WRITE HALF — WIRED, OR THE PANEL IS READ-ONLY
 * ════════════════════════════════════════════════════════════
 *
 * `ComponentInspector` handles `EDITOR_UPDATE_COMPONENT` correctly and is covered
 * behaviourally: `ComponentInspector.test.ts` emits the real event on the real
 * bus and asserts the entity's transform changed. That test passed for months
 * while the Transform panel in the editor could not move anything, because the
 * defect was never inside the handler.
 *
 * `EngineBootstrapCore` — the LIVE path (`initCore` → `bootstrapCoreEngine`) —
 * binds `componentInspector: null`. The only construction was in
 * `EngineBootstrapper`, which is reachable only through `Engine.init()`, and
 * `Engine.init()` has no call site. So the emit reached a bus with no subscriber.
 *
 * The user-visible symptom is a perfect disguise: the panel READS the entity
 * every frame, so a gizmo drag updates the numbers correctly, which reads as
 * "the inspector works". Only typing into it is dead.
 *
 * These are boot-path assertions, so they are source scans. Every region
 * extraction asserts that it matched something, or a refactor that renames a
 * variable turns this file into a suite that passes on any input — including the
 * original bug.
 */

const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const CORE_BOOTSTRAP = 'client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts'
const EDITOR_STACK = 'client/src/4-runtime/runtime/bootstrap/bootstrapEditorStack.ts'
const RUNTIME_BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'
const PANEL = 'client/src/4-runtime/ui/docking/InspectorPanel.ts'

describe('component inspector — the module and the binder exist', () => {
  it('exports the live editor stack bootstrap', () => {
    expect(typeof editorStack.bootstrapEditorDraftingStack).toBe('function')
  })

  it('exports the context binder the bootstrap depends on', () => {
    expect(typeof engineRuntimeApi.bindExternalSystemContext).toBe('function')
  })
})

describe('component inspector — the kernel still binds null, which is WHY the bootstrap exists', () => {
  it('documents the null binding rather than quietly removing it', () => {
    const source = read(CORE_BOOTSTRAP)
    // If a future change made the kernel construct it directly, this file's
    // premise is void and the separate repair has to be re-examined. Failing
    // here says "revisit this", not "you broke the build".
    expect(/componentInspector:\s*null/.test(source)).toBe(true)
  })
})

describe('component inspector — the live editor stack constructs and binds it', () => {
  it('constructs a missing ComponentInspector', () => {
    const source = read(EDITOR_STACK)
    const start = source.indexOf('PHASE 3: Component Inspector')
    expect(start).toBeGreaterThan(-1)
    const region = source.slice(start, source.indexOf('PREFAB PLACEMENT', start))
    expect(region.length).toBeGreaterThan(0)
    expect(region).toMatch(/new ComponentInspector\(/)
    expect(region).toMatch(/Engine\.getComponentInspector\(\)/)
  })

  it('binds the system context, or the edit never reaches the mesh', () => {
    const source = read(EDITOR_STACK)
    // `syncEntity` reads `systemContext.systems.entityRenderer`. An inspector
    // constructed but never bound writes the ECS transform and leaves the scene
    // graph showing the old position — the same symptom with a different cause.
    expect(source).toMatch(/bindExternalSystemContext\('componentInspector'/)
  })

  it('releases the bus subscription it owns on teardown', () => {
    const source = read(EDITOR_STACK)
    expect(source).toMatch(/ownsComponentInspector/)
    expect(source).toMatch(/componentInspector\?\.destroy\(\)/)
  })

  it('the runtime bootstrap still binds the (now non-null) instance', () => {
    const source = read(RUNTIME_BOOTSTRAP)
    const call = source.indexOf("Engine.bindExternalSystemContext('componentInspector'")
    expect(call).toBeGreaterThan(-1)
    // The value it binds has to be a read from the engine, not a local literal
    // that happens to be null.
    expect(source).toMatch(/const componentInspector = Engine\.getComponentInspector\(\)/)
  })
})

describe('component inspector — the panel actually emits the event it listens for', () => {
  it('transform edits go through EDITOR_UPDATE_COMPONENT', () => {
    const source = read(PANEL)
    // The one coupling this guard depends on. If the panel were changed to write
    // the entity directly this suite's premise changes; if it were changed to
    // emit a DIFFERENT event, the inspector would go deaf again and nothing else
    // in the tree would notice.
    expect(source).toMatch(/gameBus\.emit\('EDITOR_UPDATE_COMPONENT'/)
    expect(source).toMatch(/componentName: 'transform'/)
  })
})

describe('component inspector — the renderer it syncs through is registered', () => {
  it('registers entityRenderer in the system registry, or syncEntity is a no-op', () => {
    const source = read(CORE_BOOTSTRAP)
    // `ComponentInspector.syncEntity` resolves `systemContext.systems.entityRenderer`
    // through the registry. If the renderer is never registered, the inspector
    // writes the ECS transform and the mesh never updates — and it is visible
    // ONLY in the editor, because play mode runs `EntityRenderer.onEntityUpdated`
    // every frame while the editor freezes the loop (timeScale 0), so nothing
    // else writes the mesh. Scale/position/rotation all read as "the value
    // changed, the object did not".
    expect(source).toMatch(/registerSystem\('entityRenderer',\s*entityRenderer/)
  })
})
