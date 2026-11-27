/**
 * LOGOS / ETHOS — perception.
 *
 * The agent never sees the island. It receives a WorldSnapshot: a warehouse
 * list of every object's name, position, size and colour, plus the player's own
 * body state. This is the ONLY thing the Director is allowed to read, and it is
 * projected exclusively through the public facade (`window.__Engine`). No scene
 * graph, no raycast, no private system access — that is the Ethos boundary.
 *
 * The seam is `WorldReader`. The default implementation targets the real facade
 * methods that exist today (`getEntityManager`, `getLocalPlayerEntity`, the
 * `localPlayer` component, `lastCorrectionDistance`) and degrades to empty
 * rather than throwing when a method is absent. If the facade changes, this is
 * the one file that adapts — the rest of the agent is engine-agnostic.
 */

import type {
  Vec3,
  WorldObjectSummary,
  WorldSnapshot,
} from './types';
import { dist2 } from './math';

export interface WorldReader {
  read(): WorldSnapshot;
}

/** The subset of the engine facade this reader is allowed to touch. */
export interface EngineFacadeLike {
  getEntityManager?: () => EntityManagerLike | null;
  getLocalPlayerEntity?: () => EntityLike | null;
  getCorrectionDistance?: () => number;
  getDrawCalls?: () => number;
  getFrameMs?: () => number;
  getEpoch?: () => number;
  getTick?: () => number;
}

interface EntityLike {
  id?: string | number;
  hasComponent?(name: string): boolean;
  getPosition?(): Vec3;
  getComponentTypes?(): string[];
  name?: string;
}

interface EntityManagerLike {
  getEntities?(): Iterable<EntityLike>;
}

const EMPTY_VEC: Vec3 = { x: 0, y: 0, z: 0 };

function vec(v: Vec3 | undefined): Vec3 {
  return v ? { x: v.x, y: v.y, z: v.z } : { ...EMPTY_VEC };
}

function componentList(entity: EntityLike): string[] {
  try {
    const types = entity.getComponentTypes?.();
    if (types && types.length > 0) return types;
  } catch {
    /* the facade may not expose component types; fall through */
  }
  return [];
}

/**
 * Project the live facade into a WorldSnapshot. Pure with respect to the
 * engine: it reads, it never writes. Safe to call at any tick.
 */
export function createEngineWorldReader(engine: EngineFacadeLike): WorldReader {
  return {
    read(): WorldSnapshot {
      const entityManager = engine.getEntityManager?.() ?? null;
      const entities = entityManager?.getEntities?.() ?? [];

      const objects: WorldObjectSummary[] = [];
      let localEntity: EntityLike | null = engine.getLocalPlayerEntity?.() ?? null;

      for (const entity of entities) {
        const components = componentList(entity);
        const isLocal =
          localEntity !== null
            ? entity === localEntity
            : components.includes('localPlayer');
        if (isLocal && localEntity === null) localEntity = entity;

        const kind = entity.name ?? 'entity';
        objects.push({
          id: String(entity.id ?? kind),
          kind,
          name: kind,
          position: vec(entity.getPosition?.()),
          // Extent and colour are authored data the facade does not surface as
          // scalars; the host adapter may enrich these. The Director treats an
          // unknown extent as "a point", which is honest about its ignorance.
          size: { ...EMPTY_VEC },
          color: '#888888',
          interactive: components.some((c) =>
            c === 'interactable' || c === 'trigger' || c === 'door' || c === 'pickup'),
          components,
        });
      }

      const playerPos = vec(localEntity?.getPosition?.());
      const playerComponents = localEntity ? componentList(localEntity) : [];
      const hasLocal = localEntity !== null || playerComponents.includes('localPlayer');

      return {
        epoch: engine.getEpoch?.() ?? 1,
        tick: engine.getTick?.() ?? 0,
        timeSeconds: 0,
        player: {
          id: hasLocal ? String(localEntity?.id ?? 'localPlayer') : 'none',
          position: playerPos,
          velocity: { ...EMPTY_VEC },
          yaw: 0,
          pitch: 0,
          health: 100,
          grounded: true,
          inventoryCount: 0,
        },
        objects,
        metrics: {
          correctionDistance: Math.abs(engine.getCorrectionDistance?.() ?? 0),
          frameMs: engine.getFrameMs?.() ?? 0,
          drawCalls: engine.getDrawCalls?.() ?? 0,
        },
      };
    },
  };
}

/**
 * The warehouse text the Director actually reads. One line per object, plus a
 * header describing the body. Deliberately terse: the Director's context is
 * paid for per token, and a 60 Hz world of thousands of props must be summarised
 * to the few dozen that matter (nearest N to the player).
 */
export function formatWorldAsText(snapshot: WorldSnapshot, maxObjects = 40): string {
  const p = snapshot.player;
  const lines: string[] = [];
  lines.push(
    `# EPOCH ${snapshot.epoch} · t=${snapshot.timeSeconds.toFixed(1)}s · tick=${snapshot.tick}`,
  );
  lines.push(
    `## BODY ${p.id} @ (${p.position.x.toFixed(2)}, ${p.position.y.toFixed(2)}, ${p.position.z.toFixed(2)}) ` +
      `vel=(${p.velocity.x.toFixed(2)}, ${p.velocity.y.toFixed(2)}, ${p.velocity.z.toFixed(2)}) ` +
      `yaw=${p.yaw.toFixed(2)} pitch=${p.pitch.toFixed(2)} hp=${p.health} ` +
      `grounded=${p.grounded} inv=${p.inventoryCount}`,
  );
  lines.push(
    `## METRICS correctionDistance=${snapshot.metrics.correctionDistance.toFixed(3)} ` +
      `frameMs=${snapshot.metrics.frameMs.toFixed(2)} drawCalls=${snapshot.metrics.drawCalls}`,
  );

  const sorted = [...snapshot.objects].sort((a, b) => {
    const da = dist2(a.position, p.position);
    const db = dist2(b.position, p.position);
    return da - db;
  });

  lines.push(`## OBJECTS (${sorted.length} total, nearest ${Math.min(maxObjects, sorted.length)} shown)`);
  const shown = sorted.slice(0, maxObjects);
  for (const o of shown) {
    const d = Math.sqrt(dist2(o.position, p.position));
    lines.push(
      `- ${o.name} [${o.kind}] @ (${o.position.x.toFixed(1)}, ${o.position.y.toFixed(1)}, ${o.position.z.toFixed(1)}) ` +
        `d=${d.toFixed(1)} size=(${o.size.x.toFixed(1)},${o.size.y.toFixed(1)},${o.size.z.toFixed(1)}) ` +
        `color=${o.color}${o.interactive ? ' INTERACTIVE' : ''}`,
    );
  }
  return lines.join('\n');
}