/**
 * NPCIntegration — wires NPC proximity, conversation UI, quest state, and
 * caravan gating together for the Aurelia Frontier experience.
 *
 * Flow:
 *   1. NPCProximitySystem scans player position vs AURELIA_NPCS each frame
 *   2. When in range, a "Press E to talk" prompt appears
 *   3. E opens NPCConversationUI with chitchat / accept quest / turn in / leave
 *   4. Quest accept/claim sends gameplay commands to the server
 *   5. Caravan start is gated behind frontier_supply_the_caravan being claimed
 *
 * Layer: 4-runtime (composition). Imports from 2-systems, 3-network, 1-kernel,
 * and @shared/contracts.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { QuestView, CaravanInstance } from '@shared/contracts';
import { AURELIA_NPCS } from '@shared/contracts';
import { NPCProximitySystem } from '@engine/2-systems/gameplay/systems/npc/NPCProximitySystem';
import { NPCConversationSystem } from '@engine/2-systems/gameplay/systems/npc/NPCConversationSystem';
import { NPCConversationUI } from '@engine/4-runtime/ui/NPCConversationUI';
import type { MumblePort } from '@engine/2-systems/gameplay/systems/audio/MumbleSpeech';
import type { MultiplayerClient } from '@engine/3-network/network/MultiplayerClient';

interface NPCIntegrationPorts {
  inputRouter: { isPointerLocked?: () => boolean };
  multiplayerClient: MultiplayerClient;
  getPlayerPosition: () => { x: number; z: number } | undefined;
  caravanSystem: {
    startConvoy: (convoyId: string, ownerId: string, waypointId?: string) => CaravanInstance | null;
    setConvoyGate: (gate: () => boolean) => void;
  };
  localPlayerId: string;
  /** Optional mumble port for voiced dialogue (typed out letter by letter). */
  mumble?: MumblePort;
}

export class NPCIntegration {
  private readonly proximity: NPCProximitySystem;
  private readonly ui: NPCConversationUI;
  private readonly conversation: NPCConversationSystem;
  private readonly ports: NPCIntegrationPorts;
  private readonly disposers: Array<() => void> = [];
  private talkPromptVisible = false;

  constructor(ports: NPCIntegrationPorts) {
    this.ports = ports;

    this.ui = new NPCConversationUI({ mumble: ports.mumble });
    this.conversation = new NPCConversationSystem(
      {
        sendQuestAccept: (questId) => {
          ports.multiplayerClient.sendGameplayCommand('quest_accept', { questId });
        },
        sendQuestClaim: (questId) => {
          ports.multiplayerClient.sendGameplayCommand('quest_claim', { questId });
        },
        sendQuestVisit: (npcId) => {
          ports.multiplayerClient.sendGameplayCommand('quest_visit', { npcId });
        },
      },
      {
        openConversation: (npcId, npcLabel, dialogue, options) => {
          this.ui.open(npcId, npcLabel, dialogue, options);
        },
        closeConversation: () => {
          this.ui.close();
        },
        showMessage: (text) => {
          this.ui.showMessage(text);
        },
      },
    );

    this.ui.onSelect = (option) => {
      this.conversation.selectOption(option);
    };

    this.proximity = new NPCProximitySystem({
      getPlayerPosition: ports.getPlayerPosition,
      onNPCHear: (npcId) => {
        this.talkPromptVisible = true;
      },
      onNPCLeave: (npcId) => {
        this.talkPromptVisible = false;
        if (this.conversation.isInConversation() && this.conversation.getCurrentNPC() === npcId) {
          this.conversation.endConversation();
        }
      },
    });

    this.wireEKey();
    this.wireQuestState();
    this.wireCaravanGate();

    console.log('[NPC] NPCIntegration registered');
  }

  private wireEKey(): void {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'e' && event.key !== 'E') return;
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;

      // Don't open NPC conversation while chat is focused.
      const chatIntegration = (window as any).__chatIntegration;
      if (chatIntegration?.getChatSystem?.().isFocused?.()) return;

      // Don't open while already in a conversation.
      if (this.conversation.isInConversation()) return;

      const npcId = this.proximity.getCurrentNPC();
      if (!npcId) return;

      const npc = AURELIA_NPCS.find((n) => n.id === npcId);
      if (!npc) return;

      event.preventDefault();
      event.stopImmediatePropagation();

      this.conversation.startConversation(npcId, npc.label);
    };
    document.addEventListener('keydown', handler, true);
    this.disposers.push(() => document.removeEventListener('keydown', handler, true));
  }

  private wireQuestState(): void {
    gameBus.on('QUEST_STATE', ({ quests }: { quests: QuestView[] }) => {
      this.conversation.setQuestViews(quests);
    });
  }

  private wireCaravanGate(): void {
    const caravan = this.ports.caravanSystem;
    caravan.setConvoyGate(() => {
      // Caravan is unlocked once frontier_supply_the_caravan is claimed.
      return this.conversation.isQuestClaimable('frontier_supply_the_caravan');
    });
  }

  /** Call once per frame to update proximity detection. */
  update(dt: number): void {
    this.proximity.update(dt);
  }

  /** Get the current proximity result (for rendering a talk prompt). */
  getProximityResult() {
    return this.proximity.getCurrentNPCResult();
  }

  /** Is the player currently near an NPC? */
  isNearNPC(): boolean {
    return this.talkPromptVisible;
  }

  /** Dispose everything. */
  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers.length = 0;
    this.ui.dispose();
  }
}

export function createNPCIntegration(ports: NPCIntegrationPorts): NPCIntegration {
  return new NPCIntegration(ports);
}
