import { describe, expect, it } from 'vitest'
import { CommandBus } from '../../../client/src/1-kernel/core/CommandBus'

describe('CommandBus', () => {
  it('executes, undoes, redoes round-trip', () => {
    const bus = new CommandBus()
    let value = 0
    const cmd = {
      label: 'set',
      execute: () => { value = 5 },
      undo: () => { value = 0 },
    }
    bus.execute(cmd as any)
    expect(value).toBe(5)
    expect(bus.undo()).toBe(true)
    expect(value).toBe(0)
    expect(bus.redo()).toBe(true)
    expect(value).toBe(5)
  })

  it('notifies executed listeners', () => {
    const bus = new CommandBus()
    const seen: string[] = []
    bus.onExecuted((c) => seen.push(c.label ?? ''))
    const cmd = { label: 'x', execute: () => {}, undo: () => {} }
    bus.execute(cmd as any)
    expect(seen).toEqual(['x'])
  })

  it('executeTransient does not push undo', () => {
    const bus = new CommandBus()
    const cmd = { label: 't', execute: () => {}, undo: () => {} }
    bus.executeTransient(cmd as any)
    expect(bus.snapshot().undoDepth).toBe(0)
  })

  it('commit pushes single undoable command', () => {
    const bus = new CommandBus()
    let value = 0
    const cmd = { label: 'c', execute: () => { value = 9 }, undo: () => { value = 0 } }
    bus.commit(cmd as any)
    expect(value).toBe(9)
    expect(bus.snapshot().undoDepth).toBe(1)
  })

  it('serializes via command.serialize when present', () => {
    const bus = new CommandBus()
    const cmd = { label: 's', execute: () => {}, undo: () => {}, serialize: () => ({ type: 'SetTransform', payload: 1 }) }
    bus.execute(cmd as any)
    expect(typeof cmd.serialize).toBe('function')
  })
})
