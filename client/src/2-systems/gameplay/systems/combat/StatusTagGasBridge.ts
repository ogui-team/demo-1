/**
 * StatusTagGasBridge.ts — synchronizes GAS Effect tags into StatusTagSystem.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The GAS layer (Domäne 2) already owns Burning, Poisoned, Rooted, Chilled,
 * Slowed, Shocked as EffectTemplates with DataRegistry tags (OnFire, Rooted,
 * Poisoned, Chilled, Slowed, ...). Milestone 3 needs those same tags visible
 * as StatusTag values so combat systems (bow statusTag projectiles, melee
 * swings, WATERBEING immunity checks) can query them per-hit without each one
 * importing DataRegistry or re-implementing the tag vocabulary.
 *
 * This bridge is the single consumer-side adapter. It subscribes to
 * EffectSystem.applyCallbacks / expireCallbacks and forwards matching GAS tags
 * into StatusTagSystem. Unknown GAS tags are ignored (closed vocabulary).
 *
 * Ownership: EffectSystem owns the effects; StatusTagSystem owns the tags.
 * This file owns nothing but the subscription wiring. It lives in Domäne 4
 * (combat) and depends only on EffectSystem (Domäne 2) + StatusTagSystem.
 */

import { EffectSystem } from '../gas/EffectSystem';
import { statusTagSystem, StatusTag } from './StatusTagSystem';

/** GAS effect tag → StatusTag, mirroring StatusTagSystem.GAS_TAG_TO_STATUS. */
const GAS_TAG_TO_STATUS: Record<string, StatusTag> = {
  OnFire:   StatusTag.BURNING,
  Poisoned: StatusTag.POISON,
  Rooted:   StatusTag.ROOT,
  Chilled:  StatusTag.SLOW,
  Slowed:   StatusTag.SLOW,
  Shocked:  StatusTag.SHOCKED,
  Bleeding: StatusTag.BLEEDING,
};

/**
 * StatusTagGasBridge — wires EffectSystem apply/expire into StatusTagSystem.
 *
 * Construct once at bootstrap (phase3-gameplay) and hand it the live
 * EffectSystem instance. After construction it is entirely event-driven:
 * every GAS apply/expire forwards into StatusTagSystem automatically.
 */
export class StatusTagGasBridge {
  private readonly effectSystem: EffectSystem;
  private readonly unsubApply:   () => void;
  private readonly unsubExpire:  () => void;

  constructor(effectSystem: EffectSystem) {
    this.effectSystem = effectSystem;

    // Apply: tag the entity when a matching GAS effect starts.
    this.unsubApply = effectSystem.onApply((effect) => {
      this.syncFromTags(effect.entityId, effect.tags, true);
    });

    // Expire: untag the entity when a matching GAS effect ends.
    this.unsubExpire = effectSystem.onExpire((effect) => {
      this.syncFromTags(effect.entityId, effect.tags ?? [], false);
    });
  }

  /** Forward GAS tags (string[]) into StatusTagSystem add/remove. */
  private syncFromTags(entityId: string, tags: string[], added: boolean): void {
    for (const gasTag of tags) {
      const statusTag = GAS_TAG_TO_STATUS[gasTag];
      if (statusTag === undefined) continue;
      if (added) statusTagSystem.addTag(entityId, statusTag);
      else       statusTagSystem.removeTag(entityId, statusTag);
    }
  }

  /** Stop forwarding. Call on teardown / phase teardown. */
  dispose(): void {
    this.unsubApply();
    this.unsubExpire();
  }
}
