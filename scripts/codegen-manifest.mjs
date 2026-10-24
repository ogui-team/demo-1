import fs from 'node:fs'
import path from 'node:path'

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

function layerOf(filePath) {
  const norm = filePath.replace(/\\/g, '/')
  const m = norm.match(/client\/src\/(\d-[^/]+)/)
  return m ? m[1] : 'unknown'
}

function generateManifest(root = process.cwd()) {
  const clientSrc = path.join(root, 'client', 'src')
  const files = walk(clientSrc)
  const components = []
  const systems = []
  const events = []
  const ports = []

  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8')
    const rel = path.relative(root, f).replace(/\\/g, '/')
    const base = path.basename(f)

    if (base.endsWith('Component.ts') || /Component/.test(base)) {
      for (const m of content.matchAll(/export\s+(?:interface|class|type)\s+(\w*Component\w*)/g)) {
        if (!components.includes(m[1])) components.push(m[1])
      }
    }

    if (base.endsWith('System.ts')) {
      const name = base.replace(/\.ts$/, '')
      let reads = []
      let writes = []
      const r = content.match(/static\s+readonly\s+reads\s*=\s*\[([^\]]*)\]/)
      if (r) reads = [...r[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1])
      const w = content.match(/static\s+readonly\s+writes\s*=\s*\[([^\]]*)\]/)
      if (w) writes = [...w[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1])
      const rw = content.match(/readsComponents\s*=\s*\[([^\]]*)\]/)
      if (rw && reads.length === 0) reads = [...rw[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1])
      const ww = content.match(/writesComponents\s*=\s*\[([^\]]*)\]/)
      if (ww && writes.length === 0) writes = [...ww[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1])
      systems.push({ name, layer: layerOf(rel), file: rel, reads, writes })
    }

    for (const m of content.matchAll(/export\s+const\s+(\w*EVENT\w*)\s*=/g)) {
      if (!events.includes(m[1])) events.push(m[1])
    }
    for (const m of content.matchAll(/export\s+interface\s+(\w*Port)\b/g)) {
      if (!ports.includes(m[1])) ports.push(m[1])
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    components,
    systems,
    events,
    ports,
    counts: {
      components: components.length,
      systems: systems.length,
      events: events.length,
      ports: ports.length,
    },
  }
}

function main() {
  const args = process.argv.slice(2)
  let out = 'tmp/engine-manifest.json'
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out') { out = args[i + 1]; i += 1 }
  }
  const manifest = generateManifest(process.cwd())
  const abs = path.resolve(process.cwd(), out)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, JSON.stringify(manifest, null, 2))
  console.log(`manifest written: ${abs} (${manifest.counts.systems} systems)`)
}

const isMain = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('codegen-manifest.mjs')
if (isMain) main()

export { generateManifest }
export const codegenManifest = generateManifest
export function collectManifest() { return generateManifest() }
