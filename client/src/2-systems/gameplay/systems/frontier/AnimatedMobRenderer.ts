/**
 * AnimatedMobRenderer — pooled, skeletal-animation mob bodies (CM-3).
 *
 * Draws a rigged `.glb` mob as a skinned instance driven by an
 * `AnimationMixer`, with per-state clips (Idle / Walk / Attack / Hit / Death)
 * crossfaded on state change. Falls back to a proxy cube ONLY when the asset
 * fails to load — never as a deliberate stand-in for a real model.
 *
 * Pooling: instances are keyed by `assetKey` and returned to a free pool on
 * despawn, so a zone repopulating with the same archetype reuses skinned
 * meshes instead of rebuilding them. Geometry/materials are owned by
 * `GltfModelCache` (sharedAssetInstance) and are NEVER disposed here — only
 * per-mob `AnimationMixer` state and the fallback proxy's own geometry are.
 *
 * Clip resolution matches `AnimationSystem.findClip`: exact name first, then
 * case-insensitive, so authored clips named `idle`/`IDLE` still play `Idle`.
 */

import * as THREE from 'three'
import {
  createGltfErrorProxy,
  createGltfInstance,
  getAuthoredAnimationClips,
} from '../assets/GltfModelCache'

export type MobAnimationState = 'idle' | 'walk' | 'attack' | 'hit' | 'dead'

const STATE_CLIP: Record<MobAnimationState, string[]> = {
  idle: ['Idle', 'idle'],
  walk: ['Walk', 'Run', 'walk', 'run'],
  attack: ['Attack', 'attack'],
  hit: ['Hit', 'hit'],
  dead: ['Death', 'Die', 'death', 'die'],
}

const CROSSFADE_SECONDS = 0.15

interface MobVisual {
  /** The skinned instance (or proxy cube on load failure). */
  mesh: THREE.Object3D
  mixer: THREE.AnimationMixer
  /** clip name -> action, for crossfade. */
  actions: Map<string, THREE.AnimationAction>
  /** clip name -> duration (seconds), for one-shot completion detection. */
  clipDurations: Map<string, number>
  state: MobAnimationState | null
  /** Name of the clip currently playing (or fading in). */
  currentClip: string | null
  /** True when the mesh is a load-failure proxy, not the authored model. */
  fallback: boolean
  /** True when the instance came from the free pool (spawn); false when it was
   *  adopted from the presenter (the presenter owns the mesh). */
  pooled: boolean
  /** Last state-change time (seconds), for dead-hold gating. */
  stateSince: number
}

interface AnimatedMobRendererOptions {
  host: THREE.Object3D
  /**
   * Instance factory, injected for testing (production loads from the GLTF
   * cache). Returns null when the asset is not yet loaded.
   */
  createInstance?: (assetKey: string) => THREE.Object3D | null
}

export class AnimatedMobRenderer {
  private readonly host: THREE.Object3D
  private readonly createInstance: (assetKey: string) => THREE.Object3D | null
  /** Free skinned instances ready to reuse, keyed by assetKey. */
  private readonly freeByKey = new Map<string, THREE.Object3D[]>()
  /** Active mobs. */
  private readonly active = new Map<number, MobVisual>()

  constructor(options: AnimatedMobRendererOptions) {
    this.host = options.host
    this.createInstance = options.createInstance ?? createGltfInstance
  }

  /** Resolve the authored clip for a state, case-insensitively. */
  private resolveClip(mesh: THREE.Object3D, state: MobAnimationState): THREE.AnimationClip | null {
    const clips = getAuthoredAnimationClips(mesh)
    const candidates = STATE_CLIP[state]
    // Exact match first.
    for (const name of candidates) {
      const hit = clips.find((c: THREE.AnimationClip) => c.name === name)
      if (hit) return hit
    }
    // Case-insensitive fallback.
    const lower = candidates.map((n) => n.toLowerCase())
    for (const clip of clips) {
      if (lower.includes(clip.name.toLowerCase())) return clip
    }
    return null
  }

  /** Build (or reuse) a skinned instance for `assetKey`, seated at the feet. */
  private buildInstance(assetKey: string): MobVisual {
    const free = this.freeByKey.get(assetKey)
    let mesh: THREE.Object3D
    let fallback = false
    const pooled = free?.pop()
    if (pooled) {
      mesh = pooled
    } else {
      const instance = this.createInstance(assetKey)
      if (!instance) {
        // Asset not loaded / not authored: proxy cube, NOT a silent stand-in.
        mesh = createGltfErrorProxy(assetKey)
        fallback = true
      } else {
        mesh = instance
      }
    }

    // Seat at the feet: authored bodies come feet-at-origin; the proxy is unit
    // sized. Shift y so the base rests at y == 0 (presenter adds snapshot y).
    // Measured from bind-pose geometry positions — no bone matrixWorld needed,
    // which matters before the instance is added to the scene.
    let minY = 0
    const geometryBox = new THREE.Box3()
    mesh.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      geometryBox.setFromBufferAttribute(object.geometry.attributes.position)
      minY = Math.min(minY, geometryBox.min.y)
    })
    mesh.position.y = -minY
    mesh.visible = true

    const { mixer, actions, clipDurations } = this.initMixer(mesh, fallback)

    const visual: MobVisual = {
      mesh,
      mixer,
      actions,
      clipDurations,
      state: null,
      currentClip: null,
      fallback,
      pooled: true,
      stateSince: 0,
    }
    this.setStateInternal(visual, 'idle', 0)
    this.host.add(visual.mesh)
    return visual
  }

  /** Build the mixer + per-clip actions for an authored (skinned) mesh. */
  private initMixer(mesh: THREE.Object3D, fallback: boolean) {
    const mixer = new THREE.AnimationMixer(mesh)
    const actions = new Map<string, THREE.AnimationAction>()
    const clipDurations = new Map<string, number>()
    if (!fallback) {
      const clips = getAuthoredAnimationClips(mesh)
      for (const clip of clips) {
        const action = mixer.clipAction(clip)
        action.enabled = false
        action.paused = false
        action.clampWhenFinished = true
        actions.set(clip.name, action)
        clipDurations.set(clip.name, clip.duration)
      }
    }
    return { mixer, actions, clipDurations }
  }

  /**
   * Adopt an already-placed authored-model body (built by the presenter's
   * existing `buildVisual` flow) and drive it with a mixer. The presenter keeps
   * owning the mesh's place in the scene graph; the renderer owns its
   * animation. No pooling — the mesh is returned to the presenter on despawn.
   */
  adopt(mobId: number, mesh: THREE.Object3D): void {
    if (this.active.has(mobId)) return
    const { mixer, actions, clipDurations } = this.initMixer(mesh, false)
    const visual: MobVisual = {
      mesh,
      mixer,
      actions,
      clipDurations,
      state: null,
      currentClip: null,
      fallback: false,
      pooled: false,
      stateSince: 0,
    }
    this.setStateInternal(visual, 'idle', 0)
    this.active.set(mobId, visual)
  }

  private setStateInternal(visual: MobVisual, state: MobAnimationState, now: number): void {
    if (visual.state === state && !visual.fallback) return
    const clip = visual.fallback ? null : this.resolveClip(visual.mesh, state)

    // Stop every action except the target, then fade the target in.
    const targetAction = clip ? visual.actions.get(clip.name) : null
    for (const action of visual.actions.values()) {
      if (action !== targetAction) {
        action.fadeOut(CROSSFADE_SECONDS)
      }
    }
    if (targetAction) {
      targetAction.enabled = true
      targetAction.paused = false
      targetAction.reset()
      targetAction.setEffectiveWeight(1)
      targetAction.play()
      if (state === 'dead') {
        // Hold the death pose forever: clamp at the end, weight stays 1.
        targetAction.clampWhenFinished = true
        targetAction.loop = THREE.LoopOnce
      } else {
        targetAction.clampWhenFinished = state === 'attack' || state === 'hit'
        targetAction.loop = state === 'idle' || state === 'walk' ? THREE.LoopRepeat : THREE.LoopOnce
      }
      targetAction.fadeIn(CROSSFADE_SECONDS)
    }
    visual.state = state
    visual.currentClip = clip?.name ?? null
    visual.stateSince = now
  }

  /**
   * Spawn (or respawn) a mob body for `mobId` using `assetKey`. Returns the
   * mesh the presenter parents/tints; the renderer keeps it animated.
   *
   * Idempotent: respawning an already-active mobId is a no-op.
   */
  spawn(mobId: number, assetKey: string): THREE.Object3D {
    if (this.active.has(mobId)) return this.active.get(mobId)!.mesh
    const visual = this.buildInstance(assetKey)
    this.active.set(mobId, visual)
    return visual.mesh
  }

  /** Transition `mobId` to a new animation state. No-op for unknown mobs. */
  setState(mobId: number, state: MobAnimationState, now: number): void {
    const visual = this.active.get(mobId)
    if (!visual) return
    this.setStateInternal(visual, state, now)
  }

  /** Advance every active mixer by `dt` seconds. Call once per frame. */
  update(dt: number): void {
    for (const visual of this.active.values()) {
      visual.mixer.update(dt)
      // One-shot clips (attack/hit) return to idle when they finish; 'dead'
      // clamps at its last pose and stays there until despawned.
      if (visual.state === 'attack' || visual.state === 'hit') {
        const action = visual.currentClip ? visual.actions.get(visual.currentClip) : null
        const duration = action && visual.currentClip ? visual.clipDurations.get(visual.currentClip) : null
        if (
          action &&
          action.clampWhenFinished &&
          duration != null &&
          action.time >= duration - 0.001
        ) {
          this.setStateInternal(visual, 'idle', 0)
        }
      }
    }
  }

  /**
   * Despawn `mobId`: stop its mixer and hide its mesh. Pooled (spawned)
   * instances return to the free pool keyed by assetKey; adopted (presenter
   * owned) meshes are just removed from the active set — the presenter removes
   * them from the scene graph on reap.
   */
  despawn(mobId: number): void {
    const visual = this.active.get(mobId)
    if (!visual) return
    for (const action of visual.actions.values()) action.stop()
    visual.mesh.visible = false
    if (visual.pooled) {
      this.host.remove(visual.mesh)
      const key = visual.mesh.userData.assetRegistryKey ?? 'unknown'
      const free = this.freeByKey.get(key) ?? []
      free.push(visual.mesh)
      this.freeByKey.set(key, free)
    }
    this.active.delete(mobId)
  }

  /** How many mobs are currently animated (diagnostics). */
  getActiveCount(): number {
    return this.active.size
  }

  /** Tear down: stop all mixers, hide all meshes, clear the pool. */
  dispose(): void {
    for (const [mobId, visual] of this.active) {
      for (const action of visual.actions.values()) action.stop()
      visual.mesh.visible = false
      this.host.remove(visual.mesh)
    }
    this.active.clear()
    this.freeByKey.clear()
  }
}
