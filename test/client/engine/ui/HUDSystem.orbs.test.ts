// @vitest-environment happy-dom
/**
 * The health/mana orb dock (Kilo WIP, completed here).
 *
 * The dock was built but never visible: the orb labels were created and
 * dropped, the shield bar's append was swallowed by the dock diff, and the
 * panel grew into the quest button's corner. These cases drive the REAL
 * HUDSystem through mount → play → update and assert on the mounted DOM, so
 * a built-but-unattached element fails here instead of in a screenshot.
 */
import { describe, expect, it } from 'vitest';
import { HUDSystem } from '../../../../client/src/2-systems/gameplay/systems/HUDSystem';

const healthAdapter = {
  getHpFraction: () => 0.45,
  getHp: () => 45,
  getShield: () => 10,
  getShieldFraction: () => 0.5,
  getMaxShield: () => 20,
};

const attributes = {
  ensure: () => ({ snapshot: () => ({ Mana: 25, MaxMana: 100 }) }),
};

interface HudInternals {
  healthOrbLiquidEl: HTMLElement | null;
  manaOrbLiquidEl: HTMLElement | null;
  shieldBar: HTMLElement | null;
  healthAreaEl: HTMLElement | null;
  ammoAreaEl: HTMLElement | null;
  rpgDockEl: HTMLElement | null;
}

describe('HUDSystem health/mana orbs', () => {
  it('mounts the dock attached, with labels, and drives liquid heights from real values', () => {
    const hud = new HUDSystem({ health: healthAdapter, playerMode: 'play' });
    hud.setAttributes(attributes as never);
    hud.mount();
    hud.show();
    hud.update(0.2);

    const hudInternals = hud as unknown as HudInternals;
    expect(hudInternals.healthOrbLiquidEl).not.toBeNull();
    expect(hudInternals.manaOrbLiquidEl).not.toBeNull();
    expect(hudInternals.healthOrbLiquidEl!.isConnected).toBe(true);
    expect(hudInternals.manaOrbLiquidEl!.isConnected).toBe(true);
    expect(hudInternals.rpgDockEl!.isConnected).toBe(true);

    // Liquid follows the adapters: 45/100 HP, 25/100 mana.
    expect(hudInternals.healthOrbLiquidEl!.style.height).toBe('45%');
    expect(hudInternals.manaOrbLiquidEl!.style.height).toBe('25%');

    // The shield bar was built but its appendChild was lost in the dock diff.
    expect(hudInternals.shieldBar).not.toBeNull();
    expect(hudInternals.shieldBar!.isConnected).toBe(true);

    // Orb labels mounted under their orbs (was: created and dropped).
    // Health label lives in the bottom-left dock; mana label mirrors in the
    // bottom-right ammo panel.
    const healthPanelText = hudInternals.healthAreaEl!.textContent ?? '';
    const ammoPanelText = hudInternals.ammoAreaEl!.textContent ?? '';
    expect(healthPanelText).toContain('Health');
    expect(ammoPanelText).toContain('Mana');

    hud.unmount();
  });

  it('keeps the orb panel in the bottom-left row layout beside the bars', () => {
    const hud = new HUDSystem({ health: healthAdapter, playerMode: 'play' });
    hud.mount();
    hud.show();

    const hudInternals = hud as unknown as HudInternals;
    const panel = hudInternals.healthAreaEl!;
    expect(panel.style.flexDirection).toBe('row');
    // Orbs first (left), bars column second — DOM order is the visual order
    // in a row flex container.
    expect(panel.firstElementChild).toBe(hudInternals.rpgDockEl);

    hud.unmount();
  });
});
