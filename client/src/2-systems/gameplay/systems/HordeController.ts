import type { Vector3 } from '@shared/contracts';

export type ZombieType = 'standard' | 'tropical';

export interface ZombieDefinition {
  type: ZombieType;
  maxHp: number;
  speed: number;
  damage: number;
  scoreReward: number;
  assetId: string;
}

export interface ZombieSpawnRequest {
  definition: ZombieDefinition;
  position: Vector3;
  poolIndex: number;
}

export interface HordeConfig {
  maxZombies: number;
  initialSeed: number;
  firstWaveDelay: number;
  waveDelay: number;
  maxWaves: number;
  spawnOrigin: Vector3;
  spawnRadius: number;
  attackRange: number;
  collisionRadius: number;
  standardDefinition: ZombieDefinition;
  tropicalDefinition: ZombieDefinition;
  tropicalSpawnRatio: number;
  preloadAssetIds: readonly string[];
  onSpawn?: (request: ZombieSpawnRequest) => void;
}

interface PooledEntity {
  readonly poolIndex: number;
  active: boolean;
  reset(definition: ZombieDefinition, position: Vector3, orientation: number): void;
  deactivate(): void;
}

class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  seed(value: number): void {
    this.state = value >>> 0;
  }

  next(): number {
    this.state = (1664525 * this.state + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }

  nextFloat(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}

export class ZombieEntity implements PooledEntity {
  public readonly poolIndex: number;
  public active: boolean = false;
  public definition: ZombieDefinition | null = null;
  public hp: number = 0;
  public position: Vector3 = { x: 0, y: 0, z: 0 };
  public velocity: Vector3 = { x: 0, y: 0, z: 0 };
  public state: 'inactive' | 'chasing' | 'attacking' | 'dead' = 'inactive';
  public spawnOrientation: number = 0;

  constructor(poolIndex: number) {
    this.poolIndex = poolIndex;
  }

  reset(definition: ZombieDefinition, position: Vector3, orientation: number): void {
    this.active = true;
    this.definition = definition;
    this.hp = definition.maxHp;
    this.position.x = position.x;
    this.position.y = position.y;
    this.position.z = position.z;
    this.velocity.x = 0;
    this.velocity.y = 0;
    this.velocity.z = 0;
    this.state = 'chasing';
    this.spawnOrientation = orientation;
  }

  deactivate(): void {
    this.active = false;
    this.definition = null;
    this.hp = 0;
    this.velocity.x = 0;
    this.velocity.y = 0;
    this.velocity.z = 0;
    this.state = 'inactive';
  }
}

export class EntityPool<T extends PooledEntity> {
  public readonly items: T[];
  private readonly freeIndices: Uint16Array;
  private freeTop: number;

  constructor(capacity: number, createItem: (index: number) => T) {
    this.items = new Array<T>(capacity);
    this.freeIndices = new Uint16Array(capacity);
    this.freeTop = capacity;

    for (let index = 0; index < capacity; index += 1) {
      this.items[index] = createItem(index);
      this.freeIndices[index] = index;
    }
  }

  acquire(): T | null {
    if (this.freeTop === 0) {
      return null;
    }
    this.freeTop -= 1;
    const item = this.items[this.freeIndices[this.freeTop]];
    return item;
  }

  release(item: T): void {
    if (!item.active) {
      return;
    }
    item.deactivate();
    this.freeIndices[this.freeTop] = item.poolIndex;
    this.freeTop += 1;
  }

  getFreeCount(): number {
    return this.freeTop;
  }

  teardown(): void {
    for (let index = 0; index < this.items.length; index += 1) {
      this.items[index].deactivate();
    }
    this.freeTop = 0;
  }
}

export class HordeController {
  private config: HordeConfig | null = null;
  private pool: EntityPool<ZombieEntity> | null = null;
  private activeIndices: Uint16Array | null = null;
  private activeCount = 0;
  private waveNumber = 0;
  private waveTimer = 0;
  private started = false;
  private random = new SeededRandom(1);
  private readonly cachedSpawnOrigin: Vector3 = { x: 0, y: 0, z: 0 };
  private readonly cachedTarget: Vector3 = { x: 0, y: 0, z: 0 };

  init(config: HordeConfig): void {
    this.config = config;
    this.onSpawn = config.onSpawn;
    this.random.seed(config.initialSeed);
    this.pool = new EntityPool<ZombieEntity>(config.maxZombies, (index) => new ZombieEntity(index));
    this.activeIndices = new Uint16Array(config.maxZombies);
    this.activeCount = 0;
    this.waveNumber = 0;
    this.waveTimer = config.firstWaveDelay;
    this.started = false;
    this.cachedSpawnOrigin.x = config.spawnOrigin.x;
    this.cachedSpawnOrigin.y = config.spawnOrigin.y;
    this.cachedSpawnOrigin.z = config.spawnOrigin.z;
    this.cachedTarget.x = config.spawnOrigin.x;
    this.cachedTarget.y = config.spawnOrigin.y;
    this.cachedTarget.z = config.spawnOrigin.z;
  }

  startWave(waveNumber: number): void {
    if (!this.config || !this.pool || !this.activeIndices) {
      return;
    }

    this.waveNumber = waveNumber;
    this.started = true;
    this.waveTimer = 0;
    this.spawnWave();
  }

  update(dt: number): void {
    if (!this.config || !this.pool || !this.activeIndices || !this.started) {
      return;
    }

    if (this.activeCount === 0) {
      return;
    }

    const config = this.config;
    const target = this.cachedTarget;
    const pool = this.pool;
    const indices = this.activeIndices;
    const activeCount = this.activeCount;
    let writeIndex = 0;

    for (let readIndex = 0; readIndex < activeCount; readIndex += 1) {
      const zombie = pool.items[indices[readIndex]];
      if (!zombie.active || !zombie.definition) {
        continue;
      }

      const dx = target.x - zombie.position.x;
      const dz = target.z - zombie.position.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      if (distance > 0.0001) {
        const speed = zombie.definition.speed;
        const inverse = 1 / distance;
        zombie.velocity.x = dx * inverse * speed;
        zombie.velocity.z = dz * inverse * speed;
        zombie.position.x += zombie.velocity.x * dt;
        zombie.position.z += zombie.velocity.z * dt;
      }

      if (distance <= config.attackRange) {
        zombie.state = 'attacking';
        zombie.hp = 0;
      }

      if (zombie.hp <= 0) {
        pool.release(zombie);
        continue;
      }

      indices[writeIndex] = zombie.poolIndex;
      writeIndex += 1;
    }

    this.activeCount = writeIndex;
    this.performCollisionResolution(config.collisionRadius);
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public getNextWaveTimer(): number {
    return this.waveTimer;
  }

  public scheduleNextWave(): number {
    if (!this.config) {
      return 0;
    }

    this.waveTimer = this.config.waveDelay + this.random.nextFloat(-0.4, 0.4);
    return this.waveTimer;
  }

  public isStarted(): boolean {
    return this.started;
  }

  public getDiagnostics(): Record<string, unknown> {
    return {
      activeZombies: this.activeCount,
      waveNumber: this.waveNumber,
      nextWaveTimer: Number(this.waveTimer.toFixed(2)),
      freeZombies: this.pool ? this.pool.getFreeCount() : 0,
      preloadAssets: this.config ? this.config.preloadAssetIds.slice() : [],
    };
  }

  teardown(): void {
    if (this.pool) {
      this.pool.teardown();
    }
    if (this.activeIndices) {
      this.activeIndices.fill(0);
    }
    this.activeCount = 0;
    this.waveNumber = 0;
    this.waveTimer = 0;
    this.started = false;
    this.config = null;
    this.pool = null;
    this.activeIndices = null;
    this.onSpawn = undefined;
    this.cachedSpawnOrigin.x = 0;
    this.cachedSpawnOrigin.y = 0;
    this.cachedSpawnOrigin.z = 0;
    this.cachedTarget.x = 0;
    this.cachedTarget.y = 0;
    this.cachedTarget.z = 0;
  }

  public verifyNoReferences(): boolean {
    return (
      this.config === null &&
      this.pool === null &&
      this.activeIndices === null &&
      this.activeCount === 0 &&
      this.waveNumber === 0 &&
      this.waveTimer === 0 &&
      this.started === false &&
      this.onSpawn === undefined
    );
  }

  public releaseZombie(poolIndex: number): void {
    if (!this.pool) {
      return;
    }

    const zombie = this.pool.items[poolIndex];
    if (zombie.active) {
      this.pool.release(zombie);
    }
  }

  private onSpawn?: (request: ZombieSpawnRequest) => boolean | void;

  private spawnWave(): void {
    if (!this.config || !this.pool || !this.activeIndices) {
      return;
    }

    const count = Math.max(1, 3 + this.waveNumber * 2);
    const baseAngle = this.random.nextFloat(0, Math.PI * 2);
    const spawnRadius = this.config.spawnRadius + this.waveNumber * 0.45;

    this.activeCount = 0;

    for (let index = 0; index < count; index += 1) {
      const angle = baseAngle + (Math.PI * 2 * index) / count + ((index % 3) * 0.16);
      const radius = spawnRadius + this.random.nextFloat(-0.5, 0.5);
      const position = {
        x: this.cachedSpawnOrigin.x + Math.cos(angle) * radius,
        y: this.cachedSpawnOrigin.y,
        z: this.cachedSpawnOrigin.z + Math.sin(angle) * radius,
      };

      const variantChance = this.random.next();
      const definition = variantChance < this.determineTropicalChance() ? this.config.tropicalDefinition : this.config.standardDefinition;

      const entity = this.pool.acquire();
      if (!entity) {
        continue;
      }

      entity.reset(definition, position, angle);
      if (this.onSpawn) {
        const spawnSuccess = this.onSpawn({ definition, position, poolIndex: entity.poolIndex });
        if (spawnSuccess === false) {
          this.pool.release(entity);
          continue;
        }
      }

      this.activeIndices[this.activeCount] = entity.poolIndex;
      this.activeCount += 1;
    }
  }

  private determineTropicalChance(): number {
    if (!this.config) {
      return 0;
    }
    const waveProgress = Math.min(1, this.waveNumber / this.config.maxWaves);
    return this.config.tropicalSpawnRatio + waveProgress * 0.2;
  }

  private performCollisionResolution(collisionRadius: number): void {
    if (!this.pool || !this.activeIndices) {
      return;
    }

    const count = this.activeCount;
    const pool = this.pool.items;

    for (let i = 0; i < count; i += 1) {
      const a = pool[this.activeIndices[i]];
      if (!a.active || !a.definition) {
        continue;
      }

      for (let j = i + 1; j < count; j += 1) {
        const b = pool[this.activeIndices[j]];
        if (!b.active || !b.definition) {
          continue;
        }

        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const distance = Math.sqrt(dx * dx + dz * dz);
        const minSeparation = collisionRadius * 2;
        if (distance > 0 && distance < minSeparation) {
          const overlap = (minSeparation - distance) * 0.5;
          const inverse = 1 / distance;
          const offsetX = dx * inverse * overlap;
          const offsetZ = dz * inverse * overlap;
          a.position.x -= offsetX;
          a.position.z -= offsetZ;
          b.position.x += offsetX;
          b.position.z += offsetZ;
        }
      }
    }
  }
}
