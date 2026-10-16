/**
 * validate-template-literals.mjs
 * ═════════════════════════════════════════════════════════════════════════════
 * Catches the "unmasked backtick inside a template literal" bug class BEFORE
 * it reaches the compiler.
 *
 * THE BUG THIS EXISTS FOR
 * ═══════════════════════
 * `InventoryGridUI._injectCSS` holds ~380 lines of raw CSS in a template
 * literal, and its CSS comments document identifiers with Markdown backticks:
 *
 *     /* ── The Satchel ────────────────────────────────────────────────
 *        a player has no reason to know that. `ItemInstanceSystem` holds the
 *
 * That backtick CLOSES the template. TypeScript then parses
 * `holds the` / `ability-granting items and` / `` as a module declaration,
 * which is where TS1443 ("Module declaration names may only use quoted
 * strings") comes from — and then every following line is garbage, producing
 * ~29 unreadable follow-up errors and a webpack build that reports 30 errors
 * for what is one keystroke.
 *
 * WHY A STATIC CHECK AND NOT "JUST DON'T DO IT"
 * ══════════════════════════════════════════════════
 * Documenting with backticks is the house style across this codebase. The
 * author of that CSS comment did nothing unusual. So the rule cannot be "no
 * backticks in CSS" — it has to be a mechanical detector, which is what this is.
 *
 * HOW DETECTION WORKS
 * ═══════════════════
 * 1. A small state machine walks the file tracking line comments, block
 *    comments, '...' and "..." strings, and template literals. It is NOT a
 *    full TS parser and does not need to be — it only has to find where
 *    template literals start and end.
 * 2. For every template literal it tracks `{` / `}` balance. `${...}`
 *    interpolations are self-balancing, so they contribute a net zero and do
 *    not perturb the count.
 * 3. A healthy CSS/HTML/SQL template literal has balanced braces. One whose
 *    braces do not balance was terminated early by a stray backtick.
 * 4. The CSS-shape test (a `#id {` / `.class {` selector line, or >= 3
 *    `property: value;` declarations) keeps the check off ordinary TypeScript
 *    template strings that legitimately contain unbalanced braces.
 *
 * KNOWN LIMIT, STATED PLAINLY
 * ═══════════════════════════
 * This is a heuristic, not a proof. A truncated template whose remaining text
 * happens to balance its braces would pass. The compiler remains the
 * authority; this exists to turn a 30-error mystery into a one-line report
 * at commit time.
 *
 * Usage:
 *   node scripts/validate-template-literals.mjs   # verify
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const scriptFile = fileURLToPath(import.meta.url);
const __dirname = path.dirname(scriptFile);
const ROOT_DIR = path.resolve(__dirname, '..');

const SCAN_ROOTS = [
  path.join(ROOT_DIR, 'client', 'src'),
  path.join(ROOT_DIR, 'server', 'src'),
  path.join(ROOT_DIR, 'packages', 'shared-contracts', 'src'),
];

const SKIP_DIRS = new Set(['node_modules', 'dist', 'archive', 'coverage', '.git']);
const SCAN_EXTENSIONS = ['.ts', '.tsx'];

const SELECTOR_RE = /(^|\n)[ \t]*[#.][A-Za-z_][\w-]*[ \t]*\{/;
const DECL_RE = /(^|\n)[ \t]*[-a-zA-Z][\w-]*[ \t]*:[^;{}\n]*;/g;

/**
 * True when the literal's body reads as a stylesheet (or another brace-heavy
 * DSL) rather than as TypeScript source. This is the false-positive gate.
 */
export function looksLikeCss(body) {
  if (SELECTOR_RE.test(body)) return true;
  const declarations = body.match(DECL_RE);
  return declarations !== null && declarations.length >= 3;
}

/**
 * Skips a NESTED template literal (one appearing inside an interpolation),
 * returning the index just past its closing backtick. Interpolations can
 * contain backtick strings — `\${`a ${`b`}`}` — so this has to recurse.
 *
 * Brace depth is tracked so that a backtick inside a nested `${}` object is
 * not mistaken for the nested literal's terminator.
 */
function skipTemplate(content, start) {
  let j = start + 1;
  let depth = 0;
  while (j < content.length) {
    const ch = content[j];
    if (ch === '\\') { j += 2; continue; }
    if (depth === 0) {
      if (ch === '`') return j + 1;
      if (ch === '$' && content[j + 1] === '{') { depth = 1; j += 2; continue; }
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
    } else if (ch === '`') {
      j = skipTemplate(content, j);
      continue;
    }
    j++;
  }
  return j;
}

/**
 * Walks the source and returns every template literal with its start line,
 * body, and brace balance.
 *
 * Exported for `test/runtime/TemplateLiteralValidator.test.ts`.
 */
export function scanTemplateLiterals(content) {
  const templates = [];
  let i = 0;
  let line = 1;

  while (i < content.length) {
    const c = content[i];

    if (c === '\n') { line++; i++; continue; }

    // Line comment — backticks inside are documentation, not delimiters.
    if (c === '/' && content[i + 1] === '/') {
      while (i < content.length && content[i] !== '\n') i++;
      continue;
    }

    // Block comment — likewise inert. This is why the scanner cannot simply
    // strip comments: the bug we hunt lives inside a comment that is itself
    // inside a template literal.
    if (c === '/' && content[i + 1] === '*') {
      i += 2;
      while (i < content.length && !(content[i] === '*' && content[i + 1] === '/')) {
        if (content[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }

    // Quoted strings.
    if (c === "'" || c === '"') {
      const quote = c;
      i++;
      while (i < content.length) {
        if (content[i] === '\\') { i += 2; continue; }
        if (content[i] === quote) { i++; break; }
        if (content[i] === '\n') line++;
        i++;
      }
      continue;
    }

    // Template literal.
    if (c === '`') {
      const startLine = line;
      let j = i + 1;
      let depth = 0;
      let braces = 0;
      let closed = false;

      while (j < content.length) {
        const ch = content[j];
        if (ch === '\\') { j += 2; continue; }
        if (ch === '\n') line++;

        if (depth === 0) {
          if (ch === '`') { closed = true; j++; break; }
          if (ch === '$' && content[j + 1] === '{') { depth = 1; braces++; j += 2; continue; }
          if (ch === '{') braces++;
          else if (ch === '}') braces--;
        } else if (ch === '{') {
          depth++; braces++;
        } else if (ch === '}') {
          depth--; braces--;
        } else if (ch === '`') {
          // `continue`, NOT the shared `j++` below. The nested literal's closing
          // backtick is NOT the outer literal's closing brace: the very next
          // character is the `}` that closes this interpolation, and advancing
          // past it left `depth` stuck at 1 with `braces` stuck at 1. The
          // outer literal then ran to the end of the file, reported
          // `closed: false` and `braceDelta: 1` for a perfectly balanced
          // nested interpolation. `skipTemplate` does the same thing for the
          // same reason.
          j = skipTemplate(content, j);
          continue;
        }
        j++;
      }

      // A literal that closed at depth 0 while braces are still open was cut
      // short by a stray backtick, and that backtick sits AT `j - 1`. The body
      // is normally sliced just before it — but then the body ends mid-prose and
      // the culprit line it cut in half is not in the body at all, which is why
      // the preview came back `null` for the exact case the check exists for.
      // Reading on to the end of that source line gives the preview something to
      // quote.
      const cutShort = closed && braces !== 0;
      const bodyEnd = cutShort ? endOfLine(content, j - 1) : (closed ? j - 1 : j);

      templates.push({
        startLine,
        body: content.slice(i + 1, bodyEnd),
        closed,
        braceDelta: braces,
      });
      i = j;
      continue;
    }

    i++;
  }

  return templates;
}

/**
 * The rule. Returns a violation per CSS-shaped template literal whose braces
 * do not balance — i.e. one that a stray backtick cut short.
 */
export function collectUnbalancedCssTemplates(content) {
  const violations = [];
  for (const template of scanTemplateLiterals(content)) {
    if (template.braceDelta === 0) continue;
    if (!looksLikeCss(template.body)) continue;
    violations.push({
      kind: 'brace-imbalance',
      startLine: template.startLine,
      braceDelta: template.braceDelta,
      closed: template.closed,
      preview: firstSuspiciousLine(template.body),
    });
  }
  return violations;
}

/**
 * The rule that catches a stray backtick BETWEEN two CSS rules.
 *
 * WHY THE BRACE RULE IS NOT ENOUGH
 * ================================
 * A stylesheet is a sequence of balanced `{ ... }` blocks, so the running brace
 * count is zero at every boundary BETWEEN blocks — and a CSS comment lives
 * exactly there. A backtick in a comment above a rule therefore terminates the
 * literal with the count already back at zero, and the brace rule reports a
 * perfectly healthy `delta: 0`. That is not a narrow corner: the reproducer for
 * this was a comment directly under a rule, the way half the comments in
 * `_injectCSS` are written, and it cost three rounds of the same bug.
 *
 * THE SIGNAL, WHICH IS NOT A PROXY
 * ===============================
 * The defect has an exact shape: the literal now ends while a CSS comment is
 * still open. That is directly observable as one more comment OPENER than
 * closer in the recorded body — and it has no false positives, because a
 * backtick inside a CSS comment is never legitimate. There is nothing to tune
 * and nothing to allow.
 *
 * (Wording note for the next editor: this paragraph once spelled the opener and
 * closer as literal slash-star tokens inside its own block comment, which ended
 * the comment and broke the parse. Exactly the bug class this file exists for.)
 *
 * An earlier attempt inferred the truncation from the literal's surroundings
 * (an assignment in front, a `;` behind) and had to be thrown away: a stylesheet
 * used as an expression, `` `#a { color: red; }` + rest ``, is indistinguishable
 * from a literal cut short on prose. Neighbour-based rules cannot tell
 * concatenation from truncation. Counting the thing that is actually broken can.
 */
export function collectUnterminatedCssComments(content) {
  const violations = [];
  for (const template of scanTemplateLiterals(content)) {
    if (!looksLikeCss(template.body)) continue;
    const opened = (template.body.match(/\/\*/g) ?? []).length;
    const closedCount = (template.body.match(/\*\//g) ?? []).length;
    if (opened <= closedCount) continue;
    violations.push({
      kind: 'open-css-comment',
      startLine: template.startLine,
      braceDelta: template.braceDelta,
      closed: template.closed,
      preview: firstSuspiciousLine(template.body) ?? openCommentTail(template.body),
    });
  }
  return violations;
}

/** The tail of the comment the literal was cut inside, for the report. */
function openCommentTail(body) {
  const at = body.lastIndexOf('/*');
  if (at === -1) return null;
  return stripCommentFurniture(body.slice(at).split('\n')[0] ?? '').slice(0, 100);
}

/**
 * Index of the newline that ends the source line containing `index`, or the end
 * of the content if there is none. Used to read a truncated literal's last line
 * past the backtick that cut it.
 */
function endOfLine(content, index) {
  const newline = content.indexOf('\n', index);
  return newline === -1 ? content.length : newline;
}

/**
 * The line most likely to be the culprit: the first prose line inside the
 * literal that quotes an identifier with backticks.
 *
 * The CSS comment delimiters are stripped as well as the leading `*`. The bug
 * this guards against lives inside a block comment written into the stylesheet,
 * and a preview that reads "no. `ItemInstanceSystem` here" names the culprit
 * just as well as one with the comment furniture still attached.
 */
function firstSuspiciousLine(body) {
  for (const raw of body.split('\n')) {
    const trimmed = stripCommentFurniture(raw);
    if (/`[A-Za-z_$][A-Za-z0-9_$.]*`/.test(trimmed)) return trimmed.slice(0, 100);
  }
  return null;
}

/** A block-comment line, reduced to the prose inside it. */
function stripCommentFurniture(raw) {
  return raw
    .trim()
    .replace(/^\/\*+|\*+\/$/g, '')
    .replace(/^\*+/, '')
    .trim();
}

export function collectFiles(dir, fileList = []) {
  if (!fs.existsSync(dir)) return fileList;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(fullPath, fileList);
    else if (SCAN_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) fileList.push(fullPath);
  }
  return fileList;
}

function main() {
  console.log('====================================================');
  console.log('🎨 TEMPLATE LITERAL INTEGRITY');
  console.log('====================================================');

  const files = SCAN_ROOTS.flatMap((root) => collectFiles(root));
  const violations = [];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8');
    const found = [
      ...collectUnbalancedCssTemplates(content),
      ...collectUnterminatedCssComments(content),
    ];
    for (const violation of found) {
      violations.push({ file: path.relative(ROOT_DIR, file).split(path.sep).join('/'), ...violation });
    }
  }

  console.log(`Scanned ${files.length} TypeScript files.`);

  if (violations.length > 0) {
    console.error(`\n❌ ${violations.length} template literal(s) truncated by a stray backtick:\n`);
    for (const v of violations) {
      console.error(`   ${v.file}:${v.startLine}  [${v.kind}]`);
      if (v.preview) console.error(`      suspect line: ${v.preview}`);
      console.error(`      → escape the backticks as \\\` or move the comment above the literal\n`);
    }
    process.exit(1);
  }

  console.log('✅ No truncated CSS/HTML template literals found.');
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptFile) {
  main();
}