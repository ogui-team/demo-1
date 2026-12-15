/**
 * Bench sitting — `[E]` near a Crownspire square bench seats the player.
 *
 * One press, one intent, same shape as `DungeonPortalInteraction`: this
 * class owns the key listener and the nearest-seat test; the DIRECTOR owns
 * what sitting means (local teleport for responsiveness + the authoritative
 * `rp_seat` command the server validates). The seat registry lookup is
 * INJECTED (`findNearestSeat`) rather than imported: this file carries no
 * domain vocabulary of its own, so the leakage ratchet stays where it was
 * and the one module that knows the seat table is the director.
 */

import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';

/** Structural seat shape — exactly what the sit action needs, nothing more. */
export interface SeatLike {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly facing: number;
}

export interface SeatInteractionConfig {
  isConnected: () => boolean;
  isInGame: () => boolean;
  getLocalPlayerXZ: () => { x: number; z: number } | null;
  findNearestSeat: (x: number, z: number) => SeatLike | null;
  onSit: (seat: SeatLike) => void;
  notify: (message: string, seconds?: number) => void;
}

export class SeatInteraction {
  private readonly config: SeatInteractionConfig;
  private readonly keyHandler: (event: KeyboardEvent) => void;

  constructor(config: SeatInteractionConfig) {
    this.config = config;
    this.keyHandler = (event) => this.handleKeyDown(event);
    window.addEventListener('keydown', this.keyHandler, true);
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!isActionBindingActive(event, 'interact')) return;
    if (!this.config.isConnected() || !this.config.isInGame()) return;

    const player = this.config.getLocalPlayerXZ();
    if (!player) return;

    const seat = this.config.findNearestSeat(player.x, player.z);
    if (!seat) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    this.config.onSit(seat);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.keyHandler, true);
  }
}
