/**
 * Agent doctrine gate.
 *
 * Every rule here encodes a bug shape that has ALREADY cost this engine a
 * debugging session. The point is not lint style: it is that the failure mode
 * is silent. No compiler, no type error, and (for the scene-graph shapes) not
 * even a wrong number in the entity data. A builder produces correct per-child
 * or per-frame values and a later pass quietly collapses or compounds them.
 *
 * The diagnostic tell, in every case: entity/component data is provably
 * CORRECT while the scene graph is uniformly WRONG. If you are staring at
 * correct data and a wrong result, you are in one of these shapes.
 *
 * Doctrine and provenance: docs/AGENT_DOCTRINE.md, AGENTS.md.
 *
 * Severities:
 *   error â€” a regression of a fixed bug. Blocks. Suppress with a reason.
 *   warn  â€” a known-open risk or a shape that needs a human decision.
 *
 * Suppression: put `doctrine-allow` (ideally with a reason) on the offending
 * line, or record a standing exception in scripts/agent-doctrine-allow.json.
 * An unexplained suppression is a regression with extra paperwork.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const scriptFile = fileURLToPath(import.meta.url)
const repoRoot = path.resolve(path.dirname(scriptFile), '..')
const allowlistPath = path.join(repoRoot, 'scripts', 'agent-doctrine-allow.json')
const SUPPRESS_MARKER = 'doctrine-allow'

export const sourceRoots = [
  path.join(repoRoot, 'client', 'src'),
  path.join(repoRoot, 'server', 'src'),
  path.join(repoRoot, 'packages', 'shared-contracts', 'src'),
]

/**
 * Blanks comments while preserving every offset and newline, so findings can be
 * mapped back to exact lines and so prose that merely QUOTES a forbidden call
 * (`// WHY NOT `BoxHelper.update()`) is not mistaken for the call itself.
 * String literals are preserved on purpose: several rules key off literals
 * such as `meshType: 'composite'`.
 */
export function maskComments(content) {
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
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }

    if (ch === '/' && next === '/') {
      out[i + 1] = ' '
      inLine = true
      i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      out[i + 1] = ' '
      inBlock = true
      i += 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
  }

  return out.join('')
}

function normalizePath(filePath) {
  return filePath.split(path.sep).join('/')
}

function createFinding(rule, severity, filePath, line, detail) {
  return { rule, severity, filePath, line, detail }
}

function hasSuppression(lineText) {
  return lineText.includes(SUPPRESS_MARKER)
}

function indentOf(lineText) {
  return lineText.length - lineText.trimStart().length
}

const METHOD_SIGNATURE = /^ {2}(?:(?:public|private|protected|static|readonly|abstract|async|get|set)\s+)*[\w$]+(?:<[^>]+>)?\s*\(/
const CHILD_LOOP = /(?:\.traverse\s*\(|\.forEach\s*\(|\bfor\s*\(\s*(?:const|let)\b)/
const CHILD_EVIDENCE = /(?:instanceof\s+(?:THREE\.)?Mesh\b|\bchild(?:ren)?\b|\bpart(?:s)?\b|\bmaterials?\b)/
const SCALAR_APPEARANCE_SOURCE = /\b(?:data|settings|renderData|spawnDef|component|prefab|def|config|options)\s*(?:\?\.)?\.\s*(?:color|tint)\b/
const COLOR_STAMP = /\.\s*(?:color|tint)\s*\.\s*(?:setHex|set|copy)\s*\(\s*([^()]*?)\s*\)/
const COMPOSITE_GUARD = /composite/i
const DELTA_NAME = /(?:delta|drag|pointer|gesture|swipe|worldDelta|dragDelta)/i
const TRANSFORM_COMPOUND = /(?:quaternion|rotation)\s*\.\s*(premultiply|multiply)\s*\(\s*([^()]*?)\s*\)/
const TRANSLATION_COMPOUND = /(?:position|translation|offset|centre|center)\s*\.\s*(?:add|addScalar)\s*\(\s*([^()]*?)\s*\)/
const BOX_HELPER_CTOR = /(?:new\s+(?:THREE\.)?BoxHelper)/
const COMPOSITE_RENDER_DATA = /meshType\s*:\s*['"]composite['"]/
const PREFAB_OWNER_FILE = /PrefabSystem\.ts$/
const CLASSIFIER_NAME = /(?:function\s+)?(?:normalize|classify|categorize|categorise|coerce|infer|map)[A-Za-z0-9_]*\s*\(/
const CATCH_ALL_RETURN = /^\s*default\s*:\s*(?:\/\/[^\n]*)?\s*$|^\s*return\s+['"][^'"]+['"]/
const UNKNOWN_VISIBLE = /(?:unknown|throw\s+new|console\.|warn\(|logger\.)/i
const IN_PLACE_MUTATOR = '(cross|applyQuaternion|applyMatrix4|applyNormalMatrix|applyEuler|project|unproject)'
const RESOLVER_CALL = /resolvePrefabVisualSource\s*\(/
const FUNCTION_DECL = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[\w$]/
const METHOD_LIKE = /^\s*[\w$]+\s*:\s*(?:async\s*)?\(/
/**
 * Shape 6 â€” the type-discriminating catch-all `else`.
 *
 * `LightingSystem.createLightEntry` read
 *
 *   if (data.type === 'spot') { â€¦ SpotLight â€¦ } else { â€¦ PointLight â€¦ }
 *
 * `data.type` is typed `'point' | 'spot'`, so the `if` is exhaustive and the
 * `else` looks like it can only be `'point'`. It could not: component data is
 * carried as unvalidated JSON/prefab data, and `WorldBuildService` wrote
 * `type: 'directional'` â€” a value the union did not contain and nothing rejected.
 * The `else` reinterpreted a SUN as a `PointLight`, with `distance` left undefined
 * (three's default `0`, i.e. infinite) and `castShadow` true. A point-light shadow
 * is SIX cube faces, so the misread cost six full-scene depth passes every frame,
 * permanently, for every world built by that service.
 *
 * This is `black-hole-classifier-default` wearing a different hat. That rule looks
 * for `default:` inside a function NAMED like a classifier; this one looks for the
 * `if (x.type === 'literal') â€¦ else` shape, which needs no classifier name and no
 * `default:` â€” the `else` IS the catch-all.
 *
 * What makes it a finding rather than a style note is that the two branches
 * construct DIFFERENT types. A same-type if/else (a threshold, a range) has an
 * `else` that means something. Cross-type means the `else` is answering a question
 * the author never asked, and every value outside the enumerated set silently
 * receives the last branch's semantics.
 */
const DISCRIMINANT_COMPARE = /\.\s*(type|kind|tag|variant|mode)\s*===\s*['"][^'"]+['"]/
const UNKNOWN_IS_OBSERVABLE = /(?:unknown|unhandled|unrecognized|unrecognised|throw\s|console\.)/i

function collectTypeDiscriminatingElseFindings(relativePath, lines) {
  const findings = []
  for (let i = 0; i < lines.length; i += 1) {
    if (hasSuppression(lines[i])) continue
    if (!/^\s*\}\s*else\s*\{/.test(lines[i])) continue

    // Walk back to the nearest `if` that discriminates on a discriminant field.
    // Anything else in between (`for`, plain `if`, a nested block) means this is
    // not the `else` of a type test.
    let testIndex = -1
    for (let j = i - 1; j >= Math.max(0, i - 12); j -= 1) {
      if (/^\s*\}\s*$/.test(lines[j])) continue
      if (DISCRIMINANT_COMPARE.test(lines[j])) {
        testIndex = j
        break
      }
      if (/^\s*\}\s*(else\s+)?(if|\{|;)/.test(lines[j])) break
    }
    if (testIndex === -1) continue

    // Bodies are indent-scoped, and the `if` body is bounded by the `else` line
    // itself rather than by its own closing brace â€” the brace that ends the `if`
    // branch is at the SAME indent as the `if`, so an indent test cannot see it.
    const elseIndent = lines[i].search(/\S/)
    const ifBody = lines.slice(testIndex + 1, i)
    const elseBody = lines.slice(i + 1, blockEnd(lines, i + 1, elseIndent))

    // An `else` that already names the unknown case, logs, or throws is doing the
    // right thing and is not a black hole.
    if (UNKNOWN_IS_OBSERVABLE.test(elseBody.join('\n'))) continue

    const ifTypes = constructedTypeNames(ifBody)
    const elseTypes = constructedTypeNames(elseBody)

    // Only cross-type substitutions are findings. An `else` that builds the same
    // type is a threshold or a default value, and flagging those would cry wolf.
    const swapsType = ifTypes.length > 0
      && elseTypes.length > 0
      && ifTypes.some((name) => !elseTypes.includes(name))
    if (!swapsType) continue

    findings.push(
      createFinding(
        'type-discriminating-catch-all-else',
        'warn',
        relativePath,
        i + 1,
        'A branch that discriminates on a type/kind field falls through to an `else` that constructs a '
        + `DIFFERENT type (${ifTypes.join('/')} -> ${elseTypes.join('/')}). Any value outside the `
        + 'enumerated set silently gets the last branch\'s semantics. Enumerate every kind explicitly, and '
        + 'make the residual observable (warn, or return null) rather than constructing something.',
      ),
    )
  }
  return findings
}

/** Distinct constructor names appearing in a set of lines, in first-seen order. */
function constructedTypeNames(lines) {
  const names = []
  // Dotted names matter: `new THREE.SpotLight(â€¦)` is the common case, and a
  // character class that stops at `.` captures `THREE` and then fails to find the
  // `(` â€” which is a rule that silently never fires, the worst possible failure.
  for (const match of lines.join('\n').matchAll(/\bnew\s+([A-Z][A-Za-z0-9_]*(?:\.[A-Z][A-Za-z0-9_]*)*)\s*[(<]/g)) {
    if (!names.includes(match[1])) names.push(match[1])
  }
  return names
}

/**
 * Index just past the last line of an indent-scoped block that starts at
 * `startIndex`. A line closes the block when it is non-blank and indented strictly
 * less than `indent`.
 */
function blockEnd(lines, startIndex, indent) {
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    if (line.search(/\S/) < indent) return i
  }
  return lines.length
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectMatches(content, pattern) {
  const matches = []
  let match = pattern.exec(content)
  while (match) {
    matches.push({ index: match.index, text: match[0], capture: match[1] })
    match = pattern.exec(content)
  }
  return matches
}

function enclosingMethodStart(lines, lineIndex) {
  for (let i = lineIndex; i >= 0; i -= 1) {
    if (METHOD_SIGNATURE.test(lines[i])) return i
  }
  return 0
}

function enclosingDeclarationStart(lines, lineIndex) {
  const floor = Math.max(0, lineIndex - 80)
  for (let j = lineIndex; j >= floor; j -= 1) {
    if (FUNCTION_DECL.test(lines[j]) || METHOD_LIKE.test(lines[j])) return j
  }
  return -1
}

/**
 * Shape 1 â€” per-child collapse.
 * `applyMaterialSettings` used to stamp the prefab's top-level swatch onto
 * every mesh it traversed, flattening six authored part colours into one. The
 * data was correct the whole time. Composite subtrees are the only place where
 * per-child appearance is authored, so an unguarded stamp inside a traversal
 * is the regression.
 */
function collectChildAppearanceCollapseFindings(relativePath, lines) {
  const findings = []
  for (let i = 0; i < lines.length; i += 1) {
    const stamp = COLOR_STAMP.exec(lines[i])
    if (!stamp) continue
    if (!SCALAR_APPEARANCE_SOURCE.test(stamp[1])) continue

    let loopStart = -1
    for (let j = i; j >= Math.max(0, i - 40); j -= 1) {
      if (CHILD_LOOP.test(lines[j])) {
        loopStart = j
        break
      }
    }
    if (loopStart === -1) continue

    const hasChildEvidence = lines
      .slice(loopStart, i + 1)
      .some((line) => CHILD_EVIDENCE.test(line))
    if (!hasChildEvidence) continue

    const methodStart = enclosingMethodStart(lines, i)
    const methodText = lines.slice(methodStart, i + 1).join('\n')
    if (COMPOSITE_GUARD.test(methodText)) continue

    findings.push(
      createFinding(
        'child-appearance-collapse',
        'error',
        relativePath,
        i + 1,
        `A top-level scalar (${stamp[1].trim()}) is stamped onto per-child appearance inside a traversal. `
        + 'Per-child/per-part values get collapsed to one parent value with no error. '
        + 'Skip composite subtrees explicitly (isCompositePrefab) or read the child\'s own value.',
      ),
    )
  }
  return findings
}

/**
 * Shape 2 â€” cumulative-delta compounding.
 * `worldDelta` is an offset from drag start, not a per-frame increment.
 * Premultiplying it onto the live quaternion every frame compounded the
 * rotation until the handle visibly slipped off the object.
 */
function collectCumulativeDeltaFindings(relativePath, lines) {
  const findings = []
  for (let i = 0; i < lines.length; i += 1) {
    if (hasSuppression(lines[i])) continue

    const transform = TRANSFORM_COMPOUND.exec(lines[i])
    if (transform && DELTA_NAME.test(transform[2])) {
      findings.push(
        createFinding(
          'cumulative-delta-compound',
          'error',
          relativePath,
          i + 1,
          `\`${transform[1]}\` is applied with a cumulative delta (${transform[2].trim()}). `
          + 'Apply the absolute value against a snapshot captured at drag start, or copy() instead of multiplying.',
        ),
      )
    }

    const translation = TRANSLATION_COMPOUND.exec(lines[i])
    if (translation && DELTA_NAME.test(translation[1])) {
      findings.push(
        createFinding(
          'cumulative-delta-compound',
          'warn',
          relativePath,
          i + 1,
          `A cumulative delta (${translation[1].trim()}) is added to a live transform. `
          + 'If the delta is an offset from gesture start, write the absolute value instead.',
        ),
      )
    }
  }
  return findings
}

/**
 * Shape 3 â€” silent no-op API.
 * `BoxHelper.update()` is a no-op in this three build because `helper.box` is
 * undefined; the selection outline just stopped following the object with no
 * error anywhere.
 */
function collectSilentNoopFindings(relativePath, masked) {
  const findings = []
  if (!BOX_HELPER_CTOR.test(masked)) return findings

  const lines = masked.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const call = /(\w*(?:box|Box|helper|Helper)\w*)\s*(?:\?\.)?\.update\s*\(\s*\)/.exec(lines[i])
    if (!call) continue
    if (hasSuppression(lines[i])) continue
    findings.push(
      createFinding(
        'silent-noop-helper-refresh',
        'error',
        relativePath,
        i + 1,
        `\`${call[1]}.update()\` on a BoxHelper is a silent no-op in this three build (\`box\` is undefined). `
        + 'Write the corner vertices (writeBoxHelperGeometry) or use setFromObject.',
      ),
    )
  }
  return findings
}

/**
 * Shape 4 â€” duplicate mapping ownership.
 * `EditorAuthorityCoordinator` rebuilt the prefabâ†’renderData mapping inline
 * instead of calling `prefabSystem.create()`, so every fix made in
 * `toSpawnDef` silently stopped reaching the editor. Still open.
 */
function collectDuplicateMappingFindings(relativePath, lines) {
  if (PREFAB_OWNER_FILE.test(relativePath)) return []
  const findings = []
  for (let i = 0; i < lines.length; i += 1) {
    if (hasSuppression(lines[i])) continue
    if (!COMPOSITE_RENDER_DATA.test(lines[i])) continue
    const declarationStart = enclosingDeclarationStart(lines, i)
    const scopeStart = declarationStart === -1 ? 0 : declarationStart
    const scopeLines = lines.slice(scopeStart, i + 1)
    if (scopeLines.some((l) => RESOLVER_CALL.test(l))) continue
    const window = lines.slice(Math.max(0, i - 6), i + 6).join('\n')
    if (!/compositeParts|color\s*:/.test(window)) continue
    findings.push(
      createFinding(
        'duplicate-mapping-ownership',
        'warn',
        relativePath,
        i + 1,
        'A prefabâ†’renderData composite mapping is built inline here. '
        + 'PrefabSystem owns that mapping; a second copy silently ignores every fix made to toSpawnDef.',
      ),
    )
  }
  return findings
}

/**
 * Shape 5 â€” the black-hole classifier.
 * `GridSpawnLibrary.normalizeCategory` returned `'whitebox'` for every value
 * it did not recognise, filing 24 enemies and 23 FX as throwaway blockout.
 * A catch-all default is only a fallback if unknown input stays observable.
 */
function collectBlackHoleClassifierFindings(relativePath, lines) {
  const findings = []
  for (let i = 0; i < lines.length; i += 1) {
    if (hasSuppression(lines[i])) continue
    if (!/^\s*default\s*:/.test(lines[i])) continue

    let signature = -1
    for (let j = i; j >= Math.max(0, i - 60); j -= 1) {
      if (CLASSIFIER_NAME.test(lines[j])) {
        signature = j
        break
      }
    }
    if (signature === -1) continue

    const body = lines.slice(signature, i + 3).join('\n')
    if (UNKNOWN_VISIBLE.test(body)) continue

    findings.push(
      createFinding(
        'black-hole-classifier-default',
        'warn',
        relativePath,
        i + 1,
        'A classifier catch-all returns a value without making unknown input observable. '
        + 'Either propagate the unknown value, or count and log it so misclassification cannot hide.',
      ),
    )
  }
  return findings
}

/**
 * Shape 5 â€” the half-in-place three.js vector operator.
 *
 * `THREE.Vector3.cross()` overwrites its receiver. `GizmoSystem.applyRotation`
 * computed the rotation SIGN with `axisDir.cross(worldDelta)`, which silently
 * rewrote the rotation axis into the cross product â€” a 0.5-length vector â€” and
 * the next line built the quaternion from it. The object still turned, but the
 * gizmo group received a non-unit quaternion, and three.js turns that into an
 * implicit scale of |q|^2, so the arrows grew and shrank with every turn.
 *
 * This shape is only detectable for `const` bindings: a mutable variable can be
 * mutated on purpose, a `const` one cannot be reassigned but its VALUE can
 * still be overwritten through an in-place operator, which reads as immutable
 * at every call site.
 *
 * warn, not error, and deliberately narrow. Deliberate in-place use on a locally
 * constructed vector is normal (`const v = new Vector3(); v.applyQuaternion(q)`),
 * so a hit is a "look here" prompt, not a verdict â€” `// doctrine-allow` with a
 * reason is the expected response for an intentional scratch vector. The mutator
 * set excludes the arithmetic operators (`add`, `sub`, `multiplyScalar`, â€¦),
 * which are used that way constantly in hot paths; including them produced 701
 * findings and no signal.
 */
function collectInPlaceVectorMutationFindings(relativePath, masked) {
  const findings = []
  // Declaration order, not just membership: when one line mutates two const
  // bindings the rule reports the one declared first, which is what the
  // per-binding loop below used to do for free.
  const constBindings = new Map()
  for (const match of collectMatches(masked, /\b(?:const|readonly)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=/g)) {
    if (!constBindings.has(match.capture)) constBindings.set(match.capture, constBindings.size)
  }
  if (constBindings.size === 0) return findings

  const lines = masked.split('\n')
  // ONE pattern matching any receiver, filtered against the binding map — not
  // two `new RegExp` per (line x binding). The old shape compiled
  // O(lines x bindings) RegExp objects per file (4,538 lines x ~800 bindings
  // = ~7M compiles in tropical_dark_fantasy_bundle.ts alone) and measured as
  // 88% of the whole doctrine gate: 190s -> 3.3s on the real tree.
  // Regression guard: "scans a large file without recompiling a regex per
  // binding per line" in test/runtime/AgentDoctrineValidator.test.ts.
  const callPattern = new RegExp(`\\b([A-Za-z_$][\\w$]*)\\s*(?:\\?\\.)?\\.\\s*${IN_PLACE_MUTATOR}\\s*\\(`, 'g')

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (hasSuppression(line)) continue

    let best = null
    for (const match of line.matchAll(callPattern)) {
      const name = match[1]
      const order = constBindings.get(name)
      if (order === undefined) continue
      if (best !== null && order >= best.order) continue
      // A `.clone()` receiver on the same line means the mutator ran on a copy,
      // so the const binding itself was never overwritten.
      const safe = new RegExp(`\\b${escapeRegExp(name)}\\s*(?:\\?\\.)?\\.\\s*clone\\s*\\(\\s*\\)\\s*\\.\\s*${IN_PLACE_MUTATOR}\\s*\\(`)
      if (safe.test(line)) continue
      best = { name, order, mutator: match[2] }
    }
    if (best === null) continue

    findings.push(
      createFinding(
        'in-place-vector-mutation',
        'warn',
        relativePath,
        i + 1,
        `\`${best.name}.${best.mutator}()\` mutates a \`const\` vector in place. `
        + 'Three.js vector operators are half in-place, so the binding keeps its name while its value changes â€” '
        + 'which silently corrupted a rotation axis in GizmoSystem.applyRotation. '
        + 'Use the copying form (crossVectors/addVectors) or `.clone()`.',
      ),
    )
  }
  return findings
}

/**
 * Shape â€” a local-space bake applied to shared instanced geometry.
 * `applyVertexAOToGroup` used to bake ground proximity onto the unit geometry
 * shared by every tree instance. The result was a wrong gradient that was later
 * multiplied by each instance's authored material colour. Keep the guard in this
 * helper before it reads `mesh.geometry`; this check is deliberately scoped to
 * the one helper whose semantics are known.
 */
function collectInstancedGeometryBakeFindings(relativePath, lines) {
  if (!/\/VertexAO\.ts$/.test(relativePath)) return []

  const start = lines.findIndex((line) => /function\s+applyVertexAOToGroup\s*\(/.test(line))
  if (start === -1) return []

  let depth = 0
  let opened = false
  let end = lines.length
  for (let lineIndex = start; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]
    const firstBrace = lineIndex === start ? line.lastIndexOf('{') : 0
    for (let column = firstBrace; column < line.length; column += 1) {
      if (line[column] === '{') {
        depth += 1
        opened = true
      } else if (line[column] === '}') {
        depth -= 1
        if (opened && depth === 0) {
          end = lineIndex + 1
          break
        }
      }
    }
    if (end !== lines.length) break
  }

  const body = lines.slice(start, end)
  const applyLine = body.findIndex((line) => /applyVertexAO\s*\(\s*geo\b/.test(line))
  if (applyLine === -1 || !body.some((line) => /\.traverse\s*\(/.test(line))) return []
  const excludesInstancedMeshes = body
    .slice(0, applyLine)
    .some((line) => /instanceof\s+(?:THREE\.)?InstancedMesh|isInstancedMesh/.test(line))
  if (excludesInstancedMeshes || hasSuppression(body[applyLine])) return []

  return [
    createFinding(
      'instanced-geometry-world-bake',
      'error',
      relativePath,
      start + applyLine + 1,
      'applyVertexAOToGroup bakes local geometry before accounting for InstancedMesh transforms. '
      + 'Shared unit geometry cannot represent per-instance scale or ground height; skip instanced meshes before applying the bake.',
    ),
  ]
}

/**
 * A sub-path import from the shared-contracts package: `from
 * '@shared/contracts/gameplay/frontier-mounts'` instead of `from
 * '@shared/contracts'`.
 *
 * WHY THIS IS A RULE AND NOT A STYLE NOTE
 * ---------------------------------------
 * The two tools disagree about it, and only one of them runs in CI:
 *
 *   Â· tsconfig `paths` maps `@shared/contracts/*` with a WILDCARD, so the
 *     compiler resolves sub-paths happily, and `npm run type-check` is green.
 *   Â· the vitest/vite alias maps `@shared/contracts` with an EXACT match, so
 *     a sub-path import fails to resolve and every suite that transitively
 *     touches the module dies at COLLECTION â€” no test in the file runs, and
 *     the failure reads as a broken import rather than as a wrong specifier.
 *
 * That is how this cost the tree three times in one week: `ClientWorldRuntimeCoordinator`
 * (`.../gameplay/frontier-waypoints`), the same file again, and `MountSystem`
 * (`.../gameplay/frontier-mounts`) â€” each found by watching a green suite go
 * red-for-the-wrong-reason hours after the commit landed. The wildcard exists
 * for the build; every CONSUMER should go through the barrel, which re-exports
 * every module by construction.
 *
 * error, not warn: there is no legitimate reason for a consumer to name a
 * sub-path, and a finding always means "these suites are red right now".
 */

/**
 * Doctrine #1 â€” never call Atomics.wait() on the main UI thread.
 * forbid it, and a spinning lock freezes input. The simulation worker writes
 * to the back buffer and atomically flips a head index; the render thread
 * polls. Any Atomics.wait outside src/workers/ is a regression.
 */
function collectAtomicsWaitMainThreadFindings(relativePath, masked) {
  const findings = []
  const isWorker = /(^|[/\\])workers[/\\]/.test(relativePath)
  if (isWorker) return findings
  const ATOMICS_WAIT = /\bAtomics\s*\.\s*wait\s*\(/
  const lines = masked.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    if (hasSuppression(lines[i])) continue
    if (!ATOMICS_WAIT.test(lines[i])) continue
    findings.push(
      createFinding(
        'worker-main-thread-atomics-wait',
        'error',
        relativePath,
        i + 1,
        'Atomics.wait() is called on the main thread, which browsers forbid and which freezes input. '
        + 'Move the blocking wait into a Web Worker, or poll the atomic head index between frames instead.',
      ),
    )
  }
  return findings
}

function collectSharedContractsSubpathFindings(relativePath, masked) {
  const findings = []
  const SUBPATH_IMPORT = /from\s+['"]@shared\/contracts\/(?![\s'"])([^'"]+)['"]/g
  let match
  while ((match = SUBPATH_IMPORT.exec(masked)) !== null) {
    const before = masked.slice(0, match.index)
    const line = before.split('\n').length
    findings.push(
      createFinding(
        'shared-contracts-subpath-import',
        'error',
        relativePath,
        line,
        `imports '@shared/contracts/${match[1]}' by sub-path. tsc resolves it through its wildcard 'paths', but the vitest alias is an exact match, so every suite touching this module fails at COLLECTION. Import from '@shared/contracts' â€” the barrel re-exports the module.`,
      ),
    )
  }
  return findings
}

function collectMinigameRenderLoopFindings(relativePath, lines) {
  if (relativePath !== 'client/src/4-runtime/ui/MainMenu.ts') return []

  const start = lines.findIndex((line) => /^ {2}private\s+_launchMinigame\s*\(/.test(line))
  if (start === -1) return []

  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (indentOf(lines[i]) === 2 && METHOD_SIGNATURE.test(lines[i])) {
      end = i
      break
    }
  }

  const launchMethod = lines.slice(start, end).join('\n')
  if (/\bEngine\.startEngineLoop\s*\(/.test(launchMethod)) return []

  return [
    createFinding(
      'minigame-launch-without-render-loop',
      'error',
      relativePath,
      start + 1,
      'starts minigame logic without starting the engine render loop. The minigame RAF advances its harness but does not render the scene.',
    ),
  ]
}

export function collectDoctrineFindings(relativePath, content) {
  const masked = maskComments(content)
  const lines = masked.split('\n')
  const rawLines = content.split('\n')

  const findings = [
    ...collectChildAppearanceCollapseFindings(relativePath, lines),
    ...collectCumulativeDeltaFindings(relativePath, lines),
    ...collectSilentNoopFindings(relativePath, masked),
    ...collectDuplicateMappingFindings(relativePath, lines),
    ...collectBlackHoleClassifierFindings(relativePath, lines),
    ...collectInPlaceVectorMutationFindings(relativePath, masked),
    ...collectInstancedGeometryBakeFindings(relativePath, lines),
    ...collectAtomicsWaitMainThreadFindings(relativePath, masked),
    ...collectTypeDiscriminatingElseFindings(relativePath, lines),
    ...collectSharedContractsSubpathFindings(relativePath, masked),
    ...collectMinigameRenderLoopFindings(relativePath, lines),
  ]

  return findings.filter((finding) => !hasSuppression(rawLines[finding.line - 1] ?? ''))
}

async function collectSourceFiles(rootDir) {
  const entries = await fs.readdir(rootDir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectSourceFiles(fullPath))
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) continue
    files.push(fullPath)
  }
  return files
}

export async function loadAllowlist() {
  try {
    const raw = await fs.readFile(allowlistPath, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed?.ignore) ? parsed.ignore : []
  } catch {
    return []
  }
}

function isAllowlisted(finding, allowlist) {
  return allowlist.some((entry) => {
    if (entry.rule !== finding.rule) return false
    const fileMatches = entry.file === finding.filePath || entry.file === '*'
    const lineMatches = !entry.line || entry.line === finding.line
    return fileMatches && lineMatches
  })
}

export async function scanAgentDoctrine(roots = sourceRoots, options = {}) {
  const allowlist = options.allowlist ?? await loadAllowlist()
  const filePaths = []
  for (const root of roots) {
    filePaths.push(...await collectSourceFiles(root))
  }

  const findings = []
  const batchSize = 64
  for (let start = 0; start < filePaths.length; start += batchSize) {
    const batch = filePaths.slice(start, start + batchSize)
    const contents = await Promise.all(batch.map((filePath) => fs.readFile(filePath, 'utf8')))
    for (let index = 0; index < batch.length; index += 1) {
      const filePath = batch[index]
      const content = contents[index]
      const relativePath = normalizePath(path.relative(repoRoot, filePath))
      const rawLines = content.split('\n')
      for (const finding of collectDoctrineFindings(relativePath, content)) {
        if (hasSuppression(rawLines[finding.line - 1] ?? '')) continue
        if (isAllowlisted(finding, allowlist)) continue
        findings.push(finding)
      }
    }
  }

  const severityRank = { error: 0, warn: 1 }
  return findings.sort((left, right) => {
    if (left.filePath !== right.filePath) return left.filePath.localeCompare(right.filePath)
    if (left.severity !== right.severity) return severityRank[left.severity] - severityRank[right.severity]
    return left.line - right.line
  })
}

export function formatDoctrineFindings(findings) {
  return findings
    .map((finding) => `${finding.filePath}:${finding.line} [${finding.severity}/${finding.rule}] ${finding.detail}`)
    .join('\n')
}

async function main() {
  const strict = process.argv.includes('--strict')
  const findings = await scanAgentDoctrine()
  const errors = findings.filter((finding) => finding.severity === 'error')
  const warnings = findings.filter((finding) => finding.severity === 'warn')

  for (const finding of errors) console.error(`[doctrine] ${formatDoctrineFindings([finding])}`)
  for (const finding of warnings) console.warn(`[doctrine] ${formatDoctrineFindings([finding])}`)

  const byRule = new Map()
  for (const finding of findings) {
    byRule.set(finding.rule, (byRule.get(finding.rule) ?? 0) + 1)
  }
  const breakdown = [...byRule.entries()].map(([rule, count]) => `${rule}=${count}`).join(' ')

  if (findings.length === 0) {
    console.log('[doctrine] OK: no recurring-bug-shape regressions found.')
    return
  }

  console.log(`[doctrine] ${errors.length} error(s), ${warnings.length} warning(s). ${breakdown}`)
  if (errors.length > 0 || (strict && warnings.length > 0)) {
    process.exitCode = 1
    return
  }
  console.log('[doctrine] Warnings only. Use --strict to fail on them.')
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptFile) {
  await main()
}