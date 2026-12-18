import { describe, expect, it } from 'vitest'
import path from 'node:path'
import {
  collectClientFileFindings,
  collectArchitectureWarnings,
  scanLayerBoundaries,
// @ts-ignore -- the validator is plain ESM JavaScript with no declarations.
} from '../../scripts/validate-layer-boundaries.mjs'

type Finding = { rule: string }

/**
 * The gap this file exists for.
 *
 * `getLayerOfPath` returns null for anything outside the five layer dirs, and
 * `analyzeClientFile` used to `return` on that null BEFORE the first rule. So
 * every file under `client/src/{assets,games,workers}` — 42 files — was
 * counted by the report ("Scanned 1042 Client files") and then analysed by
 * nothing at all. The rule it skipped first is CLIENT_IMPORTING_SERVER, the
 * one rule those files must never break.
 *
 * A second trap is sitting right behind the fix: with no layer, `currentLevel`
 * is `null`, and `null < 2` is TRUE in JavaScript. Dropping the early return
 * without guarding the comparison would have turned every `assets` import of
 * `2-systems` into a bogus upward violation — a gate that cries wolf is a gate
 * people learn to ignore (AGENTS.md §4).
 */

const CLIENT = 'client/src'

function clientPath(relative: string) {
  return path.join(process.cwd(), CLIENT, relative)
}

function rulesFor(relative: string, lines: string[]) {
  return collectClientFileFindings(clientPath(relative), lines.join('\n')).map((f: Finding) => f.rule)
}

describe('validate-layer-boundaries', () => {
  describe('the 42 previously-unscanned files', () => {
    it('flags a server import from an unlayered games/ file', () => {
      const rules = rulesFor('games/minecraft_slice/Slice.ts', [
        "import { Session } from '../../server/src/core/GameSession';",
      ])
      expect(rules).toContain('CLIENT_IMPORTING_SERVER')
    })

    it('flags a server import from an unlayered assets/ file', () => {
      const rules = rulesFor('assets/models/shared.ts', [
        "import { Room } from 'server/src/room';",
      ])
      expect(rules).toContain('CLIENT_IMPORTING_SERVER')
    })

    it('flags a server import from an unlayered workers/ file', () => {
      const rules = rulesFor('workers/ChunkSeedWorker.ts', [
        "import { store } from '../../server/src/store';",
      ])
      expect(rules).toContain('CLIENT_IMPORTING_SERVER')
    })

    it('flags an upward import from workers/, which now has a real level', () => {
      // workers is level 1, so reaching 4-runtime is upward. Without the
      // `workers: 1` entry currentLevel is null, the comparison is skipped,
      // and this assertion fails — which is how the level assignment stays
      // pinned rather than merely documented.
      const rules = rulesFor('workers/ChunkSeedWorker.ts', [
        "import { camera } from '@engine/4-runtime/render/Camera';",
      ])
      expect(rules).toContain('UPWARD_LAYER_VIOLATION')
    })

    it('does not flag games importing 4-runtime (games sits at level 4)', () => {
      // games imports 4-runtime and is imported BY 4-runtime, so only level 4
      // is clean: lower makes its own import upward, higher makes every
      // 4-runtime -> games import upward. Same-level is allowed.
      const rules = rulesFor('games/minecraft_slice/Slice.ts', [
        "import { Engine } from '@engine/4-runtime/runtime/foundation/Engine';",
      ])
      expect(rules).toEqual([])
    })

    it('does NOT flag assets importing 2-systems (null level must not coerce)', () => {
      // `null < 2` is true in JS. If the null guard is removed this fails.
      const rules = rulesFor('assets/models/shared.ts', [
        "import { applyVertexAO } from '@engine/2-systems/render/VertexAO';",
      ])
      expect(rules).not.toContain('UPWARD_LAYER_VIOLATION')
    })

    it('does NOT flag a layered file importing downward', () => {
      const rules = rulesFor('4-runtime/runtime/Thing.ts', [
        "import { KeybindingStore } from '@engine/0-foundation/foundation/KeybindingStore';",
      ])
      expect(rules).toEqual([])
    })
  })

  describe('layer levels for the newly-layered dirs', () => {
    it('places games above every layer it imports', () => {
      // games imports 4-runtime (level 4) and is imported BY 4-runtime, so it
      // must sit at level 4: high enough not to be an upward violation, low
      // enough that 4-runtime may import it.
      const rules = rulesFor('games/aurelia_voxel/Tool.ts', [
        "import { Engine } from '@engine/4-runtime/runtime/foundation/Engine';",
      ])
      expect(rules).toEqual([])
    })

    it('places workers at level 1 so it may import kernel but not systems', () => {
      expect(rulesFor('workers/SimulationWorker.ts', [
        "import { layout } from '@engine/1-kernel/core/memory/TransformSABLayout';",
      ])).toEqual([])

      expect(rulesFor('workers/SimulationWorker.ts', [
        "import { renderer } from '@engine/2-systems/render/Renderer';",
      ])).toContain('UPWARD_LAYER_VIOLATION')
    })
  })

  describe('sealed layers must not import Aurelia cartridge logic (P1.5)', () => {
    it('flags a 0-foundation file importing client game/ cartridge logic', () => {
      const rules = rulesFor('0-foundation/foundation/Bad.ts', [
        "import { x } from '../game/aurelia/AureliaGameCartridge';",
      ])
      expect(rules).toContain('SEALED_LAYER_IMPORTING_AURELIA_CARTRIDGE')
    })

    it('flags a 1-kernel file importing an Aurelia prefab path', () => {
      const rules = rulesFor('1-kernel/core/Bad.ts', [
        "import { p } from '../../assets/prefabs/aurelia_prefab.ts';",
      ])
      expect(rules).toContain('SEALED_LAYER_IMPORTING_AURELIA_CARTRIDGE')
    })

    it('does NOT flag a 4-runtime file importing game/ cartridge logic (allowed)', () => {
      // 4-runtime is the layer that consumes cartridges/prefabs; only the
      // sealed foundation layers are prohibited.
      const rules = rulesFor('4-runtime/runtime/Bad.ts', [
        "import { x } from '../game/aurelia/AureliaGameCartridge';",
      ])
      expect(rules).not.toContain('SEALED_LAYER_IMPORTING_AURELIA_CARTRIDGE')
    })

    it('does NOT flag a 0-foundation file importing 1-kernel (not Aurelia)', () => {
      const rules = rulesFor('0-foundation/foundation/Good.ts', [
        "import { x } from '@engine/1-kernel/core/Entity';",
      ])
      expect(rules).not.toContain('SEALED_LAYER_IMPORTING_AURELIA_CARTRIDGE')
    })
  })

  describe('P6 architecture warnings (non-blocking)', () => {
    const ROOT = process.cwd();
    const hostAbs = (rel: string) => path.join(ROOT, rel);
    const readFile = (p: string) => (p === hostAbs('client/src/4-runtime/runtime/bootstrapClientRuntime.ts') ? '\n'.repeat(500) : 'const x = 1;');

    it('warns on an over-cap host file (LOC)', () => {
      const warnings = collectArchitectureWarnings([hostAbs('client/src/4-runtime/runtime/bootstrapClientRuntime.ts')], [], readFile)
        .map((w: { rule: string }) => w.rule);
      expect(warnings).toContain('HOST_LOC_CAP');
    });

    it('warns on a raw key hardcode outside the input/keybinding owner', () => {
      const warnings = collectArchitectureWarnings(
        [hostAbs('client/src/4-runtime/runtime/Thing.ts')],
        [],
        () => "const map = { code: 'KeyM' };",
      ).map((w: { rule: string }) => w.rule);
      expect(warnings).toContain('KEY_HARDCODE_OUTSIDE_INPUT');
    });

    it('does NOT flag a key hardcode inside the keybinding owner', () => {
      const warnings = collectArchitectureWarnings(
        [hostAbs('client/src/0-foundation/foundation/KeybindingStore.ts')],
        [],
        () => "const code = 'KeyM';",
      ).map((w: { rule: string }) => w.rule);
      expect(warnings).not.toContain('KEY_HARDCODE_OUTSIDE_INPUT');
    });
  })

  describe('the real tree', () => {
    it('reports zero violations', () => {
      const { violations } = scanLayerBoundaries()
      expect(violations).toEqual([])
    })

    it('actually analyses unlayered files, not just counts them', () => {
      // The old report said "Scanned 1042 Client files" while skipping 42 of
      // them. Prove coverage by finding an unlayered file and confirming the
      // analyser produces a finding for it when fed a violating import — a
      // file-level probe, so this cannot pass on an empty scan.
      const { clientFiles } = scanLayerBoundaries()
      const unlayered = clientFiles.filter((f: string) => {
        const rel = path.relative(path.join(process.cwd(), CLIENT), f).split(path.sep)[0]
        return rel === 'assets' || rel === 'games' || rel === 'workers'
      })

      expect(unlayered.length).toBeGreaterThan(0)

      const probe = clientFiles.find((f: string) => f.endsWith(path.join('games', 'minecraft_slice', 'MinecraftSliceRuntime.ts')))
      expect(probe, 'expected the known games/ runtime file to exist').toBeTruthy()

      const findings = collectClientFileFindings(probe!, "import { x } from 'server/src/core/GameSession';")
      expect(findings.map((f: Finding) => f.rule)).toContain('CLIENT_IMPORTING_SERVER')
    })
  })
})
