/**
 * The in-session identity of a connection, and why it is not the account id.
 *
 * WHAT WENT WRONG (NET-001, 2026-10-13)
 * -------------------------------------
 * A second player joining froze player 1 and made HP read as shared. The
 * mechanism was an overloaded identifier: `resolvePlayerIdForConnection`
 * answers "which ACCOUNT is this" — `usr_…` for a signed-in player,
 * `guest_…` for a guest — and that one string was used for everything
 * downstream: the lobby roster key, the `GameSession` player/entity key, the
 * snapshot's `localPlayerId`, the spawn-authority binding and the hitscan
 * target. An account id is not unique per CONNECTION, so two sockets holding
 * the same account id were one player everywhere:
 *
 *   · `LobbyManager.joinRoom` keys `room.players` by playerId, so the second
 *     socket REPLACED the first's lobby record — the roster showed one row and
 *     `onGameStart` sent GAME_START to one socket. Player 1 never started.
 *   · `GameSession.addPlayer` found `existing` and reused the same
 *     `PlayerState` and the same entity, so both sockets drove one capsule and
 *     read one HP pool. A shot at the peer hit yourself (the hitscan's
 *     self-exclusion is an id comparison), which is the "HP appears shared"
 *     half.
 *
 * Two tabs of one browser share the `guest_id` cookie; two headless sockets
 * from one machine share the IP fingerprint; one account in two tabs shares
 * the `usr_` id. All three are the same collision, and none of them is a
 * client the server can tell to go away — the server's only honest answer is
 * to give the second connection its OWN session identity.
 *
 * THE ACCOUNT ID IS NOT REPLACED — IT IS NO LONGER OVERLOADED
 * -----------------------------------------------------------
 * The account id keeps every property `PlayerIdAuthority.test.ts` pins: it is
 * server-derived, it is the inventory filename, it is stable across
 * reconnects, and its prefix namespaces keep guests and accounts disjoint.
 * What changes is that the value a CONNECTION uses inside a room is minted
 * separately: the account id when it is free — the normal case, unchanged on
 * the wire — and a connection-scoped id derived from the per-socket
 * `connectionId` when the account id is already live in that room. Inventory,
 * character lookups and the auth handshake keep using the account id.
 *
 * A COLLISION IS THE ONLY TRIGGER, ON PURPOSE
 * -------------------------------------------
 * Minting a derived id for every connection would rename every entity on the
 * wire for everyone, to fix a case that only exists when two connections
 * share an account. The room is the scope of the uniqueness, because a room
 * is the scope of the entity set: the same account may reconnect to a fresh
 * session and legitimately reuse its plain id once the old socket is gone
 * (`GameSession.removePlayer` deletes on close, so "already live" means
 * "currently connected", never "ever seen").
 */

/**
 * The separator between an account id and its connection suffix.
 *
 * Chosen so it cannot appear in an account id: `resolvePlayerIdForConnection`
 * derives from `usr_…`/`guest_…` (base64url fingerprints and server-minted
 * ids) and the malformed-handshake fallback (`generateDeterministicPlayerId`).
 * base64url's alphabet is `A–Z a–z 0–9 - _`, and `#` is not in it, so the
 * split is unambiguous and `accountIdOfSessionPlayerId` cannot be fooled by
 * an account id that happens to contain the separator.
 */
export const SESSION_ID_SEPARATOR = '#';

/**
 * The session identity one connection plays under inside one room.
 *
 * @param accountPlayerId The server-resolved account id for this connection.
 * @param connectionId    The immutable per-socket id minted at the handshake.
 * @param accountInUse    Whether that account id is ALREADY live in the room.
 * @returns The account id when it is free; otherwise the account id plus the
 *          connection suffix — unique per connection, stable for its life.
 */
export function mintSessionPlayerId(
  accountPlayerId: string,
  connectionId: string,
  accountInUse: boolean,
): string {
  if (!accountInUse) return accountPlayerId;
  return `${accountPlayerId}${SESSION_ID_SEPARATOR}${connectionId}`;
}

/**
 * The account id a session id was minted for. The inverse of
 * `mintSessionPlayerId`, and the only thing allowed to parse the separator —
 * the shape has exactly one writer, so it has exactly one reader.
 */
export function accountIdOfSessionPlayerId(sessionPlayerId: string): string {
  const separator = sessionPlayerId.indexOf(SESSION_ID_SEPARATOR);
  return separator >= 0 ? sessionPlayerId.slice(0, separator) : sessionPlayerId;
}

/** Whether this session id carries a connection suffix (a minted collision id). */
export function isDerivedSessionPlayerId(sessionPlayerId: string): boolean {
  return sessionPlayerId.includes(SESSION_ID_SEPARATOR);
}
