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
import { getGeneratedItemIconUrl } from '@engine/2-systems/render/ui/GeneratedItemTextures';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface BuyableItem {
  id: string;
  presetKey: string;
  name: string;
  category: 'primary' | 'secondary' | 'utility';
  cost: number;
  canMultiPurchase: boolean;
  /** ItemIconAtlas frame id used for the CS 1.6-style buy icon. */
  iconId: string;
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
    iconId: 'weapon_pistol',
  },
  revolver: {
    id: 'revolver',
    presetKey: 'revolver',
    name: 'Ironback Revolver',
    category: 'secondary',
    cost: 700,
    canMultiPurchase: false,
    iconId: 'weapon_pistol',
  },
  machinePistol: {
    id: 'machinePistol',
    presetKey: 'machinePistol',
    name: 'Bolt Machine Pistol',
    category: 'secondary',
    cost: 1200,
    canMultiPurchase: false,
    iconId: 'weapon_smg',
  },

  // ── Primary (rifles / SMGs / shotguns) ─────────────────────────────
  smg: {
    id: 'smg',
    presetKey: 'smg',
    name: 'SMG',
    category: 'primary',
    cost: 1900,
    canMultiPurchase: false,
    iconId: 'weapon_smg',
  },
  scatterGun: {
    id: 'scatterGun',
    presetKey: 'scatterGun',
    name: 'Scatter Gun',
    category: 'primary',
    cost: 2050,
    canMultiPurchase: false,
    iconId: 'weapon_shotgun',
  },
  rifle: {
    id: 'rifle',
    presetKey: 'rifle',
    name: 'Rifle',
    category: 'primary',
    cost: 2900,
    canMultiPurchase: false,
    iconId: 'weapon_rifle',
  },
  autoShotgun: {
    id: 'autoShotgun',
    presetKey: 'autoShotgun',
    name: 'Sundown Auto Shotgun',
    category: 'primary',
    cost: 3200,
    canMultiPurchase: false,
    iconId: 'weapon_shotgun',
  },
  burstRifle: {
    id: 'burstRifle',
    presetKey: 'burstRifle',
    name: 'Burst Rifle',
    category: 'primary',
    cost: 3200,
    canMultiPurchase: false,
    iconId: 'weapon_rifle',
  },
  repeater: {
    id: 'repeater',
    presetKey: 'repeater',
    name: 'Longbranch Repeater',
    category: 'primary',
    cost: 3500,
    canMultiPurchase: false,
    iconId: 'weapon_repeater',
  },

  // ── Utility (spells / explosives) ──────────────────────────────
  debug_fireball: {
    id: 'debug_fireball',
    presetKey: 'debug_fireball',
    name: 'Fireball Tome',
    category: 'utility',
    cost: 300,
    canMultiPurchase: true,
    iconId: 'debug_fireball',
  },
  spiritLantern: {
    id: 'spiritLantern',
    presetKey: 'spiritLantern',
    name: 'Spirit Lantern',
    category: 'utility',
    cost: 400,
    canMultiPurchase: true,
    iconId: 'weapon_spiritLantern',
  },
  grenadeLauncher: {
    id: 'grenadeLauncher',
    presetKey: 'grenadeLauncher',
    name: 'Grenade Launcher',
    category: 'utility',
    cost: 500,
    canMultiPurchase: true,
    iconId: 'weapon_grenadeLauncher',
  },
  defuse_kit: {
    id: 'defuse_kit',
    presetKey: 'defuse_kit',
    name: 'Defuse Kit',
    category: 'utility',
    cost: 200,
    canMultiPurchase: false,
    iconId: 'drift_bomb_device',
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
    if ((item.category === 'primary' || item.category === 'secondary') && !def) {
      getEngineLogger().warn('BuyMenu', `No weapon definition for preset ${item.presetKey}`);
      return false;
    }

    if (this.state.availableBudget < item.cost) {
      getEngineLogger().warn('BuyMenu', `Insufficient budget for ${item.name}`);
      return false;
    }

    if (!item.canMultiPurchase && this.hasItem(itemId)) {
      getEngineLogger().warn('BuyMenu', `Already own ${item.name}`);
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

    const itemRow = (item: BuyableItem): string => {
      const equipped =
        item.category === 'primary' || item.category === 'secondary'
          ? this.state.currentLoadout.weapons.includes(item.id)
          : this.state.currentLoadout.utility.includes(item.id);
      const count = item.canMultiPurchase
        ? this.state.currentLoadout.utility.filter((u) => u === item.id).length
        : 0;
      const canBuy = this.state.availableBudget >= item.cost;
      const iconUrl = getGeneratedItemIconUrl(item.iconId);
      const multi = count > 0 ? ` ×${count}` : '';
      const equippedBadge = equipped ? ' <span style="color:#0f0;font-weight:bold;">✓</span>' : '';
      const opacity = canBuy ? '1' : '0.45';
      const cursor = canBuy ? 'pointer' : 'not-allowed';
      return `
        <div class="buy-item" style="opacity:${opacity};cursor:${cursor};display:flex;align-items:center;gap:6px;padding:4px 6px;border:1px solid ${canBuy ? '#3a3a3a' : '#1a1a1a'};border-radius:4px;margin:2px 0;background:${equipped ? '#0d2a0d' : '#0a0a0a'};" 
          onclick="window.driftBombBuyMenu?.purchaseItem('${item.id}')">
          <img src="${iconUrl}" class="buy-icon" style="width:32px;height:32px;image-rendering:pixelated;flex-shrink:0;" alt="${item.name}" />
          <div class="buy-info" style="flex:1;min-width:0;">
            <div style="display:flex;justify-content:space-between;font-size:11px;">
              <span style="color:#cfcfcf;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${item.name}${multi}</span>
              <span style="color:${canBuy ? '#ffd700' : '#666'};">$${item.cost}</span>
            </div>
            <div style="font-size:9px;color:#666;">${item.category.toUpperCase()}${equippedBadge}</div>
          </div>
        </div>
      `;
    };

    const categoryBlock = (label: string, items: BuyableItem[]): string => {
      if (items.length === 0) return '';
      return `
        <div style="margin:10px 0 4px 0;padding-top:6px;border-top:1px solid #222;font-size:10px;letter-spacing:1px;color:#888;text-transform:uppercase;">${label}</div>
        ${items.map(itemRow).join('')}
      `;
    };

    this.container.innerHTML = `
      <div style="padding:8px;border-bottom:1px solid #222;margin-bottom:6px;">
        <div style="font-size:13px;font-weight:bold;color:#0f0;letter-spacing:1px;">BUY MENU</div>
        <div style="font-size:11px;color:#cfcfcf;">Budget: <span style="color:#ffd700;">$${this.state.availableBudget}</span> / $${this.state.budget}</div>
        <div style="font-size:11px;color:#888;">Spent: $${this.state.currentLoadout.totalSpent}</div>
      </div>
      ${categoryBlock('Primary', primaryItems)}
      ${categoryBlock('Secondary', secondaryItems)}
      ${categoryBlock('Utility', utilityItems)}
      <div style="margin-top:12px;padding-top:8px;border-top:1px solid #222;display:flex;gap:6px;">
        <button style="flex:1;padding:5px;background:#0d2a0d;border:1px solid #0f0;color:#0f0;cursor:pointer;font-family:monospace;font-size:11px;font-weight:bold;" onclick="window.driftBombBuyMenu?.confirmPurchase();this.textContent='✓ LOCKED';this.disabled=true;">CONFIRM</button>
        <button style="flex:1;padding:5px;background:#2a0d0d;border:1px solid #f44;color:#f44;cursor:pointer;font-family:monospace;font-size:11px;font-weight:bold;" onclick="window.driftBombBuyMenu?.resetPurchase()">RESET</button>
      </div>
      <div style="margin-top:6px;font-size:9px;color:#666;">Click an item to buy • Click equipped to swap</div>
    `;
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
