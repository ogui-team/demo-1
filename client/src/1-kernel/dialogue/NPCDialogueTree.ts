/**
 * NPCDialogueTree — branched NPC dialog trees.
 *
 * Each dialog is a directed graph of nodes. A node carries the NPC's text and
 * a set of player responses. Each response carries conditions (quest state,
 * required tags, item checks) and effects (offer quest, start shop, trigger
 * voice line via PseudoVoiceSynth event, set flags).
 *
 * Deterministic: node traversal depends only on blackboard-like flags and
 * quest state supplied by the caller. No Math.random, no wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { EventBus } from '@engine/0-foundation/public-api';
import type { QuestState } from '../quest/QuestEngineCore';

export type DialogNodeId = string;
export type ResponseId = string;
export type DialogFlag = string;

export interface DialogResponse {
  readonly id: ResponseId;
  readonly text: string;
  /** Conditions that must all hold for this response to appear. */
  readonly conditions: ReadonlyArray<DialogCondition>;
  /** Effects fired when the player selects this response. */
  readonly effects: ReadonlyArray<DialogEffect>;
  /** Next node id to jump to, or null to end the dialog. */
  readonly nextNode: DialogNodeId | null;
}

export interface DialogCondition {
  readonly type: 'quest_state' | 'flag' | 'has_item' | 'min_level';
  readonly questId?: string;
  readonly state?: QuestState;
  readonly flag?: DialogFlag;
  readonly itemId?: string;
  readonly minLevel?: number;
}

export interface DialogEffect {
  readonly type: 'offer_quest' | 'start_shop' | 'set_flag' | 'clear_flag' | 'voice_line' | 'custom';
  readonly questId?: string;
  readonly flag?: DialogFlag;
  readonly voiceLineId?: string;
  readonly payload?: Record<string, unknown>;
}

export interface DialogNode {
  readonly id: DialogNodeId;
  readonly npcId: string;
  /** NPC text to display. */
  readonly text: string;
  /** Optional voice line id for the PseudoVoiceSynth. */
  readonly voiceLineId?: string;
  readonly responses: ReadonlyArray<DialogResponse>;
  /** When true, the dialog ends after showing this node (no responses needed). */
  readonly autoEnd?: boolean;
}

export interface DialogueTreeDef {
  readonly npcId: string;
  readonly startNode: DialogNodeId;
  readonly nodes: ReadonlyArray<DialogNode>;
}

export interface DialogueContext {
  /** NPC being spoken to. */
  readonly npcId: string;
  /** Player character id. */
  readonly playerId: string;
  /** Character level (for min_level conditions). */
  readonly level: number;
  /** Quest states keyed by quest id. */
  readonly questStates: ReadonlyMap<string, QuestState>;
  /** Dialog flags keyed by flag name. */
  readonly flags: ReadonlyMap<DialogFlag, boolean>;
  /** Item ids the player carries. */
  readonly inventory: ReadonlyArray<string>;
}

export interface DialogueStep {
  readonly node: DialogNode;
  readonly availableResponses: ReadonlyArray<DialogResponse>;
}

export interface DialogueResult {
  readonly step: DialogueStep | null;
  /** True when the dialog has ended. */
  readonly ended: boolean;
}

export class NPCDialogueTree {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly trees = new Map<string, DialogueTreeDef>();
  /** Active sessions: sessionId -> { npcId, playerId, currentNode }. */
  private readonly sessions = new Map<string, { npcId: string; playerId: string; currentNode: DialogNodeId }>();

  constructor(eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
  }

  /** Subscribe to dialogue events (dialog_started, response_selected, dialog_ended). */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Register a dialogue tree definition for an NPC. */
  registerTree(def: DialogueTreeDef): void {
    this.trees.set(def.npcId, def);
  }

  /** Get a tree by npc id. */
  getTree(npcId: string): DialogueTreeDef | null {
    return this.trees.get(npcId) ?? null;
  }

  /**
   * Start a dialog session with an NPC. Returns the first step.
   * A session is keyed by (npcId, playerId).
   */
  startDialog(context: DialogueContext, sessionId: string): DialogueResult {
    const tree = this.trees.get(context.npcId);
    if (!tree) {
      return { step: null, ended: true };
    }
    const start = tree.nodes.find((n) => n.id === tree.startNode);
    if (!start) {
      return { step: null, ended: true };
    }

    this.sessions.set(sessionId, { npcId: context.npcId, playerId: context.playerId, currentNode: start.id });
    this.eventBus.emit('dialog_started', { npcId: context.npcId, playerId: context.playerId, node: start.id });

    return this._step(tree, start, context);
  }

  /** Continue an existing session by selecting a response. */
  selectResponse(
    sessionId: string,
    responseId: ResponseId,
    context: DialogueContext,
  ): DialogueResult {
    const session = this.sessions.get(sessionId);
    if (!session) return { step: null, ended: true };

    const tree = this.trees.get(session.npcId);
    if (!tree) return { step: null, ended: true };

    const node = tree.nodes.find((n) => n.id === session.currentNode);
    if (!node) return { step: null, ended: true };

    const response = node.responses.find((r) => r.id === responseId);
    if (!response) return { step: null, ended: true };

    // Check conditions against context.
    if (!this._checkConditions(response.conditions, context)) {
      return { step: null, ended: true };
    }

    // Fire effects.
    for (const effect of response.effects) {
      this._applyEffect(effect, context);
    }
    this.eventBus.emit('response_selected', {
      npcId: context.npcId,
      playerId: context.playerId,
      node: node.id,
      response: response.id,
    });

    // Advance to next node.
    if (!response.nextNode) {
      this.sessions.delete(sessionId);
      this.eventBus.emit('dialog_ended', { npcId: context.npcId, playerId: context.playerId });
      return { step: null, ended: true };
    }

    const next = tree.nodes.find((n) => n.id === response.nextNode);
    if (!next) {
      this.sessions.delete(sessionId);
      this.eventBus.emit('dialog_ended', { npcId: context.npcId, playerId: context.playerId });
      return { step: null, ended: true };
    }

    session.currentNode = next.id;
    return this._step(tree, next, context);
  }

  /** End a session explicitly. */
  endDialog(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      this.sessions.delete(sessionId);
      this.eventBus.emit('dialog_ended', { npcId: session.npcId, playerId: session.playerId });
    }
  }

  /** All active sessions. */
  get activeSessions(): readonly string[] {
    return [...this.sessions.keys()];
  }

  /** Clear all trees and sessions. */
  clear(): void {
    this.trees.clear();
    this.sessions.clear();
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private _step(
    tree: DialogueTreeDef,
    node: DialogNode,
    context: DialogueContext,
  ): DialogueResult {
    const available = node.responses.filter((r) => this._checkConditions(r.conditions, context));
    if (available.length === 0 && !node.autoEnd) {
      // No valid responses; end the dialog.
      const session = [...this.sessions.values()].find((s) => s.npcId === context.npcId && s.playerId === context.playerId);
      if (session) {
        this.sessions.delete(this._sessionKey(context.npcId, context.playerId));
      }
      this.eventBus.emit('dialog_ended', { npcId: context.npcId, playerId: context.playerId });
      return { step: { node, availableResponses: [] }, ended: true };
    }
    return { step: { node, availableResponses: available }, ended: false };
  }

  private _checkConditions(
    conditions: ReadonlyArray<DialogCondition>,
    context: DialogueContext,
  ): boolean {
    for (const c of conditions) {
      switch (c.type) {
        case 'quest_state':
          if (!c.questId || !c.state) return false;
          if (context.questStates.get(c.questId) !== c.state) return false;
          break;
        case 'flag':
          if (!c.flag) return false;
          if (context.flags.get(c.flag) !== true) return false;
          break;
        case 'has_item':
          if (!c.itemId) return false;
          if (!context.inventory.includes(c.itemId)) return false;
          break;
        case 'min_level':
          if (c.minLevel !== undefined && context.level < c.minLevel) return false;
          break;
      }
    }
    return true;
  }

  private _applyEffect(effect: DialogEffect, context: DialogueContext): void {
    switch (effect.type) {
      case 'set_flag':
        if (effect.flag) {
          this.eventBus.emit('dialog_flag_set', { npcId: context.npcId, playerId: context.playerId, flag: effect.flag });
        }
        break;
      case 'clear_flag':
        if (effect.flag) {
          this.eventBus.emit('dialog_flag_cleared', { npcId: context.npcId, playerId: context.playerId, flag: effect.flag });
        }
        break;
      case 'voice_line':
        if (effect.voiceLineId) {
          this.eventBus.emit('dialog_voice_line', {
            npcId: context.npcId,
            playerId: context.playerId,
            voiceLineId: effect.voiceLineId,
          });
        }
        break;
      case 'offer_quest':
        if (effect.questId) {
          this.eventBus.emit('quest_offered', { npcId: context.npcId, playerId: context.playerId, questId: effect.questId });
        }
        break;
      case 'start_shop':
        this.eventBus.emit('shop_opened', { npcId: context.npcId, playerId: context.playerId });
        break;
      case 'custom':
        if (effect.payload) {
          this.eventBus.emit('dialog_custom', { npcId: context.npcId, playerId: context.playerId, ...effect.payload });
        }
        break;
    }
  }

  private _sessionKey(npcId: string, playerId: string): string {
    return `${npcId}::${playerId}`;
  }
}

/** Helper: build a dialog condition. */
export function makeCondition(type: DialogCondition['type'], payload: Partial<DialogCondition>): DialogCondition {
  return { type, ...payload } as DialogCondition;
}

/** Helper: build a dialog effect. */
export function makeEffect(type: DialogEffect['type'], payload: Partial<DialogEffect>): DialogEffect {
  return { type, ...payload } as DialogEffect;
}

/** Helper: build a dialog node. */
export function makeDialogNode(def: {
  readonly id: DialogNodeId;
  readonly npcId: string;
  readonly text: string;
  readonly responses?: ReadonlyArray<DialogResponse>;
  readonly voiceLineId?: string;
  readonly autoEnd?: boolean;
}): DialogNode {
  return {
    id: def.id,
    npcId: def.npcId,
    text: def.text,
    voiceLineId: def.voiceLineId,
    autoEnd: def.autoEnd ?? false,
    responses: def.responses ?? [],
  };
}

/** Helper: build a dialog response. */
export function makeDialogResponse(def: {
  readonly id: ResponseId;
  readonly text: string;
  readonly conditions?: ReadonlyArray<DialogCondition>;
  readonly effects?: ReadonlyArray<DialogEffect>;
  readonly nextNode?: DialogNodeId | null;
}): DialogResponse {
  return {
    id: def.id,
    text: def.text,
    conditions: def.conditions ?? [],
    effects: def.effects ?? [],
    nextNode: def.nextNode ?? null,
  };
}
