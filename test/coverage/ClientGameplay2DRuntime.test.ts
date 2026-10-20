// @vitest-environment happy-dom

﻿import * as THREE from 'three'
import { TilemapSystem } from '../../client/src/2-systems/gameplay/systems/2d/TilemapSystem'

describe('client gameplay 2D runtime', () => {
  it('updates tilemap system and renders debug state', () => {
    const atlasTexture = new THREE.Texture()
    const atlas = {
      width: 64,
      height: 64,
      frames: {
        frameA: { x: 0, y: 0, width: 16, height: 16 },
      },
      texture: atlasTexture,
    }

    const entity = {
      id: 'tilemap1',
      hasComponent: (name: string) => name === 'tilemap',
      getComponent: (name: string) => name === 'tilemap' ? { data: {
        visible: true,
        layers: [
          {
            atlasId: 'atlasA',
            renderLayer: 'background',
            tileSize: 16,
            width: 2,
            height: 1,
            tiles: ['frameA', 'frameA'],
            solidFrames: ['frameA'],
          },
        ],
      } } : undefined,
      getPosition: () => ({ x: 0, y: 0, z: 0 }),
    }

    const entityManager = {
      getEntities: () => [entity],
      getEntity: (id: string) => (id === entity.id ? entity : undefined),
    }

    const system = new TilemapSystem(entityManager as any)
    system.init({
      systems: {
        spriteAtlasSystem: {
          getAtlas: (id: string) => id === 'atlasA' ? atlas : null,
          noteUsage: vi.fn(),
        },
        camera2DSystem: {
          getWorldCamera: () => new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
        },
      },
    } as any)

    system.update()
    expect(system.getRenderPasses().length).toBe(2)
    expect(system.isSolidAtWorld(8, 0)).toBe(true)
    expect(system.isSolidAtWorld(100, 100)).toBe(false)

    const panel = system.getDebugPanel()
    expect(panel).toBeInstanceOf(HTMLElement)
    expect(panel.textContent).toContain('Map: tilemap1')
  })
})


