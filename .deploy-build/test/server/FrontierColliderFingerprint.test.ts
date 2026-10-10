/**
 * Do the two sides agree RIGHT NOW, in one process?
 *
 * The client's `ERR_COLLIDER_SCHEMA_MISMATCH` compares the SERVER's fingerprint with
 * the geometry its own world builder produced. Two entirely different failures produce
 * that message and they need opposite fixes:
 *
 *   - the builder and the shared table have genuinely drifted apart, in which case a
 *     client restart changes nothing and the code has to be fixed; or
 *   - the running client bundle predates the last change to the collider data, in
 *     which case the sources agree and only the stale bundle is wrong.
 *
 * Reading the error cannot tell them apart, so this asserts the first directly: in one
 * process, the builder's boxes and the shared table must hash identically. If this
 * passes and the browser still errors, the browser is running old code.
 *
 * Server note: the server resolves `@shared/contracts` through `node_modules` →
 * `dist/`, while webpack aliases the client to `src/`. So this file also compares
 * `src` against the built `dist` — the third possibility, a stale build, which is the
 * one `index.ts`'s `reportStaleSharedContracts` guard does NOT cover, because that
 * guard probes a function rather than a hash.
 */

import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  computeGeometryChecksum,
  getAureliaStructureColliderChecksum,
  getAureliaStructureColliders,
} from '../../packages/shared-contracts/src/world/aurelia-structures'

describe('frontier collider fingerprint — the two sides must agree', () => {
  it('hashes the same value the server advertises', () => {
    const colliders = getAureliaStructureColliders()

    expect(colliders.length).toBeGreaterThan(0);
    // This is the value the server puts in its handshake.
    expect(computeGeometryChecksum(colliders)).toBe(getAureliaStructureColliderChecksum())
  })

  it('has a built dist that matches src, or the server and client read different files', () => {
    // `packages/shared-contracts/src/world/aurelia-structures.ts` and its built
    // `dist/…/aurelia-structures.js` are two copies of the same geometry, and the two
    // runtimes read DIFFERENT ones: the server goes through node_modules → dist, the
    // client through the webpack alias → src. A src edit that was never built is
    // therefore invisible to `npm run type-check` and to every client-side test, and
    // surfaces only in the browser as a checksum mismatch.
    const repoRoot = path.resolve(__dirname, '../..');
    const srcFile = path.join(repoRoot, 'packages/shared-contracts/src/world/aurelia-structures.ts');
    const distFile = path.join(
      repoRoot,
      'packages/shared-contracts/dist/world/aurelia-structures.js',
    );

    expect(fs.existsSync(srcFile), 'shared-contracts src missing').toBe(true);
    expect(
      fs.existsSync(distFile),
      'packages/shared-contracts is not built — run `npm run dev:contracts`',
    ).toBe(true);

    const srcMtime = fs.statSync(srcFile).mtimeMs;
    const distMtime = fs.statSync(distFile).mtimeMs;

    // Not a hash comparison — an mtime one. Rebuilding is always safe; the failure
    // this catches is the reverse, a source edited after the last build.
    expect(
      distMtime,
      'dist is OLDER than src: the server is running collider data the client cannot see. '
        + 'Run `npm run dev:contracts` and restart the server.',
    ).toBeGreaterThanOrEqual(srcMtime)
  })
})
