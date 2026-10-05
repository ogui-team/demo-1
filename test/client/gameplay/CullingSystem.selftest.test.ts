/**
 * Runs `CullingSystem.selftest` under vitest.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `CullingSystem.selftest.ts` is a boot-path instrument: `bootstrapClientRuntime`
 * calls it on every dev boot and prints the result next to three sibling suites. It
 * is NOT wired into the test runner, which means every case in it can be wrong and
 * the suite stays green — the exact failure `AGENTS.md` §3 records in
 * `PlayerIdAuthority.test.ts`, where a passing test asserted nothing about anything
 * that could change.
 *
 * That matters more than usual here, because the self-test's cases were rewritten
 * when `CullingSystem` stopped owning `frustumCulled`. A self-test that guards a
 * removed capability is not a harmless leftover: it either fails forever (so people
 * delete it) or is quietly narrowed until it asserts nothing. Running it here means
 * the assertions are verified on every run instead of only being visible to whoever
 * happened to open a browser.
 *
 * The suite returns a result object and never throws — deliberately, so that a
 * failure surfaces as a failed assertion with the case names rather than a stack
 * trace. This test asserts on every case individually, because "the summary said
 * 11/12" does not tell you WHICH one, and a self-test that cannot name its own
 * failure is a self-test nobody trusts.
 */
import { describe, expect, it } from 'vitest';
import { runCullingSystemSelfTest } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem.selftest';

const result = runCullingSystemSelfTest();

const byName = new Map(result.cases.map((entry) => [entry.name, entry]));

describe('CullingSystem.selftest', () => {
  it('runs to completion without throwing', () => {
    expect(result.cases.length).toBeGreaterThan(0);
    const threw = byName.get('selftest: runs to completion without throwing');
    // A thrown self-test reports itself as a failing case rather than propagating,
    // so this is the case that proves the rest are meaningful.
    if (threw) {
      throw new Error(`CullingSystem self-test threw: ${threw.detail}`);
    }
  });

  it('leaves three.js frustum culling switched on for an adopted mesh', () => {
    // The invariant that replaced the takeover. three.js reads `frustumCulled` in
    // `projectObject` AND in `WebGLShadowMap.renderObject`, where it guards a
    // per-LIGHT frustum test — so clearing it here would silently disable shadow
    // rejection for every adopted mesh in the world.
    const entry = byName.get('ownership: adopting a mesh leaves three.js frustum culling switched on');
    expect(entry, 'the ownership case is missing — a self-test that lost a case is not a narrowed one').toBeDefined();
    expect(entry?.passed, entry?.detail).toBe(true);
  });

  it.each([
    'frustum: a mesh in front of the camera stays visible',
    'frustum: a mesh directly behind the camera is culled',
    'frustum: a mesh outside the horizontal FOV is culled',
    'distance: a mesh past cullMaxDistance is culled even inside the frustum',
    'distance: cullRadius extends the limit by the object radius',
    'distance: an object with no cullMaxDistance is never distance-culled',
    'override: forceHidden wins over an in-frustum, in-range mesh',
    'override: cullCenter replaces the bounding-sphere centre',
    'override: a non-finite cullCenter is ignored, not read as the origin',
  ])('%s', (name) => {
    const entry = byName.get(name);
    expect(entry, `missing case "${name}"`).toBeDefined();
    expect(entry?.passed, entry?.detail).toBe(true);
  });

  it('does not write frustumCulled from setEnabled, unregister or dispose', () => {
    // The three places that used to hand the flag back. All three are now required
    // to leave a flag they never set alone — including on `dispose()`, which runs on
    // every hot reload against the same scene.
    for (const name of [
      'disable: the flag this system does not own is left alone',
      'disable: re-enabling does not touch frustumCulled in either direction',
      'unregister: the flag this system does not own is not "restored"',
      'dispose: teardown does not write frustumCulled',
    ]) {
      const entry = byName.get(name);
      expect(entry, `missing case "${name}"`).toBeDefined();
      expect(entry?.passed, entry?.detail).toBe(true);
    }
  });

  it('still hides a deregistered object only while it is adopted', () => {
    // The remaining part of the old contract that is still true: after
    // deregistration, visibility belongs to three.js again.
    const entry = byName.get('unregister: a deregistered object is no longer touched');
    expect(entry, 'missing case').toBeDefined();
    expect(entry?.passed, entry?.detail).toBe(true);
  });

  it('reports diagnostics that account for every registered entry', () => {
    for (const name of [
      'diagnostics: visible + culled accounts for every registered entry',
      'diagnostics: the last pass actually checked something',
    ]) {
      const entry = byName.get(name);
      expect(entry, `missing case "${name}"`).toBeDefined();
      expect(entry?.passed, entry?.detail).toBe(true);
    }
  });

  it('passes every case', () => {
    const failures = result.cases.filter((entry) => !entry.passed);
    expect(
      failures.map((entry) => `${entry.name} — ${entry.detail}`),
      result.summary,
    ).toEqual([]);
  });
});