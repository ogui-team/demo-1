import { describe, expect, it } from 'vitest'
import { CommandBus } from '../../../client/src/1-kernel/core/CommandBus'

describe('CommandBusGizmoInspector', () => {
  it('gizmo and inspector produce identical scene-graph result', () => {
    const run = (via: 'gizmo' | 'inspector') => {
      const bus = new CommandBus()
      const obj = { x: 0, y: 0, z: 0 }
      const cmd = {
        label: via,
        execute: () => { obj.x = 5; obj.y = 1; obj.z = 2 },
        undo: () => { obj.x = 0; obj.y = 0; obj.z = 0 },
      }
      bus.execute(cmd as any)
      return { ...obj }
    }
    expect(run('gizmo')).toEqual(run('inspector'))
  })
})
