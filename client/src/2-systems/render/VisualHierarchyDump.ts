import * as THREE from 'three';
import type { VisualHierarchyDump, VisualHierarchyNode } from '@engine/0-foundation/render/types';

/**
 * The dump's shape is owned by `0-foundation/render/types.ts`, because the
 * renderer PORT in that layer has to name it and layer 0 may not import upward.
 * Re-exported here so existing importers of this module keep one path.
 */
export type { VisualHierarchyDump, VisualHierarchyNode };


function boundingSphereOf(obj: THREE.Object3D): VisualHierarchyNode['boundingSphere'] {
  if (obj instanceof THREE.Mesh && obj.geometry) {
    if (!obj.geometry.boundingSphere) obj.geometry.computeBoundingSphere()
    const bs = obj.geometry.boundingSphere
    if (bs) {
      const center = bs.center.clone()
      obj.localToWorld(center)
      return { center: { x: center.x, y: center.y, z: center.z }, radius: bs.radius * (obj.scale.x || 1) }
    }
  }
  return null
}

function socketsOf(obj: THREE.Object3D): string[] {
  const out: string[] = []
  if (obj.userData && obj.userData.socket) out.push(String(obj.userData.socket))
  if (/socket/i.test(obj.name)) out.push(obj.name)
  for (const child of obj.children) {
    // shallow: sockets are direct children named socket*
    if (/socket/i.test(child.name)) out.push(child.name)
  }
  return out
}

function buildNode(obj: THREE.Object3D): VisualHierarchyNode {
  const node: VisualHierarchyNode = {
    name: obj.name || obj.type,
    type: obj.type,
    visible: obj.visible,
    layer: (obj as any).layers?.mask,
    boundingSphere: boundingSphereOf(obj),
    sockets: socketsOf(obj),
    children: obj.children.map(buildNode),
  }
  return node
}

function toAscii(node: VisualHierarchyNode, depth = 0): string {
  const indent = '  '.repeat(depth)
  const bs = node.boundingSphere ? ` (r=${node.boundingSphere.radius.toFixed(2)})` : ''
  const sock = node.sockets && node.sockets.length ? ` sockets=[${node.sockets.join(',')}]` : ''
  let out = `${indent}${node.name} [${node.type}] visible=${node.visible}${bs}${sock}\n`
  for (const c of node.children) out += toAscii(c, depth + 1)
  return out
}

export function dumpVisualHierarchy(root: THREE.Object3D, camera?: THREE.Camera | null): VisualHierarchyDump {
  const tree = buildNode(root)
  // find camera
  let cam: THREE.Camera | null = camera ?? null
  if (!cam) {
    root.traverse((o) => { if (!cam && o instanceof THREE.Camera) cam = o })
  }
  const sockets: string[] = []
  root.traverse((o) => {
    if (/socket/i.test(o.name)) sockets.push(o.name)
    if (o.userData && o.userData.socket) sockets.push(String(o.userData.socket))
  })
  return {
    renderer: 'rendered',
    camera: cam ? { name: cam.name || cam.type, type: cam.type } : null,
    sockets,
    tree,
    ascii: toAscii(tree),
  }
}
