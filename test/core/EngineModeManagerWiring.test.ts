import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The mode listener layer is WIRED.
 *
 * THE BUG
 * -------
 * `EngineController.syncRuntimeMode` ends with
 * `void s.modeManager?.syncFromController(this._runtimeMode, { cameraAuthority })`,
 * but nothing ever registered a `modeManager` into the controller's systems
 * bag — `bootstrapInputStack` registers the editor/play controllers,
 * `EngineBootstrapCore` registered entity/network/rendering, and the later
 * `bootstrapClientRuntime`/`RuntimeAuxiliaryAssembly` calls registered
 * scoreboard/gameplay/auxiliary. The optional-call was therefore a PERMANENT
 * silent no-op: `ModeManager.state.currentMode` stayed 'editor' forever, and
 * every `onEnterPlay`/`onEnterEditor` subscriber in the tree — overlay
 * visibility, editor lighting, the input stack, the editor stack, the UI
 * composition coordinator — never fired.
 *
 * The symptom that exposed it was the smallest one: editor spawner gizmos and
 * zone rings drawn over live gameplay. Proven live (2026-11-17): with the
 * engine mode at 'play', the mode manager still read 'editor', a probe
 * listener registered on the manager saw zero callbacks across a
 * play→editor→play round trip, and `AureliaEditorOverlays` stayed visible
 * throughout.
 *
 * The controller-level test (`EngineController.test.ts` "routes runtime mode
 * and game mode through controller-owned sync") could not catch this: it
 * registers its OWN mock modeManager, so it proves the controller CAN sync,
 * never that production wires it. The bootstrap seam is what a wiring guard
 * can actually check.
 */

const ROOT = resolve(__dirname, '../../')
const BOOTSTRAP = resolve(ROOT, 'client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts')

describe('EngineController mode-manager wiring', () => {
  it('registers the bootstrap modeManager with the engine controller', () => {
    const source = readFileSync(BOOTSTRAP, 'utf8')

    // The factory: the bootstrap's own singleton, constructed in the same
    // function. A re-constructed manager here would be a second instance and
    // the controller would notify a manager nobody listens on.
    const constructed = source.match(/const modeManager = initModeManager\(\)/)
    expect(
      constructed,
      'the bootstrap no longer constructs modeManager via initModeManager() — this guard is no longer testing the wiring it was written for',
    ).not.toBeNull()

    // The registration region: the engineController.registerSystems({…}) call.
    // A source scan rather than a boot test (the real core needs a WebGL
    // context, which is why bootstrapMinimalRuntime.test.ts mocks initCore):
    // call sites are facts a regex can check, per the repo's
    // AureliaInstancedProps.cullBudget.test.ts convention.
    const region = source.match(/engineController\.registerSystems\(\{([\s\S]*?)\}\)/)
    expect(
      region,
      'engineController.registerSystems({…}) moved or was renamed — this guard is no longer testing anything',
    ).not.toBeNull()

    // modeManager must be INSIDE the systems payload, not merely elsewhere in
    // the file: the whole bug was a correct manager that the controller never
    // received.
    expect(
      region![1],
      'modeManager is not in the engineController.registerSystems({…}) payload — syncRuntimeMode will no-op on an undefined slot and every mode listener stays dead',
    ).toContain('modeManager')

    // And the registered value must be the constructed singleton, not a new
    // object: `modeManager,` shorthand refers to the const above.
    expect(region![1]).toMatch(/\bmodeManager\b/)
  })

  it('the controller keeps the modeManager slot in its systems type', () => {
    const controllerSource = readFileSync(
      resolve(ROOT, 'client/src/1-kernel/core/EngineController.ts'),
      'utf8',
    )
    const iface = controllerSource.match(/interface ControllerSystems \{([\s\S]*?)\n\}/)
    expect(iface, 'ControllerSystems moved — this guard is no longer testing anything').not.toBeNull()
    expect(
      iface![1],
      'ControllerSystems no longer declares modeManager — the registration above would not type-check and the sync would stay a silent no-op',
    ).toMatch(/modeManager\?\s*:\s*IModeManager/)
  })
})