/**
 * The server pack is presented ONCE per frame, from one site.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * The presenter was invoked twice every frame. `bootstrapClientRuntime`
 * registered a `frontierPack` aux system that called
 * `frontierPackPresenter.present(camera, now, views)`, and the director it was
 * next to called the same method on the same instance from inside its own
 * `update()` (`presentServerPack`, `AureliaFrontierRuntimeDirector.ts`). The
 * aux entry was not a redundancy either: it was ungated, so it ran in modes
 * where the director stood down, and the two calls sat in the same frame with
 * the same timestamp.
 *
 * A duplicate presentation is not a no-op and not an error. Every per-mob
 * visual write happens twice — the interpolator re-sampled for the identical
 * clock, the poses re-applied to the same meshes, the damage tint re-written,
 * the health bars re-staged. Measured on the real presenter at 64 mobs: 0.16 ms
 * a frame once, 0.27 ms twice, and the cost scales with the server's pack
 * population rather than being a constant, so it is not the kind of waste that
 * stays cheap as the world fills up.
 *
 * WHY A SOURCE SCAN
 * -----------------
 * The director's constructor takes a world runtime, a health system, a mode
 * system and the enemy system — driving the real `update()` here means building
 * a runtime. The invariant is a WIRING fact (who calls what, and how many
 * times), which is exactly what the existing `InteractionWiring.guard.test.ts`
 * asserts against the live bootstrap. The scan is written so it cannot match
 * nothing: `read` throws when the literal moves, and both directions are
 * asserted, so losing EITHER site fails.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../../');
const BOOTSTRAP = resolve(ROOT, 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts');
const DIRECTOR = resolve(ROOT, 'client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts');

function read(path: string): string {
  const text = readFileSync(path, 'utf8');
  // Case-insensitive on purpose: the symbol is `FrontierPackPresenter` at the
  // class and `frontierPackPresenter` at the variable, and a scan that only
  // recognises one spelling of its own subject is a scan that can match nothing.
  if (!/[Pp]ackPresenter|serverPack|serverMobile/.test(text)) {
    throw new Error(`${path} no longer mentions the pack presenter — this guard is not testing anything`);
  }
  return text;
}

function countOccurrences(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length;
}

describe('the pack presenter is presented from exactly one site per frame', () => {
  const bootstrap = read(BOOTSTRAP);
  const director = read(DIRECTOR);

  it('bootstrap does not present the pack a second time', () => {
    // The removed `frontierPack` aux entry. Re-adding it fails here.
    expect(
      countOccurrences(bootstrap, /frontierPackPresenter\.present\(/g),
      'bootstrapClientRuntime presents the pack directly — the director already does, so this is a second presentation every frame',
    ).toBe(0);
  });

  it('the director still presents it, once', () => {
    // The call that stays. Deleting it fails here, and the file is still what
    // the scan looked at because `read` throws on a renamed symbol.
    const sites = countOccurrences(director, /presenter\.present\(/g);
    expect(
      sites,
      `the director has ${sites} presentation sites — there must be exactly one so the pack is written once per frame`,
    ).toBe(1);
  });

  it('bootstrap still wires the presenter to the director', () => {
    // The scan above is only honest if the wiring exists; without
    // `setPackPresenter` the director's one call would present nothing.
    expect(/aureliaFrontierDirector\.setPackPresenter\(/.test(bootstrap)).toBe(true);
  });
});
