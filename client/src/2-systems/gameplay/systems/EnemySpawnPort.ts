// Breaks AbilityEnemyFactory ↔ EntityManager spawn cycle
export interface EnemySpawnPort {
  spawn(archetypeId: string, position: {x:number,y:number,z:number}): string;
}
