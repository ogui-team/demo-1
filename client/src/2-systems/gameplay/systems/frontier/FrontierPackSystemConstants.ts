/**
 * FrontierPackSystemConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Module-level constants formerly defined inline in FrontierPackSystem.ts.
 * No behaviour changes — every value is identical.
 */

/** Sizing */

import { FRONTIER_PACK } from './FrontierContracts';

/** System id, for diagnostics and logging. */
export const SYSTEM_ID = 'frontier.pack';

/** Max mobs alive at once, from the content table. */
export const MAX_MOBS = FRONTIER_PACK.maxMobs;
/** Max packs alive at once, from the content table. */
export const MAX_PACKS = FRONTIER_PACK.maxPacks;

/** Sentinel for "no mob" / "no pack". Int32Array can hold -1 safely. */
export const NO_SLOT = -1;
export const NO_PACK = -1;

/** Frame stamp ceiling. Wraps at 65535 and is compared by inequality only. */
export const FRAME_STAMP_MODULO = 65536;
