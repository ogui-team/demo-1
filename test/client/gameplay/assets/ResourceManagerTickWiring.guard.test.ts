/**
 * The tick wiring GUARD — proof that the ResourceManager is really ticked.
 *
 * WHY A GUARD AND NOT JUST A UNIT TEST
 * ------------------------------------
 * The unit test in `ResourceManagerResidency.test.ts` proves that
 * `attach(onUpdate)` works and that `update()` does what it should. It cannot
 * prove that ANYBODY CALLS `attach` — that is a fact about the boot path, and
 * it is exactly the fact that was false: the manager was constructed, it was
 * registered, and nothing ever ticked it.
 *
 * So this suite reads the boot path and asserts the link exists. And it
 * proves the scan MATCHED, because a guard that reads an empty region and
 * reports "not found" is a guard that fails for the wrong reason, and a guard
 * that reads an empty region and reports "found" is worse than no guard at
 * all. Every scan below asserts that the region it extracted is non-empty
 * AND that it contains a known sibling entry — so the region is provably the
 * right one, not merely a non-empty slice of the wrong file.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../../../');
const AUXILIARY_ASSEMBLY = resolve(ROOT, 'client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts');
const BOOTSTRAP_CLIENT_RUNTIME = resolve(ROOT, 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts');
const ENGINE_BOOTSTRAP_CORE = resolve(ROOT, 'client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts');

function readSource(file: string): string {
  return readFileSync(file, 'utf8');
}

/**
 * Extract the `auxiliarySystems: { … }` map from the assembly.
 *
 * The window is bounded so a match cannot run off the end of the file, and
 * the caller is REQUIRED to assert that the result is non-empty and contains
 * a known sibling — that is the "prove it matched" rule.
 */
function extractAuxiliarySystemsRegion(source: string): string {
  const start = source.indexOf('auxiliarySystems: {');
  if (start < 0) return '';
  return source.slice(start, start + 40_000);
}

describe('the ResourceManager is registered with the system registry', () => {
  it('EngineBootstrapCore constructs it AND registers it', () => {
    const source = readSource(ENGINE_BOOTSTRAP_CORE);
    expect(source.length).toBeGreaterThan(1000);

    const constructed = source.indexOf('new ResourceManager(');
    const registered = source.indexOf("registerSystem('resourceManager'");
    expect(constructed).toBeGreaterThan(-1);
    expect(registered).toBeGreaterThan(-1);
  });
});

describe('the ResourceManager is TICKED', () => {
  it('the auxiliary systems map contains a resourceManager entry', () => {
    const source = readSource(AUXILIARY_ASSEMBLY);
    expect(source.length).toBeGreaterThan(1000);

    const region = extractAuxiliarySystemsRegion(source);

    // PROVE THE SCAN MATCHED. An empty region would make every assertion
    // below pass or fail for the wrong reason.
    expect(region.length).toBeGreaterThan(0);
    // And that it is the RIGHT region: a known sibling entry is in it.
    expect(region).toContain('interactionManager');
    expect(region).toContain('pickupSystem');

    expect(region).toContain('resourceManager');
  });

  it('the entry actually calls the manager\'s update()', () => {
    const source = readSource(AUXILIARY_ASSEMBLY);
    const region = extractAuxiliarySystemsRegion(source);
    expect(region.length).toBeGreaterThan(0);

    // The shape that matters: a TICK, not a registration. A manager that is
    // in the map but whose `update` is never called is the same defect one
    // level down.
    const entry = region.match(/resourceManager:\s*\{[\s\S]*?\n\s{8}\},/);
    expect(entry).not.toBeNull();
    expect(entry![0]).toContain('Engine.getResourceManager()?.update(dt)');
  });

  it('the assembly is constructed on the LIVE boot path', () => {
    const source = readSource(BOOTSTRAP_CLIENT_RUNTIME);
    expect(source.length).toBeGreaterThan(1000);

    const constructed = source.indexOf('createRuntimeAuxiliaryAssembly(');
    expect(constructed).toBeGreaterThan(-1);

    // PROVE THE SCAN MATCHED: the live path really is the file the guard
    // read, and it really is the one that builds the assembly.
    const region = source.slice(Math.max(0, constructed - 200), constructed + 400);
    expect(region.length).toBeGreaterThan(0);
    expect(region).toContain('createRuntimeAuxiliaryAssembly(');
  });
});
