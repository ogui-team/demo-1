<<<<<<< Updated upstream
import { type Vec3 } from '../sessionContracts';

export interface GameplayEvent {
  type: 'weapon_equip' | 'weapon_reload' | 'player_shoot' | 'use_ability';
  playerId?: string;
  shooterId?: string;
  weaponId?: string;
  equipment?: string[];
  origin?: Vec3;
  direction?: Vec3;
  hitId?: string | null;
  shotId?: string;
  abilityId?: string;
  cooldown?: number;
  movementIntent?: PlayerMovementIntent;
  timestamp: number;
  /**
   * Phase 3: the pack mob this shot connected with, if any.
   *
   * Carried on the shot rather than as its own event so a fast weapon cannot
   * pair the wrong hit with the wrong trigger pull — `shotId` is the
   * correlation key and it is already in this message.
   *
   * `mobGeneration` is the generation the raycast saw. `mobIndex` alone is not
   * enough: the index is a recycled slot, a shot takes a round trip, and the
   * mob can die and the slot be refilled before this confirmation reaches the
   * client. With the generation the client can tell "my hit landed" from "this
   * hit is about a mob that no longer exists".
   */
  mobHit?: { mobIndex: number; mobGeneration: number; mobDistance: number; damage: number };
  skillProgress?: { skillId: string; newLevel: number; newPoints: number; newXp: number };
}

export interface PlayerMovementIntent {
  horizontalImpulse: number;
  direction: Vec3;
  jump: boolean;
  crouch: boolean;
  verticalImpulse?: number;
=======
import { type Vec3 } from '../sessionContracts';

export interface GameplayEvent {
  type: 'weapon_equip' | 'weapon_reload' | 'player_shoot' | 'use_ability';
  playerId?: string;
  shooterId?: string;
  weaponId?: string;
  equipment?: string[];
  origin?: Vec3;
  direction?: Vec3;
  hitId?: string | null;
  shotId?: string;
  abilityId?: string;
  cooldown?: number;
  movementIntent?: PlayerMovementIntent;
  timestamp: number;
  /**
   * Phase 3: the pack mob this shot connected with, if any.
   *
   * Carried on the shot rather than as its own event so a fast weapon cannot
   * pair the wrong hit with the wrong trigger pull — `shotId` is the
   * correlation key and it is already in this message.
   *
   * `mobGeneration` is the generation the raycast saw. `mobIndex` alone is not
   * enough: the index is a recycled slot, a shot takes a round trip, and the
   * mob can die and the slot be refilled before this confirmation reaches the
   * client. With the generation the client can tell "my hit landed" from "this
   * hit is about a mob that no longer exists".
   */
  mobHit?: { mobIndex: number; mobGeneration: number; mobDistance: number; damage: number };
  /** Nach erfolgreichem Skill-Cast: aktualisierter Skill-Progress (Server-Authority). */
  skillProgress?: { skillId: string; newLevel?: number; newPoints?: number; newXp?: number };
}

export interface PlayerMovementIntent {
  horizontalImpulse: number;
  direction: Vec3;
  jump: boolean;
  crouch: boolean;
  verticalImpulse?: number;
>>>>>>> Stashed changes
}