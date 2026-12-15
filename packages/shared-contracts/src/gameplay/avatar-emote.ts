/**
 * Shared avatar-emote / avatar-status contract.
 */

export type AvatarEmoteId = 'wave' | 'salute' | 'point' | 'dance' | 'lean' | 'sit' | 'kneel';

/**
 * The RP emote vocabulary — the poses a player sets on themselves in the hub
 * (`/sit`, `/beg`, `/pray`, …). One byte on the wire (`EMOTE_WIRE_CODES`):
 * the player state replicates it in every snapshot, so it stays a code, not
 * a string.
 *
 * PARALLEL to `AvatarEmoteId` above, deliberately. That union is the transient
 * pose-broadcast vocabulary the server already speaks; this one is the
 * persistent, vocation-flavoured set (`beg`/`pray`/`cheer`/`campfire` have no
 * avatar-pose equivalent yet). `AVATAR_EMOTE_FOR_EMOTE` is the one mapping
 * between them — `null` means "no pose, the action is purely mechanical"
 * (a begging bowl is not an arm pose).
 */
export type EmoteId = 'none' | 'sit' | 'beg' | 'pray' | 'salute' | 'kneel' | 'cheer' | 'campfire';

export const EMOTE_IDS: readonly EmoteId[] = ['none', 'sit', 'beg', 'pray', 'salute', 'kneel', 'cheer', 'campfire'];

/** Wire codes: exactly one byte per emote in the replicated player state. */
export const EMOTE_WIRE_CODES: Readonly<Record<EmoteId, number>> = {
  none: 0,
  sit: 1,
  beg: 2,
  pray: 3,
  salute: 4,
  kneel: 5,
  cheer: 6,
  campfire: 7,
};

export function isEmoteId(id: string): id is EmoteId {
  return (EMOTE_IDS as readonly string[]).includes(id);
}

/** Which transient avatar pose (if any) an RP emote also plays. */
export const AVATAR_EMOTE_FOR_EMOTE: Readonly<Record<EmoteId, AvatarEmoteId | null>> = {
  none: null,
  sit: 'sit',
  beg: null,
  pray: 'kneel',
  salute: 'salute',
  kneel: 'kneel',
  cheer: 'wave',
  campfire: null,
};
export type AvatarStatusKind = 'idle' | 'afk' | 'rp' | 'ooc';

export const AVATAR_IDS: readonly AvatarEmoteId[] = ['wave', 'salute', 'point', 'dance', 'lean', 'sit', 'kneel'];
export const AVATAR_STATUSES: readonly AvatarStatusKind[] = ['idle', 'afk', 'rp', 'ooc'];

export const AVATAR_DURATIONS_MS: Record<AvatarEmoteId, number> = {
  wave: 2500, salute: 2500, point: 1800, dance: 30_000, lean: 8000, sit: 65_000, kneel: 30_000,
};
export const AVATAR_MESSAGE: Record<AvatarEmoteId, string> = {
  wave: 'Says: /wave', salute: 'Says: /salute', point: 'Says: /point', dance: 'Says: /dance',
  lean: 'Says: /lean', sit: 'Says: /sit', kneel: 'Says: /kneel',
};
export const AVATAR_STATUS_DURATIONS_MS: Record<AvatarStatusKind, number> = {
  idle: 0, afk: 18_000, rp: 0, ooc: 0,
};
export const AVATAR_STATUS_MESSAGE: Record<AvatarStatusKind, string> = {
  idle: 'IDLE', afk: 'AFK', rp: 'RP', ooc: 'OOC',
};

export const AVATAR_EMOTE_COMMANDS: Record<string, AvatarEmoteId> = Object.fromEntries(
  AVATAR_IDS.map((id) => [`/${id}`, id]),
);
export const AVATAR_EMOTE_IDS: readonly AvatarEmoteId[] = AVATAR_IDS;
export const AVATAR_EMOTE_DURATIONS_MS = AVATAR_DURATIONS_MS;
export const AVATAR_EMOTE_MESSAGE = 'AVATAR_EMOTE';

export function isAvatarEmoteId(id: string): id is AvatarEmoteId {
  return (Object.values(AVATAR_EMOTE_COMMANDS) as string[]).includes(id);
}

export function parseAvatarEmoteCommand(text: string): AvatarEmoteId | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const cmd = `/${trimmed.slice(1).split(/\s+/)[0].toLowerCase()}`;
  return AVATAR_EMOTE_COMMANDS[cmd] ?? null;
}

export interface ParsedAvatarStatus { kind: AvatarStatusKind; text: string }
export function parseAvatarStatusCommand(text: string): ParsedAvatarStatus | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.slice(1).split(/\s+/);
  const kind = (['idle', 'afk', 'rp', 'ooc'] as const).find((k) => k === parts[0].toLowerCase());
  if (!kind) return null;
  return { kind, text: parts.slice(1).join(' ') };
}

export function formatAvatarStatus(kind: AvatarStatusKind, text: string): string {
  // `AFK — back at six`, the format the W1.7 note documents. The label is the
  // short kind tag, not a sentence: this string is a status LINE beside a name,
  // and the old full-sentence templates produced ` speaks OOC` (a leading space
  // where `<player>` was) rather than anything renderable.
  const label = AVATAR_STATUS_MESSAGE[kind];
  return text ? `${label} — ${text}` : label;
}
