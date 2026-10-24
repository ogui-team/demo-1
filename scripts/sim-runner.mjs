import fs from 'node:fs'
import * as THREE from 'three'

export class SimWorld {
  constructor() {
    this.entities = new Map()
    this.nextId = 1
    this.fixedDelta = 1 / 60
    this.mounts = new Map() // playerId -> mountId
    this.offsets = new Map()
  }

  spawn(prefab = {}) {
    const id = this.nextId++
    const pos = prefab.position
      ? { x: prefab.position.x ?? 0, y: prefab.position.y ?? 0, z: prefab.position.z ?? 0 }
      : { x: 0, y: 0, z: 0 }
    const ent = {
      id,
      prefab: prefab.prefab ?? prefab.type ?? 'entity',
      position: new THREE.Vector3(pos.x, pos.y, pos.z),
      velocity: new THREE.Vector3(),
      mounted: null,
    }
    if (prefab.velocity) {
      ent.velocity.set(prefab.velocity.x ?? 0, prefab.velocity.y ?? 0, prefab.velocity.z ?? 0)
    }
    this.entities.set(id, ent)
    return ent
  }

  getEntity(idOrEntity) {
    if (idOrEntity && typeof idOrEntity === 'object' && 'id' in idOrEntity) return idOrEntity
    return this.entities.get(idOrEntity)
  }

  mountPlayer(player, mount) {
    const p = this.getEntity(player)
    const m = this.getEntity(mount)
    if (!p || !m) return false
    p.mounted = m.id
    this.mounts.set(p.id, m.id)
    this.offsets.set(p.id, new THREE.Vector3(0, 1, 0))
    return true
  }

  step(n = 1) {
    for (let i = 0; i < n; i += 1) {
      // integrate mounts first
      for (const e of this.entities.values()) {
        if (e.mounted == null) {
          e.position.addScaledVector(e.velocity, this.fixedDelta)
        }
      }
      // sync mounted players
      for (const [pid, mid] of this.mounts.entries()) {
        const p = this.entities.get(pid)
        const m = this.entities.get(mid)
        if (p && m) {
          const off = this.offsets.get(pid)
          p.position.copy(m.position).add(off)
        }
      }
    }
    return this
  }

  // aliases
  getPlayerPosition() {
    // first entity with mounted != null? or id 1
    const p = this.entities.get(1)
    return p ? p.position.clone() : null
  }
  getEntityPosition(idOrEntity) {
    const e = this.getEntity(idOrEntity)
    return e ? e.position.clone() : null
  }
}

export function createSimWorld() { return new SimWorld() }
export function createWorld() { return new SimWorld() }
export const SimWorldFactory = { create: createSimWorld }

async function main() {
  const args = process.argv.slice(2)
  let script = null
  let file = null
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--script') { script = args[i + 1]; i += 1 }
    else if (args[i] === '--file') { file = args[i + 1]; i += 1 }
  }
  const world = createSimWorld()
  const code = file ? fs.readFileSync(file, 'utf8') : (script ?? '')
  if (code.trim()) {
    const fn = new Function('world', code)
    fn(world)
  }
  // default smoke
  if (!code.trim()) {
    const a = world.spawn({ position: { x: 0, y: 0, z: 0 } })
    const b = world.spawn({ position: { x: 5, y: 0, z: 0 } })
    world.mountPlayer(a, b)
    world.step(60)
    console.log('sim: OK', a.position.x, a.position.y, a.position.z)
  }
  process.exit(0)
}

const isMain = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('sim-runner.mjs')
if (isMain) main()
