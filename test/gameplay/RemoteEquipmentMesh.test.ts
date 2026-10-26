// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * The remote equipment mesh is REACHABLE, and it does not leak.
 *
 * WHAT THIS IS FOR
 * ----------------
 * The server has been sending `equipment: string[]` and `activeWeaponId` on
 * every player snapshot since the character sheet landed, and
 * `MultiplayerClient` has been reading it for `inventory_state_sync` for
 * equally long. None of it reached a remote avatar: `createAvatarGroup` built
 * six body parts and a hitbox, `AvatarRig` had no weapon slot at all, and the
 * only weapon rendering in the codebase was `WeaponPresentationSystem`'s local
 * first-person view model. A partner who swapped weapons looked identical
 * before and after, and no test said so, because every other stage in the
 * multiplayer scorecard checks whether DATA arrives — never whether anything
 * is drawn from it.
 *
 * That gap is the whole reason this file exists. `m17`, `m18` and `m20` all
 * pass and none of them would notice if `setAvatarEquippedItem` were never
 * called: the data is on the wire, the binding has an instance to write into,
 * and the mesh can still be dead code.
 *
 * WHY SOURCE TEXT AND NOT A RENDERED ASSERTION
 * ---------------------------------------------
 * Two of the three properties here are about wiring BETWEEN files — that the
 * snapshot path calls the mesh path, and that the coordinator binds before it
 * applies — and the third is about a shared GPU resource surviving teardown.
 * All three are observable in the source and none of them needs a WebGL
 * context, a server, or two browsers, which is what makes them worth a
 * millisecond test instead of the multi-minute `scorecard:multiplayer`.
 *
 * THE ANCHOR FRAGILITY IS REAL AND DOCUMENTED
 * -------------------------------------------
 * `StaticColliderBatch.test.ts` already recorded the failure mode this file has
 * to avoid: `source.indexOf('someMethodName')` matches the name inside a DOC
 * COMMENT above the declaration, and the assertion then runs against the wrong
 * paragraph. Every slice below therefore anchors on a construct unique to the
 * BODY of the thing it means to test, and the ones that need a method body
 * locate the body and slice to a terminator that belongs to that body.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Read a source file by repository-relative path.
 *
 * `fileURLToPath` AND `readFileSync` together, rather than `readFile(new
 * URL(...))`, because vitest runs in `happy-dom` and hands the test an
 * `import.meta.url` that is not a `file:` URL — the `readFile(URL)` overload
 * rejects it with "The URL must be of scheme file". `InputPriority.test.ts`
 * documents the same reason independently.
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

const AVATAR_BUILDER = '../../client/src/2-systems/gameplay/game/AvatarBuilder.ts';
const PLAYER_MODEL_SYSTEM = '../../client/src/2-systems/gameplay/game/PlayerModelSystem.ts';
const REPLICATED_STATE = '../../client/src/2-systems/gameplay/game/ReplicatedPlayerState.ts';
const COORDINATOR = '../../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts';

/**
 * Strip comments so an assertion can only match CODE.
 *
 * The failure this exists for is concrete: `InputPriority.test.ts` asserts
 * `expect(body).not.toMatch(/getActiveAbilityId/)` over a source window, and
 * the window contains a comment that NAMES the removed API in order to explain
 * what it replaced. The code was correct; the test failed on the prose
 * describing it. Deleting good documentation to satisfy a regex is the wrong
 * trade, so the regex gets the code only.
 *
 * Block comments first, then line comments, and every replacement is a
 * space rather than an empty string so line numbers are preserved for the
 * `startLine` assertions below.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (line) => line.replace(/./g, ' '));

/** The body of a method, sliced from its signature to the brace that closes it. */
const methodBody = (source: string, signature: string): string => {
  const start = source.indexOf(signature);
  expect(start, `method not found: ${signature}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces after ${signature}`);
};

describe('A remote avatar shows what the server says it is holding', () => {
  it('the snapshot path actually reaches the mesh builder', () => {
    const source = stripComments(read(PLAYER_MODEL_SYSTEM));
    const body = methodBody(source, 'syncFromPayload(');

    // Both branches, not just the spawn branch. An equipment change on a player
    // that is ALREADY on screen is the interesting case — the spawn path alone
    // would make a first-snapshot-only implementation look complete.
    const calls = body.match(/syncEquipmentMesh\(/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('the mesh is rebuilt only when the item actually changed', () => {
    const source = stripComments(read(PLAYER_MODEL_SYSTEM));
    const body = methodBody(source, 'private syncEquipmentMesh(');

    // The server re-sends the whole `equipment` array on every full snapshot.
    // Without a change guard this constructs and discards a mesh at snapshot
    // rate for an unchanged weapon, which is the allocation the hot-path rule
    // exists to forbid — and it is invisible to every functional test.
    expect(body).toMatch(/if \(visibleItemId === record\.renderedEquipmentId\) return;/);
    // And the guard must be written back, or every call rebuilds.
    expect(body).toMatch(/record\.renderedEquipmentId = visibleItemId;/);
  });

  it('the item hangs off the right arm, not the avatar root', () => {
    const source = stripComments(read(AVATAR_BUILDER));
    const body = methodBody(source, 'export function setAvatarEquippedItem(');

    // This is the property that makes it look held rather than floating. The
    // procedural walk, crouch and airborne poses rotate the arm meshes in
    // place, so anything parented to the root would hang motionless beside a
    // swinging arm — correct in a still screenshot, wrong in motion.
    expect(body).toMatch(/const rightArm = rig\.rightArm;/);
    expect(body).toMatch(/rightArm\.add\(anchor\);/);
    // NOT parented to the group root.
    expect(body).not.toMatch(/group\.add\(anchor\)/);
  });

  it('a rebuild detaches the old item instead of stacking items', () => {
    const source = stripComments(read(AVATAR_BUILDER));
    const body = methodBody(source, 'export function setAvatarEquippedItem(');

    // Three swaps and three live anchors would be three weapons on one arm, and
    // the cheapest test in this file is the one that would have caught it.
    expect(body).toMatch(/rightArm\.remove\(previousAnchor\)/);
  });

  it('teardown does not destroy the shared weapon geometry or material', () => {
    const source = stripComments(read(AVATAR_BUILDER));
    const anchorBody = methodBody(source, 'function createEquipmentAnchor(');

    // The mesh marks itself `sharedEquipment`, because the geometry and the
    // material are cached and reused by EVERY avatar in the scene. `dispose` on
    // a cached THREE material is permanent for the session: the cache still
    // hands the dead material to the next player, who renders an invisible
    // weapon with no error anywhere. So one player leaving the relevance radius
    // would blank every other player's weapon.
    //
    // Every branch that actually draws equipment has to carry the mark. The
    // class-coloured schematic fallback that used to be a third branch was
    // removed (it read as a floating violet brick); its `mesh.` literal was the
    // only thing this assertion used to find, so it is checked per branch now
    // rather than by one shape-specific spelling.
    expect(anchorBody).toMatch(/stick\.userData\.sharedEquipment = true;/);
    expect(anchorBody).toMatch(/flame\.userData\.sharedEquipment = true;/);
    expect(anchorBody).toMatch(/object\.userData\.sharedEquipment = true;/);
    expect(methodBody(source, 'export function disposeAvatarGroup('))
      .toMatch(/if \(obj\.userData\.sharedEquipment\) return;/);
  });

  it('an empty or absent loadout removes the item rather than inventing one', () => {
    const source = stripComments(read(REPLICATED_STATE));
    const body = methodBody(source, 'getVisibleItemId(');

    // The server falls back to the literal `'pistol'` when it knows no active
    // weapon. Reproducing that fallback here would put a mesh in a remote
    // player's hands that the server never said they had — and the scorecard
    // would still pass, because the array on the wire is genuinely empty.
    expect(body).toMatch(/if \(this\._activeWeaponIdReceived\) return this\._activeWeaponId;/);
    expect(body).not.toMatch(/'pistol'/);
  });

  it('the coordinator binds the remote mirrors BEFORE it applies the snapshot', () => {
    const source = stripComments(read(COORDINATOR));
    const handler = methodBody(source, "this.onMpClient('authoritative_snapshot'");

    // Order is load-bearing and silent when wrong. `ReplicationSystem
    // .applySnapshot` returns early when `bindings.get(entityId)` is undefined,
    // and a snapshot is not replayed — so applying first would drop the first
    // tick's authoritative payload on the floor and leave every remote player
    // one tick stale until the next arrival, with nothing logged.
    const models = handler.indexOf('this.playerModelSystem.syncFromPayload(');
    const binds = handler.indexOf('this.playerModelSystem.syncRemotePlayerBindings(');
    const applies = handler.indexOf('this.networkSyncSystem.applyAuthoritativeSnapshot(');

    expect(models).toBeGreaterThan(-1);
    expect(binds).toBeGreaterThan(-1);
    expect(applies).toBeGreaterThan(-1);
    expect(binds).toBeGreaterThan(models);
    expect(applies).toBeGreaterThan(binds);
  });
});
