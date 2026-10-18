/**
 * DRIFT BOMB BUY MENU SYSTEM
 * Counter-Strike style weapon and equipment purchasing.
 *
 * All buyable items are backed by real `WEAPON_PRESETS` from
 * `@shared/contracts` — no CS:GO placeholder ids. A preset that has no
 * catalog entry is unreachable, so every preset here also needs a
 * `weapon_<key>` row in `FALLBACK_ITEM_CATALOG` / `itemCatalog.ts`.
 */

import { getWeaponDefinition, type WeaponDefinition, WEAPON_PRESETS } from '@shared/contracts';

export interface BuyableItem {
  id: string;
  presetKey: string;
  name: string;
  category: 'primary' | 'secondary' | 'utility';
  cost: number;
  canMultiPurchase: boolean;
}

/**
 * Curated CS:GO-style buy pool — one weapon per role, not the entire
 * arsenal. Costs mirror CS:GO economy pacing (pistol round → rifle round).
 *
 * Categories map to CS:GO roles:
 *  - secondary: pistols (cheap, starting gear)
 *  - primary: rifles / SMGs / shotguns (expensive, round-defining)
 *  - utility: spells and explosives (cheap, reusable)
 */
export const DRIFT_BOMB_BUY_ITEMS: Record<string, BuyableItem> = {
  // ── Secondary (pistols) ─────────────────────────────────────────────
  pistol: {
    id: 'pistol',
    presetKey: 'pistol',
    name: 'Pistol',
    category: 'secondary',
    cost: 500,
    canMultiPurchase: false,
  },
  revolver: {
    id: 'revolver',
    presetKey: 'revolver',
    name: 'Ironback Revolver',
    category: 'secondary',
    cost: 700,
    canMultiPurchase: false,
  },
  machinePistol: {
    id: 'machinePistol',
    presetKey: 'machinePistol',
    name: 'Bolt Machine Pistol',
    category: 'secondary',
    cost: 1200,
    canMultiPurchase: false,
  },

  // ── Primary (rifles / SMGs / shotguns) ─────────────────────────────
  smg: {
    id: 'smg',
    presetKey: 'smg',
    name: 'SMG',
    category: 'primary',
    cost: 1900,
    canMultiPurchase: false,
  },
  scatterGun: {
    id: 'scatterGun',
    presetKey: 'scatterGun',
    name: 'Scatter Gun',
    category: 'primary',
    cost: 2050,
    canMultiPurchase: false,
  },
  rifle: {
    id: 'rifle',
    presetKey: 'rifle',
    name: 'Rifle',
    category: 'primary',
    cost: 2900,
    canMultiPurchase: false,
  },
  autoShotgun: {
    id: 'autoShotgun',
    presetKey: 'autoShotgun',
    name: 'Sundown Auto Shotgun',
    category: 'primary',
    cost: 3200,
    canMultiPurchase: false,
  },
  burstRifle: {
    id: 'burstRifle',
    presetKey: 'burstRifle',
    name: 'Burst Rifle',
    category: 'primary',
    cost: 3200,
    canMultiPurchase: false,
  },
  repeater: {
    id: 'repeater',
    presetKey: 'repeater',
    name: 'Longbranch Repeater',
    category: 'primary',
    cost: 3500,
    canMultiPurchase: false,
  },

  // ── Utility (spells / explosives) ──────────────────────────────────
  debug_fireball: {
    id: 'debug_fireball',
    presetKey: 'debug_fireball',
    name: 'Fireball Tome',
    category: 'utility',
    cost: 300,
    canMultiPurchase: true,
  },
  spiritLantern: {
    id: 'spiritLantern',
    presetKey: 'spiritLantern',
    name: 'Spirit Lantern',
    category: 'utility',
    cost: 400,
    canMultiPurchase: true,
  },
  grenadeLauncher: {
    id: 'grenadeLauncher',
    presetKey: 'grenadeLauncher',
    name: 'Grenade Launcher',
    category: 'utility',
    cost: 500,
    canMultiPurchase: true,
  },
};

/**
 * Resolve a `BuyableItem` to its live `WeaponDefinition`. Throws nothing
 * — returns `null` if the preset key is missing from `WEAPON_PRESETS`.
 */
export function resolveBuyableItem(itemId: string): BuyableItem | null {
  return DRIFT_BOMB_BUY_ITEMS[itemId] ?? null;
}

export function resolveWeaponDefinition(presetKey: string): WeaponDefinition | null {
  const def = WEAPON_PRESETS[presetKey];
  return def ?? null;
}

export interface PlayerLoadout {
  entityId: string;
  weapons: string[]; // weapon preset keys (e.g. ['pistol', 'rifle'])
  armor: string | null;
  utility: string[];
  totalSpent: number;
}

export interface BuyMenuState {
  playerId: string;
  budget: number;
  currentLoadout: PlayerLoadout;
  availableBudget: number;
}

export type OnConfirmCallback = (loadout: PlayerLoadout) => void;
export type OnSpendCallback = (amount: number) => void;

export class DriftBombBuyMenu {
  private state: BuyMenuState;
  private container: HTMLElement | null = null;
  private isVisible: boolean = false;
  private onConfirm?: OnConfirmCallback;
  private onSpend?: OnSpendCallback;

  constructor(playerId: string, initialBudget: number, entityId: string) {
    this.state = {
      playerId,
      budget: initialBudget,
      currentLoadout: {
        entityId,
        weapons: ['pistol'],
        armor: null,
        utility: [],
        totalSpent: 0,
      },
      availableBudget: initialBudget,
    };
  }

  /** Set the callback fired when the player confirms their loadout. */
  setOnConfirm(cb: OnConfirmCallback): void {
    this.onConfirm = cb;
  }

  /** Set the callback fired whenever credits are spent. */
  setOnSpend(cb: OnSpendCallback): void {
    this.onSpend = cb;
  }

  initialize(containerId: string = 'game-container'): void {
    const parent = document.getElementById(containerId) ?? document.body;

    this.container = document.createElement('div');
    this.container.id = 'drift-bomb-buy-menu';
    this.container.style.cssText = `
      position: fixed;
      bottom: 20px;
      right: 20px;
      width: 340px;
      max-height: 60vh;
      background: rgba(0, 20, 40, 0.95);
      border: 2px solid #00ff00;
      border-radius: 8px;
      padding: 12px;
      font-family: monospace;
      color: #00ff00;
      font-size: 12px;
      z-index: 100;
      overflow-y: auto;
      display: none;
    `;

    parent.appendChild(this.container);
  }

  show(): void {
    if (!this.container) return;
    this.isVisible = true;
    this.container.style.display = 'block';
    this.render();
  }

  hide(): void {
    if (!this.container) return;
    this.isVisible = false;
    this.container.style.display = 'none';
  }

  toggleVisibility(): void {
    if (this.isVisible) {
      this.hide();
    } else {
      this.show();
    }
  }

  /**
   * Reset for a new round — restore full budget and clear the loadout.
   * Called at the start of every buy phase.
   */
  resetForNewRound(budget: number): void {
    this.state.budget = budget;
    this.state.availableBudget = budget;
    this.state.currentLoadout = {
      entityId: this.state.currentLoadout.entityId,
      weapons: ['pistol'],
      armor: null,
      utility: [],
      totalSpent: 0,
    };
    this.render();
  }

  /**
   * Attempt to purchase an item. Returns `false` on insufficient budget,
   * unknown item, or duplicate non-multi-purchase item.
   */
  purchaseItem(itemId: string): boolean {
    const item = resolveBuyableItem(itemId);
    if (!item) return false;

    const def = resolveWeaponDefinition(item.presetKey);
    if (!def) {
      console.warn(`[BuyMenu] No weapon definition for preset ${item.presetKey}`);
      return false;
    }

    if (this.state.availableBudget < item.cost) {
      console.warn(`[BuyMenu] Insufficient budget for ${item.name}`);
      return false;
    }

    if (!item.canMultiPurchase && this.hasItem(itemId)) {
      console.warn(`[BuyMenu] Already own ${item.name}`);
      return false;
    }

    this.state.availableBudget -= item.cost;
    this.state.currentLoadout.totalSpent += item.cost;

    if (this.onSpend) {
      this.onSpend(item.cost);
    }

    if (item.category === 'primary' || item.category === 'secondary') {
      const existingIdx = this.state.currentLoadout.weapons.findIndex(
        (w) => {
          const wi = resolveBuyableItem(w);
          return wi ? wi.category === item.category : false;
        },
      );
      if (existingIdx >= 0) {
        this.state.currentLoadout.weapons[existingIdx] = itemId;
      } else {
        this.state.currentLoadout.weapons.push(itemId);
      }
    } else if (item.category === 'utility') {
      this.state.currentLoadout.utility.push(itemId);
    }

    this.render();
    return true;
  }

  /**
   * Complete purchase and lock loadout. Fires `onConfirm` if set.
   */
  confirmPurchase(): PlayerLoadout | null {
    const loadout = { ...this.state.currentLoadout };
    if (this.onConfirm) {
      this.onConfirm(loadout);
    }
    return loadout;
  }

  /** Reset to initial state (keeps current budget). */
  resetPurchase(): void {
    this.state.currentLoadout = {
      entityId: this.state.currentLoadout.entityId,
      weapons: ['pistol'],
      armor: null,
      utility: [],
      totalSpent: 0,
    };
    this.state.availableBudget = this.state.budget;
    this.render();
  }

  getState(): Readonly<BuyMenuState> {
    return { ...this.state };
  }

  private hasItem(itemId: string): boolean {
    const item = resolveBuyableItem(itemId);
    if (!item) return false;

    if (item.category === 'primary' || item.category === 'secondary') {
      return this.state.currentLoadout.weapons.includes(itemId);
    } else if (item.category === 'utility') {
      return this.state.currentLoadout.utility.includes(itemId);
    }
    return false;
  }

  private render(): void {
    if (!this.container) return;

    const primaryItems = Object.values(DRIFT_BOMB_BUY_ITEMS).filter((item) => item.category === 'primary');
    const secondaryItems = Object.values(DRIFT_BOMB_BUY_ITEMS).filter((item) => item.category === 'secondary');
    const utilityItems = Object.values(DRIFT_BOMB_BUY_ITEMS).filter((item) => item.category === 'utility');

    let html = `
      <div style="border-bottom: 1px solid #00ff00; padding-bottom: 8px; margin-bottom: 8px;">
        <div><strong>BUY MENU</strong></div>
        <div>Budget: $${this.state.availableBudget} / $${this.state.budget}</div>
        <div>Spent: $${this.state.currentLoadout.totalSpent}</div>
      </div>
    `;

    if (primaryItems.length > 0) {
      html += '<div style="margin-bottom: 8px;"><strong>PRIMARY:</strong></div>';
      for (const item of primaryItems) {
        const equipped = this.state.currentLoadout.weapons.includes(item.id) ? ' ✓' : '';
        const canBuy = this.state.availableBudget >= item.cost ? '' : ' [NO FUNDS]';
        html += `<div style="cursor: pointer; padding: 2px 4px; ${this.state.availableBudget >= item.cost ? '' : 'opacity: 0.5;'}" 
          onclick="window.driftBombBuyMenu?.purchaseItem('${item.id}')">
          ${item.name} $${item.cost}${equipped}${canBuy}
        </div>`;
      }
    }

    if (secondaryItems.length > 0) {
      html += '<div style="margin-top: 8px; margin-bottom: 8px;"><strong>SECONDARY:</strong></div>';
      for (const item of secondaryItems) {
        const equipped = this.state.currentLoadout.weapons.includes(item.id) ? ' ✓' : '';
        const canBuy = this.state.availableBudget >= item.cost ? '' : ' [NO FUNDS]';
        html += `<div style="cursor: pointer; padding: 2px 4px; ${this.state.availableBudget >= item.cost ? '' : 'opacity: 0.5;'}" 
          onclick="window.driftBombBuyMenu?.purchaseItem('${item.id}')">
          ${item.name} $${item.cost}${equipped}${canBuy}
        </div>`;
      }
    }

    if (utilityItems.length > 0) {
      html += '<div style="margin-top: 8px; margin-bottom: 8px;"><strong>UTILITY:</strong></div>';
      for (const item of utilityItems) {
        const count = this.state.currentLoadout.utility.filter((u) => u === item.id).length;
        const equipped = count > 0 ? ` (${count})` : '';
        const canBuy = this.state.availableBudget >= item.cost ? '' : ' [NO FUNDS]';
        html += `<div style="cursor: pointer; padding: 2px 4px; ${this.state.availableBudget >= item.cost ? '' : 'opacity: 0.5;'}" 
          onclick="window.driftBombBuyMenu?.purchaseItem('${item.id}')">
          ${item.name} $${item.cost}${equipped}${canBuy}
        </div>`;
      }
    }

    html += `
      <div style="margin-top: 12px; border-top: 1px solid #00ff00; padding-top: 8px; display: flex; gap: 4px;">
        <button style="flex: 1; padding: 4px; background: #00ff00; color: #000; cursor: pointer; font-family: monospace; font-size: 11px;"
          onclick="window.driftBombBuyMenu?.confirmPurchase(); this.textContent='✓ LOCKED'">
          CONFIRM
        </button>
        <button style="flex: 1; padding: 4px; background: #ff0000; color: #fff; cursor: pointer; font-family: monospace; font-size: 11px;"
          onclick="window.driftBombBuyMenu?.resetPurchase()">
          RESET
        </button>
      </div>
    `;

    this.container.innerHTML = html;
    (window as any).driftBombBuyMenu = this;
  }

  destroy(): void {
    if (this.container && this.container.parentElement) {
      this.container.parentElement.removeChild(this.container);
    }
    this.container = null;
    this.onConfirm = undefined;
    this.onSpend = undefined;
  }
}
