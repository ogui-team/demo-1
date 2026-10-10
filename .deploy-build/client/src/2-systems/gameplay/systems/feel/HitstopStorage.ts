/**
 * RELOCATED — this file is a re-export and should be deleted.
 *
 * `HitstopStorage` now lives at
 *   client/src/1-kernel/core/kernel/HitstopStorage.ts
 *
 * It moved because `SimulationKernel.destroyEntity` has to swap it during dense
 * compaction, and 1-kernel cannot import from 2-systems without breaking the
 * unidirectional layering that `npm run validate:architecture` enforces. A
 * per-entity buffer that is not swapped on destroy hands its state to whichever
 * entity slides into the vacated slot, which is the same class of bug the
 * existing swap comment calls out.
 *
 * The impact-kind → tick-count mapping moved with it and now lives in
 * `./ImpactEvent.ts` as `ticksForImpactKind`, next to the taxonomy it reads.
 *
 * This shim exists only so that existing `@engine/2-systems/.../feel/HitstopStorage`
 * import paths keep resolving. Nothing in the feel layer imports this file —
 * `FeelCoordinator` reaches the kernel storage directly.
 */

export {
  HitstopStorage,
  MAX_HITSTOP_TICKS,
} from '@engine/1-kernel/core/kernel/HitstopStorage';
