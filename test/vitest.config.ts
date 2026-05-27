import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'happy-dom',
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
        find: /^(?:\/|(?:\.\.\/)+)?client\/src\/engine\/foundation\/(.*)$/,
        replacement: path.resolve(__dirname, '../client/src/0-foundation/foundation') + '/$1',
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

