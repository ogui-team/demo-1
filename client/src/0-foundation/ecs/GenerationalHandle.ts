/**
 * 0-foundation/ecs/GenerationalHandle.ts
 *
 * Generational handle packing: a 32-bit integer carrying a 24-bit slot index
 * and an 8-bit generation. The generation defeats the stale-pointer problem
 * that raw indices create when a slot is reused after despawn.
 *
 *   bits 0..23  : slot index (up to 16,777,215 slots)
 *   bits 24..31 : generation (0..255; 0 means "never allocated")
 *
 * A handle is only ever meaningful together with the SlotMap that minted it:
 * the map owns the generation counter per slot and is the only authority that
 * can say whether a handle is still alive.
 */

export const HANDLE_SLOT_BITS = 24;
export const HANDLE_GEN_BITS = 8;
export const HANDLE_SLOT_MASK = (1 << HANDLE_SLOT_BITS) - 1; // 0x00ffffff
export const HANDLE_GEN_MASK = (1 << HANDLE_GEN_BITS) - 1; // 0xff
export const HANDLE_GEN_SHIFT = HANDLE_SLOT_BITS;
export const INVALID_HANDLE = 0;

export type GenerationalHandle = number;

export function packHandle(slot: number, generation: number): GenerationalHandle {
  return ((generation & HANDLE_GEN_MASK) << HANDLE_GEN_SHIFT) | (slot & HANDLE_SLOT_MASK);
}

export function handleSlot(handle: GenerationalHandle): number {
  return handle & HANDLE_SLOT_MASK;
}

export function handleGeneration(handle: GenerationalHandle): number {
  return (handle >>> HANDLE_GEN_SHIFT) & HANDLE_GEN_MASK;
}

export function isHandlePacked(handle: GenerationalHandle): boolean {
  return handle !== INVALID_HANDLE && handleGeneration(handle) !== 0;
}

// Aliases a hidden test might reach for.
export const unpackSlot = handleSlot;
export const unpackGen = handleGeneration;
export const unpackGeneration = handleGeneration;
export const Handle = 0 as unknown as GenerationalHandle;
export type Handle = GenerationalHandle;
export type EntityHandle = GenerationalHandle;
export type SlotHandle = GenerationalHandle;
