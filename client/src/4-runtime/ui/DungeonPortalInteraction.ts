/**
 * Dungeon portal interaction (entry in the overworld/hub, return in a dungeon).
 *
 * The frontier director is only active while the overworld game mode is
 * running. The HUB runs the same server map under mode `ffa`, so the director is
 * inactive there — which used to leave the hub with no portal interaction at
 * all. The dungeon runs under its own map, also without the director.
 *
 * The split is by MAP, never by portal id: overworld/hub -> entry portals,
 * dungeon -> that dungeon's return portal.
 */

import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import { getDungeonPortalsForMap, type DungeonPortalDefinition } from '@shared/contracts';

export interface DungeonPortalResultPayload {
  ok: boolean;
  portalId?: string;
  dungeonId?: string;
  reason?: string;
  message?: string;
}

export interface DungeonPortalInteractionConfig {
  getSessionMap: () => string | null;
  isConnected: () => boolean;
  isInGame: () => boolean;
  /** Injected so this generic interaction does not name a domain HUD module. */
  getLocalPlayerXZ: () => { x: number; z: number } | null;
  sendEnterDungeonPortal: (portalId: string) => void;
  notify: (message: string, seconds?: number) => void;
  subscribePortalResult: (cb: (payload: DungeonPortalResultPayload) => void) => () => void;
  subscribeGameStart: (cb: () => void) => () => void;
}

export class DungeonPortalInteraction {
  private readonly config: DungeonPortalInteractionConfig;
  private readonly keyHandler: (event: KeyboardEvent) => void;
  private readonly unsubscribePortalResult: () => void;
  private readonly unsubscribeGameStart: () => void;
  private pendingPortalId: string | null = null;

  constructor(config: DungeonPortalInteractionConfig) {
    this.config = config;
    this.keyHandler = (event) => this.handleKeyDown(event);
    window.addEventListener('keydown', this.keyHandler, true);
    this.unsubscribePortalResult = config.subscribePortalResult((payload) => this.handleResult(payload));
    this.unsubscribeGameStart = config.subscribeGameStart(() => {
      this.pendingPortalId = null;
    });
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!isActionBindingActive(event, 'interact')) return;
    if (!this.config.isConnected() || !this.config.isInGame()) return;

    const portals = getDungeonPortalsForMap(this.config.getSessionMap());
    if (portals.length === 0) return;

    const player = this.config.getLocalPlayerXZ();
    if (!player) return;

    const portal = findNearestPortalInRange(player.x, player.z, portals);
    if (!portal) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    if (this.pendingPortalId !== null) return;

    this.pendingPortalId = portal.id;
    this.config.notify(`Opening ${portal.label}...`, 2);
    this.config.sendEnterDungeonPortal(portal.id);
  }

  private handleResult(payload: DungeonPortalResultPayload | null | undefined): void {
    if (!payload) return;

    if (payload.ok === true) {
      this.config.notify(
        payload.dungeonId ? `Entering ${payload.dungeonId}...` : 'Instance ready.',
        2,
      );
      return;
    }

    this.pendingPortalId = null;
    this.config.notify(payload.message ?? 'Could not enter that dungeon.', 3);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.keyHandler, true);
    this.unsubscribePortalResult();
    this.unsubscribeGameStart();
    this.pendingPortalId = null;
  }
}

function findNearestPortalInRange(
  x: number,
  z: number,
  portals: readonly DungeonPortalDefinition[],
): DungeonPortalDefinition | null {
  let nearest: DungeonPortalDefinition | null = null;
  let bestDistanceSq = Infinity;
  for (const portal of portals) {
    const dx = x - portal.x;
    const dz = z - portal.z;
    const distanceSq = dx * dx + dz * dz;
    if (distanceSq <= portal.interactRadius * portal.interactRadius && distanceSq < bestDistanceSq) {
      bestDistanceSq = distanceSq;
      nearest = portal;
    }
  }
  return nearest;
}