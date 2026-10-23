/**
 * Viewmodel socket contracts — where first-person items attach to the
 * character's hands and body.
 *
 * These are pure data: no Three.js imports, so the server and the client
 * agree on socket identity without pulling the renderer into shared code.
 */

/**
 * Strong socket identifiers. A socket name is not a free string — it is one
 * of the named attachment points on the first-person rig. Using a union type
 * (not a raw string) means a typo in a socket id is a compile error, not a
 * silent mis-attachment that leaves a weapon floating at the origin.
 */
export type SocketId =
  | 'socket_hand_r'   // right hand — primary weapon / tome
  | 'socket_hand_l'   // left hand — off-hand / shield / secondary
  | 'socket_back'     // back — sheathed weapon / tome holster
  | 'socket_tome';    // tome slot — held open spellbook

/**
 * Transform offset for a socket, in the rig's local space. Pure numbers —
 * the renderer converts these into a THREE.Object3D pose. Keeping this free
 * of Three.js types is what lets shared-contracts stay renderer-agnostic.
 */
export interface SocketTransformOffset {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number]; // Euler XYZ, radians
  readonly scale: readonly [number, number, number];
}

/**
 * An attachment: which item is mounted on which socket, and when. The
 * renderer owns the actual mesh; this contract only names what is attached
 * where, so the server can validate attachment state without knowing meshes.
 */
export interface SocketAttachment {
  readonly socketId: SocketId;
  readonly itemId: string;
  readonly attachedAtMs: number;
}

/**
 * Registry entry: one socket's default pose offset plus occupancy rules.
 */
export interface SocketRegistryEntry {
  readonly socketId: SocketId;
  readonly offset: SocketTransformOffset;
  /** Whether only one item may occupy this socket at a time. */
  readonly exclusive: boolean;
}

/**
 * The default socket registry. Every socket on the rig has a known offset;
 * attaching to an unknown socket is a compile error (not in this registry)
 * or a runtime no-op.
 */
export const SOCKET_REGISTRY: readonly SocketRegistryEntry[] = [
  {
    socketId: 'socket_hand_r',
    offset: {
      position: [0.06, -0.18, 0.04],
      rotation: [-0.35, 0.0, 0.0],
      scale: [1, 1, 1],
    },
    exclusive: true,
  },
  {
    socketId: 'socket_hand_l',
    offset: {
      position: [-0.06, -0.18, 0.04],
      rotation: [0.35, 0.0, 0.0],
      scale: [1, 1, 1],
    },
    exclusive: true,
  },
  {
    socketId: 'socket_back',
    offset: {
      position: [0.0, 0.12, -0.20],
      rotation: [Math.PI * 0.5, 0.0, Math.PI],
      scale: [1, 1, 1],
    },
    exclusive: true,
  },
  {
    socketId: 'socket_tome',
    offset: {
      position: [0.31, -0.24, -0.42],
      rotation: [-0.16, -0.42, 0.18],
      scale: [1, 1, 1],
    },
    exclusive: true,
  },
] as const;

/** Look up a socket's entry by id. Returns undefined for unknown ids. */
export function socketEntryFor(socketId: SocketId): SocketRegistryEntry | undefined {
  for (const entry of SOCKET_REGISTRY) {
    if (entry.socketId === socketId) return entry;
  }
  return undefined;
}

/** All socket ids, in registry order. Useful for iterating every socket. */
export const ALL_SOCKET_IDS: readonly SocketId[] = SOCKET_REGISTRY.map((e) => e.socketId);
