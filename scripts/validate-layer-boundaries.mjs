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
const LAYER_ORDER = {
  '0-foundation': 0,
  '1-kernel': 1,
  '2-systems': 2,
  '3-network': 3,
  '4-runtime': 4,
};

const violations = [];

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

function analyzeClientFile(filePath) {
  const currentLayer = getLayerOfPath(filePath);
  if (!currentLayer) return;

  const currentLevel = LAYER_ORDER[currentLayer];
  const content = fs.readFileSync(filePath, 'utf-8');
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

    if (targetLayer !== null) {
      const targetLevel = LAYER_ORDER[targetLayer];
      // RULE: Lower layer cannot import from higher layer
      if (currentLevel < targetLevel) {
        violations.push({
          file: path.relative(ROOT_DIR, filePath),
          line: index + 1,
          importPath,
          rule: 'UPWARD_LAYER_VIOLATION',
          detail: `Layer ${currentLevel} (${currentLayer}) cannot import higher layer ${targetLevel} (${targetLayer})`,
        });
      }
    }

    // Check for direct server imports inside client
    if (importPath.includes('/server/') || importPath.startsWith('server/')) {
      violations.push({
        file: path.relative(ROOT_DIR, filePath),
        line: index + 1,
        importPath,
        rule: 'CLIENT_IMPORTING_SERVER',
        detail: 'Client files cannot import directly from server',
      });
    }
  });
}

function analyzeServerFile(filePath) {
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

function analyzeSharedContractsFile(filePath) {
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

// Run audit
const clientFiles = getAllFiles(CLIENT_SRC);
const serverFiles = getAllFiles(SERVER_SRC);
const sharedFiles = getAllFiles(SHARED_CONTRACTS_SRC);

clientFiles.forEach(analyzeClientFile);
serverFiles.forEach(analyzeServerFile);
sharedFiles.forEach(analyzeSharedContractsFile);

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
