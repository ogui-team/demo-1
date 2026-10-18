/**
 * StatusTagSystem — tracks status tags applied to entities via projectile
 * impacts. Closed vocabulary: only tags in the `StatusTag` enum are accepted.
 */

export enum StatusTag {
  POISON = 'poison',
  BURN = 'burn',
  SHOCK = 'shock',
  SLOW = 'slow',
  STUN = 'stun',
  BLEED = 'bleed',
}

interface EntityTags {
  readonly entityId: string;
  readonly tags: Set<StatusTag>;
}

export class StatusTagSystem {
  private readonly tagsByEntity = new Map<string, Set<StatusTag>>();

  addTag(entityId: string, tag: StatusTag): void {
    let tags = this.tagsByEntity.get(entityId);
    if (!tags) {
      tags = new Set();
      this.tagsByEntity.set(entityId, tags);
    }
    tags.add(tag);
  }

  hasTag(entityId: string, tag: StatusTag): boolean {
    return this.tagsByEntity.get(entityId)?.has(tag) ?? false;
  }

  getTags(entityId: string): readonly StatusTag[] {
    return Array.from(this.tagsByEntity.get(entityId) ?? []);
  }

  clearTags(entityId: string): void {
    this.tagsByEntity.delete(entityId);
  }

  dispose(): void {
    this.tagsByEntity.clear();
  }
}

export const statusTagSystem = new StatusTagSystem();
