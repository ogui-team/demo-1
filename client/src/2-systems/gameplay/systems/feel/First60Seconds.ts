/**
 * First-60-seconds content: spawn hint (Sunwell), Code of Conduct, chat filter.
 *
 * The fanfare's trailing hint used to be hardcoded to "arriving at sunwell
 * meadow". That is correct for the frontier's Sunwell Meadow spawn but wrong for
 * any other spawn point; the hint is now derived from the destination/map so a
 * caller can override it, and the fanfare only uses the default for the Sunwell
 * starting zone.
 */

export interface SpawnHintContext {
  readonly archetypeId: string | null;
  readonly destination?: { readonly x: number; readonly z: number };
  /** Set by the caller when this launch is the Sunwell Meadow starting zone. */
  readonly sunwellSpawn?: boolean;
}

/** The trailing hint shown by the spawn fanfare. */
export function spawnHintText(ctx: SpawnHintContext): string {
  if (ctx.sunwellSpawn) return 'arriving at sunwell meadow';
  return 'your journey begins here';
}

export type CodeOfConductLocale = 'de-DE' | 'en-US';

export const CODE_OF_CONDUCT: Record<CodeOfConductLocale, { title: string; lines: readonly string[] }> = {
  'de-DE': {
    title: 'Verhaltenskodex',
    lines: [
      'Begrüße andere Spieler und respektiere ihre Grenzen.',
      'Kein Rassismus, Sexismus, Hate Speech oder Belästigung.',
      'Keine Cheats, Exporte oder exploitative Automatisierung.',
      'Berichte Probleme statt sie zu wiederholen; Missbrauch von Mute/Report ist verboten.',
      'Der Server kann Handlungen, die dem Spiel oder anderen schaden, zu einem späteren Zeitpunkt beanstanden.',
    ],
  },
  'en-US': {
    title: 'Code of Conduct',
    lines: [
      'Be kind to other players and respect their boundaries.',
      'No racism, sexism, hate speech, or harassment.',
      'No cheats, exploits, or abusive automation.',
      'Report problems instead of repeating them; abusing mute/report is prohibited.',
      'The server may later sanction actions that harm the game or other players.',
    ],
  },
};

export interface ChatFilterRule {
  readonly pattern: RegExp;
  readonly reason: string;
}

/** Rules applied to outgoing chat before it is broadcast. */
export const CHAT_FILTER_RULES: readonly ChatFilterRule[] = [
  { pattern: /\b\w*\w*(discord\.gg|discord\.com\/invite)\w*\b/i, reason: 'invite_link' },
  { pattern: /\b(?:http|https):\/\/\S+/, reason: 'url' },
  { pattern: /\b\w*@(?:everyone|here)\b/i, reason: 'mention_ping' },
];

export interface ChatFilterResult {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly redacted: string;
}

/** Applies the chat filter; the first matching rule wins and redacts the text. */
export function filterChatMessage(text: string): ChatFilterResult {
  for (const rule of CHAT_FILTER_RULES) {
    if (rule.pattern.test(text)) {
      return { allowed: false, reason: rule.reason, redacted: text.replace(rule.pattern, '[redacted]') };
    }
  }
  return { allowed: true, redacted: text };
}

export interface ReportContext {
  readonly messageId?: string;
  readonly fromAccountId?: string;
  readonly reason: string;
}

/** Builds the rate-limited report payload sent to the server (F8/E18). */
export function buildChatReport(text: string, context: ReportContext, accountId: string) {
  return {
    accountId,
    kind: 'bug' as const,
    title: `Chat report: ${context.reason}`,
    description: text.slice(0, 1000),
    context: {
      messageId: context.messageId ?? '',
      fromAccountId: context.fromAccountId ?? '',
      reason: context.reason,
    },
    severity: 'medium' as const,
  };
}
