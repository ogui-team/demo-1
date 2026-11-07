// File: client/src/1-kernel/cosmetics/TransmogCosmeticEngine.ts
// Phase 3 & 4 — Transmog / Cosmetic Customization Engine.
//
// Transmog/Skin override system, weapon elemental glows, and particle aura
// attachments (feeds GameplayTagSystem).
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// cosmetic state.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type CosmeticId = string;
export type TransmogId = string;
export type AuraId = string;

export type EquipmentSlot =
  | 'helm'
  | 'chest'
  | 'gloves'
  | 'boots'
  | 'belt'
  | 'amulet'
  | 'ring1'
  | 'ring2'
  | 'weapon'
  | 'offhand'
  | 'shield';

export type ElementalGlow = 'none' | 'fire' | 'cold' | 'lightning' | 'poison' | 'arcane';

export interface TransmogDef {
  readonly id: TransmogId;
  readonly name: string;
  readonly slot: EquipmentSlot;
  readonly baseItemId: string; // original item this skin overrides
  readonly iconId?: string;
  readonly modelOverrideId?: string;
  readonly requiredLevel: number;
  readonly classRestriction?: string;
}

export interface TransmogOverride {
  readonly slot: EquipmentSlot;
  readonly transmogId: TransmogId | null; // null = use base item appearance
}

export interface ElementalGlowDef {
  readonly glow: ElementalGlow;
  readonly intensity: number; // 0..1
  readonly tag: string; // GameplayTag granted when active
}

export interface ParticleAuraDef {
  readonly id: AuraId;
  readonly name: string;
  readonly particleEffectId: string;
  readonly tag: string; // GameplayTag granted when active
  readonly exclusive: boolean; // only one exclusive aura at a time
}

export interface CharacterCosmetics {
  readonly characterId: string;
  readonly transmogs: ReadonlyArray<TransmogOverride>;
  readonly elementalGlow: ElementalGlow;
  readonly glowIntensity: number;
  readonly activeAuras: ReadonlyArray<AuraId>;
}

export interface TransmogEngineOptions {
  readonly tagSystem: GameplayTagSystem;
}

export class TransmogCosmeticEngine {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly transmogs = new Map<TransmogId, TransmogDef>();
  private readonly glowDefs = new Map<ElementalGlow, ElementalGlowDef>();
  private readonly auraDefs = new Map<AuraId, ParticleAuraDef>();
  private readonly characters = new Map<string, CharacterCosmetics>();
  private readonly activeAuraTags = new Map<string, TagMask>(); // characterId -> combined aura tag mask

  constructor(options: TransmogEngineOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = options.tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.registerDefaults();
  }

  /** Subscribe to cosmetic events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a cosmetic event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a transmog skin definition. */
  registerTransmog(def: TransmogDef): void {
    this.transmogs.set(def.id, def);
    this.emit('transmog_registered', { transmogId: def.id, name: def.name, slot: def.slot });
  }

  /** Register an elemental glow definition. */
  registerGlow(def: ElementalGlowDef): void {
    this.glowDefs.set(def.glow, def);
  }

  /** Register a particle aura definition. */
  registerAura(def: ParticleAuraDef): void {
    this.auraDefs.set(def.id, def);
  }

  /** Get a transmog definition. */
  getTransmog(transmogId: TransmogId): TransmogDef | null {
    return this.transmogs.get(transmogId) ?? null;
  }

  /** Get an aura definition. */
  getAura(auraId: AuraId): ParticleAuraDef | null {
    return this.auraDefs.get(auraId) ?? null;
  }

  /** All transmogs. */
  get allTransmogs(): ReadonlyArray<TransmogDef> {
    return [...this.transmogs.values()];
  }

  /** All auras. */
  get allAuras(): ReadonlyArray<ParticleAuraDef> {
    return [...this.auraDefs.values()];
  }

  /** Get character cosmetics. */
  getCosmetics(characterId: string): CharacterCosmetics | null {
    return this.characters.get(characterId) ?? null;
  }

  /** Get the combined tag mask for active auras on a character. */
  getAuraTagMask(characterId: string): TagMask {
    return this.activeAuraTags.get(characterId) ?? 0n;
  }

  /** Apply transmog overrides to a character. */
  applyTransmogs(
    characterId: string,
    overrides: ReadonlyArray<TransmogOverride>,
  ): { readonly ok: boolean; readonly reason?: string } {
    // Validate each transmog exists and matches slot.
    for (const o of overrides) {
      if (o.transmogId !== null) {
        const def = this.transmogs.get(o.transmogId);
        if (!def) return { ok: false, reason: `transmog_not_found_${o.transmogId}` };
        if (def.slot !== o.slot) return { ok: false, reason: `transmog_slot_mismatch_${o.transmogId}` };
      }
    }

    const existing = this.characters.get(characterId);
    this.characters.set(characterId, {
      characterId,
      transmogs: [...overrides],
      elementalGlow: existing?.elementalGlow ?? 'none',
      glowIntensity: existing?.glowIntensity ?? 0,
      activeAuras: existing?.activeAuras ?? [],
    });

    this.emit('transmogs_applied', { characterId, at: Date.now() });
    return { ok: true };
  }

  /** Set elemental glow on a character. */
  setElementalGlow(
    characterId: string,
    glow: ElementalGlow,
    intensity = 1,
  ): { readonly ok: boolean; readonly reason?: string } {
    if (glow !== 'none' && !this.glowDefs.has(glow)) {
      return { ok: false, reason: 'glow_not_found' };
    }
    const clamped = Math.max(0, Math.min(1, intensity));

    const existing = this.characters.get(characterId);
    this.characters.set(characterId, {
      characterId,
      transmogs: existing?.transmogs ?? [],
      elementalGlow: glow,
      glowIntensity: clamped,
      activeAuras: existing?.activeAuras ?? [],
    });

    // Grant/remove glow tag.
    this._updateCharacterAuraTags(characterId);

    this.emit('elemental_glow_changed', { characterId, glow, intensity: clamped, at: Date.now() });
    return { ok: true };
  }

  /** Activate a particle aura on a character. */
  activateAura(characterId: string, auraId: AuraId): { readonly ok: boolean; readonly reason?: string } {
    const def = this.auraDefs.get(auraId);
    if (!def) return { ok: false, reason: 'aura_not_found' };

    const existing = this.characters.get(characterId);
    if (!existing) return { ok: false, reason: 'character_not_found' };

    // If exclusive, remove other exclusive auras.
    let auras = [...existing.activeAuras];
    if (def.exclusive) {
      auras = auras.filter((a) => {
        const d = this.auraDefs.get(a);
        return !d || !d.exclusive;
      });
    }
    if (!auras.includes(auraId)) auras.push(auraId);

    this.characters.set(characterId, { ...existing, activeAuras: auras });
    this._updateCharacterAuraTags(characterId);

    this.emit('aura_activated', { characterId, auraId, at: Date.now() });
    return { ok: true };
  }

  /** Deactivate a particle aura. */
  deactivateAura(characterId: string, auraId: AuraId): { readonly ok: boolean; readonly reason?: string } {
    const existing = this.characters.get(characterId);
    if (!existing || !existing.activeAuras.includes(auraId)) {
      return { ok: false, reason: 'aura_not_active' };
    }

    const updated = { ...existing, activeAuras: existing.activeAuras.filter((a) => a !== auraId) };
    this.characters.set(characterId, updated);
    this._updateCharacterAuraTags(characterId);

    this.emit('aura_deactivated', { characterId, auraId, at: Date.now() });
    return { ok: true };
  }

  /** Clear all auras on a character. */
  clearAuras(characterId: string): void {
    const existing = this.characters.get(characterId);
    if (!existing) return;
    this.characters.set(characterId, { ...existing, activeAuras: [] });
    this.activeAuraTags.delete(characterId);
  }

  /** Remove character cosmetics (e.g. on delete). */
  removeCharacter(characterId: string): void {
    this.characters.delete(characterId);
    this.activeAuraTags.delete(characterId);
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private _updateCharacterAuraTags(characterId: string): void {
    const existing = this.characters.get(characterId);
    if (!existing) {
      this.activeAuraTags.delete(characterId);
      return;
    }

    let mask = 0n;
    for (const auraId of existing.activeAuras) {
      const def = this.auraDefs.get(auraId);
      if (def) mask = this.tagSystem.combine(mask, this.tagSystem.tagToMask(def.tag));
    }
    this.activeAuraTags.set(characterId, mask);
  }

  private registerDefaults(): void {
    // Default elemental glows.
    this.registerGlow({ glow: 'fire', intensity: 1, tag: 'glow_fire' });
    this.registerGlow({ glow: 'cold', intensity: 1, tag: 'glow_cold' });
    this.registerGlow({ glow: 'lightning', intensity: 1, tag: 'glow_lightning' });
    this.registerGlow({ glow: 'poison', intensity: 1, tag: 'glow_poison' });
    this.registerGlow({ glow: 'arcane', intensity: 1, tag: 'glow_arcane' });

    // Default auras.
    this.registerAura({ id: 'aura_fire_aura', name: 'Fire Aura', particleEffectId: 'fire_aura', tag: 'aura_fire', exclusive: true });
    this.registerAura({ id: 'aura_cold_aura', name: 'Cold Aura', particleEffectId: 'cold_aura', tag: 'aura_cold', exclusive: true });
    this.registerAura({ id: 'aura_lightning_aura', name: 'Lightning Aura', particleEffectId: 'lightning_aura', tag: 'aura_lightning', exclusive: true });
    this.registerAura({ id: 'aura_holy', name: 'Holy Halo', particleEffectId: 'holy_halo', tag: 'aura_holy', exclusive: false });
  }
}
