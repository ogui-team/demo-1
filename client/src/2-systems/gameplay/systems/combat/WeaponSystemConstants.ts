/**
 * WeaponSystemConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Module-level constants formerly defined inline in WeaponSystem.ts.
 * No behaviour changes — every value is identical.
 */

import type { Vector3 } from '@engine/1-kernel/core/public-api';

/** Scratch spread vector — mutated per `applySpread` call, never read after return. */
export const SPREAD_RIGHT: Vector3 = { x: 0, y: 0, z: 0 };

/** Scratch spread vector — mutated per `applySpread` call, never read after return. */
export const SPREAD_UP: Vector3 = { x: 0, y: 0, z: 0 };
