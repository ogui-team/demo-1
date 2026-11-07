// File: client/src/1-kernel/spatial/DynamicBVH.ts
// Phase 3 — Spatial Partitioning & Culling Core.
//
// Dynamic Bounding Volume Hierarchy (BVH) for movable entities. Each leaf holds
// one entity's AABB; internal nodes bound their children. Supports insert,
// update (refit), remove, and fast ray / AABB traversal queries. The tree is
// rebalanced on demand (bottom-up refit) to keep query cost logarithmic as
// entities move.
//
// Design rules:
//  - Data-driven only: pure math + entity ids, no render/DOM/three.js imports.
//  - Node pool with free list; node references are integer indices into a
//    node array (no object churn after warmup).
//  - Stack-based traversal (explicit array) instead of recursion.
//  - Deterministic: same insert sequence → same tree shape.

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type EntityId = string;

interface BVHNode {
  parent: number | null;
  left: number | null;
  right: number | null;
  entityId: EntityId | null;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

function nodeArea(n: BVHNode): number {
  const dx = n.maxX - n.minX;
  const dy = n.maxY - n.minY;
  const dz = n.maxZ - n.minZ;
  return 2 * (dx * dy + dy * dz + dz * dx);
}

function unionBounds(a: BVHNode, b: BVHNode): BVHNode {
  return {
    ...a,
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    minZ: Math.min(a.minZ, b.minZ),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    maxZ: Math.max(a.maxZ, b.maxZ),
  };
}

function setBounds(n: BVHNode, min: Vec3, max: Vec3): void {
  n.minX = min.x;
  n.minY = min.y;
  n.minZ = min.z;
  n.maxX = max.x;
  n.maxY = max.y;
  n.maxZ = max.z;
}

/**
 * Dynamic BVH.
 *
 * `insert(entityId, min, max)` registers a leaf. `update(entityId, min, max)`
 * refits a moved leaf. `remove(entityId)` unregisters it. Queries return
 * candidate entity ids (broadphase).
 */
export class DynamicBVH {
  private readonly nodes: BVHNode[] = [];
  private readonly freeList: number[] = [];
  private readonly entityToNode = new Map<EntityId, number>();
  private root: number | null = null;

  /** Number of live nodes (internal + leaves). */
  get nodeCount(): number {
    return this.nodes.length - this.freeList.length;
  }

  /** Number of indexed entities (leaves). */
  get entityCount(): number {
    return this.entityToNode.size;
  }

  /** True when empty. */
  get isEmpty(): boolean {
    return this.root === null;
  }

  /** True when the entity is indexed. */
  has(entityId: EntityId): boolean {
    return this.entityToNode.has(entityId);
  }

  /**
   * Register an entity's AABB as a leaf. Attached beneath the existing node
   * whose AABB grows the least to accommodate it (greedy top-down insertion).
   */
  insert(entityId: EntityId, min: Vec3, max: Vec3): void {
    if (this.entityToNode.has(entityId)) {
      this.remove(entityId);
    }
    const leafIdx = this._allocNode();
    const leaf = this.nodes[leafIdx];
    setBounds(leaf, min, max);
    leaf.entityId = entityId;

    if (this.root === null) {
      this.root = leafIdx;
      this.entityToNode.set(entityId, leafIdx);
      return;
    }

    // Greedy descent: at each internal node, pick the child whose AABB needs
    // the smallest area enlargement to include the leaf. `node` stays an index.
    let node: number = this.root!;
    while (true) {
      const n = this.nodes[node];
      if (n.left === null && n.right === null) break; // reached a leaf
      const left = this.nodes[n.left!];
      const right = this.nodes[n.right!];
      const leftArea = nodeArea(unionBounds(left, leaf));
      const rightArea = nodeArea(unionBounds(right, leaf));
      node = leftArea <= rightArea ? n.left! : n.right!;
    }

    // Create a new internal node parented over `node` and the leaf, then graft
    // it into the tree where `node` used to hang.
    const grandParent = this.nodes[node].parent;
    const parentIdx = this._allocNode();
    const parent = this.nodes[parentIdx];
    const bounds = unionBounds(this.nodes[node], leaf);
    setBounds(
      parent,
      new Vec3(bounds.minX, bounds.minY, bounds.minZ),
      new Vec3(bounds.maxX, bounds.maxY, bounds.maxZ),
    );
    parent.left = node;
    parent.right = leafIdx;
    parent.entityId = null;

    this.nodes[node].parent = parentIdx;
    this.nodes[leafIdx].parent = parentIdx;
    this._graft(parentIdx, node, grandParent);

    this.entityToNode.set(entityId, leafIdx);
    this._refit(parentIdx);
  }

  /**
   * Move an indexed entity to a new AABB. Refits the leaf and all ancestors up
   * to the root.
   */
  update(entityId: EntityId, min: Vec3, max: Vec3): void {
    const idx = this.entityToNode.get(entityId);
    if (idx === undefined) return;
    const leaf = this.nodes[idx];
    setBounds(leaf, min, max);
    this._refit(leaf.parent ?? null);
  }

  /** Unregister an entity. Returns true when something was removed. */
  remove(entityId: EntityId): boolean {
    const idx = this.entityToNode.get(entityId);
    if (idx === undefined) return false;
    const leaf = this.nodes[idx];
    const parent = leaf.parent;
    this.entityToNode.delete(entityId);
    this._freeNode(idx);

    if (parent === null) {
      // Was the root.
      this.root = null;
      return true;
    }

    const grandParent = this.nodes[parent].parent;
    const sibling = this.nodes[parent].left === idx ? this.nodes[parent].right : this.nodes[parent].left;
    const sibNode = this.nodes[sibling!];
    sibNode.parent = grandParent;

    if (grandParent === null) {
      this.root = sibling;
    } else {
      const gp = this.nodes[grandParent];
      if (gp.left === parent) gp.left = sibling;
      else gp.right = sibling;
    }

    this._freeNode(parent);
    if (grandParent !== null) this._refit(grandParent);
    return true;
  }

  /**
   * Query entities whose AABB may intersect the query AABB. Results pushed into
   * `scratch` (cleared first); same array returned.
   */
  queryAABB(min: Vec3, max: Vec3, scratch: EntityId[]): EntityId[] {
    scratch.length = 0;
    if (this.root === null) return scratch;
    const stack: number[] = [this.root!];
    while (stack.length > 0) {
      const idx = stack.pop()!;
      const node = this.nodes[idx];
      if (
        node.maxX < min.x || node.minX > max.x ||
        node.maxY < min.y || node.minY > max.y ||
        node.maxZ < min.z || node.minZ > max.z
      ) {
        continue;
      }
      if (node.entityId !== null) {
        scratch.push(node.entityId);
      } else {
        if (node.left !== null) stack.push(node.left);
        if (node.right !== null) stack.push(node.right);
      }
    }
    return scratch;
  }

  /**
   * Query entities whose AABB may be hit by the ray (origin, dir).
   * Uses the slab method. Results pushed into `scratch` (cleared first).
   */
  queryRay(origin: Vec3, dir: Vec3, scratch: EntityId[]): EntityId[] {
    scratch.length = 0;
    if (this.root === null) return scratch;
    const invX = dir.x === 0 ? Infinity : 1 / dir.x;
    const invY = dir.y === 0 ? Infinity : 1 / dir.y;
    const invZ = dir.z === 0 ? Infinity : 1 / dir.z;
    const stack: number[] = [this.root!];
    while (stack.length > 0) {
      const idx = stack.pop()!;
      const node = this.nodes[idx];
      // Ray-AABB slab test.
      let t1 = (node.minX - origin.x) * invX;
      let t2 = (node.maxX - origin.x) * invX;
      let tmin = Math.min(t1, t2);
      let tmax = Math.max(t1, t2);
      const t3 = (node.minY - origin.y) * invY;
      const t4 = (node.maxY - origin.y) * invY;
      tmin = Math.max(tmin, Math.min(t3, t4));
      tmax = Math.min(tmax, Math.max(t3, t4));
      if (tmin > tmax) continue;
      const t5 = (node.minZ - origin.z) * invZ;
      const t6 = (node.maxZ - origin.z) * invZ;
      tmin = Math.max(tmin, Math.min(t5, t6));
      tmax = Math.min(tmax, Math.max(t5, t6));
      if (tmin > tmax || tmax < 0) continue;
      if (node.entityId !== null) {
        scratch.push(node.entityId);
      } else {
        if (node.left !== null) stack.push(node.left);
        if (node.right !== null) stack.push(node.right);
      }
    }
    return scratch;
  }

  /**
   * Recompute every internal node's AABB from its leaves (bottom-up). Call
   * after bulk moves or when tree quality has degraded.
   */
  refit(): void {
    for (let i = this.nodes.length - 1; i >= 0; i -= 1) {
      const node = this.nodes[i];
      if (node.entityId !== null) continue; // leaf
      const left = this.nodes[node.left!];
      const right = this.nodes[node.right!];
      const bounds = unionBounds(left, right);
      node.minX = bounds.minX; node.minY = bounds.minY; node.minZ = bounds.minZ;
      node.maxX = bounds.maxX; node.maxY = bounds.maxY; node.maxZ = bounds.maxZ;
    }
  }

  /** The root node's AABB (bounds of everything indexed), or null when empty. */
  getBounds(): { min: Vec3; max: Vec3 } | null {
    if (this.root === null) return null;
    const r = this.nodes[this.root!];
    return {
      min: new Vec3(r.minX, r.minY, r.minZ),
      max: new Vec3(r.maxX, r.maxY, r.maxZ),
    };
  }

  // ─── internals ───────────────────────────────────────────────────

  private _allocNode(): number {
    const idx = this.freeList.pop();
    const node: BVHNode = {
      parent: null,
      left: null,
      right: null,
      entityId: null,
      minX: 0, minY: 0, minZ: 0,
      maxX: 0, maxY: 0, maxZ: 0,
    };
    if (idx === undefined) {
      this.nodes.push(node);
      return this.nodes.length - 1;
    }
    this.nodes[idx] = node;
    return idx;
  }

  private _freeNode(idx: number): void {
    this.nodes[idx] = {
      parent: null, left: null, right: null, entityId: null,
      minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0,
    };
    this.freeList.push(idx);
  }

  /** Graft `replacement` (node index) into the tree where `target` (node index)
   * used to hang under `grandParent` (node index or null). */
  private _graft(replacement: number, target: number, grandParent: number | null): void {
    this.nodes[replacement].parent = grandParent;
    if (grandParent === null) {
      this.root = replacement;
    } else {
      const gp = this.nodes[grandParent];
      if (gp.left === target) gp.left = replacement;
      else gp.right = replacement;
    }
  }

  /** Recompute AABBs from `node` up to the root. */
  private _refit(node: number | null): void {
    let cur = node;
    while (cur !== null) {
      const n = this.nodes[cur];
      const left = this.nodes[n.left!];
      const right = this.nodes[n.right!];
      const bounds = unionBounds(left, right);
      n.minX = bounds.minX; n.minY = bounds.minY; n.minZ = bounds.minZ;
      n.maxX = bounds.maxX; n.maxY = bounds.maxY; n.maxZ = bounds.maxZ;
      cur = n.parent;
    }
  }
}

export const defaultDynamicBVH = new DynamicBVH();
