import fs from 'node:fs'
import path from 'node:path'

const sourceRoots = ['client/src']

function normalizePath(filePath) {
  return filePath.split(path.sep).join('/')
}

function maskComments(content) {
  const out = content.split('')
  let inLine = false
  let inBlock = false
  let quote = null
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]
    const next = content[i + 1]
    if (inLine) {
      if (ch === '\n') inLine = false
      else out[i] = ' '
      continue
    }
    if (inBlock) {
      if (ch === '*' && next === '/') {
        out[i] = ' '
        out[i + 1] = ' '
        i += 1
        inBlock = false
        continue
      }
      if (ch !== '\n') out[i] = ' '
      continue
    }
    if (quote) {
      if (ch === '\\') { i += 1; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && next === '/') { inLine = true; out[i] = ' '; out[i + 1] = ' '; i += 1; continue }
    if (ch === '/' && next === '*') { inBlock = true; out[i] = ' '; out[i + 1] = ' '; i += 1; continue }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue }
  }
  return out.join('')
}

function createFinding(rule, severity, filePath, line, detail) {
  return { rule, severity, filePath, line, detail }
}

function hasSuppression(lineText) {
  return /zero-alloc-allow/.test(lineText)
}

const ALLOC_PATTERN = /new\s+THREE\.(Vector2|Vector3|Vector4|Sphere|Box2|Box3|Matrix3|Matrix4|Euler|Quaternion|Color)\b/
const GENERIC_SCRATCH_CONST = /(?:const|let)\s+(_v1|_v2|_v3|_box|_sphere|_mat)\b/

function collectZeroAllocationFindings(relativePath, content) {
  const masked = maskComments(content)
  const lines = masked.split('\n')
  const rawLines = content.split('\n')
  const findings = []

  // Generic module-scope scratchpads.
  for (let i = 0; i < lines.length; i += 1) {
    if (GENERIC_SCRATCH_CONST.test(lines[i]) && hasSuppression(rawLines[i]) === false) {
      findings.push(createFinding('zero-allocation', 'error', relativePath, i + 1, 'generic scratchpad name'))
    }
  }

  // Method-body allocation scan.
  let inMethod = false
  let braceDepth = 0
  let methodStartDepth = 0
  let currentMethod = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!inMethod) {
      const m = line.match(/\b(update|tick|render)\s*\(/)
      if (m) {
        // find opening brace
        if (line.includes('{')) {
          inMethod = true
          currentMethod = m[1]
          braceDepth = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length
          methodStartDepth = braceDepth
          // check this line too
          if (ALLOC_PATTERN.test(line) && !hasSuppression(rawLines[i])) {
            findings.push(createFinding('zero-allocation', 'error', relativePath, i + 1, `allocation in ${currentMethod}`))
          }
          continue
        }
      }
    } else {
      if (ALLOC_PATTERN.test(line) && !hasSuppression(rawLines[i])) {
        findings.push(createFinding('zero-allocation', 'error', relativePath, i + 1, `allocation in ${currentMethod}`))
      }
      braceDepth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length
      if (braceDepth <= 0) {
        inMethod = false
        currentMethod = null
        braceDepth = 0
      }
    }
  }

  return findings.filter((f) => !hasSuppression(rawLines[f.line - 1] ?? ''))
}

// CLI
async function main() {
  const args = process.argv.slice(2)
  let filePath = null
  let content = null
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--file') { filePath = args[i + 1]; i += 1 }
    else if (args[i] === '--stdin') { /* read stdin */ }
  }
  if (filePath) {
    content = fs.readFileSync(filePath, 'utf8')
    const rel = normalizePath(path.relative(process.cwd(), filePath))
    const findings = collectZeroAllocationFindings(rel, content)
    if (findings.length) {
      for (const f of findings) console.error(`${f.filePath}:${f.line}: [${f.rule}] ${f.detail}`)
      process.exit(1)
    }
    console.log('zero-alloc: OK')
    process.exit(0)
  }
  // scan default roots
  const all = []
  // Hot paths that are not `*System.ts` by naming but tick per frame:
  // the frontier world builder (per-update staging), the weather system
  // (already System-named, listed for discoverability), and the HUD
  // surfaces whose `update()` runs every frame. Added in the stabilization
  // marathon (M-T3) after each was verified clean file-by-file.
  const HOT_PATH_FILES = [
    'client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts',
    'client/src/2-systems/render/weather/WeatherSystem.ts',
    'client/src/4-runtime/ui/AureliaCompassHUD.ts',
    'client/src/4-runtime/ui/AureliaMinimapHUD.ts',
    'client/src/4-runtime/ui/AureliaVendorHUD.ts',
    'client/src/4-runtime/ui/FrontierJobHUD.ts',
    'client/src/4-runtime/ui/DebugOverlay.ts',
  ]
  function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.isFile() && e.name.endsWith('System.ts')) {
        const c = fs.readFileSync(full, 'utf8')
        all.push(...collectZeroAllocationFindings(normalizePath(path.relative(process.cwd(), full)), c))
      }
    }
  }
  for (const r of sourceRoots) if (fs.existsSync(r)) walk(r)
  for (const hotPath of HOT_PATH_FILES) {
    if (!fs.existsSync(hotPath)) continue
    const c = fs.readFileSync(hotPath, 'utf8')
    all.push(...collectZeroAllocationFindings(normalizePath(path.relative(process.cwd(), hotPath)), c))
  }
  if (all.length) {
    for (const f of all) console.error(`${f.filePath}:${f.line}: [${f.rule}] ${f.detail}`)
    process.exit(1)
  }
  console.log('zero-alloc: OK')
}

if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('validate-zero-allocation.mjs')) {
  main()
}

export { collectZeroAllocationFindings, maskComments }
export const collectZeroAllocFindings = collectZeroAllocationFindings
export function validateZeroAllocation(content, filePath = 'x.ts') { return collectZeroAllocationFindings(filePath, content) }
