import { describe, expect, it } from 'vitest';
import {
  SocketAttachmentSystem,
  resolveSocketWorldMatrices,
  type SocketDef,
  type SkeletonDef,
  type SocketTransform,
} from '../../../client/src/1-kernel/entity/SocketAttachmentSystem';

const transform = (
  x = 0,
  y = 0,
  z = 0,
  qx = 0,
  qy = 0,
  qz = 0,
  qw = 1,
  sx = 1,
  sy = 1,
  sz = 1,
): SocketTransform => ({
  position: { x, y, z },
  rotation: { x: qx, y: qy, z: qz, w: qw },
  scale: { x: sx, y: sy, z: sz },
});

const socket = (
  name: string,
  parent: string | undefined,
  t: SocketTransform,
): SocketDef => ({ name, parent, transform: t });

const skeleton = (name: string, sockets: SocketDef[]): SkeletonDef => ({
  name,
  sockets: new Map(sockets.map((s) => [s.name, s])),
});

describe('resolveSocketWorldMatrices', () => {
  it('resolves root sockets to their local matrix', () => {
    const skel = skeleton('hero', [
      socket('root', undefined, transform(1, 2, 3)),
    ]);
    const mats = resolveSocketWorldMatrices(skel);
    const m = mats.get('root');
    expect(m).toBeDefined();
    // Translation lands in column 12-14 (column-major).
    expect(m?.[12]).toBeCloseTo(1);
    expect(m?.[13]).toBeCloseTo(2);
    expect(m?.[14]).toBeCloseTo(3);
  });

  it('computes child world matrix = parent * local', () => {
    const skel = skeleton('hero', [
      socket('root', undefined, transform(10, 0, 0)),
      socket('hand', 'root', transform(1, 0, 0)),
    ]);
    const mats = resolveSocketWorldMatrices(skel);
    const root = mats.get('root')!;
    const hand = mats.get('hand')!;
    // Child should be further along +X than the root.
    expect(hand[12]).toBeGreaterThan(root[12]);
  });

  it('is deterministic across calls', () => {
    const skel = skeleton('hero', [
      socket('root', undefined, transform(0, 0, 0)),
      socket('head', 'root', transform(0, 1, 0)),
    ]);
    const a = resolveSocketWorldMatrices(skel);
    const b = resolveSocketWorldMatrices(skel);
    for (const name of a.keys()) {
      expect(a.get(name)).toEqual(b.get(name));
    }
  });

  it('throws on a missing socket in the hierarchy', () => {
    const skel = skeleton('hero', [
      socket('hand', 'missing', transform(0, 0, 0)),
    ]);
    expect(() => resolveSocketWorldMatrices(skel)).toThrow(/not in skeleton/);
  });
});

describe('SocketAttachmentSystem', () => {
  const system = new SocketAttachmentSystem();

  beforeEach(() => {
    system.clear();
    system.registerSkeleton(
      skeleton('hero', [
        socket('root', undefined, transform(0, 0, 0)),
        socket('mainHand', 'root', transform(1, 0, 0)),
        socket('offHand', 'root', transform(-1, 0, 0)),
        socket('head', 'root', transform(0, 2, 0)),
      ]),
    );
  });

  it('attaches and reports the attachment', () => {
    const id = system.attach(100, 'mainHand', 200);
    expect(typeof id).toBe('number');
    const att = system.getAttachment(100, 'mainHand');
    expect(att).toBeDefined();
    expect(att?.childEntityId).toBe(200);
    expect(att?.socketName).toBe('mainHand');
    expect(system.count).toBe(1);
  });

  it('detaches by id', () => {
    const id = system.attach(100, 'mainHand', 200);
    expect(system.detach(id)).toBe(true);
    expect(system.getAttachment(100, 'mainHand')).toBeUndefined();
    expect(system.count).toBe(0);
    expect(system.detach(id)).toBe(false); // already detached
  });

  it('detaches all on a parent', () => {
    system.attach(100, 'mainHand', 200);
    system.attach(100, 'offHand', 201);
    system.attach(101, 'mainHand', 202);
    expect(system.detachParent(100)).toBe(2);
    expect(system.getAttachment(100, 'mainHand')).toBeUndefined();
    expect(system.getAttachment(101, 'mainHand')).toBeDefined();
    expect(system.count).toBe(1);
  });

  it('detaches a child everywhere', () => {
    system.attach(100, 'mainHand', 200);
    system.attach(101, 'offHand', 200);
    expect(system.detachChild(200)).toBe(2);
    expect(system.count).toBe(0);
  });

  it('returns socket world matrices for a skeleton', () => {
    system.attach(100, 'mainHand', 200);
    const mats = system.socketWorldMatrices('hero');
    expect(mats).toBeDefined();
    expect(mats!.has('mainHand')).toBe(true);
    expect(system.socketWorldMatrices('nonexistent')).toBeUndefined();
  });

  it('asserts Smi on entity ids', () => {
    expect(() => system.attach(NaN as unknown as number, 'mainHand', 200)).toThrow();
  });
});
