import { describe, expect, it } from 'vitest'
import { PathfindingSystem } from '@engine/gameplay/systems/ai/PathfindingSystem'

type Vec = { x: number; y: number; z: number }

/**
 * Flow fields (scale-audit Punkt 11).
 *
 * The root problem: the path cache is keyed "sx,sz->ex,ez", so N agents
 * at N different cells chasing ONE shared goal (the player) produce N
 * cache misses and N full A* runs every repath tick. A flow field — one
 * Dijkstra priced FROM the goal — turns every subsequent query into an
 * O(1) downhill lookup.
 *
 * These tests pin the contract that makes that safe:
 *   - a field is built only after a SECOND miss to the same goal (the
 *     demand signal — a single agent with a unique goal must stay on A*,
 *     which prices only the cells toward the goal, not the whole grid)
 *   - a field-built path is valid, optimal on an open grid, and
 *     byte-identical across two systems (determinism — the mob horde
 *     moves reproducibly)
 *   - a grid edit invalidates the field with the paths it serves
 *   - an unreachable goal answers null/empty, never a garbage direction
 */

/** 9×9 grid, cellSize 1, origin −4.5: world (gx−4, gz−4) ↔ cell (gx,gz). */
const makeNav = (overrides: Partial<ConstructorParameters<typeof PathfindingSystem>[0]> = {}) =>
  new PathfindingSystem({
    cellSize: 1,
    width: 9,
    height: 9,
    diagonal: true,
    smooth: false,
    waypointRadius: 0.5,
    ...overrides,
  })

const cell = (gx: number, gz: number): Vec => ({ x: gx - 4, y: 0, z: gz - 4 })

const diagnostics = (nav: PathfindingSystem) =>
  nav.getStaticGridDiagnostics() as Record<string, number>

describe('PathfindingSystem flow fields', () => {
  it('flowDirection answers the downhill unit step in O(1) and null at the goal', () => {
    const nav = makeNav()
    const goal = cell(4, 4)

    // One cell east of the goal, on the same row: the cheapest step is the
    // cardinal step west.
    const cardinal = nav.flowDirection(cell(6, 4), goal)
    expect(cardinal).toEqual({ x: -1, y: 0, z: 0 })

    // One cell diagonally out: the step is diagonal and the answer is a
    // UNIT vector, not the raw (1,1) cell step.
    const diagonal = nav.flowDirection(cell(5, 5), goal)
    expect(diagonal).not.toBeNull()
    expect(diagonal!.x).toBeCloseTo(-Math.SQRT1_2, 10)
    expect(diagonal!.z).toBeCloseTo(-Math.SQRT1_2, 10)
    expect(Math.hypot(diagonal!.x, diagonal!.z)).toBeCloseTo(1, 10)

    // At the goal there is no direction to give.
    expect(nav.flowDirection(goal, goal)).toBeNull()
  })

  it('keeps a unique goal on A* until a second agent proves the goal shared', () => {
    const nav = makeNav()
    const goal = cell(4, 4)

    // One agent, one goal: an A* per query is correct — the Dijkstra would
    // price the whole grid for an agent that needs only its own corridor.
    nav.findPath(cell(0, 0), goal)
    expect(diagnostics(nav).flowFieldBuilds).toBe(0)
    expect(diagnostics(nav).flowFieldSize).toBe(0)

    // Same agent, same request: the path cache answers, still no field.
    nav.findPath(cell(0, 0), goal)
    expect(diagnostics(nav).flowFieldBuilds).toBe(0)

    // A SECOND agent at a DIFFERENT cell with the same goal is the proof
    // the goal is shared — and the field is built after this agent's own
    // path, so nobody waits for a Dijkstra they did not need.
    nav.findPath(cell(0, 4), goal)
    expect(diagnostics(nav).flowFieldBuilds).toBe(1)
    expect(diagnostics(nav).flowFieldSize).toBe(1)

    // From here the field serves every further agent: a walk, not a search.
    nav.findPath(cell(8, 0), goal)
    expect(diagnostics(nav).flowFieldHits).toBe(1)
    expect(diagnostics(nav).flowFieldBuilds).toBe(1)
  })

  it('serves a valid path from the field: start to goal, one cell at a time', () => {
    const nav = makeNav()
    const goal = cell(4, 4)
    const start = cell(8, 0)

    nav.findPath(cell(0, 0), goal)
    nav.findPath(cell(0, 4), goal)
    const path = nav.findPath(start, goal)

    expect(path.length).toBeGreaterThan(1)
    expect(path[0]).toEqual(start)
    expect(path[path.length - 1]).toEqual(goal)

    // Every waypoint is a walkable cell centre, and consecutive waypoints
    // are grid neighbours — the field walk cannot jump cells.
    for (let i = 0; i < path.length; i++) {
      const gx = Math.round(path[i].x) + 4
      const gz = Math.round(path[i].z) + 4
      expect(nav.isWalkable(gx, gz)).toBe(true)
      if (i > 0) {
        const dx = Math.abs(path[i].x - path[i - 1].x)
        const dz = Math.abs(path[i].z - path[i - 1].z)
        expect(Math.max(dx, dz)).toBeLessThanOrEqual(1.0001)
      }
    }
  })

  it('builds the same optimal path as A* on an open grid', () => {
    // Two identical worlds: one where the field was graduated (two agents
    // asked for the goal first), one where the third agent is the very
    // first to ask. The third agent's path must not know which world it
    // is in — the field walk is optimal, so it matches A* waypoint for
    // waypoint.
    const withField = makeNav()
    const astarOnly = makeNav()
    const goal = cell(4, 4)

    withField.findPath(cell(0, 0), goal)
    withField.findPath(cell(0, 4), goal)

    const fieldPath = withField.findPath(cell(8, 0), goal)
    const astarPath = astarOnly.findPath(cell(8, 0), goal)

    expect(fieldPath).toEqual(astarPath)
  })

  it('invalidates the field when the grid changes and rebuilds around the wall', () => {
    const nav = makeNav()
    const goal = cell(4, 4)

    // Graduate a field to the goal.
    nav.findPath(cell(0, 0), goal)
    nav.findPath(cell(0, 4), goal)
    expect(diagnostics(nav).flowFieldBuilds).toBe(1)

    // The direct diagonal from the south-east corner runs through (6,2).
    const before = nav.findPath(cell(8, 0), goal)
    expect(before.some((p) => p.x === 2 && p.z === -2)).toBe(true)

    // A wall appears on that route. The field priced (6,2) as walkable, so
    // it is dead — exactly like the path cache.
    nav.markBlocked(6, 2)

    // Two fresh misses to the same goal re-prove the demand and rebuild.
    nav.findPath(cell(8, 4), goal)
    const after = nav.findPath(cell(8, 0), goal)

    expect(diagnostics(nav).flowFieldBuilds).toBe(2)
    expect(after.some((p) => p.x === 2 && p.z === -2)).toBe(false)
    expect(after[after.length - 1]).toEqual(goal)
  })

  it('answers null and empty for an unreachable goal, before and after the field', () => {
    const nav = makeNav()
    const goal = cell(4, 4)

    // Seal the goal behind a ring of blocked cells.
    for (const [dx, dz] of [[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]]) {
      nav.markBlocked(4 + dx, 4 + dz)
    }

    expect(nav.flowDirection(cell(0, 0), goal)).toBeNull()
    expect(nav.findPath(cell(0, 0), goal)).toEqual([])

    // The demand signal still fires — two agents ask — but the field cannot
    // invent a route: every step stays (0,0) and the answer stays null.
    nav.findPath(cell(8, 0), goal)
    nav.findPath(cell(0, 8), goal)
    expect(nav.flowDirection(cell(0, 0), goal)).toBeNull()
    expect(nav.findPath(cell(0, 0), goal)).toEqual([])
  })

  it('produces byte-identical fields for two systems over the same grid', () => {
    // Determinism is the contract the mob horde runs on: the expansion
    // order, the heap tie-break and the first-cheapest step sweep must not
    // depend on anything but the grid itself.
    const first = makeNav()
    const second = makeNav()
    const goal = cell(4, 4)

    for (const nav of [first, second]) {
      nav.findPath(cell(0, 0), goal)
      nav.findPath(cell(0, 4), goal)
    }

    for (const start of [cell(8, 0), cell(8, 8), cell(0, 8)]) {
      expect(first.findPath(start, goal)).toEqual(second.findPath(start, goal))
    }
    expect(diagnostics(first).flowFieldBuilds).toBe(diagnostics(second).flowFieldBuilds)
    expect(diagnostics(first).flowFieldHits).toBe(diagnostics(second).flowFieldHits)
  })

  it('bounds the field cache: a handful of goals, full-grid Dijkstras each', () => {
    const nav = makeNav()
    const goals = [cell(0, 0), cell(8, 0), cell(0, 8), cell(8, 8), cell(4, 4)]

    // Each goal needs two misses from two different starts to graduate.
    for (const goal of goals) {
      nav.findPath(cell(4, 4), goal)
      nav.findPath(cell(2, 4), goal)
    }

    // Five graduated goals, four fields: the oldest was evicted, and the
    // cache never becomes the memory story.
    expect(diagnostics(nav).flowFieldSize).toBeLessThanOrEqual(4)
  })

  it('cardinal-only fields step on axes, never diagonally', () => {
    const nav = makeNav({ diagonal: false })
    const goal = cell(4, 4)

    // South-east of the goal: the cheapest cardinal step is either west or
    // north — DIRS order makes it west, deterministically.
    const direction = nav.flowDirection(cell(5, 5), goal)
    expect(direction).toEqual({ x: 0, y: 0, z: -1 })

    // And a whole cardinal path moves on one axis per step.
    nav.findPath(cell(0, 4), goal)
    nav.findPath(cell(4, 0), goal)
    const path = nav.findPath(cell(8, 8), goal)
    for (let i = 1; i < path.length; i++) {
      const movedX = Math.abs(path[i].x - path[i - 1].x) > 0.0001
      const movedZ = Math.abs(path[i].z - path[i - 1].z) > 0.0001
      expect(movedX === movedZ).toBe(false) // exactly one axis per step
    }
  })
})
