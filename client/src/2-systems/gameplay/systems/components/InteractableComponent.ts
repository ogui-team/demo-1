/**
 * InteractableComponent
 *
 * Data component attached to entities that can be interacted with in the world.
 * Stored on an Entity via:
 *   entity.addComponent({
 *     name: 'interactable',
 *     data: createInteractableComponent({ ... }) as unknown as Record<string, any>,
 *   });
 *
 * Consumed by:
 *   - ProximityInteraction  — scans for nearby highlightable entities
 *   - PickupSystem          — reads pickupable + itemId on E-key press
 *   - HighlightSystem       — reads highlightColor for visual override
 *
 * Does NOT contain gameplay state. It is pure declaration.
 */

export type InteractionType = 'item' | 'physics' | 'door' | 'npc';

export interface InteractableComponent {
  /** Discriminator — always 'interactable'. */
  readonly type: 'interactable';

  /** Semantic category used by systems to filter interaction types. */
  interactionType: InteractionType;

  /**
   * Whether this entity can be picked up via the PickupSystem (E key).
   * Set to false for doors, buttons, NPCs that need custom handling.
   */
  pickupable: boolean;

  /**
   * Whether this entity should receive a visual highlight when nearby or targeted.
   * Set to false to participate in other interactions without visual noise.
   */
  highlightable: boolean;

  /**
   * THREE.js hex color for the box-outline highlight in proximity mode.
   * Defaults to amber (0xd4a850) when undefined.
   */
  highlightColor?: number;

  /**
   * THREE.js hex color for the held-state highlight (physgun-held).
   * Defaults to cyan (0x80d4ff) when undefined.
   */
  heldColor?: number;

  /**
   * Item ID passed to InventorySystem.addItem() on pickup.
   * Only required when interactionType === 'item' && pickupable === true.
   */
  itemId?: string;

  /** Quantity to grant on pickup. Defaults to 1. */
  quantity?: number;

  /**
   * Short label shown in the interaction prompt HUD (e.g. "Health Pack").
   * Falls back to itemId when omitted.
   */
  prompt?: string;

  /**
   * Epoch milliseconds before which this entity REFUSES pickup.
   *
   * THE SERVER ALREADY SENDS THIS, AND UNTIL NOW NOTHING READ IT.
   * `GameSession._placeLootDrop` stamps every drop with
   * `availableAt = now + PICKUP_COOLDOWN_MS` (2500 ms) and puts it in the
   * `WORLD_OBJECT_PLACE` metadata, with the comment "Replicated so the client can
   * grey out its own prompt at the same moment the server will accept. Advisory
   * only — the server decides." The client parsed it off the *rejection* path into
   * a field nobody read, and `spawnServerDrop` set `pickupable: true`
   * unconditionally — so the prompt appeared instantly and the first press was
   * refused with "Not ready yet." for 2.5 seconds after every drop.
   *
   * A TIMESTAMP, NOT A BOOLEAN, deliberately. The obvious shortcut is a
   * spawn-time `pickupable: availableAt <= Date.now()`, which is a snapshot taken
   * while the cooldown is still running and therefore always false — a field that
   * reads as current state and is stale the instant it is written. Whether this
   * entity may be taken is a question about NOW, so it has to be answered at press
   * time. See `PickupSystem.cooldownRemainingMs`.
   *
   * Absent means "no cooldown". It is absent for every mob drop, every
   * client-authoritative local drop, and anything the server did not stamp.
   */
  availableAt?: number;

  /**
   * Server-rolled frontier item metadata (v1/v2), preserved for UI/registration.
   * Server-authoritative drops carry this in world-object metadata and it is
   * passed through so clients can render unique labels and sync weapon visuals
   * after a confirmed pickup without re-rolling or inventing state.
   */
  metadata?: Record<string, unknown>;

  /**
   * Custom interaction hook for non-pickupable interactables (doors, NPCs,
   * buttons, tech-demo props). Invoked by PickupSystem/interaction dispatch when
   * the player presses the interact key on this target and it is not handled as a
   * pickup. Return true/void to consume the press; return false to let the chain
   * continue. May be async in implementations but callers should not await.
   */
  onInteract?: (ctx: { entityId: string; interactable: InteractableComponent }) => boolean | void;

  /** Optional action/state payload for custom interactables (e.g. doors). */
  action?: string;
  state?: Record<string, unknown>;

  /** Data-driven door behavior config (editor/prefab authored, runtime-interpreted). */
  door?: {
    /** Named child/part to rotate/slide (e.g. composite part name). */
    panelName?: string;
    /** Left panel name for double doors. */
    leftPanelName?: string;
    /** Right panel name for double doors. */
    rightPanelName?: string;
    /** Additional named parts that move rigidly with the primary panel/leaf. */
    panelParts?: string[];
    /** Additional named parts that move rigidly with the left leaf (double doors). */
    leftParts?: string[];
    /** Additional named parts that move rigidly with the right leaf (double doors). */
    rightParts?: string[];
    /** Optional local pivot point for swing rotation (mesh-local offset from panel origin). */
    hinge?: { x: number; y: number; z: number };
    /** Optional local pivot point for right/double-swing leaf. */
    hingeRight?: { x: number; y: number; z: number };
    /** Axis for swing/slide. Default 'y' for swing, 'x'/'z' as authored. */
    axis?: 'x' | 'y' | 'z';
    /** Swing angle in radians when open (per panel). */
    openAngle?: number;
    /**
     * Directional (push) door: the swing SIGN is chosen from which side the
     * player is on when it opens, so it always swings AWAY from the player.
     */
    directional?: boolean;
    /** Maximal opening angle (radians) for a directional door; defaults to |openAngle| or 90°. */
    maxAngle?: number;
    /** Opposite swing for right/second leaf when double. */
    openAngleRight?: number;
    /** Slide distance in local units when open. */
    slideDistance?: number;
    /** 'swing' | 'slide' | 'double_swing'. Default 'swing'. */
    mode?: 'swing' | 'slide' | 'double_swing';
    /** Initial open state. */
    open?: boolean;
    /** Locked doors cannot be toggled open by interaction. */
    locked?: boolean;
    /** Prompt shown when interaction is attempted while locked. */
    lockedPrompt?: string;
    /** Prompt when closed/open overrides. */
    promptClosed?: string;
    promptOpen?: string;
    /** Optional animation speed multiplier hint (runtime-defined). */
    speed?: number;
    /** Optional: auto-close delay in milliseconds after opening (0/undefined = stay open). */
    autoCloseMs?: number;
    /**
     * Optional: per-door re-interaction cooldown in milliseconds. The DOOR (not
     * the player) is gated — the timestamp lives on this door's own state, so
     * one door cooling down never blocks opening a different door.
     */
    cooldownMs?: number;
    /**
     * Optional: build a STATIC frame (two posts + lintel) around the door so the
     * panel swings inside it. The frame is a sibling of the panel (it never
     * swings) and is generated from the panel's measured bounds. Off by default
     * — doors that already ship a frame (e.g. prop_door_single) leave it unset.
     */
    frame?: { enabled?: boolean; thickness?: number; margin?: number; color?: number };
    /** Optional: also toggle collider blocking when supported by runtime/physics wiring. */
    toggleCollision?: boolean;
  };
}

/** Factory with sensible defaults for a world pick-up item. */
export function createInteractableComponent(
  config: Omit<InteractableComponent, 'type'>,
): InteractableComponent {
  return {
    type:           'interactable',
    highlightColor: 0xd4a850,
    quantity:       1,
    ...config,
  };
}
