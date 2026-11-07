// File: client/src/1-kernel/item/RunewordEngine.ts
// Phase 3 & 4 — D2-Style Runeword Assembly Engine.
//
// Validates exact rune socketing sequences in correct item base types, grants
// dynamic Runeword properties (damage, resistances, skills, auras) and aura
// tags via GameplayTagSystem.
//
// Pure data; no DOM, no UI. Deterministic: same runes + base type → same
// runeword properties.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type RuneId = string;
export type RunewordId = string;
export type ItemBaseType = string;

export interface RuneDef {
  readonly id: RuneId;
  readonly name: string;
  readonly levelRequirement: number;
}

export interface RunewordProperty {
  readonly name: string;
  readonly value: number | string;
}

export interface RunewordAura {
  readonly auraTag: string;
  readonly level: number;
}

export interface RunewordDef {
  readonly id: RunewordId;
  readonly name: string;
  readonly baseType: ItemBaseType;
  readonly socketCount: number;
  readonly runeSequence: ReadonlyArray<RuneId>;
  readonly properties: ReadonlyArray<RunewordProperty>;
  readonly auras: ReadonlyArray<RunewordAura>;
  readonly levelRequirement: number;
}

export interface SocketedRune {
  readonly socketIndex: number;
  readonly runeId: RuneId;
}

export interface RunewordAssembly {
  readonly itemBaseType: ItemBaseType;
  readonly socketCount: number;
  readonly runes: ReadonlyArray<SocketedRune>;
}

export interface RunewordResult {
  readonly ok: boolean;
  readonly runewordId: RunewordId | null;
  readonly runewordName: string | null;
  readonly properties: ReadonlyArray<RunewordProperty>;
  readonly auras: ReadonlyArray<RunewordAura>;
  readonly levelRequirement: number;
  readonly tagMask: TagMask;
  readonly reason?: string;
}

export interface RunewordEngineOptions {
  readonly tagSystem: GameplayTagSystem;
}

export class RunewordEngine {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly runes = new Map<RuneId, RuneDef>();
  private readonly runewords = new Map<RunewordId, RunewordDef>();
  private readonly baseTypeIndex = new Map<ItemBaseType, RunewordId[]>();

  constructor(options: RunewordEngineOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = options.tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.registerDefaults();
  }

  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  registerRune(rune: RuneDef): void {
    this.runes.set(rune.id, rune);
  }

  registerRuneword(rw: RunewordDef): void {
    this.runewords.set(rw.id, rw);
    let list = this.baseTypeIndex.get(rw.baseType);
    if (!list) {
      list = [];
      this.baseTypeIndex.set(rw.baseType, list);
    }
    const idx = list.findIndex((r) => r === rw.id);
    if (idx >= 0) {
      list[idx] = rw.id;
    } else {
      list.push(rw.id);
    }
  }

  getRuneword(id: RunewordId): RunewordDef | null {
    return this.runewords.get(id) ?? null;
  }

  getRune(id: RuneId): RuneDef | null {
    return this.runes.get(id) ?? null;
  }

  get allRunewords(): ReadonlyArray<RunewordDef> {
    return [...this.runewords.values()];
  }

  get allRunes(): ReadonlyArray<RuneDef> {
    return [...this.runes.values()];
  }

  assemble(assembly: RunewordAssembly, characterLevel = 1): RunewordResult {
    const candidates = this.baseTypeIndex.get(assembly.itemBaseType) ?? [];
    const matching = candidates.filter((id) => {
      const rw = this.runewords.get(id);
      return rw !== undefined && rw.socketCount === assembly.socketCount;
    });

    if (candidates.length === 0) {
      return {
        ok: false,
        runewordId: null,
        runewordName: null,
        properties: [],
        auras: [],
        levelRequirement: 0,
        tagMask: 0n,
        reason: 'no_runewords_for_base_type',
      };
    }

    if (matching.length === 0) {
      return {
        ok: false,
        runewordId: null,
        runewordName: null,
        properties: [],
        auras: [],
        levelRequirement: 0,
        tagMask: 0n,
        reason: 'socket_count_mismatch',
      };
    }

    const ordered = [...assembly.runes].sort((a, b) => a.socketIndex - b.socketIndex);
    const sequence = ordered.map((r) => r.runeId);

    let matched: RunewordDef | null = null;
    for (const id of matching) {
      const rw = this.runewords.get(id);
      if (rw !== undefined && this.sequencesEqual(rw.runeSequence, sequence)) {
        matched = rw;
        break;
      }
    }

    if (!matched) {
      return {
        ok: false,
        runewordId: null,
        runewordName: null,
        properties: [],
        auras: [],
        levelRequirement: 0,
        tagMask: 0n,
        reason: 'sequence_mismatch',
      };
    }

    if (characterLevel < matched.levelRequirement) {
      return {
        ok: false,
        runewordId: matched.id,
        runewordName: matched.name,
        properties: [],
        auras: [],
        levelRequirement: matched.levelRequirement,
        tagMask: 0n,
        reason: 'level_requirement',
      };
    }

    let tagMask = 0n;
    for (const aura of matched.auras) {
      tagMask = this.tagSystem.combine(tagMask, this.tagSystem.tagToMask(aura.auraTag));
    }
    tagMask = this.tagSystem.combine(tagMask, this.tagSystem.tagToMask(`runeword_${matched.id}`));

    return {
      ok: true,
      runewordId: matched.id,
      runewordName: matched.name,
      properties: [...matched.properties],
      auras: [...matched.auras],
      levelRequirement: matched.levelRequirement,
      tagMask,
    };
  }

  checkPrefix(assembly: RunewordAssembly): ReadonlyArray<RunewordId> {
    const candidates = this.baseTypeIndex.get(assembly.itemBaseType) ?? [];
    const matching = candidates.filter((id) => {
      const rw = this.runewords.get(id);
      return rw !== undefined && rw.socketCount === assembly.socketCount;
    });

    const ordered = [...assembly.runes].sort((a, b) => a.socketIndex - b.socketIndex);
    const sequence = ordered.map((r) => r.runeId);

    const possible: RunewordId[] = [];
    for (const id of matching) {
      const rw = this.runewords.get(id);
      if (rw !== undefined && this.isPrefix(rw.runeSequence, sequence)) {
        possible.push(id);
      }
    }
    return possible;
  }

  isValidBaseType(baseType: ItemBaseType): boolean {
    return this.baseTypeIndex.has(baseType);
  }

  private sequencesEqual(a: ReadonlyArray<RuneId>, b: ReadonlyArray<RuneId>): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  private isPrefix(full: ReadonlyArray<RuneId>, partial: ReadonlyArray<RuneId>): boolean {
    if (partial.length > full.length) return false;
    for (let i = 0; i < partial.length; i += 1) {
      if (full[i] !== partial[i]) return false;
    }
    return true;
  }

  private registerDefaults(): void {
    const runes: RuneDef[] = [
      { id: 'ral', name: 'Ral', levelRequirement: 13 },
      { id: 'ort', name: 'Ort', levelRequirement: 13 },
      { id: 'tal', name: 'Tal', levelRequirement: 17 },
      { id: 'amn', name: 'Amn', levelRequirement: 19 },
      { id: 'shael', name: 'Shael', levelRequirement: 25 },
      { id: 'dol', name: 'Dol', levelRequirement: 27 },
      { id: 'hel', name: 'Hel', levelRequirement: 29 },
      { id: 'io', name: 'Io', levelRequirement: 33 },
      { id: 'lum', name: 'Lum', levelRequirement: 37 },
      { id: 'ko', name: 'Ko', levelRequirement: 41 },
    ];
    for (const r of runes) {
      this.registerRune(r);
    }

    this.registerRuneword({
      id: 'steel',
      name: 'Steel',
      baseType: 'Sword',
      socketCount: 2,
      runeSequence: ['tal', 'ort'],
      properties: [
        { name: '+25% Enhanced Damage', value: 25 },
        { name: '+200% Damage to Undead', value: 200 },
        { name: 'Adds 1-50 Lightning Damage', value: 1 },
        { name: '+20% Increased Attack Speed', value: 20 },
      ],
      auras: [],
      levelRequirement: 27,
    });

    this.registerRuneword({
      id: 'smoke',
      name: 'Smoke',
      baseType: 'Body Armor',
      socketCount: 3,
      runeSequence: ['ral', 'lum', 'io'],
      properties: [
        { name: '+50% Enhanced Defense', value: 50 },
        { name: '+50% Resistance to Fire', value: 50 },
        { name: 'Cannot be Frozen', value: 1 },
        { name: 'Regenerate Mana 15%', value: 15 },
      ],
      auras: [],
      levelRequirement: 47,
    });

    this.registerRuneword({
      id: 'spirit',
      name: 'Spirit',
      baseType: 'Sword',
      socketCount: 4,
      runeSequence: ['tal', 'thul', 'ort', 'amn'],
      properties: [
        { name: '+2 to All Skills', value: 2 },
        { name: '+25% Enhanced Damage', value: 25 },
        { name: 'Faster Cast Rate +25%', value: 25 },
        { name: 'Mana Regeneration 11%', value: 11 },
      ],
      auras: [],
      levelRequirement: 45,
    });

    this.registerRuneword({
      id: 'heart_of_the_oak',
      name: 'Heart of the Oak',
      baseType: 'Mace',
      socketCount: 5,
      runeSequence: ['ko', 'vex', 'pul', 'thul', 'fal'],
      properties: [
        { name: '+3 to All Skills', value: 3 },
        { name: '+40% Increased Attack Speed', value: 40 },
        { name: 'Resist All +40', value: 40 },
        { name: 'Magic Damage Reduced by 7', value: 7 },
      ],
      auras: [{ auraTag: 'Aura_OakSage', level: 16 }],
      levelRequirement: 65,
    });
  }
}
