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
 * The soulstone station panel — its model, and
 * the panel over it.
 *
 * THE MODEL IS THE RULES
 * ---------------------------
 * What may sit in a slot, when the fusion is
 * possible, what an upgrade would be: those
 * are rules, and they live in a pure class so
 * they can be pinned without a DOM. The panel
 * is a view over the model; if the model is
 * right and the panel renders it, the panel
 * cannot offer an action the rules refuse.
 *
 * THE PANEL SMOKE TEST
 * --------------------------
 * happy-dom gives the panel a real DOM, so the
 * smoke test drives the same path a player's
 * click drives: rows render, a click places a
 * row, the fuse button enables, and a refused
 * host answer leaves the panel open with the
 * stone still in the slot.
 */

import { describe, expect, it } from 'vitest';
import {
  SoulstoneStationModel,
  SoulstoneStationUI,
  type SoulstoneInventoryRow,
  type SoulstoneStationConfig,
} from '../../../client/src/4-runtime/ui/SoulstoneStationUI';
import { FRONTIER_SOULSTONE_FUSION } from '@shared/contracts';

const rifle: SoulstoneInventoryRow = {
  instanceId: 'inst_rifle',
  itemId: 'weapon_rifle',
  label: 'Field Rifle',
  quantity: 1,
};

const shard: SoulstoneInventoryRow = {
  instanceId: 'inst_shard',
  itemId: 'material_tempering_shard',
  label: 'Tempering Shard',
  quantity: 4,
};

const wardstone: SoulstoneInventoryRow = {
  instanceId: 'inst_ward',
  itemId: 'material_wardstone',
  label: 'Wardstone',
  quantity: 1,
};

const soulstone: SoulstoneInventoryRow = {
  instanceId: 'inst_soul',
  itemId: 'material_soulstone',
  label: 'Soulstone',
  quantity: 1,
};

const catalyst: SoulstoneInventoryRow = {
  instanceId: 'inst_cat',
  itemId: 'material_catalyst',
  label: 'Catalyst',
  quantity: 2,
};

describe('SoulstoneStationModel', () => {
  it('places gear in the target slot and materials in the stone slot', () => {
    const model = new SoulstoneStationModel();
    expect(model.place(rifle, 'target')).toBe(true);
    expect(model.place(shard, 'stone')).toBe(true);
    expect(model.getTarget()?.itemId).toBe('weapon_rifle');
    expect(model.getStone()?.itemId).toBe('material_tempering_shard');
  });

  it('refuses a row in the wrong slot rather than guessing', () => {
    const model = new SoulstoneStationModel();
    // A stone in the target slot and a rifle in
    // the stone slot are both player errors.
    expect(model.place(shard, 'target')).toBe(false);
    expect(model.place(rifle, 'stone')).toBe(false);
    expect(model.getTarget()).toBeNull();
    expect(model.getStone()).toBeNull();
  });

  it('replaces the slot contents on a second placement', () => {
    const model = new SoulstoneStationModel();
    model.place(rifle, 'target');
    const bow: SoulstoneInventoryRow = {
      instanceId: 'inst_bow',
      itemId: 'weapon_bow',
      label: 'Longbow',
      quantity: 1,
    };
    model.place(bow, 'target');
    expect(model.getTarget()?.itemId).toBe('weapon_bow');
  });

  it('fuses when the stone slot holds either half and the inventory the other', () => {
    const model = new SoulstoneStationModel();
    model.place(wardstone, 'stone');
    // Wardstone in the slot, shard in the pack.
    expect(model.canFuse([shard])).toBe(true);
    expect(model.canFuse([catalyst])).toBe(false);

    // And the other order: shard in the slot,
    // wardstone in the pack.
    const other = new SoulstoneStationModel();
    other.place(shard, 'stone');
    expect(other.canFuse([wardstone])).toBe(true);
  });

  it('does not fuse a stone slot that holds a non-recipe material', () => {
    const model = new SoulstoneStationModel();
    model.place(catalyst, 'stone');
    expect(model.canFuse([shard, wardstone])).toBe(false);
  });

  it('plans a GUARANTEED upgrade for a soulstone', () => {
    const model = new SoulstoneStationModel();
    model.place(rifle, 'target');
    model.place(soulstone, 'stone');
    expect(model.upgradePlan()).toEqual({ kind: 'guaranteed' });
  });

  it('plans a normal upgrade for a tempering shard', () => {
    const model = new SoulstoneStationModel();
    model.place(rifle, 'target');
    model.place(shard, 'stone');
    expect(model.upgradePlan()).toEqual({ kind: 'normal' });
  });

  it('explains every other combination instead of guessing', () => {
    const model = new SoulstoneStationModel();
    // Nothing placed.
    expect(model.upgradePlan().kind).toBe('none');

    model.place(rifle, 'target');
    // Target but no stone.
    expect(model.upgradePlan().kind).toBe('none');

    model.place(wardstone, 'stone');
    // A wardstone alone upgrades nothing.
    const plan = model.upgradePlan();
    expect(plan.kind).toBe('none');
    if (plan.kind === 'none') {
      expect(plan.why).toContain('fuse');
    }

    model.clear('stone');
    model.place(catalyst, 'stone');
    // The catalyst belongs at the smith.
    const catalystPlan = model.upgradePlan();
    expect(catalystPlan.kind).toBe('none');
    if (catalystPlan.kind === 'none') {
      expect(catalystPlan.why).toContain('smith');
    }
  });
});

describe('SoulstoneStationUI', () => {
  afterEach(() => {
    // A failed assertion throws BEFORE the test's own `ui.dispose()`, and a
    // panel left in `document.body` is found by the NEXT test's queries: its
    // disabled FUSE button shadows the fresh one, and the test then fails for
    // a reason that has nothing to do with what it asserts. Clearing the body
    // here makes each test's DOM its own, whatever happened above.
    document.body.innerHTML = '';
  });

  function makeConfig(overrides: Partial<SoulstoneStationConfig> = {}): SoulstoneStationConfig {
    return {
      station: {
        id: 'soulstone_crownspire',
        name: 'Crownspire Soulstone',
        x: 0,
        z: 96,
        radius: 6,
      },
      rows: () => [rifle, shard, wardstone, catalyst],
      onFuse: () => soulstone,
      onUpgrade: () => 'The metal sings. +1.',
      cooldownRemainingMs: () => 0,
      onUsed: () => {},
      onClose: () => {},
      ...overrides,
    };
  }

  it('renders the station, its slots and its inventory', () => {
    const ui = new SoulstoneStationUI(makeConfig());
    ui.open();
    expect(ui.isOpen()).toBe(true);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Crownspire Soulstone');
    expect(text).toContain('TARGET');
    expect(text).toContain('STONE');
    expect(text).toContain('Field Rifle');
    expect(text).toContain('Tempering Shard');
    ui.dispose();
    expect(ui.isOpen()).toBe(false);
  });

  it('places a clicked row into its slot', () => {
    const ui = new SoulstoneStationUI(makeConfig());
    ui.open();
    const rows = document.body.querySelectorAll('div');
    // Find the rifle row by its text and click it.
    const rifleRow = [...rows].find(
      (element) => element.textContent === 'Field Rifle',
    );
    expect(rifleRow).toBeDefined();
    rifleRow!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.body.textContent).toContain('Field Rifle');
    // The target slot now shows the rifle, and the
    // upgrade line explains that a stone is needed.
    expect(document.body.textContent).toContain('STONE slot');
    ui.dispose();
  });

  it('shows the rest time and disables every action on a cooling station', () => {
    const ui = new SoulstoneStationUI(
      makeConfig({ cooldownRemainingMs: () => 59 * 60_000 }),
    );
    ui.open();
    const text = document.body.textContent ?? '';
    expect(text).toContain('rests for 59m');
    const buttons = [...document.body.querySelectorAll('button')];
    const actions = buttons.filter((button) => button.textContent !== '✕');
    expect(actions.length).toBeGreaterThan(0);
    for (const button of actions) {
      expect(button.disabled).toBe(true);
    }
    // The close control deliberately stays enabled while cooling: a panel the
    // player cannot dismiss is a trap, and the cooldown is an hour. Escape
    // closes unconditionally too. The cooling state blocks ACTIONS, not exit.
    const close = buttons.find((button) => button.textContent === '✕');
    expect(close?.disabled).toBe(false);
    ui.dispose();
  });

  it('enables FUSE when the wardstone sits in the stone slot and a shard is in the pack', () => {
    const ui = new SoulstoneStationUI(makeConfig());
    ui.open();
    // Place the wardstone: click its row.
    const rows = [...document.body.querySelectorAll('div')];
    rows
      .find((element) => element.textContent === 'Wardstone')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const buttons = [...document.body.querySelectorAll('button')];
    const fuse = buttons.find((button) =>
      button.textContent?.includes('FUSE'),
    );
    expect(fuse).toBeDefined();
    expect(fuse!.disabled).toBe(false);
    ui.dispose();
  });

  it('runs the fuse and shows the soulstone in the stone slot', () => {
    let fuseCalls = 0;
    const ui = new SoulstoneStationUI(
      makeConfig({
        onFuse: () => {
          fuseCalls += 1;
          return soulstone;
        },
      }),
    );
    ui.open();
    // A weapon in the TARGET slot and the wardstone in the
    // STONE slot, then fuse. A GUARANTEED upgrade needs both
    // slots — the model's own rule — so the test places both
    // before it asserts one.
    const rows = [...document.body.querySelectorAll('div')];
    rows
      .find((element) => element.textContent === 'Field Rifle')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    rows
      .find((element) => element.textContent === 'Wardstone')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const fuse = [...document.body.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('FUSE'),
    );
    fuse!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(fuseCalls).toBe(1);
    expect(document.body.textContent).toContain('Soulstone');
    // The GUARANTEED upgrade is now offered.
    expect(document.body.textContent).toContain('GUARANTEED');
    ui.dispose();
  });

  it('leaves the stone in the slot when the host refuses the fuse', () => {
    const ui = new SoulstoneStationUI(makeConfig({ onFuse: () => null }));
    ui.open();
    const rows = [...document.body.querySelectorAll('div')];
    rows
      .find((element) => element.textContent === 'Wardstone')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const fuse = [...document.body.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('FUSE'),
    );
    fuse!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Refused: the wardstone is still in the STONE slot, and
    // no soulstone appeared in it. The slot is asserted
    // directly because the station's own name contains
    // "Soulstone" — a whole-text assertion could never pass.
    expect(document.body.textContent).toContain('Wardstone');
    const stoneSlot = [...document.body.querySelectorAll('div')].find(
      (element) => element.textContent === 'STONE',
    )?.parentElement;
    expect(stoneSlot?.textContent).toContain('Wardstone');
    expect(stoneSlot?.textContent).not.toContain('Soulstone');
    ui.dispose();
  });

  it('runs the guaranteed upgrade through the host and spends the stone', () => {
    const upgrades: { guaranteed: boolean }[] = [];
    const ui = new SoulstoneStationUI(
      makeConfig({
        onUpgrade: (_target, _stone, guaranteed) => {
          upgrades.push({ guaranteed });
          return 'The metal sings. +1.';
        },
      }),
    );
    ui.open();
    // Wardstone in die Stein-Slot klicken (Platzierung).
    let rows = [...document.body.querySelectorAll('div')];
    rows.find((element) => element.textContent === 'Wardstone')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Fuse ausführen (Wardstone + Shard → Soulstone).
    const fuseBtn = [...document.body.querySelectorAll('button')].find((button) => button.textContent?.includes('FUSE'));
    expect(fuseBtn).toBeDefined();
    expect(fuseBtn!.disabled).toBe(false);
    fuseBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Rifle in das Ziel-Slot klicken (nach Fuse neue Reihen abfragen).
    rows = [...document.body.querySelectorAll('div')];
    rows.find((element) => element.textContent === 'Field Rifle')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Jetzt: Soulstone steht im Stein-Slot + Rifle im Ziel-Slot → garantiertes Upgrade anbieten.
    const upgrade = [...document.body.querySelectorAll('button')].find((button) => button.textContent?.includes('UPGRADE'));
    expect(upgrade!.disabled).toBe(false);
    upgrade!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(upgrades).toEqual([{ guaranteed: true }]);
    expect(document.body.textContent).toContain('The metal sings. +1.');
    ui.dispose();
  });

  it('closes on Escape and fires nothing', () => {
    let closed = 0;
    const ui = new SoulstoneStationUI(makeConfig({ onClose: () => { closed += 1; } }));
    ui.open();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ui.isOpen()).toBe(false);
    expect(closed).toBe(1);
  });

  it('Enter fires the upgrade when one is planned', () => {
    const upgrades: boolean[] = [];
    const ui = new SoulstoneStationUI(
      makeConfig({
        onUpgrade: (_t, _s, guaranteed) => {
          upgrades.push(guaranteed);
          return '+1';
        },
      }),
    );
    ui.open();
    const rows = [...document.body.querySelectorAll('div')];
    rows
      .find((element) => element.textContent === 'Field Rifle')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // The shard row renders its quantity ('Tempering Shard×4'),
    // so the row is matched by its label prefix.
    rows
      .find((element) => element.textContent?.startsWith('Tempering Shard'))
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(upgrades).toEqual([false]); // a shard is the normal, rolled path
    ui.dispose();
  });
});

describe('the fusion recipe the panel reads', () => {
  it('names the two reagents and the result', () => {
    // The panel and the server read the same
    // constants, so "what fuses into what" is
    // one table, not two.
    expect(FRONTIER_SOULSTONE_FUSION.shardId).toBe(shard.itemId);
    expect(FRONTIER_SOULSTONE_FUSION.wardstoneId).toBe(wardstone.itemId);
    expect(FRONTIER_SOULSTONE_FUSION.resultId).toBe(soulstone.itemId);
  });
});
