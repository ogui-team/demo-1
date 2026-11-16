import * as THREE from 'three';
import type { Entity } from '../../../../1-kernel/core/Entity';
import { EntityManager } from '../../../../1-kernel/core/EntityManager';
import type { LightComponentData } from '../components/LightComponent';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface LightingSystemConfig {
  shadowCastDistance?: number;
  visibilityDistance?: number;
}

/**
 * Half-width of the square an authored DIRECTIONAL entity light shadows.
 *
 * 80 m. Big enough for a building-scale scene � a town block, a courtyard, an arena
 * � and chosen over three's default of 5 for the reason above: 5 shadows nothing
 * anybody can see while costing the same full-scene pass. It is a default, not a
 * promise: a light that needs a different one sets `shadowExtent` on its component.
 */
const DEFAULT_DIRECTIONAL_SHADOW_EXTENT = 30;

/**
 * One built light and the entity it came from.
 *
 * A DISCRIMINATED UNION, not a `{ light: THREE.Light; target?: Object3D }` record,
 * and the reason is that `THREE.Light` has no `target` member: `SpotLight` and
 * `DirectionalLight` each declare their own, and they are different types. Under
 * the old record shape, assigning a target meant casting the light to
 * `THREE.SpotLight` — which was only sound while `spot` was the sole kind that had
 * one, and stopped being sound the moment `'directional'` became constructible.
 * Casting the light to a type it may not be is how the next kind would have been
 * added wrong. Here, reading `entry.type` narrows `entry.light` to a light that
 * provably has the member.
 *
 * `type` is therefore load-bearing rather than informational: every branch on it
 * below is a type check, not a string compare.
 */
interface LightMapEntryBase {
  originalCastShadow: boolean;
}

export type LightMapEntry =
  | (LightMapEntryBase & { type: 'spot'; light: THREE.SpotLight; target: THREE.Object3D })
  | (LightMapEntryBase & { type: 'directional'; light: THREE.DirectionalLight; target: THREE.Object3D })
  | (LightMapEntryBase & { type: 'point'; light: THREE.PointLight; target?: undefined });

export class LightingSystem {
  private readonly entityManager: EntityManager;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly config: Required<LightingSystemConfig>;
  private readonly lightsByEntityId = new Map<string, LightMapEntry>();
  private readonly disposers: Array<() => void> = [];
  private systemContext: SystemContext | null = null;

  constructor(
    entityManager: EntityManager,
    scene: THREE.Scene,
    camera: THREE.Camera,
    config: LightingSystemConfig = {},
  ) {
    this.entityManager = entityManager;
    this.scene = scene;
    this.camera = camera;
    this.config = {
      shadowCastDistance: config.shadowCastDistance ?? 15,
      visibilityDistance: config.visibilityDistance ?? 60,
    };
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  start(): void {
    this.entityManager.getEntitiesWithComponent('light').forEach((entity: any) => {
      this.ensureLight(entity);
    });

    this.disposers.push(
      this.entityManager.onEntityUpdated((entity: any) => this.onEntityUpdated(entity)),
      this.entityManager.onEntityDestroyed((entity: any) => this.disposeLight(entity.id)),
    );
  }

  update(_dt: number): void {
    for (const [entityId, entry] of this.lightsByEntityId.entries()) {
      const entity = this.entityManager.activeEntities.get(entityId);
      if (!entity || !entity.hasComponent('light')) {
        this.disposeLight(entityId);
        continue;
      }

      this.syncLightWithEntity(entity, entry);
    }
  }

  destroy(): void {
    this.disposers.forEach((dispose) => dispose());
    this.disposers.length = 0;
    for (const key of Array.from(this.lightsByEntityId.keys())) {
      this.disposeLight(key);
    }
  }

  private onEntityUpdated(entity: Entity): void {
    if (entity.hasComponent('light')) {
      this.ensureLight(entity);
      return;
    }

    this.disposeLight(entity.id);
  }

  private ensureLight(entity: Entity): void {
    const component = entity.getComponent('light');
    if (!component) {
      return;
    }

    const data = component.data as LightComponentData;
    const existing = this.lightsByEntityId.get(entity.id);
    if (existing) {
      this.applyLightSettings(existing.light, data);
      existing.originalCastShadow = data.castShadow ?? existing.originalCastShadow;
      this.syncLightWithEntity(entity, existing);
      return;
    }

    const entry = this.createLightEntry(data);
    // `createLightEntry` returned null because the component asked for a light kind
    // this system does not build. It has already warned. Bail without registering, so
    // `update()` does not spend a per-frame `getComponent` walking an entry that does
    // not exist, and so a later correction to the component still takes effect.
    if (!entry) {
      return;
    }
    this.lightsByEntityId.set(entity.id, entry);
    this.scene.add(entry.light);
    if (entry.target) {
      this.scene.add(entry.target);
      // `entry.type` narrows `entry.light` to a light that HAS a `target`, so this
      // needs no cast. The old `entry.light as THREE.SpotLight` was only sound
      // while spot was the single target-bearing kind.
      entry.light.target = entry.target;
    }

    this.syncLightWithEntity(entity, entry);
  }

  /**
   * Build the three.js light a component asked for.
   *
   * `castShadow` DEFAULTS TO FALSE here, and it has to: a `PointLight` shadow is
   * six cube faces � six full-scene depth passes per frame � so defaulting it to
   * `true` silently hands every component that omits the field a shadow map whose
   * cost is invisible in the component and enormous on the GPU. The default is
   * duplicated from `createPointLightComponent`/`createSpotLightComponent`, and the
   * two have to agree: a field defaulting one way in the factory and the other way
   * here is the same class of bug as two systems owning one mapping, and it would
   * surface as "the prefab says no shadows and there they are".
   *
   * Returns null for a kind it does not build, and says so on the console. It used
   * to be `if (data.type === 'spot') { … } else { PointLight }` - a catch-all whose
   * input was a string that nothing validated, so `'directional'` quietly became a
   * `PointLight`. With `distance` left undefined (three's default `0`, i.e. infinite)
   * and `castShadow` true, that was a permanent six-face cube shadow map over the
   * whole world for a light the author had asked to be a SUN. `WorldBuildService`
   * creates exactly that entity, so it was not hypothetical.
   *
   * The lesson is the one in `AGENTS.md`: a classifier's catch-all return is a black
   * hole, not a fallback. Every kind is now an explicit case and the residual is a
   * named `unknown` case that logs, so the next unexpressible value is a console line
   * rather than a silently different light.
   */
  private createLightEntry(data: LightComponentData): LightMapEntry | null {
    switch (data.type) {
      case 'spot': {
        const spot = new THREE.SpotLight(
          data.color,
          data.intensity,
          data.distance,
          data.angle ?? Math.PI * 0.34,
          data.penumbra ?? 0.2,
          data.decay ?? 2,
        );
        spot.castShadow = data.castShadow ?? false;
        spot.shadow.mapSize.set(512, 512);
        spot.shadow.radius = data.shadowRadius ?? 3;
        spot.shadow.bias = data.shadowBias ?? -0.001;
        return {
          light: spot,
          target: new THREE.Object3D(),
          type: 'spot',
          originalCastShadow: data.castShadow ?? false,
        };
      }
      case 'point': {
        const point = new THREE.PointLight(
          data.color,
          data.intensity,
          data.distance,
          data.decay ?? 2,
        );
        point.castShadow = data.castShadow ?? false;
        point.shadow.mapSize.set(512, 512);
        point.shadow.radius = data.shadowRadius ?? 2;
        point.shadow.bias = data.shadowBias ?? -0.001;
        return {
          light: point,
          type: 'point',
          originalCastShadow: data.castShadow ?? false,
        };
      }
case 'directional': {
        // No `distance` and no `decay`: a directional light is defined by its
        // direction alone, and giving it a falloff would be meaningless rather than
        // conservative. It DOES need a target - without one its direction is the
        // default (0,0,0) -> (0,1,0) and every surface faces the same way.
        const directional = new THREE.DirectionalLight(data.color, data.intensity);
        directional.castShadow = data.castShadow ?? false;
        directional.shadow.mapSize.set(512, 512);
        directional.shadow.radius = data.shadowRadius ?? 2;
        directional.shadow.bias = data.shadowBias ?? -0.001;
        // SIZE THE SHADOW VOLUME. `DirectionalLightShadow` ships an
        // `OrthographicCamera(-5, 5, 5, -5, ...)`, so an unsized directional light
        // shadows a TEN METRE box at the world origin while still costing a
        // full-scene depth pass every frame. That is the same defect as the level
        // suns had, one layer down, and it is silent: the light looks correct, the
        // shadows exist, and they are 1% of what the author expected.
        //
        // An authored entity light gets a real extent here rather than in the level
        // builder, because it has no builder to size it. `shadowExtent` on the
        // component overrides it for a light that really does need a different one.
        const extent = data.shadowExtent ?? DEFAULT_DIRECTIONAL_SHADOW_EXTENT;
        const cam = directional.shadow.camera as THREE.OrthographicCamera;
        cam.left = -extent;
        cam.right = extent;
        cam.top = extent;
        cam.bottom = -extent;
        cam.far = Math.max(120, extent * 2.5);
        // The line that makes the four above mean anything.
        cam.updateProjectionMatrix();
        return {
          light: directional,
          target: new THREE.Object3D(),
          type: 'directional',
          originalCastShadow: data.castShadow ?? false,
        };
      }
      default: {
        // The black hole, made observable. Returning SOME light here is what
        // produced six cube shadow faces for a sun.
        getEngineLogger().warn('LightingSystem', `Unknown light type "${String(data.type)}" on an entity; no light created. `
          + 'Known types are point, spot and directional.', );
        return null;
      }
    }
  }

  private applyLightSettings(light: THREE.Light, data: LightComponentData): void {
    light.color.setHex(data.color);
    light.intensity = data.intensity;

    if (light instanceof THREE.PointLight) {
      light.distance = data.distance ?? light.distance;
      light.decay = data.decay ?? light.decay;
      light.castShadow = data.castShadow ?? light.castShadow;
      light.shadow.radius = data.shadowRadius ?? light.shadow.radius;
      light.shadow.bias = data.shadowBias ?? light.shadow.bias;
    }

    if (light instanceof THREE.SpotLight) {
      light.distance = data.distance ?? light.distance;
      light.decay = data.decay ?? light.decay;
      light.angle = data.angle ?? light.angle;
      light.penumbra = data.penumbra ?? light.penumbra;
      light.castShadow = data.castShadow ?? light.castShadow;
      light.shadow.radius = data.shadowRadius ?? light.shadow.radius;
      light.shadow.bias = data.shadowBias ?? light.shadow.bias;
    }
  if (light instanceof THREE.DirectionalLight) {
      // No falloff members to write: a directional light's intensity is not
      // distance-attenuated, so there is nothing here a component could mean.
      light.castShadow = data.castShadow ?? light.castShadow;
      light.shadow.radius = data.shadowRadius ?? light.shadow.radius;
      light.shadow.bias = data.shadowBias ?? light.shadow.bias;
    }
  }

  private syncLightWithEntity(entity: Entity, entry: LightMapEntry): void {
    const position = entity.getPosition();
    entry.light.position.set(position.x, position.y, position.z);

    if (entry.target) {
      const offset = (entity.getComponent('light')!.data as LightComponentData).targetOffset ?? { x: 0, y: -1, z: 0 };
      entry.target.position.set(position.x + offset.x, position.y + offset.y, position.z + offset.z);
      entry.target.updateMatrixWorld();
    }

    this.applyDistanceCulling(entry);
  }

  /**
   * Hide an entity light once the camera has walked away from it.
   *
   * A directional light is EXEMPT, and the exemption is load-bearing rather than
   * tidiness: its position is only the anchor its direction is measured from, so
   * distance from the camera says nothing about whether it is relevant. The
   * original sun entity is authored at (0, 40, 0) - a point no player ever stands
   * near - and under the old catch-all it became a `PointLight`, where that same
   * exemption did not apply and `shadowCastDistance: 50` kept it permanently
   * shadow-casting. Built correctly, this branch is also what stops the sun's
   * shadow map from switching itself off when the player leaves the origin.
   */
  private applyDistanceCulling(entry: LightMapEntry): void {
    if (entry.type === 'directional') {
      entry.light.visible = true;
      entry.light.castShadow = entry.originalCastShadow;
      return;
    }

    const lightPosition = entry.light.position;
    const distanceSq = this.camera.position.distanceToSquared(lightPosition);
    const castShadowDistanceSq = this.config.shadowCastDistance * this.config.shadowCastDistance;
    const visibleDistanceSq = this.config.visibilityDistance * this.config.visibilityDistance;

    const withinVisibility = distanceSq <= visibleDistanceSq;
    const withinShadowRange = distanceSq <= castShadowDistanceSq;

    entry.light.visible = withinVisibility;
    entry.light.castShadow = withinVisibility && withinShadowRange && entry.originalCastShadow;
  }

  private disposeLight(entityId: string): void {
    const entry = this.lightsByEntityId.get(entityId);
    if (!entry) {
      return;
    }

    if (entry.light.parent) {
      entry.light.parent.remove(entry.light);
    }

    if (entry.target && entry.target.parent) {
      entry.target.parent.remove(entry.target);
    }

    if (typeof (entry.light as any).dispose === 'function') {
      (entry.light as any).dispose();
    }

    this.lightsByEntityId.delete(entityId);
  }
}
