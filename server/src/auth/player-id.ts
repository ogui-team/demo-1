import { generateDeterministicPlayerId } from '../utils/DeterministicIdHash';
import type { RequestAuthContext } from './types';

/**
 * The authoritative player id for a connection.
 *
 * IT IS THE SERVER'S IDENTITY, FULL STOP. There is no third case where a client-supplied
 * string is believed, and the reason is that this value is a FILENAME.
 *
 * WHAT IT USED TO DO
 * -----------------
 * The guest arm returned `requestedPlayerId` — the raw `msg.playerId` off the browser
 * message — verbatim, with no format check, no length cap and no ownership check. Since
 * `InventoryManager.inventoryPath` is `` `${safeName(playerId)}_inventory.json` `` and
 * the scoreboard is keyed on the same string, that made three things forgeable from a
 * browser:
 *
 *   · **Inventory theft.** A guest sends `playerId: "usr_9f2c…"` — a real signed-in
 *     player's id — and is then handed that player's inventory file, read and writable.
 *   · **Identity collision.** Two connections sharing one id share one scoreboard row and
 *     one save file. When the real owner signs in properly, `resolvePlayerIdForConnection`
 *     returns the same string, so a guest and an account are the same player.
 *   · **Path games.** `safeName` collapses every illegal character to `_`, so
 *     `"../../etc/passwd"` and `".._.._etc_passwd"` are the same file.
 *
 * NONE OF IT WAS AN ACCIDENT AT THE USE SITE. `InventoryManager` is correct to key on
 * player id; the defect was upstream of it, in a value the client was allowed to choose.
 *
 * WHY THE GUEST IS NOT JUST REPLACED WITH A RANDOM ID
 * ----------------------------------------------------
 * The obvious fix — mint a fresh id per guest connection — closes the hole and breaks the
 * feature. A guest would lose their inventory on every reconnect, which is exactly what a
 * demo with friends cannot tolerate.
 *
 * So the guest keeps a STABLE identity, and it is one the server already computes:
 * `buildGuestSnapshot` mints `guest_<base64url(ip|ua)>` from the connection's own address
 * and user agent (`request-auth.ts`). Using it means:
 *
 *   · it cannot be chosen or guessed by the client
 *   · it is stable across reconnects from the same browser and network
 *   · it is namespaced `guest_`, so it can never collide with a server-minted `usr_…`
 *
 * THE LIMITATION, STATED PLAINLY
 * ------------------------------
 * Two players behind one NAT with the same browser build share a guest id, because "same
 * IP and user agent" is the only thing a guest has. That is a real collision and it is
 * inherent to guest access; it is also strictly better than the alternative, where any
 * client can claim ANY id at all. Signing in is the answer, and the UI already offers it.
 *
 * THE CLIENT-SUPPLIED ID IS GONE FROM THE SIGNATURE
 * -------------------------------------------------
 * The fourth parameter used to be `msg.playerId`, and it stayed after the trust was removed —
 * "retained so the change is visible in the diff". That was right while the call sites were
 * still being migrated and it is wrong now: a parameter named for a value the function
 * ignores is a standing invitation to wire it back up, and a reader of the signature has to
 * open the implementation to learn that the obvious argument is dead. Both call sites are
 * updated; passing a fourth argument here is now a compile error, which is the useful kind.
 *
 * @param authContext Carries the server-resolved identity for this connection.
 * @param sessionId   Kept for callers and diagnostics; the id no longer depends on it.
 * @param connectionId Kept for the same reason, and for the diagnostic fallback below.
 */
export function resolvePlayerIdForConnection(
  authContext: RequestAuthContext,
  sessionId: string,
  connectionId: string,
): string {
  const userId = authContext.identitySnapshot?.userId;
  if (typeof userId === 'string' && userId.length > 0) return userId;

  // Unreachable for a well-formed auth context, and NOT a licence to trust the client.
  // `buildGuestSnapshot` always sets `userId`, so an absent one means the handshake did
  // not run — and the answer to that is a server-derived id, not the caller's. Fail
  // loudly in the log because it indicates a broken handshake rather than a guest.
  console.warn(
    '[player-id] Auth context carried no userId; deriving one from the connection. '
    + 'This should not happen outside a test.',
  );
  return generateDeterministicPlayerId(sessionId || 'lobby', connectionId);
}