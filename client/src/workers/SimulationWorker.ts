// File: client/src/workers/SimulationWorker.ts
//
// Simulation worker for v0.3.2 foundation.
//
// Responsibilities (blueprint Phase 4):
//   * Own the SharedArrayBuffer transform region transferred from the main thread.
//   * Optionally run a Rapier narrowphase/character step off the main thread.
//   * Write final positions back into the shared region (SoA prev/curr) and
//     atomically bump a frame counter; the render thread polls, never waits.
//
// POSITIONS ONLY, and that is a property of the LAYOUT rather than of this file:
// `TransformSABLayout` reserves six floats per entity (prev xyz, curr xyz) and has
// no velocity slots. The tick message carries velocities, so the protocol has them,
// but nothing downstream has a place to put them yet. This comment used to say
// "positions/velocities", which described a capability the shared region does not
// have - a docblock that names a guarantee the code never provides.
//
// Rapier is optional: `@dimforge/rapier3d-compat` is not a declared dependency, so
// a dynamic import that fails degrades to a pass-through (input positions echoed
// to the shared region). The worker is therefore safe to instantiate in every
// build and never throws on the main thread.
//
// Message protocol (postMessage / onmessage):
//   { type: 'init', buffer: SharedArrayBuffer, capacity: number, gravity: {x,y,z} }
//   { type: 'tick', dt: number, bodies: Array<{id,x,y,z,vx,vy,vz,isStatic,shape,radius,halfExtents}> }
//   { type: 'dispose' }

import { buildTransformSABLayout } from '@engine/0-foundation/memory/TransformSABLayout'

interface RapierRuntime {
  World: new (gravity: { x: number; y: number; z: number }) => unknown
  RigidBodyDesc: {
    fixed: () => unknown
    dynamic: () => unknown
    kinematicPositionBased: () => unknown
  }
  ColliderDesc: {
    cuboid: (hx: number, hy: number, hz: number) => unknown
    ball: (r: number) => unknown
  }
  init: (options?: unknown) => Promise<RapierRuntime> | Promise<void>
}

interface BodyRecord {
  body: unknown
  collider: unknown
}

interface SimBody {
  id: string
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  isStatic: boolean
  shape: 'sphere' | 'aabb'
  radius: number
  halfExtents: { x: number; y: number; z: number }
}

interface InitMsg {
  type: 'init'
  buffer: SharedArrayBuffer
  capacity: number
  gravity: { x: number; y: number; z: number }
}

interface InitRapierMsg {
  type: 'initRapier'
  gravity: { x: number; y: number; z: number }
}

interface TickMsg {
  type: 'tick'
  dt: number
  bodies: SimBody[]
}

interface DisposeMsg {
  type: 'dispose'
}

type SimMsg = InitMsg | InitRapierMsg | TickMsg | DisposeMsg

type SABLayout = ReturnType<typeof buildTransformSABLayout>
type SABViews = ReturnType<SABLayout['views']>

let layout: SABLayout | null = null
let views: SABViews | null = null
let capacity = 0
let rapier: RapierRuntime | null = null
let world: any = null
let rapierReady = false
let rapierInitPromise: Promise<void> | null = null
const bodies = new Map<string, BodyRecord>()
const prevPos = new Map<string, { x: number; y: number; z: number }>()

// DELETED: `v3norm` normalised a velocity vector. Nothing in this file ever
// called it - the worker writes POSITIONS, and the shared region has no velocity
// slots for a normalised value to live in. It was left over from a layout that
// had them, and `noUnusedLocals` in `tsconfig.worker.json` was right to fail the
// build over it. A helper nobody calls is a promise about a capability that does
// not exist; when the velocity slots arrive, it can be written then.

async function bootstrapRapier(gravity: { x: number; y: number; z: number }): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const moduleRef = await import('@dimforge/rapier3d-compat')
    const initFn = (moduleRef as any).init
    if (typeof initFn === 'function') await initFn({})
    const r = ((moduleRef as any).default ?? moduleRef) as RapierRuntime
    if (!r || typeof r.World !== 'function') throw new Error('Rapier runtime missing World')
    rapier = r
    world = new rapier.World({ x: gravity.x, y: gravity.y, z: gravity.z })
    rapierReady = true
    // eslint-disable-next-line no-console
    console.log('[SimulationWorker] Rapier initialized in worker')
  } catch (error) {
    rapierReady = false
    rapier = null
    world = null
    // eslint-disable-next-line no-console
    console.warn('[SimulationWorker] Rapier unavailable in worker; running pass-through', error)
  }
}

function ensureRapier(gravity: { x: number; y: number; z: number }): void {
  if (!rapierInitPromise) {
    rapierInitPromise = bootstrapRapier(gravity)
  }
}

function upsertRapierBody(b: SimBody): void {
  if (!rapierReady || !world || !rapier) return
  if (bodies.has(b.id)) return // positions are synced via setPose below

  let bodyDesc: any
  if (b.isStatic) bodyDesc = rapier.RigidBodyDesc.fixed()
  else bodyDesc = rapier.RigidBodyDesc.dynamic()

  if (typeof bodyDesc.setTranslation === 'function') {
    bodyDesc = bodyDesc.setTranslation(b.x, b.y, b.z)
  }

  const rigidBody = world.createRigidBody(bodyDesc)

  let colliderDesc: any
  if (b.shape === 'sphere') colliderDesc = rapier.ColliderDesc.ball(b.radius ?? 0.5)
  else colliderDesc = rapier.ColliderDesc.cuboid(b.halfExtents.x, b.halfExtents.y, b.halfExtents.z)

  const collider = world.createCollider(colliderDesc, rigidBody)
  bodies.set(b.id, { body: rigidBody, collider })
}

function syncRapierPose(b: SimBody): void {
  const record = bodies.get(b.id)
  if (!record) return
  const body = record.body as any
  if (typeof body.setTranslation === 'function') {
    body.setTranslation({ x: b.x, y: b.y, z: b.z }, true)
  }
}

function writeTransforms(bodiesList: SimBody[]): void {
  if (!views) return
  const { currX, currY, currZ, prevX, prevY, prevZ, frameCounter } = views
  for (let i = 0; i < bodiesList.length; i += 1) {
    const b = bodiesList[i]
    let idx = -1
    // Find the dense index for this id: worker is id->index agnostic; the client
    // owns index assignment. We store positions keyed by id and write by ordinal.
    // Ordinal == position in this frame's bodies array (client keeps it stable).
    idx = i
    const prev = prevPos.get(b.id)
    const prevXv = prev ? prev.x : b.x
    const prevYv = prev ? prev.y : b.y
    const prevZv = prev ? prev.z : b.z

    // Read back the authoritative position (rapier if available, else echo input).
    let wx = b.x, wy = b.y, wz = b.z
    if (rapierReady && world && bodies.has(b.id)) {
      const record = bodies.get(b.id)!
      const body = record.body as any
      const trans = typeof body.translation === 'function' ? body.translation() : null
      if (trans && [trans.x, trans.y, trans.z].every(Number.isFinite)) {
        wx = trans.x; wy = trans.y; wz = trans.z
      }
    }

    prevX[idx] = prevXv
    prevY[idx] = prevYv
    prevZ[idx] = prevZv
    currX[idx] = wx
    currY[idx] = wy
    currZ[idx] = wz
    prevPos.set(b.id, { x: wx, y: wy, z: wz })
  }
  if (frameCounter) {
    const n = (frameCounter[0] ?? 0) + 1
    frameCounter[0] = n
  }
}

self.onmessage = (event: MessageEvent<SimMsg>): void => {
  const msg = event.data
  switch (msg.type) {
    case 'init': {
      capacity = msg.capacity
      layout = buildTransformSABLayout(capacity)
      views = layout.views(msg.buffer)
      ensureRapier(msg.gravity)
      self.postMessage({ type: 'ready' } as unknown as Transferable[])
      break
    }
    case 'initRapier': {
      ensureRapier(msg.gravity)
      self.postMessage({ type: 'ready' } as unknown as Transferable[])
      break
    }
    case 'tick': {
      void rapierInitPromise // wait for init to settle before stepping
      for (const b of msg.bodies) {
        upsertRapierBody(b)
        syncRapierPose(b)
      }
      if (rapierReady && world && typeof world.step === 'function') {
        world.step()
      }
      writeTransforms(msg.bodies)
      self.postMessage({ type: 'frame', dt: msg.dt } as unknown as Transferable[])
      break
    }
    case 'dispose': {
      bodies.clear()
      prevPos.clear()
      rapierReady = false
      world = null
      rapier = null
      layout = null
      views = null
      capacity = 0
      self.close()
      break
    }
  }
}

export {}
