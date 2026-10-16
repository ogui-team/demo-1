import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const DRY_RUN = process.argv.includes('--dry-run') || !process.argv.includes('--confirm-all');
const CONFIRM_ALL = process.argv.includes('--confirm-all');
const YES_I_MEAN_IT = process.argv.includes('--yes-i-mean-it');
const EXPLICIT_PATHS = process.argv
  .slice(2)
  .filter((a) => !a.startsWith('--') && !a.startsWith('-'));

const ROLLBACK_LOG = path.join(ROOT, 'scripts', 'repo-sweep-rollback.json');

const EXCLUDE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-bundle',
  'dist-release',
  'coverage',
  '.webpack_cache',
  '.cache',
  '.vs',
  '.venv',
  'build',
  '.artifacts',
  '.deploy-build',
  '.pkg',
]);

const PROTECTED_PATTERNS = [
  'test/**',
  'client/src/**',
  'server/src/**',
  'packages/shared-contracts/src/**',
  'package.json',
  'client/package.json',
  'server/package.json',
  'packages/shared-contracts/package.json',
  'tsconfig*.json',
  'webpack*.config.js',
  'vitest.config.ts',
  '.gitignore',
  '.kilo/**',
  'docs/**',
  'scripts/**',
  'AGENTS.md',
  'ENGINE_OVERVIEW.md',
  '.github/**',
  '.vscode/**',
  'package-lock.json',
  '.doctor-full.txt',
  '.nvmrc',
  '.npmrc',
  'render.yaml',
  'opencode.json',
];

const SCANNABLE_EXTS = ['.ts', '.js', '.json', '.md', '.html', '.css', '.tsx', '.jsx'];

let rollback = { deleted: [], errors: [] };

function matchesPattern(relPath, pattern) {
  const regex = new RegExp(
    '^' +
      pattern
        .split('/')
        .map((seg) => (seg === '**' ? '.*' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('[/\\\\]') +
      '$'
  );
  return regex.test(relPath);
}

function isProtected(relPath) {
  return PROTECTED_PATTERNS.some((p) => matchesPattern(relPath, p));
}

function shouldExcludeDir(dirName) {
  return EXCLUDE_DIRS.has(dirName);
}

function collectFiles(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (shouldExcludeDir(entry.name)) continue;
      collectFiles(full, files);
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function resolveReference(ref, fromFile) {
  const fromDir = path.dirname(fromFile);
  let candidate = null;

  if (ref.startsWith('@engine/')) {
    candidate = path.join(ROOT, 'client', 'src', ref.slice('@engine/'.length));
  } else if (ref === '@shared/contracts' || ref.startsWith('@shared/contracts/')) {
    const sub = ref === '@shared/contracts' ? '' : ref.slice('@shared/contracts'.length);
    candidate = path.join(ROOT, 'packages', 'shared-contracts', 'src', sub);
  } else if (ref.startsWith('./') || ref.startsWith('../')) {
    candidate = path.resolve(fromDir, ref);
  } else {
    candidate = path.join(ROOT, ref);
    if (!fs.existsSync(candidate) && !fs.existsSync(candidate + '.ts') && !fs.existsSync(candidate + '.js')) {
      candidate = path.join(ROOT, 'node_modules', ref);
    }
  }

  const variants = [candidate, candidate + '.ts', candidate + '.js', path.join(candidate, 'index.ts'), path.join(candidate, 'index.js')];
  for (const v of variants) {
    if (fs.existsSync(v)) return v;
  }
  return null;
}

function extractReferences(content) {
  const refs = new Set();
  const importRegex = /['"](\.\.?\/[^'"]+|@engine\/[^'"]+|@shared\/contracts[^'"]*|[a-zA-Z0-9@_./-]+)['"]/g;
  let m;
  while ((m = importRegex.exec(content)) !== null) {
    refs.add(m[1]);
  }
  const reqRegex = /require\(['"]([^'"]+)['"]\)/g;
  while ((m = reqRegex.exec(content)) !== null) {
    refs.add(m[1]);
  }
  return refs;
}

function isEmptyFile(absPath) {
  try {
    return fs.statSync(absPath).size === 0;
  } catch {
    return false;
  }
}

function isBinaryByproduct(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  return ['.tar.gz', '.rar', '.zip', '.log', '.pid', '.seed'].includes(ext);
}

function main() {
  const allFiles = collectFiles(ROOT);
  const scannable = allFiles.filter((f) => SCANNABLE_EXTS.includes(path.extname(f).toLowerCase()));

  // Single pass: collect every resolved reference target into a Set
  const referencedTargets = new Set();
  for (const f of scannable) {
    const content = readText(f);
    if (!content) continue;
    const refs = extractReferences(content);
    for (const ref of refs) {
      const resolved = resolveReference(ref, f);
      if (resolved) referencedTargets.add(resolved);
    }
  }

  // Also collect wired-in-config references (by basename and relpath)
  const configStrings = [];
  for (const pkg of ['package.json', 'client/package.json', 'server/package.json', 'packages/shared-contracts/package.json']) {
    const c = readText(path.join(ROOT, pkg));
    if (c) configStrings.push(c);
  }
  const vitest = readText(path.join(ROOT, 'test', 'vitest.config.ts'));
  if (vitest) configStrings.push(vitest);
  const tasks = readText(path.join(ROOT, '.vscode', 'tasks.json'));
  if (tasks) configStrings.push(tasks);
  const configBlob = configStrings.join('\n');

  const candidates = [];

  for (const f of allFiles) {
    if (!fs.statSync(f).isFile()) continue;
    const rel = path.relative(ROOT, f);

    if (isProtected(rel)) continue;

    let reason = null;

    if (isEmptyFile(f)) {
      reason = 'empty-file (0 bytes)';
    } else if (isBinaryByproduct(rel)) {
      reason = 'binary-byproduct (unreferenced archive/log)';
    } else {
      const abs = path.resolve(ROOT, rel);
      const variants = [abs, abs + '.ts', abs + '.js'];
      const isRef = variants.some((v) => referencedTargets.has(v));
      const isWired = configBlob.includes(rel) || configBlob.includes(path.basename(rel));
      if (!isRef && !isWired) {
        reason = 'unreferenced-and-unwired';
      }
    }

    if (reason) {
      candidates.push({ path: rel, abs: f, reason });
    }
  }

  console.log(`\n=== repo-sweep: ${DRY_RUN ? 'DRY-RUN' : 'CONFIRM-ALL'} mode ===`);
  console.log(`Scanned ${allFiles.length} files, ${scannable.length} scannable.\n`);
  console.log(`Found ${candidates.length} deletion candidate(s):\n`);

  for (const c of candidates) {
    console.log(`  [${c.reason}] ${c.path}`);
  }

  if (candidates.length === 0) {
    console.log('\nNo candidates found. Nothing to delete.');
    return;
  }

  if (DRY_RUN) {
    console.log('\nThis was a dry-run. No files were deleted.');
    console.log('To delete: node scripts/repo-sweep.mjs --confirm-all --yes-i-mean-it');
    console.log('To delete specific: node scripts/repo-sweep.mjs <path1> <path2> ...');
    return;
  }

  if (!YES_I_MEAN_IT) {
    console.log('\nRefusing to delete without --yes-i-mean-it.');
    console.log('Re-run with: node scripts/repo-sweep.mjs --confirm-all --yes-i-mean-it');
    return;
  }

  const toDelete = EXPLICIT_PATHS.length > 0
    ? candidates.filter((c) => EXPLICIT_PATHS.includes(c.path))
    : candidates;

  if (toDelete.length === 0) {
    console.log('\nNo matching candidates for the specified paths.');
    return;
  }

  console.log(`\nDeleting ${toDelete.length} file(s)...`);
  for (const c of toDelete) {
    try {
      fs.rmSync(c.abs, { recursive: true, force: true });
      rollback.deleted.push(c.path);
      console.log(`  deleted: ${c.path}`);
    } catch (e) {
      rollback.errors.push({ path: c.path, error: e.message });
      console.error(`  ERROR deleting ${c.path}: ${e.message}`);
    }
  }

  fs.mkdirSync(path.dirname(ROLLBACK_LOG), { recursive: true });
  fs.writeFileSync(ROLLBACK_LOG, JSON.stringify(rollback, null, 2));
  console.log(`\nRollback log written to ${ROLLBACK_LOG}`);
  console.log('To restore: git checkout -- <deleted-paths> (all deletions were git-tracked)');
}

main();
