/**
 * The batch path must be REACHABLE, not merely written.
 *
 * WHAT HAPPENED
 * -------------
 * `batchRegisterStaticColliders` was implemented, the world builder called it —
 * through a cast, because `LevelBuilderContext` did not declare the field — and
 * it never ran. Not once. The cast compiled, `collisionAuthority` was
 * permanently `undefined`, and the builder silently took its fallback branch and
 * created three thousand ECS entities, which is exactly the 95–99 % loading phase
 * the work was for.
 *
 * Nothing threw. Nothing logged. The build finished and produced a playable map.
 *
 * THAT IS THE CLASS OF BUG THIS FILE EXISTS FOR. A dependency reached through a
 * cast is a dependency the compiler cannot see, so "it compiles" carries no
 * information at all, and the only protection is knowing that an optional field
 * was never wired.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

const LEVEL_BUILDER_CONTEXT =
  '../../client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorLevelBuilders.ts';
const COORDINATOR =
  '../../client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts';
const WORLD_BUILDER =
  '../../client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts';
const COLLISION_AUTHORITY =
  '../../client/src/3-network/network/CollisionAuthoritySystem.ts';

describe('The static-collider batch path is reachable', () => {
  it('declares collisionAuthority on the builder context', () => {
    const source = read(LEVEL_BUILDER_CONTEXT);
    // Declared, not reached through a cast. This is the line whose absence made
    // the whole feature a no-op.
    expect(source).toMatch(/collisionAuthority\?\s*:\s*CollisionAuthoritySystem/);
  });

  it('the coordinator actually passes it', () => {
    const source = read(COORDINATOR);
    const context = source.slice(
      source.indexOf('getLevelBuilderContext'),
      source.indexOf('getLevelBuilderContext') + 800,
    );
    expect(context.length).toBeGreaterThan(0);
    // A declared-but-unpassed field is the SAME bug one layer up: the type is
    // right, the value is always undefined, and nothing says so.
    expect(context).toMatch(/collisionAuthority:\s*this\.collisionAuthoritySystem/);
  });

  it('the world builder reads it without a cast', () => {
    const source = read(WORLD_BUILDER);
    const start = source.indexOf('const collisionAuthority');
    expect(start).toBeGreaterThan(-1);
    const line = source.slice(start, source.indexOf('\n', start));
    // `context.collisionAuthority`, not `(context as {...}).collisionAuthority`.
    // A cast cannot fail, which is exactly the property that made the omission
    // invisible for a whole session.
    expect(line).toMatch(/context\.collisionAuthority/);
    expect(line).not.toMatch(/\bas\s*\{/);
  });

  it('warns when it has to fall back to entities', () => {
    const source = read(WORLD_BUILDER);
    // The fallback has to be LOUD. It is the branch that runs when the wiring is
    // wrong, and a silent fallback is the failure mode described above.
    expect(source).toMatch(/No collision authority on the builder context/);
  });
});

describe('The collision authority keeps individual semantics', () => {
  it('still owns one box per blocker, not one per chunk', () => {
    const source = read(COLLISION_AUTHORITY);
    // Slice from the METHOD, not from its first mention.
    //
    // `indexOf('batchRegisterStaticColliders')` finds the string in the doc
    // comment ABOVE the `staticBoxes` field — which appears earlier in the file —
    // and then asserts against the wrong paragraph. That is the failure this
    // version of the test had, and it is worth noting that a source-text test
    // has the same fragility as any other text match: the anchor has to be
    // unique enough to mean something.
    //
    // The return of `batchRegisterStaticColliders` is unique to the method and
    // is the last thing it does, so it anchors the end of the body.
    const end = source.indexOf('return this.staticBoxes.length - start');
    expect(end).toBeGreaterThan(-1);
    const body = source.slice(0, end);
    const start = body.lastIndexOf('batchRegisterStaticColliders');
    const method = body.slice(start, end);

    // The property that separates this from chunk-baking, and the reason it was
    // worth building instead: `findFloorY` asks "the highest box top under my
    // feet". A merged chunk has one top, which turns that question into "the top
    // of the nearest cluster" and silently changes what the player stands on.
    expect(method).toMatch(/staticBoxes\.push/);
    // One push per incoming box — not one per cell, and not a merge.
    expect(method).toMatch(/for \(let i = 0; i < boxes\.length/);
  });

  it('queries through the grid rather than cloning the box list', () => {
    const source = read(COLLISION_AUTHORITY);
    // `getCombinedCollisionBoxes` clones everything it returns. It must not
    // appear in a per-frame path, which is the entire reason the broadphase
    // exists — six calls per frame at three thousand boxes is eighteen thousand
    // allocations before a single test runs.
    const isPositionValid = source.slice(
      source.indexOf('isPositionValid(position'),
      source.indexOf('isPositionValid(position') + 1800,
    );
    expect(isPositionValid).not.toMatch(/getCombinedCollisionBoxes/);
  });
});