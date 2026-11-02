/**
 * Full game boot entry.
 *
 * Lazy-loaded by bootloader.menu.ts when the player clicks "Play". Imports
 * the complete game runtime (all systems, multiplayer, world builder, etc.)
 * and bootstraps it. This module is intentionally separate so the menu bundle
 * does not pay for game code until it is actually needed.
 */

import { bootstrapExtendedRuntime } from './4-runtime/runtime/bootstrapClientRuntime';

export async function bootGame(): Promise<void> {
  await bootstrapExtendedRuntime();
}
