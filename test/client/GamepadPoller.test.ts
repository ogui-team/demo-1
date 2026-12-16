import {
  GamepadPoller,
  STANDARD_GAMEPAD_BUTTON_ACTIONS,
  applyAxisDeadzone,
  type GamepadSnapshotLike,
} from '../../client/src/1-kernel/input/GamepadPoller'

// E1: the standard-mapping poller that feeds InputMappingCore from a real
// gamepad snapshot. Injectable source — no hardware required to prove it.

function pad(pressedButtons: number[], axes: number[] = [0, 0, 0, 0]): GamepadSnapshotLike {
  const buttons = Array.from({ length: 17 }, (_, index) => ({
    pressed: pressedButtons.includes(index),
    value: pressedButtons.includes(index) ? 1 : 0,
  }))
  return { buttons, axes }
}

describe('applyAxisDeadzone', () => {
  it('zeroes inside the deadzone and rescales outside it', () => {
    expect(applyAxisDeadzone(0.05)).toBe(0)
    expect(applyAxisDeadzone(-0.14)).toBe(0)
    expect(applyAxisDeadzone(1)).toBe(1)
    expect(applyAxisDeadzone(-1)).toBe(-1)
    expect(applyAxisDeadzone(0.5)).toBeCloseTo((0.5 - 0.15) / 0.85, 6)
  })

  it('clamps out-of-range and non-finite input', () => {
    expect(applyAxisDeadzone(7)).toBe(1)
    expect(applyAxisDeadzone(Number.NaN)).toBe(0)
  })
})

describe('GamepadPoller', () => {
  it('emits edge events for the standard mapping (interact, mount, ping)', () => {
    let snapshot: GamepadSnapshotLike | null = pad([])
    const poller = new GamepadPoller({ getGamepads: () => [snapshot] })

    const idle = poller.pollOnce(0)
    expect(idle.events.filter((e) => e.action).length).toBe(0)
    expect(idle.snapshot).not.toBeNull()

    snapshot = pad([0, 1, 9])
    const pressed = poller.pollOnce(16)
    const actions = pressed.events.filter((e) => e.action && e.pressed).map((e) => e.action)
    expect(actions).toEqual(
      expect.arrayContaining([
        STANDARD_GAMEPAD_BUTTON_ACTIONS[0],
        STANDARD_GAMEPAD_BUTTON_ACTIONS[1],
        STANDARD_GAMEPAD_BUTTON_ACTIONS[9],
      ]),
    )
    expect(actions).toContain('interact')
    expect(actions).toContain('mount')
    expect(actions).toContain('ping')

    // Held buttons do not re-fire; release fires exactly once.
    expect(poller.pollOnce(32).events.filter((e) => e.action).length).toBe(0)
    snapshot = pad([])
    const released = poller.pollOnce(48).events.filter((e) => e.action && e.pressed === false)
    expect(released.map((e) => e.action)).toEqual(expect.arrayContaining(['interact', 'mount', 'ping']))
  })

  it('translates axes with the deadzone applied', () => {
    const poller = new GamepadPoller({ getGamepads: () => [pad([], [0.1, -1, 0, 1])] })
    const { events } = poller.pollOnce(0)
    const byAxis = new Map(events.filter((e) => e.axis).map((e) => [e.axis, e.value]))
    expect(byAxis.get('move_x')).toBe(0)
    expect(byAxis.get('move_y')).toBe(-1)
    expect(byAxis.get('look_y')).toBe(1)
  })

  it('reports no snapshot when no pad is connected', () => {
    const poller = new GamepadPoller({ getGamepads: () => [null, null] })
    expect(poller.isConnected()).toBe(false)
    expect(poller.pollOnce(0).snapshot).toBeNull()
  })

  it('dispose clears button edges so a reconnect starts clean', () => {
    let snapshot: GamepadSnapshotLike | null = pad([0])
    const poller = new GamepadPoller({ getGamepads: () => [snapshot] })
    poller.pollOnce(0)
    poller.dispose()
    snapshot = pad([0])
    const after = poller.pollOnce(16)
    expect(after.events.filter((e) => e.action && e.pressed).map((e) => e.action)).toContain('interact')
  })
})
