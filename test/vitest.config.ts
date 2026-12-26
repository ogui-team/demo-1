import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    // `node` is the DEFAULT, and `happy-dom` is the opt-in.
    //
    // 441 of the 638 test files never touch the DOM, and the browser
    // environment was being constructed once per file anyway - 670 times, at
    // about 1.5 s each. That was 995 of the suite's 2,486 CPU-seconds, and it
    // is the reason the suite took eight minutes: 995 CPU-seconds of building a
    // browser for files that do not use one.
    //
    // The files that DO need a DOM carry `// @vitest-environment happy-dom` at
    // the top, and the list is EMPIRICAL - it is the set that fails under
    // `--environment node` - rather than a scan for the word "document", because
    // a file can reach the DOM through a helper and a scan would get that
    // wrong in both directions.
    //
    // The opt-in direction is the safe one: a file that needs a browser and
    // forgets its marker fails loudly, and a file that does not need one and
    // forgets its marker merely keeps paying for it.
    environment: 'node',
    setupFiles: [path.resolve(__dirname, 'setup/engine-globals.ts')],
    include: ['test/**/*.test.ts', 'test/**/*.spec.ts'],
    // Allocation gates need to force a collection before and after sampling the
    // heap, otherwise they measure floating garbage rather than newly allocated
    // objects. `test/kernel/KernelHotPathAllocations.test.ts` skips itself when
    // `globalThis.gc` is absent, so without this flag the one test that proves the
    // frame path is allocation-free is the one test that never runs.
    execArgv: ['--expose-gc'],
    // 60 s, not the default 30 s. Every observed timeout in full-suite runs was
    // a FIRST dynamic import of the engine graph, in a file that passed alone:
    // the budget was measuring pool contention, not the test. A genuine hang
    // still fails, one minute later.
    testTimeout: 60000,
    hookTimeout: 60000,
    // Cap the fork pool below the 8 logical CPUs (this is a 4-core box). At the
    // default (CPUs - 1 = 7) the heavy files starve each other: imports blew the
    // 30 s budget and forked workers hit vitest's hardcoded 60 s start timeout,
    // while each file passed in isolation. Six keeps most of the throughput and
    // leaves headroom; lower it further if worker-start errors persist.
    maxWorkers: 6,
    coverage: {
      provider: 'v8',
      // `shared/**/*.ts` used to match exactly ONE file - the legacy
      // `shared/PhysicsConstants.ts` duplicate (deleted in the stabilization
      // marathon, S1-T2; the client copy is the live one) - so the
      // shared-contracts package, which holds the game's contracts and is the
      // most heavily imported source in the repository, was NOT in the
      // coverage denominator at all. It is now.
      //
      // The thresholds below were measured BEFORE this include changed, so
      // adding it lowers the percentages. The floors are re-measured once the
      // suite is green (a failing test suppresses the coverage report
      // entirely, so no measurement is possible while any test fails) - see
      // `docs/RECOVERY_2026-10-19.md`.
      include: [
        'client/src/**/*.ts',
        'server/src/**/*.ts',
        'packages/shared-contracts/src/**/*.ts',
      ],
      exclude: ['**/node_modules/**', '**/test/**', '**/*.d.ts'],
      reporter: ['text', 'lcov', 'html'],
      // 95% was never evaluated. It was a number nobody measured, on a tree
      // where the real value is around a third, and it made `npm run coverage`
      // a step that could never pass - which is the same failure as the bundle
      // budget: a permanently red step is a step people learn to ignore.
      //
      // These are the TRUE measured values, and they are a FLOOR THAT MAY ONLY
      // RISE. A PR that lowers coverage is a PR that lowers the floor, and the
      // diff of this file is where that gets reviewed.
      //
      // Measured 2026-10-20, with `packages/shared-contracts/src/**` in the
      // include and the server stack restored:
      //
      //   statements  47.01%   (54,587 / 116,108)
      //   branches    37.13%   (22,084 / 59,467)
      //   functions   43.03%   ( 7,666 / 17,815)
      //   lines       48.40%   (51,505 / 106,411)
      //
      // The earlier figures - 35.66 / 27.31 / 36.21 / 37.04 - were measured
      // before the recovery and without shared-contracts in the denominator, so
      // they were not comparable. The recovery RAISED them: the restored server
      // is 140 files of covered TypeScript that the old measurement did not
      // have in it at all.
      thresholds: {
        statements: 47,
        branches: 37,
        functions: 43,
        lines: 48,
      },
    },
  },
  resolve: {
    alias: [
      {
        find: '@shared/contracts',
        replacement: path.resolve(__dirname, '../packages/shared-contracts/src/index.ts'),
      },
      {
        find: /^@engine\/foundation\/(PlayController|Engine|GameLoop|CorridorOrchestrator|EngineBootstrapCore|EngineBootstrapper|EngineRuntimeApi|EngineTypes)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/$1.ts'),
      },
      {
        find: /^@engine\/foundation\/state\/(StateManager|hydrateStateManager|FlightRecorder)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/state/$1.ts'),
      },
      {
        find: /^@engine\/foundation\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/0-foundation/foundation/$1'),
      },
      {
        find: /^@engine\/core\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/1-kernel/core/$1'),
      },
      {
        find: /^@engine\/gameplay\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/gameplay/$1'),
      },
      {
        find: /^@engine\/render\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/render/$1'),
      },
      {
        find: /^@engine\/camera\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/camera/$1'),
      },
      {
        find: /^@engine\/network\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/3-network/network/$1'),
      },
      {
        find: /^@engine\/runtime\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/$1'),
      },
      {
        find: /^@engine\/ui\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/ui/$1'),
      },
      {
        find: /^@engine\/0-foundation\/foundation\/(PlayController|Engine|GameLoop|CorridorOrchestrator|EngineBootstrapCore|EngineBootstrapper|EngineRuntimeApi|EngineTypes)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/$1.ts'),
      },
      {
        find: /^@engine\/0-foundation\/foundation\/state\/(StateManager|hydrateStateManager|FlightRecorder)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/state/$1.ts'),
      },
      {
        find: /^@engine\/0-foundation\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/0-foundation/$1'),
      },
      {
        find: /^@engine\/1-kernel\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/1-kernel/$1'),
      },
      {
        find: /^@engine\/2-systems\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/$1'),
      },
      {
        find: /^@engine\/3-network\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/3-network/$1'),
      },
      {
        find: /^@engine\/4-runtime\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/$1'),
      },
      {
        find: /^@engine\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/$1'),
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/foundation\/(PlayController|Engine|GameLoop|CorridorOrchestrator|EngineBootstrapCore|EngineBootstrapper|EngineRuntimeApi|EngineTypes)(?:\.ts)?$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/$1.ts'),
      },
      {
        // COMPLETE, not a three-name whitelist. It used to name only
        // `StateManager|hydrateStateManager|FlightRecorder`, so
        // `foundation/state/engineInitialState` fell through to the general
        // `foundation/*` rule immediately below and resolved into
        // 0-foundation, where it has never existed. The suite could not load and
        // no compiler said so, because `test/` is in no tsconfig.
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/foundation\/state\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/state') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/foundation\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/0-foundation/foundation/$1'),
      },
      {
        // `EntityRenderer` is the one file that moved OUT of the kernel, so the
        // general `core/*` rule below sends it to 1-kernel/core where it is not
        // — 1-kernel/core/public-api.ts states that in as many words. It has to
        // sit ABOVE that rule: Vite takes the first match and does not
        // reconsider it.
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/core\/EntityRenderer$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/render/EntityRenderer'),
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/core\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/1-kernel/core') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/render\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/render') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/gameplay\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/gameplay') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/runtime\/bootstrap\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/bootstrap') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/runtime\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime') + '/$1',
      },
      {
        // Also not where `ui/*` generally lands. `OGUITheme` is a render concern
        // and lives under 2-systems/render/ui; 4-runtime/ui has no such file, so
        // the general rule below produced an unresolvable path. Must precede it.
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/ui\/OGUITheme$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/render/ui/OGUITheme'),
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/ui\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/ui/$1'),
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/diagnostics\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/diagnostics') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/audit\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/audit') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/debug\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/debug') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/camera\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/camera') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/testing\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/testing') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/reflection\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/0-foundation/reflection') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/network\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/3-network/network') + '/$1',
      },
      {
        // `0-foundation/foundation` holds only EngineGlobals, EventBus, index,
        // TeardownRegistry, TerrainHeightProvider, Utils. `Engine.ts` is NOT
        // there — it moved to 4-runtime/runtime/foundation — so the
        // `0-foundation/*` rule mapped it to a file that does not exist.
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/0-foundation\/foundation\/Engine$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/Engine'),
      },
      {
        // `kernel/*` was `SystemRegistry` only; everything else under it
        // (SimulationKernel, HealthStorage, ...) had no rule at all.
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/kernel\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/1-kernel/kernel') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/kernel\/SystemRegistry$/,
        replacement: path.resolve(__dirname, '../client/src/1-kernel/kernel/SystemRegistry'),
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/editor\/tools\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/editor/tools') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/editor\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/editor') + '/$1',
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/tests\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/tests') + '/$1',
      },
      {
        // The barrel. No rule matched `client/src/engine/index` at all, because
        // every `engine/…` rule above demands a subdirectory segment. LAST, so
        // it cannot shadow any of them.
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine$/,
        replacement: path.resolve(__dirname, '../client/src/index'),
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/index$/,
        replacement: path.resolve(__dirname, '../client/src/index'),
      },
      {
        find: /^@engine\/render\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/render') + '/$1',
      },
      {
        find: /^@engine\/gameplay\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/2-systems/gameplay') + '/$1',
      },
      {
        find: /^@engine\/runtime\/bootstrap\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/bootstrap') + '/$1',
      },
      {
        find: /^@engine\/runtime\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime') + '/$1',
      },
      {
        find: /^@engine\/ui\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/ui') + '/$1',
      },
      {
        find: /^@engine\/core\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/1-kernel/core') + '/$1',
      },
      {
        find: /^@engine\/foundation\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/0-foundation/foundation') + '/$1',
      },
      {
        find: /^@engine\/diagnostics\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/diagnostics') + '/$1',
      },
      {
        find: /^@engine\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src') + '/$1',
      },
      {
        find: '@engine',
        replacement: path.resolve(__dirname, '../client/src'),
      },
      {
        find: '@engine',
        replacement: path.resolve(__dirname, '../client/src'),
      },
    ],
  },
})

