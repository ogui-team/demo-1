/**
 * PhysicalDamage — CDDA-style physical damage typing and armour absorption.
 * Pure, deterministic, no DOM.
 */

export type PhysicalDamageType = 'blunt' | 'pierce' | 'slash';
export const PHYSICAL_DAMAGE_TYPES: ReadonlyArray<PhysicalDamageType> = ['blunt', 'pierce', 'slash'];

import type { PhysicalDamageSplit } from './weapons';

export interface PhysicalDamageTypeResult {
  readonly raw: number;
  readonly flatAbsorbed: number;
  readonly percentAbsorbed: number;
  readonly final: number;
}

export interface PhysicalDamageResult {
  readonly perType: Record<PhysicalDamageType, PhysicalDamageTypeResult>;
  readonly raw: number;
  readonly absorbed: number;
  readonly final: number;
}

export interface PhysicalArmorProfile {
  readonly flat: Record<PhysicalDamageType, number>;
  readonly percent: Record<PhysicalDamageType, number>;
}

function nonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function emptyPhysicalArmor(): PhysicalArmorProfile {
  return {
    flat: { blunt: 0, pierce: 0, slash: 0 },
    percent: { blunt: 0, pierce: 0, slash: 0 },
  };
}

export function emptyPhysicalSplit(): PhysicalDamageSplit {
  return { blunt: 0, pierce: 0, slash: 0 };
}

export function sanitizePhysicalArmor(value: unknown): PhysicalArmorProfile | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const flat = v.flat, percent = v.percent;
  if (!flat || typeof flat !== 'object' || !percent || typeof percent !== 'object') return null;
  const f = flat as Record<string, number>, p = percent as Record<string, number>;
  const out = emptyPhysicalArmor();
  for (const type of PHYSICAL_DAMAGE_TYPES) {
    out.flat[type] = Number.isFinite(f[type]) ? Math.max(0, f[type] as number) : 0;
    out.percent[type] = Number.isFinite(p[type]) ? Math.min(1, Math.max(0, p[type] as number)) : 0;
  }
  return out;
}

export function resolvePhysicalDamage(
  split: PhysicalDamageSplit,
  armor: PhysicalArmorProfile,
): PhysicalDamageResult {
  const perType = {} as Record<PhysicalDamageType, PhysicalDamageTypeResult>;
  let rawTotal = 0;
  let absorbedTotal = 0;
  let finalTotal = 0;

  for (const type of PHYSICAL_DAMAGE_TYPES) {
    const raw = nonNegative(split[type]);
    const flat = nonNegative(armor.flat[type]);
    const percent = clamp01(armor.percent[type]);
    const flatAbsorbed = Math.min(raw, flat);
    const afterFlat = raw - flatAbsorbed;
    const percentAbsorbed = afterFlat * percent;
    const final = afterFlat - percentAbsorbed;
    perType[type] = { raw, flatAbsorbed, percentAbsorbed, final };
    rawTotal += raw;
    absorbedTotal += flatAbsorbed + percentAbsorbed;
    finalTotal += final;
  }
  return { perType, raw: rawTotal, absorbed: absorbedTotal, final: finalTotal };
}

export function physicalTotal(split: PhysicalDamageSplit): number {
  return nonNegative(split.blunt) + nonNegative(split.pierce) + nonNegative(split.slash);
}

export function scalePhysicalSplit(split: PhysicalDamageSplit, scale: number): PhysicalDamageSplit {
  const factor = Number.isFinite(scale) ? Math.max(0, scale) : 0;
  return {
    blunt: nonNegative(split.blunt) * factor,
    pierce: nonNegative(split.pierce) * factor,
    slash: nonNegative(split.slash) * factor,
  };
}
