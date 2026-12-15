/**
 * Proximity `[E]` for the RP layer — one press, nearest relevant target.
 *
 * Priority is fixed and documented here because two prompts can matter in
 * the same spot: a constable reaching a wanted player arrests, a donor
 * reaching a begging player gives, and the fixed posts (notice board,
 * calling post) answer when no PLAYER is in reach. All lookups are injected
 * (this file carries no domain vocabulary of its own — the leakage ratchet
 * stays put); the composition root supplies the finders and the actions.
 */

import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';

export interface RPInteractConfig {
  isConnected: () => boolean;
  isInGame: () => boolean;
  getLocalPlayerXZ: () => { x: number; z: number } | null;
  findDonateTarget: () => string | null;
  findArrestTarget: () => string | null;
  isNearBoard: (x: number, z: number) => boolean;
  isNearCallingPost: (x: number, z: number) => boolean;
  onDonate: (targetPlayerId: string) => void;
  onArrest: (targetPlayerId: string) => void;
  onOpenBoard: () => void;
  onOpenCallingPost: () => void;
}

export class RPInteract {
  private readonly keyHandler: (event: KeyboardEvent) => void;

  constructor(private readonly config: RPInteractConfig) {
    this.keyHandler = (event) => this.handleKeyDown(event);
    window.addEventListener('keydown', this.keyHandler, true);
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!isActionBindingActive(event, 'interact')) return;
    if (!this.config.isConnected() || !this.config.isInGame()) return;

    const arrestTarget = this.config.findArrestTarget();
    if (arrestTarget) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.config.onArrest(arrestTarget);
      return;
    }

    const donateTarget = this.config.findDonateTarget();
    if (donateTarget) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.config.onDonate(donateTarget);
      return;
    }

    const player = this.config.getLocalPlayerXZ();
    if (!player) return;
    if (this.config.isNearBoard(player.x, player.z)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.config.onOpenBoard();
      return;
    }
    if (this.config.isNearCallingPost(player.x, player.z)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.config.onOpenCallingPost();
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.keyHandler, true);
  }
}
