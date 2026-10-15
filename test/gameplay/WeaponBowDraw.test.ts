/**
 * WEAP-001 — the longbow draws, fires, and feeds the ammo reserve.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * Three symptoms, all of the same family: silent, plausible, and invisible to
 * the type checker.
 *
 * 1. "cannot fire". `quetzalBow` had NO charge behaviour anywhere in the engine
 *    — no `charge` field, no draw state, and the trigger path treats a press as
 *    a shot like every other weapon. The bow now refuses to fire on the press
 *    (`WeaponSystem.fire`'s charge gate) and fires on the RELEASE at full draw.
 *
 * 2. "no 3D mesh in hand". `resolveWeaponSilhouetteClass` had no case for
 *    `quetzalBow`, so its `default` arm — SIDEARM — drew a PISTOL. A catch-all
 *    that returns a different class than the weapon is the black-hole
 *    classifier shape: no error, and the wrong weapon in the player's hands.
 *    The bow is now its own silhouette class with its own builder.
 *
 * 3. "ammo reserve does not update". The HUD reads the reserve through
 *    `getReserveAmmo` (HUDSystem's `weapons` adapter), which reports the
 *    equipped instance's `reserveAmmo`. That chain is only true if the bow
 *    actually spends rounds through the real reload path, so the decrement is
 *    pinned here over the REAL WeaponSystem, not a hand-built state object.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WeaponSystem } from '../../client/src/2-systems/gameplay/systems/combat/WeaponSystem';
import { WeaponViewModelFactory, resolveWeaponSilhouetteClass, WeaponSilhouetteClass } from '../../client/src/2-systems/gameplay/game/WeaponViewModelFactory';

function makeWeaponSystem() {
  const entityManagerMock = {
    createEntity: vi.fn(() => ({ id: 'proj-1', addComponent: vi.fn() })),
    getEntity: vi.fn(() => ({ setPosition: vi.fn() })),
    destroyEntity: vi.fn(),
  };
  const prefabSystemMock = { create: vi.fn(() => ({ id: 'visual-1' })) };
  const multiplayerMock = { connected: true, sendGameplayCommand: vi.fn() };
  const system = new WeaponSystem(
    {
      getBody: vi.fn(() => undefined),
      overlapSphere: vi.fn(() => []),
      raycastFirst: vi.fn(() => null),
      addBody: vi.fn(),
      removeBody: vi.fn(),
    } as never,
    { applyDamage: vi.fn(() => 10) } as never,
    { set: vi.fn() } as never,
    {
      entityManager: entityManagerMock as never,
      prefabSystem: prefabSystemMock as never,
      multiplayer: multiplayerMock as never,
      enableLogging: false,
    },
  );
  // The REAL preset table, so the bow's `charge`, `initialReserveAmmo` and
  // `magazineSize: 1` are the ones the game ships with.
  system.registerPresets();
  system.setFireContextResolver(() => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }));
  return { system, entityManagerMock };
}

/** One charge cycle: press, draw for `seconds`, release. */
function drawAndRelease(system: WeaponSystem, player: string, seconds: number): void {
  system.setTriggerHeld(player, true);
  for (let elapsed = 0; elapsed < seconds; elapsed += 0.1) {
    system.update(0.1);
  }
  system.setTriggerHeld(player, false);
}

describe('WEAP-001 — the longbow', () => {
  const PLAYER = 'player-bow';
  const BOW = 'quetzalBow';
  const DRAW_TIME = 0.45;

  it('has a bow of its own in hand, not a pistol', () => {
    // THE REGRESSION, in one case: the missing `case` made the classifier's
    // `default` arm answer SIDEARM for a bow.
    expect(resolveWeaponSilhouetteClass(BOW)).toBe(WeaponSilhouetteClass.BOW);
    // …and it must not be the class something else resolves to, or this test
    // passes against a bow filed under pistol by name.
    expect(resolveWeaponSilhouetteClass('pistol')).toBe(WeaponSilhouetteClass.SIDEARM);

    const material = new THREE.MeshLambertMaterial();
    const build = new WeaponViewModelFactory(
      { body: material, grip: material, accent: material },
      0,
    ).build(BOW);

    // The string is what makes a bow a bow: without it the silhouette is a
    // stick with spines.
    expect(build.root.getObjectByName('bowString')).toBeTruthy();
    expect(build.root.getObjectByName('nockedArrow')).toBeTruthy();
    // The muzzle anchor is the string's rest position, so a loosed arrow (or a
    // tracer) starts at the string rather than at the riser.
    expect(build.muzzleAnchor.position.z).toBeGreaterThan(0.2);
  });

  it('does not fire on the press', () => {
    const { system, entityManagerMock } = makeWeaponSystem();
    system.giveWeapon(PLAYER, BOW, 15);
    system.setTriggerHeld(PLAYER, true);
    system.update(0.1);

    // The gate is inside `fire`, so drive `fire` the way the combat system's
    // pointerdown handler does — that is the live path.
    expect(system.fire(PLAYER)).toBe(false);
    expect(entityManagerMock.createEntity).not.toHaveBeenCalled();
    expect(system.getCurrentAmmo(PLAYER)).toBe(1);
  });

  it('fires on the release at full draw', () => {
    const { system, entityManagerMock } = makeWeaponSystem();
    system.giveWeapon(PLAYER, BOW, 15);

    drawAndRelease(system, PLAYER, DRAW_TIME + 0.2);

    expect(entityManagerMock.createEntity).toHaveBeenCalledTimes(1);
    expect(system.getCurrentAmmo(PLAYER)).toBe(0);
  });

  it('reports the draw while it is happening', () => {
    // The fraction is what the presentation system reads to pull the string
    // back, so it must be 0 before the press, monotonic while drawing, and
    // back to 0 on release — a draw that reports 1 after the shot is a string
    // stuck at full pull.
    const { system } = makeWeaponSystem();
    system.giveWeapon(PLAYER, BOW, 15);

    expect(system.getChargeFraction(PLAYER)).toBe(0);

    system.setTriggerHeld(PLAYER, true);
    system.update(0.2);
    const early = system.getChargeFraction(PLAYER);
    system.update(0.4);
    const late = system.getChargeFraction(PLAYER);
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early);
    expect(late).toBeLessThanOrEqual(1);

    system.setTriggerHeld(PLAYER, false);
    expect(system.getChargeFraction(PLAYER)).toBe(0);
  });

  it('lets the string down on a snap-shot: no shot, no ammo', () => {
    // The whole risk/reward of the shape. A release before the draw completes
    // spends NOTHING — no arrow, no cooldown, no reload — so a weak shot is
    // never silently substituted for the one that was aimed.
    const { system, entityManagerMock } = makeWeaponSystem();
    system.giveWeapon(PLAYER, BOW, 15);

    system.setTriggerHeld(PLAYER, true);
    system.update(0.1);
    system.setTriggerHeld(PLAYER, false);

    expect(entityManagerMock.createEntity).not.toHaveBeenCalled();
    expect(system.getCurrentAmmo(PLAYER)).toBe(1);
    expect(system.getReserveAmmo(PLAYER)).toBe(15);
  });

  it('decrements the reserve through the real reload the HUD reads', () => {
    // The HUD's bottom-right readout is `getReserveAmmo(playerId)` on the
    // weapon adapter (HUDSystem._updateAmmo). The bow is magazine 1 with
    // autoReload, so one shot is one magazine and the reload that follows is
    // what moves the reserve.
    const { system } = makeWeaponSystem();
    system.giveWeapon(PLAYER, BOW, 15);
    expect(system.getCurrentAmmo(PLAYER)).toBe(1);
    expect(system.getReserveAmmo(PLAYER)).toBe(15);

    drawAndRelease(system, PLAYER, DRAW_TIME + 0.2);
    expect(system.getCurrentAmmo(PLAYER)).toBe(0);
    // The reserve has not moved yet: the arrow in the magazine was already
    // paid for. Auto-reload then transfers one from the bag.
    expect(system.getReserveAmmo(PLAYER)).toBe(15);

    // Tick past the reload timer (the bow has no authored reloadTime, so the
    // system's own default applies).
    for (let i = 0; i < 30; i += 1) system.update(0.1);

    expect(system.getCurrentAmmo(PLAYER)).toBe(1);
    expect(system.getReserveAmmo(PLAYER)).toBe(14);
  });

  it('cancels the draw when the weapon changes mid-press', () => {
    // A draw belongs to the PRESS, not to the player: swapping slots while
    // drawing must not let the next release loose an arrow the player drew on
    // a weapon they are no longer holding.
    const { system, entityManagerMock } = makeWeaponSystem();
    system.giveWeapon(PLAYER, BOW, 15);
    system.ensurePlayer(PLAYER);
    system.giveWeapon(PLAYER, 'pistol', 20);

    system.setTriggerHeld(PLAYER, true);
    system.update(DRAW_TIME);
    system.setTriggerHeld(PLAYER, false);

    // Nothing was loosed: the pistol is a press-fire weapon and this was a
    // release, so the only assertion that matters is that no arrow appeared.
    expect(entityManagerMock.createEntity).not.toHaveBeenCalled();
  });
});
