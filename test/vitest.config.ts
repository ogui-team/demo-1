import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'happy-dom',
    setupFiles: [path.resolve(__dirname, 'setup/engine-globals.ts')],
    include: ['test/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      all: true,
      include: ['client/src/**/*.ts', 'server/src/**/*.ts', 'shared/**/*.ts'],
      exclude: ['**/node_modules/**', '**/test/**', '**/*.d.ts'],
      reporter: ['text', 'lcov', 'html'],
      statements: 95,
      branches: 95,
      functions: 95,
      lines: 95,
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
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/foundation\/state\/(StateManager|hydrateStateManager|FlightRecorder)(?:\.ts)?$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/runtime/foundation/state/$1.ts'),
      },
      {
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/foundation\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/0-foundation/foundation/$1'),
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
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/ui\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/4-runtime/ui') + '/$1',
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
        find: '@shared/contracts',
        replacement: path.resolve(__dirname, '../packages/shared-contracts/src/index.ts'),
      },
    ],
  },
})

