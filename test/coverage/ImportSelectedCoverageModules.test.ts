import { describe, expect, it } from 'vitest'

// Two of these four client prefixes pointed into `client/src/engine/`, which no
// longer exists: `audit` is now `4-runtime/audit` and `render/effects` is now
// `2-systems/render/effects`. A glob is a filesystem pattern, so those two
// matched nothing — which is also why the path assertion below had to change:
// it was rejecting `client/src/0-foundation/reflection/Decorators.ts`, a file
// that was always meant to be in this set, purely because the regex still
// spelled the old directory.
const selectedModules = import.meta.glob([
  '../../client/src/4-runtime/audit/**/*.ts',
  '../../client/src/0-foundation/reflection/**/*.ts',
  '../../client/src/4-runtime/ui/2d/**/*.ts',
  '../../client/src/2-systems/render/effects/**/*.ts',
  '../../server/src/actor/**/*.ts',
  '../../server/src/session/**/*.ts',
  '../../server/src/system/**/*.ts',
  '../../server/src/world/**/*.ts',
], { eager: true }) as Record<string, unknown>

describe('selected source coverage targets', () => {
  it('imports selected engine and server coverage modules for reported low coverage areas', () => {
    const paths = Object.keys(selectedModules)
    expect(paths.length, 'a glob path is stale again').toBeGreaterThan(30)

    for (const [path, module] of Object.entries(selectedModules)) {
      expect(module, `${path} resolved to undefined`).toBeDefined()
      expect(path).toMatch(/(client\/src\/(0-foundation|4-runtime|2-systems)|server\/src\/(actor|session|system|world))/)
    }
  })
})


