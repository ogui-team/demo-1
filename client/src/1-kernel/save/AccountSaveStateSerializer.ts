// File: client/src/1-kernel/save/AccountSaveStateSerializer.ts
// Phase 3 & 4 — Account Save State Core.
//
// Account-wide unlocks manager: Shared Account Stash Tabs, Account Currency
// Wallet (Gold, Shards), unlocked Transmog Skins, and binary serialization
// helpers built on BinaryWorldSerializer.
//
// Pure data; deterministic. No Math.random, no DOM.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import {
  BinaryWorldWriter,
  BinaryWorldReader,
  serializeWorldSnapshot,
  deserializeWorldSnapshot,
} from '@engine/1-kernel/core/public-api';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type AccountId = string;
export type CurrencyType = 'gold' | 'shards' | 'gems';

export interface AccountStashTab {
  readonly tabIndex: number;
  readonly tabName: string;
  readonly maxSlots: number;
  readonly slots: ReadonlyArray<{ readonly slot: number; readonly itemId: string; readonly itemName: string; readonly quantity: number }>;
}

export interface AccountCurrencyWallet {
  readonly gold: number;
  readonly shards: number;
  readonly gems: number;
}

export interface AccountUnlock {
  readonly unlockId: string;
  readonly unlockType: 'transmog_skin' | 'mount' | 'pet' | 'stash_tab' | 'character_slot' | 'feature';
  readonly name: string;
  readonly unlockedAt: number;
  readonly metadata?: Record<string, unknown>;
}

export interface AccountSaveState {
  readonly accountId: AccountId;
  readonly version: number;
  readonly lastSavedAt: number;
  readonly currencyWallet: AccountCurrencyWallet;
  readonly stashTabs: ReadonlyArray<AccountStashTab>;
  readonly unlockedTransmogSkins: ReadonlyArray<string>;
  readonly unlockedMounts: ReadonlyArray<string>;
  readonly unlockedPets: ReadonlyArray<string>;
  readonly unlockedStashTabs: ReadonlyArray<number>;
  readonly unlockedFeatures: ReadonlyArray<string>;
  readonly characterCount: number;
  readonly totalPlayTimeMs: number;
}

export interface AccountSaveOptions {
  /** Max stash tabs. Default 5. */
  readonly maxStashTabs?: number;
  /** Slots per stash tab. Default 98. */
  readonly slotsPerStashTab?: number;
  /** Max unlocked features. Default 64. */
  readonly maxFeatures?: number;
}

const DEFAULT_OPTIONS: Required<AccountSaveOptions> = {
  maxStashTabs: 5,
  slotsPerStashTab: 98,
  maxFeatures: 64,
};

export interface SaveResult {
  readonly ok: boolean;
  readonly bytes: number;
  readonly reason?: string;
}

export interface LoadResult {
  readonly ok: boolean;
  readonly state: AccountSaveState | null;
  readonly reason?: string;
}

export class AccountSaveStateSerializer {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<AccountSaveOptions>;
  private readonly accounts = new Map<AccountId, AccountSaveState>();
  private readonly accountCounter = 0;

  constructor(options: Partial<AccountSaveOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  /** Subscribe to save events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a save event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Get an account's save state (create empty if none). */
  getAccountState(accountId: AccountId): AccountSaveState {
    let state = this.accounts.get(accountId);
    if (!state) {
      state = this.createDefaultState(accountId);
      this.accounts.set(accountId, state);
    }
    return state;
  }

  /** Create a default empty state. */
  private createDefaultState(accountId: AccountId): AccountSaveState {
    const stashTabs: AccountStashTab[] = [];
    for (let i = 0; i < this.opts.maxStashTabs; i += 1) {
      stashTabs.push({
        tabIndex: i,
        tabName: `Stash Tab ${i + 1}`,
        maxSlots: this.opts.slotsPerStashTab,
        slots: [],
      });
    }
    return {
      accountId,
      version: 2,
      lastSavedAt: 0,
      currencyWallet: { gold: 0, shards: 0, gems: 0 },
      stashTabs,
      unlockedTransmogSkins: [],
      unlockedMounts: [],
      unlockedPets: [],
      unlockedStashTabs: [0], // first tab unlocked by default
      unlockedFeatures: [],
      characterCount: 0,
      totalPlayTimeMs: 0,
    };
  }

  /** Set account currency wallet. */
  setCurrencyWallet(accountId: AccountId, wallet: Partial<AccountCurrencyWallet>): void {
    const state = this.getAccountState(accountId);
    this.accounts.set(accountId, {
      ...state,
      currencyWallet: { ...state.currencyWallet, ...wallet },
      lastSavedAt: Date.now(),
    });
    this.emit('currency_updated', { accountId, wallet: state.currencyWallet, at: Date.now() });
  }

  /** Add currency (can be negative to spend). */
  addCurrency(
    accountId: AccountId,
    type: CurrencyType,
    amount: number,
  ): { readonly ok: boolean; readonly newBalance: number; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    const current = state.currencyWallet[type] ?? 0;
    const newBalance = current + amount;
    if (newBalance < 0) return { ok: false, newBalance: current, reason: 'insufficient_currency' };
    this.setCurrencyWallet(accountId, { [type]: newBalance });
    return { ok: true, newBalance };
  }

  /** Spend currency (validates sufficient balance). */
  spendCurrency(
    accountId: AccountId,
    type: CurrencyType,
    amount: number,
  ): { readonly ok: boolean; readonly newBalance: number; readonly reason?: string } {
    return this.addCurrency(accountId, type, -amount);
  }

  /** Get currency wallet. */
  getCurrencyWallet(accountId: AccountId): AccountCurrencyWallet {
    return this.getAccountState(accountId).currencyWallet;
  }

  /** Unlock a transmog skin. */
  unlockTransmogSkin(accountId: AccountId, skinId: string, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    if (state.unlockedTransmogSkins.includes(skinId)) return { ok: false, reason: 'already_unlocked' };
    this.accounts.set(accountId, {
      ...state,
      unlockedTransmogSkins: [...state.unlockedTransmogSkins, skinId],
      lastSavedAt: nowMs,
    });
    this.emit('transmog_unlocked', { accountId, skinId, at: nowMs });
    return { ok: true };
  }

  /** Check if a transmog skin is unlocked. */
  isTransmogUnlocked(accountId: AccountId, skinId: string): boolean {
    return this.getAccountState(accountId).unlockedTransmogSkins.includes(skinId);
  }

  /** Unlock a mount. */
  unlockMount(accountId: AccountId, mountId: string, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    if (state.unlockedMounts.includes(mountId)) return { ok: false, reason: 'already_unlocked' };
    this.accounts.set(accountId, {
      ...state,
      unlockedMounts: [...state.unlockedMounts, mountId],
      lastSavedAt: nowMs,
    });
    this.emit('mount_unlocked', { accountId, mountId, at: nowMs });
    return { ok: true };
  }

  /** Unlock a pet. */
  unlockPet(accountId: AccountId, petId: string, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    if (state.unlockedPets.includes(petId)) return { ok: false, reason: 'already_unlocked' };
    this.accounts.set(accountId, {
      ...state,
      unlockedPets: [...state.unlockedPets, petId],
      lastSavedAt: nowMs,
    });
    this.emit('pet_unlocked', { accountId, petId, at: nowMs });
    return { ok: true };
  }

  /** Unlock a stash tab. */
  unlockStashTab(accountId: AccountId, tabIndex: number, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    if (tabIndex >= this.opts.maxStashTabs) return { ok: false, reason: 'tab_index_out_of_range' };
    if (state.unlockedStashTabs.includes(tabIndex)) return { ok: false, reason: 'tab_already_unlocked' };
    const tabs = [...state.stashTabs];
    if (tabIndex >= tabs.length) {
      // Extend tabs if needed.
      for (let i = tabs.length; i <= tabIndex; i += 1) {
        tabs.push({
          tabIndex: i,
          tabName: `Stash Tab ${i + 1}`,
          maxSlots: this.opts.slotsPerStashTab,
          slots: [],
        });
      }
    }
    this.accounts.set(accountId, {
      ...state,
      stashTabs: tabs,
      unlockedStashTabs: [...state.unlockedStashTabs, tabIndex],
      lastSavedAt: nowMs,
    });
    this.emit('stash_tab_unlocked', { accountId, tabIndex, at: nowMs });
    return { ok: true };
  }

  /** Check if a stash tab is unlocked. */
  isStashTabUnlocked(accountId: AccountId, tabIndex: number): boolean {
    return this.getAccountState(accountId).unlockedStashTabs.includes(tabIndex);
  }

  /** Deposit an item into an account stash tab. */
  stashDeposit(
    accountId: AccountId,
    tabIndex: number,
    itemId: string,
    itemName: string,
    quantity: number,
    slot: number,
    nowMs: number,
  ): { readonly ok: boolean; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    if (!state.unlockedStashTabs.includes(tabIndex)) return { ok: false, reason: 'stash_tab_locked' };
    const tabs = state.stashTabs.map((t) => ({ ...t, slots: [...t.slots] }));
    const tab = tabs.find((t) => t.tabIndex === tabIndex);
    if (!tab) return { ok: false, reason: 'stash_tab_not_found' };
    if (tab.slots.some((s) => s.slot === slot)) return { ok: false, reason: 'slot_occupied' };
    if (tab.slots.length >= tab.maxSlots) return { ok: false, reason: 'stash_tab_full' };
    tab.slots.push({ slot, itemId, itemName, quantity });
    this.accounts.set(accountId, { ...state, stashTabs: tabs, lastSavedAt: nowMs });
    this.emit('stash_deposit', { accountId, tabIndex, slot, itemId, at: nowMs });
    return { ok: true };
  }

  /** Withdraw an item from an account stash tab. */
  stashWithdraw(
    accountId: AccountId,
    tabIndex: number,
    slot: number,
  ): { readonly ok: boolean; readonly item?: { readonly itemId: string; readonly itemName: string; readonly quantity: number }; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    const tabs = state.stashTabs.map((t) => ({ ...t, slots: [...t.slots] }));
    const tab = tabs.find((t) => t.tabIndex === tabIndex);
    if (!tab) return { ok: false, reason: 'stash_tab_not_found' };
    const slotIdx = tab.slots.findIndex((s) => s.slot === slot);
    if (slotIdx < 0) return { ok: false, reason: 'slot_empty' };
    const item = tab.slots[slotIdx];
    tab.slots.splice(slotIdx, 1);
    this.accounts.set(accountId, { ...state, stashTabs: tabs, lastSavedAt: Date.now() });
    this.emit('stash_withdraw', { accountId, tabIndex, slot, itemId: item.itemId, at: Date.now() });
    return { ok: true, item: { itemId: item.itemId, itemName: item.itemName, quantity: item.quantity } };
  }

  /** Get stash tabs. */
  getStashTabs(accountId: AccountId): ReadonlyArray<AccountStashTab> {
    return this.getAccountState(accountId).stashTabs;
  }

  /** Unlock a feature. */
  unlockFeature(accountId: AccountId, featureId: string, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const state = this.getAccountState(accountId);
    if (state.unlockedFeatures.includes(featureId)) return { ok: false, reason: 'already_unlocked' };
    if (state.unlockedFeatures.length >= this.opts.maxFeatures) return { ok: false, reason: 'feature_limit_reached' };
    this.accounts.set(accountId, {
      ...state,
      unlockedFeatures: [...state.unlockedFeatures, featureId],
      lastSavedAt: nowMs,
    });
    this.emit('feature_unlocked', { accountId, featureId, at: nowMs });
    return { ok: true };
  }

  /** Check if a feature is unlocked. */
  isFeatureUnlocked(accountId: AccountId, featureId: string): boolean {
    return this.getAccountState(accountId).unlockedFeatures.includes(featureId);
  }

  /** Set character count and play time. */
  setCharacterStats(accountId: AccountId, characterCount: number, totalPlayTimeMs: number): void {
    const state = this.getAccountState(accountId);
    this.accounts.set(accountId, {
      ...state,
      characterCount,
      totalPlayTimeMs,
      lastSavedAt: Date.now(),
    });
  }

  /** Mark save as dirty / update lastSavedAt. */
  touch(accountId: AccountId, nowMs: number): void {
    const state = this.getAccountState(accountId);
    this.accounts.set(accountId, { ...state, lastSavedAt: nowMs });
  }

  // ─── Serialization ─────────────────────────────────────────────────

  /** Serialize an account's save state to a BinaryWorldSerializer blob. */
  serialize(accountId: AccountId): SaveResult {
    const state = this.accounts.get(accountId);
    if (!state) return { ok: false, bytes: 0, reason: 'account_not_found' };

    try {
      const writer = new BinaryWorldWriter();
      writer.writeHeader();
      writer.writeString(state.accountId);
      writer.writeUint32(state.version);
      writer.writeInt32(Math.trunc(state.lastSavedAt));
      // Currency wallet.
      writer.writeInt32(Math.trunc(state.currencyWallet.gold));
      writer.writeInt32(Math.trunc(state.currencyWallet.shards));
      writer.writeInt32(Math.trunc(state.currencyWallet.gems));
      // Stash tabs.
      writer.writePackedUint(state.stashTabs.length);
      for (const tab of state.stashTabs) {
        writer.writePackedUint(tab.tabIndex);
        writer.writeString(tab.tabName);
        writer.writePackedUint(tab.maxSlots);
        writer.writePackedUint(tab.slots.length);
        for (const slot of tab.slots) {
          writer.writePackedUint(slot.slot);
          writer.writeString(slot.itemId);
          writer.writeString(slot.itemName);
          writer.writePackedUint(slot.quantity);
        }
      }
      // Unlocks.
      writer.writePackedUint(state.unlockedTransmogSkins.length);
      for (const skin of state.unlockedTransmogSkins) writer.writeString(skin);
      writer.writePackedUint(state.unlockedMounts.length);
      for (const mount of state.unlockedMounts) writer.writeString(mount);
      writer.writePackedUint(state.unlockedPets.length);
      for (const pet of state.unlockedPets) writer.writeString(pet);
      writer.writePackedUint(state.unlockedStashTabs.length);
      for (const tab of state.unlockedStashTabs) writer.writePackedUint(tab);
      writer.writePackedUint(state.unlockedFeatures.length);
      for (const feat of state.unlockedFeatures) writer.writeString(feat);
      // Character stats.
      writer.writePackedUint(state.characterCount);
      writer.writeInt32(Math.trunc(state.totalPlayTimeMs));
      const bytes = writer.finish();
      this.emit('account_serialized', { accountId, bytes: bytes.length, at: Date.now() });
      return { ok: true, bytes: bytes.length };
    } catch (err) {
      return { ok: false, bytes: 0, reason: `serialization_error: ${err}` };
    }
  }

  /** Deserialize a BinaryWorldSerializer blob into an account save state. */
  deserialize(blob: Uint8Array | ArrayBuffer): LoadResult {
    try {
      const reader = new BinaryWorldReader(blob);
      reader.readHeader();
      const accountId = reader.readString();
      const fileVersion = reader.readUint32();
      const lastSavedAt = reader.readInt32();
      const currencyWallet: AccountCurrencyWallet = {
        gold: reader.readInt32(),
        shards: reader.readInt32(),
        gems: reader.readInt32(),
      };
      const stashTabCount = reader.readPackedUint();
      const stashTabs: AccountStashTab[] = [];
      for (let i = 0; i < stashTabCount; i += 1) {
        const tabIndex = reader.readPackedUint();
        const tabName = reader.readString();
        const maxSlots = reader.readPackedUint();
        const slotCount = reader.readPackedUint();
        const slots: { readonly slot: number; readonly itemId: string; readonly itemName: string; readonly quantity: number }[] = [];
        for (let j = 0; j < slotCount; j += 1) {
          slots.push({
            slot: reader.readPackedUint(),
            itemId: reader.readString(),
            itemName: reader.readString(),
            quantity: reader.readPackedUint(),
          });
        }
        stashTabs.push({ tabIndex, tabName, maxSlots, slots });
      }
      const unlockedTransmogSkins: string[] = [];
      const skinCount = reader.readPackedUint();
      for (let i = 0; i < skinCount; i += 1) unlockedTransmogSkins.push(reader.readString());
      const unlockedMounts: string[] = [];
      const mountCount = reader.readPackedUint();
      for (let i = 0; i < mountCount; i += 1) unlockedMounts.push(reader.readString());
      const unlockedPets: string[] = [];
      const petCount = reader.readPackedUint();
      for (let i = 0; i < petCount; i += 1) unlockedPets.push(reader.readString());
      const unlockedStashTabs: number[] = [];
      const tabCount = reader.readPackedUint();
      for (let i = 0; i < tabCount; i += 1) unlockedStashTabs.push(reader.readPackedUint());
      const unlockedFeatures: string[] = [];
      const featureCount = reader.readPackedUint();
      for (let i = 0; i < featureCount; i += 1) unlockedFeatures.push(reader.readString());
      const characterCount = reader.readPackedUint();
      const totalPlayTimeMs = reader.readInt32();

      const state: AccountSaveState = {
        accountId,
        version: fileVersion,
        lastSavedAt,
        currencyWallet,
        stashTabs,
        unlockedTransmogSkins,
        unlockedMounts,
        unlockedPets,
        unlockedStashTabs,
        unlockedFeatures,
        characterCount,
        totalPlayTimeMs,
      };
      this.accounts.set(accountId, state);
      this.emit('account_deserialized', { accountId, version: fileVersion, at: Date.now() });
      return { ok: true, state };
    } catch (err) {
      return { ok: false, state: null, reason: `deserialization_error: ${err}` };
    }
  }

  /** Serialize and store in-memory (convenience). */
  save(accountId: AccountId): SaveResult {
    return this.serialize(accountId);
  }

  /** Load from an in-memory blob previously produced by serialize. */
  load(blob: Uint8Array | ArrayBuffer): LoadResult {
    return this.deserialize(blob);
  }

  /** Number of accounts in memory. */
  get accountCount(): number {
    return this.accounts.size;
  }

  /** Clear all accounts. */
  clearAll(): void {
    this.accounts.clear();
  }
}
