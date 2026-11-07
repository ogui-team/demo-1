// File: client/src/1-kernel/dialogue/DialogueTreeEngine.ts
// Phase 3 & 4 — Branching Dialogue Tree Engine.
//
// Branching NPC Dialogue Tree engine with condition nodes (Required Quests,
// Reputations, GameplayTag state, Gold/Item checks). Event triggers (Grant
// Quest, Open Vendor, Apply Status Effect, Trigger World Event).
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// context (quest states, tags, gold, inventory, reputation).
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/public-api';
import type { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';

export type DialogueTreeId = string;
export type DialogueNodeId = string;
export type DialogueResponseId = string;

export type DialogueConditionType =
  | 'quest_state'
  | 'reputation'
  | 'tag_state'
  | 'gold_check'
  | 'item_check'
  | 'flag'
  | 'min_level';

export type DialogueEffectType =
  | 'grant_quest'
  | 'open_vendor'
  | 'apply_status_effect'
  | 'trigger_world_event'
  | 'set_flag'
  | 'voice_line'
  | 'custom';

export interface DialogueCondition {
  readonly id: string;
  readonly type: DialogueConditionType;
  /** For quest_state: the quest id. */
  readonly questId?: string;
  /** For quest_state: required state. */
  readonly requiredState?: 'available' | 'active' | 'completed' | 'rewarded';
  /** For reputation: region id. */
  readonly regionId?: string;
  /** For reputation: minimum standing (-100..100). */
  readonly minStanding?: number;
  /** For tag_state: tag mask that must be fully present. */
  readonly requiredTags?: TagMask;
  /** For tag_state: tag mask that must be fully absent. */
  readonly forbiddenTags?: TagMask;
  /** For gold_check: minimum gold. */
  readonly minGold?: number;
  /** For item_check: item id. */
  readonly itemId?: string;
  /** For item_check: minimum quantity. */
  readonly minQuantity?: number;
  /** For flag: flag name. */
  readonly flag?: string;
  /** For min_level: minimum character level. */
  readonly minLevel?: number;
}

export interface DialogueEffect {
  readonly id: string;
  readonly type: DialogueEffectType;
  /** For grant_quest: quest id. */
  readonly questId?: string;
  /** For open_vendor: vendor id. */
  readonly vendorId?: string;
  /** For apply_status_effect: effect id. */
  readonly effectId?: string;
  /** For trigger_world_event: event id. */
  readonly eventId?: string;
  /** For set_flag: flag name. */
  readonly flag?: string;
  /** For voice_line: voice line id. */
  readonly voiceLineId?: string;
  /** Arbitrary payload. */
  readonly payload?: Record<string, unknown>;
}

export interface DialogueNode {
  readonly id: DialogueNodeId;
  readonly speaker: string; // NPC id
  readonly text: string;
  readonly voiceLineId?: string;
  readonly responses: ReadonlyArray<DialogueResponse>;
  /** When true, the dialog auto-advances without player input. */
  readonly autoAdvance?: boolean;
  /** Delay in ms before auto-advance. */
  readonly autoAdvanceDelayMs?: number;
}

export interface DialogueResponse {
  readonly id: DialogueResponseId;
  readonly text: string;
  readonly conditions: ReadonlyArray<DialogueCondition>;
  readonly effects: ReadonlyArray<DialogueEffect>;
  readonly nextNode: DialogueNodeId | null;
}

export interface DialogueTreeDef {
  readonly id: DialogueTreeId;
  readonly speaker: string;
  readonly startNode: DialogueNodeId;
  readonly nodes: ReadonlyArray<DialogueNode>;
}

export interface DialogueContext {
  /** Player character id. */
  readonly playerId: string;
  /** Character level. */
  readonly level: number;
  /** Current gold. */
  readonly gold: number;
  /** Item ids the player carries. */
  readonly inventory: ReadonlyArray<string>;
  /** Item quantities keyed by item id. */
  readonly inventoryCounts: ReadonlyMap<string, number>;
  /** Quest states keyed by quest id. */
  readonly questStates: ReadonlyMap<string, 'available' | 'active' | 'completed' | 'rewarded'>;
  /** Faction reputations keyed by region id. */
  readonly reputations: ReadonlyMap<string, number>;
  /** Player tag mask. */
  readonly tagMask: TagMask;
  /** Dialog flags keyed by flag name. */
  readonly flags: ReadonlyMap<string, boolean>;
}

export interface DialogueStep {
  readonly node: DialogueNode;
  readonly availableResponses: ReadonlyArray<DialogueResponse>;
}

export interface DialogueResult {
  readonly step: DialogueStep | null;
  readonly ended: boolean;
}

export interface DialogueSession {
  readonly sessionId: string;
  readonly treeId: DialogueTreeId;
  readonly speaker: string;
  currentNode: DialogueNodeId;
}

export interface DialogueTreeEngineOptions {
  readonly tagSystem: GameplayTagSystem;
}

export class DialogueTreeEngine {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly trees = new Map<DialogueTreeId, DialogueTreeDef>();
  private readonly sessions = new Map<string, DialogueSession>();

  constructor(options: DialogueTreeEngineOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = options.tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
  }

  /** Subscribe to dialogue events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a dialogue event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a dialogue tree definition. */
  registerTree(def: DialogueTreeDef): void {
    this.trees.set(def.id, def);
    this.emit('tree_registered', { treeId: def.id, speaker: def.speaker });
  }

  /** Get a tree by id. */
  getTree(treeId: DialogueTreeId): DialogueTreeDef | null {
    return this.trees.get(treeId) ?? null;
  }

  /** All registered tree ids. */
  get treeIds(): ReadonlyArray<DialogueTreeId> {
    return [...this.trees.keys()];
  }

  /** Start a dialogue session. Returns the first step. */
  startSession(treeId: DialogueTreeId, context: DialogueContext, sessionId: string): DialogueResult {
    const tree = this.trees.get(treeId);
    if (!tree) {
      return { step: null, ended: true };
    }
    const start = tree.nodes.find((n) => n.id === tree.startNode);
    if (!start) {
      return { step: null, ended: true };
    }

    this.sessions.set(sessionId, { sessionId, treeId, speaker: tree.speaker, currentNode: start.id });
    this.emit('session_started', { sessionId, treeId, speaker: tree.speaker, node: start.id, at: Date.now() });
    return this._buildStep(tree, start, context);
  }

  /** Select a response in an existing session. */
  selectResponse(sessionId: string, responseId: DialogueResponseId, context: DialogueContext): DialogueResult {
    const session = this.sessions.get(sessionId);
    if (!session) return { step: null, ended: true };

    const tree = this.trees.get(session.treeId);
    if (!tree) return { step: null, ended: true };

    const node = tree.nodes.find((n) => n.id === session.currentNode);
    if (!node) return { step: null, ended: true };

    const response = node.responses.find((r) => r.id === responseId);
    if (!response) return { step: null, ended: true };

    // Check all conditions.
    if (!this._checkConditions(response.conditions, context)) {
      return { step: null, ended: true };
    }

    // Fire effects.
    for (const effect of response.effects) {
      this._applyEffect(effect, context);
    }
    this.emit('response_selected', {
      sessionId,
      treeId: session.treeId,
      node: node.id,
      response: response.id,
      at: Date.now(),
    });

    // Advance.
    if (!response.nextNode) {
      this.sessions.delete(sessionId);
      this.emit('session_ended', { sessionId, treeId: session.treeId, at: Date.now() });
      return { step: null, ended: true };
    }

    const next = tree.nodes.find((n) => n.id === response.nextNode);
    if (!next) {
      this.sessions.delete(sessionId);
      this.emit('session_ended', { sessionId, treeId: session.treeId, at: Date.now() });
      return { step: null, ended: true };
    }

    session.currentNode = next.id;
    this.emit('node_advanced', { sessionId, treeId: session.treeId, node: next.id, at: Date.now() });
    return this._buildStep(tree, next, context);
  }

  /** End a session explicitly. */
  endSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      this.sessions.delete(sessionId);
      this.emit('session_ended', { sessionId, treeId: session.treeId, at: Date.now() });
    }
  }

  /** All active sessions. */
  get activeSessions(): ReadonlyArray<string> {
    return [...this.sessions.keys()];
  }

  /** Clear all trees and sessions. */
  clear(): void {
    this.trees.clear();
    this.sessions.clear();
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private _buildStep(tree: DialogueTreeDef, node: DialogueNode, context: DialogueContext): DialogueResult {
    const available = node.responses.filter((r) => this._checkConditions(r.conditions, context));
    if (available.length === 0 && !node.autoAdvance) {
      return { step: { node, availableResponses: [] }, ended: true };
    }
    return { step: { node, availableResponses: available }, ended: false };
  }

  private _checkConditions(
    conditions: ReadonlyArray<DialogueCondition>,
    context: DialogueContext,
  ): boolean {
    for (const c of conditions) {
      switch (c.type) {
        case 'quest_state':
          if (!c.questId || !c.requiredState) return false;
          if (context.questStates.get(c.questId) !== c.requiredState) return false;
          break;
        case 'reputation':
          if (!c.regionId || c.minStanding === undefined) return false;
          const standing = context.reputations.get(c.regionId) ?? 0;
          if (standing < c.minStanding) return false;
          break;
        case 'tag_state':
          if (c.requiredTags !== undefined && (context.tagMask & c.requiredTags) !== c.requiredTags) return false;
          if (c.forbiddenTags !== undefined && (context.tagMask & c.forbiddenTags) !== 0n) return false;
          break;
        case 'gold_check':
          if (c.minGold !== undefined && context.gold < c.minGold) return false;
          break;
        case 'item_check':
          if (!c.itemId) return false;
          const count = context.inventoryCounts.get(c.itemId) ?? 0;
          if (count < (c.minQuantity ?? 1)) return false;
          break;
        case 'flag':
          if (!c.flag) return false;
          if (context.flags.get(c.flag) !== true) return false;
          break;
        case 'min_level':
          if (c.minLevel !== undefined && context.level < c.minLevel) return false;
          break;
      }
    }
    return true;
  }

  private _applyEffect(effect: DialogueEffect, context: DialogueContext): void {
    switch (effect.type) {
      case 'grant_quest':
        if (effect.questId) {
          this.emit('quest_granted', {
            sessionId: '',
            treeId: '',
            questId: effect.questId,
            grantedBy: context.playerId,
            at: Date.now(),
          });
        }
        break;
      case 'open_vendor':
        if (effect.vendorId) {
          this.emit('vendor_opened', {
            vendorId: effect.vendorId,
            openedBy: context.playerId,
            at: Date.now(),
          });
        }
        break;
      case 'apply_status_effect':
        if (effect.effectId) {
          this.emit('status_effect_applied', {
            effectId: effect.effectId,
            targetId: context.playerId,
            appliedBy: 'dialogue',
            at: Date.now(),
          });
        }
        break;
      case 'trigger_world_event':
        if (effect.eventId) {
          this.emit('world_event_triggered', {
            eventId: effect.eventId,
            triggeredBy: context.playerId,
            at: Date.now(),
          });
        }
        break;
      case 'set_flag':
        if (effect.flag) {
          this.emit('flag_set', {
            flag: effect.flag,
            playerId: context.playerId,
            at: Date.now(),
          });
        }
        break;
      case 'voice_line':
        if (effect.voiceLineId) {
          this.emit('voice_line_played', {
            voiceLineId: effect.voiceLineId,
            speaker: context.playerId,
            at: Date.now(),
          });
        }
        break;
      case 'custom':
        if (effect.payload) {
          this.emit('dialogue_custom', {
            playerId: context.playerId,
            ...effect.payload,
          });
        }
        break;
    }
  }
}

/** Build a dialogue condition. */
export function makeDialogueCondition(def: {
  readonly id: string;
  readonly type: DialogueConditionType;
  readonly questId?: string;
  readonly requiredState?: 'available' | 'active' | 'completed' | 'rewarded';
  readonly regionId?: string;
  readonly minStanding?: number;
  readonly requiredTags?: TagMask;
  readonly forbiddenTags?: TagMask;
  readonly minGold?: number;
  readonly itemId?: string;
  readonly minQuantity?: number;
  readonly flag?: string;
  readonly minLevel?: number;
}): DialogueCondition {
  return {
    id: def.id,
    type: def.type,
    questId: def.questId,
    requiredState: def.requiredState,
    regionId: def.regionId,
    minStanding: def.minStanding,
    requiredTags: def.requiredTags,
    forbiddenTags: def.forbiddenTags,
    minGold: def.minGold,
    itemId: def.itemId,
    minQuantity: def.minQuantity,
    flag: def.flag,
    minLevel: def.minLevel,
  };
}

/** Build a dialogue effect. */
export function makeDialogueEffect(def: {
  readonly id: string;
  readonly type: DialogueEffectType;
  readonly questId?: string;
  readonly vendorId?: string;
  readonly effectId?: string;
  readonly eventId?: string;
  readonly flag?: string;
  readonly voiceLineId?: string;
  readonly payload?: Record<string, unknown>;
}): DialogueEffect {
  return {
    id: def.id,
    type: def.type,
    questId: def.questId,
    vendorId: def.vendorId,
    effectId: def.effectId,
    eventId: def.eventId,
    flag: def.flag,
    voiceLineId: def.voiceLineId,
    payload: def.payload,
  };
}

/** Build a dialogue node. */
export function makeDialogueNode(def: {
  readonly id: DialogueNodeId;
  readonly speaker: string;
  readonly text: string;
  readonly responses?: ReadonlyArray<DialogueResponse>;
  readonly voiceLineId?: string;
  readonly autoAdvance?: boolean;
  readonly autoAdvanceDelayMs?: number;
}): DialogueNode {
  return {
    id: def.id,
    speaker: def.speaker,
    text: def.text,
    voiceLineId: def.voiceLineId,
    autoAdvance: def.autoAdvance ?? false,
    autoAdvanceDelayMs: def.autoAdvanceDelayMs,
    responses: def.responses ?? [],
  };
}

/** Build a dialogue response. */
export function makeDialogueResponse(def: {
  readonly id: DialogueResponseId;
  readonly text: string;
  readonly conditions?: ReadonlyArray<DialogueCondition>;
  readonly effects?: ReadonlyArray<DialogueEffect>;
  readonly nextNode?: DialogueNodeId | null;
}): DialogueResponse {
  return {
    id: def.id,
    text: def.text,
    conditions: def.conditions ?? [],
    effects: def.effects ?? [],
    nextNode: def.nextNode ?? null,
  };
}

/** Build a dialogue tree. */
export function makeDialogueTree(def: {
  readonly id: DialogueTreeId;
  readonly speaker: string;
  readonly startNode: DialogueNodeId;
  readonly nodes: ReadonlyArray<DialogueNode>;
}): DialogueTreeDef {
  return { id: def.id, speaker: def.speaker, startNode: def.startNode, nodes: [...def.nodes] };
}
