// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { dumpVisualHierarchy } from '../../../client/src/2-systems/render/VisualHierarchyDump'

describe('VisualHierarchyDump', () => {
  it('reports socket attachment and camera presence', () => {
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera()
    cam.name = 'MainCamera'
    scene.add(cam)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1,1,1))
    const socket = new THREE.Object3D()
    socket.name = 'socket_hand'
    mesh.add(socket)
    scene.add(mesh)

    const dump = dumpVisualHierarchy(scene, cam)
    expect(dump.camera).not.toBeNull()
    expect(dump.sockets).toContain('socket_hand')
    expect(dump.ascii).toContain('MainCamera')
  })
})
