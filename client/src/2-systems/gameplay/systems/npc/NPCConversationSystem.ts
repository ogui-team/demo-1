/**
 * NPCConversationSystem — classic RPG conversation flow with quest-giving NPCs.
 *
 * States:
 *   idle         — not talking to anyone
 *   talking      — in conversation with an NPC (chitchat / quest offer / turn-in)
 *
 * When the player talks to an NPC, the system:
 *   1. Looks up quests offered by this NPC (from `FRONTIER_QUESTS` by `giverNpcId`)
 *   2. Filters by quest availability (available to accept, ready to claim)
 *   3. Renders dialogue text + options through the UI adapter
 *
 * Actions:
 *   chitchat   → show NPC flavour text, stay in conversation
 *   accept     → send `quest_accept` for the selected quest
 *   claim      → send `quest_claim` for the selected quest
 *   leave      → close conversation, return to idle
 *
 * Layer: 2-systems. Imports only from @shared/contracts and 1-kernel.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { QuestDefinition, QuestState, QuestView } from '@shared/contracts';
import { FRONTIER_QUESTS, isChatChannel } from '@shared/contracts';

interface NPCConversationNetworkAdapter {
  /** Send a quest accept intent to the server. */
  sendQuestAccept(questId: string): void;
  /** Send a quest claim intent to the server. */
  sendQuestClaim(questId: string): void;
  /** Send a quest visit intent to the server (talk to NPC to progress visit objective). */
  sendQuestVisit(npcId: string): void;
  /** The player asked to trade with this NPC — open the vendor shop. */
  onTrade?: (npcId: string) => void;
}

interface NPCConversationUIAdapter {
  /** Open the conversation box with the given dialogue and options. */
  openConversation(npcId: string, npcLabel: string, dialogue: string, options: ConversationOption[]): void;
  /** Close the conversation box. */
  closeConversation(): void;
  /** Show a transient message (quest accepted, turned in, etc.). */
  showMessage(text: string): void;
}

export type ConversationOptionKind = 'chitchat' | 'accept' | 'claim' | 'leave' | 'trade';

export interface ConversationOption {
  kind: ConversationOptionKind;
  label: string;
  questId?: string;
  enabled: boolean;
  hint?: string;
}

/** Conversation state. */
interface ConversationState {
  mode: 'idle' | 'talking';
  npcId: string | null;
  npcLabel: string;
  dialogue: string;
  options: ConversationOption[];
}

export interface NPCConversationDiagnostics {
  currentNPC: string | null;
  inConversation: boolean;
  questsOffered: number;
}

export class NPCConversationSystem {
  private readonly network: NPCConversationNetworkAdapter;
  private readonly ui: NPCConversationUIAdapter;
  private state: ConversationState = {
    mode: 'idle',
    npcId: null,
    npcLabel: '',
    dialogue: '',
    options: [],
  };
  /** Quest views keyed by quest id — injected by the bootstrap layer. */
  private questViews: Map<string, QuestView> = new Map();
  /** NPC dialogue flavour text. */
  private readonly dialogue: Map<string, string[]> = new Map();

  constructor(network: NPCConversationNetworkAdapter, ui: NPCConversationUIAdapter) {
    this.network = network;
    this.ui = ui;
    this.setupDialogue();
  }

  private setupDialogue(): void {
    this.dialogue.set('npc_sunwell_bounty_board', [
      "The board pays for bodies. Bring me proof of fifty slain, and I'll pay you.",
      "Every corpse brings coin. Every corpse brings fame.",
      "The frontier is dangerous. Someone needs to thin the herd.",
    ]);
    this.dialogue.set('npc_sunwell_smith', [
      "I forge steel and refine elixirs. The King's road needs sharp blades.",
      "Pay me, and I'll set aside a commission for your weapon.",
      "A well-kept edge keeps you alive longer than luck.",
    ]);
    this.dialogue.set('npc_castle_king', [
      "Hail, traveler. The caravan road to Castle Gate is long and dangerous.",
      "Prove yourself in the frontier, and I will authorise your departure.",
      "The caravan carries more than gold — it carries hope for the settlements.",
    ]);
    this.dialogue.set('npc_castle_guard', [
      "The gates stay shut to those the King has not met. Speak to him at Castle Gate.",
      "Every traveler passes through my hands — name and business, please.",
      "The caravan road north is open only to those the King authorises.",
    ]);
    this.dialogue.set('npc_sunwell_merchant', [
      "Wares fresh from the caravan. Take a look, see if anything takes your fancy.",
      "Steel, powder, and elixir — everything a frontier traveler needs.",
      "Fair prices for honest coin. The caravan road pays better than banditry.",
    ]);
    this.dialogue.set('skyclasp_warden', [
      "The Skyclasp rises above the world. The obelisk at its peak is the only way up.",
      "Climb the island. Stand where the ward stands. Prove you can reach the sky.",
      "Few make it to the Sunspire. Fewer still remember the way down.",
    ]);
  }

  /** Get a random dialogue line for an NPC. */
  private getDialogue(npcId: string): string {
    const lines = this.dialogue.get(npcId);
    if (!lines || lines.length === 0) return "...";
    return lines[Math.floor(Math.random() * lines.length)];
  }

  /** Set the quest views for this player (called by the bootstrap layer on QUEST_STATE). */
  setQuestViews(views: QuestView[]): void {
    this.questViews.clear();
    for (const view of views) {
      this.questViews.set(view.id, view);
    }
  }

  /** Start a conversation with the given NPC. */
  startConversation(npcId: string, npcLabel: string): void {
    if (this.state.mode === 'talking') return;

    // Send a visit intent so the server records proximity (progresses visit objectives).
    this.network.sendQuestVisit(npcId);

    const dialogue = this.getDialogue(npcId);
    const options = this.buildOptions(npcId);

    this.state = {
      mode: 'talking',
      npcId,
      npcLabel,
      dialogue,
      options,
    };

    this.ui.openConversation(npcId, npcLabel, dialogue, options);
  }

  /** End the conversation. */
  endConversation(): void {
    if (this.state.mode === 'idle') return;
    this.state = {
      mode: 'idle',
      npcId: null,
      npcLabel: '',
      dialogue: '',
      options: [],
    };
    this.ui.closeConversation();
  }

  /** Handle a player selecting a conversation option. */
  selectOption(option: ConversationOption): void {
    if (this.state.mode !== 'talking') return;

    switch (option.kind) {
      case 'chitchat': {
        // Show a new random line and rebuild options.
        const dialogue = this.getDialogue(this.state.npcId!);
        const options = this.buildOptions(this.state.npcId!);
        this.state.dialogue = dialogue;
        this.state.options = options;
        this.ui.openConversation(
          this.state.npcId!,
          this.state.npcLabel,
          dialogue,
          options,
        );
        break;
      }
      case 'accept': {
        if (!option.questId) return;
        this.network.sendQuestAccept(option.questId);
        this.ui.showMessage(`Quest accepted: ${option.label}`);
        this.endConversation();
        break;
      }
      case 'claim': {
        if (!option.questId) return;
        this.network.sendQuestClaim(option.questId);
        this.ui.showMessage(`Quest turned in: ${option.label}`);
        this.endConversation();
        break;
      }
      case 'leave':
        this.endConversation();
        break;
      case 'trade':
        this.network.onTrade?.(this.state.npcId!);
        this.endConversation();
        break;
      default:
        return;
    }
  }

  /** Build conversation options for the current NPC based on quest state. */
  private buildOptions(npcId: string): ConversationOption[] {
    const options: ConversationOption[] = [];

    // Always offer chitchat.
    options.push({
      kind: 'chitchat',
      label: 'Chitchat',
      enabled: true,
    });

    // Find quests offered by this NPC.
    const offered = FRONTIER_QUESTS.filter((q) => q.giverNpcId === npcId);

    // Separate into accept-able and claim-able.
    const toAccept: QuestDefinition[] = [];
    const toClaim: QuestDefinition[] = [];

    for (const quest of offered) {
      const view = this.questViews.get(quest.id);
      if (!view) {
        // Quest not seen yet — available to accept.
        toAccept.push(quest);
      } else if (view.state === 'available') {
        toAccept.push(quest);
      } else if (view.state === 'ready') {
        toClaim.push(quest);
      }
      // 'active', 'claimed', 'locked' → not actionable from conversation.
    }

    // The Sunwell Merchant is also a vendor: Trade sits alongside his quests.
    // Exactly four settings — chitchat, quest(s), trade, leave — self explanatory.
    if (npcId === 'npc_sunwell_merchant') {
      options.push({
        kind: 'trade',
        label: 'Trade',
        enabled: true,
      });
    }

    for (const quest of toAccept) {
      options.push({
        kind: 'accept',
        label: `Accept: ${quest.title}`,
        questId: quest.id,
        enabled: true,
        hint: quest.summary,
      });
    }

    // Always offer leave.
    options.push({
      kind: 'leave',
      label: 'Leave',
      enabled: true,
    });

    return options;
  }

  /** Check whether a quest is available to accept from this NPC. */
  isQuestAcceptable(questId: string): boolean {
    const quest = FRONTIER_QUESTS.find((q) => q.id === questId);
    if (!quest) return false;
    const view = this.questViews.get(questId);
    return !view || view.state === 'available';
  }

  /** Is the conversation currently open? */
  isInConversation(): boolean {
    return this.state.mode === 'talking';
  }

  /** The id of the NPC currently being talked to, or null. */
  getCurrentNPC(): string | null {
    return this.state.npcId;
  }

  /** Check whether a quest is ready to claim. */
  isQuestClaimable(questId: string): boolean {
    const view = this.questViews.get(questId);
    return !!view && view.state === 'ready';
  }

  /** Get diagnostics. */
  getDiagnostics(): NPCConversationDiagnostics {
    return {
      currentNPC: this.state.npcId,
      inConversation: this.state.mode === 'talking',
      questsOffered: this.state.options.filter((o) => o.kind === 'accept' || o.kind === 'claim').length,
    };
  }
}
