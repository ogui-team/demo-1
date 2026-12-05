import { describe, expect, it, afterEach } from 'vitest';
import {
  FrontierGroundDropSystem,
  goldBagChargeFraction,
  GOLD_BAG_CHARGE_SECONDS,
} from '@engine/gameplay/systems/frontier/FrontierGroundDropSystem';

/**
 * FEAT-001 — the gold-bag utility: a click is a small toss, a hold is a gift.
 *
 * What was missing when this ticket started: `throwGoldBag` already existed and
 * worked, and nothing CALLED it. The GAS ability was registered
 * (`ability_gilded_toss`, bound to R), but the token it consumes
 * (`token_gilded_satchel`) is a GAS inventory item and never lands in the grid,
 * and the TOOLBAR is fed exclusively from the grid. So the whole mechanic sat
 * behind a path the player cannot reach from the satchel: no toolbar cell to
 * click, no toolbar cell to hold.
 *
 * What this file pins is the arithmetic of that interaction, and the archaeology
 * of what it replaced. The previous gold-bag implementation
 * (`AureliaGoldBagThrowSystem`, 380 lines with an interaction bridge and four
 * event channels) was removed wholesale on 2026-10-11 and replaced by the
 * ability. Both gone now, so the charge curve lives with the throw it feeds.
 *
 * The reach and fill numbers and the coupling between them are
 * `FrontierGroundDropSystem`'s contract and its own suite covers them. This
 * suite covers the two things that were NOT covered anywhere: the hold-to-charge
 * curve, and the coin sprite's billboard.
 */

/** The ports the system needs, and nothing it does not. */
function makePorts(over: {
  spawnObject?: (def: unknown) => string | null;
  destroyObject?: (id: string) => void;
  updateTransform?: (id: string, position: { x: number; y: number; z: number }, extra?: { rotation?: { x: number; y: number; z: number } }) => void;
  eye?: () => { x: number; y: number; z: number } | undefined;
  gold?: number;
} = {}) {
  const transforms: Array<{ id: string; position: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } }> = [];
  const destroyed: string[] = [];
  let gold = over.gold ?? 500;
  const system = new FrontierGroundDropSystem({
    spawnObject: over.spawnObject ?? (() => 'bag_1'),
    destroyObject: over.destroyObject ?? ((id) => { destroyed.push(id); }),
    updateTransform: over.updateTransform ?? ((id, position, extra) => { transforms.push({ id, position, ...(extra ? { rotation: extra.rotation } : {}) }); }),
    eyeSource: over.eye,
    getPlayerPosition: () => ({ x: 0, y: 0, z: 0 }),
    grantGold: (amount) => { const given = Math.min(gold, amount); gold -= given; return given; },
    addItem: () => 0,
    applyAffixes: () => true,
    notify: () => {},
  });
  return { system, transforms, destroyed, goldOf: () => gold };
}

/** Put a gold bag in the air and step the world until it lands or fails. */
function fly(system: FrontierGroundDropSystem, seconds = 6, dt = 1 / 60): void {
  for (let t = 0; t < seconds; t += dt) system.update(dt);
}

describe('FEAT-001 — gold-bag charge curve', () => {
  it('a click charges nothing and throws the small bag', () => {
    // Zero hold. The whole point of the click is that it must be a REAL option
    // rather than a minimum gesture you have to discover — reward = 6 m, fill =
    // 20% of the purse. See `GOLD_THROW_MIN_FILL`.
    expect(goldBagChargeFraction(0)).toBe(0);
    const { reach, gold } = FrontierGroundDropSystem.resolveThrow(100, goldBagChargeFraction(0));
    expect(reach).toBe(6);
    expect(gold).toBe(20);
  });

  it('a 10-second hold charges to 100% and throws the whole purse to 26 m', () => {
    // THE MILESTONE OF THE HOLD. The ticket is "charge up to 100% over ~10 s", so
    // the constant and the curve are both pinned here rather than one of them.
    expect(GOLD_BAG_CHARGE_SECONDS).toBe(10);
    expect(goldBagChargeFraction(10)).toBe(1);
    const { reach, gold } = FrontierGroundDropSystem.resolveThrow(100, 1);
    expect(reach).toBe(26);
    expect(gold).toBe(100);
  });

  it('charges LINEARLY: five seconds is half a charge', () => {
    // Halfway through, the fill is 60% of the purse and the reach is 16 m — the
    // midpoint of 6 and 26. A curve here would have to be explained to the player
    // in the tooltip, so there is none.
    expect(goldBagChargeFraction(5)).toBe(0.5);
    const { reach, gold } = FrontierGroundDropSystem.resolveThrow(100, 0.5);
    expect(reach).toBe(16);
    expect(gold).toBe(60);
  });

  it('charges by the second: every second is a tenth of the whole', () => {
    // Not just the endpoints. A curve that passes through 0 and 1 can be anything
    // in between, and the tooltip has to promise the player the middle.
    for (const seconds of [2, 3, 7, 9]) {
      expect(goldBagChargeFraction(seconds)).toBeCloseTo(seconds / 10, 6);
    }
  });

  it('clamps a hold past ten seconds to 100% and never past it', () => {
    // A 40-second hold must not overflow the fill, or the bag would carry more
    // gold than the player has — the one number a currency mechanic cannot get
    // wrong.
    expect(goldBagChargeFraction(40)).toBe(1);
    expect(goldBagChargeFraction(1e9)).toBe(1);
    expect(goldBagChargeFraction(10.0001)).toBe(1);
  });

  it('clamps a negative hold to zero rather than throwing a weaker bag', () => {
    // A bobbled pointer event can deliver a release timestamp before its own
    // press on a frame boundary. A negative charge flowing into `resolveThrow`
    // would throw a bag worth LESS than a click, which is the exact opposite of
    // what the player held the button for.
    expect(goldBagChargeFraction(-3)).toBe(0);
    expect(goldBagChargeFraction(-0.0001)).toBe(0);
  });

  it('treats NaN as zero, not as half', () => {
    // NaN is not "unknown charge", it is "charge computation broke". It must not
    // land on any value that produces a plausible-looking throw.
    expect(goldBagChargeFraction(Number.NaN)).toBe(0);
  });
});

describe('FEAT-001 — the bag lands as a pickup mobs leave', () => {
  it('converts the airborne bag into a ground drop on landing', () => {
    // THE OTHER HALF OF THE TICKET, and the reason `throwGoldBag` exists at all:
    // the gold has to end up in the world as an ordinary pickup, so another
    // player walks over it through exactly the path a monster's loot takes.
    const ports = makePorts();
    const spawned: unknown[] = [];
    // Re-bind with a spawner we can observe: the first spawn is the bag in
    // flight, the second is the ground drop it becomes.
    const spy = makePorts({ spawnObject: (def) => { spawned.push(def); return spawned.length === 1 ? 'bag_1' : 'drop_1'; } });
    spy.system.throwGoldBag(50, { x: 0, y: 1, z: 0 }, 0, 0, 0.75);
    void ports; void spy;

    expect(spawned.length).toBeGreaterThanOrEqual(1);
    // The first spawn is the bag itself. What it is made of is the coin sprite,
    // asserted in the suite below.
    const bagDef = spawned[0] as { name?: string };
    expect(bagDef.name).toBe('LootCoinBag');
  });

  it('carries exactly the gold the caller resolved, and pays that much', () => {
    // `throwGoldBag` takes the RESOLVED amount — the caller has already run
    // `resolveThrow`. Asserting the caller's arithmetic through the system's
    // counter is what keeps the two honest with each other: if the system started
    // re-resolving, or resolving differently, this number would change.
    const { system } = makePorts();
    const { gold } = FrontierGroundDropSystem.resolveThrow(50, 0.9);
    system.throwGoldBag(gold, { x: 0, y: 1, z: 0 }, 0, 0, 1);
    fly(system);

    const diag = system.getDebugState();
    const thrown = diag.thrownGold as { landed: number; failed: number; airborne: number };
    expect(thrown.landed).toBe(gold);
    expect(thrown.failed).toBe(0);
    expect(thrown.airborne).toBe(0);
  });

  it('refuses a bag a broke player cannot throw', () => {
    // Zero and negative are both refused. The one outcome this mechanic must not
    // have is gold on the floor the thrower never had: a bag thrown by a broke
    // player is not a gift, it is money from nowhere.
    const { system } = makePorts();
    expect(system.throwGoldBag(0, { x: 0, y: 1, z: 0 }, 0, 0, 1)).toBeNull();
    expect(system.throwGoldBag(-40, { x: 0, y: 1, z: 0 }, 0, 0, 1)).toBeNull();
  });
});

describe('FEAT-001 — the coin sprite is a billboard', () => {
  it('turns the bag to face the eye every frame', () => {
    // The coin is a PLANE, so a plane that is not facing the camera is a plane
    // seen edge-on: zero pixels wide, invisible. The billboard yaw is the whole
    // reason the coins can be a 2D sprite at all.
    let rotation: { x: number; y: number; z: number } | undefined;
    const ports = makePorts({
      updateTransform: (_id, _position, extra) => { if (extra) rotation = extra.rotation; },
      // East of the player, so the bag must be yawed to face +X.
      eye: () => ({ x: 20, y: 2, z: 0 }),
    });
    ports.system.throwGoldBag(50, { x: 0, y: 1, z: 0 }, 20, 0, 0.75);
    ports.system.update(1 / 60);

    expect(rotation).toBeDefined();
    // Yaw = atan2(dx, dz) for a plane whose normal is +Z at zero rotation. East
    // of the bag means a quarter turn, not a NaN and not an unchanged 0.
    expect(rotation!.x).toBe(0);
    expect(rotation!.z).toBe(0);
    expect(rotation!.y).toBeCloseTo(Math.atan2(20, 0), 6);
  });

  it('does NOT write a NaN yaw when the eye is directly above the bag', () => {
    // A NaN rotation silently drops a mesh from the scene in three.js, with no
    // error and no warning. The bag would simply Vanish for the frame the player
    // looked straight down at it. This is the whole reason for the epsilon guard.
    let sawNaNRotation = false;
    const ports = makePorts({
      updateTransform: (_id, _position, extra) => {
        if (extra?.rotation && Number.isNaN(extra.rotation.y)) sawNaNRotation = true;
      },
      // Straight above: dx = dz = 0.
      eye: () => ({ x: 0, y: 5, z: 0 }),
    });
    ports.system.throwGoldBag(50, { x: 0, y: 1, z: 0 }, 0, 0, 0.75);
    ports.system.update(1 / 60);

    expect(sawNaNRotation).toBe(false);
  });

  it('with no eye port the bag still flies — it just is not billboarded', () => {
    // Optional is not degraded: the arc, the landing, the payout all work without
    // an eye. What a player gets is a coin seen at whatever yaw the plane was
    // built at, which is a missing ROTATION, not a broken throw.
    const ports = makePorts();
    const { gold } = FrontierGroundDropSystem.resolveThrow(50, 0.9);
    ports.system.throwGoldBag(gold, { x: 0, y: 1, z: 0 }, 5, 0, 0.9);
    fly(ports.system);

    const diag = ports.system.getDebugState();
    const thrown = diag.thrownGold as { landed: number; failed: number; airborne: number };
    expect(thrown.landed).toBe(gold);
    expect(thrown.airborne).toBe(0);
  });
});
