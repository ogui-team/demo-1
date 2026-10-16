export type ProjectileTrajectory = 'linear' | 'ballistic' | 'homing' | 'sine';

export type ProjectileImpact = 'impact' | 'piercing' | 'ricochet' | 'sticky' | 'cluster';

export type InFlightTriggerType = 'apex' | 'booster' | 'carpet';

export interface ProjectileInFlightTrigger {
  type: InFlightTriggerType;
  /** apex: fires once vertical velocity crosses zero going downward. */
  /** booster: after this delay the projectile mutates (speed/gravity change). */
  delaySeconds?: number;
  /** carpet: drop a sub-projectile every intervalSeconds while in flight. */
  intervalSeconds?: number;
  /** Blueprint id to spawn for carpet drops / booster fragments / on-impact cascade. */
  spawnBlueprint?: string;
}

export interface ProjectileImpactEffect {
  damage: number;
  damageType: string;
  statusTag?: string;
  /** Blueprint id to spawn at the impact point (cluster / forking). */
  spawnOnHit?: string;
}

export interface ProjectileBlueprint {
  id: string;
  name: string;
  speed: number;
  lifetime: number;
  trajectory: ProjectileTrajectory;
  impact: ProjectileImpact;
  radius: number;
  damage: number;
  damageType: string;
  gravityScale: number;
  /** Piercing: how many targets the projectile may pass through before expiry. */
  hitsLeft?: number;
  /** Ricochet: maximum wall bounces before expiry. */
  ricochetMax?: number;
  /** Ricochet: how much speed is retained after a bounce (0..1). */
  ricochetBounciness?: number;
  /** Homing: radians per second of turn rate toward the acquired target. */
  homingTurnRate?: number;
  /** Homing: range within which a target is acquired. */
  homingAcquireRange?: number;
  /** Sine: lateral oscillation frequency (cycles per second) around the heading. */
  sineFrequency?: number;
  /** Sine: lateral oscillation amplitude in metres. */
  sineAmplitude?: number;
  /** Collision layers this projectile can hit. */
  collisionLayers?: string[];
  /** Cluster: number of sub-projectiles to spawn on detonation. */
  clusterCount?: number;
  /** Cluster: spread radius (radians) for the nova pattern. */
  clusterSpread?: number;
  /** Cluster: blueprint ids for the sub-projectiles. */
  clusterBlueprints?: string[];
  /** In-flight staged trigger (apex airburst, stage-2 booster, carpet bomber). */
  inFlightTrigger?: ProjectileInFlightTrigger;
  /** Effect applied on first impact (damage, status tag, spawn-on-hit cascade). */
  onImpact?: ProjectileImpactEffect;
}
