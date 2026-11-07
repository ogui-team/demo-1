export { StateTreeTCA } from './StateTreeTCA'
export type { TCAContext, TCARule, StateTreeNode, StateTreeOptions } from './StateTreeTCA'

export { GameplayTagSystem } from './GameplayTagSystem'
export type { TagMask, GameplayTagQuery, GameplayTagSystemOptions } from './GameplayTagSystem'
export { COMMON_TAGS, createCommonTagSystem, makeTagQuery } from './GameplayTagSystem'

export { CombatInputBuffer } from './CombatInputBuffer'
export type { BufferedInput, CombatInputBufferOptions, CombatInputBufferConfig } from './CombatInputBuffer'

export { ModularWeaponGenerator } from './ModularWeaponGenerator'
export type {
  WeaponTier,
  WeaponKind,
  WeaponDef,
  WeaponStats,
  WeaponModifiers,
  ModularWeaponGeneratorOptions,
  GenerateWeaponOptions,
} from './ModularWeaponGenerator'

export { StatusEffectManager } from './StatusEffectManager'
export type {
  ElementalType,
  StatModifier,
  StatusEffectDef,
  ActiveEffect,
  StatusEffectSnapshot,
} from './StatusEffectManager'
export { ELEMENTAL_EFFECTS, STUN_EFFECT, damageBuff, armorBuff } from './StatusEffectManager'

export { DamageCalculator } from './DamageCalculator'
export type { HitResult, DamageInput, DamageCalculatorOptions } from './DamageCalculator'

export { GameplayAbilitySystem } from './GameplayAbilitySystem'
export type {
  ResourceType,
  AbilityDef,
  AbilityState,
  CastResult,
  AbilityResources,
  AbilityContext,
  GameplayAbilitySystemOptions,
} from './GameplayAbilitySystem'
