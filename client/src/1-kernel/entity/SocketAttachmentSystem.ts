// File: client/src/1-kernel/entity/SocketAttachmentSystem.ts
// Phase 2 / P1 — Entity & Archetype Architecture.
//
// Data-driven attachment system for equipment. A skeleton defines named sockets
// (MainHand, OffHand, Head, Back, Armor, …) arranged in a parent/child
// hierarchy; each socket carries a local transform relative to its parent.
// Attaching an entity to a socket binds it so its world transform derives from
// the socket's world transform deterministically.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - Deterministic: the world transform of a socket depends only on the
//    skeleton definition and the attachment set, never on iteration order.
//  - No three.js: 4x4 matrices are flat Float32Arrays (column-major), the
//    same layout the render layer expects when it uploads instance matrices.

import { assertSmi } from '@engine/0-foundation/foundation/SmiNumbers';

export type SocketName = string;
export type AttachmentId = number;

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Quat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** Local transform of a socket relative to its parent socket (or the root). */
export interface SocketTransform {
  readonly position: Vec3;
  readonly rotation: Quat; // unit quaternion (x, y, z, w)
  readonly scale: Vec3;
}

/** A named socket in a skeleton. */
export interface SocketDef {
  readonly name: SocketName;
  /** Parent socket name, or undefined when this socket is a root. */
  readonly parent: SocketName | undefined;
  readonly transform: SocketTransform;
}

/** A skeleton: a set of sockets keyed by name. */
export interface SkeletonDef {
  readonly name: string;
  readonly sockets: ReadonlyMap<SocketName, SocketDef>;
}

/** An active attachment: entityId bound to a socket on a parent entity. */
export interface Attachment {
  readonly attachmentId: AttachmentId;
  readonly parentEntityId: number;
  readonly socketName: SocketName;
  readonly childEntityId: number;
}

const IDENTITY: Float32Array = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function multiply4x4(out: Float32Array, a: Float32Array, b: Float32Array): Float32Array {
  for (let i = 0; i < 16; i += 4) {
    const ai0 = a[i];
    const ai1 = a[i + 1];
    const ai2 = a[i + 2];
    const ai3 = a[i + 3];
    out[i] = ai0 * b[0] + ai1 * b[4] + ai2 * b[8] + ai3 * b[12];
    out[i + 1] = ai0 * b[1] + ai1 * b[5] + ai2 * b[9] + ai3 * b[13];
    out[i + 2] = ai0 * b[2] + ai1 * b[6] + ai2 * b[10] + ai3 * b[14];
    out[i + 3] = ai0 * b[3] + ai1 * b[7] + ai2 * b[11] + ai3 * b[15];
  }
  return out;
}

function translationMatrix(x: number, y: number, z: number): Float32Array {
  const m = new Float32Array(IDENTITY);
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

function scaleMatrix(sx: number, sy: number, sz: number): Float32Array {
  const m = new Float32Array(IDENTITY);
  m[0] = sx;
  m[5] = sy;
  m[10] = sz;
  return m;
}

function rotationMatrix(q: Quat): Float32Array {
  const x = q.x;
  const y = q.y;
  const z = q.z;
  const w = q.w;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const m = new Float32Array(IDENTITY);
  m[0] = 1 - (yy + zz);
  m[1] = xy + wz;
  m[2] = xz - wy;
  m[4] = xy - wz;
  m[5] = 1 - (xx + zz);
  m[6] = yz + wx;
  m[8] = xz + wy;
  m[9] = yz - wx;
  m[10] = 1 - (xx + yy);
  return m;
}

function localMatrix(t: SocketTransform): Float32Array {
  const T = translationMatrix(t.position.x, t.position.y, t.position.z);
  const R = rotationMatrix(t.rotation);
  const S = scaleMatrix(t.scale.x, t.scale.y, t.scale.z);
  // M = T * R * S
  const TR = new Float32Array(16);
  multiply4x4(TR, T, R);
  return multiply4x4(new Float32Array(16), TR, S);
}

/**
 * Resolve socket world matrices for a skeleton given the set of active
 * attachments.
 *
 * Socket world matrices depend only on the skeleton definition, not on the
 * attachments, so this returns a map socketName -> world matrix. The caller
 * then applies each socket's world matrix to its attached child entities.
 *
 * Computed in topological order (parents before children) so every socket's
 * world matrix is final before its children read it. Deterministic: same
 * skeleton always yields the same matrices.
 */
export function resolveSocketWorldMatrices(
  skeleton: SkeletonDef,
): ReadonlyMap<SocketName, Float32Array> {
  const sockets = [...skeleton.sockets.values()];
  const world = new Map<SocketName, Float32Array>();
  const resolved = new Set<SocketName>();

  const resolve = (name: SocketName): Float32Array => {
    if (resolved.has(name)) return world.get(name)!;
    const def = skeleton.sockets.get(name);
    if (!def) {
      throw new Error(`[SocketAttachmentSystem] socket '${name}' not in skeleton '${skeleton.name}'.`);
    }
    let parentWorld: Float32Array = IDENTITY;
    if (def.parent !== undefined) {
      parentWorld = resolve(def.parent);
    }
    const local = localMatrix(def.transform);
    const out = new Float32Array(16);
    multiply4x4(out, parentWorld, local);
    world.set(name, out);
    resolved.add(name);
    return out;
  };

  for (const socket of sockets) {
    resolve(socket.name);
  }
  return world;
}

/**
 * Runtime attachment state: which entity is bound to which socket on which
 * parent, plus the child's local offset relative to the socket (for e.g. a
 * weapon held slightly off the hand socket).
 */
export class SocketAttachmentSystem {
  private readonly skeletons = new Map<string, SkeletonDef>();
  private readonly attachments = new Map<AttachmentId, Attachment>();
  private readonly byParentSocket = new Map<string, Attachment[]>(); // "parentEntityId:socketName"
  private _nextId = 1;

  /** Register a skeleton definition. */
  registerSkeleton(skeleton: SkeletonDef): void {
    this.skeletons.set(skeleton.name, skeleton);
  }

  /** Attach `childEntityId` to `socketName` on `parentEntityId`. Returns the attachment id. */
  attach(
    parentEntityId: number,
    socketName: SocketName,
    childEntityId: number,
  ): AttachmentId {
    assertSmi(parentEntityId, 'SocketAttachmentSystem.attach parentEntityId');
    assertSmi(childEntityId, 'SocketAttachmentSystem.attach childEntityId');

    const attachmentId = this._nextId;
    this._nextId += 1;
    const attachment: Attachment = {
      attachmentId,
      parentEntityId,
      socketName,
      childEntityId,
    };
    this.attachments.set(attachmentId, attachment);

    const key = `${parentEntityId}:${socketName}`;
    const bucket = this.byParentSocket.get(key);
    if (bucket) bucket.push(attachment);
    else this.byParentSocket.set(key, [attachment]);

    return attachmentId;
  }

  /** Detach by attachment id. Returns true when something was removed. */
  detach(attachmentId: AttachmentId): boolean {
    const attachment = this.attachments.get(attachmentId);
    if (!attachment) return false;
    this.attachments.delete(attachmentId);
    const key = `${attachment.parentEntityId}:${attachment.socketName}`;
    const bucket = this.byParentSocket.get(key);
    if (bucket) {
      const idx = bucket.findIndex((a) => a.attachmentId === attachmentId);
      if (idx !== -1) bucket.splice(idx, 1);
      if (bucket.length === 0) this.byParentSocket.delete(key);
    }
    return true;
  }

  /** Detach all attachments on a parent entity. */
  detachParent(parentEntityId: number): number {
    let removed = 0;
    for (const [key, attachments] of this.byParentSocket.entries()) {
      const [parent] = key.split(':');
      if (Number(parent) !== parentEntityId) continue;
      for (const attachment of attachments) {
        this.attachments.delete(attachment.attachmentId);
        removed += 1;
      }
      this.byParentSocket.delete(key);
    }
    return removed;
  }

  /** Detach a specific child entity from all its attachments. */
  detachChild(childEntityId: number): number {
    let removed = 0;
    for (const attachment of [...this.attachments.values()]) {
      if (attachment.childEntityId === childEntityId) {
        this.detach(attachment.attachmentId);
        removed += 1;
      }
    }
    return removed;
  }

  /** The attachment bound to (parentEntityId, socketName), if any. */
  getAttachment(parentEntityId: number, socketName: SocketName): Attachment | undefined {
    const bucket = this.byParentSocket.get(`${parentEntityId}:${socketName}`);
    return bucket?.[0];
  }

  /** All attachments on a parent entity. */
  attachmentsOnParent(parentEntityId: number): Attachment[] {
    const result: Attachment[] = [];
    for (const [key, bucket] of this.byParentSocket.entries()) {
      const [parent] = key.split(':');
      if (Number(parent) === parentEntityId) {
        result.push(...bucket);
      }
    }
    return result;
  }

  /** All active attachments. */
  getAllAttachments(): Attachment[] {
    return [...this.attachments.values()];
  }

  /** The world matrices for every socket of a skeleton. */
  socketWorldMatrices(skeletonName: string): ReadonlyMap<SocketName, Float32Array> | undefined {
    const skeleton = this.skeletons.get(skeletonName);
    if (!skeleton) return undefined;
    return resolveSocketWorldMatrices(skeleton);
  }

  /** Number of active attachments. */
  get count(): number {
    return this.attachments.size;
  }

  /** Clear all attachments and skeletons (world reset / new seed). */
  clear(): void {
    this.skeletons.clear();
    this.attachments.clear();
    this.byParentSocket.clear();
    this._nextId = 1;
  }
}

export const socketAttachmentSystem = new SocketAttachmentSystem();
