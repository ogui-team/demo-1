// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { SaveLoadManager } from '../../client/src/1-kernel/core/SaveLoadManager'

describe('SaveLoadManager', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  function makeEntityManager() {
    return {
      serialize: () => [
        {
          id: 'e1',
          type: 'actor',
          active: true,
          transform: { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          components: { health: { name: 'health', data: { hp: 100 } } },
        },
      ],
      clear: () => undefined,
      deserialize: (_entities: unknown[]) => undefined,
      getEntities: () => [{ id: 'e1' }],
    } as any
  }

  function makeStateManager() {
    let state: Record<string, any> = {
      mode: 'editor',
      fog: { density: 0.1, color: 123, enabled: true },
      lighting: { ambientIntensity: 0.5, directionalIntensity: 0.7 },
      camera: { position: { x: 0, y: 1, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, fov: 60 },
      atmosphericEffects: { fogPulsing: true, lightingFlicker: true, postProcessing: true, cameraEffects: true },
    }
    return {
      getState: () => state,
      snapshot: () => state,
      reset: (initialState: Record<string, any>) => { state = initialState },
      update: (updates: Record<string, unknown>) => updates as Record<string, boolean>,
    } as any
  }

  it('serializes world state and can save/load maps', () => {
    const manager = new SaveLoadManager(makeEntityManager(), makeStateManager(), null, { enableLogging: false })
    const saved = manager.serializeWorld()

    expect(saved.version).toBe('2.0')
    expect(saved.entities).toHaveLength(1)
    expect(saved.settings.mode).toBe('editor')

    expect(manager.saveMap('test-world')).toBe(true)
    expect(localStorage.getItem('world_test-world')).not.toBeNull()

    const result = manager.loadMap('test-world')
    expect(result.success).toBe(true)
    expect(result.entitiesCreated).toBe(1)
    expect(result.settingsApplied).toBeGreaterThan(0)
    expect(manager.listMaps()).toContain('test-world')
    expect(manager.deleteMap('test-world')).toBe(true)
  })

  it('returns failure when loading a missing map', () => {
    const manager = new SaveLoadManager(makeEntityManager(), makeStateManager(), null, { enableLogging: false })
    const result = manager.loadMap('missing')
    expect(result.success).toBe(false)
    expect(result.entitiesCreated).toBe(0)
  })

  it('downloads the exported world as a JSON blob', () => {
    const manager = new SaveLoadManager(makeEntityManager(), makeStateManager(), null, {
      enableLogging: false,
    })
    const downloaded: Blob[] = []
    const originalCreateObjectURL = URL.createObjectURL.bind(URL)
    const originalRevokeObjectURL = URL.revokeObjectURL.bind(URL)
    const originalCreateElement = document.createElement.bind(document)

    try {
      URL.createObjectURL = ((blob: Blob) => {
        downloaded.push(blob)
        return 'blob:mock-download'
      }) as typeof URL.createObjectURL
      URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL

      const clicks: HTMLAnchorElement[] = []
      document.createElement = ((tag: string) => {
        if (tag === 'a') {
          const anchor = originalCreateElement(tag) as HTMLAnchorElement
          anchor.click = () => clicks.push(anchor)
          return anchor
        }
        return originalCreateElement(tag)
      }) as typeof document.createElement

      expect(manager.downloadWorld('my-world', 'custom.json')).toBe(true)

      expect(downloaded.length).toBe(1)
      expect(downloaded[0] instanceof Blob).toBe(true)
      expect(downloaded[0].type).toBe('application/json')
      expect(clicks).toHaveLength(1)
      expect(clicks[0].download).toBe('custom.json')
      expect(clicks[0].href).toBe('blob:mock-download')
    } finally {
      URL.createObjectURL = originalCreateObjectURL
      URL.revokeObjectURL = originalRevokeObjectURL
      document.createElement = originalCreateElement
    }
  })

  it('returns false when download fails', () => {
    const manager = new SaveLoadManager(makeEntityManager(), makeStateManager(), null, {
      enableLogging: false,
    })

    const originalCreateObjectURL = URL.createObjectURL.bind(URL)
    try {
      URL.createObjectURL = (() => {
        throw new Error('no blobs')
      }) as typeof URL.createObjectURL

      expect(manager.downloadWorld('my-world')).toBe(false)
    } finally {
      URL.createObjectURL = originalCreateObjectURL
    }
  })
})
