import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const CLIENT_SRC = path.join(ROOT_DIR, 'client', 'src');
const SERVER_SRC = path.join(ROOT_DIR, 'server', 'src');
const SHARED_CONTRACTS_SRC = path.join(ROOT_DIR, 'packages', 'shared-contracts', 'src');

// Layer hierarchy (lower index = lower layer, cannot import higher index)
//
// `games` and `workers` were MISSING from this map until 2026-11-05, which
// made every file under them invisible to this gate: getLayerOfPath returned
// null, analyzeClientFile returned before the first rule, and
// CLIENT_IMPORTING_SERVER - the one rule those 42 files must never break -
// never ran on any of them. The levels below are not chosen for symmetry,
// they are FORCED by the existing import graph:
//
//   games    imports {0,2,4} and is imported by 4-runtime  -> only L4 is clean
//   workers  imports {0,1}   and is imported by 4-runtime  -> L1..L4, take L1
//            (the most restrictive against future upward imports)
//
// `assets` stays OUT of this map on purpose. AGENTS.md declares
// `client/src/assets/` layer-null, and it has a genuine cycle with 2-systems
// (11 imports each way) that no single level can express: at L2 both
// directions are same-level and therefore unchecked, so assigning a level
// would buy nothing while contradicting the documented contract. Instead the
// CLIENT_IMPORTING_SERVER rule below no longer depends on layer membership at
// all, which is what actually closes the gap for assets.
const LAYER_ORDER = {
  '0-foundation': 0,
  '1-kernel': 1,
  '2-systems': 2,
  '3-network': 3,
  '4-runtime': 4,
  workers: 1,
  games: 4,
};

function getAllFiles(dir, ext = '.ts') {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'archive' || entry.name === '__tests__') continue;
      files.push(...getAllFiles(fullPath, ext));
    } else if (entry.isFile() && fullPath.endsWith(ext) && !fullPath.endsWith('.d.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

function getLayerOfPath(filePath) {
  const rel = path.relative(CLIENT_SRC, filePath);
  const firstDir = rel.split(path.sep)[0];
  if (firstDir in LAYER_ORDER) {
    return firstDir;
  }
  return null;
}

/**
 * Extract an import specifier from a single line, covering:
 *  - import ... from '...'        (static, named/default/type/namespace)
 *  - import '...'                 (bare side-effect import)
 *  - import('...')                (dynamic import)
 *  - export ... from '...'        (re-export)
 *  - require('...')                (CJS escape hatch)
 * Returns the specifier or null.
 */
function extractImportPath(line) {
  // Skip comment lines entirely (a `from '...'` inside prose or a quoted
  // example path in a comment must not be treated as an import).
  const trimmed = line.trimStart();
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
    return null;
  }
  // Static / re-export / type-only forms with a `from` clause:
  let match = line.match(/(?:^|\s)from\s+['"]([^'"]+)['"]/);
  if (match) return match[1];
  // Bare side-effect import: import './module.css' (but NOT import x from, which the from-clause already caught)
  match = line.match(/^\s*import\s+['"]([^'"]+)['"]/);
  if (match) return match[1];
  // Dynamic import: await import('...') / import('...')
  match = line.match(/(?:^|[^.\w])import\(\s*['"]([^'"]+)['"]\s*\)/);
  if (match) return match[1];
  // CJS require
  match = line.match(/require\(\s*['"]([^'"]+)['"]\s*\)/);
  if (match) return match[1];
  return null;
}

/**
 * Findings for ONE client file. Pure: takes the content so tests can feed
 * synthetic source without touching the filesystem.
 *
 * There is deliberately NO `if (!currentLayer) return` here. The original had
 * one, and it meant every file under `client/src/{assets,games,workers}` (42
 * files) skipped ALL rules — including CLIENT_IMPORTING_SERVER, which is the
 * one rule those files must never break. A file with no layer still cannot
 * import the server; it merely has no position in the upward-ordering check.
 */
export function collectClientFileFindings(filePath, content) {
  const findings = [];
  const currentLayer = getLayerOfPath(filePath);
  // null for unlayered dirs. Must be checked explicitly: `null < 2` is true in
  // JS, so a bare `currentLevel < targetLevel` would flag assets importing
  // 2-systems as an upward violation.
  const currentLevel = currentLayer === null ? null : LAYER_ORDER[currentLayer];
  const lines = content.split('\n');

  lines.forEach((line, index) => {
    const importPath = extractImportPath(line);
    if (!importPath) return;

    // Check layer of target import if it's an alias or relative import
    let targetLayer = null;

    if (importPath.startsWith('@engine/')) {
      const parts = importPath.replace('@engine/', '').split('/');
      if (parts[0] in LAYER_ORDER) {
        targetLayer = parts[0];
      }
    } else if (importPath.startsWith('.')) {
      // Resolve relative import
      const absImport = path.resolve(path.dirname(filePath), importPath);
      targetLayer = getLayerOfPath(absImport);
    }

    if (currentLevel !== null && targetLayer !== null) {
      const targetLevel = LAYER_ORDER[targetLayer];
      // RULE: Lower layer cannot import from higher layer
      if (currentLevel < targetLevel) {
        findings.push({
          file: path.relative(ROOT_DIR, filePath),
          line: index + 1,
          importPath,
          rule: 'UPWARD_LAYER_VIOLATION',
          detail: `Layer ${currentLevel} (${currentLayer}) cannot import higher layer ${targetLevel} (${targetLayer})`,
        });
      }
    }

    // E1 (P1.5): sealed foundation layers (0-foundation / 1-kernel) must never
    // pull Aurelia cartridge logic in. The cartridge logic lives under
    // client/src/game/** and Aurelia prefabs under client/src/assets/prefabs/;
    // reaching for it would bypass the GameCartridgeDefinition/DI boundary.
    if (currentLevel === 0 || currentLevel === 1) {
      const p = importPath.replace(/\\/g, '/');
      if (/(^|\/)client\/src\/game\/|\/game\/aurelia\/|aurelia[\-\_]prefab/i.test(p)) {
        findings.push({
          file: path.relative(ROOT_DIR, filePath),
          line: index + 1,
          importPath,
          rule: 'SEALED_LAYER_IMPORTING_AURELIA_CARTRIDGE',
          detail: 'Sealed layers (0-foundation/1-kernel) must not import Aurelia cartridge/prefab logic; use GameCartridgeDefinition/DI.',
        });
      }
    }

    // Check for direct server imports inside client. Runs for EVERY client
    // file, layered or not.
    if (importPath.includes('/server/') || importPath.startsWith('server/')) {
      findings.push({
        file: path.relative(ROOT_DIR, filePath),
        line: index + 1,
        importPath,
        rule: 'CLIENT_IMPORTING_SERVER',
        detail: 'Client files cannot import directly from server',
      });
    }
  });

  return findings;
}

function analyzeClientFile(filePath, violations) {
  violations.push(...collectClientFileFindings(filePath, fs.readFileSync(filePath, 'utf-8')));
}

function analyzeServerFile(filePath, violations) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');

  lines.forEach((line, index) => {
    const importPath = extractImportPath(line);
    if (!importPath) return;

    if (importPath.includes('client/src') || importPath.startsWith('@engine')) {
      violations.push({
        file: path.relative(ROOT_DIR, filePath),
        line: index + 1,
        importPath,
        rule: 'SERVER_IMPORTING_CLIENT',
        detail: 'Server files cannot import directly from client code. Use @shared/contracts instead.',
      });
    }
  });
}

function analyzeSharedContractsFile(filePath, violations) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');

  lines.forEach((line, index) => {
    const importPath = extractImportPath(line);
    if (!importPath) return;

    if (importPath.includes('client') || importPath.includes('server') || importPath.startsWith('@engine')) {
      violations.push({
        file: path.relative(ROOT_DIR, filePath),
        line: index + 1,
        importPath,
        rule: 'SHARED_CONTRACTS_DIRTY_IMPORT',
        detail: 'Shared contracts must be independent and cannot import from client or server.',
      });
    }
  });
}

/** Run the whole audit and return every violation. Exported for tests. */
export function scanLayerBoundaries() {
  const clientFiles = getAllFiles(CLIENT_SRC);
  const serverFiles = getAllFiles(SERVER_SRC);
  const sharedFiles = getAllFiles(SHARED_CONTRACTS_SRC);

  const violations = [];
  clientFiles.forEach((filePath) => analyzeClientFile(filePath, violations));
  serverFiles.forEach((filePath) => analyzeServerFile(filePath, violations));
  sharedFiles.forEach((filePath) => analyzeSharedContractsFile(filePath, violations));

  return { violations, clientFiles, serverFiles, sharedFiles };
}

/**
 * P6 (Ph6): additional architecture WARNINGS (non-blocking by default) for the
 * two known hosts that are still over the LOC cap and for raw Key* hardcodes
 * outside the input/keybinding owners. These are reported so the Ph1/Ph6
 * refactors are tracked, but they do NOT fail the gate while the extraction is
 * in flight — once a host is under its cap and hardcodes move into
 * InputController/KeybindingManager, the corresponding check can be escalated
 * to a violation.
 *
 * Pure: takes file contents so tests can feed synthetic source.
 */
const HOST_LOC_CAP = 450;
const HOST_FILES = new Set([
  'client/src/4-runtime/runtime/bootstrapClientRuntime.ts',
  'server/src/index.ts',
]);

// Raw key codes that belong in the input/keybinding owners, not scattered UI.
const KEY_HARDCODE_RE = /(?:code\s*:\s*['"](?:KeyM|KeyN|KeyV|KeyZ|KeyI|KeyT|KeyP|KeyO|KeyK|Space)['"]|\.addEventListener\([^)]*['"](?:keydown|keyup)['"][^)]*?(?:KeyM|KeyN|KeyV|KeyZ|KeyI|KeyT|KeyP|KeyO|KeyK|Space)['"])/;

export function collectArchitectureWarnings(clientFiles, serverFiles, readFile) {
  const warnings = [];
  for (const filePath of [...clientFiles, ...serverFiles]) {
    const rel = path.relative(ROOT_DIR, filePath).split(path.sep).join('/');
    let content = '';
    try { content = readFile(filePath, 'utf-8'); } catch { continue; }
    const lines = content.split('\n');
    if (HOST_FILES.has(rel) && lines.length > HOST_LOC_CAP) {
      warnings.push({
        file: rel,
        rule: 'HOST_LOC_CAP',
        detail: `${rel} is ${lines.length} LOC (cap ${HOST_LOC_CAP}); extract Aurelia/cartridge handlers to thin the host.`,
      });
    }
    // Raw key codes belong in the input/keybinding owners, not scattered UI.
    // Owner = any path containing an input/ keybinding/ inputcontroller/ keyinput
    // segment (folder or filename), or the keybinding store itself.
    const isKeyOwner = /(?:input|keybinding|keyinput|inputcontroller|keybindingstore)/i.test(rel);
    if (!isKeyOwner) {
      lines.forEach((line, index) => {
        if (KEY_HARDCODE_RE.test(line)) {
          warnings.push({
            file: rel,
            line: index + 1,
            rule: 'KEY_HARDCODE_OUTSIDE_INPUT',
            detail: `raw key code hardcode outside the input/keybinding owner: ${line.trim().slice(0, 80)}`,
          });
        }
      });
    }
  }
  return warnings;
}

function main() {
  const { violations, clientFiles, serverFiles, sharedFiles } = scanLayerBoundaries();

  // P6: report host-size/key-hardcode warnings (non-blocking while refactors run).
  const warnings = collectArchitectureWarnings(clientFiles, serverFiles, (p, enc) => fs.readFileSync(p, enc));
  if (warnings.length > 0) {
    console.log(`\n⚠️  ARCHITECTURE WARNINGS (${warnings.length}) — non-blocking, track to completion:`);
    warnings.forEach((w) => {
      const loc = w.line ? `:${w.line}` : '';
      console.log(`   ⚠️  [${w.rule}] ${w.file}${loc} — ${w.detail}`);
    });
  }

  console.log('====================================================');
  console.log('🏛️ LAYER BOUNDARY & ARCHITECTURE AUDIT REPORT');
  console.log('====================================================');
  console.log(`Scanned ${clientFiles.length} Client files, ${serverFiles.length} Server files, ${sharedFiles.length} Shared files.`);
  console.log(`Total Violations Found: ${violations.length}\n`);

  if (violations.length > 0) {
    violations.forEach((v) => {
      console.log(`❌ [${v.rule}] ${v.file}:${v.line}`);
      console.log(`   Import: "${v.importPath}"`);
      console.log(`   Detail: ${v.detail}\n`);
    });
    process.exit(1);
  } else {
    console.log('✅ ALL LAYER BOUNDARY RULES RESPECTED!');
    process.exit(0);
  }
}

// Only run when invoked as a script — importing this module in a test must not
// scan the tree or call process.exit.
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
