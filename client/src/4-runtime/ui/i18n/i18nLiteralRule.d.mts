/**
 * Types for `i18nLiteralRule.mjs`.
 *
 * The rule is plain ESM so that `scripts/validate-template-literals.mjs` can
 * import it directly with `node` — no loader, no build step. TypeScript
 * needs a declaration to type the import, and a `.mjs` specifier resolves to
 * a `.d.mts` declaration.
 */

export interface UnlocalisedStringViolation {
  /** Repo-relative path of the file the literal is in. */
  readonly file: string;
  /** 1-based line of the sink. */
  readonly line: number;
  /** The sink that received it — `textContent`, `showNotification`, … */
  readonly sink: string;
  /** The literal text, trimmed. */
  readonly text: string;
}

export interface ScanScope {
  /** How many files were read. */
  readonly files: number;
  /** How many sinks were examined. */
  readonly sinks: number;
  /** How many string literals were found in those sinks. */
  readonly literals: number;
}

export interface UnlocalisedScanResult {
  readonly violations: UnlocalisedStringViolation[];
  /** What the scan SAW — a caller must assert this is non-empty. */
  readonly scanned: ScanScope;
}

/** The files the rule guards. Repo-relative. */
export declare const SCOPED_UI_FILES: string[];

/** True when a piece of literal text contains a word. */
export declare function containsWord(text: string): boolean;

/** The literal text of a template body, with the interpolations removed. */
export declare function literalTextOfTemplate(body: string): string;

/** Strip a trailing `//` comment, respecting quotes. */
export declare function stripLineComment(line: string): string;

/** The first argument of a call, up to a top-level comma. */
export declare function firstArgument(argsText: string): string;

/** Remove the `t('…')` calls from an expression. */
export declare function stripTranslationCalls(expression: string): string;

/** Every string literal in an expression. */
export declare function extractLiterals(
  expression: string,
): Array<{ kind: 'single' | 'double' | 'template'; text: string }>;

/** Collect the violations in one file. */
export declare function collectUnlocalisedInFile(
  file: string,
  content: string,
): { violations: UnlocalisedStringViolation[]; scanned: { sinks: number; literals: number } };

/** Collect the violations across several files. */
export declare function collectUnlocalisedUiStrings(
  entries: Array<{ file: string; content: string }>,
): UnlocalisedScanResult;
