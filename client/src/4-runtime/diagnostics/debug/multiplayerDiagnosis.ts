/**
 * One honest table about the current multiplayer state.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every failure in the multiplayer sprint presented identically from the
 * outside: a wrong screen. Grey viewport, empty server list, the wrong
 * character suite, an invisible partner. Six of those were fixed blind, each
 * costing a round trip across two terminals and a browser, because the failing
 * subsystem never left a trace — the world build either produced geometry or
 * quietly did not, and the two look the same on screen.
 *
 * This module takes a flat snapshot of already-collected values and decides
 * what each one MEANS. It deliberately does no measuring itself: every field
 * is read by a caller that has the object in hand, because the callers
 * (Engine, worldRuntime, playerModelSystem) are not reachable from a pure
 * function without dragging the whole runtime in behind a test.
 *
 * The rule it follows throughout: a check that cannot name the thing that owns
 * the fix is not worth rendering. "Not connected" is a symptom; "nothing is
 * listening on 8080, which is the server process, which you start with
 * `npm --prefix server run dev`" is a diagnosis.
 */

export interface MultiplayerDiagnosisInput {
  /** `MultiplayerClient.connected` */
  connected: boolean;
  /** Raw `WebSocket.readyState`, as a readable string. */
  socketState: string;
  playerId: string | null;
  roomId: string | null;
  /** Remote player ids the client knows about, from the lobby or snapshots. */
  remotePlayerIds: string[];
  /** Remote avatar groups currently visible in the scene. */
  visibleRemoteAvatars: number;
  /** World distance per remote player, so "not visible" can be qualified. */
  remoteDistances?: Record<string, number>;
  /** `PlayerModelSystem` registry size. */
  registrySize: number;
  /** Whether the LOCAL avatar group is visible. */
  localAvatarVisible: boolean;
  localEntityId: string | null;
  appState: string;
  /** Children on the active level group. Zero means no world was mounted. */
  levelGroupChildren: number;
  /** Mobs the frontier pack presenter currently draws. */
  packMobCount: number;
  /** Snapshots the interpolator is holding, for judging interpolation health. */
  bufferedSnapshots: number;
}

export interface DiagnosisCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  /** What to do about it, or null when the check passed. */
  fix: string | null;
}

export interface MultiplayerDiagnosis {
  connected: boolean;
  checks: DiagnosisCheck[];
  /** The first failing check, which is almost always the root cause. */
  firstFailure: DiagnosisCheck | null;
}

/**
 * Renders a one-line-per-check summary. Intended for the console; the browser
 * overlay is built on top of the same report rather than duplicating the logic.
 */
export function formatMultiplayerDiagnosis(report: MultiplayerDiagnosis): string {
  const rows = report.checks.map((check) => {
    const mark = check.ok ? 'OK  ' : 'FAIL';
    const fix = check.fix ? `\n       fix: ${check.fix}` : '';
    return `  [${mark}] ${check.label}: ${check.detail}${fix}`;
  });
  const head = report.connected
    ? 'Multiplayer diagnosis (connected)'
    : 'Multiplayer diagnosis (NOT connected)';
  return `${head}\n${rows.join('\n')}`;
}

export function collectMultiplayerDiagnosis(input: MultiplayerDiagnosisInput): MultiplayerDiagnosis {
  const checks: DiagnosisCheck[] = [];

  // ── Socket ────────────────────────────────────────────────────────────────
  // Checked first and phrased concretely, because a dead socket produces every
  // other symptom in this file. `1006` on its own is famously misread as a
  // flaky network; the fix line is the whole point of this check.
  checks.push({
    id: 'socket',
    label: 'Server socket',
    ok: input.connected,
    detail: input.connected
      ? `open (${input.socketState}), room ${input.roomId ?? 'none'}`
      : `not connected (readyState=${input.socketState})`,
    fix: input.connected
      ? null
      : 'Nothing is listening. Check the SERVER terminal first: a ts-node '
        + 'compile error exits before the port binds and looks exactly like this. '
        + 'If it compiled, start it with `npm --prefix server run dev` (port 8080).',
  });

  // ── Room ──────────────────────────────────────────────────────────────────
  const inRoom = !!input.roomId;
  checks.push({
    id: 'room',
    label: 'Room',
    ok: inRoom,
    detail: inRoom ? `joined ${input.roomId}` : 'no room id assigned',
    fix: inRoom
      ? null
      : 'The socket is up but the server never assigned a room. That is a lobby '
        + 'handshake issue, not a connection one — check that START SERVER was '
        + 'pressed and that the joiner picked the room from the list.',
  });

  // ── World ─────────────────────────────────────────────────────────────────
  // `children: 0` is the grey screen as a single number. It is deliberately
  // NOT reported as "waiting for players": a mounted world with no players and
  // no world are indistinguishable on screen, and only one of them is a bug.
  const hasWorld = input.levelGroupChildren > 0;
  checks.push({
    id: 'world',
    label: 'World mounted',
    ok: hasWorld,
    detail: `${input.levelGroupChildren} children on the active level group`,
    fix: hasWorld
      ? null
      : 'The level group is empty — this is the grey screen. On the frontier the '
        + 'build is staged and awaited; look for "[GameLaunch] Frontier MP world '
        + 'ready" in the console. Missing means the build failed; children: 0 with '
        + 'that line present means the build ran and produced nothing.',
  });

  // ── Local player ──────────────────────────────────────────────────────────
  const hasLocal = !!input.localEntityId;
  checks.push({
    id: 'local-player',
    label: 'Local player entity',
    ok: hasLocal,
    detail: hasLocal
      ? `${input.localEntityId} (avatar ${input.localAvatarVisible ? 'visible' : 'hidden'})`
      : 'no entity bound',
    fix: hasLocal && !input.localAvatarVisible
      ? 'The entity exists but its avatar group is hidden. That is the default '
        + 'state of PlayerModelSystem.localAvatarVisible and it is only cleared by '
        + 'the debug visual toggle — the multiplayer launch never clears it.'
      : hasLocal
        ? null
        : 'The snapshot has not bound a local entity yet. This is normal for the '
          + 'first second or two after a match starts; if it persists, the '
          + 'authoritative snapshot is not carrying a player entity for this id.',
  });

  // ── Remote avatars ────────────────────────────────────────────────────────
  // The "we cannot see each other" check. It separates three failures that all
  // look identical: nobody is known, they are known but not drawn, and they are
  // drawn but hidden.
  const remotesKnown = input.remotePlayerIds.length;
  const remotesVisible = input.visibleRemoteAvatars;
  const distanceNote = input.remoteDistances && Object.keys(input.remoteDistances).length > 0
    ? ` — ${Object.entries(input.remoteDistances)
      .map(([id, distance]) => `${id} at ${distance < 1000 ? `${distance.toFixed(1)}m` : `${(distance / 1000).toFixed(2)}km`}`)
      .join(', ')}`
    : '';
  const avatarDetail = remotesKnown === 0
    ? 'no remote players known yet'
    : `${remotesVisible} of ${remotesKnown} remote avatar(s) visible${distanceNote}`;
  // Three failures that all render as "I cannot see my partner". The registry
  // size is the separator: it is written by the snapshot reader BEFORE the
  // avatar group exists, so `known > 0 && registrySize === 0` means the partner
  // never arrived in the snapshot at all, and a correct registry with zero drawn
  // means the group build itself failed.
  const avatarFix = remotesKnown === 0
    ? 'The other player has not reached the session. Check their tab: the joiner '
      + 'must appear in the lobby list BEFORE the match starts, otherwise the '
      + 'host started alone with bots.'
    : remotesVisible > 0
      ? null
      : input.registrySize === 0
        ? `The lobby knows ${remotesKnown} remote player(s) but the entity registry is empty, `
          + 'so no authoritative snapshot ever carried them. Look for '
          + '"[PlayerModelSystem] Spawned PS1 character model" in the console — absent '
          + 'means PlayerModelSystem.syncFromPayload was never called with a player '
          + 'entity, which points at the server snapshot filter, not at rendering.'
        : `The entity registry holds ${input.registrySize} remote player(s) but no group is `
          + 'visible. Either the group was never built or it is hidden/outside the scene. '
          + 'Compare against the spawn log line for the same player id.';
  checks.push({
    id: 'remote-avatars',
    label: 'Partner visible',
    ok: remotesKnown > 0 && remotesVisible > 0,
    detail: avatarDetail,
    fix: avatarFix,
  });

  // ── Frontier pack ─────────────────────────────────────────────────────────
  // Not required for two players to see each other, so it never blocks. It is
  // listed because "the mobs are invisible" is the next question, and finding
  // out it is a pack problem rather than a world problem is worth one row.
  checks.push({
    id: 'frontier-pack',
    label: 'Frontier mobs',
    ok: true,
    detail: `${input.packMobCount} drawn, ${input.bufferedSnapshots} snapshot(s) buffered`,
    fix: null,
  });

  return {
    connected: input.connected,
    checks,
    firstFailure: checks.find((check) => !check.ok) ?? null,
  };
}
