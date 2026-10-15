/**
 * MOB-002 — the roster draws the models that exist, and says so when one
 * does not.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * The spawner table was NOT instantiating test placeholders by accident — the
 * seam was simply never populated. `DummyEnemyVariants` has carried
 * `authoredModel` since the render component was written to forward it, every
 * roster entry left it absent, and the renderer's own docblock called the field
 * "the seam, not a feature in use". So `EntityRenderer` fell to
 * `createDummyPrefabObject` for all 18 mobs: a coloured box with a role tell.
 * The 60 `model_enemy_*` templates the tropical bundle ships were registered,
 * resolvable, and referenced by nothing.
 *
 * THE SHAPE this guards against is the one in §3 of the doctrine: a correct
 * answer to a question nobody asked. The `authoredModel` path was right,
 * complete, and unused, and nothing anywhere said a word about it — no error, no
 * warning, no type complaint. A field with no reader is indistinguishable from a
 * feature nobody wanted.
 *
 * What is asserted here, over the REAL registry and the REAL cache:
 *   1. every roster entry names a key that RESOLVES to a real template;
 *   2. the resolution is the one the renderer performs, not a re-implementation;
 *   3. no two entries share a key — the roster is not one model 18 times;
 *   4. a key that does not resolve returns null rather than a substituted mob,
 *      which is the property that keeps a typo visible.
 */
import { describe, expect, it } from 'vitest';
import { DUMMY_ENEMY_VARIANTS } from '../../../client/src/2-systems/gameplay/systems/spawning/DummyEnemyVariants';
import { registerBuiltinModelAssets } from '../../../client/src/assets/models';
import { createBestAvailableInstance } from '../../../client/src/2-systems/gameplay/systems/assets/GltfModelCache';

describe('MOB-002 — the mob roster uses the models that exist', () => {
  it('points every roster entry at a resolved model key', () => {
    registerBuiltinModelAssets();

    const unresolved = Object.entries(DUMMY_ENEMY_VARIANTS)
      .filter(([, variant]) => {
        const key = variant.authoredModel;
        if (key === undefined) return true; // no entry is allowed to be bare now
        return createBestAvailableInstance(key) === null;
      })
      .map(([id, variant]) => `${id}: ${variant.authoredModel ?? '(absent)'}`);

    // Reported per entry, because "18 mobs have no art" is not actionable and
    // `decay-husk: model_enemy_ash_zombie` is.
    expect(unresolved).toEqual([]);
  });

  it('resolves each one through the SAME call the renderer makes', () => {
    // The point of going through `createBestAvailableInstance` rather than a
    // registry peek: the renderer's dummyPrefab branch calls this one, so the
    // test measures the answer the game will get, not a second opinion about
    // what the answer should be.
    registerBuiltinModelAssets();
    const decayHusk = DUMMY_ENEMY_VARIANTS['decay-husk'];
    expect(decayHusk.authoredModel).toBe('model_enemy_ash_zombie');

    const instance = createBestAvailableInstance(decayHusk.authoredModel!);
    expect(instance).not.toBeNull();

    let meshes = 0;
    instance!.traverse((object) => {
      if ((object as { isMesh?: boolean }).isMesh) meshes += 1;
    });
    // A template that resolves to an empty group is a second kind of missing
    // art: the slot is filled and nothing is in it.
    expect(meshes).toBeGreaterThan(0);
  });

  it('gives the roster no duplicate art', () => {
    // A shared key would mean the 18-member roster reads as a palette swap,
    // which is the placeholder problem with extra steps — distinct silhouettes
    // at a distance are what the variant table's own docblock asks for.
    const keys = Object.values(DUMMY_ENEMY_VARIANTS).map((variant) => variant.authoredModel);
    const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
    expect(duplicates).toEqual([]);
  });

  it('reports an unresolved key as null rather than substituting a mob', () => {
    // The fallback contract, from the caller's side. `createBestAvailableInstance`
    // returning null for an unknown key is what makes a typo in `authoredModel`
    // visible: the renderer takes its procedural branch, instead of quietly
    // drawing whatever else the registry happens to hold.
    registerBuiltinModelAssets();
    expect(createBestAvailableInstance('model_enemy_not_a_real_mob')).toBeNull();
  });
});
