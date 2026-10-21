/**
 * i18nLiteralRule — the lint that keeps player-facing text in the string table.
 *
 * WHY IT LIVES HERE AND NOT IN `scripts/`
 * =======================================
 * `scripts/**` is lead-owned during this wave, so the RULE is written here,
 * beside the panels it guards, and the lead wires it in. The wiring is four
 * lines in `scripts/validate-template-literals.mjs`:
 *
 *   import { collectUnlocalisedUiStrings, SCOPED_UI_FILES }
 *     from '../client/src/4-runtime/ui/i18n/i18nLiteralRule.mjs';
 *   …
 *   const scoped = SCOPED_UI_FILES.map((file) => ({
 *     file,
 *     content: fs.readFileSync(path.join(ROOT_DIR, file), 'utf-8'),
 *   }));
 *   const uiViolations = collectUnlocalisedUiStrings(scoped);
 *
 * The rule is ALSO run as a test (`test/client/engine/ui/LocalisationSlice.test.ts`),
 * so the gate exists in this branch whether or not the script is wired yet.
 *
 * WHAT IT LOOKS FOR
 * =================
 * A string literal with WORDS in it, assigned to something the player reads:
 *
 *   el.textContent = 'Health'                 → violation
 *   el.textContent = `Updated ${feed.date}`   → violation (the "Updated " part)
 *   el.textContent = `LV ${level} · 40 / 100` → violation (the "LV " / " XP" parts)
 *   el.textContent = `${p.hp}`                 → fine (no words, only data)
 *   el.textContent = `· ${a} · ${b}`          → fine (a separator, not a word)
 *   el.textContent = item.label               → fine (data, not a literal)
 *   el.textContent = t('hud.health')          → fine (it IS the table)
 *
 * The "has a word in it" test is what keeps the rule from crying wolf: the
 * same files are full of CSS values, element ids and numeric placeholders,
 * and none of those are text a translator has to see. A literal with no
 * letters cannot be a sentence, so it cannot be a missed translation.
 *
 * WHY IT IS A SINK LIST AND NOT "ANY STRING LITERAL"
 * ===================================================
 * A rule that flagged every literal in these files would flag every CSS
 * value, every element id and every numeric placeholder — hundreds of
 * findings, no signal, and a gate that cries wolf is a gate people turn off.
 * So the rule knows where player-facing text lands: the DOM text sinks, the
 * aria attributes, the two methods that put text on screen, and the fields
 * whose value is rendered later.
 *
 * WHY IT REPORTS ITS OWN SCOPE
 * =============================
 * A source-scanning rule whose region extraction silently matches nothing
 * passes on ANY input, including the bug it exists to catch. Seven of the
 * wave's failures were exactly that. So the result carries a `scanned` block
 * — files, sinks and literals seen — and the test asserts those numbers are
 * non-zero BEFORE it believes a clean result.
 */

/**
 * The DOM properties that put text in front of the player.
 */
const SINK_PROPERTIES = ['textContent', 'innerText', 'innerHTML', 'title', 'placeholder', 'alt', 'ariaLabel'];

/**
 * The attributes that put text in front of the player (or a screen reader).
 */
const SINK_ATTRIBUTES = ['aria-label', 'title', 'alt'];

/**
 * The methods that put text on screen. A literal passed to one of these is
 * player-facing even though it never touches a DOM property.
 */
const SINK_FUNCTIONS = ['showNotification', 'setFooter', 'showMessage'];

/**
 * Fields whose value is rendered LATER, somewhere else.
 *
 * `waveStatusText` is assigned in one method and drawn in another, so a
 * sink-only rule would never see it. The list is explicit rather than
 * inferred: an inferred list would have to guess which assignments are
 * display text, and a guess that is wrong in one direction misses strings
 * and wrong in the other flags data.
 */
const STRING_FIELDS = ['waveStatusText'];

/**
 * The files the rule guards — the panels of the first localisation slice.
 *
 * Repo-relative, because that is what the script has: it reads them from the
 * repository root.
 */
export const SCOPED_UI_FILES = [
  'client/src/4-runtime/ui/MainMenuRenderer.ts',
  'client/src/2-systems/gameplay/systems/HUDSystem.ts',
];

/**
 * True when a piece of literal text contains a WORD.
 *
 * ASCII letters only: the source strings are English, so an ASCII letter is
 * the signal that there is something to translate. `∞`, `✕`, `0 / 0` and
 * `·` have none, and none of them is a sentence.
 */
export function containsWord(text) {
  return /[A-Za-z]/.test(text);
}

/**
 * The literal text of a template body, with the interpolations removed.
 *
 * `Updated ${date}` keeps "Updated "; `${a} · ${b}` keeps " · ", which is a
 * separator and not a word.
 */
export function literalTextOfTemplate(body) {
  return body.replace(/\$\{[^}]*\}/g, '');
}

/**
 * Strip a trailing `//` comment, respecting quotes.
 *
 * A comment can contain an apostrophe ("don't"), and a naive strip would
 * then cut the line in the wrong place and produce a phantom violation.
 */
export function stripLineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

function bracketDelta(text) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
  }
  return depth;
}

/**
 * The text of a statement that starts on `lineIndex`, continuing over the
 * following lines while the statement is still open.
 *
 * "Still open" is two things, not one. A bracket that has not closed is the
 * obvious case. The other is a line that simply has not ended its statement
 * yet — `el.textContent = cond` followed by `? \`a ${x}\`` and `: 'b';` is
 * ONE statement spread over three lines, and stopping at the first line
 * would miss the second and third literals. Stopping at a line that is
 * clearly a continuation is what the indentation and the leading operator
 * are for.
 */
function statementText(lines, lineIndex) {
  const baseIndent = lines[lineIndex].search(/\S/);
  let text = lines[lineIndex];
  let end = lineIndex;
  while (end - lineIndex < 10 && end + 1 < lines.length) {
    const trimmed = text.trimEnd();
    const endsStatement = trimmed.endsWith(';') || trimmed.endsWith(',') || trimmed.endsWith('}') || trimmed.endsWith(')');
    if (endsStatement && bracketDelta(text) <= 0) break;
    const next = lines[end + 1];
    const nextTrimmed = next.trim();
    const nextIndent = next.search(/\S/);
    const isContinuation = nextIndent > baseIndent || /^[?:.,)\]}|&+]/.test(nextTrimmed);
    if (!isContinuation) break;
    end += 1;
    text += '\n' + next;
  }
  return { text, endLine: end };
}

/**
 * The first argument of a call, up to a top-level comma.
 */
export function firstArgument(argsText) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < argsText.length; i += 1) {
    const ch = argsText[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth -= 1; continue; }
    if (ch === ',' && depth === 0) return argsText.slice(0, i);
  }
  return argsText;
}

/**
 * The argument list of a call, from the opening bracket to its match.
 */
function callArguments(text, openIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return text.slice(openIndex + 1);
}

/**
 * Remove the `t('…')` calls from an expression.
 *
 * The key inside a `t()` call is a string literal, but it is a string
 * literal in the TABLE, not in the panel — so it must not be reported as an
 * untranslated literal.
 *
 * This is a SCANNER and not a regex, because the arguments are expressions:
 * `t('hud.horde.nextWave', { seconds: Math.ceil(payload.nextWaveIn) })`
 * has parentheses inside the argument list, and a regex that stops at the
 * first `)` leaves the key behind — which is how a rule that strips
 * translation calls ends up reporting the translation keys themselves.
 */
export function stripTranslationCalls(expression) {
  const CALL_NAMES = ['translate', 't'];
  let out = '';
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i];

    // A string literal: copied verbatim, so a `t(` inside it is text.
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < expression.length) {
        if (expression[j] === '\\') { j += 2; continue; }
        if (expression[j] === quote) { j += 1; break; }
        j += 1;
      }
      out += expression.slice(i, j);
      i = j;
      continue;
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      const previous = i > 0 ? expression[i - 1] : '';
      if (!/[A-Za-z0-9_$]/.test(previous)) {
        const name = CALL_NAMES.find((candidate) => expression.startsWith(candidate, i));
        if (name) {
          let j = i + name.length;
          while (j < expression.length && /\s/.test(expression[j])) j += 1;
          if (expression[j] === '(') {
            let depth = 0;
            let k = j;
            while (k < expression.length) {
              const c = expression[k];
              if (c === "'" || c === '"' || c === '`') {
                const quote = c;
                k += 1;
                while (k < expression.length) {
                  if (expression[k] === '\\') { k += 2; continue; }
                  if (expression[k] === quote) { k += 1; break; }
                  k += 1;
                }
                continue;
              }
              if (c === '(') depth += 1;
              else if (c === ')') {
                depth -= 1;
                if (depth === 0) { k += 1; break; }
              }
              k += 1;
            }
            out += '__T_KEY__';
            i = k;
            continue;
          }
        }
      }
    }

    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Every string literal in an expression, with the template interpolations
 * removed from the template ones.
 */
export function extractLiterals(expression) {
  const literals = [];
  const push = (kind, raw) => {
    const text = kind === 'template' ? literalTextOfTemplate(raw) : raw;
    literals.push({ kind, text });
  };
  for (const match of expression.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) push('single', match[1]);
  for (const match of expression.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) push('double', match[1]);
  for (const match of expression.matchAll(/`((?:[^`\\]|\\.)*)`/g)) push('template', match[1]);
  return literals;
}

function sinkPropertyPattern() {
  return new RegExp(`\\.\\s*(${SINK_PROPERTIES.join('|')})\\s*=(?!=)\\s*`);
}

function sinkAttributePattern() {
  return new RegExp(`setAttribute\\(\\s*['"](${SINK_ATTRIBUTES.join('|')})['"]\\s*,\\s*`);
}

function sinkFunctionPattern() {
  return new RegExp(`\\.\\s*(${SINK_FUNCTIONS.join('|')})\\s*\\(`);
}

function stringFieldPattern() {
  return new RegExp(`(?:^|[^\\w.$])(?:this\\.)?(${STRING_FIELDS.join('|')})\\s*=(?!=)\\s*`);
}

/**
 * Collect the violations in one file.
 *
 * Returns both the violations and what the scan SAW, so a caller can prove
 * the scan matched something before it believes a clean result.
 */
export function collectUnlocalisedInFile(file, content) {
  const lines = content.split('\n');
  const codeLines = lines.map((line) => stripLineComment(line));

  const violations = [];
  let sinks = 0;
  let literals = 0;

  const propertyRe = sinkPropertyPattern();
  const attributeRe = sinkAttributePattern();
  const functionRe = sinkFunctionPattern();
  const fieldRe = stringFieldPattern();

  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i];
    if (!line.trim()) continue;

    const candidates = [];

    let match = propertyRe.exec(line);
    if (match) {
      const { text, endLine } = statementText(codeLines, i);
      candidates.push({ sink: match[1], expression: text.slice(match.index + match[0].length), line: i + 1, endLine: endLine + 1 });
    }

    match = attributeRe.exec(line);
    if (match) {
      const args = callArguments(line, match.index + match[0].length - 1);
      candidates.push({ sink: `setAttribute(${match[1]})`, expression: firstArgument(args), line: i + 1, endLine: i + 1 });
    }

    match = functionRe.exec(line);
    if (match) {
      const openIndex = line.indexOf('(', match.index);
      const args = callArguments(line, openIndex);
      candidates.push({ sink: match[1], expression: firstArgument(args), line: i + 1, endLine: i + 1 });
    }

    match = fieldRe.exec(line);
    if (match) {
      const { text, endLine } = statementText(codeLines, i);
      const expression = text.slice(match.index + match[0].length);
      candidates.push({ sink: match[1], expression, line: i + 1, endLine: endLine + 1 });
    }

    for (const candidate of candidates) {
      sinks += 1;
      const withoutCalls = stripTranslationCalls(candidate.expression);
      for (const literal of extractLiterals(withoutCalls)) {
        literals += 1;
        if (!containsWord(literal.text)) continue;
        violations.push({
          file,
          line: candidate.line,
          sink: candidate.sink,
          text: literal.text.trim().slice(0, 120),
        });
      }
    }
  }

  return { violations, scanned: { sinks, literals } };
}

/**
 * Collect the violations across several files.
 *
 * `entries` is `[{ file, content }]`. The `scanned` block is the sum over the
 * files, and it is the caller's job to assert it is non-empty: a rule that
 * matched nothing and reported nothing is indistinguishable from a clean
 * file, and that is the failure this whole shape is about.
 */
export function collectUnlocalisedUiStrings(entries) {
  const violations = [];
  const scanned = { files: 0, sinks: 0, literals: 0 };
  for (const entry of entries) {
    const result = collectUnlocalisedInFile(entry.file, entry.content);
    violations.push(...result.violations);
    scanned.files += 1;
    scanned.sinks += result.scanned.sinks;
    scanned.literals += result.scanned.literals;
  }
  return { violations, scanned };
}
