// File: client/src/4-runtime/editor/tools/CameraBookmarks.ts
//
// Milestone 2 — camera bookmarks (Ctrl+0-9 save, 0-9 load). Pure store of named
// poses; the viewport binds keys and applies poses. No three.js dependency.

import type { Vec3 } from './CameraFraming';

export interface CameraPose {
  position: Vec3;
  target: Vec3;
}

const isPose = (value: unknown): value is CameraPose => {
  if (!value || typeof value !== 'object') return false;
  const p = value as { position?: Vec3; target?: Vec3 };
  return !!p.position && !!p.target
    && Number.isFinite(p.position.x) && Number.isFinite(p.target.x);
};

export class CameraBookmarks {
  private readonly slots = new Map<number, CameraPose>();

  /** Save pose into a slot (0-9). Returns false if the slot is out of range. */
  set(slot: number, pose: CameraPose): boolean {
    if (!Number.isInteger(slot) || slot < 0 || slot > 9) return false;
    this.slots.set(slot, { position: { ...pose.position }, target: { ...pose.target } });
    return true;
  }

  /** Load a slot's pose (a copy), or null if empty / out of range. */
  get(slot: number): CameraPose | null {
    const pose = this.slots.get(slot);
    return pose ? { position: { ...pose.position }, target: { ...pose.target } } : null;
  }

  clear(slot: number): void { this.slots.delete(slot); }
  has(slot: number): boolean { return this.slots.has(slot); }
  occupiedSlots(): number[] { return [...this.slots.keys()].sort((a, b) => a - b); }

  serialize(): Record<string, CameraPose> {
    const out: Record<string, CameraPose> = {};
    for (const [slot, pose] of this.slots) out[String(slot)] = pose;
    return out;
  }

  load(data: unknown): void {
    this.slots.clear();
    if (!data || typeof data !== 'object') return;
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      const slot = Number(key);
      if (Number.isInteger(slot) && slot >= 0 && slot <= 9 && isPose(value)) this.set(slot, value);
    }
  }
}