// File: client/src/3-ui/menu/MainMenuSettingsUIBridge.ts
// Phase 5 — Main Menu / Skill Tree & Settings UI Bridge.
//
// Connects GameSessionController, GameplayAbilitySystem, and InputMappingCore.
// Character Creation & Selection view, Diablo-style Passive / Skill Tree node
// assignment view, and Keybindings & Audio/Graphics Settings menu.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// inputs and timestamps.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, and 3-ui.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { GameSessionController, type GameSessionSnapshot } from '@engine/2-gameplay/session/GameSessionController';
import { GameplayAbilitySystem, type AbilityDef, type AbilityState, type CastResult } from '@engine/1-kernel/gameplay/GameplayAbilitySystem';
import { InputMappingCore, type InputAction, type InputAxis, type InputBinding, type RawInputEvent } from '@engine/1-kernel/input/InputMappingCore';

export type MenuTab = 'main' | 'character' | 'skill_tree' | 'keybindings' | 'settings' | 'quit';

export interface CharacterSlot {
  readonly slotId: string;
  readonly name: string;
  readonly level: number;
  readonly className: string;
  readonly lastPlayedAt: number;
  readonly isHardcore: boolean;
}

export interface SkillTreeNodeUI {
  readonly nodeId: string;
  readonly name: string;
  readonly description: string;
  readonly tier: number;
  readonly maxPoints: number;
  readonly spentPoints: number;
  readonly costPerPoint: number;
  readonly prerequisites: ReadonlyArray<string>;
  readonly isUnlocked: boolean;
  readonly isMaxed: boolean;
  readonly canAfford: boolean;
}

export interface KeybindingEntry {
  readonly action: InputAction;
  readonly device: 'keyboard' | 'mouse' | 'gamepad';
  readonly key?: string;
  readonly mouseButton?: number;
  readonly gamepadButton?: number;
  readonly axis?: string;
}

export interface SettingsState {
  readonly audioVolume: number;      // 0..1
  readonly musicVolume: number;      // 0..1
  readonly sfxVolume: number;        // 0..1
  readonly masterVolume: number;     // 0..1
  readonly frameRateLimit: number | null;
  readonly motionBlur: boolean;
  readonly bloom: boolean;
  readonly vSync: boolean;
  readonly invertMouseY: boolean;
  readonly mouseSensitivity: number; // 0..1
}

export interface MenuUIState {
  readonly activeTab: MenuTab;
  readonly characterSlots: ReadonlyArray<CharacterSlot>;
  readonly selectedCharacter: string | null;
  readonly skillTreeNodes: ReadonlyArray<SkillTreeNodeUI>;
  readonly unspentSkillPoints: number;
  readonly keybindings: ReadonlyArray<KeybindingEntry>;
  readonly settings: SettingsState;
  readonly isKeybindCapture: boolean;
  readonly captureAction: InputAction | null;
}

export interface MenuSettingsUIBridgeOptions {
  /** Default settings. */
  readonly defaultSettings: SettingsState;
}

export interface CreateCharacterResult {
  readonly ok: boolean;
  readonly characterSlot?: CharacterSlot;
  readonly reason?: string;
}

export interface SkillPointResult {
  readonly ok: boolean;
  readonly nodeId: string;
  readonly spentPoints: number;
  readonly unspentPoints: number;
  readonly reason?: string;
}

export interface KeybindResult {
  readonly ok: boolean;
  readonly action: InputAction;
  readonly previousBinding?: InputBinding;
  readonly newBinding: InputBinding;
  readonly reason?: string;
}

export class MainMenuSettingsUIBridge {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly session: GameSessionController;
  private readonly abilitySystem: GameplayAbilitySystem;
  private readonly inputMapper: InputMappingCore;

  private readonly opts: Required<MenuSettingsUIBridgeOptions>;
  private state: MenuUIState;

  constructor(
    session: GameSessionController,
    abilitySystem: GameplayAbilitySystem,
    inputMapper: InputMappingCore,
    options: Partial<MenuSettingsUIBridgeOptions>,
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.session = session;
    this.abilitySystem = abilitySystem;
    this.inputMapper = inputMapper;
    this.opts = {
      defaultSettings: {
        audioVolume: 0.8,
        musicVolume: 0.7,
        sfxVolume: 0.9,
        masterVolume: 1.0,
        frameRateLimit: null,
        motionBlur: true,
        bloom: true,
        vSync: true,
        invertMouseY: false,
        mouseSensitivity: 1.0,
        ...options.defaultSettings,
      },
    };
    this.state = this._initialState();
  }

  /** Subscribe to UI bridge events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a UI bridge event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Get the current UI state snapshot. */
  getState(): MenuUIState {
    return { ...this.state };
  }

  /** Get the session controller. */
  getSession(): GameSessionController {
    return this.session;
  }

  /** Get the ability system. */
  getAbilitySystem(): GameplayAbilitySystem {
    return this.abilitySystem;
  }

  /** Get the input mapper. */
  getInputMapper(): InputMappingCore {
    return this.inputMapper;
  }

  // ─── Menu navigation ───────────────────────────────────────────────────

  /** Switch to a menu tab. */
  switchTab(tab: MenuTab): { readonly ok: boolean; readonly reason?: string } {
    if (this.state.isKeybindCapture && tab !== 'keybindings') {
      return { ok: false, reason: 'keybind_capture_active' };
    }
    this.state = { ...this.state, activeTab: tab };
    this.emit('menu_tab_switched', { tab, at: Date.now() });
    return { ok: true };
  }

  /** Get the active tab. */
  getActiveTab(): MenuTab {
    return this.state.activeTab;
  }

  // ─── Character slots ───────────────────────────────────────────────────

  /** Set character slots (typically loaded from save state). */
  setCharacterSlots(slots: ReadonlyArray<CharacterSlot>): void {
    this.state = { ...this.state, characterSlots: [...slots] };
    this.emit('character_slots_updated', { count: slots.length, at: Date.now() });
  }

  /** Select a character slot. */
  selectCharacter(slotId: string): { readonly ok: boolean; readonly reason?: string } {
    const exists = this.state.characterSlots.some((s) => s.slotId === slotId);
    if (!exists) return { ok: false, reason: 'slot_not_found' };
    this.state = { ...this.state, selectedCharacter: slotId };
    this.emit('character_selected', { slotId, at: Date.now() });
    return { ok: true };
  }

  /** Deselect character. */
  deselectCharacter(): void {
    this.state = { ...this.state, selectedCharacter: null };
    this.emit('character_deselected', { at: Date.now() });
  }

  /** Create a new character in an empty slot. */
  createCharacter(slotId: string, name: string, className: string, nowMs: number): CreateCharacterResult {
    const exists = this.state.characterSlots.some((s) => s.slotId === slotId);
    if (exists) return { ok: false, reason: 'slot_occupied' };
    const maxSlots = 10; // typical ARPG limit
    if (this.state.characterSlots.length >= maxSlots) return { ok: false, reason: 'slots_full' };

    const slot: CharacterSlot = {
      slotId,
      name,
      level: 1,
      className,
      lastPlayedAt: nowMs,
      isHardcore: false,
    };
    this.state = {
      ...this.state,
      characterSlots: [...this.state.characterSlots, slot],
      selectedCharacter: slotId,
    };
    this.emit('character_created', { slotId, name, className, at: nowMs });
    return { ok: true, characterSlot: slot };
  }

  // ─── Skill tree ────────────────────────────────────────────────────────

  /** Set skill tree nodes (typically loaded from save/ability system). */
  setSkillTreeNodes(nodes: ReadonlyArray<SkillTreeNodeUI>, unspentPoints: number): void {
    this.state = { ...this.state, skillTreeNodes: [...nodes], unspentSkillPoints: unspentPoints };
    this.emit('skill_tree_updated', { nodeCount: nodes.length, unspentPoints, at: Date.now() });
  }

  /** Spend a skill point on a node. */
  spendSkillPoint(nodeId: string): SkillPointResult {
    const node = this.state.skillTreeNodes.find((n) => n.nodeId === nodeId);
    if (!node) return { ok: false, nodeId, spentPoints: 0, unspentPoints: this.state.unspentSkillPoints, reason: 'node_not_found' };
    if (node.isMaxed) return { ok: false, nodeId, spentPoints: node.spentPoints, unspentPoints: this.state.unspentSkillPoints, reason: 'node_maxed' };
    if (!node.canAfford || this.state.unspentSkillPoints <= 0) return { ok: false, nodeId, spentPoints: node.spentPoints, unspentPoints: this.state.unspentSkillPoints, reason: 'insufficient_points' };
    if (!node.isUnlocked) return { ok: false, nodeId, spentPoints: node.spentPoints, unspentPoints: this.state.unspentSkillPoints, reason: 'prerequisites_not_met' };

    const newNodes = this.state.skillTreeNodes.map((n) =>
      n.nodeId === nodeId ? { ...n, spentPoints: n.spentPoints + 1, isMaxed: n.spentPoints + 1 >= n.maxPoints } : n
    );
    this.state = {
      ...this.state,
      skillTreeNodes: newNodes,
      unspentSkillPoints: this.state.unspentSkillPoints - 1,
    };
    this.emit('skill_point_spent', { nodeId, spentPoints: node.spentPoints + 1, unspentPoints: this.state.unspentSkillPoints - 1, at: Date.now() });
    return { ok: true, nodeId, spentPoints: node.spentPoints + 1, unspentPoints: this.state.unspentSkillPoints - 1 };
  }

  /** Refund a skill point from a node. */
  refundSkillPoint(nodeId: string): SkillPointResult {
    const node = this.state.skillTreeNodes.find((n) => n.nodeId === nodeId);
    if (!node) return { ok: false, nodeId, spentPoints: 0, unspentPoints: this.state.unspentSkillPoints, reason: 'node_not_found' };
    if (node.spentPoints <= 0) return { ok: false, nodeId, spentPoints: 0, unspentPoints: this.state.unspentSkillPoints, reason: 'no_points_spent' };

    const newNodes = this.state.skillTreeNodes.map((n) =>
      n.nodeId === nodeId ? { ...n, spentPoints: n.spentPoints - 1, isMaxed: false } : n
    );
    this.state = {
      ...this.state,
      skillTreeNodes: newNodes,
      unspentSkillPoints: this.state.unspentSkillPoints + 1,
    };
    this.emit('skill_point_refunded', { nodeId, spentPoints: node.spentPoints - 1, unspentPoints: this.state.unspentSkillPoints + 1, at: Date.now() });
    return { ok: true, nodeId, spentPoints: node.spentPoints - 1, unspentPoints: this.state.unspentSkillPoints + 1 };
  }

  // ─── Keybindings ───────────────────────────────────────────────────────

  /** Set keybindings (typically loaded from save/options). */
  setKeybindings(bindings: ReadonlyArray<KeybindingEntry>): void {
    this.state = { ...this.state, keybindings: [...bindings] };
    this.emit('keybindings_updated', { count: bindings.length, at: Date.now() });
  }

  /** Start keybind capture for an action. */
  startKeybindCapture(action: InputAction): { readonly ok: boolean; readonly reason?: string } {
    if (this.state.isKeybindCapture) return { ok: false, reason: 'capture_already_active' };
    this.state = { ...this.state, isKeybindCapture: true, captureAction: action };
    this.emit('keybind_capture_started', { action, at: Date.now() });
    return { ok: true };
  }

  /** Complete keybind capture with a new binding. */
  completeKeybindCapture(binding: InputBinding): KeybindResult {
    if (!this.state.isKeybindCapture || !this.state.captureAction) {
      return { ok: false, action: this.state.captureAction ?? 'attack_primary', newBinding: binding, reason: 'no_capture_active' };
    }

    const action = this.state.captureAction;
    const previous = this.state.keybindings.find((b) => b.action === action) as InputBinding | undefined;
    this.state = {
      ...this.state,
      keybindings: this.state.keybindings.map((b) => (b.action === action ? binding : b)),
      isKeybindCapture: false,
      captureAction: null,
    };
    this.emit('keybind_completed', { action, previous, newBinding: binding, at: Date.now() });
    return { ok: true, action, previousBinding: previous, newBinding: binding };
  }

  /** Cancel keybind capture. */
  cancelKeybindCapture(): { readonly ok: boolean } {
    this.state = { ...this.state, isKeybindCapture: false, captureAction: null };
    this.emit('keybind_capture_cancelled', { at: Date.now() });
    return { ok: true };
  }

  /** Process a raw input event during keybind capture. */
  processCaptureInput(event: RawInputEvent): { readonly ok: boolean; readonly reason?: string } {
    if (!this.state.isKeybindCapture || !this.state.captureAction) return { ok: false, reason: 'no_capture_active' };

    const action = event.action;
    if (!action) return { ok: false, reason: 'no_action_in_event' };

    const binding: InputBinding = event.axis ? { action, device: event.device, axis: event.axis } : { action, device: event.device };

    return this.completeKeybindCapture(binding);
  }

  // ─── Settings ──────────────────────────────────────────────────────────

  /** Get current settings. */
  getSettings(): SettingsState {
    return { ...this.state.settings };
  }

  /** Update settings (partial). */
  updateSettings(partial: Partial<SettingsState>): { readonly ok: boolean; readonly settings: SettingsState } {
    this.state = { ...this.state, settings: { ...this.state.settings, ...partial } };
    this.emit('settings_updated', { settings: this.state.settings, at: Date.now() });
    return { ok: true, settings: { ...this.state.settings } };
  }

  /** Reset settings to defaults. */
  resetSettingsToDefaults(): { readonly ok: boolean; readonly settings: SettingsState } {
    this.state = { ...this.state, settings: { ...this.opts.defaultSettings } };
    this.emit('settings_reset', { settings: this.state.settings, at: Date.now() });
    return { ok: true, settings: { ...this.state.settings } };
  }

  // ─── Session integration ───────────────────────────────────────────────

  /** Get session snapshot. */
  getSessionSnapshot(): GameSessionSnapshot {
    return this.session.getSnapshot();
  }

  /** Pause/unpause the game session. */
  setSessionPaused(paused: boolean, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    if (this.session.paused === paused) return { ok: false, reason: 'already_' + (paused ? 'paused' : 'unpaused') };
    this.session.setPaused(paused, nowMs);
    this.emit('session_pause_toggled', { paused, at: nowMs });
    return { ok: true };
  }

  /** Teardown. */
  clear(): void {
    this.state = this._initialState();
    this.emit('menu_bridge_cleared', { at: Date.now() });
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private _initialState(): MenuUIState {
    return {
      activeTab: 'main',
      characterSlots: [],
      selectedCharacter: null,
      skillTreeNodes: [],
      unspentSkillPoints: 0,
      keybindings: [],
      settings: { ...this.opts.defaultSettings },
      isKeybindCapture: false,
      captureAction: null,
    };
  }
}
